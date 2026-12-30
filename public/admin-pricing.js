/**
 * PackZen 3.0 — Admin Central Pricing & Offers Control Center
 * -----------------------------------------------------------
 * Manages all centrally-configurable pricing across:
 *   - PackZen Logistics (Vehicles, Floors, Labour, Packaging, Add-ons, Multipliers, Storage, Payment/Discounts)
 *   - PackZen Offers (Weekday Saver, Mini Move, Referral Amount)
 *   - PackZen Digital (Starter, Business, E-commerce, Care Plan)
 * Saves atomically via `adminSavePricingConfig` and loads audit trail via `adminGetPricingHistory`.
 */
(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const say = (msg) => (typeof toast === "function" ? toast(msg) : alert(msg));

  const esc = (v) =>
    String(v == null ? "" : v).replace(/[&<>"']/g, (c) => (
      { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]
    ));

  let _loaded = false;
  let _currentConfig = null;

  function callable(name) {
    return firebase.app().functions("asia-south1").httpsCallable(name);
  }

  function defaultSnapshot() {
    const base = window.PackZenPricing && window.PackZenPricing.config
      ? JSON.parse(JSON.stringify(window.PackZenPricing.config))
      : {};
    return Object.assign({}, base, {
      advancePercent: (base.payment && base.payment.advancePercent) || 10,
      fullPaymentDiscount: (base.payment && base.payment.fullPaymentDiscount) || 200,
      digital: Object.assign(
        { starter: 7999, business: 14999, ecommerce: 29999, carePlanMonthly: 999, advancePercent: 50 },
        base.digital || {}
      ),
      packingPackages: Object.assign(
        {
          upTo5Single: { price: 1200, minItems: 1, maxItems: 5, layer: "single" },
          upTo5Multi: { price: 1800, minItems: 1, maxItems: 5, layer: "multi" },
          upTo10Single: { price: 2400, minItems: 6, maxItems: 10, layer: "single" },
          upTo10Multi: { price: 3600, minItems: 6, maxItems: 10, layer: "multi" }
        },
        base.packingPackages || {}
      ),
      cartonBox: Object.assign({ dimensions: "1.5 x 2 ft", pricePerBox: 60 }, base.cartonBox || {}),
      // Do NOT embed private purchase costs in publicly served JS (D-04).
      // Loaded strictly from the authenticated admin-only system_config/pricing read.
      internalMaterialCosts: {}
    });
  }

  function valNum(id, fallback) {
    const el = $(id);
    if (!el) return fallback;
    const n = Number(el.value);
    return Number.isFinite(n) && n >= 0 ? n : fallback;
  }

  function setVal(id, v) {
    const el = $(id);
    if (el && v !== undefined && v !== null) el.value = v;
  }

  function populateForm(cfg) {
    const c = cfg || defaultSnapshot();
    _currentConfig = c;

    // Payment & Global
    setVal("pc_advancePercent", c.payment ? c.payment.advancePercent : (c.advancePercent || 10));
    setVal("pc_fullPaymentDiscount", c.payment ? c.payment.fullPaymentDiscount : (c.fullPaymentDiscount || 200));
    setVal("pc_minimumFare", c.minimumFare != null ? c.minimumFare : 1999);
    setVal("pc_platformCommission", c.platformCommissionPercent != null ? c.platformCommissionPercent : 10);
    setVal("pc_referralAmount", c.discounts && c.discounts.referralAmount != null ? c.discounts.referralAmount : 200);
    setVal("pc_maxPromoPct", c.discounts && c.discounts.maxPromoFraction != null ? Math.round(c.discounts.maxPromoFraction * 100) : 30);
    setVal("pc_cancellationFee", c.cancellationFee != null ? c.cancellationFee : 300);
    const pb = c.paymentBounds || {};
    setVal("pc_minAdvance", pb.minAdvance != null ? pb.minAdvance : 199);
    setVal("pc_minFull", pb.minFull != null ? pb.minFull : 500);
    setVal("pc_maxOnline", pb.maxOnlineAmount != null ? pb.maxOnlineAmount : 100000);
    const tx = c.tax || {};
    setVal("pc_gstPercent", tx.gstPercent != null ? tx.gstPercent : 0);
    if ($("pc_gstEnabled")) $("pc_gstEnabled").checked = !!tx.gstEnabled;

    // Vehicles
    ["tata_ace", "truck_14ft", "truck_17ft", "truck_22ft"].forEach((vid) => {
      const v = (c.vehicles && c.vehicles[vid]) || {};
      setVal("pc_v_" + vid + "_baseFare", v.baseFare);
      setVal("pc_v_" + vid + "_baseKm", v.baseKmIncluded);
      setVal("pc_v_" + vid + "_perKm", v.perKmRate);
      setVal("pc_v_" + vid + "_helpers", v.helpersIncluded);
      setVal("pc_v_" + vid + "_cap", v.capacity);
      setVal("pc_v_" + vid + "_waitFree", v.freeWaitingTimeMins);
      setVal("pc_v_" + vid + "_waitHr", v.overtimeRatePerHour);
    });

    // Floors, Labour, Packing, LongCarry, Storage
    const fl = c.floor || {};
    setVal("pc_floor_withLift", fl.withLift);
    setVal("pc_floor_withoutLift", fl.withoutLift);
    setVal("pc_floor_heavy", fl.heavyStairSurcharge);
    setVal("pc_labour_helper", c.labour ? c.labour.pricePerHelper : 400);
    setVal("pc_longCarry", c.longCarry ? c.longCarry.pricePerMeter : 15);
    setVal("pc_storagePerDay", c.storage ? c.storage.pricePerDay : 250);

    const pk = c.packagingTiers || {};
    setVal("pc_pkg_basic", pk.basic && pk.basic.ratePerUnit);
    setVal("pc_pkg_premium", pk.premium && pk.premium.ratePerUnit);
    setVal("pc_pkg_ultra", pk.ultraCrate && pk.ultraCrate.ratePerUnit);

    // Move Specialized Add-ons & Multipliers
    const sp = c.specializedServices || {};
    setVal("pc_sp_acUninst", sp.acUninstallation);
    setVal("pc_sp_acInst", sp.acInstallation);
    setVal("pc_sp_carpenter", sp.carpenterWork);
    setVal("pc_sp_electrician", sp.electricianWork);
    setVal("pc_sp_crane", sp.craneRequirement);

    const mul = c.multipliers || {};
    setVal("pc_mul_dense", mul.trafficZone && mul.trafficZone.denseTraffic);
    setVal("pc_mul_night", mul.timeOfDay && mul.timeOfDay.nightShift);
    setVal("pc_mul_interstate", mul.interstateTax);

    // Offers
    const ws = (c.offers && c.offers.weekdaySaver) || {};
    setVal("pc_ws_percent", ws.percent != null ? ws.percent : 3);
    setVal("pc_ws_from", ws.fromDate != null ? ws.fromDate : 5);
    setVal("pc_ws_to", ws.toDate != null ? ws.toDate : 25);
    const mm = (c.offers && c.offers.miniMove) || {};
    setVal("pc_mm_price", mm.price != null ? mm.price : 1499);
    setVal("pc_mm_items", mm.maxItems != null ? mm.maxItems : 5);
    setVal("pc_mm_km", mm.maxKm != null ? mm.maxKm : 10);

    // Digital Packages
    const dg = c.digital || {};
    setVal("pc_dig_starter", dg.starter != null ? dg.starter : 7999);
    setVal("pc_dig_business", dg.business != null ? dg.business : 14999);
    setVal("pc_dig_ecommerce", dg.ecommerce != null ? dg.ecommerce : 29999);
    setVal("pc_dig_care", dg.carePlanMonthly != null ? dg.carePlanMonthly : 999);
    setVal("pc_dig_advPct", dg.advancePercent != null ? dg.advancePercent : 50);

    // Confirmed Packing Packages & Cartons
    const pp = c.packingPackages || {};
    setVal("pc_pk_5_single", pp.upTo5Single && pp.upTo5Single.price != null ? pp.upTo5Single.price : 1200);
    setVal("pc_pk_5_multi", pp.upTo5Multi && pp.upTo5Multi.price != null ? pp.upTo5Multi.price : 1800);
    setVal("pc_pk_10_single", pp.upTo10Single && pp.upTo10Single.price != null ? pp.upTo10Single.price : 2400);
    setVal("pc_pk_10_multi", pp.upTo10Multi && pp.upTo10Multi.price != null ? pp.upTo10Multi.price : 3600);
    setVal("pc_carton_box", c.cartonBox && c.cartonBox.pricePerBox != null ? c.cartonBox.pricePerBox : 60);

    // Admin-only Private Internal Material Costs (no hardcoded public defaults; D-04)
    const mc = c.internalMaterialCosts || {};
    const st5 = mc.stretchFilmRoll5Kg != null ? mc.stretchFilmRoll5Kg : "";
    const bu5 = mc.bubbleWrapRoll5Kg != null ? mc.bubbleWrapRoll5Kg : "";
    setVal("pc_cost_stretch5kg", st5);
    setVal("pc_cost_bubble5kg", bu5);
    setVal("pc_cost_foam4x6", mc.foamSheet4x6 != null ? mc.foamSheet4x6 : "");
    setVal("pc_cost_carton", mc.regularCartonBox != null ? mc.regularCartonBox : "");
    if ($("pc_cost_stretch_kg_hint")) $("pc_cost_stretch_kg_hint").textContent = st5 !== "" ? ("₹" + Math.round(Number(st5) / 5) + " / kg") : "—";
    if ($("pc_cost_bubble_kg_hint")) $("pc_cost_bubble_kg_hint").textContent = bu5 !== "" ? ("₹" + Math.round(Number(bu5) / 5) + " / kg") : "—";
  }

  function collectPayload() {
    const base = _currentConfig || defaultSnapshot();
    const vehicles = {};
    ["tata_ace", "truck_14ft", "truck_17ft", "truck_22ft"].forEach((vid) => {
      const prev = (base.vehicles && base.vehicles[vid]) || {};
      vehicles[vid] = Object.assign({}, prev, {
        baseFare: valNum("pc_v_" + vid + "_baseFare", prev.baseFare),
        baseKmIncluded: valNum("pc_v_" + vid + "_baseKm", prev.baseKmIncluded),
        perKmRate: valNum("pc_v_" + vid + "_perKm", prev.perKmRate),
        helpersIncluded: valNum("pc_v_" + vid + "_helpers", prev.helpersIncluded),
        capacity: valNum("pc_v_" + vid + "_cap", prev.capacity),
        freeWaitingTimeMins: valNum("pc_v_" + vid + "_waitFree", prev.freeWaitingTimeMins),
        overtimeRatePerHour: valNum("pc_v_" + vid + "_waitHr", prev.overtimeRatePerHour)
      });
    });

    const adv = valNum("pc_advancePercent", 10);
    const fullDisc = valNum("pc_fullPaymentDiscount", 200);

    return {
      advancePercent: adv,
      fullPaymentDiscount: fullDisc,
      minimumFare: valNum("pc_minimumFare", 1999),
      platformCommissionPercent: valNum("pc_platformCommission", 10),
      cancellationFee: valNum("pc_cancellationFee", 300),
      paymentBounds: {
        minAdvance: valNum("pc_minAdvance", 199),
        minFull: valNum("pc_minFull", 500),
        maxOnlineAmount: valNum("pc_maxOnline", 100000)
      },
      tax: {
        gstEnabled: !!($("pc_gstEnabled") && $("pc_gstEnabled").checked),
        gstPercent: valNum("pc_gstPercent", 0)
      },
      payment: { advancePercent: adv, fullPaymentDiscount: fullDisc },
      vehicles,
      floor: {
        withLift: valNum("pc_floor_withLift", 100),
        withoutLift: valNum("pc_floor_withoutLift", 300),
        heavyStairSurcharge: valNum("pc_floor_heavy", 180)
      },
      labour: { pricePerHelper: valNum("pc_labour_helper", 400) },
      longCarry: { pricePerMeter: valNum("pc_longCarry", 15) },
      storage: { pricePerDay: valNum("pc_storagePerDay", 250) },
      packagingTiers: {
        basic: Object.assign({}, base.packagingTiers && base.packagingTiers.basic, { ratePerUnit: valNum("pc_pkg_basic", 20) }),
        premium: Object.assign({}, base.packagingTiers && base.packagingTiers.premium, { ratePerUnit: valNum("pc_pkg_premium", 35) }),
        ultraCrate: Object.assign({}, base.packagingTiers && base.packagingTiers.ultraCrate, { ratePerUnit: valNum("pc_pkg_ultra", 60) })
      },
      specializedServices: Object.assign({}, base.specializedServices || {}, {
        acUninstallation: valNum("pc_sp_acUninst", 800),
        acInstallation: valNum("pc_sp_acInst", 1400),
        carpenterWork: valNum("pc_sp_carpenter", 500),
        electricianWork: valNum("pc_sp_electrician", 450),
        craneRequirement: valNum("pc_sp_crane", 3500)
      }),
      multipliers: {
        trafficZone: Object.assign({}, (base.multipliers && base.multipliers.trafficZone) || {}, {
          denseTraffic: valNum("pc_mul_dense", 1.15)
        }),
        timeOfDay: Object.assign({}, (base.multipliers && base.multipliers.timeOfDay) || {}, {
          nightShift: valNum("pc_mul_night", 1.2)
        }),
        interstateTax: valNum("pc_mul_interstate", 1.12)
      },
      discounts: {
        maxPromoFraction: Math.min(0.5, Math.max(0, valNum("pc_maxPromoPct", 30) / 100)),
        referralAmount: valNum("pc_referralAmount", 200)
      },
      offers: {
        weekdaySaver: Object.assign({}, (base.offers && base.offers.weekdaySaver) || {}, {
          percent: valNum("pc_ws_percent", 3),
          fromDate: valNum("pc_ws_from", 5),
          toDate: valNum("pc_ws_to", 25)
        }),
        miniMove: Object.assign({}, (base.offers && base.offers.miniMove) || {}, {
          price: valNum("pc_mm_price", 1499),
          maxItems: valNum("pc_mm_items", 5),
          maxKm: valNum("pc_mm_km", 10)
        })
      },
      digital: {
        starter: valNum("pc_dig_starter", 7999),
        business: valNum("pc_dig_business", 14999),
        ecommerce: valNum("pc_dig_ecommerce", 29999),
        carePlanMonthly: valNum("pc_dig_care", 999),
        advancePercent: valNum("pc_dig_advPct", 50)
      },
      packingPackages: {
        upTo5Single: Object.assign({}, (base.packingPackages && base.packingPackages.upTo5Single) || {}, {
          price: valNum("pc_pk_5_single", 1200)
        }),
        upTo5Multi: Object.assign({}, (base.packingPackages && base.packingPackages.upTo5Multi) || {}, {
          price: valNum("pc_pk_5_multi", 1800)
        }),
        upTo10Single: Object.assign({}, (base.packingPackages && base.packingPackages.upTo10Single) || {}, {
          price: valNum("pc_pk_10_single", 2400)
        }),
        upTo10Multi: Object.assign({}, (base.packingPackages && base.packingPackages.upTo10Multi) || {}, {
          price: valNum("pc_pk_10_multi", 3600)
        })
      },
      cartonBox: Object.assign({}, base.cartonBox || { dimensions: "1.5 x 2 ft" }, {
        pricePerBox: valNum("pc_carton_box", 60)
      }),
      internalMaterialCosts: (() => {
        const prev = (base && base.internalMaterialCosts) || {};
        const st5 = valNum("pc_cost_stretch5kg", prev.stretchFilmRoll5Kg != null ? prev.stretchFilmRoll5Kg : 0);
        const bu5 = valNum("pc_cost_bubble5kg", prev.bubbleWrapRoll5Kg != null ? prev.bubbleWrapRoll5Kg : 0);
        return {
          stretchFilmRoll5Kg: st5,
          stretchFilmPerKg: Math.round(st5 / 5),
          bubbleWrapRoll5Kg: bu5,
          bubbleWrapPerKg: Math.round(bu5 / 5),
          foamSheet4x6: valNum("pc_cost_foam4x6", prev.foamSheet4x6 != null ? prev.foamSheet4x6 : 0),
          regularCartonBox: valNum("pc_cost_carton", prev.regularCartonBox != null ? prev.regularCartonBox : 0)
        };
      })()
    };
  }

  async function loadHistory() {
    const tbody = $("pc_historyTable");
    if (!tbody) return;
    try {
      const res = await callable("adminGetPricingHistory")({ limit: 25 });
      const items = (res && res.data && res.data.items) || [];
      if (!items.length) {
        tbody.innerHTML = '<tr class="empty-row"><td colspan="4">No pricing changes recorded yet.</td></tr>';
        return;
      }
      tbody.innerHTML = items.map((it) => {
        const dt = it.createdAtMs ? new Date(it.createdAtMs).toLocaleString("en-IN") : "—";
        const diffHtml = Array.isArray(it.changes) && it.changes.length
          ? it.changes.slice(0, 8).map((c) => `<code>${esc(c.path)}</code>: ${esc(c.before)} → <strong>${esc(c.after)}</strong>`).join("<br>") +
            (it.changes.length > 8 ? `<br><small>+${it.changes.length - 8} more</small>` : "")
          : "<span style='color:var(--text-muted)'>No field diff</span>";
        return `<tr><td>${esc(dt)}</td><td>${esc(it.updatedByEmail || it.updatedBy || "Admin")}</td><td>${esc(it.note || "—")}</td><td style="font-size:.78rem">${diffHtml}</td></tr>`;
      }).join("");
    } catch (e) {
      tbody.innerHTML = `<tr class="empty-row"><td colspan="4">Could not load history: ${esc(e && e.message)}</td></tr>`;
    }
  }

  window.loadPricingControlPanel = async function (forceReload) {
    if (!_loaded || forceReload) {
      try {
        const snap = await window._firebase.db.collection("system_config").doc("pricing").get();
        const cfg = snap.exists ? Object.assign(defaultSnapshot(), snap.data()) : defaultSnapshot();
        if (window.PackZenPricing && typeof window.PackZenPricing.applyConfig === "function") {
          window.PackZenPricing.applyConfig(cfg);
        }
        populateForm(cfg);
        _loaded = true;
      } catch (e) {
        populateForm(defaultSnapshot());
        say("⚠️ Loaded defaults: " + (e && e.message));
      }
    }
    loadHistory();
  };

  window.savePricingControlPanel = function (e) {
    if (e && e.preventDefault) e.preventDefault();
    requireAdmin(async () => {
      const btn = $("pc_saveBtn");
      const syncEl = $("pc_syncCatalog");
      const noteEl = $("pc_changeNote");
      const statusEl = $("pc_saveStatus");
      if (btn) { btn.disabled = true; btn.textContent = "Saving…"; }
      try {
        const payload = collectPayload();
        const res = await callable("adminSavePricingConfig")({
          pricing: payload,
          note: (noteEl && noteEl.value.trim()) || "Updated from Admin Pricing Center",
          syncCatalog: syncEl ? !!syncEl.checked : true
        });
        const data = (res && res.data) || {};
        if (data.config && window.PackZenPricing && typeof window.PackZenPricing.applyConfig === "function") {
          window.PackZenPricing.applyConfig(data.config);
        }
        if (data.config) populateForm(data.config);
        if (noteEl) noteEl.value = "";
        if (statusEl) statusEl.textContent = `✅ Saved (${data.changedCount || 0} field change(s), ${data.catalogSynced || 0} catalog sync(s))`;
        say("✅ Live pricing saved across website & backend!");
        loadHistory();
      } catch (err) {
        const msg = (err && err.message) || "Failed to save pricing.";
        if (statusEl) statusEl.textContent = "❌ " + msg;
        say("❌ " + msg);
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = "💾 Save & Publish Live Pricing"; }
      }
    });
  };
})();
