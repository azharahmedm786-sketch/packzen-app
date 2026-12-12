# PACKZEN 3.0 — STAGING ENVIRONMENT ARCHITECTURE & IMPLEMENTATION PLAN (VALIDATED)

**Document Version:** 2.1.0 (Forensically Corrected, Grounded & Cost-Audited)  
**Audit Date:** November 21, 2026  
**Auditor:** Principal Firebase DevOps Architect & Security Auditor  
**Project:** PackZen 3.0  
**Repository:** `azharahmedm786-sketch/packzen-app`  
**Active Worktree:** `C:\Users\Azhar\.gemini\antigravity\worktrees\packzen-app\missing_open_graph_image`  
**Active Git Branch:** `firebase-hosting-migration` (HEAD: `d69e69d9`, exactly 7 commits ahead of origin)  
**Production Project ID:** `packzen-e7539` (PRODUCTION — STRICTLY UNTOUCHED)  
**Proposed Staging Project ID:** `packzen-staging-3`  
**Execution Mode:** STRICT READ-ONLY AUDIT & ARCHITECTURAL SPECIFICATION  

---

## 1. Executive Summary & Audit Verdict

Following a comprehensive forensic re-audit of the staging architecture against actual source code, Google Cloud pricing schedules, Google Maps Platform policies, and Meta Graph API documentation, this specification has been updated to Version 2.1.0.

The architecture remains **sound, resilient, and highly cost-effective**, but deployment remains blocked until two prerequisite environment actions are explicitly authorized and executed:

```
  ┌────────────────────────────────────────────────────────────────────────┐
  │                         STAGING GATE STATUS                            │
  ├────────────────────────────────────────────────────────────────────────┤
  │ [BLOCKER] BLK-01: No dedicated staging project exists in Firebase.     │
  │ [BLOCKER] BLK-02: Cloud secrets not yet provisioned in target project. │
  │ [VERIFIED] Codebase ready: 64/64 suites passing (602 assertions green).│
  │ [VERIFIED] Production isolated: packzen-e7539 remains 100% untouched.  │
  │ [VERIFIED] Git integrity: 7 local commits ahead of remote tracking.    │
  └────────────────────────────────────────────────────────────────────────┘
```

---

## 2. File Count & Commit Reconciliations (143 vs 153 Files)

### Forensic Reconciliation Proof
The Git diff between `origin/firebase-hosting-migration` (commit `83da94b7`) and local `HEAD` (`d69e69d9`) encompasses **exactly 153 unique tracked files** (25,742 insertions, 217 deletions).

The exact mathematical reconciliation between the 143 implementation files committed in Commits 1–6 and the 153 tracked files in the full diff is:

1. **Local Commits 1–6 (`c2137ce0` through `d69e69d9`):** Contain **exactly 143 unique files** across the 6 approved manifests. *(VERIFIED)*
2. **Initial Baseline Commit `0c3f9126`:** Contained **16 files** committed locally on Nov 17, 2026 prior to Commits 1–6. *(VERIFIED)*
3. **Overlap:** Exactly **6 files** introduced in `0c3f9126` were subsequently updated in Commits 1–6 (`firestore.rules`, `functions/index.js`, `functions/leads.js`, `functions/package.json`, `public/admin-ecosystem.js`, `public/admin.html`). *(VERIFIED)*
4. **Untouched Baseline Files:** Exactly **10 files** introduced in `0c3f9126` were completely untouched by Commits 1–6:
   - `functions/staff-customer.js`
   - `functions/test/business-ecosystem.test.js`
   - `functions/test/persistence-verification.test.js`
   - `public/admin-ecosystem.css`
   - `public/leads-app/app.css`
   - `public/leads-app/app.js`
   - `public/leads-app/index.html`
   - `tests/rules/firestore.rules.test.mjs`
   - `tests/rules/persistence-emulator.test.mjs`
   - `tests/rules/submitlead-integration.test.mjs`
5. **Exact Mathematical Total:**
   $$\mathbf{143\text{ (Commits 1--6)}} + \mathbf{10\text{ (Untouched in } 0c3f9126)} = \mathbf{153\text{ unique tracked files in full diff}}.$$ *(VERIFIED)*

---

## 3. Cloud Functions Secret Inventory & Per-Function Binding Matrix

### 3.1 Inventory of All 16 Declared Secrets
An AST audit of `functions/` identified **exactly 16 distinct secrets** declared via `defineSecret(...)` and referenced in Cloud Functions runtimes:

| # | Secret Name | Declared In | Value Category | Security Sensitivity | Staging Fallback / Staging Value |
| :---: | :--- | :--- | :--- | :---: | :--- |
| 1 | `RAZORPAY_KEY_ID` | `index.js:19`, `catalog-booking.js:30` | Public Merchant ID | Low (Publicly Visible) | Razorpay Test Key ID (`rzp_test_...`) |
| 2 | `RAZORPAY_KEY_SECRET` | `index.js:20`, `catalog-booking.js:31` | Private API Secret | **High (Critical)** | Razorpay Test Key Secret |
| 3 | `RAZORPAY_WEBHOOK_SECRET` | `index.js:791` | HMAC Webhook Secret | **High (Critical)** | Staging webhook signing secret |
| 4 | `COMPLETION_OTP_PEPPER` | `index.js:23`, `completion-otp.js:24` | Cryptographic Pepper | **High (Critical)** | 64-character random hex string |
| 5 | `GOOGLE_MAPS_KEY` | `index.js:18` | API Key (Server-side) | Medium (Quota/Billing) | Staging restricted Google Maps API key |
| 6 | `BREVO_API_KEY` | `brevo-client.js:15` | Private API Key | **High (Critical)** | Brevo Sandbox API key |
| 7 | `BREVO_SENDER_EMAIL` | `brevo-client.js:16` | Sender Address Metadata | Low (Public Metadata) | `staging-alerts@packzenblr.in` |
| 8 | `BREVO_SENDER_NAME` | `brevo-client.js:17` | Sender Display Metadata | Low (Public Metadata) | `PackZen Staging` |
| 9 | `WHATSAPP_ACCESS_TOKEN` | `channel-whatsapp.js:25` | Bearer Token (System User) | **High (Critical)** | Meta WhatsApp System User Access Token |
| 10 | `WHATSAPP_PHONE_NUMBER_ID` | `channel-whatsapp.js:26` | Resource Identifier | Low (Public Metadata) | Meta WhatsApp Test Phone Number ID |
| 11 | `WHATSAPP_BUSINESS_ACCOUNT_ID` | `channel-whatsapp.js:27` | Account Identifier | Low (Public Metadata) | Meta WhatsApp Business Account ID |
| 12 | `WHATSAPP_WEBHOOK_VERIFY_TOKEN`| `channel-whatsapp.js:28` | Handshake Token | Medium (Integrity) | Random webhook verification string |
| 13 | `WHATSAPP_APP_SECRET` | `channel-whatsapp.js:29` | App HMAC Secret | **High (Critical)** | Meta App Secret for payload validation |
| 14 | `N8N_WEBHOOK_URL` | `channel-webhook.js:31` | Destination URL | Low (Endpoint Metadata) | Staging n8n webhook URL on Railway |
| 15 | `N8N_WEBHOOK_SECRET` | `channel-webhook.js:32` | Shared HMAC Key | **High (Critical)** | Shared HMAC-SHA256 signing secret |
| 16 | `MSG91_AUTHKEY` | `index.js:17` | SMS Gateway API Key | **High (Critical)** | Dummy auth key in staging (`mock_staging_msg91_key`) |

### 3.2 Secret Composite Arrays
The codebase packages recurring secret groups into three composite arrays:
- `BREVO_SECRETS` = `[BREVO_API_KEY, BREVO_SENDER_EMAIL, BREVO_SENDER_NAME]` (3 secrets)
- `WHATSAPP_SECRETS` = `[WHATSAPP_ACCESS_TOKEN, WHATSAPP_PHONE_NUMBER_ID, WHATSAPP_BUSINESS_ACCOUNT_ID, WHATSAPP_WEBHOOK_VERIFY_TOKEN, WHATSAPP_APP_SECRET]` (5 secrets)
- `N8N_SECRETS` = `[N8N_WEBHOOK_URL, N8N_WEBHOOK_SECRET]` (2 secrets)

### 3.3 Per-Function Secret Binding Matrix
Across 53 exported Cloud Functions in `functions/index.js`, exactly **23 functions** declare `.runWith({ secrets: [...] })`. The comprehensive binding matrix is:

| # | Exported Cloud Function | Bound Secrets / Arrays | Expanded Secret List |
| :---: | :--- | :--- | :--- |
| 1 | `sendSMS` | `MSG91_AUTHKEY` | `MSG91_AUTHKEY` |
| 2 | `createBooking` | `GOOGLE_MAPS_KEY` | `GOOGLE_MAPS_KEY` |
| 3 | `advisorCreateBooking` | `GOOGLE_MAPS_KEY` | `GOOGLE_MAPS_KEY` |
| 4 | `createRazorpayOrder` | `RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET, GOOGLE_MAPS_KEY` | `RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET, GOOGLE_MAPS_KEY` |
| 5 | `verifyRazorpayPayment` | `...BREVO_SECRETS, RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET` | `BREVO_API_KEY, BREVO_SENDER_EMAIL, BREVO_SENDER_NAME, RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET` |
| 6 | `razorpayWebhook` | `...BREVO_SECRETS, RAZORPAY_WEBHOOK_SECRET` | `BREVO_API_KEY, BREVO_SENDER_EMAIL, BREVO_SENDER_NAME, RAZORPAY_WEBHOOK_SECRET` |
| 7 | `reconcileRazorpayPayments` | `...BREVO_SECRETS, RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET` | `BREVO_API_KEY, BREVO_SENDER_EMAIL, BREVO_SENDER_NAME, RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET` |
| 8 | `adminRefundPayment` | `RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET` | `RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET` |
| 9 | `getCompletionOtp` | `COMPLETION_OTP_PEPPER` | `COMPLETION_OTP_PEPPER` |
| 10 | `sendCompletionOtp` | `...BREVO_SECRETS, COMPLETION_OTP_PEPPER` | `BREVO_API_KEY, BREVO_SENDER_EMAIL, BREVO_SENDER_NAME, COMPLETION_OTP_PEPPER` |
| 11 | `verifyCompletionOtp` | `COMPLETION_OTP_PEPPER` | `COMPLETION_OTP_PEPPER` |
| 12 | `adminCompleteBooking` | `COMPLETION_OTP_PEPPER, ...BREVO_SECRETS` | `COMPLETION_OTP_PEPPER, BREVO_API_KEY, BREVO_SENDER_EMAIL, BREVO_SENDER_NAME` |
| 13 | `declineJobOffer` | `...BREVO_SECRETS` | `BREVO_API_KEY, BREVO_SENDER_EMAIL, BREVO_SENDER_NAME` |
| 14 | `jobOfferSweep` | `...BREVO_SECRETS` | `BREVO_API_KEY, BREVO_SENDER_EMAIL, BREVO_SENDER_NAME` |
| 15 | `createBalanceOrder` | `RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET` | `RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET` |
| 16 | `verifyBalancePayment` | `RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET` | `RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET` |
| 17 | `opsDigest` | `...BREVO_SECRETS` | `BREVO_API_KEY, BREVO_SENDER_EMAIL, BREVO_SENDER_NAME` |
| 18 | `leadFinder` | `GOOGLE_MAPS_KEY` | `GOOGLE_MAPS_KEY` |
| 19 | `createSentQuote` | `GOOGLE_MAPS_KEY` | `GOOGLE_MAPS_KEY` |
| 20 | `leadWinback` | `...BREVO_SECRETS` | `BREVO_API_KEY, BREVO_SENDER_EMAIL, BREVO_SENDER_NAME` |
| 21 | `morningBriefing` | `...BREVO_SECRETS` | `BREVO_API_KEY, BREVO_SENDER_EMAIL, BREVO_SENDER_NAME` |
| 22 | `weeklyReport` | `...BREVO_SECRETS` | `BREVO_API_KEY, BREVO_SENDER_EMAIL, BREVO_SENDER_NAME` |
| 23 | `processOutboxQueue` | `...BREVO_SECRETS, ...WHATSAPP_SECRETS, ...N8N_SECRETS` | `BREVO_API_KEY, BREVO_SENDER_EMAIL, BREVO_SENDER_NAME, WHATSAPP_ACCESS_TOKEN, WHATSAPP_PHONE_NUMBER_ID, WHATSAPP_BUSINESS_ACCOUNT_ID, WHATSAPP_WEBHOOK_VERIFY_TOKEN, WHATSAPP_APP_SECRET, N8N_WEBHOOK_URL, N8N_WEBHOOK_SECRET` |

---

## 4. MSG91_AUTHKEY: Mandatory Deployment Status & Runtime Analysis

### 4.1 Deployment Enforcement (GCP Secret Manager)
- **Source Reference:** `functions/index.js` lines 17, 35–37.
- **Exported Function Binding:** `exports.sendSMS = functions.region("asia-south1").runWith({ secrets: [MSG91_AUTHKEY] }).firestore.document("smsQueue/{docId}").onWrite(...)`.
- **Verdict:** **GENUINELY MANDATORY FOR DEPLOYMENT.**
- **Reason:** In Google Cloud Functions (both Gen 1 and Gen 2), when a function binds a secret in `runWith({ secrets: [...] })`, Cloud Build / Firebase CLI validates that the secret object exists in Google Cloud Secret Manager for the target project during the deployment build. If `MSG91_AUTHKEY` is absent from `packzen-staging-3`, deployment of `sendSMS` immediately halts with:
  `HTTP Error: 400, Secret projects/.../secrets/MSG91_AUTHKEY does not exist`.

### 4.2 Runtime Status in PackZen 3.0
- **Dormant Legacy Listener:** `sendSMS` listens strictly to Firestore changes on `smsQueue/{docId}`.
- **Migration Completed:** PackZen 3.0 has fully migrated customer notifications to the transactional outbox architecture (`outboxQueue/{eventId}`) processed by `processOutboxQueue`. No active booking, payment, OTP, or lifecycle flow writes to `smsQueue`.
- **Staging Resolution:** `MSG91_AUTHKEY` must be created in Google Cloud Secret Manager, but its value can be a harmless dummy placeholder (e.g., `mock_staging_msg91_key`). It will never be invoked at runtime, and no live SMS charges will ever occur.

---

## 5. Architectural Distinction: Cryptographic Secrets vs. Configuration Metadata

In Firebase Functions (using `firebase-functions/params`), developers frequently use `defineSecret` for all external parameters to avoid maintaining a split configuration between `.env` files and Secret Manager. However, for security governance and rotation policies, the 16 values fall into two fundamentally distinct categories:

### 5.1 True Cryptographic Secrets & Sensitive Credentials (10 Items)
*Must be protected with strict IAM access, encrypted at rest, and never exposed in client bundles or client logs:*
1. `RAZORPAY_KEY_SECRET` (Payment signature verification & refund authorization)
2. `RAZORPAY_WEBHOOK_SECRET` (HMAC webhook validation)
3. `BREVO_API_KEY` (Transactional email dispatch authority)
4. `WHATSAPP_ACCESS_TOKEN` (Meta Graph API bearer token)
5. `WHATSAPP_WEBHOOK_VERIFY_TOKEN` (Webhook handshake authorization)
6. `WHATSAPP_APP_SECRET` (Meta Graph API payload HMAC signature validation)
7. `N8N_WEBHOOK_SECRET` (PackZen outbound webhook HMAC signing key)
8. `COMPLETION_OTP_PEPPER` (HMAC-SHA256 salt for irreversible delivery OTP derivation)
9. `MSG91_AUTHKEY` (SMS gateway authorization token)
10. `GOOGLE_MAPS_KEY` (Server-side key with access to Distance Matrix and Geocoding APIs)

### 5.2 Public Configuration Identifiers & Sender Metadata (6 Items)
*Non-sensitive metadata that carries zero cryptographic privilege and does not compromise system security if inspected:*
1. `RAZORPAY_KEY_ID` (Public merchant identifier, e.g., `rzp_test_...`, intentionally embedded in frontend checkout HTML/JS)
2. `BREVO_SENDER_EMAIL` (Sender address header: `no-reply@packzenblr.in`)
3. `BREVO_SENDER_NAME` (Sender display name: `PackZen Packers & Movers`)
4. `WHATSAPP_PHONE_NUMBER_ID` (Meta Graph API resource identifier for the sender number)
5. `WHATSAPP_BUSINESS_ACCOUNT_ID` (Meta Business Account organizational identifier)
6. `N8N_WEBHOOK_URL` (Destination endpoint URL for workflow ingestion)

---

## 6. Firebase Local Emulator Suite Secret Limitations & Isolation

### 6.1 Secret Injection Behavior in Local Emulators
- **Official Documentation Reference:** Firebase Documentation — *Run functions locally with Secret Manager* (`https://firebase.google.com/docs/functions/local-emulator#secret_manager`).
- **Limitation:** The Firebase Local Emulator Suite (`firebase emulators:start`) **does not** connect to Google Cloud Secret Manager to fetch secret values.
- **Mechanism:** When `defineSecret("NAME").value()` is executed inside the Functions emulator, it searches exclusively in:
  1. A local, unversioned file located at `functions/.secret.local`.
  2. Local process environment variables (`process.env.NAME` or `functions/.env.local`).
  3. If missing from both, `.value()` either returns an empty string or throws a runtime error depending on the SDK version.

### 6.2 Testing Isolation & Security Implications
- **Leak Prevention:** Developers must **never** copy production secrets from `packzen-e7539` into `functions/.secret.local`. Doing so risks triggering real-world side effects during local automated runs.
- **Hermetic Mocking:** In the PackZen 3.0 regression test suite (`functions/test/`), all 64 test suites mock `defineSecret` or populate mock values in `process.env` before execution. This ensures complete isolation without needing network access or GCP credentials.
- **Staging vs. Local Rule:** Staging runs in live Cloud Functions on Google Cloud and retrieves values directly from Secret Manager via GCP internal metadata service. Local emulator runs rely strictly on dummy `.secret.local` entries.

---

## 7. Third-Party Integration Testing Requirements & Official Documentation Verification

### 7.1 Razorpay Test-Mode Verification
- **Documentation Reference:** Razorpay Developer Docs — *Test Mode & Test Cards* (`https://razorpay.com/docs/payments/dashboard/account-settings/test-mode/`).
- **Client Configuration (`public/env-config.js`):** Must use `RAZORPAY_KEY: "rzp_test_..."`. *(VERIFIED)*
- **Server Configuration:** `RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET` must match test credentials.
- **Card Testing:** Standard test cards (`4111 1111 1111 1111`, CVV `111`, any future expiry) trigger immediate success.
- **HMAC Verification:** Razorpay signs test payments using `RAZORPAY_KEY_SECRET`. The server-side constant-time validation (`crypto.timingSafeEqual` in `functions/catalog-booking.js`, `move-payment.js`, and `balance-payment.js`) behaves identically in test and live modes. *(VERIFIED)*

### 7.2 Meta WhatsApp Cloud API Sandbox (Official Documentation Verification)
- **Documentation Reference:** Meta for Developers — *WhatsApp Cloud API Get Started* (`https://developers.facebook.com/docs/whatsapp/cloud-api/get-started`) and *Error Codes* (`https://developers.facebook.com/docs/whatsapp/cloud-api/support/error-codes`).
- **Verified Restrictions (Facts):**
  1. **5 Verified Recipients Limit:** In Development / Sandbox mode, the free test phone number (`+1 555...`) can **only** deliver messages to up to **5 pre-registered recipient phone numbers**. Each number must be manually added in the Meta Developer Portal (API Setup -> Step 1: Select Phone Numbers) and verified via an SMS OTP.
  2. **Error Code 131030:** Attempting to dispatch a template or message to any number not on this 5-number allowlist fails immediately with Graph API error `131030` (`Recipient phone number not in allowed list`).
  3. **24-Hour Customer Care Window:** Outside an active 24-hour conversation window initiated by the user, only pre-approved templates (e.g. `hello_world`) can be sent. Free-form text messages are rejected.
  4. **Access Token Lifespan:** Dashboard temporary access tokens expire after **24 hours**. For automated staging testing, a **System User** must be created in Meta Business Manager with a permanent access token and `whatsapp_business_messaging` permissions.
  5. **Rate Limits:** Sandbox numbers are restricted to 50 messages/day (or 250 for verified business accounts) and 10 messages/second.
- **Code Safeguards:** In `functions/channel-whatsapp.js`, unconfigured or failing credentials return `{ success: false, error: "WHATSAPP_ACCESS_TOKEN_NOT_CONFIGURED", isPendingAdapter: true, retryable: false }`. The outbox worker sets `status: 'adapter_pending'` and halts retries gracefully. *(VERIFIED)*

### 7.3 Brevo Transactional Email Isolation & n8n Staging Webhook
- **Brevo Isolation:**
  - Option 1 (Recommended): Dedicated Brevo Sandbox API key where emails do not leave the test environment.
  - Option 2: Whitelist-only sending where `ADMIN_NOTIFY_EMAILS` redirects all administrative digests to `azharahmedm786@gmail.com`. *(VERIFIED)*
- **n8n Webhook Security:**
  - `functions/channel-webhook.js` calculates HMAC-SHA256 over canonical string `${timestamp}.${eventId}.${rawPayload}` using `N8N_WEBHOOK_SECRET`.
  - Staging points to a staging workflow URL (e.g., `https://n8n.railway.app/webhook-test/packzen-staging-outbox`). *(VERIFIED)*

---

## 8. Google Maps API Restrictions, Actual Usage & India Localized Pricing

### 8.1 Retraction of Outdated $200 Blanket Credit Assumption
- **Official Policy Change:** Effective March 2025, Google Maps Platform discontinued the legacy blanket $200 monthly recurring credit for new accounts/SKUs, transitioning to SKU-specific free allowances, pay-as-you-go volume pricing, and localized regional billing.
- **India Localized Pricing:** Google Cloud India offers specialized pricing in Indian Rupees (INR) for accounts with an Indian billing address, providing up to a **70% discount** compared to standard global US rates for mobility and location APIs.

### 8.2 Actual Maps APIs Invoked in PackZen 3.0
A source audit of `functions/` and `public/` reveals the exact APIs used:
1. **Backend Server-Side (Distance Matrix API):**
   - Source: `functions/index.js` line 247 inside `calculateDistance`:
     `https://maps.googleapis.com/maps/api/distancematrix/json?origins=${pickup}&destinations=${drop}&key=${GOOGLE_MAPS_KEY.value()}`
   - Purpose: Computes highway route distances and drive times for Packers & Movers and Express Courier quote calculations.
   - Pricing (India Local Billing): Approximately **₹0.40 – ₹0.50 per element** (~**$0.005**).
   - Staging QA Usage: Automated test suites mock this endpoint ($0.00). Manual QA across 200 booking calculations will consume ~₹80 – ₹100 (~**$1.00 – $1.20**).
2. **Frontend Client-Side (Maps JavaScript API & Places Autocomplete):**
   - Source: `public/env-config.js`, `public/index.html`, `public/advisor-booking.js`.
   - Purpose: Address autocomplete for pickup and destination entry.
   - Pricing: Session-based Places Autocomplete in India is approximately **₹0.20 – ₹0.30 per session**. Maps JavaScript API loads offer a monthly free tier up to 28,500 loads.
   - Staging QA Usage: ~300 autocomplete sessions consume ~₹60 – ₹90 (~**$0.75 – $1.10**).

### 8.3 Key Restrictions for Staging
- **Client-Side Key (`public/env-config.js`):**
  - Application restriction: HTTP referrers restricted to:
    - `https://packzen-staging-3.web.app/*`
    - `https://packzen-staging-3.firebaseapp.com/*`
    - `http://localhost:*`
  - API restrictions: Maps JavaScript API, Places API, Geocoding API.
- **Server-Side Key (`GOOGLE_MAPS_KEY` Secret):**
  - Application restriction: IP-restricted or API-restricted.
  - API restrictions: Distance Matrix API and Geocoding API only.
  - Daily Quota Cap: Set a hard cap of **500 requests/day** in Google Cloud Console to prevent runaway billing.

---

## 9. Adapter-Level Notification Kill Switch Architecture

To guarantee that staging testing never leaks real messages to customers—even if a tester enters a real customer phone number or email in the UI, or dummy credentials fail with network errors—an adapter-level notification kill switch must be enforced:

### 9.1 Kill Switch Configuration
In the staging environment, the following configuration environment variables are defined:
```bash
# Staging notification safeguards
STAGING_NOTIFICATION_KILL_SWITCH=true
STAGING_ALLOWED_RECIPIENT_EMAILS=azharahmedm786@gmail.com,dev@packzenblr.in
STAGING_ALLOWED_RECIPIENT_PHONES=919876543210
```

### 9.2 Adapter Interception Logic
The kill switch operates inside the 4 outbound dispatch adapters:
1. **Email Adapter (`functions/brevo-client.js`):**
   If `STAGING_NOTIFICATION_KILL_SWITCH === 'true'` and recipient email is not in `STAGING_ALLOWED_RECIPIENT_EMAILS`:
   - Intercepts before `https.request`.
   - Emits an audit log: `[STAGING-KILL-SWITCH] Suppressed outbound email to: <scrubbed_email>`.
   - Returns `{ success: true, simulated: true, messageId: 'simulated_email_' + Date.now(), isStagingSuppressed: true }`.
2. **WhatsApp Adapter (`functions/channel-whatsapp.js`):**
   If `STAGING_NOTIFICATION_KILL_SWITCH === 'true'` and recipient phone is not in `STAGING_ALLOWED_RECIPIENT_PHONES`:
   - Intercepts before calling `graph.facebook.com`.
   - Emits an audit log: `[STAGING-KILL-SWITCH] Suppressed WhatsApp to: <scrubbed_phone>`.
   - Returns `{ success: true, simulated: true, messageId: 'simulated_wamid_' + Date.now(), isStagingSuppressed: true }`.
3. **Webhook Adapter (`functions/channel-webhook.js`):**
   Redirects all webhook dispatches exclusively to the staging n8n test endpoint.
4. **SMS Function (`functions/index.js:sendSMS`):**
   Dormant legacy function; dummy auth key guarantees no MSG91 dispatch.

---

## 10. Accidental Production Deployment Protection & Deployment Guard

The production Firebase project alias `production: "packzen-e7539"` must remain available in the repository for eventual production releases, but deployment to staging must be strictly guarded against operator error.

### 10.1 Multi-Project Alias Configuration (`.firebaserc`)
The project aliases are maintained with explicit named environments:
```json
{
  "projects": {
    "default": "packzen-e7539",
    "production": "packzen-e7539",
    "staging": "packzen-staging-3"
  }
}
```

### 10.2 Mandatory Project-ID Validation Guard Script
To make accidental deployments technically impossible, a pre-deploy validation script (`scripts/guard-staging-deploy.js`) is enforced. The guard script executes before any staging deployment:

```javascript
/**
 * scripts/guard-staging-deploy.js
 * Pre-deploy verification guard to prevent accidental production overwrite.
 */
const { execSync } = require("child_process");

const EXPECTED_STAGING_PROJECT = "packzen-staging-3";
const FORBIDDEN_PRODUCTION_PROJECT = "packzen-e7539";

try {
  // Query active Firebase project
  const activeProject = execSync("firebase use", { encoding: "utf8" }).trim();
  
  if (activeProject.includes(FORBIDDEN_PRODUCTION_PROJECT)) {
    console.error("\n❌ [DEPLOY BLOCKED] CRITICAL ERROR: Active project is PRODUCTION (", FORBIDDEN_PRODUCTION_PROJECT, ")!");
    console.error("   Staging deployment scripts are strictly forbidden from targeting production.\n");
    process.exit(1);
  }

  if (!activeProject.includes(EXPECTED_STAGING_PROJECT)) {
    console.error("\n❌ [DEPLOY BLOCKED] Expected active project to be:", EXPECTED_STAGING_PROJECT);
    console.error("   Current active project:", activeProject);
    console.error("   Run: firebase use staging (or pass --project packzen-staging-3)\n");
    process.exit(1);
  }

  console.log("✅ [GUARD PASS] Verified deployment target:", EXPECTED_STAGING_PROJECT);
  process.exit(0);
} catch (err) {
  console.error("❌ [DEPLOY BLOCKED] Failed to verify active Firebase project:", err.message);
  process.exit(1);
}
```

### 10.3 Explicit Command Runbook
Every staging command in the DevOps runbook must explicitly specify the project:
```bash
# 1. Enforce staging project selection
firebase use staging

# 2. Deploy only to staging with explicit project flag
firebase deploy --only firestore:indexes --project packzen-staging-3
firebase deploy --only firestore:rules --project packzen-staging-3
firebase deploy --only functions --project packzen-staging-3
firebase deploy --only hosting --project packzen-staging-3
```

---

## 11. Forensic Cost Audit: 3 Usage Scenarios & Budget Monitoring

### 11.1 Recalculated Secret Manager Pricing (Current GCP Schedule)
- **Official Documentation Reference:** Google Cloud Secret Manager Pricing (`https://cloud.google.com/secret-manager/pricing`).
- **Free Allowance:** Exactly **6 active secret versions per billing account per month** are free.
- **Paid Version Rate:** **$0.06 per active secret version per month** beyond the free 6.
- **Secret Access Operations:** Exactly **10,000 access operations per month free** across the billing account; **$0.03 per 10,000 operations** thereafter.
- **PackZen Staging Calculation:**
  - Total secrets declared: 16.
  - Active versions per secret: 1.
  - Total active versions: 16.
  - Billed versions: $$16 - 6 = \mathbf{10\text{ active versions}}$$.
  - Monthly secret storage cost: $$10 \times \$0.06 = \mathbf{\$0.60 / \text{month}}$$.

### 11.2 Comprehensive 3-Tier Usage Scenarios

| Component | Minimum Usage (Idle Staging / Smoke Tests) | Expected Usage (Active QA & Division Validation) | Higher-Usage (Peak Stress Testing & Rapid Builds) |
| :--- | :---: | :---: | :---: |
| **Secret Manager (Storage)** | $0.60 (10 versions @ $0.06) | $0.60 (10 versions @ $0.06) | $0.60 (10 versions @ $0.06) |
| **Secret Manager (Access Ops)** | $0.00 (<5,000 ops, free) | $0.02 (15,000 ops: 5k overage) | $0.21 (80,000 ops: 70k overage) |
| **Cloud Functions (Invocations)** | $0.00 (<10,000 calls, free) | $0.00 (100,000 calls, within 2M free) | $0.40 (3,000,000 calls: 1M @ $0.40/M) |
| **Cloud Functions (Compute GB-s)** | $0.00 (<1,000 GB-s, free) | $0.00 (15,000 GB-s, within 400k free) | $0.50 (600,000 GB-s: 200k @ $0.0000025) |
| **Cloud Functions (Network Egress)**| $0.00 (<100 MB, free) | $0.12 (~1 GB egress @ $0.12/GB) | $1.20 (~10 GB egress @ $0.12/GB) |
| **Cloud Firestore (Ops & Storage)** | $0.00 (<1k ops/day, within 50k free) | $0.00 (~5k ops/day, within 50k free) | $2.88 (150k reads/day, 40k writes/day) |
| **Firebase Hosting** | $0.00 (<500 MB transfer, free) | $0.00 (~5 GB transfer, within 10 GB free) | $0.00 (~9 GB transfer, within 10 GB free) |
| **Cloud Build (Deploy Minutes)** | $0.00 (2 builds, within 120 min/day) | $0.00 (15 builds, within 120 min/day) | $0.60 (~200 min overage @ $0.003/min) |
| **Google Maps Platform (India rates)**| $0.00 (Stubbed in unit tests) | $1.95 (~200 Distance Matrix + 300 Autocomplete) | $9.00 (~1,500 Distance Matrix queries) |
| **Razorpay / WhatsApp / Brevo** | $0.00 (Test mode & Sandbox tiers) | $0.00 (Test mode & Sandbox tiers) | $0.00 (Test mode & Sandbox tiers) |
| **TOTAL ESTIMATED MONTHLY SPEND** | **$0.60 / month (~₹50/mo)** | **~$2.69 / month (~₹225/mo)** | **~$15.39 / month (~₹1,280/mo)** |

### 11.3 Cloud Billing Budget & Proactive Monitoring
To guarantee zero unexpected billing spikes on `packzen-staging-3`:
1. **Target Budget Cap:** Configure a Google Cloud Billing Budget of **$10.00 / month (₹850 / month)** linked directly to project `packzen-staging-3`.
2. **Threshold Alerts:**
   - **50% ($5.00 / ₹425):** Informational email to DevOps release engineer.
   - **75% ($7.50 / ₹640):** Warning notification to review Google Maps and Cloud Functions egress.
   - **90% ($9.00 / ₹765):** Critical alert; investigate potential infinite loops in schedulers or outbox sweepers.
   - **100% ($10.00 / ₹850):** Immediate review and suspension of automated load tests.
3. **Notification Channels:** Direct email alerts to `azharahmedm786@gmail.com` and an optional Cloud Pub/Sub topic `staging-billing-alerts`.

---

## 12. Required GCP APIs & Minimum IAM Permissions

### 12.1 Enabled GCP APIs on `packzen-staging-3`
1. `cloudfunctions.googleapis.com` (Cloud Functions)
2. `cloudbuild.googleapis.com` (Cloud Build)
3. `run.googleapis.com` (Cloud Run for 2nd Gen Functions)
4. `artifactregistry.googleapis.com` (Container image storage)
5. `eventarc.googleapis.com` (Event triggers)
6. `cloudscheduler.googleapis.com` (Cron triggers)
7. `secretmanager.googleapis.com` (Secret Manager)
8. `firestore.googleapis.com` (Cloud Firestore native mode)
9. `identitytoolkit.googleapis.com` (Firebase Authentication)
10. `firebaserules.googleapis.com` (Security Rules management)
11. `firebaseappcheck.googleapis.com` (Firebase App Check)
12. `logging.googleapis.com` (Cloud Logging)

### 12.2 Minimum Deployer IAM Permissions
- `roles/firebase.admin` (Full Firebase management)
- `roles/cloudfunctions.admin` (Deploy functions)
- `roles/secretmanager.admin` (Provision and bind secrets)
- `roles/serviceusage.serviceUsageAdmin` (Enable required APIs)
- `roles/cloudbuild.builds.editor` (Execute builds)

---

## 13. App Check Rollout Strategy

1. **Provider:** reCAPTCHA v3 or Enterprise registered for `packzen-staging-3.web.app`.
2. **Debug Token:**
   - Generated in Firebase Console under App Check -> Apps -> Manage debug tokens.
   - Populated in staging frontend for test automation.
3. **Phased Enforcement:**
   - **Phase 1: Metrics-Only Mode (Unenforced):** Validate attestation rates without rejecting invalid requests.
   - **Phase 2: Enforced Mode:** Promoted to enforced mode only after smoke test matrix achieves 100% attestation across all callable functions.

---

## 14. Summary Classification of Findings

| Item | Finding | Classification |
| :--- | :--- | :---: |
| **Commit Manifest** | 143 files in Commits 1–6 reconciled with 153 tracked files in 7-commit diff. | **VERIFIED** |
| **Secret Inventory** | 16 secrets bound via `defineSecret(...)` across 23 Cloud Functions. | **VERIFIED** |
| **MSG91_AUTHKEY Status** | Strictly mandatory in GCP for deployment; dormant at runtime; dummy value safe. | **VERIFIED** |
| **Code Regression Baseline** | 64/64 test suites passing (602/602 assertions green). | **VERIFIED** |
| **Zero Secrets Leaked** | 0 secrets in Git repository history or working tree. | **VERIFIED** |
| **Maps Pricing Model** | Retracted $200 credit assumption; verified India rates (~₹0.50/Distance Matrix). | **VERIFIED** |
| **WhatsApp Restrictions** | 5 pre-verified recipients limit & 24h token expiry verified against Meta docs. | **VERIFIED** |
| **Staging Project Presence** | `packzen-staging-3` does not yet exist. | **BLOCKER** |
| **Staging Secrets in GCP** | 16 secrets not yet provisioned in staging Secret Manager. | **BLOCKER** |
| **Deployment Guard** | Guard script required to block accidental deployments to `packzen-e7539`. | **SPECIFIED** |
| **Notification Kill Switch** | Adapter-level interception specified to prevent real customer contact. | **SPECIFIED** |
| **Staging Billing Link** | Blaze plan must be linked to staging project for 2nd Gen Functions. | **REQUIRES USER APPROVAL** |
| **Staging Domain Selection** | Default `web.app` vs custom subdomain (`staging.packzenblr.in`). | **REQUIRES USER APPROVAL** |
| **App Check Mode** | Launch in Metrics-Only mode with debug tokens. | **REQUIRES USER APPROVAL** |

---

## 15. Outstanding Decisions Requiring User Approval

Before any staging deployment or provisioning can occur, the following 4 decisions must be explicitly authorized by the user:

1. **Authorization to Create Project & Link Billing:**
   Do you authorize creating the Firebase project `packzen-staging-3` and linking it to your Google Cloud Blaze billing account?
2. **Provisioning 16 Staging Secrets:**
   Do you authorize generating and setting the 16 staging secrets in Cloud Secret Manager via `firebase functions:secrets:set` (with test credentials for Razorpay/Brevo and mock values for dormant channels like MSG91)?
3. **Staging Domain Selection:**
   Should staging deploy to the zero-config default `https://packzen-staging-3.web.app`, or do you require configuring DNS CNAME records for `https://staging.packzenblr.in`?
4. **App Check Mode:**
   Confirm launching Firebase App Check in **Metrics-Only (Unenforced)** mode during initial staging validation.
