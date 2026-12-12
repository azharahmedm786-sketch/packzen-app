# PACKZEN — EXISTING PRODUCTION AUDIT (`packzen-e7539`)

**Audit Date:** 2026-12-11  
**Mode:** Strictly Read-Only Production Audit (Zero production modifications, zero deploys, zero secret values read)  
**Target Production Project:** `packzen-e7539` (Project Number `270978358338`)  
**Workspace Audited:** `feature/unified-packzen3-seo-geo` @ `bca0a195` (`237` dirty/untracked Git status entries preserved)

---

## 1. Executive Audit Summary

The existing production project **`packzen-e7539`** already runs **`87` Cloud Functions (`nodejs22`, `asia-south1`)**, Hosting (`packzen-e7539.web.app` / `packzenblr.in`), Native Cloud Firestore `(default)`, Firebase Auth/Storage, and **all `9` required core Secret Manager secrets** (`RAZORPAY_*`, `COMPLETION_OTP_PEPPER`, `GOOGLE_MAPS_KEY`, `BREVO_*`, `MSG91_AUTHKEY`).

All newly built unified capabilities (**Internal Booking Manager**, **Partner ID `PZP-YYYY-XXXXXX` & Commission System**, **Owner Ecosystem Command Center**, **Central Pricing Config**, **Packing & V4.2.0 Sync**, and **Digital Customer Portal**) are designed cleanly as additive, backward-compatible extensions on top of **`packzen-e7539`** with **zero new Firebase projects, zero duplicate databases, zero dropped backup functions, and zero new fixed monthly SaaS costs**.

**Final Verdict:** **CONDITIONAL GO — HOLD PRODUCTION DEPLOYMENT UNTIL PRE-RELEASE GATES COMPLETE** (see exact release gates & owner actions below).

---

## 2. Production Audit Findings by Domain

| Domain | Verified Production Evidence (`packzen-e7539`) | Status |
|---|---|---|
| **Cloud Functions** | `87` active `gcfv1` functions in `asia-south1`, `nodejs22`, service account `packzen-e7539@appspot.gserviceaccount.com` (incl. `19` Cloud Scheduler cron triggers) | **REUSABLE / ACTIVE** |
| **Secret Manager** | `9/9` core secrets `ENABLED`: `RAZORPAY_KEY_ID@v2`, `RAZORPAY_KEY_SECRET@v2`, `RAZORPAY_WEBHOOK_SECRET@v7`, `COMPLETION_OTP_PEPPER@v1`, `GOOGLE_MAPS_KEY@v2`, `BREVO_API_KEY@v1`, `BREVO_SENDER_EMAIL@v1`, `BREVO_SENDER_NAME@v1`, `MSG91_AUTHKEY@v1` | **READY (NO SECRET CHANGES NEEDED)** |
| **Deferred Channels (n8n / WhatsApp)** | `7` optional secrets return HTTP `404` on `packzen-e7539` (`N8N_WEBHOOK_URL`, `N8N_WEBHOOK_SECRET`, `WHATSAPP_*`). Adapters use lazy `process.env` readers so Functions deploy stays unblocked and channels stay fail-closed | **FAIL-CLOSED / DEFERRED** |
| **Firestore Database & Indexes** | Native `STANDARD` `(default)` database with `17` deployed composite indexes (`11` match `firestore.indexes.json`; `18` new local indexes needed; `6` prod-only indexes identified for preservation review) | **COMPATIBLE (INDEX DIFF REVIEW REQUIRED)** |
| **Firestore Security Rules** | `firestore.rules` preserves 100% of `firestore.rules.prod_backup`'s `47` rule matches (`0` dropped) plus `51` hardened/unified rule matches (`98` total) | **BACKWARD COMPATIBLE** |
| **Hosting & Client Config** | `packzen-e7539.web.app` + `1` Web app + `2` Android apps registered; `ENV_CONFIGS.production` configures `rzp_live_*`, Maps key, & `asia-south1-packzen-e7539.cloudfunctions.net` (`appCheckRecaptchaV3SiteKey` is `""`) | **READY (`106` HTML pages, `0` missing scripts)** |
| **Release Orchestrator Gate** | `~/.packzen/packzen_release_key.pem` & rollback assets (`firebase.rollback.json`, `firestore.rules.prod_backup`, `functions_prod_backup/`) verified present. Blocked today only by dirty Git tree (`237` paths) and branch (`feature/unified-packzen3-seo-geo` vs `main`/`firebase-hosting-migration`) | **ENFORCED BY `pz-release.js`** |

---

## 3. Verified Local Automated Tests (Run Directly in This Audit)

| Suite / Verification | Command | Observed Result |
|---|---|---|
| Cloud Functions Chained Suite (`78` suites) | `npm --prefix functions test` | **PASS (`78/78`, exit `0`)** — incl. `partner-management.test.js` (`11/11`) & `internal-booking.test.js` (`9/9`) |
| Firestore Emulator Rules & Integration | `npm --prefix tests/rules test` | **PASS (exit `0`)** — `212/212` `firestore.rules.test.mjs` (`P1`–`P10` incl.), `39/39` `phase1-unified-security.test.mjs`, `10/10` `persistence-emulator.test.mjs`, `11/11` `submitlead-integration.test.mjs` |
| Root Pricing, Scenarios & Security | `node tests/test_pricing.js`, `test_50_scenarios.js`, `test_booking_security.js` | **PASS (exit `0`)** — `384` quote scenarios & tamper guards |
| Syntax & Local Script Ref Checks | `node -c` across backend/frontend JS + HTML scan | **PASS (`106` HTML files, `0` missing local scripts)** |
| **Not Verified Locally (Live External/Browser)** | Staging/Prod Chrome interactive QA & live external API roundtrips | **REQUIRES STAGING E2E (`PZ-021`) BEFORE PROD RELEASE** |

---

## 4. Incremental Cost Impact

Reusing `packzen-e7539` introduces **\$0 additional fixed monthly subscriptions** (no duplicate Firebase project billing, no new SaaS services activated, `0` additional cron schedulers beyond the `19` already running in `packzen-e7539`, and fail-closed WhatsApp/n8n remain disabled). Only standard Blaze pay-as-you-go metering applies for ~23 newly added on-demand callables, `18` small composite indexes, and optional staff uploads to `/booking-docs/`.

---

## 5. Exact Owner Actions Required Before Production Release

1. **Staging Smoke Validation (Recommended First):** Populate staging credentials on `packzen-staging-3` or authorize final release testing cleanly without altering `packzen-e7539` live traffic.
2. **Production Index Preservation Decision:** Decide whether to merge the `6` prod-only composite indexes (notably `bookings (driverUid, status, createdAt)` and `invoices (customerUid, createdAt)`) into `firestore.indexes.json` so `firebase deploy --only firestore:indexes` does not remove them.
3. **Policy Sign-offs:** Confirm live `tax.gstEnabled` / `gstPercent` (`PZ-014`), legal wording for `₹10,000` damage cover (`PZ-015`), Zoho `support@packzenblr.in` DNS (`PZ-016`), and optional reCAPTCHA v3 App Check site key (`ENV_CONFIGS.production.appCheckRecaptchaV3SiteKey`).
4. **Git Consolidation & Release Approval:** Authorize cleaning/committing the validated changes (`237` status paths), merging into `main` (or `firebase-hosting-migration`), pushing to `origin`, and executing `node scripts/pz-release.js --confirm-production-release=packzen-e7539`.
