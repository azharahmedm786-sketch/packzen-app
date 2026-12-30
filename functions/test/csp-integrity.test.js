/**
 * CSP and Firebase App Check Integrity Test Suite
 * Validates script inclusions, SDK versions, CSP domain whitelisting,
 * and secret separation across all 24 Firebase pages.
 */
"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..", "..");
const PUB = path.join(ROOT, "public");

const PAGES_961 = [
  "index.html",
  "admin.html",
  "driver.html",
  "registration-success.html",
  "services.html",
  "quote.html",
  "partner.html",
  "partner-login.html",
  "partner-forgot-password.html",
  "partner-register.html",
  "partner-dashboard.html",
  "partner-bookings.html",
  "partner-booking-details.html",
  "partner-crew-app.html",
  "partner-drivers.html",
  "partner-earnings.html",
  "partner-notifications.html",
  "partner-profile.html",
  "partner-settings.html",
  "partner-support.html",
  "partner-vehicles.html",
  "partner-wallet.html"
];

const PAGES_923 = [
  "advisor.html",
  "delete-account.html"
];

const ALL_24_PAGES = [...PAGES_961, ...PAGES_923];

let passCount = 0;
function test(desc, fn) {
  try {
    fn();
    passCount++;
    console.log("  PASS  " + desc);
  } catch (e) {
    console.error("  FAIL  " + desc, e);
    throw e;
  }
}

console.log("Running CSP and Firebase App Check Integrity Tests...");

test("1. All 24 pages include matching firebase-app-check-compat.js script tag", () => {
  for (const page of PAGES_961) {
    const content = fs.readFileSync(path.join(PUB, page), "utf8");
    assert.ok(
      content.includes("https://www.gstatic.com/firebasejs/9.6.1/firebase-app-check-compat.js"),
      `${page} missing 9.6.1 firebase-app-check-compat.js`
    );
  }

  for (const page of PAGES_923) {
    const content = fs.readFileSync(path.join(PUB, page), "utf8");
    assert.ok(
      content.includes("https://www.gstatic.com/firebasejs/9.23.0/firebase-app-check-compat.js"),
      `${page} missing 9.23.0 firebase-app-check-compat.js`
    );
  }
});

test("2. App Check script tag follows immediately after firebase-app-compat.js", () => {
  for (const page of ALL_24_PAGES) {
    const content = fs.readFileSync(path.join(PUB, page), "utf8");
    const appCompatIdx = content.indexOf("firebase-app-compat.js");
    const appCheckIdx = content.indexOf("firebase-app-check-compat.js");
    assert.ok(appCompatIdx !== -1, `${page} missing firebase-app-compat.js`);
    assert.ok(appCheckIdx !== -1, `${page} missing firebase-app-check-compat.js`);
    assert.ok(
      appCheckIdx > appCompatIdx,
      `${page}: app-check-compat (${appCheckIdx}) must come after app-compat (${appCompatIdx})`
    );
    // Must be close in order (within 200 chars)
    assert.ok(
      (appCheckIdx - appCompatIdx) < 200,
      `${page}: app-check-compat should immediately follow app-compat`
    );
  }
});

test("3. Pages with Content-Security-Policy include all required reCAPTCHA and App Check domains", () => {
  const reqScript = ["https://www.google.com/recaptcha/", "https://www.gstatic.com/recaptcha/"];
  const reqFrame = ["https://www.google.com/recaptcha/", "https://recaptcha.google.com/"];
  const reqConnect = ["https://content-firebaseappcheck.googleapis.com", "https://www.google.com/recaptcha/"];

  for (const page of ALL_24_PAGES) {
    const content = fs.readFileSync(path.join(PUB, page), "utf8");
    const cspMatch = content.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)">/);
    if (!cspMatch) continue;

    const csp = cspMatch[1];
    for (const domain of reqScript) {
      assert.ok(csp.includes(domain), `${page} CSP missing ${domain} in script-src`);
    }
    for (const domain of reqFrame) {
      assert.ok(csp.includes(domain), `${page} CSP missing ${domain} in frame-src`);
    }
    for (const domain of reqConnect) {
      assert.ok(csp.includes(domain), `${page} CSP missing ${domain} in connect-src`);
    }
  }
});

test("4. Analytics and Razorpay CSP sources are exact and limited to their required directives", () => {
  const htmlFiles = fs.readdirSync(PUB, { recursive: true }).filter((f) => String(f).endsWith(".html"));
  for (const page of htmlFiles) {
    const content = fs.readFileSync(path.join(PUB, page), "utf8");
    if (!content.includes("googletagmanager.com/gtag/js?id=G-9JXKP58GP3")) continue;
    const cspMatch = content.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)">/);
    if (!cspMatch) continue;
    const connect = cspMatch[1].match(/(?:^|;)\s*connect-src\s+([^;]+)/);
    assert.ok(connect && connect[1].includes("https://stats.g.doubleclick.net"), `${page} CSP missing exact Analytics connection origin`);
    assert.ok(!/https:\/\/\*\.doubleclick\.net/.test(connect[1]), `${page} CSP must not allow wildcard DoubleClick hosts`);
  }

  for (const page of ["index.html", "services.html"]) {
    const content = fs.readFileSync(path.join(PUB, page), "utf8");
    const cspMatch = content.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)">/);
    assert.ok(cspMatch, `${page} missing CSP`);
    const script = cspMatch[1].match(/(?:^|;)\s*script-src\s+([^;]+)/);
    assert.ok(script && script[1].includes("https://cdn.razorpay.com"), `${page} CSP missing exact Razorpay risk-script origin`);
    assert.ok(!/https:\/\/\*\.razorpay\.com/.test(script[1]), `${page} CSP must not allow wildcard Razorpay hosts`);
  }
});

test("5. public/firebase-config.js initializes App Check with ReCaptchaV3Provider in monitoring mode", () => {
  const fbConfig = fs.readFileSync(path.join(PUB, "firebase-config.js"), "utf8");
  assert.ok(fbConfig.includes("firebase.appCheck"), "firebase-config.js must reference firebase.appCheck");
  assert.ok(
    fbConfig.includes("new firebase.appCheck.ReCaptchaV3Provider"),
    "firebase-config.js must use ReCaptchaV3Provider"
  );
  assert.ok(
    fbConfig.includes("self.FIREBASE_APPCHECK_DEBUG_TOKEN = true"),
    "firebase-config.js must configure debug token on localhost"
  );
  assert.ok(
    fbConfig.includes("APPCHECK_RECAPTCHA_V3_SITE_KEY"),
    "firebase-config.js must read window.ENV.APPCHECK_RECAPTCHA_V3_SITE_KEY"
  );
});

test("6. public/env-config.js defines APPCHECK_RECAPTCHA_V3_SITE_KEY without exposing secret keys", () => {
  const envConfig = fs.readFileSync(path.join(PUB, "env-config.js"), "utf8");
  assert.ok(
    envConfig.includes("APPCHECK_RECAPTCHA_V3_SITE_KEY"),
    "env-config.js must define APPCHECK_RECAPTCHA_V3_SITE_KEY"
  );
  assert.ok(!envConfig.includes("RECAPTCHA_SECRET_KEY"), "env-config.js must never contain a secret key");
  assert.ok(!envConfig.includes("SECRET"), "env-config.js must never contain server secrets");
});

test("7. firestore.rules explicitly locks bookingIdempotency and emailOutbox to server-only", () => {
  const rules = fs.readFileSync(path.join(ROOT, "firestore.rules"), "utf8");
  assert.ok(
    /match \/bookingIdempotency\/\{docId\}\s*\{\s*allow read, write:\s*if false;\s*\}/.test(rules),
    "firestore.rules must lock bookingIdempotency"
  );
  assert.ok(
    /match \/emailOutbox\/\{docId\}\s*\{\s*allow read, write:\s*if false;\s*\}/.test(rules),
    "firestore.rules must lock emailOutbox"
  );
});

test("8. firebase.json defines tight Content-Security-Policy-Report-Only without unsafe-eval or retired hosts", () => {
  const fbJson = JSON.parse(fs.readFileSync(path.join(ROOT, "firebase.json"), "utf8"));
  const rootHeaderBlock = (fbJson.hosting.headers || []).find((h) => h.source === "**");
  assert.ok(rootHeaderBlock, "firebase.json missing '**' header block");
  const cspHeader = (rootHeaderBlock.headers || []).find((h) => h.key === "Content-Security-Policy-Report-Only");
  assert.ok(cspHeader && typeof cspHeader.value === "string", "Missing Content-Security-Policy-Report-Only header");
  const policy = cspHeader.value;
  assert.ok(!policy.includes("'unsafe-eval'"), "Report-Only CSP must not include 'unsafe-eval'");
  assert.ok(!policy.includes("workers.dev"), "Report-Only CSP must not allow retired workers.dev host");
  assert.ok(!/https:\/\/\*\.doubleclick\.net/.test(policy), "Report-Only CSP must not allow wildcard DoubleClick");
  assert.ok(!/https:\/\/\*\.razorpay\.com/.test(policy), "Report-Only CSP must not allow wildcard Razorpay");
  for (const required of [
    "default-src 'self'",
    "object-src 'none'",
    "frame-ancestors 'self'",
    "base-uri 'self'",
    "https://content-firebaseappcheck.googleapis.com",
    "https://checkout.razorpay.com",
    "https://cdn.razorpay.com",
    "https://maps.googleapis.com",
    "https://stats.g.doubleclick.net",
    "https://packzen-e7539.firebaseapp.com",
    "https://packzen-staging-3.firebaseapp.com",
    "https://unpkg.com"
  ]) {
    assert.ok(policy.includes(required), `Report-Only CSP missing required token: ${required}`);
  }
});

console.log(`\nAll ${passCount} CSP and Firebase App Check integrity tests passed!`);
