# PACKZEN 3.0 — SECURITY & PRIVACY AUDIT

**Audit Date:** 2026-12-05  
**Scope:** Firestore Security Rules, Storage Security Rules, Environment & Payment Guards, CORS Isolation, Notification PII Masking, Auth/RBAC Boundaries, and Secret Hygiene.

---

## 1. Firestore Security Rules Verification (`firestore.rules` + Emulator Suite)

### Rules Hardening Applied in This Sprint
1. **`users/{uid}.referralCode` Immutability:** Blocked customer self-creation or self-update of `referralCode` on `users/{uid}` so customers cannot forge or overwrite referral attribution codes client-side.
2. **`pricing_history/{historyId}` Immutable Audit Log:** Staff-only read access; client writes completely denied (`allow write: if false`). Only server-side `adminSavePricingConfig` / `handleSavePricingConfig` transactions write audit entries.

### Emulator Test Suite Results (`npm --prefix tests/rules test` — Exit Code 0)

| Suite | Result |
| --- | --- |
| `firestore.rules.test.mjs` | **195 cases, 195 passed, 0 failed** (3 known-open documented) |
| `phase1-unified-security.test.mjs` | **39 cases, 39 passed, 0 failed** |
| `persistence-emulator.test.mjs` | **10/10 passed** |
| `submitlead-integration.test.mjs` | **11/11 passed** (8 functional + 3 outbox assertions) |

---

## 2. Storage, CORS, Payment & Environment Security

1. **Firebase Storage (`storage.rules`):**
   - Only `partner-docs/{uid}/{file}` is accessible: applicant read/write (`< 10 MB`, `image/*` or `application/pdf` only) and `isAdmin()` read/delete. All other paths deny all reads and writes (`allow read, write: if false`).
2. **Firebase Hosting Security Headers (`firebase.json`):**
   - Global headers set `X-Frame-Options: SAMEORIGIN`, `X-Content-Type-Options: nosniff`, `Strict-Transport-Security: max-age=31536000; includeSubDomains`, and `Referrer-Policy: strict-origin-when-cross-origin`.
   - `Cache-Control: no-cache, no-store, must-revalidate` applied to `/sw.js` and `/env-config.js`.
3. **Frontend Environment Resolver (`public/env-config.js`):**
   - Verified via `frontend-environment-resolver.test.js` (**26/26 pass**): unknown domains fail closed (`null`), staging never falls back to `packzen-e7539`, and injected live Razorpay keys in staging throw a security failure. Every HTML file under `public/` loads `/env-config.js`.
4. **Payment Environment Guard & Production Isolation:**
   - `functions/payment-environment-guard.js` rejects `rzp_live_*` keys outside verified production (`test:payment-guard`: exit code 0).
   - `functions/cors-policy.js` gates staging origins strictly by environment (`cors-policy` tests: 10/10 pass).
   - Deployment guard wrappers (`test:guard`, `test:staging-wrapper`, `test:release` — 58/58 pass) block accidental production deployment without signed release verification (`pz-release.js`).
5. **Client Privacy & RBAC Hygiene:**
   - `public/driver.html`: Removed raw `Delivery OTP` display from client DOM.
   - `public/advisor-dashboard-patch.js`: Gated `attachErrorVisibility()` on authenticated sessions so anonymous errors are not logged unnecessarily.
   - `public/admin.html`: Gated `pzEco.init()` strictly inside authenticated `showShell()`.
   - `functions/test/staging-notification-guard.test.js`: Verified email masking, phone masking, and webhook URL query redaction in staging logs (**25/25 pass**).
   - Zero secret values, API keys, or production credentials exposed in repository code or reports.
