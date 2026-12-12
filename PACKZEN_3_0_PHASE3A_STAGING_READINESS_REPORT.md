# PACKZEN 3.0 — PHASE 3A: STAGING ENVIRONMENT READINESS & COST-CONTROL AUDIT
## Comprehensive Architectural Assessment for Dedicated Staging (`packzen-staging-3`)

**Author:** Principal Firebase Architect & DevSecOps Engineer  
**Date:** 2026-11-21  
**Target Staging Project:** `packzen-staging-3`  
**Production Project:** `packzen-e7539` (Untouched & Preserved)  
**Worktree Branch:** `firebase-hosting-migration`  
**Base Commit (HEAD):** `ab24ace12f7a6d4fc6b8f1952348340c116e8290`  
**Mode:** STRICT READ-ONLY ARCHITECTURAL AUDIT  

---

## 1. Executive Summary & Readiness Verdict

### 1.1 Readiness Verdict: **CONDITIONALLY READY (APPROVAL GATES REQUIRED)**

The backend deployment tooling (Phase 1.1) and outbound notification guards (Phase 2) have established robust security boundaries protecting production project `packzen-e7539`.
- **Pre-deployment guard** (`scripts/guard-staging-deploy.js`) and wrapper (`scripts/pz-staging.js`) mathematically guarantee that CLI operations from the staging toolchain cannot deploy to or mutate `packzen-e7539`.
- **Centralized notification guard** (`functions/staging-notification-guard.js`) guarantees that when executed in `packzen-staging-3` or emulators, all outbound channels (Brevo Email, Meta WhatsApp, MSG91 SMS, and n8n Webhook) default to fail-closed simulation (`status: "simulated_sent"`).

However, **initialization of the remote staging environment `packzen-staging-3` cannot proceed until five architectural prerequisites and three client-side data leakage blockers are resolved**:
1. **Client-Side Endpoint Hardcoding (Blocker B-01):** Multiple frontend scripts (`script.js`, `pz-leads.js`, `catalog-booking.js`, `quote.js`, `business.html`, `estimate.html`) directly hardcode production Cloud Function URLs (`https://asia-south1-packzen-e7539.cloudfunctions.net`). If Hosting were deployed to staging as-is, browser clients would invoke production functions.
2. **Client-Side Razorpay Live Key (Blocker B-02):** `public/env-config.js` hardcodes production Razorpay live key `rzp_live_THdb3mnINBhYIr`. Staging must strictly use Razorpay test mode (`rzp_test_...`).
3. **Hardcoded Firebase Project ID (Blocker B-03):** `public/firebase-config.js` hardcodes production Firebase project ID `packzen-e7539` in `firebase.initializeApp()`.
4. **GCP Project & Blaze Billing Provisioning (Gate G-01):** `packzen-staging-3` does not yet exist in Google Cloud / Firebase and requires explicit user creation and billing attachment.
5. **Secret Manager Provisioning (Gate G-02):** The 16 defined staging secrets must be populated with staging/test credentials before Cloud Functions can deploy.

---

## 2. Existing Configuration & Deployment Guard Verification

### 2.1 Project Configuration (`.firebaserc`)
- **File Reference:** [`.firebaserc`](file:///C:/Users/Azhar/.gemini/antigravity/worktrees/packzen-app/missing_open_graph_image/.firebaserc)
- **Active Aliases:**
  ```json
  {
    "projects": {
      "default": "packzen-e7539",
      "production": "packzen-e7539",
      "staging": "packzen-staging-3"
    }
  }
  ```
- **Finding:**
  - `default` points to production `packzen-e7539` to preserve backwards compatibility for standard operations.
  - `staging` alias maps to `packzen-staging-3`.
  - The Phase 1.1 deployment guard verifies that any bare deployment (`firebase deploy` without `--project`) is blocked if the passive active project is `packzen-e7539`.

### 2.2 Pre-Deployment Guard Enforcement (`firebase.json`)
- **File Reference:** [`firebase.json`](file:///C:/Users/Azhar/.gemini/antigravity/worktrees/packzen-app/missing_open_graph_image/firebase.json)
- **Hooks Attached:**
  - `hosting.predeploy`: `node scripts/guard-staging-deploy.js`
  - `functions.predeploy`: `node scripts/guard-staging-deploy.js`
  - `firestore.predeploy`: `node scripts/guard-staging-deploy.js`
  - `storage.predeploy`: `node scripts/guard-staging-deploy.js`
- **Finding:** Every deployable service in `firebase.json` has an active predeploy guard. Any attempt to run `firebase deploy` targeting `packzen-e7539` fails closed with exit code 1.

### 2.3 Restricted CLI Staging Wrapper (`scripts/pz-staging.js`)
- **File Reference:** [`scripts/pz-staging.js`](file:///C:/Users/Azhar/.gemini/antigravity/worktrees/packzen-app/missing_open_graph_image/scripts/pz-staging.js)
- **Guarantees:**
  - Enforces `child_process.spawnSync` without shell interpolation.
  - Injects exactly one validated project flag: `--project packzen-staging-3`.
  - Blocks argument injection, duplicate `--project` flags, and project overrides.
  - Caps preview channel expiration to 7 days; blocks reserved channel names (`live`, `production`, `default`).
  - Restricts `secrets:*` commands exclusively to the 16 approved staging secrets.

---

## 3. Inventory of Firebase Services & Required Google Cloud APIs

### 3.1 Firebase Services Used by PackZen

| Service | Primary Usage in PackZen | Configuration File | Staging Requirement |
|---|---|---|---|
| **Firebase Authentication** | Customer, driver, partner, advisor, and admin authentication (Email/Password). | Cloud Console / Auth API | Enable Email/Password provider. Create staging test accounts. |
| **Cloud Firestore** | Primary database (bookings, leads, outbox, users, ledger, digital projects). | `firestore.rules`, `firestore.indexes.json` | Create database in `asia-south1`. Deploy rules and 9 composite indexes. |
| **Cloud Functions (1st Gen)** | 39 exported functions (Callables, Webhooks, Scheduled Crons, Firestore Triggers). | `functions/index.js`, `functions/package.json` | Node.js 22 runtime in `asia-south1`. Mount 16 Secret Manager secrets. |
| **Firebase Hosting** | Static asset hosting, Single Page Application, security headers, `/env-config.js`. | `firebase.json`, `public/` | Provision staging site `packzen-staging-3.web.app`. Deploy environment-aware config. |
| **Cloud Storage** | KYC document uploads (partner Aadhaar/driving license), customer quote photos. | `storage.rules` | Default bucket in `asia-south1`. Deploy storage rules. |
| **Cloud Scheduler + Pub/Sub** | 10 scheduled crons (outbox queue, job offers, shadow assignment, payments, digests). | `functions/index.js` | Cloud Scheduler & Pub/Sub in `asia-south1`. |
| **Firebase App Check** | ReCaptcha v3 / Play Integrity monitoring for Callable Functions. | `public/firebase-config.js` | Register App Check debug tokens for localhost and staging web domain. |

### 3.2 Required Google Cloud APIs (To Enable on `packzen-staging-3`)

The following 14 Google Cloud APIs must be enabled on `packzen-staging-3` before full deployment:

1. `cloudfunctions.googleapis.com` (Cloud Functions API)
2. `cloudbuild.googleapis.com` (Cloud Build API — builds container images for Cloud Functions)
3. `artifactregistry.googleapis.com` (Artifact Registry API — stores function build images)
4. `firestore.googleapis.com` (Cloud Firestore API)
5. `firebaserules.googleapis.com` (Firebase Security Rules API)
6. `firebasestorage.googleapis.com` (Cloud Storage for Firebase API)
7. `identitytoolkit.googleapis.com` (Firebase Authentication / Identity Platform API)
8. `cloudscheduler.googleapis.com` (Cloud Scheduler API — executes 10 cron schedules)
9. `pubsub.googleapis.com` (Cloud Pub/Sub API — delivers cron events to Cloud Functions)
10. `secretmanager.googleapis.com` (Secret Manager API — securely stores 16 secrets)
11. `firebasehosting.googleapis.com` (Firebase Hosting API)
12. `firebaseappcheck.googleapis.com` (Firebase App Check API)
13. `logging.googleapis.com` (Cloud Logging API — execution logs)
14. `monitoring.googleapis.com` (Cloud Monitoring API — metrics and budget alerts)

---

## 4. Secret Inventory & Cloud Function Bindings

PackZen defines exactly **16 secrets** using `defineSecret` from `firebase-functions/params`. The table below inventories each secret, which functions require it, and the mandatory staging configuration.

> [!CAUTION]
> **Production Secrets Isolation:**
> Never copy live production credentials into staging secrets. Staging secrets must use test-mode keys, sandbox tokens, or dedicated non-production credentials.

| # | Secret Name | Consuming Functions | Staging Secret Purpose & Guidance |
|---|---|---|---|
| 1 | `RAZORPAY_KEY_ID` | `createRazorpayOrder`, `verifyRazorpayPayment`, `reconcileRazorpayPayments`, `adminRefundPayment`, `createBalanceOrder`, `verifyBalancePayment` | **Razorpay Test Key ID** (`rzp_test_...`). Never use `rzp_live_...`. |
| 2 | `RAZORPAY_KEY_SECRET` | Same as above. | **Razorpay Test Secret**. Permits mock payment captures in test mode. |
| 3 | `RAZORPAY_WEBHOOK_SECRET` | `razorpayWebhook` | **Test Webhook Secret** configured in Razorpay Dashboard under Test Mode webhooks. |
| 4 | `COMPLETION_OTP_PEPPER` | `getCompletionOtp`, `sendCompletionOtp`, `verifyCompletionOtp`, `adminCompleteBooking` | Staging random 32-byte hex string (e.g. `crypto.randomBytes(32).toString('hex')`). |
| 5 | `GOOGLE_MAPS_KEY` | `createBooking`, `advisorCreateBooking`, `createRazorpayOrder`, `leadFinder`, `createSentQuote` | Dedicated staging API key restricted to Distance Matrix and Places APIs with staging HTTP referrers. |
| 6 | `BREVO_API_KEY` | `verifyRazorpayPayment`, `razorpayWebhook`, `reconcileRazorpayPayments`, `sendCompletionOtp`, `adminCompleteBooking`, `declineJobOffer`, `jobOfferSweep`, `opsDigest`, `leadWinback`, `morningBriefing`, `weeklyReport`, `processOutboxQueue` | Staging Brevo API key (or dummy key if kill-switch is active; Phase 2 guard simulates all non-allowlisted emails). |
| 7 | `BREVO_SENDER_EMAIL` | Same as above (`...BREVO_SECRETS`). | Staging sender address: e.g. `staging-no-reply@packzenblr.in`. |
| 8 | `BREVO_SENDER_NAME` | Same as above (`...BREVO_SECRETS`). | Staging sender name: `PackZen Staging QA`. |
| 9 | `WHATSAPP_ACCESS_TOKEN` | `processOutboxQueue`, `whatsappWebhook` | Meta WhatsApp Cloud API development/test token from Meta Developers console. |
| 10 | `WHATSAPP_PHONE_NUMBER_ID` | `processOutboxQueue`, `whatsappWebhook` | Meta WhatsApp test phone number ID (provided by Meta Business sandbox). |
| 11 | `WHATSAPP_BUSINESS_ACCOUNT_ID` | `processOutboxQueue`, `whatsappWebhook` | Meta WhatsApp test business account ID. |
| 12 | `WHATSAPP_WEBHOOK_VERIFY_TOKEN` | `processOutboxQueue`, `whatsappWebhook` | Custom verify token for WhatsApp webhook verification challenge handshake. |
| 13 | `WHATSAPP_APP_SECRET` | `processOutboxQueue`, `whatsappWebhook` | Meta App Secret for validating incoming X-Hub-Signature-256 HMAC callbacks. |
| 14 | `N8N_WEBHOOK_URL` | `processOutboxQueue` | Dedicated staging n8n webhook URL (e.g. `https://n8n-staging.packzenblr.in/webhook/...`). |
| 15 | `N8N_WEBHOOK_SECRET` | `processOutboxQueue` | Staging HMAC-SHA256 signing secret for authenticating webhook requests to n8n. |
| 16 | `MSG91_AUTHKEY` | `sendSMS` | Dedicated MSG91 staging auth key (or dummy string when simulation is active). |

---

## 5. Third-Party Integration Requirements & Separation

| Integration | Production vs Staging Risk | Staging Architecture Requirement |
|---|---|---|
| **Razorpay Payments** | **Financial loss / real bank charges:** If live credentials are used in staging, QA test bookings will initiate real transactions on customer credit/debit cards or UPI. | Must strictly use Razorpay **Test Mode** credentials (`rzp_test_...`). Staging orders will only accept Razorpay test card/UPI instruments. |
| **Google Maps Platform** | **Quota exhaustion / billing spikes:** Automated test runs or distance checks could deplete production Google Maps quota. | Provision a distinct Google Maps API key restricted to `packzen-staging-3.web.app` and localhost. Set monthly quota cap of 5,000 requests. |
| **Brevo Email** | **Customer email pollution:** Real customers receiving test booking confirmations or move reminders. | Phase 2 guard defaults to `simulated_sent`. If live testing is needed, require `STAGING_NOTIFICATION_KILL_SWITCH="false"` and allowlisted emails only. |
| **Meta WhatsApp API** | **Meta policy violation & customer spam:** Sending unapproved templates or spamming live phone numbers. | Use Meta WhatsApp Sandbox / Test Number. Do not register production sender phone numbers in staging. |
| **MSG91 SMS** | **Credit depletion:** Automated login/OTP tests burning paid SMS credits. | Phase 2 guard intercepts all SMS to `simulated_sent` in Firestore `smsQueue`. Live delivery strictly restricted to developer phones. |
| **n8n Automation** | **CRM/ERP data corruption:** Staging events triggering production inventory, invoicing, or lead allocation pipelines. | Connect exclusively to staging n8n workflows with test databases. Verify webhook URL does not point to production Railway instances. |

---

## 6. Security Risks & Unresolved Architectural Blockers

### Blocker B-01: Client-Side Hardcoded Production Cloud Function URLs
- **Location:**
  - `public/script.js` (lines 1739, 5168, 5430)
  - `public/pz-leads.js` (line 32)
  - `public/catalog-booking.js` (line 18)
  - `public/quote.js` (line 4)
  - `public/business.html`, `public/estimate.html`, etc.
- **Vulnerability:**
  The frontend scripts construct HTTP requests using hardcoded string:
  `"https://asia-south1-packzen-e7539.cloudfunctions.net"`
- **Consequence:**
  If a user or QA engineer opens `packzen-staging-3.web.app` and submits a lead, booking, or quote request, the browser sends the HTTP request to **PRODUCTION** `packzen-e7539` Cloud Functions!
- **Remediation Required (Phase 3B):**
  Refactor client-side base URLs to resolve dynamically from `window.ENV.API_BASE_URL` or relative paths `/__/` rewrite proxies in `firebase.json`.

### Blocker B-02: Hardcoded Production Razorpay Live Key
- **Location:** `public/env-config.js` (line 8)
- **Vulnerability:** `RAZORPAY_KEY: "rzp_live_THdb3mnINBhYIr"` is statically defined in `env-config.js`.
- **Consequence:** Staging frontend will attempt to open Razorpay checkout using the production live key, failing or prompting real charges.
- **Remediation Required (Phase 3B):**
  Staging must load an environment-specific `env-config.js` (or template it during staging deployment) containing the `rzp_test_...` key.

### Blocker B-03: Hardcoded Production Firebase App Config
- **Location:** `public/firebase-config.js` (lines 18–26)
- **Vulnerability:** Statically initializes `projectId: "packzen-e7539"`, `authDomain: "packzen-e7539.firebaseapp.com"`.
- **Consequence:** Client-side Firebase SDK connects to production Firestore and Auth.
- **Remediation Required (Phase 3B):**
  Update `firebase-config.js` to read project configuration dynamically from `window.ENV` or use Firebase Hosting's reserved URL `/__/firebase/init.js` for automatic project identity resolution.

---

## 7. Monthly Cost Model & Budget Alert Recommendations

### 7.1 Staging Monthly Cost Breakdown (GCP Blaze Plan)

All prices are in USD and INR (calculated at baseline 1 USD $\approx$ 84.50 INR).

| GCP / Firebase Resource | Free Monthly Tier (Blaze) | Low Usage (Idle Crons + Minimal QA) | Expected Usage (Active QA + Test Runs) | High Usage (Load / Concurrency Testing) |
|---|---|---|---|---|
| **Cloud Functions Invocations** | 2,000,000 / mo | 95,000 (Crons: 91k, QA: 4k) $\implies$ **$0.00** | 250,000 $\implies$ **$0.00** | 2,500,000 $\implies$ **$0.20** (₹17) |
| **Compute & Memory (GB-s)** | 400,000 GB-s, 200,000 GHz-s | ~20,000 GB-s $\implies$ **$0.00** | ~60,000 GB-s $\implies$ **$0.00** | ~500,000 GB-s $\implies$ **$1.80** (₹152) |
| **Cloud Scheduler (10 Crons)** | 3 jobs free / billing account | 7 billable jobs @ $0.10 $\implies$ **$0.70** (₹59) | 7 billable jobs $\implies$ **$0.70** (₹59) | 7 billable jobs $\implies$ **$0.70** (₹59) |
| **Secret Manager (16 Secrets)** | 6 active secret versions free | 10 billable versions $\implies$ **$0.60** (₹51) | 10 versions + accesses $\implies$ **$0.80** (₹68) | 10 versions + accesses $\implies$ **$1.50** (₹127) |
| **Cloud Firestore** | 1 GiB, 50k reads, 20k writes/day | ~2,000 ops/day $\implies$ **$0.00** | ~10,000 ops/day $\implies$ **$0.00** | ~60,000 ops/day $\implies$ **$1.20** (₹101) |
| **Firebase Hosting** | 10 GB storage, 10 GB egress | < 1 GB storage $\implies$ **$0.00** | < 2 GB transfer $\implies$ **$0.00** | ~15 GB transfer $\implies$ **$0.75** (₹63) |
| **Cloud Storage** | 5 GB storage, 1 GB egress/day | < 0.5 GB $\implies$ **$0.00** | < 1 GB $\implies$ **$0.00** | ~5 GB $\implies$ **$0.00** |
| **Cloud Build & Artifact Registry**| 120 build-mins/day free | ~15 mins build $\implies$ **$0.00**; AR: **$0.10** | ~30 mins build $\implies$ **$0.00**; AR: **$0.15** | ~150 mins build $\implies$ **$0.90** (₹76) |
| **Google Maps Platform** | $200 free monthly credit | < 1,000 requests $\implies$ **$0.00** | < 3,000 requests $\implies$ **$0.00** | ~8,000 requests $\implies$ **$0.00** |
| **TOTAL ESTIMATED MONTHLY COST** | — | **$1.40 / mo (₹118 / mo)** | **$1.65 / mo (₹139 / mo)** | **$7.05 / mo (₹596 / mo)** |

### 7.2 Budget Alert Recommendations

> [!WARNING]
> **CRITICAL: Budget Alerts Do NOT Automatically Cap Spending**
> A Google Cloud budget alert is an **informational notification**, not an automatic spend circuit breaker. If a runaway function loops or experiences high traffic, charges will continue to accrue beyond the budget alert threshold unless an automated Cloud Function / Pub/Sub programmatic action is explicitly configured to revoke billing.

#### Recommended Budget Configuration:
1. **Target Budget Amount:** **$15.00 / month** (~₹1,265 / month).
2. **Notification Thresholds:**
   - **50% ($7.50):** Early warning email to administrators.
   - **80% ($12.00):** Operational investigation trigger.
   - **100% ($15.00):** Immediate alert to evaluate staging activity.
3. **Recipients:** Cloud Billing Administrators (`azharahmedm786@gmail.com`).
4. **Programmatic Spending Cap (Optional Phase 3C Recommendation):**
   Connect a Pub/Sub topic to a Cloud Function that disables billing on `packzen-staging-3` if spending ever exceeds $25.00.

---

## 8. Step-by-Step Staging Initialization Plan

```
[PHASE 3A AUDIT: COMPLETE] ──► [PHASE 3B: CLIENT CONFIG FIX] ──► [PHASE 3C: GCP/FIREBASE SETUP] ──► [PHASE 3D: STAGING VERIFY]
                                (Fix B-01, B-02, B-03)           (Create Project, Enable APIs)        (End-to-End Testing)
```

### Stage 1: Preparation & Architecture Remediation (Local Worktree)
- [ ] **Gate 1:** User authorizes Phase 3B implementation to decouple client-side endpoints (resolve B-01, B-02, B-03).
- [ ] Implement environment-aware configuration in `public/` so staging loads staging endpoints and test keys without altering production files.
- [ ] Run full regression suite (`npm test`) to guarantee zero production regressions.

### Stage 2: GCP & Firebase Project Creation (External Action Requiring User Authorization)
- [ ] **Gate 2:** User manually creates project `packzen-staging-3` in [Firebase Console](https://console.firebase.google.com).
- [ ] **Gate 3:** User attaches GCP Blaze Billing Account to `packzen-staging-3` and configures $15 budget alert.
- [ ] **Gate 4:** User authorizes enabling the 14 required GCP APIs via gcloud / console.

### Stage 3: Staging Infrastructure Provisioning
- [ ] **Gate 5:** Create Firestore database in `asia-south1` (Mumbai).
- [ ] **Gate 6:** Create Cloud Storage bucket in `asia-south1`.
- [ ] **Gate 7:** Enable Firebase Authentication (Email/Password provider).
- [ ] **Gate 8:** Provision 16 staging secrets using restricted wrapper:
  ```bash
  node scripts/pz-staging.js secrets:set <SECRET_NAME>
  ```

### Stage 4: Staging Deployment via Guarded Toolchain
- [ ] Deploy Firestore security rules and composite indexes:
  ```bash
  node scripts/pz-staging.js deploy --only firestore
  ```
- [ ] Deploy Cloud Storage security rules:
  ```bash
  node scripts/pz-staging.js deploy --only storage
  ```
- [ ] Deploy Cloud Functions to `asia-south1`:
  ```bash
  node scripts/pz-staging.js deploy --only functions
  ```
- [ ] Deploy Firebase Hosting to staging:
  ```bash
  node scripts/pz-staging.js deploy --only hosting
  ```

### Stage 5: Staging Verification & Acceptance
- [ ] Verify `functions/staging-notification-guard.js` evaluates to `staging_simulated` and records `simulated_sent` on staging bookings.
- [ ] Verify Razorpay test mode opens correctly in checkout without live card prompts.
- [ ] Verify all 10 scheduled crons execute without errors in staging Cloud Logging.

---

## 9. Explicit Actions Requiring Separate User Authorization

In accordance with strict safety protocols, the assistant will **NOT** perform any of the following actions without separate, explicit user authorization:

1. **Creating the GCP / Firebase Project:** The creation of `packzen-staging-3` in Google Cloud.
2. **Linking Billing:** Associating a credit card or billing account with `packzen-staging-3`.
3. **Enabling Remote APIs:** Calling `gcloud services enable` or GCP service provisioning.
4. **Executing Secrets Setup:** Storing or entering actual staging API keys/tokens.
5. **Modifying Frontend Code (Phase 3B):** Refactoring `public/script.js`, `public/firebase-config.js`, or `public/env-config.js` to resolve blockers B-01 to B-03.
6. **Executing Any Remote Deployment:** Running `firebase deploy` or `pz-staging deploy`.

---

## 10. Recommended Next Implementation Sequence

1. **Next Step (Phase 3B):** Author an implementation specification to decouple client-side endpoints (`script.js`, `catalog-booking.js`, `pz-leads.js`, `quote.js`, `env-config.js`, `firebase-config.js`) so that Hosting dynamically discovers its runtime project and API base URL without hardcoding `packzen-e7539`.
2. **Review & Approval:** Present Phase 3B plan to the user for local implementation authorization.
3. **Staging Environment Setup (Phase 3C):** Once local code is decoupled, guide the user through the step-by-step creation of `packzen-staging-3` and provision secrets securely.
