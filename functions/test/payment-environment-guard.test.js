/**
 * functions/test/payment-environment-guard.test.js
 * -------------------------------------------------------------
 * PackZen 3.0 Phase 2B — Razorpay Environment Guard & Staging CORS Tests
 *
 * Verifies:
 *  1. Live Razorpay keys (rzp_live_*) are rejected in every non-production
 *     environment (staging, emulator, missing, conflicting project config).
 *  2. Test Razorpay keys (rzp_test_*) work in staging/emulator, and
 *     legitimate production behavior (packzen-e7539, non-emulator) is preserved.
 *  3. Missing or malformed keyId / keySecret fails closed.
 *  4. Zero credential/key exposure in logs or thrown error objects.
 *  5. All 7 Razorpay entrypoints (createRazorpayOrder, verifyRazorpayPayment,
 *     adminRefundPayment, createBalanceOrder, verifyBalancePayment,
 *     createServiceRazorpayOrder, verifyServiceRazorpayPayment) enforce the guard.
 *  6. Environment-gated CORS allows staging origins only in non-production
 *     and never broadens production CORS permissions.
 */
"use strict";

const assert = require("assert");
const { describe, it } = require("node:test");

const guard = require("../payment-environment-guard");
const corsPolicy = require("../cors-policy");

const FAKE_LIVE_KEY = "rzp_live_UnitTestFakeLiveKey99";
const FAKE_TEST_KEY = "rzp_test_UnitTestFakeTestKey99";
const FAKE_SECRET = "super_secret_unit_test_value_99";

function captureLogger() {
  const entries = [];
  const rec = (level) => (...args) => entries.push({ level, text: JSON.stringify(args) });
  return {
    entries,
    logger: { info: rec("info"), warn: rec("warn"), error: rec("error"), log: rec("log") },
  };
}

function assertNoSecretLeak(entries, err) {
  const combined = entries.map((e) => e.text).join("\n") + "\n" +
    JSON.stringify({ message: err.message, publicMessage: err.publicMessage, details: err.details });
  assert.ok(!combined.includes(FAKE_LIVE_KEY), "Must never log or expose live key ID");
  assert.ok(!combined.includes(FAKE_TEST_KEY), "Must never log or expose test key ID");
  assert.ok(!combined.includes(FAKE_SECRET), "Must never log or expose key secret");
  assert.ok(!combined.includes("UnitTestFake"), "Must never log or expose key substring");
}

function runExpressHandler(fn, { method = "POST", origin = "", body = {} } = {}) {
  return new Promise((resolve) => {
    const headers = {};
    if (origin) headers.origin = origin;
    const req = {
      method,
      headers,
      body,
      ip: "127.0.0.1",
      get: (h) => headers[String(h).toLowerCase()],
    };
    const resHeaders = {};
    const res = {
      statusCode: 200,
      setHeader(k, v) { resHeaders[String(k).toLowerCase()] = v; },
      getHeader(k) { return resHeaders[String(k).toLowerCase()]; },
      set(k, v) { resHeaders[String(k).toLowerCase()] = v; return this; },
      status(code) { this.statusCode = code; return this; },
      json(payload) { resolve({ status: this.statusCode, headers: resHeaders, body: payload }); },
      send(payload) { resolve({ status: this.statusCode, headers: resHeaders, body: payload }); },
      end(payload) { resolve({ status: this.statusCode, headers: resHeaders, body: payload }); },
    };
    fn(req, res);
  });
}

describe("PACKZEN 3.0 PHASE 2B — RAZORPAY ENVIRONMENT GUARD", () => {
  it("allows rzp_live_ in genuine production (packzen-e7539, non-emulator)", () => {
    const { logger } = captureLogger();
    const res = guard.assertRazorpayEnvironment(FAKE_LIVE_KEY, {
      env: { GCLOUD_PROJECT: "packzen-e7539" },
      logger,
    });
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.isProduction, true);
    assert.strictEqual(res.isLiveKey, true);
  });

  it("rejects rzp_live_ in staging (packzen-staging-3) without leaking credentials", () => {
    const { entries, logger } = captureLogger();
    let caught;
    assert.throws(() => {
      try {
        guard.assertRazorpayEnvironment(FAKE_LIVE_KEY, {
          env: { GCLOUD_PROJECT: "packzen-staging-3" },
          logger,
        });
      } catch (e) {
        caught = e;
        throw e;
      }
    }, guard.PaymentEnvironmentError);
    assert.strictEqual(caught.code, "LIVE_KEY_IN_NON_PRODUCTION");
    assert.strictEqual(caught.status, 503);
    assertNoSecretLeak(entries, caught);
  });

  it("rejects rzp_live_ when running in local emulator even if GCLOUD_PROJECT=packzen-e7539", () => {
    const { entries, logger } = captureLogger();
    let caught;
    assert.throws(() => {
      try {
        guard.assertRazorpayEnvironment(FAKE_LIVE_KEY, {
          env: { GCLOUD_PROJECT: "packzen-e7539", FUNCTIONS_EMULATOR: "true" },
          logger,
        });
      } catch (e) {
        caught = e;
        throw e;
      }
    }, guard.PaymentEnvironmentError);
    assert.strictEqual(caught.code, "LIVE_KEY_IN_NON_PRODUCTION");
    assertNoSecretLeak(entries, caught);
  });

  it("fails closed on rzp_live_ when project configuration is missing or ambiguous", () => {
    for (const env of [
      {},
      { GCLOUD_PROJECT: "packzen-e7539", FIREBASE_CONFIG: JSON.stringify({ projectId: "packzen-staging-3" }) },
      { GCLOUD_PROJECT: "packzen-e7539", GOOGLE_CLOUD_PROJECT: "other-proj" },
    ]) {
      const { entries, logger } = captureLogger();
      let caught;
      assert.throws(() => {
        try {
          guard.assertRazorpayEnvironment(FAKE_LIVE_KEY, { env, logger });
        } catch (e) {
          caught = e;
          throw e;
        }
      }, guard.PaymentEnvironmentError);
      assert.strictEqual(caught.code, "LIVE_KEY_IN_NON_PRODUCTION");
      assertNoSecretLeak(entries, caught);
    }
  });

  it("allows rzp_test_ in staging and emulator, and rejects rzp_test_ in production", () => {
    for (const env of [
      { GCLOUD_PROJECT: "packzen-staging-3" },
      { GCLOUD_PROJECT: "packzen-e7539", FUNCTIONS_EMULATOR: "true" },
      { FIREBASE_CONFIG: JSON.stringify({ projectId: "packzen-staging-3" }) },
    ]) {
      const res = guard.assertRazorpayEnvironment(FAKE_TEST_KEY, { env });
      assert.strictEqual(res.ok, true);
      assert.strictEqual(res.isTestKey, true);
      assert.strictEqual(res.isProduction, false);
    }
    const { entries, logger } = captureLogger();
    let caught;
    assert.throws(() => {
      try {
        guard.assertRazorpayEnvironment(FAKE_TEST_KEY, {
          env: { GCLOUD_PROJECT: "packzen-e7539" },
          logger,
        });
      } catch (e) {
        caught = e;
        throw e;
      }
    }, guard.PaymentEnvironmentError);
    assert.strictEqual(caught.code, "TEST_KEY_IN_PRODUCTION");
    assertNoSecretLeak(entries, caught);
  });

  it("fails closed when keyId or keySecret is missing or malformed", () => {
    for (const badKey of ["", "   ", null, undefined, "invalid_prefix_123"]) {
      const { entries, logger } = captureLogger();
      assert.throws(
        () => guard.assertRazorpayEnvironment(badKey, { env: { GCLOUD_PROJECT: "packzen-e7539" }, logger }),
        guard.PaymentEnvironmentError
      );
      assert.strictEqual(entries.some((e) => e.text.includes("payment_environment_blocked")), true);
    }

    const { entries, logger } = captureLogger();
    class FakeRazorpay {}
    assert.throws(
      () => guard.createGuardedRazorpay(FakeRazorpay, FAKE_TEST_KEY, "", { env: { GCLOUD_PROJECT: "packzen-staging-3" }, logger }),
      (e) => e instanceof guard.PaymentEnvironmentError && e.code === "MISSING_RAZORPAY_KEY_SECRET"
    );
    assert.ok(!entries.map((e) => e.text).join("\n").includes(FAKE_TEST_KEY));
  });

  it("blocks rzp_live_ across all 7 Cloud Function payment endpoints in staging", async () => {
    const prevEnv = {
      GCLOUD_PROJECT: process.env.GCLOUD_PROJECT,
      RAZORPAY_KEY_ID: process.env.RAZORPAY_KEY_ID,
      RAZORPAY_KEY_SECRET: process.env.RAZORPAY_KEY_SECRET,
    };
    process.env.GCLOUD_PROJECT = "packzen-staging-3";
    process.env.RAZORPAY_KEY_ID = FAKE_LIVE_KEY;
    process.env.RAZORPAY_KEY_SECRET = FAKE_SECRET;

    try {
      const idx = require("../index");
      const cat = require("../catalog-booking");

      for (const ep of [
        idx.createRazorpayOrder,
        idx.verifyRazorpayPayment,
        cat.createServiceRazorpayOrder,
        cat.verifyServiceRazorpayPayment,
      ]) {
        const res = await runExpressHandler(ep, {
          method: "POST",
          origin: "https://packzen-staging-3.web.app",
          body: {},
        });
        assert.strictEqual(res.status, 503);
        assert.strictEqual(res.body.success, false);
        assert.strictEqual(res.body.code, "payment_environment_error");
        assert.ok(!JSON.stringify(res.body).includes(FAKE_LIVE_KEY));
      }

      for (const callable of [idx.adminRefundPayment, idx.createBalanceOrder, idx.verifyBalancePayment]) {
        await assert.rejects(
          () => callable.run({}, { auth: { uid: "u1" } }),
          (e) => e && e.code === "failed-precondition" && !String(e.message).includes(FAKE_LIVE_KEY)
        );
      }
    } finally {
      for (const [k, v] of Object.entries(prevEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });
});

describe("PACKZEN 3.0 PHASE 2B — ENVIRONMENT-GATED STAGING CORS", () => {
  const STAGING_ORIGINS = [
    "https://packzen-staging-3.web.app",
    "https://packzen-staging-3.firebaseapp.com",
    "https://staging.packzenblr.in",
  ];

  it("rejects staging origins in production (packzen-e7539, non-emulator)", () => {
    const prodOpts = { env: { GCLOUD_PROJECT: "packzen-e7539" } };
    assert.strictEqual(corsPolicy.isCorsOriginAllowed("https://packzenblr.in", corsPolicy.PRODUCTION_PAYMENT_ORIGINS, prodOpts), true);
    assert.strictEqual(corsPolicy.isCorsOriginAllowed("https://www.packzenblr.in", corsPolicy.PRODUCTION_PAYMENT_ORIGINS, prodOpts), true);
    for (const stOrigin of STAGING_ORIGINS) {
      assert.strictEqual(corsPolicy.isCorsOriginAllowed(stOrigin, corsPolicy.PRODUCTION_PAYMENT_ORIGINS, prodOpts), false);
      assert.strictEqual(corsPolicy.isCorsOriginAllowed(stOrigin, corsPolicy.PRODUCTION_CONFIG_ORIGINS, prodOpts), false);
    }
    assert.strictEqual(corsPolicy.isCorsOriginAllowed("https://evil.com", corsPolicy.PRODUCTION_PAYMENT_ORIGINS, prodOpts), false);
    assert.strictEqual(corsPolicy.isCorsOriginAllowed("http://localhost:5000", corsPolicy.PRODUCTION_PAYMENT_ORIGINS, prodOpts), false);
    assert.strictEqual(corsPolicy.isCorsOriginAllowed("http://localhost:5000", corsPolicy.PRODUCTION_CONFIG_ORIGINS, prodOpts), false);
    assert.strictEqual(corsPolicy.isCorsOriginAllowed("http://127.0.0.1:5000", corsPolicy.PRODUCTION_CONFIG_ORIGINS, prodOpts), false);
  });

  it("allows staging origins in staging and emulator, and still rejects untrusted origins", () => {
    for (const env of [
      { GCLOUD_PROJECT: "packzen-staging-3" },
      { GCLOUD_PROJECT: "packzen-e7539", FUNCTIONS_EMULATOR: "true" },
    ]) {
      for (const stOrigin of STAGING_ORIGINS) {
        assert.strictEqual(corsPolicy.isCorsOriginAllowed(stOrigin, corsPolicy.PRODUCTION_PAYMENT_ORIGINS, { env }), true);
        assert.strictEqual(corsPolicy.isCorsOriginAllowed(stOrigin, corsPolicy.PRODUCTION_CONFIG_ORIGINS, { env }), true);
      }
      assert.strictEqual(corsPolicy.isCorsOriginAllowed("https://packzenblr.in", corsPolicy.PRODUCTION_PAYMENT_ORIGINS, { env }), true);
      assert.strictEqual(corsPolicy.isCorsOriginAllowed("http://localhost:5000", corsPolicy.PRODUCTION_PAYMENT_ORIGINS, { env }), true);
      assert.strictEqual(corsPolicy.isCorsOriginAllowed("http://127.0.0.1:5000", corsPolicy.PRODUCTION_CONFIG_ORIGINS, { env }), true);
      assert.strictEqual(corsPolicy.isCorsOriginAllowed("https://packzen-staging-3.web.app.evil.com", corsPolicy.PRODUCTION_PAYMENT_ORIGINS, { env }), false);
      assert.strictEqual(corsPolicy.isCorsOriginAllowed("http://packzen-staging-3.web.app", corsPolicy.PRODUCTION_PAYMENT_ORIGINS, { env }), false);
      assert.strictEqual(corsPolicy.isCorsOriginAllowed("", corsPolicy.PRODUCTION_PAYMENT_ORIGINS, { env }), false);
    }
  });

  it("enforces dynamic CORS headers on HTTP endpoints (OPTIONS & site-health)", async () => {
    const prevProj = process.env.GCLOUD_PROJECT;
    const idx = require("../index");
    const sh = require("../site-health");

    try {
      process.env.GCLOUD_PROJECT = "packzen-e7539";
      const prodRejected = await runExpressHandler(idx.createRazorpayOrder, {
        method: "OPTIONS",
        origin: "https://packzen-staging-3.web.app",
      });
      assert.strictEqual(prodRejected.status, 204);
      assert.strictEqual(prodRejected.headers["access-control-allow-origin"], undefined);

      process.env.GCLOUD_PROJECT = "packzen-staging-3";
      const stagingAllowed = await runExpressHandler(idx.createRazorpayOrder, {
        method: "OPTIONS",
        origin: "https://packzen-staging-3.web.app",
      });
      assert.strictEqual(stagingAllowed.status, 204);
      assert.strictEqual(stagingAllowed.headers["access-control-allow-origin"], "https://packzen-staging-3.web.app");

      const evilRejected = await runExpressHandler(idx.createRazorpayOrder, {
        method: "OPTIONS",
        origin: "https://attacker.example",
      });
      assert.strictEqual(evilRejected.status, 204);
      assert.strictEqual(evilRejected.headers["access-control-allow-origin"], undefined);

      const healthStaging = await runExpressHandler(sh.logClientError, {
        method: "OPTIONS",
        origin: "https://staging.packzenblr.in",
      });
      assert.strictEqual(healthStaging.status, 204);
      assert.strictEqual(healthStaging.headers["access-control-allow-origin"], "https://staging.packzenblr.in");

      process.env.GCLOUD_PROJECT = "packzen-e7539";
      const healthProdRejectsStaging = await runExpressHandler(sh.logClientError, {
        method: "OPTIONS",
        origin: "https://staging.packzenblr.in",
      });
      assert.strictEqual(healthProdRejectsStaging.status, 204);
      assert.strictEqual(healthProdRejectsStaging.headers["access-control-allow-origin"], undefined);
    } finally {
      if (prevProj === undefined) delete process.env.GCLOUD_PROJECT;
      else process.env.GCLOUD_PROJECT = prevProj;
    }
  });
});
