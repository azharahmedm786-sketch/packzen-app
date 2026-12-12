# PACKZEN 3.0 — FINAL PRODUCTION DEPLOYMENT CHECKLIST (`packzen-e7539` ONLY)

**Target Project:** `packzen-e7539` (`https://packzenblr.in`, Hosting site `packzen-e7539`, App ID `1:270978358338:web:20827d29d23b654925e1db`)  
**Staging Deployment (`packzen-staging-3`):** **EXCLUDED** per owner release decision (`2026-12-11`)  
**Repository / Branch / HEAD:** `azharahmedm786-sketch/packzen-app` — `feature/unified-packzen3-seo-geo` @ `bca0a195` (`243` working-tree entries preserved; zero commits or deploys run)

---

## 1. Pre-Flight Production Verification Checklist

| # | Check | Status | Observed Evidence (`2026-12-11`) |
|---|---|---|---|
| 1 | **Production Config (`public/env-config.js`)** | **PASS** | Maps `packzenblr.in` / `www.packzenblr.in` / `packzen-e7539.web.app` to `projectId: "packzen-e7539"`, `asia-south1-packzen-e7539.cloudfunctions.net`, `rzp_live_THdb3mnINBhYIr`, production Maps key |
| 2 | **Secret Manager (`9 / 9` `defineSecret`)** | **PASS** | Live `packzen-e7539` metadata check confirmed all `9/9` `ENABLED`: `BREVO_API_KEY`, `BREVO_SENDER_EMAIL`, `BREVO_SENDER_NAME`, `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `MSG91_AUTHKEY`, `GOOGLE_MAPS_KEY`, `COMPLETION_OTP_PEPPER`, `RAZORPAY_WEBHOOK_SECRET` |
| 3 | **Cloud Functions Parity (`87` -> `113`)** | **PASS** | `missingInLocal: []`, `mismatches: []` (all `v1`, `nodejs22`, `asia-south1`); `0` dropped live triggers |
| 4 | **Firestore Index Parity (`17` -> `35`)** | **PASS** | `missingFromLocalCount: 0` against live `packzen-e7539` indexes |
| 5 | **Storage Compatibility & Rules (`storage.rules`)** | **PASS** | Fixed `public/admin-booking-manager.js` `.storage` SDK handle + added `/partners/{uid}/kyc/{file}` and `/partners/{uid}/vehicles/{vehicleId}/{file}` rules alongside `/partner-docs/` and `/booking-docs/` |
| 6 | **Cloud Functions Regression Suite** | **PASS** | `npm --prefix functions test` -> `78 / 78` suites, exit `0` (`internal-booking` `10/10`, `partner-management` `11/11`, `concurrency-security` `6/6`) |
| 7 | **Firestore Emulator Security & Integration** | **PASS** | `npm --prefix tests/rules test` -> exit `0` (`212/212` rules, `39/39` unified security, `10/10` persistence, `11/11` `submitLead`) |
| 8 | **Root Pricing, Scenarios & Security** | **PASS** | `test_pricing.js` (`₹2,150 / ₹4,200 / ₹6,500 / ₹9,100`), `test_50_scenarios.js` (`384`), `test_booking_security.js` -> all exit `0` |
| 9 | **Rollback Assets Preserved** | **PASS** | `firebase.rollback.json`, `firestore.rules.prod_backup`, `functions_prod_backup/` present and verified |
| 10 | **Git Hygiene Gate (`pz-release.js`)** | **PENDING OWNER** | Requires clean tree (`243` entries, remove 2 stray `t ===== ...` files, keep rollback backups), commit & merge to `main`, push to `origin` |
| 11 | **Owner Policy & External Configs** | **PENDING OWNER** | `tax.gstEnabled`/`gstPercent` (`PZ-014`), `₹10,000` damage-cover copy (`PZ-015`), Zoho DNS (`PZ-016`), App Check key (`PZ-013`) |
| 12 | **Live Browser Check (`1366×768`, `360×800`)** | **POST-DEPLOY / SUPERVISED** | Unavailable pre-deploy locally (host Chrome debugging port inactive); execute immediately after deploy or via owner smoke check |

---

## 2. Production Deployment Commands (Run ONLY After Owner Approval & Git Sync)

```powershell
# 1. Rules, Indexes & Storage Rules
node scripts/pz-release.js deploy --only firestore:rules,firestore:indexes,storage --confirm-production-release=packzen-e7539

# 2. Cloud Functions
node scripts/pz-release.js deploy --only functions --confirm-production-release=packzen-e7539

# 3. Firebase Hosting (packzenblr.in)
node scripts/pz-release.js deploy --only hosting --confirm-production-release=packzen-e7539
```

---

## 3. Rollback Procedure (`packzen-e7539`)

1. **Hosting:** Firebase Console -> `packzen-e7539` -> Hosting -> Release History -> **Rollback**.
2. **Functions & Firestore Rules:** Restore from `firebase.rollback.json` (`functions_prod_backup/` + `firestore.rules.prod_backup`).
3. **Storage Rules & Data:** Restore prior `storage.rules`; additive Firestore collections leave existing customer/booking/payment collections untouched.
