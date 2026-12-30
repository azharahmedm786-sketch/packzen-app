/**
 * PackZen 3.0 — B-02 Bulk Partner Claim Sync & Zero-Lockout Session Refresh Tests
 *   node test/sync-partner-claims.test.js
 *
 * Covers:
 *   - Approved existing partner, approved dual partner+driver, driver-only user
 *   - Rejected, suspended, revoked, incomplete/deleted, missing Auth user
 *   - Preservation of unrelated custom claims & zero blanket revokeRefreshTokens
 *   - Cursor pagination (pageSize=2 across 5 records)
 *   - Partial failure (transient retry + permanent failure continuation + --only-uids retry)
 *   - Idempotency & --verify mode
 *   - CLI validation & production --confirm-production guard
 *   - Cached legacy JWT transition in handleGetPartnerPortalSummary (non-permanent, driver still blocked)
 *   - Client ensureClaimsSynced() loop protection, expired/suspended sign-out, driver preservation
 *   - Unrelated custom claim preservation in auth-rbac syncUserClaims & zero sensitive log output
 */
"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const syncScript = require("../../scripts/sync-partner-claims.js");
const authRbac = require("../auth-rbac.js");
const partnerMgmt = require("../partner-management.js");

const clone = (o) => JSON.parse(JSON.stringify(o));

function makeDb(seed) {
  const store = {};
  for (const [k, v] of Object.entries(seed || {})) store[k] = clone(v);
  const col = (n) => (store[n] = store[n] || {});
  let seq = 0;

  function makeCol(n) {
    const queryFrom = (afterId, lim) => ({
      orderBy: () => queryFrom(afterId, lim),
      limit: (k) => queryFrom(afterId, k),
      startAfter: (docSnap) => queryFrom(docSnap.id, lim),
      get: async () => {
        let ids = Object.keys(col(n)).sort();
        if (afterId) ids = ids.filter((id) => id > afterId);
        if (typeof lim === "number") ids = ids.slice(0, lim);
        return {
          docs: ids.map((id) => ({ id, exists: true, data: () => clone(col(n)[id]) })),
          empty: ids.length === 0
        };
      }
    });
    return Object.assign(queryFrom(null, null), {
      doc: (id) => {
        const docId = id || ("auto_" + (++seq));
        return {
          id: docId,
          get: async () => ({
            exists: Object.prototype.hasOwnProperty.call(col(n), docId),
            id: docId,
            data: () => clone(col(n)[docId])
          }),
          set: async (d, opts) => {
            col(n)[docId] = (opts && opts.merge && col(n)[docId])
              ? Object.assign({}, col(n)[docId], clone(d))
              : clone(d);
          }
        };
      },
      where: (field, op, val) => ({
        limit: (k) => ({
          get: async () => {
            const ids = Object.keys(col(n)).filter((id) => op === "==" && col(n)[id][field] === val).slice(0, k);
            return { docs: ids.map((id) => ({ id, data: () => clone(col(n)[id]) })), empty: ids.length === 0 };
          }
        })
      })
    });
  }

  return { _store: store, col, collection: (n) => makeCol(n) };
}

function makeAuth(seedUsers, opts = {}) {
  const users = clone(seedUsers || {});
  const calls = { set: [], revoked: [] };
  let transientHits = 0;
  return {
    users,
    calls,
    async getUser(uid) {
      if (!users[uid]) {
        const e = new Error("User not found");
        e.code = "auth/user-not-found";
        throw e;
      }
      return clone(users[uid]);
    },
    async setCustomUserClaims(uid, claims) {
      if (opts.transientUid === uid && transientHits === 0) {
        transientHits++;
        const e = new Error("Internal transient error");
        e.code = "auth/internal-error";
        throw e;
      }
      if (opts.failUid === uid) {
        const e = new Error("Insufficient permission");
        e.code = "auth/insufficient-permission";
        throw e;
      }
      calls.set.push({ uid, claims: clone(claims) });
      users[uid].customClaims = clone(claims);
    },
    async revokeRefreshTokens(uid) {
      calls.revoked.push(uid);
      throw new Error("revokeRefreshTokens must NEVER be called during bulk claim sync!");
    }
  };
}

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

test("1. CLI validation & production confirmation guard", () => {
  assert.strictEqual(syncScript.parseCliArgs([]).ok, false);
  assert.strictEqual(syncScript.parseCliArgs(["--project", "--apply"]).ok, false);
  assert.strictEqual(syncScript.parseCliArgs(["--project", "packzen-e7539", "--verify", "--apply"]).ok, false);
  assert.strictEqual(syncScript.parseCliArgs(["--project", "packzen-e7539", "--apply"]).ok, false);
  assert.strictEqual(syncScript.parseCliArgs(["--project=packzen-e7539"]).ok, true);
  assert.strictEqual(syncScript.parseCliArgs(["--project=packzen-e7539", "--apply", "--confirm-production=packzen-e7539"]).ok, true);
  assert.strictEqual(syncScript.parseCliArgs(["--project=packzen-e7539", "--apply", "--confirm-production=packzen-e7539", "--only-uids=uid_one,uid_two"]).ok, true);
  assert.strictEqual(syncScript.parseCliArgs(["--project=packzen-e7539", "--only-uids=bad uid"]).ok, false);
  assert.strictEqual(syncScript.parseCliArgs(["--project=packzen-e7539", "--page-size=999"]).ok, false);
});

test("2. Eligible/ineligible matrix, unrelated claim preservation, driver independence & zero blanket token revocation", async () => {
  const db = makeDb({
    partners: {
      ptr_ok: { uid: "ptr_ok", verificationStatus: "approved", partnerStatus: "active", active: true, panNumber: "DUMMY_PAN_NEVER_LOG" },
      ptr_dual: { uid: "ptr_dual", verificationStatus: "approved", partnerStatus: "active", active: true },
      ptr_rej: { uid: "ptr_rej", verificationStatus: "rejected", partnerStatus: "rejected" },
      ptr_susp: { uid: "ptr_susp", verificationStatus: "approved", partnerStatus: "suspended", active: true },
      ptr_rev: { uid: "ptr_rev", verificationStatus: "approved", partnerStatus: "active", active: true, partnerAccessRevoked: true },
      ptr_usr_rev: { uid: "ptr_usr_rev", verificationStatus: "approved", partnerStatus: "active", active: true },
      ptr_incomp: { uid: "ptr_incomp" },
      ptr_deleted: { uid: "ptr_deleted", verificationStatus: "approved", deleted: true },
      ptr_no_auth: { uid: "ptr_no_auth", verificationStatus: "approved", partnerStatus: "active", active: true },
      bad_uid: { uid: "x" }
    },
    users: {
      ptr_ok: { role: "partner" },
      ptr_dual: { role: "driver" },
      ptr_rej: { role: "partner" },
      ptr_susp: { role: "driver" },
      ptr_rev: { role: "driver" },
      ptr_usr_rev: { role: "driver", partnerAccessRevoked: true },
      drv_only: { role: "driver" }
    },
    driverProfiles: {
      ptr_dual: { status: "active" },
      drv_only: { status: "active" }
    }
  });
  const auth = makeAuth({
    ptr_ok: { uid: "ptr_ok", email: "p1@example.com", emailVerified: true, customClaims: { role: "partner", claimVersion: 2, betaRegion: "blr" } },
    ptr_dual: { uid: "ptr_dual", email: "d1@example.com", emailVerified: true, customClaims: { role: "driver", claimVersion: 2, customTag: "fleet" } },
    ptr_rej: { uid: "ptr_rej", email: "r1@example.com", emailVerified: true, customClaims: { role: "partner", partnerApproved: true, claimVersion: 2 } },
    ptr_susp: { uid: "ptr_susp", email: "s1@example.com", emailVerified: true, customClaims: { role: "driver", partnerApproved: true, claimVersion: 2 } },
    ptr_rev: { uid: "ptr_rev", email: "v1@example.com", emailVerified: true, customClaims: { role: "driver", partnerApproved: true, claimVersion: 2 } },
    ptr_usr_rev: { uid: "ptr_usr_rev", email: "uv1@example.com", emailVerified: true, customClaims: { role: "driver", partnerApproved: true, claimVersion: 2 } },
    ptr_incomp: { uid: "ptr_incomp", email: "i1@example.com", emailVerified: true, customClaims: { role: "partner", partnerApproved: true } },
    ptr_deleted: { uid: "ptr_deleted", email: "dl@example.com", emailVerified: true, customClaims: { role: "partner", partnerApproved: true } },
    drv_only: { uid: "drv_only", email: "drv@example.com", emailVerified: true, customClaims: { role: "driver", claimVersion: 2 } }
  });
  const logs = [];
  const log = (m) => logs.push(m);

  // Dry run: 0 writes
  const dry = await syncScript.run({ db, auth, apply: false, pageSize: 2, sleep: async () => {}, log });
  assert.strictEqual(auth.calls.set.length, 0);
  assert.strictEqual(dry.eligible, 2);
  assert.strictEqual(dry.skippedMissingAuth, 1);
  assert.strictEqual(dry.skippedIncomplete, 1);
  assert.strictEqual(dry.toGrant, 2);
  assert.strictEqual(dry.toRevoke, 6);

  // Apply (paginated pageSize=2)
  const app = await syncScript.run({ db, auth, apply: true, pageSize: 2, sleep: async () => {}, log });
  assert.strictEqual(app.applied, 8);
  assert.strictEqual(app.failed, 0);
  assert.strictEqual(auth.calls.revoked.length, 0, "must never blanket-revoke refresh tokens");

  // Verify claims outcomes
  assert.deepStrictEqual(auth.users.ptr_ok.customClaims, { role: "partner", partnerApproved: true, accountStatus: "active", suspended: false, claimVersion: 3, betaRegion: "blr" });
  assert.deepStrictEqual(auth.users.ptr_dual.customClaims, { role: "driver", partnerApproved: true, accountStatus: "active", suspended: false, claimVersion: 3, customTag: "fleet" });
  assert.strictEqual(auth.users.ptr_rej.customClaims.partnerApproved, false);
  assert.strictEqual(auth.users.ptr_susp.customClaims.partnerApproved, false);
  assert.strictEqual(auth.users.ptr_susp.customClaims.suspended, true);
  assert.strictEqual(auth.users.ptr_rev.customClaims.partnerApproved, false);
  assert.strictEqual(auth.users.ptr_rev.customClaims.role, "driver", "driver role preserved independently of partner revocation");
  assert.strictEqual(auth.users.ptr_usr_rev.customClaims.partnerApproved, false);
  assert.strictEqual(auth.users.ptr_incomp.customClaims.partnerApproved, false);
  assert.strictEqual(auth.users.ptr_deleted.customClaims.partnerApproved, false);
  // Driver-only user was never touched
  assert.strictEqual(auth.users.drv_only.customClaims.claimVersion, 2);
  assert.strictEqual(auth.users.drv_only.customClaims.partnerApproved, undefined);

  // Idempotent second apply -> 0 Auth writes
  const before = auth.calls.set.length;
  const app2 = await syncScript.run({ db, auth, apply: true, pageSize: 2, sleep: async () => {}, log });
  assert.strictEqual(auth.calls.set.length, before);
  assert.strictEqual(app2.applied, 0);
  assert.strictEqual(app2.alreadySynced, 8);

  // Verify mode passes cleanly
  const ver = await syncScript.run({ db, auth, verify: true, pageSize: 2, sleep: async () => {}, log });
  assert.strictEqual(ver.verifyFailed, 0);
  assert.strictEqual(ver.verifiedOk, 8);

  // Zero sensitive values in logs or audit
  const dump = logs.join("\n") + JSON.stringify(db.col("securityAuditLogs"));
  assert.ok(!dump.includes("DUMMY_PAN_NEVER_LOG"));
  assert.ok(!dump.includes("@example.com"));
});

test("3. Partial failure: transient retry succeeds, permanent failure recorded, --only-uids retries cleanly", async () => {
  const db = makeDb({
    partners: {
      uid_a_ok: { uid: "uid_a_ok", verificationStatus: "approved", partnerStatus: "active", active: true },
      uid_b_retry: { uid: "uid_b_retry", verificationStatus: "approved", partnerStatus: "active", active: true },
      uid_c_fail: { uid: "uid_c_fail", verificationStatus: "approved", partnerStatus: "active", active: true }
    }
  });
  const auth = makeAuth({
    uid_a_ok: { uid: "uid_a_ok", email: "a@example.com", emailVerified: true, customClaims: { role: "partner" } },
    uid_b_retry: { uid: "uid_b_retry", email: "b@example.com", emailVerified: true, customClaims: { role: "partner" } },
    uid_c_fail: { uid: "uid_c_fail", email: "c@example.com", emailVerified: true, customClaims: { role: "partner" } }
  }, { transientUid: "uid_b_retry", failUid: "uid_c_fail" });

  const res = await syncScript.run({ db, auth, apply: true, sleep: async () => {}, log: () => {} });
  assert.strictEqual(res.applied, 2);
  assert.strictEqual(res.failed, 1);
  assert.deepStrictEqual(res.failedUids, ["uid_c_fail"]);
  assert.strictEqual(auth.users.uid_b_retry.customClaims.partnerApproved, true);

  // Retry only failed UID once underlying issue resolves
  const authFixed = makeAuth(auth.users);
  const retry = await syncScript.run({ db, auth: authFixed, apply: true, onlyUids: ["uid_c_fail"], sleep: async () => {}, log: () => {} });
  assert.strictEqual(retry.scanned, 1);
  assert.strictEqual(retry.applied, 1);
  assert.strictEqual(authFixed.users.uid_c_fail.customClaims.partnerApproved, true);
});

test("4. Task 2 zero-lockout transition in handleGetPartnerPortalSummary (non-permanent, driver-only still blocked)", async () => {
  const db = makeDb({
    partners: {
      p_legacy: { uid: "p_legacy", partnerId: "PZP-2026-000010", verificationStatus: "approved", partnerStatus: "active", active: true },
      p_rev: { uid: "p_rev", verificationStatus: "approved", partnerStatus: "active", active: true, partnerAccessRevoked: true },
      p_drv: { uid: "p_drv", verificationStatus: "approved", partnerStatus: "active", active: true }
    },
    users: {
      p_legacy: { role: "partner" },
      p_rev: { role: "partner" },
      p_drv: { role: "driver" }
    }
  });
  const logs = [];
  const deps = { db, isAdmin: async () => false, logger: { info: (m, d) => logs.push({ m, d }) } };

  // Legacy claimVersion:2 partner-only (partnerApproved undefined) -> ALLOWED with claimsNeedRefresh:true
  const okLeg = await partnerMgmt.handleGetPartnerPortalSummary({}, { auth: { uid: "p_legacy", token: { role: "partner", claimVersion: 2 } } }, deps);
  assert.strictEqual(okLeg.found, true);
  assert.strictEqual(okLeg.claimsNeedRefresh, true);
  assert.ok(logs.some((l) => l.m === "partner_portal_legacy_claim_transition"));

  // Explicitly revoked partner / partnerApproved:false -> DENIED
  let errRev = null;
  try { await partnerMgmt.handleGetPartnerPortalSummary({}, { auth: { uid: "p_rev", token: { role: "partner", claimVersion: 2 } } }, deps); } catch (e) { errRev = e; }
  assert.strictEqual(errRev && errRev.code, "permission-denied");
  let errFalse = null;
  try { await partnerMgmt.handleGetPartnerPortalSummary({}, { auth: { uid: "p_legacy", token: { role: "partner", claimVersion: 2, partnerApproved: false } } }, deps); } catch (e) { errFalse = e; }
  assert.strictEqual(errFalse && errFalse.code, "permission-denied");

  // Spoofed claimVersion:3 without partnerApproved:true -> DENIED
  let errV3 = null;
  try { await partnerMgmt.handleGetPartnerPortalSummary({}, { auth: { uid: "p_legacy", token: { role: "partner", claimVersion: 3 } } }, deps); } catch (e) { errV3 = e; }
  assert.strictEqual(errV3 && errV3.code, "permission-denied");

  // Driver-only (even claimVersion:2) -> STILL STRICTLY DENIED
  let errDrv = null;
  try { await partnerMgmt.handleGetPartnerPortalSummary({}, { auth: { uid: "p_drv", token: { role: "driver", claimVersion: 2 } } }, deps); } catch (e) { errDrv = e; }
  assert.strictEqual(errDrv && errDrv.code, "permission-denied");
});

test("5. auth-rbac syncUserClaims preserves unrelated custom claims & ignores client-supplied role/partnerApproved", async () => {
  const db = makeDb({
    partners: { u_keep: { uid: "u_keep", verificationStatus: "approved", partnerStatus: "active", active: true } },
    users: { u_keep: { role: "driver" } }
  });
  const auth = makeAuth({
    u_keep: { uid: "u_keep", email: "keep@example.com", emailVerified: true, customClaims: { role: "driver", featureFlag: "on" } }
  });
  const res = await authRbac.syncUserClaims({ firestore: () => db, auth: () => auth }, "u_keep");
  assert.strictEqual(res.claims.role, "driver");
  assert.strictEqual(res.claims.partnerApproved, true);
  assert.strictEqual(res.claims.claimVersion, 3);
  assert.strictEqual(res.claims.featureFlag, "on");
});

test("6. Client ensureClaimsSynced(): fresh no-op, stale single refresh, loop prevention, expired/suspended sign-out, driver preserved", async () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "..", "public", "firebase-config.js"), "utf8");

  function loadClient({ initialClaims, refreshedClaims, syncErr, tokenErr }) {
    let syncCalls = 0;
    let forceTokenCalls = 0;
    let signOuts = 0;
    const store = {};
    const fakeUser = {
      uid: "u_cli_1",
      email: "cli@example.com",
      emailVerified: true,
      async getIdTokenResult(force) {
        if (tokenErr) throw tokenErr;
        if (force) { forceTokenCalls++; return { claims: refreshedClaims || initialClaims }; }
        return { claims: initialClaims };
      }
    };
    const sandbox = {
      location: { hostname: "packzenblr.in" },
      sessionStorage: { getItem: (k) => store[k] || null, setItem: (k, v) => { store[k] = v; } },
      console: { log() {}, warn() {}, error() {} },
      window: null,
      firebase: {
        apps: [{}],
        app: () => ({
          functions: () => ({
            httpsCallable: (name) => async (payload) => {
              assert.strictEqual(name, "adminManageRoles");
              assert.strictEqual(payload.op, "syncMyClaims");
              syncCalls++;
              if (syncErr) throw syncErr;
              return { data: { ok: true, claims: refreshedClaims } };
            }
          })
        }),
        auth: () => ({ currentUser: fakeUser, async signOut() { signOuts++; } }),
        firestore: () => ({}),
        storage: () => ({}),
        functions: () => ({})
      },
      PackZenEnv: { getEnvironment: () => "production", getFirebaseConfig: () => ({ projectId: "packzen-e7539", apiKey: "k", authDomain: "d", storageBucket: "b" }) }
    };
    sandbox.window = sandbox;
    vm.runInNewContext(src, sandbox);
    return { api: sandbox.window.PackZenAuth, stats: () => ({ syncCalls, forceTokenCalls, signOuts }) };
  }

  // 6a. Fresh v3 JWT -> zero callable calls, zero forced refreshes
  const fresh = loadClient({ initialClaims: { role: "driver", partnerApproved: true, claimVersion: 3 } });
  const rFresh = await fresh.api.ensureClaimsSynced();
  assert.strictEqual(rFresh.ok, true);
  assert.strictEqual(rFresh.refreshed, false);
  assert.strictEqual(fresh.stats().syncCalls, 0);

  // 6b. Stale v2 JWT -> refreshes ONCE, second call skips (no refresh loop)
  const stale = loadClient({
    initialClaims: { role: "driver", claimVersion: 2 },
    refreshedClaims: { role: "driver", partnerApproved: true, claimVersion: 3 }
  });
  const r1 = await stale.api.ensureClaimsSynced();
  const r2 = await stale.api.ensureClaimsSynced();
  assert.strictEqual(r1.refreshed, true);
  assert.strictEqual(stale.stats().syncCalls, 1);
  assert.strictEqual(stale.stats().forceTokenCalls, 1);
  // 2nd call still sees initialClaims mocked, yet sessionStorage blocks a loop!
  assert.strictEqual(r2.skipped, "already_attempted");

  // 6c. Driver-only stays signed in after sync
  const drvOnly = loadClient({
    initialClaims: { role: "driver", claimVersion: 2 },
    refreshedClaims: { role: "driver", partnerApproved: false, claimVersion: 3 }
  });
  const rDrv = await drvOnly.api.ensureClaimsSynced();
  assert.strictEqual(rDrv.ok, true);
  assert.strictEqual(drvOnly.stats().signOuts, 0);

  // 6d. Suspended account signs out cleanly
  const susp = loadClient({ initialClaims: { role: "partner", suspended: true, claimVersion: 3 } });
  const rSusp = await susp.api.ensureClaimsSynced();
  assert.strictEqual(rSusp.suspended, true);
  assert.strictEqual(susp.stats().signOuts, 1);

  // 6e. Expired / revoked session signs out cleanly
  const expErr = Object.assign(new Error("revoked"), { code: "auth/id-token-revoked" });
  const exp = loadClient({ initialClaims: { role: "partner" }, tokenErr: expErr });
  const rExp = await exp.api.ensureClaimsSynced();
  assert.strictEqual(rExp.signedOut, true);
  assert.strictEqual(exp.stats().signOuts, 1);
});

test("7. All 5 active partner portal pages (PZ_PORTAL_PAGES) load firebase-functions-compat.js so ensureClaimsSynced() runs on landing", () => {
  const pages = [
    "partner-support.html",
    "partner-profile.html",
    "partner-settings.html",
    "partner-earnings.html",
    "partner-crew-app.html"
  ];
  for (const page of pages) {
    const html = fs.readFileSync(path.join(__dirname, "..", "..", "public", page), "utf8");
    assert.ok(html.includes("firebase-functions-compat.js"), `${page} must load firebase-functions-compat.js for claim refresh`);
  }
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
  console.log(`\nsync-partner-claims: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
