const functions = require("firebase-functions/v1");
const admin     = require("firebase-admin");
const https     = require("https");
const stagingGuard = require("./staging-notification-guard");

admin.initializeApp();

const {
  sendBookingConfirmationEmail,
  sendDriverAssignedEmail,
  sendMoveReminderEmail,
  sendBookingCompletedEmail,
  sendReviewRequestEmail
} = require("./booking-notifications");
const { BREVO_SECRETS } = require("./brevo-client");

const { defineSecret } = require("firebase-functions/params");
const MSG91_AUTHKEY       = defineSecret("MSG91_AUTHKEY");
const GOOGLE_MAPS_KEY     = defineSecret("GOOGLE_MAPS_KEY");
const RAZORPAY_KEY_ID     = defineSecret("RAZORPAY_KEY_ID");
const RAZORPAY_KEY_SECRET = defineSecret("RAZORPAY_KEY_SECRET");
// Pepper for deriving delivery-completion OTPs (completion-otp.js). Set before deploy:
//   firebase functions:secrets:set COMPLETION_OTP_PEPPER   (>= 32 random bytes)
const COMPLETION_OTP_PEPPER = defineSecret("COMPLETION_OTP_PEPPER");
const crypto = require("crypto");
const rateLimit = require("./rate-limit");
const opsAlerts = require("./ops-alerts");
const completionOtp = require("./completion-otp");
const { claimPending } = require("./queue-claim");
const { validRequestId } = require("./catalog-pricing");
const { isCallerAdmin, staffRoleOf, resolveCustomer } = require("./staff-customer");
const authRbac = require("./auth-rbac");
const partnerMgmt = require("./partner-management");
const internalBooking = require("./internal-booking");
/* ============================================================
   SEND SMS VIA MSG91
   Triggered whenever a new doc is added to /smsQueue
   ============================================================ */ 
exports.sendSMS = functions
  .region("asia-south1")            // Mumbai — lowest latency for India
  .runWith({ secrets: [MSG91_AUTHKEY] })
  .firestore.document("smsQueue/{docId}")
  .onWrite(async (change, context) => {
    // Only process if doc was created or updated
    if (!change.after.exists) return null;

    const data   = change.after.data();
    const docRef = change.after.ref;

    // Skip if already processed (safety check)
    if (data.status !== "pending") return null;
    // OTP-only policy (owner decision, Oct 2026): SMS is used only for one-time codes.
    // Confirmations, assignments, reminders etc. go by e-mail / WhatsApp / the app instead.
    if (data.kind !== "otp") {
      await docRef.update({ status: "skipped", reason: "sms_otp_only_policy", skippedAt: admin.firestore.FieldValue.serverTimestamp() });
      return null;
    }
    // Claim it first so a duplicate trigger can't send the same SMS twice.
    if (!(await claimPending(admin.firestore(), docRef))) return null;

    const { mobile, message } = data; 
    if (!mobile || !message) {
      await docRef.update({ status: "failed", error: "Missing mobile or message" });
      return null;
    }

    // Staging & Non-Production Notification Isolation Guard (Phase 2)
    const guard = stagingGuard.evaluateOutboundTarget({
      channel: "sms",
      recipient: mobile,
      metadata: { docId: change.after.id, kind: data.kind }
    });

    if (!guard.allowed) {
      const simulated = stagingGuard.createSimulatedResponse({
        channel: "sms",
        recipient: mobile,
        metadata: { guardReason: guard.reason }
      });
      console.log(`🛡️  [STAGING NOTIFICATION GUARD] Intercepted SMS to ${stagingGuard.maskRecipient(mobile, "sms")} (${guard.reason}). Simulated Msg ID: ${simulated.msgid}`);
      await docRef.update({
        status: "simulated_sent",
        simulated: true,
        guardReason: guard.reason,
        sentAt: admin.firestore.FieldValue.serverTimestamp(),
        response: JSON.stringify(simulated)
      });
      return null;
    }

    // Get MSG91 auth key from Firebase environment config
    // Set it with: firebase functions:config:set msg91.authkey="YOUR_KEY" msg91.senderid="PKZNSM"
 // MSG91 auth key from Secret Manager (set via: firebase functions:secrets:set MSG91_AUTHKEY)
    const authKey  = MSG91_AUTHKEY.value();
    const senderId = "PKZNSM";

    if (!authKey) {
      console.error("MSG91 authkey not configured. Run: firebase functions:secrets:set MSG91_AUTHKEY");
      await docRef.update({ status: "failed", error: "MSG91 authkey not set" });
      return null;
    }

    try {
    
      const result = await sendMsg91SMS(authKey, senderId, mobile, message);
      const isSim = !!(result && result.simulated);
      console.log(`${isSim ? "🛡️  SMS simulated for" : "✅ SMS sent to"} ${mobile}:`, result);
      await docRef.update({
        status: isSim ? "simulated_sent" : "sent",
        ...(isSim ? { simulated: true } : {}),
        sentAt: admin.firestore.FieldValue.serverTimestamp(),
        response: JSON.stringify(result).slice(0, 500)
      });
    } catch (err) {
      console.error(`❌ SMS failed to ${mobile}:`, err.message);
      const retries = (data.retries || 0) + 1;
      await docRef.update({
        status: retries >= 3 ? "failed" : "pending",  // retry up to 3 times
        retries,
        lastError: err.message,
        lastAttempt: admin.firestore.FieldValue.serverTimestamp()
      });
    }

    return null;
  });


/* ============================================================
   MSG91 HTTP SEND FUNCTION
   Uses MSG91 Flow API (recommended for DLT-registered templates)
   ============================================================ */
function sendMsg91SMS(authKey, senderId, mobile, message) {
  // Staging & Non-Production Notification Isolation Guard (Phase 2 Defense-in-Depth)
  const guard = stagingGuard.evaluateOutboundTarget({
    channel: "sms",
    recipient: mobile,
    metadata: { senderId }
  });

  if (!guard.allowed) {
    const sim = stagingGuard.createSimulatedResponse({
      channel: "sms",
      recipient: mobile,
      metadata: { guardReason: guard.reason }
    });
    return Promise.resolve(sim);
  }

  return new Promise((resolve, reject) => {
    // MSG91 Send SMS API (transactional route 4)
    const postData = JSON.stringify({
      sender:    senderId,
      route:     "4",             // Transactional route
      country:   "91",
      sms: [{
        message:  message,
        to:       [mobile]
      }]
    });

    const options = {
      hostname: "api.msg91.com",
      path:     "/api/v2/sendsms",
      method:   "POST",
      headers: {
        "authkey":       authKey,
        "Content-Type":  "application/json",
        "Content-Length": Buffer.byteLength(postData)
      }
    };

    const req = https.request(options, (res) => {
      let body = "";
      res.on("data", chunk => body += chunk);
      res.on("end", () => {
        try {
          const parsed = JSON.parse(body);
          if (res.statusCode >= 200 && res.statusCode < 300 && parsed.type === "success") resolve(parsed);
          else reject(new Error(parsed.message || `HTTP ${res.statusCode}: ${body.slice(0, 200)}`));
        } catch {
          reject(new Error("Invalid response: " + body.slice(0, 200)));
        }
      });
    });

    req.setTimeout(15000, () => {
      req.destroy(new Error("MSG91 request timed out after 15000ms"));
    });
    req.on("error", reject);
    req.write(postData);
    req.end();
  });
}



/* ============================================================
   SEND WHATSAPP MESSAGE
   Triggered whenever a new doc is added to /whatsappQueue
   ============================================================ */
exports.sendWhatsApp = functions
  .region("asia-south1")
  .firestore.document("whatsappQueue/{docId}")
  .onWrite(async (change, context) => {
    // Only process if doc was created or updated
    if (!change.after.exists) return null;

    const data   = change.after.data();
    const docRef = change.after.ref;

    // Skip if already processed (safety check)
    if (data.status !== "pending") return null;

    const { mobile, message } = data;
    if (!mobile || !message) {
      await docRef.update({ status: "failed", error: "Missing mobile or message" });
      return null;
    }

    // No WhatsApp provider is connected yet. This used to mark every message
    // "sent" without sending anything; record the truth instead so the queue
    // and ops reports don't claim deliveries that never happened.
    await docRef.update({
      status: "not_sent",
      error: "No WhatsApp provider configured",
      lastAttempt: admin.firestore.FieldValue.serverTimestamp()
    });

    return null;
  });

/* ============================================================
   OPTIONAL: Admin trigger to manually retry a failed SMS
   Call via Firebase Admin SDK or from admin panel
   ============================================================ */
exports.retrySMS = functions
  .region("asia-south1")
  .https.onCall(async (data, context) => {
    if (!context.auth) throw new functions.https.HttpsError("unauthenticated", "Must be logged in");
    if (!(await authRbac.isCallerAdmin(admin, context))) {
      throw new functions.https.HttpsError("permission-denied", "Admin only");
    }

    const docId = data && data.docId;
    if (typeof docId !== "string" || !/^[A-Za-z0-9_-]{4,128}$/.test(docId)) {
      throw new functions.https.HttpsError("invalid-argument", "Valid docId required");
    }

    await admin.firestore().collection("smsQueue").doc(docId).update({
      status: "pending", retries: 0
    });
    await authRbac.writeSecurityAuditLog(admin.firestore(), {
      action: "retry_sms",
      actorUid: context.auth.uid,
      actorEmail: context.auth.token && context.auth.token.email,
      actorRole: (await authRbac.resolveCallerIdentity(admin, context)).role,
      metadata: { docId }
    });
    return { success: true };
  });

/* ============================================================
   OPTIONAL: Admin trigger to manually retry a failed WhatsApp msg
   Call via Firebase Admin SDK or from admin panel
   ============================================================ */
exports.retryWhatsApp = functions
  .region("asia-south1")
  .https.onCall(async (data, context) => {
    if (!context.auth) throw new functions.https.HttpsError("unauthenticated", "Must be logged in");
    if (!(await authRbac.isCallerAdmin(admin, context))) {
      throw new functions.https.HttpsError("permission-denied", "Admin only");
    }

    const docId = data && data.docId;
    if (typeof docId !== "string" || !/^[A-Za-z0-9_-]{4,128}$/.test(docId)) {
      throw new functions.https.HttpsError("invalid-argument", "Valid docId required");
    }

    await admin.firestore().collection("whatsappQueue").doc(docId).update({
      status: "pending", retries: 0
    });
    await authRbac.writeSecurityAuditLog(admin.firestore(), {
      action: "retry_whatsapp",
      actorUid: context.auth.uid,
      actorEmail: context.auth.token && context.auth.token.email,
      actorRole: (await authRbac.resolveCallerIdentity(admin, context)).role,
      metadata: { docId }
    });
    return { success: true };
  });

const Razorpay = require("razorpay");
const PackZenPricing = require("./pricing-engine-v2.js");
const { createGuardedRazorpay, PaymentEnvironmentError } = require("./payment-environment-guard");
const { createCorsMiddleware, isCorsOriginAllowed, PRODUCTION_PAYMENT_ORIGINS, PRODUCTION_CONFIG_ORIGINS } = require("./cors-policy");

const cors = createCorsMiddleware(require("cors"), PRODUCTION_PAYMENT_ORIGINS);

// Returns { km, originAddress, destinationAddress } — Google's formatted addresses
// (which carry the pincode) are used for the service-area check.
async function getGoogleMapsRoute(pickup, drop) {
  const out = { km: 0, originAddress: "", destinationAddress: "" };
  if (!pickup || !drop) return out;
  try {
    const url = `https://maps.googleapis.com/maps/api/distancematrix/json?origins=${encodeURIComponent(pickup)}&destinations=${encodeURIComponent(drop)}&key=${GOOGLE_MAPS_KEY.value()}`;
    const response = await fetch(url);
    const data = await response.json();
    if (data.status === "OK") {
      out.originAddress = (data.origin_addresses && data.origin_addresses[0]) || "";
      out.destinationAddress = (data.destination_addresses && data.destination_addresses[0]) || "";
      if (data.rows[0].elements[0].status === "OK") out.km = data.rows[0].elements[0].distance.value / 1000;
    }
  } catch (err) {
    console.error("Google Maps Distance API error:", err);
  }
  return out;
}
async function getGoogleMapsDistance(pickup, drop) {
  return (await getGoogleMapsRoute(pickup, drop)).km;
}

const PRICING_CONFIG_MOD = require("./pricing-config");

async function getServerPaymentConfig(db = admin.firestore()) {
  const cfg = await PRICING_CONFIG_MOD.loadPricingConfig(db, { logger: functions.logger });
  return {
    advancePercent: cfg.advancePercent,
    fullPaymentDiscount: cfg.fullPaymentDiscount,
    fullConfig: cfg
  };
}

function applyPaymentConfig(quote, paymentCfg) {
  if (!quote || !quote.valid || !quote.paymentOptions) return quote;
  const baseAdv = Number(PackZenPricing.config && PackZenPricing.config.payment && PackZenPricing.config.payment.advancePercent) || 10;
  const baseDisc = Number(PackZenPricing.config && PackZenPricing.config.payment && PackZenPricing.config.payment.fullPaymentDiscount);
  const rawAdv = Number(paymentCfg && paymentCfg.advancePercent);
  const rawDisc = Number(paymentCfg && paymentCfg.fullPaymentDiscount);
  const cfg = {
    advancePercent: Number.isFinite(rawAdv) && rawAdv >= 5 && rawAdv <= 50 ? Math.round(rawAdv) : baseAdv,
    fullPaymentDiscount: Number.isFinite(rawDisc) && rawDisc >= 0 && rawDisc <= 5000 ? Math.round(rawDisc) : (Number.isFinite(baseDisc) ? baseDisc : 200),
  };
  const grandTotal = Number(quote.paymentOptions.grandTotal ?? quote.finalTotal) || 0;
  const advanceAmount = Math.round(grandTotal * (cfg.advancePercent / 100));
  const fullOnlineAmount = Math.round(Math.max(grandTotal - cfg.fullPaymentDiscount, 0));
  quote.paymentOptions = Object.assign({}, quote.paymentOptions, {
    grandTotal,
    advancePercent: cfg.advancePercent,
    advanceAmount,
    fullOnlineAmount,
    atDropAmount: grandTotal - advanceAmount,
  });
  return quote;
}

exports.getPublicPricingConfig = functions
  .region("asia-south1")
  .https.onRequest(async (req, res) => {
    const origin = String(req.headers.origin || "");
    if (isCorsOriginAllowed(origin, PRODUCTION_CONFIG_ORIGINS)) {
      res.set("Access-Control-Allow-Origin", origin);
      res.set("Vary", "Origin");
    }
    res.set("Access-Control-Allow-Methods", "GET, OPTIONS");
    res.set("Access-Control-Allow-Headers", "Content-Type");
    if (req.method === "OPTIONS") return res.status(204).send("");
    if (req.method !== "GET") return res.status(405).json({ ok: false, error: "Method not allowed" });
    const [fullCfg, catalog] = await Promise.all([
      PRICING_CONFIG_MOD.loadPricingConfig(admin.firestore(), { logger: functions.logger }),
      PRICING_CONFIG_MOD.loadPublicCatalogPrices(admin.firestore(), { logger: functions.logger }),
    ]);
    const payment = { advancePercent: fullCfg.advancePercent, fullPaymentDiscount: fullCfg.fullPaymentDiscount };
    const pricing = PRICING_CONFIG_MOD.publicSnapshot(fullCfg);
    res.set("Cache-Control", "public, max-age=60");
    return res.status(200).json({ ok: true, payment, pricing, catalog });
  });

// P0: discounts are server-authoritative (promo.js). Only quoteInput.promoCode is
// honoured; any client promoDiscount/total is discarded before pricing.
const promo = require("./promo");
const pricingGuard = require("./pricing-guard");
const serviceArea = require("./service-area");

async function calculateServerQuote(quoteInput, pickup, drop, opts) {
  quoteInput = Object.assign({}, quoteInput);
  // Security: never allow client payloads to force the -10% "highwayExpress" multiplier
  if (quoteInput.trafficZone === "highwayExpress") {
    quoteInput.trafficZone = "normal";
  }
  // Offers that depend on the move date (weekday saver) use the BOOKING's date,
  // never a date the browser put in the price input, and never a date in the past.
  quoteInput.moveDate = (opts && typeof opts.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(opts.date)) ? opts.date : "";
  const todayIst = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
  if (quoteInput.moveDate && quoteInput.moveDate < todayIst) quoteInput.moveDate = "";
  // Pricing integrity: distance always comes from the server. If Maps can't
  // measure the route we refuse to price rather than fall back to 0 km.
  const route = await getGoogleMapsRoute(pickup, drop);
  // Service area: moves must START in Bangalore (destination may be anywhere).
  const area = serviceArea.checkAddress(route.originAddress, pickup);
  if (!area.ok) throw new Error(serviceArea.messageFor(area, "pickup"));
  quoteInput.km = pricingGuard.requireServerDistance(route.km);
  // Strict sanitization of quantities
  if (quoteInput.furniture) {
    for (const [key, qty] of Object.entries(quoteInput.furniture)) {
      const parsedQty = parseInt(qty, 10) || 0;
      if (parsedQty < 0) throw new Error("Invalid item quantity.");
      quoteInput.furniture[key] = parsedQty;
    }
  }

  quoteInput.cartonQty = parseInt(quoteInput.cartonQty, 10) || 0;
  if (quoteInput.cartonQty < 0) throw new Error("Invalid item quantity.");

  quoteInput.pickupFloor = parseInt(quoteInput.pickupFloor, 10) || 0;
  if (quoteInput.pickupFloor < 0) throw new Error("Invalid floor count.");

  quoteInput.dropFloor = parseInt(quoteInput.dropFloor, 10) || 0;
  if (quoteInput.dropFloor < 0) throw new Error("Invalid floor count.");

  // Check if vehicle exists
  if (quoteInput.vehicleId && !PackZenPricing.vehicles[quoteInput.vehicleId]) {
     throw new Error("Unknown vehicle ID.");
  }

  const fullCfg = await PRICING_CONFIG_MOD.loadPricingConfig(admin.firestore(), { logger: functions.logger });
  const calc = async (qi) => {
    const validation = PackZenPricing.validateInput(qi, fullCfg);
    if (!validation.valid) {
      throw new Error("Validation error: " + validation.errors.join(", "));
    }
    const quote = PackZenPricing.calculateQuote(qi, fullCfg);
    if (!quote.valid) {
      throw new Error("Pricing error: " + quote.errors.join(", "));
    }
    if (quote.requiresManualQuote) {
      throw new Error("Manual assessment required for packing >10 items or oversized/fragile items — please request a custom quotation.");
    }
    const qOut = applyPaymentConfig(quote, fullCfg.payment);
    if (fullCfg.paymentBounds) qOut.paymentBounds = fullCfg.paymentBounds;
    return qOut;
  };
  return promo.priceWithPromo(quoteInput, calc, { db: admin.firestore(), now: () => Date.now(), uid: (opts && opts.uid) || null });
}

exports.calculatePackingQuote = functions
  .region("asia-south1")
  .https.onRequest(async (req, res) => {
    const origin = String(req.headers.origin || "");
    if (isCorsOriginAllowed(origin, PRODUCTION_CONFIG_ORIGINS)) {
      res.set("Access-Control-Allow-Origin", origin);
      res.set("Vary", "Origin");
    }
    res.set("Access-Control-Allow-Methods", "POST, OPTIONS");
    res.set("Access-Control-Allow-Headers", "Content-Type");
    if (req.method === "OPTIONS") return res.status(204).send("");
    if (req.method !== "POST") return res.status(405).json({ ok: false, error: "Method not allowed" });
    const rl = await rateLimit.consumeAll(admin.firestore(), [
      { scope: "packingQuoteIp", subject: rateLimit.clientIp(req), limit: 120, windowMs: 10 * 60 * 1000 },
    ], functions.logger);
    if (!rl.ok) return res.status(429).json({ ok: false, error: "Too many quote requests. Please wait a moment." });
    const body = req.body && req.body.data ? req.body.data : (req.body || {});
    try {
      const fullCfg = await PRICING_CONFIG_MOD.loadPricingConfig(admin.firestore(), { logger: functions.logger });
      const result = PackZenPricing.calculatePackingQuote(body, fullCfg);
      return res.status(result.valid ? 200 : 400).json(Object.assign({ ok: !!result.valid }, result));
    } catch (err) {
      functions.logger.error("calculate_packing_quote_error", { message: String(err && err.message).slice(0, 120) });
      return res.status(500).json({ ok: false, error: "Could not calculate packing quote right now." });
    }
  });


/**
 * Recursively validates that an object contains only valid, finite JSON-serializable types.
 * Rejects NaN, Infinity, functions, symbols, BigInt, circular references, and unsupported prototypes.
 */
function validateJsonSerializable(val, path = "$", seen = new WeakSet()) {
  if (val === null || val === undefined) return;

  const type = typeof val;
  if (type === "number") {
    if (!Number.isFinite(val)) {
      throw new functions.https.HttpsError(
        "invalid-argument",
        `Invalid numeric value (NaN or Infinity) at ${path}`
      );
    }
    return;
  }

  if (type === "string" || type === "boolean") return;

  if (type === "function" || type === "symbol" || type === "bigint") {
    throw new functions.https.HttpsError(
      "invalid-argument",
      `Unsupported data type (${type}) at ${path}`
    );
  }

  if (typeof val === "object") {
    if (seen.has(val)) {
      throw new functions.https.HttpsError(
        "invalid-argument",
        `Circular reference detected at ${path}`
      );
    }
    seen.add(val);

    if (!Array.isArray(val)) {
      const proto = Object.getPrototypeOf(val);
      if (proto !== null && proto !== Object.prototype) {
        throw new functions.https.HttpsError(
          "invalid-argument",
          `Unsupported object prototype detected at ${path}`
        );
      }
    }

    if (Array.isArray(val)) {
      val.forEach((item, idx) => validateJsonSerializable(item, `${path}[${idx}]`, seen));
      return;
    }

    for (const key of Object.keys(val)) {
      if (key === "__proto__" || key === "constructor" || key === "prototype") {
        throw new functions.https.HttpsError(
          "invalid-argument",
          `Invalid object key (${key}) detected at ${path}`
        );
      }
      validateJsonSerializable(val[key], `${path}.${key}`, seen);
    }
    return;
  }

  throw new functions.https.HttpsError("invalid-argument", `Unserializable input at ${path}`);
}

/**
 * Deterministically sorts object keys while strictly preserving array order and native types.
 */
function canonicalize(val) {
  if (val === null || typeof val !== "object") {
    return val;
  }
  if (Array.isArray(val)) {
    return val.map(canonicalize);
  }
  const sorted = {};
  const keys = Object.keys(val).sort();
  for (const k of keys) {
    if (val[k] !== undefined) {
      sorted[k] = canonicalize(val[k]);
    }
  }
  return sorted;
}

function canonicalStringify(val) {
  return JSON.stringify(canonicalize(val));
}

/**
 * Verifies all persisted customer-controlled fields and computes SHA-256 digest.
 */
function computeBookingPayloadHash(quoteInput, bookingDetails) {
  validateJsonSerializable(quoteInput, "quoteInput");
  validateJsonSerializable(bookingDetails, "bookingDetails");

  const customerPayload = {
    quoteInput: quoteInput || null,

    customerName: bookingDetails.customerName ?? null,
    phone:        bookingDetails.phone ?? null,
    altPhone:     bookingDetails.altPhone ?? null,
    email:        bookingDetails.email ?? null,

    pickup:         bookingDetails.pickup ?? null,
    drop:           bookingDetails.drop ?? null,
    date:           bookingDetails.date ?? null,
    shiftTime:      bookingDetails.shiftTime ?? null,
    shiftTimeLabel: bookingDetails.shiftTimeLabel ?? null,
    moveType:       bookingDetails.moveType ?? null,
    isIntercity:    bookingDetails.isIntercity ?? null,

    house:         bookingDetails.house ?? null,
    vehicle:       bookingDetails.vehicle ?? null,
    furniture:     bookingDetails.furniture ?? null,
    pickupFloor:   bookingDetails.pickupFloor ?? null,
    dropFloor:     bookingDetails.dropFloor ?? null,
    liftAvailable: bookingDetails.liftAvailable ?? null,

    packingService:   bookingDetails.packingService ?? null,
    unpackingService: bookingDetails.unpackingService ?? null,
    dismantling:      bookingDetails.dismantling ?? null,
    assembly:         bookingDetails.assembly ?? null,
    storageNeeded:    bookingDetails.storageNeeded ?? null,
    storageDays:      bookingDetails.storageDays ?? null,

    fragileItems: bookingDetails.fragileItems ?? null,
    specialItems: bookingDetails.specialItems ?? null,
    remarks:      bookingDetails.remarks ?? null,
    photos:       Array.isArray(bookingDetails.photos) ? bookingDetails.photos : null,

    paymentType: "pay_later",
    source:      bookingDetails.source ?? null
  };

  const canonicalJson = canonicalStringify(customerPayload);
  return crypto.createHash("sha256").update(canonicalJson).digest("hex");
}

exports.createBooking = functions
  .region("asia-south1")
  .runWith({ secrets: [GOOGLE_MAPS_KEY] })
  .https.onCall(async (data, context) => {
    if (!context.auth) {
      throw new functions.https.HttpsError("unauthenticated", "Must be logged in to create a booking.");
    }
    const callerIdentity = await authRbac.resolveCallerIdentity(admin, context);
    if (callerIdentity.suspended) {
      throw new functions.https.HttpsError("permission-denied", "Your account is suspended. Please contact support.");
    }
    const rl = await rateLimit.consumeAll(admin.firestore(), [
      Object.assign({ scope: "bookingUid", subject: context.auth.uid }, rateLimit.LIMITS.bookingUid),
      Object.assign({ scope: "bookingIp", subject: rateLimit.clientIp(context.rawRequest) }, rateLimit.LIMITS.bookingIp),
    ], functions.logger);
    if (!rl.ok) throw new functions.https.HttpsError("resource-exhausted", "Too many bookings in a short time. Please wait a few minutes.");

    const rawRequestId = data && data.requestId;
    const isRequestIdSupplied = (rawRequestId !== undefined && rawRequestId !== null);

    let requestId = null;
    if (isRequestIdSupplied) {
      if (!validRequestId(rawRequestId)) {
        // Malformed value supplied: REJECT immediately. Do NOT fall back to legacy.
        throw new functions.https.HttpsError(
          "invalid-argument",
          "Invalid requestId format. Must match regex /^[A-Za-z0-9_-]{8,64}$/ (alphanumeric, underscore, or hyphen, 8 to 64 characters)."
        );
      }
      requestId = rawRequestId;
    }

    const { quoteInput, bookingDetails } = data || {};
    if (!quoteInput || !bookingDetails || !bookingDetails.pickup || !bookingDetails.drop) {
      throw new functions.https.HttpsError("invalid-argument", "Missing required booking input.");
    }

    // Legacy Client Handling (requestId is completely omitted)
    if (!requestId) {
      const legacyRef = bookingDetails && bookingDetails.bookingRef;
      if (!legacyRef || typeof legacyRef !== "string" || !legacyRef.startsWith("PKZ-")) {
        throw new functions.https.HttpsError(
          "invalid-argument",
          "Missing booking reference. Please refresh and try again."
        );
      }

      // Preserve existing bookingRef / customerUid duplicate protection
      const existingSnap = await admin.firestore().collection("bookings")
        .where("bookingRef", "==", legacyRef)
        .where("customerUid", "==", context.auth.uid)
        .limit(1).get();

      if (!existingSnap.empty) {
        const existing = existingSnap.docs[0].data();
        return {
          docId: existingSnap.docs[0].id,
          bookingRef: existing.bookingRef,
          total: existing.total,
          duplicate: true
        };
      }

      functions.logger.warn("LEGACY_CLIENT_BOOKING_PROCESSED", {
        uid: context.auth.uid,
        bookingRef: legacyRef
      });
    }

    // Deep Payload Validation before pricing/hashing
    validateJsonSerializable(quoteInput, "quoteInput");
    validateJsonSerializable(bookingDetails, "bookingDetails");
    const payloadHash = computeBookingPayloadHash(quoteInput, bookingDetails);

    let quote;
    try {
      quote = await calculateServerQuote(quoteInput, bookingDetails.pickup, bookingDetails.drop, { uid: context.auth.uid, date: bookingDetails.date });
    } catch (e) {
      throw new functions.https.HttpsError("invalid-argument", e.message);
    }

    const safeFields = [
      "bookingRef", "customerName", "phone", "altPhone", "email", "pickup", "drop",
      "date", "shiftTime", "shiftTimeLabel", "moveType", "house", "vehicle", "furniture",
      "pickupFloor", "dropFloor", "liftAvailable", "packingService", "unpackingService",
      "dismantling", "assembly", "storageNeeded", "storageDays", "fragileItems",
      "specialItems", "remarks", "paymentType", "source", "isIntercity",
      "photos"
    ];

    if (bookingDetails.date !== undefined && bookingDetails.date !== null && bookingDetails.date !== "" &&
        !/^\d{4}-\d{2}-\d{2}$/.test(String(bookingDetails.date))) {
      throw new functions.https.HttpsError("invalid-argument", "Invalid moving date format.");
    }
    if (bookingDetails.phone !== undefined && bookingDetails.phone !== null && bookingDetails.phone !== "") {
      const cleanPh = String(bookingDetails.phone).replace(/\D/g, "").replace(/^(91|0)(?=\d{10}$)/, "");
      if (!/^[6-9]\d{9}$/.test(cleanPh)) {
        throw new functions.https.HttpsError("invalid-argument", "Invalid 10-digit mobile number.");
      }
      bookingDetails.phone = cleanPh;
    }
    if (bookingDetails.email !== undefined && bookingDetails.email !== null && bookingDetails.email !== "") {
      const cleanEm = String(bookingDetails.email).trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(cleanEm)) {
        throw new functions.https.HttpsError("invalid-argument", "Invalid email address.");
      }
      bookingDetails.email = cleanEm.slice(0, 120);
    }
    if (bookingDetails.photos !== undefined) {
      if (!Array.isArray(bookingDetails.photos) || bookingDetails.photos.length > 8 ||
          bookingDetails.photos.some((p) => typeof p !== "string" || p.length > 2048 || !/^https:\/\//i.test(p.trim()))) {
        throw new functions.https.HttpsError("invalid-argument", "Invalid photos list.");
      }
    }

    const finalPayload = {};
    for (const key of safeFields) {
      if (bookingDetails[key] !== undefined) {
        finalPayload[key] = typeof bookingDetails[key] === "string"
          ? bookingDetails[key].slice(0, 600)
          : bookingDetails[key];
      }
    }

    finalPayload.customerUid = context.auth.uid;
    finalPayload.division = "logistics";
    finalPayload.source = "website";
    finalPayload.total = quote.finalTotal;
    finalPayload.distance = quote.km;
    finalPayload.originalTotal = quote.finalTotal;
    finalPayload.quoteBreakdown = quote.breakdown;
    finalPayload.pricedInput = pricingGuard.pricedInputSnapshot(quoteInput, quote);
    finalPayload.promoCode = quote.promo ? quote.promo.code : null;
    finalPayload.promoDiscount = quote.promo ? quote.promo.applied : 0;
    finalPayload.createdAt = admin.firestore.FieldValue.serverTimestamp();
    finalPayload.status = "confirmed";
    finalPayload.paymentType = "pay_later";
    finalPayload.paid = 0;
    finalPayload.balanceDue = quote.finalTotal;
    finalPayload.paymentStatus = "unpaid";
    finalPayload.currency = "INR";
    if (requestId) {
      finalPayload.requestId = requestId;
    }

    const db = admin.firestore();

    // Legacy client write path (no requestId)
    if (!requestId) {
      const legacyRef = db.collection("bookings").doc();
      if (typeof db.runTransaction === "function") {
        const refInput = bookingDetails && (bookingDetails.partnerRef || bookingDetails.partnerId || bookingDetails.referralCode);
        await db.runTransaction(async (tx) => {
          const promoRef = (quote.promo && quote.promo.kind === "promo" && quote.promo.code) ? db.collection("promos").doc(quote.promo.code) : null;
          const promoSnap = promoRef ? await tx.get(promoRef) : null;
          if (promoSnap && promoSnap.exists) {
            const pd = promoSnap.data() || {};
            const max = Number(pd.max), used = Number(pd.used || 0);
            if (Number.isFinite(max) && max > 0 && used >= max) {
              throw new functions.https.HttpsError("failed-precondition", "This promo code has reached its usage limit.");
            }
          }
          if (refInput) {
            try {
              const pAttr = await partnerMgmt.readPartnerAttributionTx(tx, db, { referralCode: refInput, partnerId: refInput });
              if (pAttr && pAttr.partnerUid !== context.auth.uid) {
                const cCalc = partnerMgmt.calculateCommissionFromRule(pAttr.commissionConfig, {
                  division: "logistics", serviceType: finalPayload.moveType || "house_shifting", finalAgreedAmount: quote.finalTotal
                });
                Object.assign(finalPayload, {
                  partnerDocId: pAttr.partnerDocId, partnerUid: pAttr.partnerUid, partnerId: pAttr.partnerId,
                  partnerName: pAttr.partnerName, referralCode: pAttr.referralCode, attributionSource: "partner_booking",
                  commissionRuleSnapshot: cCalc, commissionAmount: cCalc.commissionAmount, commissionStatus: "pending"
                });
              }
            } catch (attrErr) {
              functions.logger.warn("create_booking_legacy_partner_attr_failed", { error: attrErr && attrErr.message });
            }
          }
          try {
            const producers = require("./automation-producers");
            await producers.emitBookingCreatedTx(tx, db, legacyRef.id, finalPayload, Date.now());
          } catch (err) {
            functions.logger.warn("Outbox legacy booking.created notice:", err.message);
          }
          tx.set(legacyRef, finalPayload);
          if (promoSnap && promoSnap.exists) {
            const pd = promoSnap.data() || {};
            tx.update(promoRef, { used: (Number(pd.used) || 0) + 1 });
          }
        });
      } else {
        await legacyRef.set(finalPayload);
      }
      return { docId: legacyRef.id, total: quote.finalTotal, duplicate: false };
    }

    // Modern idempotent client: Atomic transaction on bookingIdempotency/{uid}_{requestId}
    const idemDocId = `${context.auth.uid}_${requestId}`;
    const idemRef = db.collection("bookingIdempotency").doc(idemDocId);
    const newBookingRef = db.collection("bookings").doc();

    const result = await db.runTransaction(async (tx) => {
      const idemSnap = await tx.get(idemRef);
      if (idemSnap.exists) {
        const existing = idemSnap.data();
        if (existing.payloadHash !== payloadHash) {
          throw new functions.https.HttpsError(
            "failed-precondition",
            "Idempotency conflict: requestId was previously submitted with different booking parameters."
          );
        }
        return {
          docId: existing.bookingId,
          total: existing.total,
          bookingRef: existing.bookingRef,
          duplicate: true
        };
      }

      const promoRef = (quote.promo && quote.promo.kind === "promo" && quote.promo.code) ? db.collection("promos").doc(quote.promo.code) : null;
      const promoSnap = promoRef ? await tx.get(promoRef) : null;
      if (promoSnap && promoSnap.exists) {
        const pd = promoSnap.data() || {};
        const max = Number(pd.max), used = Number(pd.used || 0);
        if (Number.isFinite(max) && max > 0 && used >= max) {
          throw new functions.https.HttpsError("failed-precondition", "This promo code has reached its usage limit.");
        }
      }

      const refInput = bookingDetails && (bookingDetails.partnerRef || bookingDetails.partnerId || bookingDetails.referralCode);
      if (refInput) {
        try {
          const pAttr = await partnerMgmt.readPartnerAttributionTx(tx, db, { referralCode: refInput, partnerId: refInput });
          if (pAttr && pAttr.partnerUid !== context.auth.uid) {
            const cCalc = partnerMgmt.calculateCommissionFromRule(pAttr.commissionConfig, {
              division: "logistics", serviceType: finalPayload.moveType || "house_shifting", finalAgreedAmount: quote.finalTotal
            });
            Object.assign(finalPayload, {
              partnerDocId: pAttr.partnerDocId, partnerUid: pAttr.partnerUid, partnerId: pAttr.partnerId,
              partnerName: pAttr.partnerName, referralCode: pAttr.referralCode, attributionSource: "partner_booking",
              commissionRuleSnapshot: cCalc, commissionAmount: cCalc.commissionAmount, commissionStatus: "pending"
            });
          }
        } catch (attrErr) {
          functions.logger.warn("create_booking_partner_attr_failed", { error: attrErr && attrErr.message });
        }
      }

      // PackZen 3.0: Enqueue transactional booking.created event BEFORE writes (Firestore read-before-write rule)
      try {
        const producers = require("./automation-producers");
        await producers.emitBookingCreatedTx(tx, db, newBookingRef.id, finalPayload, Date.now());
      } catch (err) {
        functions.logger.warn("Outbox booking.created notice:", err.message);
      }

      // Write idempotency record, promo usage and booking atomically
      tx.set(idemRef, {
        requestId,
        customerUid: context.auth.uid,
        bookingId: newBookingRef.id,
        bookingRef: finalPayload.bookingRef || null,
        payloadHash,
        total: quote.finalTotal,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        expiresAt: admin.firestore.Timestamp.fromMillis(Date.now() + 7 * 24 * 60 * 60 * 1000)
      });
      if (promoSnap && promoSnap.exists) {
        const pd = promoSnap.data() || {};
        tx.update(promoRef, { used: (Number(pd.used) || 0) + 1 });
      }
      tx.set(newBookingRef, finalPayload);

      return {
        docId: newBookingRef.id,
        total: quote.finalTotal,
        bookingRef: finalPayload.bookingRef,
        duplicate: false
      };
    });

    return result;
  });

/* ── Advisor / staff manual booking ("phone booking") ──────────────────────────
   Same pricing (calculateServerQuote), same record shape and same Pay-Later rules as
   createBooking — so confirmation e-mail, ops board, assignment, completion code,
   reviews and follow-ups all behave exactly like a website booking.
   ops: "quote" (price preview, no write) | "create".
   Customer: e-mail → existing account or a new one (set-password link returned so the
   advisor can WhatsApp it; the booking then shows in My Bookings); no e-mail → matched
   by phone in users, else a guest booking (customerUid null).                       */
const STAFF_BOOKING_ROLES = ["admin", "manager", "advisor"];
exports.advisorCreateBooking = functions.region("asia-south1").runWith({ secrets: [GOOGLE_MAPS_KEY] })
  .https.onCall(async (data, context) => {
    if (!context.auth) throw new functions.https.HttpsError("unauthenticated", "Please sign in.");
    const OWNER_EMAILS = ["azharahmedm786@gmail.com", "azharahmednaz@gmail.com", "moveeasyblr@gmail.com"];   // same allow-list as firestore.rules isAdmin
    const role = OWNER_EMAILS.includes(String(context.auth.token.email || "").toLowerCase()) && context.auth.token.email_verified ? "admin" : await staffRole(context);
    if (!STAFF_BOOKING_ROLES.includes(role)) throw new functions.https.HttpsError("permission-denied", "Only PackZen staff can create bookings for customers.");
    const rl = await rateLimit.consumeAll(admin.firestore(), [Object.assign({ scope: "advisorBooking", subject: context.auth.uid }, { limit: 60, windowMs: 10 * 60 * 1000 })], functions.logger);
    if (!rl.ok) throw new functions.https.HttpsError("resource-exhausted", "Too many requests. Please wait a minute.");
    const op = data && data.op;
    const quoteInput = data && data.quoteInput, d = (data && data.bookingDetails) || {};
    if (!quoteInput || typeof quoteInput !== "object" || !d.pickup || !d.drop) throw new functions.https.HttpsError("invalid-argument", "Enter pickup and drop addresses.");
    if (d.date && !/^\d{4}-\d{2}-\d{2}$/.test(String(d.date))) throw new functions.https.HttpsError("invalid-argument", "Invalid date.");
    const name = String(d.customerName || "").replace(/[<>]/g, "").trim().slice(0, 80);
    const phone = String(d.phone || "").replace(/\D/g, "").replace(/^(91|0)(?=\d{10}$)/, "");
    const email = String(d.email || "").trim().toLowerCase().slice(0, 120);
    let quote;
    try { quote = await calculateServerQuote(JSON.parse(JSON.stringify(quoteInput)), String(d.pickup), String(d.drop), { uid: null, date: d.date }); }
    catch (e) { throw new functions.https.HttpsError("invalid-argument", e.message); }
    if (op === "quote") return { total: quote.finalTotal, km: quote.km, breakdown: quote.breakdown, promo: quote.promo || null };
    if (op !== "create") throw new functions.https.HttpsError("invalid-argument", "Unknown action.");
    if (name.length < 2) throw new functions.https.HttpsError("invalid-argument", "Enter the customer's name.");
    if (!/^[6-9]\d{9}$/.test(phone)) throw new functions.https.HttpsError("invalid-argument", "Enter a valid 10-digit mobile number.");
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) throw new functions.https.HttpsError("invalid-argument", "Check the e-mail address.");
    if (!d.date) throw new functions.https.HttpsError("invalid-argument", "Choose the moving date.");
    const requestId = /^[A-Za-z0-9_-]{8,64}$/.test(String(data.requestId || "")) ? String(data.requestId) : null;
    const db = admin.firestore();
    if (requestId) {   // double-click / retry safety
      const dup = await db.collection("bookings").where("advisorRequestId", "==", requestId).limit(1).get();
      if (!dup.empty) { const x = dup.docs[0].data(); return { docId: dup.docs[0].id, bookingRef: x.bookingRef, total: x.total, duplicate: true }; }
    }
    // Resolve / create the customer account
    let customerUid = null, setPasswordLink = null, accountCreated = false;
    if (email) {
      let u = null; try { u = await admin.auth().getUserByEmail(email); } catch (e) { u = null; }
      if (u) {
        const ud = await db.collection("users").doc(u.uid).get();
        const r = ud.exists ? (ud.data() || {}).role : null;
        if (r && r !== "customer") throw new functions.https.HttpsError("failed-precondition", "That e-mail belongs to a staff or partner account. Use the customer's own e-mail.");
        customerUid = u.uid;
      } else {
        u = await admin.auth().createUser({ email, displayName: name, password: require("crypto").randomBytes(18).toString("base64url") });
        customerUid = u.uid; accountCreated = true;
        await db.collection("users").doc(u.uid).set({ name, email, phone, role: "customer", createdByStaff: context.auth.uid, createdAt: admin.firestore.FieldValue.serverTimestamp() }, { merge: true });
        try { setPasswordLink = await admin.auth().generatePasswordResetLink(email); } catch (e) { setPasswordLink = null; }
      }
    } else {
      const byPhone = await db.collection("users").where("phone", "==", phone).limit(2).get();
      const cust = byPhone.docs.find((x) => ((x.data() || {}).role || "customer") === "customer");
      if (cust) customerUid = cust.id;
    }
    // Promos tied to "first booking" are checked against the real customer
    if (customerUid && quoteInput.promoCode) {
      try { quote = await calculateServerQuote(JSON.parse(JSON.stringify(quoteInput)), String(d.pickup), String(d.drop), { uid: customerUid, date: d.date }); }
      catch (e) { throw new functions.https.HttpsError("invalid-argument", e.message); }
    }
    const SAFE = ["date", "shiftTime", "shiftTimeLabel", "moveType", "house", "vehicle", "furniture", "pickupFloor", "dropFloor", "liftAvailable",
      "packingService", "unpackingService", "dismantling", "assembly", "fragileItems", "specialItems", "remarks", "isIntercity", "altPhone", "leadSource"];
    const b = {};
    for (const k of SAFE) if (d[k] !== undefined) b[k] = typeof d[k] === "string" ? d[k].slice(0, 500) : d[k];
    Object.assign(b, {
      bookingRef: "PKZ-" + Date.now().toString(36).toUpperCase().slice(-6),
      customerName: name, phone, email: email || null, pickup: String(d.pickup).slice(0, 300), drop: String(d.drop).slice(0, 300),
      customerUid, division: "logistics", source: "advisor", createdByStaff: { uid: context.auth.uid, email: context.auth.token.email || null, role },
      createdByAdvisor: context.auth.token.email || context.auth.uid,   // read by advisor → Advisor Stats
      advisorRequestId: requestId,
      total: quote.finalTotal, distance: quote.km, originalTotal: quote.finalTotal, quoteBreakdown: quote.breakdown,
      pricedInput: pricingGuard.pricedInputSnapshot(quoteInput, quote),
      promoCode: quote.promo ? quote.promo.code : null, promoDiscount: quote.promo ? quote.promo.applied : 0,
      createdAt: admin.firestore.FieldValue.serverTimestamp(), status: "confirmed",
      paymentType: "pay_later", paid: 0, balanceDue: quote.finalTotal, paymentStatus: "unpaid", currency: "INR",
    });
    const ref = db.collection("bookings").doc();
    const idemRef = requestId ? db.collection("advisorBookingIdempotency").doc(`mov_${requestId}`) : null;
    // PackZen 3.0: Atomic idempotency + promo increment + read-before-write outbox enqueue
    if (typeof db.runTransaction === "function") {
      const txRes = await db.runTransaction(async (tx) => {
        if (idemRef) {
          const idemSnap = await tx.get(idemRef);
          if (idemSnap.exists) {
            const ex = idemSnap.data();
            return { docId: ex.bookingId, bookingRef: ex.bookingRef, total: ex.total, duplicate: true };
          }
        }
        const promoRef = (quote.promo && quote.promo.kind === "promo" && quote.promo.code) ? db.collection("promos").doc(quote.promo.code) : null;
        const promoSnap = promoRef ? await tx.get(promoRef) : null;
        if (promoSnap && promoSnap.exists) {
          const pd = promoSnap.data() || {};
          const max = Number(pd.max), used = Number(pd.used || 0);
          if (Number.isFinite(max) && max > 0 && used >= max) {
            throw new functions.https.HttpsError("failed-precondition", "This promo code has reached its usage limit.");
          }
        }
        try {
          const producers = require("./automation-producers");
          await producers.emitBookingCreatedTx(tx, db, ref.id, b, Date.now());
        } catch (err) {
          functions.logger.warn("Outbox advisor booking.created notice:", err.message);
        }
        if (idemRef) {
          tx.set(idemRef, {
            requestId,
            bookingId: ref.id,
            bookingRef: b.bookingRef,
            total: b.total,
            createdAt: admin.firestore.FieldValue.serverTimestamp(),
          });
        }
        if (promoSnap && promoSnap.exists) {
          const pd = promoSnap.data() || {};
          tx.update(promoRef, { used: (Number(pd.used) || 0) + 1 });
        }
        tx.set(ref, b);
        return null;
      });
      if (txRes) return txRes;
    } else {
      await ref.set(b);
    }

    functions.logger.info("advisor_booking", { bookingId: ref.id, by: context.auth.uid, accountCreated, guest: !customerUid });
    return { docId: ref.id, bookingRef: b.bookingRef, total: b.total, km: b.distance, customerLinked: !!customerUid, accountCreated, setPasswordLink };
  });

const movePayment = require("./move-payment");

// Shared wiring for the two move-payment HTTPS endpoints. All logic lives in
// move-payment.js (Phase 1 payment correctness); this only injects I/O.
function movePaymentDeps(extra) {
  return Object.assign({
    verifyIdToken: (token, checkRevoked) => admin.auth().verifyIdToken(token, checkRevoked),
    db: admin.firestore(),
    serverTimestamp: () => admin.firestore.FieldValue.serverTimestamp(),
    now: () => Date.now(),
    logger: functions.logger,
    recordFailure: (source, code) => opsAlerts.recordFailure(admin.firestore(), source, code),
  }, extra);
}

function guardedRazorpayClient() {
  return createGuardedRazorpay(Razorpay, RAZORPAY_KEY_ID.value(), RAZORPAY_KEY_SECRET.value(), {
    logger: functions.logger,
  });
}

exports.createRazorpayOrder = functions
  .region("asia-south1")
  .runWith({ secrets: [RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET, GOOGLE_MAPS_KEY] })
  .https.onRequest((req, res) => cors(req, res, async () => {
    if (req.method === "OPTIONS") return res.status(204).send("");
    if (req.method !== "POST") return res.status(405).json({ success: false, code: "method_not_allowed", error: "Method not allowed." });
    let razorpay;
    try {
      razorpay = guardedRazorpayClient();
    } catch (e) {
      if (e instanceof PaymentEnvironmentError) {
        return res.status(e.status).json({ success: false, code: "payment_environment_error", error: e.publicMessage });
      }
      throw e;
    }
    const out = await movePayment.handleCreateOrder(req, movePaymentDeps({
      rateLimit: (uid, r) => rateLimit.consumeAll(admin.firestore(), [
        Object.assign({ scope: "moveOrderUid", subject: uid }, rateLimit.LIMITS.moveOrderUid),
        Object.assign({ scope: "moveOrderIp", subject: rateLimit.clientIp(r) }, rateLimit.LIMITS.moveOrderIp),
      ], functions.logger),
      quote: (quoteInput, pickup, drop, opts) => calculateServerQuote(quoteInput, pickup, drop, opts),
      normalize: async (quoteInput) => {
        const fullCfg = await PRICING_CONFIG_MOD.loadPricingConfig(admin.firestore(), { logger: functions.logger });
        const v = PackZenPricing.validateInput(quoteInput, fullCfg);
        return v && v.data ? v.data : quoteInput;
      },
      createOrder: (o) => razorpay.orders.create(o),
    }));
    return res.status(out.status).json(out.body);
  }));

exports.verifyRazorpayPayment = functions
  .region("asia-south1")
  .runWith({ secrets: [...BREVO_SECRETS, RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET] })
  .https.onRequest((req, res) => cors(req, res, async () => {
    if (req.method === "OPTIONS") return res.status(204).send("");
    if (req.method !== "POST") return res.status(405).json({ success: false, code: "method_not_allowed", error: "Method not allowed." });
    let razorpay;
    try {
      razorpay = guardedRazorpayClient();
    } catch (e) {
      if (e instanceof PaymentEnvironmentError) {
        return res.status(e.status).json({ success: false, code: "payment_environment_error", error: e.publicMessage });
      }
      throw e;
    }
    const out = await movePayment.handleVerifyPayment(req, movePaymentDeps({
      keySecret: RAZORPAY_KEY_SECRET.value(),
      fetchPayment: (paymentId) => razorpay.payments.fetch(paymentId),
      sendConfirmation: (data) => sendBookingConfirmationEmail(data),
    }));
    return res.status(out.status).json(out.body);
  }));

/* ═══ R3 — Razorpay webhook, reconciliation, admin refunds ═══
   Logic: payment-webhook.js / payment-refund.js. Booking creation is shared
   with verifyRazorpayPayment via move-payment.finalizeCapture (one model). */
const paymentWebhook = require("./payment-webhook");
const paymentRefund = require("./payment-refund");
const RAZORPAY_WEBHOOK_SECRET = defineSecret("RAZORPAY_WEBHOOK_SECRET");

// Server-to-server only (no CORS). Configure in Razorpay Dashboard → Webhooks:
// payment.authorized, payment.captured, payment.failed, order.paid,
// refund.created, refund.processed, refund.failed.
exports.razorpayWebhook = functions
  .region("asia-south1")
  .runWith({ secrets: [...BREVO_SECRETS, RAZORPAY_WEBHOOK_SECRET] })
  .https.onRequest(async (req, res) => {
    if (req.method !== "POST") return res.status(405).send("");
    const out = await paymentWebhook.handleWebhook(req, movePaymentDeps({
      webhookSecret: RAZORPAY_WEBHOOK_SECRET.value(),
      sendConfirmation: (data) => sendBookingConfirmationEmail(data),
    }));
    return res.status(out.status).json(out.body);
  });

// Finds move payments whose browser verification and webhook were both lost.
exports.reconcileRazorpayPayments = functions
  .region("asia-south1")
  .runWith({ secrets: [...BREVO_SECRETS, RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET] })
  .pubsub.schedule("every 60 minutes")
  .timeZone("Asia/Kolkata")
  .onRun(async () => {
    let razorpay;
    try {
      razorpay = guardedRazorpayClient();
    } catch (e) {
      if (e instanceof PaymentEnvironmentError) return null;
      throw e;
    }
    const deps = movePaymentDeps({
      fetchOrderPayments: async (orderId) => {
        const r = await razorpay.orders.fetchPayments(orderId);
        return (r && r.items) || [];
      },
      sendConfirmation: (data) => sendBookingConfirmationEmail(data),
    });
    await paymentWebhook.reconcilePendingPayments(deps);
    await paymentWebhook.reconcileBalanceOrders(deps);
    return null;
  });

// Admin-only. Amount is validated server-side against what is still refundable.
exports.adminRefundPayment = functions
  .region("asia-south1")
  .runWith({ secrets: [RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET] })
  .https.onCall(async (data, context) => {
    let razorpay;
    try {
      razorpay = guardedRazorpayClient();
    } catch (e) {
      if (e instanceof PaymentEnvironmentError) {
        throw new functions.https.HttpsError(e.httpsCode, e.publicMessage);
      }
      throw e;
    }
    return paymentRefund.handleRefund(data, context, movePaymentDeps({
      isAdmin: async (ctx) => isCallerAdmin(admin, ctx),
      createRefund: (paymentId, opts) => razorpay.payments.refund(paymentId, opts),
      toClientError: (code, message) => new functions.https.HttpsError(code, message),
    }));
  });

/* === Phase 1 automation: completion OTP + exception alerting === */
async function staffRole(context) {
  return staffRoleOf(admin, context);
}
function completionOtpDeps() {
  const { sendCustomerEmail } = require("./notification-service");
  return {
    db: admin.firestore(),
    now: () => Date.now(),
    serverTimestamp: () => admin.firestore.FieldValue.serverTimestamp(),
    pepper: COMPLETION_OTP_PEPPER.value(),
    logger: functions.logger,
    sendCustomerEmail,
    queueSms: (mobile, message, bookingRef, kind) => admin.firestore().collection("smsQueue").add({ mobile, message, bookingRef: bookingRef || null, kind: kind || "info", status: "pending", retries: 0, createdAt: admin.firestore.FieldValue.serverTimestamp() }),
    isAdmin: async (ctx) => isCallerAdmin(admin, ctx),
    isDriver: async (ctx) => (await staffRole(ctx)) === "driver",
    rateLimit: (scope, subject) => rateLimit.consume(admin.firestore(), Object.assign({ scope, subject }, rateLimit.LIMITS[scope])),
  };
}
const toHttpsError = (code, message) => new functions.https.HttpsError(code, message);

// Customer (booking owner) reads the 4-digit completion code for an active job.
exports.getCompletionOtp = functions.region("asia-south1").runWith({ secrets: [COMPLETION_OTP_PEPPER] })
  .https.onCall(completionOtp.callable(completionOtp.handleGetOtp, completionOtpDeps, toHttpsError));
// Assigned driver (or admin) asks for the code to be emailed to the customer.
exports.sendCompletionOtp = functions.region("asia-south1").runWith({ secrets: [...BREVO_SECRETS, COMPLETION_OTP_PEPPER] })
  .https.onCall(completionOtp.callable(completionOtp.handleSendOtp, completionOtpDeps, toHttpsError));
// Assigned driver (or admin) submits the code; only success marks the booking delivered.
exports.verifyCompletionOtp = functions.region("asia-south1").runWith({ secrets: [COMPLETION_OTP_PEPPER] })
  .https.onCall(completionOtp.callable(completionOtp.handleVerifyOtp, completionOtpDeps, toHttpsError));

// Admin-only emergency completion without the customer's code (reason recorded).
exports.adminCompleteBooking = functions.region("asia-south1").runWith({ secrets: [COMPLETION_OTP_PEPPER, ...BREVO_SECRETS] })
  .https.onCall(completionOtp.callable(completionOtp.handleAdminOverride, completionOtpDeps, toHttpsError));

/* === Phase 2A/2B: driver profiles, shadow recommendations, manual assignment === */
const driverProfile = require("./driver-profile");
const assignment = require("./assignment");
function staffDeps() {
  return {
    db: admin.firestore(), auth: admin.auth(), now: () => Date.now(), logger: functions.logger,
    serverTimestamp: () => admin.firestore.FieldValue.serverTimestamp(),
    isSuperAdmin: async (ctx) => authRbac.isCallerSuperAdmin(admin, ctx),
    isAdmin: async (ctx) => authRbac.isCallerAdmin(admin, ctx),
    isAdvisor: async (ctx) => authRbac.isCallerAdvisor(admin, ctx),
    isDriver: async (ctx) => authRbac.isCallerDriver(admin, ctx),
    syncClaims: (uid) => authRbac.syncUserClaims(admin, uid),
    revokeRefreshTokens: (uid) => admin.auth().revokeRefreshTokens(uid),
    writeAuditLog: (entry) => authRbac.writeSecurityAuditLog(admin.firestore(), entry, {
      now: () => Date.now(),
      serverTimestamp: () => admin.firestore.FieldValue.serverTimestamp(),
    }),
    alert: (subject, rows) => require("./notification-service").sendAdminEmail(subject, rows, null),
  };
}
function staffCallable(handler, ErrClass) {
  return async (data, context) => {
    try { return await handler(data, context, staffDeps()); }
    catch (e) {
      if (e instanceof ErrClass) throw new functions.https.HttpsError(e.code, e.publicMessage, e.detail ? { reasons: e.detail } : undefined);
      functions.logger.error("staff_callable_error", { message: String(e && e.message).slice(0, 120) });
      throw new functions.https.HttpsError("internal", "Something went wrong. Please try again.");
    }
  };
}
// Admin creates/updates driverProfiles/{uid} (validated; no client writes allowed by rules).
exports.adminUpsertDriverProfile = functions.region("asia-south1").https.onCall(staffCallable(driverProfile.handleUpsert, driverProfile.ProfileError));
// Admin: approve / reject a partner application. Approval makes the partner a working
// crew member (role driver + active driverProfile) so they receive job offers.
const partnerReview = require("./partner-review");
exports.adminReviewPartner = functions.region("asia-south1").https.onCall(async (data, context) => {
  const deps = Object.assign(staffDeps(), {
    assignPartnerId: true,
    notify: async ({ phone, name, approved, reason }) => {
      if (!/^[6-9]\d{9}$/.test(String(phone || ""))) return;
      const message = approved
        ? `PackZen: congratulations ${name}, your partner account is approved! Sign in at packzenblr.in/driver.html with your registered email to receive jobs.`
        : `PackZen: hi ${name}, we couldn't approve your partner application: ${reason}. Reply or call 9945095453 to update your details.`;
      await admin.firestore().collection("smsQueue").add({ mobile: phone, message, status: "pending", retries: 0, createdAt: admin.firestore.FieldValue.serverTimestamp() });
    },
  });
  try { return await partnerReview.handleReview(data, context, deps); }
  catch (e) {
    if (e instanceof partnerReview.ReviewError) throw new functions.https.HttpsError(e.code, e.publicMessage);
    functions.logger.error("partner_review_error", { message: String(e && e.message).slice(0, 120) });
    throw new functions.https.HttpsError("internal", "Something went wrong. Please try again.");
  }
});
// Admin: compute (and store) the shadow-mode recommendation for one booking. Never assigns.
exports.adminGetAssignmentRecommendation = functions.region("asia-south1").https.onCall(staffCallable(assignment.handleRecommend, assignment.AssignError));
// Admin/advisor: manual assignment in one transaction (booking + schedule lock + users.currentBooking).
// The ONLY way to set booking.driverUid (firestore.rules block client writes of driver fields).
exports.adminAssignDriver = functions.region("asia-south1").https.onCall(staffCallable(assignment.handleAssign, assignment.AssignError));
// Shadow mode: every 30 min store recommendations for unassigned bookings in the next 3 days.
// Disable with Firestore appConfig/assignment { shadowEnabled: false } or by pausing the scheduler job.
exports.shadowAssignmentSweep = functions.region("asia-south1")
  .pubsub.schedule("every 30 minutes").timeZone("Asia/Kolkata")
  .onRun(async () => { await assignment.shadowSweep(staffDeps()); return null; });

/* === Phase 2C automatic offers (flag: appConfig/assignment.autoOffers, default OFF) + 2E balance === */
const jobOffers = require("./job-offers");
const balance = require("./balance");
exports.acceptJobOffer = functions.region("asia-south1").https.onCall(staffCallable(jobOffers.handleAccept, jobOffers.OfferError));
exports.declineJobOffer = functions.region("asia-south1").runWith({ secrets: [...BREVO_SECRETS] })
  .https.onCall(staffCallable(jobOffers.handleDecline, jobOffers.OfferError));
// Every minute: expire offers after offerTimeoutMin (5), offer the next driver, alert admin when nobody is left.
exports.jobOfferSweep = functions.region("asia-south1").runWith({ secrets: [...BREVO_SECRETS] })
  .pubsub.schedule("every 1 minutes").timeZone("Asia/Kolkata")
  .onRun(async () => { await jobOffers.sweep(staffDeps()); return null; });
// Driver (or admin) records cash/UPI collected; the job can't be completed while balanceDue > 0.
// Level 2: customer pays the remaining balance online (amount always read from the booking).
const balancePay = require("./balance-payment");
function customerCallable(handler) {
  return async (data, context) => {
    try {
      const razorpay = guardedRazorpayClient();
      return await handler(data, context, {
        db: admin.firestore(), now: () => Date.now(), logger: functions.logger, keyId: RAZORPAY_KEY_ID.value(),
        keySecret: RAZORPAY_KEY_SECRET.value(), signatureMatches: require("./move-payment")._internal.signatureMatches,
        createOrder: (o) => razorpay.orders.create(o), fetchPayment: (id) => razorpay.payments.fetch(id),
        rateLimit: (uid, ctx, opName) => rateLimit.consumeAll(admin.firestore(), [
          { scope: opName + "Uid", subject: uid, limit: 20, windowMs: 10 * 60 * 1000 },
          { scope: opName + "Ip", subject: rateLimit.clientIp(ctx && ctx.rawRequest), limit: 40, windowMs: 10 * 60 * 1000 },
        ], functions.logger),
      });
    } catch (e) {
      if (e instanceof PaymentEnvironmentError) throw new functions.https.HttpsError(e.httpsCode, e.publicMessage);
      if (e instanceof balancePay.BalancePayError) throw new functions.https.HttpsError(e.code, e.publicMessage);
      functions.logger.error("balance_payment_error", { code: e && e.code ? String(e.code).slice(0, 40) : "internal" });
      throw new functions.https.HttpsError("internal", "Something went wrong. Please try again.");
    }
  };
}
exports.createBalanceOrder = functions.region("asia-south1").runWith({ secrets: [RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET] })
  .https.onCall(customerCallable(balancePay.handleCreateBalanceOrder));
exports.verifyBalancePayment = functions.region("asia-south1").runWith({ secrets: [RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET] })
  .https.onCall(customerCallable(balancePay.handleVerifyBalancePayment));

exports.recordBalanceCollection = functions.region("asia-south1").https.onCall(staffCallable(balance.handleRecordCollection, balance.BalanceError));

// Hourly exception digest -> admin email only when something new needs attention.
exports.opsDigest = functions.region("asia-south1").runWith({ secrets: [...BREVO_SECRETS] })
  .pubsub.schedule("every 60 minutes").timeZone("Asia/Kolkata")
  .onRun(async () => {
    const { sendAdminEmail } = require("./notification-service");
    await opsAlerts.runOpsDigest({ db: admin.firestore(), now: () => Date.now(), logger: functions.logger,
      sendAdminEmail: (subject, rows) => sendAdminEmail(subject, rows, null) });
    return null;
  });

// Notification system (additive — booking-notifications.js, notifications.js, scheduled-notifications.js)
// Notification system (additive — booking-notifications.js, notifications.js, scheduled-notifications.js)
// Notification system (additive — booking-notifications.js, notifications.js, scheduled-notifications.js)
Object.assign(exports, require("./notifications"));
Object.assign(exports, require("./scheduled-notifications"));
Object.assign(exports, require("./auth-emails"));
Object.assign(exports, require("./oauth-profile"));
// Catalog bookings (additive — catalog-booking.js): pay-later, online payment, verification
const { _catalogTest, ...catalogExports } = require("./catalog-booking");   // test hook kept out of deployed functions
Object.assign(exports, catalogExports);
// Two-wheeler parcel delivery removed (Oct 2026): getParcelQuote / createParcelRazorpayOrder are no longer deployed.
// Existing parcel bookings stay in Firestore; move-payment.js still settles any pending parcel payment.
// Customer-site stability: browser error reports, hourly spike alert, health check
const { _siteHealth, ...siteHealthExports } = require("./site-health");
Object.assign(exports, siteHealthExports);
// Lead engine (Level-100 Phase 1): callback form, booking→lead linking, 10-minute SLA alert
const { _leads, ...leadExports } = require("./leads");
Object.assign(exports, leadExports);
// Daily Firestore backup to Cloud Storage (Level-100 Phase 0)
const { _backups, ...backupExports } = require("./backups");
Object.assign(exports, backupExports);
// Growth automations: referral rewards, post-move follow-up
const { _growth, ...growthExports } = require("./growth");
Object.assign(exports, growthExports);
// Lead Quality Engine: scoring (hot/warm/cold/junk), hot-lead alerts, warm-lead nurture
const { _quality, ...qualityExports } = require("./lead-quality");
Object.assign(exports, qualityExports);
// Lead Finder: Intent Radar (public RSS feeds) + Partner Finder (official Google Places API)
const leadFinder = require("./lead-finder");
const finderDeps = () => Object.assign(staffDeps(), {
  // owner + sales/ops staff can use the Lead Finder
  isAdmin: async (ctx) => { if (!(ctx && ctx.auth)) return false; const r = await staffRole(ctx); return ["admin", "manager", "advisor"].includes(r); }, fetch: (...a) => fetch(...a), now: () => Date.now(),
  serverTimestamp: () => admin.firestore.FieldValue.serverTimestamp(), key: (() => { try { return GOOGLE_MAPS_KEY.value(); } catch (e) { return ""; } })() });
exports.leadFinder = functions.region("asia-south1").runWith({ secrets: [GOOGLE_MAPS_KEY] }).https.onCall(async (data, context) => {
  try { return await leadFinder.handleFinder(data, context, finderDeps()); }
  catch (e) {
    if (e instanceof leadFinder.FinderError) throw new functions.https.HttpsError(e.code, e.publicMessage);
    functions.logger.error("lead_finder_error", { message: String(e && e.message).slice(0, 160) });
    throw new functions.https.HttpsError("internal", "Something went wrong. Please try again.");
  }
});
// Sales: sent quotes (phone → link → book & pay) and lost-lead win-back
const sales = require("./sales");
const salesErr = (e) => {
  if (e instanceof sales.SalesError) return new functions.https.HttpsError(e.code, e.publicMessage);
  functions.logger.error("sales_error", { message: String(e && e.message).slice(0, 160) });
  return new functions.https.HttpsError("internal", "Something went wrong. Please try again.");
};
exports.createSentQuote = functions.region("asia-south1").runWith({ secrets: [GOOGLE_MAPS_KEY] }).https.onCall(async (data, context) => {
  try {
    return await sales.createSentQuote(data, context, Object.assign(staffDeps(), {
      isAdmin: async (ctx) => {
        if (!(ctx && ctx.auth)) return false;
        const r = await staffRole(ctx);
        return ["admin", "manager", "advisor"].includes(r);
      },
      now: () => Date.now(), serverTimestamp: () => admin.firestore.FieldValue.serverTimestamp(),
      price: (qi, pickup, drop, date) => calculateServerQuote(qi, pickup, drop, { date }) }));
  } catch (e) { throw salesErr(e); }
});
exports.getSentQuote = functions.region("asia-south1").https.onCall(async (data, context) => {
  const rl = await rateLimit.consumeAll(admin.firestore(), [Object.assign({ scope: "quoteViewIp", subject: rateLimit.clientIp(context.rawRequest) }, { limit: 60, windowMs: 3600e3 })]).catch(() => ({ ok: true }));
  if (rl && rl.ok === false) throw new functions.https.HttpsError("resource-exhausted", "Too many requests. Please try again later.");
  try { return await sales.getSentQuote(data, { db: admin.firestore(), now: () => Date.now() }); } catch (e) { throw salesErr(e); }
});
exports.leadWinback = functions.region("asia-south1").runWith({ secrets: [...BREVO_SECRETS] }).pubsub.schedule("0 11 * * *").timeZone("Asia/Kolkata").onRun(async () => {
  const db = admin.firestore();
  const snap = await db.collection("leads").where("status", "==", "lost").limit(300).get();
  const plan = sales.winbackPlan(snap.docs.map((d) => Object.assign({ _ref: d.ref }, d.data())), Date.now());
  for (const l of plan) {
    if (l.email) {   // e-mail only (SMS reserved for OTPs)
      const { sendCustomerEmail } = require("./notification-service");
      await sendCustomerEmail("follow_up", l.email, { customerName: l.name || "", emoji: "👋", subject: "Can we still help with your move?",
        title: "Can we still help?", subtitle: l.serviceLabel || "", paragraphs: [sales.winbackText(l).replace(/^Hi [^,]*, /, "").replace(/Rs\./g, "₹")],
        ctaLabel: "See today's price", ctaUrl: "https://packzenblr.in/" }).catch(() => {});
    }
    await l._ref.update({ winbackSentAtMs: Date.now() });
  }
  functions.logger.info("lead_winback", { sent: plan.length });
  return null;
});
// Team: staff logins (owner-only) + the morning briefing
const team = require("./team");
exports.adminManageStaff = functions.region("asia-south1").https.onCall(async (data, context) => {
  try { return await team.handleStaff(data, context, Object.assign(staffDeps(), { auth: admin.auth(), now: () => Date.now(), serverTimestamp: () => admin.firestore.FieldValue.serverTimestamp() })); }
  catch (e) {
    if (e instanceof team.TeamError) throw new functions.https.HttpsError(e.code, e.publicMessage);
    if (e && e.code === "auth/email-already-exists") throw new functions.https.HttpsError("already-exists", "That email already has an account.");
    functions.logger.error("team_error", { message: String(e && e.message).slice(0, 160) });
    throw new functions.https.HttpsError("internal", "Something went wrong. Please try again.");
  }
});
exports.morningBriefing = functions.region("asia-south1").runWith({ secrets: [...BREVO_SECRETS] }).pubsub.schedule("0 8 * * *").timeZone("Asia/Kolkata").onRun(async () => {
  const { sendAdminEmail } = require("./notification-service");
  const r = await team.runBriefing({ db: admin.firestore(), now: () => Date.now(), sendAdminEmail });
  functions.logger.info("morning_briefing", r);
  return null;
});
exports.weeklyReport = functions.region("asia-south1").runWith({ secrets: [...BREVO_SECRETS] }).pubsub.schedule("0 18 * * 5").timeZone("Asia/Kolkata").onRun(async () => {
  const { sendAdminEmail } = require("./notification-service");
  const r = await team.runWeekly({ db: admin.firestore(), now: () => Date.now(), sendAdminEmail });
  functions.logger.info("weekly_report", r);
  return null;
});
exports.intentRadarSweep = functions.region("asia-south1").pubsub.schedule("every 2 hours").timeZone("Asia/Kolkata").onRun(async () => {
  const r = await leadFinder.sweepIntent({ db: admin.firestore(), fetch: (...a) => fetch(...a), now: () => Date.now(), serverTimestamp: () => admin.firestore.FieldValue.serverTimestamp() });
  functions.logger.info("intent_radar", r);
  return null;
});
// Website virtual assistant (grounded answers + human handoff)
const { _assistant, ...assistantExports } = require("./assistant-functions");
Object.assign(exports, assistantExports);

/**
 * Scheduled Cloud Function (cron: every 30 minutes)
 * Reconciles failed or expired operational alerts without resending customer emails.
 * Mandatory safeguards included:
 * 1. Recovers expired 'sending' alert claims (> 5 min) as well as 'pending' and 'failed'.
 * 2. Uses attemptOperationalAlertClaim which enforces alertClaimId ownership tracking.
 */
exports.reconcileDeadLetterAlerts = functions.region("asia-south1")
  .runWith({ secrets: [...BREVO_SECRETS] })
  .pubsub.schedule("every 30 minutes")
  .timeZone("Asia/Kolkata")
  .onRun(async () => {
    const db = admin.firestore();
    const { attemptOperationalAlertClaim, MAX_ALERT_ATTEMPTS, ALERT_CLAIM_LEASE_MS } = require("./notification-service");

    const snap = await db.collection("emailOutbox")
      .where("status", "==", "failed")
      .where("alertStatus", "in", ["pending", "sending", "failed"])
      .limit(50).get();

    const now = Date.now();
    for (const doc of snap.docs) {
      const data = doc.data();

      // If in sending state, check if claim lease is expired (> 5 min)
      if (data.alertStatus === "sending") {
        const isExpired = (now - (data.alertClaimedAt || 0)) > (ALERT_CLAIM_LEASE_MS || 5 * 60 * 1000);
        if (!isExpired) {
          continue; // Currently being handled by an active worker
        }
      }

      if ((data.alertAttempts || 0) < (MAX_ALERT_ATTEMPTS || 5)) {
        await attemptOperationalAlertClaim(doc.ref, {
          outboxId: doc.id,
          bookingId: data.bookingId,
          bookingRef: data.bookingRef,
          templateKey: data.templateKey,
          recipient: data.recipient,
          attempts: data.attempts,
          reason: data.lastError || "scheduled_reconciliation"
        });
      }
    }
    return null;
  });

/**
 * PackZen 3.0 — Priority One Automation Outbox Background Worker
 * Scheduled every 1 minute. Consumes pending outbox events in bounded batches (max 10)
 * with transactional lease locks and deterministic prioritization.
 */
const automationWorker = require("./automation-worker");
const automationDispatcher = require("./automation-dispatcher");

// PackZen 3.0 Production Outbox Worker:
// Active delivery via Brevo Email (BREVO_SECRETS).
// WhatsApp and n8n secrets are deferred until genuine credentials are provisioned in Secret Manager.
// Non-configured channels gracefully resolve to 'adapter_pending' without blocking queue execution.
exports.processOutboxQueue = functions.region("asia-south1")
  .runWith({ secrets: [...BREVO_SECRETS] })
  .pubsub.schedule("every 1 minutes")
  .timeZone("Asia/Kolkata")
  .onRun(async (context) => {
    const db = admin.firestore();
    const dispatchers = automationDispatcher.createProductionDispatchers(db);
    const stats = await automationWorker.runOutboxWorkerBatch(db, {
      logger: functions.logger,
      dispatchers
    });
    functions.logger.info("outbox_worker_batch_completed", stats);
    return null;
  });

/**
 * Meta WhatsApp Cloud API Webhook Endpoint
 * Safe deploy posture: reads runtime env via getWhatsAppConfig() so missing Secret Manager
 * secrets fail closed at request time without blocking firebase deploy.
 */
const {
  verifyWebhookSignature,
  handleWebhookGet,
  processWebhookBody,
  getWhatsAppConfig
} = require("./channel-whatsapp");

exports.whatsappWebhook = functions.region("asia-south1")
  .https.onRequest(async (req, res) => {
    const config = getWhatsAppConfig();

    if (req.method === "GET") {
      if (!config.verifyToken) return res.status(503).send("WhatsApp webhook not configured");
      const result = handleWebhookGet(req.query, config.verifyToken);
      if (result.status === 200) {
        return res.status(200).send(result.challenge);
      }
      return res.status(403).send("Forbidden");
    }

    if (req.method === "POST") {
      if (!config.appSecret) {
        functions.logger.warn("whatsapp_webhook_unconfigured");
        return res.status(503).json({ ok: false, error: "WhatsApp webhook secret not configured" });
      }
      const signatureHeader = req.headers["x-hub-signature-256"];
      if (!signatureHeader) {
        functions.logger.warn("whatsapp_webhook_missing_signature");
        return res.status(401).send("Missing signature");
      }

      const rawBody = req.rawBody || Buffer.from(JSON.stringify(req.body));
      const isValid = verifyWebhookSignature(rawBody, signatureHeader, config.appSecret);
      if (!isValid) {
        functions.logger.warn("whatsapp_webhook_invalid_signature");
        return res.status(401).send("Invalid signature");
      }

      const db = admin.firestore();
      const assistantMod = require("./assistant");
      const pricingMod = require("./pricing-config");
      const processResults = await processWebhookBody(req.body, {
        db,
        onInboundText: async ({ from, text }) => {
          const pricing = await pricingMod.loadPricingConfig(db, { logger: functions.logger }).catch(() => null);
          return assistantMod.answer(text, { signedIn: false, pricing, catalog: [] });
        }
      });
      functions.logger.info("whatsapp_webhook_processed", processResults);

      return res.status(200).json({ status: "ok" });
    }

    return res.status(405).send("Method Not Allowed");
  });

/**
 * PackZen 3.0 — Phase 2D: Automation Control Center Callables
 * Strictly protected by isCallerAdmin verified owner check.
 */
const automationControl = require("./automation-control");

exports.adminGetAutomationStats = functions.region("asia-south1").https.onCall(async (data, context) => {
  const isAdmin = await isCallerAdmin(admin, context);
  if (!isAdmin) {
    throw new functions.https.HttpsError("permission-denied", "Owner authorization required to access Automation Control Center.");
  }
  try {
    const db = admin.firestore();
    return await automationControl.getAutomationDashboardStats(db, data || {});
  } catch (err) {
    functions.logger.error("automation_stats_error", err.message);
    throw new functions.https.HttpsError("internal", err.message);
  }
});

exports.adminGetAutomationEventDetail = functions.region("asia-south1").https.onCall(async (data, context) => {
  const isAdmin = await isCallerAdmin(admin, context);
  if (!isAdmin) {
    throw new functions.https.HttpsError("permission-denied", "Owner authorization required to inspect automation events.");
  }
  try {
    const db = admin.firestore();
    return await automationControl.getAutomationEventDetail(db, data && data.eventId);
  } catch (err) {
    functions.logger.error("automation_detail_error", err.message);
    if (err.message === "EVENT_NOT_FOUND") {
      throw new functions.https.HttpsError("not-found", "Automation event not found.");
    }
    throw new functions.https.HttpsError("internal", err.message);
  }
});

exports.adminRetryOutboxEvent = functions.region("asia-south1").https.onCall(async (data, context) => {
  const isAdmin = await isCallerAdmin(admin, context);
  if (!isAdmin) {
    throw new functions.https.HttpsError("permission-denied", "Owner authorization required to retry automation events.");
  }
  try {
    const db = admin.firestore();
    return await automationControl.retryOutboxEvent(db, data || {}, context);
  } catch (err) {
    functions.logger.error("automation_retry_error", err.message);
    if (err.message.startsWith("RATE_LIMITED")) {
      throw new functions.https.HttpsError("resource-exhausted", err.message);
    }
    if (err.message.startsWith("INVALID_STATE_TRANSITION")) {
      throw new functions.https.HttpsError("failed-precondition", err.message);
    }
    throw new functions.https.HttpsError("internal", err.message);
  }
});

exports.adminReconcileOutbox = functions.region("asia-south1").https.onCall(async (data, context) => {
  const isAdmin = await isCallerAdmin(admin, context);
  if (!isAdmin) {
    throw new functions.https.HttpsError("permission-denied", "Owner authorization required for outbox reconciliation.");
  }
  try {
    const db = admin.firestore();
    return await automationControl.reconcileOutboxEvents(db, data || {}, context);
  } catch (err) {
    functions.logger.error("automation_reconcile_error", err.message);
    throw new functions.https.HttpsError("internal", err.message);
  }
});

/**
 * PackZen 3.0 — Phase 3: Digital Projects Management Callables
 * Strictly protected by isCallerAdmin verified owner check.
 */
const digitalProjects = require("./digital-projects");

exports.createDigitalProject = functions.region("asia-south1").https.onCall(async (data, context) => {
  const isAdmin = await isCallerAdmin(admin, context);
  if (!isAdmin) {
    throw new functions.https.HttpsError("permission-denied", "Owner authorization required to create digital projects.");
  }
  try {
    const db = admin.firestore();
    return await digitalProjects.createDigitalProject(db, data || {}, context);
  } catch (err) {
    functions.logger.error("create_digital_project_error", err.message);
    if (err.message.startsWith("INVALID_")) {
      throw new functions.https.HttpsError("invalid-argument", err.message);
    }
    if (err.message.startsWith("PROJECT_ALREADY_EXISTS")) {
      throw new functions.https.HttpsError("already-exists", err.message);
    }
    throw new functions.https.HttpsError("internal", err.message);
  }
});

exports.updateDigitalProjectMilestone = functions.region("asia-south1").https.onCall(async (data, context) => {
  const isAdmin = await isCallerAdmin(admin, context);
  if (!isAdmin) {
    throw new functions.https.HttpsError("permission-denied", "Owner authorization required to update project milestones.");
  }
  try {
    const db = admin.firestore();
    return await digitalProjects.updateDigitalProjectMilestone(db, data || {}, context);
  } catch (err) {
    functions.logger.error("update_milestone_error", err.message);
    if (err.message.startsWith("PROJECT_NOT_FOUND")) {
      throw new functions.https.HttpsError("not-found", err.message);
    }
    if (err.message.startsWith("INVALID_") || err.message.startsWith("EXCESSIVE_PAYMENT_AMOUNT") || err.message.startsWith("PAYMENT_REQUEST_MISMATCH")) {
      throw new functions.https.HttpsError("invalid-argument", err.message);
    }
    throw new functions.https.HttpsError("internal", err.message);
  }
});

exports.updateDigitalProject = functions.region("asia-south1").https.onCall(async (data, context) => {
  const isAdmin = await isCallerAdmin(admin, context);
  if (!isAdmin) {
    throw new functions.https.HttpsError("permission-denied", "Owner authorization required to update digital projects.");
  }
  try {
    const db = admin.firestore();
    return await digitalProjects.updateDigitalProject(db, data || {}, context);
  } catch (err) {
    functions.logger.error("update_digital_project_error", err.message);
    if (err.message.startsWith("PROJECT_NOT_FOUND")) {
      throw new functions.https.HttpsError("not-found", err.message);
    }
    if (err.message.startsWith("INVALID_") || err.message.startsWith("EXCESSIVE_PAYMENT_AMOUNT") || err.message.startsWith("PAYMENT_REQUEST_MISMATCH")) {
      throw new functions.https.HttpsError("invalid-argument", err.message);
    }
    throw new functions.https.HttpsError("internal", err.message);
  }
});

exports.getCustomerDigitalProjects = functions.region("asia-south1").https.onCall(async (data, context) => {
  if (!context.auth || !context.auth.uid) {
    throw new functions.https.HttpsError("unauthenticated", "Please sign in to view your Digital projects.");
  }
  try {
    return await digitalProjects.getCustomerDigitalProjects(admin.firestore(), data || {}, context);
  } catch (err) {
    functions.logger.error("customer_digital_projects_error", err.message);
    if (err.message.startsWith("UNAUTHENTICATED")) {
      throw new functions.https.HttpsError("unauthenticated", err.message);
    }
    throw new functions.https.HttpsError("internal", "Could not load Digital projects.");
  }
});

/**
 * PackZen 3.0 — Phase 4B: Owner Command Center & Unified Profile Callables
 * Strictly protected by isCallerAdmin verified owner check.
 */
const unifiedCommand = require("./unified-command");

exports.adminGetExecutiveOverview = functions.region("asia-south1").https.onCall(async (data, context) => {
  const isAdmin = await isCallerAdmin(admin, context);
  if (!isAdmin) {
    throw new functions.https.HttpsError("permission-denied", "Owner authorization required to access Executive Overview.");
  }
  try {
    const db = admin.firestore();
    return await unifiedCommand.getExecutiveOverview(db, data || {});
  } catch (err) {
    functions.logger.error("executive_overview_error", err.message);
    throw new functions.https.HttpsError("internal", err.message);
  }
});

exports.adminGetCustomerUnifiedProfile = functions.region("asia-south1").https.onCall(async (data, context) => {
  const isAdmin = await isCallerAdmin(admin, context);
  if (!isAdmin) {
    throw new functions.https.HttpsError("permission-denied", "Staff authorization required to inspect customer profiles.");
  }
  try {
    const db = admin.firestore();
    return await unifiedCommand.getUnifiedCustomerProfile(db, data || {}, context);
  } catch (err) {
    functions.logger.error("unified_customer_profile_error", err.message);
    if (err.message.startsWith("INVALID_")) {
      throw new functions.https.HttpsError("invalid-argument", err.message);
    }
    throw new functions.https.HttpsError("internal", err.message);
  }
});

exports.adminGetOwnerActionStream = functions.region("asia-south1").https.onCall(async (data, context) => {
  const isAdmin = await isCallerAdmin(admin, context);
  if (!isAdmin) {
    throw new functions.https.HttpsError("permission-denied", "Owner authorization required to access Decision Action Stream.");
  }
  try {
    const db = admin.firestore();
    return await unifiedCommand.getOwnerActionStream(db, data || {});
  } catch (err) {
    functions.logger.error("owner_action_stream_error", err.message);
    throw new functions.https.HttpsError("internal", err.message);
  }
});

exports.adminRecordLedgerEntry = functions.region("asia-south1").https.onCall(async (data, context) => {
  const isAdmin = await isCallerAdmin(admin, context);
  if (!isAdmin) {
    throw new functions.https.HttpsError("permission-denied", "Owner authorization required to record ledger entries.");
  }
  try {
    return await unifiedCommand.recordLedgerEntry(admin.firestore(), data || {}, context);
  } catch (err) {
    functions.logger.error("record_ledger_entry_error", err.message);
    if (err.message.startsWith("INVALID_")) {
      throw new functions.https.HttpsError("invalid-argument", err.message);
    }
    throw new functions.https.HttpsError("internal", err.message);
  }
});

exports.adminUpsertServicePartner = functions.region("asia-south1").https.onCall(async (data, context) => {
  const isAdmin = await isCallerAdmin(admin, context);
  if (!isAdmin) {
    throw new functions.https.HttpsError("permission-denied", "Owner authorization required to manage service partners.");
  }
  try {
    return await unifiedCommand.upsertServicePartner(admin.firestore(), data || {}, context);
  } catch (err) {
    functions.logger.error("upsert_service_partner_error", err.message);
    if (err.message.startsWith("PARTNER_NOT_FOUND")) {
      throw new functions.https.HttpsError("not-found", err.message);
    }
    if (err.message.startsWith("INVALID_")) {
      throw new functions.https.HttpsError("invalid-argument", err.message);
    }
    throw new functions.https.HttpsError("internal", err.message);
  }
});

exports.adminUpdateLeadEcosystem = functions.region("asia-south1").https.onCall(async (data, context) => {
  const isAdmin = await isCallerAdmin(admin, context);
  if (!isAdmin) {
    throw new functions.https.HttpsError("permission-denied", "Owner authorization required to update leads.");
  }
  try {
    return await unifiedCommand.updateLeadEcosystem(admin.firestore(), data || {}, context);
  } catch (err) {
    functions.logger.error("update_lead_ecosystem_error", err.message);
    if (err.message.startsWith("LEAD_NOT_FOUND")) {
      throw new functions.https.HttpsError("not-found", err.message);
    }
    if (err.message.startsWith("INVALID_")) {
      throw new functions.https.HttpsError("invalid-argument", err.message);
    }
    throw new functions.https.HttpsError("internal", err.message);
  }
});

exports.adminAddProspect = functions.region("asia-south1").https.onCall(async (data, context) => {
  const isAdmin = await isCallerAdmin(admin, context);
  if (!isAdmin) {
    throw new functions.https.HttpsError("permission-denied", "Owner authorization required to record prospects.");
  }
  try {
    return await unifiedCommand.addProspectRecord(admin.firestore(), data || {}, context);
  } catch (err) {
    functions.logger.error("add_prospect_error", err.message);
    if (err.message.startsWith("INVALID_")) {
      throw new functions.https.HttpsError("invalid-argument", err.message);
    }
    throw new functions.https.HttpsError("internal", err.message);
  }
});

/**
 * PackZen 3.0 — Phase 4D: Workflow Orchestration Callables
 */
const workflowEngine = require("./workflow-engine");

exports.adminTransitionWorkflowStage = functions.region("asia-south1").https.onCall(async (data, context) => {
  const isAdmin = await isCallerAdmin(admin, context);
  if (!isAdmin) {
    throw new functions.https.HttpsError("permission-denied", "Authorized staff credentials required to transition workflow stages.");
  }
  try {
    const db = admin.firestore();
    return await workflowEngine.transitionWorkflowStage(db, data || {}, context);
  } catch (err) {
    functions.logger.error("transition_workflow_error", err.message);
    if (err.message.startsWith("INVALID_") || err.message.startsWith("WORKFLOW_TRANSITION_REJECTED")) {
      throw new functions.https.HttpsError("invalid-argument", err.message);
    }
    if (err.message.startsWith("PERMISSION_DENIED")) {
      throw new functions.https.HttpsError("permission-denied", err.message);
    }
    throw new functions.https.HttpsError("internal", err.message);
  }
});

exports.adminGetWorkflowHistory = functions.region("asia-south1").https.onCall(async (data, context) => {
  const isAdmin = await isCallerAdmin(admin, context);
  if (!isAdmin) {
    throw new functions.https.HttpsError("permission-denied", "Authorized staff credentials required to view workflow history.");
  }
  try {
    const db = admin.firestore();
    return await workflowEngine.getWorkflowHistory(db, data || {});
  } catch (err) {
    functions.logger.error("workflow_history_error", err.message);
    throw new functions.https.HttpsError("internal", err.message);
  }
});

/**
 * PackZen 3.0 — Phase 4E: Advanced Analytics & Financial Intelligence
 */
const analyticsEngine = require("./analytics-engine");

exports.adminGetAnalyticsReport = functions.region("asia-south1").https.onCall(async (data, context) => {
  const isAdmin = await isCallerAdmin(admin, context);
  if (!isAdmin) {
    throw new functions.https.HttpsError("permission-denied", "Owner authorization required to access Business Intelligence.");
  }
  try {
    const db = admin.firestore();
    return await analyticsEngine.generateAnalyticsReport(db, data || {});
  } catch (err) {
    functions.logger.error("analytics_report_error", err.message);
    throw new functions.https.HttpsError("internal", err.message);
  }
});

/**
 * PackZen 3.0 — Phase 4F: Health & Observability Telemetry
 */
const healthMonitor = require("./health-monitor");

exports.adminGetSystemHealthReport = functions.region("asia-south1").https.onCall(async (data, context) => {
  const isAdmin = await isCallerAdmin(admin, context);
  if (!isAdmin) {
    throw new functions.https.HttpsError("permission-denied", "Owner authorization required to access System Health Telemetry.");
  }
  try {
    const db = admin.firestore();
    return await healthMonitor.getSystemHealthReport(db, data || {});
  } catch (err) {
    functions.logger.error("health_report_error", err.message);
    throw new functions.https.HttpsError("internal", err.message);
  }
});

/**
 * PackZen 3.0 — Central Admin Pricing Config Save & Audit History Callables
 */
exports.adminSavePricingConfig = functions.region("asia-south1").https.onCall(async (data, context) => {
  try {
    return await PRICING_CONFIG_MOD.handleSavePricingConfig(data, context, {
      db: admin.firestore(),
      isAdmin: (ctx) => isCallerAdmin(admin, ctx),
      serverTimestamp: () => admin.firestore.FieldValue.serverTimestamp(),
      now: () => Date.now()
    });
  } catch (err) {
    if (err instanceof PRICING_CONFIG_MOD.PricingConfigError) {
      throw new functions.https.HttpsError(err.code, err.publicMessage);
    }
    functions.logger.error("save_pricing_config_error", err && err.message);
    throw new functions.https.HttpsError("internal", "Could not save pricing configuration.");
  }
});

exports.adminGetPricingHistory = functions.region("asia-south1").https.onCall(async (data, context) => {
  try {
    return await PRICING_CONFIG_MOD.handleGetPricingHistory(data, context, {
      db: admin.firestore(),
      isAdmin: (ctx) => isCallerAdmin(admin, ctx)
    });
  } catch (err) {
    if (err instanceof PRICING_CONFIG_MOD.PricingConfigError) {
      throw new functions.https.HttpsError(err.code, err.publicMessage);
    }
    functions.logger.error("get_pricing_history_error", err && err.message);
    throw new functions.https.HttpsError("internal", "Could not load pricing history.");
  }
});

/**
 * PackZen 3.0 — Partner ID Management & Internal Booking Manager Callables
 */
function buildPartnerDeps() {
  return {
    db: admin.firestore(),
    isAdmin: (ctx) => isCallerAdmin(admin, ctx),
    staffRole: (ctx) => staffRole(ctx),
    serverTimestamp: () => admin.firestore.FieldValue.serverTimestamp(),
    now: () => Date.now(),
    syncClaims: (uid) => authRbac.syncUserClaims(admin, uid),
    revokeRefreshTokens: (uid) => admin.auth().revokeRefreshTokens(uid),
    resolvePartnerAccount: async ({ name, phone, email }, staffUid) => {
      const res = await resolveCustomer(admin, { name, phone, email }, staffUid);
      return { uid: res && res.customerUid, accountCreated: !!(res && res.accountCreated), setPasswordLink: (res && res.setPasswordLink) || null };
    }
  };
}

function partnerCallable(fn) {
  return functions.region("asia-south1").https.onCall(async (data, context) => {
    try {
      return await fn(data, context, buildPartnerDeps());
    } catch (err) {
      if (err instanceof partnerMgmt.PartnerError) {
        throw new functions.https.HttpsError(err.code, err.publicMessage);
      }
      functions.logger.error("partner_management_error", err && err.message);
      throw new functions.https.HttpsError("internal", "Partner operation failed.");
    }
  });
}

exports.adminManagePartnerCategories = partnerCallable(partnerMgmt.handleManagePartnerCategories);
exports.adminCreatePartner           = partnerCallable(partnerMgmt.handleCreatePartner);
exports.adminUpdatePartner           = partnerCallable(partnerMgmt.handleUpdatePartner);
exports.adminListPartners            = partnerCallable(partnerMgmt.handleListPartners);
exports.adminManageCommission        = partnerCallable(partnerMgmt.handleManageCommission);
exports.adminRecordPartnerPayout     = partnerCallable(partnerMgmt.handleRecordPartnerPayout);
exports.getPartnerPortalSummary      = partnerCallable(partnerMgmt.handleGetPartnerPortalSummary);

// B-11: Strict server-side partner KYC & bank isolation (raw values strictly in partnerPrivate/{uid})
const partnerKyc = require("./partner-kyc");
function partnerKycCallable(fn) {
  return functions.region("asia-south1").https.onCall(async (data, context) => {
    try {
      return await fn(data, context, {
        db: admin.firestore(),
        isAdmin: (ctx) => isCallerAdmin(admin, ctx),
        serverTimestamp: () => admin.firestore.FieldValue.serverTimestamp(),
        now: () => Date.now(),
        logger: functions.logger,
        rateLimit: (uid, ctx, opName) => {
          const isRead = opName === "getOwnPartnerKycSummary" || opName === "adminGetPartnerKyc";
          return rateLimit.consumeAll(admin.firestore(), [
            { scope: opName + "Uid", subject: uid, limit: isRead ? 60 : 20, windowMs: 10 * 60 * 1000 },
            { scope: opName + "Ip", subject: rateLimit.clientIp(ctx && ctx.rawRequest), limit: isRead ? 120 : 40, windowMs: 10 * 60 * 1000 },
          ], functions.logger);
        },
      });
    } catch (err) {
      if (err instanceof partnerKyc.KycError) {
        throw new functions.https.HttpsError(err.code, err.publicMessage);
      }
      functions.logger.error("partner_kyc_error", { message: String(err && err.message).slice(0, 120) });
      throw new functions.https.HttpsError("internal", "Partner KYC operation failed.");
    }
  });
}
exports.submitPartnerKyc        = partnerKycCallable(partnerKyc.handleSubmitPartnerKyc);
exports.updatePartnerKycDetails = partnerKycCallable(partnerKyc.handleUpdatePartnerKycDetails);
exports.getOwnPartnerKycSummary = partnerKycCallable(partnerKyc.handleGetOwnPartnerKycSummary);
exports.adminGetPartnerKyc      = partnerKycCallable(partnerKyc.handleAdminGetPartnerKyc);

function buildInternalBookingDeps() {
  return {
    db: admin.firestore(),
    isAdmin: (ctx) => isCallerAdmin(admin, ctx),
    staffRole: (ctx) => staffRole(ctx),
    serverTimestamp: () => admin.firestore.FieldValue.serverTimestamp(),
    increment: (n) => admin.firestore.FieldValue.increment(n),
    now: () => Date.now(),
    resolveCustomer: (cust, staffUid) => resolveCustomer(admin, cust, staffUid),
    emitOutboxTx: async (tx, db, bookingId, doc, nowMs) => {
      const producers = require("./automation-producers");
      await producers.emitBookingCreatedTx(tx, db, bookingId, doc, nowMs);
    }
  };
}

function internalBookingCallable(fn) {
  return functions.region("asia-south1").https.onCall(async (data, context) => {
    try {
      return await fn(data, context, buildInternalBookingDeps());
    } catch (err) {
      if (err instanceof internalBooking.InternalBookingError || err instanceof partnerMgmt.PartnerError) {
        throw new functions.https.HttpsError(err.code, err.publicMessage);
      }
      functions.logger.error("internal_booking_error", err && err.message);
      throw new functions.https.HttpsError("internal", "Internal booking operation failed.");
    }
  });
}

exports.adminSearchCustomers                = internalBookingCallable(internalBooking.handleSearchCustomers);
exports.adminCreateInternalBooking          = internalBookingCallable(internalBooking.handleCreateInternalBooking);
exports.adminEditInternalBooking            = internalBookingCallable(internalBooking.handleEditInternalBooking);
exports.adminRecordInternalPaymentAdjustment = internalBookingCallable(internalBooking.handleRecordInternalPaymentAdjustment);
exports.adminGetBookingDetail               = internalBookingCallable(internalBooking.handleGetBookingDetail);
exports.adminGetInternalBookingDashboard    = internalBookingCallable(internalBooking.handleGetInternalBookingDashboard);

exports.adminManageRoles = functions.region("asia-south1").https.onCall(async (data, context) => {
  try {
    return await authRbac.handleManageRoles(data, context, {
      admin,
      db: admin.firestore(),
      auth: admin.auth(),
      now: () => Date.now(),
      serverTimestamp: () => admin.firestore.FieldValue.serverTimestamp(),
    });
  } catch (err) {
    if (err instanceof authRbac.RbacError) {
      throw new functions.https.HttpsError(err.code, err.publicMessage);
    }
    functions.logger.error("rbac_manage_error", { message: String(err && err.message).slice(0, 120) });
    throw new functions.https.HttpsError("internal", "Role management operation failed.");
  }
});

// Central Customer Identity, Profile, Incomplete Enquiries & Lead Staff Updates
const customerAccount = require("./customer-account");
function customerAccountCallable(handler) {
  return functions.region("asia-south1").https.onCall(async (data, context) => {
    try {
      return await handler(data, context, {
        admin,
        db: admin.firestore(),
        auth: admin.auth(),
        now: () => Date.now(),
        serverTimestamp: () => admin.firestore.FieldValue.serverTimestamp(),
        syncClaims: (uid) => authRbac.syncUserClaims(admin, uid),
      });
    } catch (err) {
      if (err instanceof customerAccount.CustomerAccountError) {
        throw new functions.https.HttpsError(err.code, err.publicMessage);
      }
      functions.logger.error("customer_account_error", { message: String(err && err.message).slice(0, 120) });
      throw new functions.https.HttpsError("internal", "Account operation failed. Please try again.");
    }
  });
}
exports.syncCustomerProfile = customerAccountCallable(customerAccount.handleSyncCustomerProfile);
exports.saveIncompleteEnquiry = customerAccountCallable(customerAccount.handleSaveIncompleteEnquiry);
exports.getCustomerEnquiries = customerAccountCallable(customerAccount.handleGetCustomerEnquiries);
exports.adminUpdateLead = customerAccountCallable(customerAccount.handleAdminUpdateLead);
exports.validateReferralCode = customerAccountCallable(customerAccount.handleValidateReferralCode);

// Idempotency helpers export for testing & validation
exports._idempotency = {
  validateJsonSerializable,
  canonicalize,
  canonicalStringify,
  computeBookingPayloadHash
};
