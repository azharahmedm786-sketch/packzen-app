/* PackZen Digital — analytics, attribution and the enquiry form (→ existing lead engine). */
(function () {
  "use strict";
  // Google Analytics (same property as the main site)
  window.dataLayer = window.dataLayer || [];
  window.gtag = window.gtag || function () { window.dataLayer.push(arguments); };
  window.gtag("js", new Date()); window.gtag("config", "G-9JXKP58GP3");
  var g = document.createElement("script"); g.async = true; g.src = "https://www.googletagmanager.com/gtag/js?id=G-9JXKP58GP3"; document.head.appendChild(g);
  function track(n, p) { try { window.gtag("event", n, p || {}); } catch (e) {} }

  // Attribution (first touch, same keys as the main site)
  var KEYS = ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "gclid"];
  var attr = {};
  try {
    attr = JSON.parse(localStorage.getItem("pz_attr") || "{}") || {};
    var q = new URLSearchParams(location.search), fresh = {};
    KEYS.forEach(function (k) { var v = q.get(k); if (v) fresh[k] = v.slice(0, 120); });
    if (Object.keys(fresh).length && !attr.utm_source && !attr.gclid) { attr = Object.assign(fresh, { landing: location.pathname, referrer: document.referrer.slice(0, 200) }); localStorage.setItem("pz_attr", JSON.stringify(attr)); }
    else if (!attr.landing) { attr.landing = location.pathname; attr.referrer = document.referrer.slice(0, 200); }
  } catch (e) {}

  // Package buttons pre-select the package in the form
  document.addEventListener("click", function (e) {
    var b = e.target.closest && e.target.closest("[data-pkg]"); if (!b) return;
    var sel = document.querySelector("#dzForm [name=package]"); if (sel) sel.value = b.getAttribute("data-pkg");
    var svc = document.querySelector("#dzForm [name=service]"); if (svc && b.getAttribute("data-svc")) svc.value = b.getAttribute("data-svc");
    track("select_item", { item_list_name: "digital_packages", items: [{ item_id: b.getAttribute("data-pkg") }] });
  });
  document.addEventListener("click", function (e) { var a = e.target.closest && e.target.closest("a[href*='wa.me/'],a[href^='tel:']"); if (a) track("contact", { method: /wa\.me/.test(a.href) ? "whatsapp" : "phone", division: "digital" }); }, true);

  var f = document.getElementById("dzForm"); if (!f) return;
  var err = f.querySelector(".dz-err"), sending = false;
  var draftBtn = document.getElementById("dzSaveDraftBtn");
  function collectFields() {
    var v = function (n) { return ((f.elements[n] && f.elements[n].value) || "").trim(); };
    var notes = [
      v("package") && "package: " + v("package"),
      v("btype") && "type: " + v("btype"),
      v("timeline") && "timeline: " + v("timeline"),
      v("existingSite") && "existing site: " + v("existingSite"),
      v("details")
    ].filter(Boolean).join(" | ");
    return {
      v: v,
      notes: notes,
      requirements: {
        package: v("package"),
        service: v("service") || "website",
        businessType: v("btype"),
        budget: v("budget"),
        timeline: v("timeline"),
        existingSite: v("existingSite"),
        contactPreference: v("contactPref"),
        details: v("details")
      }
    };
  }
  async function authHeaders() {
    var headers = { "Content-Type": "application/json" };
    try {
      var user = window._firebase && window._firebase.auth && window._firebase.auth.currentUser;
      if (user) headers.Authorization = "Bearer " + await user.getIdToken();
      if (window.PackZenEnv && typeof window.PackZenEnv.attachAppCheckHeader === "function") {
        await window.PackZenEnv.attachAppCheckHeader(headers);
      }
    } catch (_) {}
    return headers;
  }
  if (draftBtn) {
    draftBtn.addEventListener("click", async function () {
      err.textContent = "";
      if (!window.PackZenCustomerAuth) {
        err.textContent = "Account service is loading. Please try again.";
        return;
      }
      var data = collectFields(), v = data.v;
      try {
        var profile = await window.PackZenCustomerAuth.requireVerifiedCustomer({
          title: "Verify mobile to save draft",
          reason: "Save your PackZen Digital enquiry and resume anytime from My Enquiries."
        });
        if (!profile) return;
        var draftId = localStorage.getItem("pz_dz_draft_id") || "";
        var saved = await window.PackZenCustomerAuth.saveIncompleteEnquiry({
          draftId: draftId || undefined,
          division: "digital",
          service: v("service") || "website",
          area: v("area"),
          originalPageUrl: location.pathname,
          message: data.notes.slice(0, 480),
          requirements: data.requirements
        });
        if (saved && saved.leadId) localStorage.setItem("pz_dz_draft_id", saved.leadId);
        err.style.color = "#6EE7B7";
        err.textContent = "✓ Draft saved to My Enquiries & Quotes.";
      } catch (ex) {
        err.style.color = "#FCA5A5";
        err.textContent = (ex && ex.message) || "Could not save draft right now.";
      }
    });
  }
  f.addEventListener("submit", async function (e) {
    e.preventDefault(); if (sending) return; err.textContent = ""; err.style.color = "#FCA5A5";
    var data = collectFields(), v = data.v;
    var phone = v("phone").replace(/\D/g, "").replace(/^91(?=\d{10}$)/, "");
    if (v("name").length < 2) return (err.textContent = "Please enter your name.");
    if (!/^[6-9]\d{9}$/.test(phone)) return (err.textContent = "Please enter a valid 10-digit mobile number.");
    if (v("email") && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v("email"))) return (err.textContent = "Please check your email address.");
    if (!f.elements.consent.checked) return (err.textContent = "Please agree to be contacted about your enquiry.");
    var btn = f.querySelector("button[type=submit]"); sending = true; btn.disabled = true; btn.textContent = "Verifying…";
    try {
      var verifiedPhone = phone;
      if (window.PackZenCustomerAuth && typeof window.PackZenCustomerAuth.requireVerifiedCustomer === "function") {
        var profile = await window.PackZenCustomerAuth.requireVerifiedCustomer({
          title: "Verify mobile for your website quote",
          reason: "One-time SMS OTP verifies your contact number so your enquiry appears in My Enquiries & Quotes."
        });
        if (!profile) { sending = false; btn.disabled = false; btn.textContent = "Get my website quote"; return; }
        if (profile.phone10) verifiedPhone = profile.phone10;
        if (f.elements.phone && profile.phone10) f.elements.phone.value = profile.phone10;
      }
      btn.textContent = "Sending…";
      var _submitUrl = (window.PackZenEnv && typeof window.PackZenEnv.getFunctionUrl === "function" && window.PackZenEnv.getFunctionUrl("submitLead")) ||
        (window.ENV && typeof window.ENV.getFunctionUrl === "function" && window.ENV.getFunctionUrl("submitLead")) || null;
      if (!_submitUrl) throw new Error("Enquiry service is unavailable in this environment. Please WhatsApp or call 9945095453.");
      var draftId = localStorage.getItem("pz_dz_draft_id") || "";
      var headers = await authHeaders();
      var r = await fetch(_submitUrl, {
        method: "POST",
        headers: headers,
        body: JSON.stringify({
          data: {
            division: "digital",
            source: "digital-form",
            name: v("name"),
            phone: verifiedPhone,
            email: v("email"),
            business: v("business"),
            service: v("service") || "website",
            budget: v("budget"),
            contactPref: v("contactPref"),
            area: v("area"),
            notes: data.notes.slice(0, 480),
            requirements: data.requirements,
            draftLeadId: draftId || undefined,
            originalPageUrl: location.pathname,
            website: v("website"),
            page: location.pathname,
            attribution: attr
          }
        })
      });
      var j = await r.json().catch(function () { return {}; });
      if (j && j.error) throw new Error(j.error.message || "Could not send.");
      if (!r.ok) throw new Error(j.error || "Could not send enquiry.");
      localStorage.removeItem("pz_dz_draft_id");
      track("generate_lead", { method: "digital_form", service: v("service") || "website", division: "digital" });
      f.hidden = true; var d = document.getElementById("dzDone"); d.hidden = false; d.focus();
    } catch (x) {
      sending = false; btn.disabled = false; btn.textContent = "Get my website quote";
      err.textContent = (x && x.message) || "Could not send — please WhatsApp or call 9945095453.";
    }
  });
})();
