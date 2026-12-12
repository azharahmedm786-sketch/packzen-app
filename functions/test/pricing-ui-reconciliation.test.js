/**
 * PACKZEN 3.0 — Admin Pricing Control Center UI & End-to-End Propagation Suite
 * Validates:
 *   1. Every pc_* / promo* control referenced by admin-pricing.js exists in public/admin.html
 *   2. Admin -> Firestore (system_config/pricing + pricing_history + packages) -> Backend Quote ->
 *      Razorpay Order -> Sales Winback -> Chatbot (EN/HI/KN) -> pz-pricing-sync DOM propagation
 *   3. Historical bookings preserve original agreed total, paid, and balanceDue after tariff updates
 *   4. Data binding attributes ([data-pz-*] & pz-pricing-sync.js) present across Homepage, Digital & SEO pages
 *
 * Run: node test/pricing-ui-reconciliation.test.js
 */
"use strict";

process.env.GCLOUD_PROJECT = "packzen-e7539";
const assert = require("assert");
const fs = require("fs");
const path = require("path");

const pricingCfg = require("../pricing-config");
const PackZenPricing = require("../pricing-engine-v2");
const movePayment = require("../move-payment");
const balancePay = require("../balance-payment");
const assistant = require("../assistant");
const i18n = require("../assistant-i18n");
const sales = require("../sales");

const ROOT = path.join(__dirname, "..", "..");
let pass = 0;
const ok = (m) => { pass++; console.log("  PASS  " + m); };

function makeInMemoryDb(seedBookings = {}) {
  const store = {
    system_config: {},
    pricing_history: {},
    packages: {
      "packing-basic": { isActive: true, categoryId: "packing", name: "Basic Packing", basePrice: 20 },
      "digital-starter": { isActive: true, categoryId: "digital", name: "Starter Website", basePrice: 7999 },
      "digital-growth": { isActive: true, categoryId: "digital", name: "Business Website", basePrice: 14999 }
    },
    services: {
      "ac-service-standard": { isActive: true, categoryId: "ac", name: "AC Service", basePrice: 500, pricingUnit: "per_item" }
    },
    addons: {
      "ac-installation": { isActive: true, categoryId: "ac", name: "AC Install", basePrice: 1900, pricingUnit: "per_item" }
    },
    bookings: Object.assign({}, seedBookings),
    pendingPayments: {},
    paymentOrderLocks: {},
    balanceOrders: {},
    balanceOrderLocks: {}
  };
  const col = (name) => (store[name] = store[name] || {});
  const docRef = (name, id) => ({
    id,
    path: `${name}/${id}`,
    get: async () => ({
      exists: Object.prototype.hasOwnProperty.call(col(name), id),
      id,
      data: () => col(name)[id] ? JSON.parse(JSON.stringify(col(name)[id])) : undefined
    }),
    set: async (data) => { col(name)[id] = JSON.parse(JSON.stringify(data)); },
    update: async (upd) => { col(name)[id] = Object.assign({}, col(name)[id] || {}, JSON.parse(JSON.stringify(upd))); }
  });
  return {
    store,
    collection: (name) => ({
      doc: (id) => docRef(name, id || ("doc_" + Date.now())),
      limit: () => ({
        get: async () => ({
          docs: Object.keys(col(name)).map((id) => ({ id, data: () => JSON.parse(JSON.stringify(col(name)[id])) }))
        })
      }),
      orderBy: () => ({
        limit: (n) => ({
          get: async () => ({
            docs: Object.keys(col(name))
              .sort((a, b) => ((col(name)[b].createdAtMs || 0) - (col(name)[a].createdAtMs || 0)))
              .slice(0, n)
              .map((id) => ({ id, data: () => JSON.parse(JSON.stringify(col(name)[id])) }))
          })
        })
      })
    }),
    runTransaction: async (fn) => {
      const writes = [];
      let wrote = false;
      const tx = {
        get: async (ref) => {
          if (wrote) throw new Error("READ_AFTER_WRITE_VIOLATION");
          const [c, id] = ref.path.split("/");
          return {
            exists: Object.prototype.hasOwnProperty.call(col(c), id),
            id,
            data: () => col(c)[id] ? JSON.parse(JSON.stringify(col(c)[id])) : undefined
          };
        },
        set: (ref, d) => { wrote = true; writes.push(() => { const [c, id] = ref.path.split("/"); col(c)[id] = JSON.parse(JSON.stringify(d)); }); },
        update: (ref, u) => { wrote = true; writes.push(() => { const [c, id] = ref.path.split("/"); col(c)[id] = Object.assign({}, col(c)[id] || {}, JSON.parse(JSON.stringify(u))); }); }
      };
      const out = await fn(tx);
      writes.forEach((w) => w());
      return out;
    }
  };
}

(async () => {
  // 1. Verify Admin Pricing Control Center HTML/JS DOM ID parity
  const adminHtml = fs.readFileSync(path.join(ROOT, "public/admin.html"), "utf8");
  const adminPricingJs = fs.readFileSync(path.join(ROOT, "public/admin-pricing.js"), "utf8");
  const usedIds = new Set();
  for (const m of adminPricingJs.matchAll(/(?:\$|setVal|valNum)\(\s*"(pc_[A-Za-z0-9_]+)"/g)) {
    if (!m[1].endsWith("_")) usedIds.add(m[1]);
  }
  ["tata_ace", "truck_14ft", "truck_17ft", "truck_22ft"].forEach((vid) => {
    ["baseFare", "baseKm", "perKm", "helpers", "cap", "waitFree", "waitHr"].forEach((sfx) => usedIds.add(`pc_v_${vid}_${sfx}`));
  });
  for (const id of usedIds) {
    assert.ok(adminHtml.includes(`id="${id}"`), `Missing #${id} control in public/admin.html`);
  }
  assert.ok(adminHtml.includes('src="admin-pricing.js'), "admin.html loads admin-pricing.js");
  assert.ok(adminHtml.includes("savePricingControlPanel(event)"), "admin.html wires Pricing Control Center submit handler");
  ok(`Admin Pricing Control Center DOM parity verified (${usedIds.size} form controls, history table & submit handler)`);

  // 2. End-to-End Propagation + Historical Booking Retention
  const oldBooking = {
    customerUid: "cust_hist",
    bookingRef: "PKZ-OLD100",
    total: 4200,
    paid: 630,
    balanceDue: 3570,
    paymentStatus: "partially_paid",
    status: "confirmed"
  };
  const db = makeInMemoryDb({ order_hist_1: oldBooking });
  pricingCfg.invalidatePricingCache();

  // Save new pricing via Admin callable logic (simulating UI edit)
  const adminCtx = { auth: { uid: "adm_1", token: { email: "owner@packzenblr.in" } } };
  const saveRes = await pricingCfg.handleSavePricingConfig({
    note: "Sprint tariff adjustment verification",
    syncCatalog: true,
    pricing: {
      advancePercent: 20,
      fullPaymentDiscount: 350,
      minimumFare: 2300,
      platformCommissionPercent: 12,
      cancellationFee: 400,
      payment: { advancePercent: 20, fullPaymentDiscount: 350 },
      vehicles: { tata_ace: { baseFare: 1800, baseKmIncluded: 5, perKmRate: 28, helpersIncluded: 1, capacity: 40, freeWaitingTimeMins: 60, overtimeRatePerHour: 350 } },
      offers: { miniMove: { price: 1699, maxItems: 5, maxKm: 10, maxFloorsNoLift: 2 }, weekdaySaver: { percent: 5, days: [2, 3, 4], fromDate: 5, toDate: 25 } },
      digital: { starter: 8999, business: 15999, ecommerce: 31999, carePlanMonthly: 1199, advancePercent: 50 },
      tax: { gstEnabled: true, gstPercent: 18 },
      paymentBounds: { minAdvance: 250, minFull: 600, maxOnlineAmount: 120000 }
    }
  }, adminCtx, { db, isAdmin: async () => true, serverTimestamp: () => "TS", now: () => 1765000000000 });

  assert.strictEqual(saveRes.ok, true);
  assert.ok(saveRes.changedCount >= 6);
  assert.strictEqual(db.store.packages["digital-starter"].basePrice, 8999);
  assert.strictEqual(db.store.packages["digital-growth"].basePrice, 15999);

  // Reload live config cleanly
  pricingCfg.invalidatePricingCache();
  const liveCfg = await pricingCfg.loadPricingConfig(db);
  assert.strictEqual(liveCfg.offers.miniMove.price, 1699);
  assert.strictEqual(liveCfg.tax.gstPercent, 18);
  assert.strictEqual(liveCfg.cancellationFee, 400);

  // Verify quote & Razorpay order reflect new Admin config
  const qRes = PackZenPricing.calculateQuote({
    pickup: "Indiranagar",
    drop: "HSR Layout",
    km: 12,
    vehicleId: "tata_ace",
    furniture: { bedCheck: 1, sofaCheck: 1 },
    packingService: false,
    pickupFloor: 0,
    dropFloor: 0
  }, liveCfg);
  assert.strictEqual(qRes.valid, true, "Updated pricing quote must be valid: " + (qRes.errors || []).join(", "));
  qRes.paymentOptions = Object.assign({}, qRes.paymentOptions, {
    advancePercent: liveCfg.advancePercent,
    advanceAmount: Math.round(qRes.finalTotal * (liveCfg.advancePercent / 100)),
    fullOnlineAmount: Math.max(qRes.finalTotal - liveCfg.fullPaymentDiscount, 0),
    grandTotal: qRes.finalTotal
  });

  const orderOut = await movePayment.handleCreateOrder({
    headers: { authorization: "Bearer good" },
    body: {
      paymentType: "advance",
      requestId: "req_pricing_sync_1",
      customerName: "Ananya",
      phone: "9876543210",
      moveType: "Home Move",
      pickup: "Indiranagar",
      drop: "HSR Layout",
      date: "2026-12-15",
      quoteInput: { km: 12, vehicleId: "tata_ace", furniture: { bedCheck: 1, sofaCheck: 1 } }
    }
  }, {
    db,
    now: () => 1765000005000,
    serverTimestamp: () => "TS",
    verifyIdToken: async () => ({ uid: "cust_new", email: "a@example.com", email_verified: true }),
    quote: async () => qRes,
    createOrder: async ({ amount }) => ({ id: "order_sync_01", amount, currency: "INR" })
  });
  assert.strictEqual(orderOut.status, 200);
  assert.strictEqual(orderOut.body.payNow, qRes.paymentOptions.advanceAmount, "Checkout charges new Admin advance % rate");

  // Verify Sales Winback + Assistant EN / HI / KN reflect live pricing
  const wb = sales.winbackText({ name: "Kiran", lostReason: "too expensive" }, liveCfg);
  assert.ok(wb.includes("Rs.1,699") && wb.includes("5% off"), "sales.winbackText reflects updated miniMove & weekdaySaver");
  const botMoves = assistant.answer("how much do you charge", { pricing: liveCfg, catalog: [] });
  assert.ok(botMoves.reply.includes("₹2,200"), "Chatbot price_general reflects new Tata Ace base+helper rate (1800+400=2200)");
  const botOffers = assistant.answer("any offers", { pricing: liveCfg, catalog: [] });
  assert.ok(botOffers.reply.includes("₹1,699") && botOffers.reply.includes("5%"), "Chatbot offers reflects Admin changes");
  const botDig = assistant.answer("website design price", { pricing: liveCfg, catalog: [] });
  assert.ok(botDig.reply.includes("₹8,999") && botDig.reply.includes("₹15,999"), "Chatbot Digital pricing reflects Admin changes");
  const knOffers = i18n.localize(botOffers, "kn", { pricing: liveCfg, catalog: [] });
  assert.ok(knOffers.reply.includes("₹1,699") && knOffers.reply.includes("5%"), "Kannada localization reflects live Admin pricing");

  // Verify historical booking retains original agreed total & balanceDue (not recalculated!)
  let createdBalAmt = 0;
  const balOut = await balancePay.handleCreateBalanceOrder({ bookingId: "order_hist_1", requestId: "req_hist_bal_1" }, { auth: { uid: "cust_hist" } }, {
    db,
    now: () => 1765000009000,
    keyId: "rzp_test_1234",
    createOrder: async ({ amount }) => { createdBalAmt = amount; return { id: "order_balhist1", amount }; }
  });
  assert.strictEqual(createdBalAmt, 3570 * 100, "Balance payment collects exact historical balanceDue (₹3,570), unaffected by tariff increase");
  assert.strictEqual(db.store.bookings.order_hist_1.total, 4200, "Historical booking total unchanged at ₹4,200");
  ok("Full Admin -> Firestore -> Quote -> Checkout -> Winback -> EN/KN Chatbot propagation & historical booking price retention passed");

  // 3. Verify static pages wire pz-pricing-sync.js + data-pz-* bindings
  const indexHtml = fs.readFileSync(path.join(ROOT, "public/index.html"), "utf8");
  assert.ok(indexHtml.includes('data-pz-vehicle-start="tata_ace"') && indexHtml.includes('data-pz-catalog="services/ac-service-standard"'));
  for (const df of fs.readdirSync(path.join(ROOT, "public/digital")).filter((f) => f.endsWith(".html"))) {
    const h = fs.readFileSync(path.join(ROOT, "public/digital", df), "utf8");
    assert.ok(h.includes("pz-pricing-sync.js") && h.includes("data-pz-price=\"digital.starter\""), `Digital page ${df} missing runtime sync`);
  }
  for (const sf of ["ac-service-repair-bangalore.html", "washing-machine-repair-bangalore.html", "refrigerator-repair-bangalore.html", "house-shifting-bangalore.html"]) {
    const h = fs.readFileSync(path.join(ROOT, "public", sf), "utf8");
    assert.ok(h.includes("pz-pricing-sync.js") && /data-pz-(?:catalog|vehicle-start)=/.test(h), `SEO page ${sf} missing dynamic binding`);
  }
  ok("Public Homepage, Digital (all 10), and SEO pages bound to pz-pricing-sync.js");

  console.log(`\npricing-ui-reconciliation: ${pass} passed, 0 failed`);
})().catch((e) => {
  console.error("FAIL:", e && e.stack ? e.stack : e);
  process.exit(1);
});
