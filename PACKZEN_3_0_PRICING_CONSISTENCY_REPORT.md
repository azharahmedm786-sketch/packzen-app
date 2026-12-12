# PACKZEN 3.0 — PRICING CONSISTENCY REPORT

**Audit Date:** 2026-12-05  
**Scope:** Cross-tier parity across `functions/pricing-engine-v2.js`, `public/pricing-engine-v2.js`, `functions/pricing-config.js`, `public/pz-pricing-sync.js`, `public/index.html`, `public/advisor.html`, `public/advisor-booking.js`, `public/digital/index.html`, `public/legal/terms.html`, and `public/pzchatbot.js`.

---

## 1. Engine & Surface Synchronization Findings

1. **Client / Server Engine Parity:**
   - `functions/pricing-engine-v2.js` and `public/pricing-engine-v2.js` share identical V4.2.0 formulas, `mergePricingConfig`, `applyConfig`, `getConfig`, `mergeConfig`, optional `configOverride` on `validateQuoteInputV4`/`calculateQuoteV4`, `storageCharge` (`storageNeeded && storageDays > 0`), and `tvMountCount: 0` retired guard.
2. **Stale Customer-Facing Values Remediated:**
   - Helper add-on label mismatches (`+₹650` stale markup) cleaned across UI and dynamically hydrated by `public/pz-pricing-sync.js`.
   - `public/legal/terms.html` aligned with V4 waiting and full-payment discount terms.
   - `public/pzchatbot.js` referral credit fallback aligned from `₹100` to `₹200` (matching `discounts.referralAmount` default) and broken `/gallery/` link replaced with `/digital/#work`.
   - `public/digital/index.html` wired with `[data-pz-price]` attributes consumed by `public/pz-pricing-sync.js`.
   - `public/advisor-booking.js` fixed `#nbCartonQty` reading `.value` instead of `.textContent`, and wired `storageNeeded`/`storageDays` fields so advisor quotes match customer quotes.

---

## 2. Post-Edit Regression & Security Test Results

| Check | Outcome | Verified Coverage |
| --- | --- | --- |
| `node tests/test_pricing.js` | **PASS (exit 0)** | Base vehicle starting fares (`₹2,150 / ₹4,200 / ₹6,450 / ₹9,100`), 1RK Move (V4), and 2BHK Move (V4) match approved V4 model and customer cards. |
| `node tests/test_50_scenarios.js` | **PASS (exit 0)** | **384 scenarios** verified for promo cap compliance, minimum fare enforcement, and distance monotonicity. |
| `node tests/test_booking_security.js` | **PASS (exit 0)** | Distance manipulation rejected; negative item quantities rejected. |
| `retired-services.test.js` (via `npm --prefix functions test`) | **PASS (6/6)** | Retired services stay excluded (`tvMountCount: 0`). |
| `promo-security.test.js` (via `npm --prefix functions test`) | **PASS (22/22)** | Dynamic `referralAmount`, promo boundaries, and catalog promo isolation enforced. |
| `offers.test.js` (via `npm --prefix functions test`) | **PASS (6/6)** | Highway Express (`-10%`) and past-date Weekday Saver (`-3%`) bypasses blocked in `calculateServerQuote`. |
| `pricing-integrity.test.js` (via `npm --prefix functions test`) | **PASS (exit 0)** | Server pricing integrity checks pass. |
