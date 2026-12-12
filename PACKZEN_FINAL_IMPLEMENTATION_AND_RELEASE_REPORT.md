# PACKZEN 3.0 — FINAL IMPLEMENTATION AND RELEASE REPORT

**Repository:** `azharahmedm786-sketch/packzen-app`  
**Branch / HEAD:** `feature/unified-packzen3-seo-geo` @ `bca0a195`  
**Production Target:** `packzen-e7539` (`https://packzenblr.in`) — **ONLY RELEASE TARGET (no deploy or data mutation executed)**  
**Staging (`packzen-staging-3`):** **Excluded per Owner Release Strategy Decision (`2026-12-11`)**  
**Report Date:** 2026-12-11  

---

## 1. Executive Verdict

**FINAL RELEASE VERDICT: `CONDITIONAL GO`** (Codebase, security rules, Firestore index parity, backend financial integrity, and automated local test suites are **READY**; live deployment remains gated exclusively on owner policy/credential inputs and explicit release authorization to consolidate Git and execute deployment).

---

## 2. Division & Module Acceptance Status

| Division / Module | Status | Verified Implementation & Evidence |
|---|---|---|
| **PackZen Logistics** | **COMPLETE AND VERIFIED** *(local)* | V4.2.0 central pricing engine (`functions/pricing-engine-v2.js` = `public/pricing-engine-v2.js`), GST-exclusive packing calculator, Razorpay server-calculated payment/verification/webhook/refund flow, driver OTP & completion flow (`78/78` Cloud Functions suites) |
| **PackZen Home Services** | **COMPLETE AND VERIFIED** *(local)* | AC, Refrigerator, Washing Machine & home maintenance catalog (`catalog-pricing.js`, `catalog-booking.js`, `catalog-payment.js`), technician assignment, lead classification (`submitlead-integration.test.mjs` `11/11`) |
| **PackZen Digital** | **COMPLETE AND VERIFIED** *(local)* | Isolated skeuomorphic design under `public/digital/*` (all synced via `pz-pricing-sync.js`), project lifecycle, payments & portal (`phase3-digital-projects.test.js` `22/22`) |
| **CRM Lead-to-Booking Conversion** | **COMPLETE AND VERIFIED** *(local)* | Direct `Convert → Booking` button in `public/admin.html` (`convertLeadToBooking`) -> `PZBookingMgr.openCreateFromLead` (`public/admin-booking-manager.js`) -> atomic transaction in `functions/internal-booking.js` updating `leads/{leadId}` (`status: "booked"`, `stage: "converted"`, `convertedBookingId`, `bookingRef`; skipped for `isHistorical` bookings) — `internal-booking.test.js` Test 10 (`10/10`) |
| **Internal Business Booking Manager (`PZ-025`)** | **COMPLETE AND VERIFIED** *(local)* | `+ CREATE NEW BOOKING` modal & Table/Kanban/Calendar dashboard (`public/admin-booking-manager.js`), customer search, custom items, granular `#ibExpensesWrap` (`readExpenses()`), independent `finalAgreedAmount`, `vendorCost` / `actualProfit`, `isHistorical`, append-only payments & reversals, `openQuotationPDF()`, toolbar `printSummaryReport()`, Storage `/booking-docs/{bookingId}/{file}` upload wiring, field-level `bookingAuditLogs` |
| **Unique Partner ID & Partner System (`PZ-026`)** | **COMPLETE AND VERIFIED** *(local)* | Transactional `PZP-YYYY-XXXXXX` IDs (`settings/partnerCounter` + `partnerIdIndex`) in `functions/partner-management.js`, KYC auto-assignment (`functions/partner-review.js`), `?partnerRef=` attribution, immutable `commissionRuleSnapshot`, completion->payable & cancellation reversal sync, transactional `partnerPayouts` + unified `ledger` (`direct_cost`), isolated Partner Portal (`getPartnerPortalSummary`, `public/partner.js`) — `partner-management.test.js` (`11/11`) |
| **Central Pricing Control Center** | **COMPLETE AND VERIFIED** *(local)* | `adminSavePricingConfig`, `adminGetPricingHistory`, cross-field date/paymentBounds validation (`pricing-config.test.js` `5/5`, `pricing-ui-reconciliation.test.js` `3/3`, `packing-pricing-and-sync.test.js` `8/8`) |
| **Firestore & Storage Security Rules** | **COMPLETE AND VERIFIED** *(emulator)* | `firestore.rules` + `storage.rules` verified on Firestore Emulator (`212/212` `firestore.rules.test.mjs`, `39/39` `phase1-unified-security.test.mjs`, `10/10` `persistence-emulator.test.mjs`) |
| **Storage Compatibility & Rules (`storage.rules`)** | **COMPLETE AND VERIFIED** *(local rules & UI fix)* | Fixed `public/admin-booking-manager.js` (`window._firebase.storage || firebase.storage()`) and added `/partners/{uid}/kyc/{file}` & `/partners/{uid}/vehicles/{vehicleId}/{file}` rules alongside `/partner-docs/` and `/booking-docs/` |
| **AI Assistant (Nisha) / Chatbot** | **IMPLEMENTED BUT NOT VERIFIED** *(external AI/telephony unconfigured)* | Live pricing integration via `PackZenPricing` + `assistant-kb.js` + `assistant-ai.js` verified in local unit tests (`assistant-ai.test.js`, `assistant-i18n.test.js`); fails closed without live external LLM/voice telephony keys |
| **WhatsApp Cloud API & Railway n8n (`PZ-017..020`)** | **IMPLEMENTED BUT NOT VERIFIED** *(Deferred fail-closed)* | `channel-whatsapp.js`, `channel-webhook.js`, `automation-outbox.js`, `automation-dispatcher.js` tested via local mocks; `7` secrets return `404` and stay fail-closed |
| **Production Secrets, Functions & Index Parity (`packzen-e7539`)** | **COMPLETE AND VERIFIED** *(read-only CLI inspection)* | `9 / 9` `defineSecret` keys confirmed `ENABLED`; `87 / 87` live Cloud Functions preserved (`113` local + `_idempotency`, `0` trigger mismatches); `17 / 17` live Firestore indexes preserved (`35` local, `0` missing) |
| **Owner Policies, Zoho DNS, Git Sync & Prod Release (`PZ-013..016`, `PZ-022..024`)** | **BLOCKED BY OWNER** | Pending App Check key, `tax.gstEnabled`/`gstPercent`, `₹10,000` damage-cover copy, Zoho DNS, Git commit/merge (`main`), & explicit `--confirm-production-release=packzen-e7539` approval |

---

## 3. Verified Post-Edit Test Outputs (Executed 2026-12-11)

All suites below were executed **after** the final edits to `firestore.indexes.json`, `functions/internal-booking.js`, `public/admin-booking-manager.js`, `public/admin.html`, and `functions/test/internal-booking.test.js`:

1. **Syntax & UI Shim Checks:**
   - `node -c functions/internal-booking.js` -> exit `0`
   - `node -c public/admin-booking-manager.js` -> exit `0`
   - Node `vm` UI shim on `public/admin-booking-manager.js` & `public/admin.html`: `UI_VM_SHIM: {"ok":true,"missingMethods":[],"hasConvertFn":true,"hasExpensesWrap":true}`
   - Local HTML asset verifier across `public/`: `HTML_ASSET_SCAN: {"htmlCount":106,"missingCount":0,"missing":[]}`
2. **Cloud Functions Chained Suite:**
   - `npm --prefix functions test` -> **PASS (`78 / 78` suites, exit `0`)**
   - Highlights: `concurrency-security: 6 passed, 0 failed`, `pricing-config: 5 passed, 0 failed`, `pricing-ui-reconciliation: 3 passed, 0 failed`, `packing-pricing-and-sync: 8 passed, 0 failed`, `partner-management: 11 passed, 0 failed`, `internal-booking: 10 passed, 0 failed`, `phase4a-data-foundation.test.js` PASS.
3. **Firebase Emulator Rules & Security Suite:**
   - `npm --prefix tests/rules test` -> **PASS (exit `0`)**
   - `firestore.rules.test.mjs`: `212 cases, 212 passed, 0 failed, 0 known-open documented`
   - `phase1-unified-security.test.mjs`: `39 cases, 39 passed, 0 failed`
   - `persistence-emulator.test.mjs`: `10/10 PASSED`
   - `submitlead-integration.test.mjs`: `All 11 submitLead integration tests PASSED successfully! (8 functional + 3 outbox assertions)`
4. **Root Pricing, Scenarios & Security Scripts:**
   - `node tests/test_pricing.js` -> PASS (`₹2,150 / ₹4,200 / ₹6,500 / ₹9,100`, 1RK & 2BHK V4)
   - `node tests/test_50_scenarios.js` -> PASS (`384 scenarios`)
   - `node tests/test_booking_security.js` -> PASS
5. **Production Firestore Index Parity Check:**
   - `firebase firestore:indexes --project packzen-e7539 --non-interactive` vs `firestore.indexes.json` -> `{"prodCount":17,"localCount":35,"missingFromLocalCount":0,"missing":[]}`

---

## 4. Production Infrastructure Reuse, Index Parity & Cost Impact (`packzen-e7539`)

- **Reused Without Recreation (`$0` Fixed Incremental Infrastructure Cost):**
  - Existing Firebase project `packzen-e7539`, Firestore `(default)` database in `asia-south1`, Storage bucket `packzen-e7539.firebasestorage.app`, `packzen-web` Hosting site (`packzenblr.in`), `2` registered Android apps (`1:270978358338:android:*`), `9/9` enabled Secret Manager secrets (`RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, `COMPLETION_OTP_PEPPER`, `GOOGLE_MAPS_KEY`, `BREVO_API_KEY`, `BREVO_SENDER_EMAIL`, `BREVO_SENDER_NAME`, `MSG91_AUTHKEY`), and `19` Cloud Scheduler triggers.
- **Database Index Compatibility Proof:**
  - All `17/17` live composite indexes on `packzen-e7539` (including the `6` legacy/Android-only indexes `bookings::driverUid+status+createdAt`, `Bookings::driverUid+status+createdAt`, `invoices::customerUid+createdAt`, `reviews::reviews+createdAt`, `reviews::uid+createdAt` ASC/DESC) are present in `firestore.indexes.json` (`35` total). `missingFromLocalCount: 0`.
- **Hosting Exclusions (`firebase.json`):**
  - `hosting.ignore` excludes `**/PACKZEN_*.md`, `**/*.prod_backup`, `**/*.rollback.json`, `**/.*`, `**/node_modules/**`, keeping internal documentation and backup artifacts out of public CDN bundles.

---

## 5. Exact Working-Tree Classification & Git Consolidation Plan

As observed via `git status --porcelain` prior to writing this report (`242` entries; `243` including this file):

1. **Modified Tracked Core Files (`139`):** `firestore.indexes.json`, `firestore.rules`, `storage.rules`, `functions/*.js`, `public/**/*.html`, `public/**/*.js`, `public/**/*.css`, `tools/seedCatalog.js`. -> **Stage & commit.**
2. **Untracked New Source Modules (`11`):** `functions/{contact-config,cors-policy,internal-booking,partner-management,payment-environment-guard,pricing-config}.js`, `public/{admin-booking-manager,admin-partner-manager,admin-pricing,pz-pricing-sync}.js`, plus `.agents/` -> **Stage source JS files (keep `.agents/` local/gitignored per repo preference).**
3. **Staging, Release & Regression Tests (`26`):** `scripts/pz-staging.js`, `tests/*`, `functions/test/*` -> **Stage & commit.**
4. **Documentation & Release Reports (`61` `PACKZEN_*.md` incl. this report):** -> **Stage or archive cleanly per owner preference (`firebase.json` already excludes `**/PACKZEN_*.md` from Hosting).**
5. **Protected Rollback Assets (`3` tracked/untracked entries + local `backup/`):** `firebase.rollback.json`, `firestore.rules.prod_backup`, `functions_prod_backup/` -> **PRESERVE INTACT** (never delete before production deploy stabilizes).
6. **Stray Non-App Root Files (`3`):** `skills-lock.json`, and two accidental shell-redirect files starting with `t ===== PACKZEN 3.0 CONTINUED AUDIT =====` and `t ...--- Recent Commits ---...` -> **Remove the two accidental `t ...` redirect artifacts only on owner confirmation; exclude from release commit.**

**Required Git Consolidation Sequence (Execute ONLY After Owner Authorization):**
1. Stage reviewed code, tests, rules, indexes, scripts (and approved reports), excluding stray `t ===== ...` files -> commit on `feature/unified-packzen3-seo-geo`.
2. Merge `feature/unified-packzen3-seo-geo` into `main` (or `firebase-hosting-migration`, as required by `scripts/pz-release.js` `verifyGitRemoteSync`) and push to `origin` so working tree is clean and synced.
3. Keep `firebase.rollback.json`, `firestore.rules.prod_backup`, and `functions_prod_backup/` preserved locally or excluded cleanly so `pz-release.js` `verifyGitWorkingTree` passes.

---

## 6. Complete Audit of the 26 Additional Local Exports (`functions/index.js` vs `packzen-e7539`)

Comparing live `packzen-e7539` (`87` deployed functions) against `functions/index.js` (`113` exported symbols + `_idempotency`):
- **23** are deployable Cloud Functions triggers (all `v1`, `nodejs22`, `asia-south1`, **0 scheduled crons**, **0 new Secret Manager secrets**; **on-demand billing only -> ₹0 fixed idle monthly cost**).
- **3** (`queueSMS`, `queueWhatsApp`, `normalizeRecipient`) are non-trigger plain JS helper functions re-exported via `Object.assign(exports, require("./notifications"))` (already present in `functions_prod_backup/notifications.js` and cleanly skipped by `firebase deploy`).

| # | Export Name | Trigger / Region | Purpose | Dependencies / Secrets | Scheduled? | Cost Profile |
|---|---|---|---|---|---|---|
| 1 | `getPublicPricingConfig` | `https.onRequest` (`asia-south1`) | Public pricing + catalog JSON (`60s` cache, CORS allowlisted) | Firestore `system_config/pricing`, `catalog`, `pricing-config.js`; no secrets | No | On-demand GET (`60s` edge cache) |
| 2 | `calculatePackingQuote` | `https.onRequest` (`asia-south1`) | Server-authoritative packing & carton quote calculation | Firestore `system_config/pricing`, `pricing-engine-v2.js`; no secrets | No | On-demand POST |
| 3 | `whatsappWebhook` | `https.onRequest` (`asia-south1`) | Meta WhatsApp webhook GET/POST verification (fail-closed `503`) | `channel-whatsapp.js`, lazy `WHATSAPP_*` env vars (unconfigured) | No | Fail-closed until enabled |
| 4 | `getCustomerDigitalProjects` | `https.onCall` (`asia-south1`) | Signed-in customer read of Digital division projects & balances | Auth, Firestore `projects`, `digital-projects.js`; no secrets | No | On-demand callable |
| 5 | `adminRecordLedgerEntry` | `https.onCall` (`asia-south1`) | Admin-only manual finance ledger entry (`unified-models`) | `isCallerAdmin`, Firestore `ledger`, `unified-command.js`; no secrets | No | Low admin usage |
| 6 | `adminUpsertServicePartner` | `https.onCall` (`asia-south1`) | Admin-only service partner upsert in Command Center | `isCallerAdmin`, Firestore `partners`, `unified-command.js`; no secrets | No | Low admin usage |
| 7 | `adminUpdateLeadEcosystem` | `https.onCall` (`asia-south1`) | Admin-only CRM lead stage/assignment/loss-reason update | `isCallerAdmin`, Firestore `leads`, `unified-command.js`; no secrets | No | Low admin usage |
| 8 | `adminAddProspect` | `https.onCall` (`asia-south1`) | Admin-only B2B prospect creation in Command Center | `isCallerAdmin`, Firestore `prospects`, `unified-command.js`; no secrets | No | Low admin usage |
| 9 | `adminSavePricingConfig` | `https.onCall` (`asia-south1`) | Atomic pricing config save, cross-field checks & audit trail | `isCallerAdmin`, `system_config/pricing`, `pricing_history`, `pricing-config.js` | No | Rare admin edits |
| 10 | `adminGetPricingHistory` | `https.onCall` (`asia-south1`) | Admin-only pricing change audit history reader | `isCallerAdmin`, Firestore `pricing_history`, `pricing-config.js` | No | Low admin reads |
| 11 | `adminManagePartnerCategories` | `https.onCall` (`asia-south1`) | Admin-only management of `settings/partnerCategories` | `isCallerAdmin`, Firestore `settings/partnerCategories`, `partner-management.js` | No | Rare admin edits |
| 12 | `adminCreatePartner` | `https.onCall` (`asia-south1`) | Partner onboarding, atomic `PZP-YYYY-XXXXXX` ID & `partnerPrivate` | `isCallerAdmin`, `resolveCustomer`, `partnerCounter`, `partnerIdIndex`, `partnerAuditLogs` | No | Low admin usage |
| 13 | `adminUpdatePartner` | `https.onCall` (`asia-south1`) | Partner profile/commission/status edit (`partnerId` immutable) | `isCallerAdmin`, Firestore `partners`, `partnerPrivate`, `partnerAuditLogs` | No | Low admin usage |
| 14 | `adminListPartners` | `https.onCall` (`asia-south1`) | Staff partner directory (masks KYC/bank unless Admin) | `staffRole`, Firestore `partners`, `partner-management.js` | No | Low staff reads |
| 15 | `adminManageCommission` | `https.onCall` (`asia-south1`) | Admin-only commission approve/adjust/reverse | `isCallerAdmin`, `commission_ledger`, `partners`, `partnerAuditLogs` | No | Low admin usage |
| 16 | `adminRecordPartnerPayout` | `https.onCall` (`asia-south1`) | Idempotent partner payout (`partnerPayouts` + `ledger` `direct_cost`) | `isCallerAdmin`, `partnerPayouts`, `payoutIdempotency`, `ledger`, `partners` | No | Low admin usage |
| 17 | `getPartnerPortalSummary` | `https.onCall` (`asia-south1`) | Isolated partner summary (masked phones, stripped internal P&L) | Auth, `partners`, `bookings`, `partnerPayouts`, `partner-management.js` | No | Low partner reads |
| 18 | `adminSearchCustomers` | `https.onCall` (`asia-south1`) | Staff customer lookup (`name`/`phone`/`email`, excludes staff) | `staffRole`, Firestore `users`, `internal-booking.js` | No | Low staff lookups |
| 19 | `adminCreateInternalBooking` | `https.onCall` (`asia-south1`) | Staff manual & `isHistorical` booking + atomic `leadId` conversion | `staffRole`, `resolveCustomer`, `emitOutboxTx`, `bookings`, `leads`, `internalBookingIdempotency` | No | Low staff usage |
| 20 | `adminEditInternalBooking` | `https.onCall` (`asia-south1`) | Staff booking edit, `bookingAuditLogs` diffs & commission sync | `staffRole`, `bookings`, `bookingAuditLogs`, `commission_ledger`, `internal-booking.js` | No | Low staff usage |
| 21 | `adminRecordInternalPaymentAdjustment` | `https.onCall` (`asia-south1`) | Staff append-only payment/refund ledger adjustment (`ledger` sync) | `staffRole`, `bookings`, `ledger`, `internal-booking.js` | No | Low staff usage |
| 22 | `adminGetBookingDetail` | `https.onCall` (`asia-south1`) | Staff booking detail + audit trail (redacts P&L for advisors) | `staffRole`, `bookings`, `bookingAuditLogs`, `internal-booking.js` | No | Low staff reads |
| 23 | `adminGetInternalBookingDashboard` | `https.onCall` (`asia-south1`) | Staff KPI & multi-division list (redacts P&L for advisors) | `staffRole`, `bookings`, `internal-booking.js` | No | Low staff reads |
| 24–26 | `queueSMS`, `queueWhatsApp`, `normalizeRecipient` | Plain JS helpers *(non-trigger)* | Internal notification queue/phone helpers (`notifications.js`) | Not deployed as HTTP/callable triggers (skipped by CLI; already in backup) | No | None (`0`) |

---

## 7. Security Rule Diff Impact & Android APK Compatibility (`firestore.rules` & `storage.rules`)

- **Android APK / Driver Delivery OTP (`deliveryOtp`):** Live `packzen-e7539` **already runs** `getCompletionOtp`, `sendCompletionOtp`, and `verifyCompletionOtp` (`functions_prod_backup/completion-otp.js`) AND live `firestore.rules.prod_backup` already restricted drivers to `assigned -> packing -> transit` (`delivered` via `verifyCompletionOtp` only). New `firestore.rules` adds explicit `!('deliveryOtp' in ...)` guards on client booking creates/updates (`D15`). Any modern TWA (`packzenblr.in`) or callable-based APK is **100% compatible**; only a legacy native APK reading `booking.deliveryOtp` directly or setting `status: "delivered"` via client Firestore write would fail (`PERMISSION_DENIED`).
- **Reviews (`O7`):** `firestore.rules` tightens `/reviews/{reviewId}` creation from `.add({ name, text, rating })` to deterministic `reviewId == bookingId + '_' + auth.uid` with `status == 'pending'` and an owned `delivered`/`completed` booking. Matches live web [script.js](public/script.js); a legacy APK calling `reviews.add(...)` without `bookingId` will receive `PERMISSION_DENIED`.
- **Bookings, Users, Promos, Partners, Advisors & Admins:**
  - *Customers:* Direct `users/{uid}` owner writes validate field types/lengths (`<=40` keys) and block self-promoting/referral/wallet fields; `promos/{code}` restricts collection `list` (`get` by exact promo code continues working); `cancelRequests` validates allowed keys and ownership (`isValidCancelRequestCreate`); existing bookings/payments/invoices reads remain intact (`0` data migration).
  - *Drivers:* Preserved `bookings` (`assigned -> packing -> transit`, GPS/photos), `driverPresence`, `driver_locations`, `acceptJobOffer` / `verifyCompletionOtp`.
  - *Partners:* `storage.rules` now covers `/partners/{uid}/kyc/{file}` and `/partners/{uid}/vehicles/{vehicleId}/{file}` alongside `/partner-docs/{uid}/{file}` (`< 10 MB`). `partners/{uid}` blocks direct client mutations to `partnerId`, `referralCode`, `commissionConfig`, and wallet/earnings counters (`P1`). *(Observed legacy note: `public/partner.js` `updateBookingStatus` writing `partnerStatus` directly to `bookings` was already denied under `firestore.rules.prod_backup`; no regression introduced.)*
  - *Advisors & Admins:* Advisors retain booking status/assignment workflows while direct financial overrides and P&L (`vendorCost`/`actualProfit`) remain Admin-only via Cloud Functions. Direct client writes to audit/ledger/secret collections are denied (`allow write: if false`).

---

## 8. Verified Deployment Order & Dependencies (`packzen-e7539`)

Verified safe order: **`1. firestore:rules,firestore:indexes,storage` -> `2. functions` -> `3. hosting`**
1. **Why Rules + Indexes + Storage FIRST:** `firestore:indexes` initiates composite index builds (`bookings.division`, `ledger`, `partnerPayouts`) before new backend queries execute, while preserving all `17/17` existing production indexes (`missingFromLocalCount: 0`). New `firestore.rules` & `storage.rules` remain compatible with the `87` already-live production Cloud Functions (`getCompletionOtp`/`verifyCompletionOtp`/`createBooking` execute under Admin SDK).
2. **Why Functions SECOND (BEFORE Hosting):** Live web pages (`admin.html`, `partner.js`, `pz-pricing-sync.js`) call the `23` newly added functions (`adminCreateInternalBooking`, `adminCreatePartner`, `getPublicPricingConfig`, `calculatePackingQuote`, etc.). Deploying `functions` before `hosting` eliminates any window where updated client pages hit `404` / CORS errors.
3. **Why Hosting LAST + Cache Headers:** [firebase.json](firebase.json) applies `Cache-Control: no-cache, no-store, must-revalidate` on `/sw.js` and `/env-config.js`, forcing open browser sessions to refresh onto aligned frontend + backend together.

---

## 9. Pre-Deployment & Post-Deployment Smoke-Test Checklist (`packzen-e7539`)

### Pre-Deployment Verification Checklist (Before `PZ-024`)
- [x] Verify `ENV_CONFIGS.production` in `public/env-config.js` (`packzen-e7539`, `rzp_live_THdb3mnINBhYIr`, production Maps key).
- [x] Confirm `9 / 9` `defineSecret` entries `ENABLED` on `packzen-e7539` (`firebase functions:secrets:get`).
- [x] Confirm `17 / 17` live production indexes preserved (`35` local, `0` missing) and `87 / 87` live Cloud Functions retained (`0` trigger mismatches).
- [x] Re-run `npm --prefix functions test` (`78 / 78` pass) and `npm --prefix tests/rules test` (`212 / 212`, `39 / 39`, `10 / 10`, `11 / 11` pass).
- [x] Confirm `dailyFirestoreBackup` recent export in Cloud Console / Storage before deploy.
- [ ] **Owner Gate (`PZ-023`):** Approve Git cleanup (discard 2 stray `t ===== ...` files, preserve rollback assets), commit, merge to `main`, push to `origin`.
- [ ] **Policy Hold Confirmed:** GST (`tax.gstEnabled`/`gstPercent`), `up to ₹10,000` damage-cover copy, App Check (`""`), and Zoho DNS left **unchanged** unless owner approves changes separately.

### Post-Deployment Smoke-Test Checklist (`https://packzenblr.in`)
1. Confirm `GET https://packzenblr.in/env-config.js` returns `projectId: "packzen-e7539"` and `https://asia-south1-packzen-e7539.cloudfunctions.net/healthCheck` returns `200 OK`.
2. Confirm `getPublicPricingConfig` (`200 OK`) matches V4.2.0 (`₹2,150 / ₹4,200 / ₹6,500 / ₹9,100`) and GST-exclusive packing calculator (`calculatePackingQuote`) on homepage.
3. Customer portal: verify existing signed-in customer sees historical bookings, `getCompletionOtp` works for `transit` jobs, and `promos` single-code validation succeeds.
4. Admin portal (`/admin.html`): verify `+ CREATE NEW BOOKING` modal opens, `adminGetInternalBookingDashboard` & `adminListPartners` load cleanly, `Print Report` & `PDF Quotation` render cleanly at `1366×768` & `360×800`, and storage/upload button triggers `storage.ref()`.
5. Inspect `system_errors` & Cloud Functions logs for `0` new `permission-denied` or unhandled exceptions across customer, driver, advisor, partner, and Android traffic.

---

## 10. Verified Rollback Plan & Backup Usability (`packzen-e7539`)

- **Usability Verified (`2026-12-11`):**
  - `firebase emulators:exec --only firestore --project demo-rollback-check --config firebase.rollback.json` started and compiled [firestore.rules.prod_backup](firestore.rules.prod_backup) cleanly (exit `0`).
  - `functions_prod_backup/` passed `node -c` across all `46` JS files (`bad: []`) with `0` broken local `require(...)` links and `0` missing packages in [package.json](functions_prod_backup/package.json).
  - [firebase.rollback.json](firebase.rollback.json) defines no `predeploy` staging hooks, enabling immediate emergency restoration on `packzen-e7539`.
- **Emergency Rollback Commands:**
  - **Hosting (`<1 min`):** Firebase Console -> `packzen-e7539` -> Hosting -> Release History -> **Rollback** to prior revision.
  - **Cloud Functions + Firestore Rules (using verified backup):**
    ```powershell
    firebase deploy --config firebase.rollback.json --project packzen-e7539 --only functions,firestore:rules --non-interactive
    ```
  - **Storage Rules & Data:** Restore prior `storage.rules` if needed; all new collections (`partnerIdIndex`, `partnerPayouts`, `bookingAuditLogs`) are additive so existing customer bookings and payments remain intact.

---

## 11. Owner Authorization Required (`PZ-023` & `PZ-024`)

1. Confirm whether to proceed keeping GST, damage-cover copy, App Check (`""`), and Zoho config **unchanged** for this release.
2. Approve Git cleanup & sync (`PZ-023`: discard only the 2 accidental root `t ===== ...` files while keeping backups, commit, merge to `main`, push to `origin`).
3. Explicitly authorize executing production deployment on `packzen-e7539` (`PZ-024`):
   ```powershell
   node scripts/pz-release.js deploy --only firestore:rules,firestore:indexes,storage --confirm-production-release=packzen-e7539
   node scripts/pz-release.js deploy --only functions --confirm-production-release=packzen-e7539
   node scripts/pz-release.js deploy --only hosting --confirm-production-release=packzen-e7539
   ```
