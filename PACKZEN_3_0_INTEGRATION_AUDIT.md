# PACKZEN 3.0 — EXTERNAL INTEGRATION AUDIT

**Audit Date:** 2026-12-05  
**Scope:** Verification of Firebase, Razorpay, Google Maps, Brevo, MSG91, WhatsApp Cloud API, n8n, PWA Service Worker, and Android TWA integrations.

---

## 1. Integration Status Matrix

| Integration | Code & Config Status | Credential / Cloud Resource Status | Verification Outcome |
| --- | --- | --- | --- |
| **Firebase Hosting, Auth, Firestore, Functions & Storage** | Complete (`firebase.json`, `.firebaserc`, `firestore.rules`, `firestore.indexes.json`, `storage.rules`) | `packzen-e7539` exists (`firebase projects:list --non-interactive`); **`packzen-staging-3` does NOT exist** | `packzen-e7539` live; staging deploy blocked until `packzen-staging-3` + billing + secrets exist. |
| **Razorpay Payments & Webhooks** | Complete (`functions/move-payment.js`, `functions/catalog-payment.js`, `functions/balance-payment.js`, `functions/payment-refund.js`, `functions/payment-webhook.js`, `functions/payment-environment-guard.js`) | Production keys live on `packzen-e7539`; **Staging test keys (`rzp_test_*`) not yet provisioned** | Unit & concurrency suites pass (`test:payment-guard`, `r3-payments`, `move-payment`, `refund-flow`, `concurrency-security`). Live webhook round-trip on staging pending `packzen-staging-3`. |
| **Google Maps, Places & Distance Matrix** | Complete (`public/advisor-booking.js` duplicate script guard fixed, `functions/index.js` server distance checks) | API key bound per environment | Client syntax & quote security checks pass (`tests/test_booking_security.js`). |
| **Brevo Transactional Email** | Complete (`functions/notifications.js`, `functions/notification-service.js`, `functions/index.js` `BREVO_SECRETS` on `reconcileDeadLetterAlerts`, `functions/contact-config.js`) | Secret Manager key required in staging (`packzen-staging-3`); `support@packzenblr.in` mailbox provisioning required | `notifications.test.js` + `test:notification-guard` (25/25) pass. |
| **MSG91 SMS** | Complete (`functions/index.js` `sendMsg91SMS` with 15s HTTP timeout + `functions/scheduled-notifications.js` IST fix) | Secret Manager key & DLT templates required in staging | Mocked/unit tests pass (`notifications.test.js`). |
| **WhatsApp Cloud API & n8n** | Outbox event producers & retry/dead-letter worker complete (`functions/automation-producers.js`, `functions/automation-outbox.js`, `functions/automation-worker.js`) | **`adapter_pending`** — `WHATSAPP_*` / `N8N_*` secrets & live endpoints unprovisioned | `phase2c-automation.test.js` (17/17) & `concurrency-security.test.js` pass; live delivery unverified externally. |
| **PWA (`sw.js`, manifests, `Offline.html`)** | Complete (`public/sw.js`, `public/manifest.json`, `public/driver-manifest.json`, `public/Offline.html`, `public/leads-app/index.html`) | Web Hosting ready | `frontend-environment-resolver.test.js` (26/26) passes. |
| **Android Trusted Web Activity (TWA)** | **Not Implemented** (`Test-Path public\.well-known\assetlinks.json` = `False`, `Test-Path twa` = `False`) | Play Store signing SHA-256 fingerprint & TWA APK/AAB do not exist | **BLOCKED** — must generate TWA project and upload `public/.well-known/assetlinks.json` before Play Store launch. |
