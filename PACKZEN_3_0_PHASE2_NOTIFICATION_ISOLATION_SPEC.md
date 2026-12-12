# PACKZEN 3.0 — PHASE 2 NOTIFICATION ISOLATION SPECIFICATION
## Comprehensive Read-Only Architecture Audit & Staging Notification Isolation Blueprint

**Date:** November 21, 2026  
**Auditor / Architect:** Principal Backend Security Architect  
**Audit Mode:** STRICT READ-ONLY ARCHITECTURE AUDIT  
**Repository:** `azharahmedm786-sketch/packzen-app`  
**Current Branch:** `firebase-hosting-migration`  
**Latest Local Commit:** `4783644cf318e17f2b26b756ce4505eb426e96f4`  
**Status:** PROPOSED SPECIFICATION (Awaiting User Authorization)

---

## 1. Executive Summary

Phase 1.1 established deployment-target shielding and an isolated CLI deployment wrapper, preventing accidental deployment to production (`packzen-e7539`). 

However, **deploying code to staging (`packzen-staging-3`) currently poses an immediate operational hazard:** all Cloud Functions notification pathways, background queues, transactional outbox workers, and cron schedules contain active code paths that dispatch live HTTP requests to external communication providers (Brevo, Meta WhatsApp, MSG91, and n8n). If test bookings, test leads, or test users are created in staging, real emails, WhatsApp messages, and SMS codes will be delivered to real customers or consume live account credits.

This specification provides the architectural blueprint for **Phase 2: Staging Notification Isolation**. It establishes a centralized, environment-aware notification guard with a global kill-switch, recipient allowlists, and structurally sound simulated responses. This guarantees that staging can never contact a real customer while preserving 100% of production behavior with zero disruption.

---

## 2. Complete Outbound Communication Path Inventory

An exhaustive code audit across the `functions/` codebase identified **four external communication channels** triggered through **ten distinct execution mechanisms**:

```
                                  ┌────────────────────────────────────────┐
                                  │       OUTBOUND EGRESS CHOKEPOINTS      │
                                  └────────────────────────────────────────┘
                                      │           │           │          │
                     ┌────────────────┘           │           │          └────────────────┐
                     ▼                            ▼           ▼                           ▼
        ┌─────────────────────────┐   ┌───────────────────────────┐   ┌─────────────────┐   ┌───────────────────┐
        │       Brevo Email       │   │     Meta WhatsApp API     │   │    MSG91 SMS    │   │    n8n Webhook    │
        │ api.brevo.com/v3/smtp   │   │ graph.facebook.com/v20.0  │   │ api.msg91.com   │   │ N8N_WEBHOOK_URL   │
        └─────────────────────────┘   └───────────────────────────┘   └─────────────────┘   └───────────────────┘
```

### 2.1 Inventory by Channel & Trigger Mechanism

| # | Channel | Provider / Egress URL | Trigger Mechanism | Trigger File / Line | Primary Dispatcher / Function | Outbound Egress Target |
|:---:|---|---|---|---|---|---|
| **E-01** | **Email** | Brevo (`api.brevo.com`) | Auth Sign-In / Magic Link | `functions/auth-emails.js:110` | `sendSignInEmail` | Direct customer email |
| **E-02** | **Email** | Brevo (`api.brevo.com`) | Booking Firestore Triggers | `functions/notifications.js:171` | `onBookingCreate`, `onBookingUpdate` | Customer confirmation/update emails |
| **E-03** | **Email** | Brevo (`api.brevo.com`) | Payment Capture Webhook | `functions/catalog-booking.js:313` | `finalizeCapture` | Customer payment receipt |
| **E-04** | **Email** | Brevo (`api.brevo.com`) | Transactional Outbox Worker | `functions/automation-dispatcher.js:483` | `dispatchEmail` | Outbox batch processing |
| **E-05** | **Email** | Brevo (`api.brevo.com`) | Multi-Channel Dispatcher | `functions/automation-dispatcher.js:597` | `dispatchMultiChannel` | Multi-channel outbox events |
| **E-06** | **Email** | Brevo (`api.brevo.com`) | 24-Hour Reminder Cron | `functions/scheduled-notifications.js:51` | `sendBookingReminders` (Hourly) | Pre-move reminder to customer |
| **E-07** | **Email** | Brevo (`api.brevo.com`) | Feedback Request Cron | `functions/scheduled-notifications.js:105` | `sendFeedbackRequests` (Scheduled) | Review request to customer |
| **E-08** | **Email** | Brevo (`api.brevo.com`) | Lead Quality & SLA Sweeps | `functions/lead-quality.js:126`, `leads.js:192` | `leadNurture`, `leadSlaSweep` | Nurture sequence emails |
| **E-09** | **Email** | Brevo (`api.brevo.com`) | Growth Follow-up Cron | `functions/growth.js:96` | `postMoveFollowUp` (Daily 11:00) | Post-move survey email |
| **E-10** | **Email** | Brevo (`api.brevo.com`) | Support Request Callable | `functions/assistant-functions.js:189` | `assistantSupportRequest` | Admin/support dispatch |
| **E-11** | **Email** | Brevo (`api.brevo.com`) | Ops Exception Digest Cron | `functions/ops-alerts.js:118` | `runOpsDigest` (Hourly) | Admin alert emails |
| **W-01** | **WhatsApp** | Meta (`graph.facebook.com`) | Outbox Worker (Single) | `functions/automation-dispatcher.js:563` | `dispatchWhatsApp` | Customer WhatsApp template |
| **W-02** | **WhatsApp** | Meta (`graph.facebook.com`) | Outbox Worker (Multi-Channel)| `functions/automation-dispatcher.js:612` | `dispatchMultiChannel` | Customer WhatsApp template |
| **W-03** | **WhatsApp** | Meta (`graph.facebook.com`) | Direct Channel Dispatcher | `functions/channel-whatsapp.js:145` | `sendWhatsAppMessage` | Low-level Graph API call |
| **W-04** | **WhatsApp** | Meta (`graph.facebook.com`) | Legacy Queue Trigger | `functions/index.js:153` | `sendWhatsApp` (`whatsappQueue/`) | Direct queue processor |
| **S-01** | **SMS** | MSG91 (`api.msg91.com`) | OTP Queue Trigger | `functions/index.js:35` | `sendSMS` (`smsQueue/`) | Customer mobile SMS (OTP only) |
| **S-02** | **SMS** | MSG91 (`api.msg91.com`) | Admin Retry Callable | `functions/index.js:188` | `retrySMS` | Manual admin retry to `smsQueue` |
| **N-01** | **Webhook** | n8n (`N8N_WEBHOOK_URL`) | Outbox Worker (Single) | `functions/automation-dispatcher.js:579` | `dispatchWebhook` | Outbound signed event to n8n |
| **N-02** | **Webhook** | n8n (`N8N_WEBHOOK_URL`) | Outbox Worker (Multi-Channel)| `functions/automation-dispatcher.js:629` | `dispatchMultiChannel` | Outbound signed event to n8n |

---

## 3. Threat Model & Failure Scenarios in Staging

If staging (`packzen-staging-3`) is deployed without notification isolation:

```
[Staging Deployment] ──► [Test User / Seed Data] ──► [Firestore Trigger / Outbox]
                                                               │
                                                               ▼
                                                  ┌───────────────────────────┐
                                                  │ LIVE NOTIFICATION HAZARD  │
                                                  ├───────────────────────────┤
                                                  │ • Brevo emails real users │
                                                  │ • Meta WhatsApp spamming  │
                                                  │ • MSG91 burns live credits│
                                                  │ • n8n triggers prod CRM   │
                                                  └───────────────────────────┘
```

1. **Test Booking Spillover:** A developer creates a test booking using a real customer's email or phone number. Cloud Functions automatically fires `onBookingCreate`, sending a real confirmation email from `PackZen Packers & Movers`.
2. **Scheduled Job Runaway:** The scheduled crons (`sendBookingReminders`, `postMoveFollowUp`, `leadNurture`) run automatically every hour/day. If seed data contains real dates and emails, customers receive confusing reminders for non-existent moves.
3. **Outbox Queue Draining:** The 1-minute `processOutboxQueue` crons run continuously. Any event generated by QA/automated tests will be immediately dispatched to Brevo, WhatsApp, and n8n.
4. **Production n8n Pollution:** If `N8N_WEBHOOK_URL` in staging accidentally matches or points to a production n8n webhook, staging test events will trigger production ERP/CRM automation pipelines.
5. **Credit Exhaustion:** Testing login flows in staging will enqueue documents to `smsQueue`, triggering MSG91 HTTP requests and depleting SMS balances.

---

## 4. Centralized Staging Notification Guard Architecture

Rather than modifying 25+ distributed caller functions, the security architecture places a **single, unified chokepoint guard** directly before external network transmission.

```
                              ┌────────────────────────────────────────┐
                              │      NOTIFICATION CALLING PIPELINE     │
                              │  (Outbox, Crons, Triggers, Callables)  │
                              └────────────────────────────────────────┘
                                                  │
                                                  ▼
                              ┌────────────────────────────────────────┐
                              │    STAGING NOTIFICATION SAFETY GUARD   │
                              │ (functions/staging-notification-guard) │
                              └────────────────────────────────────────┘
                                      │                        │
             ┌────────────────────────┴────────┐      ┌────────┴────────────────────────┐
             ▼ (Running in Production)         │      │ (Running in Staging/Emulator)   ▼
    ┌─────────────────────────────────┐        │      │               ┌─────────────────────────────────┐
    │     PASSTHROUGH (100% LIVE)     │        │      │               │   EVALUATE STAGING SAFEGUARDS   │
    │  - No latency                   │        │      │               ├─────────────────────────────────┤
    │  - No modification              │        │      │               │ 1. STAGING_NOTIFICATION_KILL_   │
    │  - Zero production risk         │        │      │               │    SWITCH active? (Default: YES)│
    │                                 │        │      │               │ 2. Recipient allowlisted?       │
    │                                 │        │      │               └─────────────────────────────────┘
    └─────────────────────────────────┘        │      │                                │
                                               │      │               ┌────────────────┴────────────────┐
                                               │      ▼               ▼                                 ▼
                                               │         [ALLOWLISTED & PERMITTED]          [BLOCKED / SIMULATED]
                                               │                      │                                 │
                                               │                      ▼                                 ▼
                                               │         ┌─────────────────────────┐       ┌─────────────────────────┐
                                               │         │ REAL NETWORK DISPATCH   │       │ SAFE SIMULATED RESPONSE │
                                               │         │ (Developer Test Number) │       │ • Returns valid mock ID │
                                               │         └─────────────────────────┘       │ • Prevents cron crashes │
                                               │                                           │ • Logs simulated status │
                                               │                                           └─────────────────────────┘
                                               ▼                                                        │
                                    ┌───────────────────────────────────────────────────────────────────┘
                                    ▼
                        [Record Result in Outbox / Logs]
```

### 4.1 Guard Core Module: `functions/staging-notification-guard.js`

The module exposes three core functions:
1. `isProductionEnvironment()`: Determines whether code is executing in production.
2. `shouldInterceptNotification({ channel, recipient, eventName })`: Evaluates environment, kill-switch status, and recipient allowlists.
3. `createSimulatedResponse({ channel, recipient, eventId })`: Generates structurally conforming, non-error mock provider responses.

### 4.2 Guard Decision Flow

```javascript
/**
 * Decision Matrix:
 *
 * 1. Environment Check:
 *    - IF project ID === 'packzen-e7539' (Production) AND STAGING_NOTIFICATION_KILL_SWITCH is not set:
 *      -> return { allowed: true, mode: 'production_live' }
 *
 * 2. Staging / Emulator Check:
 *    - Default behavior: FAIL-CLOSED.
 *    - IF STAGING_NOTIFICATION_KILL_SWITCH !== 'false' (i.e. 'true', '1', empty, or unset):
 *      -> return { allowed: false, simulated: true, reason: 'KILL_SWITCH_ACTIVE' }
 *
 * 3. Allowlist Check (Only evaluated when KILL_SWITCH is explicitly 'false'):
 *    - Email: Must match STAGING_ALLOWED_EMAILS or STAGING_ALLOWED_DOMAINS (default: @packzenblr.in)
 *    - Phone: Must match STAGING_ALLOWED_PHONES (approved test numbers)
 *    - Webhook: Must match STAGING_ALLOWED_WEBHOOK_HOSTS
 *    - IF NOT matched:
 *      -> return { allowed: false, simulated: true, reason: 'RECIPIENT_NOT_ALLOWLISTED' }
 *    - IF matched:
 *      -> return { allowed: true, mode: 'staging_allowlisted_live' }
 */
```

---

## 5. Channel-Specific Isolation & Simulation Design

### 5.1 Brevo Email Isolation (`functions/brevo-client.js`)

#### Modifications:
Wrap `sendBrevoEmail()` with the staging guard before `https.request`:

```javascript
// Inside functions/brevo-client.js:
const stagingGuard = require("./staging-notification-guard");

function sendBrevoEmail({ toEmail, toName, subject, htmlContent, textContent, headers, tags }, configOverride = null) {
  const guard = stagingGuard.evaluateOutboundTarget({
    channel: "email",
    recipient: toEmail,
    metadata: { subject, tags }
  });

  if (!guard.allowed) {
    const simulatedId = `sim_brevo_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    return Promise.resolve({
      success: true,
      simulated: true,
      guardReason: guard.reason,
      response: { messageId: simulatedId, simulated: true },
      error: null
    });
  }

  // Live dispatch only proceeds if guard.allowed === true
  ...
}
```

#### Diagnostic Logging:
In `notification-service.js`, `logNotification()` records:
- `status`: `"simulated_sent"`
- `response`: `JSON.stringify({ simulated: true, reason: guard.reason, messageId })`

---

### 5.2 Meta WhatsApp Cloud API Isolation (`functions/channel-whatsapp.js`)

#### Modifications:
Wrap `sendWhatsAppMessage()` with the staging guard before `https.request`:

```javascript
// Inside functions/channel-whatsapp.js:
const stagingGuard = require("./staging-notification-guard");

function sendWhatsAppMessage({ toPhone, templateName, languageCode, components, eventId }, configOverride = null) {
  const guard = stagingGuard.evaluateOutboundTarget({
    channel: "whatsapp",
    recipient: toPhone,
    metadata: { templateName, eventId }
  });

  if (!guard.allowed) {
    const simulatedWamid = `sim_wamid_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    return Promise.resolve({
      success: true,
      simulated: true,
      messageId: simulatedWamid,
      guardReason: guard.reason,
      response: {
        messaging_product: "whatsapp",
        contacts: [{ input: toPhone, wa_id: toPhone }],
        messages: [{ id: simulatedWamid }],
        simulated: true
      },
      error: null
    });
  }

  // Live dispatch only proceeds if guard.allowed === true
  ...
}
```

---

### 5.3 MSG91 SMS Isolation (`functions/index.js`)

#### Modifications:
In `exports.sendSMS`, inspect the destination phone via the staging guard before invoking `sendMsg91SMS`:

```javascript
// Inside functions/index.js -> exports.sendSMS:
const stagingGuard = require("./staging-notification-guard");

const guard = stagingGuard.evaluateOutboundTarget({
  channel: "sms",
  recipient: mobile,
  metadata: { docId: change.after.id, kind: data.kind }
});

if (!guard.allowed) {
  const simulatedMsgId = `sim_msg91_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  console.log(`🛡️ [STAGING NOTIFICATION GUARD] Intercepted SMS to ${mobile} (${guard.reason}). Simulated ID: ${simulatedMsgId}`);
  await docRef.update({
    status: "simulated_sent",
    simulated: true,
    guardReason: guard.reason,
    sentAt: admin.firestore.FieldValue.serverTimestamp(),
    response: JSON.stringify({ type: "success", simulated: true, msgid: simulatedMsgId })
  });
  return null;
}

// Live dispatch only proceeds if guard.allowed === true
```

---

### 5.4 n8n Webhook Isolation (`functions/channel-webhook.js`)

#### Modifications:
In `dispatchWebhookEvent()`, evaluate the destination webhook URL:

```javascript
// Inside functions/channel-webhook.js -> dispatchWebhookEvent:
const stagingGuard = require("./staging-notification-guard");

const guard = stagingGuard.evaluateOutboundTarget({
  channel: "webhook",
  recipient: webhookUrl,
  metadata: { eventId: event.eventId, eventName: event.eventName }
});

if (!guard.allowed) {
  return Promise.resolve({
    success: true,
    simulated: true,
    guardReason: guard.reason,
    durationMs: 0,
    status: "simulated_delivered",
    error: null
  });
}

// Live dispatch only proceeds if guard.allowed === true
```

---

## 6. Outbox & Queue State Machine Progression

Simulated deliveries must advance state cleanly so jobs terminate deterministically:

### 6.1 `automation_outbox` Status Progression (Worker Execution)
- **Production Live:** `pending` $\rightarrow$ `processing` $\rightarrow$ `completed` (`provider: "brevo"`, `messageId: "real-id"`)
- **Staging Intercepted:** `pending` $\rightarrow$ `processing` $\rightarrow$ `completed` (`simulated: true`, `messageId: "sim_brevo_..."`)
- **Result:** Outbox does **not** fail, does **not** retry, and does **not** enter `dead_letter`. Workflows continue normally.

### 6.2 `notificationLogs` Collection
- **Staging Row:**
  ```json
  {
    "channel": "email",
    "recipient": "customer@example.com",
    "status": "simulated_sent",
    "provider": "brevo_simulated",
    "simulated": true,
    "guardReason": "KILL_SWITCH_ACTIVE",
    "response": "{\"messageId\":\"sim_brevo_1732190000_abc123\",\"simulated\":true}",
    "createdAt": "2026-11-21T14:00:00Z"
  }
  ```

### 6.3 `smsQueue` Collection
- **Staging Row:**
  ```json
  {
    "mobile": "+919945095453",
    "kind": "otp",
    "status": "simulated_sent",
    "simulated": true,
    "guardReason": "KILL_SWITCH_ACTIVE",
    "sentAt": "2026-11-21T14:00:00Z"
  }
  ```

---

## 7. Files and Functions Requiring Changes

| File | Status | Planned Modifications |
|---|---|---|
| **`functions/staging-notification-guard.js`** | **NEW FILE** | Centralized guard module: environment detection, kill-switch resolution, allowlists, and simulated response generators. |
| **`functions/brevo-client.js`** | **MODIFY** | Wire guard into `sendBrevoEmail()` before `https.request`. |
| **`functions/channel-whatsapp.js`** | **MODIFY** | Wire guard into `sendWhatsAppMessage()` before `https.request`. |
| **`functions/channel-webhook.js`** | **MODIFY** | Wire guard into `dispatchWebhookEvent()` before `https/http.request`. |
| **`functions/index.js`** | **MODIFY** | Wire guard into `exports.sendSMS` before `sendMsg91SMS()`. |
| **`functions/notification-service.js`** | **MODIFY** | Support `"simulated_sent"` status and PII masking for simulated logs. |
| **`functions/test/staging-notification-guard.test.js`** | **NEW FILE** | Comprehensive unit/integration test suite (25+ test cases). |

---

## 8. Comprehensive Test Matrix for Phase 2 Implementation

| Test ID | Channel | Scenario Description | Environment | Inputs | Expected Outcome |
|:---:|---|---|---|---|---|
| **P2-T01** | General | Environment detection | Staging | `GCLOUD_PROJECT=packzen-staging-3` | Detects `isStaging=true`, `isProduction=false` |
| **P2-T02** | General | Environment detection | Production | `GCLOUD_PROJECT=packzen-e7539` | Detects `isProduction=true`, passes through |
| **P2-T03** | Email | Staging default (kill switch unset) | Staging | `toEmail="client@real.com"` | Intercepted: `simulated: true`, `sim_brevo_*` |
| **P2-T04** | Email | Kill switch explicitly active | Staging | `KILL_SWITCH=true`, `toEmail="client@real.com"` | Intercepted: `simulated: true`, `sim_brevo_*` |
| **P2-T05** | Email | Kill switch disabled, unlisted email | Staging | `KILL_SWITCH=false`, `toEmail="victim@gmail.com"` | Intercepted: `reason="RECIPIENT_NOT_ALLOWLISTED"` |
| **P2-T06** | Email | Kill switch disabled, allowlisted email | Staging | `KILL_SWITCH=false`, `toEmail="qa@packzenblr.in"` | Allowed: Passes to live Brevo sender |
| **P2-T07** | WhatsApp | Staging default (kill switch unset) | Staging | `toPhone="+919876543210"` | Intercepted: `simulated: true`, `sim_wamid_*` |
| **P2-T08** | WhatsApp | Kill switch disabled, unlisted phone | Staging | `KILL_SWITCH=false`, `toPhone="+919876543210"` | Intercepted: `reason="RECIPIENT_NOT_ALLOWLISTED"` |
| **P2-T09** | WhatsApp | Kill switch disabled, allowlisted phone | Staging | `KILL_SWITCH=false`, `toPhone="+919945095453"` | Allowed: Passes to live WhatsApp sender |
| **P2-T10** | SMS | Staging default OTP trigger | Staging | `smsQueue` document with `+919876543210` | Intercepted: `status="simulated_sent"`, `sim_msg91_*` |
| **P2-T11** | Webhook | Staging default outbox event | Staging | `N8N_WEBHOOK_URL="https://n8n.packzenblr.in"` | Intercepted: `status="simulated_delivered"` |
| **P2-T12** | Outbox | Worker batch with mixed channels | Staging | Outbox multi-channel event | Outbox completes with all channels simulated |
| **P2-T13** | Outbox | No dead-letter on simulated completion| Staging | Outbox event execution | Status moves to `completed`, not `dead_letter` |
| **P2-T14** | Crons | 24-Hour reminder cron in staging | Staging | Bookings due tomorrow | Reminders recorded as simulated, no emails sent |
| **P2-T15** | Crons | Lead nurture cron in staging | Staging | Stale leads | Follow-ups recorded as simulated, no emails sent |
| **P2-T16** | Security | PII masking in staging notification logs| Staging | Email `john.doe@company.com` | Log masks recipient `j***@company.com` |
| **P2-T17** | Prod Invariant| Production email passthrough | Production | `toEmail="customer@gmail.com"` | 100% passthrough, zero guard interception |
| **P2-T18** | Prod Invariant| Production WhatsApp passthrough | Production | `toPhone="+919876543210"` | 100% passthrough, zero guard interception |

---

## 9. Rollback & Fail-Safe Strategy

1. **Fail-Closed Default:** If environment resolution encounters an unhandled exception or missing configuration in staging, it defaults to **intercept & simulate** (`allowed: false`).
2. **Zero Blast Radius in Production:** If deployed to production, the very first check is:
   ```javascript
   if (projectId === FORBIDDEN_PRODUCTION_PROJECT) return { allowed: true };
   ```
   Ensuring zero production impact or accidental message suppression.
3. **Emergency Disarm / Arm:** The kill switch can be immediately toggled at runtime via environment variable or Cloud Secret without requiring code changes:
   - `STAGING_NOTIFICATION_KILL_SWITCH="true"` (forces kill switch on)
   - `STAGING_NOTIFICATION_KILL_SWITCH="false"` (permits allowlisted traffic)

---

## 10. Residual Risks & Pre-Deployment Checklist

Before deploying Phase 2 to `packzen-staging-3`:
1. **Secret Provisioning in Staging:** Ensure dummy or test secrets (`BREVO_API_KEY`, `WHATSAPP_ACCESS_TOKEN`, `MSG91_AUTHKEY`, `N8N_WEBHOOK_SECRET`) are provisioned via `scripts/pz-staging.js functions:secrets:set <KEY>`. Even though network calls are intercepted, Cloud Functions requires declared secrets to exist in Google Cloud Secret Manager for functions to deploy successfully.
2. **Phase 2 Implementation Authorization:** Do not implement Phase 2 until this specification is explicitly reviewed and approved.

---

## 11. Proposed Implementation Sequence

Upon user authorization:
1. **Step 2.1:** Create `functions/staging-notification-guard.js`.
2. **Step 2.2:** Wire guard into `brevo-client.js` and `notification-service.js`.
3. **Step 2.3:** Wire guard into `channel-whatsapp.js` and `channel-webhook.js`.
4. **Step 2.4:** Wire guard into `functions/index.js` (`sendSMS`).
5. **Step 2.5:** Create automated test suite `functions/test/staging-notification-guard.test.js` covering all 18 test cases.
6. **Step 2.6:** Run full functions regression suite (`npm --prefix functions test`) to verify 100% passing tests.
7. **Step 2.7:** Produce Phase 2 Implementation & Audit Report.
