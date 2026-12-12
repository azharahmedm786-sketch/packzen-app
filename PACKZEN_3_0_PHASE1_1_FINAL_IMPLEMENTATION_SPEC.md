# PACKZEN 3.0 — PHASE 1.1 FINAL IMPLEMENTATION SPECIFICATION
## Deployment Guard Hardening & Restricted Staging Wrapper Architecture

**Document Version:** 2.0.0 (Final Security Architecture Specification)  
**Date:** November 21, 2026  
**Author / Architect:** Principal Firebase DevSecOps Engineer  
**Repository:** `azharahmedm786-sketch/packzen-app`  
**Active Worktree:** `C:\Users\Azhar\.gemini\antigravity\worktrees\packzen-app\missing_open_graph_image`  
**Active Branch:** `firebase-hosting-migration` (HEAD: `d69e69d9`, 7 commits ahead of origin)  
**Production Project ID:** `packzen-e7539` (PRODUCTION — STRICTLY UNTOUCHED)  
**Approved Staging Project ID:** `packzen-staging-3`  
**Status:** SPECIFICATION APPROVED FOR REVIEW — AWAITING EXPLICIT IMPLEMENTATION AUTHORIZATION  
**Mode:** STRICT READ-ONLY DESIGN  

---

## 1. Executive Summary & Policy Objectives

The Phase 1 safety implementation introduced initial pre-deploy hook validation via `scripts/guard-staging-deploy.js`. Subsequent adversarial verification identified three critical design concerns:
1. **The Active-Project Paradox:** The repository's passive active project (`firebase use`) is intentionally maintained as `packzen-e7539` (production). Demanding "unanimous consensus" across active project state, CLI arguments, and environment variables created a logical contradiction where valid staging commands would either be blocked or require dangerous mutations to `.firebaserc`.
2. **Gap G-01 (Environmental Conflict):** CLI argument priority permitted staging execution even when `GCLOUD_PROJECT=packzen-e7539` was exported in the host shell.
3. **Bypass Vulnerabilities:** Administrative operations (`functions:secrets:set`, `functions:secrets:destroy`), preview channels (`hosting:channel:deploy`), and index-only deploys bypass `firebase.json` predeploy lifecycle hooks.

This specification establishes the **Final Phase 1.1 Architecture**:
- A mathematically sound **Explicit Target Override Policy** that resolves the active-project conflict safely.
- A **Strict Staging Wrapper (`scripts/pz-staging.js`)** operating on a strict command allowlist (not a transparent CLI proxy).
- Granular, isolated policies for deployments, preview channels, and secret operations.
- A complete, corrected 12-scenario test matrix.

---

## 2. Deployment Target Resolution Policy & Active-Project Conflict Resolution

### 2.1 The Active-Project Challenge
- **Current State:** `.firebaserc` defines `"default": "packzen-e7539"`, `"production": "packzen-e7539"`, and `"staging": "packzen-staging-3"`.
- **Active CLI Project:** `npx firebase use` returns `packzen-e7539`.
- **Constraint:** We must **NOT** silently switch the active CLI project to staging (which could confuse production release engineering workflows), nor silently modify `.firebaserc` default.
- **The Core Flaw in "Unanimous Consensus":** If the guard requires the active CLI project to match staging, then every staging command fails unless `firebase use staging` is run first. Conversely, if active CLI project is ignored, an operator running `firebase deploy` without flags hits production.

### 2.2 The Formal Target Resolution Algorithm
The target resolution logic is separated into two distinct operational contexts: **Bare Deployments** (invoked directly via `firebase deploy`) and **Explicit Staging Operations** (invoked via `pz-staging.js` or with explicit `--project staging` flags).

```
                      TARGET RESOLUTION FLOW
                      
   [Deployment Command Invoked]
               │
               ▼
   Are there Explicit Target Sources?
   (CLI --project, GCLOUD_PROJECT, FIREBASE_PROJECT)
         │                     │
        YES                    NO
         │                     │
         ▼                     ▼
   Inspect All Supplied     Fallback to Active Project
   Explicit Sources          (`firebase use` / .firebaserc)
         │                     │
   Any Production Ref?         ▼
   (packzen-e7539)           Does it resolve to packzen-e7539?
         │                     │
        YES ──> BLOCK (Exit 1) YES ──> BLOCK (Exit 1)
         │                             "Explicit staging target required"
        NO
         │
   Any Cross-Source Conflict?
   (e.g. CLI=staging, Env=rogue)
         │
        YES ──> BLOCK (Exit 1)
         │     "Ambiguous Project Conflict"
        NO
         │
   Does Unanimous Target == packzen-staging-3?
         │
        YES ──> PASS (Exit 0)
                Force --project packzen-staging-3
```

### 2.3 Strict Rules Governing the Policy
1. **Rule 1 (Mandatory Explicit Staging Target):** Every staging operation requires an explicit staging declaration either via command-line argument (`--project staging` or `--project packzen-staging-3`) or via invocation through the restricted staging wrapper (`pz-staging.js`).
2. **Rule 2 (Fail-Closed Default):** If no explicit target is supplied, the guard falls back to the active CLI project (`packzen-e7539`). Because it resolves to production, it is **IMMEDIATELY BLOCKED** with exit code 1:
   `FORBIDDEN_PRODUCTION: Default/active target resolves to PRODUCTION (packzen-e7539). Explicit staging target required.`
3. **Rule 3 (Zero Environmental Conflict):** If an operator supplies `--project staging` on the CLI, but the process environment contains `GCLOUD_PROJECT=packzen-e7539` (or any other conflicting project identifier), execution is **IMMEDIATELY BLOCKED** with exit code 1:
   `AMBIGUOUS_PROJECT_CONFLICT: CLI target ("packzen-staging-3") conflicts with environment GCLOUD_PROJECT ("packzen-e7539").`
4. **Rule 4 (Decoupled Active Project Override):** When an explicit staging target is validated and no environmental conflicts exist, the active project state (`packzen-e7539`) is safely bypassed by forcing `--project packzen-staging-3` onto all downstream child processes. The active project in `.firebaserc` is left untouched.

---

## 3. Restricted Staging Wrapper Architecture (`scripts/pz-staging.js`)

`scripts/pz-staging.js` is designed as a **hardened, restricted control wrapper** with a strict command allowlist. It is **NOT** a general-purpose passthrough or proxy to the Firebase CLI.

### 3.1 Allowed Command Catalog

```
┌───────────────────────────┬───────────────────────────────────┬──────────────────────────────────────────────┐
│ Command Category          │ Permitted Invocations             │ Enforced Flags & Guards                      │
├───────────────────────────┼───────────────────────────────────┼──────────────────────────────────────────────┤
│ 1. Full Staging Deploy    │ node scripts/pz-staging.js deploy │ Forces --project packzen-staging-3           │
│ 2. Partial Deploys        │ deploy --only hosting             │ Forces --project packzen-staging-3           │
│                           │ deploy --only functions           │ Runs predeploy lifecycle hook                │
│                           │ deploy --only firestore           │ (Rules + Indexes bundled)                    │
│                           │ deploy --only storage             │                                              │
│ 3. Hosting Preview Channel│ hosting:channel:deploy <channelId>│ Forces --project packzen-staging-3           │
│                           │                                   │ Requires channel name validation             │
│                           │                                   │ Forces --expires 7d TTL                      │
│ 4. Secret Set             │ functions:secrets:set <KEY>       │ Validates <KEY> against 16-secret allowlist  │
│                           │                                   │ Forces --project packzen-staging-3           │
│                           │                                   │ Masked terminal input; zero secret logging   │
│ 5. Secret Destroy         │ functions:secrets:destroy <KEY>   │ Validates <KEY> against 16-secret allowlist  │
│                           │                                   │ Requires explicit --confirm-destroy flag     │
│                           │                                   │ Forces --project packzen-staging-3           │
│ 6. Secret Access / Prune  │ functions:secrets:get <KEY>       │ Allowed for approved 16 secrets only         │
│                           │ functions:secrets:prune           │ Allowed on staging project only              │
└───────────────────────────┴───────────────────────────────────┴──────────────────────────────────────────────┘
```

### 3.2 Strictly Prohibited Commands (Hard Block in Wrapper)
Any attempt to invoke the following commands through `pz-staging.js` causes immediate termination with exit code 1:
- `firestore:delete` (Database wipe commands strictly prohibited)
- `auth:delete` / `auth:import` (Bulk identity manipulation prohibited)
- `database:...` (Realtime Database commands prohibited)
- `apps:delete` / `projects:delete` (Resource destruction prohibited)
- `use` (Switching active aliases through the wrapper prohibited)
- Any command not explicitly listed in Section 3.1.

---

## 4. Granular Subsystem Security Policies

### Policy A: Staging Deployment Policy
- **Scope:** Hosting, Functions, Firestore rules, Firestore indexes, Storage rules.
- **Enforcement:**
  1. `pz-staging.js` forces `--project packzen-staging-3`.
  2. `firebase.json` predeploy hooks execute `scripts/guard-staging-deploy.js` as an independent secondary defense.
  3. Firestore index deployment: To resolve the CLI bypass where `deploy --only firestore:indexes` skips predeploy hooks, `pz-staging.js` maps `deploy:firestore:indexes` to execute the pre-deploy guard explicitly before calling the Firebase CLI.

### Policy B: Hosting Preview Channel Policy
- **Scope:** `firebase hosting:channel:deploy <channelId>`
- **Enforcement:**
  1. `channelId` must match regex `^[a-z0-9-]+$` and cannot be `"live"` or `"production"`.
  2. Wrapper automatically appends `--expires 7d` to prevent stale preview infrastructure accumulation.
  3. Forces `--project packzen-staging-3`. Preview channels can **never** be deployed to production `packzen-e7539`.

### Policy C: Secret Operations Policy
- **Scope:** `functions:secrets:set`, `functions:secrets:destroy`, `functions:secrets:get`.
- **Approved Secret Allowlist (Exactly 16):**
  1. `RAZORPAY_KEY_ID`
  2. `RAZORPAY_KEY_SECRET`
  3. `RAZORPAY_WEBHOOK_SECRET`
  4. `COMPLETION_OTP_PEPPER`
  5. `GOOGLE_MAPS_KEY`
  6. `BREVO_API_KEY`
  7. `BREVO_SENDER_EMAIL`
  8. `BREVO_SENDER_NAME`
  9. `WHATSAPP_ACCESS_TOKEN`
  10. `WHATSAPP_PHONE_NUMBER_ID`
  11. `WHATSAPP_BUSINESS_ACCOUNT_ID`
  12. `WHATSAPP_WEBHOOK_VERIFY_TOKEN`
  13. `WHATSAPP_APP_SECRET`
  14. `N8N_WEBHOOK_URL`
  15. `N8N_WEBHOOK_SECRET`
  16. `MSG91_AUTHKEY`
- **Enforcement Rules:**
  - If `<KEY>` is not in the 16-secret allowlist $\rightarrow$ **BLOCK** (`UNAPPROVED_SECRET_NAME`).
  - Secret values are piped via stdin or interactive prompt; wrapper **NEVER** prints secret arguments or inputs to logs.
  - Destruction requires explicit flag: `node scripts/pz-staging.js functions:secrets:destroy <KEY> --confirm-destroy`. Without `--confirm-destroy`, it halts immediately.

### Policy D: Destructive Operations Policy
- **Scope:** Direct database deletion or user database purging.
- **Enforcement:**
  - `firestore:delete` is completely excluded from the wrapper.
  - If staging data must be reset during QA, a dedicated, auditable cleanup script (`scripts/purge-staging-firestore.js`) requiring explicit environment verification (`packzen-staging-3`) and a `--force-purge-confirm` flag must be authorized separately.

---

## 5. Corrected 12-Scenario Security Test Matrix

This matrix supersedes all prior test matrices and correctly accounts for the active production project state:

| Test ID | Test Scenario | CLI Inputs (`argv`) | Environment (`env`) | Active Project (`firebase use`) | Expected Outcome | Exit Code | Rationale |
| :---: | :--- | :--- | :--- | :--- | :---: | :---: | :--- |
| **ST-01** | Explicit Staging + Active Production | `[--project, staging]` | `{}` | `packzen-e7539` | **PASS** | `0` | Explicit staging target cleanly overrides passive active project; forces `--project packzen-staging-3`. |
| **ST-02** | Explicit Staging + Environment Production | `[--project, staging]` | `{ GCLOUD_PROJECT: "packzen-e7539" }` | `packzen-e7539` | **BLOCK** | `1` | Environmental conflict detected (`AMBIGUOUS_PROJECT_CONFLICT`). |
| **ST-03** | Explicit Production + Environment Staging | `[--project, production]` | `{ GCLOUD_PROJECT: "packzen-staging-3" }` | `packzen-e7539` | **BLOCK** | `1` | Target resolves to production (`FORBIDDEN_PRODUCTION`). |
| **ST-04** | Explicit Staging + Consistent Environment | `[--project, staging]` | `{ GCLOUD_PROJECT: "packzen-staging-3" }` | `packzen-e7539` | **PASS** | `0` | All explicit sources unanimously match approved staging project. |
| **ST-05** | Missing Explicit Target (Bare Deploy) | `[]` | `{}` | `packzen-e7539` | **BLOCK** | `1` | Passive fallback resolves to production; bare deploys rejected (`FORBIDDEN_PRODUCTION`). |
| **ST-06** | Unknown / Rogue Target | `[--project, rogue-app]` | `{}` | `packzen-e7539` | **BLOCK** | `1` | Target does not match approved staging project (`UNAUTHORIZED_PROJECT`). |
| **ST-07** | Malformed `.firebaserc` | `[--project, staging]` | `{}` | *(corrupted JSON)* | **BLOCK** | `1` | Fail-closed exception on configuration load error. |
| **ST-08** | Preview Channel Targeting Production | `hosting:channel:deploy live --project production` | `{}` | `packzen-e7539` | **BLOCK** | `1` | Wrapper rejects production target and reserved channel names. |
| **ST-09** | Secret Operation with Unapproved Name | `functions:secrets:set STRIPE_API_KEY` | `{}` | `packzen-staging-3` | **BLOCK** | `1` | Secret name not in approved 16-secret allowlist (`UNAPPROVED_SECRET_NAME`). |
| **ST-10** | Secret Destroy without Confirmation | `functions:secrets:destroy BREVO_API_KEY` | `{}` | `packzen-staging-3` | **BLOCK** | `1` | Missing mandatory `--confirm-destroy` safety flag. |
| **ST-11** | Arbitrary Unsupported Firebase Command | `firestore:delete --all-collections` | `{}` | `packzen-staging-3` | **BLOCK** | `1` | Command not in wrapper allowlist (`UNSUPPORTED_COMMAND`). |
| **ST-12** | Secret Operation Masking | `functions:secrets:set RAZORPAY_KEY_ID` | `{}` | `packzen-staging-3` | **PASS** | `0` | Valid secret name processed without logging secret payload to stdout/stderr. |

---

## 6. Threat Model & Security Boundaries

```
┌─────────────────────────────────┬──────────────────────────────────────────┬────────────────────────────────────────┐
│ Threat Actor & Vector           │ Target Asset                             │ Mitigation Mechanism                   │
├─────────────────────────────────┼──────────────────────────────────────────┼────────────────────────────────────────┤
│ T-1: Distracted Developer       │ Production Hosting & Functions           │ Guard intercepts bare `firebase deploy`│
│      Accidental `firebase deploy`│ (`packzen-e7539`)                       │ and blocks with Exit Code 1.           │
│      without `--project staging`│                                          │                                        │
├─────────────────────────────────┼──────────────────────────────────────────┼────────────────────────────────────────┤
│ T-2: Polluted CI/CD Runner      │ Staging Functions & Cloud Secrets        │ Guard checks `GCLOUD_PROJECT` against  │
│      Env has `GCLOUD_PROJECT=   │ (`packzen-staging-3`)                    │ CLI flag; blocks on conflict.          │
│      packzen-e7539`             │                                          │                                        │
├─────────────────────────────────┼──────────────────────────────────────────┼────────────────────────────────────────┤
│ T-3: Secret Sprawl / Typo       │ Secret Manager Quota & Billing           │ Wrapper enforces strict 16-secret      │
│      Operator sets rogue secret │ (`$0.06/secret/month`)                   │ allowlist; rejects unknown names.      │
│      names in GCP               │                                          │                                        │
├─────────────────────────────────┼──────────────────────────────────────────┼────────────────────────────────────────┤
│ T-4: Accidental Database Purge  │ Firestore Collections                    │ `firestore:delete` blocked in wrapper. │
│      Operator runs CLI delete   │ (Production or Staging)                  │ Predeploy hooks cannot be bypassed.    │
└─────────────────────────────────┴──────────────────────────────────────────┴────────────────────────────────────────┘
```

### Known Boundaries & Residual Limitations
1. **Direct Google Cloud SDK / gcloud CLI:** The Firebase deployment guard monitors Firebase CLI operations (`firebase ...`). It cannot intercept native `gcloud` commands (e.g. `gcloud functions deploy`). Staging developers must use the standard Firebase toolchain.
2. **Interactive Prompts in Non-TTY Environments:** When running in headless CI environments, secret operations requiring user input will fail safely unless provided via secure environment pipelines.

---

## 7. Implementation Plan & File Blueprint (Ready for Authorization)

When authorized, implementation will execute in three atomic steps:

### File 1: `scripts/guard-staging-deploy.js`
Update target-resolution engine:
- Implement `resolveAllExplicitTargets()` and `assertTargetConsensus()`.
- Implement `ENVIRONMENT_CONFLICT` detection.
- Decouple valid explicit staging overrides from passive active CLI project.

### File 2: `scripts/pz-staging.js` (NEW)
Implement the restricted staging CLI wrapper:
- Command allowlist parser (Deployments, Preview Channels, Secret Ops).
- 16-secret allowlist validator.
- Automated `--project packzen-staging-3` parameter injection.
- Secret masking on stdout/stderr.

### File 3: `functions/test/deploy-guard.test.js`
Expand test suite from 25 to 37 test cases:
- Implement automated tests for scenarios ST-01 through ST-12 using isolated mock environments.
- Verify full regression suite (`npm test`) passes with 65+ suites green.

---

## 8. Conclusion & Sign-Off Request

This specification completely resolves the active-project paradox, eliminates Gap G-01, and establishes an auditable wrapper covering administrative commands.

**No source code, configuration files, Git history, or cloud resources have been modified.**

*Awaiting your explicit authorization to proceed with implementation.*
