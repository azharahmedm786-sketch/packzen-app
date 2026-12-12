# PACKZEN 3.0 — EMAIL & NOTIFICATION AUDIT

**Audit Date:** 2026-12-05  
**Scope:** Transactional email (Brevo), SMS (MSG91), scheduled reminders, outbox-driven notifications, staging notification isolation, and follow-up lookups across `functions/notifications.js`, `functions/notification-service.js`, `functions/scheduled-notifications.js`, `functions/growth.js`, `functions/index.js`, and `functions/contact-config.js`.

---

## 1. Notification Channel Architecture

| Channel | Implementation Module | Secret / Env Dependencies | Isolation & Reliability Controls |
| --- | --- | --- | --- |
| **Transactional Email (Brevo)** | `functions/notifications.js`, `functions/notification-service.js`, `functions/index.js` | `BREVO_SECRETS` (Secret Manager) | `reconcileDeadLetterAlerts` updated to bind `BREVO_SECRETS`; sender/reply contact centralized via `functions/contact-config.js` (`support@packzenblr.in`); staging guard intercepts unallowlisted recipients (`test:notification-guard`: 25/25 pass). |
| **SMS (MSG91)** | `functions/index.js` (`sendMsg91SMS`) | `MSG91` authkey / template IDs | Added 15s request timeout (`timeout`) to prevent hanging Cloud Function invocations on upstream stalls. |
| **Scheduled Reminders** | `functions/scheduled-notifications.js` | Firestore `bookings`, Brevo / MSG91 | Fixed `tomorrowStr` computation to Indian Standard Time (`UTC+05:30`) so late-evening IST triggers do not shift target date by 1 day. |
| **Booking Confirmation Deduplication** | `functions/notifications.js` | `onBookingCreatedNotify` | Skips duplicate `booking_confirmed` trigger when `b.confirmedVia` is already populated (e.g., confirmed during payment capture). |
| **Post-Service Follow-Ups** | `functions/growth.js` | `followUpEmailFor` | Added fallback lookup to `users/{customerUid}.email` when booking document lacks an explicit customer email field. |
| **WhatsApp Cloud API & n8n** | `functions/automation-worker.js`, `functions/automation-outbox.js`, `functions/automation-producers.js` | `WHATSAPP_*`, `N8N_*` (**unprovisioned**) | Outbox event emission and bounded retry/dead-letter logic tested (`phase2c-automation.test.js`: 17/17 pass); live external dispatch remains `adapter_pending` until credentials are provisioned. |

---

## 2. Automated Verification Summary
- `functions/test/staging-notification-guard.test.js` (`test:notification-guard`): **25 passed, 0 failed** (staging isolation, allowlist enforcement, PII masking in logs, URL query-string redaction).
- `functions/test/notifications.test.js`: **PASS (exit 0)**.
- `functions/test/phase2c-automation.test.js`: **17 passed, 0 failed**.
- `functions/test/automation-outbox.test.js`: **PASS (exit 0)**.

---

## 3. Pre-Launch Operational Checklist
1. Confirm `support@packzenblr.in` mailbox + SPF/DKIM/DMARC records on domain DNS.
2. Provision staging `PACKZEN_STAGING_NOTIFY_ALLOWLIST` and test Brevo/MSG91 secrets in `packzen-staging-3` before enabling staging smoke sends.
3. Verify live Brevo API key, MSG91 templates, WhatsApp Cloud API tokens, and n8n webhook URLs in the target environment.
