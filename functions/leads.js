/**
 * PackZen — lead engine (Level-100 Phase 1).
 * ---------------------------------------------------------------
 * One `leads` collection fed by every channel (website callback form, assistant
 * handoff, and later the phone line). Admin works them through a pipeline:
 *   new → contacted → quoted → booked | lost
 *
 *   submitLead           callable (public)  website "Request a callback"; rate-limited,
 *                                            honeypot, phone+service de-duplication
 *   onBookingLinkLead    trigger            a new booking marks the caller's open lead "booked"
 *   leadSlaSweep         every 5 min        emails you once if a lead sits "new" > 10 min
 *
 * Leads are written only by these functions (rules: create:false); admins read/update.
 */
"use strict";

const functions = require("firebase-functions/v1");
const admin = require("firebase-admin");
const rateLimit = require("./rate-limit");
const serviceArea = require("./service-area");

const REGION = "asia-south1";
const STATUSES = ["new", "contacted", "quoted", "booked", "lost"];
const ALL_STAGES = [
  "new",
  "incomplete",
  "unverified_attempt",
  "contacted",
  "follow_up",
  "quotation_sent",
  "quoted",
  "negotiation",
  "converted",
  "booked",
  "rejected",
  "not_reachable",
  "closed",
  "lost",
];
const STAGE_ALIASES = {
  quotation_sent: "quoted",
  converted: "booked",
  closed: "lost",
};
function canonicalStage(raw) {
  const s = String(raw || "").trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (!ALL_STAGES.includes(s)) return null;
  return s;
}
const SERVICES = {
  move: "House / office shifting", parcel: "Parcel delivery", vehicle: "Bike / car transport",
  ac: "AC service & repair", electrician: "Electrician",
  plumber: "Plumber", carpenter: "Carpenter", tv: "TV wall mounting", appliance: "Washing machine / fridge repair", painting: "Painting", website: "Website design", ecommerce: "E-commerce / booking website", seo: "SEO & Google Business", maintenance: "Website care / maintenance", business: "Business / office account", estimate: "Fixed quote from photos", other: "Something else",
};
const SLA_MINUTES = 10;
const DEDUPE_HOURS = 24;

function str(v, max) { return typeof v === "string" ? v.replace(/[\u0000-\u001f]+/g, " ").trim().slice(0, max) : ""; }
function normalizePhone(v) {
  let x = str(v, 20).replace(/[\s()+-]/g, "");
  if (x.length === 12 && x.startsWith("91")) x = x.slice(2);
  if (x.length === 11 && x.startsWith("0")) x = x.slice(1);
  return /^[6-9]\d{9}$/.test(x) ? x : null;
}
function cleanAttribution(a) {
  const src = a && typeof a === "object" ? a : {};
  const out = {};
  for (const k of ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "gclid", "referrer", "landing", "firstSeen"]) {
    const v = str(src[k], 300); if (v) out[k] = v;
  }
  return out;
}
/** Human-friendly channel from attribution: google_ads / google / referral / social / direct … */
function channelOf(attr, fallback) {
  const a = attr || {};
  const s = (a.utm_source || "").toLowerCase(), m = (a.utm_medium || "").toLowerCase(), r = (a.referrer || "").toLowerCase();
  if (a.gclid || (s === "google" && /cpc|paid|ppc/.test(m))) return "google_ads";
  if (m === "referral" || s === "referral" || s === "packzen_referral") return "referral";
  if (/facebook|instagram|fb|ig|whatsapp|wa|youtube|linkedin/.test(s) || /facebook|instagram|youtube|linkedin|whatsapp|t\.co\b/.test(r)) return "social";
  if (s) return s.slice(0, 30);
  if (/google\.|bing\.|duckduckgo|yahoo\./.test(r)) return "organic_search";
  if (/justdial|sulekha|nobroker|magicbricks|99acres/.test(r)) return "directory";
  if (r && !/packzenblr\.in/.test(r)) return "other_website";
  return fallback || "direct";
}

/** Pure validation; returns { ok, errors, value } */
function validateLead(data, now) {
  const d = data && typeof data === "object" ? data : {};
  const errors = [];
  const name = str(d.name, 80);
  if (name.length < 2) errors.push("Please enter your name.");
  const phone = normalizePhone(d.phone);
  if (!phone) errors.push("Please enter a valid 10-digit mobile number.");
  const service = SERVICES[d.service] ? d.service : "other";
  const area = str(d.area, 200);
  const notes = str(d.notes, 500);
  let date = str(d.date, 10);
  if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) date = "";
  const lang = ["en", "hi", "kn"].includes(d.lang) ? d.lang : "en";
  // qualifying answers (website form / leads app): how soon, home size
  const when = ["this_week", "two_weeks", "this_month", "later", "just_checking"].includes(d.when) ? d.when : "";
  const homeSize = ["1rk", "1bhk", "2bhk", "3bhk", "4bhk", "villa", "office"].includes(d.homeSize) ? d.homeSize : "";
  const page = str(d.page, 200);
  const originalPageUrl = str(d.originalPageUrl || page, 300);
  // PackZen 3-Division Architecture: logistics, home_services, digital
  const DIGITAL = ["website", "ecommerce", "seo", "maintenance"];
  const HOME_SERVICES = ["ac", "appliance", "electrician", "plumber", "carpenter", "tv", "painting"];
  let division = "logistics";
  if (d.division === "digital" || DIGITAL.includes(service)) {
    division = "digital";
  } else if (d.division === "home_services" || (HOME_SERVICES.includes(service) && d.division !== "logistics")) {
    division = "home_services";
  }
  const emailRaw = str(d.email, 120).toLowerCase();
  const email = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(emailRaw) ? emailRaw : "";
  if (emailRaw && !email) errors.push("Please enter a valid email address.");
  const business = division === "digital" ? str(d.business, 100) : "";
  const budget = (["under_10k", "10k_20k", "20k_50k", "50k_plus", "not_sure"].includes(d.budget) ? d.budget : "");
  const timeline = str(d.timeline, 60);
  const contactPref = ["call", "whatsapp", "email"].includes(d.contactPref) ? d.contactPref : "";
  const requirements = {};
  if (d.requirements && typeof d.requirements === "object" && !Array.isArray(d.requirements)) {
    for (const k of Object.keys(d.requirements).slice(0, 20)) {
      const rv = d.requirements[k];
      if (typeof rv === "string" || typeof rv === "number" || typeof rv === "boolean") {
        requirements[str(k, 40)] = typeof rv === "string" ? str(rv, 240) : rv;
      }
    }
  }
  const requestedStage = canonicalStage(d.stage);
  const initialStatus = requestedStage === "unverified_attempt" ? "unverified_attempt" : "new";
  const value = {
    name, phone, service, serviceLabel: SERVICES[service], area, notes, date, lang, page,
    when, homeSize, consent: true, division,
  };
  if (originalPageUrl && originalPageUrl !== page) value.originalPageUrl = originalPageUrl;
  if (Object.keys(requirements).length) value.requirements = requirements;
  if (timeline) value.timeline = timeline;
  if (initialStatus !== "new") value.requestedStatus = initialStatus;
  if (division === "digital") Object.assign(value, { email: email || null, business: business || null, budget: budget || null, contactPref: contactPref || null });
  else if (email) value.email = email;
  if (area) {
    const sa = serviceArea.checkAddress(area);
    value.inServiceArea = sa.ok || sa.reason === "unknown"; // unknown = just a locality name; keep the lead
    if (sa.pincode) value.pincode = sa.pincode;
  }
  return { ok: errors.length === 0, errors, value };
}

/**
 * Create or merge a lead. Same phone + service within 24h → the existing lead gets
 * the new note (no duplicates in your pipeline). deps: { db, now, serverTimestamp, arrayUnion }
 */
async function upsertLead(deps, value, meta) {
  const nowMs = deps.now();
  const since = nowMs - DEDUPE_HOURS * 3600e3;
  // single-field query (no composite index needed); filter the time window in code
  const dup = await deps.db.collection("leads").where("phone", "==", value.phone).limit(25).get();
  const same = dup.docs.find((doc) => {
    const x = doc.data();
    const isTerminal = ["lost", "closed", "rejected"].includes(x.status);
    return x.service === value.service && !isTerminal && ((x.createdAtMs || 0) >= since || x.status === "incomplete");
  });
  const touch = { at: nowMs, source: meta.source, page: value.page || null, notes: value.notes || null };
  const verifiedFlag = meta.phoneVerified === true;
  if (same) {
    const prev = same.data() || {};
    const upd = {
      touches: deps.arrayUnion(touch),
      lastTouchAtMs: nowMs,
      updatedAt: deps.serverTimestamp(),
      ...(value.notes ? { notes: (prev.notes ? prev.notes + "\n" : "") + value.notes } : {}),
    };
    if (meta.uid && !prev.uid) { upd.uid = meta.uid; upd.customerId = meta.uid; }
    if (verifiedFlag) { upd.phoneVerified = true; upd.verificationStatus = "verified"; }
    if (value.requirements) upd.requirements = Object.assign({}, prev.requirements || {}, value.requirements);
    if (prev.status === "incomplete" || (prev.status === "unverified_attempt" && verifiedFlag)) {
      upd.status = "new";
      upd.formProgress = "submitted";
      upd.slaAlerted = false;
      upd.history = deps.arrayUnion({ at: nowMs, status: "new", by: meta.uid || "system", note: "Enquiry submitted" });
    }
    await same.ref.update(upd);
    return { id: same.id, merged: true };
  }
  const ref = deps.db.collection("leads").doc();
  const initialStatus = value.requestedStatus || "new";
  const cleanValue = Object.assign({}, value);
  delete cleanValue.requestedStatus;
  const leadDocData = Object.assign({}, cleanValue, {
    status: initialStatus,
    formProgress: initialStatus === "incomplete" ? "incomplete" : "submitted",
    source: meta.source,
    channel: channelOf(meta.attribution, meta.source === "website-callback" ? "direct" : meta.source),
    attribution: meta.attribution || {},
    uid: meta.uid || null,
    customerId: meta.uid || null,
    phoneVerified: verifiedFlag,
    verificationStatus: verifiedFlag ? "verified" : "unverified",
    consentAtMs: nowMs,
    touches: [touch],
    createdAt: deps.serverTimestamp(),
    createdAtMs: nowMs,
    lastTouchAtMs: nowMs,
    slaAlerted: initialStatus === "unverified_attempt",
    history: [{ at: nowMs, status: initialStatus, by: meta.uid || "system" }],
  });

  // PackZen 3.0: Enqueue transactional outbox event(s) atomically with the lead creation.
  // Execute ALL Firestore transaction reads (via enqueueOutboxBatchTx) BEFORE any writes.
  const outbox = require("./automation-outbox");
  const producers = require("./automation-producers");
  if (typeof deps.db.runTransaction === "function") {
    const events = [producers.buildLeadCreatedEvent(ref.id, leadDocData, nowMs)];
    if (leadDocData.division === "home_services") {
      events.push(producers.buildHomeServiceRequestedEvent(ref.id, leadDocData, nowMs, { source: "leads.upsertLead" }));
    }
    await deps.db.runTransaction(async (tx) => {
      await outbox.enqueueOutboxBatchTx(tx, deps.db, events);
      tx.set(ref, leadDocData);
    });
  } else {
    await ref.set(leadDocData);
  }

  return { id: ref.id, merged: false };
}

/** Pick the lead a new booking belongs to: newest open lead with that phone in the last 30 days. */
function pickLeadForBooking(leadDocs, nowMs) {
  const closed = ["booked", "converted", "lost", "rejected", "closed"];
  const open = leadDocs.filter((l) => !closed.includes(l.status) && (nowMs - (l.createdAtMs || 0)) <= 30 * 86400e3);
  open.sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0));
  return open[0] || null;
}

/* ── Cloud Functions ───────────────────────────────────────── */
exports.submitLead = functions.region(REGION).https.onCall(async (data, context) => {
  if (data && data.website) return { ok: true }; // honeypot: bots fill hidden fields; pretend success
  const db = admin.firestore();
  const ip = rateLimit.clientIp(context.rawRequest);
  const rl = await rateLimit.consumeAll(db, [
    Object.assign({ scope: "leadIp", subject: ip }, rateLimit.LIMITS.leadIp),
    Object.assign({ scope: "leadGlobal", subject: "all" }, rateLimit.LIMITS.leadGlobal),
  ], functions.logger);
  if (!rl.ok) throw new functions.https.HttpsError("resource-exhausted", "Too many requests. Please call us on 9945095453.");
  const v = validateLead(data);
  if (!v.ok) throw new functions.https.HttpsError("invalid-argument", v.errors.join(" "));
  let phoneVerified = false;
  const uid = context && context.auth ? context.auth.uid : null;
  if (uid) {
    const tokenPhone = normalizePhone(context.auth.token && context.auth.token.phone_number);
    if (tokenPhone && tokenPhone === v.value.phone) {
      phoneVerified = true;
    } else {
      const uSnap = await db.collection("users").doc(uid).get().catch(() => null);
      const ud = uSnap && uSnap.exists ? (uSnap.data() || {}) : null;
      if (ud && ud.phoneVerified === true && normalizePhone(ud.phone) === v.value.phone) {
        phoneVerified = true;
      }
    }
  }
  const source = cleanAttribution(data.attribution) && data.source === "digital-form"
    ? "digital-form"
    : (data && data.source === "home-services-form" ? "home-services-form" : "website-callback");
  const res = await upsertLead({ db, now: () => Date.now(), serverTimestamp: () => admin.firestore.FieldValue.serverTimestamp(),
    arrayUnion: (x) => admin.firestore.FieldValue.arrayUnion(x) },
  v.value, { source, attribution: cleanAttribution(data.attribution), uid, phoneVerified });
  functions.logger.info("lead_submitted", { leadId: res.id, merged: res.merged, service: v.value.service, phoneVerified });
  return { ok: true, leadId: res.id, merged: res.merged, phoneVerified };
});

exports.onBookingLinkLead = functions.region(REGION).firestore.document("bookings/{bookingId}").onCreate(async (snap, context) => {
  const b = snap.data() || {};
  const phone = normalizePhone(b.phone);
  if (!phone) return null;
  const db = admin.firestore();
  const q = await db.collection("leads").where("phone", "==", phone).limit(20).get();
  const lead = pickLeadForBooking(q.docs.map((d) => Object.assign({ _ref: d.ref }, d.data())), Date.now());
  if (!lead) return null;
  await lead._ref.update({ status: "booked", bookingId: context.params.bookingId, bookingRef: b.bookingRef || null,
    bookedValue: Number(b.total) || 0, bookedAtMs: Date.now(),
    history: admin.firestore.FieldValue.arrayUnion({ at: Date.now(), status: "booked", by: "system" }) });
  // carry the marketing source onto the booking for reporting
  await snap.ref.update({ leadId: lead._ref.id, leadChannel: lead.channel || null }).catch(() => {});
  return null;
});

exports.leadSlaSweep = functions.region(REGION).runWith({ secrets: require("./brevo-client").BREVO_SECRETS }).pubsub.schedule("every 5 minutes").timeZone("Asia/Kolkata").onRun(async () => {
  const db = admin.firestore();
  const cutoff = Date.now() - SLA_MINUTES * 60e3;
  const q = await db.collection("leads").where("status", "==", "new").where("slaAlerted", "==", false).limit(50).get();
  const late = q.docs.filter((d) => (d.data().createdAtMs || 0) <= cutoff);
  if (!late.length) return null;
  const { sendAdminEmail } = require("./notification-service");
  for (const d of late) {
    const l = d.data();
    await sendAdminEmail(`Lead waiting ${SLA_MINUTES}+ min: ${l.name} (${l.serviceLabel})`, [
      ["Name", l.name], ["Phone", l.phone], ["Service", l.serviceLabel], ["Area", l.area || "-"],
      ["Preferred date", l.date || "-"], ["Source", l.channel || l.source], ["Notes", l.notes || "-"],
    ], d.id).catch(() => {});
    await d.ref.update({ slaAlerted: true });
  }
  return null;
});

/**
 * Abandoned quotes → leads. A signed-in customer who got a moving price but did not
 * book within 2 hours becomes a lead (one per customer per day via upsertLead's
 * de-duplication), with the quote in the notes. Pure core for testing.
 * deps: { db, now, serverTimestamp, arrayUnion }
 */
async function sweepAbandonedQuotes(deps) {
  const nowMs = deps.now();
  const from = new Date(nowMs - 24 * 3600e3), to = new Date(nowMs - 2 * 3600e3);
  const q = await deps.db.collection("quotes").where("createdAt", ">=", from).where("createdAt", "<=", to).limit(300).get();
  const byUid = new Map();
  for (const d of q.docs) {
    const x = d.data() || {};
    if (x.leadProcessed || !x.uid) continue;
    const cur = byUid.get(x.uid);
    if (!cur || (x.createdAt && cur.data.createdAt && x.createdAt.toMillis() > cur.data.createdAt.toMillis())) byUid.set(x.uid, { ref: d.ref, data: x, refs: (cur ? cur.refs : []).concat(d.ref) });
    else cur.refs.push(d.ref);
  }
  let created = 0;
  for (const [uid, item] of byUid) {
    const quoteMs = item.data.createdAt && item.data.createdAt.toMillis ? item.data.createdAt.toMillis() : nowMs;
    const booked = await deps.db.collection("bookings").where("customerUid", "==", uid).limit(10).get();
    const bookedAfter = booked.docs.some((b) => { const c = b.data().createdAt; return c && c.toMillis && c.toMillis() >= quoteMs - 3600e3; });
    if (!bookedAfter) {
      const u = await deps.db.collection("users").doc(uid).get();
      const ud = u.exists ? u.data() : {};
      const phone = normalizePhone(ud.phone || ud.phoneNumber || "");
      if (phone) {
        const total = Number(item.data.total) || 0;
        await upsertLead(deps, { name: str(ud.name || ud.displayName || "Customer", 80), phone, service: "move", serviceLabel: SERVICES.move,
          area: str(item.data.pickup, 200), notes: `Got a quote of ₹${total.toLocaleString("en-IN")} (${str(item.data.house, 40)}${item.data.vehicle ? ", " + str(item.data.vehicle, 40) : ""}) for ${str(item.data.pickup, 80)} → ${str(item.data.drop, 80)} but didn't book.`,
          date: "", lang: "en", page: "quote" }, { source: "abandoned-quote", attribution: {}, uid });
        created++;
      }
    }
    for (const r of item.refs) await r.update({ leadProcessed: true }).catch(() => {});
  }
  return { created };
}

exports.abandonedQuoteSweep = functions.region(REGION).pubsub.schedule("every 60 minutes").timeZone("Asia/Kolkata").onRun(async () => {
  const r = await sweepAbandonedQuotes({ db: admin.firestore(), now: () => Date.now(), serverTimestamp: () => admin.firestore.FieldValue.serverTimestamp(),
    arrayUnion: (x) => admin.firestore.FieldValue.arrayUnion(x) });
  functions.logger.info("abandoned_quotes_swept", r);
  return null;
});

exports._leads = { sweepAbandonedQuotes, validateLead, upsertLead, pickLeadForBooking, channelOf, cleanAttribution, normalizePhone, canonicalStage, STATUSES, ALL_STAGES, STAGE_ALIASES, SERVICES };
