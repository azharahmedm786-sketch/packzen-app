#!/usr/bin/env node
/**
 * PackZen 3.0 — B-02 Bulk Partner Custom Claims Synchronization (`claimVersion: 3`)
 * -------------------------------------------------------------------------------
 * Synchronizes the server-minted `partnerApproved` custom claim strictly from
 * authoritative Firestore records (`partners/{docId}`, `users/{uid}`,
 * `driverProfiles/{uid}`) while preserving:
 *   - Independent `driver` (and staff) role claims
 *   - All unrelated custom claims already present on the Auth user
 *   - Existing active sessions (NEVER calls revokeRefreshTokens as a blanket migration!)
 *
 * Modes:
 *   DRY RUN (default, read-only):  node scripts/sync-partner-claims.js --project <id>
 *   VERIFY (read-only):            node scripts/sync-partner-claims.js --project <id> --verify
 *   APPLY (mutates Auth claims):   node scripts/sync-partner-claims.js --project <id> --apply [--confirm-production=packzen-e7539]
 *   TARGETED RETRY:                ... --apply --only-uids=uid1,uid2
 *
 * Safety invariants:
 *   • NEVER prints KYC data, bank details, emails, phone numbers, JWTs, tokens, or secrets.
 *   • Requires valid GCP project ID and explicit --confirm-production=packzen-e7539 for prod --apply.
 *   • Idempotent: skips Auth writes when all managed claim fields already match target state.
 *   • Handles per-UID errors with bounded retries and safe continuation (never crashes batch).
 */
"use strict";

const path = require("path");
const authRbac = require(path.join(__dirname, "..", "functions", "auth-rbac.js"));

const PRODUCTION_PROJECT_ID = "packzen-e7539";
const PROJECT_ID_RE = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;
const UID_RE = /^[A-Za-z0-9_-]{6,128}$/;
const DEFAULT_PAGE_SIZE = 200;
const CLAIM_VERSION = 3;
const AUTH_MANAGED_KEYS = Object.freeze(["role", "partnerApproved", "accountStatus", "suspended", "claimVersion"]);

function isCompletePartnerRecord(pData) {
  if (!pData || typeof pData !== "object") return false;
  if (pData.deleted === true) return false;
  if (typeof pData.verificationStatus !== "string" || !pData.verificationStatus.trim()) return false;
  return true;
}

function classifyPartnerEligibility({ pData, userData, dpData, authUser }) {
  const email = String((authUser && authUser.email) || (userData && userData.email) || "").trim().toLowerCase();
  const emailVerified = !!(authUser && authUser.emailVerified === true);
  const authDisabled = !!(authUser && authUser.disabled === true);
  const pStatus = String((pData && pData.partnerStatus) || "active").toLowerCase();

  const suspended =
    authDisabled ||
    authRbac.isRecordSuspended(userData || {}, {}) ||
    (["suspended", "inactive"].includes(pStatus) && (!userData || userData.role !== "admin")) ||
    !!(dpData && dpData.status === "suspended");

  const complete = isCompletePartnerRecord(pData);
  const recordActive = complete && authRbac.isPartnerRecordActive(pData);
  const userRevoked = !!(userData && userData.partnerAccessRevoked === true);
  const eligible = !suspended && !userRevoked && recordActive;

  let reason = "eligible_approved_active";
  if (suspended) reason = "suspended";
  else if (!complete) reason = "incomplete_or_deleted";
  else if (userRevoked || (pData && pData.partnerAccessRevoked === true) || pStatus === "revoked") reason = "revoked";
  else if ((pData && pData.verificationStatus === "rejected") || pStatus === "rejected") reason = "rejected";
  else if (pData && pData.active === false) reason = "inactive";
  else if (pData && pData.verificationStatus !== "approved") reason = "unapproved_" + String(pData.verificationStatus);
  else if (!recordActive) reason = "partner_status_" + pStatus;

  return { eligible, suspended, reason, email, emailVerified };
}

function computeTargetClaims({ pData, userData, dpData, authUser }) {
  const existing = (authUser && authUser.customClaims && typeof authUser.customClaims === "object" && !Array.isArray(authUser.customClaims))
    ? authUser.customClaims
    : {};
  const info = classifyPartnerEligibility({ pData, userData, dpData, authUser });
  const u = userData || {};

  // Strictly server-derived role; preserve independent driver role (never demote a driver!)
  let role = "customer";
  if (info.emailVerified && authRbac.isOwnerEmail(info.email)) {
    role = "super_admin";
  } else if (u.role === "admin" && info.emailVerified) {
    role = "admin";
  } else if (authRbac.ADVISOR_ROLES.includes(u.role)) {
    role = u.role;
  } else if (u.role === "driver" || existing.role === "driver") {
    role = "driver";
  } else if (info.eligible) {
    role = "partner";
  } else if (u.role === "staff_disabled") {
    role = u.previousRole || "advisor";
  } else if (u.role === "customer") {
    role = "customer";
  }

  const target = Object.assign({}, existing, {
    role,
    partnerApproved: info.eligible,
    accountStatus: info.suspended ? "suspended" : "active",
    suspended: info.suspended,
    claimVersion: CLAIM_VERSION
  });

  return { existing, target, info };
}

function claimsEqual(existing, target) {
  if (!existing || typeof existing !== "object") return false;
  return AUTH_MANAGED_KEYS.every((k) => existing[k] === target[k]);
}

function parseCliArgs(args) {
  if (!Array.isArray(args)) return { ok: false, error: "Invalid CLI arguments." };
  const projects = [];
  let verify = false;
  let apply = false;
  let confirmProd = "";
  let onlyUids = null;
  let pageSize = DEFAULT_PAGE_SIZE;

  for (let i = 0; i < args.length; i++) {
    const a = String(args[i] || "");
    if (a === "--project") {
      const next = args[i + 1];
      if (!next || String(next).startsWith("-")) return { ok: false, error: "Missing project ID after --project." };
      projects.push(String(next).trim());
      i++;
    } else if (a.startsWith("--project=")) {
      const val = a.slice("--project=".length).trim();
      if (!val || val.startsWith("-")) return { ok: false, error: "Missing project ID in --project=<id>." };
      projects.push(val);
    } else if (a === "--verify") {
      verify = true;
    } else if (a === "--apply") {
      apply = true;
    } else if (a.startsWith("--confirm-production=")) {
      confirmProd = a.slice("--confirm-production=".length).trim();
    } else if (a.startsWith("--only-uids=")) {
      const rawList = a.slice("--only-uids=".length).split(",").map((x) => x.trim()).filter(Boolean);
      if (!rawList.length || rawList.some((u) => !UID_RE.test(u))) {
        return { ok: false, error: "Invalid --only-uids list." };
      }
      onlyUids = rawList;
    } else if (a.startsWith("--page-size=")) {
      const n = Number(a.slice("--page-size=".length));
      if (!Number.isInteger(n) || n < 1 || n > 500) {
        return { ok: false, error: "--page-size must be an integer between 1 and 500." };
      }
      pageSize = n;
    } else {
      return { ok: false, error: `Unsupported argument "${a}".` };
    }
  }

  if (verify && apply) return { ok: false, error: "Cannot combine --verify and --apply." };
  if (!projects.length) return { ok: false, error: "Missing required --project <id>." };
  const uniqueProjects = [...new Set(projects)];
  if (uniqueProjects.length > 1) return { ok: false, error: "Conflicting --project arguments supplied." };
  const projectId = uniqueProjects[0];
  if (!PROJECT_ID_RE.test(projectId)) return { ok: false, error: `Invalid GCP project ID "${projectId}".` };
  if (apply && projectId === PRODUCTION_PROJECT_ID && confirmProd !== PRODUCTION_PROJECT_ID) {
    return {
      ok: false,
      error: `Production --apply requires explicit --confirm-production=${PRODUCTION_PROJECT_ID}.`
    };
  }
  return { ok: true, projectId, verify, apply, onlyUids, pageSize };
}

async function fetchPartnerDocsPaged(partnersCol, pageSize = DEFAULT_PAGE_SIZE) {
  if (typeof partnersCol.orderBy === "function" && typeof partnersCol.limit === "function") {
    const out = [];
    let last = null;
    while (true) {
      let q = partnersCol.orderBy("__name__").limit(pageSize);
      if (last && typeof q.startAfter === "function") q = q.startAfter(last);
      const snap = await q.get();
      if (!snap || !Array.isArray(snap.docs) || snap.docs.length === 0) break;
      out.push(...snap.docs);
      if (snap.docs.length < pageSize || typeof q.startAfter !== "function") break;
      last = snap.docs[snap.docs.length - 1];
    }
    return out;
  }
  const snap = await partnersCol.get();
  return (snap && snap.docs) || [];
}

async function safeReadDoc(db, colName, docId) {
  try {
    const col = db.collection(colName);
    if (!col || typeof col.doc !== "function") return null;
    const snap = await col.doc(docId).get();
    return snap && snap.exists ? (snap.data() || {}) : null;
  } catch (_) {
    return null;
  }
}

async function setClaimsWithRetry(auth, uid, claims, maxRetries, sleep) {
  let attempt = 0;
  while (true) {
    try {
      await auth.setCustomUserClaims(uid, claims);
      return;
    } catch (err) {
      const msg = String((err && err.code) || (err && err.message) || "");
      const permanent = /user-not-found|invalid-uid|insufficient-permission|permission-denied/i.test(msg);
      if (permanent || attempt >= maxRetries) throw err;
      attempt++;
      await sleep(Math.min(200 * Math.pow(2, attempt - 1), 1000));
    }
  }
}

async function run(deps) {
  const {
    db,
    auth,
    apply = false,
    verify = false,
    onlyUids = null,
    pageSize = DEFAULT_PAGE_SIZE,
    maxRetries = 2,
    sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
    now = () => Date.now()
  } = deps;
  const log = deps.log || console.log;
  if (!auth || typeof auth.getUser !== "function" || typeof auth.setCustomUserClaims !== "function") {
    throw new Error("Firebase Auth admin interface unavailable.");
  }

  const onlySet = Array.isArray(onlyUids) && onlyUids.length ? new Set(onlyUids) : null;
  const docs = await fetchPartnerDocsPaged(db.collection("partners"), pageSize);
  const summary = {
    scanned: 0,
    eligible: 0,
    ineligible: 0,
    toGrant: 0,
    toRevoke: 0,
    toUpdateMeta: 0,
    alreadySynced: 0,
    applied: 0,
    verifiedOk: 0,
    verifyFailed: 0,
    skippedMissingAuth: 0,
    skippedIncomplete: 0,
    failed: 0,
    failedUids: []
  };

  for (const docSnap of docs) {
    const pData = (typeof docSnap.data === "function" ? docSnap.data() : docSnap.data) || {};
    const uid = String(pData.uid || docSnap.id || "").trim();
    if (onlySet && !onlySet.has(uid) && !onlySet.has(docSnap.id)) continue;
    summary.scanned++;

    if (!UID_RE.test(uid)) {
      summary.skippedIncomplete++;
      log(`  SKIP ${docSnap.id}: invalid_uid`);
      continue;
    }

    let authUser = null;
    try {
      authUser = await auth.getUser(uid);
    } catch (err) {
      const code = String((err && err.code) || (err && err.message) || "");
      if (/user-not-found/i.test(code)) {
        summary.skippedMissingAuth++;
        log(`  SKIP ${uid}: missing_auth_user`);
        continue;
      }
      summary.failed++;
      summary.failedUids.push(uid);
      log(`  ERR  ${uid}: auth_lookup_failed`);
      continue;
    }

    const [userData, dpData] = await Promise.all([
      safeReadDoc(db, "users", uid),
      safeReadDoc(db, "driverProfiles", uid)
    ]);
    const { existing, target, info } = computeTargetClaims({ pData, userData, dpData, authUser });
    if (info.eligible) summary.eligible++;
    else summary.ineligible++;

    if (verify) {
      const ok = info.eligible
        ? (existing.partnerApproved === true && Number(existing.claimVersion || 0) >= CLAIM_VERSION && existing.suspended !== true)
        : (existing.partnerApproved !== true);
      if (ok) {
        summary.verifiedOk++;
      } else {
        summary.verifyFailed++;
        log(`  FAIL ${uid}: eligible=${info.eligible} reason=${info.reason} claimApproved=${existing.partnerApproved === true} claimVer=${Number(existing.claimVersion || 0)}`);
      }
      continue;
    }

    if (claimsEqual(existing, target)) {
      summary.alreadySynced++;
      continue;
    }

    const action = (target.partnerApproved === true && existing.partnerApproved !== true)
      ? "grant"
      : (target.partnerApproved === false && existing.partnerApproved === true)
        ? "revoke"
        : "meta";
    if (action === "grant") summary.toGrant++;
    else if (action === "revoke") summary.toRevoke++;
    else summary.toUpdateMeta++;

    log(`  ${apply ? "+" : "~"}    ${uid}: action=${action} role=${target.role} partnerApproved=${target.partnerApproved} reason=${info.reason}`);
    if (!apply) continue;

    try {
      // Never revoke refresh tokens as a blanket migration step (zero-lockout guarantee).
      await setClaimsWithRetry(auth, uid, target, maxRetries, sleep);
      summary.applied++;
    } catch (err) {
      summary.failed++;
      summary.failedUids.push(uid);
      log(`  ERR  ${uid}: set_claims_failed`);
    }
  }

  if (apply && !verify && (summary.applied > 0 || summary.failed > 0) && typeof db.collection("securityAuditLogs").doc === "function") {
    const ts = deps.serverTimestamp ? deps.serverTimestamp() : new Date(now());
    await db.collection("securityAuditLogs").doc().set({
      action: "b02_partner_claims_synced",
      actorUid: "claim_sync_script",
      actorRole: "system",
      at: now(),
      createdAt: ts,
      metadata: {
        scanned: summary.scanned,
        eligible: summary.eligible,
        ineligible: summary.ineligible,
        applied: summary.applied,
        alreadySynced: summary.alreadySynced,
        skippedMissingAuth: summary.skippedMissingAuth,
        failed: summary.failed,
        claimVersion: CLAIM_VERSION,
        blanketTokenRevocation: false
      }
    }).catch(() => {});
  }

  const mode = verify ? "VERIFY (read-only)" : (apply ? "APPLIED (no blanket token revocation)" : "DRY RUN (read-only)");
  log(`\n${mode}: ${JSON.stringify(summary)}`);
  return summary;
}

module.exports = {
  PRODUCTION_PROJECT_ID,
  CLAIM_VERSION,
  AUTH_MANAGED_KEYS,
  isCompletePartnerRecord,
  classifyPartnerEligibility,
  computeTargetClaims,
  claimsEqual,
  parseCliArgs,
  run
};

if (require.main === module) {
  const parsed = parseCliArgs(process.argv.slice(2));
  if (!parsed.ok) {
    console.error("Usage error:", parsed.error);
    console.error("Usage: node scripts/sync-partner-claims.js --project <id> [--verify | --apply [--confirm-production=packzen-e7539] [--only-uids=u1,u2]]");
    process.exit(2);
  }
  const admin = require(path.join(__dirname, "..", "functions", "node_modules", "firebase-admin"));
  admin.initializeApp({ projectId: parsed.projectId });
  console.log(`PackZen B-02 partner claim sync — project ${parsed.projectId} — ${parsed.verify ? "VERIFY" : (parsed.apply ? "APPLY" : "DRY RUN")}`);
  run({
    db: admin.firestore(),
    auth: admin.auth(),
    apply: parsed.apply,
    verify: parsed.verify,
    onlyUids: parsed.onlyUids,
    pageSize: parsed.pageSize,
    now: () => Date.now(),
    serverTimestamp: () => admin.firestore.FieldValue.serverTimestamp()
  })
    .then((s) => process.exit((parsed.verify && s.verifyFailed > 0) || s.failed > 0 ? 1 : 0))
    .catch((e) => { console.error("Claim sync failed:", e && e.message); process.exit(1); });
}
