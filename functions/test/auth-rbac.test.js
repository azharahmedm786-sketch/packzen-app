/**
 * PackZen — Centralized RBAC, Custom Claims, Suspension & Endpoint Security Tests
 */
"use strict";

const assert = require("assert");
const authRbac = require("../auth-rbac");
const digital = require("../digital-projects");
const completionOtp = require("../completion-otp");
const balance = require("../balance");
const workflow = require("../workflow-engine");
const { handleCreateBalanceOrder } = require("../balance-payment");
const { handleCreateServiceOrder } = require("../catalog-payment");
const team = require("../team");

function createMockEnv() {
  const cols = {
    users: {},
    partners: {},
    driverProfiles: {},
    projects: {},
    bookings: {},
    bookingSecrets: {},
    securityAuditLogs: {},
    workflow_history: {},
  };
  const authUsers = {};
  const revokedUids = [];
  let seq = 1;

  function makeDocRef(colName, id) {
    return {
      id,
      collection: (sub) => makeCol(`${colName}/${id}/${sub}`),
      async get() {
        const d = (cols[colName] || {})[id];
        return { exists: d !== undefined, id, data: () => (d ? Object.assign({}, d) : undefined) };
      },
      async set(data, opts) {
        cols[colName] = cols[colName] || {};
        if (opts && opts.merge && cols[colName][id]) {
          cols[colName][id] = Object.assign({}, cols[colName][id], data);
        } else {
          cols[colName][id] = Object.assign({}, data);
        }
      },
      async update(patch) {
        cols[colName] = cols[colName] || {};
        if (!cols[colName][id]) throw new Error("NOT_FOUND");
        cols[colName][id] = Object.assign({}, cols[colName][id], patch);
      },
    };
  }

  function makeCol(colName) {
    return {
      doc: (id) => makeDocRef(colName, id || `auto_${seq++}`),
      async add(data) {
        const id = `auto_${seq++}`;
        cols[colName] = cols[colName] || {};
        cols[colName][id] = Object.assign({}, data);
        return { id };
      },
      orderBy: () => ({
        limit: (n) => ({
          async get() {
            const docs = Object.entries(cols[colName] || {}).slice(0, n).map(([id, d]) => ({ id, data: () => d }));
            return { docs };
          },
        }),
      }),
      where: (field, op, val) => ({
        limit: (n) => ({
          async get() {
            const list = Object.entries(cols[colName] || {}).filter(([, d]) => {
              if (op === "in" && Array.isArray(val)) return val.includes(d[field]);
              if (op === "==") return d[field] === val;
              return true;
            }).slice(0, n).map(([id, d]) => ({ id, data: () => d }));
            return { docs: list };
          },
        }),
      }),
      limit: (n) => ({
        async get() {
          const docs = Object.entries(cols[colName] || {}).slice(0, n).map(([id, d]) => ({ id, data: () => d }));
          return { docs };
        },
      }),
    };
  }

  const db = {
    _cols: cols,
    collection: (name) => makeCol(name),
    async runTransaction(fn) {
      const tx = {
        get: (ref) => ref.get(),
        set: (ref, data, opts) => ref.set(data, opts),
        update: (ref, patch) => ref.update(patch),
      };
      return fn(tx);
    },
  };

  const auth = {
    _users: authUsers,
    _revoked: revokedUids,
    async getUser(uid) {
      if (!authUsers[uid]) throw new Error("auth/user-not-found");
      return authUsers[uid];
    },
    async setCustomUserClaims(uid, claims) {
      authUsers[uid] = authUsers[uid] || { uid, customClaims: {} };
      authUsers[uid].customClaims = claims;
    },
    async updateUser(uid, patch) {
      authUsers[uid] = Object.assign(authUsers[uid] || { uid }, patch);
    },
    async revokeRefreshTokens(uid) {
      revokedUids.push(uid);
    },
  };

  return { db, auth, cols, authUsers, revokedUids };
}

async function run() {
  let pass = 0;
  const ok = (name) => { pass++; console.log("  PASS ", name); };
  const rejects = async (fn, codePart) => {
    let threw = false;
    try { await fn(); } catch (e) {
      threw = true;
      if (codePart) {
        const txt = String((e && (e.code || e.message)) || "");
        assert.ok(txt.includes(codePart), `Expected error containing '${codePart}', got '${txt}'`);
      }
    }
    assert.ok(threw, "Expected rejection for " + codePart);
  };

  console.log("\n--- PACKZEN CENTRALIZED RBAC & AUTH SECURITY TESTS ---\n");
  const env = createMockEnv();
  const { db, auth, cols, authUsers } = env;

  cols.users.owner_1 = { role: "admin", email: "azharahmedm786@gmail.com" };
  authUsers.owner_1 = { uid: "owner_1", email: "azharahmedm786@gmail.com", emailVerified: true, disabled: false };

  cols.users.admin_claimed = { role: "admin", email: "opsadmin@packzenblr.in" };
  authUsers.admin_claimed = { uid: "admin_claimed", email: "opsadmin@packzenblr.in", emailVerified: true, disabled: false };

  cols.users.rogue_doc_admin = { role: "admin", email: "attacker@example.com" };
  authUsers.rogue_doc_admin = { uid: "rogue_doc_admin", email: "attacker@example.com", emailVerified: true, disabled: false };

  cols.users.adv_1 = { role: "advisor", email: "adv@packzenblr.in" };
  authUsers.adv_1 = { uid: "adv_1", email: "adv@packzenblr.in", emailVerified: true, disabled: false };

  cols.users.drv_active = { role: "driver", email: "drv1@packzenblr.in" };
  cols.driverProfiles.drv_active = { status: "active" };
  authUsers.drv_active = { uid: "drv_active", email: "drv1@packzenblr.in", emailVerified: true, disabled: false };

  cols.users.drv_suspended = { role: "driver", email: "drv2@packzenblr.in" };
  cols.driverProfiles.drv_suspended = { status: "suspended" };
  authUsers.drv_suspended = { uid: "drv_suspended", email: "drv2@packzenblr.in", emailVerified: false, disabled: false };

  cols.users.cust_attacker = { role: "customer", phone: "9900001111", phoneVerified: false };
  authUsers.cust_attacker = { uid: "cust_attacker", email: "atk@example.com", emailVerified: true, disabled: false };

  cols.users.cust_victim = { role: "customer", phone: "9900001111", phoneVerified: true };
  cols.projects.proj_v1 = { projectId: "PZD-1", phone: "9900001111", clientPhone: "9900001111", email: "victim@example.com", businessName: "Victim Co", amount: 15000 };

  // 1. Rogue Firestore-only role:admin without custom claim MUST NOT become admin or advisor
  const rogueId = await authRbac.resolveCallerIdentity(db, { auth: { uid: "rogue_doc_admin", token: { email: "attacker@example.com", email_verified: true } } });
  assert.strictEqual(rogueId.isAdmin, false);
  assert.strictEqual(rogueId.isSuperAdmin, false);
  assert.strictEqual(rogueId.isAdvisor, false);
  ok("Rogue users/{uid}.role='admin' without verified custom claim denied admin & advisor privileges");

  // 2. Super Admin vs Admin hierarchy & claim resolution
  const ownerId = await authRbac.resolveCallerIdentity(db, { auth: { uid: "owner_1", token: { email: "azharahmedm786@gmail.com", email_verified: true } } });
  assert.strictEqual(ownerId.isSuperAdmin, true);
  assert.strictEqual(ownerId.isAdmin, true);

  const subAdminCtx = { auth: { uid: "admin_claimed", token: { email: "opsadmin@packzenblr.in", email_verified: true, role: "admin", accountStatus: "active" } } };
  const subAdminId = await authRbac.resolveCallerIdentity(db, subAdminCtx);
  assert.strictEqual(subAdminId.isAdmin, true);
  assert.strictEqual(subAdminId.isSuperAdmin, false);

  const unverifiedAdminCtx = { auth: { uid: "admin_claimed", token: { email: "opsadmin@packzenblr.in", email_verified: false, role: "admin" } } };
  assert.strictEqual(await authRbac.isCallerAdmin(db, unverifiedAdminCtx), false);
  ok("Super Admin vs Admin separation and verified-email requirement enforced");

  // 3. Only Super Admin can assign/change roles; regular Admin blocked from setRole
  const rbacDeps = { db, auth, now: () => 1760000000000, serverTimestamp: () => 1760000000000 };
  await rejects(() => authRbac.handleManageRoles({ op: "setRole", uid: "advisor1", role: "admin", reason: "promote" }, subAdminCtx, rbacDeps), "permission-denied");
  cols.users.advisor1 = cols.users.adv_1;
  authUsers.advisor1 = Object.assign({}, authUsers.adv_1, { uid: "advisor1" });
  const ownerCtx = { auth: { uid: "owner_1", token: { email: "azharahmedm786@gmail.com", email_verified: true, role: "super_admin" } } };
  const promoted = await authRbac.handleManageRoles({ op: "setRole", uid: "advisor1", role: "admin", reason: "Promoted ops manager" }, ownerCtx, rbacDeps);
  assert.strictEqual(promoted.role, "admin");
  assert.strictEqual(authUsers.advisor1.customClaims.role, "admin");
  assert.ok(Object.values(cols.securityAuditLogs).some((l) => l.action === "role_changed" && l.targetUid === "advisor1" && l.newRole === "admin"));
  ok("Role assignment strictly limited to super_admin with custom claims sync & immutable audit log");

  // 4. Account suspension & reactivation + token revocation
  await rejects(() => authRbac.handleManageRoles({ op: "suspendAccount", uid: "owner_1", reason: "malicious attempt" }, subAdminCtx, rbacDeps), "permission-denied");
  const suspRes = await authRbac.handleManageRoles({ op: "suspendAccount", uid: "drv_active", reason: "Policy violation" }, subAdminCtx, rbacDeps);
  assert.strictEqual(suspRes.accountStatus, "suspended");
  assert.strictEqual(authUsers.drv_active.disabled, true);
  assert.strictEqual(authUsers.drv_active.customClaims.suspended, true);
  assert.strictEqual(cols.driverProfiles.drv_active.status, "suspended");
  assert.ok(env.revokedUids.includes("drv_active"));

  // Suspended driver blocked even if context still holds old token claim
  const suspendedCtx = { auth: { uid: "drv_active", token: { role: "driver", accountStatus: "active" } } };
  assert.strictEqual(await authRbac.isCallerDriver(db, suspendedCtx), false);
  await rejects(() => authRbac.handleManageRoles({ op: "syncMyClaims" }, suspendedCtx, rbacDeps), "permission-denied");

  // Reactivation restores driver access and logs event
  const reactRes = await authRbac.handleManageRoles({ op: "reactivateAccount", uid: "drv_active", reason: "Cleared review" }, subAdminCtx, rbacDeps);
  assert.strictEqual(reactRes.accountStatus, "active");
  assert.strictEqual(cols.driverProfiles.drv_active.status, "active");
  assert.strictEqual(await authRbac.isCallerDriver(db, suspendedCtx), true);
  ok("Account suspension revokes tokens, blocks access immediately, and logs suspend/reactivate");

  // 5. Suspended driver blocked from driver runtime handlers (OTP & Balance Collection)
  cols.bookings.bk_drv = { status: "transit", driverUid: "drv_suspended", balanceDue: 500, paid: 0, total: 500 };
  const drvSuspDeps = {
    db, now: () => 1760000000000, serverTimestamp: () => "TS", pepper: "secret-pepper-32-bytes-minimum-len",
    isAdmin: (ctx) => authRbac.isCallerAdmin(db, ctx),
    isDriver: (ctx) => authRbac.isCallerDriver(db, ctx),
  };
  await rejects(() => completionOtp.handleSendOtp({ bookingId: "bk_drv" }, { auth: { uid: "drv_suspended", token: { role: "driver" } } }, drvSuspDeps), "permission-denied");
  await rejects(() => balance.handleRecordCollection({ bookingId: "bk_drv", amount: 500, method: "cash", requestId: "req_cash_1234" }, { auth: { uid: "drv_suspended", token: { role: "driver" } } }, drvSuspDeps), "permission-denied");
  ok("Suspended driverProfile blocked from completion OTP & balance collection");

  // 6. getCustomerDigitalProjects IDOR blocked when users/{uid}.phone is unverified
  const atkView = await digital.getCustomerDigitalProjects(db, {}, { auth: { uid: "cust_attacker", token: { email: "atk@example.com", email_verified: true } } });
  assert.strictEqual(atkView.projects.length, 0);
  const victimView = await digital.getCustomerDigitalProjects(db, {}, { auth: { uid: "cust_victim", token: { email: "other@example.com", email_verified: true } } });
  assert.strictEqual(victimView.projects.length, 1);
  ok("getCustomerDigitalProjects blocks unverified phone IDOR while preserving phoneVerified owner access");

  // 7. Suspended customer blocked from createBalanceOrder, getCompletionOtp, createServiceOrder & digital project views
  cols.users.cust_susp = { role: "customer", accountStatus: "suspended", disabled: true };
  cols.bookings.bk_susp = { customerUid: "cust_susp", status: "transit", balanceDue: 1000 };
  await rejects(() => handleCreateBalanceOrder({ bookingId: "bk_susp", requestId: "req_bal_1234" }, { auth: { uid: "cust_susp", token: {} } }, { db }), "permission-denied");
  await rejects(() => completionOtp.handleGetOtp({ bookingId: "bk_susp" }, { auth: { uid: "cust_susp", token: {} } }, drvSuspDeps), "permission-denied");
  const svcSuspRes = await handleCreateServiceOrder(
    { headers: { authorization: "Bearer valid_tok" }, body: { requestId: "req_svc_1234" } },
    { db, verifyIdToken: async () => ({ uid: "cust_susp", email: "cs@example.com", email_verified: true }), logger: console }
  );
  assert.strictEqual(svcSuspRes.status, 403);
  await rejects(() => digital.getCustomerDigitalProjects(db, {}, { auth: { uid: "cust_susp", token: {} } }), "PERMISSION_DENIED");
  ok("Suspended customer blocked from balance orders, OTP retrieval, service orders & digital project views");

  // 7b. Regular admin & advisor blocked from super_admin staff management (team.handleStaff)
  const superOnlyDeps = {
    db, auth, now: () => 1760000000000, serverTimestamp: () => 1760000000000,
    isAdmin: (ctx) => authRbac.isCallerAdmin(db, ctx),
    isSuperAdmin: (ctx) => authRbac.isCallerSuperAdmin(db, ctx),
  };
  await rejects(() => team.handleStaff({ op: "list" }, subAdminCtx, superOnlyDeps), "permission-denied");
  await rejects(() => team.handleStaff({ op: "list" }, { auth: { uid: "adv_1", token: { role: "advisor" } } }, superOnlyDeps), "permission-denied");
  const ownerTeam = await team.handleStaff({ op: "list" }, ownerCtx, superOnlyDeps);
  assert.ok(Array.isArray(ownerTeam.staff));
  ok("Super Admin required for adminManageStaff when isSuperAdmin guard is active");

  // 8. workflow-engine no longer treats raw unprivileged token.email as admin
  await rejects(() => workflow.transitionWorkflowStage(db, {
    division: "logistics", entityType: "booking", entityId: "bk_drv",
    fromStage: "confirmed", toStage: "completed", overrideReason: "Attempting bypass"
  }, { auth: { uid: "cust_victim", token: { email: "victim@example.com" } } }), "PERMISSION_DENIED");
  ok("workflow-engine rejects unprivileged account override even when token.email is set");

  console.log(`\nauth-rbac: ${pass} passed, 0 failed`);
}

run().catch((e) => {
  console.error("FAIL:", e);
  process.exit(1);
});
