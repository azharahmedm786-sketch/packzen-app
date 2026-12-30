/**
 * functions/payment-environment-guard.js
 * -------------------------------------------------------------
 * PackZen 3.0 Server-Side Razorpay Environment Security Guard
 *
 * Enforces fail-closed credential isolation across all Razorpay order,
 * verification, balance, catalog, reconciliation, and refund paths:
 *  1. Resolves runtime environment strictly from trusted server-side
 *     configuration via staging-notification-guard (never client inputs).
 *  2. Rejects any Razorpay live key (rzp_live_*) in every non-production
 *     environment (staging, emulator, missing, or conflicting project config).
 *  3. Fails closed if keyId or keySecret is missing or malformed.
 *  4. Never logs or exposes key IDs, prefixes, secrets, or credentials.
 * -------------------------------------------------------------
 */
"use strict";

const stagingGuard = require("./staging-notification-guard");

const PRODUCTION_PROJECT_ID = stagingGuard.FORBIDDEN_PRODUCTION_PROJECT; // "packzen-e7539"
const RAZORPAY_KEY_ID_PATTERN = /^rzp_(live|test)_[A-Za-z0-9]+$/i;

class PaymentEnvironmentError extends Error {
  constructor(code, publicMessage, details = {}) {
    super(code);
    this.name = "PaymentEnvironmentError";
    this.code = code;
    this.status = 503;
    this.httpsCode = "failed-precondition";
    this.publicMessage = publicMessage || "Payment service is unavailable in this environment.";
    this.details = details;
  }
}

/**
 * Resolves trusted server-side payment environment without trusting any client input.
 * Fails closed whenever running in an emulator, staging, missing, or conflicting project config.
 */
function resolvePaymentEnvironment(options = {}) {
  const projectId = stagingGuard.resolveCurrentProjectId(options);
  const inEmulator = stagingGuard.isEmulatorEnvironment(options);
  const isAmbiguous = !projectId || projectId.startsWith("AMBIGUOUS_CONFLICT");
  const isProduction = stagingGuard.isProductionEnvironment(options);

  return {
    isProduction,
    inEmulator,
    isAmbiguous,
    environmentLabel: isProduction ? "production" : (isAmbiguous ? "ambiguous" : "non-production"),
  };
}

/**
 * Asserts that Razorpay credentials are valid for the trusted server environment.
 * Throws PaymentEnvironmentError without logging or exposing any key material.
 */
function assertRazorpayEnvironment(keyId, options = {}) {
  const logger = options.logger || console;
  const envInfo = resolvePaymentEnvironment(options);

  const cleanKey = typeof keyId === "string" ? keyId.trim() : "";
  if (!cleanKey) {
    logger.error("payment_environment_blocked", {
      reason: "MISSING_RAZORPAY_KEY_ID",
      environment: envInfo.environmentLabel,
      emulator: envInfo.inEmulator,
    });
    throw new PaymentEnvironmentError(
      "MISSING_RAZORPAY_KEY_ID",
      "Payment gateway is unavailable in this environment.",
      { environment: envInfo.environmentLabel, emulator: envInfo.inEmulator }
    );
  }

  if (!RAZORPAY_KEY_ID_PATTERN.test(cleanKey)) {
    logger.error("payment_environment_blocked", {
      reason: "INVALID_RAZORPAY_KEY_ID",
      environment: envInfo.environmentLabel,
      emulator: envInfo.inEmulator,
    });
    throw new PaymentEnvironmentError(
      "INVALID_RAZORPAY_KEY_ID",
      "Payment gateway is unavailable in this environment.",
      { environment: envInfo.environmentLabel, emulator: envInfo.inEmulator }
    );
  }

  const isLiveKey = /^rzp_live_/i.test(cleanKey);

  if (!envInfo.isProduction && isLiveKey) {
    logger.error("payment_environment_blocked", {
      reason: "LIVE_RAZORPAY_KEY_REJECTED_IN_NON_PRODUCTION",
      environment: envInfo.environmentLabel,
      emulator: envInfo.inEmulator,
    });
    throw new PaymentEnvironmentError(
      "LIVE_KEY_IN_NON_PRODUCTION",
      "Payment gateway is unavailable in this environment.",
      { environment: envInfo.environmentLabel, emulator: envInfo.inEmulator }
    );
  }

  if (envInfo.isProduction && !isLiveKey) {
    logger.error("payment_environment_blocked", {
      reason: "TEST_RAZORPAY_KEY_REJECTED_IN_PRODUCTION",
      environment: envInfo.environmentLabel,
      emulator: envInfo.inEmulator,
    });
    throw new PaymentEnvironmentError(
      "TEST_KEY_IN_PRODUCTION",
      "Payment gateway is unavailable in this environment.",
      { environment: envInfo.environmentLabel, emulator: envInfo.inEmulator }
    );
  }

  return {
    ok: true,
    isProduction: envInfo.isProduction,
    isTestKey: /^rzp_test_/i.test(cleanKey),
    isLiveKey,
  };
}

/**
 * Validates both keyId and keySecret and constructs an authenticated Razorpay SDK client.
 * Never logs or exposes credentials.
 */
function createGuardedRazorpay(RazorpayCtor, keyId, keySecret, options = {}) {
  assertRazorpayEnvironment(keyId, options);
  const cleanSecret = typeof keySecret === "string" ? keySecret.trim() : "";
  if (!cleanSecret) {
    const envInfo = resolvePaymentEnvironment(options);
    (options.logger || console).error("payment_environment_blocked", {
      reason: "MISSING_RAZORPAY_KEY_SECRET",
      environment: envInfo.environmentLabel,
      emulator: envInfo.inEmulator,
    });
    throw new PaymentEnvironmentError(
      "MISSING_RAZORPAY_KEY_SECRET",
      "Payment gateway is unavailable in this environment.",
      { environment: envInfo.environmentLabel, emulator: envInfo.inEmulator }
    );
  }
  return new RazorpayCtor({
    key_id: keyId.trim(),
    key_secret: cleanSecret,
  });
}

module.exports = {
  PRODUCTION_PROJECT_ID,
  PaymentEnvironmentError,
  resolvePaymentEnvironment,
  assertRazorpayEnvironment,
  createGuardedRazorpay,
};
