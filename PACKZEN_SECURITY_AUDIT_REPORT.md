# PackZen — Centralized Firebase Security Hardening & Audit Report

**Repository:** `azharahmedm786-sketch/packzen-app`  
**Branch:** `firebase-hosting-migration`  
**Current Live Production Commits (Pre-Hardening Baseline):**
- **Cloud Functions, Firestore Rules, Firestore Indexes & Storage Rules:** `c3d4cd494e6761297ab2ba9c3a5521919dccc8f9` (`c3d4cd49`)
- **Firebase Hosting:** `e2e197c224f35d2298246bc23c56847fc28b4685` (`e2e197c2`, homepage PackZen Digital contrast fix following `0f9113ce` Our Work gallery; `git diff --stat c3d4cd49..e2e197c2 -- functions/ firestore.rules storage.rules` is empty)
**Legacy Rollback Snapshot (`2026-11-16` pre-`c3d4cd49`):** `firebase.rollback.json`, `firestore.rules.prod_backup`, `functions_prod_backup/`  
**Production Project:** `packzen-e7539`  
**Status:** Local implementation, release-readiness audit, and emulator/regression verification COMPLETE. **Pending owner approval before commit, push, and production deployment.**

---

## 1. Complete Portal & Infrastructure Inventory

### A. Portals & Application Entry Points (`public/`)
- **Main Customer Website & Portal:** `public/index.html` (`#dashboard`, `#authModal`, `public/script.js`, `public/catalog-public.js`, `public/pricing-engine-v2.js`, `public/pzchatbot.js`, `public/pz-leads.js`)
- **Home Services Catalog & Booking:** `public/services.html` (`public/catalog-booking.js`, `public/catalog-public.js`)
- **PackZen Digital Division:** `public/digital/index.html` + 9 service landing pages (`public/digital/digital.js`)
- **Quote Checkout & Leads / Deletion Pages:** `public/quote.html` (`public/quote.js`), `public/business.html`, `public/estimate.html`, `public/delete-account.html`
- **Admin Portal:** `public/admin.html` (`admin-bills.js`, `admin-services.js`, `admin-pricing.js`, `admin-partner-manager.js`, `admin-booking-manager.js`, `admin-ecosystem.js`, `admin-automation.js`)
- **Advisor / Operations Console:** `public/advisor.html`, redirect shim `public/pages/advisor/advisor.html` (`advisor-booking.js`, `advisor-dashboard-patch.js`)
- **PackZen Leads App:** `public/leads-app/index.html` (`app.js`, `finder.js`, `sales.js`)
- **Driver / Crew PWA:** `public/driver.html` (`crew-help.js`, `payment-state.js`)
- **Partner / Vendor Portal:** `public/partner.html`, `partner-login.html`, `partner-register.html`, `partner-forgot-password.html`, `registration-success.html`, `partner-agreement.html`, `partner-{dashboard,bookings,booking-details,drivers,vehicles,earnings,wallet,notifications,profile,settings,support,crew-app}.html`, plus redirect shims under `public/pages/partner/` (`public/partner.js`)
- **Legacy Duplicate Assets (unreferenced by root HTML):** `public/js/config/firebase-config.js`, `public/js/core/*`, `public/js/dashboards/*`

### B. Firebase Auth Entry Points
- Customer OTP signup & sign-in (`sendSignupOtpBrevo` → `verifySignupOtpBrevo` → `signInWithCustomToken`)
- Customer email/password (`signInWithEmailAndPassword`), Google OAuth (`GoogleAuthProvider` + `syncOAuthUserProfile`), Apple OAuth (`OAuthProvider('apple.com')` + `syncOAuthUserProfile`), Brevo password reset (`sendPasswordResetEmailBrevo`), verification/email change (`sendVerificationEmailBrevo`, `sendEmailChangeLinkBrevo`)
- Admin (`admin.html`), Advisor (`advisor.html`), Leads (`leads-app`), Driver (`driver.html`), Partner (`partner.js`, `partner-register.html`): email/password Firebase Auth + newly unified `window.PackZenAuth` (`getIdTokenResult` + `users/{uid}` status/role verification)

---

## 2. Centralized RBAC & Role-Permission Matrix

Canonical roles defined in `functions/auth-rbac.js`, `firestore.rules`, `storage.rules`, and `public/firebase-config.js` (`window.PackZenAuth`):
`super_admin` > `admin` > `advisor` (includes `manager`) > `partner` / `driver` > `customer` > `public`

| Resource / Capability | `super_admin` | `admin` | `advisor` (`manager`) | `partner` (approved & active) | `driver` (active profile) | `customer` (active) | `public` |
|---|---|---|---|---|---|---|---|
| `adminManageRoles` (`setRole`) | **Allow** (audited) | **Deny** | **Deny** | **Deny** | **Deny** | **Deny** | **Deny** |
| `adminManageRoles` (`suspendAccount`/`reactivateAccount`) | **Allow** | Allow (non-admin targets) | **Deny** | **Deny** | **Deny** | **Deny** | **Deny** |
| `adminManageStaff` (team) | **Allow** (audited) | **Deny** | **Deny** | **Deny** | **Deny** | **Deny** | **Deny** |
| `settings/billing`, `settings/scenario` | **Read / Write** | Read only | **Deny** | **Deny** | **Deny** | **Deny** | **Deny** |
| `securityAuditLogs` | Read | Read | **Deny** | **Deny** | **Deny** | **Deny** | **Deny** |
| `users/{uid}` | Read / Write | Read / Create (`customer`/`driver`) / Update non-admin | Read / `currentBooking` on drivers | Own read / safe profile fields | Own read / safe presence fields | Own read / safe profile fields | **Deny** |
| `partners/{uid}` & subcollections | Full | Read / Write / Delete | Read only | Own profile, own fleet (`drivers`/`vehicles`), read own `transactions` & mark own notifications `read` | If also partner | **Deny** | **Deny** |
| `partnerPrivate/{id}` | Read (server) | Read (server) | **Deny** | Own read (`auth.uid == uid`) | **Deny** | **Deny** | **Deny** |
| `bookings/{id}` | Full (except direct `delivered` & direct driver assign) | Full (except direct `delivered` & direct driver assign) | Read all; Create unpaid non-delivered; Status-only update (no `delivered`/`completed`/terminal edits) | Read assigned bookings (`assignedPartnerId == uid`, active only) | Read/execute assigned (`assigned→packing→transit`, GPS, <=10 photos) | Read own; Cancel pending/confirmed/assigned; Reschedule pending/confirmed; Rate/claim only when `delivered`/`completed` | **Deny** |
| `bookings/{id}/events` & `collections` | Read (server write) | Read (server write) | Read (server write) | Events read if assigned active | Read if assigned active | Read own | **Deny** |
| `invoices/{id}` & Storage `/invoices/{bookingId}/{file}` | Read / Storage Write & Delete | Read / Storage Write | Read | Booking-assigned active read | Booking-assigned active read | Own read | **Deny** |
| `admin-sensitive/{doc}/{file}` (Storage) | Read (server write) | **Deny** | **Deny** | **Deny** | **Deny** | **Deny** | **Deny** |
| `booking-docs/{bookingId}/{file}` (Storage) | Read / Create / Update / Delete | Read / Create / Update / Delete | Read / Create | Booking-assigned read | Assigned job photo `create` (`image/*` only, no overwrite) | Booking owner `read` | **Deny** |
| `partner-docs/{uid}/{file}` & `partners/{uid}/kyc/{file}` | Read / Delete | Read / Delete | **Deny** | Read own; `partner-docs` create/update ONLY while `pending`; `/kyc/` new creates only once `approved` | If also partner | Only if own pending KYC registration | **Deny** |
| `reviews/{reviewId}` | Read / Update / Delete | Read / Update / Delete | Same as public/own | Same as public/own | Same as public/own | Create for own completed booking (no `email` stored); Read own or approved | Read `status == 'approved'` only |
| `serviceCategories`, `services`, `packages`, `addons`, `parcelPricing` | Read / Write | Read / Write | Read | Read | Read | Read | Read |
| Server-only collections (`bookingSecrets`, `pendingPayments`, `balanceOrders`, `paymentRefunds`, `rateLimits`, `*Idempotency`, `automation_outbox`, `otp_sessions`, `driverSchedule`) | **Deny** (Admin SDK only) | **Deny** | **Deny** | **Deny** | **Deny** | **Deny** | **Deny** |

---

## 3. Cloud Functions Security Report (All 111 Exported Function Triggers Audited)

- **Centralized RBAC & Custom Claims (`functions/auth-rbac.js` + `functions/staff-customer.js`):**
  - Implemented canonical role resolution checking Firebase Auth verified email + trusted custom claims (`token.role`, `token.accountStatus`, `token.suspended`), bootstrap verified `OWNER_EMAILS` fallback when custom claims have not yet been minted, and live Firestore `users/{uid}` / `driverProfiles/{uid}` / `partners/{uid}` status checks.
  - Added callable `adminManageRoles` (`getMyAuthContext`, `syncMyClaims`, `setRole` [Super Admin only], `suspendAccount`, `reactivateAccount`, `revokeTokens`, `syncClaims`, `listAuditLogs`) writing immutable records to `securityAuditLogs` and revoking refresh tokens (`revokeRefreshTokens`) + disabling Auth accounts (`updateUser({ disabled: true })`) on suspension.
  - Hooked automatic claim syncing & audit logging into `team.js` (`adminManageStaff`, now requiring `isSuperAdmin`), `partner-review.js` (`adminReviewPartner`), and `driver-profile.js` (`adminUpsertDriverProfile`).
- **Closed High/Medium Authorization & Validation Defects Across Endpoints:**
  1. **`getCustomerDigitalProjects` (`functions/digital-projects.js`):** Closed IDOR where unverified `users/{uid}.phone` allowed matching another customer's project; now requires Firebase Auth `phone_number` OR `users/{uid}.phoneVerified === true`, plus active non-suspended status.
  2. **`retrySMS`, `retryWhatsApp` (`functions/index.js`), `retryFailedEmailNotifications` (`functions/notifications.js`):** Replaced raw `users/{uid}.role === "admin"` lookups with `authRbac.isCallerAdmin(admin, context)`, strict `docId` format validation, and `securityAuditLogs` audit writes.
  3. **Driver Callables (`sendCompletionOtp`, `verifyCompletionOtp`, `acceptJobOffer`, `declineJobOffer`, `recordBalanceCollection`):** `staffDeps()` and `staffRoleOf()` now route through `authRbac.isCallerDriver()`, automatically blocking suspended users and `driverProfiles/{uid}.status !== "active"`.
  4. **Customer Order, Booking & OTP Endpoints (`createBooking`, `createServiceBooking`, `handleCreateOrder`, `handleCreateServiceOrder`, `handleCreateBalanceOrder`, `handleGetOtp`, `syncOAuthUserProfile`):** Added active-account/suspension checks, `verifyIdToken(token, true)` token-revocation checks on HTTP Bearer endpoints, input validation on `createBooking` (`date`, `phone`, `email`, `photos`, length caps, forced `source: "website"`), and IP rate limiting (`120 / 10 min`) on `calculatePackingQuote`.
  5. **`internal-booking.js`:** Added `resolveRole` suspension check and blocked assigning a plain `customer` or suspended `driverProfile` account to `vendorId`/`driverUid`.
  6. **`workflow-engine.js` & `unified-command.js`:** Eliminated unsafe fallback treating any raw `token.email` as `"admin"`; fixed `getUnifiedCustomerProfile` PII privilege check for owners/advisors.
  7. **`channel-whatsapp.js`:** Upgraded GET `hub.verify_token` comparison to `crypto.timingSafeEqual`.

---

## 4. Firestore Rules Hardening Report (`firestore.rules`)

- Replaced doc-only admin checks (`isAdvisor()` previously included `'admin'`; client `users/{uid}.role == 'admin'` no longer grants any admin/advisor capability without a verified custom claim or bootstrap owner email).
- Added `isSuperAdmin()`, `isAdmin()`, `tokenClaimsActive()`, `userDocNotSuspended()`, `isDriverToken()`, `isDriverDocActive()`, and active-status gating on `isApprovedPartner()`.
- Separated `super_admin` vs `admin` capabilities (`settings/billing`, `settings/scenario`, owner account modifications, and promoting users to `admin`/`super_admin`).
- Closed `partners/{uid}` create-vs-update bypass (19 privileged commission/partnerId/status fields previously unblocked on create are now blocked identically on create and update).
- Hardened validation with allowlists/bounds on `users/{uid}`, `partnerApplications/{uid}`, `quotes/{quoteId}`, `driverRatings/{ratingId}`, `damageClaims/{claimId}`, `accountDeletionRequests/{requestId}`, `chats/{bookingId}/messages/{msgId}` (blocking `'advisor'`/`'manager'`/`'staff'` spoofing), and `bookings/{bookingId}` (advisor terminal-status/paid guard, customer rating/claim bounds, driver coordinates/photo cap).
- Closed public PII exposure on `reviews/{reviewId}` (`read` restricted to `status == 'approved'`, owner, or admin; `email` field removed from client review `create`).
- Restricted broad `broadcasts`, `parcelTracking`, and `parcelRiders` reads/writes to authorized staff/owners/assigned drivers; added explicit rules for `invoices`, `securityAuditLogs`, `chatbot_leads`, `paymentRefunds`, `paymentRefundsByRzp`, and lock/idempotency collections.
- Consolidated overlapping `allow` rules (`bookings`, `cancelRequests`, `damageClaims`) and reordered short-circuit predicates so worst-case `bookings` rule evaluation triggers **0** `maximum of 1000 expressions` warnings.

---

## 5. Storage Rules Hardening Report (`storage.rules`)

- Aligned `isAdmin()`, `isSuperAdmin()`, `isAdvisor()`, `isActiveUser()`, `isApprovedPartner()`, and `isPendingPartnerOwner()` with `firestore.rules` custom claims, `email_verified`, and suspension checks.
- Fixed the pre-existing `booking-docs` `read` bug (where `request.resource.size` broke all `read` requests when `request.resource == null`) by separating `allow read` (`isAdmin`, `isAdvisor`, booking customer, assigned driver, or assigned active partner) from `allow create, update`.
- Blocked `image/svg+xml` XSS and 0-byte uploads by replacing wildcard `image/.*` with explicit safe MIME allowlists (`jpeg`, `jpg`, `png`, `webp`, `heic`, `heif`, `application/pdf`).
- Blocked post-approval overwriting of verified KYC documents (`partner-docs` locked to pending state; `/partners/{uid}/kyc` & `/vehicles` allow new timestamped `create`s only once approved).
- Added strict rules for `/invoices/{bookingId}/{file}` (`read` by booking participants/staff, `create, update` admin, `delete` super_admin) and `/admin-sensitive/{docId}/{file}` (`read` super_admin only, `write: if false`).

---

## 6. Portal Frontend Security Hardening (`public/`)

- **`public/firebase-config.js`:** Fixed missing `app` property on `window._firebase` (unblocking `_firebase.app.functions("asia-south1")` callers in `admin-booking-manager.js`, `admin-partner-manager.js`, and `partner.js`) and added centralized `window.PackZenAuth` (`resolveSession({ forceRefresh })`, `checkAndSyncClaims()`, `safeSignOut()`).
- **`public/admin.html` & `public/admin-ecosystem.js`:** Enforced `PackZenAuth.resolveSession({ forceRefresh: true })`, cleared `#adminShell` immediately whenever auth drops/revokes, stopped caching sensitive PII/financial collections (`partners`, `projects`, `ledger`, `prospects`) in `localStorage`, and wired `pzEco.reset()` into `adminSignOut()`.
- **`public/advisor.html` & `public/leads-app/app.js`:** Required `emailVerified === true` for owner allowlist checks, integrated `PackZenAuth`, blocked suspended/disabled staff accounts, and cleared views on revocation/sign-out.
- **`public/driver.html`:** Changed `pzCrewGate()` to fail closed (`.catch(() => false)`), gated admin preview on verified admin session, blocked `disabled`/`staff_disabled`/suspended users on login and `onAuthStateChanged`, and reset `#driverApp` on sign-out.
- **`public/partner.js`:** Blocked suspended/inactive partners and unknown verification statuses inside `requirePartner()`, and updated `pzIsAdmin()` to check verified admin session instead of raw `users/{uid}.role`.
- **`public/index.html`:** Removed stale `"admin@packzen.com"` check and gated `#adminNavLink` behind `user.emailVerified` and `PackZenAuth.resolveSession()`.
- **`public/script.js` (caught during compatibility audit):** Removed unused `email` PII field from `submitReview` (`L3143`), updated `loadReviewsPublic` (`L3155`) to query `.where("status", "==", "approved").limit(40)` with client-side sort (preserving the defense-in-depth `status === "approved"` filter while complying with non-filter Firestore rules without needing a new composite index), and isolated post-submit `driverRatings` aggregate read (`L4356-4359`) cleanly in `try/catch`.

---

## 7. Automated Security & Regression Test Results

All checks below executed locally **after all final file edits** with exit code `0`:

| Suite | Command | Scope & Result |
|---|---|---|
| **Firestore & Storage Emulator Suite (6 scripts)** | `npm --prefix tests/rules test` | **318 checks passed, 0 failed, 0 `1000 expressions` warnings** (`firestore.rules.test.mjs`: `212/212`; `phase1-unified-security.test.mjs`: `39/39`; `security-hardening.test.mjs`: `25/25`; `storage.rules.test.mjs`: `21/21`; `persistence-emulator.test.mjs`: `10/10`; `submitlead-integration.test.mjs`: `11/11`) |
| **Cloud Functions Unit & Integration Suite (79 files)** | `npm --prefix functions test` | **79 / 79 scripts exited `0`** including `auth-rbac.test.js` (`9/9`), `phase1-hardening.test.js` (`25/25`), `phase2-assignment.test.js` (`44/44`), `phase2c-automation.test.js` (`17/17`), `csp-integrity.test.js` (`6/6`), `concurrency-security.test.js` (`6/6`), `partner-management.test.js` (`11/11`), `internal-booking.test.js` (`10/10`), `team.test.js` (`3/3`), `partners.test.js` (`6/6`), `lead-quality.test.js` (`5/5`), `frontend-environment-resolver.test.js` (`26/26`), `production-release.test.js` (`58/58`) |
| **Root Pricing, Scenario & Security Suites** | `node tests/test_pricing.js; node tests/test_50_scenarios.js; node tests/test_booking_security.js` | **Passed** (`V4` checks, `384 scenarios`, manipulation rejections) |
| **JS Syntax Verification (23 modified files)** | `node --check <file>` loop | **23 / 23 passed** |

---

## 8. Residual Risks, Non-Breaking Tradeoffs & Operational Notes

1. **Bootstrap `OWNER_EMAILS` Compatibility:** Until `adminManageRoles({ op: "syncMyClaims" })` or `syncClaims` runs for existing live users in `packzen-e7539`, verified bootstrap owners (`OWNER_EMAILS` with `email_verified == true` and no `role` claim yet) keep `super_admin` access cleanly, and advisors/drivers without custom claims keep working via active server-protected `users/{uid}` docs. Once claims are synced on login / via admin tool, custom claims act as the authoritative fast gate.
2. **Legacy Firebase Storage Download URLs (`?token=`):** Existing download URLs stored in Firestore (e.g., partner KYC URLs saved before this release) bypass `storage.rules` unless tokens are revoked in Firebase Console. New/re-uploaded objects require rules compliance or token-scoped access; long-term hardening can migrate sensitive docs to short-lived signed URLs.
3. **Unauthenticated `submitLead`, `getSentQuote`, `calculatePackingQuote`, `accountDeletionRequests`:** Intentionally public customer flows; protected by rate limits, honeypot/bounds, 128-bit quote tokens, and strict `hasOnly` allowlists.
4. **Firebase App Check Enforcement:** Currently initialized in monitoring mode (`appCheckRecaptchaV3SiteKey: ""` in production `env-config.js`, no `enforceAppCheck: true` on callables). Enabling enforcement should remain a controlled owner step after provisioning and verifying the site key.
5. **`checkAuthProvider` / `sendPasswordResetEmailBrevo` Account Enumeration:** Intentionally distinguishes Google-only accounts from password accounts so sign-in prompts guide users accurately (mitigated by per-email and per-IP rate limits).
6. **Pre-existing Legacy Client Paths in Rules/Portals:** `public/js/*` unreferenced duplicates still sit in Hosting, and `public/admin-ecosystem.js` uses `ledger`/`prospects` client reads (`ledger` writes are still `isAdmin()` in rules).
7. **Live Interactive Browser E2E Against Deployed Functions:** Local emulator tests and unit tests verified all rules and handlers, while live production end-to-end tests require deployment after owner approval.

---

## 9. Exact Files Changed

- **New Files:**
  - `functions/auth-rbac.js` — Centralized RBAC, custom claims sync, account suspension/reactivation, Super Admin vs Admin checks, and `securityAuditLogs` writer.
  - `functions/test/auth-rbac.test.js` — 9 security tests covering custom claims, privilege escalation blocks, IDOR, suspension, and workflow overrides.
  - `tests/rules/security-hardening.test.mjs` — 24 Firestore Emulator security tests for RBAC, claims, suspension, `super_admin` separation, and PII/input validation.
  - `tests/rules/storage.rules.test.mjs` — 21 Storage Emulator security tests covering every bucket path, download/upload/overwrite/delete, MIME XSS, and role boundaries.
  - `PACKZEN_SECURITY_AUDIT_REPORT.md` — This audit and release readiness report.
- **Modified Backend & Rules Files:**
  - `firestore.rules` — Hardened RBAC, custom claims, suspension gating, `super_admin` separation, allowlists, PII protection, expression optimization, and overlap cleanup.
  - `storage.rules` — Aligned RBAC & active checks, separated read/write on `booking-docs`, blocked `image/svg+xml`/0-byte/post-approval KYC overwrite, added `invoices` and `admin-sensitive`.
  - `functions/staff-customer.js`, `functions/index.js`, `functions/team.js`, `functions/digital-projects.js`, `functions/notifications.js`, `functions/completion-otp.js`, `functions/move-payment.js`, `functions/catalog-payment.js`, `functions/catalog-booking.js`, `functions/balance-payment.js`, `functions/internal-booking.js`, `functions/partner-management.js`, `functions/partner-review.js`, `functions/driver-profile.js`, `functions/oauth-profile.js`, `functions/unified-command.js`, `functions/workflow-engine.js`, `functions/channel-whatsapp.js`
- **Modified Test Configs:** `functions/package.json`, `tests/rules/package.json`
- **Modified Frontend Portal Files:**
  - `public/firebase-config.js`, `public/script.js`, `public/admin.html`, `public/admin-ecosystem.js`, `public/advisor.html`, `public/leads-app/app.js`, `public/driver.html`, `public/partner.js`, `public/index.html`

---

## 10. Pre-Commit Release-Readiness & Rollback Assets Audit

1. **Pre-Hardening Production Commit & Rollback Asset Verification:**
   - **Functions, Firestore Rules, Storage Rules & Indexes live commit:** `c3d4cd494e6761297ab2ba9c3a5521919dccc8f9` (`c3d4cd49`). Note that `e2e197c2` (`e2e197c224f35d2298246bc23c56847fc28b4685`) modified ONLY `public/index.html` and `public/pz-premium.css`.
   - **`firebase.rollback.json` (`155 B`), `firestore.rules.prod_backup` (`24,530 B`), `functions_prod_backup/` (`97` files incl. `package.json`, `package-lock.json`, `test/`, `0` JS syntax errors; `node_modules` omitted for Cloud Build install):** Verified intact, dated `2026-11-16` (legacy pre-`c3d4cd49` production baseline). Note `firebase.rollback.json` targets only `functions` and `firestore.rules` (not `storage.rules` or `hosting`). For surgical rollback to the immediately preceding live state (`c3d4cd49` Functions/Rules/Storage + `e2e197c2` Hosting), restore from Git `c3d4cd49` / `e2e197c2` and Firebase Console release history rather than rolling back to the `2026-11-16` snapshot.
2. **Legacy Custom Claims & Bootstrap Backward Compatibility:**
   - **Customers:** No `role` claim required; `customerUid == request.auth.uid && isNotSuspended()` continues working cleanly for all existing customers.
   - **Owners (`OWNER_EMAILS`):** Verified owner emails (`azharahmedm786@gmail.com`, `azharahmednaz@gmail.com`, `moveeasyblr@gmail.com` with `email_verified == true`) resolve to `super_admin` even when custom claims are absent (`!('role' in token)`).
   - **Advisors, Drivers & Partners:** Rules and backend allow `!('role' in token)` combined with active server-protected Firestore `users/{uid}` / `driverProfiles/{uid}` / `partners/{uid}` documents; portals invoke `PackZenAuth.resolveSession({ forceRefresh: true })` (`getIdTokenResult(true)`) to eliminate stale cached claims upon login/reload.
   - **Emergency Recovery:** Primary owners retain `super_admin` recovery via `adminManageRoles({ op: "syncMyClaims" })` (backend `syncUserClaims` always assigns `super_admin` to verified `OWNER_EMAILS`) or, if suspended/claim-overwritten in an emergency, via GCP IAM/Firebase Admin SDK using `admin.auth().updateUser(uid, { disabled: false })` + `setCustomUserClaims(uid, { role: "super_admin", accountStatus: "active", suspended: false })`.
3. **Legacy Firebase Storage Download-Token Revocation Plan (Do NOT Execute Until Approved):**
   - **Affected Write Sites:** Four internal/partner paths persist `getDownloadURL()` tokens into Firestore: `public/partner-register.html:1106` (`partner-docs/{uid}/*`), `public/partner.js:892` (`partners/{uid}/kyc/*`), `public/partner.js:1230` (`partners/{uid}/vehicles/{vehicleId}/*`), and `public/admin-booking-manager.js:746` (`booking-docs/{bookingId}/*`). Customer booking checkout does not store private KYC/booking tokens.
   - **Customer Impact:** Zero impact on public website booking/payment flows; affected users are partner KYC previews and internal booking attachment viewers until migrated.
   - **Rollout Plan:** (a) Scan Firestore `partners`, `partnerApplications`, `partners/*/vehicles`, and `bookings.attachments` storing `firebasestorage.googleapis.com/...token=` URLs and persist canonical Storage paths; (b) Deploy authenticated callable / Firebase Storage SDK `getBlob` / short-lived signed-URL reader enforcing active `firestore.rules`/`storage.rules`; (c) Clear `metadata.metadata.firebaseStorageDownloadTokens` across `partner-docs/`, `partners/`, and `booking-docs/` in GCS; (d) Verify `storage.rules` governs 100% of downloads.
4. **Firebase App Check Rollout Plan (Currently Monitoring / Unenforced):**
   - **Requirements:** Generate reCAPTCHA v3 Site Key for `packzenblr.in`, `www.packzenblr.in`, `packzen-e7539.web.app`, `packzen-e7539.firebaseapp.com`; register Android TWA package + SHA-256 Play Integrity in Firebase Console App Check; populate `ENV_CONFIGS.production.appCheckRecaptchaV3SiteKey` in `public/env-config.js` (CSP domains already verified by `csp-integrity.test.js`).
   - **Testing:** Test localhost with `self.FIREBASE_APPCHECK_DEBUG_TOKEN = true` and verify valid App Check tokens in Monitoring telemetry (`adminGetSystemHealthReport`) with >99% verified client traffic across web + Android TWA.
   - **Enforcement Strategy:** Enable metrics monitoring -> enforce on Cloud Firestore -> enforce on Cloud Storage -> selectively add `enforceAppCheck: true` to callable Cloud Functions only after Android TWA clients have updated with Play Integrity support.

---

## 11. Final Release Checklist & Runbook (Awaiting Explicit Owner Approval)

1. **Commit & Push on `firebase-hosting-migration`** (preserving untracked `firebase.rollback.json`, `firestore.rules.prod_backup`, `functions_prod_backup/`, and `PACKZEN_*.md` per `scripts/pz-release.js`):
   ```powershell
   git add firestore.rules storage.rules functions/ tests/rules/ public/
   git commit -m "Harden centralized Firebase RBAC, Firestore/Storage rules, Functions and portals"
   git push origin firebase-hosting-migration
   ```
   - *Expected outcome:* Remote `origin/firebase-hosting-migration` matches local `HEAD`; `pz-release.js` preflights 1–5 pass.
2. **Stage 1 — Deploy Cloud Functions (`packzen-e7539` only):**
   ```powershell
   node scripts/pz-release.js deploy --only functions --non-interactive --confirm-production-release=packzen-e7539
   ```
   - *Expected outcome:* All 111 Cloud Function triggers live cleanly (`adminManageRoles` active).
3. **Stage 2 — Sync Custom Claims (Non-Destructive):**
   - As verified owner (`super_admin`) in Admin session, run `adminManageRoles({ op: "syncMyClaims" })` for owner + `syncClaims` for active `advisor`, `manager`, `driver`, and `partner` UIDs.
4. **Stage 3 — Deploy Firebase Hosting:**
   ```powershell
   node scripts/pz-release.js deploy --only hosting --non-interactive --confirm-production-release=packzen-e7539
   ```
   - *Expected outcome:* Updated `public/` (`PackZenAuth`, `script.js` review filter/PII fix, `_firebase.app` fix, portal guards) live at `https://packzenblr.in`.
5. **Stage 4 — Deploy Firestore & Storage Rules (preserving `firestore.indexes.json`):**
   ```powershell
   node scripts/pz-release.js deploy --only firestore:rules,storage --non-interactive --confirm-production-release=packzen-e7539
   ```
   - *Expected outcome:* Hardened `firestore.rules` and `storage.rules` active on `packzen-e7539`.
6. **Post-Deployment Smoke Tests:**
   - Homepage (`https://packzenblr.in`): Verify approved reviews load in `#reviewsGrid`, instant quote + booking + checkout remain responsive, unauthenticated protected reads denied.
   - Admin (`/admin.html`): Verify verified-owner login succeeds, pricing/booking/partner managers load (`_firebase.app` intact), and sub-admin/advisor boundaries hold.
   - Advisor (`/advisor.html`), Driver (`/driver.html`), Partner (`/partner-support.html`): Verify legitimate logins succeed and cross-tenant/privilege-escalation checks fail cleanly.
   - Storage: Verify existing `booking-docs` PDF/image download works for owner/admin and SVG upload is rejected.
7. **Immediate Pre-Hardening Rollback Commands (if needed):**
   - **Functions / Firestore Rules / Storage Rules back to `c3d4cd49`:** Restore `functions/`, `firestore.rules`, `storage.rules` from `c3d4cd49` on a recovery commit and re-deploy via `pz-release.js` (`--only functions,firestore:rules,storage`).
   - **Hosting back to `e2e197c2`:** One-click rollback to `e2e197c2` in Firebase Console → Hosting Release History.
   - **Legacy `2026-11-16` Emergency Rollback:** `npx firebase deploy --config firebase.rollback.json --only functions,firestore:rules --project packzen-e7539` (install deps in `functions_prod_backup` if needed; restore Storage rules via Git `c3d4cd49` or Console Rules History).


