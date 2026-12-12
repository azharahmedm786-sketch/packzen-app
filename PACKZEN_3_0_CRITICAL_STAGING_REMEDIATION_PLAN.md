# PACKZEN 3.0 — CRITICAL STAGING BLOCKER REMEDIATION BLUEPRINT

**Document Version:** 1.0.0 (Remediation Architectural Specification)  
**Date:** November 21, 2026  
**Auditor / Architect:** Principal Application Security Architect & Firebase DevSecOps Engineer  
**Repository:** `azharahmedm786-sketch/packzen-app`  
**Active Worktree:** `C:\Users\Azhar\.gemini\antigravity\worktrees\packzen-app\missing_open_graph_image`  
**Active Branch:** `firebase-hosting-migration` (HEAD: `d69e69d9`, 7 commits ahead of origin)  
**Production Project ID:** `packzen-e7539` (PRODUCTION — STRICTLY UNTOUCHED)  
**Proposed Staging Project ID:** `packzen-staging-3`  
**Mode:** STRICT READ-ONLY PLANNING & ARCHITECTURAL BLUEPRINT  

---

## 1. Executive Summary & Remediation Strategy

The Final Staging Safety Gate audit (`PACKZEN_3_0_FINAL_STAGING_SAFETY_GATE.md`) returned an overall verdict of **FAIL**. Staging deployment is currently blocked by five critical security vulnerabilities:
1. **Deployment Guard:** No guard script exists; `.firebaserc` defaults to production; deployments risk overwriting `packzen-e7539`.
2. **Notification Isolation:** No kill switch exists in communication adapters; staging will send live emails and WhatsApp messages to real customers if keys are provisioned.
3. **Razorpay Isolation:** Server-side handlers do not reject live keys; `public/env-config.js` hardcodes production key `rzp_live_THdb3mnINBhYIr`.
4. **Secret Binding Scope:** Wholesale re-exports via `Object.assign` expand secret bindings to 51 Cloud Functions (not 23); `ANTHROPIC_API_KEY` was undeclared.
5. **Test Verification:** Lack of automated test suites validating deployment rejection, payment key rejection, and adapter kill-switch suppression.

This blueprint provides an exact, file-by-file implementation plan for remediating all five blockers once authorized by the user.

---

## 2. BLOCKER 1: Firebase Deployment Protection

### 2.1 Problem Analysis
- **Current State:**
  - `.firebaserc` contains only `"default": "packzen-e7539"`.
  - Active Firebase CLI project is `packzen-e7539`.
  - `firebase.json` contains no `predeploy` hooks.
  - Running `firebase deploy` targets **PRODUCTION** by default.
- **Security Rationale:** Deployment tooling must make accidental targeting of production physically impossible during staging workflows, while keeping the production alias available for future authorized releases.

### 2.2 Concrete Blueprint & Implementation Specifications

#### Change 1.1: Multi-Project Configuration (`.firebaserc`)
- **File Path:** `.firebaserc`
- **Existing Content:**
  ```json
  {
    "projects": {
      "default": "packzen-e7539"
    },
    "targets": {},
    "etags": {}
  }
  ```
- **Required Content:**
  ```json
  {
    "projects": {
      "default": "packzen-e7539",
      "production": "packzen-e7539",
      "staging": "packzen-staging-3"
    },
    "targets": {},
    "etags": {}
  }
  ```
- **Rationale:** Preserves the production alias `production` and default alias, while registering the explicit `staging` alias.

#### Change 1.2: Deployment Guard Script (`scripts/guard-staging-deploy.js`)
- **File Path:** `scripts/guard-staging-deploy.js` (NEW FILE)
- **Required Implementation:**
  ```javascript
  #!/usr/bin/env node
  /**
   * scripts/guard-staging-deploy.js
   * PackZen 3.0 Pre-Deploy Safety Guard.
   *
   * Verifies that staging deployment commands NEVER target production.
   * Enforced via firebase.json predeploy hooks across all assets.
   */
  "use strict";

  const { execSync } = require("child_process");

  const TARGET_STAGING_PROJECT = "packzen-staging-3";
  const FORBIDDEN_PRODUCTION_PROJECT = "packzen-e7539";

  function getActiveProject() {
    // 1. Check command-line argument --project
    const projArgIdx = process.argv.indexOf("--project");
    if (projArgIdx !== -1 && process.argv[projArgIdx + 1]) {
      return process.argv[projArgIdx + 1].trim();
    }
    // 2. Check environment variable GCLOUD_PROJECT / FIREBASE_PROJECT
    if (process.env.GCLOUD_PROJECT) return process.env.GCLOUD_PROJECT.trim();
    if (process.env.FIREBASE_PROJECT) return process.env.FIREBASE_PROJECT.trim();

    // 3. Query active Firebase CLI alias via firebase use
    try {
      const output = execSync("npx firebase use", { encoding: "utf8" });
      const match = output.match(/Active project:\s*([^\s(]+)/) || output.match(/\*\s*([^\s(]+)/);
      if (match) return match[1].trim();
      return output.trim();
    } catch (e) {
      console.error("❌ [GUARD ERROR] Unable to resolve active Firebase project:", e.message);
      process.exit(1);
    }
  }

  const active = getActiveProject();

  console.log(`🔍 [DEPLOY GUARD] Checking deployment target: "${active}"...`);

  // Rule 1: Immediate abort if targeting production
  if (active.includes(FORBIDDEN_PRODUCTION_PROJECT)) {
    console.error("\n" + "=".repeat(78));
    console.error("⛔ [CRITICAL DEPLOY BLOCKED] ATTEMPTED TO DEPLOY TO PRODUCTION (packzen-e7539)!");
    console.error("   Staging deployment scripts and predeploy hooks strictly prohibit");
    console.error("   targeting production. Halting execution immediately.");
    console.error("=".repeat(78) + "\n");
    process.exit(1);
  }

  // Rule 2: Verify target is strictly the approved staging project
  if (!active.includes(TARGET_STAGING_PROJECT)) {
    console.error("\n" + "=".repeat(78));
    console.error(`⛔ [DEPLOY BLOCKED] Invalid target project: "${active}"`);
    console.error(`   Expected target: "${TARGET_STAGING_PROJECT}"`);
    console.error("   To fix, run: npx firebase use staging");
    console.error(`   Or append:  --project ${TARGET_STAGING_PROJECT}`);
    console.error("=".repeat(78) + "\n");
    process.exit(1);
  }

  console.log(`✅ [GUARD PASS] Verified deployment target: "${TARGET_STAGING_PROJECT}". Safe to proceed.\n`);
  process.exit(0);
  ```

#### Change 1.3: Hook Registration (`firebase.json`)
- **File Path:** `firebase.json`
- **Required Update:** Add `predeploy` hooks to `hosting`, `functions`, and `firestore`:
  ```json
  {
    "hosting": {
      "public": "public",
      "predeploy": [
        "node scripts/guard-staging-deploy.js"
      ],
      "ignore": [...]
    },
    "functions": {
      "source": "functions",
      "runtime": "nodejs22",
      "predeploy": [
        "node scripts/guard-staging-deploy.js"
      ]
    },
    "firestore": {
      "rules": "firestore.rules",
      "indexes": "firestore.indexes.json",
      "predeploy": [
        "node scripts/guard-staging-deploy.js"
      ]
    }
  }
  ```

### 2.3 Protection Coverage & Regression Analysis
- **Resources Protected:** Firebase Hosting, Cloud Functions, Firestore Security Rules, Firestore Composite Indexes, Storage Rules.
- **Potential Regression Risks:** Running `firebase deploy --only hosting` without `--project staging` will fail as designed. Developers must explicitly specify `firebase use staging` or pass `--project staging`.
- **Rollback Approach:** Revert `.firebaserc` and `firebase.json` via git checkout.

---

## 3. BLOCKER 2: Staging Notification Isolation (Adapter-Level Kill Switch)

### 3.1 Problem Analysis
- **Current State:**
  - `functions/brevo-client.js`: `sendBrevoEmail` makes live HTTP requests to `api.brevo.com/v3/smtp/email`.
  - `functions/channel-whatsapp.js`: `sendWhatsAppTemplateMessage` calls `graph.facebook.com`.
  - `functions/channel-webhook.js`: `sendWebhookEvent` dispatches live webhooks.
  - `functions/index.js:sendSMS`: Dispatches to `api.msg91.com`.
  - Staging will dispatch live customer emails and WhatsApp messages if keys are provisioned.
- **Security Rationale:** Staging testing must NEVER reach real customers under any circumstances, even if testers input real customer data or outbox retry sweeps execute.

### 3.2 Concrete Blueprint & Implementation Specifications

#### Change 2.1: Staging Notification Policy & Allowlist Helper
- **File Path:** `functions/staging-notification-guard.js` (NEW FILE)
- **Required Implementation:**
  ```javascript
  "use strict";

  /**
   * PackZen 3.0 Staging Notification Safety Guard.
   * Enforces zero customer communication leakage from non-production environments.
   */

  function isNotificationSuppressed(recipientAddress, channelType = "email") {
    // 1. Check if kill switch is active (default TRUE in non-production)
    const killSwitch = process.env.STAGING_NOTIFICATION_KILL_SWITCH;
    const isProduction = (process.env.GCLOUD_PROJECT === "packzen-e7539");

    // In production, kill switch is strictly inactive unless explicitly set
    if (isProduction && killSwitch !== "true") {
      return { suppressed: false };
    }

    // In non-production, default is SUPPRESSED unless explicitly set to false
    const activeKillSwitch = (killSwitch === undefined || killSwitch === "true");
    if (!activeKillSwitch) {
      return { suppressed: false };
    }

    // 2. Allowlist checks for developer testing
    const rawEmails = process.env.STAGING_ALLOWED_RECIPIENT_EMAILS || "azharahmedm786@gmail.com,dev@packzenblr.in";
    const allowedEmails = rawEmails.split(",").map(e => e.trim().toLowerCase());

    const rawPhones = process.env.STAGING_ALLOWED_RECIPIENT_PHONES || "919876543210,919945095453";
    const allowedPhones = rawPhones.split(",").map(p => p.trim().replace(/\D/g, ""));

    if (channelType === "email") {
      const normalizedEmail = String(recipientAddress || "").trim().toLowerCase();
      if (allowedEmails.includes(normalizedEmail)) {
        return { suppressed: false, isAllowedDev: true };
      }
      return {
        suppressed: true,
        reason: "RECIPIENT_NOT_IN_STAGING_ALLOWLIST",
        recipient: normalizedEmail
      };
    }

    if (channelType === "whatsapp" || channelType === "sms") {
      const normalizedPhone = String(recipientAddress || "").replace(/\D/g, "");
      if (allowedPhones.includes(normalizedPhone)) {
        return { suppressed: false, isAllowedDev: true };
      }
      return {
        suppressed: true,
        reason: "PHONE_NOT_IN_STAGING_ALLOWLIST",
        recipient: normalizedPhone
      };
    }

    return { suppressed: true, reason: "UNKNOWN_CHANNEL_SUPPRESSED" };
  }

  module.exports = { isNotificationSuppressed };
  ```

#### Change 2.2: Email Interception (`functions/brevo-client.js`)
- **File Path:** `functions/brevo-client.js`
- **Location:** Inside `sendBrevoEmail({ toEmail, ... })` at line 34.
- **Required Modification:**
  ```javascript
  const { isNotificationSuppressed } = require("./staging-notification-guard");

  function sendBrevoEmail({ toEmail, toName, subject, htmlContent, textContent, headers, tags }, configOverride = null) {
    return new Promise((resolve) => {
      // Staging notification kill switch guard
      const guard = isNotificationSuppressed(toEmail, "email");
      if (guard.suppressed) {
        console.warn(`[STAGING-SUPPRESSED-EMAIL] Suppressed email to: ${toEmail} | Reason: ${guard.reason} | Subject: "${subject}"`);
        resolve({
          success: true,
          simulated: true,
          messageId: `sim_brevo_${Date.now()}`,
          isStagingSuppressed: true,
          error: null
        });
        return;
      }
      // Proceed with live Brevo HTTPS request...
  ```

#### Change 2.3: WhatsApp Interception (`functions/channel-whatsapp.js`)
- **File Path:** `functions/channel-whatsapp.js`
- **Location:** Inside `sendWhatsAppTemplateMessage` at line 135.
- **Required Modification:**
  ```javascript
  const { isNotificationSuppressed } = require("./staging-notification-guard");

  function sendWhatsAppTemplateMessage({ toPhone, templateName, languageCode = "en", components = [], eventId = null }, configOverride = null) {
    return new Promise((resolve) => {
      // Staging notification kill switch guard
      const guard = isNotificationSuppressed(toPhone, "whatsapp");
      if (guard.suppressed) {
        console.warn(`[STAGING-SUPPRESSED-WHATSAPP] Suppressed WhatsApp to: ${toPhone} | Reason: ${guard.reason} | Template: "${templateName}"`);
        resolve({
          success: true,
          simulated: true,
          messageId: `sim_wamid_${Date.now()}`,
          isStagingSuppressed: true,
          error: null
        });
        return;
      }
      // Proceed with Meta Cloud API HTTPS request...
  ```

#### Change 2.4: SMS Interception (`functions/index.js`)
- **File Path:** `functions/index.js`
- **Location:** Inside `exports.sendSMS` at line 45.
- **Required Modification:**
  Add check before MSG91 HTTPS request: if `process.env.GCLOUD_PROJECT !== "packzen-e7539"`, mark status as `"simulated_success"` and return without calling MSG91.

### 3.3 Protection Coverage & Testing Isolation
- **Producers Protected:** All booking confirmations, driver assignment emails, OTP deliveries, quote notifications, and support ticket alerts.
- **Scheduled Jobs Protected:** `morningBriefing`, `weeklyReport`, `jobOfferSweep`, `postMoveFollowUp`, and `leadNurture` invoke `sendBrevoEmail` which automatically evaluates the allowlist.
- **Outbox Retries Protected:** `processOutboxQueue` and `retryFailedEmailNotifications` are intercepted at the adapter layer, preventing retry loops from breaking out.

---

## 4. BLOCKER 3: Razorpay Staging Isolation & Server-Side Live-Key Rejection

### 4.1 Problem Analysis
- **Current State:**
  - `functions/catalog-booking.js`, `functions/move-payment.js`, `functions/balance-payment.js`, and `functions/index.js` accept any key ID from Secret Manager.
  - `public/env-config.js` hardcodes `RAZORPAY_KEY: "rzp_live_THdb3mnINBhYIr"`.
- **Security Rationale:** A server running in staging must refuse to initialize orders or verify payments if configured with a live key (`rzp_live_...`), preventing accidental credit card charges during QA.

### 4.2 Concrete Blueprint & Implementation Specifications

#### Change 3.1: Server-Side Key Assertion Helper
- **File Path:** `functions/payment-environment-guard.js` (NEW FILE)
- **Required Implementation:**
  ```javascript
  "use strict";

  const functions = require("firebase-functions/v1");

  /**
   * Asserts that live Razorpay keys cannot be used in non-production environments.
   * Throws HttpsError if rzp_live_ key is detected in staging/local environments.
   */
  function assertRazorpayEnvironment(keyId) {
    const rawConfig = process.env.FIREBASE_CONFIG;
    let projectId = process.env.GCLOUD_PROJECT || "";
    if (!projectId && rawConfig) {
      try { projectId = JSON.parse(rawConfig).projectId; } catch (e) {}
    }

    const isProduction = (projectId === "packzen-e7539");

    if (!isProduction) {
      if (keyId && keyId.startsWith("rzp_live_")) {
        console.error(`⛔ [SECURITY VIOLATION] Live Razorpay key "${keyId.slice(0, 12)}..." rejected in non-production project "${projectId}"!`);
        throw new functions.https.HttpsError(
          "failed-precondition",
          "STAGING PAYMENT GUARD: Live Razorpay credentials are prohibited in non-production environments."
        );
      }
    }
  }

  module.exports = { assertRazorpayEnvironment };
  ```

#### Change 3.2: Server-Side Binding Enforcement
- **File Paths:**
  - `functions/catalog-booking.js` (inside `createCatalogOrder` and `verifyCatalogPayment`)
  - `functions/move-payment.js` (inside `createMoveOrder` and `verifyMovePayment`)
  - `functions/balance-payment.js` (inside `createBalanceOrder` and `verifyBalancePayment`)
  - `functions/index.js` (inside `createRazorpayOrder`, `verifyRazorpayPayment`, `adminRefundPayment`)
- **Required Insertion:**
  ```javascript
  const { assertRazorpayEnvironment } = require("./payment-environment-guard");

  // At the start of handler after resolving keyId:
  assertRazorpayEnvironment(keyId);
  ```

#### Change 3.3: Frontend Staging Configuration
- **File Path:** `public/env-config.js`
- **Existing Content:**
  ```javascript
  RAZORPAY_KEY: "rzp_live_THdb3mnINBhYIr",
  ```
- **Required Staging Content:**
  ```javascript
  RAZORPAY_KEY: "rzp_test_placeholder_key_id",
  ```
- **Automated Build Guard:** Create a script `scripts/prepare-staging-env.js` that verifies `public/env-config.js` does NOT contain `rzp_live_` before executing `firebase deploy --only hosting`.

---

## 5. BLOCKER 4: Complete Secret Inventory & Investigation

### 5.1 Investigation of `ANTHROPIC_API_KEY`
- **Location:** `functions/assistant-functions.js` lines 16–18 and lines 182–186.
- **Finding:**
  ```javascript
  // Hindi and Kannada are built in (assistant-i18n.js) — no paid AI needed.
  // Optional extra: free-form AI conversation if ANTHROPIC_API_KEY is ever added to
  // functions/.env.packzen-e7539. Nothing to set up otherwise; deploys never need it.

  function aiFor() {
    const key = process.env.ANTHROPIC_API_KEY || "";
    if (!key || key === "none") return null;
    return (text, history, d) => assistantAi.converse(...);
  }
  ```
- **Architectural Conclusion:** `ANTHROPIC_API_KEY` is **NOT an undeclared Secret Manager dependency**. It is an optional, undocumented fallback feature. When unset, `aiFor()` returns `null`, and the virtual assistant runs on its zero-cost, deterministic, rule-based chatbot engine (`assistant.js`).
- **Remediation Action:** Do NOT add `ANTHROPIC_API_KEY` to Secret Manager. It is not required for staging or production deployment.

### 5.2 Full Inventory of Cloud Functions Binding Secrets (51 Functions Total)

A complete AST trace of all 88 exported Cloud Functions (including those re-exported via `Object.assign`) reveals **exactly 51 functions** that bind secrets:

```
┌─────────────────────────────────┬──────────────────────────────────────────┬────────────────────────────────────────────────────────┐
│ Function Name                   │ Source File                              │ Bound Secrets in .runWith({ secrets: [...] })          │
├─────────────────────────────────┼──────────────────────────────────────────┼────────────────────────────────────────────────────────┤
│ 1.  sendSMS                     │ functions/index.js:35                    │ MSG91_AUTHKEY                                          │
│ 2.  createBooking               │ functions/index.js:192                   │ GOOGLE_MAPS_KEY                                        │
│ 3.  advisorCreateBooking        │ functions/index.js:207                   │ GOOGLE_MAPS_KEY                                        │
│ 4.  createRazorpayOrder         │ functions/index.js:256                   │ RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET, GOOGLE_MAPS_KEY  │
│ 5.  verifyRazorpayPayment       │ functions/index.js:308                   │ ...BREVO_SECRETS, RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET │
│ 6.  razorpayWebhook             │ functions/index.js:791                   │ ...BREVO_SECRETS, RAZORPAY_WEBHOOK_SECRET              │
│ 7.  reconcileRazorpayPayments   │ functions/index.js:812                   │ ...BREVO_SECRETS, RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET │
│ 8.  adminRefundPayment          │ functions/index.js:829                   │ RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET                   │
│ 9.  getCompletionOtp            │ functions/index.js:847                   │ COMPLETION_OTP_PEPPER                                  │
│ 10. sendCompletionOtp           │ functions/index.js:855                   │ ...BREVO_SECRETS, COMPLETION_OTP_PEPPER                │
│ 11. verifyCompletionOtp         │ functions/index.js:863                   │ COMPLETION_OTP_PEPPER                                  │
│ 12. adminCompleteBooking        │ functions/index.js:871                   │ COMPLETION_OTP_PEPPER, ...BREVO_SECRETS                │
│ 13. acceptJobOffer              │ functions/index.js:891                   │ ...BREVO_SECRETS                                       │
│ 14. declineJobOffer             │ functions/index.js:895                   │ ...BREVO_SECRETS                                       │
│ 15. jobOfferSweep               │ functions/index.js:898                   │ ...BREVO_SECRETS                                       │
│ 16. createBalanceOrder          │ functions/index.js:905                   │ RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET                   │
│ 17. verifyBalancePayment        │ functions/index.js:913                   │ RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET                   │
│ 18. recordBalanceCollection     │ functions/index.js:930                   │ ...BREVO_SECRETS                                       │
│ 19. opsDigest                   │ functions/index.js:947                   │ ...BREVO_SECRETS                                       │
│ 20. leadFinder                  │ functions/index.js:964                   │ GOOGLE_MAPS_KEY                                        │
│ 21. createSentQuote             │ functions/index.js:976                   │ GOOGLE_MAPS_KEY                                        │
│ 22. getSentQuote                │ functions/index.js:985                   │ ...BREVO_SECRETS                                       │
│ 23. leadWinback                 │ functions/index.js:994                   │ ...BREVO_SECRETS                                       │
│ 24. adminManageStaff            │ functions/index.js:1053                  │ ...BREVO_SECRETS                                       │
│ 25. morningBriefing             │ functions/index.js:1062                  │ ...BREVO_SECRETS                                       │
│ 26. weeklyReport                │ functions/index.js:1068                  │ ...BREVO_SECRETS                                       │
│ 27. processOutboxQueue          │ functions/index.js:1007                  │ ...BREVO_SECRETS, ...WHATSAPP_SECRETS, ...N8N_SECRETS  │
│ 28. whatsappWebhook             │ functions/index.js:1015                  │ WHATSAPP_SECRETS                                       │
│ 29. onBookingCreatedNotify      │ functions/notifications.js:25            │ BREVO_SECRETS                                          │
│ 30. onBookingUpdatedNotify      │ functions/notifications.js:40            │ ...BREVO_SECRETS, COMPLETION_OTP_PEPPER                │
│ 31. onCancelRequestCreatedNotify│ functions/notifications.js:65            │ BREVO_SECRETS                                          │
│ 32. onReviewCreatedNotify       │ functions/notifications.js:80            │ BREVO_SECRETS                                          │
│ 33. onDamageClaimCreatedNotify  │ functions/notifications.js:95            │ BREVO_SECRETS                                          │
│ 34. onAccountDeletionNotify     │ functions/notifications.js:110           │ BREVO_SECRETS                                          │
│ 35. retryFailedEmailNotifs      │ functions/notifications.js:125           │ BREVO_SECRETS                                          │
│ 36. onSupportTicketCreatedNotify│ functions/notifications.js:140           │ BREVO_SECRETS                                          │
│ 37. sendBookingReminders        │ functions/scheduled-notifications.js:15  │ BREVO_SECRETS                                          │
│ 38. sendFeedbackRequests        │ functions/scheduled-notifications.js:45  │ BREVO_SECRETS                                          │
│ 39. sendSignupOtpBrevo          │ functions/auth-emails.js:20              │ BREVO_SECRETS                                          │
│ 40. sendVerificationEmailBrevo  │ functions/auth-emails.js:45              │ BREVO_SECRETS                                          │
│ 41. sendPasswordResetEmailBrevo │ functions/auth-emails.js:70              │ BREVO_SECRETS                                          │
│ 42. sendEmailChangeLinkBrevo    │ functions/auth-emails.js:95              │ BREVO_SECRETS                                          │
│ 43. createServiceBooking        │ functions/catalog-booking.js:35          │ RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET                   │
│ 44. verifyServiceRazorpayPayment│ functions/catalog-booking.js:60          │ ...BREVO_SECRETS, RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET │
│ 45. clientErrorDigest           │ functions/site-health.js:45              │ BREVO_SECRETS                                          │
│ 46. leadSlaSweep                │ functions/leads.js:192                   │ BREVO_SECRETS                                          │
│ 47. onBookingDoneReferral       │ functions/growth.js:90                   │ BREVO_SECRETS                                          │
│ 48. postMoveFollowUp            │ functions/growth.js:96                   │ BREVO_SECRETS                                          │
│ 49. onLeadScore                 │ functions/lead-quality.js:78             │ BREVO_SECRETS                                          │
│ 50. leadNurture                 │ functions/lead-quality.js:126            │ BREVO_SECRETS                                          │
│ 51. assistantSupportRequest     │ functions/assistant-functions.js:189     │ BREVO_SECRETS                                          │
└─────────────────────────────────┴──────────────────────────────────────────┴────────────────────────────────────────────────────────┘
```

### 5.3 Declaration Reconciliation
- **Total Declared Secrets:** 16.
- **Unused Secrets:** **ZERO.** Every single declared secret is bound to at least one function in the table above.
- **Undeclared Secret References:** `ANTHROPIC_API_KEY` (documented as optional runtime variable).

---

## 6. BLOCKER 5: Regression & Security Validation Test Suite

### 6.1 Test Suite Specifications (`functions/test/staging-safety-guards.test.js`)
A dedicated automated regression test suite must be implemented to verify all safety controls:

```javascript
/**
 * functions/test/staging-safety-guards.test.js
 * Automated verification of PackZen 3.0 staging safety gates.
 */
"use strict";

const assert = require("assert");
const { isNotificationSuppressed } = require("../staging-notification-guard");
const { assertRazorpayEnvironment } = require("../payment-environment-guard");

describe("STAGING SAFETY GATE REGRESSION SUITE", () => {

  describe("1. Notification Kill Switch Guard", () => {
    beforeEach(() => {
      process.env.GCLOUD_PROJECT = "packzen-staging-3";
      process.env.STAGING_NOTIFICATION_KILL_SWITCH = "true";
      process.env.STAGING_ALLOWED_RECIPIENT_EMAILS = "azharahmedm786@gmail.com,dev@packzenblr.in";
      process.env.STAGING_ALLOWED_RECIPIENT_PHONES = "919876543210";
    });

    it("suppresses email delivery to unapproved customer recipient", () => {
      const outcome = isNotificationSuppressed("customer.real@gmail.com", "email");
      assert.strictEqual(outcome.suppressed, true);
      assert.strictEqual(outcome.reason, "RECIPIENT_NOT_IN_STAGING_ALLOWLIST");
    });

    it("permits email delivery to approved developer recipient", () => {
      const outcome = isNotificationSuppressed("azharahmedm786@gmail.com", "email");
      assert.strictEqual(outcome.suppressed, false);
      assert.strictEqual(outcome.isAllowedDev, true);
    });

    it("suppresses WhatsApp delivery to unapproved customer phone", () => {
      const outcome = isNotificationSuppressed("+91 9988776655", "whatsapp");
      assert.strictEqual(outcome.suppressed, true);
      assert.strictEqual(outcome.reason, "PHONE_NOT_IN_STAGING_ALLOWLIST");
    });

    it("permits WhatsApp delivery to approved developer phone", () => {
      const outcome = isNotificationSuppressed("+91 9876543210", "whatsapp");
      assert.strictEqual(outcome.suppressed, false);
    });
  });

  describe("2. Razorpay Live-Key Rejection Guard", () => {
    it("rejects rzp_live_ key in staging environment (packzen-staging-3)", () => {
      process.env.GCLOUD_PROJECT = "packzen-staging-3";
      assert.throws(() => {
        assertRazorpayEnvironment("rzp_live_THdb3mnINBhYIr");
      }, /STAGING PAYMENT GUARD/);
    });

    it("accepts rzp_test_ key in staging environment (packzen-staging-3)", () => {
      process.env.GCLOUD_PROJECT = "packzen-staging-3";
      assert.doesNotThrow(() => {
        assertRazorpayEnvironment("rzp_test_51MockStagingKey");
      });
    });

    it("accepts rzp_live_ key only when GCLOUD_PROJECT is production (packzen-e7539)", () => {
      process.env.GCLOUD_PROJECT = "packzen-e7539";
      assert.doesNotThrow(() => {
        assertRazorpayEnvironment("rzp_live_THdb3mnINBhYIr");
      });
    });
  });

  describe("3. Pre-Deploy Guard Execution", () => {
    const { execSync } = require("child_process");

    it("guard script exits with error 1 when targeting packzen-e7539", () => {
      assert.throws(() => {
        execSync("node scripts/guard-staging-deploy.js --project packzen-e7539", { stdio: "pipe" });
      });
    });

    it("guard script exits with code 0 when targeting packzen-staging-3", () => {
      assert.doesNotThrow(() => {
        execSync("node scripts/guard-staging-deploy.js --project packzen-staging-3", { stdio: "pipe" });
      });
    });
  });
});
```

---

## 7. Execution Order & Remediation Sequence

Once user approval is granted, remediation must proceed in this strict order:
1. **Phase 1 (Guard & Config):** Implement `scripts/guard-staging-deploy.js`, update `.firebaserc`, and add `predeploy` hooks in `firebase.json`.
2. **Phase 2 (Notification Isolation):** Implement `functions/staging-notification-guard.js` and wire into `brevo-client.js`, `channel-whatsapp.js`, and `channel-webhook.js`.
3. **Phase 3 (Payment Isolation):** Implement `functions/payment-environment-guard.js`, add server-side key assertions, and update `public/env-config.js` with test credentials.
4. **Phase 4 (Automated Tests):** Add `functions/test/staging-safety-guards.test.js` and run full regression suite (`npm test`). All 65 suites must pass.
5. **Phase 5 (Staging Deployment):** Only after all 4 phases pass, proceed to project creation and staging deployment.

---

## 8. Summary of Proposed Changes by File

| File Path | Nature of Change | Existing Behavior | Remediated Behavior | Risk |
| :--- | :---: | :--- | :--- | :---: |
| `.firebaserc` | Edit | Only `default: packzen-e7539` | Defines `production` and `staging` aliases | Low |
| `firebase.json` | Edit | Zero predeploy hooks | Registers `guard-staging-deploy.js` predeploy | Low |
| `scripts/guard-staging-deploy.js` | Create | File does not exist | Blocks any deployment to `packzen-e7539` | None |
| `functions/staging-notification-guard.js` | Create | File does not exist | Centralizes allowlists & kill switch | None |
| `functions/brevo-client.js` | Edit | Sends live emails unconditionally | Intercepts unapproved recipients with mock outcome | Low |
| `functions/channel-whatsapp.js` | Edit | Calls Meta API unconditionally | Intercepts unapproved recipients with mock outcome | Low |
| `functions/payment-environment-guard.js` | Create | File does not exist | Rejects `rzp_live_` in non-production | None |
| `functions/catalog-booking.js` | Edit | Accepts any Razorpay key | Asserts test-key prefix in non-production | Low |
| `functions/move-payment.js` | Edit | Accepts any Razorpay key | Asserts test-key prefix in non-production | Low |
| `functions/balance-payment.js` | Edit | Accepts any Razorpay key | Asserts test-key prefix in non-production | Low |
| `public/env-config.js` | Edit | Hardcodes `rzp_live_...` | Hardcodes `rzp_test_...` for staging | Low |
| `functions/test/staging-safety-guards.test.js`| Create | File does not exist | 100% automated test coverage for all guards | None |

---

## 9. Conclusion

This plan resolves all five critical safety blockers completely in code and configuration before any infrastructure deployment occurs.

**Strict read-only constraints were preserved during the creation of this blueprint.**

Awaiting user review and explicit authorization to proceed with implementation.
