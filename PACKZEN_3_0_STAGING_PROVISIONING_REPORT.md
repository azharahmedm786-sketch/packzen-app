# PACKZEN 3.0 — STAGING PROVISIONING & RELEASE READINESS REPORT

**Report Date:** 2026-12-06 (11:00 IST)  
**Repository:** `azharahmedm786-sketch/packzen-app`  
**Target Staging Project:** `packzen-staging-3` (`PackZen Staging`, Project Number `109164432166`)  
**Production Reference (Untouched):** `packzen-e7539` (`Packzen`, Project Number `270978358338`)  
**Permanent Divisions Preserved:** `PackZen Logistics`, `PackZen Home Services`, `PackZen Digital`

---

## Final Verdict

**`PARTIALLY READY — OWNER ACTION REQUIRED`**

Staging Firebase Web App registration, `public/env-config.js` staging SDK wiring, Firestore security rules, 26 composite indexes, Storage security rules, and Staging Hosting (`https://packzen-staging-3.web.app`) are deployed and verified. Full staging backend execution remains blocked solely on owner provisioning of the **9** core Secret Manager secrets (`rzp_test_*`, maps, email, SMS, OTP pepper) via interactive Firebase CLI / Secret Manager so Cloud Functions can deploy cleanly to `packzen-staging-3`. PackZen is **NOT** production-ready until Cloud Functions deploy to `packzen-staging-3` and end-to-end staging tests pass.

---

## 1. Initial Git State and Branch
- **Branch:** `feature/unified-packzen3-seo-geo`
- **HEAD:** `bca0a195`
- **Initial Working Tree (`git status --porcelain`):** `182` total paths (`127` modified tracked, `55` untracked, `0` staged)
- **Preservation Confirmed:** Zero destructive Git operations (`reset`, `clean`, `checkout`, rebase, merge, commit, push) executed. Modified files in this sprint were limited strictly to `public/env-config.js` (staging block), `functions/test/frontend-environment-resolver.test.js` (Phase 3C Test 5.2 SDK check update), and creation of this report (`PACKZEN_3_0_STAGING_PROVISIONING_REPORT.md`).

---

## 2. Firebase Project Identity Verification
- **CLI Version:** `15.24.0`
- **Active CLI Default (`firebase use`):** `packzen-e7539 (current)` — left untouched; all commands explicitly passed `--project packzen-staging-3`.
- **Available Projects (`firebase projects:list --non-interactive`):**
  - `packzen-e7539` (`Packzen`, `270978358338`) — Production
  - `packzen-staging-3` (`PackZen Staging`, `109164432166`) — Staging
- **Aliases (`.firebaserc`):** `"default": "packzen-e7539"`, `"production": "packzen-e7539"`, `"staging": "packzen-staging-3"`.

---

## 3. Firestore Region and Database Status
- **Verified via `firebase firestore:databases:list --project packzen-staging-3 --non-interactive --json`:**
  - **Database Path:** `projects/packzen-staging-3/databases/(default)`
  - **Type / Edition:** `FIRESTORE_NATIVE` (`STANDARD`, `freeTier: true`)
  - **Location:** `asia-south1` (Mumbai — matches production region)
  - **Status:** Active and verified before rule & index deployment.

---

## 4. Storage Bucket and Region Status
- **Storage Bucket Identifier:** `packzen-staging-3.firebasestorage.app` (verified in Firebase SDK config + deployed Storage rules release to `firebase.storage`).
- **Storage API & Rules Deploy:** `firebasestorage.googleapis.com` confirmed enabled; `storage.rules` compiled and released cleanly to `packzen-staging-3`.
- **Region Verification Note:** `gcloud` CLI is not installed in PATH on this host (`CommandNotFoundException`), so the GCS bucket `location` field could not be independently queried via `gcloud storage buckets list`; owner-reported region is `asia-south1` and no bucket recreation was attempted.

---

## 5. Authentication Provider Status
- **Owner-Configured State:** Email/Password Auth, Google Auth, and Phone Auth enabled on `packzen-staging-3`.
- **Limitation:** Auth provider enablement cannot be queried read-only via Firebase CLI (`auth:export` is prohibited by staging wrapper and `gcloud` is unavailable in PATH); end-to-end Phone OTP / Google login remains queued for live staging verification once Cloud Functions deploy.

---

## 6. Authorized Domain Status
- **Owner-Configured Domains:** `localhost`, `packzen-staging-3.firebaseapp.com`, `packzen-staging-3.web.app`, `packzenblr.in`, `www.packzenblr.in`.
- **Security Note:** Keeping `packzenblr.in` / `www.packzenblr.in` listed in staging Auth does not route production traffic to staging (`ENV_CONFIGS` resolves strictly by browser hostname). If testing custom staging domain `staging.packzenblr.in` later, add `staging.packzenblr.in` to Firebase Auth Authorized Domains.

---

## 7. Web App Registration and SDK Configuration Status
- **Initial State:** `firebase apps:list WEB --project packzen-staging-3` returned `[]` (no registered Web App).
- **Registered Action:** Created **`PackZen Staging Web`** (`appId: 1:109164432166:web:8e0bd0d544e98a92294fe7`, `state: ACTIVE`).
- **Updated `public/env-config.js` (`ENV_CONFIGS.staging` only):**
  - Populated `projectId`, `authDomain`, `storageBucket`, `apiKey`, `appId`, `messagingSenderId`, `measurementId` from `PackZen Staging Web`.
  - Left `googleMapsKey: ""`, `razorpayKey: ""`, and `appCheckRecaptchaV3SiteKey: ""` empty (pending owner test keys).
  - Left `ENV_CONFIGS.production`, hostname routing, unknown-host fail-closed behavior, and `rzp_live_*` rejection logic **100% untouched**.
  - Updated stale pre-Phase-3C placeholder assertion in `functions/test/frontend-environment-resolver.test.js` (`5.2`) from checking `apiKey === ""` to verifying `apiKey` is populated and distinct from `production.apiKey`.

---

## 8. Firestore and Storage Rules Status
- **Firestore Rules (`firestore.rules`):** Compiled cleanly (`0` errors) and **deployed** to `packzen-staging-3` (`cloud.firestore`). Enforces strict customer/driver/partner/advisor/admin boundaries, server-only `bookingSecrets` / `pricing_history` / payments, and `B16`/`D15`/`O7` fixes.
- **Storage Rules (`storage.rules`):** Compiled cleanly (`0` errors) and **deployed** to `packzen-staging-3` (`firebase.storage`), restricting uploads exclusively to `/partner-docs/{uid}/{file}` (`< 10 MB`, `image/*` or `application/pdf`, `isAdmin()` read/delete) and `allow read, write: if false` everywhere else.

---

## 9. Indexes Status
- **Composite Indexes (`firestore.indexes.json`):** `26` composite indexes, `0` field overrides — valid JSON and **deployed successfully** to `packzen-staging-3` `(default)` database.

---

## 10. Secret Inventory (`packzen-staging-3`) — Names & Status Only

Checked non-destructively via `firebase functions:secrets:describe <KEY> --project packzen-staging-3` (zero secret values accessed or logged):

| Secret Name | Scope | Status on `packzen-staging-3` | Required Action |
| --- | --- | --- | --- |
| `RAZORPAY_KEY_ID` | Core Payment (`rzp_test_*` ONLY) | **MISSING** | Owner sets interactively (`firebase functions:secrets:set`) |
| `RAZORPAY_KEY_SECRET` | Core Payment Test Secret | **MISSING** | Owner sets interactively |
| `RAZORPAY_WEBHOOK_SECRET` | Core Webhook HMAC | **MISSING** | Owner sets interactively |
| `COMPLETION_OTP_PEPPER` | Core OTP Digest Pepper | **MISSING** | Owner sets interactively (>=32 random chars) |
| `GOOGLE_MAPS_KEY` | Core Distance / Quotes | **MISSING** | Owner sets staging-restricted Maps key |
| `BREVO_API_KEY` | Core Email Dispatch | **MISSING** | Owner sets staging Brevo test key |
| `BREVO_SENDER_EMAIL` | Core Email Sender | **MISSING** | Owner sets staging sender email |
| `BREVO_SENDER_NAME` | Core Email Display Name | **MISSING** | Owner sets sender display name |
| `MSG91_AUTHKEY` | Core SMS OTP | **MISSING** | Owner sets staging/test MSG91 key |
| `WHATSAPP_ACCESS_TOKEN` | Deferred Channel | **MISSING (Deferred)** | Keep fail-closed (`503`) until post-launch Phase |
| `WHATSAPP_PHONE_NUMBER_ID` | Deferred Channel | **MISSING (Deferred)** | Keep fail-closed until post-launch Phase |
| `WHATSAPP_BUSINESS_ACCOUNT_ID` | Deferred Channel | **MISSING (Deferred)** | Keep fail-closed until post-launch Phase |
| `WHATSAPP_WEBHOOK_VERIFY_TOKEN` | Deferred Channel | **MISSING (Deferred)** | Keep fail-closed until post-launch Phase |
| `WHATSAPP_APP_SECRET` | Deferred Channel | **MISSING (Deferred)** | Keep fail-closed until post-launch Phase |
| `N8N_WEBHOOK_URL` | Deferred Automation | **MISSING (Deferred)** | Keep fail-closed (`n8n_simulated`) until Phase 2 |
| `N8N_WEBHOOK_SECRET` | Deferred Automation | **MISSING (Deferred)** | Keep fail-closed until Phase 2 |

---

## 11. Functions Deployment Status
- **Status:** **NOT DEPLOYED (BLOCKED BY MISSING SECRETS)**.
- `firebase functions:list --project packzen-staging-3` confirmed no active staging functions deployed; deploying now was intentionally skipped per Section 7 & Section 9 because all `9` active `defineSecret` declarations in `functions/index.js` return `MISSING` on `packzen-staging-3`.

---

## 12. Hosting Deployment Status
- **Pre-Deploy Verification:** `firebase.json` `hosting.public` targets `public/` with no custom site redirect to production; `firebase hosting:sites:list --project packzen-staging-3` confirms `https://packzen-staging-3.web.app` (`DEFAULT_SITE`).
- **Deploy Executed:** `firebase deploy --only storage,firestore,hosting --project packzen-staging-3 --non-interactive` (with explicit `GCLOUD_PROJECT=packzen-staging-3` and `FIREBASE_PROJECT=packzen-staging-3`) **SUCCEEDED (`DEPLOY_EXIT=0`)**.
- **Live Verification:** `https://packzen-staging-3.web.app/env-config.js` returned `HTTP 200` confirming `packzen-staging-3` project wiring (`apiKey` live for Auth/Firestore; `razorpayKey` safely empty until test key is provided; backend callables will return 404 until owner provisions the 9 secrets and deploys Functions).

---

## 13. Tests Executed After Changes and Verified Results

| Test Command | Result | Exact Verified Scope |
| --- | --- | --- |
| `npm --prefix functions test` | **PASS (EXIT `0`)** | All **75** Cloud Functions unit/integration suites (`pricing-config` 5/5, `pricing-ui-reconciliation` 3/3, `concurrency-security` 6/6, `frontend-environment-resolver` 26/26, `payment-environment-guard` 10/10, `deploy-guard` 25/25, `staging-wrapper` 18/18, `staging-notification-guard` 25/25, `production-release` 58/58, `assistant` 81/81, etc.) |
| `npm --prefix tests/rules test` | **PASS (EXIT `0`)** | Firestore Emulator: `firestore.rules.test.mjs` (**202/202, 0 known-open**), `phase1-unified-security` (**39/39**), `persistence-emulator` (**10/10**), `submitlead-integration` (**11/11**) |
| `node tests/test_pricing.js; test_50_scenarios.js; test_booking_security.js` | **PASS (EXIT `0`)** | V4 vehicle fares (`₹2,150/₹4,200/₹6,450/₹9,100`), 1RK & 2BHK, **384** scenario monotonicity/cap sweep, tampering blocks |
| `node -c public/env-config.js` (+ 4 modified/guard JS files) | **PASS (EXIT `0`)** | Zero syntax errors |
| `node scripts/guard-staging-deploy.js --service <target> --project packzen-staging-3` | **PASS (EXIT `0`)** | Confirmed `staging` consensus (`storage`, `firestore`, `hosting`) |

---

## 14. Remaining External Dependencies
1. Owner creation of the **9** core Secret Manager secrets on `packzen-staging-3` (`RAZORPAY_KEY_ID` `rzp_test_*`, etc.).
2. Optional staging `googleMapsKey` (restricted for `packzen-staging-3.web.app`) and `razorpayKey` (`rzp_test_*`) entry in `public/env-config.js` -> `ENV_CONFIGS.staging`, followed by redeploying Hosting + deploying Functions to `packzen-staging-3`.
3. Owner verification of GCS bucket regional location (`asia-south1`) in GCP Console or `gcloud storage buckets list --project=packzen-staging-3` (`gcloud` unavailable in local PATH).
4. Zoho Mail DNS setup (`support@packzenblr.in` MX, SPF, DKIM, DMARC) and Android TWA (`in.packzenblr.app` + `public/.well-known/assetlinks.json` + physical Android device testing).

---

## 15. Deferred WhatsApp and n8n Tasks
Preserved in code cleanly and **left fail-closed** (no live messages sent, no test endpoints invented):
- **PZ Chatbot Live AI & WhatsApp Cloud API (`functions/channel-whatsapp.js`, `functions/index.js` `whatsappWebhook`):** Returns `503` when `WHATSAPP_*` credentials are missing; transactional `whatsapp_status_logs` and `STOP`/`OPT IN` code remains intact for post-initial-release setup.
- **n8n Workflow Automation (`functions/channel-webhook.js`, `functions/automation-worker.js`):** Falls back cleanly to fail-closed simulation / retry-bounded dead-lettering when `N8N_WEBHOOK_URL` and `N8N_WEBHOOK_SECRET` are unset (`STAGING_NOTIFICATION_KILL_SWITCH` fails closed by default unless allowlisted).

---

## 16. Production Isolation Verification
- **Zero Production Writes Executed:** Active CLI selection remained `packzen-e7539`, and every deployment explicitly enforced `--project packzen-staging-3` + `GCLOUD_PROJECT=packzen-staging-3` + `guard-staging-deploy.js`.
- **Frontend & Payment Isolation Verified:** `test:frontend-env` (`26/26`), `test:payment-guard` (`10/10`), and live `https://packzen-staging-3.web.app/env-config.js` HTTP check confirm staging never references `packzen-e7539` or `rzp_live_*` keys.
- **Notifications Isolation Verified:** `test:notification-guard` (`25/25`) confirms fail-closed notification guard behavior in non-production environments.

---

## 17. Rollback Readiness
Preserved untouched at repository root:
- `firebase.rollback.json` (`functions_prod_backup` + `firestore.rules.prod_backup`)
- `firestore.rules.prod_backup`
- `functions_prod_backup/` (`48` top-level files)
- `test:release` (`58/58` passed) verifies signed production release preflight remains intact.

---

## 18. Exact Next Actions
1. **Owner — Set the 9 Core Staging Secrets on `packzen-staging-3`** (interactively; never share values in chat):
   ```powershell
   foreach ($k in @("RAZORPAY_KEY_ID","RAZORPAY_KEY_SECRET","RAZORPAY_WEBHOOK_SECRET","COMPLETION_OTP_PEPPER","GOOGLE_MAPS_KEY","BREVO_API_KEY","BREVO_SENDER_EMAIL","BREVO_SENDER_NAME","MSG91_AUTHKEY")) {
     firebase functions:secrets:set $k --project packzen-staging-3
   }
   ```
   *(Ensure `RAZORPAY_KEY_ID` starts strictly with `rzp_test_`.)*
2. **Owner — Optional Client Test Keys in `public/env-config.js`:** Populate `ENV_CONFIGS.staging.razorpayKey` (`rzp_test_*`) and `ENV_CONFIGS.staging.googleMapsKey` for browser Map/Checkout testing.
3. **Deploy Staging Cloud Functions (and refresh Hosting if client keys added):**
   ```powershell
   $env:GCLOUD_PROJECT="packzen-staging-3"; $env:FIREBASE_PROJECT="packzen-staging-3"
   firebase deploy --only functions,hosting --project packzen-staging-3 --non-interactive
   ```
4. **Execute End-to-End Staging Tests on `https://packzen-staging-3.web.app`:** Admin Pricing save & `pricing_history` diff, Phone/Google Auth login, Razorpay `rzp_test_*` order/capture/webhook/cash-excluded refund, and Storage bucket location confirmation in Cloud Console (`asia-south1`).
