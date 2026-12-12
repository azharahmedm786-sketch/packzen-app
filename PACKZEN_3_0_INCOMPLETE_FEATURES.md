# PACKZEN 3.0 — INCOMPLETE FEATURES & EXTERNAL BLOCKERS

**Audit Date:** 2026-12-05  
**Rule Applied:** Any feature missing code, external credentials, live infrastructure, or mandatory hardware/browser verification is explicitly marked incomplete or blocked.

---

## 1. Incomplete Features / Unbuilt Scope

### 1.1 Android Trusted Web Activity (TWA) & Play Store Readiness
- **Status:** **INCOMPLETE / NOT IMPLEMENTED**
- **Evidence:**
  - `Test-Path public\.well-known\assetlinks.json` returned `False`.
  - `Test-Path twa` returned `False`; repository root contains no Android/Bubblewrap/Gradle project.
  - While `firebase.json` includes `!**/.well-known/**` in `hosting.ignore` and PWA manifests (`public/manifest.json`, `public/driver-manifest.json`) exist, the Android TWA wrapper, Play Store signing key SHA-256 fingerprint, and `.well-known/assetlinks.json` verification file do not exist.
- **Impact:** PackZen 3.0 is web/PWA-capable on mobile browsers, **not** packaged or verified for Google Play Store distribution as an Android TWA app.

### 1.2 Live Visual & Responsive Device QA
- **Status:** **UNVERIFIED / BLOCKED ON ENVIRONMENT**
- **Evidence:**
  - Chrome DevTools MCP could not attach (`C:\Users\Azhar\AppData\Local\Google\Chrome\User Data\DevToolsActivePort` missing).
  - Playwright is not installed in Python, and `adb devices` reported zero connected Android devices or emulators.
- **Impact:** Static HTML/JS checks, manifest checks, and internal link scans (0 missing links across 106 HTML files) passed, **but** live visual layout rendering across `360x800`, `390x844`, `430x932`, `768x1024`, `1366x768`, and `1920x1080` remains unverified.

---

## 2. External Infrastructure & Secret Dependencies (`adapter_pending`)

### 2.1 Firebase Staging Project (`packzen-staging-3`)
- **Status:** **NOT PROVISIONED (`BLOCKED` before staging deploy)**
- **Evidence:** `firebase projects:list --non-interactive` returned `1 project(s) total`: `packzen-e7539` only.
- **Missing Resources:**
  - GCP/Firebase project `packzen-staging-3`
  - Blaze billing attachment (required for Cloud Functions)
  - Secret Manager entries in `packzen-staging-3` (Razorpay test keys `rzp_test_*`, webhook secret, Brevo API key, MSG91 authkey, Google Maps server key, `PACKZEN_STAGING_NOTIFY_ALLOWLIST`)
  - Firebase Auth authorized domains (`packzen-staging-3.web.app`, `packzen-staging-3.firebaseapp.com`, `staging.packzenblr.in`)

### 2.2 WhatsApp Cloud API & n8n Automation Webhooks
- **Status:** **`adapter_pending` (External Credentials Unprovisioned)**
- **Evidence:** Outbox architecture (`functions/automation-outbox.js`, `functions/automation-producers.js`, `functions/automation-worker.js`) is implemented and tested (`phase2c-automation.test.js`: 17/17 pass), **however** production/staging `WHATSAPP_*` and `N8N_*` secrets are not provisioned/verified in an active Cloud environment.
- **Impact:** Transactional email (Brevo) and SMS (MSG91) handlers are implemented with fail-safe timeout handling; WhatsApp Cloud API / n8n webhook deliveries require live credentials and endpoint configuration to activate.

### 2.3 Official Support Email Mailbox (`support@packzenblr.in`)
- **Status:** **Code Centralized, Mailbox Provisioning External**
- **Evidence:** Customer-facing email references across 54 HTML pages and server notifications now resolve via central contact config (`functions/contact-config.js` and `public/env-config.js` -> `support@packzenblr.in`), while legacy owner allowlist emails (`OWNER_EMAILS`) in internal RBAC/test guards remain intact as required.
- **Required Action:** Ensure `support@packzenblr.in` MX/DKIM/SPF records and inbox routing (or alias) are active on your domain DNS & mail host before public launch. If you choose a different support address later, update only `functions/contact-config.js` and `public/env-config.js` (`getContactConfig()`).

---

## 3. Summary
- **Local codebase gaps resolved in this sprint:** 0 critical code blockers remain inside the repository codebase itself (all 74 backend test suites, pricing scenarios, guard scripts, and internal link scans pass).
- **Remaining launch blockers:** Staging GCP project provisioning (`packzen-staging-3`), staging/live external secrets (WhatsApp/n8n/Brevo/MSG91/Razorpay test), live headless/device responsive QA, official `support@packzenblr.in` mailbox activation, and Android TWA build + `assetlinks.json` (if Play Store TWA launch is in Day-1 scope).
