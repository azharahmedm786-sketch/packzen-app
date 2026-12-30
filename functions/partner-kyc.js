/**
 * PackZen 3.0 — B-11 Partner KYC & Bank Isolation Module
 * ---------------------------------------------------------------------------
 * Authoritative server-side handlers enforcing strict separation between:
 *   - partners/{uid}            → public/operational partner profile + MASKED flags only
 *   - partnerApplications/{uid} → review queue summary (no raw KYC numbers or Storage paths)
 *   - partnerPrivate/{uid}      → raw aadhaarLast4, panNumber, gstNumber, ownerDob,
 *                                 canonical bankDetails, and KYC Storage paths
 *
 * Security invariants:
 *   - Authenticated caller UID only; never trust client-supplied uid or role.
 *   - Rejects suspended accounts via auth-rbac resolveCallerIdentity.
 *   - Full 12-digit Aadhaar is NEVER stored (immediately reduced to last 4 digits only).
 *   - Storage document paths must match caller-owned prefixes (no cross-UID or http(s) URLs).
 *   - Strict field allowlists; blocks all privileged status/financial/role/commission fields.
 *   - Admin KYC reads require verified server-side admin claim via deps.isAdmin(context).
 *   - Audit logs record actor, target, action, and FIELD NAMES only — NEVER sensitive values.
 */
"use strict";

const partnerMgmt = require("./partner-management");
const authRbac = require("./auth-rbac");

const UID_RE = /^[A-Za-z0-9_-]{6,128}$/;
const PAN_RE = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
const GST_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const IFSC_RE = /^[A-Z]{4}0[A-Z0-9]{6}$/;
const ACCT_RE = /^\d{8,20}$/;
const UPI_RE = /^[a-zA-Z0-9._-]{2,64}@[a-zA-Z0-9.-]{2,64}$/;
const DOB_RE = /^\d{4}-\d{2}-\d{2}$/;
const AADHAAR_4_RE = /^\d{4}$/;
const AADHAAR_12_RE = /^\d{12}$/;
const PHONE_10_RE = /^[6-9]\d{9}$/;

const FORBIDDEN_PRIVILEGED_KEYS = Object.freeze([
  "role", "verificationStatus", "walletBalance", "pendingEarnings", "totalEarnings",
  "averageRating", "totalRatings", "completedJobs", "rating", "complaints",
  "screeningStatus", "rateCard", "payoutTerms", "reviewedBy", "reviewedAt",
  "rejectionReason", "isPrimary", "active", "isActive", "partnerAccessRevoked",
  "partnerId", "referralCode", "referralLink", "commissionConfig",
  "totalCommissionEarned", "commissionPending", "commissionPayable",
  "totalCommissionPaid", "totalReferralRevenue", "totalEnquiries",
  "totalConvertedBookings", "totalCompletedBookings", "totalCancelledBookings",
  "partnerStatus", "agreementStatus", "partnerApproved"
]);

const ALLOWED_SUBMIT_KEYS = new Set([
  "uid", "businessName", "businessType", "businessTypeLabel", "yearsInBusiness",
  "serviceAreas", "ownerName", "ownerFirstName", "ownerLastName", "ownerPhone",
  "phone", "city", "address", "ownerDob", "ownerAddress", "ownerPincode",
  "vehicleType", "vehicleTypeLabel", "vehicleMake", "vehicleYear", "vehicleCount",
  "vehicleRegNo", "partnerCategory", "serviceDetails", "skills",
  "agreementAccepted", "agreementVersion",
  // KYC & bank inputs (strictly routed to partnerPrivate/{uid})
  "aadhaarLast4", "aadhaarNumber", "panNumber", "gstNumber",
  "bankName", "bankAccountName", "bankAccountNumber", "bankIfsc", "bankUpi",
  "bankDetails", "documents", "aadhaarUrl", "panUrl"
]);

const ALLOWED_UPDATE_KEYS = new Set([
  "uid", "businessName", "ownerName", "phone", "ownerPhone", "city", "address",
  "ownerDob", "panNumber", "gstNumber", "aadhaarLast4", "aadhaarNumber",
  "bankDetails", "bankName", "bankAccountName", "bankAccountNumber", "bankIfsc", "bankUpi",
  "documents", "aadhaarUrl", "panUrl"
]);

const ALLOWED_DOC_KEYS = ["aadhaar", "pan", "vehicleRc", "insurance", "profilePhoto"];

class KycError extends Error {
  constructor(code, publicMessage) {
    super(publicMessage);
    this.code = code;
    this.publicMessage = publicMessage;
  }
}

function s(v, max = 200) {
  return String(v == null ? "" : v).trim().slice(0, max);
}

function maskTail(val, visible = 4) {
  const clean = s(val, 64);
  if (!clean) return "";
  if (clean.length <= visible) return "••••";
  return "••••" + clean.slice(-visible);
}

function assertAllowedKeys(data, allowedSet, label) {
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new KycError("invalid-argument", `Invalid ${label} payload.`);
  }
  for (const key of Object.keys(data)) {
    if (FORBIDDEN_PRIVILEGED_KEYS.includes(key)) {
      throw new KycError("permission-denied", `Field "${key}" cannot be modified by a partner.`);
    }
    if (!allowedSet.has(key)) {
      throw new KycError("invalid-argument", `Unsupported field "${key}" in ${label}.`);
    }
  }
}

function normalizeAadhaarLast4(data) {
  if (data.aadhaarLast4 !== undefined && data.aadhaarLast4 !== null && data.aadhaarLast4 !== "") {
    const clean = String(data.aadhaarLast4).replace(/\s+/g, "");
    if (!AADHAAR_4_RE.test(clean)) {
      throw new KycError("invalid-argument", "Invalid Aadhaar last 4 digits.");
    }
    return clean;
  }
  if (data.aadhaarNumber !== undefined && data.aadhaarNumber !== null && data.aadhaarNumber !== "") {
    const clean = String(data.aadhaarNumber).replace(/\s+/g, "");
    if (!AADHAAR_12_RE.test(clean)) {
      throw new KycError("invalid-argument", "Invalid Aadhaar number format.");
    }
    return clean.slice(-4);
  }
  return undefined;
}

function validatePan(raw, required) {
  if (raw === undefined || raw === null || raw === "") {
    if (required) throw new KycError("invalid-argument", "Valid PAN number is required.");
    return undefined;
  }
  const clean = s(raw, 20).toUpperCase();
  if (!PAN_RE.test(clean)) {
    throw new KycError("invalid-argument", "Invalid PAN number format (expected ABCDE1234F).");
  }
  return clean;
}

function validateGst(raw) {
  if (raw === undefined || raw === null || raw === "") return undefined;
  const clean = s(raw, 24).toUpperCase();
  if (!GST_RE.test(clean)) {
    throw new KycError("invalid-argument", "Invalid GSTIN format.");
  }
  return clean;
}

function validateDob18Plus(raw, nowMs) {
  if (raw === undefined || raw === null || raw === "") return undefined;
  const clean = s(raw, 16);
  if (!DOB_RE.test(clean)) {
    throw new KycError("invalid-argument", "Invalid date of birth format (expected YYYY-MM-DD).");
  }
  const parsed = Date.parse(clean + "T00:00:00Z");
  if (!Number.isFinite(parsed)) throw new KycError("invalid-argument", "Invalid date of birth.");
  const check = new Date(parsed);
  if (check.toISOString().slice(0, 10) !== clean) throw new KycError("invalid-argument", "Invalid date of birth.");
  const now = new Date(typeof nowMs === "number" ? nowMs : Date.now());
  const cutoff = new Date(Date.UTC(now.getUTCFullYear() - 18, now.getUTCMonth(), now.getUTCDate()));
  if (check > cutoff) throw new KycError("invalid-argument", "Applicant must be at least 18 years old.");
  return clean;
}

function validateStoragePathForUid(rawPath, uid) {
  if (rawPath === undefined || rawPath === null || rawPath === "") return null;
  if (typeof rawPath !== "string") throw new KycError("invalid-argument", "Invalid document path.");
  const clean = rawPath.trim();
  if (clean.length > 512 || clean.includes("..") || clean.includes("\\") || /^https?:/i.test(clean) || clean.startsWith("/")) {
    throw new KycError("invalid-argument", "Invalid document storage path.");
  }
  const allowedPrefixes = [
    `partner-docs/${uid}/`,
    `partners/${uid}/kyc/`,
    `partners/${uid}/vehicles/`
  ];
  if (!allowedPrefixes.some((pfx) => clean.startsWith(pfx))) {
    throw new KycError("permission-denied", "Document path must belong to your own account.");
  }
  return clean;
}

function validateDocumentsMap(rawDocs, uid) {
  if (rawDocs === undefined || rawDocs === null) return undefined;
  if (typeof rawDocs !== "object" || Array.isArray(rawDocs)) {
    throw new KycError("invalid-argument", "Invalid documents payload.");
  }
  const out = {};
  for (const [k, v] of Object.entries(rawDocs)) {
    if (!ALLOWED_DOC_KEYS.includes(k)) {
      throw new KycError("invalid-argument", `Unsupported document key "${k}".`);
    }
    const clean = validateStoragePathForUid(v, uid);
    if (clean !== null) out[k] = clean;
  }
  return out;
}

function validateBankDetailsInput(data, requireCore) {
  const src = (data.bankDetails && typeof data.bankDetails === "object" && !Array.isArray(data.bankDetails))
    ? data.bankDetails
    : null;
  const hasFlat = ["bankName", "bankAccountName", "bankAccountNumber", "bankIfsc", "bankUpi"].some((k) => k in data);
  if (!src && !hasFlat) {
    if (requireCore) throw new KycError("invalid-argument", "Bank details are required.");
    return undefined;
  }

  const bankName = s(src ? src.bankName : data.bankName, 100);
  const accountHolderName = s(src ? (src.accountHolderName ?? src.accountHolder) : data.bankAccountName, 120);
  const rawAcct = src ? src.accountNumber : data.bankAccountNumber;
  const accountNumber = String(rawAcct == null ? "" : rawAcct).replace(/\s+/g, "");
  const rawIfsc = src ? src.ifsc : data.bankIfsc;
  const ifsc = s(rawIfsc, 20).toUpperCase();
  const rawUpi = src ? (src.upiId ?? src.upi) : data.bankUpi;
  const upiId = s(rawUpi, 100);

  if (requireCore || bankName) {
    if (bankName.length < 2) throw new KycError("invalid-argument", "Bank name is required.");
  }
  if (requireCore || accountHolderName) {
    if (accountHolderName.length < 2) throw new KycError("invalid-argument", "Account holder name is required.");
  }
  if (requireCore || accountNumber) {
    if (!ACCT_RE.test(accountNumber)) {
      throw new KycError("invalid-argument", "Bank account number must be 8 to 20 digits.");
    }
  }
  if (requireCore || ifsc) {
    if (!IFSC_RE.test(ifsc)) {
      throw new KycError("invalid-argument", "Invalid IFSC code format.");
    }
  }
  if (upiId && !UPI_RE.test(upiId)) {
    throw new KycError("invalid-argument", "Invalid UPI ID format.");
  }

  const out = {};
  if (bankName) out.bankName = bankName;
  if (accountHolderName) out.accountHolderName = accountHolderName;
  if (accountNumber) out.accountNumber = accountNumber;
  if (ifsc) out.ifsc = ifsc;
  if (upiId) out.upiId = upiId;
  return out;
}

function buildMaskedFlags(priv) {
  const p = priv || {};
  const b = (p.bankDetails && typeof p.bankDetails === "object") ? p.bankDetails : {};
  const docs = (p.documents && typeof p.documents === "object") ? p.documents : {};
  const aadhaarLast4 = p.aadhaarLast4 || "";
  const pan = p.panNumber || "";
  const gst = p.gstNumber || "";
  const acct = b.accountNumber || p.bankAccountNumber || "";
  const upi = b.upiId || p.bankUpi || "";
  const hasAadhaarDoc = !!(docs.aadhaar || p.aadhaarUrl);
  const hasPanDoc = !!(docs.pan || p.panUrl);
  const docKeys = ALLOWED_DOC_KEYS.filter((k) => !!docs[k]);
  if (hasAadhaarDoc && !docKeys.includes("aadhaar")) docKeys.push("aadhaar");
  if (hasPanDoc && !docKeys.includes("pan")) docKeys.push("pan");
  return {
    hasAadhaar: !!aadhaarLast4,
    aadhaarMasked: aadhaarLast4 ? ("••••" + String(aadhaarLast4).slice(-4)) : "",
    hasPan: !!pan,
    panMasked: pan ? maskTail(pan, 4) : "",
    hasGst: !!gst,
    gstMasked: gst ? maskTail(gst, 4) : "",
    hasBankDetails: !!(acct || upi),
    bankMasked: acct ? maskTail(acct, 4) : (upi ? maskTail(upi, 4) : ""),
    hasIfsc: !!(b.ifsc || p.bankIfsc),
    hasAadhaarDoc,
    hasPanDoc,
    hasDocuments: docKeys.length > 0,
    documentTypes: docKeys,
    kycStoredInPrivate: true
  };
}

function extractLegacySensitiveFields(docData) {
  const d = docData || {};
  const out = {};
  if (typeof d.aadhaarLast4 === "string" && d.aadhaarLast4.trim()) out.aadhaarLast4 = d.aadhaarLast4.trim().slice(-4);
  if (!out.aadhaarLast4 && typeof d.aadhaarNumber === "string" && d.aadhaarNumber.trim()) {
    // SR-03: Never propagate raw 12-digit aadhaarNumber — reduce immediately to last 4 digits only
    const digits = d.aadhaarNumber.replace(/\D/g, "");
    if (digits.length >= 4) out.aadhaarLast4 = digits.slice(-4);
  }
  if (typeof d.panNumber === "string" && d.panNumber.trim()) out.panNumber = d.panNumber.trim().toUpperCase();
  if (typeof d.gstNumber === "string" && d.gstNumber.trim()) out.gstNumber = d.gstNumber.trim().toUpperCase();
  if (typeof d.ownerDob === "string" && d.ownerDob.trim()) out.ownerDob = d.ownerDob.trim();

  const flatBank = {};
  if (typeof d.bankName === "string" && d.bankName.trim()) flatBank.bankName = d.bankName.trim();
  if (typeof d.bankAccountName === "string" && d.bankAccountName.trim()) flatBank.accountHolderName = d.bankAccountName.trim();
  if (typeof d.bankAccountNumber === "string" && d.bankAccountNumber.trim()) flatBank.accountNumber = d.bankAccountNumber.replace(/\s+/g, "");
  if (typeof d.bankIfsc === "string" && d.bankIfsc.trim()) flatBank.ifsc = d.bankIfsc.trim().toUpperCase();
  if (typeof d.bankUpi === "string" && d.bankUpi.trim()) flatBank.upiId = d.bankUpi.trim();

  const nestedBank = (d.bankDetails && typeof d.bankDetails === "object") ? {
    bankName: s(d.bankDetails.bankName, 100),
    accountHolderName: s(d.bankDetails.accountHolderName ?? d.bankDetails.accountHolder, 120),
    accountNumber: String(d.bankDetails.accountNumber || "").replace(/\s+/g, ""),
    ifsc: s(d.bankDetails.ifsc, 20).toUpperCase(),
    upiId: s(d.bankDetails.upiId ?? d.bankDetails.upi, 100)
  } : {};

  const mergedBank = {};
  for (const k of ["bankName", "accountHolderName", "accountNumber", "ifsc", "upiId"]) {
    const val = nestedBank[k] || flatBank[k] || "";
    if (val) mergedBank[k] = val;
  }
  if (Object.keys(mergedBank).length) out.bankDetails = mergedBank;

  const docs = (d.documents && typeof d.documents === "object") ? {} : null;
  if (docs) {
    for (const k of ALLOWED_DOC_KEYS) {
      if (typeof d.documents[k] === "string" && d.documents[k].trim()) docs[k] = d.documents[k].trim();
    }
    if (Object.keys(docs).length) out.documents = docs;
  }
  if (typeof d.aadhaarUrl === "string" && d.aadhaarUrl.trim()) out.aadhaarUrl = d.aadhaarUrl.trim();
  if (typeof d.panUrl === "string" && d.panUrl.trim()) out.panUrl = d.panUrl.trim();
  return out;
}

function validateServiceAreas(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.map((x) => s(x, 80)).filter(Boolean).slice(0, 50);
}

function validateSkills(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.map((x) => s(x, 40)).filter(Boolean).slice(0, 30);
}

async function assertCallerActive(context, deps) {
  if (!context || !context.auth || !context.auth.uid) {
    throw new KycError("unauthenticated", "Please sign in.");
  }
  const caller = await authRbac.resolveCallerIdentity(deps.db, context);
  if (caller.suspended) {
    throw new KycError("permission-denied", "Your account is suspended. Please contact support.");
  }
  return caller;
}

async function writeKycAudit(db, entry, deps) {
  const log = Object.assign({
    timestampMs: deps.now ? deps.now() : Date.now(),
    createdAt: deps.serverTimestamp()
  }, entry);
  // Guarantee zero sensitive fields ever enter audit logs
  for (const banned of ["panNumber", "aadhaarLast4", "aadhaarNumber", "gstNumber", "bankDetails", "bankAccountNumber", "bankIfsc", "bankUpi", "ownerDob", "documents", "aadhaarUrl", "panUrl"]) {
    delete log[banned];
  }
  await db.collection("partnerAuditLogs").doc().set(log);
}

/**
 * Partner self-service KYC registration (replaces direct client writes in partner-register.html).
 * Stores raw KYC/bank/DOB/document paths strictly in partnerPrivate/{callerUid}.
 * Stores ONLY public profile + masked flags in partners/{callerUid}.
 */
async function handleSubmitPartnerKyc(data, context, deps) {
  const caller = await assertCallerActive(context, deps);
  const uid = caller.uid;

  assertAllowedKeys(data, ALLOWED_SUBMIT_KEYS, "KYC registration");
  if ("uid" in data && data.uid !== uid) {
    throw new KycError("permission-denied", "You can only submit KYC for your own account.");
  }
  if (typeof deps.rateLimit === "function") {
    const rl = await deps.rateLimit(uid, context, "submitPartnerKyc");
    if (rl && rl.ok === false) {
      throw new KycError("resource-exhausted", "Too many submissions. Please wait a few minutes.");
    }
  }
  if (data.agreementAccepted !== true) {
    throw new KycError("invalid-argument", "You must accept the PackZen Partner Agreement.");
  }

  const nowMs = deps.now ? deps.now() : Date.now();
  const aadhaarLast4 = normalizeAadhaarLast4(data);
  if (!aadhaarLast4) throw new KycError("invalid-argument", "Valid Aadhaar last 4 digits are required.");
  const panNumber = validatePan(data.panNumber, true);
  const gstNumber = validateGst(data.gstNumber);
  const ownerDob = validateDob18Plus(data.ownerDob, nowMs);
  const bankDetails = validateBankDetailsInput(data, true);
  const documents = validateDocumentsMap(data.documents, uid) || {};

  const businessName = s(data.businessName, 200);
  const ownerFirstName = s(data.ownerFirstName, 100);
  const ownerLastName = s(data.ownerLastName, 100);
  const ownerName = s(data.ownerName || `${ownerFirstName} ${ownerLastName}`.trim(), 200);
  const rawPhone = String(data.ownerPhone || data.phone || "").replace(/\D/g, "").replace(/^(91|0)(?=\d{10}$)/, "");
  if (businessName.length < 2) throw new KycError("invalid-argument", "Business name is required.");
  if (ownerName.length < 2) throw new KycError("invalid-argument", "Owner name is required.");
  if (!PHONE_10_RE.test(rawPhone)) throw new KycError("invalid-argument", "Valid 10-digit Indian mobile number is required.");

  const email = s((context.auth.token && context.auth.token.email) || "", 200).toLowerCase();
  const serviceAreas = validateServiceAreas(data.serviceAreas);
  const skills = validateSkills(data.skills);
  const serviceDetails = (data.serviceDetails && typeof data.serviceDetails === "object" && !Array.isArray(data.serviceDetails) && Object.keys(data.serviceDetails).length <= 20)
    ? data.serviceDetails
    : {};

  const privateDoc = {
    uid,
    partnerDocId: uid,
    aadhaarLast4,
    panNumber,
    bankDetails,
    documents,
    kycSchemaVersion: 2,
    updatedBy: uid,
    updatedAt: deps.serverTimestamp()
  };
  if (gstNumber !== undefined) privateDoc.gstNumber = gstNumber;
  if (ownerDob !== undefined) privateDoc.ownerDob = ownerDob;

  const masked = buildMaskedFlags(privateDoc);
  const db = deps.db;
  const pRef = db.collection("partners").doc(uid);
  const privRef = db.collection("partnerPrivate").doc(uid);
  const appRef = db.collection("partnerApplications").doc(uid);
  const uRef = db.collection("users").doc(uid);

  const txOut = await db.runTransaction(async (tx) => {
    const [pSnap, privSnap, uSnap] = await Promise.all([tx.get(pRef), tx.get(privRef), tx.get(uRef)]);
    if (pSnap.exists) {
      const existingStatus = String((pSnap.data() || {}).verificationStatus || "");
      if (existingStatus === "approved") {
        throw new KycError("failed-precondition", "Your partner account is already approved. Use profile settings to update bank details or KYC documents.");
      }
    }
    const existingUserRole = uSnap.exists ? String((uSnap.data() || {}).role || "") : "";
    if (existingUserRole && ["admin", "super_admin", "advisor", "manager"].includes(existingUserRole)) {
      throw new KycError("failed-precondition", "Staff accounts cannot register as partners.");
    }

    // SR-06: Only seed zeroed financial/rating/active fields on initial creation;
    // preserve existing wallet/rating/createdAt on pending/rejected resubmissions.
    const initialSeeds = pSnap.exists ? {} : {
      walletBalance: 0,
      pendingEarnings: 0,
      totalEarnings: 0,
      averageRating: 0,
      totalRatings: 0,
      isOnline: false,
      isActive: false,
      createdAt: deps.serverTimestamp()
    };

    const publicDoc = Object.assign({
      uid,
      email,
      role: "partner",
      verificationStatus: "pending",
      agreementAccepted: true,
      agreementVersion: s(data.agreementVersion || "2026-10", 20),
      businessName,
      businessType: s(data.businessType, 60),
      businessTypeLabel: s(data.businessTypeLabel || data.businessType, 100),
      yearsInBusiness: s(data.yearsInBusiness, 20),
      serviceAreas,
      ownerName,
      ownerFirstName,
      ownerLastName,
      ownerPhone: "+91" + rawPhone,
      phone: rawPhone,
      ownerAddress: s(data.ownerAddress, 500),
      ownerPincode: s(data.ownerPincode, 12),
      vehicleType: s(data.vehicleType, 60),
      vehicleTypeLabel: s(data.vehicleTypeLabel || data.vehicleType, 100),
      vehicleMake: s(data.vehicleMake, 100),
      vehicleYear: s(data.vehicleYear, 10),
      vehicleCount: s(data.vehicleCount, 10),
      vehicleRegNo: s(data.vehicleRegNo, 30).toUpperCase(),
      partnerCategory: s(data.partnerCategory || "movers", 60).toLowerCase(),
      serviceDetails,
      skills,
      kycSubmittedAt: deps.serverTimestamp(),
      tncAcceptedAt: deps.serverTimestamp(),
      updatedAt: deps.serverTimestamp()
    }, masked, initialSeeds);

    const applicationDoc = {
      uid,
      email,
      businessName,
      businessType: publicDoc.businessType,
      ownerName,
      ownerPhone: publicDoc.ownerPhone,
      vehicleType: publicDoc.vehicleType,
      vehicleRegNo: publicDoc.vehicleRegNo,
      serviceAreas,
      status: "pending",
      hasDocuments: masked.hasDocuments,
      documentTypes: masked.documentTypes,
      kycStoredInPrivate: true,
      appliedAt: deps.serverTimestamp(),
      adminNotes: ""
    };

    const privWrite = privSnap && privSnap.exists
      ? privateDoc
      : Object.assign({}, privateDoc, { createdAt: deps.serverTimestamp() });
    tx.set(privRef, privWrite, { merge: true });
    tx.set(pRef, publicDoc, { merge: true });
    tx.set(appRef, applicationDoc, { merge: true });
    return { ok: true, uid, masked };
  });

  await writeKycAudit(db, {
    partnerDocId: uid,
    targetUid: uid,
    action: "partner_kyc_submitted",
    actorUid: uid,
    actorRole: "partner",
    fieldsUpdated: Object.keys(privateDoc).filter((k) => !["uid", "partnerDocId", "updatedBy", "updatedAt", "kycSchemaVersion"].includes(k)),
    documentTypes: masked.documentTypes
  }, deps).catch((err) => {
    (deps.logger || console).warn("kyc_audit_write_failed", { action: "partner_kyc_submitted", uid, error: err && err.message });
  });

  (deps.logger || console).info("partner_kyc_submitted", { uid, documentCount: masked.documentTypes.length });
  return { ok: true, verificationStatus: "pending", kyc: masked };
}

/**
 * Partner self-service profile, bank, and KYC document update (replaces direct client writes in partner.js).
 * Writes raw bank/PAN/GST/doc paths ONLY to partnerPrivate/{callerUid}.
 */
async function handleUpdatePartnerKycDetails(data, context, deps) {
  const caller = await assertCallerActive(context, deps);
  const uid = caller.uid;

  assertAllowedKeys(data, ALLOWED_UPDATE_KEYS, "KYC profile update");
  if ("uid" in data && data.uid !== uid) {
    throw new KycError("permission-denied", "You can only update your own partner profile.");
  }
  if (typeof deps.rateLimit === "function") {
    const rl = await deps.rateLimit(uid, context, "updatePartnerKycDetails");
    if (rl && rl.ok === false) {
      throw new KycError("resource-exhausted", "Too many updates. Please wait a few minutes.");
    }
  }

  const nowMs = deps.now ? deps.now() : Date.now();
  const publicPatch = {};
  if ("businessName" in data) {
    const v = s(data.businessName, 200);
    if (v.length < 2) throw new KycError("invalid-argument", "Business name is required.");
    publicPatch.businessName = v;
  }
  if ("ownerName" in data) {
    const v = s(data.ownerName, 200);
    if (v.length < 2) throw new KycError("invalid-argument", "Owner name is required.");
    publicPatch.ownerName = v;
  }
  if ("phone" in data || "ownerPhone" in data) {
    const raw = String(data.phone || data.ownerPhone || "").replace(/\D/g, "").replace(/^(91|0)(?=\d{10}$)/, "");
    if (!PHONE_10_RE.test(raw)) throw new KycError("invalid-argument", "Valid 10-digit mobile number required.");
    publicPatch.phone = raw;
    publicPatch.ownerPhone = "+91" + raw;
  }
  if ("city" in data) publicPatch.city = s(data.city, 100);
  if ("address" in data) publicPatch.address = s(data.address, 500);

  const bankInput = validateBankDetailsInput(data, false);
  const panNumber = validatePan(data.panNumber, false);
  const gstNumber = validateGst(data.gstNumber);
  const aadhaarLast4 = normalizeAadhaarLast4(data);
  const ownerDob = validateDob18Plus(data.ownerDob, nowMs);
  const docsInput = validateDocumentsMap(data.documents, uid);
  const aadhaarUrl = data.aadhaarUrl !== undefined ? validateStoragePathForUid(data.aadhaarUrl, uid) : undefined;
  const panUrl = data.panUrl !== undefined ? validateStoragePathForUid(data.panUrl, uid) : undefined;

  const db = deps.db;
  const pRef = db.collection("partners").doc(uid);
  const privRef = db.collection("partnerPrivate").doc(uid);

  const result = await db.runTransaction(async (tx) => {
    const [pSnap, privSnap] = await Promise.all([tx.get(pRef), tx.get(privRef)]);
    if (!pSnap.exists) throw new KycError("not-found", "Partner profile not found.");
    const curPriv = privSnap.exists ? (privSnap.data() || {}) : extractLegacySensitiveFields(pSnap.data() || {});
    const nextPriv = Object.assign({}, curPriv, {
      uid,
      partnerDocId: uid,
      kycSchemaVersion: 2,
      updatedBy: uid,
      updatedAt: deps.serverTimestamp()
    });
    const privateFieldsUpdated = [];

    if (bankInput && Object.keys(bankInput).length) {
      nextPriv.bankDetails = Object.assign({}, curPriv.bankDetails || {}, bankInput);
      privateFieldsUpdated.push("bankDetails");
    }
    if (panNumber !== undefined) { nextPriv.panNumber = panNumber; privateFieldsUpdated.push("panNumber"); }
    if (gstNumber !== undefined) { nextPriv.gstNumber = gstNumber; privateFieldsUpdated.push("gstNumber"); }
    if (aadhaarLast4 !== undefined) { nextPriv.aadhaarLast4 = aadhaarLast4; privateFieldsUpdated.push("aadhaarLast4"); }
    if (ownerDob !== undefined) { nextPriv.ownerDob = ownerDob; privateFieldsUpdated.push("ownerDob"); }
    if (docsInput && Object.keys(docsInput).length) {
      nextPriv.documents = Object.assign({}, curPriv.documents || {}, docsInput);
      privateFieldsUpdated.push("documents");
    }
    if (aadhaarUrl) {
      nextPriv.documents = Object.assign({}, nextPriv.documents || {}, { aadhaar: aadhaarUrl });
      nextPriv.aadhaarUrl = aadhaarUrl;
      if (!privateFieldsUpdated.includes("documents")) privateFieldsUpdated.push("documents");
    }
    if (panUrl) {
      nextPriv.documents = Object.assign({}, nextPriv.documents || {}, { pan: panUrl });
      nextPriv.panUrl = panUrl;
      if (!privateFieldsUpdated.includes("documents")) privateFieldsUpdated.push("documents");
    }

    const masked = buildMaskedFlags(nextPriv);
    const mergedPublicPatch = Object.assign({}, publicPatch, { updatedAt: deps.serverTimestamp() });
    if (privateFieldsUpdated.length || privSnap.exists) {
      Object.assign(mergedPublicPatch, masked);
      tx.set(privRef, nextPriv, { merge: true });
    }
    tx.update(pRef, mergedPublicPatch);
    return { masked, privateFieldsUpdated };
  });

  await writeKycAudit(db, {
    partnerDocId: uid,
    targetUid: uid,
    action: "partner_kyc_updated",
    actorUid: uid,
    actorRole: "partner",
    fieldsUpdated: [...Object.keys(publicPatch), ...result.privateFieldsUpdated]
  }, deps).catch((err) => {
    (deps.logger || console).warn("kyc_audit_write_failed", { action: "partner_kyc_updated", uid, error: err && err.message });
  });

  return { ok: true, kyc: result.masked };
}

/**
 * Authenticated partner reads ONLY a masked summary of their own KYC/bank status.
 */
async function handleGetOwnPartnerKycSummary(data, context, deps) {
  const caller = await assertCallerActive(context, deps);
  const uid = caller.uid;
  if (data && data.uid && data.uid !== uid) {
    throw new KycError("permission-denied", "You can only view your own KYC status.");
  }
  if (typeof deps.rateLimit === "function") {
    const rl = await deps.rateLimit(uid, context, "getOwnPartnerKycSummary");
    if (rl && rl.ok === false) {
      throw new KycError("resource-exhausted", "Too many requests. Please wait a few minutes.");
    }
  }
  const db = deps.db;
  const [pSnap, privSnap] = await Promise.all([
    db.collection("partners").doc(uid).get(),
    db.collection("partnerPrivate").doc(uid).get()
  ]);
  if (!pSnap.exists && !privSnap.exists) {
    return { found: false, kyc: null };
  }
  const source = privSnap.exists ? (privSnap.data() || {}) : extractLegacySensitiveFields(pSnap.data() || {});
  const masked = buildMaskedFlags(source);
  masked.kycStoredInPrivate = privSnap.exists;
  return { found: true, kyc: masked };
}

/**
 * Explicitly authorized ADMIN-ONLY server-side KYC review callable.
 * Every invocation writes an immutable partnerAuditLogs entry with ZERO sensitive values.
 * Advisors, drivers, partners, customers, and unauthenticated callers are strictly denied.
 */
async function handleAdminGetPartnerKyc(data, context, deps) {
  if (!context || !context.auth || !context.auth.uid) {
    throw new KycError("unauthenticated", "Please sign in.");
  }
  const isAdm = deps.isAdmin ? await deps.isAdmin(context) : false;
  if (!isAdm) {
    throw new KycError("permission-denied", "Only authorized administrators can view partner KYC details.");
  }
  if (typeof deps.rateLimit === "function") {
    const rl = await deps.rateLimit(context.auth.uid, context, "adminGetPartnerKyc");
    if (rl && rl.ok === false) {
      throw new KycError("resource-exhausted", "Too many KYC review requests. Please wait a few minutes.");
    }
  }
  const targetUid = s(data && (data.uid || data.partnerDocId), 128);
  if (!UID_RE.test(targetUid)) {
    throw new KycError("invalid-argument", "Invalid partner UID.");
  }

  const db = deps.db;
  const [privSnap, pSnap] = await Promise.all([
    db.collection("partnerPrivate").doc(targetUid).get(),
    db.collection("partners").doc(targetUid).get()
  ]);
  if (!privSnap.exists && !pSnap.exists) {
    throw new KycError("not-found", "Partner record not found.");
  }

  const legacyFallback = !privSnap.exists;
  const raw = privSnap.exists ? (privSnap.data() || {}) : extractLegacySensitiveFields(pSnap.data() || {});
  const pData = pSnap.exists ? (pSnap.data() || {}) : {};
  const docs = (raw.documents && typeof raw.documents === "object") ? Object.assign({}, raw.documents) : {};
  if (!docs.aadhaar && raw.aadhaarUrl) docs.aadhaar = raw.aadhaarUrl;
  if (!docs.pan && raw.panUrl) docs.pan = raw.panUrl;

  // SR-07: Fail closed on admin raw KYC read if immutable audit logging fails
  try {
    await writeKycAudit(db, {
      partnerDocId: targetUid,
      targetUid,
      action: "admin_viewed_partner_kyc",
      actorUid: context.auth.uid,
      actorEmail: s(context.auth.token && context.auth.token.email, 160),
      actorRole: "admin",
      legacyFallback
    }, deps);
  } catch (err) {
    (deps.logger || console).error("kyc_audit_write_failed", { action: "admin_viewed_partner_kyc", targetUid, error: err && err.message });
    throw new KycError("internal", "Audit logging unavailable; KYC access blocked.");
  }

  return {
    ok: true,
    uid: targetUid,
    partnerId: pData.partnerId || raw.partnerId || null,
    legacyFallback,
    kycStoredInPrivate: privSnap.exists,
    aadhaarLast4: raw.aadhaarLast4 || "",
    panNumber: raw.panNumber || "",
    gstNumber: raw.gstNumber || "",
    ownerDob: raw.ownerDob || "",
    bankDetails: raw.bankDetails || {},
    documents: docs
  };
}

module.exports = {
  KycError,
  FORBIDDEN_PRIVILEGED_KEYS,
  ALLOWED_DOC_KEYS,
  maskTail,
  normalizeAadhaarLast4,
  validatePan,
  validateGst,
  validateDob18Plus,
  validateStoragePathForUid,
  validateDocumentsMap,
  validateBankDetailsInput,
  buildMaskedFlags,
  extractLegacySensitiveFields,
  handleSubmitPartnerKyc,
  handleUpdatePartnerKycDetails,
  handleGetOwnPartnerKycSummary,
  handleAdminGetPartnerKyc
};
