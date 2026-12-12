# PACKZEN 3.0 — OWNER DECISIONS & STAGING / PRODUCTION CHECKLIST

**Branch:** `feature/unified-packzen3-seo-geo` (`bca0a195`)  
**Staging Project:** `packzen-staging-3` (`https://packzen-staging-3.web.app` — Hosting & Firestore Rules live)  
**Production Project:** `packzen-e7539` (UNTOUCHED — DO NOT DEPLOY WITHOUT OWNER SIGN-OFF & SECRET-BACKED STAGING E2E VERIFICATION)

---

## 1. Secret Manager Status on `packzen-staging-3` & Safe Owner Setup Checklist

Verified via `gcloud secrets describe --project=packzen-staging-3`: **All 16 secrets are currently `MISSING`** (9 core mandatory + 7 automation/WhatsApp optional/deferred). Never copy production secrets into staging; use Razorpay **Test Mode (`rzp_test_*`)** only.

### Mandatory Secrets Before Staging Cloud Functions Deploy
Run safely (passing values interactively, never committing or echoing secret values):
1. `firebase functions:secrets:set RAZORPAY_KEY_ID --project packzen-staging-3` (`rzp_test_*` ONLY)
2. `firebase functions:secrets:set RAZORPAY_KEY_SECRET --project packzen-staging-3`
3. `firebase functions:secrets:set RAZORPAY_WEBHOOK_SECRET --project packzen-staging-3`
4. `firebase functions:secrets:set COMPLETION_OTP_PEPPER --project packzen-staging-3` (fresh random 32+ char staging string)
5. `firebase functions:secrets:set GOOGLE_MAPS_KEY --project packzen-staging-3` (restricted staging key)
6. `firebase functions:secrets:set BREVO_API_KEY --project packzen-staging-3`
7. `firebase functions:secrets:set BREVO_SENDER_EMAIL --project packzen-staging-3`
8. `firebase functions:secrets:set BREVO_SENDER_NAME --project packzen-staging-3`
9. `firebase functions:secrets:set MSG91_AUTHKEY --project packzen-staging-3` (test/sandbox key if SMS test needed)

### Deferred Automation / WhatsApp Secrets (Keep Disabled Until Tested)
- `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_BUSINESS_ACCOUNT_ID`, `WHATSAPP_WEBHOOK_VERIFY_TOKEN`, `WHATSAPP_APP_SECRET`, `N8N_WEBHOOK_URL`, `N8N_WEBHOOK_SECRET`.

### Staging Deployment Command After Secrets Are Set
```powershell
$env:GCLOUD_PROJECT="packzen-staging-3"
npx firebase deploy --only functions,hosting,firestore:rules --project packzen-staging-3 --non-interactive
```
*(Note: On Windows, `scripts/pz-staging.js` L438 calls `spawnSync("npx", { shell: false })`, which exits without spawning `npx.cmd`; update that helper or deploy with explicit `--project packzen-staging-3` where `guard-staging-deploy.js` still enforces target isolation.)*

---

## 2. Commercial & Policy Sign-Off Required from Owner

1. **Packing & GST Rate Activation in Admin (`system_config/pricing`):**
   - Standalone packing (`₹1,200 / ₹1,800 / ₹2,400 / ₹3,600 + ₹60/carton`) is built GST-exclusive. Currently default config keeps `tax.gstEnabled: false, tax.gstPercent: 0` so no unapproved GST percentage is hardcoded.
   - **Action:** Log into Admin Control Center (`/admin.html`), check `#pc_gstEnabled`, set your accountant-approved GST `%` in `#pc_gstPercent` (e.g., `18`), and click **Save & Publish Live Pricing** so staging + checkout automatically itemize exact GST.
2. **`₹10,000` Damage Cover Policy Confirmation (`public/legal/refund.html` & `terms.html`):**
   - Written terms in `legal/refund.html` ("Damage & Goods Claims", 24h photo reporting, market replacement cap `up to ₹10,000 per booking`, customer-packed items excluded) were harmonized with `terms.html`, and `"additional insurance"` wording was removed.
   - **Action:** Explicitly approve retaining the `up to ₹10,000 per booking` damage-cover policy backed by PackZen reserves/operations before production, OR direct its removal prior to launch.
3. **Post-Secret Staging E2E Sign-Off:**
   - Once secrets are loaded and Staging Functions deployed, verify in Chrome: Admin sign-in & live pricing save propagation (`₹1,200` -> updated tariff), Razorpay `rzp_test_*` advance/full checkout & webhook reconciliation, and `submitLead` end-to-end delivery before authorizing `packzen-e7539` production promotion.
