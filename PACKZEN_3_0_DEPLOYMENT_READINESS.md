# PACKZEN 3.0 — PRODUCTION DEPLOYMENT READINESS & ROLLBACK PLAN
## Pre-Deployment Verification, Release Procedures, Live Baseline & Rollback Protocols

**Author:** Principal Reliability Engineer & Release Manager
**Project:** PackZen (`packzen-e7539`)
**Production Domain:** [https://packzenblr.in](https://packzenblr.in)
**Branch / HEAD:** `firebase-hosting-migration` @ `46fb9d64`
**Firebase CLI Version:** `firebase-tools@latest` (verified with `npx firebase-tools`)
**Deployment Region:** `asia-south1`
**Status:** **NOT PRODUCTION-READY** — Critical rollback, Auth/browser QA, and dirty-tree gates remain open.

> [!CAUTION]
> **DO NOT deploy `firebase.rollback.json`, `firestore.rules.prod_backup`, or `functions_prod_backup/` directly to production.**
> Forensic verification confirmed all three pre-existing backups match the **2026-11-16 pre-PackZen-3.0 commit (`83da94b7`)**, **not** live production (`packzen-e7539`). Deploying them would remove **48 live Cloud Functions**, drop **54 Firestore rule match paths**, and revert custom-claim RBAC to hardcoded-email `isAdmin()`.

---

## 1. LIVE PRODUCTION BASELINE & READINESS GATES (VERIFIED 2026-12-19)

| Gate | Check Item | Verification Status | Exact Evidence / Remaining Blocker |
|---|---|---|---|
| **Gate 1** | Local Git Baseline Cleanliness | ❌ **BLOCKED** | Branch `firebase-hosting-migration` @ `46fb9d64` has uncommitted modified tracked files; `scripts/pz-release.js` rejects dirty trees. |
| **Gate 2** | Auth Export Exposure (`-`) | ✅ **REMEDIATED** | Relocated untracked Firebase Auth export (`19` accounts, `9` password hashes/salts) to ACL-locked storage outside the repository (`%USERPROFILE%\.packzen\secure-exports\packzen-e7539-auth-export-2026-12-15.json`, SHA-256 verified) and hardened `.gitignore`. |
| **Gate 3** | Functions & Emulator Test Suites | ✅ **VERIFIED** | `npm --prefix functions test`: `80` test files passed (previous clean run); `npm --prefix tests/rules test`: all `6` Firestore/Storage emulator suites passed (`exit 0`). |
| **Gate 4** | Live Hosting Baseline | ✅ **READ** | Live release `1797269983226000` (`2026-12-14T17:39:43.226Z`), version `projects/packzen-e7539/sites/packzen-e7539/versions/20d35e46fd551d83` (`FINALIZED`, `252` files). No `previous` channel exists. |
| **Gate 5** | Live Firestore Indexes Snapshot | ✅ **VERIFIED** | Saved to `firestore.indexes.json.prod_backup` (gitignored, `18,202` bytes). Live has **`42`** indexes vs **`40`** local (`2` live-only: `Bookings` `[driverUid, status, createdAt]` and `invoices` `[customerUid, createdAt]`). |
| **Gate 6** | Live Cloud Functions Metadata | ⚠️ **PARTIAL** | Live has **`116` ACTIVE** `gcfv1` / `nodejs22` functions in `asia-south1` (`19` scheduled, `9/9` Secret Manager bindings). **116/116** exist in local `functions/`. Source archive **cannot** be downloaded via `firebase-tools` CLI; `functions_prod_backup/` is **STALE (`83da94b7`)**, lacks `node_modules/` and `.gcloudignore`. |
| **Gate 7** | Live Firestore & Storage Rules Snapshots | ❌ **MISSING** | Live rule texts cannot be downloaded via standard `firebase-tools` CLI (`gcloud` is not installed). `firestore.rules.prod_backup` is **STALE (`83da94b7`)**; `storage.rules.prod_backup` does **not** exist. |
| **Gate 8** | Browser & Live OTP QA | ❌ **BLOCKED** | Normal Chrome desktop/mobile layout, Console/CSP, Home Shifting flow, and end-to-end Mobile OTP remain unverified in a live browser. |

---

## 2. PRODUCTION RELEASE SEQUENCE (ONLY AFTER ALL GATES PASS)

Production deployments **must** go through the Ed25519-gated release orchestrator [`scripts/pz-release.js`](scripts/pz-release.js) (never bypass `guard-staging-deploy.js` unless performing an approved manual incident rollback):

```mermaid
flowchart LR
    Step1["Step 1: Sync Firestore Indexes<br/>(preserve 2 prod-only indexes!)"]
    Step2["Step 2: Deploy Cloud Functions<br/>(--only functions)"]
    Step3["Step 3: Deploy Hosting<br/>(--only hosting)"]
    Step4["Step 4: Deploy Rules (if changed)<br/>(--only firestore:rules,storage)"]
    Step5["Step 5: Post-Release Smoke Check<br/>Verify packzenblr.in & asia-south1"]

    Step1 --> Step2 --> Step3 --> Step4 --> Step5
```

1. **Firestore Indexes (only if `firestore.indexes.json` changes):** Ensure the `2` production-only indexes (`Bookings` and `invoices`) are preserved before deploying so Firebase does not propose deleting them.
   ```bash
   node scripts/pz-release.js deploy --only firestore:indexes --non-interactive --confirm-production-release=packzen-e7539
   ```
2. **Cloud Functions (`nodejs22`, `asia-south1`, `gcfv1`):**
   ```bash
   node scripts/pz-release.js deploy --only functions --non-interactive --confirm-production-release=packzen-e7539
   ```
3. **Firebase Hosting:**
   ```bash
   node scripts/pz-release.js deploy --only hosting --non-interactive --confirm-production-release=packzen-e7539
   ```
4. **Firestore & Storage Rules (only after fresh live backups are captured):**
   ```bash
   node scripts/pz-release.js deploy --only firestore:rules,storage --non-interactive --confirm-production-release=packzen-e7539
   ```
5. **Post-Deployment Smoke Tests:**
   - Verify `https://packzenblr.in/` loads cleanly (zero Console/CSP violations, `stats.g.doubleclick.net` allowed, no `workers.dev` request).
   - Verify Mobile OTP modal initializes `RecaptchaVerifier` without `auth/invalid-api-key`.
   - Verify Home Shifting quote calculator, `asia-south1` `healthCheck`, and `https://packzenblr.in/admin.html`.

---

## 3. VERIFIED EMERGENCY ROLLBACK PROCEDURES (AND CURRENT LIMITATIONS)

### A. Firebase Hosting Rollback — **VERIFIED (Console / Version ID)**
- Current live version ID (verified 2026-12-19): `projects/packzen-e7539/sites/packzen-e7539/versions/20d35e46fd551d83` (`2026-12-14T17:39:43.226Z`, `252` files).
- **Do NOT use** `firebase hosting:clone packzen-e7539:previous packzen-e7539:live` — no `previous` channel exists on `packzen-e7539`.
- **Supported rollback:**
  1. Open **Firebase Console → Hosting → `packzen-e7539` → Release history**.
  2. Click the three-dot menu on the target finalized release version (e.g., `20d35e46fd551d83`) → **Rollback**.
  3. *(CLI alternative, once you confirm the exact previous version ID):*
     ```bash
     # UNVERIFIED until executed against an authorized staging/incident version ID
     npx firebase-tools hosting:clone packzen-e7539:<TARGET_VERSION_ID> packzen-e7539:live
     ```

### B. Firestore Composite Indexes Rollback — **VERIFIED SNAPSHOT**
- Verified live snapshot: `firestore.indexes.json.prod_backup` (`42` indexes, captured directly from `npx firebase-tools firestore:indexes --project packzen-e7539` on 2026-12-19).
- To restore without overwriting `firestore.indexes.json`, create a temporary rollback config pointing `firestore.indexes` at `firestore.indexes.json.prod_backup` and deploy only indexes:
  ```bash
  # Example temporary config (UNVERIFIED live execution — review diff before running)
  # { "firestore": { "indexes": "firestore.indexes.json.prod_backup" } }
  npx firebase-tools deploy --config <TEMP_INDEXES_ROLLBACK_JSON> --only firestore:indexes --project packzen-e7539
  ```

### C. Firestore Security Rules Rollback — **UNVERIFIED / BLOCKED (STALE BACKUP)**
- **Do NOT deploy `firestore.rules.prod_backup`** — it matches `83da94b7` (2026-11-16), lacks custom-claim RBAC (`request.auth.token.role`), and drops `54` match paths (`payments/`, `commission_ledger/`, `system_config/`, `pricing_history/`, `automation_outbox/`, `projects/`, `ledger/`, etc.).
- **Required before next rules deployment:** Capture the live published ruleset from **Firebase Console → Firestore → Rules → History** (or `firebaserules.googleapis.com` API read) and save to a fresh `firestore.rules.prod_backup`.
- Once a **fresh** verified snapshot exists, deploy using `--config` (not by overwriting local `firestore.rules`):
  ```bash
  # UNVERIFIED — requires a freshly captured live ruleset first
  npx firebase-tools deploy --config firebase.rollback.json --only firestore:rules --project packzen-e7539
  ```

### D. Storage Security Rules Rollback — **UNVERIFIED / BLOCKED (NO BACKUP)**
- No `storage.rules.prod_backup` exists yet, and `firebase.rollback.json` contains no `storage` block.
- **Required before next Storage rules deployment:** Export the currently published ruleset from **Firebase Console → Storage → Rules** into `storage.rules.prod_backup` and add `"storage": { "rules": "storage.rules.prod_backup" }` to `firebase.rollback.json`.

### E. Cloud Functions Rollback — **UNVERIFIED / BLOCKED (STALE BACKUP)**
- The previously documented `--source functions_prod_backup` flag **is invalid** (`firebase deploy` does not support `--source`; it requires `-c / --config firebase.rollback.json`).
- **Do NOT deploy `functions_prod_backup/`** — it matches `83da94b7` (2026-11-16), is missing **48 live Cloud Functions** (including `adminManageRoles`, `syncCustomerProfile`, internal booking, partner, pricing-sync, and automation workers), has **no `node_modules/`**, and has **no `.gcloudignore`** (would upload `49` test files).
- **Safe rollback path (only after matching live baseline):**
  1. Roll back from the **verified deployed Git commit** (`46fb9d64` for `116`-function baseline, or tag every future production release commit), **or** capture the live source archive from Google Cloud Storage / Cloud Functions console before deploying.
  2. Ensure `.gcloudignore` excludes `node_modules/`, `test/`, `.env*`, and backups, and verify `npm ci` + `package-lock.json` compatibility (`nodejs22`, `firebase-admin ^11.11.0`, `firebase-functions ^6.0.0`, `razorpay ^2.9.6`).
  3. Confirm all `9` Secret Manager bindings remain enabled (`BREVO_API_KEY`, `BREVO_SENDER_EMAIL`, `BREVO_SENDER_NAME`, `COMPLETION_OTP_PEPPER`, `GOOGLE_MAPS_KEY`, `MSG91_AUTHKEY`, `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`).
  4. Execute via an authorized rollback config:
     ```bash
     # UNVERIFIED — run ONLY from a verified commit/archive matching the target 116-function baseline
     npx firebase-tools deploy --config <VERIFIED_ROLLBACK_JSON> --only functions --project packzen-e7539
     ```
  *(Note: bypassing `scripts/pz-release.js` also bypasses `scripts/guard-staging-deploy.js` when `--config` omits `predeploy`; always double-check `--project packzen-e7539` explicitly.)*

---

## 4. RELEASE AUTHORIZATION GATE

> [!IMPORTANT]
> **Status: HOLD — NOT PRODUCTION-READY.**
> No production deployments, commits, or pushes have been executed. Resolve the remaining blockers (fresh live Firestore/Storage rules backups, fresh Cloud Functions rollback baseline/tag, manual Chrome QA, and clean Git commit on `firebase-hosting-migration`) before authorizing release.
