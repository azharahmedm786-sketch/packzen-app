# PACKZEN 3.0 — ADMIN PRICING AUDIT

**Audit Date:** 2026-12-05  
**Scope:** End-to-end verification of Admin Pricing Management across PackZen Logistics, PackZen Home Services, and PackZen Digital (`public/admin.html`, `public/admin-pricing.js`, `public/admin-ecosystem.js`, `functions/pricing-config.js`, `functions/pricing-engine-v2.js`, `public/pricing-engine-v2.js`, `public/pz-pricing-sync.js`, `functions/promo.js`, `functions/index.js`, `firestore.rules`).

---

## 1. Architecture & Central Source of Truth

PackZen 3.0 centralizes pricing and offer controls in `system_config/pricing` (Firestore) managed by `functions/pricing-config.js`:

1. **Admin Input (`public/admin.html` `#sectionPricing` & `public/admin-pricing.js`):** Admin modifies logistics base fares, per-km rates, packing, helpers, storage, discounts (`fullPayPct`, `roundTripPct`, `referralAmount`), GST rate, service catalog prices, and Digital tier prices.
2. **Atomic Persistence (`adminSavePricingConfig` / `handleSavePricingConfig` in `functions/pricing-config.js`):**
   - Enforces admin RBAC (tested in `functions/test/pricing-config.test.js`: non-admin rejected).
   - Validates and normalizes configuration (`normalizePricingConfig`).
   - Atomically saves `system_config/pricing`, computes field-level diffs (`diffConfigs`), writes an immutable audit entry to `pricing_history/{historyId}` (enforced in `firestore.rules`: staff read, `write: if false`), and optionally synchronizes matching `packages` catalog documents.
3. **Server Quote & Payment Synchronization:**
   - `calculateServerQuote` in `functions/index.js` loads the central configuration via `loadPricingConfig` (60s TTL cache) and passes it to `PackZenPricing.calculateQuoteV4`.
   - `functions/promo.js` reads dynamic `discounts.referralAmount` from `system_config/pricing` when not overridden.
4. **Public Frontend & Admin Synchronization:**
   - `getPublicPricingConfig` (`functions/index.js`) returns `{ ok: true, payment, pricing }` via `publicSnapshot`.
   - `public/pz-pricing-sync.js` fetches `getPublicPricingConfig` (with 60s `sessionStorage` cache), calls `PackZenPricing.mergeConfig` / `applyConfig`, and updates helper labels, payment notes, AC combo hints, vehicle starting fares, and `[data-pz-price]` bindings (including `public/digital/index.html`).
   - `public/admin-ecosystem.js` (`openAddProjectModal()`) reads dynamic Digital pricing tiers from `PackZenPricing.config.digital`.
   - `functions/assistant-functions.js` (`loadCatalog`) reads active `services`, `addons`, and `packages` (excluding retired categories) for AI assistant quotes.

---

## 2. Three-Division Verification Matrix

| Division | Pricing Surface | Editable from Admin? | Synchronized End-to-End? | Notes |
| --- | --- | --- | --- | --- |
| **PackZen Logistics** | Base fares, per-km slabs, packing, helper fees, storage charges (`storageNeeded && storageDays > 0`), GST, `fullPayPct`, `roundTripPct`, `referralAmount` | Yes (`#sectionPricing` in `public/admin.html` / `public/admin-pricing.js`) | Yes (`loadPricingConfig` -> `calculateServerQuote` & `getPublicPricingConfig` -> `pz-pricing-sync.js` + byte-identical `pricing-engine-v2.js`) | Initial defaults fall back to V4.2.0 constants if `system_config/pricing` doc does not yet exist in Firestore. |
| **PackZen Home Services** | Active `services`, `addons`, and `packages` catalog prices & combos | Yes (`#sectionPricing` + Admin Services management + `packages` sync) | Yes (`catalog-pricing.js`, `catalog-payment.js`, `assistant-functions.js` `loadCatalog`, `pz-pricing-sync.js` AC combo hint) | Retired categories (e.g. TV mounting `tvMountCount: 0`) excluded (`retired-services.test.js`: 6/6 pass). |
| **PackZen Digital** | Digital tier packages (`digital-starter`, `digital-growth`, `digital-ecommerce`, `digital-care-plan`) & admin project defaults | Yes (`#sectionPricing` Digital tier fields + `tools/seedCatalog.js` `digital` packages) | Yes (`public/digital/index.html` `[data-pz-price]` + `public/pz-pricing-sync.js` + `public/admin-ecosystem.js` `openAddProjectModal()`) | Promo/coupon discounts also centrally managed in `#sectionPromos` (`minOrder`, `maxDiscount`, `startsAt`, `expiresAt`, `firstBookingOnly`). |

---

## 3. Automated Test Verification
- `functions/test/pricing-config.test.js`: **4 passed, 0 failed** (non-admin blocked, atomic save + `pricing_history` audit trail + matching `packages` sync, live `PackZenPricing` calculation including `storageCharge`, and `adminGetPricingHistory` retrieval).
- `node -c public/admin-pricing.js` & `node -c public/pz-pricing-sync.js`: syntax valid.
- See `PACKZEN_3_0_COMPLETE_ADMIN_PRICING_AUDIT.md` for the baseline pre-remediation gap analysis that drove this implementation.
