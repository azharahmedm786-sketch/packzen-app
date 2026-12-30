/**
 * PackZen — server-side completion (delivery) OTP
 * -----------------------------------------------
 * Replaces the browser-generated OTP (I-16).
 *
 *  • The OTP is DERIVED, never stored:  otp = HMAC-SHA256(pepper, bookingId:nonce) → 4 digits.
 *    bookingSecrets/{bookingId} holds only { nonce, attempts, lockedUntil, verifiedAt }
 *    and is server-only (catch-all deny in firestore.rules). Without the pepper
 *    (Secret Manager: COMPLETION_OTP_PEPPER) the OTP cannot be computed.
 *  • The customer gets it from My Bookings (getCompletionOtp, owner only) and by
 *    email when the job goes in transit or when the driver asks for it to be resent.
 *  • The driver submits it to verifyCompletionOtp; only a correct OTP moves the
 *    booking to "delivered". firestore.rules no longer lets drivers set "delivered"
 *    or write any OTP field. Admins keep their existing override (exception path).
 *  • 5 wrong attempts → 15 min lock. Attempts are committed even on failure.
 */
"use strict";

const crypto = require("crypto");

const SECRETS = "bookingSecrets";
const BOOKINGS = "bookings";
// The code is shown/sent only while the job is in transit (awaiting completion).
const OTP_STATUSES = ["transit"];
const OVERRIDE_FROM = ["confirmed", "assigned", "packing", "transit"];
const MAX_ATTEMPTS = 5;
const LOCK_MS = 15 * 60 * 1000;
const OTP_TTL_MS = 72 * 60 * 60 * 1000;

class OtpError extends Error {
  constructor(code, message, detail) { super(code); this.code = code; this.publicMessage = message; this.detail = detail || null; }
}

function deriveOtp(pepper, bookingId, nonce) {
  if (!pepper) throw new OtpError("failed-precondition", "Completion codes are not configured yet.", "missing pepper");
  const h = crypto.createHmac("sha256", pepper).update(String(bookingId) + ":" + String(nonce)).digest();
  return String(h.readUInt32BE(0) % 10000).padStart(4, "0");
}
function safeEqual(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
function validBookingId(id) { return typeof id === "string" && /^[A-Za-z0-9_-]{6,128}$/.test(id); }

/** Ensure a valid, unexpired nonce exists for the booking; rotates if expired (transactional, idempotent). */
async function ensureNonce(deps, bookingId) {
  const ref = deps.db.collection(SECRETS).doc(bookingId);
  const now = deps.now();
  return deps.db.runTransaction(async (tx) => {
    const s = await tx.get(ref);
    if (s.exists && s.data().verifiedAt) return s.data().nonce; // already used — still derivable for display
    if (s.exists && s.data().nonce && (!s.data().createdAt || (now - Number(s.data().createdAt)) <= OTP_TTL_MS)) {
      return s.data().nonce;
    }
    const nonce = crypto.randomBytes(16).toString("hex");
    tx.set(ref, { nonce, attempts: 0, lockedUntil: 0, createdAt: now });
    return nonce;
  });
}

async function loadBooking(deps, bookingId) {
  const snap = await deps.db.collection(BOOKINGS).doc(bookingId).get();
  if (!snap.exists) throw new OtpError("not-found", "Booking not found.");
  return snap.data();
}

const authRbac = require("./auth-rbac");

/** Customer (owner) reads the OTP for an active job. */
async function handleGetOtp(data, context, deps) {
  const uid = context && context.auth && context.auth.uid;
  if (!uid) throw new OtpError("unauthenticated", "Please sign in.");
  const identity = await authRbac.resolveCallerIdentity(deps && deps.db, context);
  if (identity.suspended) throw new OtpError("permission-denied", "Your account is suspended.");
  const bookingId = data && data.bookingId;
  if (!validBookingId(bookingId)) throw new OtpError("invalid-argument", "Invalid booking.");
  const b = await loadBooking(deps, bookingId);
  if (b.customerUid !== uid) throw new OtpError("permission-denied", "This booking belongs to another account.");
  if (deps.rateLimit && !(await deps.rateLimit("completionOtpView", uid)).ok) throw new OtpError("resource-exhausted", "Please try again in a little while.");
  if (!OTP_STATUSES.includes(b.status)) return { available: false, status: b.status || null };
  const nonce = await ensureNonce(deps, bookingId);
  return { available: true, otp: deriveOtp(deps.pepper, bookingId, nonce) };
}

/** Email the OTP to the customer (assigned driver or admin; also used by the transit trigger). */
async function sendOtpEmail(deps, bookingId, b) {
  if (!b.email) return { sent: false, reason: "no_email" };
  const nonce = await ensureNonce(deps, bookingId);
  const otp = deriveOtp(deps.pepper, bookingId, nonce);
  await deps.sendCustomerEmail("completion_otp", b.email, { bookingRef: b.bookingRef || bookingId, customerName: b.customerName || "Customer", otp });
  return { sent: true };
}

/**
 * Completion code by SMS (the only SMS PackZen sends — OTP-only policy, Oct 2026).
 * Moves / home services: to the customer's mobile. Old parcel bookings: to the receiver.
 * Text has no address or price. deps.queueSms(mobile, message, bookingRef, kind) must be provided.
 */
const OTP_SMS_TEXT = (otp, ref) => `PackZen: your job completion code is ${otp} for booking ${ref}. Share it with the crew only after the job is done. Do not share it with anyone else.`;
async function sendCompletionOtpSms(deps, bookingId, b) {
  if (typeof deps.queueSms !== "function") return { sent: false, reason: "no_sms" };
  const raw = b.bookingType === "parcel" ? b.receiverPhone : (b.phone || b.customerPhone);
  const mobile = String(raw || "").replace(/\D/g, "").replace(/^(91|0)(?=\d{10}$)/, "");
  if (!/^[6-9]\d{9}$/.test(mobile)) return { sent: false, reason: "no_valid_mobile" };
  const nonce = await ensureNonce(deps, bookingId);
  const otp = deriveOtp(deps.pepper, bookingId, nonce);
  await deps.queueSms(mobile, OTP_SMS_TEXT(otp, b.bookingRef || bookingId), b.bookingRef || null, "otp");
  return { sent: true };
}
const sendReceiverOtpSms = sendCompletionOtpSms;   // old name, used by the transit trigger

async function handleSendOtp(data, context, deps) {
  const uid = context && context.auth && context.auth.uid;
  if (!uid) throw new OtpError("unauthenticated", "Please sign in.");
  const bookingId = data && data.bookingId;
  if (!validBookingId(bookingId)) throw new OtpError("invalid-argument", "Invalid booking.");
  const b = await loadBooking(deps, bookingId);
  const isAdmin = await deps.isAdmin(context);
  if (!isAdmin && !(b.driverUid === uid && (await deps.isDriver(context)))) throw new OtpError("permission-denied", "Only the assigned driver can request this.");
  if (!OTP_STATUSES.includes(b.status)) throw new OtpError("failed-precondition", "This job is not in progress.");
  if (deps.rateLimit && !(await deps.rateLimit("completionOtpSend", bookingId)).ok) throw new OtpError("resource-exhausted", "The code was sent recently. Please ask the customer to check their email or My Bookings.");
  const r = await sendOtpEmail(deps, bookingId, b);
  const sms = await sendCompletionOtpSms(deps, bookingId, b).catch(() => ({ sent: false }));
  return { sent: r.sent || sms.sent, reason: r.sent || sms.sent ? null : (r.reason || null) };
}

/** Assigned driver (or admin) submits the OTP; only success marks the booking delivered. */
async function handleVerifyOtp(data, context, deps) {
  const uid = context && context.auth && context.auth.uid;
  if (!uid) throw new OtpError("unauthenticated", "Please sign in.");
  const bookingId = data && data.bookingId;
  const otp = data && typeof data.otp === "string" ? data.otp.trim() : "";
  if (!validBookingId(bookingId)) throw new OtpError("invalid-argument", "Invalid booking.");
  if (!/^\d{4}$/.test(otp)) throw new OtpError("invalid-argument", "Please enter the 4-digit code.");
  const isAdmin = await deps.isAdmin(context);
  const isDriver = await deps.isDriver(context);
  if (deps.rateLimit && !(await deps.rateLimit("completionOtpVerify", `${uid}_${bookingId}`)).ok) {
    throw new OtpError("resource-exhausted", "Too many verification attempts. Try again in a few minutes.");
  }
  const db = deps.db;
  const bRef = db.collection(BOOKINGS).doc(bookingId);
  const sRef = db.collection(SECRETS).doc(bookingId);
  const now = deps.now();

  const result = await db.runTransaction(async (tx) => {
    const bSnap = await tx.get(bRef);
    if (!bSnap.exists) return { error: ["not-found", "Booking not found."] };
    const b = bSnap.data();
    if (!isAdmin && !(isDriver && b.driverUid === uid)) return { error: ["permission-denied", "Only the assigned driver can complete this job."] };
    if (b.status === "delivered") return { already: true };
    if (b.status !== "transit") return { error: ["failed-precondition", "Mark the job as in transit before completing it."] };
    // Owner rule (Phase 2E): no completion while money is owed — checked before the code,
    // so a blocked attempt never uses up one of the 5 code attempts.
    const blocker = require("./balance").completionBlocker(b);
    if (blocker) return { error: ["failed-precondition", blocker] };
    const sSnap = await tx.get(sRef);
    if (!sSnap.exists || !sSnap.data().nonce) return { error: ["failed-precondition", "Ask the customer to open My Bookings (or tap “Send code to customer”) to get the code."] };
    const s = sSnap.data();
    if (s.createdAt && (now - Number(s.createdAt)) > OTP_TTL_MS) {
      return { error: ["failed-precondition", "Completion code expired. Tap “Send code to customer” to issue a new code."] };
    }
    if ((s.lockedUntil || 0) > now) return { error: ["resource-exhausted", "Too many incorrect codes. Try again in 15 minutes."] };
    const expected = deriveOtp(deps.pepper, bookingId, s.nonce);
    if (!safeEqual(expected, otp)) {
      const attempts = (s.attempts || 0) + 1;
      const lock = attempts >= MAX_ATTEMPTS;
      tx.update(sRef, { attempts: lock ? 0 : attempts, lockedUntil: lock ? now + LOCK_MS : 0, lastFailedAt: now });
      return { error: lock ? ["resource-exhausted", "Too many incorrect codes. Try again in 15 minutes."] : ["invalid-argument", "Incorrect code. " + (MAX_ATTEMPTS - attempts) + " attempt(s) left."] };
    }
    // PackZen 3.0: Enqueue booking.completed event BEFORE writes (Firestore read-before-write rule)
    try {
      const producers = require("./automation-producers");
      await producers.emitBookingCompletedTx(tx, db, bookingId, b, { method: "otp" }, now);
    } catch (err) {
      (deps.logger || console).warn("completion_otp_outbox_emit_failed", { bookingId, error: err && err.message });
    }

    tx.update(sRef, { verifiedAt: now, attempts: 0, lockedUntil: 0 });
    tx.update(bRef, { status: "delivered", deliveredAt: deps.serverTimestamp(), completionVerifiedAt: deps.serverTimestamp(),
                      completionMethod: "otp", completionVerifiedBy: isAdmin && b.driverUid !== uid ? "admin" : "driver",
                      reviewRequestPending: true }); // picked up by review-request.js (Phase 2F)
    if (typeof bRef.collection === "function") {
      tx.set(bRef.collection("events").doc(`otp_${now}`), { type: "otp_verified", by: uid, byRole: isAdmin && b.driverUid !== uid ? "admin" : "driver", at: now });
    }

    return { ok: true, byRole: isAdmin && b.driverUid !== uid ? "admin" : "driver" };
  });
  if (result.error) {
    (deps.logger || console).warn("completion_otp_rejected", { bookingId, by: uid, code: result.error[0] });
    throw new OtpError(result.error[0], result.error[1]);
  }
  (deps.logger || console).info("completion_otp_verified", { bookingId, by: uid, byRole: result.byRole || null, already: !!result.already });
  return { ok: true, status: "delivered", already: !!result.already };
}

/**
 * Admin EMERGENCY completion without the customer's code (e.g. customer
 * unreachable after a verified delivery). Admin only, reason required,
 * recorded on the booking. This is the ONLY way to set "delivered" without
 * the code; firestore.rules block direct "delivered" writes for every role.
 */
async function handleAdminOverride(data, context, deps) {
  const uid = context && context.auth && context.auth.uid;
  if (!uid) throw new OtpError("unauthenticated", "Please sign in.");
  if (!(await deps.isAdmin(context))) throw new OtpError("permission-denied", "Only admins can complete a job without the customer's code.");
  const bookingId = data && data.bookingId;
  const reason = data && typeof data.reason === "string" ? data.reason.trim() : "";
  if (!validBookingId(bookingId)) throw new OtpError("invalid-argument", "Invalid booking.");
  if (reason.length < 10 || reason.length > 300) throw new OtpError("invalid-argument", "Enter a reason (10–300 characters) for the emergency completion.");
  const bRef = deps.db.collection(BOOKINGS).doc(bookingId);
  const result = await deps.db.runTransaction(async (tx) => {
    const snap = await tx.get(bRef);
    if (!snap.exists) return { error: ["not-found", "Booking not found."] };
    const b = snap.data();
    if (b.status === "delivered") return { already: true };
    if (!OVERRIDE_FROM.includes(b.status)) return { error: ["failed-precondition", "Only an active booking can be completed."] };
    // PackZen 3.0: Enqueue booking.completed event BEFORE writes (Firestore read-before-write rule)
    try {
      const producers = require("./automation-producers");
      await producers.emitBookingCompletedTx(tx, deps.db, bookingId, b, { method: "admin_override", reason, by: uid }, deps.now());
    } catch (err) {
      (deps.logger || console).warn("completion_override_outbox_emit_failed", { bookingId, error: err && err.message });
    }

    tx.update(bRef, { status: "delivered", deliveredAt: deps.serverTimestamp(), completionMethod: "admin_override",
                      completionOverride: { by: uid, reason, at: deps.now(), fromStatus: b.status } });

    return { ok: true };
  });
  if (result.error) throw new OtpError(result.error[0], result.error[1]);
  (deps.logger || console).warn("completion_admin_override", { bookingId, by: uid, already: !!result.already });
  return { ok: true, status: "delivered", already: !!result.already };
}

/** Wrap a handler for functions.https.onCall: OtpError → HttpsError, anything else → generic internal. */
function callable(handler, depsFactory, toHttpsError) {
  return async (data, context) => {
    try { return await handler(data, context, depsFactory()); }
    catch (e) {
      if (e instanceof OtpError) throw toHttpsError(e.code, e.publicMessage);
      console.error("completion_otp_error", e && e.message ? String(e.message).slice(0, 120) : "error");
      throw toHttpsError("internal", "Something went wrong. Please try again.");
    }
  };
}

module.exports = { handleGetOtp, handleSendOtp, handleVerifyOtp, handleAdminOverride, sendOtpEmail, sendReceiverOtpSms, sendCompletionOtpSms, OTP_SMS_TEXT, callable, deriveOtp, OtpError, OTP_STATUSES, MAX_ATTEMPTS, OTP_TTL_MS };
