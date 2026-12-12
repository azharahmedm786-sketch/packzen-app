# PACKZEN — SAFE PRODUCTION RELEASE PLAN (`packzen-e7539` ONLY)

**Target Environment:** Existing production Firebase project `packzen-e7539` (`https://packzenblr.in`)  
**Staging Deployment (`packzen-staging-3`):** **DISABLED / EXCLUDED per Owner Decision (`2026-12-11`)**  
**Mandatory Principle:** Reuse existing production Auth, Firestore `(default)`, Storage bucket (`packzen-e7539.firebasestorage.app`), Hosting site `packzen-e7539`, all `87` live Cloud Functions namespaces, and all `9 / 9` `ENABLED` Secret Manager secrets. Do **not** commit, push, clean, or deploy until explicit owner authorization is granted.

---

## 1. Verified Compatibility & Fixed Pre-Release Gaps (`2026-12-11`)

1. **Secret Manager (`9 / 9` ENABLED):** Verified live versions via `firebase functions:secrets:get --project packzen-e7539`: `BREVO_API_KEY` (v1), `BREVO_SENDER_EMAIL` (v1), `BREVO_SENDER_NAME` (v1), `RAZORPAY_KEY_ID` (v2), `RAZORPAY_KEY_SECRET` (v2), `MSG91_AUTHKEY` (v1), `GOOGLE_MAPS_KEY` (v2), `COMPLETION_OTP_PEPPER` (v1), `RAZORPAY_WEBHOOK_SECRET` (v7). Deferred `N8N_*` / `WHATSAPP_*` remain fail-closed (`404` does not block deploy).
2. **Cloud Functions Parity (`87` live -> `113` local + `_idempotency`):** `missingInLocal: []`, `mismatches: []` (all `v1`, `nodejs22`, `asia-south1`).
3. **Firestore Index Parity (`17` live -> `35` local):** All `6` prod-only composite indexes restored (`missingFromLocalCount: 0`).
4. **Storage Compatibility Fixes Applied (`2026-12-11`):**
   - Fixed `public/admin-booking-manager.js` (`window._firebase.app.storage()` -> `window._firebase.storage || firebase.storage()`), resolving a runtime `TypeError` on `/booking-docs/{bookingId}/...` uploads.
   - Added owner/admin-scoped rules in `storage.rules` for `/partners/{uid}/kyc/{file}` and `/partners/{uid}/vehicles/{vehicleId}/{file}` matching existing `public/partner.js` uploads without weakening default deny.

---

## 2. Changes That Could Affect Existing Customers or Live Bookings

- **Historical Bookings, Accounts & Payments:** Preserved (`PACKZEN` additive schema; existing documents untouched).
- **Hardened `firestore.rules` Enforcement (`packzen-e7539`):**
  - `bookings`: Assigned drivers cannot read `deliveryOtp` directly or mutate pricing/ownership; driver updates restricted to `assigned -> packing -> transit`; completion uses server callables (`verifyCompletionOtp` / `adminCompleteBooking`).
  - `reviews`: Creation requires `uid == request.auth.uid`, `bookingId`, `status == 'pending'`, and a completed/delivered booking.
  - `promos`: Single-doc `get` permitted for signed-in users; broad collection `list` restricted to Admins.
  - **Cache Refresh:** `firebase.json` serves `/sw.js` and `/env-config.js` with `no-cache, no-store, must-revalidate` so live browsers receive updated bundles immediately. *(Note: any legacy Android APK build attempting direct `deliveryOtp` reads or unlinked review writes would receive `PERMISSION_DENIED` unless routed through Cloud Functions.)*

---

## 3. Pre-Deploy Owner Gates & Git Consolidation

1. **Owner Policy Confirmations:** Confirm `tax.gstEnabled` / `gstPercent` (`PZ-014`), legal wording for `₹10,000` damage cover (`PZ-015`), Zoho `support@packzenblr.in` DNS (`PZ-016`), and optional App Check site key (`PZ-013`).
2. **Git Consolidation (`pz-release.js` Requirement):**
   - `pz-release.js` requires a clean working tree (`verifyGitWorkingTree`), branch `main` or `firebase-hosting-migration` synced with `origin/azharahmedm786-sketch/packzen-app` (`verifyGitRemoteSync`), and protected rollback assets intact (`firebase.rollback.json`, `firestore.rules.prod_backup`, `functions_prod_backup/`).
   - Upon owner approval: discard only the 2 accidental root `t ===== ...` redirect files, ignore/keep `.agents/` + `skills-lock.json` cleanly, commit all source/test/config changes on `feature/unified-packzen3-seo-geo`, merge into `main`, and push to `origin`.
3. **Verify Firestore Backup:** Confirm scheduled `dailyFirestoreBackup` export succeeded cleanly before running production deploy.

---

## 4. Controlled Production Deployment Sequence (ONLY After Owner Approval)

```powershell
# Step 1: Deploy Firestore Rules, Composite Indexes & Storage Rules (additive collections + all 17 live prod indexes preserved)
node scripts/pz-release.js deploy --only firestore:rules,firestore:indexes,storage --confirm-production-release=packzen-e7539

# Step 2: Deploy Cloud Functions (reuses all 9 ENABLED Secret Manager secrets; additive 26 new functions)
node scripts/pz-release.js deploy --only functions --confirm-production-release=packzen-e7539

# Step 3: Deploy Firebase Hosting (packzenblr.in)
node scripts/pz-release.js deploy --only hosting --confirm-production-release=packzen-e7539
```

---

## 5. Immediate Post-Deploy Production Smoke Verification

1. **Endpoint Health:** `https://packzenblr.in` loads `env-config.js` (`packzen-e7539`, `rzp_live_*`) and `https://asia-south1-packzen-e7539.cloudfunctions.net/healthCheck` returns `200 OK`.
2. **Customer & Partner Flows:** Instant Logistics quote matches V4.2.0 + packing tiers (`no` console errors); signed-in customer portal loads existing bookings cleanly.
3. **Internal Admin Smoke Test (`https://packzenblr.in/admin.html`):** Verify `adminGetInternalBookingDashboard` + `+ CREATE NEW BOOKING` modal + Partner list (`PZP-...`) without modifying live customer bookings.
4. **Logs & Alerts:** Inspect `system_errors` and `opsAlerts` for zero `permission-denied` spikes from customer, driver, advisor, partner, or Android clients.

---

## 6. Production Rollback Plan (`packzen-e7539`)

1. **Hosting (`< 1 minute`):** Firebase Console -> `packzen-e7539` -> Hosting -> Release History -> **Rollback** to prior active revision.
2. **Functions & Firestore Rules:** Use preserved `firebase.rollback.json` (`functions_prod_backup/` `nodejs22` + `firestore.rules.prod_backup`) under owner emergency authorization.
3. **Storage & Data:** Restore prior `storage.rules`; new additive collections (`partnerIdIndex`, `partnerPayouts`, `bookingAuditLogs`) leave all existing live customer/booking/payment collections untouched.
