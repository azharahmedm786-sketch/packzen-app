/**
 * PackZen 3.0 — B-11 Partner KYC & Bank Isolation Tests
 *   node test/partner-kyc.test.js
 *
 * Covers:
 *   - Partner self-service registration (submitPartnerKyc) & full Aadhaar minimization
 *   - Cross-UID submission/update/read rejection
 *   - Privileged field injection / role escalation rejection
 *   - Storage path prefix validation (blocks cross-UID and http(s) URLs)
 *   - Malformed/missing field validation (PAN, GST, IFSC, acct, UPI, DOB <18, phone, agreement)
 *   - Partner profile update & masked summary (zero raw bank/PAN in partners/{uid})
 *   - Admin-only audited KYC review (adminGetPartnerKyc + legacyFallback + audit redaction)
 *   - Unauthorized roles rejected (unauthenticated, customer, driver, advisor, suspended user)
 *   - Existing partner-review approval compatibility on B-11 partner shape
 *   - Backfill script dry-run, apply, idempotency, conflict preservation, parity verify & zero-PII logs
 *
 * Uses synthetic test-only placeholder strings (zero real Aadhaar/PAN/bank data).
 */
"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const kyc = require("../partner-kyc.js");
const partnerMgmt = require("../partner-management.js");
const partnerReview = require("../partner-review.js");
const backfill = require("../../scripts/backfill-partner-kyc-private.js");

const clone = (o) => JSON.parse(JSON.stringify(o));

// Synthetic dummy values strictly for unit tests (never real customer/partner PII)
const TEST_PAN = "ZZZPK9999Z";
const TEST_GST = "29ZZZPK9999Z1Z5";
const TEST_AADHAAR_12 = "999988887777";
const TEST_AADHAAR_4 = "7777";
const TEST_ACCT = "00001234567890";
const TEST_IFSC = "TEST0001234";
const TEST_UPI = "testpartner@upi";
const TEST_DOB = "1990-05-15";

function makeDb(seed) {
  const store = {};
  for (const [k, v] of Object.entries(seed || {})) store[k] = clone(v);
  const col = (n) => (store[n] = store[n] || {});
  let seq = 0;

  function makeRef(n, id) {
    id = id || ("auto_" + (++seq));
    return {
      _n: n,
      id,
      get: async () => ({
        exists: Object.prototype.hasOwnProperty.call(col(n), id),
        id,
        data: () => clone(col(n)[id])
      }),
      set: async (d, opts) => {
        if (opts && opts.merge && col(n)[id]) col(n)[id] = Object.assign({}, col(n)[id], clone(d));
        else col(n)[id] = clone(d);
      },
      update: async (d) => {
        if (!col(n)[id]) throw new Error("NOT_FOUND:" + n + "/" + id);
        col(n)[id] = Object.assign({}, col(n)[id], clone(d));
      }
    };
  }

  const db = {
    _store: store,
    col,
    collection: (n) => {
      const listGet = async (k) => {
        let ids = Object.keys(col(n));
        if (typeof k === "number") ids = ids.slice(0, k);
        const docs = ids.map((id) => ({ id, exists: true, data: () => clone(col(n)[id]) }));
        return { docs, empty: docs.length === 0 };
      };
      return {
        doc: (id) => makeRef(n, id),
        limit: (k) => ({ get: () => listGet(k) }),
        get: () => listGet()
      };
    },
    runTransaction: async (fn) => {
      // Enforce Firestore read-before-write rule just like production
      let wrote = false;
      const writes = [];
      const tx = {
        get: async (r) => {
          if (wrote) throw new Error("Firestore transactions require all reads before writes.");
          return r.get();
        },
        set: (r, d, o) => { wrote = true; writes.push(() => r.set(d, o)); },
        update: (r, d) => { wrote = true; writes.push(() => r.update(d)); }
      };
      const out = await fn(tx);
      for (const w of writes) await w();
      return out;
    }
  };
  return db;
}

function makeDeps(db, opts = {}) {
  const logs = [];
  return {
    logs,
    db,
    isAdmin: async (ctx) => {
      if (typeof opts.isAdmin === "function") return opts.isAdmin(ctx);
      const tok = (ctx && ctx.auth && ctx.auth.token) || {};
      return tok.email_verified === true && ["admin", "super_admin"].includes(tok.role);
    },
    rateLimit: opts.rateLimit || (async () => ({ ok: true })),
    serverTimestamp: () => "SERVER_TS",
    now: () => Date.parse("2026-12-24T12:00:00Z"),
    logger: {
      info: (m, d) => logs.push({ level: "info", m, d }),
      warn: (m, d) => logs.push({ level: "warn", m, d }),
      error: (m, d) => logs.push({ level: "error", m, d })
    }
  };
}

function makeCtx(uid, role = "partner", extraTok = {}) {
  return {
    auth: {
      uid,
      token: Object.assign({ email: `${uid}@example.com`, email_verified: true, role }, extraTok)
    }
  };
}

function validRegistrationPayload(uid) {
  return {
    agreementAccepted: true,
    agreementVersion: "2026-10",
    businessName: "Test Movers Co",
    businessType: "packers_movers",
    businessTypeLabel: "Packers & Movers",
    yearsInBusiness: "3",
    serviceAreas: ["Koramangala", "HSR Layout"],
    ownerName: "Test Partner",
    ownerFirstName: "Test",
    ownerLastName: "Partner",
    ownerPhone: "+919800000001",
    ownerDob: TEST_DOB,
    ownerAddress: "100 Main Road Bengaluru",
    ownerPincode: "560034",
    vehicleType: "tata_ace",
    vehicleTypeLabel: "Tata Ace",
    vehicleRegNo: "KA01TEST01",
    partnerCategory: "movers",
    skills: ["moving", "packing"],
    aadhaarNumber: TEST_AADHAAR_12,
    panNumber: TEST_PAN,
    gstNumber: TEST_GST,
    bankDetails: {
      bankName: "Test Bank",
      accountHolderName: "Test Partner",
      accountNumber: TEST_ACCT,
      ifsc: TEST_IFSC,
      upiId: TEST_UPI
    },
    documents: {
      aadhaar: `partner-docs/${uid}/aadhaar`,
      pan: `partner-docs/${uid}/pan`,
      vehicleRc: `partner-docs/${uid}/vehicle-rc`,
      insurance: `partner-docs/${uid}/insurance`,
      profilePhoto: `partner-docs/${uid}/profile-photo`
    }
  };
}

function assertNoSensitiveValues(text, label) {
  for (const secret of [TEST_PAN, TEST_GST, TEST_AADHAAR_12, TEST_ACCT, TEST_IFSC, TEST_UPI, TEST_DOB]) {
    assert.ok(!text.includes(secret), `${label} must never expose sensitive value`);
  }
}

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

async function expectCode(promise, expectedCode) {
  try {
    await promise;
  } catch (e) {
    assert.strictEqual(e.code, expectedCode, `Expected ${expectedCode}, got ${e && e.code}: ${e && e.message}`);
    return e;
  }
  throw new Error(`Expected rejection with code "${expectedCode}"`);
}

test("1. Partner submits own KYC: raw data strictly in partnerPrivate, masked only in partners, full Aadhaar never stored, zero sensitive audit logs", async () => {
  const db = makeDb({});
  const deps = makeDeps(db);
  const res = await kyc.handleSubmitPartnerKyc(validRegistrationPayload("ptrUser1"), makeCtx("ptrUser1"), deps);
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.verificationStatus, "pending");
  assert.strictEqual(res.kyc.panMasked, "••••999Z");
  assert.strictEqual(res.kyc.aadhaarMasked, "••••7777");
  assert.strictEqual(res.kyc.bankMasked, "••••7890");

  const pubDoc = db.col("partners").ptrUser1;
  const privDoc = db.col("partnerPrivate").ptrUser1;
  const appDoc = db.col("partnerApplications").ptrUser1;

  // Public partner doc MUST NOT hold any raw KYC/bank/DOB/document paths
  for (const rawKey of ["panNumber", "aadhaarLast4", "aadhaarNumber", "gstNumber", "ownerDob", "bankName", "bankAccountName", "bankAccountNumber", "bankIfsc", "bankUpi", "bankDetails", "aadhaarUrl", "panUrl", "documents"]) {
    assert.strictEqual(pubDoc[rawKey], undefined, `partners/{uid} must not contain raw field ${rawKey}`);
  }
  assert.strictEqual(pubDoc.kycStoredInPrivate, true);
  assert.strictEqual(pubDoc.verificationStatus, "pending");
  assert.strictEqual(appDoc.documents, undefined, "partnerApplications summary must not carry raw Storage paths");
  assert.strictEqual(appDoc.hasDocuments, true);

  // Private doc holds normalized raw fields (NEVER full 12-digit Aadhaar)
  assert.strictEqual(privDoc.aadhaarNumber, undefined, "Full 12-digit Aadhaar must NEVER be stored");
  assert.strictEqual(privDoc.aadhaarLast4, TEST_AADHAAR_4);
  assert.strictEqual(privDoc.panNumber, TEST_PAN);
  assert.strictEqual(privDoc.gstNumber, TEST_GST);
  assert.strictEqual(privDoc.ownerDob, TEST_DOB);
  assert.strictEqual(privDoc.bankDetails.accountNumber, TEST_ACCT);
  assert.strictEqual(privDoc.bankDetails.ifsc, TEST_IFSC);
  assert.strictEqual(privDoc.documents.aadhaar, "partner-docs/ptrUser1/aadhaar");

  // Audit log & logger contain ZERO sensitive values
  assertNoSensitiveValues(JSON.stringify(db.col("partnerAuditLogs")), "partnerAuditLogs");
  assertNoSensitiveValues(JSON.stringify(deps.logs), "logger");
});

test("2. Cross-UID submission, update, and summary read are strictly denied", async () => {
  const db = makeDb({});
  const deps = makeDeps(db);
  await expectCode(
    kyc.handleSubmitPartnerKyc(Object.assign(validRegistrationPayload("ptrUser2"), { uid: "ptrUser2" }), makeCtx("ptrUser1"), deps),
    "permission-denied"
  );
  await kyc.handleSubmitPartnerKyc(validRegistrationPayload("ptrUser2"), makeCtx("ptrUser2"), deps);
  await expectCode(
    kyc.handleUpdatePartnerKycDetails({ uid: "ptrUser2", city: "Mysuru" }, makeCtx("ptrUser1"), deps),
    "permission-denied"
  );
  await expectCode(
    kyc.handleGetOwnPartnerKycSummary({ uid: "ptrUser2" }, makeCtx("ptrUser1"), deps),
    "permission-denied"
  );
  await expectCode(
    kyc.handleSubmitPartnerKyc(validRegistrationPayload("ptrUser1"), {}, deps),
    "unauthenticated"
  );
});

test("3. Privilege escalation, unknown fields, and cross-UID / external Storage paths are rejected", async () => {
  const db = makeDb({});
  const deps = makeDeps(db);
  for (const field of ["role", "verificationStatus", "walletBalance", "partnerId", "commissionConfig", "reviewedBy"]) {
    const p = Object.assign(validRegistrationPayload("ptrEsc1"), { [field]: "hacked" });
    await expectCode(kyc.handleSubmitPartnerKyc(p, makeCtx("ptrEsc1"), deps), "permission-denied");
  }
  const badUnknown = Object.assign(validRegistrationPayload("ptrEsc1"), { unexpectedKey: 123 });
  await expectCode(kyc.handleSubmitPartnerKyc(badUnknown, makeCtx("ptrEsc1"), deps), "invalid-argument");

  const crossDoc = validRegistrationPayload("ptrEsc1");
  crossDoc.documents.pan = "partner-docs/otherVictim/pan";
  await expectCode(kyc.handleSubmitPartnerKyc(crossDoc, makeCtx("ptrEsc1"), deps), "permission-denied");

  const httpDoc = validRegistrationPayload("ptrEsc1");
  httpDoc.documents.aadhaar = "https://evil.example/fake.png";
  await expectCode(kyc.handleSubmitPartnerKyc(httpDoc, makeCtx("ptrEsc1"), deps), "invalid-argument");
});

test("4. Missing and malformed KYC/bank/age/agreement fields are rejected", async () => {
  const db = makeDb({});
  const deps = makeDeps(db);
  const cases = [
    (p) => { p.agreementAccepted = false; },
    (p) => { p.panNumber = "BADPAN"; },
    (p) => { p.gstNumber = "INVALIDGST"; },
    (p) => { p.aadhaarNumber = "12345"; },
    (p) => { p.ownerDob = "2015-01-01"; },
    (p) => { p.bankDetails.ifsc = "BAD123"; },
    (p) => { p.bankDetails.accountNumber = "1234"; },
    (p) => { p.bankDetails.upiId = "not-a-upi"; },
    (p) => { p.ownerPhone = "12345"; }
  ];
  for (const mutate of cases) {
    const p = validRegistrationPayload("ptrBad1");
    mutate(p);
    await expectCode(kyc.handleSubmitPartnerKyc(p, makeCtx("ptrBad1"), deps), "invalid-argument");
  }
});

test("5. Partner profile update writes raw bank/doc paths only to partnerPrivate & returns masked summary only", async () => {
  const db = makeDb({});
  const deps = makeDeps(db);
  await kyc.handleSubmitPartnerKyc(validRegistrationPayload("ptrUpd1"), makeCtx("ptrUpd1"), deps);

  const updRes = await kyc.handleUpdatePartnerKycDetails({
    city: "Bengaluru",
    bankDetails: { bankName: "New Test Bank", accountHolderName: "Test Partner", accountNumber: "999900001122", ifsc: "TEST0009999" },
    documents: { pan: "partners/ptrUpd1/kyc/pan_123.pdf" }
  }, makeCtx("ptrUpd1"), deps);

  assert.strictEqual(updRes.ok, true);
  assert.strictEqual(updRes.kyc.bankMasked, "••••1122");
  assert.strictEqual(db.col("partners").ptrUpd1.bankDetails, undefined);
  assert.strictEqual(db.col("partners").ptrUpd1.panUrl, undefined);
  assert.strictEqual(db.col("partnerPrivate").ptrUpd1.bankDetails.accountNumber, "999900001122");
  assert.strictEqual(db.col("partnerPrivate").ptrUpd1.documents.pan, "partners/ptrUpd1/kyc/pan_123.pdf");

  const sum = await kyc.handleGetOwnPartnerKycSummary({}, makeCtx("ptrUpd1"), deps);
  assert.strictEqual(sum.found, true);
  assert.strictEqual(sum.kyc.bankMasked, "••••1122");
  assertNoSensitiveValues(JSON.stringify(sum), "getOwnPartnerKycSummary");
});

test("6. Approved partner cannot reset status via submitPartnerKyc; suspended user blocked", async () => {
  const db = makeDb({
    users: { ptrSusp1: { role: "partner", accountStatus: "suspended" } },
    partners: { ptrApp1: { uid: "ptrApp1", verificationStatus: "approved" } }
  });
  const deps = makeDeps(db);
  await expectCode(kyc.handleSubmitPartnerKyc(validRegistrationPayload("ptrApp1"), makeCtx("ptrApp1"), deps), "failed-precondition");
  await expectCode(kyc.handleSubmitPartnerKyc(validRegistrationPayload("ptrSusp1"), makeCtx("ptrSusp1"), deps), "permission-denied");
  await expectCode(kyc.handleUpdatePartnerKycDetails({ city: "X" }, makeCtx("ptrSusp1"), deps), "permission-denied");
});

test("7. adminGetPartnerKyc: unauthorized roles denied; verified admin succeeds & logs zero-PII audit entry", async () => {
  const db = makeDb({});
  const deps = makeDeps(db);
  await kyc.handleSubmitPartnerKyc(validRegistrationPayload("ptrRev1"), makeCtx("ptrRev1"), deps);

  // Unauthenticated, customer, driver, advisor, partner, rogue unverified admin claim ALL denied
  await expectCode(kyc.handleAdminGetPartnerKyc({ uid: "ptrRev1" }, {}, deps), "unauthenticated");
  await expectCode(kyc.handleAdminGetPartnerKyc({ uid: "ptrRev1" }, makeCtx("cust1", "customer"), deps), "permission-denied");
  await expectCode(kyc.handleAdminGetPartnerKyc({ uid: "ptrRev1" }, makeCtx("drv1", "driver"), deps), "permission-denied");
  await expectCode(kyc.handleAdminGetPartnerKyc({ uid: "ptrRev1" }, makeCtx("adv1", "advisor"), deps), "permission-denied");
  await expectCode(kyc.handleAdminGetPartnerKyc({ uid: "ptrRev1" }, makeCtx("ptrRev1", "partner"), deps), "permission-denied");
  await expectCode(kyc.handleAdminGetPartnerKyc({ uid: "ptrRev1" }, makeCtx("rogue1", "admin", { email_verified: false }), deps), "permission-denied");

  // Authorized verified admin succeeds
  const out = await kyc.handleAdminGetPartnerKyc({ uid: "ptrRev1" }, makeCtx("admin1", "admin"), deps);
  assert.strictEqual(out.ok, true);
  assert.strictEqual(out.legacyFallback, false);
  assert.strictEqual(out.panNumber, TEST_PAN);
  assert.strictEqual(out.bankDetails.accountNumber, TEST_ACCT);

  const auditEntries = Object.values(db.col("partnerAuditLogs")).filter((l) => l.action === "admin_viewed_partner_kyc");
  assert.strictEqual(auditEntries.length, 1);
  assertNoSensitiveValues(JSON.stringify(auditEntries), "admin view audit log");

  // handleListPartners includePrivateDocId also audits admin access without logging sensitive values
  await partnerMgmt.handleListPartners(
    { includePrivateDocId: "ptrRev1" },
    makeCtx("admin1", "admin"),
    Object.assign({}, deps, { staffRole: async () => "admin" })
  );
  const allViewAudits = Object.values(db.col("partnerAuditLogs")).filter((l) => l.action === "admin_viewed_partner_kyc");
  assert.strictEqual(allViewAudits.length, 2);
  assertNoSensitiveValues(JSON.stringify(allViewAudits), "listPartners audit log");
});

test("8. Existing partner-review approval works cleanly on B-11 partner shape (no raw KYC in partners/{uid})", async () => {
  const db = makeDb({});
  const deps = makeDeps(db);
  await kyc.handleSubmitPartnerKyc(validRegistrationPayload("ptrOk1"), makeCtx("ptrOk1"), deps);
  const rev = await partnerReview.handleReview(
    { uid: "ptrOk1", decision: "approve" },
    makeCtx("admin1", "admin"),
    { db, isAdmin: deps.isAdmin, serverTimestamp: deps.serverTimestamp, now: deps.now, notify: async () => {}, logger: deps.logger }
  );
  assert.strictEqual(rev.approved, true);
  assert.strictEqual(db.col("partners").ptrOk1.verificationStatus, "approved");
  assert.strictEqual(db.col("partners").ptrOk1.panNumber, undefined);
});

test("9. Backfill script: dry-run makes 0 writes, apply is idempotent & non-destructive, preserves newer partnerPrivate, verify checks parity, zero PII logged", async () => {
  const db = makeDb({
    partners: {
      legacy1: {
        uid: "legacy1",
        ownerName: "Legacy Partner",
        aadhaarLast4: TEST_AADHAAR_4,
        panNumber: TEST_PAN,
        bankName: "Legacy Bank",
        bankAccountName: "Legacy Partner",
        bankAccountNumber: TEST_ACCT,
        bankIfsc: TEST_IFSC,
        bankUpi: TEST_UPI,
        documents: { aadhaar: "partner-docs/legacy1/aadhaar", pan: "partner-docs/legacy1/pan" }
      },
      conflict1: {
        uid: "conflict1",
        panNumber: "OLDXX0000A"
      }
    },
    partnerPrivate: {
      conflict1: {
        uid: "conflict1",
        panNumber: "NEWXX1111B"
      }
    }
  });
  const lines = [];
  const log = (m) => lines.push(m);

  // Dry run
  const dry = await backfill.run({ db, apply: false, log });
  assert.strictEqual(dry.withLegacySensitiveFields, 2);
  assert.strictEqual(dry.toBackfill, 1);
  assert.strictEqual(dry.alreadyMigrated, 1);
  assert.strictEqual(db.col("partnerPrivate").legacy1, undefined, "dry run must not write");

  // Apply
  const app1 = await backfill.run({ db, apply: true, log });
  assert.strictEqual(app1.applied, 1);
  assert.strictEqual(db.col("partnerPrivate").legacy1.panNumber, TEST_PAN);
  assert.strictEqual(db.col("partnerPrivate").legacy1.bankDetails.accountNumber, TEST_ACCT);
  assert.strictEqual(db.col("partnerPrivate").conflict1.panNumber, "NEWXX1111B", "newer partnerPrivate must be preserved");
  assert.strictEqual(db.col("partners").legacy1.panNumber, TEST_PAN, "legacy fields must NOT be deleted in Phase 1");
  assert.strictEqual(db.col("partners").legacy1.kycStoredInPrivate, true);
  assert.strictEqual(db.col("partners").legacy1.panMasked, "••••999Z");

  // Idempotent second apply
  const app2 = await backfill.run({ db, apply: true, log });
  assert.strictEqual(app2.toBackfill, 0);
  assert.strictEqual(app2.applied, 0);

  // Verify parity detects mismatch on conflict1 and passes on legacy1
  const ver = await backfill.run({ db, verify: true, log });
  assert.strictEqual(ver.verifiedOk, 1);
  assert.strictEqual(ver.verifyFailed, 1);

  // ZERO sensitive values anywhere in migration logs or audit doc
  assertNoSensitiveValues(lines.join("\n"), "backfill console logs");
  assertNoSensitiveValues(JSON.stringify(db.col("partnerAuditLogs")), "backfill audit log");
});

test("10. UI wiring: partner-register.html, partner.js, and admin.html use B-11 callables (no direct browser KYC writes/reads)", () => {
  const pub = (f) => fs.readFileSync(path.join(__dirname, "..", "..", "public", f), "utf8");
  const reg = pub("partner-register.html");
  assert.ok(reg.includes("firebase-functions-compat.js"), "partner-register.html must load firebase-functions-compat.js");
  assert.ok(reg.includes("submitPartnerKyc"), "partner-register.html must call submitPartnerKyc");
  assert.ok(!/db\.collection\('partners'\)\.doc\(uid\)\.set/.test(reg), "partner-register.html must not write partners directly");
  assert.ok(!/db\.collection\('partnerApplications'\)\.doc\(uid\)\.set/.test(reg), "partner-register.html must not write partnerApplications directly");

  const prof = pub("partner-profile.html");
  assert.ok(prof.includes("firebase-functions-compat.js"), "partner-profile.html must load firebase-functions-compat.js");

  const pj = pub("partner.js");
  assert.ok(pj.includes("updatePartnerKycDetails") && pj.includes("getOwnPartnerKycSummary"));
  assert.ok(!/collection\("partners"\)\.doc\(PZ\.uid\)\.update\(\{[\s\S]{0,400}bankDetails:/.test(pj), "partner.js must not write raw bankDetails to partners");

  const adm = pub("admin.html");
  assert.ok(adm.includes("adminGetPartnerKyc"), "admin.html must use audited adminGetPartnerKyc callable");
  assert.ok(!/docLink\(d\.aadhaar,"Aadhaar"\)/.test(adm), "admin.html partner list must not render direct KYC doc paths before audited fetch");
});

test("11. SR-02: Partial bank update with blank or omitted upiId preserves existing UPI ID", async () => {
  const db = makeDb({});
  const deps = makeDeps(db);
  await kyc.handleSubmitPartnerKyc(validRegistrationPayload("ptrUpi1"), makeCtx("ptrUpi1"), deps);
  await kyc.handleUpdatePartnerKycDetails({
    bankDetails: { bankName: "Updated Bank", accountHolderName: "Test Partner", accountNumber: "888877776666", ifsc: "TEST0008888", upiId: "" }
  }, makeCtx("ptrUpi1"), deps);
  assert.strictEqual(db.col("partnerPrivate").ptrUpi1.bankDetails.accountNumber, "888877776666");
  assert.strictEqual(db.col("partnerPrivate").ptrUpi1.bankDetails.upiId, TEST_UPI, "blank upiId must never wipe stored UPI");

  const pj = fs.readFileSync(path.join(__dirname, "..", "..", "public", "partner.js"), "utf8");
  assert.ok(pj.includes("var bankPatch = {};"), "partner.js must build sparse bank patch");
});

test("12. SR-03/04/05: Backfill minimizes legacy aadhaarNumber, requires transaction, validates CLI args, and warns on conflicts", async () => {
  // CLI arg checks
  assert.strictEqual(backfill.parseCliArgs([]).ok, false);
  assert.strictEqual(backfill.parseCliArgs(["--project", "--apply"]).ok, false);
  assert.strictEqual(backfill.parseCliArgs(["--project", "bad"]).ok, false);
  assert.strictEqual(backfill.parseCliArgs(["--project", "packzen-e7539", "--project", "other-proj-1"]).ok, false);
  assert.strictEqual(backfill.parseCliArgs(["--project", "packzen-e7539", "--verify", "--apply"]).ok, false);
  assert.strictEqual(backfill.parseCliArgs(["--project", "packzen-e7539", "--apply"]).ok, false, "prod --apply must require --confirm-production");
  assert.strictEqual(backfill.parseCliArgs(["--project=packzen-e7539", "--apply", "--confirm-production=packzen-e7539"]).ok, true);
  assert.strictEqual(backfill.parseCliArgs(["--project", "packzen-e7539"]).ok, true, "prod dry-run allowed without confirm flag");

  // Legacy raw 12-digit aadhaarNumber minimization + conflict detection
  const db = makeDb({
    partners: {
      legRawAad: { uid: "legRawAad", aadhaarNumber: TEST_AADHAAR_12, panNumber: TEST_PAN },
      confDoc: { uid: "confDoc", panNumber: "OLDXX0000A" }
    },
    partnerPrivate: {
      confDoc: { uid: "confDoc", panNumber: "NEWXX1111B", extraField: "keep-me" }
    }
  });
  const lines = [];
  const dry = await backfill.run({ db, apply: false, log: (m) => lines.push(m) });
  assert.strictEqual(dry.legacyAadhaarNumberDetected, 1);
  assert.strictEqual(dry.conflicts, 1);
  assert.ok(lines.some((l) => l.includes("conflict on [panNumber]")));
  assertNoSensitiveValues(lines.join("\n"), "SR-03/05 dry-run logs");

  const app = await backfill.run({ db, apply: true, log: (m) => lines.push(m) });
  assert.strictEqual(app.applied, 1);
  assert.strictEqual(db.col("partnerPrivate").legRawAad.aadhaarNumber, undefined, "raw 12-digit aadhaarNumber must NEVER enter partnerPrivate");
  assert.strictEqual(db.col("partnerPrivate").legRawAad.aadhaarLast4, TEST_AADHAAR_4);
  assert.strictEqual(db.col("partnerPrivate").confDoc.panNumber, "NEWXX1111B");
  assert.strictEqual(db.col("partnerPrivate").confDoc.extraField, "keep-me");
  const ver = await backfill.run({ db, verify: true, log: (m) => lines.push(m) });
  assert.strictEqual(ver.verifiedOk, 1);
  assert.strictEqual(ver.verifyFailed, 1);
  assertNoSensitiveValues(lines.join("\n"), "SR-03/04/05 apply+verify logs");

  // Refuse unsafe non-transactional apply on both legacy docs
  const noTxDb = { collection: db.collection };
  const noTxRes = await backfill.run({ db: noTxDb, apply: true, log: () => {} });
  assert.strictEqual(noTxRes.errors, 2);
  assert.strictEqual(noTxRes.applied, 0);
});

test("13. SR-06/07/09: Resubmit preserves wallet/rating/createdAt, admin KYC read fails closed on audit error, and read rate limits apply", async () => {
  const db = makeDb({});
  const deps = makeDeps(db);
  await kyc.handleSubmitPartnerKyc(validRegistrationPayload("ptrResub1"), makeCtx("ptrResub1"), deps);
  db.col("partners").ptrResub1.walletBalance = 450;
  db.col("partners").ptrResub1.averageRating = 4.8;
  db.col("partners").ptrResub1.createdAt = "ORIG_PUB_TS";
  db.col("partnerPrivate").ptrResub1.createdAt = "ORIG_PRIV_TS";

  await kyc.handleSubmitPartnerKyc(validRegistrationPayload("ptrResub1"), makeCtx("ptrResub1"), deps);
  assert.strictEqual(db.col("partners").ptrResub1.walletBalance, 450);
  assert.strictEqual(db.col("partners").ptrResub1.averageRating, 4.8);
  assert.strictEqual(db.col("partners").ptrResub1.createdAt, "ORIG_PUB_TS");
  assert.strictEqual(db.col("partnerPrivate").ptrResub1.createdAt, "ORIG_PRIV_TS");

  // Fail closed when partnerAuditLogs write throws on admin reads
  const failAuditDb = makeDb(clone(db._store));
  const origCollection = failAuditDb.collection.bind(failAuditDb);
  failAuditDb.collection = (n) => {
    if (n === "partnerAuditLogs") {
      return { doc: () => ({ set: async () => { throw new Error("audit_down"); } }) };
    }
    return origCollection(n);
  };
  await expectCode(
    kyc.handleAdminGetPartnerKyc({ uid: "ptrResub1" }, makeCtx("admin1", "admin"), makeDeps(failAuditDb)),
    "internal"
  );
  await expectCode(
    partnerMgmt.handleListPartners(
      { includePrivateDocId: "ptrResub1" },
      makeCtx("admin1", "admin"),
      Object.assign({}, makeDeps(failAuditDb), { staffRole: async () => "admin" })
    ),
    "internal"
  );

  // Rate limiting enforced on read callables
  const rlOps = [];
  const rlBlockDeps = makeDeps(db, {
    rateLimit: async (_uid, _ctx, op) => { rlOps.push(op); return { ok: false }; }
  });
  await expectCode(kyc.handleGetOwnPartnerKycSummary({}, makeCtx("ptrResub1"), rlBlockDeps), "resource-exhausted");
  await expectCode(kyc.handleAdminGetPartnerKyc({ uid: "ptrResub1" }, makeCtx("admin1", "admin"), rlBlockDeps), "resource-exhausted");
  assert.deepStrictEqual(rlOps, ["getOwnPartnerKycSummary", "adminGetPartnerKyc"]);
});

test("14. SR-08/09/D-03: Tightened file accept/MIME checks, Auth retry reuse, no prod bucket fallback, and legacy partner.js ignored", () => {
  const pub = (f) => fs.readFileSync(path.join(__dirname, "..", "..", "public", f), "utf8");
  const reg = pub("partner-register.html");
  assert.ok(!/accept="image\/\*/.test(reg), "partner-register.html must not use wildcard image/* accept");
  assert.ok(reg.includes("allowedMimes"), "partner-register.html must validate MIME types client-side");
  assert.ok(reg.includes("auth.currentUser.email.toLowerCase() === email.toLowerCase()"), "partner-register.html must reuse same-email session on retry");

  const pj = pub("partner.js");
  assert.ok(!/accept="image\/\*/.test(pj), "partner.js must not use wildcard image/* accept");
  assert.ok(pj.includes("allowedTypes"), "partner.js must validate MIME types before upload");

  const pzSt = pub("pz-storage.js");
  assert.ok(!pzSt.includes('"packzen-e7539.firebasestorage.app"'), "pz-storage.js must fail closed rather than falling back to prod bucket");

  const fbJson = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "..", "firebase.json"), "utf8"));
  assert.ok(fbJson.hosting.ignore.includes("js/dashboards/partner.js"), "firebase.json hosting.ignore must exclude legacy D-03 partner.js");
});

(async () => {
  let pass = 0, fail = 0;
  for (const t of tests) {
    try {
      await t.fn();
      pass++;
      console.log("  PASS  " + t.name);
    } catch (e) {
      fail++;
      console.error("  FAIL  " + t.name + "\n        " + (e && e.stack ? e.stack.split("\n").slice(0, 3).join(" | ") : e));
    }
  }
  console.log(`\npartner-kyc: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
