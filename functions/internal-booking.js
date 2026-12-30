/**
 * PackZen 3.0 — Unified Internal Booking Manager (Logistics, Home Services, Digital)
 * ------------------------------------------------------------------------------------
 * Authoritative backend module allowing authorized staff to:
 *   - Search existing customers or create customer records cleanly
 *   - Create manual / offline / historical bookings with unlimited custom items,
 *     itemized charges, independent agreed price overrides, advance, vendor cost,
 *     partner attribution (PZP-YYYY-XXXXXX), and profit calculation
 *   - Edit bookings with full field-level audit diffs (bookingAuditLogs + events)
 *   - Record append-only payment additions, adjustments, and reversals (never deletes history)
 *   - Query unified KPI dashboard metrics & full booking details from live Firestore data
 */
"use strict";

const partnerMgmt = require("./partner-management");

class InternalBookingError extends Error {
  constructor(code, msg) {
    super(msg);
    this.code = code;
    this.publicMessage = msg;
  }
}

const BOOKING_STATUS_CONFIG = Object.freeze([
  { id: "enquiry", label: "Enquiry", group: "pipeline" },
  { id: "quotation_sent", label: "Quotation Sent", group: "pipeline" },
  { id: "follow_up_required", label: "Follow-up Required", group: "pipeline" },
  { id: "pending_confirmation", label: "Pending Confirmation", group: "pipeline" },
  { id: "confirmed", label: "Confirmed", group: "active" },
  { id: "advance_pending", label: "Advance Pending", group: "active" },
  { id: "advance_received", label: "Advance Received", group: "active" },
  { id: "scheduled", label: "Scheduled", group: "active" },
  { id: "packing_in_progress", label: "Packing in Progress", group: "execution" },
  { id: "pickup_completed", label: "Pickup Completed", group: "execution" },
  { id: "in_transit", label: "In Transit", group: "execution" },
  { id: "delivered", label: "Delivered", group: "closed_won" },
  { id: "completed", label: "Completed", group: "closed_won" },
  { id: "cancelled", label: "Cancelled", group: "closed_lost" },
  { id: "rejected", label: "Rejected", group: "closed_lost" },
  { id: "not_converted", label: "Not Converted", group: "closed_lost" },
  { id: "on_hold", label: "On Hold", group: "hold" }
]);

const VALID_BOOKING_STATUSES = new Set([
  ...BOOKING_STATUS_CONFIG.map((x) => x.id),
  // Legacy live booking statuses kept compatible
  "pending", "assigned", "accepted", "on_the_way", "arrived", "in_progress", "quote"
]);

const VALID_DIVISIONS = ["logistics", "home_services", "digital"];

const BOOKING_ATTRIBUTIONS = [
  "direct_packzen",
  "website_enquiry",
  "whatsapp_enquiry",
  "phone_enquiry",
  "instagram_enquiry",
  "google_enquiry",
  "referral_booking",
  "partner_booking",
  "existing_customer",
  "other"
];

function s(v, max = 300) {
  return String(v == null ? "" : v).trim().slice(0, max);
}

function num(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function roundMoney(v) {
  return Math.round(num(v, 0));
}

function normalizePhone(raw) {
  const digits = String(raw || "").replace(/\D/g, "");
  const ten = digits.length >= 10 ? digits.slice(-10) : digits;
  return /^[6-9]\d{9}$/.test(ten) ? ten : "";
}

function normalizeEmail(raw) {
  const e = s(raw, 160).toLowerCase();
  if (!e) return "";
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) ? e : null;
}

function newInternalBookingRef(nowMs) {
  const tail = Math.random().toString(36).slice(2, 6).toUpperCase();
  return "PKZ-" + (nowMs || Date.now()).toString(36).toUpperCase() + tail;
}

function parseDateToMs(dateStr, fallbackMs) {
  const raw = s(dateStr, 32);
  if (/^\d{4}-\d{2}-\d{2}/.test(raw)) {
    const ms = Date.parse(raw.slice(0, 10) + "T09:00:00+05:30");
    if (Number.isFinite(ms)) return ms;
  }
  return fallbackMs;
}

function normalizeItems(rawItems) {
  if (!Array.isArray(rawItems)) return [];
  const clean = [];
  for (const it of rawItems.slice(0, 150)) {
    if (!it || typeof it !== "object") continue;
    const name = s(it.name || it.itemName || it.title, 160);
    if (!name) continue;
    const qty = Math.max(0, Math.min(10000, num(it.qty ?? it.quantity, 1)));
    const unitPrice = Math.max(0, roundMoney(it.unitPrice ?? it.price ?? 0));
    const lineTotal = Math.round(qty * unitPrice);
    clean.push({
      name,
      qty,
      unitPrice,
      lineTotal,
      category: s(it.category, 60),
      notes: s(it.notes, 200)
    });
  }
  return clean;
}

function sanitizeAttachments(rawList) {
  if (!Array.isArray(rawList)) return [];
  return rawList.slice(0, 30).map((att) => {
    if (!att || typeof att !== "object") return null;
    const url = s(att.url, 500);
    const storagePath = s(att.storagePath, 400);
    const name = s(att.name || att.title || "Document", 140);
    if (!url && !storagePath && !name) return null;
    const clean = {
      id: s(att.id, 64) || ("att_" + Math.random().toString(36).slice(2, 9)),
      name,
      url,
      mimeType: s(att.mimeType, 80),
      addedAtMs: num(att.addedAtMs, Date.now())
    };
    if (storagePath) clean.storagePath = storagePath;
    return clean;
  }).filter(Boolean);
}

function normalizeChargesAndTotals(input, items, cur = {}) {
  const itemsTotal = items.reduce((sum, x) => sum + roundMoney(x.lineTotal), 0);
  const packingCharges = Math.max(0, roundMoney(input.packingCharges ?? cur.packingCharges ?? 0));
  const labourCharges = Math.max(0, roundMoney(input.labourCharges ?? cur.labourCharges ?? 0));
  const transportationCharges = Math.max(0, roundMoney(input.transportationCharges ?? cur.transportationCharges ?? 0));
  const miscCharges = Math.max(0, roundMoney(input.miscCharges ?? cur.miscCharges ?? 0));
  const discount = Math.max(0, roundMoney(input.discount ?? cur.discount ?? 0));
  const taxAmount = Math.max(0, roundMoney(input.taxAmount ?? cur.taxAmount ?? 0));

  const grossQuotation = itemsTotal + packingCharges + labourCharges + transportationCharges + miscCharges;
  const computedQuotation = Math.max(0, grossQuotation - discount + taxAmount);

  const hasExplicitQuotation = input.totalQuotation !== undefined && input.totalQuotation !== null && input.totalQuotation !== "";
  const totalQuotation = hasExplicitQuotation ? Math.max(0, roundMoney(input.totalQuotation)) : computedQuotation;

  const hasAgreedOverride = input.finalAgreedAmount !== undefined && input.finalAgreedAmount !== null && input.finalAgreedAmount !== "";
  const finalAgreedAmount = hasAgreedOverride
    ? Math.max(0, roundMoney(input.finalAgreedAmount))
    : (cur.finalAgreedAmount !== undefined && !hasExplicitQuotation && !input._recalcAgreed ? roundMoney(cur.finalAgreedAmount) : totalQuotation);

  return {
    itemsTotal,
    packingCharges,
    labourCharges,
    transportationCharges,
    miscCharges,
    discount,
    taxAmount,
    totalQuotation,
    finalAgreedAmount
  };
}

function computePaidSummary(payments, finalAgreedAmount) {
  const list = Array.isArray(payments) ? payments : [];
  const paid = list.reduce((sum, p) => sum + roundMoney(p.signedAmount ?? p.amount ?? 0), 0);
  const netPaid = Math.max(0, paid);
  const balanceDue = Math.max(0, roundMoney(finalAgreedAmount) - netPaid);
  let paymentStatus = "unpaid";
  if (paid < 0 || (list.some((p) => p.kind === "refund_reversal") && netPaid === 0)) {
    paymentStatus = "refunded";
  } else if (finalAgreedAmount > 0 && netPaid >= roundMoney(finalAgreedAmount)) {
    paymentStatus = "paid";
  } else if (netPaid > 0) {
    paymentStatus = "partial";
  }
  return { paid: netPaid, balanceDue, paymentStatus };
}

function inferDivision(raw) {
  const v = s(raw, 40).toLowerCase();
  if (VALID_DIVISIONS.includes(v)) return v;
  if (v === "home" || v === "home-services" || v === "appliances") return "home_services";
  if (v === "web" || v === "seo" || v === "tech") return "digital";
  return "logistics";
}

function isCommissionEligibleStatus(status, allowCancelled) {
  const st = s(status, 40).toLowerCase();
  if (partnerMgmt.NON_COMMISSIONABLE_BOOKING_STATUSES.includes(st)) return !!allowCancelled;
  return true;
}

const authRbac = require("./auth-rbac");

async function resolveRole(context, deps) {
  if (!context || !context.auth) throw new InternalBookingError("unauthenticated", "Please sign in.");
  const identity = await authRbac.resolveCallerIdentity(deps && deps.db, context);
  if (identity.suspended) {
    throw new InternalBookingError("permission-denied", "Staff account is suspended.");
  }
  const role = deps.staffRole ? await deps.staffRole(context) : ((await deps.isAdmin(context)) ? "admin" : null);
  if (!["super_admin", "admin", "manager", "advisor"].includes(role)) {
    throw new InternalBookingError("permission-denied", "Staff authorization required.");
  }
  return role;
}

/**
 * Staff: Search existing customers by name, phone, or email across users and recent bookings
 */
async function handleSearchCustomers(data, context, deps) {
  await resolveRole(context, deps);
  const query = s(data && data.query, 100).toLowerCase();
  const digits = query.replace(/\D/g, "");
  const db = deps.db;

  const [usersSnap, bookingsSnap] = await Promise.all([
    db.collection("users").limit(250).get(),
    db.collection("bookings").limit(300).get()
  ]);

  const byKey = new Map();
  const upsert = (rec) => {
    const key = rec.customerUid || ("ph_" + (rec.phone || rec.email || Math.random()));
    const prev = byKey.get(key) || {
      customerUid: rec.customerUid || null,
      name: "",
      phone: "",
      altPhone: "",
      email: "",
      address: "",
      bookingsCount: 0,
      lastBookingDate: ""
    };
    byKey.set(key, {
      customerUid: prev.customerUid || rec.customerUid || null,
      name: prev.name || rec.name || "",
      phone: prev.phone || rec.phone || "",
      altPhone: prev.altPhone || rec.altPhone || "",
      email: prev.email || rec.email || "",
      address: prev.address || rec.address || "",
      bookingsCount: prev.bookingsCount + (rec.isBooking ? 1 : 0),
      lastBookingDate: (rec.lastBookingDate && (!prev.lastBookingDate || rec.lastBookingDate > prev.lastBookingDate))
        ? rec.lastBookingDate : prev.lastBookingDate
    });
  };

  (usersSnap.docs || []).forEach((doc) => {
    const u = doc.data() || {};
    if (u.role && !["customer", "partner", "driver"].includes(u.role)) return;
    upsert({
      customerUid: doc.id,
      name: s(u.name || u.displayName, 120),
      phone: normalizePhone(u.phone),
      altPhone: normalizePhone(u.altPhone),
      email: s(u.email, 160),
      address: s(u.address, 240),
      isBooking: false
    });
  });

  (bookingsSnap.docs || []).forEach((doc) => {
    const b = doc.data() || {};
    upsert({
      customerUid: b.customerUid || null,
      name: s(b.customerName, 120),
      phone: normalizePhone(b.phone),
      altPhone: normalizePhone(b.altPhone),
      email: s(b.email, 160),
      address: s(b.customerAddress || b.pickup, 240),
      isBooking: true,
      lastBookingDate: s(b.date, 20)
    });
  });

  let results = Array.from(byKey.values()).filter((c) => c.name || c.phone || c.email);
  if (query) {
    results = results.filter((c) => {
      if (digits.length >= 4 && (c.phone.includes(digits) || c.altPhone.includes(digits))) return true;
      return c.name.toLowerCase().includes(query) || c.email.toLowerCase().includes(query) || c.phone.includes(query);
    });
  }

  return { customers: results.slice(0, 40) };
}

/**
 * Staff/Admin: Create internal booking (supports manual, offline, and historical bookings)
 */
async function handleCreateInternalBooking(data, context, deps) {
  const role = await resolveRole(context, deps);
  const d = data && typeof data === "object" ? data : {};
  const db = deps.db;
  const nowMs = deps.now ? deps.now() : Date.now();

  const customerName = s(d.customerName, 120);
  if (customerName.length < 2) throw new InternalBookingError("invalid-argument", "Customer name is required.");

  const phone = normalizePhone(d.phone);
  if (!phone) throw new InternalBookingError("invalid-argument", "Valid 10-digit customer mobile number is required.");

  const altPhoneRaw = s(d.altPhone, 24);
  const altPhone = altPhoneRaw ? normalizePhone(altPhoneRaw) : "";
  if (altPhoneRaw && !altPhone) throw new InternalBookingError("invalid-argument", "Alternate mobile number is invalid.");

  const email = normalizeEmail(d.email);
  if (email === null) throw new InternalBookingError("invalid-argument", "Customer email address is invalid.");

  const division = inferDivision(d.division);
  const serviceCategory = s(d.serviceCategory, 80);
  const serviceType = s(d.serviceType || d.moveType || "custom", 80);
  const description = s(d.description || d.customServiceDetails, 1000);
  const status = VALID_BOOKING_STATUSES.has(s(d.status, 40)) ? s(d.status, 40) : "confirmed";
  const attributionSource = BOOKING_ATTRIBUTIONS.includes(s(d.attributionSource, 40))
    ? s(d.attributionSource, 40)
    : ((d.partnerId || d.partnerDocId || d.referralCode) ? "partner_booking" : "direct_packzen");

  const isHistorical = d.isHistorical === true;
  const originalBookingDate = s(d.originalBookingDate || d.date, 32) || new Date(nowMs + 5.5 * 3600000).toISOString().slice(0, 10);
  const effectiveBookingMs = isHistorical ? parseDateToMs(originalBookingDate, nowMs) : nowMs;

  const items = normalizeItems(d.items);
  const charges = normalizeChargesAndTotals(d, items, {});

  const advanceReceived = Math.max(0, roundMoney(d.advanceReceived ?? d.paid ?? 0));
  const vendorCost = Math.max(0, roundMoney(d.vendorCost ?? 0));
  const expensesList = Array.isArray(d.expenses)
    ? d.expenses.slice(0, 50).map((ex) => ({
      label: s(ex && ex.label, 120) || "Expense",
      category: s(ex && ex.category, 60) || "general",
      amount: Math.max(0, roundMoney(ex && ex.amount))
    })).filter((ex) => ex.amount > 0)
    : [];
  const additionalExpenses = (d.additionalExpenses !== undefined && d.additionalExpenses !== null && d.additionalExpenses !== "")
    ? Math.max(0, roundMoney(d.additionalExpenses))
    : expensesList.reduce((sum, ex) => sum + ex.amount, 0);
  const paymentMethod = s(d.paymentMethod || (advanceReceived > 0 ? "upi" : "pay_later"), 40);
  const paymentReference = s(d.paymentReference, 100);

  let customerUid = s(d.customerUid, 128) || null;
  let customerAccountInfo = null;
  if (!customerUid && d.createCustomerIfMissing !== false && typeof deps.resolveCustomer === "function" && (email || phone)) {
    try {
      customerAccountInfo = await deps.resolveCustomer({ name: customerName, phone, email: email || "" }, context.auth.uid);
      if (customerAccountInfo && customerAccountInfo.customerUid) {
        customerUid = customerAccountInfo.customerUid;
      }
    } catch (_) {
      // Do not fail manual booking creation if Auth lookup is unavailable offline/mocked
    }
  }

  const bookingRefStr = s(d.bookingRef, 40) || newInternalBookingRef(nowMs);
  const leadId = s(d.leadId, 128) || null;
  const requestId = s(d.requestId, 64).replace(/[^A-Za-z0-9_-]/g, "");
  const idemRef = requestId ? db.collection("internalBookingIdempotency").doc(`${context.auth.uid}_${requestId}`) : null;
  const bRef = db.collection("bookings").doc();

  const initialPayments = [];
  if (advanceReceived > 0) {
    initialPayments.push({
      txId: "pay_" + nowMs + "_1",
      kind: "advance",
      amount: advanceReceived,
      signedAmount: advanceReceived,
      paymentMethod,
      paymentReference,
      note: isHistorical ? "Historical advance recorded" : "Initial advance collected",
      recordedAtMs: effectiveBookingMs,
      recordedBy: context.auth.uid
    });
  }
  const paidSummary = computePaidSummary(initialPayments, charges.finalAgreedAmount);

  const txResult = await db.runTransaction(async (tx) => {
    const idemSnap = idemRef ? await tx.get(idemRef) : null;
    if (idemSnap && idemSnap.exists) {
      const ex = idemSnap.data() || {};
      return Object.assign({ ok: true, duplicate: true }, ex);
    }

    const partnerSnap = await partnerMgmt.readPartnerAttributionTx(tx, db, {
      partnerDocId: d.partnerDocId,
      partnerId: d.partnerId,
      referralCode: d.referralCode
    });
    const leadRef = leadId ? db.collection("leads").doc(leadId) : null;
    const leadSnap = leadRef ? await tx.get(leadRef) : null;

    let partnerFields = {
      partnerDocId: null,
      partnerUid: null,
      partnerId: null,
      partnerName: null,
      referralCode: null,
      commissionRuleSnapshot: null,
      commissionAmount: 0,
      commissionStatus: "none"
    };

    let commissionAmount = 0;
    if (partnerSnap) {
      const explicitComm = (d.commissionAmount !== undefined && d.commissionAmount !== null && d.commissionAmount !== "")
        ? roundMoney(d.commissionAmount)
        : null;
      const calc = partnerMgmt.calculateCommissionFromRule(partnerSnap.commissionConfig, {
        division,
        serviceType,
        finalAgreedAmount: charges.finalAgreedAmount,
        explicitCommissionAmount: explicitComm
      });
      const eligible = isCommissionEligibleStatus(status, partnerSnap.commissionConfig.allowOnCancelled);
      commissionAmount = eligible ? calc.commissionAmount : 0;
      const commStatus = !eligible
        ? "none"
        : (["completed", "delivered"].includes(status) ? "payable" : "pending");

      partnerFields = {
        partnerDocId: partnerSnap.partnerDocId,
        partnerUid: partnerSnap.partnerUid,
        partnerId: partnerSnap.partnerId,
        partnerName: partnerSnap.partnerName,
        referralCode: partnerSnap.referralCode,
        commissionRuleSnapshot: {
          ruleType: calc.ruleType,
          rateValue: calc.rateValue,
          commissionBaseAmount: calc.commissionBaseAmount,
          ruleLabel: calc.ruleLabel,
          allowOnCancelled: !!partnerSnap.commissionConfig.allowOnCancelled,
          capturedAtMs: nowMs
        },
        commissionAmount,
        commissionStatus: commStatus
      };
    }

    const actualProfit = charges.finalAgreedAmount - vendorCost - commissionAmount - additionalExpenses;

    const bookingDoc = Object.assign({
      bookingRef: bookingRefStr,
      bookingSource: "internal_admin",
      leadId,
      isHistorical,
      originalBookingDate: isHistorical ? originalBookingDate : null,
      attributionSource,
      source: attributionSource,
      division,
      bookingType: division === "home_services" ? "service" : (division === "digital" ? "digital" : "move"),
      serviceCategory,
      serviceType,
      moveType: serviceType || (division === "logistics" ? "house_shifting" : division),
      description,
      customServiceDetails: s(d.customServiceDetails, 1000),

      customerUid,
      customerName,
      phone,
      altPhone,
      email: email || "",
      customerAddress: s(d.customerAddress, 300),
      customerNotes: s(d.customerNotes, 500),

      // Logistics & scheduling details
      pickup: s(d.pickup || d.customerAddress, 300),
      drop: s(d.drop, 300),
      pickupCoords: d.pickupCoords && typeof d.pickupCoords === "object" ? d.pickupCoords : null,
      dropCoords: d.dropCoords && typeof d.dropCoords === "object" ? d.dropCoords : null,
      date: originalBookingDate,
      dropDate: s(d.dropDate, 32),
      shiftTime: s(d.shiftTime || d.preferredTime, 40),
      shiftTimeLabel: s(d.shiftTimeLabel || d.preferredTime, 60),
      movingType: s(d.movingType, 60),
      propertyType: s(d.propertyType || d.house, 60),
      house: s(d.house || d.propertyType, 60),
      pickupFloor: num(d.pickupFloor, 0),
      dropFloor: num(d.dropFloor, 0),
      liftAvailable: d.liftAvailable !== false,
      distance: num(d.distanceKm ?? d.distance, 0),
      vehicle: s(d.vehicle, 60),
      remarks: s(d.instructions || d.remarks, 600),

      // Itemization & Financials
      items,
      itemsTotal: charges.itemsTotal,
      packingCharges: charges.packingCharges,
      labourCharges: charges.labourCharges,
      transportationCharges: charges.transportationCharges,
      miscCharges: charges.miscCharges,
      discount: charges.discount,
      taxAmount: charges.taxAmount,
      totalQuotation: charges.totalQuotation,
      finalAgreedAmount: charges.finalAgreedAmount,
      total: charges.finalAgreedAmount,
      originalTotal: charges.totalQuotation,

      payments: initialPayments,
      paid: paidSummary.paid,
      balanceDue: paidSummary.balanceDue,
      paymentStatus: paidSummary.paymentStatus,
      paymentType: paidSummary.paid > 0 && paidSummary.balanceDue > 0 ? "advance" : (paidSummary.paymentStatus === "paid" ? "full" : "pay_later"),
      paymentMethod,
      paymentReference,
      currency: "INR",

      vendorId: s(d.vendorId || d.driverUid, 128) || null,
      driverUid: s(d.driverUid || d.vendorId, 128) || null,
      vendorName: s(d.vendorName || d.driverName, 120) || "",
      driverName: s(d.driverName || d.vendorName, 120) || "",
      vendorCost,
      expenses: expensesList,
      additionalExpenses,
      actualProfit,

      internalNotes: s(d.internalNotes, 1000),
      attachments: sanitizeAttachments(d.attachments),
      communications: [],

      status,
      createdBy: context.auth.uid,
      createdByRole: role,
      createdByEmail: s(context.auth.token && context.auth.token.email, 160),
      bookingTimestampMs: effectiveBookingMs,
      createdAt: deps.serverTimestamp(),
      updatedAt: deps.serverTimestamp()
    }, partnerFields);

    // Optional live outbox event ONLY for non-historical active bookings
    if (!isHistorical && typeof deps.emitOutboxTx === "function") {
      try {
        await deps.emitOutboxTx(tx, db, bRef.id, bookingDoc, nowMs);
      } catch (_) {}
    }

    // All writes follow all reads!
    tx.set(bRef, bookingDoc);

    if (!isHistorical && leadRef && leadSnap && leadSnap.exists) {
      const ld = leadSnap.data() || {};
      const hist = Array.isArray(ld.history) ? ld.history.slice(-30) : [];
      hist.push({ at: nowMs, status: "booked", by: s(context.auth.token && context.auth.token.email, 160) || context.auth.uid, bookingRef: bookingRefStr });
      tx.update(leadRef, {
        status: "booked",
        stage: "converted",
        convertedBookingId: bRef.id,
        bookingRef: bookingRefStr,
        bookedValue: charges.finalAgreedAmount,
        convertedAt: deps.serverTimestamp(),
        updatedAt: deps.serverTimestamp(),
        updatedAtMs: nowMs,
        history: hist
      });
    }

    if (initialPayments.length) {
      tx.set(db.collection("ledger").doc(), {
        division,
        type: "collection",
        category: "collection",
        subcat: "booking_advance",
        direction: "inflow",
        amount: initialPayments[0].amount,
        refId: bookingRefStr,
        paymentRequestId: initialPayments[0].txId,
        bookingId: bRef.id,
        bookingRef: bookingRefStr,
        paymentMethod,
        paymentReference,
        date: originalBookingDate,
        isHistorical,
        desc: `${isHistorical ? "[Historical] " : ""}Advance on ${bookingRefStr}`,
        notes: `${isHistorical ? "[Historical] " : ""}Advance on ${bookingRefStr}`,
        createdBy: context.auth.uid,
        createdAt: deps.serverTimestamp()
      });
    }

    if (partnerSnap) {
      const pRef = partnerSnap.partnerRef;
      const pCur = (await Promise.resolve(partnerSnap)) && {}; // already read inside readPartnerAttributionTx
      const isEnq = ["enquiry", "quotation_sent", "follow_up_required", "pending_confirmation", "pending", "quote"].includes(status);
      const isLost = partnerMgmt.NON_COMMISSIONABLE_BOOKING_STATUSES.includes(status);
      const isDone = ["completed", "delivered"].includes(status);
      // Use FieldValue.increment if available, else read partner snapshot directly cleanly
      const pExisting = await Promise.resolve(null);
      const inc = typeof deps.increment === "function" ? deps.increment : null;
      if (inc) {
        tx.update(pRef, {
          totalEnquiries: inc(isEnq ? 1 : 0),
          totalConvertedBookings: inc(!isEnq && !isLost ? 1 : 0),
          totalCompletedBookings: inc(isDone ? 1 : 0),
          totalCancelledBookings: inc(isLost ? 1 : 0),
          totalReferralRevenue: inc(!isEnq && !isLost ? charges.finalAgreedAmount : 0),
          totalCommissionEarned: inc(commissionAmount),
          commissionPending: inc(partnerFields.commissionStatus === "pending" ? commissionAmount : 0),
          commissionPayable: inc(partnerFields.commissionStatus === "payable" ? commissionAmount : 0),
          updatedAt: deps.serverTimestamp()
        });
      }
      if (commissionAmount > 0) {
        tx.set(db.collection("commission_ledger").doc(), {
          partnerDocId: partnerSnap.partnerDocId,
          partnerUid: partnerSnap.partnerUid,
          partnerId: partnerSnap.partnerId,
          bookingId: bRef.id,
          bookingRef: bookingRefStr,
          type: "accrual",
          deltaAmount: commissionAmount,
          newAmount: commissionAmount,
          status: partnerFields.commissionStatus,
          reason: `Attributed booking ${bookingRefStr}`,
          actorUid: context.auth.uid,
          timestampMs: nowMs,
          createdAt: deps.serverTimestamp()
        });
      }
    }

    tx.set(db.collection("bookingAuditLogs").doc(), {
      bookingId: bRef.id,
      bookingRef: bookingRefStr,
      action: isHistorical ? "historical_booking_created" : "internal_booking_created",
      actorUid: context.auth.uid,
      actorRole: role,
      actorEmail: s(context.auth.token && context.auth.token.email, 160),
      changes: {
        status: { from: null, to: status },
        finalAgreedAmount: { from: null, to: charges.finalAgreedAmount },
        partnerId: { from: null, to: partnerFields.partnerId }
      },
      timestampMs: nowMs,
      createdAt: deps.serverTimestamp()
    });

    tx.set(bRef.collection("events").doc(), {
      type: isHistorical ? "historical_booking_created" : "internal_booking_created",
      actorUid: context.auth.uid,
      actorRole: role,
      note: isHistorical ? `Historical booking entered for ${originalBookingDate}` : `Internal booking created (${division})`,
      at: deps.serverTimestamp(),
      timestampMs: nowMs
    });

    const outResult = {
      ok: true,
      bookingId: bRef.id,
      bookingRef: bookingRefStr,
      division,
      totalQuotation: charges.totalQuotation,
      finalAgreedAmount: charges.finalAgreedAmount,
      paid: paidSummary.paid,
      balanceDue: paidSummary.balanceDue,
      commissionAmount,
      commissionStatus: partnerFields.commissionStatus,
      actualProfit,
      partnerId: partnerFields.partnerId,
      leadConverted: !isHistorical && !!(leadSnap && leadSnap.exists),
      isHistorical,
      setPasswordLink: customerAccountInfo ? customerAccountInfo.setPasswordLink : null
    };
    if (idemRef) {
      tx.set(idemRef, Object.assign({ createdAt: deps.serverTimestamp() }, outResult));
    }
    return outResult;
  });

  return txResult;
}

/**
 * Staff/Admin: Edit an existing booking cleanly with field-level diff audit logging.
 * Preserves existing payments[] intact. Financial/partner overrides require admin role.
 */
async function handleEditInternalBooking(data, context, deps) {
  const role = await resolveRole(context, deps);
  const d = data && typeof data === "object" ? data : {};
  const bookingId = s(d.bookingId, 128);
  if (!bookingId) throw new InternalBookingError("invalid-argument", "bookingId is required.");

  const financialKeys = ["finalAgreedAmount", "totalQuotation", "vendorCost", "additionalExpenses", "commissionAmount", "partnerId", "partnerDocId", "referralCode"];
  const touchesFinancials = financialKeys.some((k) => k in d);
  if (touchesFinancials && role !== "admin" && role !== "manager") {
    throw new InternalBookingError("permission-denied", "Only Admin or Operations Manager can override booking financials or partner attribution.");
  }

  const db = deps.db;
  const nowMs = deps.now ? deps.now() : Date.now();
  const bRef = db.collection("bookings").doc(bookingId);

  return db.runTransaction(async (tx) => {
    const bSnap = await tx.get(bRef);
    if (!bSnap.exists) throw new InternalBookingError("not-found", "Booking not found.");
    const cur = bSnap.data() || {};

    // Read existing partner doc in READ PHASE before any writes if status/partner transitions may update it
    let curPartnerSnap = null;
    if (cur.partnerDocId) {
      curPartnerSnap = await tx.get(db.collection("partners").doc(cur.partnerDocId));
    }

    let newPartnerSnap = null;
    const partnerChangedInput = ("partnerId" in d || "partnerDocId" in d || "referralCode" in d)
      && (d.partnerId || d.partnerDocId || d.referralCode);
    if (partnerChangedInput) {
      newPartnerSnap = await partnerMgmt.readPartnerAttributionTx(tx, db, {
        partnerDocId: d.partnerDocId,
        partnerId: d.partnerId,
        referralCode: d.referralCode
      });
    }

    const patch = { updatedAt: deps.serverTimestamp(), updatedBy: context.auth.uid };
    const changes = {};
    const track = (field, nextVal) => {
      if (JSON.stringify(cur[field] ?? null) !== JSON.stringify(nextVal ?? null)) {
        changes[field] = { from: cur[field] ?? null, to: nextVal ?? null };
        patch[field] = nextVal;
      }
    };

    if ("customerName" in d) {
      const n = s(d.customerName, 120);
      if (n.length < 2) throw new InternalBookingError("invalid-argument", "Customer name cannot be empty.");
      track("customerName", n);
    }
    if ("phone" in d) {
      const ph = normalizePhone(d.phone);
      if (!ph) throw new InternalBookingError("invalid-argument", "Valid 10-digit mobile number required.");
      track("phone", ph);
    }
    if ("altPhone" in d) {
      const alt = s(d.altPhone, 24);
      if (alt) {
        const cleanAlt = normalizePhone(alt);
        if (!cleanAlt) throw new InternalBookingError("invalid-argument", "Alternate mobile number invalid.");
        track("altPhone", cleanAlt);
      } else {
        track("altPhone", "");
      }
    }
    if ("email" in d) {
      const em = normalizeEmail(d.email);
      if (em === null) throw new InternalBookingError("invalid-argument", "Customer email invalid.");
      track("email", em);
    }
    if ("customerAddress" in d) track("customerAddress", s(d.customerAddress, 300));
    if ("customerNotes" in d) track("customerNotes", s(d.customerNotes, 500));

    if ("division" in d) track("division", inferDivision(d.division));
    if ("serviceCategory" in d) track("serviceCategory", s(d.serviceCategory, 80));
    if ("serviceType" in d) track("serviceType", s(d.serviceType, 80));
    if ("description" in d) track("description", s(d.description, 1000));
    if ("attributionSource" in d && BOOKING_ATTRIBUTIONS.includes(s(d.attributionSource, 40))) {
      track("attributionSource", s(d.attributionSource, 40));
    }

    if ("pickup" in d) track("pickup", s(d.pickup, 300));
    if ("drop" in d) track("drop", s(d.drop, 300));
    if ("date" in d) track("date", s(d.date, 32));
    if ("dropDate" in d) track("dropDate", s(d.dropDate, 32));
    if ("shiftTime" in d) track("shiftTime", s(d.shiftTime, 40));
    if ("shiftTimeLabel" in d) track("shiftTimeLabel", s(d.shiftTimeLabel, 60));
    if ("propertyType" in d) track("propertyType", s(d.propertyType, 60));
    if ("pickupFloor" in d) track("pickupFloor", num(d.pickupFloor, 0));
    if ("dropFloor" in d) track("dropFloor", num(d.dropFloor, 0));
    if ("liftAvailable" in d) track("liftAvailable", !!d.liftAvailable);
    if ("distance" in d || "distanceKm" in d) track("distance", num(d.distanceKm ?? d.distance, 0));
    if ("vehicle" in d) track("vehicle", s(d.vehicle, 60));
    if ("instructions" in d || "remarks" in d) track("remarks", s(d.instructions ?? d.remarks, 600));

    if ("status" in d) {
      const nextSt = s(d.status, 40);
      if (!VALID_BOOKING_STATUSES.has(nextSt)) throw new InternalBookingError("invalid-argument", `Invalid status "${nextSt}".`);
      track("status", nextSt);
    }

    if ("vendorId" in d || "driverUid" in d) {
      const vid = s(d.vendorId ?? d.driverUid, 128) || null;
      if (vid && db && typeof db.collection === "function") {
        try {
          const vUser = await tx.get(db.collection("users").doc(vid));
          if (vUser && vUser.exists && (vUser.data() || {}).role === "customer") {
            throw new InternalBookingError("failed-precondition", "Cannot assign a customer account as driver or vendor.");
          }
          const vProf = await tx.get(db.collection("driverProfiles").doc(vid));
          if (vProf && vProf.exists && (vProf.data() || {}).status === "suspended") {
            throw new InternalBookingError("failed-precondition", "Cannot assign a suspended driver/vendor.");
          }
        } catch (err) {
          if (err instanceof InternalBookingError) throw err;
        }
      }
      track("vendorId", vid);
      patch.driverUid = vid;
    }
    if ("vendorName" in d || "driverName" in d) {
      const vn = s(d.vendorName ?? d.driverName, 120);
      track("vendorName", vn);
      patch.driverName = vn;
    }

    if ("internalNotes" in d) track("internalNotes", s(d.internalNotes, 1000));
    if ("attachments" in d) track("attachments", sanitizeAttachments(d.attachments));
    if (Array.isArray(d.expenses)) {
      const cleanExp = d.expenses.slice(0, 50).map((ex) => ({
        label: s(ex && ex.label, 120) || "Expense",
        category: s(ex && ex.category, 60) || "general",
        amount: Math.max(0, roundMoney(ex && ex.amount))
      })).filter((ex) => ex.amount > 0);
      track("expenses", cleanExp);
      if (!("additionalExpenses" in d)) {
        d.additionalExpenses = cleanExp.reduce((sum, ex) => sum + ex.amount, 0);
      }
    }

    if (d.newCommunication && typeof d.newCommunication === "object" && s(d.newCommunication.summary, 400)) {
      const existingComms = Array.isArray(cur.communications) ? cur.communications.slice() : [];
      existingComms.push({
        id: "comm_" + nowMs,
        channel: s(d.newCommunication.channel || "phone", 30),
        summary: s(d.newCommunication.summary, 400),
        byUid: context.auth.uid,
        byEmail: s(context.auth.token && context.auth.token.email, 160),
        atMs: nowMs
      });
      track("communications", existingComms);
    }

    // Recompute items & prices cleanly if any pricing inputs changed
    const pricingTouched = ["items", "packingCharges", "labourCharges", "transportationCharges", "miscCharges", "discount", "taxAmount", "totalQuotation", "finalAgreedAmount"].some((k) => k in d);
    const nextItems = ("items" in d) ? normalizeItems(d.items) : (Array.isArray(cur.items) ? cur.items : []);
    if ("items" in d) track("items", nextItems);

    let nextFinalAgreed = roundMoney(cur.finalAgreedAmount ?? cur.total ?? 0);
    if (pricingTouched) {
      const calc = normalizeChargesAndTotals(Object.assign({}, d, { _recalcAgreed: false }), nextItems, cur);
      track("itemsTotal", calc.itemsTotal);
      track("packingCharges", calc.packingCharges);
      track("labourCharges", calc.labourCharges);
      track("transportationCharges", calc.transportationCharges);
      track("miscCharges", calc.miscCharges);
      track("discount", calc.discount);
      track("taxAmount", calc.taxAmount);
      track("totalQuotation", calc.totalQuotation);
      track("finalAgreedAmount", calc.finalAgreedAmount);
      patch.total = calc.finalAgreedAmount;
      nextFinalAgreed = calc.finalAgreedAmount;
    }

    const nextVendorCost = ("vendorCost" in d) ? Math.max(0, roundMoney(d.vendorCost)) : roundMoney(cur.vendorCost || 0);
    const nextAddExp = ("additionalExpenses" in d) ? Math.max(0, roundMoney(d.additionalExpenses)) : roundMoney(cur.additionalExpenses || 0);
    if ("vendorCost" in d) track("vendorCost", nextVendorCost);
    if ("additionalExpenses" in d) track("additionalExpenses", nextAddExp);

    // Partner change or explicit commission edit
    let nextCommissionAmount = roundMoney(cur.commissionAmount || 0);
    if (newPartnerSnap) {
      const calc = partnerMgmt.calculateCommissionFromRule(newPartnerSnap.commissionConfig, {
        division: patch.division || cur.division || "logistics",
        serviceType: patch.serviceType || cur.serviceType || "service",
        finalAgreedAmount: nextFinalAgreed,
        explicitCommissionAmount: ("commissionAmount" in d) ? d.commissionAmount : null
      });
      const stCheck = patch.status || cur.status;
      nextCommissionAmount = isCommissionEligibleStatus(stCheck, newPartnerSnap.commissionConfig.allowOnCancelled) ? calc.commissionAmount : 0;
      track("partnerDocId", newPartnerSnap.partnerDocId);
      track("partnerId", newPartnerSnap.partnerId);
      track("partnerName", newPartnerSnap.partnerName);
      patch.partnerUid = newPartnerSnap.partnerUid;
      patch.referralCode = newPartnerSnap.referralCode;
      patch.commissionRuleSnapshot = Object.assign({ capturedAtMs: nowMs }, calc);
      track("commissionAmount", nextCommissionAmount);
      track("commissionStatus", nextCommissionAmount > 0 ? (["completed", "delivered"].includes(stCheck) ? "payable" : "pending") : "none");
    } else if ("clearPartner" in d && d.clearPartner === true && cur.partnerId) {
      track("partnerDocId", null);
      track("partnerId", null);
      track("partnerName", null);
      patch.partnerUid = null;
      patch.referralCode = null;
      track("commissionAmount", 0);
      track("commissionStatus", "none");
      nextCommissionAmount = 0;
    } else if ("commissionAmount" in d) {
      nextCommissionAmount = Math.max(0, roundMoney(d.commissionAmount));
      track("commissionAmount", nextCommissionAmount);
    }

    // Recompute balanceDue preserving immutable payments[] AND any external balance collections recorded outside payments[]
    const recordedPayments = Array.isArray(cur.payments) && cur.payments.length > 0
      ? cur.payments.slice()
      : (roundMoney(cur.paid) > 0 ? [{ amount: roundMoney(cur.paid), signedAmount: roundMoney(cur.paid) }] : []);
    const recordedPaidSum = computePaidSummary(recordedPayments, nextFinalAgreed).paid;
    const externalPaidDelta = Math.max(0, roundMoney(cur.paid) - recordedPaidSum);
    if (externalPaidDelta > 0) {
      recordedPayments.push({ txId: "external_balance_preserved", kind: "external_balance", amount: externalPaidDelta, signedAmount: externalPaidDelta });
    }
    const paidSum = computePaidSummary(recordedPayments, nextFinalAgreed);
    const nextPaid = paidSum.paid;
    patch.paid = nextPaid;
    patch.balanceDue = paidSum.balanceDue;
    patch.paymentStatus = paidSum.paymentStatus;

    // Connected Lifecycle & Commission Sync: status transitions, partner swaps, clearances, and manual commission overrides
    const prevSt = String(cur.status || "").toLowerCase();
    const nextSt = String(patch.status || cur.status || "").toLowerCase();
    const wasDone = ["completed", "delivered"].includes(prevSt);
    const isNowDone = ["completed", "delivered"].includes(nextSt);
    const wasLost = partnerMgmt.NON_COMMISSIONABLE_BOOKING_STATUSES.includes(prevSt);
    const isNowLost = partnerMgmt.NON_COMMISSIONABLE_BOOKING_STATUSES.includes(nextSt);

    let partnerLifecycleUpdate = null;
    let newPartnerLifecycleUpdate = null;
    const extraCommEntries = [];
    const curCommAmtBefore = roundMoney(cur.commissionAmount || 0);
    const curCommSt = String(cur.commissionStatus || "none").toLowerCase();

    if (newPartnerSnap) {
      // Remove previous partner's pending/payable commission if reassigning away from curPartnerSnap
      if (curPartnerSnap && curPartnerSnap.exists && cur.partnerDocId !== newPartnerSnap.partnerDocId && curCommAmtBefore > 0 && !["paid", "reversed", "none"].includes(curCommSt)) {
        const oldP = curPartnerSnap.data() || {};
        partnerLifecycleUpdate = {
          totalCommissionEarned: Math.max(0, roundMoney(oldP.totalCommissionEarned || 0) - curCommAmtBefore),
          commissionPending: curCommSt === "payable" ? roundMoney(oldP.commissionPending || 0) : Math.max(0, roundMoney(oldP.commissionPending || 0) - curCommAmtBefore),
          commissionPayable: curCommSt === "payable" ? Math.max(0, roundMoney(oldP.commissionPayable || 0) - curCommAmtBefore) : roundMoney(oldP.commissionPayable || 0),
          updatedAt: deps.serverTimestamp()
        };
        extraCommEntries.push({
          partnerDocId: cur.partnerDocId, partnerUid: cur.partnerUid || oldP.uid || null, partnerId: cur.partnerId || cur.partnerDocId,
          bookingId, bookingRef: cur.bookingRef || null, type: "reversal", previousAmount: curCommAmtBefore, newAmount: 0,
          deltaAmount: -curCommAmtBefore, status: "reversed", reason: `Reattributed to ${newPartnerSnap.partnerId}`,
          actorUid: context.auth.uid, timestampMs: nowMs, createdAt: deps.serverTimestamp()
        });
      }
      if (nextCommissionAmount > 0 && cur.partnerDocId !== newPartnerSnap.partnerDocId) {
        const newSt = patch.commissionStatus || "pending";
        newPartnerLifecycleUpdate = {
          totalConvertedBookings: { _inc: 1 },
          totalCommissionEarned: { _inc: nextCommissionAmount },
          commissionPending: { _inc: newSt === "pending" ? nextCommissionAmount : 0 },
          commissionPayable: { _inc: newSt === "payable" ? nextCommissionAmount : 0 },
          updatedAt: deps.serverTimestamp()
        };
        extraCommEntries.push({
          partnerDocId: newPartnerSnap.partnerDocId, partnerUid: newPartnerSnap.partnerUid, partnerId: newPartnerSnap.partnerId,
          bookingId, bookingRef: cur.bookingRef || null, type: "accrual", previousAmount: 0, newAmount: nextCommissionAmount,
          deltaAmount: nextCommissionAmount, status: newSt, reason: `Attributed on edit of ${cur.bookingRef || bookingId}`,
          actorUid: context.auth.uid, timestampMs: nowMs, createdAt: deps.serverTimestamp()
        });
      }
    } else if (d.clearPartner === true && curPartnerSnap && curPartnerSnap.exists && curCommAmtBefore > 0 && !["paid", "reversed", "none"].includes(curCommSt)) {
      const oldP = curPartnerSnap.data() || {};
      partnerLifecycleUpdate = {
        totalCommissionEarned: Math.max(0, roundMoney(oldP.totalCommissionEarned || 0) - curCommAmtBefore),
        commissionPending: curCommSt === "payable" ? roundMoney(oldP.commissionPending || 0) : Math.max(0, roundMoney(oldP.commissionPending || 0) - curCommAmtBefore),
        commissionPayable: curCommSt === "payable" ? Math.max(0, roundMoney(oldP.commissionPayable || 0) - curCommAmtBefore) : roundMoney(oldP.commissionPayable || 0),
        updatedAt: deps.serverTimestamp()
      };
      extraCommEntries.push({
        partnerDocId: cur.partnerDocId, partnerUid: cur.partnerUid || oldP.uid || null, partnerId: cur.partnerId || cur.partnerDocId,
        bookingId, bookingRef: cur.bookingRef || null, type: "reversal", previousAmount: curCommAmtBefore, newAmount: 0,
        deltaAmount: -curCommAmtBefore, status: "reversed", reason: "Partner attribution cleared",
        actorUid: context.auth.uid, timestampMs: nowMs, createdAt: deps.serverTimestamp()
      });
    } else if (curPartnerSnap && curPartnerSnap.exists && !newPartnerSnap && !d.clearPartner) {
      const pData = curPartnerSnap.data() || {};
      const allowCancelled = !!(cur.allowCommissionOnCancelled || (cur.commissionRuleSnapshot && cur.commissionRuleSnapshot.allowOnCancelled) || (pData.commissionConfig && pData.commissionConfig.allowOnCancelled));
      let upd = {};

      // Explicit commission override delta while staying on same partner
      if ("commissionAmount" in d && nextCommissionAmount !== curCommAmtBefore && !["paid", "reversed"].includes(curCommSt)) {
        const cDelta = nextCommissionAmount - curCommAmtBefore;
        upd.totalCommissionEarned = Math.max(0, roundMoney(pData.totalCommissionEarned || 0) + cDelta);
        if (curCommSt === "payable") upd.commissionPayable = Math.max(0, roundMoney(pData.commissionPayable || 0) + cDelta);
        else upd.commissionPending = Math.max(0, roundMoney(pData.commissionPending || 0) + cDelta);
        extraCommEntries.push({
          partnerDocId: cur.partnerDocId, partnerUid: cur.partnerUid || pData.uid || null, partnerId: cur.partnerId || pData.partnerId || cur.partnerDocId,
          bookingId, bookingRef: cur.bookingRef || null, type: "adjustment", previousAmount: curCommAmtBefore, newAmount: nextCommissionAmount,
          deltaAmount: cDelta, status: curCommSt, reason: s(d.editReason, 200) || "Booking commission edited",
          actorUid: context.auth.uid, timestampMs: nowMs, createdAt: deps.serverTimestamp()
        });
      }

      if (!wasDone && isNowDone) {
        upd.totalCompletedBookings = roundMoney(pData.totalCompletedBookings || 0) + 1;
        if (wasLost) upd.totalCancelledBookings = Math.max(0, roundMoney(pData.totalCancelledBookings || 0) - 1);
        const amtForDone = nextCommissionAmount;
        if (amtForDone > 0 && (curCommSt === "pending" || curCommSt === "approved")) {
          track("commissionStatus", "payable");
          if (curCommSt === "pending") {
            upd.commissionPending = Math.max(0, roundMoney((upd.commissionPending ?? pData.commissionPending) || 0) - amtForDone);
          }
          upd.commissionPayable = roundMoney((upd.commissionPayable ?? pData.commissionPayable) || 0) + amtForDone;
          extraCommEntries.push({
            partnerDocId: cur.partnerDocId, partnerUid: cur.partnerUid || pData.uid || null, partnerId: cur.partnerId || pData.partnerId || cur.partnerDocId,
            bookingId, bookingRef: cur.bookingRef || null, type: "became_payable", previousAmount: amtForDone, newAmount: amtForDone,
            deltaAmount: 0, status: "payable", reason: "Booking marked " + nextSt,
            actorUid: context.auth.uid, timestampMs: nowMs, createdAt: deps.serverTimestamp()
          });
        }
      } else if (!wasLost && isNowLost) {
        upd.totalCancelledBookings = roundMoney(pData.totalCancelledBookings || 0) + 1;
        if (wasDone) upd.totalCompletedBookings = Math.max(0, roundMoney(pData.totalCompletedBookings || 0) - 1);
        const amtForCancel = nextCommissionAmount;
        if (amtForCancel > 0 && !allowCancelled && !["paid", "reversed", "none"].includes(curCommSt)) {
          track("commissionStatus", "reversed");
          track("commissionAmount", 0);
          patch.reversedCommissionAmount = amtForCancel;
          nextCommissionAmount = 0;
          upd.totalCommissionEarned = Math.max(0, roundMoney((upd.totalCommissionEarned ?? pData.totalCommissionEarned) || 0) - amtForCancel);
          if (curCommSt === "payable") {
            upd.commissionPayable = Math.max(0, roundMoney((upd.commissionPayable ?? pData.commissionPayable) || 0) - amtForCancel);
          } else {
            upd.commissionPending = Math.max(0, roundMoney((upd.commissionPending ?? pData.commissionPending) || 0) - amtForCancel);
          }
          extraCommEntries.push({
            partnerDocId: cur.partnerDocId, partnerUid: cur.partnerUid || pData.uid || null, partnerId: cur.partnerId || pData.partnerId || cur.partnerDocId,
            bookingId, bookingRef: cur.bookingRef || null, type: "reversal", previousAmount: amtForCancel, newAmount: 0,
            deltaAmount: -amtForCancel, status: "reversed", reason: "Booking status changed to " + nextSt,
            actorUid: context.auth.uid, timestampMs: nowMs, createdAt: deps.serverTimestamp()
          });
        }
      } else if (wasLost && !isNowLost) {
        upd.totalCancelledBookings = Math.max(0, roundMoney(pData.totalCancelledBookings || 0) - 1);
      }

      if (Object.keys(upd).length) {
        upd.updatedAt = deps.serverTimestamp();
        partnerLifecycleUpdate = upd;
      }
    }

    patch.actualProfit = nextFinalAgreed - nextVendorCost - nextCommissionAmount - nextAddExp;

    if (Object.keys(changes).length === 0) {
      return { ok: true, bookingId, changedFields: [], noOp: true };
    }

    tx.update(bRef, patch);
    if (partnerLifecycleUpdate && curPartnerSnap) {
      tx.update(curPartnerSnap.ref || db.collection("partners").doc(cur.partnerDocId), partnerLifecycleUpdate);
    }
    if (newPartnerLifecycleUpdate && newPartnerSnap) {
      const inc = typeof deps.increment === "function" ? deps.increment : null;
      if (inc) {
        tx.update(newPartnerSnap.partnerRef, {
          totalConvertedBookings: inc(newPartnerLifecycleUpdate.totalConvertedBookings._inc),
          totalCommissionEarned: inc(newPartnerLifecycleUpdate.totalCommissionEarned._inc),
          commissionPending: inc(newPartnerLifecycleUpdate.commissionPending._inc),
          commissionPayable: inc(newPartnerLifecycleUpdate.commissionPayable._inc),
          updatedAt: deps.serverTimestamp()
        });
      }
    }
    for (const ce of extraCommEntries) {
      tx.set(db.collection("commission_ledger").doc(), ce);
    }

    tx.set(db.collection("bookingAuditLogs").doc(), {
      bookingId,
      bookingRef: cur.bookingRef || null,
      action: "internal_booking_updated",
      actorUid: context.auth.uid,
      actorRole: role,
      actorEmail: s(context.auth.token && context.auth.token.email, 160),
      reason: s(d.editReason, 300),
      changes,
      timestampMs: nowMs,
      createdAt: deps.serverTimestamp()
    });

    tx.set(bRef.collection("events").doc(), {
      type: "internal_booking_updated",
      actorUid: context.auth.uid,
      actorRole: role,
      note: s(d.editReason, 240) || `Updated fields: ${Object.keys(changes).join(", ")}`,
      at: deps.serverTimestamp(),
      timestampMs: nowMs
    });

    return {
      ok: true,
      bookingId,
      changedFields: Object.keys(changes),
      finalAgreedAmount: nextFinalAgreed,
      balanceDue: patch.balanceDue,
      actualProfit: patch.actualProfit
    };
  });
}

/**
 * Admin: Append-only payment adjustment / additional receipt / reversal.
 * NEVER deletes or mutates prior verified payment entries in payments[].
 */
async function handleRecordInternalPaymentAdjustment(data, context, deps) {
  const role = await resolveRole(context, deps);
  if (role !== "admin" && role !== "manager") {
    throw new InternalBookingError("permission-denied", "Only Admin or Operations Manager can record payment adjustments.");
  }

  const d = data && typeof data === "object" ? data : {};
  const bookingId = s(d.bookingId, 128);
  const kind = s(d.kind || "additional_payment", 32);
  const rawAmount = roundMoney(d.amount);
  const paymentMethod = s(d.paymentMethod || "upi", 40);
  const paymentReference = s(d.paymentReference, 100);
  const note = s(d.note || d.reason, 300);
  const requestId = s(d.requestId, 64).replace(/[^A-Za-z0-9_-]/g, "");

  if (!bookingId) throw new InternalBookingError("invalid-argument", "bookingId is required.");
  if (!["advance", "balance", "additional_payment", "adjustment", "refund_reversal"].includes(kind)) {
    throw new InternalBookingError("invalid-argument", "Invalid payment adjustment kind.");
  }
  if (!Number.isFinite(rawAmount) || rawAmount <= 0) {
    throw new InternalBookingError("invalid-argument", "Payment amount must be greater than zero.");
  }
  if (kind === "refund_reversal" && note.length < 3) {
    throw new InternalBookingError("invalid-argument", "Provide a reason for refund / reversal adjustments.");
  }

  const signedAmount = kind === "refund_reversal" ? -rawAmount : rawAmount;
  const db = deps.db;
  const nowMs = deps.now ? deps.now() : Date.now();
  const bRef = db.collection("bookings").doc(bookingId);

  return db.runTransaction(async (tx) => {
    const bSnap = await tx.get(bRef);
    if (!bSnap.exists) throw new InternalBookingError("not-found", "Booking not found.");
    const cur = bSnap.data() || {};

    // Preserve legacy single `paid` baseline and any external balance collections recorded outside `payments[]`
    const existingPayments = Array.isArray(cur.payments) && cur.payments.length
      ? cur.payments.slice()
      : (roundMoney(cur.paid) > 0
        ? [{ txId: "legacy_initial", kind: "initial", amount: roundMoney(cur.paid), signedAmount: roundMoney(cur.paid), paymentMethod: cur.paymentMethod || "unknown", paymentReference: cur.paymentReference || "", note: "Baseline recorded amount", recordedAtMs: cur.bookingTimestampMs || nowMs }]
        : []);
    const recordedSoFar = computePaidSummary(existingPayments, roundMoney(cur.finalAgreedAmount ?? cur.total ?? 0)).paid;
    const externalDelta = Math.max(0, roundMoney(cur.paid) - recordedSoFar);
    if (externalDelta > 0) {
      existingPayments.push({
        txId: "external_balance_" + nowMs,
        kind: "external_balance",
        amount: externalDelta,
        signedAmount: externalDelta,
        paymentMethod: cur.paymentMethod || "balance_collection",
        paymentReference: cur.balancePaymentId || "",
        note: "Preserved balance collection recorded outside internal ledger",
        recordedAtMs: nowMs
      });
    }

    if (requestId && existingPayments.some((p) => p.requestId && p.requestId === requestId)) {
      const curPaidSummary = computePaidSummary(existingPayments, roundMoney(cur.finalAgreedAmount ?? cur.total ?? 0));
      return {
        ok: true,
        duplicate: true,
        bookingId,
        paid: curPaidSummary.paid,
        balanceDue: curPaidSummary.balanceDue,
        paymentStatus: curPaidSummary.paymentStatus,
        paymentsCount: existingPayments.length
      };
    }

    const curPaidAmt = computePaidSummary(existingPayments, roundMoney(cur.finalAgreedAmount ?? cur.total ?? 0)).paid;
    if (kind === "refund_reversal" && rawAmount > curPaidAmt) {
      throw new InternalBookingError("failed-precondition", `Cannot refund ₹${rawAmount}; only ₹${curPaidAmt} has been collected.`);
    }

    const entry = {
      txId: "pay_" + nowMs + "_" + (existingPayments.length + 1),
      requestId: requestId || null,
      kind,
      amount: rawAmount,
      signedAmount,
      paymentMethod,
      paymentReference,
      note,
      recordedAtMs: nowMs,
      recordedBy: context.auth.uid
    };
    const nextPayments = existingPayments.concat([entry]);
    const finalAgreedAmount = roundMoney(cur.finalAgreedAmount ?? cur.total ?? 0);
    const paidSummary = computePaidSummary(nextPayments, finalAgreedAmount);

    tx.update(bRef, {
      payments: nextPayments,
      paid: paidSummary.paid,
      balanceDue: paidSummary.balanceDue,
      paymentStatus: paidSummary.paymentStatus,
      updatedAt: deps.serverTimestamp(),
      updatedBy: context.auth.uid
    });

    tx.set(db.collection("ledger").doc(), {
      division: cur.division || "logistics",
      type: kind === "refund_reversal" ? "refund" : "collection",
      category: kind === "refund_reversal" ? "refund" : "collection",
      subcat: kind,
      direction: kind === "refund_reversal" ? "outflow" : "inflow",
      amount: rawAmount,
      signedAmount,
      refId: cur.bookingRef || bookingId,
      paymentRequestId: entry.txId,
      bookingId,
      bookingRef: cur.bookingRef || null,
      paymentMethod,
      paymentReference,
      date: new Date(nowMs + 5.5 * 3600000).toISOString().slice(0, 10),
      desc: note || `${kind} for ${cur.bookingRef || bookingId}`,
      notes: note || `${kind} for ${cur.bookingRef || bookingId}`,
      createdBy: context.auth.uid,
      createdAt: deps.serverTimestamp()
    });

    tx.set(db.collection("bookingAuditLogs").doc(), {
      bookingId,
      bookingRef: cur.bookingRef || null,
      action: "payment_" + kind,
      actorUid: context.auth.uid,
      actorRole: role,
      changes: {
        paid: { from: roundMoney(cur.paid || 0), to: paidSummary.paid },
        balanceDue: { from: roundMoney(cur.balanceDue ?? finalAgreedAmount), to: paidSummary.balanceDue }
      },
      paymentEntry: entry,
      timestampMs: nowMs,
      createdAt: deps.serverTimestamp()
    });

    tx.set(bRef.collection("events").doc(), {
      type: "payment_" + kind,
      actorUid: context.auth.uid,
      actorRole: role,
      note: `${kind === "refund_reversal" ? "Refund/reversal" : "Payment"} ₹${rawAmount} (${paymentMethod})`,
      at: deps.serverTimestamp(),
      timestampMs: nowMs
    });

    return {
      ok: true,
      bookingId,
      paid: paidSummary.paid,
      balanceDue: paidSummary.balanceDue,
      paymentStatus: paidSummary.paymentStatus,
      paymentsCount: nextPayments.length
    };
  });
}

/**
 * Staff/Admin: Fetch individual booking full details, audit log timeline, and commission history
 */
async function handleGetBookingDetail(data, context, deps) {
  const role = await resolveRole(context, deps);
  const bookingId = s(data && data.bookingId, 128);
  if (!bookingId) throw new InternalBookingError("invalid-argument", "bookingId is required.");

  const db = deps.db;
  const bRef = db.collection("bookings").doc(bookingId);
  const [bSnap, auditSnap, eventsSnap, commSnap] = await Promise.all([
    bRef.get(),
    db.collection("bookingAuditLogs").where("bookingId", "==", bookingId).limit(100).get(),
    bRef.collection("events").limit(100).get(),
    db.collection("commission_ledger").where("bookingId", "==", bookingId).limit(50).get()
  ]);

  if (!bSnap.exists) throw new InternalBookingError("not-found", "Booking not found.");
  const booking = Object.assign({ id: bSnap.id }, bSnap.data());
  if (role === "advisor") {
    delete booking.vendorCost;
    delete booking.additionalExpenses;
    delete booking.actualProfit;
  }

  const auditLogs = (auditSnap.docs || []).map((doc) => Object.assign({ id: doc.id }, doc.data()))
    .sort((a, b) => (b.timestampMs || 0) - (a.timestampMs || 0));
  const events = (eventsSnap.docs || []).map((doc) => Object.assign({ id: doc.id }, doc.data()))
    .sort((a, b) => (b.timestampMs || 0) - (a.timestampMs || 0));
  const commissionEntries = (commSnap.docs || []).map((doc) => Object.assign({ id: doc.id }, doc.data()))
    .sort((a, b) => (b.timestampMs || 0) - (a.timestampMs || 0));

  return { booking, auditLogs, events, commissionEntries };
}

/**
 * Staff/Admin: Compute Internal Booking KPI dashboard & filtered bookings list directly from Firestore
 */
async function handleGetInternalBookingDashboard(data, context, deps) {
  const role = await resolveRole(context, deps);
  const f = data && typeof data === "object" ? data : {};
  const db = deps.db;
  const nowMs = deps.now ? deps.now() : Date.now();
  const todayStr = new Date(nowMs + 5.5 * 3600000).toISOString().slice(0, 10);

  const snap = await db.collection("bookings").limit(1000).get();
  let all = (snap.docs || []).map((doc) => {
    const x = doc.data() || {};
    const val = roundMoney(x.finalAgreedAmount ?? x.total ?? 0);
    const paid = roundMoney(x.paid || 0);
    const balance = Math.max(0, val - paid);
    const vCost = roundMoney(x.vendorCost || 0);
    const comm = roundMoney(x.commissionAmount || 0);
    const addExp = roundMoney(x.additionalExpenses || 0);
    return Object.assign({ id: doc.id }, x, {
      _value: val,
      _paid: paid,
      _balance: balance,
      _vendorCost: vCost,
      _commission: comm,
      _profit: val - vCost - comm - addExp
    });
  });

  // Sort newest first by effective bookingTimestampMs or createdAt
  const getMs = (b) => {
    if (b.createdAt && typeof b.createdAt.toMillis === "function") return b.createdAt.toMillis();
    return num(b.bookingTimestampMs, 0);
  };
  all.sort((a, b) => getMs(b) - getMs(a));

  const q = s(f.query, 100).toLowerCase();
  const fDiv = s(f.division, 32);
  const fStatus = s(f.status, 40);
  const fPartner = s(f.partnerId, 60).toUpperCase();
  const fVendor = s(f.vendor, 100).toLowerCase();
  const fPay = s(f.paymentStatus, 32);
  const fService = s(f.serviceType, 80).toLowerCase();
  const fFrom = s(f.dateFrom, 20);
  const fTo = s(f.dateTo, 20);
  const fHist = s(f.historicalFilter, 24); // all | historical | live

  const filtered = all.filter((b) => {
    if (fDiv && fDiv !== "all" && inferDivision(b.division || b.bookingType) !== fDiv) return false;
    if (fStatus && fStatus !== "all" && String(b.status || "").toLowerCase() !== fStatus) return false;
    if (fPartner && String(b.partnerId || "").toUpperCase() !== fPartner && String(b.partnerDocId || "").toUpperCase() !== fPartner) return false;
    if (fVendor && !(String(b.vendorName || b.driverName || b.vendorId || b.driverUid || "").toLowerCase().includes(fVendor))) return false;
    if (fPay && fPay !== "all" && String(b.paymentStatus || "unpaid").toLowerCase() !== fPay) return false;
    if (fService && !(String(b.serviceType || b.moveType || "").toLowerCase().includes(fService))) return false;
    if (fHist === "historical" && !b.isHistorical) return false;
    if (fHist === "live" && b.isHistorical) return false;
    if (fFrom && b.date && b.date < fFrom) return false;
    if (fTo && b.date && b.date > fTo) return false;
    if (q) {
      const hay = [b.id, b.bookingRef, b.customerName, b.phone, b.email, b.partnerId, b.pickup, b.drop, b.serviceType].join(" ").toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const kpis = {
    totalBookings: filtered.length,
    todaysBookings: 0,
    upcomingBookings: 0,
    completedBookings: 0,
    pendingBookings: 0,
    cancelledBookings: 0,
    rejectedBookings: 0,
    notConvertedBookings: 0,
    totalBookingValue: 0,
    totalAdvanceCollected: 0,
    outstandingBalances: 0,
    totalVendorCosts: 0,
    totalCommission: 0,
    actualBusinessProfit: 0
  };

  for (const b of filtered) {
    const st = String(b.status || "").toLowerCase();
    const bDate = s(b.date, 20);
    if (bDate === todayStr) kpis.todaysBookings += 1;
    else if (bDate > todayStr && !["cancelled", "rejected", "not_converted", "completed", "delivered"].includes(st)) {
      kpis.upcomingBookings += 1;
    }

    if (["completed", "delivered"].includes(st)) kpis.completedBookings += 1;
    else if (st === "cancelled") kpis.cancelledBookings += 1;
    else if (st === "rejected") kpis.rejectedBookings += 1;
    else if (st === "not_converted") kpis.notConvertedBookings += 1;
    else kpis.pendingBookings += 1;

    const isLost = ["cancelled", "rejected", "not_converted"].includes(st);
    if (!isLost) {
      kpis.totalBookingValue += b._value;
      kpis.totalAdvanceCollected += b._paid;
      kpis.outstandingBalances += b._balance;
      kpis.totalVendorCosts += b._vendorCost;
      kpis.totalCommission += b._commission;
      kpis.actualBusinessProfit += b._profit;
    }
  }

  const rows = filtered.map((b) => {
    const clean = Object.assign({}, b);
    delete clean._value;
    delete clean._paid;
    delete clean._balance;
    delete clean._vendorCost;
    delete clean._commission;
    delete clean._profit;
    if (role === "advisor") {
      delete clean.vendorCost;
      delete clean.additionalExpenses;
      delete clean.actualProfit;
    }
    return clean;
  });

  if (role === "advisor") {
    kpis.totalVendorCosts = null;
    kpis.actualBusinessProfit = null;
  }

  return { kpis, bookings: rows };
}

module.exports = {
  InternalBookingError,
  BOOKING_STATUS_CONFIG,
  VALID_BOOKING_STATUSES: Array.from(VALID_BOOKING_STATUSES),
  BOOKING_ATTRIBUTIONS,
  normalizeItems,
  normalizeChargesAndTotals,
  computePaidSummary,
  handleSearchCustomers,
  handleCreateInternalBooking,
  handleEditInternalBooking,
  handleRecordInternalPaymentAdjustment,
  handleGetBookingDetail,
  handleGetInternalBookingDashboard
};
