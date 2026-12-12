# PACKZEN 3.0 — PHASE 3C-1: STAGING PROVISIONING CHECKLIST
## Comprehensive Infrastructure Provisioning & Verification Specification for `packzen-staging-3`

**Role:** Principal Firebase Infrastructure Architect  
**Execution Mode:** STRICT READ-ONLY PLANNING & VERIFICATION  
**Current Branch:** `firebase-hosting-migration`  
**Current HEAD:** `25e83c17d090998e3cf8c45ff0647c9be174c717`  
**Target Project:** `packzen-staging-3`  
**Primary Region:** `asia-south1` (Mumbai, India)  
**Production Isolation Status:** 100% AIR-GAPPED (Production project `packzen-e7539` remains untouched)

---

## 1. Executive Summary & Architecture Baseline

Phase 3C-1 defines the authoritative, step-by-step infrastructure provisioning checklist for initializing the dedicated staging environment **`packzen-staging-3`**.

The staging environment is designed to be architecturally identical to production (`packzen-e7539`) while maintaining strict security, notification, financial, and database isolation.

### Completed Architectural Foundations
1. **Phase 1.1 Deployment Guard (`scripts/guard-staging-deploy.js`):** Enforces fail-closed validation of target project ID in `firebase.json` predeploy hooks. Strictly blocks production deployments (`packzen-e7539`) from staging scripts.
2. **Phase 1.1 Staging CLI Wrapper (`scripts/pz-staging.js`):** Restricts Firebase CLI operations to approved staging commands, safe secret handling, and 7-day preview channels.
3. **Phase 2 Notification Guard (`functions/staging-notification-guard.js`):** Centralized notification guard intercepting Brevo emails, Meta WhatsApp, MSG91 SMS, and n8n webhooks, defaulting to fail-closed simulation in staging.
4. **Phase 3B Frontend Environment Decoupling (`public/env-config.js`):** Dynamic runtime environment resolver, live Razorpay key rejection in non-production hostnames, and fail-closed unknown domain blocking across 76 landing pages and client scripts.

---

## 2. Firebase Project Initialization Requirements

The staging project must be created in Google Cloud Platform and registered with Firebase under the exact identifier `packzen-staging-3`.

```mermaid
flowchart TD
    subgraph GCP["Google Cloud Platform (packzen-staging-3)"]
        GCP_PROJ["Project: packzen-staging-3 (asia-south1)"]
        BLAZE["Blaze Billing Linked ($15 Budget Alert)"]
        APIS["Enabled GCP APIs (Functions, Build, Secret Manager, etc.)"]
        IAM["IAM Least-Privilege Service Accounts"]
    end

    subgraph Firebase["Firebase Services"]
        AUTH["Firebase Auth (Phone + Email/Password)"]
        FS["Cloud Firestore (Native, asia-south1)"]
        STORAGE["Firebase Storage (Standard, asia-south1)"]
        CF["Cloud Functions (Node.js 22, 1st Gen)"]
        HOSTING["Firebase Hosting (packzen-staging-3.web.app)"]
        APPCHECK["App Check (Monitoring Mode / Unenforced)"]
    end

    GCP_PROJ --> BLAZE
    GCP_PROJ --> APIS
    GCP_PROJ --> IAM
    APIS --> Firebase
```

### 2.1 Project Identity & Regional Alignment
* **GCP Project ID:** `packzen-staging-3`
* **Project Display Name:** `PackZen Staging`
* **Google Cloud Organization / Folder:** Same organization or standalone as production.
* **Primary Region:** `asia-south1` (Mumbai, India).
  * *Architectural Requirement:* Must match production `packzen-e7539` region exactly to replicate network latency, regional cold starts, and regional pricing identically.

### 2.2 Firebase Registration & Web App Configuration
* **Registration Command:** `firebase projects:addfirebase packzen-staging-3` (or Firebase Console).
* **Web App Name:** `PackZen Web (Staging)`.
* **Hosting Domains:**
  * Default Primary: `https://packzen-staging-3.web.app`
  * Default Secondary: `https://packzen-staging-3.firebaseapp.com`
  * Custom Staging Domain (Optional Future): `https://staging.packzenblr.in`
* **Client App Configuration (To register in `public/env-config.js` upon provisioning):**
  ```javascript
  // Staging configuration block in public/env-config.js
  staging: {
    env: "staging",
    projectId: "packzen-staging-3",
    functionsBaseUrl: "https://asia-south1-packzen-staging-3.cloudfunctions.net",
    authDomain: "packzen-staging-3.firebaseapp.com",
    storageBucket: "packzen-staging-3.firebasestorage.app",
    messagingSenderId: "<STAGE_MESSAGING_SENDER_ID>",
    appId: "<STAGE_APP_ID>",
    measurementId: "<STAGE_GA4_MEASUREMENT_ID_OR_NULL>",
    apiKey: "<STAGE_FIREBASE_WEB_API_KEY>",
    googleMapsKey: "<STAGE_RESTRICTED_MAPS_KEY>",
    razorpayKeyId: "rzp_test_<STAGE_RAZORPAY_TEST_KEY_ID>"
  }
  ```

### 2.3 Authentication Providers & Test Phone Numbers
* **Primary Providers:**
  1. **Phone Authentication:** Mandatory for customer booking, driver dispatch, and partner onboarding flows.
  2. **Email / Password Authentication:** Required for administrative staff dashboard access.
* **Phone Authentication Test Whitelist (Zero SMS Cost):**
  Configure static test phone numbers in Firebase Console -> Authentication -> Sign-in method -> Phone -> Phone numbers for testing:
  * `+91 99999 99999` — Test Verification Code: `123456` (Customer Test Persona)
  * `+91 98888 88888` — Test Verification Code: `123456` (Driver / Partner Persona)
  * `+91 97777 77777` — Test Verification Code: `123456` (Advisor / Operations Persona)
  * *Security Invariant:* Eliminates SMS gateway charges, prevents OTP SMS exhaustion, and prevents sending verification codes to real phone numbers during QA.
* **Admin User Provisioning:**
  Create test admin user with email `azharahmedm786@gmail.com` with `email_verified: true` to satisfy `isAdmin()` condition in [`firestore.rules`](file:///C:/Users/Azhar/.gemini/antigravity/worktrees/packzen-app/missing_open_graph_image/firestore.rules#L16-L25).

### 2.4 Cloud Firestore Configuration
* **Database Mode:** Native Mode (`(default)` database).
* **Location:** `asia-south1` (Mumbai).
* **Rules & Indexes:**
  * Rules file: [`firestore.rules`](file:///C:/Users/Azhar/.gemini/antigravity/worktrees/packzen-app/missing_open_graph_image/firestore.rules)
  * Composite Indexes file: [`firestore.indexes.json`](file:///C:/Users/Azhar/.gemini/antigravity/worktrees/packzen-app/missing_open_graph_image/firestore.indexes.json) (9 composite indexes)
* **TTL Policy:** Configured on `automation_outbox` (`expireAt` field, 7-day retention) to auto-purge processed staging outbox events.

### 2.5 Cloud Storage Bucket Configuration
* **Bucket Name:** `packzen-staging-3.firebasestorage.app` (or `packzen-staging-3.appspot.com`).
* **Location:** `asia-south1` (Mumbai).
* **Storage Class:** Standard.
* **Rules file:** [`storage.rules`](file:///C:/Users/Azhar/.gemini/antigravity/worktrees/packzen-app/missing_open_graph_image/storage.rules) (restricts partner KYC uploads <= 10MB to `/partner-docs/{uid}/{file}`).
* **CORS Policy:** Deploy staging CORS configuration:
  ```json
  [
    {
      "origin": [
        "https://packzen-staging-3.web.app",
        "https://packzen-staging-3.firebaseapp.com",
        "http://localhost:5000",
        "http://127.0.0.1:5000"
      ],
      "method": ["GET", "POST", "PUT", "HEAD"],
      "maxAgeSeconds": 3600,
      "responseHeader": ["Content-Type", "Authorization", "x-goog-resumable"]
    }
  ]
  ```

### 2.6 Cloud Functions & Runtime Requirements
* **Generation:** 1st Gen Cloud Functions (`functions.region("asia-south1")`).
* **Runtime:** Node.js 22 (`engines: { "node": "22" }` in [`functions/package.json`](file:///C:/Users/Azhar/.gemini/antigravity/worktrees/packzen-app/missing_open_graph_image/functions/package.json)).
* **Total Functions:** Exactly **53** exported functions (26 callable, 5 HTTPS onRequest, 2 Firestore trigger, 10 Pub/Sub scheduled, 9 admin query callable, 1 internal).
* **Scheduled Functions & Cloud Scheduler Dependencies (10 Jobs):**
  1. `jobOfferSweep`: `every 1 minutes`
  2. `processOutboxQueue`: `every 1 minutes`
  3. `shadowAssignmentSweep`: `every 30 minutes`
  4. `reconcileDeadLetterAlerts`: `every 30 minutes`
  5. `reconcileRazorpayPayments`: `every 60 minutes`
  6. `opsDigest`: `every 60 minutes`
  7. `intentRadarSweep`: `every 2 hours`
  8. `morningBriefing`: `0 8 * * *` (Asia/Kolkata)
  9. `leadWinback`: `0 11 * * *` (Asia/Kolkata)
  10. `weeklyReport`: `0 18 * * 5` (Asia/Kolkata)

### 2.7 App Check Setup (Monitoring Mode)
* **Provider:** reCAPTCHA Enterprise or reCAPTCHA v3.
* **Enforcement Mode:** **MONITORING MODE ONLY (Unenforced)**.
  > [!IMPORTANT]
  > App Check must remain unenforced in staging initially. Enabling enforcement prematurely blocks CI/CD pipelines, automated smoke tests, and developer localhost testing.
* **Debug Tokens:** Register staging debug tokens in Firebase Console for automated test runners and local development.

### 2.8 Required Google Cloud APIs
The following 9 APIs must be enabled on `packzen-staging-3`:
1. `cloudfunctions.googleapis.com` (Cloud Functions)
2. `cloudbuild.googleapis.com` (Cloud Build — container builds for functions)
3. `artifactregistry.googleapis.com` (Artifact Registry — storing function images)
4. `run.googleapis.com` (Cloud Run Admin API — required by modern build pipeline)
5. `logging.googleapis.com` (Cloud Logging)
6. `secretmanager.googleapis.com` (Secret Manager — runtime secrets injection)
7. `cloudscheduler.googleapis.com` (Cloud Scheduler — cron jobs)
8. `pubsub.googleapis.com` (Cloud Pub/Sub — event triggers)
9. `storage.googleapis.com` (Google Cloud Storage)

### 2.9 Required IAM Roles & Service Accounts
* **Default App Engine / Compute Service Account:**
  `<project-number>-compute@developer.gserviceaccount.com` or `packzen-staging-3@appspot.gserviceaccount.com`
  * Role: `roles/secretmanager.secretAccessor` (MANDATORY: allows Cloud Functions to read runtime secrets).
* **Cloud Build Service Account:**
  `<project-number>@cloudbuild.gserviceaccount.com`
  * Roles: `roles/cloudbuild.builds.builder`, `roles/artifactregistry.writer`.
* **Firebase Service Management:**
  Cloud Functions Service Agent (`service-<project-number>@gcf-admin-robot.iam.gserviceaccount.com`) assigned `roles/cloudfunctions.serviceAgent`.

---

## 3. Secret Provisioning Matrix (16 Secrets)

PackZen defines exactly **16 secrets** via `defineSecret` in `firebase-functions/params`. All 16 are bound to Cloud Functions and must exist in Secret Manager for `packzen-staging-3` before function deployment can succeed.

```
Total Secrets: 16
  ├── Payment & Security (4): RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET, RAZORPAY_WEBHOOK_SECRET, COMPLETION_OTP_PEPPER
  ├── Mapping & Geocoding (1): GOOGLE_MAPS_KEY
  ├── Email Channel (3):      BREVO_API_KEY, BREVO_SENDER_EMAIL, BREVO_SENDER_NAME
  ├── WhatsApp Channel (5):   WHATSAPP_ACCESS_TOKEN, WHATSAPP_PHONE_NUMBER_ID, WHATSAPP_BUSINESS_ACCOUNT_ID,
  │                           WHATSAPP_WEBHOOK_VERIFY_TOKEN, WHATSAPP_APP_SECRET
  ├── Automation Webhook (2): N8N_WEBHOOK_URL, N8N_WEBHOOK_SECRET
  └── SMS Channel (1):        MSG91_AUTHKEY
```

> [!CAUTION]
> **Zero Live Production Secrets in Staging:**
> Live credentials from `packzen-e7539` must NEVER be entered into `packzen-staging-3`. All staging secrets must use test-mode keys, dedicated non-production tokens, or synthetic placeholders.

### Reconciled Secret Inventory Table

| # | Secret Name | Consuming Functions | Purpose & Functionality | Staging Credential Type | Mandatory / Optional | Safe Provisioning Method | Can Omit at Initial Deploy? |
|:---:|:---|:---|:---|:---|:---:|:---|:---:|
| **1** | `RAZORPAY_KEY_ID` | `createRazorpayOrder`, `verifyRazorpayPayment`, `reconcileRazorpayPayments`, `adminRefundPayment`, `createBalanceOrder`, `verifyBalancePayment` | Razorpay public key for order creation and client SDK initialization. | Razorpay Test Key (`rzp_test_...`) | Mandatory for checkout QA | Interactive stdin via `scripts/pz-staging.js` | No (use test dummy `rzp_test_placeholder` if test key deferred) |
| **2** | `RAZORPAY_KEY_SECRET` | Same as above | Razorpay secret for HMAC-SHA256 signature verification and refund API. | Razorpay Test Secret | Mandatory for payment QA | Interactive stdin via `scripts/pz-staging.js` | No (use dummy string if deferred) |
| **3** | `RAZORPAY_WEBHOOK_SECRET` | `razorpayWebhook` | Validates incoming `X-Razorpay-Signature` on webhook events. | Test Webhook Secret configured in Razorpay Test Mode | Optional initially | Interactive stdin via `scripts/pz-staging.js` | No (use dummy string if deferred) |
| **4** | `COMPLETION_OTP_PEPPER` | `getCompletionOtp`, `sendCompletionOtp`, `verifyCompletionOtp`, `adminCompleteBooking` | Cryptographic pepper for HMAC-SHA256 hashing of move completion OTPs. | Dedicated 32-byte hex string (Generated locally) | Mandatory (Internal) | `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` piped via CLI | No (provision immediately) |
| **5** | `GOOGLE_MAPS_KEY` | `createBooking`, `advisorCreateBooking`, `createRazorpayOrder`, `leadFinder`, `createSentQuote` | Distance Matrix and Places API key for distance & moving pricing. | Dedicated GCP API key restricted to Distance Matrix/Places | Optional (heuristics fallback) | Interactive stdin via `scripts/pz-staging.js` | No (use dummy string if deferred) |
| **6** | `BREVO_API_KEY` | `verifyRazorpayPayment`, `razorpayWebhook`, `reconcileRazorpayPayments`, `sendCompletionOtp`, `adminCompleteBooking`, `declineJobOffer`, `jobOfferSweep`, `opsDigest`, `leadWinback`, `morningBriefing`, `weeklyReport`, `processOutboxQueue` | Brevo v3 API key for transactional email dispatch. | Staging Brevo key OR simulated via Phase 2 guard | Optional (simulated by default) | Interactive stdin via `scripts/pz-staging.js` | No (use dummy `staging-simulated-brevo-key`) |
| **7** | `BREVO_SENDER_EMAIL` | Same as above (`BREVO_SECRETS`) | From email address for transactional notifications. | Staging sender address: `staging-no-reply@packzenblr.in` | Mandatory (Configuration) | Interactive stdin via `scripts/pz-staging.js` | No (provision immediately) |
| **8** | `BREVO_SENDER_NAME` | Same as above (`BREVO_SECRETS`) | From name for transactional notifications. | Staging sender name: `PackZen Staging QA` | Mandatory (Configuration) | Interactive stdin via `scripts/pz-staging.js` | No (provision immediately) |
| **9** | `WHATSAPP_ACCESS_TOKEN` | `processOutboxQueue`, `whatsappWebhook` | Meta Graph API bearer token for WhatsApp Cloud API. | Meta test token OR simulated via Phase 2 guard | Optional (simulated by default) | Interactive stdin via `scripts/pz-staging.js` | No (use dummy `staging-simulated-token`) |
| **10** | `WHATSAPP_PHONE_NUMBER_ID` | `processOutboxQueue`, `whatsappWebhook` | Meta WhatsApp business phone number ID. | Meta test phone ID or dummy `100000000000000` | Optional (simulated by default) | Interactive stdin via `scripts/pz-staging.js` | No (use dummy ID) |
| **11** | `WHATSAPP_BUSINESS_ACCOUNT_ID` | `processOutboxQueue`, `whatsappWebhook` | Meta WhatsApp Business Account (WABA) ID. | Meta test WABA ID or dummy `200000000000000` | Optional (simulated by default) | Interactive stdin via `scripts/pz-staging.js` | No (use dummy ID) |
| **12** | `WHATSAPP_WEBHOOK_VERIFY_TOKEN` | `processOutboxQueue`, `whatsappWebhook` | Handshake token for Meta webhook subscription challenge. | Random 32-char hex string (Generated locally) | Optional (simulated by default) | Interactive stdin via `scripts/pz-staging.js` | No (provision immediately) |
| **13** | `WHATSAPP_APP_SECRET` | `processOutboxQueue`, `whatsappWebhook` | Meta App Secret for validating incoming webhook signatures. | Meta test app secret or dummy string | Optional (simulated by default) | Interactive stdin via `scripts/pz-staging.js` | No (use dummy string) |
| **14** | `N8N_WEBHOOK_URL` | `processOutboxQueue` | Webhook URL for external workflow automation in n8n. | Staging n8n URL or dummy `https://n8n-staging.internal/webhook` | Optional (simulated by default) | Interactive stdin via `scripts/pz-staging.js` | No (use dummy URL) |
| **15** | `N8N_WEBHOOK_SECRET` | `processOutboxQueue` | Shared HMAC secret for signing outgoing webhook payloads to n8n. | Random 32-char hex string (Generated locally) | Optional (simulated by default) | Interactive stdin via `scripts/pz-staging.js` | No (provision immediately) |
| **16** | `MSG91_AUTHKEY` | `sendSMS` | MSG91 transactional SMS API key. | MSG91 staging auth key OR simulated via Phase 2 guard | Optional (simulated by default) | Interactive stdin via `scripts/pz-staging.js` | No (use dummy `staging-simulated-msg91`) |

### Critical Secret Deployment Finding
> [!NOTE]
> **Cloud Functions Secret Manager Dependency:**
> Google Cloud Functions fails deployment if any secret declared in `runWith({ secrets: [...] })` does not exist in Secret Manager.
> Therefore, while 12 of the 16 credentials can safely use synthetic placeholders (because Phase 2 Notification Guard intercepts all dispatches), **all 16 secret names must be created in `packzen-staging-3` Secret Manager prior to executing `firebase deploy --only functions`**.

---

## 4. Third-Party Integration Isolation & Test Setup

```mermaid
flowchart LR
    subgraph Staging["packzen-staging-3 Runtime"]
        APP["Web Client / Functions"]
        GUARD["Phase 2 Staging Notification Guard"]
    end

    subgraph Razorpay["Razorpay Test Gateway"]
        RZP_TEST["Razorpay Test Mode (rzp_test_*)"]
    end

    subgraph GoogleMaps["Google Maps Platform"]
        MAPS["Maps API (Restricted Staging Key)"]
    end

    subgraph External["External Real Providers (BLOCKED BY GUARD)"]
        BREVO["Brevo Email API"]
        WA["Meta WhatsApp API"]
        MSG91["MSG91 SMS API"]
        N8N["n8n Webhook API"]
    end

    APP --> RZP_TEST
    APP --> MAPS
    APP --> GUARD
    GUARD -- "Intercepted (0 Egress)" -.X BREVO
    GUARD -- "Intercepted (0 Egress)" -.X WA
    GUARD -- "Intercepted (0 Egress)" -.X MSG91
    GUARD -- "Intercepted (0 Egress)" -.X N8N
```

### 4.1 Razorpay Test Mode
* **Mode:** Strict Test Mode.
* **Credentials:** Obtained from Razorpay Dashboard under **Test Mode** (Key ID: `rzp_test_...`).
* **Client Guard:** [`public/env-config.js`](file:///C:/Users/Azhar/.gemini/antigravity/worktrees/packzen-app/missing_open_graph_image/public/env-config.js) rejects `rzp_live_*` keys on `packzen-staging-3.web.app` with a fatal security error, preventing live charges.
* **Payment Simulation:**
  * Test Cards: Uses standard Razorpay mock card `4012 0000 0000 0002` (CVV: `123`, Expiry: `12/28`, OTP: `123456`).
  * Simulates order creation, payment capture, HMAC verification, ledger recording, and balance collection with zero real INR charges.

### 4.2 Google Maps Platform
* **API Key:** Dedicated staging API key created under Google Cloud Maps Platform.
* **Restrictions:**
  * Client Key (Web SDK): HTTP referrer restricted to `https://packzen-staging-3.web.app/*`, `https://packzen-staging-3.firebaseapp.com/*`, `http://localhost:*`.
  * Server Key (`GOOGLE_MAPS_KEY` in Cloud Functions): API restricted to Distance Matrix API and Places API.
* **Cost Controls:** Standard Google Cloud $200 monthly free credit covers > 28,000 Distance Matrix calls, rendering staging map costs $0.00.

### 4.3 Brevo (Transactional Email)
* **Status:** **Initially Simulated via Phase 2 Notification Guard**.
* **Egress Invariant:** Cloud Functions running in `packzen-staging-3` default `STAGING_NOTIFICATION_KILL_SWITCH = true`.
* **Behavior:** Every email dispatch to Brevo is intercepted before HTTP dispatch, returning `{ messageId: "sim_brevo_<timestamp>_<rand>" }` and recording status `simulated_sent`.
* **Real Test Delivery (If needed later):** Requires setting `STAGING_NOTIFICATION_KILL_SWITCH = false` AND recipient email matching `@packzenblr.in` domain.

### 4.4 Meta WhatsApp Cloud API
* **Status:** **Initially Simulated via Phase 2 Notification Guard**.
* **Behavior:** Intercepted by notification guard, returning `{ messages: [{ id: "sim_wamid_<timestamp>_<rand>" }] }`. Zero outbound calls to `graph.facebook.com`.

### 4.5 MSG91 (SMS Gateway)
* **Status:** **Initially Simulated via Phase 2 Notification Guard**.
* **Behavior:** Intercepted by notification guard, returning `{ message: "sim_msg91_<timestamp>_<rand>" }`. Zero outbound calls to `api.msg91.com`.

### 4.6 n8n Automation Engine
* **Status:** **Initially Simulated via Phase 2 Notification Guard**.
* **Behavior:** Intercepted by notification guard, returning `{ executionId: "sim_n8n_<timestamp>_<rand>" }`. Zero external webhook calls.

---

## 5. Database & Test Data Isolation

### 5.1 Zero Production Data Import Policy
> [!CAUTION]
> **Data Air-Gap Mandate:**
> Under NO circumstances may production Firestore collections (`packzen-e7539`) or user data be exported, imported, or replicated to `packzen-staging-3`. Staging must operate exclusively on synthetic, test-generated data.

### 5.2 Synthetic Persona Data Architecture
All test data generated in staging must follow strict naming and numbering conventions to prevent confusion with real operations:
* **Customer Personas:** `Test Customer Alpha` (+91 99999 99999), `Test Customer Beta` (+91 99999 99998).
* **Driver Personas:** `Test Driver Ramesh` (+91 98888 88888, DL: `KA0120220001234`).
* **Locations:** Standard Bangalore test routes (e.g., `100ft Road, Indiranagar, Bengaluru, Karnataka 560038` to `ITPL Main Road, Whitefield, Bengaluru, Karnataka 560066`).
* **Booking Prices:** Test pricing amounts (₹1, ₹249, ₹2,800).
* **Quotes & Projects:** Prefixed with `STAGE-TEST-*`.

### 5.3 Automated Cleanup & Retention Strategy
1. **Firestore TTL Policy:** Enabled on `automation_outbox` (`expireAt` timestamp set to `createdAt + 7 days`).
2. **Weekly Staging Cleanup Script (`scripts/clean-staging-data.js`):** Scheduled cleanup targeting:
   * `smsQueue` & `whatsappQueue` documents older than 3 days.
   * `automation_outbox` completed/simulated events older than 7 days.
   * Synthetic test bookings marked `cancelled` or `completed` older than 14 days.

---

## 6. Security Validation Sequence

Before and during staging provisioning, the following architectural controls guarantee system integrity:

```mermaid
sequenceDiagram
    autonumber
    participant Dev as Engineer / CI
    participant Wrap as scripts/pz-staging.js
    participant Guard as scripts/guard-staging-deploy.js
    participant CLI as Firebase CLI
    participant Stage as packzen-staging-3
    participant Prod as packzen-e7539 (PROTECTED)

    Dev->>Wrap: pz-staging deploy --only hosting
    Wrap->>Guard: validateDeploymentTarget()
    alt Target is packzen-e7539
        Guard-->>Wrap: REJECT (FORBIDDEN_PRODUCTION)
        Wrap-->>Dev: Execution Aborted
    else Target is packzen-staging-3
        Guard-->>Wrap: PASS (Isolated Staging)
        Wrap->>CLI: firebase deploy --project packzen-staging-3
        CLI->>Stage: Deploy Hosting Assets
        Note over Prod: Untouched & Intact
    end
```

1. **Pre-Deployment Guard Validation:**
   * Predeploy hooks in `firebase.json` execute `node scripts/guard-staging-deploy.js`.
   * Strictly verifies that target project is `packzen-staging-3`. If any flag or environment variable indicates `packzen-e7539`, deployment immediately exits with status 1.
2. **Frontend Environment Resolver Validation:**
   * [`public/env-config.js`](file:///C:/Users/Azhar/.gemini/antigravity/worktrees/packzen-app/missing_open_graph_image/public/env-config.js) detects `packzen-staging-3.web.app` and binds endpoints to `asia-south1-packzen-staging-3.cloudfunctions.net`.
   * Unknown domains fail closed; production endpoints are never resolved from staging.
3. **Notification Guard Validation:**
   * Cloud Functions verify runtime project ID via `process.env.GCLOUD_PROJECT`.
   * For `packzen-staging-3`, all external messaging adapters simulate sends.
4. **Firebase Auth Separation:**
   * Completely isolated user database. Production auth tokens are invalid in staging.
5. **App Check Verification:**
   * Monitoring mode logs invalid requests in Cloud Logging without dropping customer traffic.

---

## 7. Monthly Cost & Billing Plan

### 7.1 Detailed Service Cost Breakdown (GCP Blaze Plan)

| Service | Free Tier Allocation | Staging Expected Usage | Low Est. (Idle QA) | Expected Est. (Active QA) | High Est. (Heavy Stress QA) | Cost Basis & Notes |
|:---|:---|:---|:---:|:---:|:---:|:---|
| **Secret Manager** | 6 secret versions/month | 16 secrets (1 active version each) | **$0.96** | **$0.96** | **$1.50** | $0.06 / secret / month + $0.03 / 10k access operations. |
| **Cloud Functions** | 2M invocations, 400k GB-sec, 200k GHz-sec | ~150k invocations/mo (including scheduled crons) | **$0.00** | **$0.50** | **$2.50** | 10 scheduled functions generate ~95k invocations/mo, well inside 2M free tier. |
| **Cloud Scheduler** | 3 jobs free per billing account | 10 scheduled jobs (7 billable) | **$0.70** | **$0.70** | **$0.70** | 7 billable jobs @ $0.10/job/month = $0.70. |
| **Artifact Registry / Cloud Build** | 120 build-mins/day free | 15-30 builds/mo; ~1.5 GB container storage | **$0.10** | **$0.30** | **$1.50** | $0.10 / GB / month storage; build minutes within free tier. |
| **Cloud Firestore** | 50k reads, 20k writes, 20k deletes/day; 1 GB storage | ~5k reads/day, ~1k writes/day; < 200 MB storage | **$0.00** | **$0.00** | **$1.00** | Staging volume is < 10% of daily free tier. |
| **Firebase Storage** | 5 GB storage, 1 GB/day download | < 500 MB partner KYC test uploads | **$0.00** | **$0.00** | **$0.50** | Well within 5 GB free tier. |
| **Firebase Hosting** | 10 GB storage, 360 MB/day transfer | ~1-2 GB transfer (staging traffic) | **$0.00** | **$0.20** | **$0.80** | Preview channels auto-expire in 7 days; low bandwidth. |
| **Network Egress** | 10 GB free egress/month | ~2-3 GB egress/month | **$0.12** | **$0.24** | **$1.40** | Standard internet egress ($0.12 / GB beyond free tier). |
| **Total Monthly Cost (USD)** | — | — | **$1.88** | **$2.90** | **$9.90** | **All estimates comfortably within $15.00 budget.** |
| **Total Monthly Cost (INR)** | — | — | **₹160** | **₹245** | **₹835** | Calculated at ₹84.50 / USD. |

### 7.2 Budget Alert Configuration
To ensure zero unexpected billing overruns, configure Google Cloud Billing Budget Alerts on `packzen-staging-3`:
* **Target Budget Amount:** **$15.00 / month** (~₹1,260 INR).
* **Alert Threshold 1 (50% — $7.50 / ₹630):** Early notification email to administrator (`azharahmedm786@gmail.com`).
* **Alert Threshold 2 (80% — $12.00 / ₹1,008):** Warning alert indicating heightened QA or runaway function execution.
* **Alert Threshold 3 (100% — $15.00 / ₹1,260):** Critical alert triggering manual review and pause of heavy test scripts.
* *Policy Decision:* Automated programmatic billing shutdown is intentionally **NOT** configured initially to avoid complex billing API permissions or race conditions that could impact the billing account.

---

## 8. Staging Provisioning Sequence (8 Approval Gates)

The provisioning sequence is partitioned into **8 sequential gates**. Each gate requires explicit verification before proceeding to the next.

```mermaid
flowchart TD
    G1["Gate 1: Project Creation (packzen-staging-3)"] --> G2["Gate 2: Billing Account Linkage (Blaze)"]
    G2 --> G3["Gate 3: Enable Google Cloud APIs (9 APIs)"]
    G3 --> G4["Gate 4: Initialize Firebase Services (Auth, FS, Storage)"]
    G4 --> G5["Gate 5: Provision Secrets (16 Secrets in Secret Manager)"]
    G5 --> G6["Gate 6: App Check Setup (Monitoring Mode)"]
    G6 --> G7["Gate 7: Staging Deployment via pz-staging.js"]
    G7 --> G8["Gate 8: Post-Deployment Smoke Verification"]
```

### Gate 1: GCP & Firebase Project Creation
* **Prerequisites:** Google Cloud Account with project creation permissions.
* **Action:** Create project `packzen-staging-3` and add Firebase services.
* **CLI Command:**
  ```bash
  gcloud projects create packzen-staging-3 --name="PackZen Staging"
  firebase projects:addfirebase packzen-staging-3
  ```
* **Cost:** $0.00.
* **Risk:** Very Low.
* **Reversibility:** 100% (Project can be deleted anytime).
* **Approval Required:** User authorization to create project.

### Gate 2: Billing Account Linkage (Blaze Plan)
* **Prerequisites:** Valid Google Cloud Billing Account.
* **Action:** Link billing account to `packzen-staging-3` and configure $15 budget alert.
* **CLI Command:**
  ```bash
  gcloud billing projects link packzen-staging-3 --billing-account=<BILLING_ACCOUNT_ID>
  ```
* **Cost:** $0.00 upfront (usage-based billing).
* **Risk:** Low (bounded by $15 budget alert).
* **Reversibility:** 100% (Billing can be unlinked).
* **Approval Required:** User authorization to link billing.

### Gate 3: Google Cloud API Activation
* **Prerequisites:** Project created and billing linked.
* **Action:** Enable the 9 required Google Cloud APIs.
* **CLI Command:**
  ```bash
  gcloud services enable --project packzen-staging-3 \
    cloudfunctions.googleapis.com \
    cloudbuild.googleapis.com \
    artifactregistry.googleapis.com \
    run.googleapis.com \
    logging.googleapis.com \
    secretmanager.googleapis.com \
    cloudscheduler.googleapis.com \
    pubsub.googleapis.com \
    storage.googleapis.com
  ```
* **Cost:** $0.00.
* **Risk:** Very Low.
* **Reversibility:** 100% (APIs can be disabled).
* **Approval Required:** User authorization to enable APIs.

### Gate 4: Firebase Services Initialization
* **Prerequisites:** APIs enabled.
* **Action:**
  1. Initialize Firestore in Native mode (`asia-south1`).
  2. Initialize Storage bucket (`asia-south1`).
  3. Enable Phone and Email/Password Authentication.
  4. Configure Phone test numbers (`+91 99999 99999` -> `123456`).
  5. Create verified admin user `azharahmedm786@gmail.com`.
* **Cost:** $0.00.
* **Risk:** Very Low.
* **Reversibility:** 100% (Services can be reset).
* **Approval Required:** User authorization.

### Gate 5: Secret Provisioning (16 Secrets)
* **Prerequisites:** Secret Manager API enabled, IAM Secret Accessor role granted to compute service account.
* **Action:** Provision all 16 staging secrets using [`scripts/pz-staging.js`](file:///C:/Users/Azhar/.gemini/antigravity/worktrees/packzen-app/missing_open_graph_image/scripts/pz-staging.js).
* **CLI Execution Pattern (Zero CLI history logging):**
  ```bash
  # Internal secrets generated locally
  node -e "process.stdout.write(require('crypto').randomBytes(32).toString('hex'))" | node scripts/pz-staging.js functions:secrets:set COMPLETION_OTP_PEPPER
  node -e "process.stdout.write(require('crypto').randomBytes(16).toString('hex'))" | node scripts/pz-staging.js functions:secrets:set WHATSAPP_WEBHOOK_VERIFY_TOKEN
  node -e "process.stdout.write(require('crypto').randomBytes(32).toString('hex'))" | node scripts/pz-staging.js functions:secrets:set N8N_WEBHOOK_SECRET

  # Configuration secrets
  echo -n "staging-no-reply@packzenblr.in" | node scripts/pz-staging.js functions:secrets:set BREVO_SENDER_EMAIL
  echo -n "PackZen Staging QA" | node scripts/pz-staging.js functions:secrets:set BREVO_SENDER_NAME

  # Simulated channel placeholders (Intercepted by Phase 2 Guard)
  echo -n "staging-simulated-brevo-key" | node scripts/pz-staging.js functions:secrets:set BREVO_API_KEY
  echo -n "staging-simulated-wa-token" | node scripts/pz-staging.js functions:secrets:set WHATSAPP_ACCESS_TOKEN
  echo -n "100000000000000" | node scripts/pz-staging.js functions:secrets:set WHATSAPP_PHONE_NUMBER_ID
  echo -n "200000000000000" | node scripts/pz-staging.js functions:secrets:set WHATSAPP_BUSINESS_ACCOUNT_ID
  echo -n "staging-simulated-wa-secret" | node scripts/pz-staging.js functions:secrets:set WHATSAPP_APP_SECRET
  echo -n "https://n8n-staging.internal/webhook" | node scripts/pz-staging.js functions:secrets:set N8N_WEBHOOK_URL
  echo -n "staging-simulated-msg91-key" | node scripts/pz-staging.js functions:secrets:set MSG91_AUTHKEY

  # Test payment & maps credentials (User supplied test mode keys)
  node scripts/pz-staging.js functions:secrets:set RAZORPAY_KEY_ID
  node scripts/pz-staging.js functions:secrets:set RAZORPAY_KEY_SECRET
  node scripts/pz-staging.js functions:secrets:set RAZORPAY_WEBHOOK_SECRET
  node scripts/pz-staging.js functions:secrets:set GOOGLE_MAPS_KEY
  ```
* **Cost:** ~$0.96 / month ($0.06 / secret).
* **Risk:** Very Low (isolated staging secrets).
* **Reversibility:** 100% (Secrets can be destroyed via `scripts/pz-staging.js`).
* **Approval Required:** User authorization to provision secrets.

### Gate 6: App Check Setup (Monitoring Mode)
* **Prerequisites:** Firebase Web App registered.
* **Action:** Register staging app in App Check in **Monitoring Mode**; register debug tokens for test runners.
* **Cost:** $0.00.
* **Risk:** Zero (Monitoring mode does not reject traffic).
* **Reversibility:** 100%.
* **Approval Required:** User authorization.

### Gate 7: Staging Deployment via Guarded Toolchain
* **Prerequisites:** Gates 1–6 complete.
* **Action:** Deploy Firestore rules & indexes, Storage rules, Cloud Functions, and Hosting to `packzen-staging-3`.
* **Execution Command:**
  ```bash
  # Deploy Firestore rules and indexes
  node scripts/pz-staging.js deploy --only firestore

  # Deploy Storage rules
  node scripts/pz-staging.js deploy --only storage

  # Deploy Cloud Functions
  node scripts/pz-staging.js deploy --only functions

  # Deploy Hosting
  node scripts/pz-staging.js deploy --only hosting
  ```
* **Cost:** Minimal build minutes (within free tier).
* **Risk:** Low (Predeploy guard verifies `packzen-staging-3` and strictly blocks `packzen-e7539`).
* **Reversibility:** 100% (Can roll back or redeploy).
* **Approval Required:** User authorization to execute deployment.

### Gate 8: Post-Deployment Smoke Verification
* **Prerequisites:** Staging deployment succeeded.
* **Action:**
  1. Verify Hosting URL `https://packzen-staging-3.web.app` loads cleanly.
  2. Inspect `/env-config.js` response in browser: verify `env === "staging"` and `projectId === "packzen-staging-3"`.
  3. Verify Cloud Functions health endpoint or callable function.
  4. Perform test booking with Razorpay test card.
  5. Inspect Cloud Logging: verify notification guard records `simulated_sent` with 0 external network egress.
* **Cost:** Minimal ($0.00).
* **Risk:** Zero (Verification only).
* **Reversibility:** N/A.
* **Approval Required:** User authorization to begin verification.

---

## 9. Comprehensive Provisioning Checklist & Gate Status Table

| Step # | Action Item | Required Information / Input | Estimated Monthly Cost | Inherent Risk | Approval Gate | Current Status |
|:---:|:---|:---|:---:|:---:|:---:|:---:|
| **1.1** | Verify Local Git State & Safe Starting HEAD | Branch `firebase-hosting-migration`, HEAD `25e83c17d090998e3cf8c45ff0647c9be174c717` | $0.00 | None | Architect Review | **COMPLETED** |
| **1.2** | Verify Staging Deployment Guard Predeploy Hooks | Predeploy checks in `firebase.json` | $0.00 | None | Architect Review | **COMPLETED** |
| **1.3** | Verify Staging CLI Wrapper Boundaries | `scripts/pz-staging.js` security constraints | $0.00 | None | Architect Review | **COMPLETED** |
| **1.4** | Verify Notification Guard Interception Invariants | `functions/staging-notification-guard.js` | $0.00 | None | Architect Review | **COMPLETED** |
| **1.5** | Verify Frontend Environment Resolver & Key Gate | `public/env-config.js` and 76 HTML landing pages | $0.00 | None | Architect Review | **COMPLETED** |
| **2.1** | Create Google Cloud Project `packzen-staging-3` | Project ID `packzen-staging-3`, Region `asia-south1` | $0.00 | Very Low | **GATE 1 APPROVAL** | PENDING USER AUTH |
| **2.2** | Add Firebase to `packzen-staging-3` | Project ID `packzen-staging-3` | $0.00 | Very Low | **GATE 1 APPROVAL** | PENDING USER AUTH |
| **2.3** | Register Web App & Retrieve Staging Config | App Name `PackZen Web (Staging)` | $0.00 | Very Low | **GATE 1 APPROVAL** | PENDING USER AUTH |
| **3.1** | Link Google Cloud Billing Account (Blaze Plan) | Billing Account ID | $0.00 upfront | Low | **GATE 2 APPROVAL** | PENDING USER AUTH |
| **3.2** | Configure $15 Budget Alerts (50%, 80%, 100%) | Notification email `azharahmedm786@gmail.com` | $0.00 | Very Low | **GATE 2 APPROVAL** | PENDING USER AUTH |
| **4.1** | Enable 9 Required Google Cloud APIs | Cloud Functions, Build, Artifact Registry, Secrets, etc. | $0.00 | Very Low | **GATE 3 APPROVAL** | PENDING USER AUTH |
| **5.1** | Create Firestore Database in Native Mode | Region `asia-south1`, Database `(default)` | $0.00 | Very Low | **GATE 4 APPROVAL** | PENDING USER AUTH |
| **5.2** | Initialize Firebase Storage Bucket | Region `asia-south1`, Standard storage | $0.00 | Very Low | **GATE 4 APPROVAL** | PENDING USER AUTH |
| **5.3** | Enable Phone & Email/Password Auth | Sign-in providers configuration | $0.00 | Very Low | **GATE 4 APPROVAL** | PENDING USER AUTH |
| **5.4** | Configure Phone Auth Test Numbers & Static OTPs | `+91 99999 99999`, OTP `123456` | $0.00 | Very Low | **GATE 4 APPROVAL** | PENDING USER AUTH |
| **5.5** | Create Verified Test Admin User | `azharahmedm786@gmail.com` | $0.00 | Very Low | **GATE 4 APPROVAL** | PENDING USER AUTH |
| **6.1** | Grant Secret Manager Secret Accessor IAM Role | Service Account: `packzen-staging-3@appspot.gserviceaccount.com` | $0.00 | Low | **GATE 5 APPROVAL** | PENDING USER AUTH |
| **6.2** | Provision 16 Staging Secrets in Secret Manager | 4 Payment, 1 Maps, 3 Brevo, 5 WhatsApp, 2 n8n, 1 SMS | ~$0.96 / mo | Low | **GATE 5 APPROVAL** | PENDING USER AUTH |
| **7.1** | Register Staging Web App in App Check | Monitoring Mode (Unenforced) | $0.00 | Very Low | **GATE 6 APPROVAL** | PENDING USER AUTH |
| **7.2** | Generate & Register App Check Debug Tokens | For local test harnesses and QA devices | $0.00 | Very Low | **GATE 6 APPROVAL** | PENDING USER AUTH |
| **8.1** | Deploy Firestore Rules & Composite Indexes | `node scripts/pz-staging.js deploy --only firestore` | $0.00 | Low | **GATE 7 APPROVAL** | PENDING USER AUTH |
| **8.2** | Deploy Storage Security Rules & CORS Policy | `node scripts/pz-staging.js deploy --only storage` | $0.00 | Low | **GATE 7 APPROVAL** | PENDING USER AUTH |
| **8.3** | Deploy Cloud Functions (53 functions, 10 crons) | `node scripts/pz-staging.js deploy --only functions` | Minimal | Low | **GATE 7 APPROVAL** | PENDING USER AUTH |
| **8.4** | Deploy Firebase Hosting Assets | `node scripts/pz-staging.js deploy --only hosting` | Minimal | Low | **GATE 7 APPROVAL** | PENDING USER AUTH |
| **9.1** | Verify Staging Hosting URL & Dynamic Resolvers | Browser check: `https://packzen-staging-3.web.app` | $0.00 | Zero | **GATE 8 APPROVAL** | PENDING USER AUTH |
| **9.2** | Execute End-to-End Test Booking with Test Card | Razorpay Test Mode (`4012 0000 0000 0002`) | $0.00 | Zero | **GATE 8 APPROVAL** | PENDING USER AUTH |
| **9.3** | Verify Notification Interception Logs | Confirm `simulated_sent` in Cloud Logging | $0.00 | Zero | **GATE 8 APPROVAL** | PENDING USER AUTH |

---

## 10. Verification of Strict Boundaries & Next Steps

### Boundaries Respected:
- **STRICT READ-ONLY:** Zero external GCP or Firebase mutations executed.
- **NO REMOTE OPERATIONS:** Zero Git pushes, zero Firebase deployments, zero project creations.
- **ROLLBACK ASSETS PRESERVED:**
  - [`firebase.rollback.json`](file:///C:/Users/Azhar/.gemini/antigravity/worktrees/packzen-app/missing_open_graph_image/firebase.rollback.json) (Intact & untracked)
  - [`firestore.rules.prod_backup`](file:///C:/Users/Azhar/.gemini/antigravity/worktrees/packzen-app/missing_open_graph_image/firestore.rules.prod_backup) (Intact & untracked)
  - [`functions_prod_backup/`](file:///C:/Users/Azhar/.gemini/antigravity/worktrees/packzen-app/missing_open_graph_image/functions_prod_backup/) (Intact & untracked)
- **PRODUCTION IMMUTABILITY:** Production Firebase project `packzen-e7539` remains completely untouched.

### Action Awaiting User Decision:
The staging provisioning checklist [`PACKZEN_3_0_PHASE3C1_PROVISIONING_CHECKLIST.md`](file:///C:/Users/Azhar/.gemini/antigravity/worktrees/packzen-app/missing_open_graph_image/PACKZEN_3_0_PHASE3C1_PROVISIONING_CHECKLIST.md) is complete and verified. Ready for the user to review Gate 1 authorization.
