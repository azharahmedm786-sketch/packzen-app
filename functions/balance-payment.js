/**
 * PackZen — online balance payment (Level 2)
 * -------------------------------------------
 * The customer pays the remaining balance of their own booking from My Bookings.
 *  createBalanceOrder  → server reads booking.balanceDue (never a client amount),
 *                        creates a Razorpay order for exactly that, records
 *                        balanceOrders/{orderId} (server-only collection).
 *  verifyBalancePayment→ checkout signature + Razorpay fetch (captured, same order,
 *                        exact amount, INR) → applyBalancePayment.
 *  applyBalancePayment → one transaction, idempotent per payment id; also called
 *                        by the Razorpay webhook (payment.captured / order.paid),
 *                        so a closed browser still settles the balance.
 * Overpayment (two orders paid) is recorded and flagged for an admin refund;
 * balanceDue never goes below 0.
 */
"use strict";

const ORDER_RE = /^order_[A-Za-z0-9]{6,40}$/;
const PAY_RE = /^pay_[A-Za-z0-9]{6,40}$/;
const SIG_RE = /^[a-f0-9]{64}$/i;
const ACTIVE = ["confirmed", "assigned", "packing", "transit"];
const COLL = "balanceOrders";

class BalancePayError extends Error {
  constructor(code, message) { super(message); this.code = code; this.publicMessage = message; }
}

const crypto = require("crypto");
const LOCK_LEASE_MS = 60 * 1000;
const { resolveCallerIdentity } = require("./auth-rbac");

function computeBalanceLockHash(uid, bookingId, due) {
  return crypto.createHash("sha256").update(JSON.stringify({ flow: "balance", uid, bookingId, due })).digest("hex");
}

async function handleCreateBalanceOrder(data, context, deps) {
  const uid = context && context.auth && context.auth.uid;
  if (!uid) throw new BalancePayError("unauthenticated", "Please sign in to pay.");
  const identity = await resolveCallerIdentity(deps.db, context);
  if (identity.suspended) throw new BalancePayError("permission-denied", "Your account is suspended. Contact support.");
  if (typeof deps.rateLimit === "function") {
    const rl = await deps.rateLimit(uid, context, "createBalanceOrder");
    if (rl && rl.ok === false) throw new BalancePayError("resource-exhausted", "Too many payment attempts. Please wait a few minutes.");
  }
  const bookingId = data && data.bookingId;
  if (typeof bookingId !== "string" || !/^[A-Za-z0-9_-]{6,128}$/.test(bookingId)) throw new BalancePayError("invalid-argument", "Invalid booking.");
  const reqId = (data && typeof data.requestId === "string" && /^[A-Za-z0-9_-]{8,64}$/.test(data.requestId)) ? data.requestId : null;
  const snap = await deps.db.collection("bookings").doc(bookingId).get();
  if (!snap.exists) throw new BalancePayError("not-found", "Booking not found.");
  const b = snap.data() || {};
  if (b.customerUid !== uid) throw new BalancePayError("permission-denied", "This isn't your booking.");
  if (!ACTIVE.includes(b.status)) throw new BalancePayError("failed-precondition", "This booking can't take a payment now.");
  if (b.paymentStatus === "refunded") throw new BalancePayError("failed-precondition", "This booking has already been refunded.");
  const due = Number(b.balanceDue);
  if (!Number.isInteger(due) || due <= 0) throw new BalancePayError("failed-precondition", "Nothing is due on this booking.");
  if (due > 500000) throw new BalancePayError("failed-precondition", "Please contact us to pay this balance.");

  const nowMs = deps.now();
  const lockRef = reqId ? deps.db.collection("balanceOrderLocks").doc(`${uid}_${bookingId}_${reqId}`) : null;
  const payloadHash = reqId ? computeBalanceLockHash(uid, bookingId, due) : null;
  let acquiredLock = false;
  if (lockRef) {
    if (typeof deps.db.runTransaction === "function") {
      const lockOutcome = await deps.db.runTransaction(async (tx) => {
        const ls = await tx.get(lockRef);
        if (ls.exists) {
          const ld = ls.data() || {};
          if (ld.payloadHash && ld.payloadHash !== payloadHash) return { state: "conflict" };
          if (ld.orderId) return { state: "existing", ld };
          if (ld.status === "creating" && Number(ld.leaseExpiresAtMs || 0) > nowMs) return { state: "in_progress" };
        }
        tx.set(lockRef, { uid, bookingId, requestId: reqId, payloadHash, status: "creating", leaseExpiresAtMs: nowMs + LOCK_LEASE_MS, createdAt: nowMs });
        return { state: "acquired" };
      });
      if (lockOutcome.state === "conflict") throw new BalancePayError("failed-precondition", "This payment request was already used for a different amount. Please refresh and try again.");
      if (lockOutcome.state === "in_progress") throw new BalancePayError("aborted", "Payment order creation is already in progress. Please wait a moment.");
      if (lockOutcome.state === "existing") {
        const ld = lockOutcome.ld;
        return { orderId: ld.orderId, amount: ld.amountPaise, currency: "INR", keyId: deps.keyId, bookingRef: ld.bookingRef || null, duplicate: true };
      }
      acquiredLock = true;
    } else {
      const lockSnap = await lockRef.get();
      if (lockSnap.exists && (lockSnap.data() || {}).orderId) {
        const ld = lockSnap.data();
        if (ld.payloadHash && ld.payloadHash !== payloadHash) throw new BalancePayError("failed-precondition", "This payment request was already used for a different amount. Please refresh and try again.");
        return { orderId: ld.orderId, amount: ld.amountPaise, currency: "INR", keyId: deps.keyId, bookingRef: ld.bookingRef || null, duplicate: true };
      }
    }
  }

  let order;
  try {
    order = await deps.createOrder({
      amount: due * 100, currency: "INR",
      receipt: ("bal_" + bookingId).slice(0, 40),
      notes: { flow: "balance", bookingId },
    });
    if (!order || !ORDER_RE.test(order.id) || Number(order.amount) !== due * 100) throw new BalancePayError("internal", "Couldn't start the payment. Please try again.");
    await deps.db.collection(COLL).doc(order.id).set({ bookingId, uid, amount: due, requestId: reqId, status: "created", createdAt: nowMs });
    if (lockRef) {
      await lockRef.set({
        uid, bookingId, requestId: reqId, payloadHash, status: "created",
        orderId: order.id, amountPaise: due * 100, bookingRef: b.bookingRef || null, createdAt: nowMs
      });
    }
    acquiredLock = false;
  } catch (err) {
    if (acquiredLock && lockRef) {
      await lockRef.set({ status: "failed", leaseExpiresAtMs: 0, updatedAt: nowMs }, { merge: true }).catch(() => {});
    }
    throw err;
  }
  (deps.logger || console).info("balance_order_created", { bookingId, amount: due });
  return { orderId: order.id, amount: due * 100, currency: "INR", keyId: deps.keyId, bookingRef: b.bookingRef || null };
}

/** Settle a captured balance payment. Idempotent; safe from verify AND webhook. */
async function applyBalancePayment(deps, orderId, pay) {
  const db = deps.db;
  const oRef = db.collection(COLL).doc(orderId);
  return db.runTransaction(async (tx) => {
    const o = await tx.get(oRef);
    if (!o.exists) return { result: "unmatched" };
    const od = o.data() || {};
    if (Number(pay.amount) !== od.amount * 100 || pay.currency !== "INR" || pay.order_id !== orderId) return { result: "amount_mismatch" };
    if (od.status === "paid") return { result: od.paymentId === pay.id ? "already" : "conflict" };
    const bRef = db.collection("bookings").doc(od.bookingId);
    const cRef = bRef.collection("collections").doc("rzp_" + pay.id);
    const b = await tx.get(bRef);
    const c = await tx.get(cRef);
    if (!b.exists) return { result: "no_booking" };
    if (c.exists) return { result: "already" };
    const bd = b.data() || {};
    if (bd.paymentStatus === "refunded" || bd.status === "cancelled") {
      tx.update(oRef, { status: "needs_review", paymentId: pay.id, paidAt: deps.now(), reviewReason: "refunded_or_cancelled_booking" });
      tx.update(bRef, { needsRefundReview: true, reviewReason: "balance_payment_on_refunded_or_cancelled" });
      return { result: "refunded_or_cancelled" };
    }
    const due = Math.max(0, Number(bd.balanceDue) || 0);
    const applied = Math.min(due, od.amount);
    const over = od.amount - applied;
    const paid = (Number(bd.paid) || 0) + od.amount;
    const balanceDue = due - applied;
    const onlineIds = Array.isArray(bd.onlinePaymentIds) ? bd.onlinePaymentIds.slice() : (bd.paymentId ? [bd.paymentId] : []);
    if (!onlineIds.includes(pay.id)) onlineIds.push(pay.id);

    // PackZen 3.0: Enqueue payment.received BEFORE any tx.set / tx.update (Firestore read-before-write rule)
    try {
      const producers = require("./automation-producers");
      await producers.emitPaymentReceivedTx(tx, db, pay.id, {
        orderId,
        bookingRef: bd.bookingRef || od.bookingId,
        customerName: bd.customerName || "Customer",
        customerEmail: bd.email || "",
        amount: od.amount,
        method: "razorpay_balance",
        division: bd.division || "logistics"
      }, deps.now());
    } catch (err) {
      (deps.logger || console).warn("balance_payment_outbox_emit_failed", { orderId, paymentId: pay.id, error: err && err.message });
    }

    tx.update(oRef, { status: "paid", paymentId: pay.id, paidAt: deps.now() });
    tx.set(cRef, { amount: od.amount, method: "online", paymentId: pay.id, orderId, by: od.uid, byRole: "customer", at: deps.now(), balanceBefore: due, balanceAfter: balanceDue, overpaid: over });
    const upd = { paid, balanceDue, paymentStatus: balanceDue === 0 ? "paid" : "partially_paid", lastCollectionAt: deps.now(), onlinePaymentIds: onlineIds, balancePaymentId: pay.id };
    if (over > 0) { upd.overpaidAmount = (Number(bd.overpaidAmount) || 0) + over; upd.needsRefundReview = true; }
    tx.update(bRef, upd);

    return { result: "processed", balanceDue, overpaid: over, bookingId: od.bookingId };
  });
}

async function handleVerifyBalancePayment(data, context, deps) {
  const uid = context && context.auth && context.auth.uid;
  if (!uid) throw new BalancePayError("unauthenticated", "Please sign in.");
  const identity = await resolveCallerIdentity(deps.db, context);
  if (identity.suspended) throw new BalancePayError("permission-denied", "Your account is suspended. Contact support.");
  if (typeof deps.rateLimit === "function") {
    const rl = await deps.rateLimit(uid, context, "verifyBalancePayment");
    if (rl && rl.ok === false) throw new BalancePayError("resource-exhausted", "Too many verification attempts. Please wait a moment.");
  }
  const { orderId, paymentId, signature } = data || {};
  if (!ORDER_RE.test(String(orderId)) || !PAY_RE.test(String(paymentId)) || !SIG_RE.test(String(signature))) throw new BalancePayError("invalid-argument", "Invalid payment details.");
  if (!deps.signatureMatches(orderId, paymentId, signature, deps.keySecret)) throw new BalancePayError("permission-denied", "Payment could not be verified.");
  const o = await deps.db.collection(COLL).doc(orderId).get();
  if (!o.exists || (o.data() || {}).uid !== uid) throw new BalancePayError("not-found", "Payment not found.");
  let pay;
  try { pay = await deps.fetchPayment(paymentId); } catch (e) { throw new BalancePayError("unavailable", "Couldn't confirm the payment yet. It will update automatically."); }
  if (!pay || pay.order_id !== orderId) throw new BalancePayError("permission-denied", "Payment could not be verified.");
  if (pay.status !== "captured") throw new BalancePayError("failed-precondition", "Payment isn't complete yet. It will update automatically once confirmed.");
  const r = await applyBalancePayment(deps, orderId, pay);
  (deps.logger || console).info("balance_payment_verified", { orderId: "…" + orderId.slice(-4), result: r.result });
  if (r.result === "processed" || r.result === "already") return { ok: true, balanceDue: r.balanceDue, already: r.result === "already" };
  throw new BalancePayError("failed-precondition", "Payment could not be applied. Our team will check it.");
}

module.exports = { handleCreateBalanceOrder, handleVerifyBalancePayment, applyBalancePayment, BalancePayError, COLL };
