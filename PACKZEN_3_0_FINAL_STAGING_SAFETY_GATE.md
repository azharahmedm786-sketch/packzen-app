# PACKZEN 3.0 — FINAL STAGING SAFETY GATE AUDIT REPORT

**Document:** `PACKZEN_3_0_FINAL_STAGING_SAFETY_GATE.md`  
**Audit Date:** November 21, 2026  
**Auditor:** Principal DevSecOps Engineer & Release Auditor  
**Repository:** `azharahmedm786-sketch/packzen-app`  
**Active Worktree:** `C:\Users\Azhar\.gemini\antigravity\worktrees\packzen-app\missing_open_graph_image`  
**Target Commit:** `d69e69d9` (HEAD, `firebase-hosting-migration`, 7 commits ahead of origin)  
**Production Project ID:** `packzen-e7539`  
**Approved Staging Project ID:** `packzen-staging-3`  
**Mode:** STRICT READ-ONLY AUDIT  

---

## 1. Safety Gate Executive Summary

A forensic read-only safety inspection of the local codebase at HEAD `d69e69d9` was executed to determine whether staging deployment can proceed safely without risking production data, live credentials, or unintended customer communications.

```
  ┌────────────────────────────────────────────────────────────────────────┐
  │                   FINAL STAGING SAFETY GATE VERDICT                    │
  ├────────────────────────────────────────────────────────────────────────┤
  │                                                                        │
  │                         ⛔ OVERALL GATE: FAIL                          │
  │                                                                        │
  │   CRITICAL SAFETY CONTROLS ARE NOT YET IMPLEMENTED IN CODE OR CONFIG.   │
  │   STAGING DEPLOYMENT AT THIS TIME WOULD TARGET PRODUCTION BY DEFAULT   │
  │   AND COULD LEAK LIVE NOTIFICATIONS / ACCEPT LIVE PAYMENTS.             │
  │                                                                        │
  └────────────────────────────────────────────────────────────────────────┘
```

### Safety Control Verification Matrix

| # | Safety Control Area | Status | Critical Risk |
| :-: | :--- | :---: | :--- |
| **1** | `STAGING_NOTIFICATION_KILL_SWITCH` | **NOT IMPLEMENTED** | Outbound adapters (`brevo-client.js`, `channel-whatsapp.js`, `channel-webhook.js`, `sendSMS`) have no kill switch or recipient allowlist; staging will send real messages to live recipients if credentials are valid. |
| **2** | `scripts/guard-staging-deploy.js` | **NOT IMPLEMENTED** | Script does not exist. `firebase.json` has no predeploy hook. Any `firebase deploy` command currently targets PRODUCTION by default. |
| **3** | Razorpay Live-Key Rejection | **FAIL** | Server-side code does not reject `rzp_live_` keys in staging; `public/env-config.js` currently hardcodes production live key `rzp_live_THdb3mnINBhYIr`. |
| **4** | Secret Bindings & Declarations | **FAIL (Discrepancies)** | Over 40 exported functions bind secrets (not 23), due to `Object.assign` re-exports; `ANTHROPIC_API_KEY` is referenced undeclared in `assistant-functions.js`. |
| **5** | Project Alias & Target Resolution | **FAIL** | `.firebaserc` contains only `"default": "packzen-e7539"`. Active CLI project is `packzen-e7539`. No staging alias exists. |
| **6** | Billing Account Quota Sharing | **VERIFIED** | Confirmed per GCP pricing schedule that 6-version free tier is shared across the billing account; staging spend may reach \$0.96/mo if production consumes free versions. |

---

## 2. Detailed Forensic Control Inspections

### Control 1: `STAGING_NOTIFICATION_KILL_SWITCH`
- **Verdict:** **NOT IMPLEMENTED**
- **Forensic Evidence:**
  - Full-codebase grep for `STAGING_NOTIFICATION_KILL_SWITCH`, `KILL_SWITCH`, or `ALLOWLIST` returned zero matches across executable application files (`functions/brevo-client.js`, `functions/channel-whatsapp.js`, `functions/channel-webhook.js`, `functions/automation-dispatcher.js`, `functions/automation-worker.js`, `functions/index.js`).
  - `functions/brevo-client.js` lines 33–85 (`sendBrevoEmail`): Directly constructs an HTTPS POST request to `api.brevo.com/v3/smtp/email`. It validates email syntax, but performs **no environment check**, **no kill switch check**, and **no recipient allowlist check**.
  - `functions/channel-whatsapp.js` lines 125–225 (`sendWhatsAppTemplateMessage`): Directly calls `graph.facebook.com`. It validates consent metadata, but performs **no staging kill switch check** and **no phone number allowlist check**.
  - `functions/channel-webhook.js` lines 90–175 (`sendWebhookEvent`): Immediately dispatches signed HMAC payloads to `config.url`. No staging suppression check exists.
  - `functions/index.js` lines 35–95 (`exports.sendSMS`): Dispatches directly to MSG91 transactional route if `authKey` is present.
- **Can staging send to non-approved recipients?** **YES.** If valid Brevo credentials or WhatsApp tokens are provisioned in Secret Manager, any test booking or manual QA run will dispatch real emails and WhatsApp messages to whatever recipient email/phone was entered.
- **Are retries and scheduled jobs protected?** **NO.** Scheduled functions (`morningBriefing` at line 1062, `weeklyReport` at line 1068, `jobOfferSweep` at line 898, `opsDigest` at line 947) and outbox workers (`processOutboxQueue` at line 1007) invoke communication clients directly without staging suppression guards.

---

### Control 2: `scripts/guard-staging-deploy.js` & Deployment Protection
- **Verdict:** **NOT IMPLEMENTED**
- **Forensic Evidence:**
  - File existence check: `Test-Path scripts/guard-staging-deploy.js` returned `False`. The file does not exist in the repository.
  - Configuration inspection: `firebase.json` has **no predeploy hooks** defined for `hosting`, `functions`, `firestore`, or `storage`.
  - Deployment bypass: Because no guard script or predeploy hook exists, `firebase deploy` commands execute without pre-flight project verification.
  - Protection status: Hosting, Functions, Firestore rules, and indexes are **completely unprotected** against accidental production targeting.

---

### Control 3: Razorpay Server-Side Live-Key Rejection
- **Verdict:** **FAIL / NOT IMPLEMENTED**
- **Forensic Evidence:**
  - Source inspection across payment handlers:
    - `functions/catalog-booking.js` lines 30–80 (`createCatalogOrder`, `verifyCatalogPayment`)
    - `functions/move-payment.js` lines 25–90 (`createMoveOrder`, `verifyMovePayment`)
    - `functions/balance-payment.js` lines 30–90 (`createBalanceOrder`, `verifyBalancePayment`)
    - `functions/index.js` lines 260–340 (`createRazorpayOrder`, `verifyRazorpayPayment`)
  - Finding: Server-side code extracts `keyId` and `keySecret` directly from Secret Manager via `RAZORPAY_KEY_ID.value()` and `RAZORPAY_KEY_SECRET.value()`.
  - Server-side guard: **Zero prefix checks exist.** The server does NOT check `keyId.startsWith("rzp_test_")` or reject `keyId.startsWith("rzp_live_")` when running in a staging project (`GCLOUD_PROJECT !== 'packzen-e7539'`).
  - Frontend leakage: Both `public/env-config.js` (line 2) and `env-config.js` (line 2) currently contain:
    ```javascript
    RAZORPAY_KEY: "rzp_live_THdb3mnINBhYIr",
    ```
    If Firebase Hosting is deployed in the current repository state, staging users will load the production live Razorpay key in their browsers.

---

### Control 4: Secret Bindings & Declarations Reconciliation
- **Verdict:** **FAIL (Discrepancies & Hidden Re-exports)**
- **Forensic Evidence:**
  1. **Declared Secrets (Exactly 16):**
     `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, `COMPLETION_OTP_PEPPER`, `GOOGLE_MAPS_KEY`, `BREVO_API_KEY`, `BREVO_SENDER_EMAIL`, `BREVO_SENDER_NAME`, `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_BUSINESS_ACCOUNT_ID`, `WHATSAPP_WEBHOOK_VERIFY_TOKEN`, `WHATSAPP_APP_SECRET`, `N8N_WEBHOOK_URL`, `N8N_WEBHOOK_SECRET`, `MSG91_AUTHKEY`.
  2. **Function Binding Count Discrepancy:**
     The staging plan previously cited 23 functions binding secrets based only on explicit `exports.XYZ = functions...runWith({ secrets: ... })` statements in `functions/index.js`.
     However, `functions/index.js` performs wholesale re-exports via `Object.assign(exports, ...)`:
     - `Object.assign(exports, require("./notifications"))` re-exports 8 functions binding `BREVO_SECRETS`: `onBookingCreatedNotify`, `onBookingUpdatedNotify` (also binds `COMPLETION_OTP_PEPPER`), `onCancelRequestCreatedNotify`, `onReviewCreatedNotify`, `onDamageClaimCreatedNotify`, `onAccountDeletionRequestCreatedNotify`, `retryFailedEmailNotifications`, `onSupportTicketCreatedNotify`.
     - `Object.assign(exports, require("./scheduled-notifications"))` re-exports 2 functions binding `BREVO_SECRETS`: `sendBookingReminders`, `sendFeedbackRequests`.
     - `Object.assign(exports, require("./auth-emails"))` re-exports 4 functions binding `BREVO_SECRETS`: `sendSignupOtpBrevo`, `verifySignupOtpBrevo`, `sendPasswordResetEmailBrevo`, `checkAuthProvider`.
     - `Object.assign(exports, catalogExports)` re-exports 2 functions binding `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, and `BREVO_SECRETS`: `createServiceBooking`, `verifyServiceRazorpayPayment`.
     - `Object.assign(exports, siteHealthExports)` re-exports `clientErrorDigest` binding `BREVO_SECRETS`.
     - `Object.assign(exports, assistantExports)` re-exports `assistantSupportRequest` binding `BREVO_SECRETS`.
     - **Actual Total:** **41 exported Cloud Functions** bind secrets at deployment time.
  3. **Undeclared Secret Reference:**
     `functions/assistant-functions.js` line 12 directly reads:
     ```javascript
     const key = process.env.ANTHROPIC_API_KEY || "";
     ```
     `ANTHROPIC_API_KEY` is not declared via `defineSecret(...)` and is not tracked in the 16 Secret Manager declarations.
  4. **Unnecessarily Shared Secrets:**
     - `BREVO_SECRETS` bundles 3 values (`BREVO_API_KEY`, `BREVO_SENDER_EMAIL`, `BREVO_SENDER_NAME`) and is bound indiscriminately to 29 different functions, granting full email authority to routines that merely log or digest alerts.
     - `processOutboxQueue` binds all 10 communications secrets simultaneously (`BREVO_SECRETS`, `WHATSAPP_SECRETS`, `N8N_SECRETS`).

---

### Control 5: Firebase Project Alias & Deployment Target Resolution
- **Verdict:** **FAIL**
- **Forensic Evidence:**
  - File content of `.firebaserc`:
    ```json
    {
      "projects": {
        "default": "packzen-e7539"
      },
      "targets": {},
      "etags": {}
    }
    ```
  - Active project verification: `npx firebase use` returned:
    ```
    packzen-e7539
    ```
  - Analysis:
    1. The project alias `staging` does not exist in `.firebaserc`.
    2. The default target is production `packzen-e7539`.
    3. The active target in the current local environment is production `packzen-e7539`.
    4. Any standard deployment command (`firebase deploy`) without explicit arguments will immediately attempt to overwrite **PRODUCTION**.

---

### Control 6: Existing Billing Configuration & Free Allowance Sharing
- **Verdict:** **VERIFIED (INFORMATIONAL PASS)**
- **Forensic Evidence:**
  - Google Cloud Secret Manager documentation establishes that the 6 active secret versions free tier is granted **per billing account**, not per project.
  - If the user's Google Cloud billing account already has active secrets in production (`packzen-e7539`) or other linked projects, the free quota will not apply to `packzen-staging-3`.
  - Monthly storage cost for 16 secrets in staging will therefore be **\$0.96 / month** (16 versions @ \$0.06) if free quota is already consumed, or **\$0.60 / month** (10 billed versions) if free quota is available.
  - No billing account settings were accessed or modified.

---

## 3. Prerequisite Remediation Action Plan (Prior to Execution)

Before the user or any agent executes staging setup, the following concrete remediations must be authorized and implemented:

1. **Implement Deployment Guard Script:**
   Create `scripts/guard-staging-deploy.js` and register it as a `predeploy` hook in `firebase.json` for hosting, functions, and firestore:
   ```json
   "predeploy": ["node scripts/guard-staging-deploy.js"]
   ```
2. **Configure Multi-Project Aliases in `.firebaserc`:**
   Add `"staging": "packzen-staging-3"` and switch active project to `staging`:
   ```bash
   firebase use staging
   ```
3. **Implement Notification Kill Switch in Adapters:**
   Add `STAGING_NOTIFICATION_KILL_SWITCH` checks inside `functions/brevo-client.js`, `functions/channel-whatsapp.js`, and `functions/channel-webhook.js`.
4. **Enforce Server-Side Razorpay Test-Key Guard:**
   In `functions/catalog-booking.js`, `move-payment.js`, and `balance-payment.js`, assert that `keyId.startsWith("rzp_test_")` whenever `process.env.GCLOUD_PROJECT !== "packzen-e7539"`.
5. **Update Frontend Environment Config:**
   Replace `RAZORPAY_KEY: "rzp_live_..."` with `"rzp_test_..."` in `public/env-config.js` for staging hosting.

---

## 4. Conclusion & Stop Directive

In strict accordance with user instructions:
- **No code changes were made.**
- **No Git commits or pushes were performed.**
- **No Firebase projects were created.**
- **No secrets were provisioned.**
- **Production `packzen-e7539` was not modified.**
- **Execution has stopped.**
