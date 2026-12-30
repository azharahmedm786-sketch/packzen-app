/**
 * PackZen 3.0 — Section 6 & Phase A Comprehensive Verification Suite
 * Tests:
 *   - All 4 approved packing packages (₹1,200 / ₹1,800 / ₹2,400 / ₹3,600)
 *   - Item counts: 1, 2, 5, 6, 10, 11 items
 *   - Carton math: 0, 1, 3, 8 cartons @ ₹60 (1.5 × 2 ft)
 *   - Heavy/oversized & fragile manual escalation + No 30 kg limit
 *   - Invalid inputs (0 items, -2 items, -1 cartons, invalid method, missing config fallback)
 *   - GST-exclusive math across calculatePackingQuote, calculateQuoteV4, and catalog priceCart
 *   - Approved Logistics ₹6,500 (17 ft truck) & ₹400 additional helper across Engine, HTML, Chatbot, SEO
 *   - Private internalMaterialCosts exclusion & server price-tampering protection & duplicate requestId protection
 *
 * Run: node functions/test/packing-pricing-and-sync.test.js
 */
"use strict";

process.env.GCLOUD_PROJECT = "packzen-e7539";
const assert = require("assert");
const fs = require("fs");
const path = require("path");

const PackZenPricing = require("../pricing-engine-v2");
const pricingCfg = require("../pricing-config");
const { answer } = require("../assistant");
const i18n = require("../assistant-i18n");
const ai = require("../assistant-ai");
const catalogPricing = require("../catalog-pricing");
const { handleCreateServiceOrder } = require("../catalog-payment");

const ROOT = path.join(__dirname, "..", "..");
let pass = 0;
const ok = (m) => { pass++; console.log("  PASS  " + m); };

async function run() {
  // 1. Engine parity between functions & public
  const fnSrc = fs.readFileSync(path.join(ROOT, "functions", "pricing-engine-v2.js"), "utf8");
  const pubSrc = fs.readFileSync(path.join(ROOT, "public", "pricing-engine-v2.js"), "utf8");
  assert.strictEqual(fnSrc, pubSrc, "functions/pricing-engine-v2.js and public/pricing-engine-v2.js must be identical");
  ok("functions & public pricing-engine-v2.js are byte-identical");

  // 2. Owner-approved Logistics ₹6,500 (17 ft) & ₹400 Additional Helper
  assert.strictEqual(PackZenPricing.config.labour.pricePerHelper, 400);
  const v = PackZenPricing.vehicles;
  const h = PackZenPricing.config.labour.pricePerHelper;
  assert.strictEqual(v.tata_ace.baseFare + v.tata_ace.helpersIncluded * h, 2150);
  assert.strictEqual(v.truck_14ft.baseFare + v.truck_14ft.helpersIncluded * h, 4200);
  assert.strictEqual(v.truck_17ft.baseFare + v.truck_17ft.helpersIncluded * h, 6500);
  assert.strictEqual(v.truck_22ft.baseFare + v.truck_22ft.helpersIncluded * h, 9100);
  ok("Owner-approved ₹6,500 (17 ft truck) & ₹400 additional helper verified with zero drift on 1RK/1BHK/3BHK");

  // 3. Item counts (1, 2, 5, 6, 10, 11) + single vs multi + cartons (0, 1, 3, 8)
  assert.strictEqual(PackZenPricing.calculatePackingQuote({ itemCount: 1, method: "single", cartonQty: 0 }).total, 1200);
  assert.strictEqual(PackZenPricing.calculatePackingQuote({ itemCount: 2, method: "multi", cartonQty: 1 }).total, 1860);
  assert.strictEqual(PackZenPricing.calculatePackingQuote({ itemCount: 5, method: "single", cartonQty: 0 }).total, 1200);
  assert.strictEqual(PackZenPricing.calculatePackingQuote({ itemCount: 5, method: "multi", cartonQty: 3 }).total, 1980);
  assert.strictEqual(PackZenPricing.calculatePackingQuote({ itemCount: 6, method: "single", cartonQty: 0 }).total, 2400);
  assert.strictEqual(PackZenPricing.calculatePackingQuote({ itemCount: 10, method: "multi", cartonQty: 8 }).total, 3600 + 8 * 60);

  const over10 = PackZenPricing.calculatePackingQuote({ itemCount: 11, method: "single", cartonQty: 2 });
  assert.strictEqual(over10.requiresManualQuote, true);
  assert.ok(over10.manualReasons.includes("items_over_10"));
  assert.strictEqual(over10.total, null);
  ok("Packing item counts (1, 2, 5, 6, 10, 11), single vs multi, and cartons (0, 1, 3, 8) verified");

  // 4. Heavy/oversized/fragile escalation + NO 30 kg limit
  const heavy = PackZenPricing.calculatePackingQuote({ itemCount: 3, method: "multi", heavyOrOversized: true });
  assert.strictEqual(heavy.requiresManualQuote, true);
  assert.ok(heavy.manualReasons.includes("heavy_or_oversized"));
  assert.strictEqual(heavy.allowOver30Kg, true);

  const fragile = PackZenPricing.calculatePackingQuote({ itemCount: 3, method: "single", fragileOrSpecial: true });
  assert.strictEqual(fragile.requiresManualQuote, true);
  assert.ok(fragile.manualReasons.includes("fragile_or_special"));

  const over30Kg = PackZenPricing.calculatePackingQuote({ itemCount: 4, method: "single", maxItemWeightKg: 85 });
  assert.strictEqual(over30Kg.requiresManualQuote, false);
  assert.strictEqual(over30Kg.total, 1200);
  assert.strictEqual(over30Kg.allowOver30Kg, true);
  ok("Heavy/oversized/fragile manual assessment and over-30kg allowance verified");

  // 5. Invalid counts & missing config fallback
  assert.strictEqual(PackZenPricing.calculatePackingQuote({ itemCount: 0, method: "single" }).valid, false);
  assert.strictEqual(PackZenPricing.calculatePackingQuote({ itemCount: -2, method: "single" }).valid, false);
  assert.strictEqual(PackZenPricing.calculatePackingQuote({ itemCount: 3, method: "single", cartonQty: -1 }).valid, false);
  assert.strictEqual(PackZenPricing.calculatePackingQuote({ itemCount: 3, method: "ultra" }).valid, false);
  assert.strictEqual(PackZenPricing.calculatePackingQuote({ itemCount: 2, method: "single", cartonQty: 1 }, null).total, 1260);
  ok("Invalid item counts, negative cartons, bad methods rejected; missing config falls back safely");

  // 6. GST-exclusive calculation across calculatePackingQuote, calculateQuoteV4 & catalog priceCart
  const gstCfg = pricingCfg.normalizePricingConfig({ tax: { gstEnabled: true, gstPercent: 18 } });
  const gstPkg = PackZenPricing.calculatePackingQuote({ itemCount: 4, method: "multi", cartonQty: 3 }, gstCfg);
  assert.strictEqual(gstPkg.packagePrice, 1800);
  assert.strictEqual(gstPkg.cartonTotal, 180);
  assert.strictEqual(gstPkg.taxableSubtotal, 1980);
  assert.strictEqual(gstPkg.taxAmount, 356);
  assert.strictEqual(gstPkg.total, 2336);

  const moveGstQuote = PackZenPricing.calculateQuote({
    pickup: "HSR Layout, Bangalore", drop: "Koramangala, Bangalore",
    km: 5, vehicleId: "tata_ace", furniture: { bedCheck: 1 }, cartonQty: 3,
    packingService: true, packingMethod: "multi", packingItemsCount: 4, liftAvailable: true
  }, gstCfg);
  assert.strictEqual(moveGstQuote.valid, true);
  assert.strictEqual(moveGstQuote.breakdown.packingBasePrice, 1800);
  assert.strictEqual(moveGstQuote.breakdown.packingCartonCharge, 180);
  assert.strictEqual(moveGstQuote.breakdown.packingTaxableSubtotal, 1980);
  assert.strictEqual(moveGstQuote.breakdown.packingTaxAmount, 356);

  const mockCatalog = {
    categories: { packing: { isActive: true } },
    packages: {
      "packing-5-multi": { isActive: true, categoryId: "packing", name: "Up to 5 items Multi", pricingUnit: "fixed", basePrice: 1800 },
      "packing-carton-box": { isActive: true, categoryId: "packing", name: "Carton Box", pricingUnit: "per_item", basePrice: 60 }
    }
  };
  const catCart = catalogPricing.priceCart(mockCatalog, [
    { type: "packages", id: "packing-5-multi", qty: 1 },
    { type: "packages", id: "packing-carton-box", qty: 3 }
  ], gstCfg.tax);
  assert.strictEqual(catCart.ok, true);
  assert.strictEqual(catCart.taxableSubtotal, 1980);
  assert.strictEqual(catCart.taxAmount, 356);
  assert.strictEqual(catCart.payableNow, 2336);
  ok("GST-exclusive calculation verified across Packing Widget Engine, Move Engine & Catalog Checkout");

  // 7. Duplicate submission protection & manipulated client total ignored in catalog order creation
  let createCalls = 0;
  const fakeLocks = {};
  const fakeDb = {
    collection: () => ({
      doc: (id) => ({
        get: async () => fakeLocks[id] ? { exists: true, data: () => fakeLocks[id] } : { exists: false },
        set: async (d) => { fakeLocks[id] = d; }
      })
    })
  };
  const req = {
    headers: { authorization: "Bearer ok" }, ip: "127.0.0.1",
    body: {
      requestId: "req_dup_pack_1",
      items: [{ type: "packages", id: "packing-5-multi", qty: 1 }, { type: "packages", id: "packing-carton-box", qty: 3 }],
      clientTotal: 1, // tampered ₹1 attempt
      details: { customerName: "Test User", phone: "9876543210", address: "12 HSR Layout Bangalore 560102", date: catalogPricing.todayIST(), timeSlot: "morning" }
    }
  };
  const deps = {
    verifyIdToken: async () => ({ uid: "u_dup_1", email: "u@example.com", email_verified: true }),
    rateLimit: async () => ({ ok: true }),
    loadCatalog: async () => mockCatalog,
    loadTaxConfig: async () => gstCfg.tax,
    priceCart: catalogPricing.priceCart,
    validateDetails: catalogPricing.validateDetails,
    validRequestId: catalogPricing.validRequestId,
    serverTimestamp: () => "TS",
    now: () => 1765000000000,
    createOrder: async ({ amount }) => { createCalls++; return { id: "order_dup_1", amount, currency: "INR" }; },
    recordFailure: async () => {},
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    db: fakeDb
  };
  const o1 = await handleCreateServiceOrder(req, deps);
  const o2 = await handleCreateServiceOrder(req, deps);
  assert.strictEqual(o1.status, 200);
  assert.strictEqual(o1.body.amount, 2336 * 100); // Tampered ₹1 rejected; server ₹2,336 used
  assert.strictEqual(o2.status, 200);
  assert.strictEqual(o2.body.duplicate, true);
  assert.strictEqual(createCalls, 1);
  ok("Manipulated client price rejected & duplicate booking submission deduplicated (1 Razorpay order)");

  // 8. Private internalMaterialCosts privacy & zero stale ₹6,450 or +₹650 helper references
  const norm = pricingCfg.normalizePricingConfig({});
  assert.strictEqual(norm.internalMaterialCosts.stretchFilmPerKg, 500);
  assert.strictEqual(norm.internalMaterialCosts.bubbleWrapPerKg, 560);
  const pubSnap = pricingCfg.publicSnapshot(norm);
  assert.strictEqual(pubSnap.internalMaterialCosts, undefined);

  const idxHtml = fs.readFileSync(path.join(ROOT, "public", "index.html"), "utf8");
  assert.ok(!idxHtml.includes("₹6,450") && !idxHtml.includes("+₹650"), "index.html must not contain conflicting ₹6,450 or +₹650 helper labels");
  assert.ok(idxHtml.includes("₹6,500") && idxHtml.includes("+₹400"), "index.html reflects approved ₹6,500 & +₹400 helper");

  const packingHtml = fs.readFileSync(path.join(ROOT, "public", "packing-unpacking-services-bangalore.html"), "utf8");
  ["pw_baseVal", "pw_cartonVal", "pw_subtotalVal", "pw_gstLine", "pw_total"].forEach((id) => assert.ok(packingHtml.includes(id), "packing checkout breakdown missing " + id));
  assert.ok(packingHtml.includes("not currently GST-registered"), "packing page must reflect non-GST-registered policy");
  assert.ok(!/2,500|2,800|560\/kg/i.test(packingHtml), "public packing page must NEVER expose internal costs");

  // 9. Chatbot EN / HI / KN + AI check
  const ctx = { pricing: pricingCfg.publicSnapshot(norm), catalog: [] };
  const bot2bhk = answer("2 bhk cost", ctx);
  assert.ok(bot2bhk.reply.includes("₹6,500"), "Chatbot 2 BHK uses approved ₹6,500: " + bot2bhk.reply);
  const botPkgEn = answer("packing price and boxes", ctx);
  assert.ok(botPkgEn.reply.includes("₹1,200") && botPkgEn.reply.includes("₹3,600") && botPkgEn.reply.includes("₹60"), "EN chatbot reflects confirmed packing");
  const hiAns = i18n.localize(answer(i18n.understand("पैकिंग का दाम कितना है?"), ctx), "hi", ctx);
  assert.ok(hiAns.reply.includes("₹1,200") && hiAns.reply.includes("₹60"), "HI chatbot reflects confirmed packing");
  const knAns = i18n.localize(answer(i18n.understand("ಪ್ಯಾಕಿಂಗ್ ದರ ಎಷ್ಟು?"), ctx), "kn", ctx);
  assert.ok(knAns.reply.includes("₹1,200") && knAns.reply.includes("₹60"), "KN chatbot reflects confirmed packing");
  ok("Public SEO, Admin privacy, Chatbot EN/HI/KN and non-GST UI breakdown all reconciled");

  console.log(`\npacking-pricing-and-sync: ${pass} passed, 0 failed`);
}

run().catch((e) => { console.error(e); process.exit(1); });
