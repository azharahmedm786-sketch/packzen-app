# PACKZEN 3.0 — SECURITY AND PRIVACY REPORT

**Report Date:** 2026-12-06  
**Repository:** `azharahmedm786-sketch/packzen-app` (`feature/unified-packzen3-seo-geo` @ `bca0a195` + local uncommitted changes)

---

## 1. Executive Security Summary

All **3 known-open Firestore security cases (`B16`, `D15`, `O7`)** have been closed in code, enforced at the Firestore Rules layer and Cloud Functions layer, and verified against the live Firestore Emulator (`0 failed, 0 known-open documented`). Phase 2A/2B payment environment guards (`payment-environment-guard.js`), environment-gated CORS (`cors-policy.js`), frontend fail-closed resolution (`public/env-config.js`), transactional outbox/webhook leases, and role isolation controls are all intact and verified.

---

## 2. Resolution of Previously Open Firestore Cases (`B16`, `D15`, `O7`)

| Finding ID | Previous Risk Summary | Concrete Remediation Applied | Emulator Verification |
| --- | --- | --- | --- |
| **`B16`** | Unowned `bookings` records missing `customerUid` required unambiguous denial to arbitrary signed-in customers | Verified `bookings/{bookingId}` read rule strictly checks `resource.data.customerUid == request.auth.uid \|\| isAdmin() \|\| isAdvisor() \|\| isAssignedDriver(resource.data) \|\| (isApprovedPartner() && ...)`. Audited and removed `{ knownOpen: true }`. | `B16` (`expect=deny`, `actual=deny`) **PASS** |
| **`D15`** | Legacy `deliveryOtp` / `deliveryOTP` stored directly on `bookings` could be read by the assigned driver before customer handoff or written by clients/partners | Locked `firestore.rules` `bookings` `allow create` and all `allow update` rules (`!('deliveryOtp' in request.resource.data)`, `!('deliveryOTP' in request.resource.data)`). `bookingSecrets/{bookingId}` remains `allow read, write: if false`. Cleaned legacy `deliveryOtp`/`deliveryOTP` to `null` inside `functions/assignment.js` (`handleAssign`). Updated `public/partner.js` & `public/driver.html` (`updateParcelStatus`) to invoke `verifyCompletionOtp` instead of client-side OTP storage/comparison. Enforced **72-hour OTP expiry**, nonce rotation on expiry, `completionOtpVerify` rate limit (`10` attempts / `15m`), and structured audit trail in `functions/completion-otp.js`. | `D2`, `D2b`, `D3`, `D3b`, `D15`, `D15b`, `D15c`, `D15d` **ALL PASS** + `concurrency-security.test.js` OTP 72h & rate-limit **PASS** |
| **`O7`** | Arbitrary signed-in users could post unverified or spoofed `reviews` disconnected from completed bookings | Hardened `match /reviews/{reviewId}` in `firestore.rules`: requires `isAuth()`, `uid == request.auth.uid`, `status == 'pending'`, string/number bounds (`name` 2..80, `text` 5..1000, `rating` 1..5), deterministic document ID `reviewId == bookingId + '_' + request.auth.uid`, and verified owned completed booking via `exists(.../bookings/$(bookingId))` with `customerUid == request.auth.uid` and `status in ['delivered', 'completed']`. Wired `#reviewBookingId` selector in `public/index.html` & deterministic `reviews/${bookingId}_${uid}` write in `public/script.js`. | `K3`, `O7`, `O7b`, `O7c`, `O7d`, `O7e` **ALL PASS** |

---

## 3. Emulator Security Matrix Verification (`tests/rules`)

Executed directly against the local Firebase Firestore Emulator (`npm --prefix tests/rules test`, exit `0`):
- **`firestore.rules.test.mjs`:** **202 test cases executed — 202 passed, 0 failed, 0 known-open documented.** Covers customer, guest, driver, advisor, approved partner, pending partner, and admin read/write permissions across `bookings`, `bookingSecrets`, `users`, `drivers`, `driverProfiles`, `driverPresence`, `driverSchedule`, `jobOffers`, `parcelBookings`, `pendingPayments`, `balanceOrders`, `reviews`, `promos`, `projects`, `ledger`, `leads`, and `supportRequests`.
- **`phase1-unified-security.test.mjs`:** **39 cases executed — 39 passed, 0 failed.** Confirms privilege-escalation blocks (`walletBalance`, `partnerUid`, `completedJobs`), strict partner/driver isolation, server-only `otp_sessions` / `payments` / `abandoned_quotes`, promo enumeration defense (`allow get`, `allow list: if isAdmin()`), and audit logs isolation.
- **`persistence-emulator.test.mjs`:** **10/10 PASSED** across live Logistics, Home Services, Digital, Partner, Ledger, and Project flows.
- **`submitlead-integration.test.mjs`:** **11/11 PASSED** (division routing, input validation, 24h dedup, rate limiting, honeypot spam trap, atomic `automation_outbox` writes).

---

## 4. Environment Isolation, Payment & Concurrency Controls

- **Payment Environment Guard (`functions/payment-environment-guard.js`):** Derives environment from trusted server project variables (`GCLOUD_PROJECT`, `GOOGLE_CLOUD_PROJECT`, `FIREBASE_CONFIG`, emulator flags) via `functions/staging-notification-guard.js`. Blocks `rzp_live_*` in every non-production/ambiguous environment (`PaymentEnvironmentError` `503`), guards `createRazorpayOrder`, `verifyRazorpayPayment`, `reconcileRazorpayPayments`, `adminRefundPayment`, `customerCallable` (`createBalanceOrder`, `verifyBalancePayment`), and `catalog-booking.js` (`createServiceRazorpayOrder`, `verifyServiceRazorpayPayment`, `verifyLegacyServicePayment`), and never logs secrets or key prefixes.
- **CORS Policy (`functions/cors-policy.js`):** Staging origins (`packzen-staging-3.web.app`, `packzen-staging-3.firebaseapp.com`, `staging.packzenblr.in`) permitted only when `!isProductionEnvironment()`. Unknown origins receive no `Access-Control-Allow-Origin`.
- **Frontend Fail-Closed Env (`public/env-config.js`, `public/firebase-config.js`):** Loaded across all `106` HTML pages; rejects unknown hosts and `rzp_live_*` in staging/dev; safely disables Firebase init when staging credentials are unpopulated.
- **Strict Read-Before-Write & Concurrency Safety:**
  - Order idempotency locks: `paymentOrderLocks`, `balanceOrderLocks`, `bookingIdempotency`, `advisorBookingIdempotency`, `digitalProjectIdempotency`.
  - Webhook concurrency lease (`status: "processing"`, `leaseExpiresAtMs`, cleared on transient failures) and `status !== "consumed"` checks in `functions/payment-webhook.js`.
  - Cash exclusions in `onlinePaidPaiseFor` (`functions/payment-refund.js`) prevent refunding cash collected on-site from online Razorpay balances; refunded bookings reject subsequent balance orders.
  - WhatsApp webhook (`functions/channel-whatsapp.js`) validates signature when secret present, deduplicates status deliveries transactionally via `whatsapp_status_logs`, and records `STOP`/`OPT IN` state in `whatsapp_opt_outs`.

---

## 5. Privacy & Data Protection Hygiene

- **Aadhaar / KYC:** Only last 4 digits stored for partner registration (verified in `partners.test.js`).
- **SMS OTP Policy:** Only OTP-kind verification SMS dispatched; completion SMS excludes street addresses and pricing (`phase45.test.js`).
- **Logs & Secrets:** Zero secrets committed in repo (`git status --ignored` shows no `.env*` or private service-account keys); `.firebaserc` + `firebase.json` predeploy hooks + `pz-staging.js` block accidental production deployments (`test:guard`, `test:staging-wrapper`, `test:release` all pass).

---

## 6. Residual Security Operational Notes (Non-Code)

- Provision `packzen-staging-3` Secret Manager entries strictly with `rzp_test_*` test credentials before staging deployment.
- Keep `public/legal/terms.html`, `public/digital/*.html`, and `PACKZEN_TEAM` credentials outside git; do not modify `packzen-e7539` production rules or secrets during staging testing.
