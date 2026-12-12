/* ==========================================================================
   PackZen AI Chat Widget — Engine
   File: pz-chatbot.js
   Pure vanilla JavaScript. No external dependencies.

   WHAT THIS FILE DOES
   - Injects a floating chat button + chat window into the page
   - Matches visitor questions against a PackZen knowledge base
     (pricing, vehicles, booking steps, service areas, support)
   - Offers quick-reply buttons and a "Book Now" call-to-action that
     scrolls to your existing booking form
   - Optionally captures a name + phone number as a lead and saves it
     to Firestore when a visitor asks for a human, then hands them to 
     WhatsApp with the conversation context pre-filled
   ========================================================================== */

(function () {
  "use strict";

  /* ======================================================================
     1. CONFIG — edit these values to match your business
     ====================================================================== */
  var CONFIG = {
    // Element on the current page to scroll to when the bot suggests booking.
    // Your existing booking form's id — change this if your form id differs.
   bookingFormSelector: "#quote",


    // Where to send visitors to book if they are NOT already on the page
    // that contains the booking form (e.g. they are on a blog page).
    bookingPageUrl: "/index.html#quote",

    // WhatsApp business number in international format, no "+" or spaces.
    whatsappNumber: "919945095453",

    // Support contact details shown in the "Talk to Support" reply.
    supportPhone: "+91 99450 95453",
    supportEmail: "support@packzenblr.in",
    supportHours: "Mon–Sun, 8:00 AM – 9:00 PM",

    // Set to true once you have added the Firestore rules in this guide
    // and want chat leads (name + phone) saved to your database.
   enableFirestoreLeadCapture: false,
    firestoreCollection: "chatbot_leads",

    // Delay before the teaser bubble auto-appears next to the button (ms).
    teaserDelayMs: 9000,

    // How many past messages to keep in localStorage so a return visit
    // continues the same conversation.
    historyLimit: 40,
  };

  /* ======================================================================
     2. KNOWLEDGE BASE — edit copy, prices and vehicles to match your rates
     ====================================================================== */
  var KB = {
    greeting:
      "Hi there! 👋 I'm the PackZen Assistant.\nAsk me about house shifting, office moves, single-item moves, AC service and washing machine & fridge repair — prices, booking, or your existing booking. I can reply in English, हिंदी or ಕನ್ನಡ.",

    menu: [
      { label: "🧭 Book in chat", flow: "book" },
      { label: "🔁 Reschedule / cancel", flow: "manage" },
      { label: "📸 Price from photos", flow: "photo" },
      { label: "🖼️ Work Gallery", intent: "gallery_photos" },
      { label: "💰 Pricing & Rates", intent: "pricing" },
      { label: "🏠 Shifting price", ask: "How much does house shifting cost?" },
      { label: "❄️ AC & home services", ask: "What home services do you offer and what are the prices?" },
      { label: "🔎 My booking", ask: "What is my booking status?" },
      { label: "📋 How Booking Works", intent: "booking_steps" },
      { label: "📍 Service Areas", intent: "service_area" },
      { label: "💬 Talk to Support", intent: "human" },
      { label: "📅 Book Now", intent: "book_now" },
    ],

    intents: {
      gallery_photos: {
        keywords: [
          "gallery", "photos", "photo", "pictures", "images", "truck photos",
          "real photos", "fleet photos", "completed work", "past moves",
          "previous moves", "proof of work", "work gallery",
        ],
        reply:
          "🖼️ PackZen Work Gallery\n\n" +
          "Explore genuine photos of our closed-container moving trucks, residential packing setups, and commercial office moves across Bangalore neighbourhoods.\n\n" +
          "Every relocation is handled by trained, polite crews with GPS tracking and damage protection up to ₹10,000.",
        cta: { type: "link", label: "Explore Live Showcase →", href: "/digital/#work" },
        followUp: ["pricing", "booking_steps", "human"],
      },

      multi_service: {
        keywords: [
          "both", "together", "combined", "shift and ac", "shifting and ac",
          "move and ac", "moving and ac", "appliance with move", "package with move",
          "multi service", "multiple services", "bundle", "bundled",
        ],
        reply:
          "📦 Shifting + Home Services Together\n\n" +
          "Yes! You can bundle moving with home services:\n" +
          "• In the shifting booking form, simply check add-ons for AC uninstallation / installation or appliance disconnects.\n" +
          "• Alternatively, you can book AC servicing, washing machine repair, or fridge repair as standalone services with fixed server prices.\n\n" +
          "All bookings come with clear, server-calculated prices and no hidden charges.",
        cta: { type: "book", label: "Start Moving Quote" },
        followUp: ["pricing", "gallery_photos", "human"],
      },

      pricing: {
        keywords: [
          "price", "pricing", "cost", "rate", "rates", "charge", "charges",
          "fee", "fees", "how much", "estimate", "quote", "expensive",
          "cheap", "budget", "amount",
        ],
       reply:
  "🏠 PackZen Pricing Guide\n\n" +
  "• 1 RK — ₹2,150 onwards\n" +
  "• 1 BHK — ₹4,200 onwards\n" +
  "• 2 BHK — ₹6,500+ truck base\n" +
  "• 3 BHK — ₹9,100 onwards\n" +
  "• 4 BHK — ₹11,000 onwards\n" +
  "• Villa — ₹14,000 onwards\n\n" +
  "Final cost depends on:\n" +
  "✅ Distance\n" +
  "✅ Furniture quantity\n" +
  "✅ Floor charges\n" +
  "✅ Lift availability\n" +
  "✅ Local or Intercity move\n\n" +
  "🏢 Floor Charges:\n" +
"• With Lift: Lower handling charges apply\n" +
"• Without Lift: Additional floor charges apply\n\n" +
  "🚚 Intercity pricing is calculated based on distance, house size and vehicle requirements.\n\n" +
  "Use our Instant Quote form to get an exact price instantly.",
         cta: { type: "book", label: "Get My Instant Quote" },
        followUp: ["vehicles", "booking_steps", "human"],
      },

      vehicles: {
        keywords: [
          "vehicle", "vehicles", "truck", "tempo", "van", "container",
          "ace", "lorry", "capacity", "fleet", "size of truck",
        ],
        reply:
          "We match the vehicle to your home size so you never overpay:\n\n" +
          "🚐 Mini Truck (Tata Ace, open) — best for 1 RK / 1 BHK, ~750 kg load\n" +
          "🚛 Tempo 14ft (covered) — best for 2 BHK, ~1.5 ton load\n" +
          "🚚 Tempo 17ft (covered) — best for 3 BHK, ~2.5 ton load\n" +
          "🛻 Container Truck 19–22ft — best for 4+ BHK / villas, ~4–7 ton load\n\n" +
          "All covered vehicles protect your belongings from weather during transit. The quote form auto-suggests the right vehicle once you enter your BHK.",
        cta: { type: "book", label: "Get Vehicle Recommendation" },
        followUp: ["pricing", "booking_steps"],
      },

      booking_steps: {
        keywords: [
          "book", "booking", "how to book", "process", "steps", "how does it work",
          "how it works", "reserve", "schedule", "procedure",
        ],
        reply:
          "Booking with PackZen takes about 2 minutes:\n\n" +
          "1️⃣ Fill the quote form — pickup, drop, BHK & moving date\n" +
          "2️⃣ See your instant price breakdown — vehicle, charges, total\n" +
          "3️⃣ Confirm & pay a small advance securely via Razorpay (UPI / Card / Netbanking), or book directly over WhatsApp\n" +
          "4️⃣ Get your booking ID and a driver/team assigned to your move\n" +
          "5️⃣ On moving day, our team arrives on time to pack, load, transport and unload\n" +
          "6️⃣ Track everything from your customer dashboard or message us anytime\n\n" +
          "Ready to start?",
        cta: { type: "book", label: "Start Booking" },
        followUp: ["pricing", "service_area"],
      },

      service_area: {
        keywords: [
          "area", "areas", "location", "locations", "city", "cities",
          "where", "cover", "service area", "do you operate", "available in",
        ],
        reply:
          "We're based in Bangalore and cover the whole city, including:\n" +
          "Whitefield, Koramangala, HSR Layout, Indiranagar, Electronic City, Marathahalli, JP Nagar, Hebbal, Yelahanka, and surrounding localities.\n\n" +
          "We also handle intercity moves from Bangalore to Chennai, Hyderabad, Mysore, Coimbatore, Pune, Mumbai, Kochi and other major cities.\n\n" +
          "Not sure if we cover your locality? Tell me the area name and I'll point you in the right direction, or our support team can confirm directly.",
        cta: { type: "book", label: "Check Availability & Get Quote" },
        followUp: ["pricing", "human"],
      },

      human: {
        keywords: [
          "human", "agent", "support", "help", "talk to someone", "representative",
          "call", "contact", "complaint", "issue", "problem", "speak to",
          "customer care", "customer service",
        ],
        reply:
          "Of course — I can connect you with our support team.\n\n" +
          "📞 " + CONFIG.supportPhone + "\n" +
          "✉️ " + CONFIG.supportEmail + "\n" +
          "🕒 " + CONFIG.supportHours + "\n\n" +
          "Or share your name and phone number below and we'll reach out to you directly on WhatsApp.",
        showLeadForm: true,
        followUp: [],
      },

      book_now: {
        keywords: ["book now", "i want to book", "start booking", "lets book"],
        reply:
          "Great choice! Taking you to our quote form now — fill in your pickup, drop and moving date to get an instant price.",
        cta: { type: "book", label: "Open Booking Form" },
        followUp: [],
      },

      thanks: {
        keywords: ["thank", "thanks", "thank you", "thx", "appreciate"],
        reply: "You're very welcome! 😊 Anything else I can help with — pricing, vehicles, or booking?",
        followUp: ["pricing", "vehicles", "booking_steps"],
      },

      greeting_intent: {
        keywords: ["hi", "hello", "hey", "good morning", "good evening", "good afternoon"],
        reply: "Hello! 👋 How can I help with your move today?",
        followUp: [],
      },

      pwa_app: {
        keywords: ["app", "download app", "install", "driver app"],
        reply:
          "PackZen works as an installable app right from your browser — no app store needed. On your phone, open our website and tap \"Add to Home Screen\" from your browser menu.",
        followUp: ["booking_steps"],
      },

      payment: {
        keywords: ["payment", "pay", "razorpay", "upi", "card", "refund", "advance"],
        reply:
          "Payments are handled securely through Razorpay — UPI, debit/credit card, or netbanking are all supported. A small advance confirms your booking, and the balance is settled after your move is complete.",
        followUp: ["booking_steps", "human"],
      },
    },

    fallback:
      "I didn't quite catch that. I can help with pricing, vehicle options, the booking process, service areas, or connecting you to our support team — what would you like to know?",
  };

  /* ======================================================================
     3. STATE
     ====================================================================== */
  var state = {
    open: false,
    history: [],
    leadCaptured: false,
  };

  var STORAGE_KEY = "pzChatHistory_v1";

  function loadHistory() {
    try {
      var raw = window.localStorage.getItem(STORAGE_KEY);
      return raw ? JSON.parse(raw) : [];
    } catch (e) {
      return [];
    }
  }

  function saveHistory() {
    try {
      var trimmed = state.history.slice(-CONFIG.historyLimit);
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(trimmed));
    } catch (e) {
      /* localStorage unavailable (private browsing etc.) — fail silently */
    }
  }

  /* ======================================================================
     4. DOM BUILDING
     ====================================================================== */
  var els = {};

  function buildWidget() {
    var root = document.createElement("div");
    root.id = "pz-chat-root";
    root.innerHTML =
      '<div class="pz-chat-teaser" id="pzTeaser" role="button" tabindex="0">' +
      "Need help with your move? Chat with us!" +
      '<button class="pz-teaser-dismiss" id="pzTeaserDismiss" aria-label="Dismiss">✕</button>' +
      "</div>" +
      '<div class="pz-chat-window" id="pzChatWindow" role="dialog" aria-modal="false" aria-label="PackZen chat assistant">' +
      '  <div class="pz-chat-header">' +
      '    <div class="pz-chat-avatar">' + iconBox() + "</div>" +
      '    <div class="pz-chat-header-text">' +
      '      <div class="pz-brand">PackZen Assistant</div>' +
      '      <div class="pz-chat-status"><span class="pz-dot"></span>Online now · English · हिंदी · ಕನ್ನಡ</div>' +
      "    </div>" +
      '    <button class="pz-chat-header-close" id="pzCloseBtn" aria-label="Close chat">' + iconClose() + "</button>" +
      "  </div>" +
      '  <div class="pz-chat-messages" id="pzMessages" aria-live="polite"></div>' +
      '  <div class="pz-lang-row" role="group" aria-label="Reply language">' +
      '    <button type="button" data-lang="en" aria-pressed="false">English</button><button type="button" data-lang="hi" aria-pressed="false">हिंदी</button><button type="button" data-lang="kn" aria-pressed="false">ಕನ್ನಡ</button>' +
      '  </div>' +
      '  <div class="pz-quick-replies" id="pzQuickReplies"></div>' +
      '  <div class="pz-chat-input-row">' +
      '    <textarea class="pz-chat-input" id="pzInput" rows="1" placeholder="Type your question..." aria-label="Type your message"></textarea>' +
      '    <button class="pz-chat-send" id="pzSendBtn" aria-label="Send message">' + iconSend() + "</button>" +
      "  </div>" +
      '  <div class="pz-chat-footer">Pack Smart. Move Calm. · PackZen Assistant</div>' +
      "</div>" +
      '<button class="pz-chat-toggle" id="pzToggleBtn" aria-label="Open chat" aria-expanded="false">' +
      '  <span class="pz-icon-chat">' + iconChat() + "</span>" +
      '  <span class="pz-icon-close">' + iconClose() + "</span>" +
      '  <span class="pz-chat-badge" id="pzBadge">1</span>' +
      "</button>";

    document.body.appendChild(root);

    els.root = root;
    els.toggleBtn = document.getElementById("pzToggleBtn");
    els.closeBtn = document.getElementById("pzCloseBtn");
    els.window = document.getElementById("pzChatWindow");
    els.messages = document.getElementById("pzMessages");
    els.quickReplies = document.getElementById("pzQuickReplies");
    var GREET = { en: "Sure — I'll reply in English. What do you need help with?", hi: "ज़रूर — मैं हिंदी में जवाब दूँगा। बताइए, किस चीज़ में मदद चाहिए?", kn: "ಖಂಡಿತ — ನಾನು ಕನ್ನಡದಲ್ಲಿ ಉತ್ತರಿಸುತ್ತೇನೆ. ಏನು ಸಹಾಯ ಬೇಕು?" };
    Array.prototype.forEach.call(document.querySelectorAll(".pz-lang-row button"), function (b) {
      b.addEventListener("click", function () {
        state.lang = b.getAttribute("data-lang");
        Array.prototype.forEach.call(document.querySelectorAll(".pz-lang-row button"), function (x) { x.setAttribute("aria-pressed", x === b ? "true" : "false"); });
        appendMessage("bot", GREET[state.lang]); pushHistory("assistant", GREET[state.lang]);
      });
    });
    els.input = document.getElementById("pzInput");
    els.sendBtn = document.getElementById("pzSendBtn");
    els.badge = document.getElementById("pzBadge");
    els.teaser = document.getElementById("pzTeaser");
    els.teaserDismiss = document.getElementById("pzTeaserDismiss");
  }

  function iconChat() {
    return '<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" stroke="#C9A227" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  }

  function iconClose() {
    return '<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M18 6 6 18M6 6l12 12" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
  }

  function iconSend() {
    return '<svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg"><path d="M3 11.5 20.5 3 14 20.5l-3.2-7.3L3 11.5z"/></svg>';
  }

  function iconBox() {
    return '<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M3 7.5 12 3l9 4.5M3 7.5 12 12m-9-4.5V17l9 4.5M21 7.5 12 12m9-4.5V17l-9 4.5M12 12v9" stroke="#0B0B0C" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  }

  /* ======================================================================
     5. RENDERING MESSAGES
     ====================================================================== */
  function formatTime() {
    var d = new Date();
    var h = d.getHours();
    var m = d.getMinutes();
    var ampm = h >= 12 ? "PM" : "AM";
    h = h % 12 || 12;
    if (m < 10) m = "0" + m;
    return h + ":" + m + " " + ampm;
  }

  function appendMessage(from, text, opts) {
    opts = opts || {};
    var row = document.createElement("div");
    row.className = "pz-msg-row " + (from === "user" ? "pz-from-user" : "pz-from-bot");

    var bubble = document.createElement("div");
    bubble.className = "pz-msg-bubble";
    bubble.textContent = text; // textContent only — avoids XSS, whitespace preserved via CSS

    var time = document.createElement("div");
    time.className = "pz-msg-time";
    time.textContent = formatTime();

    row.appendChild(bubble);
    row.appendChild(time);

    if (opts.cta) {
      var ctaBtn = document.createElement("button");
      ctaBtn.className = "pz-cta-btn";
      ctaBtn.textContent = opts.cta.label;
      ctaBtn.addEventListener("click", function () {
        handleCta(opts.cta);
      });
      row.appendChild(ctaBtn);
    }

    if (opts.whatsappLink) {
      var waBtn = document.createElement("button");
      waBtn.className = "pz-cta-btn pz-cta-secondary";
      waBtn.textContent = "Continue on WhatsApp";
      waBtn.addEventListener("click", function () {
        window.open(opts.whatsappLink, "_blank", "noopener");
      });
      row.appendChild(waBtn);
    }

    els.messages.appendChild(row);
    scrollToBottom();

    if (!opts.skipHistory) {
      state.history.push({ from: from, text: text, ts: Date.now() });
      saveHistory();
    }
  }

  function showTyping() {
    var typing = document.createElement("div");
    typing.className = "pz-msg-row pz-from-bot";
    typing.id = "pzTypingRow";
    typing.innerHTML = '<div class="pz-typing"><span></span><span></span><span></span></div>';
    els.messages.appendChild(typing);
    scrollToBottom();
  }

  function hideTyping() {
    var t = document.getElementById("pzTypingRow");
    if (t) t.remove();
  }

  function scrollToBottom() {
    els.messages.scrollTop = els.messages.scrollHeight;
  }

  function renderQuickReplies(intentKeys) {
    els.quickReplies.innerHTML = "";
    var items =
      intentKeys && intentKeys.length
        ? intentKeys.map(function (key) {
            var match = KB.menu.find(function (m) {
              return m.intent === key;
            });
            return match || { label: humanize(key), intent: key };
          })
        : KB.menu;

    items.forEach(function (item) {
      var chip = document.createElement("button");
      chip.className = "pz-chip";
      chip.textContent = item.label;
      chip.addEventListener("click", function () {
        if (item.flow) startFlow(item.flow, item.label);
        else if (item.ask) handleUserInput(item.ask); else handleUserInput(item.label, item.intent);
      });
      els.quickReplies.appendChild(chip);
    });
  }

  function humanize(key) {
    return key.replace(/_/g, " ").replace(/\b\w/g, function (c) {
      return c.toUpperCase();
    });
  }

  /* ======================================================================
     6. INTENT MATCHING (lightweight keyword/NLU scoring — no external API)
     ====================================================================== */
  function matchIntent(rawText) {
    var text = (rawText || "").toLowerCase().trim();
    if (!text) return null;

    var bestKey = null;
    var bestScore = 0;

    Object.keys(KB.intents).forEach(function (key) {
      var intent = KB.intents[key];
      var score = 0;
      intent.keywords.forEach(function (kw) {
        if (text.indexOf(kw) !== -1) {
          // Longer, more specific keyword matches score higher.
          score += kw.split(" ").length >= 2 ? 3 : 1;
        }
      });
      if (score > bestScore) {
        bestScore = score;
        bestKey = key;
      }
    });

    return bestScore > 0 ? bestKey : null;
  }

  /* Call a Cloud Function: Firebase SDK when the page has it (signed-in customers
     get booking status), otherwise the public HTTPS endpoint (guests, any page). */
  function _resolveChatbotFnBase() {
    if (window.PackZenEnv && typeof window.PackZenEnv.getFunctionsBaseUrl === "function") {
      var b = window.PackZenEnv.getFunctionsBaseUrl();
      return b ? (b.endsWith("/") ? b : b + "/") : "";
    }
    if (window.ENV && window.ENV.FUNCTIONS_BASE_URL) {
      var eb = window.ENV.FUNCTIONS_BASE_URL;
      return eb.endsWith("/") ? eb : eb + "/";
    }
    return "";
  }
  var FN_BASE = _resolveChatbotFnBase();
  function callFn(name, payload) {
    var fb = window._firebase && window._firebase.functions;
    if (fb) return fb.httpsCallable(name)(payload).then(function (r) { return r && r.data || {}; });
    var base = FN_BASE || _resolveChatbotFnBase();
    if (!base) return Promise.reject(new Error("Chat service unavailable in this environment"));
    return fetch(base + name, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ data: payload }) })
      .then(function (r) { return r.json(); }).then(function (j) { if (j && j.error) throw new Error(j.error.message || "error"); return (j && j.result) || {}; });
  }
  function pushHistory(role, text) { state.history.push({ role: role, text: String(text || "").slice(0, 600) }); if (state.history.length > 12) state.history = state.history.slice(-12); }

  /* ======================================================================
     7. CONVERSATION FLOW
     ====================================================================== */
  function handleUserInput(displayText, forcedIntent) {
    if (!displayText || !displayText.trim()) return;

    appendMessage("user", displayText);
    els.quickReplies.innerHTML = "";
    showTyping();

    // Typed questions go to the server assistant (verified answers, booking
    // status for the signed-in user, human handoff). Quick-reply chips and any
    // server/network failure use the local knowledge base below.
    if (!forcedIntent) {
      var done = false;
      var history = state.history.slice();
      pushHistory("user", displayText);
      var fallback = window.setTimeout(function () { if (done) return; done = true; hideTyping(); respondToIntent(matchIntent(displayText)); }, 15000);
      callFn("assistantAsk", { message: displayText.slice(0, 600), lastService: state.lastService || null, history: history, lang: state.lang || null })
        .then(function (d) {
          if (done) return; done = true; window.clearTimeout(fallback); hideTyping();
          if (d.service) state.lastService = d.service;
          appendMessage("bot", d.reply || KB.fallback);
          pushHistory("assistant", d.reply || "");
          if (d.callback && window.pzTrack) window.pzTrack("generate_lead", { method: "assistant_chat" });
          renderServerActions(d.actions || []);
        })
        .catch(function () { if (done) return; done = true; window.clearTimeout(fallback); hideTyping(); respondToIntent(matchIntent(displayText)); });
      return;
    }

    window.setTimeout(function () {
      hideTyping();
      var intentKey = forcedIntent || matchIntent(displayText);
      respondToIntent(intentKey);
    }, 550 + Math.random() * 350);
  }

  var state = { lastService: null, history: [], lang: null };
  function renderServerActions(actions) {
    els.quickReplies.innerHTML = "";
    if (!actions.length) { renderQuickReplies(); return; }
    actions.slice(0, 3).forEach(function (a) {
      var chip = document.createElement("button");
      chip.type = "button"; chip.className = "pz-chip";
      chip.textContent = String(a.label || "Open").slice(0, 40);
      chip.addEventListener("click", function () {
        if (a.type === "book") goToBookingForm();
        else if (a.type === "escalate") renderLeadForm();
        else if (a.type === "callback" && window.pzOpenCallback) { closeChat(); window.pzOpenCallback(); }
        else if (a.type === "signin") { closeChat(); var b = document.querySelector(".app-login-pill"); if (b) b.click(); }
        else if (a.type === "link" && typeof a.href === "string" && a.href.charAt(0) === "/") window.location.href = a.href;
      });
      els.quickReplies.appendChild(chip);
    });
  }


  /* ======================================================================
     GUIDED FLOWS — book in chat, reschedule/cancel, price from photos.
     Prices always come from the server assistant (same verified numbers as the
     website); the chat collects the answers and hands off to the right page.
     ====================================================================== */
  var FLOW_SERVICES = [
    { id: "move", label: "🏠 Home shifting" }, { id: "mini", label: "📦 Mini move (few items)" },
    { id: "ac", label: "❄️ AC service / repair" },
    { id: "appliance", label: "🧺 Washing machine / fridge" },
    { id: "website", label: "💻 Website (PackZen Digital)" }
  ];
  var FLOW_ASK = { mini: "What is the mini move price?", ac: "AC service and repair prices",
    appliance: "Washing machine and fridge repair prices", website: "How much does a website cost?" };
  var FLOW_LINK = { move: "/index.html?book=move", mini: "/index.html?book=move", ac: "/services.html?category=ac",
    appliance: "/services.html?category=appliance-repair", website: "/digital/#quote" };
  var WA = "https://wa.me/919945095453?text=";
  function chips(list, onPick) {
    els.quickReplies.innerHTML = "";
    list.forEach(function (c) {
      var b = document.createElement("button"); b.type = "button"; b.className = "pz-chip"; b.textContent = c.label;
      b.addEventListener("click", function () { onPick(c); });
      els.quickReplies.appendChild(b);
    });
  }
  function actionChip(label, fn) { var b = document.createElement("button"); b.type = "button"; b.className = "pz-chip"; b.textContent = label; b.addEventListener("click", fn); els.quickReplies.appendChild(b); }
  function askServerQuiet(question, after) {
    showTyping();
    callFn("assistantAsk", { message: question, history: [], lang: state.lang || null })
      .then(function (d) { hideTyping(); appendMessage("bot", d.reply || KB.fallback); pushHistory("assistant", d.reply || ""); after && after(); })
      .catch(function () { hideTyping(); appendMessage("bot", "I couldn't load the price just now — you can see it instantly on the booking page."); after && after(); });
  }
  function startFlow(flow, label) {
    appendMessage("user", label);
    if (window.pzTrack) window.pzTrack("select_content", { content_type: "chat_flow", item_id: flow });
    if (flow === "book") return flowBook();
    if (flow === "manage") return flowManage();
    if (flow === "photo") return flowPhoto();
  }
  function flowBook() {
    appendMessage("bot", "Sure! What would you like to book?");
    chips(FLOW_SERVICES, function (svc) {
      appendMessage("user", svc.label);
      if (svc.id === "move") {
        appendMessage("bot", "What size is your home?");
        return chips([{ label: "1 RK" }, { label: "1 BHK" }, { label: "2 BHK" }, { label: "3 BHK" }, { label: "4 BHK / villa" }], function (sz) {
          appendMessage("user", sz.label);
          appendMessage("bot", "When are you moving?");
          chips([{ label: "This week", v: "this_week" }, { label: "Next 2 weeks", v: "two_weeks" }, { label: "This month", v: "this_month" }, { label: "Not sure yet", v: "later" }], function (w) {
            appendMessage("user", w.label);
            askServerQuiet("How much does a " + sz.label.replace(" / villa", "") + " house shifting cost?", function () {
              appendMessage("bot", "The booking form gives your exact, fixed price in about a minute (it measures the distance and floors). Weekday moves (Tue–Thu, 5th–25th) get 3% off automatically.");
              els.quickReplies.innerHTML = "";
              actionChip("✅ Get exact price & book", function () { window.location.href = FLOW_LINK.move; });
              actionChip("📞 Call me back", function () { closeChat(); if (window.pzOpenCallback) window.pzOpenCallback("move"); });
              actionChip("📸 Quote from photos", function () { window.location.href = "/estimate.html"; });
            });
          });
        });
      }
      askServerQuiet(FLOW_ASK[svc.id], function () {
        els.quickReplies.innerHTML = "";
        if (svc.id === "website") {
          actionChip("📅 Free consultation", function () { window.location.href = FLOW_LINK.website; });
          actionChip("💬 WhatsApp us", function () { window.open(WA + encodeURIComponent("Hi PackZen, I'd like a website for my business. Business type: \nArea: "), "_blank", "noopener"); });
          return;
        }
        actionChip("✅ Book now", function () { window.location.href = FLOW_LINK[svc.id]; });
        actionChip("📞 Call me back", function () { closeChat(); if (window.pzOpenCallback) window.pzOpenCallback(svc.id === "mini" ? "move" : svc.id); });
        actionChip("↩︎ Something else", function () { renderQuickReplies(); });
      });
    });
  }
  function flowManage() {
    appendMessage("bot", "I can help with that. If you're signed in, the quickest way is My Bookings → your booking → Reschedule or Cancel (free up to 12 hours before your slot; on the day, please call). Or I can pass your request to the team:");
    els.quickReplies.innerHTML = "";
    actionChip("📋 Open My Bookings", function () { window.location.href = "/index.html#bookings"; });
    actionChip("🔁 Ask team to reschedule", function () { manageForm("reschedule"); });
    actionChip("✖️ Ask team to cancel", function () { manageForm("cancel"); });
  }
  function manageForm(kind) {
    els.quickReplies.innerHTML = "";
    var wrap = document.createElement("div"); wrap.className = "pz-lead-form";
    wrap.innerHTML = '<input class="pz-mf-ref" placeholder="Booking reference (e.g. PZ1234)" maxlength="30">' +
      (kind === "reschedule" ? '<input class="pz-mf-date" type="date" aria-label="New date">' : "") +
      '<input class="pz-mf-name" placeholder="Your name" maxlength="80"><input class="pz-mf-phone" type="tel" inputmode="numeric" placeholder="Mobile number" maxlength="14">' +
      '<button type="button" class="pz-cta-btn pz-mf-send">Send request</button>';
    els.quickReplies.appendChild(wrap);
    wrap.querySelector(".pz-mf-send").addEventListener("click", function () {
      var ref = wrap.querySelector(".pz-mf-ref").value.trim(), dt = kind === "reschedule" ? wrap.querySelector(".pz-mf-date").value : "";
      var name = wrap.querySelector(".pz-mf-name").value.trim(), phone = wrap.querySelector(".pz-mf-phone").value.replace(/\D/g, "").slice(-10);
      if (!ref || name.length < 2 || !/^[6-9]\d{9}$/.test(phone) || (kind === "reschedule" && !dt)) { appendMessage("bot", "Please fill in the booking reference, " + (kind === "reschedule" ? "new date, " : "") + "your name and a 10-digit mobile number."); return; }
      var msg = (kind === "reschedule" ? "Reschedule request: booking " + ref + " to " + dt : "Cancellation request: booking " + ref) + " (sent from the website assistant).";
      showTyping();
      callFn("assistantSupportRequest", { name: name, phone: phone, message: msg, topic: kind, consent: true })
        .then(function () { hideTyping(); appendMessage("bot", "✅ Got it — our team will confirm your " + (kind === "reschedule" ? "new date" : "cancellation") + " by phone. Refunds for cancellations before the moving day are full, to your original payment method in 5–7 bank days."); renderQuickReplies(); })
        .catch(function (e) { hideTyping(); appendMessage("bot", (e && e.message) || "Couldn't send that — please call 9945095453."); });
    });
  }
  function flowPhoto() {
    appendMessage("bot", "Send photos and our team replies with a fixed price — usually within an hour (8 AM – 9 PM). What are the photos for?");
    chips([{ label: "🏠 Home shifting", id: "move" }, { label: "🧺 Washing machine / fridge", id: "appliance" }, { label: "❄️ AC", id: "ac" }].concat([]), function (c) {
      appendMessage("user", c.label);
      if (c.id === "move") { appendMessage("bot", "Tell us your home size and dates, then send room photos on WhatsApp — you'll get a fixed moving price."); els.quickReplies.innerHTML = ""; actionChip("📸 Start photo quote", function () { window.location.href = "/estimate.html"; }); return; }
      var txt = { appliance: "Hi PackZen, my washing machine / fridge needs repair. Brand & model: \nProblem: \nArea: \nSending photos now.", ac: "Hi PackZen, I need help with my AC. Problem: \nArea: \nSending photos now.", }[c.id];
      appendMessage("bot", "Tap below to open WhatsApp with your request ready — just attach the photos and send.");
      els.quickReplies.innerHTML = "";
      actionChip("📸 Send photos on WhatsApp", function () { if (window.pzTrack) window.pzTrack("contact", { method: "whatsapp", page: "chat_photo_quote" }); window.open(WA + encodeURIComponent(txt), "_blank", "noopener"); });
      actionChip("↩︎ Back", function () { renderQuickReplies(); });
    });
  }

  function respondToIntent(intentKey) {
    var intent = intentKey ? KB.intents[intentKey] : null;

    if (!intent) {
      appendMessage("bot", KB.fallback);
      renderQuickReplies();
      return;
    }

    var opts = {};
    if (intent.cta) opts.cta = intent.cta;

    appendMessage("bot", intent.reply, opts);

    if (intent.showLeadForm) {
      renderLeadForm();
    } else {
      renderQuickReplies(intent.followUp && intent.followUp.length ? intent.followUp : null);
    }
  }

  function handleCta(cta) {
    if (cta.type === "book") {
      goToBookingForm();
    } else if (cta.type === "link" && cta.href) {
      window.location.href = cta.href;
    }
  }

  function goToBookingForm() {
    var formEl = document.querySelector(CONFIG.bookingFormSelector);
    if (formEl) {
      closeChat();
      window.setTimeout(function () {
        formEl.scrollIntoView({ behavior: "smooth", block: "start" });
      }, 200);
    } else {
      window.location.href = CONFIG.bookingPageUrl;
    }
  }

  /* ======================================================================
     8. LEAD CAPTURE FORM (name + phone -> Firestore + WhatsApp handoff)
     ====================================================================== */
  function renderLeadForm() {
    els.quickReplies.innerHTML = "";

    var wrap = document.createElement("div");
    wrap.className = "pz-lead-form";
    wrap.innerHTML =
      '<input type="text" id="pzLeadName" placeholder="Your name" autocomplete="name" />' +
      '<input type="tel" id="pzLeadPhone" placeholder="Your phone number" autocomplete="tel" />' +
      '<label class="pz-lead-consent"><input type="checkbox" id="pzLeadConsent" checked /> PackZen may call or message me about this request</label>' +
      '<div class="pz-lead-error" id="pzLeadError">Please enter a valid name and 10-digit phone number.</div>' +
      '<button class="pz-cta-btn" id="pzLeadSubmit" type="button">Request a Call Back</button>';

    els.messages.appendChild(wrap);
    scrollToBottom();

    document.getElementById("pzLeadSubmit").addEventListener("click", function () {
      submitLead();
    });
  }

  function submitLead() {
    var nameEl = document.getElementById("pzLeadName");
    var phoneEl = document.getElementById("pzLeadPhone");
    var errorEl = document.getElementById("pzLeadError");

    var name = (nameEl.value || "").trim();
    var phone = (phoneEl.value || "").trim().replace(/\s+/g, "");
    var phoneValid = /^[6-9]\d{9}$/.test(phone.replace(/^(\+?91)/, ""));

    if (!name || !phoneValid) {
      errorEl.classList.add("pz-show");
      return;
    }
    errorEl.classList.remove("pz-show");

    var leadDoc = {
      name: name,
      phone: phone,
      lastMessage: getLastUserMessage(),
      page: window.location.href,
      timestamp: Date.now(),
      source: "chatbot",
    };

    var consentEl = document.getElementById("pzLeadConsent");
    var formNode = document.querySelector(".pz-lead-form");
    var submitBtn = document.getElementById("pzLeadSubmit");
    if (consentEl && consentEl.checked) {
      if (submitBtn) { submitBtn.disabled = true; submitBtn.textContent = "Scheduling callback…"; }
      showTyping();
      // Server-side handoff: ONLY promise callback after supportRequests + leads creation succeeds.
      callFn("assistantSupportRequest", {
        name: name,
        phone: phone,
        message: (getLastUserMessage() || "Callback request").slice(0, 600),
        topic: state.lastService || "callback",
        consent: true
      })
        .then(function (res) {
          hideTyping();
          if (formNode) formNode.remove();
          if (res && res.ok && res.message) {
            appendMessage("bot", res.message);
            pushHistory("assistant", res.message);
            var waText = encodeURIComponent("Hi PackZen, I'm " + name + ". I requested a callback via the website assistant.");
            appendMessage("bot", "You can also message our team on WhatsApp anytime.", {
              whatsappLink: "https://wa.me/" + CONFIG.whatsappNumber + "?text=" + waText
            });
          } else {
            appendMessage("bot", "We couldn't confirm your callback task right now — please call us directly on " + CONFIG.supportPhone + ".");
          }
          renderQuickReplies();
        })
        .catch(function (e) {
          hideTyping();
          if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = "Request a Call Back"; }
          appendMessage("bot", (e && e.message) || "We couldn't save your callback request — please WhatsApp or call us on " + CONFIG.supportPhone + ".");
        });
      return;
    }

    saveLeadToFirestore(leadDoc);
    var waText2 = encodeURIComponent(
      "Hi PackZen, I'm " + name + ". I was chatting with your website assistant and would like help with my move."
    );
    var waLink2 = "https://wa.me/" + CONFIG.whatsappNumber + "?text=" + waText2;
    appendMessage("bot", "Thanks, " + name + "! Please tick the consent box if you'd like our team to call you back, or message us directly on WhatsApp.", { whatsappLink: waLink2 });
    if (formNode) formNode.remove();
    renderQuickReplies();
  }

  function getLastUserMessage() {
    for (var i = state.history.length - 1; i >= 0; i--) {
      if (state.history[i].from === "user") return state.history[i].text;
    }
    return "";
  }

  function saveLeadToFirestore(leadDoc) {
    if (!CONFIG.enableFirestoreLeadCapture) return;

    try {
      // Reuses the Firebase app already initialised elsewhere on the site
      // (e.g. firebase-config.js). Does nothing if Firebase isn't loaded,
      // so the chatbot keeps working even without Firestore.
      if (typeof firebase === "undefined" || !firebase.apps || !firebase.apps.length) {
        return;
      }
      var db = firebase.firestore();
      db.collection(CONFIG.firestoreCollection).add(leadDoc).catch(function (err) {
        console.error("PackZen chatbot: failed to save lead", err);
      });
    } catch (e) {
      console.error("PackZen chatbot: Firestore unavailable", e);
    }
  }

  /* ======================================================================
     9. OPEN / CLOSE / TEASER
     ====================================================================== */
  function openChat() {
    state.open = true;
    els.root.classList.add("pz-open");
    els.toggleBtn.setAttribute("aria-expanded", "true");
    els.badge.classList.add("pz-hidden");
    hideTeaser();
    if (state.history.length === 0) {
      appendMessage("bot", KB.greeting);
      renderQuickReplies();
    }
    window.setTimeout(function () {
      els.input.focus();
    }, 250);
  }

  function closeChat() {
    state.open = false;
    els.root.classList.remove("pz-open");
    els.toggleBtn.setAttribute("aria-expanded", "false");
  }

  function toggleChat() {
    if (state.open) closeChat();
    else openChat();
  }

  function showTeaser() {
    if (state.open) return;
    var dismissed = window.localStorage.getItem("pzTeaserDismissed");
    if (dismissed) return;
    els.teaser.classList.add("pz-show");
    els.toggleBtn.classList.add("pz-nudge");
  }

  function hideTeaser() {
    els.teaser.classList.remove("pz-show");
    els.toggleBtn.classList.remove("pz-nudge");
  }

  function dismissTeaserPermanently() {
    hideTeaser();
    try {
      window.localStorage.setItem("pzTeaserDismissed", "1");
    } catch (e) {}
  }

  /* ======================================================================
     10. EVENT WIRING
     ====================================================================== */
  function wireEvents() {
    els.toggleBtn.addEventListener("click", toggleChat);
    els.closeBtn.addEventListener("click", closeChat);

    els.teaser.addEventListener("click", function () {
      openChat();
    });
    els.teaserDismiss.addEventListener("click", function (e) {
      e.stopPropagation();
      dismissTeaserPermanently();
    });

    els.sendBtn.addEventListener("click", submitInput);
    els.input.addEventListener("keydown", function (e) {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        submitInput();
      }
    });
    els.input.addEventListener("input", function () {
      els.input.style.height = "auto";
      els.input.style.height = Math.min(els.input.scrollHeight, 90) + "px";
    });

    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && state.open) closeChat();
    });

    window.setTimeout(showTeaser, CONFIG.teaserDelayMs);
  }

  function submitInput() {
    var text = els.input.value;
    if (!text || !text.trim()) return;
    els.input.value = "";
    els.input.style.height = "auto";
    handleUserInput(text.trim());
  }

  /* ======================================================================
     11. RESTORE PAST SESSION
     ====================================================================== */
  function restoreHistory() {
    var saved = loadHistory();
    if (!saved.length) return;
    state.history = saved;
    saved.forEach(function (m) {
      appendMessage(m.from, m.text, { skipHistory: true });
    });
    renderQuickReplies();
  }

  /* ======================================================================
     12. INIT
     ====================================================================== */
  function syncFallbackPricing(pricing) {
    if (!pricing || !pricing.vehicles) return;
    try {
      var hr = (pricing.labour && Number(pricing.labour.pricePerHelper)) || 400;
      var vStart = function (id, fb) {
        var v = pricing.vehicles[id];
        return v ? Math.round(Number(v.baseFare || 0) + (Number(v.helpersIncluded || 0) * hr)) : fb;
      };
      var fmt = function (n) { return "₹" + Number(n).toLocaleString("en-IN"); };
      var s1 = vStart("tata_ace", 2150), s2 = vStart("truck_14ft", 4200), s3 = vStart("truck_17ft", 6500), s4 = vStart("truck_22ft", 9100);
      if (KB && KB.intents && KB.intents.pricing) {
        var pp = pricing.packingPackages || {};
        var pk5s = (pp.upTo5Single && pp.upTo5Single.price) || 1200;
        var pk5m = (pp.upTo5Multi && pp.upTo5Multi.price) || 1800;
        var pk10s = (pp.upTo10Single && pp.upTo10Single.price) || 2400;
        var pk10m = (pp.upTo10Multi && pp.upTo10Multi.price) || 3600;
        var cpx = (pricing.cartonBox && pricing.cartonBox.pricePerBox) || 60;
        KB.intents.pricing.reply =
          "🏠 PackZen Pricing Guide\n\n" +
          "• 1 RK — " + fmt(s1) + " onwards\n" +
          "• 1 BHK — " + fmt(s2) + " onwards\n" +
          "• 2 BHK — " + fmt(s3) + "+ truck base\n" +
          "• 3 BHK — " + fmt(s4) + " onwards\n\n" +
          "📦 Packing Packages (No 30 kg limit):\n" +
          "• 1–5 items: " + fmt(pk5s) + " Single-Layer / " + fmt(pk5m) + " Multi-Layer\n" +
          "• 6–10 items: " + fmt(pk10s) + " Single-Layer / " + fmt(pk10m) + " Multi-Layer\n" +
          "• Regular carton (1.5 × 2 ft): " + fmt(cpx) + "/box\n\n" +
          "Final cost depends on distance, furniture quantity, floor charges, lift availability and packing service.\n" +
          "Use our Instant Quote form to get an exact server-verified price instantly.";
      }
    } catch (_) {}
  }

  function init() {
    if (document.getElementById("pz-chat-root")) return; // prevent double-injection
    if (window.PackZenPricingSync && typeof window.PackZenPricingSync.getConfig === "function") {
      syncFallbackPricing(window.PackZenPricingSync.getConfig());
    }
    window.addEventListener("packzen:pricing-synced", function (e) {
      if (e && e.detail && e.detail.pricing) syncFallbackPricing(e.detail.pricing);
    });
    buildWidget();
    wireEvents();
    restoreHistory();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
