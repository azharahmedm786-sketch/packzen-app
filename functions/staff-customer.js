/**
 * Shared by staff ("advisor") bookings for moves and home services.
 *  staffRoleOf(admin, context) → "admin" | "manager" | "advisor" | other/null
 *  resolveCustomer(admin, {name, phone, email}, staffUid) → { customerUid, accountCreated, setPasswordLink }
 *    e-mail → existing customer account or a new one (+ set-password link);
 *    no e-mail → existing customer matched by phone; else guest (null).
 */
"use strict";
const authRbac = require("./auth-rbac");
const OWNER_EMAILS = ["azharahmedm786@gmail.com", "azharahmednaz@gmail.com", "moveeasyblr@gmail.com"]; // = firestore.rules isAdmin & auth-rbac OWNER_EMAILS
const STAFF_ROLES = ["super_admin", "admin", "manager", "advisor"];

async function isCallerSuperAdmin(admin, context) {
  return authRbac.isCallerSuperAdmin(admin, context);
}

async function isCallerAdmin(admin, context) {
  return authRbac.isCallerAdmin(admin, context);
}

async function isCallerDriver(admin, context) {
  return authRbac.isCallerDriver(admin, context);
}

async function staffRoleOf(admin, context) {
  const id = await authRbac.resolveCallerIdentity(admin, context);
  if (!id.authenticated || id.suspended) return null;
  if (id.isAdmin) return "admin";
  if (id.isAdvisor) return id.role;
  if (id.isDriver) return "driver";
  if (id.isPartner) return "partner";
  return null;
}

class StaffCustomerError extends Error { constructor(code, msg) { super(msg); this.code = code; this.publicMessage = msg; } }

async function resolveCustomer(admin, { name, phone, email }, staffUid) {
  const db = admin.firestore();
  if (email) {
    let u = null; try { u = await admin.auth().getUserByEmail(email); } catch (e) { u = null; }
    if (u) {
      const ud = await db.collection("users").doc(u.uid).get();
      const r = ud.exists ? (ud.data() || {}).role : null;
      if (r && r !== "customer") throw new StaffCustomerError("failed-precondition", "That e-mail belongs to a staff or partner account. Use the customer's own e-mail.");
      return { customerUid: u.uid, accountCreated: false, setPasswordLink: null };
    }
    u = await admin.auth().createUser({ email, displayName: name, password: require("crypto").randomBytes(18).toString("base64url") });
    await db.collection("users").doc(u.uid).set({ name, email, phone, role: "customer", createdByStaff: staffUid, createdAt: admin.firestore.FieldValue.serverTimestamp() }, { merge: true });
    let link = null; try { link = await admin.auth().generatePasswordResetLink(email); } catch (e) { link = null; }
    return { customerUid: u.uid, accountCreated: true, setPasswordLink: link };
  }
  const ten = String(phone || "").replace(/\D/g, "").replace(/^(91|0)(?=\d{10}$)/, "");
  if (!ten) return { customerUid: null, accountCreated: false, setPasswordLink: null };
  const e164 = "+91" + ten;
  // Check authoritative phoneIndex reservation first (verified Phone Auth users store +91).
  if (typeof db.collection("phoneIndex").doc === "function") {
    try {
      const idxSnap = await db.collection("phoneIndex").doc(e164).get();
      if (idxSnap && idxSnap.exists) {
        const idxData = idxSnap.data() || {};
        if (idxData.status === "active" && idxData.uid) {
          const ud = await db.collection("users").doc(idxData.uid).get();
          const role = ud && ud.exists ? ((ud.data() || {}).role || "customer") : "customer";
          if (role === "customer") {
            return { customerUid: idxData.uid, accountCreated: false, setPasswordLink: null };
          }
        }
      }
    } catch (_) {}
  }
  const byPhone = await db.collection("users").where("phone", "==", ten).limit(3).get();
  let cust = (byPhone.docs || []).find((x) => ((x.data() || {}).role || "customer") === "customer");
  if (!cust) {
    const byE164 = await db.collection("users").where("phone", "==", e164).limit(3).get();
    cust = (byE164.docs || []).find((x) => ((x.data() || {}).role || "customer") === "customer");
  }
  return { customerUid: cust ? cust.id : null, accountCreated: false, setPasswordLink: null };
}

function cleanContact(d) {
  return {
    name: String((d && (d.customerName || d.name)) || "").replace(/[<>]/g, "").trim().slice(0, 80),
    phone: String((d && d.phone) || "").replace(/\D/g, "").replace(/^(91|0)(?=\d{10}$)/, ""),
    email: String((d && d.email) || "").trim().toLowerCase().slice(0, 120),
  };
}

module.exports = { staffRoleOf, isCallerAdmin, isCallerSuperAdmin, isCallerDriver, resolveCustomer, cleanContact, StaffCustomerError, STAFF_ROLES, OWNER_EMAILS };
