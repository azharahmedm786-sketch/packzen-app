#!/usr/bin/env node
/**
 * PackZen — Storage Download-Token Inventory & Migration Prep (DRY RUN DEFAULT)
 *
 * Scans Storage objects (`partner-docs/`, `partners/`, `booking-docs/`, `invoices/`)
 * and Firestore document references (`partners`, `bookings`, `partnerVehicles`)
 * for legacy `?token=` download URLs and `firebaseStorageDownloadTokens` metadata.
 *
 *   DRY RUN (default, read-only):
 *     node scripts/audit-storage-tokens.js --project packzen-e7539
 *
 *   APPLY (run ONLY AFTER Hosting + storage.rules are live and verified):
 *     node scripts/audit-storage-tokens.js --project packzen-e7539 --apply --confirm-production=packzen-e7539
 *
 * Never logs PII or secret tokens; outputs counts and canonical object prefixes only.
 */
"use strict";

const path = require("path");

function extractStoragePath(urlOrPath) {
  if (!urlOrPath || typeof urlOrPath !== "string") return "";
  const raw = urlOrPath.trim();
  if (!raw) return "";
  if (!raw.startsWith("http://") && !raw.startsWith("https://")) {
    return raw.replace(/^\/+/, "");
  }
  const m = raw.match(/\/o\/([^?#]+)/);
  if (m && m[1]) {
    try { return decodeURIComponent(m[1]); } catch (_) { return m[1]; }
  }
  return "";
}

function isTokenizedDownloadUrl(val) {
  return typeof val === "string"
    && /^https:\/\/firebasestorage\.googleapis\.com\//i.test(val)
    && /[?&]token=/i.test(val);
}

async function runAudit(deps) {
  const { bucket, db, apply, log } = deps;
  const prefixes = ["partner-docs/", "partners/", "booking-docs/", "invoices/"];
  const summary = {
    dryRun: !apply,
    storageObjectsScanned: 0,
    storageObjectsWithTokens: 0,
    storageTokensCleared: 0,
    firestoreDocsWithLegacyUrls: { partners: 0, partnerVehicles: 0, bookings: 0 },
    firestoreDocsMigrated: 0,
    byPrefix: {},
  };

  for (const prefix of prefixes) {
    const [files] = await bucket.getFiles({ prefix });
    summary.byPrefix[prefix] = { total: files.length, tokenized: 0 };
    for (const file of files) {
      summary.storageObjectsScanned++;
      const meta = (file.metadata && file.metadata.metadata) || {};
      if (meta.firebaseStorageDownloadTokens) {
        summary.storageObjectsWithTokens++;
        summary.byPrefix[prefix].tokenized++;
        if (apply) {
          await file.setMetadata({
            metadata: Object.assign({}, meta, { firebaseStorageDownloadTokens: null }),
          });
          summary.storageTokensCleared++;
        }
      }
    }
  }

  for (const col of ["partners", "partnerVehicles", "bookings"]) {
    const snap = await db.collection(col).limit(500).get();
    for (const doc of snap.docs) {
      const data = doc.data() || {};
      const legacyFields = [];
      for (const key of ["aadhaarUrl", "panUrl", "licenseUrl", "photoUrl", "rcUrl", "insuranceUrl"]) {
        if (isTokenizedDownloadUrl(data[key])) legacyFields.push(key);
      }
      if (Array.isArray(data.attachments) && data.attachments.some((a) => a && isTokenizedDownloadUrl(a.url) && !a.storagePath)) {
        legacyFields.push("attachments");
      }
      if (legacyFields.length) {
        summary.firestoreDocsWithLegacyUrls[col]++;
        if (apply) {
          const patch = {};
          for (const key of ["aadhaarUrl", "panUrl", "licenseUrl", "photoUrl", "rcUrl", "insuranceUrl"]) {
            if (isTokenizedDownloadUrl(data[key])) {
              patch[key] = extractStoragePath(data[key]);
            }
          }
          if (Array.isArray(data.attachments)) {
            patch.attachments = data.attachments.map((a) => {
              if (a && isTokenizedDownloadUrl(a.url) && !a.storagePath) {
                const sp = extractStoragePath(a.url);
                return Object.assign({}, a, { storagePath: sp, url: sp });
              }
              return a;
            });
          }
          await doc.ref.update(patch);
          summary.firestoreDocsMigrated++;
        }
      }
    }
  }

  log(JSON.stringify(summary, null, 2));
  return summary;
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const projectIdx = args.indexOf("--project");
  const projectId = projectIdx >= 0 ? args[projectIdx + 1] : "packzen-e7539";
  const apply = args.includes("--apply");
  if (apply && !args.includes(`--confirm-production=${projectId}`)) {
    console.error(`Refusing --apply without --confirm-production=${projectId}`);
    process.exit(1);
  }
  const admin = require(path.join(__dirname, "..", "functions", "node_modules", "firebase-admin"));
  admin.initializeApp({
    projectId,
    storageBucket: `${projectId}.firebasestorage.app`,
  });
  runAudit({
    bucket: admin.storage().bucket(),
    db: admin.firestore(),
    apply,
    log: console.log,
  }).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = { extractStoragePath, isTokenizedDownloadUrl, runAudit };
