# PACKZEN 3.0 — COMPLETE ADMIN PRICING MANAGEMENT AUDIT

**Audit Date:** 2026-12-05 (19:30 IST)  
**Repository:** `azharahmedm786-sketch/packzen-app` (`feature/unified-packzen3-seo-geo` @ `bca0a195`)  
**Audit Mode:** Strictly read-only repository audit (no code, Firestore data, or production resources modified)

---

## Executive Conclusion

**Does PackZen have 100% centralised Admin pricing management?**

**NO.** PackZen currently has **0 out of 53 pricing items (0.0%)** that achieve true end-to-end centralization across:
`Admin UI → Firestore → Backend Pricing Engine → Customer Website / SEO Pages / Chatbots → Quotation → Checkout`.

- **PackZen Home Services** has the strongest foundation (`Admin → Services Catalog → Firestore (services/packages/addons) → catalog-pricing.js → catalog-booking.js checkout & services.html`), **but** all 11 active items remain **partially synchronized** because 9 standalone Home Service SEO pages, `public/index.html`, chatbot knowledge bases (`assistant-kb.js`, `assistant-i18n.js`), `assistant-functions.js` (ignores `addons`), and Logistics move add-ons (`acUninstallation`/`acInstallation`) bypass or contradict Firestore.
- **PackZen Logistics** has its authoritative pricing engine (`PRICING_CONFIG` in `functions/pricing-engine-v2.js` and `public/pricing-engine-v2.js`) **hardcoded in code**, with zero Admin UI for vehicle base fares, per-km rates, labour, floor charges, packaging tiers, offers, or `system_config/pricing`, alongside stale UI dropdown hints in `public/index.html` and outdated legal terms in `public/legal/terms.html`.
- **PackZen Digital** is **100% hardcoded** across 10 HTML pages in `public/digital/`, Admin project creation modal dropdowns (`public/admin-ecosystem.js`), backend defaults (`functions/digital-projects.js`), and chatbot templates, with no Firestore pricing catalog and no customer online checkout.

---

## Summary Scorecard

| Classification | Logistics | Home Services | Digital | Cross-Division | Total | Share |
|---|---:|---:|---:|---:|---:|---:|
| **1. Centrally editable from Admin (fully synced)** | 0 | 0 | 0 | 0 | **0** | 0.0% |
| **2. Editable but not synchronized everywhere** | 5 | 11 | 0 | 1 | **17** | 32.1% |
| **3. Hardcoded in frontend or backend** | 22 | 0 | 5 | 4 | **31** | 58.5% |
| **4. Not yet implemented** | 2 | 0 | 1 | 2 | **5** | 9.4% |
| **Total pricing items discovered** | **29** | **11** | **6** | **7** | **53** | **100%** |

---

## Architectural Flow Verification

### Flow 1 — PackZen Logistics (Move Quotes, Advisor Phone Bookings, Quote Links, Checkout)
`Admin UI (none for rates; promos only) → system_config/pricing (no UI) + hardcoded PRICING_CONFIG → functions/index.js (calculateServerQuote) → public/pricing-engine-v2.js & public/script.js → public/quote.js & createRazorpayOrder`
- **What works server-authoritatively:** Backend `calculateServerQuote()` uses Google Maps distance, server `pricing-engine-v2.js`, Firestore `system_config/pricing` (`advancePercent`, `fullPaymentDiscount`), and `promos/{CODE}` (`promo.js`) so client tampering is ignored at checkout. `public/script.js` fetches `getPublicPricingConfig` (`system_config/pricing`) for advance % / full-pay discount calculations.
- **Where centralization breaks:**
  1. `public/admin.html` has **no editor** for `system_config/pricing` (Firestore rules line 811 allow `isAdmin()` write, but no Admin UI exists).
  2. All base fares, per-km rates, helper rates, floor fees, packing tier rates, specialized trade rates, multipliers, and automatic offers (`miniMove`, `weekdaySaver`) live inside `Object.freeze(PRICING_CONFIG)` duplicated across `functions/pricing-engine-v2.js`, `public/pricing-engine-v2.js`, and legacy `public/js/core/pricing-engine-v2.js`.
  3. Static hints in `public/index.html` and `public/legal/terms.html` actively drift from the V4 engine (e.g., `+₹400` per extra helper label vs `₹650` billed; `Carton boxes: ₹50 each` vs `₹20–₹60/unit` only when packing is checked; `+₹500/+₹1,000/+₹1,750` floor options vs `100/300/180` formula; `from ₹6,500` marketing band vs `₹6,450` 17ft card; `Full payment (5% discount)` and `₹200/hr` waiting in `legal/terms.html` vs `₹200` flat and `₹300–₹700/hr` in engine).

### Flow 2 — PackZen Home Services (Catalog, Advisor Service Bookings, Service Checkout)
`Admin → Services Catalog (public/admin-services.js) → Firestore (serviceCategories, services, packages, addons) → functions/catalog-pricing.js (priceCart) → catalog-booking.js & public/services.html`
- **What works server-authoritatively:** Admin edits `basePrice`, `pricingUnit`, and `isActive` directly in `admin-services.js`. `services.html` (`catalog-public.js` + `catalog-booking.js`) and `advisor.html` (`advisor-booking.js` → `advisorCreateServiceBooking`) read live prices, and `createServiceRazorpayOrder` / `createServiceBooking` re-price exclusively from Firestore on the backend.
- **Where centralization breaks:**
  1. None of the **9 Home Service SEO landing pages** (`ac-*.html`, `refrigerator-*.html`, `washing-machine-*.html`, `pg-coliving-services-bangalore.html`) load `catalog-public.js`; every price in their HTML tables, Quick Answers, and JSON-LD schema is hardcoded.
  2. `public/index.html:220` hardcodes `"AC service from ₹500"`.
  3. `functions/assistant-functions.js:27` caches `services` (10-min TTL) only — omitting `addons` (`ac-installation`, `ac-uninstallation`) and `packages`, while `functions/assistant-kb.js:91` and `functions/assistant-i18n.js:128` hardcode Washing Machine & Refrigerator prices in English/Hindi/Kannada.
  4. `public/advisor-booking.js:39` loads `services` and `addons` but omits `packages` (`packages/packing-*`).
  5. `functions/catalog-booking.js` / `catalog-pricing.js` ignore Logistics `addons` overlap (move bookings still price AC at hardcoded `₹800 + ₹1,400 = ₹2,200` instead of Firestore `₹920 + ₹1,900 = ₹2,820`), and support no promos, discounts, or tax rules.

### Flow 3 — PackZen Digital (Websites, E-commerce, SEO, Care Plans)
`Static HTML (10 files in public/digital/) → submitLead() lead capture → Manual Admin creation (public/admin-ecosystem.js → functions/digital-projects.js)`
- **Where centralization breaks:** Every package tier (`₹7,999`, `₹14,999`, `from ₹29,999`, `₹999/month`), budget selector, advance expectation (`50%` / `₹7,500`), Admin modal dropdown (`admin-ecosystem.js:1483-1486,1518`), backend fallback label (`digital-projects.js:79`), unit economics assumption (`admin-ecosystem.js:71-72`), and chatbot reply (`assistant-kb.js:88`) is hardcoded. There is no Digital pricing schema in Firestore and no self-serve customer online checkout.

---

## Detailed Line-Item Audit

*(Status Legend: **1** = Centrally editable from Admin · **2** = Editable, not synced everywhere · **3** = Hardcoded · **4** = Not yet implemented)*

### A. PackZen Logistics (29 Items)

| # | Pricing Item | Current Value / Rule | Status | Where Defined & Consumed / Gap |
|---|---|---|---|---|
| 1 | Tata Ace vehicle rates | Base `₹1,500`, `5 km` incl., `₹24/km`, `1` helper, `60m` free wait, `₹300/hr` overtime, cap `40` | **3** | Hardcoded in `functions/pricing-engine-v2.js`, `public/pricing-engine-v2.js`, `public/js/core/pricing-engine-v2.js`; `₹2,150` card in `public/index.html`, `public/pzchatbot.js`, `functions/assistant-kb.js`, `assistant-ai.js`, and 18+ Logistics SEO HTML pages |
| 2 | 14 ft Truck rates | Base `₹2,900`, `5 km` incl., `₹32/km`, `2` helpers, `90m` wait, `₹400/hr` overtime, cap `80` | **3** | Hardcoded in both `pricing-engine-v2.js`; `₹4,200` card in `index.html`, chatbots, SEO pages |
| 3 | 17 ft Truck rates | Base `₹4,500`, `5 km` incl., `₹40/km`, `3` helpers, `120m` wait, `₹500/hr` overtime, cap `120` | **3** | Hardcoded in both `pricing-engine-v2.js` (`4500 + 3*650 = ₹6,450`); `index.html` calculator card shows `₹6,450` while summary copy, SEO pages & chatbots say `from ₹6,500` |
| 4 | 22 ft Truck rates | Base `₹6,500`, `5 km` incl., `₹52/km`, `4` helpers, `180m` wait, `₹700/hr` overtime, cap `180` | **3** | Hardcoded in both `pricing-engine-v2.js`; `₹9,100` card in `index.html`; `4 BHK ₹11k+` / `Villa ₹14k+` hardcoded in `pzchatbot.js` & `assistant-kb.js` |
| 5 | Minimum fare floor | `minimumFare: ₹1,999` | **3** | Hardcoded in `pricing-engine-v2.js:43` (and referenced in `tools/seedCatalog.js` comment) |
| 6 | Extra helper / labour rate | `pricePerHelper: ₹650` | **3** | Hardcoded in `pricing-engine-v2.js:138`; **drifts** in `public/index.html:1138-1140` `<select>` labels (`+₹400 / +₹800 / +₹1200`) |
| 7 | Floor & lift handling rates | `withLift: ₹100`, `withoutLift: ₹300`, `heavyStairSurcharge: ₹180` | **3** | Hardcoded in `pricing-engine-v2.js:131-135`; **drifts** in `public/index.html:936-947` floor dropdown labels (`+₹500 / +₹1,000 / +₹1,750`) |
| 8 | Inventory volumetric weights | 34 item unit weights + `heavyItemsList` | **3** | Hardcoded in `pricing-engine-v2.js:118-127`; stale `FURNITURE_PRICES` map also remains in `public/script.js:76-119` |
| 9 | Carton unit & box display price | `cartonUnit: 1` (priced via packing tier `₹20/₹35/₹60` if packing on) | **3** | Hardcoded in `pricing-engine-v2.js:128`; **drifts** in `public/index.html:1023` and `public/script.js:458` (`₹50 each` / `₹50 per box`) |
| 10 | Packaging quality tiers | `basic: ₹20`, `premium: ₹35`, `ultraCrate: ₹60` per unit | **2** | Editable in Admin → Packages (`packages/packing-basic/standard/premium/crating`, incl. `Standard ₹28`) for standalone `services.html` orders, **but ignored** by move quote engine & checkout |
| 11 | Move AC uninstall + reinstall | Engine: `₹800 + ₹1,400 = ₹2,200`; Catalog: `₹920 + ₹1,900 = ₹2,820` | **2** | Editable in Admin → Add-ons (`addons/ac-uninstallation`, `addons/ac-installation`) for standalone Home Services, **but ignored & contradicted** by `pricing-engine-v2.js:143-144` & `public/index.html:1046` (`₹2,200`) |
| 12 | Move carpenter add-on | `carpenterWork: ₹500` | **3** | Hardcoded in `pricing-engine-v2.js:146` and `public/index.html:1048` (`addons/carpenter` ₹149 is inactive/retired) |
| 13 | Move electrician add-on | `electricianWork: ₹450` | **3** | Hardcoded in `pricing-engine-v2.js:147` and `public/index.html:1050` (`addons/electrician` ₹149 is inactive/retired) |
| 14 | Move crane service | `craneRequirement: ₹3,500` | **3** | Hardcoded in `pricing-engine-v2.js:148` |
| 15 | Traffic corridor multipliers | `normal: 1.0`, `denseTraffic: 1.15`, `highwayExpress: 0.90` | **3** | Hardcoded in `pricing-engine-v2.js:98-102` |
| 16 | Night shift distance multiplier | `nightShift: 1.20` (+20%) | **3** | Hardcoded in `pricing-engine-v2.js:105` |
| 17 | Interstate surcharge | `interstateTax: 1.12` (+12%) | **3** | Hardcoded in `pricing-engine-v2.js:107,366-368` |
| 18 | Long carry surcharge | `pricePerMeter: ₹15` | **3** | Hardcoded in `pricing-engine-v2.js:151` |
| 19 | Storage daily rate | `storage.pricePerDay: ₹250` | **3** | Hardcoded in `pricing-engine-v2.js:152` — **and currently unused** inside `calculateQuoteV4()` despite `storageService` / `storageDays` inputs in `public/index.html:1054-1059` |
| 20 | Mini move flat offer | `₹1,499` (≤5 items, ≤10 km, ≤2 floors no lift, no packing) | **3** | Hardcoded in `pricing-engine-v2.js:161`, `index.html:220,514`, `pzchatbot.js`, `assistant-kb.js`, `assistant-ai.js`, `sales.js:137`, BTM/Koramangala/PG/Single-item SEO pages |
| 21 | Weekday saver automatic discount | `3%` off (Tue–Thu, dates 5–25) | **3** | Hardcoded in `pricing-engine-v2.js:160`, `pzchatbot.js:612`, `assistant-kb.js:54`, `assistant-i18n.js:135`, `sales.js:137` |
| 22 | Advisor / Sent-Quote size presets | Preset inventories (`1rk`, `1bhk`, `2bhk`, `3bhk`, etc.) | **3** | Hardcoded in `functions/sales.js:15-20` and mismatched in `public/advisor-booking.js:17-27` (e.g., `1rk` 8 vs 10 cartons) & `public/script.js:37-70` legacy values |
| 23 | Partner commission % | `platformCommissionPercent: 10%` | **3** | Hardcoded in `pricing-engine-v2.js:46` |
| 24 | Moving BHK catalog packages | `moving-1rk` (`₹2,999`) .. `moving-4bhk` (`₹16,999`) | **2** | Editable in Admin → Packages (`isActive: false` placeholders), **not connected** to `calculateServerQuote` or move checkout |
| 25 | Move booking advance % | Default `15%` (`system_config/pricing.advancePercent`) | **2** | Read dynamically by `calculateServerQuote`, `createSentQuote`, `getPublicPricingConfig`, and `public/script.js`, **but no Admin UI exists** to edit `system_config/pricing`; `assistant-ai.js:141` & `legal/terms.html:304` hardcode `15%` |
| 26 | Move full-online payment discount | Default `₹200` (`system_config/pricing.fullPaymentDiscount`) | **2** | Read dynamically by `calculateServerQuote`, `getPublicPricingConfig`, and `public/script.js`, **but no Admin UI exists** to edit `system_config/pricing`; `index.html:1162` (`₹200 instant discount`) & `assistant-ai.js:141` are static; `legal/terms.html:305` claims `5% discount` |
| 27 | Post-assignment cancellation fee | `₹300` policy text | **3** | Hardcoded in `public/index.html:1428`; no Admin parameter or automated deduction in `payment-refund.js` |
| 28 | Move pass-through expenses | `tollsEstimate`, `parkingEstimate`, `societyEntryFee` | **4** | Supported in `pricing-engine-v2.js`, **but missing** Admin presets and customer booking UI inputs |
| 29 | Standalone car transport | Listed as "Coming soon" | **4** | Listed in `public/marketplace.js:30` and `car-transport-bangalore.html`; no pricing engine, catalog entry, or booking flow |

### B. PackZen Home Services (11 Items)

*(All 11 active seeded items share the same partial-sync pattern: **Admin → Services Catalog (`public/admin-services.js`) → Firestore (`services`/`addons`) → `services.html` & `advisor-booking.js` & `catalog-booking.js` checkout are live**, while static SEO pages, homepage/chatbots, and Move add-ons are NOT synchronized.)*

| # | Catalog Item (Firestore ID) | Seeded Rate | Status | Synchronized Surfaces vs Static / Desynced Surfaces |
|---|---|---|---|---|
| 30 | AC Repair inspection (`services/ac-repair-inspection`) | `₹290` fixed | **2** | Live in Admin/Firestore/`services.html`/`advisor`/`catalog-booking`/`assistant-functions.js`; hardcoded `₹290` in `ac-service-repair`, `ac-gas-refill`, `ac-appliance-maintenance` HTML |
| 31 | AC Service (`services/ac-service-standard`) | `₹500` / AC | **2** | Live in Admin/Firestore/`services.html`/`advisor`/`catalog-booking`/`assistant-functions.js`; hardcoded `₹500` in `index.html:220` & 4 AC/PG HTML pages |
| 32 | AC Deep Service (`services/ac-service-deep`) | `₹690` / AC | **2** | Live in Admin/Firestore/`services.html`/`advisor`/`catalog-booking`/`assistant-functions.js`; hardcoded `₹690` in `ac-service-repair-bangalore.html` |
| 33 | AC Gas Refill (`services/ac-gas-refill`) | `₹2,760` / AC | **2** | Live in Admin/Firestore/`services.html`/`advisor`/`catalog-booking`/`assistant-functions.js`; hardcoded `₹2,760` in 4 AC SEO HTML pages |
| 34 | AC Installation (`addons/ac-installation`) | `₹1,900` / AC | **2** | Live in Admin/Firestore/`services.html`/`advisor`/`catalog-booking`; hardcoded in 3 AC SEO pages, **omitted** by `assistant-functions.js` (`services`-only query), and contradicted by Move engine (`₹1,400`) |
| 35 | AC Uninstallation (`addons/ac-uninstallation`) | `₹920` / AC | **2** | Live in Admin/Firestore/`services.html`/`advisor`/`catalog-booking`; hardcoded in 3 AC SEO pages, **omitted** by `assistant-functions.js`, and contradicted by Move engine (`₹800`) |
| 36 | Washing Machine Repair (`services/wm-repair-visit`) | `₹290` fixed | **2** | Live in Admin/Firestore/`services.html`/`advisor`/`catalog-booking`/`assistant-functions.js`; hardcoded in `washing-machine-repair`, `pg-coliving` HTML, `assistant-kb.js:91`, `assistant-i18n.js:128` |
| 37 | Washing Machine Install (`services/wm-install`) | `₹520` / item | **2** | Live in Admin/Firestore/`services.html`/`advisor`/`catalog-booking`/`assistant-functions.js`; hardcoded in 2 WM SEO HTML pages, `assistant-kb.js:91`, `assistant-i18n.js:128` |
| 38 | Washing Machine Uninstall (`services/wm-uninstall`) | `₹350` / item | **2** | Live in Admin/Firestore/`services.html`/`advisor`/`catalog-booking`/`assistant-functions.js`; hardcoded in 2 WM SEO HTML pages, `assistant-kb.js:91`, `assistant-i18n.js:128` |
| 39 | Refrigerator Repair (`services/fridge-repair-visit`) | `₹290` fixed | **2** | Live in Admin/Firestore/`services.html`/`advisor`/`catalog-booking`/`assistant-functions.js`; hardcoded in 2 Fridge SEO HTML pages, `assistant-kb.js:91`, `assistant-i18n.js:128` |
| 40 | Refrigerator Gas Refill (`services/fridge-gas-refill`) | `₹2,300` / item | **2** | Live in Admin/Firestore/`services.html`/`advisor`/`catalog-booking`/`assistant-functions.js`; hardcoded in 2 Fridge SEO HTML pages, `assistant-kb.js:91`, `assistant-i18n.js:128` |

### C. PackZen Digital (6 Items)

| # | Pricing Item | Current Value / Rule | Status | Where Defined & Consumed / Gap |
|---|---|---|---|---|
| 41 | Starter Website package | `₹7,999` one-time | **3** | Hardcoded in all 10 `public/digital/*.html` pages, `admin-ecosystem.js:1484,1518`, `digital-projects.js:79`, `assistant-kb.js:88`, `assistant-i18n.js:126-127` |
| 42 | Business Website package | `₹14,999` one-time | **3** | Hardcoded in all 10 `public/digital/*.html` pages, `admin-ecosystem.js:71,1485,1518`, `assistant-kb.js:88`, `assistant-i18n.js:126-127` |
| 43 | Booking / E-commerce / Advanced Website | `from ₹29,999` quoted | **3** | Hardcoded in all 10 `public/digital/*.html` pages, `admin-ecosystem.js:1486,1518`, `assistant-kb.js:88`, `assistant-i18n.js:126-127` |
| 44 | Website Care Plan / Maintenance | `₹999/month` | **3** | Hardcoded in all 10 `public/digital/*.html` pages, `admin-ecosystem.js:72`, `assistant-kb.js:88`; no subscription/pricing config in Admin |
| 45 | Digital enquiry budget tiers & 50% advance terms | `<₹10k`, `₹10k–20k`, `₹20k–50k`, `₹50k+`; `50% advance` (`₹7,500` modal default) | **3** | Hardcoded in all 10 `public/digital/*.html` forms & FAQ copy, `admin-ecosystem.js:1499` |
| 46 | Digital self-serve quotation & online Razorpay checkout | Lead-only capture | **4** | Customer Digital pages only call `submitLead`; projects are priced manually in Admin via `createDigitalProject`, with zero customer checkout flow |

### D. Cross-Division Discounts, Checkout Bounds, Taxes & Admin Finance (7 Items)

| # | Pricing Item | Current Value / Rule | Status | Where Defined & Consumed / Gap |
|---|---|---|---|---|
| 47 | Dynamic Promo Codes (`promos/{CODE}`) | Flat `₹` or `%` (`active`, `max`, `used`, optional dates/limits) | **2** | Admin UI (`public/admin.html:838,1597`) writes `promos/{CODE}`; server (`promo.js`) applies to Moves / Sent Quotes / Advisor Moves; **missing** Admin UI fields for `startsAt`/`expiresAt`/`minOrder`/`maxDiscount`/`firstBookingOnly`, client preview cap fallback `0.5` vs `0.30`, and **absent** from Home Services & Digital |
| 48 | Referral code discount | `₹200` off friend's first move | **3** | Hardcoded in `functions/promo.js:17`, `pricing-engine-v2.js:154`, `index.html:1383`, and drifted `|| 100` fallback in `public/script.js:3627` |
| 49 | Promo discount max cap | `30%` (`0.30` of service subtotal) | **3** | Hardcoded in `pricing-engine-v2.js:154` (drifted `|| 0.5` fallback in `public/script.js:3646`) |
| 50 | Online payment min / max bounds | Max `₹100,000`; move min advance `₹199`, min full `₹500` | **3** | Hardcoded in `functions/move-payment.js:24`, `functions/catalog-pricing.js:16`, `public/catalog-booking.js:25`, `public/script.js:1644-1651` |
| 51 | Admin Unit Economics baselines | Logistics `₹5k`, HS `₹1.5k`, Digital `₹14,999` / `₹999` targets | **3** | Hardcoded `DEFAULT_ASSUMPTIONS` in `public/admin-ecosystem.js:68-75` |
| 52 | Home Services promos, advance % & full-pay discount | Not supported (100% full-pay only) | **4** | `functions/catalog-payment.js` & `public/catalog-booking.js` do not support promo codes, `system_config/pricing` advance %, or full-payment discounts |
| 53 | Centralized Tax / GST rate configuration | Manual `0–28%` on Bills UI; hardcoded `1.12` interstate only | **4** | Only `public/admin-bills.js` lets Admin manually type GST% per invoice (`settings/billing.gstin`); checkout and quote engines assume GST-inclusive pricing with no Admin tax config |

---

## Exact List of Gaps Blocking 100% Centralised Pricing

1. **Zero Admin UI for Logistics or Global Payment Config:** No Admin tab exists to edit `system_config/pricing` (`advancePercent`, `fullPaymentDiscount`) or Logistics rate tables (vehicles, per-km, helpers, floors, packing, specialized trades, multipliers, mini move, weekday saver, referral, promo cap, waiting/cancellation fees).
2. **Duplicated Static `PRICING_CONFIG`:** Rates are frozen inside `functions/pricing-engine-v2.js`, `public/pricing-engine-v2.js`, and legacy `public/js/core/pricing-engine-v2.js` instead of loading from a single Firestore pricing config document with safe schema validation & caching.
3. **Hardcoded Customer UI & Legal Contradictions:**
   - `public/index.html` hardcodes helper dropdowns (`+₹400` vs billed `₹650`), floor hints (`+₹500/+₹1,000/+₹1,750`), carton hint (`₹50 each`), trade prices (`₹2,200`, `₹500`, `₹450`), `₹200 instant discount`, and summary cards (`₹2,150–₹9,100`, `from ₹6,500` vs `₹6,450` card).
   - `public/legal/terms.html` states `5%` full-payment discount (actually `₹200`) and `₹200/hr` waiting charge (actually `₹300–₹700/hr`).
   - `public/pricing-engine-v2.js` defines `storage.pricePerDay: 250`, but `calculateQuoteV4()` never computes storage charges.
4. **Static SEO Landing Pages Bypass Firestore Catalog & Engine:** 9 Home Services pages, 26 Logistics SEO pages, and 10 Digital pages contain hardcoded rupee prices across visible copy, comparison tables, and JSON-LD structured data instead of hydrating from Firestore/public config.
5. **Catalog vs Engine Split & Partial Queries:**
   - Move bookings ignore Firestore `addons/ac-installation` (`₹1,900`) & `addons/ac-uninstallation` (`₹920`) and bill `₹1,400` + `₹800`.
   - `functions/assistant-functions.js:27` loads only `services` (skipping `addons` and `packages`); `functions/assistant-kb.js` and `assistant-i18n.js` hardcode Home Service, Logistics, and Digital figures; `public/advisor-booking.js:39` omits `packages`.
6. **PackZen Digital Has No Catalog / Quote / Checkout Model:** Digital packages and Care Plans live only in static HTML, `admin-ecosystem.js` dropdowns, and chatbot strings, with no Firestore package collection or online payment path.
7. **Missing Cross-Division Commercial Controls:** Promo UI omits validity dates, `minOrder`, `maxDiscount`, and `firstBookingOnly`; Home Services checkout lacks promos, advance %, and full-pay discount; GST/tax rules and invoice terms are not centrally configured.

---

## Recommended Implementation Plan

1. **Phase A — Unified Firestore Schema & Rules (`system_config/pricing_v1`):**
   - Extend `system_config/pricing` (or create `system_config/logistics_pricing`, `system_config/commercial_rules`) in Firestore with strict schema validation in `firestore.rules` (Admin write, public read-safe summary or served via cached public HTTP endpoint like `getPublicPricingConfig` + callable/server read).
   - Include: all 4 Logistics vehicles, floor/labour/long-carry/storage rates, specialized trades, multipliers, `miniMove`, `weekdaySaver`, `advancePercent`, `fullPaymentDiscount`, `referralAmount`, `maxPromoFraction`, `gstConfig`, and checkout min/max bounds.
2. **Phase B — Single Source of Truth in Catalog & Digital:**
   - Add a `digital` category and package/addon documents (`starter-website`, `business-website`, `advanced-website`, `care-plan`) into Firestore `serviceCategories` / `packages` / `services`, manageable via Admin → Services Catalog.
   - Reconcile Logistics AC/packing add-ons (`ac-installation`, `ac-uninstallation`, `packing-*`) so `pricing-engine-v2.js` and `catalog-pricing.js` read the exact same Firestore rates (single source of truth).
3. **Phase C — Admin Pricing Control Center (`public/admin.html`):**
   - Build a dedicated **Pricing & Offers** Admin tab covering: Logistics rates & multipliers, Automatic Offers (`miniMove`, `weekdaySaver`), Payment & Discount Rules (`system_config/pricing`, `referralAmount`, `maxPromoFraction`, full promo fields `startsAt/expiresAt/minOrder/maxDiscount/firstBookingOnly`), Digital Packages, and GST settings — backed by audited Admin-only Cloud Function or validated Firestore writes + cache invalidation.
4. **Phase D — Backend & Frontend Engine Refactor (Keep Code Defaults Only as Emergency Fallback):**
   - Refactor `functions/index.js`, `functions/sales.js`, `functions/catalog-pricing.js`, and `functions/assistant-functions.js` (loading `services` + `packages` + `addons` + `system_config`) to compute all quotes/checkouts from Firestore config with short-TTL caching.
   - Expose a single public cached pricing JSON endpoint (`getPublicPricingConfig`) consumed on page load by `public/index.html`, `public/script.js`, `public/advisor-booking.js`, `public/pzchatbot.js`, `public/digital/*.html`, and data-bound badges (`data-pz-price="..."`) across SEO service pages so copy, JSON-LD/UI hints, calculator labels, quotations, and Razorpay checkout never drift.
   - Fix `storage` computation in `calculateQuoteV4()` and remove conflicting stale labels in `public/index.html` and `public/legal/terms.html`.
5. **Phase E — Verification & Regression Gate:**
   - Add automated tests proving: editing any price in Firestore (`logistics`, `home_services`, `digital`, `promos`, `system_config/pricing`) propagates to `getPublicPricingConfig`, `calculateServerQuote`, `createSentQuote`, `catalog-booking`, customer display helpers, and Razorpay `createOrder` amounts simultaneously.
