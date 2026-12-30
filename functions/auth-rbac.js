/**
 * PackZen — Centralized Identity, RBAC, Custom Claims & Account Status Module
 * ---------------------------------------------------------------------------
 * Authoritative roles hierarchy:
 *   super_admin > admin > advisor (incl. manager) > partner / driver > customer > public
 *
 * Security invariants:
 * - Never trust client-supplied role, uid, accountStatus, partnerId, or driverId.
 * - Privileged admin roles require verified e-mail AND trusted custom claim
 *   (`token.role === "super_admin" | "admin"`) or bootstrap verified OWNER_EMAILS.
 * - A Firestore `users/{uid}.role == "admin"` doc WITHOUT verified claim/owner email
 *   is never granted admin privileges.
 * - Suspended / disabled / revoked accounts (`accountStatus in ["suspended","revoked","disabled"]`,
 *   `disabled === true`, `role === "staff_disabled"`, `token.suspended === true`)
 *   are denied across every protected role.
 */
"use strict";

const OWNER_EMAILS = [
  "azharahmedm786@gmail.com",
  "azharahmednaz@gmail.com",
  "moveeasyblr@gmail.com",
];

const ROLES = ["super_admin", "admin", "advisor", "partner", "driver", "customer", "public"];
const ASSIGNABLE_ROLES = ["admin", "advisor", "manager", "driver", "partner", "customer"];
const ADVISOR_ROLES = ["advisor", "manager"];
const SUSPENDED_STATUSES = ["suspended", "revoked", "disabled", "inactive"];

class RbacError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
    this.publicMessage = message;
  }
}

function normalizeEmail(raw) {
  return String(raw || "").trim().toLowerCase();
}

function isOwnerEmail(email) {
  return OWNER_EMAILS.includes(normalizeEmail(email));
}

function getDbFrom(adminOrDb) {
  if (!adminOrDb) return null;
  if (typeof adminOrDb.firestore === "function") return adminOrDb.firestore();
  if (typeof adminOrDb.collection === "function") return adminOrDb;
  return null;
}

function getAuthFrom(adminOrDb) {
  if (!adminOrDb) return null;
  if (typeof adminOrDb.auth === "function") return adminOrDb.auth();
  return null;
}

function isRecordSuspended(userData, token) {
  const t = token || {};
  const u = userData || {};
  if (t.suspended === true) return true;
  if (SUSPENDED_STATUSES.includes(String(t.accountStatus || "").toLowerCase())) return true;
  if (u.disabled === true) return true;
  if (u.role === "staff_disabled") return true;
  if (SUSPENDED_STATUSES.includes(String(u.accountStatus || "").toLowerCase())) return true;
  return false;
}

async function readUserDoc(db, uid) {
  if (!db || !uid || typeof db.collection !== "function") return { exists: false, data: null };
  try {
    const col = db.collection("users");
    if (!col || typeof col.doc !== "function") return { exists: false, data: null };
    const snap = await col.doc(uid).get();
    if (!snap || !snap.exists) return { exists: false, data: null };
    return { exists: true, data: (typeof snap.data === "function" ? snap.data() : snap) || {} };
  } catch (_) {
    return { exists: false, data: null };
  }
}

async function readDriverProfileDoc(db, uid) {
  if (!db || !uid || typeof db.collection !== "function") return { exists: false, data: null };
  try {
    const col = db.collection("driverProfiles");
    if (!col || typeof col.doc !== "function") return { exists: false, data: null };
    const snap = await col.doc(uid).get();
    if (!snap || !snap.exists) return { exists: false, data: null };
    return { exists: true, data: (typeof snap.data === "function" ? snap.data() : snap) || {} };
  } catch (_) {
    return { exists: false, data: null };
  }
}

async function readPartnerDoc(db, uid) {
  if (!db || !uid || typeof db.collection !== "function") return { exists: false, data: null };
  try {
    const col = db.collection("partners");
    if (!col || typeof col.doc !== "function") return { exists: false, data: null };
    const snap = await col.doc(uid).get();
    if (!snap || !snap.exists) return { exists: false, data: null };
    return { exists: true, data: (typeof snap.data === "function" ? snap.data() : snap) || {} };
  } catch (_) {
    return { exists: false, data: null };
  }
}

function isPartnerRecordActive(partnerData) {
  if (!partnerData || typeof partnerData !== "object") return false;
  const pStatus = String(partnerData.partnerStatus || "active").toLowerCase();
  return (
    partnerData.verificationStatus === "approved" &&
    partnerData.active !== false &&
    partnerData.partnerAccessRevoked !== true &&
    !["suspended", "inactive", "rejected", "revoked"].includes(pStatus)
  );
}

/**
 * Resolve trusted identity, role, and active-account status for a callable/HTTP context.
 */
async function resolveCallerIdentity(adminOrDb, context, opts = {}) {
  if (!context || !context.auth || !context.auth.uid) {
    return {
      authenticated: false,
      uid: null,
      role: "public",
      effectiveRole: "public",
      isSuperAdmin: false,
      isAdmin: false,
      isAdvisor: false,
      isDriver: false,
      isPartner: false,
      isCustomer: false,
      suspended: false,
      accountStatus: "public",
      email: "",
      emailVerified: false,
      claims: {},
    };
  }

  const uid = String(context.auth.uid);
  const token = context.auth.token || {};
  const email = normalizeEmail(token.email);
  const emailVerified = token.email_verified === true;
  const claimRole = typeof token.role === "string" ? token.role : "";
  const db = getDbFrom(adminOrDb);

  const userRes = await readUserDoc(db, uid);
  const userData = userRes.data || {};
  const suspended = isRecordSuspended(userData, token);

  let driverActive = true;
  let driverStatus = null;
  if (!suspended && (claimRole === "driver" || userData.role === "driver")) {
    const dp = await readDriverProfileDoc(db, uid);
    if (dp.exists && dp.data) {
      driverStatus = dp.data.status || null;
      if (driverStatus && driverStatus !== "active") {
        driverActive = false;
      }
    }
  }

  // B-02 Option A: partner capability is a SEPARATE server-minted custom claim (`partnerApproved === true`),
  // independent from `token.role` so approved partner+drivers retain both capabilities while driver-only
  // accounts never gain partner access. Never trust client-provided roles or stale Firestore docs alone.
  const hasPartnerCapabilityClaim = token.partnerApproved === true;
  let partnerActive = false;
  let partnerDoc = null;
  if (!suspended && (hasPartnerCapabilityClaim || claimRole === "partner" || userData.role === "partner" || opts.checkPartner)) {
    const pRes = await readPartnerDoc(db, uid);
    if (pRes.exists && pRes.data) {
      partnerDoc = pRes.data;
      partnerActive =
        hasPartnerCapabilityClaim &&
        userData.partnerAccessRevoked !== true &&
        isPartnerRecordActive(partnerDoc);
    }
  }

  const isOwner = emailVerified && isOwnerEmail(email);
  const isSuperAdmin =
    !suspended &&
    emailVerified &&
    (claimRole === "super_admin" || (!claimRole && isOwner));

  // Admin: super_admin OR verified custom claim role=="admin" (with matching non-revoked profile if present)
  const isAdmin =
    !suspended &&
    (isSuperAdmin ||
      (emailVerified &&
        claimRole === "admin" &&
        (!userRes.exists || ["admin", "super_admin"].includes(userData.role || "admin"))));

  // Advisor: admin OR active advisor/manager (claim role respected alongside Firestore doc)
  const userDocRole = userData.role || null;
  const effectiveStaffDocRole = userDocRole === "admin" ? null : userDocRole;
  const isTrustedAdvisorClaim =
    ADVISOR_ROLES.includes(claimRole) && (!userRes.exists || ADVISOR_ROLES.includes(effectiveStaffDocRole || claimRole));
  const isLegacyAdvisorDoc = !claimRole && ADVISOR_ROLES.includes(effectiveStaffDocRole);
  const isAdvisor = !suspended && (isAdmin || isTrustedAdvisorClaim || isLegacyAdvisorDoc);

  // Driver: active driver user (or super_admin/admin preview when explicit) and active driverProfile
  const isDriverDocOrClaim =
    (claimRole === "driver" && (!userRes.exists || userDocRole === "driver")) ||
    (!claimRole && userDocRole === "driver");
  const isDriver = !suspended && driverActive && isDriverDocOrClaim;

  const isPartner = !suspended && partnerActive;
  const isCustomer =
    !suspended &&
    !isAdmin &&
    !isAdvisor &&
    !isDriver &&
    (!claimRole || claimRole === "customer") &&
    (!userDocRole || userDocRole === "customer");

  let role = "customer";
  if (suspended) role = "suspended";
  else if (isSuperAdmin) role = "super_admin";
  else if (isAdmin) role = "admin";
  else if (isAdvisor) role = effectiveStaffDocRole || claimRole || "advisor";
  else if (isDriver) role = "driver";
  else if (isPartner) role = "partner";

  return {
    authenticated: true,
    uid,
    role,
    effectiveRole: ADVISOR_ROLES.includes(role) ? "advisor" : role,
    isSuperAdmin,
    isAdmin,
    isAdvisor,
    isDriver,
    isPartner,
    isCustomer,
    suspended,
    driverActive,
    driverStatus,
    partnerActive,
    partnerApproved: hasPartnerCapabilityClaim,
    isDualPartnerDriver: isDriver && isPartner,
    accountStatus: suspended
      ? String(userData.accountStatus || token.accountStatus || "suspended")
      : "active",
    email,
    emailVerified,
    claims: {
      role: claimRole || null,
      accountStatus: token.accountStatus || null,
      suspended: token.suspended === true,
    },
    userData,
  };
}

async function isCallerSuperAdmin(adminOrDb, context) {
  const id = await resolveCallerIdentity(adminOrDb, context);
  return id.isSuperAdmin;
}

async function isCallerAdmin(adminOrDb, context) {
  const id = await resolveCallerIdentity(adminOrDb, context);
  return id.isAdmin;
}

async function isCallerAdvisor(adminOrDb, context) {
  const id = await resolveCallerIdentity(adminOrDb, context);
  return id.isAdvisor;
}

async function isCallerDriver(adminOrDb, context) {
  const id = await resolveCallerIdentity(adminOrDb, context);
  return id.isDriver;
}

async function isCallerActiveUser(adminOrDb, context) {
  const id = await resolveCallerIdentity(adminOrDb, context);
  return id.authenticated && !id.suspended;
}

/**
 * Write an immutable security audit entry. Best-effort without masking caller logic
 * unless requireAudit === true.
 */
async function writeSecurityAuditLog(db, entry, opts = {}) {
  if (!db || typeof db.collection !== "function") return null;
  try {
    const col = db.collection("securityAuditLogs");
    if (!col || typeof col.add !== "function") return null;
    const now = typeof opts.now === "function" ? opts.now() : Date.now();
    const docData = {
      action: String(entry.action || "unknown").slice(0, 80),
      actorUid: entry.actorUid ? String(entry.actorUid).slice(0, 128) : "system",
      actorRole: entry.actorRole ? String(entry.actorRole).slice(0, 40) : "unknown",
      actorEmail: entry.actorEmail ? String(entry.actorEmail).slice(0, 160) : null,
      targetUid: entry.targetUid ? String(entry.targetUid).slice(0, 128) : null,
      previousRole: entry.previousRole ? String(entry.previousRole).slice(0, 40) : null,
      newRole: entry.newRole ? String(entry.newRole).slice(0, 40) : null,
      previousStatus: entry.previousStatus ? String(entry.previousStatus).slice(0, 40) : null,
      newStatus: entry.newStatus ? String(entry.newStatus).slice(0, 40) : null,
      reason: entry.reason ? String(entry.reason).slice(0, 500) : null,
      metadata: entry.metadata && typeof entry.metadata === "object" ? entry.metadata : null,
      at: now,
      createdAt: typeof opts.serverTimestamp === "function" ? opts.serverTimestamp() : now,
    };
    return await col.add(docData);
  } catch (e) {
    if (opts.requireAudit) throw e;
    return null;
  }
}

/**
 * Derive and persist trusted Firebase Auth custom claims for `uid` strictly from
 * server-controlled state (OWNER_EMAILS + users/{uid} + partners/{uid} + driverProfiles/{uid}).
 */
async function syncUserClaims(adminOrDeps, uid) {
  const db = getDbFrom(adminOrDeps);
  const auth = getAuthFrom(adminOrDeps);
  if (!auth || typeof auth.setCustomUserClaims !== "function") {
    return { synced: false, reason: "auth_unavailable", claims: null };
  }

  let authUser = null;
  try {
    if (typeof auth.getUser === "function") {
      authUser = await auth.getUser(uid);
    }
  } catch (e) {
    return { synced: false, reason: "user_not_found", claims: null };
  }

  const userRes = await readUserDoc(db, uid);
  const userData = userRes.data || {};
  const partnerRes = await readPartnerDoc(db, uid);
  const partnerData = partnerRes.data || {};
  const dpRes = await readDriverProfileDoc(db, uid);
  const dpData = dpRes.data || {};

  const email = normalizeEmail(authUser?.email || userData.email);
  const emailVerified = authUser ? authUser.emailVerified === true : false;
  const authDisabled = authUser ? authUser.disabled === true : false;

  const suspended =
    authDisabled ||
    isRecordSuspended(userData, {}) ||
    (partnerRes.exists && ["suspended", "inactive"].includes(String(partnerData.partnerStatus || "").toLowerCase()) && userData.role !== "admin") ||
    (dpRes.exists && dpData.status === "suspended");

  const partnerApproved =
    !suspended &&
    partnerRes.exists &&
    userData.partnerAccessRevoked !== true &&
    isPartnerRecordActive(partnerData);

  let role = "customer";
  if (emailVerified && isOwnerEmail(email)) {
    role = "super_admin";
  } else if (userData.role === "admin" && emailVerified) {
    // admin custom claim may only be minted server-side when users/{uid}.role == 'admin' was written by super_admin
    role = "admin";
  } else if (ADVISOR_ROLES.includes(userData.role)) {
    role = userData.role;
  } else if (userData.role === "driver") {
    role = "driver";
  } else if (partnerApproved) {
    role = "partner";
  } else if (userData.role === "staff_disabled") {
    role = userData.previousRole || "advisor";
  } else if (userData.role === "customer") {
    role = "customer";
  }

  const existingClaims = (authUser && authUser.customClaims && typeof authUser.customClaims === "object" && !Array.isArray(authUser.customClaims))
    ? authUser.customClaims
    : {};
  const accountStatus = suspended ? "suspended" : "active";
  const claims = Object.assign({}, existingClaims, {
    role,
    partnerApproved,
    accountStatus,
    suspended,
    claimVersion: 3,
  });

  await auth.setCustomUserClaims(uid, claims);
  return { synced: true, claims };
}

/**
 * Callable handler: adminManageRoles
 * Operations:
 *   - getMyAuthContext (any authenticated user)
 *   - syncMyClaims (any authenticated user — server-derived only, never trusts client args)
 *   - setRole (SUPER_ADMIN ONLY)
 *   - suspendAccount (ADMIN / SUPER_ADMIN; super_admin required for admin targets)
 *   - reactivateAccount (ADMIN / SUPER_ADMIN; super_admin required for admin targets)
 *   - revokeTokens (ADMIN / SUPER_ADMIN; super_admin required for admin targets)
 *   - syncClaims (ADMIN / SUPER_ADMIN)
 *   - listAuditLogs (ADMIN / SUPER_ADMIN)
 */
async function handleManageRoles(data, context, deps) {
  if (!context || !context.auth || !context.auth.uid) {
    throw new RbacError("unauthenticated", "Please sign in.");
  }
  const db = getDbFrom(deps.db ? { firestore: () => deps.db } : deps.admin) || deps.db;
  const auth = deps.auth || getAuthFrom(deps.admin);
  const now = deps.now || (() => Date.now());
  const serverTimestamp = deps.serverTimestamp || (() => now());
  const caller = await resolveCallerIdentity({ firestore: () => db }, context);
  const op = String((data && data.op) || "").trim();

  if (op === "getMyAuthContext") {
    return {
      ok: true,
      uid: caller.uid,
      role: caller.role,
      effectiveRole: caller.effectiveRole,
      accountStatus: caller.accountStatus,
      suspended: caller.suspended,
      isSuperAdmin: caller.isSuperAdmin,
      isAdmin: caller.isAdmin,
      isAdvisor: caller.isAdvisor,
      isDriver: caller.isDriver,
      isPartner: caller.isPartner,
      partnerApproved: caller.partnerApproved,
      isDualPartnerDriver: caller.isDualPartnerDriver,
      emailVerified: caller.emailVerified,
      claims: caller.claims,
    };
  }

  if (op === "syncMyClaims") {
    if (caller.suspended) {
      throw new RbacError("permission-denied", "Your account is suspended. Contact support.");
    }
    const res = await syncUserClaims({ firestore: () => db, auth: () => auth }, caller.uid);
    return { ok: true, synced: res.synced, claims: res.claims };
  }

  if (!caller.isAdmin) {
    throw new RbacError("permission-denied", "Administrator permissions required.");
  }

  if (op === "listAuditLogs") {
    const lim = Math.min(Math.max(Number(data && data.limit) || 50, 1), 100);
    const snap = await db.collection("securityAuditLogs").orderBy("at", "desc").limit(lim).get();
    return {
      ok: true,
      logs: (snap.docs || []).map((d) => Object.assign({ id: d.id }, typeof d.data === "function" ? d.data() : d)),
    };
  }

  const targetUid = String((data && data.uid) || "").trim();
  if (!/^[A-Za-z0-9_-]{6,128}$/.test(targetUid)) {
    throw new RbacError("invalid-argument", "Invalid target user ID.");
  }

  if (op === "syncClaims") {
    const res = await syncUserClaims({ firestore: () => db, auth: () => auth }, targetUid);
    await writeSecurityAuditLog(
      db,
      {
        action: "claims_synced",
        actorUid: caller.uid,
        actorRole: caller.role,
        actorEmail: caller.email,
        targetUid,
        newRole: res.claims ? res.claims.role : null,
        newStatus: res.claims ? res.claims.accountStatus : null,
      },
      { now, serverTimestamp }
    );
    return { ok: true, synced: res.synced, claims: res.claims };
  }

  const targetRes = await readUserDoc(db, targetUid);
  const targetUser = targetRes.data || {};
  let targetAuthUser = null;
  if (auth && typeof auth.getUser === "function") {
    try {
      targetAuthUser = await auth.getUser(targetUid);
    } catch (_) {}
  }
  const targetEmail = normalizeEmail(targetAuthUser?.email || targetUser.email);
  const targetIsOwner = isOwnerEmail(targetEmail);
  const prevRole = targetUser.role || (targetIsOwner ? "super_admin" : "customer");
  const prevStatus = targetUser.accountStatus || (targetUser.disabled ? "suspended" : "active");

  if (op === "setRole") {
    if (!caller.isSuperAdmin) {
      throw new RbacError("permission-denied", "Only Super Admin can assign or modify user roles.");
    }
    const newRole = String((data && data.role) || "").trim();
    const reason = String((data && data.reason) || "").trim().slice(0, 300);
    if (!ASSIGNABLE_ROLES.includes(newRole)) {
      throw new RbacError("invalid-argument", "Unsupported target role.");
    }
    if (targetIsOwner && newRole !== "admin") {
      throw new RbacError("failed-precondition", "Primary owner accounts cannot be demoted through setRole.");
    }
    if (newRole === "admin" && reason.length < 5) {
      throw new RbacError("invalid-argument", "Provide a reason (minimum 5 characters) when granting admin role.");
    }

    await db.collection("users").doc(targetUid).set(
      {
        role: newRole,
        accountStatus: prevStatus === "suspended" ? "suspended" : "active",
        roleUpdatedBy: caller.uid,
        roleUpdatedAt: now(),
        updatedAt: serverTimestamp(),
      },
      { merge: true }
    );

    const claimRes = await syncUserClaims({ firestore: () => db, auth: () => auth }, targetUid);
    if (auth && typeof auth.revokeRefreshTokens === "function") {
      await auth.revokeRefreshTokens(targetUid).catch(() => {});
    }
    await writeSecurityAuditLog(
      db,
      {
        action: "role_changed",
        actorUid: caller.uid,
        actorRole: caller.role,
        actorEmail: caller.email,
        targetUid,
        previousRole: prevRole,
        newRole,
        previousStatus: prevStatus,
        newStatus: claimRes.claims ? claimRes.claims.accountStatus : prevStatus,
        reason: reason || "Super admin role update",
      },
      { now, serverTimestamp }
    );
    return { ok: true, uid: targetUid, role: newRole, claims: claimRes.claims };
  }

  if (op === "suspendAccount") {
    const reason = String((data && data.reason) || "").trim().slice(0, 300);
    if (reason.length < 5) {
      throw new RbacError("invalid-argument", "Suspension reason is required (minimum 5 characters).");
    }
    if (targetUid === caller.uid) {
      throw new RbacError("failed-precondition", "You cannot suspend your own account.");
    }
    if ((targetIsOwner || prevRole === "admin" || prevRole === "super_admin") && !caller.isSuperAdmin) {
      throw new RbacError("permission-denied", "Only Super Admin can suspend an administrator account.");
    }
    if (targetIsOwner) {
      throw new RbacError("failed-precondition", "Primary owner accounts cannot be suspended via API.");
    }

    const upd = {
      accountStatus: "suspended",
      disabled: true,
      suspendedBy: caller.uid,
      suspendedAt: now(),
      suspendedReason: reason,
      updatedAt: serverTimestamp(),
    };
    if (ADVISOR_ROLES.includes(prevRole)) {
      upd.previousRole = prevRole;
      upd.role = "staff_disabled";
    }
    await db.collection("users").doc(targetUid).set(upd, { merge: true });

    const dpRes = await readDriverProfileDoc(db, targetUid);
    if (dpRes.exists) {
      await db.collection("driverProfiles").doc(targetUid).update({ status: "suspended", updatedAt: serverTimestamp() }).catch(() => {});
    }
    const pRes = await readPartnerDoc(db, targetUid);
    if (pRes.exists) {
      await db.collection("partners").doc(targetUid).update({ partnerStatus: "suspended", updatedAt: serverTimestamp() }).catch(() => {});
    }

    if (auth) {
      if (typeof auth.updateUser === "function") await auth.updateUser(targetUid, { disabled: true }).catch(() => {});
      if (typeof auth.revokeRefreshTokens === "function") await auth.revokeRefreshTokens(targetUid).catch(() => {});
    }
    const claimRes = await syncUserClaims({ firestore: () => db, auth: () => auth }, targetUid);
    await writeSecurityAuditLog(
      db,
      {
        action: "account_suspended",
        actorUid: caller.uid,
        actorRole: caller.role,
        actorEmail: caller.email,
        targetUid,
        previousRole: prevRole,
        newRole: upd.role || prevRole,
        previousStatus: prevStatus,
        newStatus: "suspended",
        reason,
      },
      { now, serverTimestamp }
    );
    return { ok: true, uid: targetUid, accountStatus: "suspended", claims: claimRes.claims };
  }

  if (op === "reactivateAccount") {
    if ((targetIsOwner || prevRole === "admin" || prevRole === "super_admin") && !caller.isSuperAdmin) {
      throw new RbacError("permission-denied", "Only Super Admin can reactivate an administrator account.");
    }
    const restoredRole =
      prevRole === "staff_disabled" && ADVISOR_ROLES.includes(targetUser.previousRole)
        ? targetUser.previousRole
        : prevRole;
    await db.collection("users").doc(targetUid).set(
      {
        role: restoredRole,
        accountStatus: "active",
        disabled: false,
        reactivatedBy: caller.uid,
        reactivatedAt: now(),
        updatedAt: serverTimestamp(),
      },
      { merge: true }
    );
    const dpRes = await readDriverProfileDoc(db, targetUid);
    if (dpRes.exists && dpRes.data && dpRes.data.status === "suspended") {
      await db.collection("driverProfiles").doc(targetUid).update({ status: "active", updatedAt: serverTimestamp() }).catch(() => {});
    }
    const pRes = await readPartnerDoc(db, targetUid);
    if (pRes.exists && pRes.data && pRes.data.partnerStatus === "suspended" && pRes.data.verificationStatus === "approved") {
      await db.collection("partners").doc(targetUid).update({ partnerStatus: "active", updatedAt: serverTimestamp() }).catch(() => {});
    }
    if (auth && typeof auth.updateUser === "function") {
      await auth.updateUser(targetUid, { disabled: false }).catch(() => {});
    }
    const claimRes = await syncUserClaims({ firestore: () => db, auth: () => auth }, targetUid);
    await writeSecurityAuditLog(
      db,
      {
        action: "account_reactivated",
        actorUid: caller.uid,
        actorRole: caller.role,
        actorEmail: caller.email,
        targetUid,
        previousRole: prevRole,
        newRole: restoredRole,
        previousStatus: prevStatus,
        newStatus: "active",
        reason: String((data && data.reason) || "Account reactivated").slice(0, 300),
      },
      { now, serverTimestamp }
    );
    return { ok: true, uid: targetUid, role: restoredRole, accountStatus: "active", claims: claimRes.claims };
  }

  if (op === "revokeTokens") {
    if ((targetIsOwner || prevRole === "admin" || prevRole === "super_admin") && !caller.isSuperAdmin && targetUid !== caller.uid) {
      throw new RbacError("permission-denied", "Only Super Admin can revoke an administrator's session.");
    }
    if (auth && typeof auth.revokeRefreshTokens === "function") {
      await auth.revokeRefreshTokens(targetUid);
    }
    await writeSecurityAuditLog(
      db,
      {
        action: "tokens_revoked",
        actorUid: caller.uid,
        actorRole: caller.role,
        actorEmail: caller.email,
        targetUid,
        reason: String((data && data.reason) || "Session tokens revoked").slice(0, 300),
      },
      { now, serverTimestamp }
    );
    return { ok: true, uid: targetUid };
  }

  throw new RbacError("invalid-argument", "Unknown role management operation.");
}

module.exports = {
  OWNER_EMAILS,
  ROLES,
  ASSIGNABLE_ROLES,
  ADVISOR_ROLES,
  SUSPENDED_STATUSES,
  RbacError,
  isOwnerEmail,
  isRecordSuspended,
  isPartnerRecordActive,
  resolveCallerIdentity,
  isCallerSuperAdmin,
  isCallerAdmin,
  isCallerAdvisor,
  isCallerDriver,
  isCallerActiveUser,
  syncUserClaims,
  writeSecurityAuditLog,
  handleManageRoles,
};
