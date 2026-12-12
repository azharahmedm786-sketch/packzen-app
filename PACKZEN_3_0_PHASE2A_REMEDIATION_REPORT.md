# PACKZEN 3.0 — PHASE 2A REMEDIATION REPORT

**Date:** 2026-12-05  
**Branch:** `feature/unified-packzen3-seo-geo` (HEAD: `bca0a195`)  
**Scope:** Phase 2A — Frontend `/env-config.js` coverage, fail-closed Cloud Function endpoint resolution, and resolver test hardening (strictly local edits only).

---

## 1. Files Changed

### 1.1 Public HTML Pages — Added `<script src="/env-config.js?v=2"></script>` before `</head>` (51 files)
- **Root service, business, estimate, and SEO pages (41 files):**
  - `public/ac-appliance-maintenance-for-businesses-bangalore.html`
  - `public/ac-gas-refill-bangalore.html`
  - `public/ac-installation-uninstallation-bangalore.html`
  - `public/ac-service-repair-bangalore.html`
  - `public/bike-transport-bangalore.html`
  - `public/business.html` (also updated inline `submitLead` resolution to fail closed)
  - `public/car-transport-bangalore.html`
  - `public/corporate-employee-relocation-bangalore.html`
  - `public/estimate.html` (also updated inline `submitLead` resolution to fail closed)
  - `public/furniture-dismantling-assembly-bangalore.html`
  - `public/house-shifting-bangalore.html`
  - `public/intercity-relocation-from-bangalore.html`
  - `public/office-relocation-bangalore.html`
  - `public/packers-and-movers-banashankari.html`
  - `public/packers-and-movers-bangalore-areas.html`
  - `public/packers-and-movers-bangalore.html`
  - `public/packers-and-movers-bellandur.html`
  - `public/packers-and-movers-btm-layout.html`
  - `public/packers-and-movers-electronic-city.html`
  - `public/packers-and-movers-hebbal.html`
  - `public/packers-and-movers-hennur.html`
  - `public/packers-and-movers-hsr-layout.html`
  - `public/packers-and-movers-indiranagar.html`
  - `public/packers-and-movers-jayanagar.html`
  - `public/packers-and-movers-jp-nagar.html`
  - `public/packers-and-movers-koramangala.html`
  - `public/packers-and-movers-kr-puram.html`
  - `public/packers-and-movers-malleshwaram.html`
  - `public/packers-and-movers-marathahalli.html`
  - `public/packers-and-movers-rajajinagar.html`
  - `public/packers-and-movers-sarjapur-road.html`
  - `public/packers-and-movers-whitefield.html`
  - `public/packers-and-movers-yelahanka.html`
  - `public/packing-unpacking-services-bangalore.html`
  - `public/pg-coliving-services-bangalore.html`
  - `public/refrigerator-gas-refill-bangalore.html`
  - `public/refrigerator-repair-bangalore.html`
  - `public/shop-showroom-shifting-bangalore.html`
  - `public/single-item-shifting-bangalore.html`
  - `public/washing-machine-installation-bangalore.html`
  - `public/washing-machine-repair-bangalore.html`
- **Digital division pages (`public/digital/`, 10 files):**
  - `public/digital/booking-website-bangalore.html`
  - `public/digital/ecommerce-website-bangalore.html`
  - `public/digital/google-business-profile-seo-setup-bangalore.html`
  - `public/digital/index.html`
  - `public/digital/website-design-for-clinics-bangalore.html`
  - `public/digital/website-design-for-packers-movers-bangalore.html`
  - `public/digital/website-design-for-real-estate-bangalore.html`
  - `public/digital/website-design-for-restaurants-bangalore.html`
  - `public/digital/website-design-for-small-business-bangalore.html`
  - `public/digital/website-maintenance-bangalore.html`

### 1.2 Client JavaScript & Test Files (7 files)
- `public/catalog-booking.js`
- `public/pz-leads.js`
- `public/quote.js`
- `public/script.js`
- `public/js/core/script.js`
- `public/digital/digital.js`
- `functions/test/frontend-environment-resolver.test.js`

---

## 2. Problems Fixed

1. **Missing `/env-config.js` Imports on 51 Public HTML Pages:**
   - Added `<script src="/env-config.js?v=2"></script>` immediately before `</head>` across all 51 missing HTML pages so `window.PackZenEnv` and `window.ENV` load synchronously prior to both inline form scripts (`business.html`, `estimate.html`) and deferred runtime scripts (`pz-stability.js`, `pz-leads.js`, `pzchatbot.js`, `digital.js`).
   - Preserved all existing SEO metadata, JSON-LD blocks, CSP headers, and page-specific functionality.
   - All **106** HTML files under `public/` now load `env-config.js` exactly once and before dependent runtime scripts.

2. **Removed Hardcoded Production Cloud Function URL Fallbacks & Enforced Fail-Closed Behavior:**
   - **`public/catalog-booking.js`:** Removed `|| "https://asia-south1-packzen-e7539.cloudfunctions.net"` fallback; `post()` rejects when base URL is unavailable, and `payOnline()` enforces `PackZenEnv.validateRazorpayCheckout()` so staging without `rzp_test_*` or unknown origins abort cleanly with a user-facing diagnostic.
   - **`public/pz-leads.js`:** Removed `|| "https://asia-south1-packzen-e7539.cloudfunctions.net/submitLead"` fallback; form submission fails closed with a clear message when `PackZenEnv.getFunctionUrl("submitLead")` returns `null`.
   - **`public/quote.js`:** Removed `|| "https://asia-south1-packzen-e7539.cloudfunctions.net"` fallback; `post()` rejects when `API` is `null`, and `book()` runs `PackZenEnv.validateRazorpayCheckout()` before calling `/createRazorpayOrder`.
   - **`public/script.js`:** Removed `|| "https://asia-south1-packzen-e7539.cloudfunctions.net"` fallback from `MOVE_PAYMENT_API`; `_authedPaymentPost()` returns `{ status: 503, data: { success: false, code: "env_unavailable", ... } }` if base URL is `null`; `startPayment()` now enforces `PackZenEnv.validateRazorpayCheckout()`; unused `notifyOwner()` is gated to `PackZenEnv.getEnvironment() === "production"` (same guard added to `public/js/core/script.js`).
   - **`public/digital/digital.js`:** Removed `|| "https://asia-south1-packzen-e7539.cloudfunctions.net/submitLead"` fallback; enquiry submission resets button state and shows an environment-unavailable message if `_submitUrl` is `null`.
   - **`public/business.html` & `public/estimate.html`:** Removed inline `|| "https://asia-south1-packzen-e7539.cloudfunctions.net/submitLead"` fallbacks; both forms fail closed with an error message when `FN` is `null`.

3. **Tightened Frontend Environment Resolver Tests:**
   - Updated Test `10.1` in `functions/test/frontend-environment-resolver.test.js` to strip single-line comments before scanning, preventing trailing comments such as `// packzenblr.in` from masking fallback URLs, and failing on any `cloudfunctions.net` reference outside `public/env-config.js` and HTML CSP wildcard headers (`https://*.cloudfunctions.net`).
   - Added Test `10.2` verifying all 106 public HTML files include `env-config.js` before any dependent runtime script (`firebase-config.js`, `pz-stability.js`, `pz-leads.js`, `pzchatbot.js`, `digital.js`, `catalog-booking.js`, `quote.js`, `script.js`, `window.PackZenEnv`).
   - Added Test `10.3` verifying unknown hostnames fail closed (`null` endpoints/config and blocked checkout) and zero production fallback URLs exist in guarded client modules.

---

## 3. Tests Executed & Actual Results

All checks below were executed after the final Phase 2A edits:

| Check / Suite | Command | Result |
| :--- | :--- | :--- |
| Frontend Environment Resolver | `npm --prefix functions run test:frontend-env` | **PASS** — 26 / 26 assertions passed (0 failures) |
| Full Functions Regression Suite | `npm --prefix functions test` | **PASS** — Exit code `0` across all chained test scripts (including `frontend-environment-resolver.test.js`, `deploy-guard.test.js`, `staging-wrapper.test.js`, `staging-notification-guard.test.js`, `production-release.test.js` [58/58]) |
| CSP & App Check Integrity | `node functions/test/csp-integrity.test.js` | **PASS** — 6 / 6 tests passed |
| Booking Idempotency & Alerts | `node functions/test/booking-idempotency.test.js` | **PASS** — 17 / 17 tests passed |
| Pricing Scenario Sweep | `node tests/test_50_scenarios.js` | **PASS** — 384 scenarios passed |
| Booking Security Check | `node tests/test_booking_security.js` | **PASS** — Exit code `0` |
| JS Syntax Check (`node -c`) | `node -c` on all 7 modified JS files + `public/env-config.js` | **PASS** — Exit code `0` |
| HTML & Inline Script Check | Node verification of all 106 `public/**/*.html` + `vm.Script` on inline scripts in `business.html` and `estimate.html` + `PackZenEnv` host matrix | **PASS** — 106/106 HTML files have 1 `env-config.js` `<script>` tag; inline scripts compile cleanly; host matrix verified |
| Hardcoded Cloud Function URL Scan | Recursive scan of all `public/**/*.js` and `public/**/*.html` (excluding `public/env-config.js` and CSP headers) | **PASS** — 0 matches remaining |

---

## 4. Remaining Issues (Deferred to Phase 2B / Infrastructure)

1. **Staging Infrastructure Not Yet Provisioned (Section A1/A5):** `packzen-staging-3` does not exist in Firebase, `.firebaserc` defaults to `packzen-e7539`, active CLI project is `packzen-e7539`, and `public/env-config.js` staging `apiKey`, `appId`, `googleMapsKey`, and `razorpayKey` remain empty (safely failing closed on staging/dev hosts).
2. **Backend Razorpay Live-Key Guard Missing (Section A3):** `functions/payment-environment-guard.js` is not yet implemented on the server.
3. **Backend CORS Origins Missing Staging Hosts (Section A4):** `functions/index.js`, `functions/catalog-booking.js`, and `functions/site-health.js` `ALLOWED_ORIGINS` do not include `packzen-staging-3.web.app`, `packzen-staging-3.firebaseapp.com`, or `staging.packzenblr.in`.
4. **Section B Items Still Pending Phase 2B:**
   - Failing `tests/test_pricing.js` (outdated `1RK` and `2BHK` expectations).
   - Unwired test scripts (`booking-idempotency.test.js`, `csp-integrity.test.js` omitted from `functions/package.json`; `persistence-emulator.test.mjs`, `submitlead-integration.test.mjs` omitted from `tests/rules/package.json`).
   - Duplicate/drifting `public/js/core/pricing-engine-v2.js` and `public/js/core/script.js` (`startPayment()` missing `Authorization: Bearer` header; dead `notifyOwner()` retained with production-only guard).
   - `scripts/pz-release.js` branch allow-list (`firebase-hosting-migration`, `main`) and clean-tree requirements, plus stray root files and legacy root `env-config.js`.
   - `templates/area-page.template.html` was not modified (only `public/` files were in Phase 2A scope); if area pages are regenerated from the template in the future, `/env-config.js?v=2` should be added to the template.

---

## 5. Security Observations

- **Fail-Closed Verification:** Any unrecognized hostname (e.g., `evil.example`) now resolves `getEnvironment()` to `"unknown"`, `getFunctionsBaseUrl()` and `getFunctionUrl()` to `null`, `validateRazorpayCheckout().ok` to `false`, and `getFirebaseConfig()` to `null`. None of the customer-facing booking, callback, digital enquiry, catalog checkout, or quote-link scripts can silently fall back to production `asia-south1-packzen-e7539.cloudfunctions.net`.
- **No Secret Exposure:** `public/env-config.js` staging credentials remain blank; no server secrets, private keys, or tokens were read, logged, or added to the repository.
- **Unrelated Work Preserved:** All prior uncommitted work across `firestore.rules`, `firestore.indexes.json`, `functions/`, `public/`, and `tests/rules/` was preserved intact.

---

## 6. Execution Boundary Confirmation

- **No Firebase deployment executed** (Hosting, Firestore, Functions, and Storage were not deployed).
- **No production Firebase resources or secrets modified.**
- **No Git commit, push, reset, rebase, merge, pull, or branch switch executed** (remains locally on `feature/unified-packzen3-seo-geo`).
- **All existing backups and rollback assets (`firebase.rollback.json`, `firestore.rules.prod_backup`, `functions_prod_backup/`) remain intact.**
