# PACKZEN — UNIFIED IMPLEMENTATION TRACKER

**Repository:** `azharahmedm786-sketch/packzen-app` (`feature/unified-packzen3-seo-geo` @ `bca0a195`)  
**Staging Target:** `packzen-staging-3` (`https://packzen-staging-3.web.app`)  
**Production Target:** `packzen-e7539` (LOCKED — Requires Staging E2E Sign-Off & Explicit Owner Approval)  
**Tracker Baseline Date:** 2026-12-10  

### Status Legend
- **`DONE`** — Verified in code + tests/CLI on target environment
- **`READY`** — Engineering task ready to execute upon Day-1 plan approval
- **`BLOCKED BY CREDENTIALS`** — Waiting on Secret Manager / external API keys (`packzen-staging-3`)
- **`BLOCKED BY OWNER`** — Waiting on commercial/legal decision, DNS setup, or hardware
- **`DEFERRED`** — Intentionally staged post-Day-1 core launch, kept fail-closed

---

## Sprint 0 — Core Blockers & Staging Activation (`P0`)

| ID | Task | Owner | Exact Files / Target | Dependencies | Acceptance Criteria | Status |
|---|---|---|---|---|---|---|
| **PZ-001** | Provision Staging Core Secrets (`9` secrets) in GCP Secret Manager | **Owner** | `packzen-staging-3` Secret Manager (`RAZORPAY_KEY_ID` `rzp_test_*`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, `COMPLETION_OTP_PEPPER`, `GOOGLE_MAPS_KEY`, `BREVO_API_KEY`, `BREVO_SENDER_EMAIL`, `BREVO_SENDER_NAME`, `MSG91_AUTHKEY`) | None | `firebase functions:secrets:describe` exits `0` for all `9`; zero `rzp_live_*` in staging | **`BLOCKED BY CREDENTIALS`** |
| **PZ-002** | Fix Windows `npx` spawn issue in staging deploy wrapper | Release Lead | `scripts/pz-staging.js` (resolved `firebase.js`/`npx-cli.js` via `process.execPath`, `shell: false`, explicit `status: null` error handling) | Plan approval | `node -c scripts/pz-staging.js`, `test:staging-wrapper` (`20/20`), `test:guard` (`25/25`), real Win32 CLI `--version` (`0`) pass | **`DONE`** |
| **PZ-003** | Populate staging client test keys (`razorpayKey` `rzp_test_*`, restricted `googleMapsKey`) | **Owner** / Release Lead | `public/env-config.js` (`ENV_CONFIGS.staging` only) | **PZ-001** | `test:frontend-env` (`26/26`) passes; staging checkout widget loads test mode cleanly | **`BLOCKED BY CREDENTIALS`** |
| **PZ-004** | Deploy all `57` Cloud Functions to `packzen-staging-3` | Release Lead | `functions/` -> `--project packzen-staging-3` | **PZ-001**, **PZ-002** | `firebase functions:list --project packzen-staging-3` lists all functions with `0` errors | **`BLOCKED BY CREDENTIALS`** |

---

## Sprint 1 — Frontend & Central Admin Unification (`P1`)

| ID | Task | Owner | Exact Files / Target | Dependencies | Acceptance Criteria | Status |
|---|---|---|---|---|---|---|
| **PZ-005** | Eliminate duplicate/stale portal mirrors (`public/pages/advisor/*`, `public/pages/partner/*`) | Frontend Engineer | Converted all `16` files in `public/pages/advisor/` & `public/pages/partner/` to canonical `noindex` redirects -> root `/advisor.html` & `/partner*.html` | Plan approval | Zero HTML references to `js/dashboards/partner.js` (`deliveryOtp`), `js/core/pricing-engine-v2.js`, or `js/config/`; `ui-stage2`, `csp-integrity`, `seo-aeo` pass | **`DONE`** |
| **PZ-006** | Clean stray non-public root artifacts during release commit prep | Release Lead | `env-config.js` (root), `parcel1.html`, `olidate website files under public`, `t ===== PACKZEN ...`, `t \`n--- Recent ...` | Pre-commit cleanup gate | Safely outside `public/` Hosting root; deferred to approved release commit so zero existing work/dirty paths are deleted mid-sprint | **`DEFERRED`** *(preserve dirty tree)* |
| **PZ-007** | Remove retired `#sectionParcel` tab from Admin UI | Frontend Engineer | `public/admin.html` (removed `#sectionParcel` nav/section/`loadParcelBookings`; kept `#filterType` `"Parcels (old)"` for historical `bookings`) | **PZ-005** | Admin sidebar shows active PackZen divisions cleanly; zero `parcelBookings` dead UI queries | **`DONE`** |
| **PZ-008** | Wire unified backend callables into `public/admin-ecosystem.js` | Frontend + Backend | `public/admin-ecosystem.js`, `functions/unified-command.js`, `functions/analytics-engine.js`, `functions/index.js` | **PZ-004** | Owner Overview Action Stream (`adminGetOwnerActionStream` + `adminGetExecutiveOverview`) and Analytics BI (`adminGetAnalyticsReport`) live-synced cleanly in `admin-ecosystem.js`; `phase4b`/`4e` tests pass | **`DONE`** *(live staging run awaits PZ-004)* |
| **PZ-009** | Route `admin-ecosystem.js` ledger/partner/lead/prospect writes through server transactions | Backend + Security | `public/admin-ecosystem.js`, `functions/unified-command.js`, `functions/index.js` | **PZ-008** | Added `adminRecordLedgerEntry`, `adminUpsertServicePartner`, `adminUpdateLeadEcosystem` (with `workflow_history` audit), `adminAddProspect`; removed direct client Firestore mutations & fake local writes; `phase4b` 5/5 + `business-ecosystem` 7/7 pass | **`DONE`** |
| **PZ-010** | Consolidate email templates & remove duplicate `notification-service.local.js` | Backend Engineer | `functions/automation-dispatcher.js`, `functions/email-templates.js`, `functions/notification-service.local.js` | Plan approval | `automation-dispatcher.js` shares `email-templates.js` (`renderShell` + `TEMPLATES`), `notification-service.local.js` marked `@deprecated`; `phase2a` 14/14 + `notifications` 8/8 pass | **`DONE`** |
| **PZ-011** | Stamp explicit `division` field consistently across booking/lead/project producers | Backend Engineer | `functions/index.js`, `functions/catalog-booking.js`, `functions/leads.js`, `functions/unified-models.js` | Plan approval | Every new `bookings`, `leads`, `projects`, and `ledger` document stores normalized `division` field; handler & sync suites pass | **`DONE`** |
| **PZ-012** | Build customer-facing read-only Digital project milestone status view | Frontend + Backend | `functions/digital-projects.js` (`getCustomerDigitalProjects`), `functions/index.js`, `public/index.html` (`#digitalProjectsList`), `public/script.js` (`loadUserDigitalProjects`), `functions/test/phase3-digital-projects.test.js` | **PZ-008** | Authenticated customers view their own sanitized Digital project milestones, payment balance, and delivery links without leaking other clients or internal ledger data (`phase3-digital-projects` 22/22 + `ui-stage2` 12/12 pass) | **`DONE`** *(live staging run awaits PZ-004)* |

---

## Sprint 2 — Security Hardening, App Check & Trust Closure (`P1/P2`)

| ID | Task | Owner | Exact Files / Target | Dependencies | Acceptance Criteria | Status |
|---|---|---|---|---|---|---|
| **PZ-013** | Provision Firebase App Check (reCAPTCHA v3 site keys) in monitoring mode | Owner + Security | `public/env-config.js` (`production` & `staging`), Firebase Console App Check | **PZ-004** | `firebase-config.js` initializes App Check without blocking legitimate traffic in staging QA | **`BLOCKED BY OWNER`** |
| **PZ-014** | Owner confirms & activates `tax.gstEnabled` / `tax.gstPercent` in staging Admin | **Owner** | `/admin.html#sectionPricing` -> `system_config/pricing` | **PZ-004** | Saved GST `%` writes `pricing_history` diff and itemizes tax in calculator + checkout + Razorpay order | **`BLOCKED BY OWNER`** |
| **PZ-015** | Owner approves or instructs removal of `up to ₹10,000` damage cover claim | **Owner** | `public/legal/refund.html`, `public/legal/terms.html` | Plan approval | Legal copy matches exact operational liability policy | **`BLOCKED BY OWNER`** |
| **PZ-016** | Verify `support@packzenblr.in` Zoho Mail inbox & DNS (MX, SPF, DKIM, DMARC) | **Owner** | Domain DNS + Zoho Mail | None | Test email sent & received cleanly at `support@packzenblr.in` without SPF/DKIM fail | **`BLOCKED BY OWNER`** |

---

## Sprint 3 — Automation & External Channels: n8n & WhatsApp (`P2`, Deferred Phase Allowed)

| ID | Task | Owner | Exact Files / Target | Dependencies | Acceptance Criteria | Status |
|---|---|---|---|---|---|---|
| **PZ-017** | Convert `N8N_SECRETS` & `WHATSAPP_SECRETS` to `defineSecret` & bind to `processOutboxQueue` | Integrations Engineer | `functions/channel-webhook.js`, `functions/channel-whatsapp.js`, `functions/index.js:1377-1390` | Secret Manager keys provisioned (**PZ-019**, **PZ-020**) | Secrets inject cleanly in runtime; missing secrets still fail cleanly in unit tests | **`DEFERRED`** *(until creds ready)* |
| **PZ-018** | Enable `{ includeWebhook: true }` + update `booking.created` / `booking.assigned` / `booking.completed` `targetChannels` + remove dead `notifyOwner()` | Integrations Engineer | `functions/index.js:1383`, `functions/automation-producers.js`, `public/script.js:2005-2025` | **PZ-017** | Outbox dispatches signed HMAC payloads to n8n for booking lifecycle events without duplicate emails | **`DEFERRED`** |
| **PZ-019** | Provision `N8N_WEBHOOK_URL` + `N8N_WEBHOOK_SECRET` on staging & deploy `new-booking`, `driver-assigned`, `booking-completed` on Railway n8n | **Owner** + Integrations | Railway n8n + `packzen-staging-3` Secret Manager + `STAGING_ALLOWED_WEBHOOK_HOSTS` | **PZ-018** | Real staging booking triggers Railway workflow verifying `X-PackZen-Signature` (`v1=...`) and 5-min timestamp drift | **`DEFERRED`** |
| **PZ-020** | Provision Meta `WHATSAPP_*` credentials & approve templates; register `whatsappWebhook` URL | **Owner** + Integrations | Meta Business Portal + `packzen-staging-3` Secret Manager | Meta WABA approval | Allowlisted test phone receives template & `STOP` opt-out updates `whatsapp_opt_outs` | **`DEFERRED`** |

---

## Sprint 4 — Staging E2E, Mobile/TWA QA & Production Launch Gate (`P0/P3`)

| ID | Task | Owner | Exact Files / Target | Dependencies | Acceptance Criteria | Status |
|---|---|---|---|---|---|---|
| **PZ-021** | Live Staging E2E Suite (Auth, Admin Pricing, Logistics Razorpay `rzp_test_*` + Webhook + Cash-Excluded Refund, Home Services, Digital, Chatbot) | QA Engineer | `https://packzen-staging-3.web.app` + staging Functions | **PZ-003**, **PZ-004**, **PZ-014** | Recorded evidence of passing live E2E flows across all 3 divisions in staging Firestore & Chrome | **`BLOCKED BY CREDENTIALS`** |
| **PZ-022** | Android TWA Wrapper + `.well-known/assetlinks.json` + Physical Android Device QA | Mobile/QA Engineer | `twa/` (`@bubblewrap/core`), `public/.well-known/assetlinks.json`, physical/emulator Android | Android SDK + release SHA-256 + ADB device | TWA installs cleanly with verified Digital Asset Links, zero browser URL bar, login/booking/back-nav verified | **`BLOCKED BY OWNER`** |
| **PZ-023** | Clean Git consolidation, database index/rule pruning (M3 audit), and `pz-release.js` gate | Release Lead | Git release branch + `firestore.rules` + `tests/` | **PZ-005..012**, **PZ-021** | Clean working tree, `npm --prefix functions test`, `npm --prefix tests/rules test`, `test:release` (`58/58`) green | **`READY`** *(after staging)* |
| **PZ-024** | Production Deployment (`packzen-e7539`) | **Owner** + Release Lead | `packzen-e7539` (with `functions_prod_backup` & `firestore.rules.prod_backup` verified) | **PZ-021**, **PZ-023**, **Explicit Owner Approval** | Production smoke verification green; rollback runbook tested | **`BLOCKED BY OWNER`** |
| **PZ-025** | Internal Business Booking Manager (`+ CREATE NEW BOOKING`, 3 divisions, items, PDF quote, attachments, append-only payments, audit logs, KPI dashboard, CSV/Excel) | Engineering | `functions/internal-booking.js`, `functions/index.js`, `storage.rules`, `public/admin-booking-manager.js`, `public/admin.html`, `functions/test/internal-booking.test.js` | **PZ-004** *(for live staging deploy)* | Unit tests (`8/8`), rules (`211/211`), `npm --prefix functions test` pass | **`DONE`** *(live staging deploy awaits PZ-004)* |
| **PZ-026** | Unique Partner ID (`PZP-YYYY-XXXXXX`), Attribution, Commission Lifecycle, Payouts & Partner Portal Isolation | Engineering | `functions/partner-management.js`, `functions/partner-review.js`, `functions/index.js`, `functions/catalog-booking.js`, `public/admin-partner-manager.js`, `public/partner.js`, `public/script.js`, `firestore.rules`, `firestore.indexes.json` | **PZ-004** *(for live staging deploy)* | Unit tests (`10/10`), `partners.test.js` (`6/6`), rules `P1`–`P9` pass | **`DONE`** *(live staging deploy awaits PZ-004)* |
