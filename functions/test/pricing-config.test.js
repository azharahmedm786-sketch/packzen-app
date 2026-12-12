/**
 * PackZen 3.0 — Central Admin Pricing Control & Audit History Tests
 * Run: node functions/test/pricing-config.test.js
 */
"use strict";

const assert = require("assert");
const pricingCfg = require("../pricing-config");
const PackZenPricing = require("../pricing-engine-v2");

let pass = 0;
const ok = (m) => { pass++; console.log("  PASS  " + m); };
const clone = (o) => JSON.parse(JSON.stringify(o));

function makeDb() {
  const store = {};
  const col = (n) => (store[n] = store[n] || {});
  const snap = (n, id) => ({ exists: Object.prototype.hasOwnProperty.call(col(n), id), id, data: () => clone(col(n)[id]) });
  const ref = (n, id) => ({
    _n: n, id,
    get: async () => snap(n, id),
    set: async (d) => { col(n)[id] = clone(d); },
    update: async (d) => { Object.assign(col(n)[id], clone(d)); }
  });
  return {
    store, col,
    collection: (n) => ({
      doc: (id) => ref(n, id),
      orderBy: () => ({
        limit: (k) => ({
          get: async () => ({
            docs: Object.keys(col(n)).slice(0, k).map((id) => ({ id, data: () => clone(col(n)[id]) }))
          })
        })
      })
    }),
    runTransaction: async (fn) => {
      let wrote = false;
      const writes = [];
      const tx = {
        get: async (r) => {
          if (wrote) throw new Error("FIRESTORE_READ_AFTER_WRITE");
          return snap(r._n, r.id);
        },
        set: (r, d) => { wrote = true; writes.push(() => { col(r._n)[r.id] = clone(d); }); },
        update: (r, d) => { wrote = true; writes.push(() => { Object.assign(col(r._n)[r.id], clone(d)); }); }
      };
      const out = await fn(tx);
      writes.forEach((w) => w());
      return out;
    }
  };
}

(async () => {
  console.log("\n--- PACKZEN 3.0 CENTRAL PRICING CONFIG TESTS ---\n");

  const db = makeDb();
  db.col("packages")["digital-starter"] = { name: "Starter", categoryId: "digital", basePrice: 7999, isActive: true };
  db.col("packages")["packing-basic"] = { name: "Basic", categoryId: "packing", basePrice: 20, isActive: true };

  // 1. Unauthorized save rejected
  await assert.rejects(
    pricingCfg.handleSavePricingConfig({ pricing: { minimumFare: 1500 } }, { auth: { uid: "cust1" } }, {
      db, isAdmin: async () => false, serverTimestamp: () => "TS", now: () => 1000
    }),
    (e) => e.code === "permission-denied"
  );
  ok("non-admin blocked from modifying system_config/pricing");

  // 2. Admin save updates system_config/pricing, writes pricing_history audit row, and syncs catalog packages
  const saved = await pricingCfg.handleSavePricingConfig({
    pricing: {
      minimumFare: 2100,
      payment: { advancePercent: 20, fullPaymentDiscount: 250 },
      vehicles: { tata_ace: { baseFare: 1650 } },
      packagingTiers: { basic: { ratePerUnit: 25 } },
      digital: { starter: 8499 },
      storage: { pricePerDay: 300 }
    },
    note: "Diwali tariff update",
    syncCatalog: true
  }, { auth: { uid: "adm1", token: { email: "azharahmedm786@gmail.com" } } }, {
    db, isAdmin: async () => true, serverTimestamp: () => "TS", now: () => 1760000000000
  });

  assert.strictEqual(saved.ok, true);
  assert.ok(saved.changedCount >= 5);
  assert.strictEqual(saved.catalogSynced, 2, "synced packing-basic and digital-starter");
  assert.strictEqual(db.col("packages")["digital-starter"].basePrice, 8499);
  assert.strictEqual(db.col("packages")["packing-basic"].basePrice, 25);
  assert.strictEqual(Object.keys(db.col("pricing_history")).length, 1);
  ok("adminSavePricingConfig saves atomically, creates audit trail & syncs matching packages");

  // 3. Pricing engine reflects updated config including storage charge
  const loaded = await pricingCfg.loadPricingConfig(db, { bypassCache: true });
  const q = PackZenPricing.calculateQuote({
    pickup: "A", drop: "B", km: 5, vehicleId: "tata_ace",
    furniture: {}, cartonQty: 0, storageNeeded: true, storageDays: 3
  }, loaded);
  assert.strictEqual(q.valid, true);
  assert.strictEqual(q.breakdown.storageCharge, 900, "3 days * ₹300/day = ₹900");
  assert.strictEqual(q.paymentOptions.advancePercent, 20);
  ok("PackZenPricing computes live config + storageCharge accurately");

  // 4. History endpoint returns saved audit log
  const hist = await pricingCfg.handleGetPricingHistory({}, { auth: { uid: "adm1" } }, { db, isAdmin: async () => true });
  assert.strictEqual(hist.items.length, 1);
  assert.strictEqual(hist.items[0].note, "Diwali tariff update");
  ok("adminGetPricingHistory returns audit log");

  // 5. Cross-field validation: reject invalid weekdaySaver & paymentBounds ranges cleanly
  assert.throws(
    () => pricingCfg.normalizePricingConfig({ offers: { weekdaySaver: { fromDate: 26, toDate: 4 } } }),
    (e) => e instanceof pricingCfg.PricingConfigError && e.code === "invalid-argument"
  );
  await assert.rejects(
    pricingCfg.handleSavePricingConfig(
      { pricing: { offers: { weekdaySaver: { fromDate: 20, toDate: 10 } } } },
      { auth: { uid: "adm1", token: { email: "azharahmedm786@gmail.com" } } },
      { db, isAdmin: async () => true, serverTimestamp: () => "TS", now: () => 1760000001000 }
    ),
    (e) => e && e.code === "invalid-argument"
  );
  assert.throws(
    () => pricingCfg.normalizePricingConfig({ paymentBounds: { minAdvance: 199, minFull: 15000, maxOnlineAmount: 5000 } }),
    (e) => e instanceof pricingCfg.PricingConfigError && e.code === "invalid-argument"
  );
  await assert.rejects(
    pricingCfg.handleSavePricingConfig(
      { pricing: { paymentBounds: { minFull: 25000, maxOnlineAmount: 10000 } } },
      { auth: { uid: "adm1", token: { email: "azharahmedm786@gmail.com" } } },
      { db, isAdmin: async () => true, serverTimestamp: () => "TS", now: () => 1760000002000 }
    ),
    (e) => e && e.code === "invalid-argument"
  );
  // Positive boundary check (valid inclusive dates & bounds + preserves existing safe numeric clamping)
  const validNorm = pricingCfg.normalizePricingConfig({
    minimumFare: -50, // clamped back to default
    offers: { weekdaySaver: { fromDate: 10, toDate: 10 } },
    paymentBounds: { minAdvance: 500, minFull: 5000, maxOnlineAmount: 5000 }
  });
  assert.strictEqual(validNorm.minimumFare, 1999);
  assert.strictEqual(validNorm.offers.weekdaySaver.fromDate, 10);
  assert.strictEqual(validNorm.paymentBounds.minFull, 5000);
  ok("cross-field validation rejects fromDate>toDate and minFull>maxOnlineAmount with invalid-argument while keeping valid ranges & safe clamps");

  // Restore defaults cleanly so downstream in-process requires see default config
  PackZenPricing.applyConfig(null);
  pricingCfg.invalidatePricingCache();

  console.log(`\npricing-config: ${pass} passed, 0 failed\n`);
})().catch((e) => {
  console.error("FAIL:", e);
  process.exit(1);
});
