const assert = require("assert");
const fs = require("fs");
const path = require("path");

// Mock window and document for browser-compatible UMD loading
global.window = {};
global.document = {
  getElementById: () => null,
};

const enginePath = path.join(__dirname, "..", "public", "pricing-engine-v2.js");
const code = fs.readFileSync(enginePath, "utf8");
eval(code);

let failures = 0;
function test(name, input, expectedFn) {
  const result = window.PackZenPricing.calculateQuote(input);
  if (!result.valid) {
    failures++;
    console.error(`❌ ${name} failed. Errors:`, result.errors);
    return;
  }
  const pass = expectedFn(result);
  if (pass) {
    console.log(`✅ ${name} passed.`);
  } else {
    failures++;
    console.error(`❌ ${name} failed. Result:`, JSON.stringify(result.breakdown, null, 2));
  }
}

// Verify customer-facing starting prices match V4 baseFare + included helpers
const v = window.PackZenPricing.vehicles;
const cfg = window.PackZenPricing.config;
assert.strictEqual(v.tata_ace.baseFare + v.tata_ace.helpersIncluded * cfg.labour.pricePerHelper, 2150);
assert.strictEqual(v.truck_14ft.baseFare + v.truck_14ft.helpersIncluded * cfg.labour.pricePerHelper, 4200);
assert.strictEqual(v.truck_17ft.baseFare + v.truck_17ft.helpersIncluded * cfg.labour.pricePerHelper, 6500);
assert.strictEqual(v.truck_22ft.baseFare + v.truck_22ft.helpersIncluded * cfg.labour.pricePerHelper, 9100);
console.log("✅ Base vehicle starting prices match customer-facing cards (₹2,150 / ₹4,200 / ₹6,500 / ₹9,100).");

// Case 1: 1RK Move (Tata Ace, 15 km, no lift, packing included)
// Units: bed(8) + fridge(8) + wm(6) + cartons(5) = 27 <= 40 (tata_ace)
// Base: 1750 | Extra km: (15 - 5) * 24 = 240 | Labour: 1 * 400 = 400
// Floor: 2 * 300 (withoutLift) = 600 | Packing: 27 * 20 = 540
// Grand total = 1750 + 240 + 400 + 600 + 540 = 3530
test("1RK Move (V4)", {
  pickup: "Indiranagar", drop: "HSR Layout", km: 15,
  vehicleId: "tata_ace",
  furniture: { bedCheck: 1, fridgeCheck: 1, wmCheck: 1 },
  cartonQty: 5,
  pickupFloor: 1, dropFloor: 1, liftAvailable: false,
  packingService: true,
  moveType: "home", extraHelpers: 0,
}, (r) => {
  return r.breakdown.vehicleId === "tata_ace" &&
    r.breakdown.baseFare === 1750 &&
    r.breakdown.distanceCharge === 240 &&
    r.breakdown.labourCharge === 400 &&
    r.breakdown.floorCharge === 600 &&
    r.breakdown.packingCharge === 540 &&
    r.breakdown.grandTotal === 3530 &&
    r.paymentOptions.advancePercent === 15 &&
    r.paymentOptions.advanceAmount === Math.round(3530 * 0.15);
});

// Case 2: 2BHK Move (14ft Truck, 20 km, passenger lift + heavy items, +1 helper, packing included)
// Units: 2*8 + 2*15 + 10 + 8 + 10 = 74 <= 80 (truck_14ft); heavyItemCount = 6
// Base: 3400 | Extra km: (20 - 5) * 32 = 480 | Labour: (2 + 1) * 400 = 1200
// Floor: 5 * 100 (withLift) + 5 * 180 (heavyStairSurcharge) = 1400 | Packing: 74 * 20 = 1480
// Grand total = 3400 + 480 + 1200 + 1400 + 1480 = 7960
test("2BHK Move (V4)", {
  pickup: "Koramangala", drop: "Whitefield", km: 20,
  vehicleId: "truck_14ft",
  furniture: { bedCheck: 2, wardrobeCheck: 2, sofaCheck: 1, fridgeCheck: 1 },
  cartonQty: 10,
  pickupFloor: 2, dropFloor: 3, liftAvailable: true,
  packingService: true,
  moveType: "home", extraHelpers: 1,
}, (r) => {
  return r.breakdown.vehicleId === "truck_14ft" &&
    r.breakdown.baseFare === 3400 &&
    r.breakdown.distanceCharge === 480 &&
    r.breakdown.labourCharge === 1200 &&
    r.breakdown.floorCharge === 1400 &&
    r.breakdown.packingCharge === 1480 &&
    r.breakdown.grandTotal === 7960 &&
    r.paymentOptions.advancePercent === 15 &&
    r.paymentOptions.advanceAmount === Math.round(7960 * 0.15);
});

if (failures > 0) {
  console.error(`\n❌ Pricing regression failed: ${failures} case(s).`);
  process.exit(1);
}
console.log("\nAll V4 pricing regression checks passed.");
