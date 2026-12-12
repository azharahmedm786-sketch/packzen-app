/**
 * PackZen virtual assistant — Cloud Functions.
 *   assistantAsk            callable  answer a customer message (grounded engine in assistant.js)
 *   assistantSupportRequest callable  hand off to a human: creates supportRequests/{id} + leads/{id}
 * Customer-specific data: only the signed-in user's own bookings, looked up by
 * uid on the server. Nothing typed in chat can select another customer's data.
 */
"use strict";
const functions = require("firebase-functions/v1");
const admin = require("firebase-admin");
const assistant = require("./assistant");
const rateLimit = require("./rate-limit");
const { sendAdminEmail } = require("./notification-service");
const assistantAi = require("./assistant-ai");
const i18n = require("./assistant-i18n");
// Hindi and Kannada are built in (assistant-i18n.js) — no paid AI needed.
// Optional extra: free-form Gemini AI conversation when BOTH PACKZEN_GEMINI_ENABLED=true
// and GEMINI_API_KEY are set on the server. Remains disabled by default until quotas are verified.
// functions/.env.packzen-e7539. Nothing to set up otherwise; deploys never need it.

const REGION = "asia-south1";
let catalogCache = { at: 0, items: [] };

async function loadCatalog(db, now) {
  if (now - catalogCache.at < 10 * 60 * 1000) return catalogCache.items;
  try {
    const RETIRED_CATS = new Set(["handyman", "painting", "cleaning"]);
    const [svcSnap, addonSnap, pkgSnap] = await Promise.all([
      db.collection("services").limit(120).get(),
      db.collection("addons").limit(80).get(),
      db.collection("packages").limit(80).get(),
    ]);
    const items = [];
    const collect = (snap) => {
      if (!snap || !snap.docs) return;
      snap.docs.forEach((d) => {
        const x = d.data() || {};
        if (!x.name || x.active === false || x.isActive === false || typeof x.basePrice !== "number") return;
        const cat = String(x.categoryId || "").toLowerCase();
        if (RETIRED_CATS.has(cat) || /clean/i.test(cat) || /clean/i.test(d.id)) return;
        items.push({ name: String(x.name).slice(0, 80), basePrice: x.basePrice, pricingUnit: x.pricingUnit || "fixed" });
      });
    };
    collect(svcSnap);
    collect(addonSnap);
    collect(pkgSnap);
    catalogCache = { at: now, items };
  } catch (_) { /* keep previous cache */ }
  return catalogCache.items;
}

// Unanswered questions are logged so the knowledge base can grow — with digits,
// emails and long numbers stripped so no contact details or IDs are stored.
function redact(text) {
  return String(text || "").slice(0, 200).replace(/\S+@\S+/g, "[email]").replace(/\d[\d\s-]{3,}\d/g, "[number]");
}


/** A message with a 10-digit Indian mobile, sent after the assistant asked for contact details. */
function callbackFromChat(text, history) {
  const digits = String(text).replace(/[\s-]/g, "").match(/(?:\+?91|0)?([6-9]\d{9})(?!\d)/);
  if (!digits) return null;
  const hist = Array.isArray(history) ? history : [];
  const lastBot = [...hist].reverse().find((h) => h && h.role === "assistant");
  const asked = lastBot && /(name and number|your number|number and|leave your|नाम और नंबर|ಹೆಸರು ಮತ್ತು ನಂಬರ್|call you back|वापस कॉल|ವಾಪಸ್ ಕರೆ|pass your question)/i.test(String(lastBot.text || ""));
  const wantsCall = /\b(call|callback|call back|contact)\b|कॉल|ಕರೆ/i.test(text);
  if (!asked && !wantsCall) return null;
  const name = String(text).replace(/(?:\+?91|0)?[6-9][\d\s-]{9,12}/g, " ").replace(/\b(my|name|is|number|call|me|back|please|pls|callback|contact|mobile|phone|no)\b/gi, " ")
    .replace(/[^A-Za-z\u0900-\u097F\u0C80-\u0CFF .]/g, " ").replace(/\s+/g, " ").trim().slice(0, 60);
  const lastUser = [...hist].reverse().find((h) => h && h.role === "user");
  return { phone: digits[1], name: name.length >= 2 ? name : "Customer", context: String(lastUser && lastUser.text || "").slice(0, 200) };
}

const AGREED_CALLBACK_MSG = "Certainly! Our PackZen team will contact you shortly to assist you personally. Your enquiry has been shared with our team, so you won't need to explain everything again. Please keep your phone available for our call. Thank you for choosing PackZen!";

const DIVISIONS = {
  move: "logistics", moving: "logistics", parcel: "logistics", reschedule: "logistics", cancel: "logistics",
  ac: "home_services", appliance: "home_services", electrician: "home_services", plumber: "home_services", carpenter: "home_services", tv: "home_services",
  website: "digital", digital: "digital", ecommerce: "digital", seo: "digital", maintenance: "digital"
};

async function createAdminCallbackTask(deps, { uid, name, phone, message, topic, urgent }) {
  const ref = deps.db.collection("supportRequests").doc();
  const nowMs = deps.nowMs();
  const svcFromTopic = {
    moving: "move", move: "move", parcel: "parcel",
    ac: "ac", appliance: "appliance", electrician: "electrician", plumber: "plumber", carpenter: "carpenter", tv: "tv",
    website: "website", digital: "website", ecommerce: "website", seo: "website", maintenance: "website"
  }[String(topic || "").toLowerCase()] || "other";
  const division = DIVISIONS[String(topic || "").toLowerCase()] || (svcFromTopic === "website" ? "digital" : svcFromTopic === "move" ? "logistics" : "other");
  const LABELS = {
    move: "House / office shifting", parcel: "Parcel delivery", ac: "AC service & repair",
    appliance: "Washing machine / fridge repair", electrician: "Electrician", plumber: "Plumber",
    carpenter: "Carpenter", tv: "TV wall mounting", website: "PackZen Digital website", other: "Something else"
  };
  const record = {
    name, phone, message, topic: topic || "callback", division, urgent: !!urgent, uid: uid || null,
    source: "website-assistant", status: "open", consentToContact: true,
    createdAt: deps.serverTimestamp(), history: [{ at: nowMs, event: "created" }]
  };
  await ref.set(record);
  if (typeof deps.createLead === "function") {
    await deps.createLead({ uid: uid || null, name, phone, service: svcFromTopic, note: message });
  } else {
    await deps.db.collection("leads").doc(ref.id).set({
      name, phone, division, service: svcFromTopic, serviceLabel: LABELS[svcFromTopic] || "Something else",
      notes: message, topic: topic || "callback", uid: uid || null,
      source: "website-assistant", channel: "assistant", supportRequestId: ref.id, status: "new", slaAlerted: false,
      createdAt: deps.serverTimestamp(), createdAtMs: nowMs, lastTouchAtMs: nowMs,
      history: [{ at: nowMs, status: "new", by: "system" }]
    });
  }
  return ref.id;
}

async function handleAsk(data, context, deps) {
  const text = typeof (data && data.message) === "string" ? data.message : "";
  if (!text.trim() || text.length > assistant.MAX_INPUT) return { reply: "Please send a shorter question (up to 600 characters).", actions: [] };
  const uid = context.auth && context.auth.uid;
  const checks = [Object.assign({ scope: "assistantIp", subject: deps.clientIp }, rateLimit.LIMITS.assistantIp)];
  if (uid) checks.push(Object.assign({ scope: "assistantUid", subject: uid }, rateLimit.LIMITS.assistantUid));
  const rl = await deps.consumeAll(checks).catch(() => ({ ok: true }));
  if (!rl.ok) return { reply: "You're sending messages quickly — please wait a few minutes, or call 9945095453.", actions: [], limited: true };

  const lastService = ["moving", "parcel", "home_services", "digital"].includes(data && data.lastService) ? data.lastService : null;
  const [catalog, pricing] = await Promise.all([
    deps.loadCatalog(),
    typeof deps.loadPricing === "function" ? deps.loadPricing().catch(() => null) : Promise.resolve(null),
  ]);
  // Built-in Hindi/Kannada (no paid AI needed): understand the question in any of the
  // three languages, answer from the same verified engine, reply in the customer's language.
  const scriptLang = i18n.detectLang(text);
  const lang = scriptLang !== "en" ? scriptLang : (["en", "hi", "kn"].includes(data && data.lang) ? data.lang : "en");

  // Callback details typed straight into the chat ("Azhar 9742700167") right after
  // the assistant asked for a name and number → create BOTH the Admin supportRequests callback task + lead BEFORE promising a callback.
  const cb = callbackFromChat(text, data && data.history);
  if (cb) {
    try {
      const requestId = await createAdminCallbackTask(deps, {
        uid,
        name: cb.name,
        phone: cb.phone,
        message: "Callback requested in chat. Context: " + (cb.context || "General enquiry"),
        topic: lastService || "callback",
        urgent: false
      });
      if (deps.alert) {
        await deps.alert("Callback requested via website assistant", [["Name", cb.name], ["Phone", cb.phone], ["Context", cb.context || "—"], ["Request ID", requestId]]).catch(() => {});
      }
      return { reply: AGREED_CALLBACK_MSG, actions: [], service: lastService, escalate: false, lang, callback: true, requestId };
    } catch (err) {
      return {
        reply: "I couldn't log your callback request just now — please tap Request a callback below or call 9945095453 so our team can assist you.",
        actions: [{ type: "escalate", label: "Request a callback" }],
        service: lastService,
        escalate: true,
        lang,
        callback: false
      };
    }
  }
  const out = assistant.answer(i18n.understand(text), { signedIn: !!uid, lastService, catalog, pricing });
  const understood = i18n.understand(text);
  const sizeAsked = assistant.detectSize(understood);
  const i18nCtx = { size: sizeAsked, km: assistant.detectKm(understood), kg: assistant.detectKg(understood), catalog, pricing };
  const refused = (out.intents || []).some((i) => i.startsWith("refuse_"));

  // Conversational layer (optional). Hard refusals never reach it; any failure falls back.
  if (!refused && deps.ai) {
    const fetchMine = async () => {
      if (!uid) return [];
      const snap = await deps.db.collection("bookings").where("customerUid", "==", uid).limit(20).get();
      return snap.docs.map((d) => d.data() || {})
        .sort((a, b) => ((b.createdAt && b.createdAt.toMillis ? b.createdAt.toMillis() : 0) - (a.createdAt && a.createdAt.toMillis ? a.createdAt.toMillis() : 0)))
        .map((b) => ({ bookingRef: b.bookingRef, bookingType: b.bookingType, date: b.date, status: b.status, balanceDue: b.balanceDue, driverName: b.driverName }));
    };
    const ai = await deps.ai(text, data && data.history, { catalog, pricing, signedIn: !!uid, myBookings: fetchMine, lang: data && data.lang,
      createLead: (l) => deps.createLead(Object.assign({ uid }, l)) }).catch(() => null);
    if (ai && ai.reply) {
      const actions = (out.intents || []).includes("unknown") ? [] : (out.actions || []);
      return { reply: ai.reply, actions, service: out.service || null, escalate: !!out.escalate && !ai.usedTools.includes("request_callback"),
        urgent: !!out.urgent, lang: ai.lang, ai: true };
    }
  }

  if (out.needs === "booking_status" && uid) {
    const snap = await deps.db.collection("bookings").where("customerUid", "==", uid).limit(20).get();
    const mine = snap.docs.map((d) => d.data() || {})
      .sort((a, b) => ((b.createdAt && b.createdAt.toMillis ? b.createdAt.toMillis() : 0) - (a.createdAt && a.createdAt.toMillis ? a.createdAt.toMillis() : 0)))
      .map((b) => ({ bookingRef: b.bookingRef, bookingType: b.bookingType, date: b.date, status: b.status, balanceDue: b.balanceDue, driverName: b.driverName }));
    out.reply = assistant.describeBookings(mine);
    out.actions = [{ type: "link", label: "My Bookings", href: "/index.html#bookings" }];
  }
  if (out.intents && out.intents.includes("unknown")) {
    await deps.db.collection("assistantGaps").add({ text: redact(text), at: deps.serverTimestamp() }).catch(() => {});
  }
  // booking details are computed per customer: keep them exact (no template)
  const shown = out.needs === "booking_status" && uid ? out : i18n.localize(out, lang, i18nCtx);
  return { reply: shown.reply, actions: out.actions || [], service: out.service || null, escalate: !!out.escalate, urgent: !!out.urgent, lang };
}

const TOPICS = new Set(["booking", "payment", "refund", "damage", "complaint", "callback", "service", "other", "reschedule", "cancel", "photo_quote", "move", "moving", "ac", "appliance", "website", "digital", "ecommerce", "seo"]);
async function handleSupportRequest(data, context, deps) {
  const d = data || {};
  const str = (v, n) => (typeof v === "string" ? v.trim().slice(0, n) : "");
  const name = str(d.name, 80);
  let phone = str(d.phone, 20).replace(/[\s()-]/g, "").replace(/^\+/, "");
  if (phone.length === 12 && phone.startsWith("91")) phone = phone.slice(2);
  const message = str(d.message, 600);
  const topic = TOPICS.has(d.topic) ? d.topic : "other";
  if (name.length < 2) throw new functions.https.HttpsError("invalid-argument", "Please enter your name.");
  if (!/^[6-9]\d{9}$/.test(phone)) throw new functions.https.HttpsError("invalid-argument", "Please enter a valid 10-digit mobile number.");
  if (message.length < 3) throw new functions.https.HttpsError("invalid-argument", "Please tell us briefly what you need help with.");
  if (d.consent !== true) throw new functions.https.HttpsError("invalid-argument", "Please allow us to contact you about this request.");

  const rl = await deps.consumeAll([
    Object.assign({ scope: "supportRequestIp", subject: deps.clientIp }, rateLimit.LIMITS.supportRequestIp),
    Object.assign({ scope: "supportRequestGlobal", subject: "all" }, rateLimit.LIMITS.supportRequestGlobal),
  ]).catch(() => ({ ok: true }));
  if (!rl.ok) throw new functions.https.HttpsError("resource-exhausted", "We've already received your requests — our team will call you. For anything urgent call 9945095453.");

  const urgent = d.urgent === true || /(urgent|emergency|damage|stolen|theft|fraud|accident)/i.test(message);
  const uid = context.auth ? context.auth.uid : null;
  const reqId = await createAdminCallbackTask(deps, { uid, name, phone, message, topic, urgent });
  await deps.alert((urgent ? "URGENT " : "") + "Support request from website assistant", [["Name", name], ["Phone", phone], ["Topic", topic], ["Message", message], ["Request ID", reqId]]).catch(() => {});
  return { ok: true, requestId: reqId, message: AGREED_CALLBACK_MSG };
}

function liveDeps(context) {
  const db = admin.firestore();
  const pricingCfg = require("./pricing-config");
  return {
    db, clientIp: rateLimit.clientIp(context.rawRequest), nowMs: () => Date.now(),
    serverTimestamp: () => admin.firestore.FieldValue.serverTimestamp(),
    consumeAll: (checks) => rateLimit.consumeAll(db, checks, functions.logger),
    loadCatalog: () => loadCatalog(db, Date.now()),
    loadPricing: () => pricingCfg.loadPricingConfig(db, { logger: functions.logger }),
    alert: (subject, rows) => sendAdminEmail(subject, rows),
    ai: aiFor(),
    createLead: (l) => require("./leads")._leads.upsertLead({ db, now: () => Date.now(),
      serverTimestamp: () => admin.firestore.FieldValue.serverTimestamp(), arrayUnion: (x) => admin.firestore.FieldValue.arrayUnion(x) },
    { name: l.name, phone: l.phone, service: l.service in require("./leads")._leads.SERVICES ? l.service : "other",
      serviceLabel: require("./leads")._leads.SERVICES[l.service] || "Something else", notes: l.note || "", area: "", date: "", lang: "en", page: "assistant" },
    { source: "website-assistant", attribution: {}, uid: l.uid || null }),
  };
}
function aiFor() {
  const enabled = process.env.PACKZEN_GEMINI_ENABLED === "true";
  const key = process.env.GEMINI_API_KEY || "";
  if (!enabled || !key || key === "none") return null;
  return (text, history, d) => assistantAi.converse(
    text,
    history,
    Object.assign({ apiKey: key, enabled: true, model: process.env.GEMINI_MODEL || process.env.ASSISTANT_MODEL || assistantAi.DEFAULT_MODEL, logger: functions.logger }, d)
  );
}

exports.assistantAsk = functions.region(REGION).https.onCall((data, context) => handleAsk(data, context, liveDeps(context)));
exports.assistantSupportRequest = functions.region(REGION).runWith({ secrets: require("./brevo-client").BREVO_SECRETS }).https.onCall((data, context) => handleSupportRequest(data, context, liveDeps(context)));
exports._assistant = { handleAsk, handleSupportRequest, redact, callbackFromChat, AGREED_CALLBACK_MSG };
