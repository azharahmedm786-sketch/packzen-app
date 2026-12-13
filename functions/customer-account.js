/**
 * PackZen — Central Customer Authentication, Profile, Incomplete Enquiries & Account Linking
 * ----------------------------------------------------------------------------------------
 * Consolidates customer identity across Mobile OTP (Firebase Phone Auth), Google OAuth,
 * Apple OAuth, and Email/Password (Brevo OTP verified).
 *
 * Security invariants:
 * - Never trust client-supplied `phoneVerified`, `emailVerified`, `role`, or `accountStatus`.
 * - `phoneVerified: true` is granted ONLY from verified Firebase Auth `phone_number`
 *   (or an existing trusted server `users/{uid}.phoneVerified === true` matching that exact phone).
 * - Prevents duplicate customer phone accounts atomically via `phoneIndex/{+91XXXXXXXXXX}`.
 * - Never elevates staff/driver roles or overwrites non-customer roles during onboarding.
 * - Customer self-service endpoints block suspended users (`isRecordSuspended`).
 */
"use strict";

const authRbac = require("./auth-rbac");
const leadsMod = require("./leads");

class CustomerAccountError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
    this.publicMessage = message;
  }
}

function cleanStr(val, maxLen) {
  return typeof val === "string"
    ? val.replace(/[\u0000-\u001f]+/g, " ").replace(/[<>]/g, "").trim().slice(0, maxLen)
    : "";
}

function normalizePhone10(raw) {
  let digits = String(raw || "").replace(/\D/g, "");
  if (digits.length === 12 && digits.startsWith("91")) digits = digits.slice(2);
  if (digits.length === 11 && digits.startsWith("0")) digits = digits.slice(1);
  return /^[6-9]\d{9}$/.test(digits) ? digits : null;
}

function toPhoneKey(phone10) {
  return phone10 ? `+91${phone10}` : null;
}

function extractProviders(authUser, token) {
  const set = new Set();
  if (authUser && Array.isArray(authUser.providerUserInfo)) {
    for (const p of authUser.providerUserInfo) {
      if (p && p.providerId) set.add(String(p.providerId));
    }
  }
  if (authUser && Array.isArray(authUser.providerData)) {
    for (const p of authUser.providerData) {
      if (p && p.providerId) set.add(String(p.providerId));
    }
  }
  const signInProvider = token && token.firebase && token.firebase.sign_in_provider;
  if (signInProvider && signInProvider !== "custom") {
    set.add(String(signInProvider));
  }
  if (token && token.phone_number) set.add("phone");
  if (authUser && authUser.email) set.add(set.size === 0 ? "password" : Array.from(set)[0]);
  return Array.from(set);
}

function buildPublicProfile(uid, userData, authUser, token) {
  const u = userData || {};
  const email = String(
    (authUser && authUser.email) || (token && token.email) || u.email || ""
  ).trim().toLowerCase();
  const emailVerified = Boolean(
    (authUser && authUser.emailVerified === true) ||
    (token && token.email_verified === true) ||
    u.emailVerified === true
  );
  const tokenPhone10 = normalizePhone10(
    (token && token.phone_number) || (authUser && authUser.phoneNumber) || ""
  );
  const storedPhone10 = normalizePhone10(u.phone || "");
  const effectivePhone = tokenPhone10
    ? toPhoneKey(tokenPhone10)
    : (storedPhone10 ? toPhoneKey(storedPhone10) : (cleanStr(u.phone, 20) || ""));
  const phoneVerified = Boolean(
    tokenPhone10 || (u.phoneVerified === true && storedPhone10)
  );

  return {
    uid,
    customerId: uid,
    name: u.name || (authUser && authUser.displayName) || "",
    email,
    emailVerified,
    phone: effectivePhone,
    phone10: tokenPhone10 || storedPhone10 || "",
    phoneVerified,
    authProviders: Array.isArray(u.authProviders) && u.authProviders.length
      ? u.authProviders
      : extractProviders(authUser, token),
    accountStatus: authRbac.isRecordSuspended(u, token) ? "suspended" : (u.accountStatus || "active"),
    prefEmail: u.prefEmail !== false,
    prefSMS: u.prefSMS !== false,
    marketingConsent: u.marketingConsent === true,
    referralCode: u.referralCode || uid.slice(0, 8).toUpperCase(),
    referralCount: Number(u.referralCount) || 0,
    referralCredits: Number(u.referralCredits) || 0,
    createdAt: u.createdAt || null,
    lastLoginAt: u.lastLoginAt || null,
  };
}

/**
 * Sync central customer profile after Phone OTP, Google, Apple, or Email/Password auth.
 * Claims `phoneIndex/{+91XXXXXXXXXX}` atomically ONLY when verified by Firebase Auth Phone token.
 */
async function handleSyncCustomerProfile(data, context, deps) {
  if (!context || !context.auth || !context.auth.uid) {
    throw new CustomerAccountError("unauthenticated", "Please sign in to continue.");
  }
  const db = deps.db;
  const auth = deps.auth;
  const now = deps.now || (() => Date.now());
  const serverTimestamp = deps.serverTimestamp || (() => now());
  const uid = String(context.auth.uid);
  const token = context.auth.token || {};

  const identity = await authRbac.resolveCallerIdentity({ firestore: () => db }, context);
  if (identity.suspended) {
    throw new CustomerAccountError("permission-denied", "Your account is suspended. Contact support.");
  }

  let authUser = null;
  if (auth && typeof auth.getUser === "function") {
    authUser = await auth.getUser(uid).catch(() => null);
  }
  if (authUser && authUser.disabled === true) {
    throw new CustomerAccountError("permission-denied", "Your account is disabled. Contact support.");
  }

  const userRef = db.collection("users").doc(uid);
  const existingSnap = await userRef.get();
  const existing = existingSnap.exists ? (existingSnap.data() || {}) : {};
  const existingRole = existing.role || null;
  const claimRole = typeof token.role === "string" ? token.role : "";

  if ((existingRole && existingRole !== "customer") || (claimRole && claimRole !== "customer")) {
    throw new CustomerAccountError(
      "failed-precondition",
      "Staff, driver, or partner accounts must sign in through their dedicated PackZen portal."
    );
  }

  const input = data && typeof data === "object" ? data : {};
  const providers = extractProviders(authUser, token);
  const tokenPhone10 = normalizePhone10(
    (token && token.phone_number) || (authUser && authUser.phoneNumber) || ""
  );
  const tokenPhoneKey = toPhoneKey(tokenPhone10);

  // Atomically claim phoneIndex only when backed by Firebase Auth verified phone_number
  if (tokenPhoneKey) {
    const pRef = db.collection("phoneIndex").doc(tokenPhoneKey);
    const conflict = await db.runTransaction(async (tx) => {
      const pSnap = await tx.get(pRef);
      if (pSnap.exists) {
        const pd = pSnap.data() || {};
        if (pd.uid && pd.uid !== uid && pd.status === "active") {
          return { conflictUid: pd.uid };
        }
      }
      tx.set(pRef, {
        status: "active",
        uid,
        phone: tokenPhoneKey,
        phoneVerified: true,
        updatedAt: now(),
      }, { merge: true });
      return { ok: true };
    });

    if (conflict && conflict.conflictUid) {
      let otherExists = true;
      if (auth && typeof auth.getUser === "function") {
        otherExists = await auth.getUser(conflict.conflictUid).then(() => true).catch(() => false);
      }
      if (otherExists) {
        throw new CustomerAccountError(
          "already-exists",
          "This mobile number is already linked to another PackZen account. Sign in with that account or contact support."
        );
      }
      await pRef.set({
        status: "active",
        uid,
        phone: tokenPhoneKey,
        phoneVerified: true,
        updatedAt: now(),
      }, { merge: true });
    }
  }

  const requestedName = cleanStr(input.name, 80);
  const existingName = cleanStr(existing.name, 80);
  const resolvedName = (input.updateName === true && requestedName)
    ? requestedName
    : (existingName || requestedName || cleanStr(authUser && authUser.displayName, 80));

  if (!existingSnap.exists && !resolvedName && !tokenPhoneKey) {
    throw new CustomerAccountError("invalid-argument", "Full name is required to create your customer profile.");
  }

  const email = String(
    (authUser && authUser.email) || (token && token.email) || existing.email || ""
  ).trim().toLowerCase();
  const emailVerified = Boolean(
    (authUser && authUser.emailVerified === true) ||
    (token && token.email_verified === true) ||
    existing.emailVerified === true
  );

  // Unverified phone passed in UI cannot set phoneVerified: true and cannot overwrite an already verified phone
  const inputPhone10 = normalizePhone10(input.phone || "");
  let nextPhone = existing.phone || "";
  let nextPhoneVerified = existing.phoneVerified === true && Boolean(normalizePhone10(existing.phone || ""));
  if (tokenPhoneKey) {
    nextPhone = tokenPhoneKey;
    nextPhoneVerified = true;
  } else if (!nextPhoneVerified && inputPhone10) {
    nextPhone = toPhoneKey(inputPhone10);
    nextPhoneVerified = false;
  }

  const patch = {
    role: "customer",
    accountStatus: "active",
    authProviders: providers,
    emailVerified,
    phoneVerified: nextPhoneVerified,
    lastLoginAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
  if (resolvedName) patch.name = resolvedName;
  if (email) patch.email = email;
  if (nextPhone) patch.phone = nextPhone;
  if (tokenPhoneKey && !existing.phoneVerifiedAt) patch.phoneVerifiedAt = now();
  if (typeof input.prefEmail === "boolean") patch.prefEmail = input.prefEmail;
  else if (!existingSnap.exists) patch.prefEmail = true;
  if (typeof input.prefSMS === "boolean") patch.prefSMS = input.prefSMS;
  else if (!existingSnap.exists) patch.prefSMS = true;
  if (typeof input.marketingConsent === "boolean") {
    patch.marketingConsent = input.marketingConsent;
    patch.marketingConsentAt = now();
  } else if (!existingSnap.exists && existing.marketingConsent === undefined) {
    patch.marketingConsent = false;
  }
  if (!existing.referralCode) {
    patch.referralCode = uid.slice(0, 8).toUpperCase();
  }
  if (!existingSnap.exists) {
    patch.referralCount = Number(existing.referralCount) || 0;
    patch.referralCredits = Number(existing.referralCredits) || 0;
    patch.createdAt = serverTimestamp();
  }

  await userRef.set(patch, { merge: true });

  // Update Auth displayName when missing or explicitly updated
  if (auth && typeof auth.updateUser === "function" && resolvedName && resolvedName !== (authUser && authUser.displayName)) {
    await auth.updateUser(uid, { displayName: resolvedName }).catch(() => {});
  }

  // Safely associate existing matching leads to this UID ONLY when phone is server-verified
  if (tokenPhone10) {
    const leadSnap = await db.collection("leads").where("phone", "==", tokenPhone10).limit(25).get().catch(() => ({ docs: [] }));
    for (const d of (leadSnap.docs || [])) {
      const ld = d.data() || {};
      if (!ld.uid || ld.uid === uid) {
        const lPatch = {
          uid,
          customerId: uid,
          phoneVerified: true,
          verificationStatus: "verified",
          updatedAtMs: now(),
        };
        if (ld.status === "unverified_attempt") lPatch.status = "new";
        await d.ref.update(lPatch).catch(() => {});
      }
    }
  }

  // Sync customer custom claim if missing without elevating roles
  if (deps.syncClaims && (!claimRole || claimRole === "customer")) {
    await deps.syncClaims(uid).catch(() => {});
  }

  const freshSnap = await userRef.get();
  const freshData = freshSnap.exists ? (freshSnap.data() || {}) : Object.assign({}, existing, patch);
  return {
    ok: true,
    isNewProfile: !existingSnap.exists,
    profile: buildPublicProfile(uid, freshData, authUser, token),
  };
}

/**
 * Resolve verified customer context cleanly before enquiry/incomplete-draft operations.
 */
async function resolveVerifiedCustomer(db, context) {
  if (!context || !context.auth || !context.auth.uid) {
    throw new CustomerAccountError("unauthenticated", "Please sign in with your mobile number to continue.");
  }
  const uid = String(context.auth.uid);
  const token = context.auth.token || {};
  const identity = await authRbac.resolveCallerIdentity({ firestore: () => db }, context);
  if (identity.suspended) {
    throw new CustomerAccountError("permission-denied", "Your account is suspended. Contact support.");
  }
  const uData = identity.userData || {};
  const tokenPhone10 = normalizePhone10(token.phone_number || "");
  const docPhone10 = normalizePhone10(uData.phone || "");
  const phone10 = tokenPhone10 || (uData.phoneVerified === true ? docPhone10 : null);
  if (!phone10) {
    throw new CustomerAccountError("failed-precondition", "Please verify your mobile number via OTP before submitting an enquiry.");
  }
  return {
    uid,
    name: cleanStr(uData.name || token.name, 80) || "Customer",
    email: String(token.email || uData.email || "").trim().toLowerCase(),
    phone10,
    emailVerified: token.email_verified === true || uData.emailVerified === true,
  };
}

/**
 * Save or resume an incomplete enquiry ONLY after phone verification + privacy consent.
 * Deduplicates by active `(uid, division, service)` incomplete lead within 7 days.
 */
async function handleSaveIncompleteEnquiry(data, context, deps) {
  const db = deps.db;
  const now = deps.now || (() => Date.now());
  const serverTimestamp = deps.serverTimestamp || (() => now());
  const customer = await resolveVerifiedCustomer(db, context);

  const d = data && typeof data === "object" ? data : {};
  if (d.consent !== true) {
    throw new CustomerAccountError("invalid-argument", "Please accept the privacy notice before saving your progress.");
  }

  const service = leadsMod._leads.SERVICES[d.service] ? d.service : "other";
  const DIGITAL = ["website", "ecommerce", "seo", "maintenance"];
  const HOME = ["ac", "appliance", "electrician", "plumber", "carpenter", "tv", "painting"];
  let division = "logistics";
  if (d.division === "digital" || DIGITAL.includes(service)) division = "digital";
  else if (d.division === "home_services" || (HOME.includes(service) && d.division !== "logistics")) division = "home_services";

  const requirements = {};
  if (d.requirements && typeof d.requirements === "object" && !Array.isArray(d.requirements)) {
    for (const k of Object.keys(d.requirements).slice(0, 20)) {
      const val = d.requirements[k];
      if (typeof val === "string" || typeof val === "number" || typeof val === "boolean") {
        requirements[cleanStr(k, 40)] = typeof val === "string" ? cleanStr(val, 240) : val;
      }
    }
  }

  const nowMs = now();
  const area = cleanStr(d.area, 200);
  const notes = cleanStr(d.notes, 500);
  const page = cleanStr(d.page, 200);
  const originalPageUrl = cleanStr(d.originalPageUrl || page, 300);

  // Look up existing incomplete draft for same customer + service
  const existingQ = await db.collection("leads").where("uid", "==", customer.uid).limit(30).get();
  const existingDraft = (existingQ.docs || []).find((doc) => {
    const x = doc.data() || {};
    return x.status === "incomplete" && x.service === service && (nowMs - (x.updatedAtMs || x.createdAtMs || 0)) <= 7 * 86400e3;
  });

  if (existingDraft) {
    const patch = {
      division,
      area: area || existingDraft.data().area || "",
      notes: notes || existingDraft.data().notes || "",
      requirements: Object.assign({}, existingDraft.data().requirements || {}, requirements),
      page: page || existingDraft.data().page || "",
      originalPageUrl: existingDraft.data().originalPageUrl || originalPageUrl,
      formProgress: "incomplete",
      consent: true,
      consentAtMs: nowMs,
      phoneVerified: true,
      updatedAtMs: nowMs,
      updatedAt: serverTimestamp(),
    };
    await existingDraft.ref.update(patch);
    return { ok: true, leadId: existingDraft.id, resumed: true, status: "incomplete" };
  }

  const ref = db.collection("leads").doc();
  const draftDoc = {
    uid: customer.uid,
    customerId: customer.uid,
    name: cleanStr(d.name, 80) || customer.name,
    phone: customer.phone10,
    phoneVerified: true,
    verificationStatus: "verified",
    email: customer.email || null,
    division,
    service,
    serviceLabel: leadsMod._leads.SERVICES[service],
    status: "incomplete",
    formProgress: "incomplete",
    area,
    notes,
    requirements,
    page,
    originalPageUrl,
    source: "incomplete-enquiry",
    channel: "website",
    consent: true,
    consentText: "Customer agreed to PackZen contact & privacy policy while saving enquiry progress.",
    consentAtMs: nowMs,
    createdAt: serverTimestamp(),
    createdAtMs: nowMs,
    lastTouchAtMs: nowMs,
    updatedAtMs: nowMs,
    slaAlerted: true, // Incomplete drafts do not trigger 10-minute SLA alert until submitted
    history: [{ at: nowMs, status: "incomplete", by: customer.uid, note: "Saved verified incomplete enquiry" }],
  };
  await ref.set(draftDoc);
  return { ok: true, leadId: ref.id, resumed: false, status: "incomplete" };
}

/**
 * Customer Dashboard: return customer's own enquiries across all 3 divisions + sent quotes.
 */
async function handleGetCustomerEnquiries(data, context, deps) {
  if (!context || !context.auth || !context.auth.uid) {
    throw new CustomerAccountError("unauthenticated", "Please sign in.");
  }
  const db = deps.db;
  const uid = String(context.auth.uid);
  const identity = await authRbac.resolveCallerIdentity({ firestore: () => db }, context);
  if (identity.suspended) {
    throw new CustomerAccountError("permission-denied", "Your account is suspended. Contact support.");
  }
  const uData = identity.userData || {};
  const token = context.auth.token || {};
  const verifiedPhone10 = normalizePhone10(token.phone_number || "") ||
    (uData.phoneVerified === true ? normalizePhone10(uData.phone || "") : null);

  const byUidSnap = await db.collection("leads").where("uid", "==", uid).limit(50).get();
  const seen = new Map();
  for (const doc of (byUidSnap.docs || [])) {
    seen.set(doc.id, Object.assign({ id: doc.id }, doc.data() || {}));
  }
  if (verifiedPhone10) {
    const byPhoneSnap = await db.collection("leads").where("phone", "==", verifiedPhone10).limit(50).get();
    for (const doc of (byPhoneSnap.docs || [])) {
      const ld = doc.data() || {};
      if (!ld.uid || ld.uid === uid) {
        if (!seen.has(doc.id)) seen.set(doc.id, Object.assign({ id: doc.id }, ld));
      }
    }
  }

  const enquiries = Array.from(seen.values())
    .sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0))
    .slice(0, 40)
    .map((l) => ({
      id: l.id,
      division: l.division || "logistics",
      service: l.service || "other",
      serviceLabel: l.serviceLabel || l.service || "Service enquiry",
      status: l.status || "new",
      formProgress: l.formProgress || (l.status === "incomplete" ? "incomplete" : "submitted"),
      area: l.area || "",
      date: l.date || "",
      notes: l.notes || "",
      requirements: l.requirements || null,
      business: l.business || "",
      budget: l.budget || "",
      quotedAmount: l.quotedAmount || null,
      bookingId: l.bookingId || null,
      bookingRef: l.bookingRef || null,
      projectId: l.projectId || null,
      phoneVerified: Boolean(l.phoneVerified),
      createdAtMs: l.createdAtMs || 0,
      updatedAtMs: l.updatedAtMs || l.lastTouchAtMs || l.createdAtMs || 0,
    }));

  // Also fetch sent quotes matching verified phone or UID
  let sentQuotes = [];
  if (verifiedPhone10) {
    const sqSnap = await db.collection("sentQuotes").where("phone", "==", verifiedPhone10).limit(20).get().catch(() => ({ docs: [] }));
    sentQuotes = (sqSnap.docs || []).map((doc) => {
      const q = doc.data() || {};
      return {
        id: doc.id,
        leadId: q.leadId || null,
        house: q.size || q.house || "",
        pickup: q.pickup || "",
        drop: q.drop || "",
        date: q.date || "",
        total: Number(q.total) || 0,
        advance: Number(q.advance) || 0,
        status: q.status || "sent",
        createdAtMs: q.createdAtMs || 0,
        url: q.token ? `/quote.html?id=${encodeURIComponent(doc.id)}&t=${encodeURIComponent(q.token)}` : null,
      };
    });
  }

  return { ok: true, enquiries, sentQuotes };
}

/**
 * Staff/Admin lead update with extended stages, assignment, follow-ups, conversion linking, and audit trail.
 */
async function handleAdminUpdateLead(data, context, deps) {
  if (!context || !context.auth || !context.auth.uid) {
    throw new CustomerAccountError("unauthenticated", "Please sign in.");
  }
  const db = deps.db;
  const now = deps.now || (() => Date.now());
  const serverTimestamp = deps.serverTimestamp || (() => now());
  const identity = await authRbac.resolveCallerIdentity({ firestore: () => db }, context);
  if (identity.suspended || (!identity.isAdmin && !identity.isAdvisor)) {
    throw new CustomerAccountError("permission-denied", "Only authorized staff can update leads.");
  }

  const d = data && typeof data === "object" ? data : {};
  const leadId = cleanStr(d.leadId, 128);
  if (!/^[A-Za-z0-9_-]{4,128}$/.test(leadId)) {
    throw new CustomerAccountError("invalid-argument", "Valid leadId is required.");
  }

  const leadRef = db.collection("leads").doc(leadId);
  const snap = await leadRef.get();
  if (!snap.exists) {
    throw new CustomerAccountError("not-found", "Lead not found.");
  }
  const existing = snap.data() || {};
  const nowMs = now();
  const patch = { updatedAt: serverTimestamp(), updatedAtMs: nowMs };
  const auditEntries = [];

  if (d.status !== undefined) {
    const nextStatus = cleanStr(d.status, 40).toLowerCase();
    const canonical = leadsMod._leads.canonicalStage(nextStatus);
    if (!canonical) {
      throw new CustomerAccountError("invalid-argument", "Unsupported lead stage.");
    }
    patch.status = canonical;
    auditEntries.push({
      at: nowMs,
      action: "stage_changed",
      status: canonical,
      previousStatus: existing.status || "new",
      by: identity.email || identity.uid,
      byUid: identity.uid,
      note: cleanStr(d.note, 300) || null,
    });
    if (["lost", "rejected", "closed", "not_reachable"].includes(canonical) && d.lostReason) {
      patch.lostReason = cleanStr(d.lostReason, 240);
    }
    if (canonical === "converted" || canonical === "booked") {
      patch.convertedAtMs = nowMs;
      if (d.bookingId) patch.bookingId = cleanStr(d.bookingId, 128);
      if (d.projectId) patch.projectId = cleanStr(d.projectId, 128);
    }
  }

  if (d.assignedAdvisorUid !== undefined) {
    const targetUid = cleanStr(d.assignedAdvisorUid, 128);
    if (targetUid === "") {
      patch.assignedAdvisorUid = null;
      patch.assignedAdvisorEmail = null;
      patch.assignedTo = null;
    } else {
      const targetUserSnap = await db.collection("users").doc(targetUid).get();
      const tData = targetUserSnap.exists ? (targetUserSnap.data() || {}) : null;
      if (!tData || !["admin", "super_admin", "advisor", "manager"].includes(tData.role) || authRbac.isRecordSuspended(tData, {})) {
        throw new CustomerAccountError("failed-precondition", "Assigned user must be an active advisor, manager, or admin.");
      }
      patch.assignedAdvisorUid = targetUid;
      patch.assignedAdvisorEmail = tData.email || null;
      patch.assignedTo = tData.email || tData.name || targetUid;
    }
    auditEntries.push({
      at: nowMs,
      action: "advisor_assigned",
      assignedAdvisorUid: patch.assignedAdvisorUid,
      assignedTo: patch.assignedTo,
      by: identity.email || identity.uid,
      byUid: identity.uid,
    });
  }

  if (d.followUpAt !== undefined) {
    patch.followUpAt = d.followUpAt === null ? null : Number(d.followUpAt) || null;
  }
  if (d.followUpNotes !== undefined) {
    patch.followUpNotes = cleanStr(d.followUpNotes, 600);
  }
  if (d.quotedAmount !== undefined && d.quotedAmount !== null) {
    const qAmt = Number(d.quotedAmount);
    if (!Number.isFinite(qAmt) || qAmt < 0) throw new CustomerAccountError("invalid-argument", "Invalid quoted amount.");
    patch.quotedAmount = Math.round(qAmt);
  }

  const nextHistory = Array.isArray(existing.history) ? existing.history.slice(-40) : [];
  for (const e of auditEntries) nextHistory.push(e);
  if (auditEntries.length) patch.history = nextHistory;

  await leadRef.update(patch);

  if (auditEntries.length) {
    await authRbac.writeSecurityAuditLog(db, {
      action: "lead_updated",
      actorUid: identity.uid,
      actorRole: identity.role,
      actorEmail: identity.email,
      targetUid: existing.uid || leadId,
      previousStatus: existing.status || "new",
      newStatus: patch.status || existing.status || "new",
      metadata: { leadId, assignedAdvisorUid: patch.assignedAdvisorUid || null },
    }, { now, serverTimestamp });
  }

  return { ok: true, leadId, status: patch.status || existing.status || "new" };
}

/**
 * Validate referral code server-side without requiring client-side `users` collection queries.
 */
async function handleValidateReferralCode(data, context, deps) {
  if (!context || !context.auth || !context.auth.uid) {
    throw new CustomerAccountError("unauthenticated", "Please sign in.");
  }
  const db = deps.db;
  const code = cleanStr(data && data.code, 24).toUpperCase();
  if (!/^[A-Z0-9-]{4,24}$/.test(code)) {
    throw new CustomerAccountError("invalid-argument", "Invalid referral code format.");
  }
  const snap = await db.collection("users").where("referralCode", "==", code).limit(1).get();
  if (!snap.docs || !snap.docs.length) {
    // Also support Partner ID / Partner Referral Code fallback
    const pIdx = await db.collection("referralCodeIndex").doc(code).get().catch(() => null);
    if (pIdx && pIdx.exists) {
      return { valid: true, type: "partner", code };
    }
    return { valid: false, reason: "Referral code not found." };
  }
  if (snap.docs[0].id === context.auth.uid) {
    return { valid: false, reason: "You cannot apply your own referral code." };
  }
  return { valid: true, type: "customer", code };
}

module.exports = {
  CustomerAccountError,
  normalizePhone10,
  toPhoneKey,
  extractProviders,
  buildPublicProfile,
  handleSyncCustomerProfile,
  handleSaveIncompleteEnquiry,
  handleGetCustomerEnquiries,
  handleAdminUpdateLead,
  handleValidateReferralCode,
};
