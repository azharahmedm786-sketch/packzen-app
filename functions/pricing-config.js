/**
 * PackZen 3.0 — Central Admin Pricing Configuration & Audit History
 * -------------------------------------------------------------------
 * Single authoritative source for reading, normalizing, validating, and
 * persisting runtime pricing across PackZen Logistics, Home Services & Digital.
 *
 * Stored in:
 *   system_config/pricing
 * Audited in:
 *   pricing_history/{historyId}
 */
"use strict";

const PackZenPricing = require("./pricing-engine-v2");

const CONFIG_COLLECTION = "system_config";
const CONFIG_DOC_ID = "pricing";
const HISTORY_COLLECTION = "pricing_history";
const CACHE_TTL_MS = 60 * 1000;

const DEFAULT_DIGITAL_CONFIG = Object.freeze({
  starter: 7999,
  business: 14999,
  ecommerce: 29999,
  carePlanMonthly: 999,
  advancePercent: 50
});

const DEFAULT_TAX_CONFIG = Object.freeze({
  gstEnabled: false,
  gstPercent: 0
});

const DEFAULT_PAYMENT_BOUNDS = Object.freeze({
  minAdvance: 199,
  minFull: 500,
  maxOnlineAmount: 100000
});

// PRIVATE Admin-only material purchase cost reference (NEVER expose in publicSnapshot or customer UI)
const DEFAULT_INTERNAL_MATERIAL_COSTS = Object.freeze({
  stretchFilmRoll5Kg: 2500,
  stretchFilmPerKg: 500,
  bubbleWrapRoll5Kg: 2800,
  bubbleWrapPerKg: 560,
  foamSheet4x6: 500,
  regularCartonBox: 60
});

const DIGITAL_DEFAULTS_BY_ID = Object.freeze({
  "digital-starter": "starter",
  "digital-growth": "business",
  "digital-ecommerce": "ecommerce",
  "digital-care-plan": "carePlanMonthly"
});

let _cache = { expiresAt: 0, value: null };
let _catalogCache = { expiresAt: 0, value: null };

class PricingConfigError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
    this.publicMessage = message;
  }
}

function invalidatePricingCache() {
  _cache = { expiresAt: 0, value: null };
  _catalogCache = { expiresAt: 0, value: null };
}

function clampNum(val, min, max, fallback, round = true) {
  const n = Number(val);
  if (!Number.isFinite(n) || n < min || n > max) return fallback;
  return round ? Math.round(n) : Math.round(n * 1000) / 1000;
}

function defaultFullConfig() {
  const base = JSON.parse(JSON.stringify(PackZenPricing.config));
  return Object.assign(base, {
    advancePercent: base.payment.advancePercent,
    fullPaymentDiscount: base.payment.fullPaymentDiscount,
    cancellationFee: 300,
    tax: Object.assign({}, DEFAULT_TAX_CONFIG),
    paymentBounds: Object.assign({}, DEFAULT_PAYMENT_BOUNDS),
    internalMaterialCosts: Object.assign({}, DEFAULT_INTERNAL_MATERIAL_COSTS),
    digital: Object.assign({}, DEFAULT_DIGITAL_CONFIG)
  });
}

function normalizePricingConfig(raw) {
  const def = defaultFullConfig();
  const r = raw && typeof raw === "object" ? raw : {};

  // Payment & top-level knobs (backwards-compatible with { advancePercent, fullPaymentDiscount })
  const rawPayment = r.payment && typeof r.payment === "object" ? r.payment : {};
  const adv = clampNum(
    rawPayment.advancePercent !== undefined ? rawPayment.advancePercent : r.advancePercent,
    5, 50, def.payment.advancePercent
  );
  const fullDisc = clampNum(
    rawPayment.fullPaymentDiscount !== undefined ? rawPayment.fullPaymentDiscount : r.fullPaymentDiscount,
    0, 5000, def.payment.fullPaymentDiscount
  );

  def.payment = { advancePercent: adv, fullPaymentDiscount: fullDisc };
  def.advancePercent = adv;
  def.fullPaymentDiscount = fullDisc;
  def.minimumFare = clampNum(r.minimumFare, 500, 50000, def.minimumFare);
  def.platformCommissionPercent = clampNum(r.platformCommissionPercent, 0, 50, def.platformCommissionPercent);
  def.cancellationFee = clampNum(r.cancellationFee, 0, 5000, def.cancellationFee);

  if (r.tax && typeof r.tax === "object") {
    def.tax = {
      gstEnabled: !!r.tax.gstEnabled,
      gstPercent: clampNum(r.tax.gstPercent, 0, 28, DEFAULT_TAX_CONFIG.gstPercent)
    };
  }
  if (r.paymentBounds && typeof r.paymentBounds === "object") {
    const rawMinAdv = Number(r.paymentBounds.minAdvance);
    const rawMinFull = Number(r.paymentBounds.minFull);
    const rawMaxOnline = Number(r.paymentBounds.maxOnlineAmount);
    if (Number.isFinite(rawMinFull) && Number.isFinite(rawMaxOnline) && rawMinFull > rawMaxOnline) {
      throw new PricingConfigError("invalid-argument", "Minimum full payment cannot exceed maximum online payment amount.");
    }
    if (Number.isFinite(rawMinAdv) && Number.isFinite(rawMaxOnline) && rawMinAdv > rawMaxOnline) {
      throw new PricingConfigError("invalid-argument", "Minimum advance payment cannot exceed maximum online payment amount.");
    }
    def.paymentBounds = {
      minAdvance: clampNum(r.paymentBounds.minAdvance, 50, 10000, DEFAULT_PAYMENT_BOUNDS.minAdvance),
      minFull: clampNum(r.paymentBounds.minFull, 50, 20000, DEFAULT_PAYMENT_BOUNDS.minFull),
      maxOnlineAmount: clampNum(r.paymentBounds.maxOnlineAmount, 1000, 500000, DEFAULT_PAYMENT_BOUNDS.maxOnlineAmount)
    };
  }
  if (def.paymentBounds.minAdvance > def.paymentBounds.maxOnlineAmount) {
    throw new PricingConfigError("invalid-argument", "Minimum advance payment cannot exceed maximum online payment amount.");
  }
  if (def.paymentBounds.minFull > def.paymentBounds.maxOnlineAmount) {
    throw new PricingConfigError("invalid-argument", "Minimum full payment cannot exceed maximum online payment amount.");
  }

  // Vehicles
  if (r.vehicles && typeof r.vehicles === "object") {
    for (const vid of Object.keys(def.vehicles)) {
      const rv = r.vehicles[vid];
      if (!rv || typeof rv !== "object") continue;
      const dv = def.vehicles[vid];
      dv.baseFare = clampNum(rv.baseFare, 100, 100000, dv.baseFare);
      dv.baseKmIncluded = clampNum(rv.baseKmIncluded, 0, 100, dv.baseKmIncluded);
      dv.perKmRate = clampNum(rv.perKmRate, 1, 500, dv.perKmRate);
      dv.capacity = clampNum(rv.capacity, 10, 1000, dv.capacity);
      dv.helpersIncluded = clampNum(rv.helpersIncluded, 0, 20, dv.helpersIncluded);
      dv.freeWaitingTimeMins = clampNum(rv.freeWaitingTimeMins, 0, 1440, dv.freeWaitingTimeMins);
      dv.overtimeRatePerHour = clampNum(rv.overtimeRatePerHour, 0, 10000, dv.overtimeRatePerHour);
    }
  }

  // Multipliers
  if (r.multipliers && typeof r.multipliers === "object") {
    if (r.multipliers.trafficZone && typeof r.multipliers.trafficZone === "object") {
      def.multipliers.trafficZone.normal = clampNum(r.multipliers.trafficZone.normal, 0.5, 3, def.multipliers.trafficZone.normal, false);
      def.multipliers.trafficZone.denseTraffic = clampNum(r.multipliers.trafficZone.denseTraffic, 0.5, 3, def.multipliers.trafficZone.denseTraffic, false);
      def.multipliers.trafficZone.highwayExpress = clampNum(r.multipliers.trafficZone.highwayExpress, 0.5, 3, def.multipliers.trafficZone.highwayExpress, false);
    }
    if (r.multipliers.timeOfDay && typeof r.multipliers.timeOfDay === "object") {
      def.multipliers.timeOfDay.daySlot = clampNum(r.multipliers.timeOfDay.daySlot, 0.5, 3, def.multipliers.timeOfDay.daySlot, false);
      def.multipliers.timeOfDay.nightShift = clampNum(r.multipliers.timeOfDay.nightShift, 0.5, 3, def.multipliers.timeOfDay.nightShift, false);
    }
    def.multipliers.interstateTax = clampNum(r.multipliers.interstateTax, 1, 2.5, def.multipliers.interstateTax, false);
  }

  // Packaging tiers
  if (r.packagingTiers && typeof r.packagingTiers === "object") {
    for (const tk of Object.keys(def.packagingTiers)) {
      const rt = r.packagingTiers[tk];
      if (!rt || typeof rt !== "object") continue;
      def.packagingTiers[tk].ratePerUnit = clampNum(rt.ratePerUnit, 0, 500, def.packagingTiers[tk].ratePerUnit);
    }
  }

  // Confirmed Packing Packages & Carton Box (Dec 2026)
  if (r.packingPackages && typeof r.packingPackages === "object") {
    for (const pk of Object.keys(def.packingPackages)) {
      const rp = r.packingPackages[pk];
      if (!rp || typeof rp !== "object") continue;
      def.packingPackages[pk].price = clampNum(rp.price, 100, 50000, def.packingPackages[pk].price);
    }
  }
  if (r.cartonBox && typeof r.cartonBox === "object") {
    def.cartonBox.pricePerBox = clampNum(r.cartonBox.pricePerBox, 10, 1000, def.cartonBox.pricePerBox);
  }
  if (r.internalMaterialCosts && typeof r.internalMaterialCosts === "object") {
    const ic = r.internalMaterialCosts;
    const sf5 = clampNum(ic.stretchFilmRoll5Kg, 100, 50000, DEFAULT_INTERNAL_MATERIAL_COSTS.stretchFilmRoll5Kg);
    const bw5 = clampNum(ic.bubbleWrapRoll5Kg, 100, 50000, DEFAULT_INTERNAL_MATERIAL_COSTS.bubbleWrapRoll5Kg);
    def.internalMaterialCosts = {
      stretchFilmRoll5Kg: sf5,
      stretchFilmPerKg: Math.round(sf5 / 5),
      bubbleWrapRoll5Kg: bw5,
      bubbleWrapPerKg: Math.round(bw5 / 5),
      foamSheet4x6: clampNum(ic.foamSheet4x6, 10, 10000, DEFAULT_INTERNAL_MATERIAL_COSTS.foamSheet4x6),
      regularCartonBox: clampNum(ic.regularCartonBox, 10, 1000, DEFAULT_INTERNAL_MATERIAL_COSTS.regularCartonBox)
    };
  }

  // Floor, labour, specialized services, longCarry, storage
  if (r.floor && typeof r.floor === "object") {
    def.floor.withLift = clampNum(r.floor.withLift, 0, 5000, def.floor.withLift);
    def.floor.withoutLift = clampNum(r.floor.withoutLift, 0, 5000, def.floor.withoutLift);
    def.floor.heavyStairSurcharge = clampNum(r.floor.heavyStairSurcharge, 0, 5000, def.floor.heavyStairSurcharge);
  }
  if (r.labour && typeof r.labour === "object") {
    def.labour.pricePerHelper = clampNum(r.labour.pricePerHelper, 0, 10000, def.labour.pricePerHelper);
  }
  if (r.specializedServices && typeof r.specializedServices === "object") {
    for (const sk of Object.keys(def.specializedServices)) {
      def.specializedServices[sk] = clampNum(r.specializedServices[sk], 0, 50000, def.specializedServices[sk]);
    }
  }
  if (r.longCarry && typeof r.longCarry === "object") {
    def.longCarry.pricePerMeter = clampNum(r.longCarry.pricePerMeter, 0, 1000, def.longCarry.pricePerMeter);
  }
  if (r.storage && typeof r.storage === "object") {
    def.storage.pricePerDay = clampNum(r.storage.pricePerDay, 0, 10000, def.storage.pricePerDay);
  }

  // Discounts & offers
  if (r.discounts && typeof r.discounts === "object") {
    def.discounts.maxPromoFraction = clampNum(r.discounts.maxPromoFraction, 0, 0.5, def.discounts.maxPromoFraction, false);
    def.discounts.referralAmount = clampNum(r.discounts.referralAmount, 0, 2000, def.discounts.referralAmount);
  }
  if (r.offers && typeof r.offers === "object") {
    if (r.offers.weekdaySaver && typeof r.offers.weekdaySaver === "object") {
      const ws = r.offers.weekdaySaver;
      const rawFrom = Number(ws.fromDate);
      const rawTo = Number(ws.toDate);
      if (Number.isFinite(rawFrom) && Number.isFinite(rawTo) && rawFrom > rawTo) {
        throw new PricingConfigError("invalid-argument", "Weekday Saver start date (fromDate) cannot be greater than end date (toDate).");
      }
      const days = Array.isArray(ws.days)
        ? ws.days.map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6)
        : def.offers.weekdaySaver.days;
      def.offers.weekdaySaver = {
        percent: clampNum(ws.percent, 0, 30, def.offers.weekdaySaver.percent),
        days: days.length ? Array.from(new Set(days)).sort() : def.offers.weekdaySaver.days,
        fromDate: clampNum(ws.fromDate, 1, 31, def.offers.weekdaySaver.fromDate),
        toDate: clampNum(ws.toDate, 1, 31, def.offers.weekdaySaver.toDate)
      };
    }
    if (def.offers.weekdaySaver.fromDate > def.offers.weekdaySaver.toDate) {
      throw new PricingConfigError("invalid-argument", "Weekday Saver start date (fromDate) cannot be greater than end date (toDate).");
    }
    if (r.offers.miniMove && typeof r.offers.miniMove === "object") {
      const mm = r.offers.miniMove;
      def.offers.miniMove = {
        price: clampNum(mm.price, 500, 20000, def.offers.miniMove.price),
        maxItems: clampNum(mm.maxItems, 1, 50, def.offers.miniMove.maxItems),
        maxKm: clampNum(mm.maxKm, 1, 100, def.offers.miniMove.maxKm),
        maxFloorsNoLift: clampNum(mm.maxFloorsNoLift, 0, 20, def.offers.miniMove.maxFloorsNoLift)
      };
    }
  }

  // PackZen Digital packages
  if (r.digital && typeof r.digital === "object") {
    def.digital = {
      starter: clampNum(r.digital.starter, 500, 500000, DEFAULT_DIGITAL_CONFIG.starter),
      business: clampNum(r.digital.business, 500, 1000000, DEFAULT_DIGITAL_CONFIG.business),
      ecommerce: clampNum(r.digital.ecommerce, 500, 2000000, DEFAULT_DIGITAL_CONFIG.ecommerce),
      carePlanMonthly: clampNum(r.digital.carePlanMonthly, 0, 100000, DEFAULT_DIGITAL_CONFIG.carePlanMonthly),
      advancePercent: clampNum(r.digital.advancePercent, 10, 100, DEFAULT_DIGITAL_CONFIG.advancePercent)
    };
  }

  return def;
}

function diffConfigs(prev, next, prefix = "", out = []) {
  if (!prev || !next || typeof prev !== "object" || typeof next !== "object") return out;
  const keys = Array.from(new Set(Object.keys(prev).concat(Object.keys(next))));
  for (const k of keys) {
    if (["furnitureUnits", "heavyItemsList", "cartonUnit", "version", "updatedAt", "updatedBy", "updatedByEmail"].includes(k)) continue;
    const pVal = prev[k];
    const nVal = next[k];
    const path = prefix ? `${prefix}.${k}` : k;
    if (Array.isArray(pVal) || Array.isArray(nVal)) {
      if (JSON.stringify(pVal) !== JSON.stringify(nVal)) {
        out.push({ path, before: pVal, after: nVal });
      }
    } else if (pVal && nVal && typeof pVal === "object" && typeof nVal === "object") {
      diffConfigs(pVal, nVal, path, out);
    } else if (pVal !== nVal) {
      out.push({ path, before: pVal, after: nVal });
    }
  }
  return out;
}

function publicSnapshot(cfg) {
  const norm = normalizePricingConfig(cfg);
  return {
    version: norm.version,
    minimumFare: norm.minimumFare,
    vehicles: norm.vehicles,
    multipliers: norm.multipliers,
    packagingTiers: norm.packagingTiers,
    packingPackages: norm.packingPackages,
    cartonBox: norm.cartonBox,
    packingRules: norm.packingRules,
    floor: norm.floor,
    labour: norm.labour,
    specializedServices: norm.specializedServices,
    longCarry: norm.longCarry,
    storage: norm.storage,
    discounts: norm.discounts,
    offers: norm.offers,
    payment: norm.payment,
    advancePercent: norm.advancePercent,
    fullPaymentDiscount: norm.fullPaymentDiscount,
    platformCommissionPercent: norm.platformCommissionPercent,
    cancellationFee: norm.cancellationFee,
    tax: norm.tax,
    paymentBounds: norm.paymentBounds,
    digital: norm.digital
  };
}

async function loadPublicCatalogPrices(db, options = {}) {
  const nowMs = options.nowMs || Date.now();
  if (!options.bypassCache && _catalogCache.value && nowMs < _catalogCache.expiresAt) {
    return _catalogCache.value;
  }
  const map = {};
  const RETIRED_CATS = new Set(["handyman", "painting", "cleaning"]);
  try {
    if (db && typeof db.collection === "function") {
      const colls = ["services", "addons", "packages"];
      const snaps = await Promise.all(colls.map((c) => db.collection(c).limit(150).get().catch(() => null)));
      colls.forEach((c, idx) => {
        const snap = snaps[idx];
        if (!snap || !snap.docs) return;
        snap.docs.forEach((d) => {
          const x = d.data() || {};
          if (x.active === false || x.isActive === false || typeof x.basePrice !== "number" || !Number.isFinite(x.basePrice)) return;
          const cat = String(x.categoryId || "").toLowerCase();
          if (RETIRED_CATS.has(cat) || /clean/i.test(cat) || /clean/i.test(d.id)) return;
          map[`${c}/${d.id}`] = Math.round(x.basePrice);
        });
      });
    }
  } catch (err) {
    if (options.logger) options.logger.warn("catalog_public_prices_fallback", { message: err && err.message });
  }
  _catalogCache = { expiresAt: nowMs + CACHE_TTL_MS, value: map };
  return map;
}

async function loadPricingConfig(db, options = {}) {
  const nowMs = options.nowMs || Date.now();
  if (!options.bypassCache && _cache.value && nowMs < _cache.expiresAt) {
    return _cache.value;
  }
  let resolved = normalizePricingConfig(null);
  try {
    if (db && typeof db.collection === "function") {
      const snap = await db.collection(CONFIG_COLLECTION).doc(CONFIG_DOC_ID).get();
      if (snap && snap.exists) {
        resolved = normalizePricingConfig(snap.data());
      }
    }
  } catch (err) {
    if (options.logger) options.logger.warn("system_config/pricing fallback used", { message: err && err.message });
  }
  _cache = { expiresAt: nowMs + CACHE_TTL_MS, value: resolved };
  return resolved;
}

/**
 * Admin callable handler: validates, computes diff, saves system_config/pricing
 * and records an immutable audit row in pricing_history within one transaction.
 */
async function handleSavePricingConfig(data, context, deps) {
  const uid = context && context.auth && context.auth.uid;
  if (!uid) throw new PricingConfigError("unauthenticated", "Please sign in.");
  if (!(await deps.isAdmin(context))) {
    throw new PricingConfigError("permission-denied", "Only verified admins can modify pricing.");
  }

  const rawPayload = data && (data.pricing || data.config || data);
  if (!rawPayload || typeof rawPayload !== "object" || Array.isArray(rawPayload)) {
    throw new PricingConfigError("invalid-argument", "Invalid pricing payload.");
  }
  const note = String((data && data.note) || "").replace(/[<>]/g, "").trim().slice(0, 200);
  const syncCatalog = data && data.syncCatalog !== false;

  const db = deps.db;
  const nowMs = typeof deps.now === "function" ? deps.now() : Date.now();
  const cfgRef = db.collection(CONFIG_COLLECTION).doc(CONFIG_DOC_ID);
  const histRef = db.collection(HISTORY_COLLECTION).doc(`ph_${nowMs}_${uid.slice(0, 8)}`);

  const outcome = await db.runTransaction(async (tx) => {
    const prevSnap = await tx.get(cfgRef);
    const prev = normalizePricingConfig(prevSnap.exists ? prevSnap.data() : null);
    const mergedInput = Object.assign({}, prev, rawPayload);
    // Avoid partial sub-object overwrite losing unedited siblings
    for (const section of ["vehicles", "multipliers", "packagingTiers", "packingPackages", "cartonBox", "internalMaterialCosts", "floor", "labour", "specializedServices", "longCarry", "storage", "discounts", "offers", "payment", "digital", "tax", "paymentBounds"]) {
      if (rawPayload[section] && typeof rawPayload[section] === "object") {
        mergedInput[section] = Object.assign({}, prev[section], rawPayload[section]);
        if (section === "vehicles") {
          for (const vid of Object.keys(prev.vehicles)) {
            if (rawPayload.vehicles[vid]) {
              mergedInput.vehicles[vid] = Object.assign({}, prev.vehicles[vid], rawPayload.vehicles[vid]);
            }
          }
        }
        if (section === "packagingTiers") {
          for (const tk of Object.keys(prev.packagingTiers)) {
            if (rawPayload.packagingTiers[tk]) {
              mergedInput.packagingTiers[tk] = Object.assign({}, prev.packagingTiers[tk], rawPayload.packagingTiers[tk]);
            }
          }
        }
        if (section === "packingPackages") {
          for (const pk of Object.keys(prev.packingPackages)) {
            if (rawPayload.packingPackages[pk]) {
              mergedInput.packingPackages[pk] = Object.assign({}, prev.packingPackages[pk], rawPayload.packingPackages[pk]);
            }
          }
        }
      }
    }
    const next = normalizePricingConfig(mergedInput);
    const changes = diffConfigs(prev, next);

    // Pre-read catalog docs BEFORE any writes if syncCatalog is enabled
    const catalogSyncs = [];
    if (syncCatalog) {
      const candidates = [
        { coll: "packages", id: "packing-basic", basePrice: next.packagingTiers.basic.ratePerUnit },
        { coll: "packages", id: "packing-premium", basePrice: next.packagingTiers.premium.ratePerUnit },
        { coll: "packages", id: "packing-crating", basePrice: next.packagingTiers.ultraCrate.ratePerUnit },
        { coll: "packages", id: "packing-5-single", basePrice: next.packingPackages.upTo5Single.price },
        { coll: "packages", id: "packing-5-multi", basePrice: next.packingPackages.upTo5Multi.price },
        { coll: "packages", id: "packing-10-single", basePrice: next.packingPackages.upTo10Single.price },
        { coll: "packages", id: "packing-10-multi", basePrice: next.packingPackages.upTo10Multi.price },
        { coll: "packages", id: "packing-carton-box", basePrice: next.cartonBox.pricePerBox }
      ];
      for (const did of Object.keys(DIGITAL_DEFAULTS_BY_ID)) {
        candidates.push({ coll: "packages", id: did, basePrice: next.digital[DIGITAL_DEFAULTS_BY_ID[did]] });
      }
      for (const c of candidates) {
        const ref = db.collection(c.coll).doc(c.id);
        const snap = await tx.get(ref);
        if (snap.exists && Number(snap.data().basePrice) !== Number(c.basePrice)) {
          catalogSyncs.push({ ref, basePrice: Number(c.basePrice) });
        }
      }
    }

    const toStore = Object.assign({}, next, {
      updatedAt: deps.serverTimestamp(),
      updatedAtMs: nowMs,
      updatedBy: uid,
      updatedByEmail: (context.auth.token && context.auth.token.email) || null
    });

    tx.set(cfgRef, toStore);
    tx.set(histRef, {
      id: histRef.id,
      updatedBy: uid,
      updatedByEmail: (context.auth.token && context.auth.token.email) || null,
      note: note || (changes.length ? `Updated ${changes.length} pricing field(s)` : "Saved pricing config"),
      changedCount: changes.length,
      changes: changes.slice(0, 100),
      createdAt: deps.serverTimestamp(),
      createdAtMs: nowMs
    });
    for (const s of catalogSyncs) {
      tx.update(s.ref, { basePrice: s.basePrice, updatedAt: deps.serverTimestamp() });
    }
    return { config: next, changes, catalogSynced: catalogSyncs.length, historyId: histRef.id };
  });

  invalidatePricingCache();
  return {
    ok: true,
    historyId: outcome.historyId,
    changedCount: outcome.changes.length,
    catalogSynced: outcome.catalogSynced,
    changes: outcome.changes,
    config: outcome.config
  };
}

async function handleGetPricingHistory(data, context, deps) {
  const uid = context && context.auth && context.auth.uid;
  if (!uid) throw new PricingConfigError("unauthenticated", "Please sign in.");
  if (!(await deps.isAdmin(context))) {
    throw new PricingConfigError("permission-denied", "Only verified admins can view pricing history.");
  }
  const lim = Math.min(100, Math.max(1, Number(data && data.limit) || 40));
  const snap = await deps.db.collection(HISTORY_COLLECTION).orderBy("createdAtMs", "desc").limit(lim).get();
  return { ok: true, items: snap.docs.map((d) => Object.assign({ id: d.id }, d.data())) };
}

module.exports = {
  CONFIG_COLLECTION,
  CONFIG_DOC_ID,
  HISTORY_COLLECTION,
  DEFAULT_DIGITAL_CONFIG,
  PricingConfigError,
  invalidatePricingCache,
  defaultFullConfig,
  normalizePricingConfig,
  diffConfigs,
  publicSnapshot,
  loadPricingConfig,
  loadPublicCatalogPrices,
  handleSavePricingConfig,
  handleGetPricingHistory
};
