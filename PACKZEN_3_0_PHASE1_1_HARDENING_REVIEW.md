# PACKZEN 3.0 — PHASE 1.1 DEPLOYMENT GUARD HARDENING REVIEW

**Document Version:** 1.0.0 (Pre-Hardening Security Architecture Review)  
**Date:** November 21, 2026  
**Auditor / Architect:** Principal Firebase DevSecOps Engineer  
**Repository:** `azharahmedm786-sketch/packzen-app`  
**Active Worktree:** `C:\Users\Azhar\.gemini\antigravity\worktrees\packzen-app\missing_open_graph_image`  
**Active Branch:** `firebase-hosting-migration` (HEAD: `d69e69d9`, 7 commits ahead of origin)  
**Production Project ID:** `packzen-e7539` (PRODUCTION — STRICTLY UNTOUCHED)  
**Approved Staging Project ID:** `packzen-staging-3`  
**Mode:** STRICT READ-ONLY SECURITY REVIEW & BLUEPRINT  

---

## 1. Executive Summary & Audit Verdict

Following the implementation and initial adversarial testing of the Phase 1 deployment guard, this read-only review addresses:
1. **Gap G-01:** Sequential priority resolution in `scripts/guard-staging-deploy.js` permitting conflicting project identifiers to pass if the first evaluated source is staging.
2. **Alternate Deployment Paths:** Firebase CLI commands that alter remote resources without triggering `firebase.json` predeploy hooks.
3. **Production Safety Preservation:** Maintaining `default: packzen-e7539` and `production: packzen-e7539` while ensuring fail-closed isolation.

```
  ┌────────────────────────────────────────────────────────────────────────┐
  │                 PHASE 1.1 HARDENING AUDIT VERDICT                      │
  ├────────────────────────────────────────────────────────────────────────┤
  │                                                                        │
  │                  ⚠️ VERDICT: CONDITIONAL PASS                          │
  │                                                                        │
  │  • Phase 1 core guard successfully blocks direct production deploys.    │
  │  • G-01 vulnerability: CLI flags override conflicting env variables.   │
  │  • Bypass inventory: 5 Firebase CLI commands bypass predeploy hooks.   │
  │  • Hardening blueprint specified below; zero mutations made.           │
  │                                                                        │
  └────────────────────────────────────────────────────────────────────────┘
```

---

## 2. G-01 Root Cause Analysis: Sequential Priority vs. Conflict Detection

### 2.1 Code Path & Exact File Reference
- **File Path:** `scripts/guard-staging-deploy.js`
- **Reviewed Lines:** Lines 63–107 (`resolveDeploymentTarget`) and Lines 113–155 (`validateDeploymentTarget`).

### 2.2 Root Cause
In `scripts/guard-staging-deploy.js`, `resolveDeploymentTarget` evaluates deployment targets using an **early-return sequential fallback pattern**:
```javascript
// Lines 67–78: Priority 1 (CLI flag)
for (let i = 0; i < argv.length; i++) {
  if (arg === "--project" || arg === "-P") {
    return { source: "cli-flag", raw: argv[i + 1].trim() }; // <--- EARLY RETURN
  }
}

// Lines 81–89: Priority 2 (Environment variables)
if (env.GCLOUD_PROJECT && env.GCLOUD_PROJECT.trim()) {
  return { source: "env-GCLOUD_PROJECT", raw: env.GCLOUD_PROJECT.trim() };
}
```

### 2.3 The Vulnerability Scenario
If an operator has an active shell session where `GCLOUD_PROJECT=packzen-e7539` is exported (or a CI runner sets production by default), but executes:
```bash
node scripts/guard-staging-deploy.js --project staging
```
1. `resolveDeploymentTarget` detects `--project staging` at Priority 1.
2. It returns immediately with `raw: "staging"`.
3. `env.GCLOUD_PROJECT` is **never inspected**.
4. The guard resolves `staging` $\rightarrow$ `packzen-staging-3` and prints `[GUARD PASS]`.

While `--project` reflects explicit operator intent, in strict DevSecOps governance, **conflicting project declarations represent an ambiguous, hazardous execution state**. If the Firebase CLI or downstream GCP SDKs consume `GCLOUD_PROJECT` from the environment while the CLI deploys with `--project`, race conditions and cross-project credential leaks can occur.

---

## 3. Recommended Conflict-Resolution Architecture (Resolution of G-01)

### 3.1 Strict All-Source Convergence Model
Instead of picking the first match and discarding the rest, the hardened validator must:
1. **Enumerate All Active Sources:** Collect every project declaration present across CLI flags, environment variables, and active CLI configuration.
2. **Dereference Every Source:** Resolve aliases using `.firebaserc` (e.g. `staging` $\rightarrow$ `packzen-staging-3`, `production` $\rightarrow$ `packzen-e7539`).
3. **Assert Absolute Consensus:**
   - If **ANY** source resolves to `packzen-e7539` $\rightarrow$ **FAIL CLOSED** (`FORBIDDEN_PRODUCTION`).
   - If multiple sources resolve to **DIFFERENT** project IDs $\rightarrow$ **FAIL CLOSED** (`AMBIGUOUS_PROJECT_CONFLICT`).
   - If zero sources are provided $\rightarrow$ **FAIL CLOSED** (`MISSING_PROJECT`).
   - Only when **ALL** supplied sources resolve unanimously to `packzen-staging-3` $\rightarrow$ **PASS**.

### 3.2 Proposed Hardened Implementation (for Phase 1.1)
```javascript
/**
 * Hardened All-Source Resolution with Conflict Detection
 */
function resolveAllDeploymentTargets(options = {}) {
  const { argv = process.argv, env = process.env, cwd = process.cwd(), rc = null } = options;
  const rcData = rc || loadFirebaserc(options.repoRoot);
  const targets = [];

  // Source 1: CLI Flags (--project, -P, --project=, -P=)
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--project" || arg === "-P") {
      if (argv[i + 1] && !argv[i + 1].startsWith("-")) {
        const raw = argv[i + 1].trim();
        targets.push({ source: "cli-flag", raw, resolved: resolveProjectAlias(raw, rcData) });
      }
    } else if (arg.startsWith("--project=")) {
      const raw = arg.split("=")[1].trim();
      targets.push({ source: "cli-flag", raw, resolved: resolveProjectAlias(raw, rcData) });
    } else if (arg.startsWith("-P=")) {
      const raw = arg.split("=")[1].trim();
      targets.push({ source: "cli-flag", raw, resolved: resolveProjectAlias(raw, rcData) });
    }
  }

  // Source 2: Environment variables
  if (env.GCLOUD_PROJECT && env.GCLOUD_PROJECT.trim()) {
    const raw = env.GCLOUD_PROJECT.trim();
    targets.push({ source: "env-GCLOUD_PROJECT", raw, resolved: resolveProjectAlias(raw, rcData) });
  }
  if (env.FIREBASE_PROJECT && env.FIREBASE_PROJECT.trim()) {
    const raw = env.FIREBASE_PROJECT.trim();
    targets.push({ source: "env-FIREBASE_PROJECT", raw, resolved: resolveProjectAlias(raw, rcData) });
  }
  if (env.PROJECT_ID && env.PROJECT_ID.trim()) {
    const raw = env.PROJECT_ID.trim();
    targets.push({ source: "env-PROJECT_ID", raw, resolved: resolveProjectAlias(raw, rcData) });
  }

  // Source 3: Active Firebase CLI state (if no CLI flags provided)
  if (targets.length === 0) {
    try {
      const output = execSync("npx firebase use", { encoding: "utf8", cwd, stdio: ["ignore", "pipe", "ignore"] });
      const match = output.match(/Active project:\s*([^\s(]+)/) || output.match(/\*\s*([^\s(]+)/);
      if (match && match[1]) {
        const raw = match[1].trim();
        targets.push({ source: "firebase-use", raw, resolved: resolveProjectAlias(raw, rcData) });
      }
    } catch (_) {}
  }

  return targets;
}

function validateDeploymentTargetHardened(options = {}) {
  const rc = options.rc || loadFirebaserc(options.repoRoot);
  const targets = resolveAllDeploymentTargets(options);

  if (targets.length === 0) {
    return {
      valid: false,
      error: "MISSING_PROJECT: No deployment target could be resolved. Pass --project staging or set GCLOUD_PROJECT.",
      targets
    };
  }

  // 1. Check for ANY production reference
  const hasProduction = targets.find(t => t.resolved === FORBIDDEN_PRODUCTION_PROJECT);
  if (hasProduction) {
    return {
      valid: false,
      error: `FORBIDDEN_PRODUCTION: Target resolves to PRODUCTION (${FORBIDDEN_PRODUCTION_PROJECT}) via ${hasProduction.source} ("${hasProduction.raw}").`,
      projectId: FORBIDDEN_PRODUCTION_PROJECT,
      targets
    };
  }

  // 2. Conflict Detection across all supplied sources
  const uniqueResolved = [...new Set(targets.map(t => t.resolved))];
  if (uniqueResolved.length > 1) {
    return {
      valid: false,
      error: `AMBIGUOUS_PROJECT_CONFLICT: Conflicting deployment targets detected: [${targets.map(t => `${t.source}="${t.raw}"->"${t.resolved}"`).join(", ")}].`,
      targets
    };
  }

  // 3. Match approved staging target
  const finalProject = uniqueResolved[0];
  if (finalProject !== APPROVED_STAGING_PROJECT) {
    return {
      valid: false,
      error: `UNAUTHORIZED_PROJECT: Deployment target "${finalProject}" does not match approved staging project "${APPROVED_STAGING_PROJECT}".`,
      projectId: finalProject,
      targets
    };
  }

  return {
    valid: true,
    projectId: finalProject,
    targets
  };
}
```

---

## 4. Alternate Deployment Paths & Remote Mutation Inventory

The existing predeploy hooks in `firebase.json` trigger exclusively during `firebase deploy` commands. Firebase CLI commands that alter remote resources without running `firebase.json` hooks fall into two categories:

### 4.1 Category A: Deployment Commands Bypassing Hooks

| Command | Remote Impact | Why Hook is Bypassed | Recommended Safe Protection |
| :--- | :--- | :--- | :--- |
| `firebase hosting:channel:deploy <ch>` | Deploys static assets to preview channel URL | Firebase CLI treats preview channels as a distinct command branch and skips `hosting.predeploy`. | Dedicated wrapper: `npm run staging:channel` which executes `guard-staging-deploy.js` first. |
| `firebase deploy --only firestore:indexes` | Deploys composite index definitions to live database | In Firebase CLI v11–v13, index deployments alone often bypass `firestore.predeploy`. | Mandate deploying firestore via `firebase deploy --only firestore --project staging` (includes rules + indexes). |

### 4.2 Category B: Administrative Commands Modifying Remote Resources

| Command | Remote Impact | Why Hook is Bypassed | Recommended Safe Protection |
| :--- | :--- | :--- | :--- |
| `firebase functions:secrets:set <KEY>` | Creates/updates version in GCP Secret Manager | Direct REST API call to Cloud Secret Manager; does not invoke `functions.predeploy`. | Strict wrapper: `npm run staging:secrets:set` with forced `--project packzen-staging-3`. |
| `firebase functions:secrets:destroy <KEY>` | Destroys secret version in GCP Secret Manager | Direct REST API call to Cloud Secret Manager. | Strict wrapper: `npm run staging:secrets:destroy` with forced `--project packzen-staging-3`. |
| `firebase firestore:delete <PATH>` | Deletes documents/subcollections in Firestore | Direct database administrative operation. | Disable CLI deletion in CI; enforce explicit project flag. |
| `firebase auth:import / export` | Imports or exports live user authentication records | Direct Identity Toolkit administrative operation. | Require explicit project flag; restricted in CI. |

### 4.3 Recommended Protection Architecture: The Staging Wrapper Tool

To ensure complete coverage across both deployment and administrative operations without requiring developer memorization of flags:

1. **Pre-Command Enforcement Script (`scripts/pz-staging.js`):**
   A unified wrapper that guarantees the target project is `packzen-staging-3` before handing off arguments to the Firebase CLI:
   ```javascript
   // scripts/pz-staging.js
   const { spawnSync } = require("child_process");
   const guard = require("./guard-staging-deploy");

   const result = guard.validateDeploymentTargetHardened({ argv: process.argv });
   if (!result.valid) {
     console.error("⛔ [STAGING CLI WRAPPER BLOCKED]:", result.error);
     process.exit(1);
   }

   // Inject explicit project flag and execute Firebase CLI
   const args = [...process.argv.slice(2), "--project", "packzen-staging-3"];
   const proc = spawnSync("npx", ["firebase", ...args], { stdio: "inherit" });
   process.exit(proc.status);
   ```
2. **NPM Run Scripts in `package.json`:**
   ```json
   "scripts": {
     "staging:deploy": "node scripts/pz-staging.js deploy",
     "staging:deploy:hosting": "node scripts/pz-staging.js deploy --only hosting",
     "staging:deploy:functions": "node scripts/pz-staging.js deploy --only functions",
     "staging:deploy:firestore": "node scripts/pz-staging.js deploy --only firestore",
     "staging:secrets:set": "node scripts/pz-staging.js functions:secrets:set",
     "staging:channel": "node scripts/pz-staging.js hosting:channel:deploy"
   }
   ```
3. **CI/CD Pipeline Rule (GitHub Actions):**
   ```yaml
   - name: Enforce Staging Pre-flight Guard
     run: node scripts/guard-staging-deploy.js --project packzen-staging-3
   ```

---

## 5. Test Matrix & Expected Results for Hardened Guard (Phase 1.1)

| Test ID | Test Scenario Description | Simulated Inputs | Expected Result | Expected Exit Code |
| :---: | :--- | :--- | :---: | :---: |
| **T-01** | CLI staging + GCLOUD_PROJECT production | `argv: [--project, staging]`<br>`env: { GCLOUD_PROJECT: "packzen-e7539" }` | **BLOCK (FORBIDDEN_PRODUCTION)** | `1` |
| **T-02** | CLI production + GCLOUD_PROJECT staging | `argv: [--project, production]`<br>`env: { GCLOUD_PROJECT: "packzen-staging-3" }` | **BLOCK (FORBIDDEN_PRODUCTION)** | `1` |
| **T-03** | CLI staging + FIREBASE_PROJECT production | `argv: [--project, staging]`<br>`env: { FIREBASE_PROJECT: "production" }` | **BLOCK (FORBIDDEN_PRODUCTION)** | `1` |
| **T-04** | CLI staging + GCLOUD_PROJECT rogue | `argv: [--project, staging]`<br>`env: { GCLOUD_PROJECT: "rogue-project" }` | **BLOCK (AMBIGUOUS_PROJECT_CONFLICT)** | `1` |
| **T-05** | Consistently staging (CLI + Env) | `argv: [--project, staging]`<br>`env: { GCLOUD_PROJECT: "packzen-staging-3" }` | **PASS (Consensus)** | `0` |
| **T-06** | Consistently staging (CLI only, empty env)| `argv: [--project, packzen-staging-3]`<br>`env: {}` | **PASS** | `0` |
| **T-07** | Consistently staging (Env only, no CLI) | `argv: []`<br>`env: { GCLOUD_PROJECT: "packzen-staging-3" }` | **PASS** | `0` |
| **T-08** | Missing or empty identifiers | `argv: []`<br>`env: {}` *(in isolated dir)* | **BLOCK (MISSING_PROJECT)** | `1` |
| **T-09** | Default active production project | `argv: []`<br>`env: {}` *(with active packzen-e7539)* | **BLOCK (FORBIDDEN_PRODUCTION)** | `1` |
| **T-10** | Malformed `.firebaserc` | Invalid JSON in `.firebaserc` | **BLOCK (Fail-Closed Exception)** | `1` |

---

## 6. Production Safety Verification

A strict read-only inspection confirms the repository state:
1. **`.firebaserc` Status:** Preserves `"default": "packzen-e7539"` and `"production": "packzen-e7539"`. Named staging alias `"staging": "packzen-staging-3"` is registered.
2. **Active Project Status:** Active project remains `packzen-e7539`. No switching command (`firebase use staging`) was executed.
3. **No Mutations:** Zero Git commits, zero pushes, zero remote GCP/Firebase resources created or altered.
4. **Rollback Assets:** `firebase.rollback.json`, `firestore.rules.prod_backup`, and `functions_prod_backup/` remain untracked and intact.

---

## 7. Implementation Recommendations for Phase 1.1

When authorized by the user, implementation should proceed with:
1. **Update `scripts/guard-staging-deploy.js`:** Replace sequential resolution with `resolveAllDeploymentTargets` and `validateDeploymentTargetHardened`.
2. **Update `functions/test/deploy-guard.test.js`:** Add tests T-01 through T-10 to the automated test suite.
3. **Create `scripts/pz-staging.js` Wrapper:** Implement the unified staging command wrapper to cover Category A and B bypass commands.
4. **Run Full Regression Suite:** Verify all 65 test suites pass cleanly.

---

## 8. Conclusion & Sign-Off

The Phase 1.1 Hardening Review confirms that the deployment guard can be elevated from sequential priority to **unanimous consensus validation**, eliminating Gap G-01 and establishing a structured defense against administrative command bypasses.

*In strict compliance with instructions, no source files, configuration files, or remote environments were modified.*
