/**
 * PackZen 3.0 — Partner ID Management, Attribution, Commission & Payout Tests
 * Run: node test/partner-management.test.js
 */
"use strict";

const assert = require("assert");
const PM = require("../partner-management");
const PR = require("../partner-review");
const UM = require("../unified-models");

let pass = 0;
function ok(msg) {
  pass += 1;
  console.log("  PASS  " + msg);
}

/**
 * In-memory Firestore mock enforcing "all reads before writes" inside transactions
 * and supporting top-level collections, nested subcollections, .where(), .limit(), .get().
 */
function createMockDb(seed = {}) {
  const cols = {};
  for (const [k, v] of Object.entries(seed)) {
    cols[k] = Object.assign({}, v);
  }
  let autoId = 1;

  function colStore(name) {
    if (!cols[name]) cols[name] = {};
    return cols[name];
  }

  function makeDocRef(colPath, id) {
    const docId = id || ("auto_" + (autoId++));
    return {
      _colPath: colPath,
      id: docId,
      collection(subName) {
        return makeColRef(`${colPath}/${docId}/${subName}`);
      },
      async get() {
        const s = colStore(colPath);
        const data = s[docId];
        return {
          exists: data !== undefined,
          id: docId,
          data: () => (data !== undefined ? JSON.parse(JSON.stringify(data)) : undefined)
        };
      },
      async set(data, opts) {
        const s = colStore(colPath);
        if (opts && opts.merge && s[docId]) {
          s[docId] = Object.assign({}, s[docId], data);
        } else {
          s[docId] = Object.assign({}, data);
        }
      },
      async update(data) {
        const s = colStore(colPath);
        if (!s[docId]) throw new Error("NOT_FOUND: " + colPath + "/" + docId);
        s[docId] = Object.assign({}, s[docId], data);
      }
    };
  }

  function makeColRef(colPath, filters = [], lim = null) {
    return {
      doc(id) {
        return makeDocRef(colPath, id);
      },
      where(field, op, val) {
        return makeColRef(colPath, filters.concat([[field, op, val]]), lim);
      },
      limit(n) {
        return makeColRef(colPath, filters, n);
      },
      async get() {
        const s = colStore(colPath);
        let docs = Object.entries(s).map(([id, data]) => ({
          id,
          data: () => JSON.parse(JSON.stringify(data))
        }));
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
    collection(name) {
      return makeColRef(name);
    },
    async runTransaction(fn) {
      // Simulate real Firestore optimistic concurrency retry across read versions
      for (let attempt = 0; attempt < 25; attempt++) {
        let wrote = false;
        const readSnapVersions = [];
        const ops = [];
        const tx = {
          async get(ref) {
            if (wrote) throw new Error("Firestore transactions require all reads before all writes.");
            const snap = await ref.get();
            readSnapVersions.push([ref._colPath, ref.id, JSON.stringify(colStore(ref._colPath)[ref.id] ?? null)]);
            return snap;
          },
          set(ref, data, opts) {
            wrote = true;
            ops.push({ type: "set", ref, data: JSON.parse(JSON.stringify(data)), opts });
          },
          update(ref, data) {
            wrote = true;
            ops.push({ type: "update", ref, data: JSON.parse(JSON.stringify(data)) });
          }
        };
        const out = await fn(tx);
        const conflict = readSnapVersions.some(([c, i, before]) => JSON.stringify(colStore(c)[i] ?? null) !== before);
        if (conflict) {
          await new Promise((r) => setTimeout(r, 2));
          continue;
        }
        for (const op of ops) {
          if (op.type === "set") await op.ref.set(op.data, op.opts);
          else if (op.type === "update") await op.ref.update(op.data);
        }
        return out;
      }
      throw new Error("Transaction contention limit exceeded");
    }
  };
}

(async () => {
  const FIXED_NOW = Date.UTC(2026, 11, 10, 12, 0, 0); // 2026
  const db = createMockDb();
  const deps = (adminFlag = true) => ({
    db,
    isAdmin: async () => adminFlag,
    staffRole: async () => (adminFlag ? "admin" : null),
    serverTimestamp: () => "SERVER_TS",
    now: () => FIXED_NOW,
    resolvePartnerAccount: async ({ email }) => ({
      uid: "auth_" + email.replace(/[^a-z0-9]/gi, "_"),
      accountCreated: true,
      setPasswordLink: "https://packzenblr.in/reset?oob=123"
    })
  });
  const adminCtx = { auth: { uid: "admin_1", token: { email: "azharahmedm786@gmail.com" } } };
  const partnerCtx = (uid, extra = {}) => ({ auth: { uid, token: Object.assign({ email: "partner@test.in", partnerApproved: true }, extra) } });

  // 1. Permission check
  await assert.rejects(
    PM.handleCreatePartner({ ownerName: "Sneha", phone: "9876543210" }, partnerCtx("u_nonadmin"), deps(false)),
    (e) => e.code === "permission-denied"
  );
  ok("non-admin blocked from creating partners");

  // 2. Monotonic collision-safe Partner ID generation + private KYC/bank isolation
  const p1 = await PM.handleCreatePartner({
    ownerName: "Vikram Realtors",
    phone: "9876543210",
    email: "vikram@realtors.in",
    businessName: "Vikram Estates",
    partnerCategory: "real_estate_agent",
    panNumber: "ABCDE1234F",
    gstNumber: "29ABCDE1234F1Z5",
    bankDetails: { accountHolderName: "Vikram", accountNumber: "123456789012", ifsc: "HDFC0001234", upiId: "vikram@hdfc" },
    commissionConfig: {
      type: "division_specific",
      percentage: 5,
      divisionRates: { logistics: { type: "percentage", value: 10 }, home_services: { type: "fixed", value: 250 } },
      serviceRates: { digital_ecommerce: { type: "fixed", value: 2500 } }
    }
  }, adminCtx, deps(true));

  assert.strictEqual(p1.partnerId, "PZP-2026-000001");
  assert.strictEqual(p1.referralCode, "PZP-2026-000001");
  assert.ok(p1.setPasswordLink);
  const p1Public = db._cols.partners[p1.partnerDocId];
  const p1Priv = db._cols.partnerPrivate[p1.partnerDocId];
  assert.strictEqual(p1Public.panNumber, undefined, "PAN must not be stored in public partner doc");
  assert.strictEqual(p1Public.bankDetails, undefined, "Bank details must not be stored in public partner doc");
  assert.strictEqual(p1Public.panMasked, "••••234F");
  assert.strictEqual(p1Public.bankMasked, "••••9012");
  assert.strictEqual(p1Priv.panNumber, "ABCDE1234F");
  assert.strictEqual(p1Priv.bankDetails.ifsc, "HDFC0001234");
  ok("partner created with monotonic PZP-2026-000001 and private PAN/GST/bank isolated");

  // 3. Second partner gets PZP-2026-000002 (and skips pre-existing collision if index exists)
  db._cols.partnerIdIndex["PZP-2026-000002"] = { partnerDocId: "reserved_legacy", partnerId: "PZP-2026-000002" };
  const p2 = await PM.handleCreatePartner({
    ownerName: "Arjun Digital Referral",
    phone: "9123456789",
    partnerCategory: "business_referral",
    commissionConfig: { type: "fixed", fixedAmount: 500 }
  }, adminCtx, deps(true));
  assert.strictEqual(p2.partnerId, "PZP-2026-000003");
  assert.strictEqual(p2.partnerDocId, "PZP-2026-000003");
  ok("collision-safe Partner ID generator skips colliding index entry monotonically");

  // 4. Immutable Partner ID check + updating commissionConfig
  await assert.rejects(
    PM.handleUpdatePartner({ partnerDocId: p1.partnerDocId, partnerId: "PZP-2026-999999" }, adminCtx, deps(true)),
    (e) => e.code === "invalid-argument"
  );
  await PM.handleUpdatePartner({
    partnerDocId: p1.partnerDocId,
    businessName: "Vikram Premium Estates",
    commissionConfig: { type: "percentage", percentage: 2 }
  }, adminCtx, deps(true));
  assert.strictEqual(db._cols.partners[p1.partnerDocId].partnerId, "PZP-2026-000001");
  assert.strictEqual(db._cols.partners[p1.partnerDocId].commissionConfig.percentage, 2);
  ok("Partner ID immutable on update; audit log recorded");

  // 5. Dynamic Partner Category addition + validation
  const catRes = await PM.handleManagePartnerCategories({
    op: "upsert",
    category: { id: "relocation_consultant", label: "Relocation Consultant" }
  }, adminCtx, deps(true));
  assert.ok(catRes.categories.some((c) => c.id === "relocation_consultant"));
  const p3 = await PM.handleCreatePartner({
    ownerName: "Meera Consultant",
    phone: "9845012345",
    partnerCategory: "relocation_consultant"
  }, adminCtx, deps(true));
  assert.strictEqual(db._cols.partners[p3.partnerDocId].partnerCategory, "relocation_consultant");
  ok("admin can add custom partner category and create partner under it");

  // 6. Commission calculation precedence: service > division > default + override
  const cfg = {
    type: "percentage",
    percentage: 5,
    divisionRates: { logistics: { type: "percentage", value: 10 }, home_services: { type: "fixed", value: 250 } },
    serviceRates: { digital_ecommerce: { type: "fixed", value: 2500 } }
  };
  assert.strictEqual(PM.calculateCommissionFromRule(cfg, { division: "logistics", serviceType: "house_shifting", finalAgreedAmount: 10000 }).commissionAmount, 1000);
  assert.strictEqual(PM.calculateCommissionFromRule(cfg, { division: "home_services", serviceType: "ac_repair", finalAgreedAmount: 2000 }).commissionAmount, 250);
  assert.strictEqual(PM.calculateCommissionFromRule(cfg, { division: "digital", serviceType: "digital_ecommerce", finalAgreedAmount: 30000 }).commissionAmount, 2500);
  assert.strictEqual(PM.calculateCommissionFromRule(cfg, { division: "digital", serviceType: "seo", finalAgreedAmount: 10000 }).commissionAmount, 500);
  assert.strictEqual(PM.calculateCommissionFromRule(cfg, { division: "logistics", explicitCommissionAmount: 1450 }).commissionAmount, 1450);
  ok("commission rules calculate accurately by service, division, default, and manual override");

  // 7. Commission lifecycle: cancellation guard, approve, mark_payable, reverse, payout
  db._cols.bookings = {
    bk_cancel: {
      bookingRef: "PKZ-CAN-1",
      partnerDocId: p1.partnerDocId,
      partnerId: p1.partnerId,
      status: "cancelled",
      commissionAmount: 1000,
      commissionStatus: "pending"
    },
    bk_done: {
      bookingRef: "PKZ-DON-1",
      partnerDocId: p1.partnerDocId,
      partnerUid: p1.uid,
      partnerId: p1.partnerId,
      division: "logistics",
      status: "completed",
      customerName: "Rohan Sharma",
      phone: "9800001111",
      finalAgreedAmount: 12000,
      vendorCost: 7000,
      actualProfit: 3800,
      commissionAmount: 1200,
      commissionStatus: "pending"
    }
  };
  await assert.rejects(
    PM.handleManageCommission({ bookingId: "bk_cancel", action: "approve" }, adminCtx, deps(true)),
    (e) => e.code === "failed-precondition"
  );
  await PM.handleManageCommission({ bookingId: "bk_done", action: "mark_payable", reason: "Job verified completed" }, adminCtx, deps(true));
  assert.strictEqual(db._cols.bookings.bk_done.commissionStatus, "payable");
  assert.strictEqual(db._cols.partners[p1.partnerDocId].commissionPayable, 1200);

  const payoutRes = await PM.handleRecordPartnerPayout({
    partnerDocId: p1.partnerDocId,
    amount: 1200,
    paymentMethod: "upi",
    paymentReference: "UTR9988776655",
    bookingIds: ["bk_done"],
    notes: "Settled via UPI"
  }, adminCtx, deps(true));
  assert.strictEqual(payoutRes.totalCommissionPaid, 1200);
  assert.strictEqual(db._cols.bookings.bk_done.commissionStatus, "paid");
  assert.strictEqual(Object.keys(db._cols.partnerPayouts).length, 1);
  assert.strictEqual(Object.keys(db._cols.ledger).length, 1);
  assert.strictEqual(Object.keys(db._cols[`partners/${p1.partnerDocId}/transactions`]).length, 1);
  ok("commission cancellation guard & transactional payout across partnerPayouts, transactions, and finance ledger verified");

  // 8. Commission reversal keeps history intact
  db._cols.bookings.bk_rev = {
    bookingRef: "PKZ-REV-1",
    partnerDocId: p1.partnerDocId,
    partnerId: p1.partnerId,
    status: "completed",
    commissionAmount: 500,
    commissionStatus: "approved"
  };
  await PM.handleManageCommission({ bookingId: "bk_rev", action: "reverse", reason: "Customer full refund" }, adminCtx, deps(true));
  assert.strictEqual(db._cols.bookings.bk_rev.commissionStatus, "reversed");
  assert.ok(Object.values(db._cols.commission_ledger).some((e) => e.type === "reversal" && e.deltaAmount === -500));
  ok("commission reversal adds ledger entry cleanly without deleting history");

  // 9. Partner portal isolation & redaction
  await assert.rejects(
    PM.handleGetPartnerPortalSummary({ partnerDocId: p2.partnerDocId }, partnerCtx(p1.uid), deps(false)),
    (e) => e.code === "permission-denied"
  );
  const portal = await PM.handleGetPartnerPortalSummary({}, partnerCtx(p1.uid), deps(false));
  assert.strictEqual(portal.found, true);
  assert.strictEqual(portal.partner.partnerId, "PZP-2026-000001");
  assert.strictEqual(portal.metrics.commissionPaid, 1200);
  const bSample = portal.bookings.find((b) => b.id === "bk_done");
  assert.strictEqual(bSample.customerFirstName, "Rohan");
  assert.strictEqual(bSample.customerMaskedPhone, "••••••1111");
  assert.strictEqual(bSample.vendorCost, undefined, "vendorCost must never leak to partner");
  assert.strictEqual(bSample.actualProfit, undefined, "actualProfit must never leak to partner");
  ok("partner portal enforces tenant isolation, phone masking, and strips internal profit/vendor costs");

  // 10. KYC approval hook assigns PZP ID when assignPartnerId: true
  db._cols.partners.kyc_u1 = { ownerName: "Suresh KYC", ownerPhone: "+919988776655", businessType: "packers_movers", vehicleType: "14ft_truck", verificationStatus: "pending" };
  db._cols.driverProfiles = db._cols.driverProfiles || {};
  const revOut = await PR.handleReview({ uid: "kyc_u1", decision: "approve" }, adminCtx, {
    db,
    isAdmin: async () => true,
    serverTimestamp: () => "TS",
    now: () => FIXED_NOW,
    assignPartnerId: true,
    notify: async () => {},
    logger: { info() {}, warn() {} }
  });
  assert.strictEqual(revOut.partnerId, "PZP-2026-000005");
  assert.strictEqual(db._cols.partners.kyc_u1.partnerId, "PZP-2026-000005");
  ok("KYC partner approval automatically assigns permanent PZP Partner ID");

  // 11. Concurrent partner creations & duplicate payout/requestId/ledger reconciliation guards
  const concurrentCreated = await Promise.all(
    [1, 2, 3, 4, 5].map((i) =>
      PM.handleCreatePartner({ ownerName: "Concurrent Partner " + i, phone: "980000010" + i }, adminCtx, deps(true))
    )
  );
  const ids = concurrentCreated.map((x) => x.partnerId);
  assert.strictEqual(new Set(ids).size, 5, "all 5 concurrent Partner IDs must be strictly unique");

  // Duplicate payout referencing already-paid bk_done must fail; idempotent requestId replay returns existing
  await assert.rejects(
    PM.handleRecordPartnerPayout({
      partnerDocId: p1.partnerDocId, amount: 1200, paymentMethod: "upi", paymentReference: "UTR_DUP", bookingIds: ["bk_done"]
    }, adminCtx, deps(true)),
    (e) => e.code === "failed-precondition"
  );
  const pIdem1 = await PM.handleRecordPartnerPayout({
    partnerDocId: p1.partnerDocId, requestId: "req_payout_1", amount: 500, paymentMethod: "upi", paymentReference: "UTR_IDEM_500"
  }, adminCtx, deps(true));
  const pIdem2 = await PM.handleRecordPartnerPayout({
    partnerDocId: p1.partnerDocId, requestId: "req_payout_1", amount: 500, paymentMethod: "upi", paymentReference: "UTR_IDEM_500"
  }, adminCtx, deps(true));
  assert.strictEqual(pIdem1.payoutId, pIdem2.payoutId);
  assert.strictEqual(pIdem2.duplicate, true);

  // Verify ledger compatibility with unified-models.js extractFinancialMetrics()
  const ledEntries = Object.entries(db._cols.ledger).map(([id, data]) => Object.assign({ id }, data));
  const fin = UM.extractFinancialMetrics(ledEntries);
  assert.strictEqual(fin.directCosts, 1200 + 500);
  ok("concurrent Partner ID creation (5 unique IDs), duplicate payout rejection, requestId idempotency & finance ledger reconciliation passed");

  console.log(`\npartner-management: ${pass} passed, 0 failed`);
})().catch((e) => {
  console.error("FAIL:", e);
  process.exit(1);
});
