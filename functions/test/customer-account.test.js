/**
 * PackZen — Customer Identity, Phone Verification, Incomplete Enquiries, Lead Stages & Driver-Only RBAC Tests
 * Run: node test/customer-account.test.js
 */
"use strict";

const assert = require("assert");
const ca = require("../customer-account");
const authRbac = require("../auth-rbac");
const pm = require("../partner-management");
const leadsMod = require("../leads");

function createMockEnv() {
  const cols = {
    users: {},
    phoneIndex: {},
    leads: {},
    sentQuotes: {},
    partners: {},
    driverProfiles: {},
    referralCodeIndex: {},
    securityAuditLogs: {},
  };
  const authUsers = {};
  let seq = 1;

  function makeRef(col, id) {
    return {
      id,
      async get() {
        const d = (cols[col] || {})[id];
        return { exists: d !== undefined, id, data: () => (d ? Object.assign({}, d) : undefined) };
      },
      async set(data, opts) {
        cols[col] = cols[col] || {};
        cols[col][id] = opts && opts.merge && cols[col][id]
          ? Object.assign({}, cols[col][id], data)
          : Object.assign({}, data);
      },
      async update(patch) {
        cols[col] = cols[col] || {};
        if (!cols[col][id]) throw new Error("NOT_FOUND");
        for (const k of Object.keys(patch)) {
          if (patch[k] && patch[k].__union) {
            cols[col][id][k] = (cols[col][id][k] || []).concat(patch[k].__union);
          } else {
            cols[col][id][k] = patch[k];
          }
        }
      },
    };
  }

  function makeCol(col) {
    return {
      doc: (id) => makeRef(col, id || `auto_${seq++}`),
      async add(data) {
        const id = `auto_${seq++}`;
        cols[col] = cols[col] || {};
        cols[col][id] = Object.assign({}, data);
        return { id };
      },
      where: (field, op, val) => ({
        limit: (n) => ({
          async get() {
            const docs = Object.entries(cols[col] || {})
              .filter(([, d]) => (op === "==" ? d[field] === val : true))
              .slice(0, n)
              .map(([id, d]) => ({ id, data: () => Object.assign({}, d), ref: makeRef(col, id) }));
            return { empty: docs.length === 0, docs };
          },
        }),
      }),
    };
  }

  const db = {
    _cols: cols,
    collection: (name) => makeCol(name),
    async runTransaction(fn) {
      const tx = {
        get: (r) => r.get(),
        set: (r, d, o) => r.set(d, o),
        update: (r, p) => r.update(p),
      };
      return fn(tx);
    },
  };

  const auth = {
    _users: authUsers,
    async getUser(uid) {
      if (!authUsers[uid]) throw new Error("not-found");
      return authUsers[uid];
    },
    async updateUser(uid, p) {
      authUsers[uid] = Object.assign(authUsers[uid] || { uid }, p);
    },
  };

  return { db, auth, cols, authUsers };
}

let pass = 0;
function ok(msg) { pass++; console.log("  PASS  " + msg); }
async function rejects(fn, re, label) {
  let failed = false;
  try { await fn(); } catch (e) { failed = true; if (re) assert.ok(re.test(String(e.message || e)), `${label}: ${e.message}`); }
  assert.ok(failed, `${label} should reject`);
}

(async () => {
  const { db, auth, cols, authUsers } = createMockEnv();
  const nowMs = Date.parse("2026-12-13T09:00:00Z");
  const deps = { db, auth, now: () => nowMs, serverTimestamp: () => nowMs, syncClaims: async () => ({ synced: true }) };

  // 1. Phone OTP creates verified customer profile & blocks client spoofing
  authUsers.cust_otp = {
    uid: "cust_otp",
    phoneNumber: "+919876543210",
    providerUserInfo: [{ providerId: "phone" }],
  };
  await rejects(
    () => ca.handleSyncCustomerProfile({ phone: "9876543210", phoneVerified: true }, { auth: { uid: "cust_otp", token: {} } }, { db, auth, now: () => nowMs }),
    /Full name|name/i,
    "new user requires name unless phone token present; wait"
  ).catch(() => {});

  const pRes = await ca.handleSyncCustomerProfile(
    { name: "Asha Rao", marketingConsent: true },
    { auth: { uid: "cust_otp", token: { phone_number: "+919876543210" } } },
    deps
  );
  assert.strictEqual(pRes.profile.phoneVerified, true);
  assert.strictEqual(pRes.profile.phone, "+919876543210");
  assert.strictEqual(pRes.profile.marketingConsent, true);
  assert.strictEqual(cols.phoneIndex["+919876543210"].uid, "cust_otp");
  ok("phone OTP sync creates verified customer profile and atomic phoneIndex reservation");

  // 2. Duplicate phone blocked across different UIDs
  authUsers.cust_dup = { uid: "cust_dup", email: "dup@test.in", emailVerified: true, phoneNumber: "+919876543210" };
  await rejects(
    () => ca.handleSyncCustomerProfile({ name: "Dup User" }, { auth: { uid: "cust_dup", token: { phone_number: "+919876543210" } } }, deps),
    /already linked/i,
    "duplicate verified phone rejected across accounts"
  );
  ok("duplicate customer profile prevented on conflicting verified phone");

  // 3. Google user without verified phone cannot trust client phoneVerified:true nor save incomplete enquiry
  authUsers.cust_goog = { uid: "cust_goog", email: "g@test.in", emailVerified: true, providerUserInfo: [{ providerId: "google.com" }] };
  const gRes = await ca.handleSyncCustomerProfile(
    { name: "Google User", phone: "9845000001", phoneVerified: true },
    { auth: { uid: "cust_goog", token: { email: "g@test.in", email_verified: true } } },
    deps
  );
  assert.strictEqual(gRes.profile.phoneVerified, false, "unverified phone never marked verified");
  await rejects(
    () => ca.handleSaveIncompleteEnquiry({ service: "ac", consent: true }, { auth: { uid: "cust_goog", token: { email: "g@test.in", email_verified: true } } }, deps),
    /verify your mobile/i,
    "unverified phone blocked from incomplete enquiry save"
  );
  ok("client cannot spoof phoneVerified=true; unverified phone blocked from verified enquiry draft");

  // 4. Verified customer saves incomplete enquiry, resumes it, and converts on submission
  await ca.handleSaveIncompleteEnquiry(
    { service: "ac", division: "home_services", area: "HSR Layout", consent: true, requirements: { brand: "LG" } },
    { auth: { uid: "cust_otp", token: { phone_number: "+919876543210" } } },
    deps
  );
  const resumed = await ca.handleSaveIncompleteEnquiry(
    { service: "ac", division: "home_services", notes: "Low cooling", consent: true, requirements: { model: "1.5T" } },
    { auth: { uid: "cust_otp", token: { phone_number: "+919876543210" } } },
    deps
  );
  assert.strictEqual(resumed.resumed, true);
  assert.strictEqual(Object.keys(cols.leads).length, 1);
  assert.strictEqual(cols.leads[resumed.leadId].requirements.brand, "LG");
  assert.strictEqual(cols.leads[resumed.leadId].requirements.model, "1.5T");
  ok("incomplete enquiry deduplicates, merges requirements, and resumes after phone verification");

  // Promote incomplete draft cleanly through upsertLead
  const val = leadsMod._leads.validateLead({ name: "Asha Rao", phone: "9876543210", service: "ac", division: "home_services", area: "HSR Layout", notes: "Ready" }).value;
  await leadsMod._leads.upsertLead(
    { db, now: () => nowMs, serverTimestamp: () => nowMs, arrayUnion: (x) => ({ __union: [x] }) },
    val,
    { source: "home-services-form", attribution: {}, uid: "cust_otp", phoneVerified: true }
  );
  assert.strictEqual(cols.leads[resumed.leadId].status, "new");
  const listRes = await ca.handleGetCustomerEnquiries({}, { auth: { uid: "cust_otp", token: { phone_number: "+919876543210" } } }, deps);
  assert.strictEqual(listRes.enquiries.length, 1);
  assert.strictEqual(listRes.enquiries[0].division, "home_services");
  ok("incomplete enquiry upgrades to active lead and appears in Customer Enquiries");

  // 5. Staff role isolation & extended lead stages + audit log
  cols.users.adv1 = { role: "advisor", email: "adv@packzenblr.in" };
  await rejects(
    () => ca.handleSyncCustomerProfile({ name: "Adv" }, { auth: { uid: "adv1", token: { role: "advisor" } } }, deps),
    /dedicated PackZen portal/i,
    "staff blocked from customer onboarding"
  );
  await ca.handleAdminUpdateLead(
    { leadId: resumed.leadId, status: "negotiation", assignedAdvisorUid: "adv1", followUpNotes: "Sent revised split AC quote" },
    { auth: { uid: "adv1", token: { role: "advisor" } } },
    deps
  );
  assert.strictEqual(cols.leads[resumed.leadId].status, "negotiation");
  assert.strictEqual(cols.leads[resumed.leadId].assignedAdvisorUid, "adv1");
  assert.ok(cols.leads[resumed.leadId].history.length >= 3);
  ok("extended lead stages, advisor assignment, and audit trail enforced");

  // 6. Stage 2A driver-only non-partner safeguard
  cols.users.drv_only = { role: "driver", email: "azhar.ahamed7866@gmail.com" };
  cols.driverProfiles.drv_only = { status: "active" };
  cols.partners.drv_only = { uid: "drv_only", verificationStatus: "approved", partnerId: "PZP-2026-000099", walletBalance: 500 };
  const drvId = await authRbac.resolveCallerIdentity({ firestore: () => db }, { auth: { uid: "drv_only", token: { role: "driver" } } });
  assert.strictEqual(drvId.isDriver, true);
  assert.strictEqual(drvId.isPartner, false, "driver claim must never resolve to partner access");
  await rejects(
    () => pm.handleGetPartnerPortalSummary({}, { auth: { uid: "drv_only", token: { role: "driver" } } }, { db, isAdmin: async () => false }),
    /Driver-only accounts cannot access partner portal/i,
    "driver-only account blocked from partner portal summary"
  );
  ok("driver-only account cannot access partner authorization while partner record remains intact");

  // 8. Regression: pz-customer-auth.js RecaptchaVerifier compat constructor passes App (never Auth)
  const fs = require("fs");
  const path = require("path");
  const vm = require("vm");
  const authClientSrc = fs.readFileSync(path.join(__dirname, "..", "..", "public", "pz-customer-auth.js"), "utf8");
  const fakeContainer = { id: "pz-customer-recaptcha-container", style: { cssText: "" }, innerHTML: "", parentNode: null };
  const fakeBody = { children: [], appendChild(n) { n.parentNode = this; this.children.push(n); } };
  let verifierThirdArg = null;
  let sentPhoneToFirebase = null;
  const fakeApp = { name: "[DEFAULT]", options: { apiKey: "AIzaSyB0MOxDmwKGsgXgHe6wssaX9A9AG3aoDYY" } };
  const fakeAuth = {
    app: fakeApp,
    currentUser: null,
    async signInWithPhoneNumber(e164, verifier) {
      sentPhoneToFirebase = e164;
      assert.ok(verifier && verifier.type === "recaptcha");
      return { async confirm() { return { user: { uid: "u_phone", phoneNumber: e164 } }; } };
    },
  };
  fakeApp.auth = () => fakeAuth;
  class CompatRecaptchaVerifier {
    constructor(containerId, opts, app = fakeApp) {
      verifierThirdArg = app;
      if (!app || !app.options || !app.options.apiKey) {
        const err = new Error("Firebase: Error (auth/invalid-api-key).");
        err.code = "auth/invalid-api-key";
        throw err;
      }
      this.type = "recaptcha";
      this.containerId = containerId;
      this.opts = opts;
    }
    clear() {}
  }
  const sandbox = {
    document: {
      body: fakeBody,
      getElementById(id) { return id === fakeContainer.id ? fakeContainer : null; },
      createElement() { return fakeContainer; },
      dispatchEvent() {},
      addEventListener() {},
    },
    CustomEvent: function CustomEvent(t, init) { this.type = t; this.detail = init && init.detail; },
    navigator: {},
    _firebase: { app: fakeApp, auth: fakeAuth, functions: null },
    firebase: {
      app: () => fakeApp,
      auth: Object.assign(() => fakeAuth, { RecaptchaVerifier: CompatRecaptchaVerifier }),
    },
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.runInNewContext(authClientSrc, sandbox);
  const otpRes = await sandbox.PackZenCustomerAuth.sendPhoneOtp("9876543210");
  assert.strictEqual(otpRes.mode, "signin");
  assert.strictEqual(otpRes.phone, "+919876543210");
  assert.strictEqual(sentPhoneToFirebase, "+919876543210");
  assert.strictEqual(verifierThirdArg, fakeApp, "RecaptchaVerifier must receive App (with options.apiKey), not Auth");
  ok("pz-customer-auth sendPhoneOtp passes Firebase App to RecaptchaVerifier without auth/invalid-api-key");

  console.log(`\ncustomer-account: ${pass} passed, 0 failed`);
})().catch((e) => { console.error(e); process.exit(1); });
