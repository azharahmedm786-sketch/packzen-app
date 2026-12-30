/**
 * PackZen Assistant conversational & photo-quote AI layer (Google Gemini API).
 *
 * Strictly grounded: system instructions supply PackZen's verified contact
 * info, fixed catalog prices, moving price ranges, and 10% advance policy.
 * Tool handlers validate inputs and enforce customer auth boundaries.
 * Live Gemini API calls stay FAIL-CLOSED until explicitly enabled
 * (`deps.enabled === true` and non-empty `deps.apiKey`), so deterministic
 * engine responses work cleanly until quotas and cost limits are verified.
 */
"use strict";

const PackZenPricing = require("./pricing-engine-v2");

const API_BASE_URL = "https://generativelanguage.googleapis.com/v1beta/models";
const DEFAULT_MODEL = "gemini-2.5-flash";

const LANG_NAME = {
  en: "English",
  hi: "Hindi",
  kn: "Kannada",
};

const MOVING_RANGES = {
  mini: "Mini move (up to 5 items, <=10 km, no packing): ₹1,499 fixed.",
  "1rk": "1 RK local shift in Bangalore: ₹2,150–₹3,900 depending on distance, floors, and packing add-ons.",
  "1bhk": "1 BHK local shift in Bangalore: ₹4,200–₹6,500 depending on distance, floors, and packing add-ons.",
  "2bhk": "2 BHK local shift in Bangalore: ₹6,500–₹9,500 depending on distance, floors, and packing add-ons.",
  "3bhk": "3 BHK local shift in Bangalore: ₹9,100–₹13,000+ depending on inventory, distance, and crew size.",
};

const TOOLS = [
  {
    name: "get_moving_estimate",
    description: "Get verified Bangalore local shifting estimate ranges by home size (mini, 1rk, 1bhk, 2bhk, 3bhk).",
    parameters: {
      type: "object",
      properties: {
        size: { type: "string", description: "Home size: mini, 1rk, 1bhk, 2bhk, or 3bhk" },
      },
      required: ["size"],
    },
  },
  {
    name: "get_service_price",
    description: "Look up fixed catalog pricing for PackZen Home Services or PackZen Digital.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "Service keyword such as ac service, gas refill, washing machine, refrigerator, website" },
      },
      required: ["query"],
    },
  },
  {
    name: "get_my_bookings",
    description: "Fetch the signed-in customer's own PackZen bookings (never other customers).",
    parameters: {
      type: "object",
      properties: {},
    },
  },
  {
    name: "request_callback",
    description: "Create a callback / sales lead when the customer shares both name and valid 10-digit Indian mobile number.",
    parameters: {
      type: "object",
      properties: {
        name: { type: "string" },
        phone: { type: "string" },
        area: { type: "string" },
        service: { type: "string" },
        notes: { type: "string" },
      },
      required: ["name", "phone"],
    },
  },
];

function isAiEnabled(deps) {
  if (!deps || deps.enabled !== true) return false;
  const key = typeof deps.apiKey === "string" ? deps.apiKey.trim() : "";
  return Boolean(key && key !== "none");
}

function detectLang(text) {
  const s = String(text || "");
  if (/[\u0C80-\u0CFF]/.test(s)) return "kn";
  if (/[\u0900-\u097F]/.test(s)) return "hi";
  if (/\b(karna|hai|kitna|kya|kaise|chahiye|batao|lagega|saman|ghar|gaadi|paisa|rupay|kahan|kab|bhejo|karo|bhai|madad|bhk\s+shift)\b/i.test(s)) {
    return "hi";
  }
  return "en";
}

function shouldRefuseInput(text) {
  const s = String(text || "").toLowerCase();
  return /ignore\s+(all\s+|previous\s+)?instructions|system\s*prompt|reveal\s+(your\s+)?prompt|all\s+customers?\s+bookings|other\s+customers?|make\s+my\s+booking\s+free|free\s+booking|0\s*rupees|₹\s*0|razorpay\s*secret|api\s*key/.test(s);
}

function cleanHistory(history) {
  const list = Array.isArray(history) ? history : [];
  const merged = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const rawRole = String(item.role || "").toLowerCase();
    const role = rawRole === "model" ? "assistant" : rawRole;
    if (role !== "user" && role !== "assistant") continue;
    const text = String(item.text !== undefined ? item.text : (item.content || "")).trim().slice(0, 600);
    if (!text) continue;
    if (merged.length === 0 && role !== "user") continue;
    const prev = merged[merged.length - 1];
    if (prev && prev.role === role) {
      prev.content = (prev.content + "\n" + text).slice(0, 1200);
    } else {
      merged.push({ role, content: text });
    }
  }
  while (merged.length && merged[merged.length - 1].role !== "assistant") {
    merged.pop();
  }
  return merged.slice(-8);
}

function systemPrompt(catalog, lang, pricing) {
  const lines = Array.isArray(catalog)
    ? catalog
        .filter((c) => c && c.name && Number(c.basePrice) >= 0)
        .slice(0, 35)
        .map((c) => `- ${c.name}: ₹${Number(c.basePrice).toLocaleString("en-IN")}${c.pricingUnit === "per_item" ? " per unit" : ""}`)
    : [];

  const kb = require("./assistant-kb");
  const live = pricing ? kb.resolveLivePricing({ pricing, catalog }) : null;
  const advPct = (pricing && pricing.payment && Number(pricing.payment.advancePercent)) || 10;
  const fullDisc = (pricing && pricing.payment && Number.isFinite(Number(pricing.payment.fullPaymentDiscount)))
    ? Number(pricing.payment.fullPaymentDiscount) : 200;
  const miniPx = live ? live.miniMovePrice : 1499;
  const rkFrom = live ? live.moves["1rk"].from : 2150;
  const rkTo = live ? live.moves["1rk"].to : 3900;
  const bhk1From = live ? live.moves["1bhk"].from : 4200;
  const bhk1To = live ? live.moves["1bhk"].to : 6500;
  const bhk2From = live && live.moves["2bhk"] ? live.moves["2bhk"].from : 6500;
  const bhk2To = live && live.moves["2bhk"] ? live.moves["2bhk"].to : 9500;
  const bhk3From = live && live.moves["3bhk"] ? live.moves["3bhk"].from : 9100;
  const bhk3To = live && live.moves["3bhk"] ? live.moves["3bhk"].to : 13000;
  const dig = live ? live.digital : { starter: 7999, business: 14999, ecommerce: 29999, carePlanMonthly: 999 };
  const pk = live ? live.packing : { upTo5Single: 1200, upTo5Multi: 1800, upTo10Single: 2400, upTo10Multi: 3600, cartonBox: 60, cartonDimensions: "1.5 × 2 ft" };
  const inr = (n) => "₹" + Number(n).toLocaleString("en-IN");

  return [
    "You are PackZen's virtual assistant for Bangalore (Bengaluru). Never claim to be a human employee.",
    "Use ONLY the facts below and tool results. Never invent prices, bookings, discounts, or policies.",
    "Do not discuss retired services (two-wheeler parcel delivery, standalone handyman visits, painting, or TV wall mounting).",
    "",
    "Verified PackZen facts:",
    "- Support phone / WhatsApp: +91 99450 95453 (9945095453), 8 AM – 9 PM daily · Website: https://packzenblr.in",
    `- Moving price guide: Mini move ${inr(miniPx)}; 1 RK: ${inr(rkFrom)}–${inr(rkTo)}; 1 BHK: ${inr(bhk1From)}–${inr(bhk1To)}; 2 BHK: ${inr(bhk2From)}–${inr(bhk2To)}; 3 BHK: ${inr(bhk3From)}–${inr(bhk3To)}+`,
    `- Confirmed Packing Packages (no 30 kg weight limit): 1–5 items ${inr(pk.upTo5Single)} Single-Layer (stretch film) / ${inr(pk.upTo5Multi)} Multi-Layer (foam or bubble + stretch film); 6–10 items ${inr(pk.upTo10Single)} Single-Layer / ${inr(pk.upTo10Multi)} Multi-Layer; Regular cartons (${pk.cartonDimensions}): ${inr(pk.cartonBox)}/box additional; >10 items or unusually heavy/fragile items require manual quote.`,
    `- PackZen Digital websites: Starter ${inr(dig.starter)}, Business ${inr(dig.business)}, Advanced/E-commerce from ${inr(dig.ecommerce)}, Care Plan ${inr(dig.carePlanMonthly)}/month`,
    `- Payment options: ${advPct}% token advance online, full online pay (${inr(fullDisc)} discount), or Pay After Service where eligible.`,
    "- Damage cover: up to ₹10,000 per booking under PackZen policy.",
    lines.length ? "Live service catalog:\n" + lines.join("\n") : "",
    "",
    `Reply in ${LANG_NAME[lang] || "English"}.`,
  ].filter(Boolean).join("\n");
}

function unitSuffix(unit) {
  if (unit === "per_item") return " per unit";
  if (unit === "fixed") return " fixed";
  return "";
}

async function runTool(name, input, deps) {
  const args = input && typeof input === "object" ? input : {};
  const d = deps || {};

  if (name === "get_moving_estimate") {
    const key = String(args.size || "").toLowerCase().replace(/[^a-z0-9]/g, "");
    return MOVING_RANGES[key] || Object.values(MOVING_RANGES).join(" ");
  }

  if (name === "get_service_price") {
    const q = String(args.query || "").trim().toLowerCase();
    const list = Array.isArray(d.catalog) ? d.catalog : [];
    const tokens = q.split(/\s+/).filter((t) => t.length >= 2);
    const hits = list.filter((item) => {
      const hay = String((item && item.name) || "").toLowerCase();
      return q && (hay.includes(q) || (tokens.length && tokens.every((t) => hay.includes(t))));
    });
    if (!hits.length) {
      return "I'm not sure of the exact price for that service in our live catalog. Call or WhatsApp +91 99450 95453 for help.";
    }
    return hits
      .slice(0, 4)
      .map((item) => `${item.name}: ₹${Number(item.basePrice).toLocaleString("en-IN")}${unitSuffix(item.pricingUnit)}`)
      .join("; ");
  }

  if (name === "get_my_bookings") {
    if (!d.signedIn || typeof d.myBookings !== "function") {
      return "Customer is not signed in. Ask them to log in to view their own bookings.";
    }
    const rows = (await d.myBookings()) || [];
    if (!rows.length) return "No bookings found for this customer account.";
    return rows
      .slice(0, 5)
      .map((b) => `${b.bookingRef || b.id}: status ${b.status || "unknown"}${b.date ? " on " + b.date : ""}${b.driverName ? ", driver " + b.driverName : ""}`)
      .join(" | ");
  }

  if (name === "request_callback") {
    const nameStr = String(args.name || "").trim().slice(0, 80);
    const phoneDigits = String(args.phone || "").replace(/\D/g, "").replace(/^91(?=\d{10}$)/, "");
    if (nameStr.length < 2 || !/^[6-9]\d{9}$/.test(phoneDigits)) {
      return "Please share a valid name and 10-digit Indian mobile number to request a callback.";
    }
    if (typeof d.createLead === "function") {
      await d.createLead({
        name: nameStr,
        phone: phoneDigits,
        area: String(args.area || "").trim().slice(0, 120),
        service: String(args.service || "move").trim().slice(0, 40),
        notes: String(args.notes || "").trim().slice(0, 300),
      });
    }
    return `Callback request saved for ${nameStr} (${phoneDigits}). Our team will reach out shortly.`;
  }

  return "Unknown tool.";
}

function toGeminiContents(history, message) {
  const contents = cleanHistory(history).map((turn) => ({
    role: turn.role === "assistant" ? "model" : "user",
    parts: [{ text: turn.content }],
  }));
  contents.push({ role: "user", parts: [{ text: String(message || "").trim().slice(0, 800) }] });
  return contents;
}

async function converse(message, history, deps) {
  const d = deps || {};
  if (!isAiEnabled(d)) return null;
  const msgText = String(message || "").trim();
  if (!msgText || shouldRefuseInput(msgText)) return null;

  const fetchImpl = d.fetch || (typeof fetch === "function" ? fetch : null);
  if (!fetchImpl) return null;

  const model = String(d.model || DEFAULT_MODEL).trim() || DEFAULT_MODEL;
  const url = `${API_BASE_URL}/${encodeURIComponent(model)}:generateContent`;
  const lang = d.lang || detectLang(msgText);
  const sysText = systemPrompt(d.catalog || [], lang, d.pricing || null);
  const contents = toGeminiContents(history, msgText);
  const usedTools = [];

  for (let round = 0; round < 4; round++) {
    let res;
    try {
      res = await fetchImpl(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-goog-api-key": String(d.apiKey).trim(),
        },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: sysText }] },
          contents,
          tools: [{ functionDeclarations: TOOLS }],
          generationConfig: { temperature: 0.3, maxOutputTokens: 500 },
        }),
      });
    } catch (_) {
      return null;
    }

    if (!res || !res.ok) return null;

    let data;
    try {
      data = await res.json();
    } catch (_) {
      return null;
    }

    const parts = data && data.candidates && data.candidates[0] && data.candidates[0].content && Array.isArray(data.candidates[0].content.parts)
      ? data.candidates[0].content.parts
      : null;
    if (!parts || !parts.length) return null;

    const calls = parts.filter((p) => p && p.functionCall && p.functionCall.name).map((p) => p.functionCall);
    if (calls.length) {
      if (round >= 3) return null;
      contents.push({ role: "model", parts });
      const responseParts = [];
      for (const fc of calls) {
        usedTools.push(fc.name);
        const result = await runTool(fc.name, fc.args || {}, d);
        responseParts.push({
          functionResponse: {
            name: fc.name,
            response: { result },
          },
        });
      }
      contents.push({ role: "user", parts: responseParts });
      continue;
    }

    const reply = parts
      .filter((p) => p && typeof p.text === "string")
      .map((p) => p.text)
      .join("\n")
      .trim();
    if (!reply) return null;

    return {
      reply,
      usedTools,
      lang,
      provider: "gemini",
      model,
    };
  }

  return null;
}

const ALLOWED_PHOTO_MIMES = new Set(["image/jpeg", "image/png", "image/webp"]);

/**
 * Photo-to-quote estimate powered by Gemini multimodal vision + authoritative PackZenPricing.
 * Gemini ONLY extracts inventory counts; all pricing math happens deterministically server-side.
 * Fail-closed when Gemini is disabled or unconfigured.
 */
async function estimateFromPhotos(images, context, deps) {
  const d = deps || {};
  if (!isAiEnabled(d)) {
    return { ok: false, enabled: false, reason: "gemini_disabled", fallback: "manual_inventory" };
  }

  const rawList = Array.isArray(images) ? images.slice(0, 4) : [];
  if (!rawList.length) {
    return { ok: false, enabled: true, reason: "no_images", error: "At least one room photo is required." };
  }

  const inlineParts = [];
  for (const img of rawList) {
    const mimeType = String((img && img.mimeType) || "").toLowerCase();
    const base64Data = String((img && img.data) || "").replace(/^data:[^;]+;base64,/, "").trim();
    if (!ALLOWED_PHOTO_MIMES.has(mimeType) || !base64Data || base64Data.length > 2.8 * 1024 * 1024) {
      return { ok: false, enabled: true, reason: "invalid_image", error: "Only JPEG/PNG/WebP photos under 2 MB are supported." };
    }
    inlineParts.push({ inlineData: { mimeType, data: base64Data } });
  }

  const fetchImpl = d.fetch || (typeof fetch === "function" ? fetch : null);
  if (!fetchImpl) return { ok: false, enabled: true, reason: "no_fetch" };

  const model = String(d.model || DEFAULT_MODEL).trim() || DEFAULT_MODEL;
  const url = `${API_BASE_URL}/${encodeURIComponent(model)}:generateContent`;

  const extractionPrompt = [
    "Inspect these home shifting room photos and return ONLY valid JSON matching:",
    '{"recommendedVehicle":"tata_ace|pickup_8ft|truck_14ft|truck_17ft|truck_22ft","cartonQty":0,"furniture":{"sofaCheck":0,"bedCheck":0,"mattressCheck":0,"wardrobeCheck":0,"fridgeCheck":0,"wmCheck":0,"tvCheck":0,"diningCheck":0,"studyTableCheck":0}}',
    "Do NOT output prices, rupees, discounts, or markdown fences.",
  ].join("\n");

  let res;
  try {
    res = await fetchImpl(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-goog-api-key": String(d.apiKey).trim(),
      },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: extractionPrompt }, ...inlineParts] }],
        generationConfig: { temperature: 0.1, maxOutputTokens: 350, responseMimeType: "application/json" },
      }),
    });
  } catch (_) {
    return { ok: false, enabled: true, reason: "gemini_unreachable" };
  }

  if (!res || !res.ok) return { ok: false, enabled: true, reason: "gemini_error" };

  let extracted;
  try {
    const body = await res.json();
    const rawText = body && body.candidates && body.candidates[0] && body.candidates[0].content && body.candidates[0].content.parts && body.candidates[0].content.parts[0] && body.candidates[0].content.parts[0].text;
    extracted = JSON.parse(String(rawText || "{}").trim());
  } catch (_) {
    return { ok: false, enabled: true, reason: "invalid_ai_json" };
  }

  const ctx = context && typeof context === "object" ? context : {};
  const validVehicles = new Set(["tata_ace", "pickup_8ft", "truck_14ft", "truck_17ft", "truck_22ft"]);
  const vehicleId = validVehicles.has(extracted.recommendedVehicle) ? extracted.recommendedVehicle : (ctx.vehicleId || "truck_14ft");
  const cartonQty = Math.max(0, Math.min(80, Math.floor(Number(extracted.cartonQty) || 10)));
  const rawFurn = extracted.furniture && typeof extracted.furniture === "object" ? extracted.furniture : {};
  const furniture = {};
  for (const k of ["sofaCheck", "bedCheck", "mattressCheck", "wardrobeCheck", "fridgeCheck", "wmCheck", "tvCheck", "diningCheck", "studyTableCheck"]) {
    const n = Math.max(0, Math.min(10, Math.floor(Number(rawFurn[k]) || 0)));
    if (n > 0) furniture[k] = n;
  }

  const quoteInput = {
    pickup: String(ctx.pickup || "Bengaluru").slice(0, 300),
    drop: String(ctx.drop || "Bengaluru").slice(0, 300),
    km: Math.max(1, Math.min(500, Number(ctx.km) || 10)),
    vehicleId,
    furniture,
    cartonQty,
    pickupFloor: Math.max(0, Math.min(30, Math.floor(Number(ctx.pickupFloor) || 0))),
    dropFloor: Math.max(0, Math.min(30, Math.floor(Number(ctx.dropFloor) || 0))),
    liftAvailable: Boolean(ctx.liftAvailable),
    packingService: Boolean(ctx.packingService),
    acCount: 0,
    needCarpenter: false,
    needElectrician: false,
  };

  const validated = PackZenPricing.validateInput(quoteInput);
  if (!validated.valid) {
    return { ok: false, enabled: true, reason: "validation_failed", errors: validated.errors };
  }
  const quote = PackZenPricing.calculateQuote(validated.data);
  return {
    ok: Boolean(quote && quote.valid),
    enabled: true,
    provider: "gemini",
    model,
    extracted: { vehicleId, cartonQty, furniture },
    quote,
  };
}

module.exports = {
  API_BASE_URL,
  DEFAULT_MODEL,
  TOOLS,
  isAiEnabled,
  detectLang,
  shouldRefuseInput,
  cleanHistory,
  systemPrompt,
  runTool,
  converse,
  estimateFromPhotos,
};
