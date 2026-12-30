#!/usr/bin/env node
/**
 * PackZen 3.0 — B-11 Migration / Backfill: partners/{docId} legacy KYC/bank → partnerPrivate/{docId}
 *
 *   DRY RUN (default, read-only):  node scripts/backfill-partner-kyc-private.js --project <id>
 *   VERIFY PARITY (read-only):     node scripts/backfill-partner-kyc-private.js --project <id> --verify
 *   APPLY (non-destructive merge): node scripts/backfill-partner-kyc-private.js --project <id> --apply
 *
 * Safety invariants:
 *   • NEVER prints Aadhaar, PAN, GSTIN, bank account numbers, IFSC, UPI IDs, DOB, or document URLs/paths.
 *   • Output contains ONLY document IDs, field-name lists, counts, and SHA-256 parity booleans.
 *   • Idempotent: never overwrites non-empty fields already present in partnerPrivate/{docId}.
 *   • Non-destructive: NEVER deletes legacy fields from partners/{docId} (Phase 2 cleanup runs
 *     only after --verify passes 100%, all UI consumers are deployed, and owner approves).
 *   • Requires Application Default Credentials and `npm ci` in functions/ for live CLI runs.
 */
"use strict";

const crypto = require("crypto");
const path = require("path");
const kyc = require(path.join(__dirname, "..", "functions", "partner-kyc.js"));

const PRODUCTION_PROJECT_ID = "packzen-e7539";
const PROJECT_ID_RE = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;
const DEFAULT_PAGE_SIZE = 200;

const LEGACY_TOP_LEVEL_KEYS = [
  "aadhaarLast4", "aadhaarNumber", "panNumber", "gstNumber", "ownerDob",
  "bankName", "bankAccountName", "bankAccountNumber", "bankIfsc", "bankUpi",
  "bankDetails", "aadhaarUrl", "panUrl", "documents"
];

function digest(value) {
  return crypto.createHash("sha256").update(JSON.stringify(value == null ? null : value)).digest("hex");
}

function listLegacyKeys(docData) {
  const d = docData || {};
  return LEGACY_TOP_LEVEL_KEYS.filter((k) => {
    const v = d[k];
    if (v === undefined || v === null || v === "") return false;
    if (typeof v === "object" && !Array.isArray(v) && Object.keys(v).length === 0) return false;
    return true;
  });
}

function hasLegacyRawAadhaarNumber(docData) {
  return !!(docData && typeof docData.aadhaarNumber === "string" && docData.aadhaarNumber.trim());
}

function findConflicts(partnerData, existingPriv) {
  const legacy = kyc.extractLegacySensitiveFields(partnerData);
  const cur = existingPriv && typeof existingPriv === "object" ? existingPriv : {};
  const conflicts = [];
  for (const key of ["aadhaarLast4", "panNumber", "gstNumber", "ownerDob", "aadhaarUrl", "panUrl"]) {
    if (legacy[key] && cur[key] && digest(legacy[key]) !== digest(cur[key])) {
      conflicts.push(key);
    }
  }
  if (legacy.bankDetails && cur.bankDetails) {
    for (const [bk, bv] of Object.entries(legacy.bankDetails)) {
      if (bv && cur.bankDetails[bk] && digest(bv) !== digest(cur.bankDetails[bk])) {
        conflicts.push(`bankDetails.${bk}`);
      }
    }
  }
  if (legacy.documents && cur.documents) {
    for (const [dk, dv] of Object.entries(legacy.documents)) {
      if (dv && cur.documents[dk] && digest(dv) !== digest(cur.documents[dk])) {
        conflicts.push(`documents.${dk}`);
      }
    }
  }
  return conflicts;
}

function buildPrivateMerge(docId, partnerData, existingPriv) {
  const legacy = kyc.extractLegacySensitiveFields(partnerData);
  const cur = existingPriv && typeof existingPriv === "object" ? existingPriv : {};
  const merged = Object.assign({}, cur);
  const delta = {};
  const fieldsCopied = [];

  for (const key of ["aadhaarLast4", "panNumber", "gstNumber", "ownerDob", "aadhaarUrl", "panUrl"]) {
    if (legacy[key] && !cur[key]) {
      merged[key] = legacy[key];
      delta[key] = legacy[key];
      fieldsCopied.push(key);
    }
  }
  if (legacy.bankDetails) {
    const nextBank = Object.assign({}, cur.bankDetails || {});
    const deltaBank = {};
    let bankChanged = false;
    for (const [bk, bv] of Object.entries(legacy.bankDetails)) {
      if (bv && !nextBank[bk]) {
        nextBank[bk] = bv;
        deltaBank[bk] = bv;
        bankChanged = true;
      }
    }
    if (bankChanged) {
      merged.bankDetails = nextBank;
      delta.bankDetails = deltaBank;
      fieldsCopied.push("bankDetails");
    }
  }
  if (legacy.documents) {
    const nextDocs = Object.assign({}, cur.documents || {});
    const deltaDocs = {};
    let docsChanged = false;
    for (const [dk, dv] of Object.entries(legacy.documents)) {
      if (dv && !nextDocs[dk]) {
        nextDocs[dk] = dv;
        deltaDocs[dk] = dv;
        docsChanged = true;
      }
    }
    if (docsChanged) {
      merged.documents = nextDocs;
      delta.documents = deltaDocs;
      fieldsCopied.push("documents");
    }
  }

  if (fieldsCopied.length) {
    if (!cur.uid) delta.uid = partnerData.uid || docId;
    if (!cur.partnerDocId) delta.partnerDocId = docId;
    delta.kycSchemaVersion = Math.max(2, Number(cur.kycSchemaVersion) || 0);
    merged.uid = cur.uid || partnerData.uid || docId;
    merged.partnerDocId = cur.partnerDocId || docId;
    merged.kycSchemaVersion = delta.kycSchemaVersion;
  }
  const conflicts = findConflicts(partnerData, cur);
  return { merged, delta, fieldsCopied, conflicts, legacy };
}

function verifyParity(partnerData, privData) {
  const legacy = kyc.extractLegacySensitiveFields(partnerData);
  const priv = privData || {};
  const missingFields = [];
  const mismatchedFields = [];

  for (const key of ["aadhaarLast4", "panNumber", "gstNumber", "ownerDob", "aadhaarUrl", "panUrl"]) {
    if (!legacy[key]) continue;
    if (!priv[key]) missingFields.push(key);
    else if (digest(legacy[key]) !== digest(priv[key])) mismatchedFields.push(key);
  }
  // SR-03: Ensure raw legacy aadhaarNumber is NEVER copied into partnerPrivate
  if (priv.aadhaarNumber) {
    mismatchedFields.push("aadhaarNumber_must_not_exist_in_private");
  }
  if (legacy.bankDetails) {
    const pb = priv.bankDetails || {};
    for (const [bk, bv] of Object.entries(legacy.bankDetails)) {
      if (!bv) continue;
      if (!pb[bk]) missingFields.push(`bankDetails.${bk}`);
      else if (digest(bv) !== digest(pb[bk])) mismatchedFields.push(`bankDetails.${bk}`);
    }
  }
  if (legacy.documents) {
    const pd = priv.documents || {};
    for (const [dk, dv] of Object.entries(legacy.documents)) {
      if (!dv) continue;
      if (!pd[dk]) missingFields.push(`documents.${dk}`);
      else if (digest(dv) !== digest(pd[dk])) mismatchedFields.push(`documents.${dk}`);
    }
  }
  return { ok: missingFields.length === 0 && mismatchedFields.length === 0, missingFields, mismatchedFields };
}

function parseCliArgs(args) {
  if (!Array.isArray(args)) return { ok: false, error: "Invalid CLI arguments." };
  const projects = [];
  let verify = false;
  let apply = false;
  let confirmProd = "";

  for (let i = 0; i < args.length; i++) {
    const a = String(args[i] || "");
    if (a === "--project") {
      const next = args[i + 1];
      if (!next || String(next).startsWith("-")) {
        return { ok: false, error: "Missing project ID after --project." };
      }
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
    } else {
      return { ok: false, error: `Unsupported argument "${a}".` };
    }
  }

  if (verify && apply) {
    return { ok: false, error: "Cannot combine --verify and --apply in one run." };
  }
  if (!projects.length) {
    return { ok: false, error: "Missing required --project <id>." };
  }
  const uniqueProjects = [...new Set(projects)];
  if (uniqueProjects.length > 1) {
    return { ok: false, error: "Conflicting --project arguments supplied." };
  }
  const projectId = uniqueProjects[0];
  if (!PROJECT_ID_RE.test(projectId)) {
    return { ok: false, error: `Invalid GCP project ID "${projectId}".` };
  }
  if (apply && projectId === PRODUCTION_PROJECT_ID && confirmProd !== PRODUCTION_PROJECT_ID) {
    return {
      ok: false,
      error: `Production --apply requires explicit --confirm-production=${PRODUCTION_PROJECT_ID}.`
    };
  }
  return { ok: true, projectId, verify, apply };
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

async function run(deps) {
  const { db, apply = false, verify = false, now = () => Date.now(), pageSize = DEFAULT_PAGE_SIZE } = deps;
  const log = deps.log || console.log;
  const docs = await fetchPartnerDocsPaged(db.collection("partners"), pageSize);
  const summary = {
    scanned: docs.length,
    withLegacySensitiveFields: 0,
    legacyAadhaarNumberDetected: 0,
    toBackfill: 0,
    alreadyMigrated: 0,
    conflicts: 0,
    applied: 0,
    verifiedOk: 0,
    verifyFailed: 0,
    legacyFieldsRetainedCount: 0,
    errors: 0
  };

  for (const docSnap of docs) {
    const docId = docSnap.id;
    const pData = docSnap.data() || {};
    const legacyKeys = listLegacyKeys(pData);
    if (!legacyKeys.length) continue;
    summary.withLegacySensitiveFields++;
    summary.legacyFieldsRetainedCount += legacyKeys.length;
    if (hasLegacyRawAadhaarNumber(pData)) {
      summary.legacyAadhaarNumberDetected++;
      log(`  WARN ${docId}: legacy raw aadhaarNumber field detected (last-4 only will be isolated; never printed)`);
    }

    const pRef = db.collection("partners").doc(docId);
    const privRef = db.collection("partnerPrivate").doc(docId);

    if (verify) {
      const privSnap = await privRef.get();
      const existingPriv = privSnap.exists ? (privSnap.data() || {}) : {};
      const check = verifyParity(pData, existingPriv);
      if (check.ok) {
        summary.verifiedOk++;
        log(`  OK   ${docId}: parity matched (${legacyKeys.length} legacy keys present in partners)`);
      } else {
        summary.verifyFailed++;
        log(`  FAIL ${docId}: missing=[${check.missingFields.join(",")}] mismatched=[${check.mismatchedFields.join(",")}]`);
      }
      continue;
    }

    if (!apply) {
      const privSnap = await privRef.get();
      const existingPriv = privSnap.exists ? (privSnap.data() || {}) : {};
      const { fieldsCopied, conflicts } = buildPrivateMerge(docId, pData, existingPriv);
      if (conflicts.length) {
        summary.conflicts++;
        log(`  WARN ${docId}: conflict on [${conflicts.join(",")}] (existing partnerPrivate preserved)`);
      }
      if (!fieldsCopied.length) {
        summary.alreadyMigrated++;
        log(`  =    ${docId}: already present in partnerPrivate (legacy keys=${legacyKeys.length})`);
        continue;
      }
      summary.toBackfill++;
      log(`  ~    ${docId}: copy [${fieldsCopied.join(",")}] → partnerPrivate (legacy keys untouched)`);
      continue;
    }

    // SR-04: Transaction-safe delta merge prevents concurrent overwrite races
    try {
      const ts = deps.serverTimestamp ? deps.serverTimestamp() : new Date(now());
      let txOutcome = null;
      const execTx = async (tx) => {
        const [freshPSnap, freshPrivSnap] = await Promise.all([tx.get(pRef), tx.get(privRef)]);
        if (!freshPSnap.exists) return { skipped: true };
        const freshPData = freshPSnap.data() || {};
        const freshPriv = freshPrivSnap.exists ? (freshPrivSnap.data() || {}) : {};
        const { merged, delta, fieldsCopied, conflicts } = buildPrivateMerge(docId, freshPData, freshPriv);
        if (!fieldsCopied.length) {
          return { alreadyMigrated: true, conflicts, legacyCount: listLegacyKeys(freshPData).length };
        }
        const privPatch = Object.assign({}, delta, { updatedAt: ts });
        if (!freshPriv.migratedAt) privPatch.migratedAt = ts;
        if (!freshPriv.migratedBy) privPatch.migratedBy = "b11_backfill_script";
        tx.set(privRef, privPatch, { merge: true });
        const masked = kyc.buildMaskedFlags(merged);
        tx.set(pRef, Object.assign({}, masked, { updatedAt: ts }), { merge: true });
        return { applied: true, fieldsCopied, conflicts };
      };

      if (typeof db.runTransaction === "function") {
        txOutcome = await db.runTransaction(execTx);
      } else {
        throw new Error("Firestore runTransaction unavailable; refusing unsafe non-transactional apply.");
      }

      if (txOutcome.conflicts && txOutcome.conflicts.length) {
        summary.conflicts++;
        log(`  WARN ${docId}: conflict on [${txOutcome.conflicts.join(",")}] (existing partnerPrivate preserved)`);
      }
      if (txOutcome.skipped) continue;
      if (txOutcome.alreadyMigrated) {
        summary.alreadyMigrated++;
        log(`  =    ${docId}: already present in partnerPrivate (legacy keys=${txOutcome.legacyCount})`);
        continue;
      }
      summary.toBackfill++;
      summary.applied++;
      log(`  +    ${docId}: copy [${txOutcome.fieldsCopied.join(",")}] → partnerPrivate (legacy keys untouched)`);
    } catch (err) {
      summary.errors++;
      log(`  ERR  ${docId}: ${String(err && err.message || "write_failed").slice(0, 120)}`);
    }
  }

  if (apply && !verify && summary.applied > 0 && typeof db.collection("partnerAuditLogs").doc === "function") {
    const ts = deps.serverTimestamp ? deps.serverTimestamp() : new Date(now());
    await db.collection("partnerAuditLogs").doc().set({
      action: "b11_kyc_backfill_applied",
      actorUid: "migration_script",
      actorRole: "system",
      summary: {
        scanned: summary.scanned,
        applied: summary.applied,
        alreadyMigrated: summary.alreadyMigrated,
        conflicts: summary.conflicts,
        legacyAadhaarNumberDetected: summary.legacyAadhaarNumberDetected,
        errors: summary.errors
      },
      timestampMs: now(),
      createdAt: ts
    }).catch(() => {});
  }

  const mode = verify ? "VERIFY (read-only)" : (apply ? "APPLIED (non-destructive)" : "DRY RUN (read-only)");
  log(`\n${mode}: ${JSON.stringify(summary)}`);
  return summary;
}

module.exports = {
  PRODUCTION_PROJECT_ID,
  LEGACY_TOP_LEVEL_KEYS,
  listLegacyKeys,
  hasLegacyRawAadhaarNumber,
  findConflicts,
  buildPrivateMerge,
  verifyParity,
  parseCliArgs,
  run
};

if (require.main === module) {
  const parsed = parseCliArgs(process.argv.slice(2));
  if (!parsed.ok) {
    console.error("Usage error:", parsed.error);
    console.error("Usage: node scripts/backfill-partner-kyc-private.js --project <id> [--verify | --apply [--confirm-production=packzen-e7539]]");
    process.exit(2);
  }
  const { projectId, verify, apply } = parsed;
  const admin = require(path.join(__dirname, "..", "functions", "node_modules", "firebase-admin"));
  admin.initializeApp({ projectId });
  console.log(`PackZen B-11 partner KYC backfill — project ${projectId} — ${verify ? "VERIFY" : (apply ? "APPLY" : "DRY RUN")}`);
  run({
    db: admin.firestore(),
    apply,
    verify,
    now: () => Date.now(),
    serverTimestamp: () => admin.firestore.FieldValue.serverTimestamp()
  })
    .then((s) => process.exit((verify && s.verifyFailed > 0) || s.errors > 0 ? 1 : 0))
    .catch((e) => { console.error("Backfill failed:", e && e.message); process.exit(1); });
}
