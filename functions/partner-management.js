/**
 * PackZen 3.0 — Partner ID Management, Attribution, Commission & Payout Engine
 * -----------------------------------------------------------------------------
 * Authoritative server-side module for:
 *   - Collision-safe monotonic Partner IDs: PZP-YYYY-000001
 *   - Dynamic partner categories (default + admin-added)
 *   - Secure partner creation/editing with strict private KYC/bank isolation (partnerPrivate)
 *   - Referral code / Partner ID booking attribution & immutable rule snapshots
 *   - Commission approval, payable, reversal, and adjustment ledger entries
 *   - Manual partner payouts synced to partnerPayouts, commission_ledger, partner transactions, and finance ledger
 *   - Strictly scoped Partner Portal summary (never leaks other partners' or internal business cost data)
 */
"use strict";

const crypto = require("crypto");
const authRbac = require("./auth-rbac");

class PartnerError extends Error {
  constructor(code, msg) {
    super(msg);
    this.code = code;
    this.publicMessage = msg;
  }
}

const DEFAULT_PARTNER_CATEGORIES = Object.freeze([
  { id: "individual_referral", label: "Individual referral partner", active: true, builtIn: true },
  { id: "real_estate_agent", label: "Real estate agent", active: true, builtIn: true },
  { id: "apartment_association", label: "Apartment association", active: true, builtIn: true },
  { id: "corporate_partner", label: "Corporate partner", active: true, builtIn: true },
  { id: "business_referral", label: "Business referral partner", active: true, builtIn: true },
  { id: "logistics_vendor", label: "Logistics vendor", active: true, builtIn: true },
  { id: "home_services_partner", label: "Home Services partner", active: true, builtIn: true },
  { id: "digital_services_partner", label: "Digital services partner", active: true, builtIn: true },
  { id: "other", label: "Other", active: true, builtIn: true },
  // Legacy crew tracks preserved for backward compatibility
  { id: "movers", label: "Packers & Movers crew", active: true, builtIn: true, legacy: true },
  { id: "ac", label: "AC Technician crew", active: true, builtIn: true, legacy: true },
  { id: "vehicle", label: "Vehicle Partner", active: true, builtIn: true, legacy: true }
]);

const VALID_COMMISSION_TYPES = ["percentage", "fixed", "division_specific", "service_specific", "custom"];
const VALID_PARTNER_STATUSES = ["active", "inactive", "suspended", "pending_review"];
const VALID_AGREEMENT_STATUSES = ["active", "pending_signature", "paused", "terminated"];
const VALID_COMMISSION_STATUSES = ["none", "pending", "approved", "payable", "paid", "reversed"];
const NON_COMMISSIONABLE_BOOKING_STATUSES = ["cancelled", "rejected", "not_converted"];
const VALID_DIVISIONS = ["logistics", "home_services", "digital"];

function s(v, max = 300) {
  return String(v == null ? "" : v).trim().slice(0, max);
}

function num(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function roundMoney(v) {
  return Math.round(num(v, 0));
}

function normalizePhone(raw) {
  const digits = String(raw || "").replace(/\D/g, "");
  const ten = digits.length >= 10 ? digits.slice(-10) : digits;
  return /^[6-9]\d{9}$/.test(ten) ? ten : "";
}

function normalizeEmail(raw) {
  const e = s(raw, 160).toLowerCase();
  if (!e) return "";
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) ? e : null;
}

function istYear(nowMs) {
  return new Date(nowMs + 5.5 * 3600000).getUTCFullYear();
}

function formatPartnerId(year, seq) {
  return `PZP-${year}-${String(seq).padStart(6, "0")}`;
}

function maskTail(val, visible = 4) {
  const clean = s(val, 64);
  if (!clean) return "";
  if (clean.length <= visible) return "••••";
  return "••••" + clean.slice(-visible);
}

function maskPhone(raw) {
  const p = String(raw || "").replace(/\D/g, "");
  if (p.length < 4) return "••••••";
  return "••••••" + p.slice(-4);
}

function normalizeCategoryId(raw) {
  return s(raw, 60).toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
}

function mergeCategories(customList) {
  const map = new Map();
  for (const c of DEFAULT_PARTNER_CATEGORIES) map.set(c.id, Object.assign({}, c));
  if (Array.isArray(customList)) {
    for (const raw of customList) {
      if (!raw || !raw.id) continue;
      const id = normalizeCategoryId(raw.id);
      if (!id) continue;
      const existing = map.get(id) || { id, builtIn: false };
      map.set(id, {
        id,
        label: s(raw.label || existing.label || id, 80),
        active: raw.active !== false,
        builtIn: !!existing.builtIn,
        legacy: !!existing.legacy
      });
    }
  }
  return Array.from(map.values());
}

function normalizeRuleNode(node) {
  if (!node || typeof node !== "object") return null;
  const type = node.type === "fixed" ? "fixed" : "percentage";
  const value = Math.max(0, num(node.value ?? node.percentage ?? node.fixedAmount, 0));
  if (type === "percentage" && value > 100) {
    throw new PartnerError("invalid-argument", "Commission percentage cannot exceed 100%.");
  }
  return { type, value: type === "percentage" ? Math.round(value * 100) / 100 : roundMoney(value) };
}

function sanitizeCommissionConfig(raw) {
  const cfg = raw && typeof raw === "object" ? raw : {};
  const type = VALID_COMMISSION_TYPES.includes(cfg.type) ? cfg.type : "percentage";
  const percentage = Math.max(0, num(cfg.percentage, type === "percentage" ? 5 : 0));
  if (percentage > 100) {
    throw new PartnerError("invalid-argument", "Commission percentage must be between 0 and 100.");
  }
  const fixedAmount = Math.max(0, roundMoney(cfg.fixedAmount || 0));

  const divisionRates = {};
  if (cfg.divisionRates && typeof cfg.divisionRates === "object") {
    for (const div of VALID_DIVISIONS) {
      if (cfg.divisionRates[div]) {
        divisionRates[div] = normalizeRuleNode(cfg.divisionRates[div]);
      }
    }
  }

  const serviceRates = {};
  if (cfg.serviceRates && typeof cfg.serviceRates === "object") {
    for (const [k, v] of Object.entries(cfg.serviceRates).slice(0, 40)) {
      const key = s(k, 80);
      if (key && v) serviceRates[key] = normalizeRuleNode(v);
    }
  }

  return {
    type,
    percentage: Math.round(percentage * 100) / 100,
    fixedAmount,
    divisionRates,
    serviceRates,
    allowOnCancelled: cfg.allowOnCancelled === true,
    notes: s(cfg.notes, 240)
  };
}

function sanitizeBankDetails(raw) {
  const b = raw && typeof raw === "object" ? raw : {};
  return {
    accountHolderName: s(b.accountHolderName, 120),
    accountNumber: s(b.accountNumber, 40).replace(/\s+/g, ""),
    ifsc: s(b.ifsc, 20).toUpperCase(),
    bankName: s(b.bankName, 100),
    upiId: s(b.upiId, 100)
  };
}

/**
 * Pure deterministic commission calculation for a single booking.
 * Precedence:
 *   1. Explicit override passed by authorized admin on booking
 *   2. serviceRates[serviceKey] match
 *   3. divisionRates[division] match
 *   4. partner commissionConfig fallback (fixed or percentage)
 */
function calculateCommissionFromRule(commissionConfig, ctx = {}) {
  const cfg = commissionConfig && typeof commissionConfig === "object"
    ? commissionConfig
    : { type: "percentage", percentage: 0, fixedAmount: 0 };
  const baseAmount = Math.max(0, roundMoney(ctx.commissionBaseAmount ?? ctx.finalAgreedAmount ?? ctx.total ?? 0));
  const division = VALID_DIVISIONS.includes(ctx.division) ? ctx.division : "logistics";
  const serviceKey = s(ctx.serviceType || ctx.serviceCategory || "", 80);

  if (ctx.explicitCommissionAmount !== undefined && ctx.explicitCommissionAmount !== null && ctx.explicitCommissionAmount !== "") {
    const manual = Math.max(0, roundMoney(ctx.explicitCommissionAmount));
    return {
      ruleType: "manual_override",
      rateValue: manual,
      commissionBaseAmount: baseAmount,
      commissionAmount: manual,
      ruleLabel: `Custom agreement / manual ₹${manual}`
    };
  }

  let rule = null;
  let sourceTag = "default";
  if (serviceKey && cfg.serviceRates && cfg.serviceRates[serviceKey]) {
    rule = cfg.serviceRates[serviceKey];
    sourceTag = `service:${serviceKey}`;
  } else if (cfg.divisionRates && cfg.divisionRates[division]) {
    rule = cfg.divisionRates[division];
    sourceTag = `division:${division}`;
  } else if (cfg.type === "fixed") {
    rule = { type: "fixed", value: roundMoney(cfg.fixedAmount) };
    sourceTag = "default:fixed";
  } else {
    rule = { type: "percentage", value: num(cfg.percentage, 0) };
    sourceTag = "default:percentage";
  }

  const amount = rule.type === "fixed"
    ? Math.max(0, roundMoney(rule.value))
    : Math.max(0, Math.round((baseAmount * num(rule.value, 0)) / 100));

  const ruleLabel = rule.type === "fixed"
    ? `Fixed ₹${rule.value} (${sourceTag})`
    : `${rule.value}% of ₹${baseAmount} (${sourceTag})`;

  return {
    ruleType: rule.type,
    rateValue: rule.value,
    commissionBaseAmount: baseAmount,
    commissionAmount: amount,
    ruleLabel
  };
}

/**
 * Generates next monotonic collision-safe Partner ID inside an active transaction.
 * Respects Firestore "all reads before writes" rule: caller can invoke readPartnerCounterTx
 * during the read phase, then writePartnerCounterTx during the write phase.
 */
async function readPartnerCounterTx(tx, db, nowMs) {
  const counterRef = db.collection("settings").doc("partnerCounter");
  const counterSnap = await tx.get(counterRef);
  const currentSeq = counterSnap.exists ? Math.max(0, Number((counterSnap.data() || {}).seq || 0)) : 0;
  let seq = currentSeq + 1;
  const year = istYear(nowMs || Date.now());
  let candidateId = formatPartnerId(year, seq);

  // Collision check against partnerIdIndex
  for (let attempt = 0; attempt < 10; attempt++) {
    const idxRef = db.collection("partnerIdIndex").doc(candidateId);
    const idxSnap = await tx.get(idxRef);
    if (!idxSnap.exists) {
      return { counterRef, seq, partnerId: candidateId, idxRef };
    }
    seq += 1;
    candidateId = formatPartnerId(year, seq);
  }
  throw new PartnerError("aborted", "Could not allocate a unique Partner ID. Please retry.");
}

function writePartnerCounterTx(tx, counterState, partnerDocId, serverTimestampVal) {
  tx.set(counterState.counterRef, {
    seq: counterState.seq,
    lastPartnerId: counterState.partnerId,
    updatedAt: serverTimestampVal
  }, { merge: true });
  tx.set(counterState.idxRef, {
    partnerId: counterState.partnerId,
    partnerDocId,
    createdAt: serverTimestampVal
  });
}

function resolveRefLookupIds(refInput) {
  if (!refInput) return null;
  const raw = s(typeof refInput === "object" ? (refInput.partnerId || refInput.referralCode || refInput.partnerDocId) : refInput, 80);
  if (!raw) return null;
  return {
    upper: raw.toUpperCase(),
    raw
  };
}

/**
 * Transactional read-phase partner lookup by partnerDocId, partnerId (PZP-...), or referralCode.
 * Performs reads only. Returns null if input empty; throws not-found / failed-precondition if invalid.
 */
async function readPartnerAttributionTx(tx, db, input = {}) {
  const partnerDocIdInput = s(input.partnerDocId, 128);
  const partnerIdInput = s(input.partnerId, 40).toUpperCase();
  const refCodeInput = s(input.referralCode, 40).toUpperCase();

  if (!partnerDocIdInput && !partnerIdInput && !refCodeInput) return null;

  let resolvedDocId = partnerDocIdInput || null;

  if (!resolvedDocId && partnerIdInput) {
    const idxSnap = await tx.get(db.collection("partnerIdIndex").doc(partnerIdInput));
    if (idxSnap.exists && idxSnap.data() && idxSnap.data().partnerDocId) {
      resolvedDocId = idxSnap.data().partnerDocId;
    } else if (/^PZP-\d{4}-\d{4,10}$/.test(partnerIdInput)) {
      resolvedDocId = partnerIdInput;
    }
  }

  if (!resolvedDocId && refCodeInput) {
    const refIdxSnap = await tx.get(db.collection("referralCodeIndex").doc(refCodeInput));
    if (refIdxSnap.exists && refIdxSnap.data() && refIdxSnap.data().partnerDocId) {
      resolvedDocId = refIdxSnap.data().partnerDocId;
    } else {
      const idxSnap = await tx.get(db.collection("partnerIdIndex").doc(refCodeInput));
      if (idxSnap.exists && idxSnap.data() && idxSnap.data().partnerDocId) {
        resolvedDocId = idxSnap.data().partnerDocId;
      }
    }
  }

  if (!resolvedDocId) {
    throw new PartnerError("not-found", "Selected Partner ID / referral code was not found.");
  }

  const partnerRef = db.collection("partners").doc(resolvedDocId);
  const partnerSnap = await tx.get(partnerRef);
  if (!partnerSnap.exists) {
    throw new PartnerError("not-found", "Referenced partner record does not exist.");
  }

  const p = partnerSnap.data() || {};
  const status = p.partnerStatus || (p.verificationStatus === "approved" ? "active" : p.verificationStatus) || "active";
  if (status === "suspended" || p.agreementStatus === "terminated") {
    throw new PartnerError("failed-precondition", "This partner account is suspended or terminated and cannot accept new bookings.");
  }

  return {
    partnerRef,
    partnerDocId: resolvedDocId,
    partnerUid: p.uid || (resolvedDocId.startsWith("PZP-") ? null : resolvedDocId),
    partnerId: p.partnerId || resolvedDocId,
    partnerName: p.ownerName || p.businessName || p.partnerId || "PackZen Partner",
    businessName: p.businessName || "",
    partnerCategory: p.partnerCategory || "individual_referral",
    referralCode: p.referralCode || p.partnerId || resolvedDocId,
    commissionConfig: sanitizeCommissionConfig(p.commissionConfig || {})
  };
}

/**
 * Admin: Manage configurable partner categories
 */
async function handleManagePartnerCategories(data, context, deps) {
  if (!context || !context.auth) throw new PartnerError("unauthenticated", "Please sign in.");
  if (!(await deps.isAdmin(context))) throw new PartnerError("permission-denied", "Admin access required.");

  const op = s(data && data.op, 20) || "list";
  const db = deps.db;
  const catRef = db.collection("settings").doc("partnerCategories");
  const snap = await catRef.get();
  const custom = snap.exists && Array.isArray((snap.data() || {}).categories) ? snap.data().categories : [];

  if (op === "list") {
    return { categories: mergeCategories(custom) };
  }

  if (op === "upsert" || op === "toggle") {
    const rawCat = (data && data.category) || data || {};
    const label = s(rawCat.label, 80);
    const id = normalizeCategoryId(rawCat.id || label);
    if (!id || id.length < 2) throw new PartnerError("invalid-argument", "Provide a valid category name.");
    if (op === "upsert" && label.length < 2) throw new PartnerError("invalid-argument", "Category label is required.");

    const next = custom.filter((c) => normalizeCategoryId(c && c.id) !== id);
    const existingAll = mergeCategories(custom).find((c) => c.id === id);
    next.push({
      id,
      label: label || (existingAll && existingAll.label) || id,
      active: rawCat.active !== undefined ? !!rawCat.active : true
    });
    await catRef.set({ categories: next, updatedAt: deps.serverTimestamp(), updatedBy: context.auth.uid }, { merge: true });
    return { ok: true, categoryId: id, categories: mergeCategories(next) };
  }

  throw new PartnerError("invalid-argument", "Unsupported category operation.");
}

/**
 * Admin: Create Partner with monotonic backend-generated Partner ID (PZP-YYYY-000001)
 */
async function handleCreatePartner(data, context, deps) {
  if (!context || !context.auth) throw new PartnerError("unauthenticated", "Please sign in.");
  if (!(await deps.isAdmin(context))) throw new PartnerError("permission-denied", "Only admins can create partners.");

  const d = data && typeof data === "object" ? data : {};
  const ownerName = s(d.ownerName || d.partnerName || d.name, 120);
  if (ownerName.length < 2) throw new PartnerError("invalid-argument", "Partner name is required.");

  const phone = normalizePhone(d.phone || d.ownerPhone);
  if (!phone) throw new PartnerError("invalid-argument", "Enter a valid 10-digit Indian mobile number.");

  const altPhoneRaw = s(d.altPhone, 24);
  const altPhone = altPhoneRaw ? normalizePhone(altPhoneRaw) : "";
  if (altPhoneRaw && !altPhone) throw new PartnerError("invalid-argument", "Alternate mobile number is invalid.");

  const email = normalizeEmail(d.email);
  if (email === null) throw new PartnerError("invalid-argument", "Enter a valid email address.");

  const businessName = s(d.businessName, 140);
  const category = normalizeCategoryId(d.partnerCategory || "individual_referral") || "individual_referral";
  const address = s(d.address, 260);
  const city = s(d.city || "Bengaluru", 80);
  const state = s(d.state || "Karnataka", 80);
  const gstNumber = s(d.gstNumber || d.gst, 24).toUpperCase();
  const panNumber = s(d.panNumber || d.pan, 16).toUpperCase();
  const bankDetails = sanitizeBankDetails(d.bankDetails || {});
  const referralSource = s(d.referralSource || "direct", 80);
  const commissionConfig = sanitizeCommissionConfig(d.commissionConfig || {
    type: d.commissionType || "percentage",
    percentage: d.commissionPercentage ?? 5,
    fixedAmount: d.commissionFixedAmount ?? 0
  });
  const agreementStatus = VALID_AGREEMENT_STATUSES.includes(d.agreementStatus) ? d.agreementStatus : "active";
  const partnerStatus = VALID_PARTNER_STATUSES.includes(d.partnerStatus) ? d.partnerStatus : "active";
  const notes = s(d.notes, 600);
  const requestedRefCode = s(d.referralCode, 32).toUpperCase().replace(/[^A-Z0-9_-]/g, "");

  const db = deps.db;
  const nowMs = deps.now ? deps.now() : Date.now();

  // Check category validity against default + custom categories
  const catSnap = await db.collection("settings").doc("partnerCategories").get();
  const customCats = catSnap.exists && Array.isArray((catSnap.data() || {}).categories) ? catSnap.data().categories : [];
  const validCategories = mergeCategories(customCats);
  if (!validCategories.some((c) => c.id === category && c.active !== false)) {
    throw new PartnerError("invalid-argument", "Selected partner category is not active or valid.");
  }

  // Optional portal auth account creation (email + createPortalLogin)
  let portalAccount = { uid: null, setPasswordLink: null, accountCreated: false };
  if (email && d.createPortalLogin !== false && typeof deps.resolvePartnerAccount === "function") {
    const res = await deps.resolvePartnerAccount({ name: ownerName, phone, email }, context.auth.uid);
    if (res && res.uid) {
      portalAccount = res;
    }
  }

  const result = await db.runTransaction(async (tx) => {
    const counterState = await readPartnerCounterTx(tx, db, nowMs);
    const partnerId = counterState.partnerId;
    const docId = portalAccount.uid || partnerId;
    const pRef = db.collection("partners").doc(docId);
    const privRef = db.collection("partnerPrivate").doc(docId);
    const refCode = requestedRefCode || partnerId;
    const refIdxRef = db.collection("referralCodeIndex").doc(refCode);

    const existingPartnerSnap = await tx.get(pRef);
    const refIdxSnap = await tx.get(refIdxRef);
    if (existingPartnerSnap.exists && (existingPartnerSnap.data() || {}).partnerId) {
      throw new PartnerError("already-exists", "A partner account already exists for this login/email.");
    }
    if (refIdxSnap.exists) {
      throw new PartnerError("already-exists", `Referral code "${refCode}" is already assigned to another partner.`);
    }

    const uRef = portalAccount.uid ? db.collection("users").doc(portalAccount.uid) : null;
    const uSnap = uRef ? await tx.get(uRef) : null;

    // All writes follow all reads
    writePartnerCounterTx(tx, counterState, docId, deps.serverTimestamp());
    tx.set(refIdxRef, {
      referralCode: refCode,
      partnerId,
      partnerDocId: docId,
      createdAt: deps.serverTimestamp()
    });

    const publicDoc = {
      partnerId,
      uid: portalAccount.uid || null,
      ownerName,
      ownerPhone: "+91" + phone,
      phone,
      altPhone: altPhone ? "+91" + altPhone : "",
      email: email || "",
      businessName,
      partnerCategory: category,
      address,
      city,
      state,
      hasGst: !!gstNumber,
      gstMasked: gstNumber ? maskTail(gstNumber, 4) : "",
      hasPan: !!panNumber,
      panMasked: panNumber ? maskTail(panNumber, 4) : "",
      hasBankDetails: !!(bankDetails.accountNumber || bankDetails.upiId),
      bankMasked: bankDetails.accountNumber ? maskTail(bankDetails.accountNumber, 4) : (bankDetails.upiId ? maskTail(bankDetails.upiId, 4) : ""),
      referralSource,
      referralCode: refCode,
      referralLink: `https://packzenblr.in/?partnerRef=${encodeURIComponent(refCode)}`,
      commissionConfig,
      agreementStatus,
      partnerStatus,
      verificationStatus: partnerStatus === "active" ? "approved" : (partnerStatus === "suspended" ? "rejected" : "pending"),
      totalEnquiries: 0,
      totalConvertedBookings: 0,
      totalCompletedBookings: 0,
      totalCancelledBookings: 0,
      totalReferralRevenue: 0,
      totalCommissionEarned: 0,
      commissionPending: 0,
      commissionPayable: 0,
      totalCommissionPaid: 0,
      notes,
      createdBy: context.auth.uid,
      createdAt: deps.serverTimestamp(),
      updatedAt: deps.serverTimestamp()
    };

    tx.set(pRef, publicDoc, { merge: true });
    tx.set(privRef, {
      partnerId,
      partnerDocId: docId,
      uid: portalAccount.uid || null,
      gstNumber,
      panNumber,
      bankDetails,
      updatedBy: context.auth.uid,
      updatedAt: deps.serverTimestamp()
    }, { merge: true });

    if (uRef) {
      const existingRole = uSnap && uSnap.exists ? (uSnap.data() || {}).role : null;
      const safeRole = existingRole && ["admin", "manager", "advisor", "driver"].includes(existingRole) ? existingRole : "partner";
      tx.set(uRef, Object.assign({
        name: ownerName,
        phone,
        email: email || null,
        role: safeRole,
        partnerId,
        partnerDocId: docId,
        referralCode: refCode,
        updatedAt: deps.serverTimestamp()
      }, uSnap && uSnap.exists ? {} : { createdAt: deps.serverTimestamp() }), { merge: true });
    }

    const logRef = db.collection("partnerAuditLogs").doc();
    tx.set(logRef, {
      partnerDocId: docId,
      partnerId,
      action: "partner_created",
      actorUid: context.auth.uid,
      actorEmail: s(context.auth.token && context.auth.token.email, 160),
      after: { ownerName, partnerCategory: category, commissionConfig, agreementStatus, partnerStatus, referralCode: refCode },
      timestampMs: nowMs,
      createdAt: deps.serverTimestamp()
    });

    return {
      ok: true,
      partnerDocId: docId,
      partnerId,
      referralCode: refCode,
      referralLink: publicDoc.referralLink,
      uid: portalAccount.uid || null,
      setPasswordLink: portalAccount.setPasswordLink || null,
      accountCreated: !!portalAccount.accountCreated
    };
  });

  if (result && result.uid && typeof deps.syncClaims === "function") {
    await deps.syncClaims(result.uid).catch(() => {});
  }
  return result;
}

/**
 * Admin: Update editable partner details, status, agreement, or future commissionConfig.
 * Partner ID is strictly immutable. Existing bookings retain their commission snapshot.
 */
async function handleUpdatePartner(data, context, deps) {
  if (!context || !context.auth) throw new PartnerError("unauthenticated", "Please sign in.");
  if (!(await deps.isAdmin(context))) throw new PartnerError("permission-denied", "Only admins can update partners.");

  const d = data && typeof data === "object" ? data : {};
  const partnerDocId = s(d.partnerDocId || d.docId || d.uid, 128);
  if (!partnerDocId) throw new PartnerError("invalid-argument", "partnerDocId is required.");

  const db = deps.db;
  const nowMs = deps.now ? deps.now() : Date.now();
  const pRef = db.collection("partners").doc(partnerDocId);
  const privRef = db.collection("partnerPrivate").doc(partnerDocId);

  const txResult = await db.runTransaction(async (tx) => {
    const pSnap = await tx.get(pRef);
    if (!pSnap.exists) throw new PartnerError("not-found", "Partner not found.");
    const cur = pSnap.data() || {};
    const privSnap = await tx.get(privRef);
    const curPriv = privSnap.exists ? (privSnap.data() || {}) : {};

    if ("partnerId" in d && s(d.partnerId, 40) && s(d.partnerId, 40) !== cur.partnerId) {
      throw new PartnerError("invalid-argument", "Partner ID is permanent and immutable.");
    }

    const patch = { updatedAt: deps.serverTimestamp(), updatedBy: context.auth.uid };
    const privPatch = {};
    const changes = {};

    const track = (field, nextVal) => {
      if (JSON.stringify(cur[field] ?? null) !== JSON.stringify(nextVal ?? null)) {
        changes[field] = { from: cur[field] ?? null, to: nextVal ?? null };
        patch[field] = nextVal;
      }
    };

    if ("ownerName" in d || "partnerName" in d || "name" in d) {
      const name = s(d.ownerName || d.partnerName || d.name, 120);
      if (name.length < 2) throw new PartnerError("invalid-argument", "Partner name must be at least 2 characters.");
      track("ownerName", name);
    }
    if ("phone" in d || "ownerPhone" in d) {
      const phone = normalizePhone(d.phone || d.ownerPhone);
      if (!phone) throw new PartnerError("invalid-argument", "Valid 10-digit mobile number required.");
      track("phone", phone);
      patch.ownerPhone = "+91" + phone;
    }
    if ("altPhone" in d) {
      const alt = s(d.altPhone, 24);
      if (alt) {
        const cleanAlt = normalizePhone(alt);
        if (!cleanAlt) throw new PartnerError("invalid-argument", "Alternate mobile number invalid.");
        track("altPhone", "+91" + cleanAlt);
      } else {
        track("altPhone", "");
      }
    }
    if ("email" in d) {
      const email = normalizeEmail(d.email);
      if (email === null) throw new PartnerError("invalid-argument", "Invalid email format.");
      track("email", email);
    }
    if ("businessName" in d) track("businessName", s(d.businessName, 140));
    if ("partnerCategory" in d) {
      const cat = normalizeCategoryId(d.partnerCategory);
      if (!cat) throw new PartnerError("invalid-argument", "Invalid partner category.");
      track("partnerCategory", cat);
    }
    if ("address" in d) track("address", s(d.address, 260));
    if ("city" in d) track("city", s(d.city, 80));
    if ("state" in d) track("state", s(d.state, 80));
    if ("referralSource" in d) track("referralSource", s(d.referralSource, 80));
    if ("notes" in d) track("notes", s(d.notes, 600));

    if ("agreementStatus" in d) {
      if (!VALID_AGREEMENT_STATUSES.includes(d.agreementStatus)) {
        throw new PartnerError("invalid-argument", "Invalid agreement status.");
      }
      track("agreementStatus", d.agreementStatus);
    }
    if ("partnerStatus" in d) {
      if (!VALID_PARTNER_STATUSES.includes(d.partnerStatus)) {
        throw new PartnerError("invalid-argument", "Invalid partner status.");
      }
      track("partnerStatus", d.partnerStatus);
      patch.verificationStatus = d.partnerStatus === "active" ? "approved" : (d.partnerStatus === "suspended" ? "rejected" : "pending");
      if (d.partnerStatus === "active" && !("partnerAccessRevoked" in d)) {
        track("partnerAccessRevoked", false);
      } else if (["suspended", "inactive", "revoked", "rejected"].includes(d.partnerStatus) && !("partnerAccessRevoked" in d)) {
        track("partnerAccessRevoked", true);
      }
    }
    if ("partnerAccessRevoked" in d) {
      if (typeof d.partnerAccessRevoked !== "boolean") {
        throw new PartnerError("invalid-argument", "partnerAccessRevoked must be a boolean.");
      }
      track("partnerAccessRevoked", d.partnerAccessRevoked);
    }
    if ("commissionConfig" in d) {
      const nextCfg = sanitizeCommissionConfig(d.commissionConfig);
      track("commissionConfig", nextCfg);
    }

    if ("gstNumber" in d || "gst" in d) {
      const gst = s(d.gstNumber ?? d.gst, 24).toUpperCase();
      privPatch.gstNumber = gst;
      patch.hasGst = !!gst;
      patch.gstMasked = gst ? maskTail(gst, 4) : "";
      changes.gstUpdated = true;
    }
    if ("panNumber" in d || "pan" in d) {
      const pan = s(d.panNumber ?? d.pan, 16).toUpperCase();
      privPatch.panNumber = pan;
      patch.hasPan = !!pan;
      patch.panMasked = pan ? maskTail(pan, 4) : "";
      changes.panUpdated = true;
    }
    if ("bankDetails" in d && d.bankDetails && typeof d.bankDetails === "object") {
      const bank = sanitizeBankDetails(d.bankDetails);
      privPatch.bankDetails = bank;
      patch.hasBankDetails = !!(bank.accountNumber || bank.upiId);
      patch.bankMasked = bank.accountNumber ? maskTail(bank.accountNumber, 4) : (bank.upiId ? maskTail(bank.upiId, 4) : "");
      changes.bankDetailsUpdated = true;
    }

    tx.set(pRef, patch, { merge: true });
    if (Object.keys(privPatch).length) {
      tx.set(privRef, Object.assign({
        partnerId: cur.partnerId || partnerDocId,
        partnerDocId,
        uid: cur.uid || null,
        updatedBy: context.auth.uid,
        updatedAt: deps.serverTimestamp()
      }, curPriv, privPatch), { merge: true });
    }

    const logRef = db.collection("partnerAuditLogs").doc();
    tx.set(logRef, {
      partnerDocId,
      partnerId: cur.partnerId || partnerDocId,
      action: "partner_updated",
      actorUid: context.auth.uid,
      actorEmail: s(context.auth.token && context.auth.token.email, 160),
      changes,
      timestampMs: nowMs,
      createdAt: deps.serverTimestamp()
    });

    return {
      ok: true,
      partnerDocId,
      partnerId: cur.partnerId || partnerDocId,
      changedFields: Object.keys(changes),
      _syncUid: (changes.partnerStatus || changes.partnerAccessRevoked) ? (cur.uid || partnerDocId) : null,
      _revokeTokens: !!(
        (changes.partnerAccessRevoked && patch.partnerAccessRevoked === true) ||
        (changes.partnerStatus && patch.partnerStatus !== "active")
      )
    };
  });

  if (txResult._syncUid && typeof deps.syncClaims === "function") {
    await deps.syncClaims(txResult._syncUid).catch(() => {});
  }
  if (txResult._revokeTokens && txResult._syncUid && typeof deps.revokeRefreshTokens === "function") {
    await deps.revokeRefreshTokens(txResult._syncUid).catch(() => {});
  }
  delete txResult._syncUid;
  delete txResult._revokeTokens;
  return txResult;
}

/**
 * Admin: List partners with optional filter and private detail attachment for single edit modal
 */
async function handleListPartners(data, context, deps) {
  if (!context || !context.auth) throw new PartnerError("unauthenticated", "Please sign in.");
  const role = deps.staffRole ? await deps.staffRole(context) : ((await deps.isAdmin(context)) ? "admin" : null);
  if (!["admin", "manager", "advisor"].includes(role)) {
    throw new PartnerError("permission-denied", "Staff access required.");
  }

  const db = deps.db;
  const filters = data && typeof data === "object" ? data : {};
  const snap = await db.collection("partners").limit(400).get();
  let rows = snap.docs ? snap.docs.map((doc) => Object.assign({ partnerDocId: doc.id }, doc.data())) : [];

  const q = s(filters.query, 100).toLowerCase();
  const cat = normalizeCategoryId(filters.category);
  const st = s(filters.status, 32);

  rows = rows.filter((p) => {
    if (cat && cat !== "all" && p.partnerCategory !== cat) return false;
    const pStatus = p.partnerStatus || (p.verificationStatus === "approved" ? "active" : p.verificationStatus) || "pending";
    if (st && st !== "all" && pStatus !== st && p.verificationStatus !== st) return false;
    if (q) {
      const hay = [p.partnerId, p.ownerName, p.businessName, p.phone, p.ownerPhone, p.email, p.referralCode].join(" ").toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  rows.sort((a, b) => {
    const am = a.createdAt && a.createdAt.toMillis ? a.createdAt.toMillis() : 0;
    const bm = b.createdAt && b.createdAt.toMillis ? b.createdAt.toMillis() : 0;
    return bm - am;
  });

  let privateDetail = null;
  if (filters.includePrivateDocId && role === "admin") {
    const targetDocId = s(filters.includePrivateDocId, 128);
    const privSnap = await db.collection("partnerPrivate").doc(targetDocId).get();
    if (privSnap.exists) privateDetail = privSnap.data();
    // Immutable audit trail with ZERO sensitive KYC/bank values logged (B-11, SR-07 fail-closed)
    if (typeof db.collection("partnerAuditLogs").doc === "function") {
      try {
        await db.collection("partnerAuditLogs").doc().set({
          partnerDocId: targetDocId,
          action: "admin_viewed_partner_kyc",
          source: "adminListPartners",
          actorUid: context.auth.uid,
          actorEmail: s(context.auth.token && context.auth.token.email, 160),
          actorRole: "admin",
          foundPrivateDoc: !!privSnap.exists,
          timestampMs: deps.now ? deps.now() : Date.now(),
          createdAt: deps.serverTimestamp()
        });
      } catch (auditErr) {
        (deps.logger || console).error("kyc_audit_write_failed", { action: "admin_viewed_partner_kyc", source: "adminListPartners", partnerDocId: targetDocId, error: auditErr && auditErr.message });
        throw new PartnerError("internal", "Audit logging unavailable; private partner access blocked.");
      }
    }
  }

  return { partners: rows, privateDetail };
}

/**
 * Admin: Approve, mark payable, reverse, or adjust commission on an attributed booking.
 * Enforces cancellation/rejection guard unless allowCommissionOnCancelled === true.
 */
async function handleManageCommission(data, context, deps) {
  if (!context || !context.auth) throw new PartnerError("unauthenticated", "Please sign in.");
  if (!(await deps.isAdmin(context))) throw new PartnerError("permission-denied", "Only admins can manage partner commissions.");

  const d = data && typeof data === "object" ? data : {};
  const bookingId = s(d.bookingId, 128);
  const action = s(d.action, 24);
  const reason = s(d.reason, 300);
  if (!bookingId) throw new PartnerError("invalid-argument", "bookingId is required.");
  if (!["approve", "mark_payable", "reverse", "adjust"].includes(action)) {
    throw new PartnerError("invalid-argument", "Action must be approve, mark_payable, reverse, or adjust.");
  }

  const db = deps.db;
  const nowMs = deps.now ? deps.now() : Date.now();
  const bRef = db.collection("bookings").doc(bookingId);

  return db.runTransaction(async (tx) => {
    const bSnap = await tx.get(bRef);
    if (!bSnap.exists) throw new PartnerError("not-found", "Booking not found.");
    const b = bSnap.data() || {};

    if (!b.partnerDocId && !b.partnerId) {
      throw new PartnerError("failed-precondition", "This booking is not attributed to any partner.");
    }
    const partnerDocId = b.partnerDocId || b.partnerId;
    const pRef = db.collection("partners").doc(partnerDocId);
    const pSnap = await tx.get(pRef);
    const p = pSnap.exists ? (pSnap.data() || {}) : {};

    const curAmount = roundMoney(b.commissionAmount || 0);
    const curStatus = s(b.commissionStatus || "pending", 32);
    const bookingStatus = s(b.status || "", 40).toLowerCase();
    const allowCancelled = !!(b.allowCommissionOnCancelled || (b.commissionRuleSnapshot && b.commissionRuleSnapshot.allowOnCancelled) || (p.commissionConfig && p.commissionConfig.allowOnCancelled));

    if ((action === "approve" || action === "mark_payable") && NON_COMMISSIONABLE_BOOKING_STATUSES.includes(bookingStatus) && !allowCancelled) {
      throw new PartnerError("failed-precondition", `Cannot approve commission while booking status is "${bookingStatus}".`);
    }
    if ((action === "approve" || action === "mark_payable" || action === "adjust") && curStatus === "paid") {
      throw new PartnerError("failed-precondition", "Commission for this booking is already marked paid.");
    }
    if (action === "reverse" && curStatus === "reversed") {
      throw new PartnerError("failed-precondition", "Commission is already reversed.");
    }
    if (action === "reverse" && !reason) {
      throw new PartnerError("invalid-argument", "Please provide a reason for commission reversal.");
    }

    let nextStatus = curStatus;
    let nextAmount = curAmount;
    let deltaAmount = 0;

    if (action === "approve") {
      nextStatus = "approved";
    } else if (action === "mark_payable") {
      nextStatus = "payable";
    } else if (action === "reverse") {
      nextStatus = "reversed";
      nextAmount = 0;
      deltaAmount = -curAmount;
    } else if (action === "adjust") {
      const adjusted = roundMoney(d.amount);
      if (!Number.isFinite(adjusted) || adjusted < 0) {
        throw new PartnerError("invalid-argument", "Adjusted commission amount must be zero or positive.");
      }
      if (!reason) throw new PartnerError("invalid-argument", "Provide a reason for adjusting commission.");
      deltaAmount = adjusted - curAmount;
      nextAmount = adjusted;
      if (curStatus === "none" || curStatus === "reversed") nextStatus = "pending";
    }

    // Update partner balance summaries safely based on status transition
    let totalEarned = roundMoney(p.totalCommissionEarned || 0);
    let pending = roundMoney(p.commissionPending || 0);
    let payable = roundMoney(p.commissionPayable || 0);

    if (action === "mark_payable" && curStatus !== "payable" && curStatus !== "reversed" && curStatus !== "paid") {
      pending = Math.max(0, pending - curAmount);
      payable += curAmount;
    } else if (action === "reverse") {
      if (curStatus === "payable") payable = Math.max(0, payable - curAmount);
      else if (curStatus === "pending" || curStatus === "approved") pending = Math.max(0, pending - curAmount);
      totalEarned = Math.max(0, totalEarned - curAmount);
    } else if (action === "adjust") {
      totalEarned = Math.max(0, totalEarned + deltaAmount);
      if (curStatus === "payable") payable = Math.max(0, payable + deltaAmount);
      else pending = Math.max(0, pending + deltaAmount);
    }

    const bookingUpdate = {
      commissionAmount: nextAmount,
      commissionStatus: nextStatus,
      commissionUpdatedAt: deps.serverTimestamp(),
      commissionUpdatedBy: context.auth.uid
    };
    if (action === "reverse") bookingUpdate.reversedCommissionAmount = curAmount;
    tx.update(bRef, bookingUpdate);

    if (pSnap.exists) {
      tx.update(pRef, {
        totalCommissionEarned: totalEarned,
        commissionPending: pending,
        commissionPayable: payable,
        updatedAt: deps.serverTimestamp()
      });
    }

    const clRef = db.collection("commission_ledger").doc();
    tx.set(clRef, {
      partnerDocId,
      partnerUid: b.partnerUid || p.uid || null,
      partnerId: b.partnerId || p.partnerId || partnerDocId,
      bookingId,
      bookingRef: b.bookingRef || null,
      type: action === "reverse" ? "reversal" : (action === "adjust" ? "adjustment" : action),
      previousAmount: curAmount,
      newAmount: nextAmount,
      deltaAmount,
      status: nextStatus,
      reason,
      actorUid: context.auth.uid,
      timestampMs: nowMs,
      createdAt: deps.serverTimestamp()
    });

    const auditRef = db.collection("bookingAuditLogs").doc();
    tx.set(auditRef, {
      bookingId,
      bookingRef: b.bookingRef || null,
      action: `commission_${action}`,
      actorUid: context.auth.uid,
      actorEmail: s(context.auth.token && context.auth.token.email, 160),
      changes: {
        commissionStatus: { from: curStatus, to: nextStatus },
        commissionAmount: { from: curAmount, to: nextAmount }
      },
      reason,
      timestampMs: nowMs,
      createdAt: deps.serverTimestamp()
    });

    const evRef = bRef.collection("events").doc();
    tx.set(evRef, {
      type: `commission_${action}`,
      actorUid: context.auth.uid,
      actorRole: "admin",
      note: reason || `Commission ${action}`,
      at: deps.serverTimestamp(),
      timestampMs: nowMs
    });

    return { ok: true, bookingId, commissionStatus: nextStatus, commissionAmount: nextAmount };
  });
}

/**
 * Admin: Record manual partner payout (UPI / NEFT / Bank transfer / Cash) atomically.
 * Creates partnerPayouts entry, commission_ledger debit, partners/{docId}/transactions entry,
 * and unified finance ledger entry, plus marks specified bookingIds as commissionStatus = "paid".
 */
async function handleRecordPartnerPayout(data, context, deps) {
  if (!context || !context.auth) throw new PartnerError("unauthenticated", "Please sign in.");
  if (!(await deps.isAdmin(context))) throw new PartnerError("permission-denied", "Only admins can record partner payouts.");

  const d = data && typeof data === "object" ? data : {};
  const partnerDocId = s(d.partnerDocId || d.uid, 128);
  const amount = roundMoney(d.amount);
  const paymentMethod = s(d.paymentMethod || "bank_transfer", 40);
  const paymentReference = s(d.paymentReference || d.utr || d.ref, 100);
  const paidAt = s(d.paidAt, 40) || new Date(deps.now ? deps.now() : Date.now()).toISOString().slice(0, 10);
  const notes = s(d.notes, 300);
  const bookingIds = Array.isArray(d.bookingIds) ? [...new Set(d.bookingIds.map((x) => s(x, 128)).filter(Boolean))].slice(0, 50) : [];
  const requestId = s(d.requestId, 64).replace(/[^A-Za-z0-9_-]/g, "");

  if (!partnerDocId) throw new PartnerError("invalid-argument", "partnerDocId is required.");
  if (!Number.isFinite(amount) || amount <= 0) throw new PartnerError("invalid-argument", "Payout amount must be greater than zero.");
  if (paymentReference.length < 3) throw new PartnerError("invalid-argument", "Payment reference / UTR is required.");

  const db = deps.db;
  const nowMs = deps.now ? deps.now() : Date.now();
  const pRef = db.collection("partners").doc(partnerDocId);
  const idemRef = requestId ? db.collection("payoutIdempotency").doc(`${partnerDocId}_${requestId}`) : null;

  return db.runTransaction(async (tx) => {
    const idemSnap = idemRef ? await tx.get(idemRef) : null;
    if (idemSnap && idemSnap.exists) {
      const ex = idemSnap.data() || {};
      return {
        ok: true,
        duplicate: true,
        payoutId: ex.payoutId,
        partnerId: ex.partnerId,
        amount: ex.amount,
        totalCommissionPaid: ex.totalCommissionPaid,
        commissionPayable: ex.commissionPayable,
        commissionPending: ex.commissionPending
      };
    }

    const pSnap = await tx.get(pRef);
    if (!pSnap.exists) throw new PartnerError("not-found", "Partner not found.");
    const p = pSnap.data() || {};

    // Read all linked bookings BEFORE any writes and prevent duplicate payment on already-paid bookings
    const bookingSnaps = [];
    for (const bid of bookingIds) {
      const br = db.collection("bookings").doc(bid);
      const bs = await tx.get(br);
      if (bs.exists) {
        const bd = bs.data() || {};
        if (bd.commissionStatus === "paid") {
          throw new PartnerError("failed-precondition", `Booking ${bd.bookingRef || bid} commission is already marked paid.`);
        }
        bookingSnaps.push({ ref: br, id: bid, data: bd });
      }
    }

    const payoutRef = db.collection("partnerPayouts").doc();
    const payoutId = payoutRef.id;
    const prevPaid = roundMoney(p.totalCommissionPaid || 0);
    const prevPayable = roundMoney(p.commissionPayable || 0);
    const prevPending = roundMoney(p.commissionPending || 0);

    // Deduct from payable first, then pending if paying ahead
    const fromPayable = Math.min(prevPayable, amount);
    const remainder = amount - fromPayable;
    const nextPayable = Math.max(0, prevPayable - fromPayable);
    const nextPending = Math.max(0, prevPending - remainder);

    const payoutDoc = {
      payoutId,
      partnerDocId,
      partnerUid: p.uid || null,
      partnerId: p.partnerId || partnerDocId,
      partnerName: p.ownerName || p.businessName || "",
      amount,
      paymentMethod,
      paymentReference,
      paidAt,
      bookingIds: bookingSnaps.map((b) => b.id),
      notes,
      status: "paid",
      recordedBy: context.auth.uid,
      recordedByEmail: s(context.auth.token && context.auth.token.email, 160),
      timestampMs: nowMs,
      createdAt: deps.serverTimestamp()
    };

    tx.set(payoutRef, payoutDoc);

    tx.set(db.collection("commission_ledger").doc(), {
      partnerDocId,
      partnerUid: p.uid || null,
      partnerId: p.partnerId || partnerDocId,
      payoutId,
      type: "payout",
      amount: -amount,
      paymentMethod,
      paymentReference,
      bookingIds: payoutDoc.bookingIds,
      status: "paid",
      actorUid: context.auth.uid,
      timestampMs: nowMs,
      createdAt: deps.serverTimestamp()
    });

    tx.set(pRef.collection("transactions").doc(), {
      type: "commission_payout",
      payoutId,
      amount,
      paymentMethod,
      paymentReference,
      paidAt,
      notes,
      createdAt: deps.serverTimestamp()
    });

    tx.set(db.collection("ledger").doc(), {
      division: "overhead",
      type: "direct_cost",
      category: "direct_cost",
      subcat: "partner_payout",
      direction: "outflow",
      amount,
      refId: payoutId,
      paymentRequestId: payoutId,
      partnerId: p.partnerId || partnerDocId,
      partnerDocId,
      payoutId,
      paymentMethod,
      paymentReference,
      date: paidAt,
      desc: `Partner payout to ${p.partnerId || partnerDocId} (${paymentReference})`,
      notes: `Partner payout to ${p.partnerId || partnerDocId} (${paymentReference})`,
      createdBy: context.auth.uid,
      createdAt: deps.serverTimestamp()
    });

    if (idemRef) {
      tx.set(idemRef, {
        payoutId,
        partnerDocId,
        partnerId: p.partnerId || partnerDocId,
        amount,
        totalCommissionPaid: prevPaid + amount,
        commissionPayable: nextPayable,
        commissionPending: nextPending,
        createdAt: deps.serverTimestamp()
      });
    }

    tx.update(pRef, {
      totalCommissionPaid: prevPaid + amount,
      commissionPayable: nextPayable,
      commissionPending: nextPending,
      lastPayoutAt: deps.serverTimestamp(),
      updatedAt: deps.serverTimestamp()
    });

    for (const item of bookingSnaps) {
      if ((item.data.partnerDocId === partnerDocId || item.data.partnerId === p.partnerId) && item.data.commissionStatus !== "reversed") {
        tx.update(item.ref, {
          commissionStatus: "paid",
          commissionPayoutId: payoutId,
          commissionPaidAt: deps.serverTimestamp()
        });
      }
    }

    return {
      ok: true,
      payoutId,
      partnerId: p.partnerId || partnerDocId,
      amount,
      totalCommissionPaid: prevPaid + amount,
      commissionPayable: nextPayable,
      commissionPending: nextPending
    };
  });
}

/**
 * Authenticated Partner (or Admin preview): Fetch isolated Partner ID Dashboard summary.
 * Strictly prohibits accessing other partners' records or confidential PackZen cost/profit fields.
 */
async function handleGetPartnerPortalSummary(data, context, deps) {
  if (!context || !context.auth) throw new PartnerError("unauthenticated", "Please sign in.");

  const db = deps.db;
  const callerUid = context.auth.uid;
  const isAdmin = deps.isAdmin ? await deps.isAdmin(context) : false;
  const requestedPartnerDocId = s(data && (data.partnerDocId || data.partnerId), 128);

  if (requestedPartnerDocId && requestedPartnerDocId !== callerUid && !isAdmin) {
    throw new PartnerError("permission-denied", "You can only view your own partner portal data.");
  }

  const callerToken = (context.auth && context.auth.token) || {};
  const callerClaimRole = String(callerToken.role || "").toLowerCase();
  const hasPartnerCapability = callerToken.partnerApproved === true;

  let callerUserData = {};
  if (typeof db.collection("users").doc === "function") {
    try {
      const uSnap = await db.collection("users").doc(callerUid).get();
      if (uSnap && uSnap.exists) callerUserData = uSnap.data() || {};
    } catch (_) {}
  }

  if (!isAdmin && authRbac.isRecordSuspended(callerUserData, callerToken)) {
    throw new PartnerError("permission-denied", "Your account is suspended or inactive.");
  }

  // B-02 Option A: partner portal access requires the separate server-minted partnerApproved claim.
  // Driver role alone never grants partner portal access.
  // Bounded zero-lockout transition: pre-B-02 `role:"partner"` tokens (`claimVersion < 3` with
  // `partnerApproved === undefined`) may read ONLY if live Firestore confirms the partner doc is
  // approved, active, and not revoked. Sunset this fallback after sync-partner-claims.js --verify
  // exits 0 and 24h elapses so all claimVersion:2 JWTs have expired naturally.
  const isLegacyPartnerToken =
    !isAdmin &&
    !hasPartnerCapability &&
    callerClaimRole === "partner" &&
    callerToken.partnerApproved === undefined &&
    Number(callerToken.claimVersion || 0) < 3;

  if (!isAdmin && !hasPartnerCapability && !isLegacyPartnerToken) {
    if (callerClaimRole === "driver") {
      throw new PartnerError("permission-denied", "Driver-only accounts cannot access partner portal endpoints.");
    }
    throw new PartnerError("permission-denied", "Approved partner capability is required to access partner portal endpoints.");
  }
  if (!isAdmin && callerUserData.partnerAccessRevoked === true) {
    throw new PartnerError("permission-denied", "Your partner access has been revoked.");
  }

  let partnerSnap = null;
  let partnerDocId = requestedPartnerDocId || callerUid;

  if (requestedPartnerDocId && /^PZP-/.test(requestedPartnerDocId) && isAdmin) {
    const idx = await db.collection("partnerIdIndex").doc(requestedPartnerDocId).get();
    if (idx.exists && idx.data() && idx.data().partnerDocId) {
      partnerDocId = idx.data().partnerDocId;
    }
  }

  partnerSnap = await db.collection("partners").doc(partnerDocId).get();
  if (!partnerSnap.exists && !requestedPartnerDocId) {
    const qSnap = await db.collection("partners").where("uid", "==", callerUid).limit(1).get();
    if (qSnap.docs && qSnap.docs[0]) {
      partnerSnap = qSnap.docs[0];
      partnerDocId = partnerSnap.id;
    }
  }

  if (!partnerSnap || !partnerSnap.exists) {
    return { found: false, partner: null, metrics: null, bookings: [], payouts: [] };
  }

  const p = partnerSnap.data() || {};
  if (!isAdmin && p.uid && p.uid !== callerUid && partnerDocId !== callerUid) {
    throw new PartnerError("permission-denied", "Access denied to this partner profile.");
  }
  if (!isAdmin && !authRbac.isPartnerRecordActive(p)) {
    throw new PartnerError("permission-denied", "Your partner account is suspended or inactive.");
  }
  if (isLegacyPartnerToken && deps.logger && typeof deps.logger.info === "function") {
    deps.logger.info("partner_portal_legacy_claim_transition", { uid: callerUid, claimVersion: Number(callerToken.claimVersion || 0) });
  }

  // Fetch bookings attributed by partnerDocId or partnerId (run separate bounded queries so indexes stay simple)
  const queries = [db.collection("bookings").where("partnerDocId", "==", partnerDocId).limit(300).get()];
  if (p.partnerId) {
    queries.push(db.collection("bookings").where("partnerId", "==", p.partnerId).limit(300).get());
  }
  const payoutsPromise = db.collection("partnerPayouts").where("partnerDocId", "==", partnerDocId).limit(100).get();

  const [bSnaps, payoutSnap] = await Promise.all([Promise.all(queries), payoutsPromise]);
  const seen = new Map();
  for (const snap of bSnaps) {
    (snap.docs || []).forEach((doc) => {
      if (!seen.has(doc.id)) seen.set(doc.id, Object.assign({ id: doc.id }, doc.data()));
    });
  }
  const allBookings = Array.from(seen.values());

  let totalEnquiries = 0;
  let totalConvertedBookings = 0;
  let totalCompletedBookings = 0;
  let totalCancelledBookings = 0;
  let totalReferralRevenue = 0;
  let totalCommissionEarned = 0;
  let commissionPending = 0;
  let commissionPayable = 0;

  const sanitizedBookings = allBookings.map((b) => {
    const st = String(b.status || "").toLowerCase();
    const cAmt = roundMoney(b.commissionAmount || 0);
    const cSt = String(b.commissionStatus || "pending").toLowerCase();
    const val = roundMoney(b.finalAgreedAmount ?? b.total ?? 0);

    if (["enquiry", "quotation_sent", "follow_up_required", "pending_confirmation", "pending", "quote"].includes(st)) {
      totalEnquiries += 1;
    } else if (NON_COMMISSIONABLE_BOOKING_STATUSES.includes(st)) {
      totalCancelledBookings += 1;
    } else {
      totalConvertedBookings += 1;
      totalReferralRevenue += val;
      if (["completed", "delivered"].includes(st)) totalCompletedBookings += 1;
    }

    if (cSt !== "reversed" && cSt !== "none") {
      totalCommissionEarned += cAmt;
      if (cSt === "payable") commissionPayable += cAmt;
      else if (cSt === "pending" || cSt === "approved") commissionPending += cAmt;
    }

    const firstName = s(b.customerName || "Customer", 60).split(/\s+/)[0] || "Customer";
    return {
      id: b.id,
      bookingRef: b.bookingRef || b.id.slice(0, 8),
      division: b.division || "logistics",
      serviceType: b.serviceType || b.moveType || b.bookingType || "service",
      date: b.date || "",
      status: b.status || "pending",
      customerFirstName: firstName,
      customerMaskedPhone: maskPhone(b.phone),
      city: b.city || "Bengaluru",
      bookingValue: val,
      commissionAmount: cAmt,
      commissionStatus: cSt,
      attributionSource: b.attributionSource || b.source || "partner",
      createdAtMs: b.createdAt && b.createdAt.toMillis ? b.createdAt.toMillis() : (b.bookingTimestampMs || 0)
    };
  }).sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0));

  const payouts = (payoutSnap.docs || []).map((doc) => {
    const x = doc.data() || {};
    return {
      payoutId: x.payoutId || doc.id,
      amount: roundMoney(x.amount),
      paymentMethod: x.paymentMethod || "",
      paymentReference: x.paymentReference || "",
      paidAt: x.paidAt || "",
      bookingIds: Array.isArray(x.bookingIds) ? x.bookingIds : [],
      status: x.status || "paid",
      notes: x.notes || "",
      timestampMs: x.timestampMs || 0
    };
  }).sort((a, b) => (b.timestampMs || 0) - (a.timestampMs || 0));

  const totalPaid = payouts.reduce((acc, x) => acc + roundMoney(x.amount), 0);

  return {
    found: true,
    claimsNeedRefresh: !!isLegacyPartnerToken,
    partner: {
      partnerDocId,
      partnerId: p.partnerId || null,
      ownerName: p.ownerName || "",
      businessName: p.businessName || "",
      partnerCategory: p.partnerCategory || "",
      referralCode: p.referralCode || p.partnerId || "",
      referralLink: p.referralLink || (p.partnerId ? `https://packzenblr.in/?partnerRef=${encodeURIComponent(p.partnerId)}` : ""),
      agreementStatus: p.agreementStatus || "active",
      partnerStatus: p.partnerStatus || (p.verificationStatus === "approved" ? "active" : "pending"),
      commissionConfig: p.commissionConfig || null
    },
    metrics: {
      totalEnquiries,
      totalConvertedBookings,
      totalCompletedBookings,
      totalCancelledBookings,
      totalReferralRevenue,
      totalCommissionEarned,
      commissionPending,
      commissionPayable,
      commissionPaid: Math.max(totalPaid, roundMoney(p.totalCommissionPaid || 0))
    },
    bookings: sanitizedBookings,
    payouts
  };
}

module.exports = {
  PartnerError,
  DEFAULT_PARTNER_CATEGORIES,
  VALID_COMMISSION_TYPES,
  VALID_PARTNER_STATUSES,
  VALID_AGREEMENT_STATUSES,
  VALID_COMMISSION_STATUSES,
  NON_COMMISSIONABLE_BOOKING_STATUSES,
  formatPartnerId,
  mergeCategories,
  sanitizeCommissionConfig,
  calculateCommissionFromRule,
  readPartnerCounterTx,
  writePartnerCounterTx,
  readPartnerAttributionTx,
  handleManagePartnerCategories,
  handleCreatePartner,
  handleUpdatePartner,
  handleListPartners,
  handleManageCommission,
  handleRecordPartnerPayout,
  handleGetPartnerPortalSummary
};
