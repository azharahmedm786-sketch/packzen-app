/**
 * PackZen — catalog (service) online payments on the shared payment core
 * ----------------------------------------------------------------------
 * Order creation for catalog carts. Verification, capture check, idempotent
 * booking creation (booking id = Razorpay order id), webhook and hourly
 * reconciliation are the SAME code as moving payments (move-payment.js →
 * finalizeCapture, payment-webhook.js), driven by `flow: "service"` on the
 * pending payment document in `pendingPayments`.
 *
 * deps: { verifyIdToken, db, loadCatalog(items), priceCart, validateDetails,
 *         validRequestId, createOrder, serverTimestamp(), now(), logger,
 *         rateLimit?(uid, req), recordFailure?(source, code) }
 */
"use strict";

const crypto = require("crypto");
const mp = require("./move-payment");

const ORDER_TTL_MS = 24 * 60 * 60 * 1000;
const LOCK_LEASE_MS = 60 * 1000;
const NOT_ONLINE = "These items need a quote or final price first, so they can't be paid online. Choose “Pay on service” instead.";

function computeServiceLockHash(uid, amount, details, items) {
  const normItems = (Array.isArray(items) ? items : [])
    .map((it) => `${it && it.type}:${it && it.id}:${Number(it && it.qty) || 0}`)
    .sort();
  return crypto.createHash("sha256").update(JSON.stringify({
    flow: "service",
    uid,
    amount,
    date: details && details.date || "",
    timeSlot: details && details.timeSlot || "",
    address: details && details.address || "",
    items: normItems,
  })).digest("hex");
}

function deriveServiceDivision(lines) {
  const isPackingCatalog = Array.isArray(lines) && lines.length > 0 && lines.every((l) =>
    l.categoryId === "packing" || (typeof l.id === "string" && (l.id.startsWith("pack-") || l.id === "carton-box"))
  );
  return isPackingCatalog ? "logistics" : "home_services";
}

async function handleCreateServiceOrder(req, deps) {
  const logger = deps.logger || console;
  let ctx = {};
  let lockRef = null;
  let acquiredLock = false;
  try {
    const user = await mp.authenticate(req, deps.verifyIdToken);
    ctx = { uid: user.uid };
    if (deps.db && typeof deps.db.collection === "function") {
      try {
        const uSnap = await deps.db.collection("users").doc(user.uid).get();
        const uData = uSnap && uSnap.exists ? (uSnap.data() || {}) : {};
        if (uData.disabled === true || uData.role === "staff_disabled" || ["suspended", "revoked", "disabled"].includes(String(uData.accountStatus || "").toLowerCase())) {
          return { status: 403, body: { success: false, code: "permission-denied", error: "Your account is suspended. Please contact support." } };
        }
      } catch (_) {}
    }
    if (deps.rateLimit) {
      const rl = await deps.rateLimit(user.uid, req);
      if (!rl.ok) return { status: 429, body: { success: false, code: "rate_limited", error: mp.MSG.rateLimited } };
    }
    const body = req.body || {};
    if (!deps.validRequestId(body.requestId)) return { status: 400, body: { success: false, code: "invalid_input", error: "Missing request id." } };

    const [catalog, taxCfg] = await Promise.all([
      deps.loadCatalog(body.items),
      typeof deps.loadTaxConfig === "function" ? deps.loadTaxConfig().catch(() => null) : Promise.resolve(null),
    ]);
    const cart = deps.priceCart(catalog, body.items, taxCfg);
    const det = deps.validateDetails(body.details);
    if (!cart.ok) return { status: 400, body: { success: false, code: "invalid_cart", error: cart.errors.join(" ") } };
    if (!det.ok) return { status: 400, body: { success: false, code: "invalid_details", error: det.errors.join(" ") } };
    if (!cart.onlineEligible) return { status: 400, body: { success: false, code: "not_online_eligible", error: NOT_ONLINE } };

    const amount = Math.round(Number(cart.payableNow)); // ₹, server-computed only
    if (!Number.isFinite(amount) || amount <= 0 || amount > mp.MAX_ONLINE_AMOUNT) {
      return { status: 400, body: { success: false, code: "invalid_amount", error: "This cart can't be paid online. Please contact us." } };
    }

    const nowMs = deps.now();
    const payloadHash = computeServiceLockHash(user.uid, amount, det.value, body.items);
    // Atomic idempotency reservation: prevent concurrent double-clicks from creating two orders,
    // and reject reusing the same requestId for a materially different cart/amount.
    lockRef = deps.db.collection("paymentOrderLocks").doc(`${user.uid}_${body.requestId}`);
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
          requestId: body.requestId,
          payloadHash,
          status: "creating",
          leaseExpiresAtMs: nowMs + LOCK_LEASE_MS,
          createdAt: deps.serverTimestamp(),
        });
        return { state: "acquired" };
      });
      if (lockOutcome.state === "conflict") {
        return { status: 409, body: { success: false, code: "idempotency_conflict", error: "This payment request was already used for a different cart. Please try again." } };
      }
      if (lockOutcome.state === "in_progress") {
        return { status: 409, body: { success: false, code: "order_in_progress", error: "Payment order creation is already in progress. Please wait a moment." } };
      }
      if (lockOutcome.state === "existing") {
        const existing = lockOutcome.ld;
        return { status: 200, body: { success: true, orderId: existing.orderId, amount: existing.amountPaise, currency: mp.CURRENCY, serverCalculatedTotal: existing.amount, duplicate: true } };
      }
      acquiredLock = true;
    } else {
      const lockSnap = await lockRef.get();
      if (lockSnap.exists && (lockSnap.data() || {}).orderId) {
        const existing = lockSnap.data();
        if (existing.payloadHash && existing.payloadHash !== payloadHash) {
          return { status: 409, body: { success: false, code: "idempotency_conflict", error: "This payment request was already used for a different cart. Please try again." } };
        }
        return { status: 200, body: { success: true, orderId: existing.orderId, amount: existing.amountPaise, currency: mp.CURRENCY, serverCalculatedTotal: existing.amount, duplicate: true } };
      }
    }

    const order = await deps.createOrder({ amount: amount * 100, currency: mp.CURRENCY, receipt: "svc_" + nowMs,
                                           notes: { uid: user.uid, requestId: body.requestId, flow: "service" } });
    if (!order || !order.id || Number(order.amount) !== amount * 100 || order.currency !== mp.CURRENCY) throw new Error("order creation returned unexpected data");
    ctx.orderId = order.id;

    const details = Object.assign({}, det.value);
    delete details.email; // the browser-typed email is never used for a paid booking
    const lines = cart.lines.map((l) => ({
      type: l.type, id: l.id, name: l.name, categoryId: l.categoryId, qty: l.qty,
      pricingUnit: l.pricingUnit, unitPrice: l.unitPrice, lineTotal: l.lineTotal, kind: l.kind,
    }));
    const rawPartnerRef = String(
      body.partnerRef || body.partnerId ||
      (body.details && (body.details.partnerRef || body.details.partnerId || body.details.referralCode)) || ""
    ).trim().slice(0, 64);
    await deps.db.collection(mp.PENDING_COLLECTION).doc(order.id).set({
      flow: "service",
      division: deriveServiceDivision(lines),
      uid: user.uid,
      email: user.email,
      emailVerified: user.emailVerified,
      orderId: order.id,
      requestId: body.requestId,
      paymentType: "full",
      grandTotal: amount,
      payNow: amount,
      amount,
      currency: mp.CURRENCY,
      applianceType: details.applianceType || "",
      applianceModel: details.applianceModel || "",
      issueSummary: details.issueSummary || "",
      partnerRef: rawPartnerRef || null,
      details,
      lines,
      estimatedTotal: cart.estimatedTotal,
      status: "created",
      createdAt: deps.serverTimestamp(),
      expiresAt: new Date(nowMs + ORDER_TTL_MS),
    });
    await lockRef.set({
      orderId: order.id,
      uid: user.uid,
      requestId: body.requestId,
      payloadHash,
      status: "created",
      amount,
      amountPaise: order.amount,
      createdAt: deps.serverTimestamp(),
    });
    acquiredLock = false;
    logger.info("service_order_created", { uid: user.uid, orderId: order.id, amount });
    return { status: 200, body: { success: true, orderId: order.id, amount: order.amount, currency: order.currency, serverCalculatedTotal: amount } };
  } catch (err) {
    if (acquiredLock && lockRef) {
      await lockRef.set({ status: "failed", leaseExpiresAtMs: 0, updatedAt: deps.serverTimestamp() }, { merge: true }).catch(() => {});
    }
    if (err instanceof mp.PaymentError) {
      logger.warn("service_order_rejected", Object.assign({ code: err.code }, ctx));
      return { status: err.status, body: { success: false, code: err.code, error: err.publicMessage } };
    }
    logger.error("service_order_error", Object.assign({ message: String(err && err.message).slice(0, 120) }, ctx));
    if (deps.recordFailure) await deps.recordFailure("createServiceRazorpayOrder", "server_error");
    return { status: 500, body: { success: false, code: "server_error", error: "Could not start payment. Please try again." } };
  }
}

module.exports = { handleCreateServiceOrder };
