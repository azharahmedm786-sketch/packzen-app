/**
 * PackZen 3.0 — Internal Booking Manager & Partner Integration Tests
 * Run: node test/internal-booking.test.js
 */
"use strict";

const assert = require("assert");
const PM = require("../partner-management");
const IB = require("../internal-booking");
const UM = require("../unified-models");

let pass = 0;
function ok(msg) {
  pass += 1;
  console.log("  PASS  " + msg);
}

function createMockDb(seed = {}) {
  const cols = {};
  for (const [k, v] of Object.entries(seed)) cols[k] = Object.assign({}, v);
  let autoId = 1;

  const colStore = (name) => (cols[name] || (cols[name] = {}));

  function makeDocRef(colPath, id) {
    const docId = id || ("auto_" + (autoId++));
    return {
      _colPath: colPath,
      id: docId,
      collection: (sub) => makeColRef(`${colPath}/${docId}/${sub}`),
      async get() {
        const s = colStore(colPath);
        const d = s[docId];
        return { exists: d !== undefined, id: docId, data: () => (d !== undefined ? JSON.parse(JSON.stringify(d)) : undefined) };
      },
      async set(data, opts) {
        const s = colStore(colPath);
        s[docId] = (opts && opts.merge && s[docId]) ? Object.assign({}, s[docId], data) : Object.assign({}, data);
      },
      async update(data) {
        const s = colStore(colPath);
        if (!s[docId]) throw new Error("NOT_FOUND: " + colPath + "/" + docId);
        const next = Object.assign({}, s[docId]);
        for (const [k, v] of Object.entries(data)) {
          if (v && typeof v === "object" && v._inc !== undefined) next[k] = (Number(next[k]) || 0) + v._inc;
          else next[k] = v;
        }
        s[docId] = next;
      }
    };
  }

  function makeColRef(colPath, filters = [], lim = null) {
    return {
      doc: (id) => makeDocRef(colPath, id),
      where: (f, op, v) => makeColRef(colPath, filters.concat([[f, op, v]]), lim),
      limit: (n) => makeColRef(colPath, filters, n),
      async get() {
        const s = colStore(colPath);
        let docs = Object.entries(s).map(([id, data]) => ({ id, data: () => JSON.parse(JSON.stringify(data)) }));
        for (const [f, op, v] of filters) {
          if (op === "==") docs = docs.filter((d) => d.data()[f] === v);
        }
        if (lim != null) docs = docs.slice(0, lim);
        return { docs, empty: docs.length === 0, size: docs.length };
      }
    };
  }

  return {
    _cols: cols,
    collection: (n) => makeColRef(n),
    async runTransaction(fn) {
      let wrote = false;
      const ops = [];
      const tx = {
        async get(ref) {
          if (wrote) throw new Error("Firestore transactions require all reads before all writes.");
          return ref.get();
        },
        set(ref, data, opts) { wrote = true; ops.push({ t: "set", ref, data: JSON.parse(JSON.stringify(data)), opts }); },
        update(ref, data) { wrote = true; ops.push({ t: "update", ref, data: JSON.parse(JSON.stringify(data)) }); }
      };
      const out = await fn(tx);
      for (const o of ops) {
        if (o.t === "set") await o.ref.set(o.data, o.opts);
        else await o.ref.update(o.data);
      }
      return out;
    }
  };
}

(async () => {
  const NOW = Date.UTC(2026, 11, 10, 10, 0, 0);
  const db = createMockDb({
    users: {
      cust_existing: { name: "Neha Kapoor", phone: "9811122233", email: "neha@test.in", role: "customer", address: "Indiranagar" },
      staff_blocked: { name: "Staff", phone: "9000000000", role: "admin" }
    }
  });
  let outboxCount = 0;

  const partnerDeps = (role = "admin") => ({
    db,
    isAdmin: async () => role === "admin",
    staffRole: async () => role,
    serverTimestamp: () => "SERVER_TS",
    now: () => NOW
  });

  const ibDeps = (role = "admin") => ({
    db,
    isAdmin: async () => role === "admin",
    staffRole: async () => role,
    serverTimestamp: () => "SERVER_TS",
    increment: (n) => ({ _inc: n }),
    now: () => NOW,
    resolveCustomer: async ({ name, phone }) => ({ customerUid: "cust_" + phone, accountCreated: true, setPasswordLink: "https://packzenblr.in/setpw" }),
    emitOutboxTx: async () => { outboxCount += 1; }
  });

  const adminCtx = { auth: { uid: "admin_1", token: { email: "azharahmedm786@gmail.com" } } };
  const advisorCtx = { auth: { uid: "adv_1", token: { email: "adv@packzenblr.in" } } };
  const custCtx = { auth: { uid: "cust_existing", token: { email: "neha@test.in" } } };

  // Create partner PZP-2026-000001 with 10% commission on logistics, ₹400 fixed on home_services, 12% on digital
  const pCreated = await PM.handleCreatePartner({
    ownerName: "Kiran Estates",
    phone: "9845098450",
    partnerCategory: "real_estate_agent",
    commissionConfig: {
      type: "percentage",
      percentage: 10,
      divisionRates: {
        logistics: { type: "percentage", value: 10 },
        home_services: { type: "fixed", value: 400 },
        digital: { type: "percentage", value: 12 }
      }
    }
  }, adminCtx, partnerDeps("admin"));
  assert.strictEqual(pCreated.partnerId, "PZP-2026-000001");

  // 1. Permission guard + customer search
  await assert.rejects(
    IB.handleSearchCustomers({ query: "Neha" }, custCtx, ibDeps(null)),
    (e) => e.code === "permission-denied"
  );
  const search = await IB.handleSearchCustomers({ query: "9811122233" }, adminCtx, ibDeps("admin"));
  assert.strictEqual(search.customers.length, 1);
  assert.strictEqual(search.customers[0].name, "Neha Kapoor");
  ok("staff-only customer lookup returns existing customer and blocks staff-role pollution");

  // 2. Manual Logistics booking with unlimited custom items, independent agreed price, partner attribution & profit calc
  const b1 = await IB.handleCreateInternalBooking({
    customerUid: "cust_existing",
    customerName: "Neha Kapoor",
    phone: "9811122233",
    division: "logistics",
    serviceCategory: "house_shifting",
    serviceType: "2BHK",
    pickup: "Indiranagar, Bengaluru",
    drop: "Whitefield, Bengaluru",
    date: "2026-12-10",
    status: "confirmed",
    attributionSource: "partner_booking",
    partnerId: "PZP-2026-000001",
    items: [
      { name: "17 ft truck", qty: 1, unitPrice: 6500, lineTotal: 1 }, // tampered client lineTotal must be ignored
      { name: "Multi layer packing (up to 10 items)", qty: 1, unitPrice: 3600 },
      { name: "Regular carton box", qty: 5, unitPrice: 60 }
    ],
    packingCharges: 0,
    labourCharges: 400,
    discount: 500,
    taxAmount: 180,
    finalAgreedAmount: 10000, // negotiated agreed override (computed quote was 6500+3600+300+400-500+180 = 10480)
    advanceReceived: 2500,
    paymentMethod: "upi",
    paymentReference: "UTR_ADV_001",
    vendorCost: 5800,
    additionalExpenses: 200
  }, adminCtx, ibDeps("admin"));

  assert.strictEqual(b1.totalQuotation, 10480);
  assert.strictEqual(b1.finalAgreedAmount, 10000);
  assert.strictEqual(b1.paid, 2500);
  assert.strictEqual(b1.balanceDue, 7500);
  assert.strictEqual(b1.commissionAmount, 1000); // 10% of 10000
  assert.strictEqual(b1.actualProfit, 10000 - 5800 - 1000 - 200); // 3000
  assert.strictEqual(outboxCount, 1);
  ok("manual booking computes itemized quote server-side, honours agreed price override, snapshots partner commission & profit");

  // 3. Changing partner commission later MUST preserve b1 historical commission snapshot
  await PM.handleUpdatePartner({
    partnerDocId: pCreated.partnerDocId,
    commissionConfig: { type: "percentage", percentage: 25, divisionRates: { logistics: { type: "percentage", value: 25 } } }
  }, adminCtx, partnerDeps("admin"));
  assert.strictEqual(db._cols.bookings[b1.bookingId].commissionAmount, 1000);
  assert.strictEqual(db._cols.bookings[b1.bookingId].commissionRuleSnapshot.rateValue, 10);
  ok("future partner commission edits leave historical booking commission snapshot untouched");

  // 4. Historical Digital booking must NOT enqueue live notifications or fake leads
  const prevOutbox = outboxCount;
  const bHist = await IB.handleCreateInternalBooking({
    customerName: "Acme Builders Pvt Ltd",
    phone: "9900112233",
    email: "ops@acmebuilders.in",
    division: "digital",
    serviceType: "ecommerce_website",
    isHistorical: true,
    originalBookingDate: "2025-11-14",
    status: "completed",
    partnerId: "PZP-2026-000001",
    items: [{ name: "E-commerce Custom Website", qty: 1, unitPrice: 29999 }],
    finalAgreedAmount: 28000,
    advanceReceived: 28000,
    paymentMethod: "neft",
    paymentReference: "NEFT20251114",
    vendorCost: 12000
  }, adminCtx, ibDeps("admin"));

  assert.strictEqual(bHist.isHistorical, true);
  assert.strictEqual(db._cols.bookings[bHist.bookingId].date, "2025-11-14");
  assert.strictEqual(outboxCount, prevOutbox, "historical booking must NOT fire live outbox notification");
  assert.strictEqual(db._cols.leads, undefined, "historical booking must NOT create synthetic lead");
  ok("historical booking preserves original date without creating new lead or live outbox events");

  // 5. Booking edit across workflow statuses + advisor financial edit block + field-level audit log
  await assert.rejects(
    IB.handleEditInternalBooking({ bookingId: b1.bookingId, finalAgreedAmount: 100 }, advisorCtx, ibDeps("advisor")),
    (e) => e.code === "permission-denied"
  );
  const editOut = await IB.handleEditInternalBooking({
    bookingId: b1.bookingId,
    status: "in_transit",
    vendorId: "drv_99",
    vendorName: "Manjunath Transport",
    vendorCost: 6000,
    internalNotes: "Loaded safely, left Indiranagar at 11am",
    newCommunication: { channel: "phone", summary: "Confirmed ETA 2pm with customer" },
    editReason: "Dispatch & vendor update"
  }, adminCtx, ibDeps("admin"));
  assert.strictEqual(editOut.actualProfit, 10000 - 6000 - 1000 - 200); // 2800
  assert.ok(editOut.changedFields.includes("status"));
  assert.ok(editOut.changedFields.includes("vendorCost"));
  assert.ok(Object.values(db._cols.bookingAuditLogs).some((l) => l.bookingId === b1.bookingId && l.action === "internal_booking_updated" && l.changes.status.to === "in_transit"));
  ok("booking edit tracks diffs in bookingAuditLogs, blocks advisor financial edits, updates profit");

  // 6. Append-only payment adjustments + refund reversal (never deletes prior payment rows)
  const pay2 = await IB.handleRecordInternalPaymentAdjustment({
    bookingId: b1.bookingId,
    kind: "balance",
    amount: 7500,
    paymentMethod: "upi",
    paymentReference: "UTR_BAL_002",
    note: "Balance collected at delivery"
  }, adminCtx, ibDeps("admin"));
  assert.strictEqual(pay2.paid, 10000);
  assert.strictEqual(pay2.balanceDue, 0);
  assert.strictEqual(pay2.paymentStatus, "paid");
  assert.strictEqual(pay2.paymentsCount, 2);

  const pay3 = await IB.handleRecordInternalPaymentAdjustment({
    bookingId: b1.bookingId,
    kind: "refund_reversal",
    amount: 500,
    paymentMethod: "upi",
    paymentReference: "REFUND_500",
    note: "Goodwill adjustment for minor delay"
  }, adminCtx, ibDeps("admin"));
  assert.strictEqual(pay3.paid, 9500);
  assert.strictEqual(pay3.balanceDue, 500);
  assert.strictEqual(pay3.paymentsCount, 3, "prior payments must NEVER be deleted");
  assert.strictEqual(db._cols.bookings[b1.bookingId].payments[0].txId.endsWith("_1"), true);
  assert.strictEqual(db._cols.bookings[b1.bookingId].payments[1].amount, 7500);
  assert.strictEqual(db._cols.bookings[b1.bookingId].payments[2].signedAmount, -500);
  ok("payment adjustments and reversals append immutably and recalculate balanceDue safely");

  // 7. Booking Detail & Internal Booking Dashboard KPIs + Advisor Redaction
  const detail = await IB.handleGetBookingDetail({ bookingId: b1.bookingId }, adminCtx, ibDeps("admin"));
  assert.ok(detail.auditLogs.length >= 4);
  assert.ok(detail.events.length >= 4);

  const dash = await IB.handleGetInternalBookingDashboard({}, adminCtx, ibDeps("admin"));
  assert.strictEqual(dash.kpis.totalBookings, 2);
  assert.strictEqual(dash.kpis.todaysBookings, 1);
  assert.strictEqual(dash.kpis.completedBookings, 1);
  assert.strictEqual(dash.kpis.totalBookingValue, 10000 + 28000);
  assert.strictEqual(dash.kpis.totalAdvanceCollected, 9500 + 28000);
  assert.strictEqual(dash.kpis.outstandingBalances, 500);
  assert.strictEqual(dash.kpis.totalVendorCosts, 6000 + 12000);

  const advDash = await IB.handleGetInternalBookingDashboard({}, advisorCtx, ibDeps("advisor"));
  assert.strictEqual(advDash.kpis.totalVendorCosts, null);
  assert.strictEqual(advDash.kpis.actualBusinessProfit, null);
  assert.strictEqual(advDash.bookings[0].vendorCost, undefined);
  ok("dashboard aggregates real metrics accurately and redacts sensitive P&L from advisor role");

  // 8. Connected Lifecycle: Partner created -> Booking (pending) -> Completed (auto payable) -> Payout (paid) -> Partner portal updated
  const bConn = await IB.handleCreateInternalBooking({
    customerName: "Divya Nair",
    phone: "9880011223",
    division: "home_services",
    serviceType: "ac_deep_clean",
    status: "confirmed",
    partnerId: pCreated.partnerId,
    items: [{ name: "Split AC Foam Jet", qty: 2, unitPrice: 599 }],
    expenses: [{ label: "Parking", amount: 50 }, { label: "Toll", amount: 100 }],
    finalAgreedAmount: 1198,
    vendorCost: 500
  }, adminCtx, ibDeps("admin"));
  // pCreated was updated in step 3 to 25% default (replacing divisionRates.home_services), so 25% of 1198 = 300 (while historical b1 stays 1000!)
  assert.strictEqual(bConn.commissionAmount, 300);
  assert.strictEqual(bConn.commissionStatus, "pending");
  assert.strictEqual(db._cols.bookings[bConn.bookingId].additionalExpenses, 150);
  assert.strictEqual(bConn.actualProfit, 1198 - 500 - 300 - 150);

  // Move to completed -> auto increments totalCompletedBookings and moves commission pending -> payable
  await IB.handleEditInternalBooking({
    bookingId: bConn.bookingId,
    status: "completed",
    editReason: "AC service completed and signed off"
  }, adminCtx, ibDeps("admin"));
  assert.strictEqual(db._cols.bookings[bConn.bookingId].commissionStatus, "payable");

  await PM.handleRecordPartnerPayout({
    partnerDocId: pCreated.partnerDocId,
    amount: 300,
    paymentMethod: "upi",
    paymentReference: "UTR_CONN_300",
    bookingIds: [bConn.bookingId]
  }, adminCtx, partnerDeps("admin"));
  assert.strictEqual(db._cols.bookings[bConn.bookingId].commissionStatus, "paid");

  // Booking cancelled reverses pending commission automatically
  const bCancel = await IB.handleCreateInternalBooking({
    customerName: "Rakesh Verma",
    phone: "9770011223",
    division: "home_services",
    serviceType: "fridge_gas",
    status: "confirmed",
    partnerId: pCreated.partnerDocId,
    finalAgreedAmount: 2000
  }, adminCtx, ibDeps("admin"));
  assert.strictEqual(bCancel.commissionStatus, "pending");
  await IB.handleEditInternalBooking({ bookingId: bCancel.bookingId, status: "cancelled", editReason: "Customer cancelled" }, adminCtx, ibDeps("admin"));
  assert.strictEqual(db._cols.bookings[bCancel.bookingId].commissionStatus, "reversed");
  assert.strictEqual(db._cols.bookings[bCancel.bookingId].commissionAmount, 0);
  ok("connected partner lifecycle (create -> complete -> payable -> payout; cancel -> auto reversal; expenses P&L) verified");

  // 9. Double-click idempotency (requestId), over-refund block, partner swap, & unified ledger P&L reconciliation
  const bIdem1 = await IB.handleCreateInternalBooking({
    requestId: "req_ib_double_1",
    customerName: "Idem Test",
    phone: "9812345678",
    division: "logistics",
    finalAgreedAmount: 5000,
    advanceReceived: 1000,
    paymentMethod: "upi"
  }, adminCtx, ibDeps("admin"));
  const bIdem2 = await IB.handleCreateInternalBooking({
    requestId: "req_ib_double_1",
    customerName: "Idem Test",
    phone: "9812345678",
    division: "logistics",
    finalAgreedAmount: 5000,
    advanceReceived: 1000,
    paymentMethod: "upi"
  }, adminCtx, ibDeps("admin"));
  assert.strictEqual(bIdem1.bookingId, bIdem2.bookingId);
  assert.strictEqual(bIdem2.duplicate, true);

  await assert.rejects(
    IB.handleRecordInternalPaymentAdjustment({
      bookingId: bIdem1.bookingId, kind: "refund_reversal", amount: 1500, paymentMethod: "upi", note: "Over refund attempt"
    }, adminCtx, ibDeps("admin")),
    (e) => e.code === "failed-precondition"
  );

  // Reconcile unified ledger across advances, balance collections, refunds, and payouts
  const ledgerDocs = Object.entries(db._cols.ledger).map(([id, data]) => Object.assign({ id }, data));
  const metrics = UM.extractFinancialMetrics(ledgerDocs);
  // Gross inflows = b1 adv(2500) + bHist adv(28000) + b1 bal(7500) + bIdem1 adv(1000) = 39000; refund = 500; payout = 300
  assert.strictEqual(metrics.grossCollections, 39000);
  assert.strictEqual(metrics.refunds, 500);
  assert.strictEqual(metrics.netCollections, 38500);
  assert.strictEqual(metrics.directCosts, 300);
  assert.strictEqual(metrics.contributionMargin, 38200);
  ok("idempotent internal booking, over-refund block & unified finance ledger P&L reconciliation verified");

  // 10. Lead-to-Booking Conversion (CRM -> Internal Booking without re-typing + historical safety)
  db._cols.leads = {
    lead_crm_1: { name: "Sonia Kapoor", phone: "9899887766", service: "move", status: "new", createdAtMs: NOW - 10000, history: [] },
    lead_hist_safe: { name: "Old Lead", phone: "9800998877", service: "ac", status: "contacted", createdAtMs: NOW - 20000 }
  };
  const bFromLead = await IB.handleCreateInternalBooking({
    leadId: "lead_crm_1",
    customerName: "Sonia Kapoor",
    phone: "9899887766",
    division: "logistics",
    finalAgreedAmount: 6500
  }, adminCtx, ibDeps("admin"));
  assert.strictEqual(bFromLead.leadConverted, true);
  assert.strictEqual(db._cols.leads.lead_crm_1.status, "booked");
  assert.strictEqual(db._cols.leads.lead_crm_1.stage, "converted");
  assert.strictEqual(db._cols.leads.lead_crm_1.convertedBookingId, bFromLead.bookingId);

  const bHistWithLead = await IB.handleCreateInternalBooking({
    leadId: "lead_hist_safe",
    customerName: "Old Lead",
    phone: "9800998877",
    isHistorical: true,
    originalBookingDate: "2025-05-01",
    division: "home_services",
    finalAgreedAmount: 1500
  }, adminCtx, ibDeps("admin"));
  assert.strictEqual(bHistWithLead.leadConverted, false);
  assert.strictEqual(db._cols.leads.lead_hist_safe.status, "contacted", "historical booking must not alter lead status");
  ok("CRM lead conversion links booking atomically while historical entries preserve existing lead state");

  console.log(`\ninternal-booking: ${pass} passed, 0 failed`);
})().catch((e) => {
  console.error("FAIL:", e);
  process.exit(1);
});
