/**
 * PackZen — Unified Customer Authentication, Phone OTP Verification & Profile Sync
 * ---------------------------------------------------------------------------------
 * Consolidates Mobile OTP (Firebase Phone Auth), Google OAuth, Apple OAuth,
 * Email/Password, Password Reset, Email Verification, Safe Provider Linking,
 * and Verified Incomplete Enquiry Save/Resume across all customer-facing pages.
 */
(function (root) {
  "use strict";

  var RECAPTCHA_CONTAINER_ID = "pz-customer-recaptcha-container";
  var MODAL_ID = "pzCustomerAuthDialog";
  var _recaptchaVerifier = null;
  var _confirmationResult = null;
  var _webOtpAbort = null;
  var _cachedProfile = null;
  var _pendingResolve = null;

  function cleanStr(v, max) {
    return typeof v === "string" ? v.replace(/[\u0000-\u001f]+/g, " ").replace(/[<>]/g, "").trim().slice(0, max) : "";
  }

  function normalizePhone10(raw) {
    var d = String(raw || "").replace(/\D/g, "");
    if (d.length === 12 && d.startsWith("91")) d = d.slice(2);
    if (d.length === 11 && d.startsWith("0")) d = d.slice(1);
    return /^[6-9]\d{9}$/.test(d) ? d : null;
  }

  function toPhoneE164(raw) {
    var p10 = normalizePhone10(raw);
    return p10 ? ("+91" + p10) : null;
  }

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  function stopWebOtp() {
    if (_webOtpAbort) {
      try { _webOtpAbort.abort(); } catch (_) {}
      _webOtpAbort = null;
    }
  }

  function startWebOtp(inputEl, formEl) {
    stopWebOtp();
    if (!inputEl || !("OTPCredential" in window) || !navigator.credentials) return;
    try {
      var ac = new AbortController();
      _webOtpAbort = ac;
      navigator.credentials.get({ otp: { transport: ["sms"] }, signal: ac.signal })
        .then(function (otp) {
          if (!otp || !otp.code) return;
          inputEl.value = String(otp.code).replace(/\D/g, "").slice(0, 6);
          if (formEl && typeof formEl.requestSubmit === "function") formEl.requestSubmit();
        })
        .catch(function () {});
    } catch (_) {}
  }

  function clearRecaptcha() {
    if (_recaptchaVerifier) {
      try { _recaptchaVerifier.clear(); } catch (_) {}
      _recaptchaVerifier = null;
    }
    var el = document.getElementById(RECAPTCHA_CONTAINER_ID);
    if (el) el.innerHTML = "";
  }

  function getRecaptchaVerifier(authOrApp) {
    if (!window.firebase || !window.firebase.auth || !window.firebase.auth.RecaptchaVerifier) {
      throw new Error("Firebase Phone Auth SDK is not loaded on this page.");
    }
    clearRecaptcha();
    var dlg = document.getElementById(MODAL_ID);
    var host = (dlg && dlg.open) ? dlg : document.body;
    var container = document.getElementById(RECAPTCHA_CONTAINER_ID);
    if (!container) {
      container = document.createElement("div");
      container.id = RECAPTCHA_CONTAINER_ID;
      container.style.cssText = "position:fixed;bottom:0;left:0;z-index:-1;";
    }
    if (container.parentNode !== host) {
      host.appendChild(container);
    }
    // Firebase v9 compat RecaptchaVerifier takes an App instance as its optional
    // 3rd argument (NOT Auth — passing Auth lacks .options.apiKey and throws auth/invalid-api-key).
    var app = (authOrApp && authOrApp.options)
      ? authOrApp
      : ((authOrApp && authOrApp.app) ||
         (window._firebase && window._firebase.app) ||
         (typeof window.firebase.app === "function" ? window.firebase.app() : undefined));
    _recaptchaVerifier = app
      ? new window.firebase.auth.RecaptchaVerifier(RECAPTCHA_CONTAINER_ID, { size: "invisible" }, app)
      : new window.firebase.auth.RecaptchaVerifier(RECAPTCHA_CONTAINER_ID, { size: "invisible" });
    return _recaptchaVerifier;
  }

  function getFnBase() {
    return (window.PackZenEnv && typeof window.PackZenEnv.getFunctionsBaseUrl === "function" && window.PackZenEnv.getFunctionsBaseUrl()) ||
      (window.ENV && window.ENV.FUNCTIONS_BASE_URL) || "";
  }

  function ensureStyles() {
    if (document.getElementById("pzCustomerAuthStyles")) return;
    var st = document.createElement("style");
    st.id = "pzCustomerAuthStyles";
    st.textContent = [
      "dialog#" + MODAL_ID + "{border:none;border-radius:18px;padding:0;max-width:440px;width:calc(100% - 24px);box-shadow:0 24px 60px rgba(15,23,42,.28);background:#fff;color:#0f172a;font-family:inherit;margin:auto}",
      "dialog#" + MODAL_ID + "::backdrop{background:rgba(15,23,42,.55);backdrop-filter:blur(3px);overflow:hidden;overscroll-behavior:contain}",
      "dialog#" + MODAL_ID + ":modal{overscroll-behavior:contain}",
      ".pz-ca-wrap{padding:22px 22px 24px;position:relative}",
      ".pz-ca-x{position:absolute;top:14px;right:14px;width:36px;height:36px;border-radius:50%;border:1px solid #e2e8f0;background:#fff;color:#334155;font-size:18px;cursor:pointer;display:grid;place-items:center}",
      ".pz-ca-title{margin:0 36px 4px 0;font-size:1.25rem;font-weight:800;color:#0f172a}",
      ".pz-ca-sub{margin:0 0 16px;font-size:.9rem;color:#475569;line-height:1.45}",
      ".pz-ca-tabs{display:flex;gap:6px;margin-bottom:14px;background:#f1f5f9;padding:4px;border-radius:12px}",
      ".pz-ca-tab{flex:1;min-height:40px;border:none;border-radius:9px;background:transparent;color:#475569;font-weight:700;font-size:.86rem;cursor:pointer}",
      ".pz-ca-tab[aria-selected='true']{background:#fff;color:#0f172a;box-shadow:0 1px 4px rgba(15,23,42,.08)}",
      ".pz-ca-field{display:flex;flex-direction:column;gap:5px;margin-bottom:12px}",
      ".pz-ca-field label{font-size:.84rem;font-weight:700;color:#1e293b}",
      ".pz-ca-hint{font-size:.8rem;color:#64748b;margin:0}",
      ".pz-ca-phone-row{display:flex;align-items:center;border:1.5px solid #cbd5e1;border-radius:10px;overflow:hidden;background:#fff}",
      ".pz-ca-prefix{padding:0 12px;font-weight:700;color:#334155;background:#f8fafc;border-right:1px solid #e2e8f0;min-height:48px;display:flex;align-items:center}",
      ".pz-ca-phone-row input{border:none !important;flex:1;min-height:48px;padding:10px 12px;font-size:1rem;outline:none}",
      ".pz-ca-input{width:100%;box-sizing:border-box;border:1.5px solid #cbd5e1;border-radius:10px;min-height:48px;padding:10px 12px;font-size:1rem;color:#0f172a;background:#fff}",
      ".pz-ca-otp{font-family:ui-monospace,monospace;font-size:1.25rem;letter-spacing:.35em;text-align:center}",
      ".pz-ca-err{min-height:20px;font-size:.85rem;font-weight:600;color:#b91c1c;margin:4px 0 8px}",
      ".pz-ca-err.ok{color:#15803d}.pz-ca-err.info{color:#1d4ed8}",
      ".pz-ca-btn{width:100%;min-height:48px;border:none;border-radius:11px;background:#16a34a;color:#fff;font-size:.96rem;font-weight:800;cursor:pointer}",
      ".pz-ca-btn:disabled{opacity:.6;cursor:not-allowed}",
      ".pz-ca-btn-alt{width:100%;min-height:46px;border:1.5px solid #cbd5e1;border-radius:11px;background:#fff;color:#0f172a;font-size:.92rem;font-weight:700;cursor:pointer;margin-top:10px}",
      ".pz-ca-consent{display:flex;gap:8px;align-items:flex-start;font-size:.8rem;color:#475569;margin:8px 0 10px}",
      ".pz-ca-consent input{min-width:18px;min-height:18px;margin-top:2px}",
      ".pz-ca-links{display:flex;justify-content:space-between;gap:10px;margin-top:12px;font-size:.84rem}",
      ".pz-ca-link{background:none;border:none;color:#15803d;font-weight:700;cursor:pointer;padding:4px 0;text-decoration:underline}"
    ].join("\n");
    document.head.appendChild(st);
  }

  function roleDeniedMessage(role) {
    var m = {
      driver: "This account is a Driver account. Please sign in at Driver Portal (/driver.html).",
      admin: "This account is an Admin account. Please sign in at Admin Portal (/admin.html).",
      super_admin: "This account is an Admin account. Please sign in at Admin Portal (/admin.html).",
      advisor: "This account is an Advisor account. Please sign in at Advisor Portal (/advisor.html).",
      manager: "This account is a Manager account. Please sign in at Advisor Portal (/advisor.html).",
      partner: "This account is a Partner account. Please sign in at Partner Portal (/partner-login.html)."
    };
    return m[role] || "Staff accounts must use their dedicated PackZen portal.";
  }

  async function syncCustomerProfile(opts) {
    if (!window._firebase || !window._firebase.auth || !window._firebase.auth.currentUser) {
      return null;
    }
    var user = window._firebase.auth.currentUser;
    // Always enforce customer vs staff boundary
    if (window.PackZenAuth && typeof window.PackZenAuth.resolveSession === "function") {
      var session = await window.PackZenAuth.resolveSession({ forceRefresh: Boolean(opts && opts.forceRefresh) });
      if (session && session.suspended) {
        await window._firebase.auth.signOut().catch(function () {});
        throw new Error("Your account is suspended. Please contact PackZen support.");
      }
      if (session && (session.isAdmin || session.isAdvisor || session.isDriver || session.isPartner)) {
        // Keep super_admin session untouched only on admin flows if not explicitly onboarding a customer
        if (opts && opts.enforceCustomerOnly) {
          await window._firebase.auth.signOut().catch(function () {});
          throw new Error(roleDeniedMessage(session.role));
        }
        return null;
      }
    }
    var fn = window._firebase.functions;
    if (!fn || typeof fn.httpsCallable !== "function") return null;
    var payload = Object.assign({}, opts || {});
    delete payload.forceRefresh;
    delete payload.enforceCustomerOnly;
    var res = await fn.httpsCallable("syncCustomerProfile")(payload);
    _cachedProfile = (res && res.data && res.data.profile) || null;
    try { await user.getIdToken(true); } catch (_) {}
    document.dispatchEvent(new CustomEvent("packzen:customerProfileSynced", { detail: _cachedProfile }));
    return _cachedProfile;
  }

  async function getVerifiedProfile(opts) {
    if (_cachedProfile && !(opts && opts.refresh)) return _cachedProfile;
    if (!window._firebase || !window._firebase.auth || !window._firebase.auth.currentUser) return null;
    try {
      return await syncCustomerProfile({ forceRefresh: Boolean(opts && opts.refresh) });
    } catch (_) {
      return null;
    }
  }

  async function sendPhoneOtp(rawPhone) {
    if (!window._firebase || !window._firebase.auth) {
      throw new Error("Authentication service is not ready yet.");
    }
    var e164 = toPhoneE164(rawPhone);
    if (!e164) throw new Error("Enter a valid 10-digit Indian mobile number.");
    var auth = window._firebase.auth;
    var verifier = getRecaptchaVerifier(auth);
    var current = auth.currentUser;
    if (current && current.linkWithPhoneNumber) {
      _confirmationResult = await current.linkWithPhoneNumber(e164, verifier);
      return { mode: "link", phone: e164 };
    }
    _confirmationResult = await auth.signInWithPhoneNumber(e164, verifier);
    return { mode: "signin", phone: e164 };
  }

  async function confirmPhoneOtp(otpCode, profileOpts) {
    if (!_confirmationResult) throw new Error("Please request a new OTP code first.");
    var code = String(otpCode || "").replace(/\D/g, "");
    if (code.length !== 6) throw new Error("Enter the 6-digit OTP sent to your mobile.");
    var cred = await _confirmationResult.confirm(code);
    stopWebOtp();
    clearRecaptcha();
    _confirmationResult = null;
    var opts = Object.assign({ enforceCustomerOnly: true, forceRefresh: true }, profileOpts || {});
    var profile = await syncCustomerProfile(opts);
    return { user: cred.user, profile: profile };
  }

  function ensureDialog() {
    ensureStyles();
    var dlg = document.getElementById(MODAL_ID);
    if (dlg) return dlg;
    dlg = document.createElement("dialog");
    dlg.id = MODAL_ID;
    dlg.setAttribute("aria-labelledby", "pzCaTitle");
    dlg.innerHTML =
      '<div class="pz-ca-wrap">' +
        '<button type="button" class="pz-ca-x" id="pzCaClose" aria-label="Close">✕</button>' +
        '<h2 class="pz-ca-title" id="pzCaTitle">Verify your mobile number</h2>' +
        '<p class="pz-ca-sub" id="pzCaSub">Sign in quickly with OTP or link your mobile number to continue.</p>' +
        '<div class="pz-ca-tabs" id="pzCaTabs" role="tablist" aria-label="Sign in method">' +
          '<button type="button" class="pz-ca-tab" role="tab" aria-selected="true" data-mode="otp">Mobile OTP</button>' +
          '<button type="button" class="pz-ca-tab" role="tab" aria-selected="false" data-mode="google">Google / Email</button>' +
        '</div>' +
        '<div id="pzCaOtpPane">' +
          '<form id="pzCaPhoneForm" method="POST" novalidate>' +
            '<div class="pz-ca-field" id="pzCaNameWrap">' +
              '<label for="pzCaName">Full name <small>(for new customers)</small></label>' +
              '<input id="pzCaName" class="pz-ca-input" name="name" autocomplete="name" maxlength="80" placeholder="Enter your full name">' +
            '</div>' +
            '<div class="pz-ca-field">' +
              '<label for="pzCaPhone">Indian mobile number</label>' +
              '<div class="pz-ca-phone-row"><span class="pz-ca-prefix">+91</span>' +
              '<input id="pzCaPhone" name="phone" type="tel" inputmode="numeric" autocomplete="tel-national" maxlength="10" placeholder="10-digit mobile number" required></div>' +
            '</div>' +
            '<label class="pz-ca-consent"><input type="checkbox" id="pzCaMktConsent"> Keep me updated on booking status &amp; offers via WhatsApp/SMS/Email.</label>' +
            '<div id="pzCaErr1" class="pz-ca-err" role="alert" aria-live="polite"></div>' +
            '<button type="submit" class="pz-ca-btn" id="pzCaSendBtn">Send OTP →</button>' +
          '</form>' +
          '<form id="pzCaVerifyForm" method="POST" hidden novalidate>' +
            '<div class="pz-ca-field">' +
              '<label for="pzCaOtpInput">Verification code</label>' +
              '<p id="pzCaOtpHint" class="pz-ca-hint">Enter the 6-digit SMS code sent to <strong id="pzCaPhoneShown"></strong>.</p>' +
              '<input id="pzCaOtpInput" class="pz-ca-input pz-ca-otp" type="text" name="otp" inputmode="numeric" autocomplete="one-time-code" pattern="\\d{6}" maxlength="6" aria-describedby="pzCaOtpHint" required>' +
            '</div>' +
            '<div id="pzCaErr2" class="pz-ca-err" role="alert" aria-live="polite"></div>' +
            '<button type="submit" class="pz-ca-btn" id="pzCaVerifyBtn">Verify &amp; Continue →</button>' +
            '<div class="pz-ca-links">' +
              '<button type="button" class="pz-ca-link" id="pzCaChangePhone">Change number</button>' +
              '<button type="button" class="pz-ca-link" id="pzCaResendOtp">Resend OTP</button>' +
            '</div>' +
          '</form>' +
        '</div>' +
        '<div id="pzCaOtherPane" hidden>' +
          '<button type="button" class="pz-ca-btn-alt" id="pzCaGoogleBtn">Continue with Google</button>' +
          '<button type="button" class="pz-ca-btn-alt" id="pzCaEmailLinkBtn">Use Email &amp; Password</button>' +
          '<div id="pzCaErr3" class="pz-ca-err" role="alert" aria-live="polite"></div>' +
        '</div>' +
      '</div>';
    document.body.appendChild(dlg);

    dlg.addEventListener("close", function () {
      stopWebOtp();
      clearRecaptcha();
      if (_pendingResolve) {
        var r = _pendingResolve;
        _pendingResolve = null;
        r(null);
      }
    });

    dlg.querySelector("#pzCaClose").addEventListener("click", function () { dlg.close("cancel"); });

    var tabs = dlg.querySelectorAll(".pz-ca-tab");
    tabs.forEach(function (btn) {
      btn.addEventListener("click", function () {
        var mode = btn.getAttribute("data-mode");
        tabs.forEach(function (x) { x.setAttribute("aria-selected", x === btn ? "true" : "false"); });
        dlg.querySelector("#pzCaOtpPane").hidden = mode !== "otp";
        dlg.querySelector("#pzCaOtherPane").hidden = mode !== "google";
      });
    });

    var f1 = dlg.querySelector("#pzCaPhoneForm");
    var f2 = dlg.querySelector("#pzCaVerifyForm");
    var e1 = dlg.querySelector("#pzCaErr1");
    var e2 = dlg.querySelector("#pzCaErr2");
    var e3 = dlg.querySelector("#pzCaErr3");

    function setMsg(el, text, cls) {
      el.textContent = text || "";
      el.className = "pz-ca-err" + (cls ? " " + cls : "");
    }

    f1.addEventListener("submit", async function (ev) {
      ev.preventDefault();
      setMsg(e1, "");
      var phone10 = normalizePhone10(dlg.querySelector("#pzCaPhone").value);
      if (!phone10) {
        setMsg(e1, "Enter a valid 10-digit Indian mobile number.");
        dlg.querySelector("#pzCaPhone").focus();
        return;
      }
      var btn = dlg.querySelector("#pzCaSendBtn");
      btn.disabled = true;
      btn.textContent = "Sending OTP…";
      try {
        await sendPhoneOtp(phone10);
        dlg.querySelector("#pzCaPhoneShown").textContent = "+91 " + phone10;
        f1.hidden = true;
        f2.hidden = false;
        var otpEl = dlg.querySelector("#pzCaOtpInput");
        otpEl.value = "";
        otpEl.focus();
        startWebOtp(otpEl, f2);
      } catch (err) {
        var msg = (err && err.code === "auth/credential-already-in-use")
          ? "This mobile number is already registered with another account."
          : ((err && err.message) || "Could not send SMS OTP. Try again or call 9945095453.");
        setMsg(e1, msg);
      } finally {
        btn.disabled = false;
        btn.textContent = "Send OTP →";
      }
    });

    f2.addEventListener("submit", async function (ev) {
      ev.preventDefault();
      stopWebOtp();
      setMsg(e2, "");
      var otp = dlg.querySelector("#pzCaOtpInput").value.trim();
      var nameVal = cleanStr(dlg.querySelector("#pzCaName").value, 80);
      var mkt = Boolean(dlg.querySelector("#pzCaMktConsent").checked);
      var btn = dlg.querySelector("#pzCaVerifyBtn");
      btn.disabled = true;
      btn.textContent = "Verifying…";
      try {
        var out = await confirmPhoneOtp(otp, { name: nameVal || undefined, marketingConsent: mkt });
        var r = _pendingResolve;
        _pendingResolve = null;
        dlg.close("verified");
        if (r) r(out.profile);
      } catch (err) {
        var code = err && err.code;
        var msg = code === "auth/invalid-verification-code"
          ? "Incorrect OTP. Check the SMS and try again."
          : (code === "auth/code-expired" ? "OTP expired. Click Resend OTP." : ((err && err.message) || "Verification failed."));
        setMsg(e2, msg);
      } finally {
        btn.disabled = false;
        btn.textContent = "Verify & Continue →";
      }
    });

    dlg.querySelector("#pzCaChangePhone").addEventListener("click", function () {
      stopWebOtp();
      f2.hidden = true;
      f1.hidden = false;
      setMsg(e2, "");
    });

    dlg.querySelector("#pzCaResendOtp").addEventListener("click", async function () {
      setMsg(e2, "Resending OTP…", "info");
      try {
        await sendPhoneOtp(dlg.querySelector("#pzCaPhone").value);
        setMsg(e2, "New OTP sent.", "ok");
        startWebOtp(dlg.querySelector("#pzCaOtpInput"), f2);
      } catch (err) {
        setMsg(e2, (err && err.message) || "Failed to resend OTP.");
      }
    });

    dlg.querySelector("#pzCaGoogleBtn").addEventListener("click", async function () {
      setMsg(e3, "");
      try {
        var auth = window._firebase.auth;
        var provider = new window.firebase.auth.GoogleAuthProvider();
        provider.setCustomParameters({ prompt: "select_account" });
        await auth.signInWithPopup(provider);
        var profile = await syncCustomerProfile({ enforceCustomerOnly: true, forceRefresh: true });
        if (profile && profile.phoneVerified) {
          var r = _pendingResolve;
          _pendingResolve = null;
          dlg.close("verified");
          if (r) r(profile);
          return;
        }
        // Switch user smoothly to link their mobile number via OTP
        dlg.querySelector(".pz-ca-tab[data-mode='otp']").click();
        dlg.querySelector("#pzCaNameWrap").hidden = Boolean(profile && profile.name);
        setMsg(e1, "Signed in with Google! Now verify your mobile number to continue.", "info");
      } catch (err) {
        setMsg(e3, (err && err.message) || "Google sign-in failed.");
      }
    });

    dlg.querySelector("#pzCaEmailLinkBtn").addEventListener("click", function () {
      if (typeof window.openAuthModal === "function") {
        dlg.close("redirect");
        window.openAuthModal("login");
      } else {
        location.href = "/index.html?auth=login";
      }
    });

    return dlg;
  }

  /**
   * Ensure user is authenticated AND has verified their phone number.
   * Returns verified customer profile or null if dismissed.
   */
  async function requireVerifiedCustomer(opts) {
    var existing = await getVerifiedProfile({ refresh: true });
    if (existing && existing.phoneVerified) return existing;

    var dlg = ensureDialog();
    var user = window._firebase && window._firebase.auth ? window._firebase.auth.currentUser : null;
    var f1 = dlg.querySelector("#pzCaPhoneForm");
    var f2 = dlg.querySelector("#pzCaVerifyForm");
    f1.hidden = false;
    f2.hidden = true;
    dlg.querySelector("#pzCaErr1").textContent = "";
    dlg.querySelector("#pzCaErr2").textContent = "";
    dlg.querySelector("#pzCaErr3").textContent = "";

    var title = dlg.querySelector("#pzCaTitle");
    var sub = dlg.querySelector("#pzCaSub");
    var tabsWrap = dlg.querySelector("#pzCaTabs");
    var nameWrap = dlg.querySelector("#pzCaNameWrap");

    if (user) {
      title.textContent = "Verify your mobile number";
      sub.textContent = (opts && opts.reason) || "Phone verification is required before submitting enquiries or bookings.";
      tabsWrap.hidden = true;
      dlg.querySelector(".pz-ca-tab[data-mode='otp']").click();
      nameWrap.hidden = Boolean((existing && existing.name) || user.displayName);
      if (existing && existing.phone10) dlg.querySelector("#pzCaPhone").value = existing.phone10;
    } else {
      title.textContent = (opts && opts.title) || "Sign in or Verify Mobile";
      sub.textContent = (opts && opts.reason) || "Enter your mobile number for quick OTP login, or continue with Google.";
      tabsWrap.hidden = false;
      nameWrap.hidden = false;
    }

    return new Promise(function (resolve) {
      _pendingResolve = resolve;
      if (typeof dlg.showModal === "function") dlg.showModal();
      else dlg.setAttribute("open", "open");
    });
  }

  /**
   * Link additional auth provider (Google or Email+Password) onto an active customer session.
   */
  async function linkGoogleAccount() {
    var auth = window._firebase && window._firebase.auth;
    if (!auth || !auth.currentUser) throw new Error("Please sign in first.");
    var provider = new window.firebase.auth.GoogleAuthProvider();
    await auth.currentUser.linkWithPopup(provider);
    return syncCustomerProfile({ forceRefresh: true });
  }

  async function saveIncompleteEnquiry(payload) {
    if (!window._firebase || !window._firebase.functions || !window._firebase.auth.currentUser) return null;
    var res = await window._firebase.functions.httpsCallable("saveIncompleteEnquiry")(payload);
    return res && res.data ? res.data : null;
  }

  async function resendEmailVerification() {
    if (!window._firebase || !window._firebase.functions) return null;
    var res = await window._firebase.functions.httpsCallable("sendVerificationEmailBrevo")({});
    return res && res.data ? res.data : null;
  }

  /**
   * Sync header Login pill on secondary pages (services.html, *bangalore*.html, quote.html).
   */
  function syncHeaderAuthPill() {
    if (!window._firebase || !window._firebase.auth) return;
    window._firebase.auth.onAuthStateChanged(function (user) {
      document.querySelectorAll(".app-bar-right .app-login-pill").forEach(function (pill) {
        if (!user) {
          pill.textContent = "Login";
          pill.setAttribute("href", "/index.html?auth=login");
          pill.setAttribute("aria-label", "Login");
          return;
        }
        var label = cleanStr(user.displayName, 20) || (user.email ? user.email.split("@")[0] : "Account");
        pill.textContent = label.split(" ")[0] || "Account";
        pill.setAttribute("href", "/index.html#bookings");
        pill.setAttribute("aria-label", "My Account");
      });
    });
  }

  if (typeof document !== "undefined") {
    document.addEventListener("DOMContentLoaded", function () {
      if (window._firebase && window._firebase.auth) {
        syncHeaderAuthPill();
      } else {
        setTimeout(syncHeaderAuthPill, 800);
      }
    });
  }

  root.PackZenCustomerAuth = {
    normalizePhone10: normalizePhone10,
    toPhoneE164: toPhoneE164,
    syncCustomerProfile: syncCustomerProfile,
    getVerifiedProfile: getVerifiedProfile,
    sendPhoneOtp: sendPhoneOtp,
    confirmPhoneOtp: confirmPhoneOtp,
    requireVerifiedCustomer: requireVerifiedCustomer,
    linkGoogleAccount: linkGoogleAccount,
    saveIncompleteEnquiry: saveIncompleteEnquiry,
    resendEmailVerification: resendEmailVerification,
    syncHeaderAuthPill: syncHeaderAuthPill,
    getFnBase: getFnBase,
    esc: esc,
  };
})(typeof window !== "undefined" ? window : globalThis);
