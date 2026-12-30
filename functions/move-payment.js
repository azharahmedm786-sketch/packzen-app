/**
 * PackZen — Move payment core (Phase 1: payment correctness)
 * -----------------------------------------------------------
 * Pure handler logic for the move-booking Razorpay flow. index.js wires these
 * handlers to HTTPS functions; all I/O is injected so the logic is testable
 * without Firebase or Razorpay.
 *
 * Fixes: I-07 (auth on both calls), I-06a (total/paid/balanceDue),
 * I-06b (customerUid + verified email), R2-01 (transactional, idempotent,
 * deterministic booking id), R3-07 (constant-time signature check),
 * N-05 (payment fetched and must be captured), R2-21 (generic client errors),
 * R2-05 (no PII in logs).
 *
 * Modelled on catalog-booking.js verifyServiceRazorpayPayment.
 */
"use strict";

const crypto = require("crypto");

const PENDING_COLLECTION = "pendingPayments";
const BOOKING_COLLECTION = "bookings";
const ORDER_TTL_MS = 24 * 60 * 60 * 1000;
const CURRENCY = "INR";
const MAX_ONLINE_AMOUNT = 100000; // ₹, unchanged from the previous limit

const RE = {
  requestId: /^[A-Za-z0-9_-]{8,64}$/,
  orderId: /^order_[A-Za-z0-9]{6,40}$/,
  paymentId: /^pay_[A-Za-z0-9]{6,40}$/,
  signature: /^[a-f0-9]{64}$/i,
  phone: /^\d{10}$/,
  date: /^\d{4}-\d{2}-\d{2}$/,
};

/* ── Errors: public message is safe to show; detail goes to logs only ── */
class PaymentError extends Error {
  constructor(status, code, publicMessage, logDetail) {
    super(code);
    this.status = status;
    this.code = code;
    this.publicMessage = publicMessage;
    this.logDetail = logDetail || null;
  }
}

const MSG = {
  auth: "Please sign in again to continue.",
  forbidden: "This payment belongs to a different account.",
  input: "Some booking details are missing or invalid. Please check the form and try again.",
  quote: "We couldn't price this move. Please check the addresses and details, then recalculate.",
  server: "Something went wrong on our side. Please try again in a moment.",
  rateLimited: "Too many attempts. Please wait a few minutes and try again.",
  verifyMismatch: "We couldn't verify this payment. If money was deducted, don't pay again — contact us with your payment ID.",
  verifyPending: "Your payment was received and is being confirmed. Please don't pay again.",
  verifyUnavailable: "We're confirming your payment. Please don't pay again.",
  notSuccessful: "This payment was not completed. No booking was created.",
};

/* ── Helpers ──────────────────────────────────────────────────── */
function maskId(id) {
  const s = String(id || "");
  return s.length > 4 ? "…" + s.slice(-4) : "****";
}

function expectedSignature(orderId, paymentId, secret) {
  return crypto.createHmac("sha256", secret).update(orderId + "|" + paymentId).digest("hex");
}

// R3-07: constant-time comparison; length mismatch rejected without timingSafeEqual throwing.
function signatureMatches(orderId, paymentId, signature, secret) {
  if (!secret || typeof signature !== "string") return false;
  const a = Buffer.from(expectedSignature(orderId, paymentId, secret), "utf8");
  const b = Buffer.from(signature.trim().toLowerCase(), "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

async function authenticate(req, verifyIdToken) {
  const h = (req.headers && (req.headers.authorization || req.headers.Authorization)) || "";
  if (!h.startsWith("Bearer ")) throw new PaymentError(401, "unauthenticated", MSG.auth, "missing bearer token");
  const token = h.slice(7).trim();
  if (!token) throw new PaymentError(401, "unauthenticated", MSG.auth, "empty bearer token");
  let decoded;
  try { decoded = await verifyIdToken(token, true); } catch (e) {
    throw new PaymentError(401, "unauthenticated", MSG.auth, "token verification failed");
  }
  if (!decoded || !decoded.uid) throw new PaymentError(401, "unauthenticated", MSG.auth, "token without uid");
  if (decoded.suspended === true || ["suspended", "revoked", "disabled"].includes(String(decoded.accountStatus || "").toLowerCase())) {
    throw new PaymentError(403, "permission-denied", "Your account is suspended. Please contact support.", "account suspended");
  }
  return {
    uid: decoded.uid,
    // Only a verified email is ever used for customer communication.
    email: decoded.email && decoded.email_verified === true ? String(decoded.email).toLowerCase() : null,
    emailVerified: decoded.email_verified === true,
  };
}

function cleanString(v, max) {
  if (typeof v !== "string") return "";
  return v.trim().slice(0, max);
}

/**
 * Optional, purely descriptive booking details sent with the paid move order
 * (time slot, notes, add-on requests) — the same fields the pay-later form
 * stores. Allow-listed and length-capped; anything else is dropped. None of
 * these are used for pricing; the server quote remains authoritative.
 */
function sanitizeDetails(raw) {
  const d = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const out = {};
  const str = (k, max) => { const v = cleanString(d[k], max); if (v) out[k] = v; };
  const bool = (k) => { if (d[k] === true) out[k] = true; };
  const alt = typeof d.altPhone === "string" ? d.altPhone.trim() : "";
  if (RE.phone.test(alt)) out.altPhone = alt; // exactly 10 digits, never truncated
  str("shiftTime", 40); str("shiftTimeLabel", 60); str("house", 60);
  str("fragileItems", 300); str("specialItems", 300); str("remarks", 500);
  bool("unpackingService"); bool("dismantling"); bool("assembly"); bool("storageNeeded");
  const days = Number(d.storageDays);
  if (out.storageNeeded && Number.isInteger(days) && days > 0 && days <= 365) out.storageDays = days;
  return out;
}

/**
 * Amounts from the server quote ONLY. grandTotal is the price of the move;
 * payNow is what this Razorpay order charges. Minimum-charge floors are
 * unchanged from the previous computePayAmount().
 */
function computeAmounts(quote, paymentType, bounds) {
  const opts = quote && quote.valid && quote.paymentOptions;
  if (!opts) throw new PaymentError(400, "invalid_quote", MSG.quote, "quote invalid or missing paymentOptions");
  const minFull = (bounds && Number.isFinite(Number(bounds.minFull))) ? Number(bounds.minFull) : 500;
  const minAdv = (bounds && Number.isFinite(Number(bounds.minAdvance))) ? Number(bounds.minAdvance) : 199;
  const maxOnline = (bounds && Number.isFinite(Number(bounds.maxOnlineAmount))) ? Number(bounds.maxOnlineAmount) : MAX_ONLINE_AMOUNT;
  const grandTotal = Math.round(Number(opts.grandTotal != null ? opts.grandTotal : quote.finalTotal));
  let payNow;
  if (paymentType === "full") payNow = Math.max(Number(opts.fullOnlineAmount), minFull);
  else if (paymentType === "advance") payNow = Math.max(Number(opts.advanceAmount), minAdv);
  else throw new PaymentError(400, "invalid_payment_type", MSG.input, "bad paymentType");
  payNow = Math.round(payNow);
  if (!Number.isFinite(grandTotal) || grandTotal <= 0) throw new PaymentError(400, "invalid_quote", MSG.quote, "non-positive grandTotal");
  // Never charge more than the booking's grandTotal even if an admin misconfigures paymentBounds floors.
  payNow = Math.min(grandTotal, payNow);
  if (!Number.isFinite(payNow) || payNow <= 0 || payNow > maxOnline) throw new PaymentError(400, "invalid_amount", MSG.quote, "payNow out of range");
  return { grandTotal, payNow };
}

/**
 * Booking money fields. `total` is always the quoted move price.
 * full    → balanceDue 0; any difference is the online-payment discount.
 * advance → balanceDue = total − paid (never negative).
 */
function bookingMoney({ grandTotal, paid, paymentType }) {
  const total = Math.round(Number(grandTotal));
  const p = Math.round(Number(paid));
  if (paymentType === "full") {
    return { total, paid: p, balanceDue: 0, fullPaymentDiscount: Math.max(0, total - p), paymentStatus: "paid" };
  }
  const balanceDue = Math.max(0, total - p);
  return { total, paid: p, balanceDue, fullPaymentDiscount: 0, paymentStatus: balanceDue === 0 ? "paid" : "partially_paid" };
}

function bookingRefFromOrder(orderId) {
  return "PKZ-" + String(orderId).slice(-8).toUpperCase();
}

function respondError(err, logger, event, ctx) {
  if (err instanceof PaymentError) {
    logger.warn(event + "_rejected", Object.assign({ code: err.code, detail: err.logDetail }, ctx || {}));
    return { status: err.status, body: { success: false, code: err.code, error: err.publicMessage } };
  }
  logger.error(event + "_error", Object.assign({ message: err && err.message ? String(err.message).slice(0, 200) : "unknown" }, ctx || {}));
  return { status: 500, body: { success: false, code: "server_error", error: MSG.server } };
}

/* ═══════════════════════════════════════════════════════════════
   createRazorpayOrder
   deps: { verifyIdToken, quote(quoteInput, pickup, drop) → quote (may mutate input),
           normalize(quoteInput) → sanitized input, createOrder({amount,currency,receipt,notes}),
           db, serverTimestamp(), now(), logger }
   ═══════════════════════════════════════════════════════════════ */
const LOCK_LEASE_MS = 60 * 1000;

function computeMoveLockHash(uid, paymentType, grandTotal, payNow, details, quoteInput) {
  return crypto.createHash("sha256").update(JSON.stringify({
    flow: "move",
    uid,
    paymentType,
    grandTotal,
    payNow,
    details,
    quoteInput,
  })).digest("hex");
}

async function handleCreateOrder(req, deps) {
  const logger = deps.logger || console;
  let ctx = {};
  let lockRef = null;
  let acquiredLock = false;
  try {
    const user = await authenticate(req, deps.verifyIdToken);
    ctx = { uid: user.uid };
    if (deps.db && typeof deps.db.collection === "function") {
      try {
        const uSnap = await deps.db.collection("users").doc(user.uid).get();
        const uData = uSnap && uSnap.exists ? (uSnap.data() || {}) : {};
        if (uData.disabled === true || uData.role === "staff_disabled" || ["suspended", "revoked", "disabled"].includes(String(uData.accountStatus || "").toLowerCase())) {
          throw new PaymentError(403, "permission-denied", "Your account is suspended. Please contact support.", "account suspended");
        }
      } catch (e) {
        if (e instanceof PaymentError) throw e;
      }
    }
    if (deps.rateLimit) {
      const rl = await deps.rateLimit(user.uid, req);
      if (!rl.ok) throw new PaymentError(429, "rate_limited", MSG.rateLimited, "rate limit " + (rl.scope || ""));
    }
    const body = req.body || {};

    const paymentType = body.paymentType;
    if (paymentType !== "full" && paymentType !== "advance") throw new PaymentError(400, "invalid_payment_type", MSG.input, "paymentType");
    if (!body.quoteInput || typeof body.quoteInput !== "object" || Array.isArray(body.quoteInput)) throw new PaymentError(400, "invalid_input", MSG.input, "quoteInput");
    const requestId = typeof body.requestId === "string" && RE.requestId.test(body.requestId) ? body.requestId : null;
    if (!requestId) throw new PaymentError(400, "invalid_input", MSG.input, "requestId");

    const details = {
      customerName: cleanString(body.customerName, 80),
      phone: cleanString(body.phone, 10),
      moveType: cleanString(body.moveType, 40),
      pickup: cleanString(body.pickup, 300),
      drop: cleanString(body.drop, 300),
      date: cleanString(body.date, 10),
    };
    if (!details.customerName || !RE.phone.test(details.phone) || !details.pickup || !details.drop || !RE.date.test(details.date)) {
      throw new PaymentError(400, "invalid_input", MSG.input, "booking details");
    }

    // Price of record: server quote on a private copy of the input. Nothing
    // from the client (total, amount, email, uid) is read.
    const quoteInput = JSON.parse(JSON.stringify(body.quoteInput));
    let quote;
    try { quote = await deps.quote(quoteInput, details.pickup, details.drop, { uid: user.uid, date: details.date }); } catch (e) {
      // A rejected promo code gets its own clear message (P0 server-side promos).
      if (e && e.code === "invalid_promo") throw new PaymentError(400, "invalid_promo", e.publicMessage || "That promo code isn't valid.", "promo rejected");
      const em = String(e && e.message || "");
      // Service-area refusals are customer-facing; show them as-is.
      const userMsg = /service area|pincode/i.test(em) ? em : MSG.quote;
      throw new PaymentError(400, "invalid_quote", userMsg, "quote failed: " + em.slice(0, 120));
    }
    const bounds = quote && quote.paymentBounds ? quote.paymentBounds : (deps.paymentBounds || null);
    const { grandTotal, payNow } = computeAmounts(quote, paymentType, bounds);
    const normalizedInput = deps.normalize ? await Promise.resolve(deps.normalize(quoteInput)) : quoteInput;

    const nowMs = deps.now();
    const payloadHash = computeMoveLockHash(user.uid, paymentType, grandTotal, payNow, details, normalizedInput);
    // Atomic/idempotent requestId lock: prevent double-click races from creating two Razorpay orders,
    // and reject reusing a requestId for a materially different booking/quote/paymentType.
    lockRef = deps.db.collection("paymentOrderLocks").doc(`${user.uid}_${requestId}`);
    if (typeof deps.db.runTransaction === "function") {
      const lockOutcome = await deps.db.runTransaction(async (tx) => {
        const snap = await tx.get(lockRef);
        if (snap.exists) {
          const ld = snap.data() || {};
          if (ld.payloadHash && ld.payloadHash !== payloadHash) return { state: "conflict" };
          if (ld.orderId) return { state: "existing", ld };
          if (ld.status === "creating" && Number(ld.leaseExpiresAtMs || 0) > nowMs) return { state: "in_progress" };
        }
        tx.set(lockRef, {
          uid: user.uid,
          requestId,
          payloadHash,
          status: "creating",
          leaseExpiresAtMs: nowMs + LOCK_LEASE_MS,
          createdAt: deps.serverTimestamp(),
        });
        return { state: "acquired" };
      });
      if (lockOutcome.state === "conflict") {
        throw new PaymentError(409, "idempotency_conflict", "This payment request was already used for a different quote. Please retry.", "payloadHash mismatch");
      }
      if (lockOutcome.state === "in_progress") {
        throw new PaymentError(409, "order_in_progress", "Payment order creation is already in progress. Please wait a moment.", "lock lease active");
      }
      if (lockOutcome.state === "existing") {
        const ld = lockOutcome.ld;
        return {
          status: 200,
          body: {
            success: true,
            duplicate: true,
            orderId: ld.orderId,
            amount: ld.amountPaise,
            currency: ld.currency || CURRENCY,
            paymentType: ld.paymentType || paymentType,
            payNow: ld.payNow,
            grandTotal: ld.grandTotal,
            serverCalculatedTotal: ld.payNow,
          },
        };
      }
      acquiredLock = true;
    } else {
      const existingLock = await lockRef.get();
      if (existingLock.exists && (existingLock.data() || {}).orderId) {
        const ld = existingLock.data();
        if (ld.payloadHash && ld.payloadHash !== payloadHash) {
          throw new PaymentError(409, "idempotency_conflict", "This payment request was already used for a different quote. Please retry.", "payloadHash mismatch");
        }
        return {
          status: 200,
          body: {
            success: true,
            duplicate: true,
            orderId: ld.orderId,
            amount: ld.amountPaise,
            currency: ld.currency || CURRENCY,
            paymentType: ld.paymentType || paymentType,
            payNow: ld.payNow,
            grandTotal: ld.grandTotal,
            serverCalculatedTotal: ld.payNow,
          },
        };
      }
    }

    const order = await deps.createOrder({
      amount: payNow * 100,
      currency: CURRENCY,
      receipt: "receipt_" + nowMs,
      notes: { uid: user.uid, requestId, flow: "move" },
    });
    if (!order || !order.id || Number(order.amount) !== payNow * 100 || order.currency !== CURRENCY) {
      throw new Error("order creation returned unexpected data");
    }
    ctx.orderId = order.id;

    const rawPartnerRef = String(
      body.partnerRef || body.partnerId ||
      (body.details && (body.details.partnerRef || body.details.partnerId || body.details.referralCode)) || ""
    ).trim().slice(0, 64);
    await deps.db.collection(PENDING_COLLECTION).doc(order.id).set({
      uid: user.uid,
      email: user.email,
      emailVerified: user.emailVerified,
      orderId: order.id,
      requestId,
      paymentType,
      grandTotal,
      payNow,
      amount: payNow, // legacy field name kept for any existing reader
      currency: CURRENCY,
      quoteInput: normalizedInput,
      quoteBreakdown: quote.breakdown || null,
      customerName: details.customerName,
      phone: details.phone,
      moveType: details.moveType,
      pickup: details.pickup,
      drop: details.drop,
      date: details.date,
      partnerRef: rawPartnerRef || null,
      details: sanitizeDetails(body.details),
      status: "created",
      createdAt: deps.serverTimestamp(),
      expiresAt: new Date(nowMs + ORDER_TTL_MS),
    });
    await lockRef.set({
      uid: user.uid,
      requestId,
      payloadHash,
      status: "created",
      orderId: order.id,
      amountPaise: order.amount,
      currency: order.currency,
      paymentType,
      payNow,
      grandTotal,
      createdAt: deps.serverTimestamp(),
    });
    acquiredLock = false;

    logger.info("move_order_created", { uid: user.uid, orderId: order.id, paymentType, payNow, grandTotal });
    return {
      status: 200,
      body: {
        success: true,
        orderId: order.id,
        amount: order.amount,
        currency: order.currency,
        paymentType,
        payNow,
        grandTotal,
        serverCalculatedTotal: payNow,
      },
    };
  } catch (err) {
    if (acquiredLock && lockRef) {
      await lockRef.set({ status: "failed", leaseExpiresAtMs: 0, updatedAt: deps.serverTimestamp() }, { merge: true }).catch(() => {});
    }
    if (!(err instanceof PaymentError) && deps.recordFailure) await deps.recordFailure("createRazorpayOrder", "server_error");
    return respondError(err, logger, "move_order", ctx);
  }
}

/* ═══════════════════════════════════════════════════════════════
   verifyRazorpayPayment
   deps: { verifyIdToken, keySecret, fetchPayment(paymentId), db, serverTimestamp(),
           sendConfirmation(data) (optional, non-blocking), logger }
   ═══════════════════════════════════════════════════════════════ */
function existingResponse(b, uid, paymentId) {
  if (b.customerUid !== uid) throw new PaymentError(403, "forbidden", MSG.forbidden, "booking owned by another uid");
  if (b.paymentId !== paymentId) throw new PaymentError(409, "payment_mismatch", MSG.verifyMismatch, "order already booked with a different payment");
  return {
    status: 200,
    body: {
      success: true, duplicate: true, bookingRef: b.bookingRef, bookingId: b.orderId,
      total: b.total, paid: b.paid, balanceDue: b.balanceDue, paymentType: b.paymentType, paymentStatus: b.paymentStatus,
    },
  };
}

/**
 * Booking document for a captured catalog (service) payment. Same field names
 * the existing dashboards read; money fields follow bookingMoney().
 */
// Parcel delivery booking (flow:"parcel", created by parcel-booking.js).
function buildParcelBooking(p, { orderId, paymentId, amountPaise, via, serverTimestamp }) {
  const d = p.details || {};
  const pc = p.parcel || {};
  const br = pc.breakdown || {};
  const money = bookingMoney({ grandTotal: p.grandTotal, paid: amountPaise / 100, paymentType: "full" });
  return Object.assign({
    bookingType: "parcel",
    bookingRef: bookingRefFromOrder(orderId),
    requestId: p.requestId || null,
    customerUid: p.uid,
    customerName: d.senderName || "",
    phone: d.senderPhone || "",
    email: p.email || null,
    receiverName: d.receiverName || "",
    receiverPhone: d.receiverPhone || "",
    pickup: d.pickup || "",
    drop: d.drop || "",
    date: d.date || "",
    shiftTime: d.timeSlot || "",
    shiftTimeLabel: d.timeSlotLabel || "",
    moveType: "parcel",
    vehicleId: "two_wheeler",
    vehicleUsed: "Two-wheeler",
    distance: br.km || 0,
    remarks: d.notes || "",
    parcel: { itemDescription: d.itemDescription || "", weightKg: d.weightKg || 0, breakdown: br,
              pickupPincode: pc.pickupPincode || null, dropPincode: pc.dropPincode || null },
    paymentType: "full",
    currency: p.currency || CURRENCY,
    paymentId,
    orderId,
    source: "parcel-page",
    status: "confirmed",
    confirmedVia: via || "verify",
    createdAt: serverTimestamp(),
    paidAt: serverTimestamp(),
  }, money);
}

function buildServiceBooking(p, { orderId, paymentId, amountPaise, via, serverTimestamp }) {
  const d = p.details || {};
  const lines = Array.isArray(p.lines) ? p.lines : [];
  const isPackingCatalog = lines.length > 0 && lines.every((l) =>
    l.categoryId === "packing" || (typeof l.id === "string" && (l.id.startsWith("pack-") || l.id === "carton-box"))
  );
  const money = bookingMoney({ grandTotal: p.grandTotal, paid: amountPaise / 100, paymentType: "full" });
  return Object.assign({
    bookingType: "service",
    division: p.division || (isPackingCatalog ? "logistics" : "home_services"),
    bookingRef: bookingRefFromOrder(orderId),
    requestId: p.requestId || null,
    customerUid: p.uid,
    customerName: d.customerName || "",
    phone: d.phone || "",
    email: p.email || null,
    pickup: d.address || "",
    drop: "",
    date: d.date || "",
    shiftTime: d.timeSlot || "",
    shiftTimeLabel: d.timeSlotLabel || "",
    moveType: "service",
    remarks: d.notes || "",
    applianceType: p.applianceType || d.applianceType || "",
    applianceModel: p.applianceModel || d.applianceModel || "",
    issueSummary: p.issueSummary || d.issueSummary || "",
    items: lines,
    originalTotal: Number(p.originalTotal || p.grandTotal) || 0,
    promoCode: p.promoCode || null,
    promoDiscount: Number(p.promoDiscount) || 0,
    totalIsEstimate: false,
    needsQuote: false,
    paymentType: "full",
    currency: p.currency || CURRENCY,
    paymentId,
    orderId,
    source: "services-page",
    status: "confirmed",
    confirmedVia: via || "verify",
    createdAt: serverTimestamp(),
    paidAt: serverTimestamp(),
  }, money);
}

/**
 * Single authoritative "captured payment → booking" transition, used by
 * browser verification (Phase 1), the Razorpay webhook and reconciliation (R3).
 * Idempotent: booking id = orderId; if it already exists it is returned untouched.
 * Callers MUST have already confirmed the payment is captured and that its
 * amount/currency match the pending payment.
 * Returns {existing} | {created} | {missing} | {legacy} | {forbidden}.
 */
async function finalizeCapture(deps, { orderId, paymentId, amountPaise, expectedUid, via }) {
  const db = deps.db;
  const bookingRef = db.collection(BOOKING_COLLECTION).doc(orderId);
  const pendingRef = db.collection(PENDING_COLLECTION).doc(orderId);
  return db.runTransaction(async (tx) => {
      const bSnap = await tx.get(bookingRef);
      if (bSnap.exists) return { existing: bSnap.data() };
      const pSnap = await tx.get(pendingRef);
      if (!pSnap.exists) return { missing: true };
      const p = pSnap.data();
      if (!p.uid) return { legacy: true };
      if (expectedUid && p.uid !== expectedUid) return { forbidden: true };

      // Read promo doc (if any) BEFORE any writes (Firestore read-before-write rule)
      const promoCode = (p.promoCode || (p.quoteInput && p.quoteInput.promoCode))
        ? String(p.promoCode || (p.quoteInput && p.quoteInput.promoCode)).trim().toUpperCase()
        : "";
      const promoRef = promoCode ? db.collection("promos").doc(promoCode) : null;
      const promoSnap = promoRef ? await tx.get(promoRef) : null;

      // Catalog / Parcel / Move booking creation
      let booking;
      const nowMs = Date.now();
      const eventsToEnqueue = [];
      if (p.flow === "parcel") {
        booking = buildParcelBooking(p, { orderId, paymentId, amountPaise, via, serverTimestamp: deps.serverTimestamp });
        try {
          const producers = require("./automation-producers");
          eventsToEnqueue.push(
            producers.buildBookingConfirmedEvent(orderId, booking, { paymentId, orderId, amount: amountPaise / 100 }, nowMs),
            producers.buildPaymentReceivedEvent(paymentId, {
              orderId,
              bookingRef: booking.bookingRef || orderId,
              customerName: booking.customerName,
              customerEmail: booking.email || "",
              amount: amountPaise / 100,
              method: "razorpay_parcel",
              division: "parcel"
            }, nowMs)
          );
        } catch (err) {
          (deps.logger || console).warn("move_payment_parcel_event_build_failed", { orderId, error: err && err.message });
        }
      } else if (p.flow === "service") {
        booking = buildServiceBooking(p, { orderId, paymentId, amountPaise, via, serverTimestamp: deps.serverTimestamp });
        try {
          const producers = require("./automation-producers");
          eventsToEnqueue.push(
            producers.buildBookingConfirmedEvent(orderId, booking, { paymentId, orderId, amount: amountPaise / 100 }, nowMs, { source: "move-payment.finalizeCapture" }),
            producers.buildPaymentReceivedEvent(paymentId, {
              orderId,
              bookingRef: booking.bookingRef || orderId,
              customerName: booking.customerName,
              customerEmail: booking.email || "",
              amount: amountPaise / 100,
              method: "razorpay_catalog",
              division: booking.division || "home_services"
            }, nowMs),
            producers.buildHomeServiceRequestedEvent(orderId, {
              service: "home_services",
              serviceLabel: "Appliance Service Paid",
              name: booking.customerName,
              phone: booking.phone,
              area: booking.pickup,
              date: booking.date
            }, nowMs, { source: "move-payment.finalizeCapture" })
          );
        } catch (err) {
          (deps.logger || console).warn("move_payment_service_event_build_failed", { orderId, error: err && err.message });
        }
      } else {
        const money = bookingMoney({ grandTotal: p.grandTotal, paid: amountPaise / 100, paymentType: p.paymentType });
        const qi = p.quoteInput || {};
        const qb = p.quoteBreakdown || {};
        // Descriptive details first, so every authoritative field below wins.
        booking = Object.assign({}, sanitizeDetails(p.details), {
          bookingRef: bookingRefFromOrder(orderId),
          customerUid: p.uid,
          email: p.email || null,
          customerName: p.customerName || "",
          phone: p.phone || "",
          pickup: p.pickup || "",
          drop: p.drop || "",
          date: p.date || "",
          moveType: p.moveType || "",
          paymentType: p.paymentType,
          currency: p.currency || CURRENCY,
          paymentId,
          orderId,
          requestId: p.requestId || null,
          source: "payment",
          confirmedVia: via || "verify",
          status: "confirmed",
          vehicleId: qi.vehicleId || "",
          vehicleUsed: qb.vehicleUsed || "",
          furniture: qi.furniture || {},
          cartonQty: qi.cartonQty || 0,
          pickupFloor: qi.pickupFloor || 0,
          dropFloor: qi.dropFloor || 0,
          liftAvailable: !!qi.liftAvailable,
          packingService: !!qi.packingService,
          distance: qi.km || 0,
          promoCode: qi.promoCode || null,          // server-validated code (promo or referral)
          promoDiscount: Number(qi.promoDiscount) || 0,
          quoteBreakdown: p.quoteBreakdown || null,
          createdAt: deps.serverTimestamp(),
          paidAt: deps.serverTimestamp(),
        }, money);
        try {
          const producers = require("./automation-producers");
          eventsToEnqueue.push(
            producers.buildBookingConfirmedEvent(orderId, booking, { paymentId, orderId, amount: amountPaise / 100 }, nowMs),
            producers.buildPaymentReceivedEvent(paymentId, {
              orderId,
              bookingRef: booking.bookingRef || orderId,
              customerName: booking.customerName,
              customerEmail: booking.email || "",
              amount: amountPaise / 100,
              method: "razorpay",
              division: "logistics"
            }, nowMs)
          );
        } catch (err) {
          (deps.logger || console).warn("move_payment_event_build_failed", { orderId, error: err && err.message });
        }
      }

      // Partner attribution (read-before-write; skip self-referral).
      const rawPartnerRef = p.partnerRef || (p.details && (p.details.partnerRef || p.details.partnerId || p.details.referralCode)) || "";
      if (rawPartnerRef && p.flow !== "parcel") {
        try {
          const partnerMgmt = require("./partner-management");
          const pAttr = await partnerMgmt.readPartnerAttributionTx(tx, db, { referralCode: rawPartnerRef, partnerId: rawPartnerRef });
          if (pAttr && pAttr.partnerUid !== p.uid) {
            const cCalc = partnerMgmt.calculateCommissionFromRule(pAttr.commissionConfig, {
              division: booking.division || "logistics",
              serviceType: booking.moveType || (p.flow === "service" ? "service" : "house_shifting"),
              finalAgreedAmount: Number(booking.total) || 0,
            });
            Object.assign(booking, {
              partnerDocId: pAttr.partnerDocId, partnerUid: pAttr.partnerUid, partnerId: pAttr.partnerId,
              partnerName: pAttr.partnerName, referralCode: pAttr.referralCode, attributionSource: "partner_booking",
              commissionRuleSnapshot: cCalc, commissionAmount: cCalc.commissionAmount, commissionStatus: "pending",
            });
          }
        } catch (attrErr) {
          (deps.logger || console).warn("move_payment_partner_attr_failed", { orderId, error: attrErr && attrErr.message });
        }
      }

      // Enqueue ALL outbox events BEFORE any tx.create / tx.set / tx.update (Firestore rule)
      if (eventsToEnqueue.length) {
        try {
          const outbox = require("./automation-outbox");
          await outbox.enqueueOutboxBatchTx(tx, db, eventsToEnqueue);
        } catch (err) {
          (deps.logger || console).warn("move_payment_outbox_failed", { orderId, error: err && err.message });
        }
      }

      if (typeof tx.create === "function") tx.create(bookingRef, booking); else tx.set(bookingRef, booking);
      tx.update(pendingRef, { status: "consumed", bookingId: orderId, paymentId, consumedAt: deps.serverTimestamp() });
      if (promoSnap && promoSnap.exists && typeof tx.update === "function") {
        const pd = promoSnap.data() || {};
        tx.update(promoRef, { used: (Number(pd.used) || 0) + 1 });
      }

      return { created: booking };
      });
}

async function handleVerifyPayment(req, deps) {
  const logger = deps.logger || console;
  let ctx = {};
  try {
    const user = await authenticate(req, deps.verifyIdToken);
    ctx = { uid: user.uid };
    const body = req.body || {};
    const orderId = body.razorpay_order_id;
    const paymentId = body.razorpay_payment_id;
    const signature = body.razorpay_signature;
    if (typeof orderId !== "string" || !RE.orderId.test(orderId) ||
        typeof paymentId !== "string" || !RE.paymentId.test(paymentId) ||
        typeof signature !== "string" || !RE.signature.test(signature)) {
      throw new PaymentError(400, "invalid_input", MSG.verifyMismatch, "malformed payment identifiers");
    }
    ctx.orderId = orderId; ctx.payment = maskId(paymentId);

    if (!signatureMatches(orderId, paymentId, signature, deps.keySecret)) {
      throw new PaymentError(400, "invalid_signature", MSG.verifyMismatch, "signature mismatch");
    }

    const db = deps.db;
    const bookingRef = db.collection(BOOKING_COLLECTION).doc(orderId);
    const pendingRef = db.collection(PENDING_COLLECTION).doc(orderId);

    // Fast path: already booked (retry / double submit).
    const existing = await bookingRef.get();
    if (existing.exists) return existingResponse(existing.data(), user.uid, paymentId);

    const pendingSnap = await pendingRef.get();
    if (!pendingSnap.exists) throw new PaymentError(409, "order_not_found", MSG.verifyMismatch, "no pending payment for order");
    const pending = pendingSnap.data();
    if (!pending.uid) throw new PaymentError(409, "legacy_order", MSG.verifyMismatch, "pending payment has no uid (pre-Phase-1 order)");
    if (pending.uid !== user.uid) throw new PaymentError(403, "forbidden", MSG.forbidden, "uid mismatch");
    if (pending.orderId && pending.orderId !== orderId) throw new PaymentError(400, "order_mismatch", MSG.verifyMismatch, "pending orderId mismatch");

    // N-05: confirm with Razorpay that this exact payment was captured.
    let payment;
    try { payment = await deps.fetchPayment(paymentId); } catch (e) {
      throw new PaymentError(503, "verification_unavailable", MSG.verifyUnavailable, "payment fetch failed");
    }
    if (!payment || payment.id !== paymentId) throw new PaymentError(400, "payment_mismatch", MSG.verifyMismatch, "payment id mismatch");
    if (payment.order_id !== orderId) throw new PaymentError(400, "order_mismatch", MSG.verifyMismatch, "payment belongs to another order");
    if (payment.currency !== (pending.currency || CURRENCY)) throw new PaymentError(400, "currency_mismatch", MSG.verifyMismatch, "currency mismatch");
    if (Number(payment.amount) !== Number(pending.payNow) * 100) throw new PaymentError(400, "amount_mismatch", MSG.verifyMismatch, "amount mismatch");
    if (payment.status === "authorized") throw new PaymentError(202, "payment_not_captured", MSG.verifyPending, "payment authorized, not captured");
    if (payment.status !== "captured") throw new PaymentError(400, "payment_not_successful", MSG.notSuccessful, "payment status " + String(payment.status).slice(0, 20));
    if (Number(payment.amount_refunded) > 0 || payment.refund_status === "full" || payment.refund_status === "partial") {
      throw new PaymentError(409, "payment_refunded", "This payment has already been refunded. Please contact support.", "refunded payment presented at verify");
    }

    // R2-01: one transaction decides the outcome; booking id = order id.
    // Shared with the R3 webhook/reconciliation path (finalizeCapture).
    const outcome = await finalizeCapture(deps, {
      orderId, paymentId, amountPaise: Number(payment.amount), expectedUid: user.uid, via: "verify",
    });

    if (outcome.existing) return existingResponse(outcome.existing, user.uid, paymentId);
    if (outcome.forbidden) throw new PaymentError(403, "forbidden", MSG.forbidden, "uid mismatch in txn");
    if (outcome.legacy) throw new PaymentError(409, "legacy_order", MSG.verifyMismatch, "pending payment has no uid (txn)");
    if (outcome.missing) throw new PaymentError(409, "order_not_found", MSG.verifyMismatch, "pending vanished without booking");

    const b = outcome.created;
    logger.info("move_payment_verified", { uid: user.uid, orderId, payment: maskId(paymentId), paymentType: b.paymentType, paid: b.paid, balanceDue: b.balanceDue });

    if (deps.sendConfirmation && b.email) {
      try {
        await deps.sendConfirmation({
          bookingRef: b.bookingRef, customerName: b.customerName || "Customer", customerEmail: b.email,
          pickup: b.pickup, drop: b.drop, date: b.date, total: b.total, paymentStatus: b.paymentStatus,
        });
      } catch (e) {
        logger.warn("move_payment_email_failed", { orderId });
      }
    }

    return {
      status: 200,
      body: {
        success: true, bookingRef: b.bookingRef, bookingId: orderId,
        total: b.total, paid: b.paid, balanceDue: b.balanceDue, paymentType: b.paymentType, paymentStatus: b.paymentStatus,
      },
    };
  } catch (err) {
    if (deps.recordFailure && (!(err instanceof PaymentError) || err.code === "verification_unavailable")) {
      await deps.recordFailure("verifyRazorpayPayment", err instanceof PaymentError ? err.code : "server_error");
    }
    return respondError(err, logger, "move_verify", ctx);
  }
}

module.exports = {
  handleCreateOrder,
  handleVerifyPayment,
  finalizeCapture,
  buildServiceBooking,
  buildParcelBooking,
  authenticate,
  PaymentError,
  MSG,
  CURRENCY,
  MAX_ONLINE_AMOUNT,
  bookingMoney,
  PENDING_COLLECTION,
  BOOKING_COLLECTION,
  maskId,
  // exported for tests
  _internal: { sanitizeDetails, signatureMatches, expectedSignature, computeAmounts, bookingMoney, bookingRefFromOrder, maskId, PaymentError, MSG },
};
