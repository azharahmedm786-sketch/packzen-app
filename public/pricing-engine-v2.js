/**
 * ============================================================
 * PackZen — Pricing Engine v4.2.0 (Hardened, Universal Export)
 * ============================================================
 * Features:
 * - Real-world market-calibrated vehicle base fares
 * - Vehicle-specific per-KM rates & distance slabs
 * - Zone, traffic density, night shift & highway/interstate factors
 * - Specialized trade services (AC, Carpenter, Electrician, Crane, TV Mount)
 * - Packaging quality tiers (Standard, Premium Bubble, Wooden Crating)
 * - Zero-Commission Pass-Throughs (Tolls, Parking, Society Fees)
 * - Configurable Partner Commission Tier (Family/Brother 90% vs Standard 80%)
 *
 * v4.2.0 changelog (fixes the "price always ₹0" bug):
 * 1. ROOT CAUSE #1: v4.1 shipped with stray Markdown (a trailing ```
 *    fence + prose changelog) appended after the code. That is a
 *    JavaScript syntax error, so the browser never finished parsing
 *    the file — `window.PackZenPricing*` was never defined at all,
 *    every quote call hit the "engine not ready" guard, and the UI's
 *    ₹0 placeholder was left on screen. Fixed: file now ends in valid JS.
 * 2. ROOT CAUSE #2: the front-end (script.js) called
 *    `window.PackZenPricing.runPricingEngineV2(km)`, a function/global
 *    name that never existed in v4.x — the engine only ever exported
 *    `window.PackZenPricingV4.calculateQuote(rawInput)`. Fixed: this
 *    file now publishes itself as `window.PackZenPricing` (primary,
 *    matches every call site incl. the advisor dashboard) with a
 *    `window.PackZenPricingV4` alias kept for backward compatibility.
 * 3. Added `module.exports` so the same file runs unmodified under
 *    Node (tests, Cloud Functions) without throwing `ReferenceError`.
 * 4. Hardened validation: blank/null/undefined numeric fields now
 *    sanitize to safe defaults instead of producing NaN; the engine
 *    never throws — calculateQuote() always returns a well-formed
 *    { valid, errors, finalTotal } object even on garbage input.
 * 5. All currency outputs pass through a rupee-rounding helper so
 *    results are always whole rupees (no ₹2150.0000000000005).
 */

(function (root) {
  "use strict";

  const PRICING_CONFIG = Object.freeze({
    version: "4.2.0",
    minimumFare: 1999, // Floor price — never dispatch below this

    // Partner Commission Config: 10 for Family/Brother tier, 20 for Standard
    platformCommissionPercent: 10,

    // 1. VEHICLE CONFIG & VEHICLE-SPECIFIC DISTANCE RATES (Tier 1 Cities)
    vehicles: {
      tata_ace: {
        id: "tata_ace",
        name: "Tata Ace",
        baseFare: 1750,
        baseKmIncluded: 5,
        perKmRate: 24,
        capacity: 40,
        helpersIncluded: 1,
        freeWaitingTimeMins: 60,
        overtimeRatePerHour: 300
      },
      truck_14ft: {
        id: "truck_14ft",
        name: "14 ft Truck",
        baseFare: 3400,
        baseKmIncluded: 5,
        perKmRate: 32,
        capacity: 80,
        helpersIncluded: 2,
        freeWaitingTimeMins: 90,
        overtimeRatePerHour: 400
      },
      truck_17ft: {
        id: "truck_17ft",
        name: "17 ft Truck",
        baseFare: 5300,
        baseKmIncluded: 5,
        perKmRate: 40,
        capacity: 120,
        helpersIncluded: 3,
        freeWaitingTimeMins: 120,
        overtimeRatePerHour: 500
      },
      truck_22ft: {
        id: "truck_22ft",
        name: "22 ft Truck",
        baseFare: 7500,
        baseKmIncluded: 5,
        perKmRate: 52,
        capacity: 180,
        helpersIncluded: 4,
        freeWaitingTimeMins: 180,
        overtimeRatePerHour: 700
      }
    },

    // 2. DYNAMIC DISTANCE, ZONE & TIME MULTIPLIERS
    multipliers: {
      trafficZone: {
        normal: 1.0,
        denseTraffic: 1.15,
        highwayExpress: 0.90
      },
      timeOfDay: {
        daySlot: 1.0,
        nightShift: 1.20
      },
      interstateTax: 1.12
    },

    // 3. PACKAGING MATERIAL QUALITY TIERS (legacy move calculation compatibility)
    packagingTiers: {
      basic: { name: "Standard Corrugated", ratePerUnit: 20 },
      premium: { name: "3-Layer Bubble Wrap & Film", ratePerUnit: 35 },
      ultraCrate: { name: "Wooden Crating & Waterproofing", ratePerUnit: 60 }
    },

    // 3B. OWNER-CONFIRMED LOGISTICS PACKING PACKAGES & CARTON BOX (Dec 2026)
    packingPackages: {
      upTo5Single: { id: "packing-5-single", name: "Up to 5 items — Single layer", method: "single", maxItems: 5, price: 1200, materials: "Stretch film only" },
      upTo5Multi: { id: "packing-5-multi", name: "Up to 5 items — Multi layer", method: "multi", maxItems: 5, price: 1800, materials: "Foam sheet or bubble wrap + stretch film" },
      upTo10Single: { id: "packing-10-single", name: "Up to 10 items — Single layer", method: "single", maxItems: 10, price: 2400, materials: "Stretch film only" },
      upTo10Multi: { id: "packing-10-multi", name: "Up to 10 items — Multi layer", method: "multi", maxItems: 10, price: 3600, materials: "Foam sheet or bubble wrap + stretch film" }
    },
    cartonBox: {
      name: "Regular Carton Box",
      dimensions: "1.5 × 2 ft",
      pricePerBox: 60
    },
    packingRules: {
      maxPackageItems: 10,
      maxItemWeightKg: null // No 30 kg maximum per item; heavy/oversized items route to manual assessment
    },
    tax: {
      gstEnabled: false,
      gstPercent: 0
    },

    // 4. FURNITURE INVENTORY VOLUMETRICS (Unit Weights)
    furnitureUnits: {
      sofaCheck: 10, sofaCumBedCheck: 15, reclinerCheck: 12, tvCheck: 2, tvUnitCheck: 8,
      coffeeCheck: 3, centerTableCheck: 5, bookshelfCheck: 10, showcaseCheck: 12, shoeRackCheck: 4,
      bedCheck: 8, mattressCheck: 5, wardrobeCheck: 15, dressingCheck: 8, sideTableCheck: 2, studyTableCheck: 6,
      fridgeCheck: 8, wmCheck: 6, dishwasherCheck: 8, microwaveCheck: 2, ovenCheck: 4, chimneyCheck: 5,
      diningCheck: 8, waterPurifierCheck: 2, deskCheck: 8, chairCheck: 2, serverCheck: 15, printerCheck: 4,
      confCheck: 20, cabinetCheck: 10, bikeCheck: 10, cycleCheck: 5, gymCheck: 15, treadmillCheck: 15
    },

    heavyItemsList: ["sofaCheck", "sofaCumBedCheck", "bedCheck", "wardrobeCheck", "fridgeCheck", "showcaseCheck", "treadmillCheck"],
    cartonUnit: 1,

    // 5. FLOOR & ELEVATOR LOGIC
    floor: {
      withLift: 100,
      withoutLift: 300,
      heavyStairSurcharge: 180
    },

    labour: {
      pricePerHelper: 400
    },

    // 6. SPECIALIZED TRADE SERVICES
    specializedServices: {
      acUninstallation: 800,
      acInstallation: 1400,
      tvWallMountRemoval: 350,
      carpenterWork: 500,
      electricianWork: 450,
      craneRequirement: 3500
    },

    longCarry: { pricePerMeter: 15 },
    storage: { pricePerDay: 250 },

    discounts: { maxPromoFraction: 0.30, referralAmount: 200 },

    // Offers (Oct 2026). One discount per booking: the customer gets the bigger of
    // a promo code and the weekday saver, never both. Mini move is a flat price for
    // small loads and is never combined with other discounts.
    offers: {
      weekdaySaver: { percent: 3, days: [2, 3, 4], fromDate: 5, toDate: 25 },   // Tue–Thu, dates 5–25
      miniMove: { price: 1499, maxItems: 5, maxKm: 10, maxFloorsNoLift: 2 },     // Tata Ace + driver + 1 helper
    },
payment: { advancePercent: 15, fullPaymentDiscount: 200 }
  });

  /* ── HELPERS ── */

  // Sanitize any input into a finite, non-negative number (never NaN).
  function toSafeNumber(value, fallback) {
    const n = Number(value);
    return Number.isFinite(n) && n >= 0 ? n : (fallback || 0);
  }

  function toSafeInt(value, fallback) {
    const n = parseInt(value, 10);
    return Number.isFinite(n) && n >= 0 ? n : (fallback || 0);
  }

  // Round to the nearest whole rupee — avoids floating point artifacts
  // like ₹2150.0000000000005 anywhere a currency value is produced.
  function toRupees(value) {
    return Math.round((Number(value) || 0) + Number.EPSILON);
  }

  function clonePlain(obj) {
    return obj && typeof obj === "object" ? JSON.parse(JSON.stringify(obj)) : obj;
  }

  function mergePricingConfig(baseCfg, overrideCfg) {
    const out = clonePlain(baseCfg);
    if (!overrideCfg || typeof overrideCfg !== "object") return out;
    const isPlainObj = (v) => v && typeof v === "object" && !Array.isArray(v);
    function mergeInto(target, src) {
      for (const k of Object.keys(src)) {
        const val = src[k];
        if (val === undefined || val === null) continue;
        if (isPlainObj(val) && isPlainObj(target[k])) {
          mergeInto(target[k], val);
        } else if (Array.isArray(val) && Array.isArray(target[k])) {
          target[k] = val.slice();
        } else if (typeof target[k] === "number") {
          const n = Number(val);
          if (Number.isFinite(n) && n >= 0) target[k] = n;
        } else if (typeof val === typeof target[k] || target[k] === undefined) {
          target[k] = clonePlain(val);
        }
      }
    }
    mergeInto(out, overrideCfg);
    // Support top-level convenience mirrors from system_config/pricing
    if (overrideCfg.advancePercent !== undefined) {
      const adv = Number(overrideCfg.advancePercent);
      if (Number.isFinite(adv) && adv >= 5 && adv <= 50) out.payment.advancePercent = Math.round(adv);
    }
    if (overrideCfg.fullPaymentDiscount !== undefined) {
      const fpd = Number(overrideCfg.fullPaymentDiscount);
      if (Number.isFinite(fpd) && fpd >= 0 && fpd <= 5000) out.payment.fullPaymentDiscount = Math.round(fpd);
    }
    return out;
  }

  let RUNTIME_CONFIG = mergePricingConfig(PRICING_CONFIG, null);

  /* ── INPUT VALIDATOR ── */

  function validateQuoteInputV4(rawInput, configOverride) {
    const CFG = configOverride ? mergePricingConfig(RUNTIME_CONFIG, configOverride) : RUNTIME_CONFIG;
    const raw = rawInput && typeof rawInput === "object" ? rawInput : {};
    const errors = [];

    if (!raw.pickup || typeof raw.pickup !== "string" || !raw.pickup.trim()) {
      errors.push("Pickup location is required.");
    }
    if (!raw.drop || typeof raw.drop !== "string" || !raw.drop.trim()) {
      errors.push("Drop location is required.");
    }

    // Distance: blank / null / undefined / non-numeric all sanitize to 0
    // instead of throwing NaN — but a *negative* explicit value is still
    // flagged since that indicates a real upstream bug (e.g. bad Maps data).
    const kmRaw = raw.km;
    const kmIsBlank = kmRaw === "" || kmRaw === null || kmRaw === undefined;
    const km = kmIsBlank ? 0 : Number(kmRaw);
    if (!kmIsBlank && (isNaN(km) || km < 0)) {
      errors.push("Valid distance in kilometers is required.");
    }

    const vehicleId = raw.vehicleId && CFG.vehicles[raw.vehicleId]
      ? raw.vehicleId
      : (raw.vehicleId ? null : "tata_ace");
    if (vehicleId === null) {
      errors.push(`Unknown vehicle type: ${raw.vehicleId}`);
    }

    return {
      valid: errors.length === 0,
      errors,
      data: {
        ...raw,
        pickup: typeof raw.pickup === "string" ? raw.pickup.trim() : "",
        drop: typeof raw.drop === "string" ? raw.drop.trim() : "",
        km: Math.max(0, isNaN(km) ? 0 : km),
        vehicleId: vehicleId || "tata_ace",
        pickupFloor: toSafeInt(raw.pickupFloor, 0),
        dropFloor: toSafeInt(raw.dropFloor, 0),
        extraHelpers: toSafeInt(raw.extraHelpers, 0),
        longCarryDistance: toSafeNumber(raw.longCarryDistance, 0),

        // Pass-through out-of-pocket expenses (rounded to whole rupees)
        tollsEstimate: toRupees(toSafeNumber(raw.tollsEstimate, 0)),
        parkingEstimate: toRupees(toSafeNumber(raw.parkingEstimate, 0)),
        societyEntryFee: toRupees(toSafeNumber(raw.societyEntryFee, 0)),
        extraWaitingHours: toSafeNumber(raw.extraWaitingHours, 0),

        // Operational toggles
        trafficZone: (raw.trafficZone && CFG.multipliers.trafficZone[raw.trafficZone]) ? raw.trafficZone : "normal",
        isNightShift: !!raw.isNightShift,
        isInterstate: !!raw.isInterstate,
        liftAvailable: !!raw.liftAvailable,
        isFreightLift: !!raw.isFreightLift,
        packingService: !!raw.packingService,
        packagingQuality: (raw.packagingQuality && CFG.packagingTiers[raw.packagingQuality]) ? raw.packagingQuality : "basic",
        packingMethod: (raw.packingMethod === "single" || raw.packingMethod === "multi") ? raw.packingMethod : "",
        packingItemCount: (raw.packingItemCount !== undefined && raw.packingItemCount !== null && raw.packingItemCount !== "") ? toSafeInt(raw.packingItemCount, 0) : null,
        heavyOrOversized: !!raw.heavyOrOversized,
        fragileOrSpecial: !!raw.fragileOrSpecial,

        // Specialized trades
        acCount: toSafeInt(raw.acCount, 0),
        tvMountCount: 0,   // TV mounting retired (Oct 2026): never priced, whatever the client sends
        needCarpenter: !!raw.needCarpenter,
        needElectrician: !!raw.needElectrician,
        needCrane: !!raw.needCrane,
        storageNeeded: !!raw.storageNeeded,
        storageDays: Math.min(365, toSafeInt(raw.storageDays, 0)),

        cartonQty: toSafeInt(raw.cartonQty, 0),
        promoDiscount: toSafeNumber(raw.promoDiscount, 0),
        moveDate: typeof raw.moveDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(raw.moveDate) ? raw.moveDate : ""
      }
    };
  }

  /* ── CONFIRMED PACKING & CARTON CALCULATOR ── */

  function calculatePackingQuote(rawInput, configOverride) {
    try {
      const CFG = configOverride ? mergePricingConfig(RUNTIME_CONFIG, configOverride) : RUNTIME_CONFIG;
      const raw = rawInput && typeof rawInput === "object" ? rawInput : {};
      const errors = [];

      const rawItems = raw.itemCount;
      const itemCountNum = (rawItems === undefined || rawItems === null || rawItems === "") ? 0 : Number(rawItems);
      if (!Number.isInteger(itemCountNum) || itemCountNum < 0) {
        errors.push("Item count must be a non-negative whole number.");
      }

      const rawCartons = raw.cartonQty;
      const cartonNum = (rawCartons === undefined || rawCartons === null || rawCartons === "") ? 0 : Number(rawCartons);
      if (!Number.isInteger(cartonNum) || cartonNum < 0 || cartonNum > 500) {
        errors.push("Carton box quantity must be a whole number between 0 and 500.");
      }

      const method = raw.method === "multi" ? "multi" : (raw.method === "single" || !raw.method ? "single" : null);
      if (!method) errors.push("Packing method must be 'single' or 'multi'.");

      const heavyOrOversized = !!raw.heavyOrOversized;
      const fragileOrSpecial = !!raw.fragileOrSpecial;
      if (itemCountNum === 0 && cartonNum === 0 && !heavyOrOversized && !fragileOrSpecial) {
        errors.push("Select at least 1 item or 1 carton box.");
      }
      if (errors.length) {
        return { valid: false, errors, requiresManualQuote: false, subtotal: 0, taxAmount: 0, total: 0 };
      }

      const maxItems = (CFG.packingRules && Number.isFinite(Number(CFG.packingRules.maxPackageItems)))
        ? Number(CFG.packingRules.maxPackageItems)
        : 10;
      const manualReasons = [];
      if (itemCountNum > maxItems) manualReasons.push("items_over_10");
      if (heavyOrOversized) manualReasons.push("heavy_or_oversized");
      if (fragileOrSpecial) manualReasons.push("fragile_or_special");

      const requiresManualQuote = manualReasons.length > 0;
      const methodLabel = method === "multi"
        ? "Multi-layer (Foam sheet or bubble wrap + stretch film)"
        : "Single-layer (Stretch film only)";

      const cartonCfg = CFG.cartonBox || { dimensions: "1.5 × 2 ft", pricePerBox: 60 };
      const cartonUnitPrice = toRupees(toSafeNumber(cartonCfg.pricePerBox, 60));
      const cartonTotal = toRupees(cartonNum * cartonUnitPrice);

      const pkgs = CFG.packingPackages || PRICING_CONFIG.packingPackages;
      let packageKey = null;
      let packageName = null;
      let packagePrice = 0;

      if (!requiresManualQuote && itemCountNum > 0) {
        packageKey = itemCountNum <= 5
          ? (method === "multi" ? "upTo5Multi" : "upTo5Single")
          : (method === "multi" ? "upTo10Multi" : "upTo10Single");
        const selectedPkg = pkgs[packageKey];
        packageName = selectedPkg ? selectedPkg.name : packageKey;
        packagePrice = selectedPkg ? toRupees(toSafeNumber(selectedPkg.price, 0)) : 0;
      }

      const taxCfg = CFG.tax || PRICING_CONFIG.tax || { gstEnabled: false, gstPercent: 0 };
      const gstEnabled = !!(taxCfg.gstEnabled && Number(taxCfg.gstPercent) > 0);
      const gstPercent = gstEnabled ? Math.min(28, Math.max(0, Number(taxCfg.gstPercent))) : 0;

      if (requiresManualQuote) {
        return {
          valid: true,
          errors: [],
          requiresManualQuote: true,
          manualReasons,
          allowOver30Kg: true,
          itemCount: itemCountNum,
          method,
          methodLabel,
          packageKey: null,
          packageName: null,
          packagePrice: 0,
          cartonQty: cartonNum,
          cartonDimensions: cartonCfg.dimensions || "1.5 × 2 ft",
          cartonUnitPrice,
          cartonTotal,
          subtotal: null,
          taxableSubtotal: null,
          gstEnabled,
          gstPercent,
          taxAmount: null,
          gstPendingConfirmation: !gstEnabled,
          total: null,
          message: "Manual assessment and custom quotation required (>10 items, unusually heavy/oversized, or fragile/special items). Items over 30 kg are accepted."
        };
      }

      const subtotal = toRupees(packagePrice + cartonTotal);
      const taxAmount = gstEnabled ? toRupees(subtotal * gstPercent / 100) : 0;
      const total = toRupees(subtotal + taxAmount);

      return {
        valid: true,
        errors: [],
        requiresManualQuote: false,
        manualReasons: [],
        allowOver30Kg: true,
        itemCount: itemCountNum,
        method,
        methodLabel,
        packageKey,
        packageName,
        packagePrice,
        cartonQty: cartonNum,
        cartonDimensions: cartonCfg.dimensions || "1.5 × 2 ft",
        cartonUnitPrice,
        cartonTotal,
        subtotal,
        taxableSubtotal: subtotal,
        gstEnabled,
        gstPercent,
        taxAmount,
        gstPendingConfirmation: !gstEnabled,
        total
      };
    } catch (err) {
      return {
        valid: false,
        errors: ["Could not calculate packing quote."],
        requiresManualQuote: false,
        subtotal: 0,
        taxAmount: 0,
        total: 0,
        _internalError: String(err && err.message || err)
      };
    }
  }

  /* ── CORE CALCULATOR ENGINE ── */

  function calculateQuoteV4(rawInput, configOverride) {
    try {
      const CFG = configOverride ? mergePricingConfig(RUNTIME_CONFIG, configOverride) : RUNTIME_CONFIG;
      const validation = validateQuoteInputV4(rawInput, CFG);
      if (!validation.valid) {
        return { valid: false, errors: validation.errors, finalTotal: 0 };
      }

      const d = validation.data;
      const warnings = [];
      const vehicle = CFG.vehicles[d.vehicleId];

      // 1. Calculate Volumetric Inventory Units
      let totalUnits = 0;
      let heavyItemCount = 0;

      if (d.furniture && typeof d.furniture === "object") {
        for (const [id, qty] of Object.entries(d.furniture)) {
          const q = toSafeInt(qty, 0);
          if (q > 0) {
            totalUnits += q * (CFG.furnitureUnits[id] || 0);
            if (CFG.heavyItemsList.includes(id)) {
              heavyItemCount += q;
            }
          }
        }
      }
      totalUnits += d.cartonQty * CFG.cartonUnit;

      // Auto-Upgrade Check for Truck Capacity — pick the smallest vehicle
      // (by capacity, ascending) that still fits the load.
      let selectedVehicle = vehicle;
      if (totalUnits > selectedVehicle.capacity) {
        const byCapacity = Object.values(CFG.vehicles).sort((a, b) => a.capacity - b.capacity);
        const upgraded = byCapacity.find(v => v.capacity >= totalUnits);
        if (upgraded) {
          selectedVehicle = upgraded;
          warnings.push(`⚠️ Cargo volume (${totalUnits} units) exceeds ${vehicle.name}. Auto-upgraded to ${selectedVehicle.name}.`);
        } else {
          selectedVehicle = byCapacity[byCapacity.length - 1];
          warnings.push(`⚠️ Oversized cargo load (${totalUnits} units). Multiple trips or trucks required.`);
        }
      }

      // 2. Vehicle-Specific Distance Charge
      const baseFare = selectedVehicle.baseFare;
      const extraKm = Math.max(0, d.km - selectedVehicle.baseKmIncluded);
      let distanceCharge = extraKm * selectedVehicle.perKmRate;

      // Apply Traffic Corridor & Shift Multipliers to distance
      const zoneFactor = CFG.multipliers.trafficZone[d.trafficZone] || 1.0;
      const shiftFactor = d.isNightShift ? CFG.multipliers.timeOfDay.nightShift : 1.0;
      distanceCharge = toRupees(distanceCharge * zoneFactor * shiftFactor);

      if (d.isNightShift) warnings.push("🌙 Night shift operator allowance (+20% on transit) applied.");

      // 3. Labor & Crew Charges
      const totalHelpers = selectedVehicle.helpersIncluded + d.extraHelpers;
      const labourCharge = totalHelpers * CFG.labour.pricePerHelper;

      // 4. Floor Handling & Stair Surcharge
      const totalFloors = d.pickupFloor + d.dropFloor;
      let floorCharge = 0;

      if (totalFloors > 0) {
        if (d.liftAvailable && !d.isFreightLift && heavyItemCount > 0) {
          const liftFee = totalFloors * CFG.floor.withLift;
          const heavyStairFee = totalFloors * CFG.floor.heavyStairSurcharge;
          floorCharge = liftFee + heavyStairFee;
          warnings.push("Notice: Passenger lift available, but heavy items incur stair carry fees.");
        } else if (d.liftAvailable) {
          floorCharge = totalFloors * CFG.floor.withLift;
        } else {
          floorCharge = totalFloors * CFG.floor.withoutLift;
        }
      }

      // 5. Packaging Quality Surcharge (or Confirmed Package + Carton pricing when packingMethod specified)
      const pkgTier = CFG.packagingTiers[d.packagingQuality] || CFG.packagingTiers.basic;
      let packingCharge = d.packingService ? totalUnits * pkgTier.ratePerUnit : 0;
      let packingDetail = null;
      let requiresManualQuote = false;
      if (d.packingService && (d.packingMethod === "single" || d.packingMethod === "multi")) {
        const inferredItems = d.packingItemCount !== null
          ? d.packingItemCount
          : (d.furniture && typeof d.furniture === "object"
              ? Object.values(d.furniture).reduce((n, v) => n + toSafeInt(v, 0), 0)
              : 0);
        packingDetail = calculatePackingQuote({
          itemCount: inferredItems,
          method: d.packingMethod,
          cartonQty: d.cartonQty,
          heavyOrOversized: d.heavyOrOversized,
          fragileOrSpecial: d.fragileOrSpecial
        }, CFG);
        if (packingDetail.valid && packingDetail.requiresManualQuote) {
          requiresManualQuote = true;
          packingCharge = 0;
          warnings.push("📦 Packing selection exceeds 10 items or includes heavy/fragile items — manual quotation required.");
        } else if (packingDetail.valid) {
          packingCharge = toRupees(packingDetail.subtotal);
        }
      }

      // 6. Specialized Skilled Trade Charges
      let specializedTradeCharges = 0;
      if (d.acCount > 0) {
        specializedTradeCharges += d.acCount * (CFG.specializedServices.acUninstallation + CFG.specializedServices.acInstallation);
      }
      if (d.tvMountCount > 0) {
        specializedTradeCharges += d.tvMountCount * CFG.specializedServices.tvWallMountRemoval;
      }
      if (d.needCarpenter) specializedTradeCharges += CFG.specializedServices.carpenterWork;
      if (d.needElectrician) specializedTradeCharges += CFG.specializedServices.electricianWork;
      if (d.needCrane) {
        specializedTradeCharges += CFG.specializedServices.craneRequirement;
        warnings.push("🏗️ Balcony Crane service added for high-rise heavy lifting.");
      }

      // 7. On-Site Delays, Long Carry & Storage
      const waitingCharge = toRupees(d.extraWaitingHours * selectedVehicle.overtimeRatePerHour);
      const longCarryCharge = toRupees(d.longCarryDistance * CFG.longCarry.pricePerMeter);
      const storageCharge = (d.storageNeeded && d.storageDays > 0)
        ? toRupees(d.storageDays * ((CFG.storage && CFG.storage.pricePerDay) || 0))
        : 0;

      // 8. Zero-Commission Operational Pass-Throughs (100% directly to Partner)
      const passThroughExpenses = d.tollsEstimate + d.parkingEstimate + d.societyEntryFee;

      // 9. Core Subtotal Calculation
      let serviceSubtotal = baseFare + distanceCharge + labourCharge + floorCharge +
                            packingCharge + specializedTradeCharges + waitingCharge + longCarryCharge + storageCharge;

      if (d.isInterstate) {
        serviceSubtotal = toRupees(serviceSubtotal * CFG.multipliers.interstateTax);
      }

      // Weekday saver: Tue–Thu, dates 5–25 (the quiet days)
      const ws = CFG.offers.weekdaySaver;
      let weekdaySaver = 0;
      if (d.moveDate) {
        const dt = new Date(d.moveDate + "T00:00:00Z");
        if (!isNaN(dt) && ws.days.includes(dt.getUTCDay()) && dt.getUTCDate() >= ws.fromDate && dt.getUTCDate() <= ws.toDate) {
          weekdaySaver = toRupees(serviceSubtotal * ws.percent / 100);
        }
      }
      // One discount per booking: the bigger of promo code and weekday saver, capped at 30%
      const promoRequested = toSafeNumber(d.promoDiscount, 0);
      const discountKind = weekdaySaver > promoRequested ? "weekday" : (promoRequested > 0 ? "promo" : null);
      const maxDiscount = Math.floor(serviceSubtotal * CFG.discounts.maxPromoFraction);
      const cappedDiscount = Math.min(Math.max(promoRequested, weekdaySaver), maxDiscount);

      let grandTotal = toRupees(Math.max((serviceSubtotal - cappedDiscount) + passThroughExpenses, CFG.minimumFare));
      const packingTaxAmount = (packingDetail && packingDetail.valid && !requiresManualQuote && packingDetail.gstEnabled)
        ? toRupees(packingDetail.taxAmount || 0)
        : 0;
      if (packingTaxAmount > 0) {
        grandTotal = toRupees(grandTotal + packingTaxAmount);
      }

      // Mini move: a few items, small vehicle, short distance, no packing → flat price
      const mm = CFG.offers.miniMove;
      const itemCount = Object.values(d.furniture || {}).reduce((n, v) => n + (Number(v) > 0 ? Number(v) : 0), 0) + d.cartonQty;
      const floorsOk = d.liftAvailable || (d.pickupFloor <= mm.maxFloorsNoLift && d.dropFloor <= mm.maxFloorsNoLift);
      const miniMove = selectedVehicle.id === "tata_ace" && !d.packingService && !d.isInterstate && !d.needCrane && specializedTradeCharges === 0 &&
        itemCount > 0 && itemCount <= mm.maxItems && d.km <= mm.maxKm && floorsOk && (mm.price + passThroughExpenses) < grandTotal;
      let appliedDiscount = cappedDiscount, appliedKind = cappedDiscount > 0 ? discountKind : null;
      if (miniMove) { grandTotal = toRupees(mm.price + passThroughExpenses); appliedDiscount = 0; appliedKind = "mini_move"; }

      // 10. Partner Payout Engine & Pass-Through Separation
      // CRITICAL TRUST RULE: Pass-through expenses (Tolls/Parking/Society) have ZERO platform commission.
      const commissionableTotal = grandTotal - passThroughExpenses;
      const platformCommission = toRupees(commissionableTotal * (CFG.platformCommissionPercent / 100));
      const partnerPayout = toRupees((commissionableTotal - platformCommission) + passThroughExpenses);
const advanceAmount = toRupees(grandTotal * (CFG.payment.advancePercent / 100));
      const fullOnlineAmount = toRupees(Math.max(grandTotal - CFG.payment.fullPaymentDiscount, 0));

      return {
        valid: true,
        warnings,
        requiresManualQuote,
        packingDetail,
        finalTotal: grandTotal,
        breakdown: {
          vehicleUsed: selectedVehicle.name,
          vehicleId: selectedVehicle.id,
          baseFare,
          distanceCharge,
          labourCharge,
          floorCharge,
          packingCharge,
          packingBasePrice: (packingDetail && packingDetail.valid && !requiresManualQuote) ? packingDetail.packagePrice : 0,
          packingCartonCharge: (packingDetail && packingDetail.valid && !requiresManualQuote) ? packingDetail.cartonTotal : 0,
          packingTaxableSubtotal: (packingDetail && packingDetail.valid && !requiresManualQuote) ? packingDetail.subtotal : 0,
          packingTaxAmount,
          gstEnabled: !!(CFG.tax && CFG.tax.gstEnabled),
          gstPercent: (CFG.tax && CFG.tax.gstEnabled) ? Math.min(28, Math.max(0, Number(CFG.tax.gstPercent) || 0)) : 0,
          specializedTradeCharges,
          waitingCharge,
          longCarryCharge,
          storageCharge,
          passThroughExpenses,
          discount: appliedDiscount,
          discountKind: appliedKind,
          weekdaySaverEligible: weekdaySaver > 0,
          miniMove: !!miniMove,
          grandTotal
        },
        financials: {
          customerPays: grandTotal,
          partnerEarns: partnerPayout,
          packZenMargin: platformCommission,
          partnerTakePercent: grandTotal > 0 ? Math.round((partnerPayout / grandTotal) * 100) : 0
        },
     paymentOptions: {
  grandTotal,
  advancePercent: CFG.payment.advancePercent,
  advanceAmount,
  fullOnlineAmount,
  atDropAmount: grandTotal - advanceAmount   // balance owed only if Advance was already paid online
},
        capacityDetail: {
          totalUnits,
          vehicleCapacity: selectedVehicle.capacity,
          utilizationPercent: Math.round((totalUnits / selectedVehicle.capacity) * 100)
        },
        km: Math.round(d.km)
      };
    } catch (err) {
      // The engine must never throw into the UI — surface a clean error instead.
      return {
        valid: false,
        errors: ["Something went wrong while calculating your quote. Please try again."],
        finalTotal: 0,
        _internalError: String(err && err.message || err)
      };
    }
  }

  /* ── PUBLIC API (Universal Export) ── */

  const PackZenPricing = {
    version: PRICING_CONFIG.version,
    config: RUNTIME_CONFIG,
    vehicles: RUNTIME_CONFIG.vehicles, // convenience alias — used by the advisor dashboard
    getConfig: function () { return RUNTIME_CONFIG; },
    mergeConfig: function (override) { return mergePricingConfig(RUNTIME_CONFIG, override); },
    applyConfig: function (override) {
      RUNTIME_CONFIG = mergePricingConfig(PRICING_CONFIG, override);
      PackZenPricing.config = RUNTIME_CONFIG;
      PackZenPricing.vehicles = RUNTIME_CONFIG.vehicles;
      return RUNTIME_CONFIG;
    },
    calculateQuote: calculateQuoteV4,
    calculatePackingQuote: calculatePackingQuote,
    validateInput: validateQuoteInputV4
  };

  // Node.js / CommonJS (tests, Cloud Functions)
  if (typeof module !== "undefined" && module.exports) {
    module.exports = PackZenPricing;
  }

  // Browser — expose under the name every call site in the app actually
  // uses (`window.PackZenPricing`), plus a `PackZenPricingV4` alias for
  // anything still referring to the old name.
  if (typeof root !== "undefined") {
    root.PackZenPricing = PackZenPricing;
    root.PackZenPricingV4 = PackZenPricing;
  }
})(typeof window !== "undefined" ? window : (typeof globalThis !== "undefined" ? globalThis : this));
