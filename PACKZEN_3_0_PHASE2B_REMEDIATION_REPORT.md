# PACKZEN 3.0 — PHASE 2B REMEDIATION REPORT

**Branch:** `feature/unified-packzen3-seo-geo` (`bca0a195`)  
**Target Production Project:** `packzen-e7539` (unmodified)  
**Target Staging Project:** `packzen-staging-3` (config-gated locally only; no deploy performed)  

---

## 1. Files Changed / Created in Phase 2B

### Created
- `functions/payment-environment-guard.js` — Centralized server-side Razorpay credential and environment guard.
- `functions/cors-policy.js` — Environment-gated CORS origin allow-list and middleware factory.
- `functions/test/payment-environment-guard.test.js` — Unit and handler tests covering Razorpay environment isolation and environment-gated CORS behavior.
- `PACKZEN_3_0_PHASE2B_REMEDIATION_REPORT.md` — This remediation and verification report.

### Modified
- `functions/index.js` — Wired `createGuardedRazorpay`, `PaymentEnvironmentError`, and `cors-policy` (`createCorsMiddleware`, `isCorsOriginAllowed`, `PRODUCTION_PAYMENT_ORIGINS`, `PRODUCTION_CONFIG_ORIGINS`) into payment, refund, reconciliation, balance, and pricing-config endpoints.
- `functions/catalog-booking.js` — Wired `createGuardedRazorpay`, `PaymentEnvironmentError`, and `createCorsMiddleware` into catalog service order creation and payment verification (`createServiceRazorpayOrder`, `verifyServiceRazorpayPayment`).
- `functions/site-health.js` — Wired `isCorsOriginAllowed(origin, ALLOWED_ORIGINS)` into `logClientError` while preserving the `ALLOWED_ORIGINS` production constant.
- `tests/test_pricing.js` — Replaced obsolete V2 assertions with V4 pricing assertions matching `public/pricing-engine-v2.js` and `functions/pricing-engine-v2.js`, and fixed exit code propagation (`process.exit(1)` on failure).
- `functions/package.json` — Added `test:payment-guard` script and wired `booking-idempotency.test.js`, `csp-integrity.test.js`, and `payment-environment-guard.test.js` into `scripts.test` with zero duplicate entries (72 test scripts total).
- `tests/rules/package.json` — Wired `persistence-emulator.test.mjs` and `submitlead-integration.test.mjs` into `scripts.test`.
- `tests/rules/submitlead-integration.test.mjs` — Corrected `automation_outbox` query/filter assertions so top-level `data.division` is inspected instead of nonexistent `data.payload.division` and all outbox docs are fetched (since `home_service.requested` stores `payload.serviceId` rather than `payload.leadId`).

All prior Phase 2A changes, prior worktree edits, and production backup artifacts (`firebase.rollback.json`, `firestore.rules.prod_backup`, `functions_prod_backup/`) were preserved intact. Duplicate frontend files under `public/js/core/` were left untouched as instructed.

---

## 2. Problems Fixed

### Priority 1 — Razorpay Environment Security (`functions/payment-environment-guard.js`, `functions/index.js`, `functions/catalog-booking.js`)
- Implemented `resolvePaymentEnvironment`, `assertRazorpayEnvironment`, `createGuardedRazorpay`, and `PaymentEnvironmentError` (`status: 503`, `httpsCode: "failed-precondition"`, generic `publicMessage: "Payment gateway is unavailable in this environment."`).
- Uses trusted server-side project resolution from `functions/staging-notification-guard.js` (`resolveCurrentProjectId`, `isEmulatorEnvironment`, `isProductionEnvironment`) and never trusts any client-supplied environment indicators.
- Fails closed whenever project identification is missing or ambiguous, when running inside a local emulator, or whenever a live key (`rzp_live_*`) is present in any non-production environment.
- Rejects missing or malformed `RAZORPAY_KEY_ID` (must match `/^rzp_(live|test)_[A-Za-z0-9]+$/i`) and missing `RAZORPAY_KEY_SECRET` before constructing a `Razorpay` SDK client or performing secret-based HMAC checks.
- Logs only structured non-sensitive metadata (`reason`, `environment`, `emulator`) and never logs or exposes key IDs, key prefixes, secrets, or credentials.
- Applied uniformly across:
  - `createRazorpayOrder` (`functions/index.js`)
  - `verifyRazorpayPayment` (`functions/index.js`)
  - `reconcileRazorpayPayments` (`functions/index.js`)
  - `adminRefundPayment` (`functions/index.js`)
  - `createBalanceOrder` and `verifyBalancePayment` via `customerCallable` (`functions/index.js`)
  - `createServiceRazorpayOrder` and `verifyServiceRazorpayPayment` (`functions/catalog-booking.js`)

### Priority 2 — Environment-Gated Staging CORS (`functions/cors-policy.js`, `functions/index.js`, `functions/catalog-booking.js`, `functions/site-health.js`)
- Defined `STAGING_ORIGINS`:
  - `https://packzen-staging-3.web.app`
  - `https://packzen-staging-3.firebaseapp.com`
  - `https://staging.packzenblr.in`
- `getAllowedOrigins` / `isCorsOriginAllowed` append `STAGING_ORIGINS` only when `!stagingGuard.isProductionEnvironment(options)`. Production (`packzen-e7539`, non-emulator) retains its exact original origin lists without broadening.
- Applied across payment endpoints in `functions/index.js`, `getPublicPricingConfig` in `functions/index.js`, catalog payment endpoints in `functions/catalog-booking.js`, and `logClientError` in `functions/site-health.js`.

### Priority 3 — Pricing Regression (`tests/test_pricing.js`)
- **Root Cause:** `functions/pricing-engine-v2.js` and `public/pricing-engine-v2.js` implement PackZen's approved V4.2.0 pricing model, whereas `tests/test_pricing.js` was an obsolete V2 test script:
  - It passed removed V2 fields (`houseValue`, `vehicleHtmlValue`), causing V4 to fall back/auto-upgrade vehicles.
  - It asserted V2 rates (`base 1000`, `labour 400`, `floor 200`, `packing 25`, `capacity 600`) instead of V4 rates (`tata_ace` base ₹1,500 + 1 helper ₹650 = ₹2,150; `truck_14ft` base ₹2,900 + 2 helpers ₹1,300 = ₹4,200; floor `100`/`300` with heavy stair surcharge `180`; packing `20/unit`).
  - It did not call `process.exit(1)` on failures.
- **Verified V4 Calculation vs Customer-Facing Cards:**
  - `public/index.html` vehicle selector cards match V4 exactly: Tata Ace ₹2,150 (`1500 + 650`), 14 ft Truck ₹4,200 (`2900 + 1300`), 17 ft Truck ₹6,450 (`4500 + 1950`), 22 ft Truck ₹9,100 (`6500 + 2600`). *(Note: marketing summary copy elsewhere in HTML/chatbot rounds ₹6,450 up to "from ₹6,500" for 2 BHK).*
  - 1RK case (`tata_ace`, 15 km, bed + fridge + washing machine + 5 cartons = 27 units, 2 floors no lift, packing): `1500 + (15-5)*24 (240) + 650 + 2*300 (600) + 27*20 (540) = 3530`.
  - 2BHK case (`truck_14ft`, 20 km, 2 beds + 2 wardrobes + sofa + fridge + 10 cartons = 74 units, 6 heavy items, 5 floors with lift, +1 extra helper, packing): `2900 + (20-5)*32 (480) + 3*650 (1950) + (5*100 + 5*180) (1400) + 74*20 (1480) = 8210`.
- Updated `tests/test_pricing.js` to validate V4 inputs, vehicle card base prices, full 1RK (`3530`) and 2BHK (`8210`) breakdowns, 15% advance amounts, and non-zero exit on failure.

### Priority 4 — Test Wiring (`functions/package.json`, `tests/rules/package.json`, `tests/rules/submitlead-integration.test.mjs`)
- Wired `test/booking-idempotency.test.js`, `test/csp-integrity.test.js`, and `test/payment-environment-guard.test.js` into `functions/package.json` `scripts.test` with zero duplicate entries (verified 72 unique scripts).
- Wired `persistence-emulator.test.mjs` and `submitlead-integration.test.mjs` into `tests/rules/package.json` `scripts.test` alongside `firestore.rules.test.mjs` and `phase1-unified-security.test.mjs`.
- Fixed two outbox assertion bugs uncovered immediately upon running `tests/rules/submitlead-integration.test.mjs`: `automation_outbox` stores `division` as a top-level field (`data.division`), and `home_service.requested` uses `payload.serviceId` rather than `payload.leadId`.

---

## 3. Verification Results (All Executed After Final Edits)

| Check / Suite | Command | Result |
|---|---|---|
| Razorpay Guard & Staging CORS Suite | `npm --prefix functions run test:payment-guard` | **PASS** — Exit `0` (`10/10` tests in `2` suites passed: prod live key allowed, staging/emulator/missing/ambiguous live key rejected with zero secret leakage, test keys allowed in staging/emulator, missing/malformed keys fail closed, all 7 payment entrypoints blocked in staging with live key, dynamic CORS verified via unit & Express `OPTIONS` checks) |
| V4 Pricing Regression Suite | `node tests/test_pricing.js` | **PASS** — Exit `0` (4 vehicle card totals `2150/4200/6450/9100` + 1RK `3530` + 2BHK `8210` V4 breakdowns passed) |
| Multi-Scenario Pricing Suite | `node tests/test_50_scenarios.js` | **PASS** — Exit `0` (`384` scenarios passed: promo cap, minimum fare, distance monotonicity) |
| Full Cloud Functions Suite (72 files) | `npm --prefix functions test` | **PASS** — Exit `0` (`booking-idempotency.test.js`: `17 passed, 0 failed`; `csp-integrity.test.js`: `6 passed, 0 failed`; `frontend-environment-resolver.test.js`: `26 passed`; `payment-environment-guard.test.js`: `10 passed, 0 failed`; `production-release.test.js`: `58 passed, 0 failed`; all other suites passed) |
| Firestore Rules & Emulator Integration Suite | `npm --prefix tests/rules test` | **PASS** — Exit `0` (`firestore.rules.test.mjs`: `195 cases, 195 passed, 0 failed, 3 known-open documented`; `phase1-unified-security.test.mjs`: `39 cases, 39 passed, 0 failed`; `persistence-emulator.test.mjs`: `10/10 PASSED`; `submitlead-integration.test.mjs`: `11/11` — `8 functional + 3 outbox assertions` passed) |
| Node Syntax Checks (`node -c`) | `node -c` on all 8 created/modified JS/MJS files | **PASS** — Exit `0` on `payment-environment-guard.js`, `cors-policy.js`, `index.js`, `catalog-booking.js`, `site-health.js`, `payment-environment-guard.test.js`, `tests/test_pricing.js`, `tests/rules/submitlead-integration.test.mjs` |
| Test Wiring Deduplication & Secret-Log Audit | Script inspection & `Select-String` scan | **PASS** — `functions/package.json` contains `72` unique test scripts (`[]` duplicates); no hardcoded secrets or credential logs in new/edited guards |

---

## 4. Remaining Issues / Next Release Gates

1. **Staging GCP Infrastructure & Secrets (External / Pre-Deploy):** `packzen-staging-3` project provisioning, billing link, Secret Manager (`RAZORPAY_KEY_ID` with `rzp_test_*`, `RAZORPAY_KEY_SECRET`, Brevo/MSG91/webhook secrets), and staging Firebase Web App configuration in `public/env-config.js` (replacing null placeholders before staging deploy) remain external setup steps outside local code edits.
2. **Release Preflight Blocker (`scripts/pz-release.js`):** Local worktree contains many uncommitted changes across Phase 1–3B; `pz-release.js` also restricts release branches (currently on `feature/unified-packzen3-seo-geo`). Clean commit/merge planning is still needed prior to an actual release.
3. **Marketing Copy Consistency (Non-blocking):** Customer-facing summary bands in `public/index.html` and `public/pzchatbot.js` display `"from ₹6,500"` for 2 BHK (`17 ft truck`), whereas `PRICING_CONFIG.vehicles.truck_17ft` and the homepage calculator vehicle card display `₹6,450` (`4500 + 3 * 650`). Left untouched pending product decision.
4. **Legacy Duplicate Frontend Scripts:** `public/js/core/pricing-engine-v2.js` and `public/js/core/script.js` remain deferred per Phase 2B safeguards.

---

## 5. Safeguard & Git Confirmation

- Stayed strictly on local branch `feature/unified-packzen3-seo-geo` at commit `bca0a195`.
- No `git commit`, `git push`, branch switch, reset, stash, merge, or clean was executed.
- No Firebase Hosting, Firestore rules/indexes, or Cloud Functions deployment was executed.
- No production Firebase (`packzen-e7539`) resources or Secret Manager entries were modified or printed.
- Existing backups (`firebase.rollback.json`, `firestore.rules.prod_backup`, `functions_prod_backup/`) and all Phase 2A edits were preserved.
