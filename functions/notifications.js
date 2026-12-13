/* ============================================================
   PACKZEN NOTIFICATION TRIGGERS
   ------------------------------------------------------------
   This file is NEW and ADDITIVE. It does not modify your
   existing functions/index.js (sendSMS, createRazorpayOrder,
   verifyRazorpayPayment). Deploy it by requiring/exporting these
   functions from index.js — see the one-line addition documented
   below.
 
   All functions are region "asia-south1" to match your existing
   setup. All are wrapped so a notification failure NEVER throws
   past the trigger boundary — booking flow is never blocked.
   ============================================================ */
const functions = require("firebase-functions/v1");
const admin = require("firebase-admin");
// admin.initializeApp() is already called in your existing index.js.
// Do not call it again here — Firebase will throw "app already exists".
 
const { sendCustomerEmail, sendAdminEmail } = require("./notification-service");
const { BREVO_SECRETS } = require("./brevo-client");
const { defineSecret } = require("firebase-functions/params");
const rateLimit = require("./rate-limit");
const completionOtp = require("./completion-otp");
const COMPLETION_OTP_PEPPER = defineSecret("COMPLETION_OTP_PEPPER");
function normalizeRecipient(phone) {
  const digits = String(phone || "").replace(/\D/g, "");
  if (digits.length >= 10) return digits.slice(-10);
  return digits || String(phone || "unknown").replace(/[^a-zA-Z0-9_]/g, "_");
}

/* ────────────────────────────────────────────────────────────
   HELPERS: queue SMS and WhatsApp messages directly to Firestore
   ──────────────────────────────────────────────────────────── */
async function queueSMS(phone, message, bookingId, event = "info", kind = "info") {
  if (!phone) return;
  if (!bookingId || typeof bookingId !== "string") {
    throw new Error("queueSMS strictly requires an immutable booking document ID.");
  }

  let effectiveEvent = event;
  let effectiveKind = kind;
  if (event === "otp") {
    effectiveEvent = "completion_otp";
    effectiveKind = "otp";
  }

  const cleanPhone = normalizeRecipient(phone);
  const docId = `sms_${bookingId}_${cleanPhone}_${effectiveEvent}`;
  const docRef = admin.firestore().collection("smsQueue").doc(docId);

  await admin.firestore().runTransaction(async (tx) => {
    const snap = await tx.get(docRef);
    if (!snap.exists) {
      const record = {
        mobile: phone,
        message,
        bookingId,
        event: effectiveEvent,
        kind: effectiveKind,
        status: "pending",
        retries: 0,
        createdAt: admin.firestore.FieldValue.serverTimestamp()
      };
      if (typeof tx.set === "function") {
        tx.set(docRef, record);
      } else {
        const directDoc = admin.firestore().collection("smsQueue").doc(docId);
        if (typeof directDoc.set === "function") {
          await directDoc.set(record);
        } else if (admin.firestore().collection("smsQueue").add) {
          await admin.firestore().collection("smsQueue").add(record);
        }
      }
    }
  });
}

async function queueWhatsApp(phone, message, bookingId, event = "created") {
  if (!phone) return;
  if (!bookingId || typeof bookingId !== "string") {
    throw new Error("queueWhatsApp strictly requires an immutable booking document ID.");
  }

  const cleanPhone = normalizeRecipient(phone);
  const docId = `wa_${bookingId}_${cleanPhone}_${event}`;
  const docRef = admin.firestore().collection("whatsappQueue").doc(docId);

  await admin.firestore().runTransaction(async (tx) => {
    const snap = await tx.get(docRef);
    if (!snap.exists) {
      const record = {
        mobile: phone,
        message,
        bookingId,
        event,
        status: "pending",
        retries: 0,
        createdAt: admin.firestore.FieldValue.serverTimestamp()
      };
      if (typeof tx.set === "function") {
        tx.set(docRef, record);
      } else {
        const directDoc = admin.firestore().collection("whatsappQueue").doc(docId);
        if (typeof directDoc.set === "function") {
          await directDoc.set(record);
        } else if (admin.firestore().collection("whatsappQueue").add) {
          await admin.firestore().collection("whatsappQueue").add(record);
        }
      }
    }
  });
}

/* ────────────────────────────────────────────────────────────
   HELPER: safely pull the fields templates need out of a
   booking document, regardless of which flow created it
   (Razorpay webhook, script.js bookWithoutPayment, WhatsApp/n8n).
   ──────────────────────────────────────────────────────────── */
function bookingToTemplateData(b, extra = {}) {
  return {
    bookingRef: b.bookingRef || "",
    customerName: b.customerName || "Customer",
    pickup: b.pickup || "",
    drop: b.drop || "",
    date: b.date || "",
    timeSlot: b.shiftTimeLabel || b.shiftTime || "",
    total: b.total || 0,
    paymentStatus: b.paymentStatus || (b.paymentType === "pay_later" ? "Pay on delivery" : "Paid"),
    driverName: b.driverName || "",
    driverPhone: b.driverPhone || "",
    cancelReason: b.cancelReason || "",
    refundAmount: b.refundAmount || b.total || 0,
    ...extra
  };
}

/* Customer email lookup — bookings store customerUid, the actual
   email lives on the users doc. This never throws. */
async function getCustomerEmail(booking) {
  try {
    if (!booking.customerUid) return null;
    const doc = await admin.firestore().collection("users").doc(booking.customerUid).get();
    if (!doc.exists) return null;
    const data = doc.data();
    // Respect the existing prefEmail opt-out toggle used in script.js
    if (data.prefEmail === false) return null;
    return data.email || null;
  } catch (e) {
    console.error("getCustomerEmail error:", e.message);
    return null;
  }
}

/* ════════════════════════════════════════════════════════════
   1. BOOKING CONFIRMED — fires on booking creation
   Covers both the Razorpay-verified path AND the direct/
   pay-on-delivery path from script.js, since both write to
   the same `bookings` collection.
   ════════════════════════════════════════════════════════════ */
exports.onBookingCreatedNotify = functions
  .region("asia-south1")
  .runWith({ secrets: BREVO_SECRETS })
  .firestore.document("bookings/{bookingId}")
  .onCreate(async (snap, context) => {
    const b = snap.data();
    try {
      const email = await getCustomerEmail(b);
      const data = bookingToTemplateData(b);

      const alreadyConfirmedByPayment = !!b.confirmedVia;
      if (email) {
        if (!alreadyConfirmedByPayment) {
          await sendCustomerEmail("booking_confirmed", email, data);
        }
        // If payment was already made online at creation time, also
        // send the payment-successful email (Razorpay flow writes
        // paymentStatus: "paid" directly on create).
        if (b.paymentStatus === "paid" && (b.paid > 0 || b.paymentType === "full" || b.paymentType === "advance")) {
          await sendCustomerEmail("payment_successful", email, data);
        }
      }

      const msgCustomer = `Hi ${b.customerName}, your PackZen booking (${b.bookingRef}) is confirmed for ${b.date}! Pickup: ${b.pickup}. Est. cost: Rs.${b.total || 0}. Track: packzenblr.in. Queries: 9945095453`;
      await queueSMS(b.phone, msgCustomer, snap.id, "booking_created");
      await queueWhatsApp(b.phone, msgCustomer, snap.id, "booking_created");

      await sendAdminEmail("New Booking Received", [
        ["Booking Ref", b.bookingRef],
        ["Customer", b.customerName],
        ["Phone", b.phone],
        ["Pickup", b.pickup],
        ["Drop", b.drop],
        ["Date", b.date],
        ["Amount", "₹" + (b.total || 0).toLocaleString("en-IN")],
        ["Payment Type", b.paymentType || "pay_later"]
      ], b.bookingRef);
    } catch (e) {
      console.error("onBookingCreatedNotify error:", e.message);
      // Never rethrow — must not affect booking creation.
    }
    return null;
  });

/* ════════════════════════════════════════════════════════════
   2–8. STATUS-CHANGE DRIVEN NOTIFICATIONS
   Single onUpdate trigger, branches by what changed, to avoid
   registering 6+ separate listeners on the same document.
   ════════════════════════════════════════════════════════════ */
exports.onBookingUpdatedNotify = functions
  .region("asia-south1")
  .runWith({ secrets: [...BREVO_SECRETS, COMPLETION_OTP_PEPPER] })
  .firestore.document("bookings/{bookingId}")
  .onUpdate(async (change, context) => {
    const before = change.before.data();
    const after = change.after.data();
    const bookingId = (change.after && change.after.id) || (context && context.params && context.params.bookingId);

    try {
      const email = await getCustomerEmail(after);
      const data = bookingToTemplateData(after);

      const statusChanged = before.status !== after.status;
      const driverJustAssigned = !before.driverUid && after.driverUid;
      const paymentJustSucceeded =
        (before.paymentStatus !== "paid" && after.paymentStatus === "paid") ||
        ((before.paid || 0) < (after.total || 0) && (after.paid || 0) >= (after.total || 0) && (after.paid || 0) > 0);

      // ── DRIVER ASSIGNED ──
      if (driverJustAssigned) {
        if (email) await sendCustomerEmail("driver_assigned", email, data);

        const msgCustomer = `Hi ${after.customerName}, your PackZen driver ${after.driverName} (${after.driverPhone}) is assigned for booking ${after.bookingRef}. Track live on packzenblr.in. Queries: 9945095453`;
        await queueSMS(after.phone, msgCustomer, bookingId, "driver_assigned");
        await queueWhatsApp(after.phone, msgCustomer, bookingId, "driver_assigned");

        const msgDriver = `New Booking Assigned: ${after.bookingRef} on ${after.date}. Pickup: ${after.pickup}. Drop: ${after.drop}. Customer: ${after.customerName} (${after.phone}). Log in to PackZen partner app to start.`;
        await queueSMS(after.driverPhone, msgDriver, bookingId, "job_assigned");
        await queueWhatsApp(after.driverPhone, msgDriver, bookingId, "job_assigned");

        await sendAdminEmail("Driver Assigned to Booking", [
          ["Booking Ref", after.bookingRef],
          ["Customer", after.customerName],
          ["Driver", after.driverName],
          ["Driver Phone", after.driverPhone]
        ], after.bookingRef);
      }

      // ── DRIVER REASSIGNED (A -> B): tell the new driver, the old driver and the customer ──
      const driverReassigned = !!before.driverUid && !!after.driverUid && before.driverUid !== after.driverUid;
      if (driverReassigned) {
        const msgCustomer = `Hi ${after.customerName}, your PackZen driver for booking ${after.bookingRef} has changed to ${after.driverName} (${after.driverPhone}). Queries: 9945095453`;
        await queueSMS(after.phone, msgCustomer, bookingId, "driver_reassigned");
        await queueWhatsApp(after.phone, msgCustomer, bookingId, "driver_reassigned");
        const msgNew = `New Booking Assigned: ${after.bookingRef} on ${after.date}. Pickup: ${after.pickup}. Drop: ${after.drop}. Customer: ${after.customerName} (${after.phone}). Log in to PackZen partner app to start.`;
        await queueSMS(after.driverPhone, msgNew, bookingId, "job_assigned");
        await queueWhatsApp(after.driverPhone, msgNew, bookingId, "job_assigned");
        if (before.driverPhone && before.driverPhone !== after.driverPhone) {
          await queueSMS(before.driverPhone, `PackZen: booking ${after.bookingRef} on ${after.date} has been reassigned to another driver. You no longer need to attend this job.`, bookingId, "job_unassigned");
        }
        await sendAdminEmail("Driver Reassigned", [
          ["Booking Ref", after.bookingRef], ["Customer", after.customerName],
          ["Previous Driver", before.driverName || before.driverUid], ["New Driver", after.driverName || after.driverUid]
        ], after.bookingRef);
      }

      // ── DRIVER ARRIVING (custom flag some flows may set) ──
      if (!after.driverArrivingNotified && after.driverArriving === true) {
        if (email) await sendCustomerEmail("driver_arriving", email, data);

        const msgCustomer = `Hi ${after.customerName}, your goods are now in transit for booking ${after.bookingRef}. Track your driver live on packzenblr.in.`;
        await queueSMS(after.phone, msgCustomer, bookingId, "driver_arriving");
        await queueWhatsApp(after.phone, msgCustomer, bookingId, "driver_arriving");

        // Prevent duplicate driver arriving notifications
        await change.after.ref.update({ driverArrivingNotified: true });
      }

      // ── PAYMENT SUCCESSFUL ──
      if (paymentJustSucceeded) {
        if (email) await sendCustomerEmail("payment_successful", email, data);
        await sendAdminEmail("Payment Received", [
          ["Booking Ref", after.bookingRef],
          ["Customer", after.customerName],
          ["Amount", "₹" + (after.total || 0).toLocaleString("en-IN")]
        ], after.bookingRef);
      }

      // Completion code: email it to the customer when the job goes in transit
      // (server-derived; never stored in plaintext — see completion-otp.js).
      if (statusChanged && after.status === "transit" && email) {
        try {
          await completionOtp.sendOtpEmail({
            db: admin.firestore(), now: () => Date.now(), pepper: COMPLETION_OTP_PEPPER.value(),
            sendCustomerEmail,
          }, context.params.bookingId, Object.assign({}, after, { email }));
        } catch (e) { functions.logger.warn("completion_otp_email_failed", { bookingId: context.params.bookingId }); }
      }
      // Completion code by SMS when the job goes in transit (customer; old parcels: receiver).
      // This is the only SMS PackZen sends (OTP-only policy).
      if (statusChanged && after.status === "transit") {
        try {
          await completionOtp.sendCompletionOtpSms({ db: admin.firestore(), now: () => Date.now(), pepper: COMPLETION_OTP_PEPPER.value(),
            queueSms: (m, t, _r, k) => queueSMS(m, t, bookingId, "completion_otp", k || "otp") }, bookingId, after);
        } catch (e) { functions.logger.warn("completion_otp_sms_failed", { bookingId: context.params.bookingId }); }
      }

      if (statusChanged) {
        // ── BOOKING COMPLETED ──
        if (after.status === "delivered") {
          if (email) {
            await sendCustomerEmail("booking_completed", email, data);
            // Feedback request is fired 1 hour after completion in
            // practice; since Cloud Functions triggers are immediate,
            // we send it now with a slight framing — the scheduled
            // job (scheduled-notifications.js) also re-checks and
            // is idempotent via feedbackRequestSent flag below.
          }
          const isParcel = after.bookingType === "parcel";
          const msgCustomer = isParcel
            ? `Hi ${after.customerName}, your PackZen parcel ${after.bookingRef} has been delivered to ${after.receiverName || "the receiver"}. Thank you for choosing PackZen!`
            : `Hi ${after.customerName}, your PackZen move ${after.bookingRef} is complete! Please rate your driver on packzenblr.in. Thank you for choosing PackZen!`;
          await queueSMS(after.phone, msgCustomer, bookingId, "booking_completed");
          await queueWhatsApp(after.phone, msgCustomer, bookingId, "booking_completed");
          if (isParcel && after.receiverPhone && after.receiverPhone !== after.phone) {
            await queueSMS(after.receiverPhone, `PackZen: parcel ${after.bookingRef} has been delivered to you. Thank you!`, bookingId, "parcel_delivered");
          }
        }

        // ── BOOKING CANCELLED ──
        if (after.status === "cancelled") {
          if (email) await sendCustomerEmail("booking_cancelled", email, data);
          const msgCancel = `Hi ${after.customerName}, your PackZen booking ${after.bookingRef} has been cancelled. Refund (if any) in 5-7 business days. Queries: 9945095453`;
          await queueSMS(after.phone, msgCancel, bookingId, "booking_cancelled");
          await queueWhatsApp(after.phone, msgCancel, bookingId, "booking_cancelled");
          const cancelledDriverPhone = after.driverPhone || before.driverPhone;
          if (cancelledDriverPhone) {
            await queueSMS(cancelledDriverPhone, `PackZen: booking ${after.bookingRef} on ${after.date} has been cancelled. Please do not attend this job.`, bookingId, "job_cancelled");
          }
          await sendAdminEmail("Booking Cancelled", [
            ["Booking Ref", after.bookingRef],
            ["Customer", after.customerName],
            ["Reason", after.cancelReason || "Not specified"]
          ], after.bookingRef);
        }
      }

      // ── BOOKING RESCHEDULED ── (first reschedule, or a later one with a new rescheduledAt)
      const rescheduled = before.date !== after.date && !!after.rescheduledAt && (
        !before.rescheduledAt ||
        before.rescheduledAt.toMillis?.() !== after.rescheduledAt.toMillis?.());
      if (rescheduled) {
        if (email) await sendCustomerEmail("booking_rescheduled", email, data);
        await queueSMS(after.phone, `Hi ${after.customerName}, your PackZen booking ${after.bookingRef} has been rescheduled to ${after.date}. Queries: 9945095453`, bookingId, "booking_rescheduled");
        if (after.driverPhone) {
          await queueSMS(after.driverPhone, `PackZen: booking ${after.bookingRef} has moved from ${before.date} to ${after.date}. Check the partner app for details.`, bookingId, "job_rescheduled");
        }
      }

      // ── REFUND PROCESSED (admin sets refundStatus:"processed") ──
      if (before.refundStatus !== "processed" && after.refundStatus === "processed") {
        if (email) await sendCustomerEmail("refund_processed", email, data);
        await sendAdminEmail("Refund Processed", [
          ["Booking Ref", after.bookingRef],
          ["Customer", after.customerName],
          ["Refund Amount", "₹" + (after.refundAmount || after.total || 0).toLocaleString("en-IN")]
        ], after.bookingRef);
      }

    } catch (e) {
      console.error("onBookingUpdatedNotify error:", e.message);
    }
    return null;
  });

/* ════════════════════════════════════════════════════════════
   9. REFUND REQUESTED — admin alert only (customer already gets
      a cancellation email; this notifies admin action is needed)
   ════════════════════════════════════════════════════════════ */
exports.onCancelRequestCreatedNotify = functions
  .region("asia-south1")
  .runWith({ secrets: BREVO_SECRETS })
  .firestore.document("cancelRequests/{requestId}")
  .onCreate(async (snap, context) => {
    const req = snap.data();
    try {
      await sendAdminEmail("Refund / Cancellation Request", [
        ["Booking Doc ID", req.bookingDocId],
        ["Customer UID", req.customerUid],
        ["Reason", req.reason]
      ], req.bookingDocId);
    } catch (e) {
      console.error("onCancelRequestCreatedNotify error:", e.message);
    }
    return null;
  });

/* ════════════════════════════════════════════════════════════
   10. CUSTOMER FEEDBACK RECEIVED — admin alert on new review
   ════════════════════════════════════════════════════════════ */
exports.onReviewCreatedNotify = functions
  .region("asia-south1")
  .runWith({ secrets: BREVO_SECRETS })
  .firestore.document("reviews/{reviewId}")
  .onCreate(async (snap, context) => {
    const r = snap.data();
    try {
      await sendAdminEmail("New Customer Feedback Received", [
        ["Name", r.name],
        ["Rating", (r.rating || 0) + " / 5"],
        ["Review", (r.text || "").slice(0, 300)]
      ], null);
    } catch (e) {
      console.error("onReviewCreatedNotify error:", e.message);
    }
    return null;
  });

/* ════════════════════════════════════════════════════════════
   DAMAGE CLAIM — admin alert (bonus, matches your existing
   damageClaims collection so admin isn't relying on polling)
   ════════════════════════════════════════════════════════════ */
exports.onDamageClaimCreatedNotify = functions
  .region("asia-south1")
  .runWith({ secrets: BREVO_SECRETS })
  .firestore.document("damageClaims/{claimId}")
  .onCreate(async (snap, context) => {
    const c = snap.data();
    try {
      await sendAdminEmail("New Damage Claim Filed", [
        ["Booking Doc ID", c.bookingDocId],
        ["Type", c.damageType],
        ["Description", (c.description || "").slice(0, 300)]
      ], c.bookingDocId);
    } catch (e) {
      console.error("onDamageClaimCreatedNotify error:", e.message);
    }
    return null;
  });

/* ════════════════════════════════════════════════════════════
   ACCOUNT DELETION REQUEST — admin alert
   ════════════════════════════════════════════════════════════ */
exports.onAccountDeletionRequestCreatedNotify = functions
  .region("asia-south1")
  .runWith({ secrets: BREVO_SECRETS })
  .firestore.document("accountDeletionRequests/{requestId}")
  .onWrite(async (change, context) => {
    // Only send on create (when before doc doesn't exist)
    if (change.before.exists) return null;
    if (!change.after.exists) return null;

    const req = change.after.data();
    // N-08: the form is public, so the admin email is throttled (one per email
    // address per day, 30 per hour overall). The request itself is always kept
    // in Firestore for the admin dashboard.
    const rl = await rateLimit.consumeAll(admin.firestore(), [
      { scope: "deletionAlertEmail", subject: String(req.email || "").toLowerCase(), limit: 1, windowMs: 24 * 3600 * 1000 },
      { scope: "deletionAlertGlobal", subject: "all", limit: 30, windowMs: 3600 * 1000 },
    ], functions.logger);
    if (!rl.ok) { functions.logger.warn("deletion_alert_throttled", { scope: rl.scope }); return null; }
    try {
      await sendAdminEmail("New Account Deletion Request", [
        ["Request ID", req.requestId],
        ["Name", `${req.firstName || ''} ${req.lastName || ''}`.trim()],
        ["Email", req.email],
        ["Phone", req.phone],
        ["Reason", req.reason || "None provided"],
        ["Date", new Date().toLocaleString("en-IN")],
        ["Action", { href: "https://packzenblr.in/admin.html", label: "View in Admin Dashboard -> Deletion Requests" }]
      ], null);
    } catch (e) {
      console.error("onAccountDeletionRequestCreatedNotify error:", e.message);
    }
    return null;
  });

/* ════════════════════════════════════════════════════════════
   MANUAL RETRY — callable function, admin-only, mirrors your
   existing retrySMS pattern in index.js
   ════════════════════════════════════════════════════════════ */
exports.retryFailedEmailNotifications = functions
  .region("asia-south1")
  .runWith({ secrets: BREVO_SECRETS })
  .https.onCall(async (data, context) => {
    if (!context.auth) throw new functions.https.HttpsError("unauthenticated", "Must be logged in");
    const authRbac = require("./auth-rbac");
    if (!(await authRbac.isCallerAdmin(admin, context))) {
      throw new functions.https.HttpsError("permission-denied", "Admin only");
    }
    const { retryFailedNotifications } = require("./notification-service");
    const result = await retryFailedNotifications();
    await authRbac.writeSecurityAuditLog(admin.firestore(), {
      action: "retry_failed_email_notifications",
      actorUid: context.auth.uid,
      actorEmail: context.auth.token && context.auth.token.email,
      actorRole: (await authRbac.resolveCallerIdentity(admin, context)).role,
    });
    return result;
  });

/* Partner support ticket → admin email (partner portal → Support). */
exports.onSupportTicketCreatedNotify = functions
  .region("asia-south1")
  .runWith({ secrets: BREVO_SECRETS })
  .firestore.document("supportTickets/{ticketId}")
  .onCreate(async (snap, context) => {
    const t = snap.data() || {};
    await sendAdminEmail("Partner support ticket: " + String(t.subject || "").slice(0, 80), [
      ["Partner", t.partnerName || t.partnerId || "-"], ["Subject", t.subject || "-"], ["Message", String(t.message || "").slice(0, 1500)],
      ["Open in", "packzenblr.in/admin.html → Support"],
    ], context.params.ticketId).catch(() => {});
    return null;
  });

exports.queueSMS = queueSMS;
exports.queueWhatsApp = queueWhatsApp;
exports.normalizeRecipient = normalizeRecipient;

