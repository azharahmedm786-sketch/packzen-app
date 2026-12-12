/**
 * PackZen 3.0 — Payment Concurrency, Strict Firestore Read-Before-Write & Security Tests
 * Run: node functions/test/concurrency-security.test.js
 */
"use strict";

const assert = require("assert");
const crypto = require("crypto");

const outbox = require("../automation-outbox");
const worker = require("../automation-worker");
const digital = require("../digital-projects");
const mp = require("../move-payment");
const bp = require("../balance-payment");
const bal = require("../balance");
const wh = require("../payment-webhook");
const rf = require("../payment-refund");
const otp = require("../completion-otp");
const assign = require("../assignment");
const sales = require("../sales");
const PackZenPricing = require("../pricing-engine-v2");

let pass = 0;
function ok(label) {
  pass++;
  console.log("  PASS  " + label);
}

const clone = (o) => (o === undefined ? undefined : JSON.parse(JSON.stringify(o)));
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

/**
 * Strict mock Firestore that ENFORCES Firestore's transaction invariant:
 * any tx.get() executed after tx.set/tx.update/tx.create/tx.delete THROWS!
 */
function makeStrictDb() {
  const store = {};
  let seq = 0;
  const col = (p) => (store[p] = store[p] || {});
  const snap = (p, id) => ({
    exists: has(col(p), id),
    id,
    data: () => clone(col(p)[id]),
    ref: ref(p, id)
  });
  function ref(p, id) {
    return {
      _p: p,
      id,
      path: `${p}/${id}`,
      get: async () => snap(p, id),
      set: async (d) => { col(p)[id] = clone(d); },
      update: async (d) => {
        if (!has(col(p), id)) throw new Error("NOT_FOUND: " + p + "/" + id);
        Object.assign(col(p)[id], clone(d));
      },
      delete: async () => { delete col(p)[id]; },
      collection: (sub) => coll(`${p}/${id}/${sub}`)
    };
  }
  function coll(p, filters = [], lim = null) {
    return {
      doc: (id) => ref(p, id || "auto_" + (++seq)),
      add: async (d) => { const id = "auto_" + (++seq); col(p)[id] = clone(d); return { id, path: `${p}/${id}` }; },
      where: (f, op, v) => coll(p, filters.concat([[f, op, v]]), lim),
      limit: (k) => coll(p, filters, k),
      get: async () => {
        let ids = Object.keys(col(p)).filter((id) =>
          filters.every(([f, op, v]) => (op === "==" ? col(p)[id][f] === v : op === "in" ? v.includes(col(p)[id][f]) : false))
        );
        if (lim) ids = ids.slice(0, lim);
        return { docs: ids.map((id) => snap(p, id)), size: ids.length, empty: ids.length === 0 };
      }
    };
  }
  let chain = Promise.resolve();
  return {
    store,
    col,
    collection: (n) => coll(n),
    getAll: async (...refs) => refs.map((r) => snap(r._p, r.id)),
    runTransaction(fn) {
      const run = chain.then(async () => {
        let writeSeen = false;
        const writes = [];
        const tx = {
          get: async (r) => {
            if (writeSeen) {
              throw new Error("FIRESTORE_TX_READ_AFTER_WRITE: attempted tx.get on " + r.path + " after a write");
            }
            return snap(r._p, r.id);
          },
          set: (r, d) => {
            writeSeen = true;
            writes.push(() => { col(r._p)[r.id] = clone(d); });
          },
          update: (r, d) => {
            writeSeen = true;
            writes.push(() => {
              if (!has(col(r._p), r.id)) throw new Error("NOT_FOUND: " + r.path);
              Object.assign(col(r._p)[r.id], clone(d));
            });
          },
          create: (r, d) => {
            writeSeen = true;
            writes.push(() => {
              if (has(col(r._p), r.id)) throw new Error("ALREADY_EXISTS: " + r.path);
              col(r._p)[r.id] = clone(d);
            });
          },
          delete: (r) => {
            writeSeen = true;
            writes.push(() => { delete col(r._p)[r.id]; });
          }
        };
        const out = await fn(tx);
        writes.forEach((w) => w());
        return out;
      });
      chain = run.catch(() => {});
      return run;
    }
  };
}

const quiet = { info() {}, warn() {}, error() {} };

(async () => {
  console.log("\n--- PACKZEN 3.0 CONCURRENCY, READ-BEFORE-WRITE & SECURITY TESTS ---\n");

  // 1. Strict Read-Before-Write across Digital Projects (create, milestone, balance)
  {
    const db = makeStrictDb();
    const ownerCtx = { auth: { uid: "adm1", token: { email: "azharahmedm786@gmail.com", email_verified: true } } };
    const created = await digital.createDigitalProject(db, {
      businessName: "Strict Test Biz",
      contactPerson: "Asha",
      phone: "9845095453",
      package: "Starter Website (₹4,999)",
      amount: 4999,
      advancePaid: 2000,
      requestId: "req_dig_strict_01"
    }, ownerCtx, { nowMs: 1760000000000 });
    assert.strictEqual(created.success, true);

    // Duplicate retry with NO explicit projectId uses idempotency lock cleanly
    const retry = await digital.createDigitalProject(db, {
      businessName: "Strict Test Biz",
      contactPerson: "Asha",
      phone: "9845095453",
      package: "Starter Website (₹4,999)",
      amount: 4999,
      advancePaid: 2000,
      requestId: "req_dig_strict_01"
    }, ownerCtx, { nowMs: 1760000001000 });
    assert.strictEqual(retry.duplicate, true);
    assert.strictEqual(retry.projectId, created.projectId);
    assert.strictEqual(Object.keys(db.col("projects")).length, 1);

    await digital.updateDigitalProjectMilestone(db, {
      projectId: created.projectId,
      milestoneIndex: 0,
      newStatus: "completed"
    }, ownerCtx, { nowMs: 1760000002000 });

    await digital.updateDigitalProject(db, {
      projectId: created.projectId,
      additionalPayment: 2999,
      paymentRequestId: "req_dig_bal_01"
    }, ownerCtx, { nowMs: 1760000003000 });

    ok("Strict Firestore read-before-write passes for Digital Projects + requestId lock prevents duplicate random IDs");
  }

  // 2. Strict Read-Before-Write across move-payment, balance-payment, balance, otp, assignment, sales
  {
    const db = makeStrictDb();
    const now = Date.UTC(2026, 10, 10, 10, 0, 0);
    db.col("promos").SAVE200 = { code: "SAVE200", type: "flat", value: 200, max: 10, used: 1, active: true };
    db.col("pendingPayments").order_STRICT00001 = {
      uid: "cust1", email: "c@example.com", orderId: "order_STRICT00001", requestId: "req_strict_mv_1",
      paymentType: "advance", grandTotal: 4200, payNow: 630, currency: "INR",
      quoteInput: { vehicleId: "tata_ace", km: 12, promoCode: "SAVE200", promoDiscount: 200 },
      customerName: "Asha", phone: "9845095453", pickup: "Koramangala", drop: "Whitefield", date: "2026-12-20",
      status: "created"
    };
    const cap = await mp.finalizeCapture({ db, serverTimestamp: () => "TS", now: () => now, logger: quiet }, {
      orderId: "order_STRICT00001", paymentId: "pay_STRICT00001", amountPaise: 63000, expectedUid: "cust1", via: "verify"
    });
    assert.ok(cap.created);
    assert.strictEqual(db.col("promos").SAVE200.used, 2, "promo used count incremented atomically on capture");

    // balance order + balance payment + cash collection
    db.col("bookings").order_STRICT00001.status = "assigned";
    db.col("bookings").order_STRICT00001.driverUid = "drv_strict_01";
    db.col("users").drv_strict_01 = { role: "driver", name: "Prev", phone: "9880000001" };
    await bal.handleRecordCollection({ bookingId: "order_STRICT00001", amount: 500, method: "cash", requestId: "req_cash_col_1" },
      { auth: { uid: "drv_strict_01" } }, { db, isAdmin: async () => false, isDriver: async () => true, now: () => now, logger: quiet });

    db.col("balanceOrders").order_BALSTR0001 = { bookingId: "order_STRICT00001", uid: "cust1", amount: 3070, status: "created" };
    const bpRes = await bp.applyBalancePayment({ db, now: () => now }, "order_BALSTR0001", {
      id: "pay_BALSTR0001", order_id: "order_BALSTR0001", amount: 307000, currency: "INR"
    });
    assert.strictEqual(bpRes.result, "processed");

    // Assignment strict tx check
    db.col("users").drv_strict_02 = { role: "driver", name: "Raj", phone: "9880000002" };
    db.col("driverProfiles").drv_strict_02 = { status: "active", serviceAreas: ["bangalore"], vehicleIds: ["tata_ace"], skills: ["moving"], maxJobsPerDay: 4 };
    await assign.handleAssign({ bookingId: "order_STRICT00001", driverUid: "drv_strict_02", expectedDriverUid: "drv_strict_01", overrideReason: "Strict test driver reassignment" },
      { auth: { uid: "adm1", token: { email: "azharahmedm786@gmail.com", email_verified: true } } },
      { db, isAdmin: async () => true, isAdvisor: async () => false, now: () => now, logger: quiet });

    // OTP completion strict tx check
    db.col("bookings").order_STRICT00001.status = "transit";
    const secretInfo = await otp.handleGetOtp({ bookingId: "order_STRICT00001" },
      { auth: { uid: "cust1" } }, { db, pepper: "test_pepper_123456", isAdmin: async () => false, isDriver: async () => false, isAdvisor: async () => false, now: () => now, logger: quiet });
    const otpRes = await otp.handleVerifyOtp({ bookingId: "order_STRICT00001", otp: secretInfo.otp },
      { auth: { uid: "drv_strict_02" } }, { db, pepper: "test_pepper_123456", isAdmin: async () => false, isDriver: async () => true, serverTimestamp: () => "TS", now: () => now, logger: quiet });
    assert.strictEqual(otpRes.status, "delivered");

    // Sales quote strict tx check
    db.col("leads").lead1 = { name: "Ravi", phone: "9845095454", status: "new" };
    const sq = await sales.createSentQuote({
      name: "Ravi", phone: "9845095454", pickup: "Koramangala", drop: "HSR Layout", date: "2026-12-20",
      size: "1rk", leadId: "lead1"
    }, { auth: { uid: "adm1", token: { email: "azharahmedm786@gmail.com", email_verified: true } } }, {
      db, isAdmin: async () => true, price: async (qi) => { qi.km = 8; return PackZenPricing.calculateQuote(qi); }, serverTimestamp: () => "TS", now: () => now
    });
    assert.ok(sq.token);
    ok("Strict Firestore read-before-write passes for Move/Service Capture, Balance, Assignment, OTP & Sales");
  }

  // 3. Refund guards: balance pay_BAL refundable, physical cash NOT refundable via Razorpay, refunded booking blocks new balance collections
  {
    const db = makeStrictDb();
    const now = Date.UTC(2026, 10, 10, 10, 0, 0);
    db.col("bookings").bk_REF = {
      bookingRef: "PKZ-REF01", customerUid: "cust1", status: "assigned",
      total: 3000, paid: 1500, balanceDue: 1500, cashCollected: 500, // 1000 online + 500 cash
      paymentStatus: "partially_paid", currency: "INR",
      paymentId: "pay_ADV0001", balancePaymentId: "pay_BAL0001", onlinePaymentIds: ["pay_ADV0001", "pay_BAL0001"]
    };
    const rdeps = {
      db, serverTimestamp: () => "TS", isAdmin: async () => true, logger: quiet,
      createRefund: async (payId, opts) => ({ id: "rfnd_" + payId, amount: opts.amount, status: "processed" })
    };
    // Cannot refund 1500 online when 500 was cash
    await assert.rejects(
      rf.handleRefund({ bookingId: "bk_REF", paymentId: "pay_BAL0001", amount: 1500, reason: "over cash check", requestId: "req_ref_cash_cap" },
        { auth: { uid: "adm1" } }, rdeps),
      (e) => e.code === "out-of-range"
    );
    // Can refund pay_BAL0001 up to online paid amount (1000)
    const okRef = await rf.handleRefund({ bookingId: "bk_REF", paymentId: "pay_BAL0001", amount: 1000, reason: "balance refund", requestId: "req_ref_bal_ok" },
      { auth: { uid: "adm1" } }, rdeps);
    assert.strictEqual(okRef.status, "processed");
    assert.strictEqual(db.col("bookings").bk_REF.paymentStatus, "refunded");

    // Once refunded, balance order / collection must reject
    await assert.rejects(
      bp.handleCreateBalanceOrder({ bookingId: "bk_REF", requestId: "req_after_refund" }, { auth: { uid: "cust1" } }, { db, createOrder: async () => ({}), now: () => now, keyId: "rzp_test_x", logger: quiet }),
      (e) => e.code === "failed-precondition"
    );
    await assert.rejects(
      bal.handleRecordCollection({ bookingId: "bk_REF", amount: 500, method: "cash", requestId: "req_col_after_ref" }, { auth: { uid: "adm1" } }, {
        db, isAdmin: async () => true, isDriver: async () => false, now: () => now, logger: quiet
      }),
      (e) => e.code === "failed-precondition"
    );
    ok("Refund caps exclude physical cash, allow pay_BAL refunds, and refunded bookings block subsequent balance payments");
  }

  // 4. Outbox deliveryUnknown maxRetries + non-retryable dead-letter
  {
    const db = makeStrictDb();
    const ev = outbox.createOutboxEvent({
      eventName: "booking.created", entityType: "booking", entityId: "bk_retry_1", division: "logistics",
      payload: { bookingId: "bk_retry_1", bookingRef: "PKZ-R1" }, nowMs: 1000, maxRetries: 2
    });
    await db.collection("automation_outbox").doc(ev.idempotencyKey).set(Object.assign({}, ev, { attempts: 2, maxRetries: 2, status: "processing" }));
    const res = await db.runTransaction((tx) => outbox.recordOutboxResultTx(tx, db.collection("automation_outbox").doc(ev.idempotencyKey), {
      success: false, deliveryUnknown: true, error: new Error("ETIMEDOUT"), nowMs: 2000, maxRetries: 2
    }));
    assert.strictEqual(res.status, "dead_letter");
    assert.strictEqual(db.col("automation_outbox")[ev.idempotencyKey].status, "dead_letter");
    ok("Outbox deliveryUnknown respects maxRetries and dead-letters exhausted events instead of infinite retry");
  }

  // 5. Concurrent order creation deduplication (requestId lock) + concurrent webhook lease
  {
    const db = makeStrictDb();
    let orderCreates = 0;
    const req = {
      headers: { authorization: "Bearer tok1" },
      body: {
        paymentType: "advance",
        requestId: "req_concurrent_ord_1",
        customerName: "Asha", phone: "9845095453", moveType: "1rk",
        pickup: "Koramangala", drop: "Indiranagar", date: "2026-12-20",
        quoteInput: { pickup: "Koramangala", drop: "Indiranagar", km: 10, vehicleId: "tata_ace", furniture: {}, cartonQty: 0, pickupFloor: 0, dropFloor: 0, liftAvailable: false, packingService: false }
      }
    };
    const deps = {
      verifyIdToken: async () => ({ uid: "cust1", email: "c@example.com", email_verified: true }),
      db, logger: quiet, serverTimestamp: () => "TS", now: () => 1760000000000,
      quote: async (qi) => { qi.km = 10; return PackZenPricing.calculateQuote(qi); },
      normalize: (q) => q,
      createOrder: async (o) => { orderCreates++; return { id: "order_CONC00001", amount: o.amount, currency: o.currency }; }
    };
    const r1 = await mp.handleCreateOrder(req, deps);
    const r2 = await mp.handleCreateOrder(req, deps);
    assert.strictEqual(r1.status, 200);
    assert.strictEqual(r2.status, 200);
    assert.strictEqual(r2.body.duplicate, true);
    assert.strictEqual(orderCreates, 1, "Razorpay order created only once per requestId");

    // Webhook active processing lease blocks concurrent same-event processing while active
    const secret = "wh_sec_test";
    const body = Buffer.from(JSON.stringify({ entity: "event", event: "payment.authorized", payload: { payment: { entity: { id: "pay_WH1", order_id: "order_CONC00001", status: "authorized", amount: r1.body.amount, currency: "INR" } } } }));
    const sig = crypto.createHmac("sha256", secret).update(body).digest("hex");
    db.col("razorpayWebhookEvents").evt_INFLIGHT = { event: "payment.authorized", status: "processing", leaseExpiresAtMs: 1760000060000, attempts: 1 };
    const whRes = await wh.handleWebhook({ method: "POST", rawBody: body, headers: { "x-razorpay-event-id": "evt_INFLIGHT", "x-razorpay-signature": sig } },
      { db, webhookSecret: secret, serverTimestamp: () => "TS", now: () => 1760000005000, logger: quiet });
    assert.strictEqual(whRes.status, 200);
    assert.strictEqual(whRes.body.inProgress, true);
    ok("Order requestId dedup & webhook active-lease concurrency guard hold");
  }

  // 6. D15 OTP expiry / verify rate limit / legacy OTP scrub on assign + WhatsApp webhook idempotency & inbound routing
  {
    const db = makeStrictDb();
    const baseMs = 1760000000000;
    db.col("bookings").bk_OTP_01 = {
      bookingRef: "PKZ-OTP1", customerUid: "cust1", driverUid: "drv_otp_1", status: "confirmed",
      deliveryOtp: "9999", date: "2026-12-20", pickup: "HSR", drop: "BTM", vehicle: "tata_ace", paymentStatus: "paid", balanceDue: 0
    };
    db.col("users").drv_otp_1 = { role: "driver", name: "Driver One", phone: "9845095453" };
    db.col("bookings").bk_OTP_01.driverUid = null;
    await assign.handleAssign({ bookingId: "bk_OTP_01", driverUid: "drv_otp_1", expectedDriverUid: null }, { auth: { uid: "adm1" } }, {
      db, isAdmin: async () => true, isAdvisor: async () => false, now: () => baseMs, logger: quiet
    });
    assert.strictEqual(db.col("bookings").bk_OTP_01.deliveryOtp, null, "Legacy deliveryOtp wiped during driver assignment");
    db.col("bookings").bk_OTP_01.status = "transit";

    const otpDeps = {
      db, pepper: "pepper_1234567890", serverTimestamp: () => "TS", logger: quiet, now: () => baseMs,
      isAdmin: async () => false, isDriver: async (c) => c.auth.uid === "drv_otp_1"
    };
    const issued = await otp.handleGetOtp({ bookingId: "bk_OTP_01" }, { auth: { uid: "cust1" } }, otpDeps);
    assert.ok(issued.available && /^\d{4}$/.test(issued.otp));

    // > 72h expiry must reject old code and re-issue fresh nonce on handleGetOtp
    otpDeps.now = () => baseMs + (73 * 3600 * 1000);
    await assert.rejects(
      otp.handleVerifyOtp({ bookingId: "bk_OTP_01", otp: issued.otp }, { auth: { uid: "drv_otp_1" } }, otpDeps),
      (e) => e.code === "failed-precondition"
    );
    const reissued = await otp.handleGetOtp({ bookingId: "bk_OTP_01" }, { auth: { uid: "cust1" } }, otpDeps);
    assert.ok(reissued.available && reissued.otp !== undefined);

    // Rate-limit guard on handleVerifyOtp
    const limitedDeps = Object.assign({}, otpDeps, { rateLimit: async () => ({ ok: false }) });
    await assert.rejects(
      otp.handleVerifyOtp({ bookingId: "bk_OTP_01", otp: reissued.otp }, { auth: { uid: "drv_otp_1" } }, limitedDeps),
      (e) => e.code === "resource-exhausted"
    );

    // WhatsApp webhook transactional status dedup + inbound text & STOP opt-out
    const wa = require("../channel-whatsapp");
    const waRes1 = await wa.processWebhookBody({
      entry: [{ changes: [{ field: "messages", value: {
        statuses: [{ id: "wamid_1", status: "delivered", timestamp: "1760000000" }],
        messages: [
          { id: "msg_1", from: "919876543210", text: { body: "what is 1bhk price?" } },
          { id: "msg_2", from: "919876543210", text: { body: "STOP" } }
        ]
      } }] }]
    }, { db, onInboundText: async ({ text }) => ({ text, handled: true }) });
    assert.strictEqual(waRes1.processedStatuses, 1);
    assert.strictEqual(waRes1.optOuts, 1);
    assert.strictEqual(db.col("whatsapp_opt_outs")["919876543210"].optOut, true);
    const waRes2 = await wa.processWebhookBody({
      entry: [{ changes: [{ field: "messages", value: { statuses: [{ id: "wamid_1", status: "delivered", timestamp: "1760000000" }] } }] }]
    }, { db });
    assert.strictEqual(waRes2.duplicatesSkipped, 1);
    ok("OTP 72h expiry, rate limit, legacy deliveryOtp scrub & WhatsApp webhook dedup/opt-out hold");
  }

  console.log(`\nconcurrency-security: ${pass} passed, 0 failed\n`);
})().catch((e) => {
  console.error("FAIL:", e);
  process.exit(1);
});
