# PACKZEN 3.0 — FINAL LAUNCH BLOCKERS

**Report Date:** 2026-12-06  
**Repository / Branch / HEAD:** `azharahmedm786-sketch/packzen-app` / `feature/unified-packzen3-seo-geo` / `bca0a195` (+ local uncommitted PackZen 3.0 sprint changes)

---

## 1. Local Codebase & Security Blockers Remaining

- **0 critical local code blockers remaining.**
  - All 3 previously open Firestore security cases (`B16`, `D15`, `O7`) are remediated and passing in `npm --prefix tests/rules test` (`0 failed, 0 known-open documented`).
  - All 75 backend test suites (`npm --prefix functions test`), V4 pricing/scenario/security suites (`tests/test_pricing.js`, `test_50_scenarios.js`, `test_booking_security.js`), deploy/payment/notification guards, and `106`-page internal link checks pass.
  - Headless Chrome responsive audit confirmed `0` overflow and `0` broken images across 25 page × viewport checks (`360x800` through `1920x1080`).

---

## 2. Critical Blockers Before Staging & Public Launch (External Infrastructure, Secrets & Device QA)

| Severity | Blocker Category | Exact Blocker Details & Impact | Verified Evidence | Required Owner / Action |
| --- | --- | --- | --- | --- |
| **CRITICAL (Staging & Launch Blocker)** | Staging Cloud Project & Billing | `packzen-staging-3` project does **not** exist in Firebase/GCP. Blaze billing, Firestore (Native), Storage bucket, and Firebase Auth authorized domains (`packzen-staging-3.web.app`, `packzen-staging-3.firebaseapp.com`, `staging.packzenblr.in`) are unprovisioned. | `firebase projects:list --non-interactive` returned only `packzen-e7539`. | Project / Infra Owner: provision `packzen-staging-3` via Console & link Blaze billing |
| **CRITICAL (Staging & Launch Blocker)** | Staging Secret Manager & Web App Keys | Required deploy-time secrets in `packzen-staging-3` (`RAZORPAY_KEY_ID` strictly `rzp_test_*`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, `COMPLETION_OTP_PEPPER`, `GOOGLE_MAPS_KEY`, `BREVO_API_KEY`, `BREVO_SENDER_EMAIL`, `BREVO_SENDER_NAME`, `MSG91_AUTHKEY`) and `ENV_CONFIGS.staging` client keys (`apiKey`, `appId`, `messagingSenderId`, `razorpayKey`) are unset. | `public/env-config.js` safely holds empty placeholders for `packzen-staging-3`; live cloud secrets unprovisioned. | Release / Infra Owner: create secrets & populate staging web config before staging checkout QA |
| **CRITICAL (Pre-Production Blocker)** | Git Consolidation & End-to-End Staging Validation | Local work lives on uncommitted `feature/unified-packzen3-seo-geo` (`182` working-tree paths: `127` modified, `55` untracked, `0` commits pushed), whereas `scripts/pz-release.js` requires clean Git state on `main` / `firebase-hosting-migration` and verified staging run. Interactive authenticated Razorpay test payment + webhook + refund flow cannot run until staging exists. | `git status --porcelain` shows `182` changes; `test:release` enforces clean Git + signed release key. | Release Owner: deploy & validate on `packzen-staging-3`, commit cleanly to release branch when approved |
| **HIGH (`adapter_pending`)** | Meta WhatsApp Cloud API & n8n External Endpoints | `exports.whatsappWebhook` and `functions/channel-whatsapp.js` are code-complete with fail-closed `503` when `WHATSAPP_*` / `N8N_*` secrets are absent. Live Meta Business webhook URL registration, verification token, access token, phone number ID, and n8n webhook URL are not yet attached. | `functions/index.js` & `phase2b-whatsapp.test.js` pass offline; live runtime secrets missing. | Business / Infra Owner: configure `WHATSAPP_*` and `N8N_*` runtime env / secrets |
| **HIGH (Operational Blocker)** | Official Support Mailbox & Email DNS | Codebase routes support links and emails to `support@packzenblr.in` (`functions/contact-config.js`, `public/env-config.js`), and uses `BREVO_SENDER_EMAIL`, but domain MX, Zoho Mail inbox routing, SPF, DKIM, and DMARC verification live outside the repository. | Workspace grep/tests verify `support@packzenblr.in`; external DNS/inbox unverified. | Domain / Business Owner: verify `support@packzenblr.in` inbox & DNS TXT/MX records |
| **HIGH (Conditional / Play Store Blocker)** | Android TWA & Physical Mobile Hardware QA | `adb devices` reported `0` attached Android devices/emulators, and no Play Store TWA wrapper (`twa/`) or `public/.well-known/assetlinks.json` is configured. Physical touch/gesture QA and TWA packaging are blocked until Android SDK / hardware + signing fingerprint are available. | `adb devices` empty; `assetlinks.json` absent (`False`). | Mobile / Release Owner: execute device QA and generate `assetlinks.json` + TWA if launching on Play Store |

---

## 3. Staging Provisioning Checklist (Ready to Execute Immediately — Do Not Mutate Prod)

1. **Create & Link `packzen-staging-3`:** `firebase projects:create packzen-staging-3` (and attach Blaze billing + initialize Firestore Native mode & Storage in `asia-south1`).
2. **Add Staging Auth Domains:** Enable Email/Password + Google Auth and whitelist `packzen-staging-3.web.app`, `packzen-staging-3.firebaseapp.com`, and `staging.packzenblr.in`.
3. **Provision 9 Active Staging Secrets (STRICTLY Test Credentials):**
   - `RAZORPAY_KEY_ID` = `rzp_test_...` (NEVER `rzp_live_*`)
   - `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, `COMPLETION_OTP_PEPPER`, `GOOGLE_MAPS_KEY`, `BREVO_API_KEY`, `BREVO_SENDER_EMAIL`, `BREVO_SENDER_NAME`, `MSG91_AUTHKEY`
   - Optional runtime staging vars: `PACKZEN_STAGING_NOTIFY_ALLOWLIST`, `WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_APP_SECRET`, `N8N_WEBHOOK_URL`, `N8N_WEBHOOK_SECRET`
4. **Update Staging Client Config:** Populate `ENV_CONFIGS.staging` (`apiKey`, `appId`, `messagingSenderId`, `razorpayKey` `rzp_test_*`, `googleMapsKey`) in `public/env-config.js`.
5. **Deploy ONLY via Staging Guard:** `node scripts/pz-staging.js deploy --only firestore,functions,hosting,storage`.

---

## 4. Final Launch Verdict

**`BLOCKED — CRITICAL FIXES REMAIN`**

- **Reason:** Local application code, security hardening (`B16`, `D15`, `O7`), 53-item pricing centralization, isolated Digital visual theme, and automated verification suites are **complete and passing**. However, **staging deployment and live launch are blocked by unprovisioned external dependencies**: `packzen-staging-3` does not exist in Firebase/GCP, staging Secret Manager keys and client config keys are not yet populated, `WHATSAPP_*`/`N8N_*`/Zoho DNS remain external, live authenticated staging checkout could not run, and physical Android device / TWA verification has `0` attached devices.
