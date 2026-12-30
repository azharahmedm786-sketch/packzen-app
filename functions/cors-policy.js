/**
 * functions/cors-policy.js
 * -------------------------------------------------------------
 * PackZen 3.0 Environment-Gated CORS Policy
 *
 * Production preserves its strict production origin allow-list.
 * Staging origins (packzen-staging-3.web.app, packzen-staging-3.firebaseapp.com,
 * staging.packzenblr.in) are permitted ONLY in non-production environments
 * determined via trusted server-side project detection.
 * -------------------------------------------------------------
 */
"use strict";

const stagingGuard = require("./staging-notification-guard");

const STAGING_ORIGINS = Object.freeze([
  "https://packzen-staging-3.web.app",
  "https://packzen-staging-3.firebaseapp.com",
  "https://staging.packzenblr.in",
]);

const DEV_LOCAL_ORIGINS = Object.freeze([
  "http://localhost:5000",
  "http://127.0.0.1:5000",
]);

const PRODUCTION_PAYMENT_ORIGINS = Object.freeze([
  "https://packzenblr.in",
  "https://www.packzenblr.in",
]);

const PRODUCTION_CONFIG_ORIGINS = Object.freeze([
  "https://packzenblr.in",
  "https://www.packzenblr.in",
  "https://packzen-e7539.web.app",
  "https://packzen-e7539.firebaseapp.com",
]);

function getAllowedOrigins(productionOrigins = PRODUCTION_PAYMENT_ORIGINS, options = {}) {
  const base = Array.isArray(productionOrigins) ? productionOrigins : [];
  if (stagingGuard.isProductionEnvironment(options)) {
    return [...new Set(base)];
  }
  return [...new Set([...base, ...STAGING_ORIGINS, ...DEV_LOCAL_ORIGINS])];
}

function isCorsOriginAllowed(origin, productionOrigins = PRODUCTION_PAYMENT_ORIGINS, options = {}) {
  if (!origin || typeof origin !== "string") return false;
  const allowed = getAllowedOrigins(productionOrigins, options);
  return allowed.includes(origin);
}

function createCorsMiddleware(corsLib, productionOrigins = PRODUCTION_PAYMENT_ORIGINS, options = {}) {
  return corsLib({
    origin: (origin, callback) => {
      callback(null, isCorsOriginAllowed(origin, productionOrigins, options));
    },
  });
}

module.exports = {
  STAGING_ORIGINS,
  PRODUCTION_PAYMENT_ORIGINS,
  PRODUCTION_CONFIG_ORIGINS,
  getAllowedOrigins,
  isCorsOriginAllowed,
  createCorsMiddleware,
};
