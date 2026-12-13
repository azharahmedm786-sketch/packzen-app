/* PackZen Leads — separate lead-handling app (admins only).
 * Hot leads first, one-tap call/WhatsApp, quick status, follow-ups, quality report.
 * Data: Firestore `leads` (scored by the onLeadScore Cloud Function). */
(function () {
  "use strict";
  var $ = function (id) { return document.getElementById(id); };
  var leads = [], tier = "open", firstLoad = true, soundOn = localStorage.getItem("pzl_sound") !== "off", unsub = null;
  var BUDGET = { under_10k: "< ₹10k", "10k_20k": "₹10–20k", "20k_50k": "₹20–50k", "50k_plus": "₹50k+", not_sure: "budget not sure" };
  function divisionOf(l) {
  if (l.division) return l.division;
  if (["website", "ecommerce", "seo", "maintenance"].indexOf(l.service) >= 0) return "digital";
  if (["ac", "appliance", "refrigerator", "washing_machine", "electrician", "plumber", "carpenter", "tv", "painting"].indexOf(l.service) >= 0) return "home_services";
  return "logistics";
}
  var SVC = { website: "Website", ecommerce: "E-commerce", seo: "SEO", maintenance: "Website care", appliance: "Appliance", painting: "Painting", move: "Shifting", vehicle: "Vehicle", parcel: "Parcel", ac: "AC", electrician: "Electrician", plumber: "Plumber", carpenter: "Carpenter", tv: "TV mount", business: "Business", estimate: "Photo quote", other: "Other" };
  var WHEN = { this_week: "This week", two_weeks: "≤ 2 weeks", this_month: "This month", later: "Later", just_checking: "Just checking" };
  var esc = function (s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); };
  function ago(ms) { if (!ms) return ""; var m = Math.round((Date.now() - ms) / 60000); if (m < 1) return "now"; if (m < 60) return m + "m"; var h = Math.round(m / 60); if (h < 48) return h + "h"; return Math.round(h / 24) + "d"; }
  function tierOf(l) { return l.tierManual || l.tier || "unscored"; }
  function isOpen(l) { return ["new", "contacted", "quoted"].indexOf(l.status || "new") >= 0; }
  function db() { return window._firebase.db; }
  function me() { return (window._firebase.auth.currentUser || {}).email || "admin"; }
  function update(id, patch, msg) {
    patch.updatedAtMs = Date.now();
    return db().collection("leads").doc(id).update(patch).then(function () { if (msg) toast(msg); }).catch(function (e) { toast("Could not save: " + e.message); });
  }
  function history(status) { return firebase.firestore.FieldValue.arrayUnion({ at: Date.now(), status: status, by: me() }); }
  var tt; function toast(t) { var el = $("toast"); if (!el) { el = document.createElement("div"); el.id = "toast"; el.className = "toast"; document.body.appendChild(el); } el.textContent = t; el.classList.add("on"); clearTimeout(tt); tt = setTimeout(function () { el.classList.remove("on"); }, 2200); }
  function beep() {
    if (!soundOn) return;
    try { var c = new (window.AudioContext || window.webkitAudioContext)(), o = c.createOscillator(), g = c.createGain(); o.connect(g); g.connect(c.destination); o.frequency.value = 880; g.gain.value = 0.15; o.start(); setTimeout(function () { o.frequency.value = 1320; }, 140); setTimeout(function () { o.stop(); c.close(); }, 320); } catch (e) {}
    if (navigator.vibrate) navigator.vibrate([200, 100, 200]);
  }

  /* ---------- auth ---------- */
  function showLogin(msg) { $("app").hidden = true; $("login").hidden = false; $("lErr").textContent = msg || ""; }
  $("lBtn").addEventListener("click", function () {
    $("lErr").textContent = ""; $("lBtn").disabled = true;
    window._firebase.auth.signInWithEmailAndPassword($("lEmail").value.trim(), $("lPass").value)
      .catch(function () { $("lErr").textContent = "Wrong email or password."; }).finally(function () { $("lBtn").disabled = false; });
  });
  $("outBtn").addEventListener("click", function () { window._firebase.auth.signOut(); });
  $("soundBtn").addEventListener("click", function () { soundOn = !soundOn; localStorage.setItem("pzl_sound", soundOn ? "on" : "off"); $("soundBtn").textContent = soundOn ? "🔔" : "🔕"; toast(soundOn ? "Hot-lead alert sound on" : "Sound off"); if (soundOn) beep(); });
  $("soundBtn").textContent = soundOn ? "🔔" : "🔕";

  window._firebase.auth.onAuthStateChanged(function (u) {
    if (unsub) { unsub(); unsub = null; }
    if (!u) { leads = []; return showLogin(); }
    db().collection("users").doc(u.uid).get().then(function (d) {
      var OWNER = ["azharahmedm786@gmail.com", "azharahmednaz@gmail.com", "moveeasyblr@gmail.com"];
      var uData = d.exists ? (d.data() || {}) : {};
      var role = uData.role || null, email = String(u.email || "").toLowerCase();
      var isSuspended = uData.disabled === true || role === "staff_disabled" || ["suspended", "revoked", "disabled", "inactive"].includes(String(uData.accountStatus || "").toLowerCase());
      var ALLOWED_ROLES = ["admin", "manager", "advisor"];
      var isStaffRole = ["manager", "advisor"].indexOf(role) >= 0;
      var isVerifiedOwner = u.emailVerified === true && OWNER.indexOf(email) >= 0;
      var isVerifiedAdminClaim = false;
      if (window.PackZenAuth && typeof window.PackZenAuth.resolveSession === "function") {
        // Resolve claims asynchronously when available without allowing unverified users/{uid}.role='admin'
        return window.PackZenAuth.resolveSession({ forceRefresh: true }).then(function (s) {
          isVerifiedAdminClaim = !!(s && !s.suspended && (s.isAdmin || s.isAdvisor));
          if (isSuspended || !ALLOWED_ROLES.length || (!isVerifiedAdminClaim && !isStaffRole && !isVerifiedOwner)) {
            leads = [];
            window._firebase.auth.signOut();
            return showLogin(isSuspended ? "Your staff account is suspended." : ("This app is for the PackZen team only. Signed in as " + (u.email || "unknown") + "."));
          }
          $("login").hidden = true; $("app").hidden = false; start();
        });
      }
      if (isSuspended || (!isStaffRole && !isVerifiedOwner)) {
        leads = [];
        window._firebase.auth.signOut();
        return showLogin(isSuspended ? "Your staff account is suspended." : ("This app is for the PackZen team only. Signed in as " + (u.email || "unknown") + "."));
      }
      $("login").hidden = true; $("app").hidden = false; start();
    }).catch(function () { leads = []; showLogin("Could not check your access. Try again."); });
  });

  /* ---------- data ---------- */
  function start() {
    firstLoad = true;
    unsub = db().collection("leads").orderBy("createdAtMs", "desc").limit(800).onSnapshot(function (snap) {
      var before = {}; leads.forEach(function (l) { before[l.id] = l.tier; });
      leads = snap.docs.map(function (d) { return Object.assign({ id: d.id }, d.data()); });
      if (!firstLoad && leads.some(function (l) { return l.tier === "hot" && before[l.id] !== "hot" && isOpen(l); })) { beep(); toast("🔥 New hot lead"); }
      firstLoad = false; $("liveDot").classList.add("on"); render();
    }, function (e) {
      $("liveDot").classList.remove("on");
      $("list").innerHTML = '<p class="empty">Could not load leads: ' + esc(e.message) + (/permission/i.test(e.message) ? "<br>Your account doesn't have lead access. Sign in with your PackZen owner email, or ask the owner to add you under admin → Team." : "") + "</p>";
    });
  }

  /* ---------- views ---------- */
  document.querySelectorAll(".tab").forEach(function (b) {
    b.addEventListener("click", function () {
      document.querySelectorAll(".tab").forEach(function (x) { x.classList.toggle("active", x === b); });
      document.querySelectorAll(".pane").forEach(function (p) { p.hidden = p.id !== b.getAttribute("data-tab"); });
      render();
    });
  });
  $("tierSeg").addEventListener("click", function (e) {
    var b = e.target.closest("button"); if (!b) return; tier = b.getAttribute("data-tier");
    Array.prototype.forEach.call($("tierSeg").children, function (x) { x.classList.toggle("on", x === b); }); render();
  });
  $("q").addEventListener("input", render);
  $("divSel").addEventListener("change", render);
  if ($("stageSel")) $("stageSel").addEventListener("change", render);

  var RANK = { hot: 0, warm: 1, unscored: 2, cold: 3, junk: 4 };
  function card(l) {
    var t = tierOf(l), late = (l.status || "new") === "new" && Date.now() - (l.createdAtMs || 0) > 10 * 60000;
    var wa = "https://wa.me/91" + esc(l.phone) + "?text=" + encodeURIComponent("Hi " + (l.name || "") + ", this is PackZen about your " + (l.serviceLabel || "enquiry") + ".");
    return '<article class="lead t-' + t + '" data-id="' + l.id + '">' +
      '<div class="lead-top"><span class="badge b-' + t + '">' + (t === "hot" ? "🔥 HOT" : t.toUpperCase()) + (l.score != null ? " · " + l.score : "") + '</span>' +
      '<span class="age' + (late ? " late" : "") + '">' + (late ? "waiting " : "") + ago(l.createdAtMs) + '</span></div>' +
      '<div class="lead-name">' + esc(l.name || "—") + ' <span class="svc">' + esc(SVC[l.service] || l.serviceLabel || "") + (l.homeSize ? " · " + esc(l.homeSize.toUpperCase()) : "") + '</span>' + (divisionOf(l) === "digital" ? ' <span class="badge b-digital">DIGITAL</span>' : (divisionOf(l) === "home_services" ? ' <span class="badge b-home-services">HOME SERVICES</span>' : "")) + '</div>' +
      (divisionOf(l) === "digital" ? '<div class="lead-meta">' + esc(l.business || "No business name") + (l.budget ? " · " + esc(BUDGET[l.budget] || l.budget) : "") + (l.contactPref ? " · prefers " + esc(l.contactPref) : "") + (l.email ? " · " + esc(l.email) : "") + '</div>' : "") +
      '<div class="lead-meta">' + esc(l.area || "No area") + ' · ' + esc(WHEN[l.when] || l.date || "No date") + ' · ' + esc(l.channel || l.source || "direct") + '</div>' +
      '<div class="lead-status">Status: <b>' + esc(l.status || "new") + '</b>' + (l.followUpAt ? ' · follow-up ' + new Date(l.followUpAt).toLocaleDateString("en-IN", { day: "numeric", month: "short" }) : "") + '</div>' +
      '<div class="lead-actions"><a class="btn call" href="tel:' + esc(l.phone) + '" data-act="call">Call</a><a class="btn wa" target="_blank" rel="noopener" href="' + wa + '" data-act="wa">WhatsApp</a><button class="btn ghost" data-act="open">Details</button></div>' +
      '</article>';
  }
  function render() {
    var q = ($("q").value || "").toLowerCase().trim();
    var rows = leads.filter(function (l) {
      var t = tierOf(l);
      if (tier === "open" && (!isOpen(l) || t === "junk")) return false;
      if (["hot", "warm", "cold", "junk"].indexOf(tier) >= 0 && t !== tier) return false;
      var dv = $("divSel").value; if (dv !== "all" && divisionOf(l) !== dv) return false;
      var sv = $("stageSel") ? $("stageSel").value : "all";
      if (sv !== "all") {
        var lst = l.leadStatus || l.status || "new";
        if (sv === "open") {
          if (["booked", "converted", "lost", "closed", "rejected"].indexOf(lst) >= 0) return false;
        } else if (lst !== sv) {
          return false;
        }
      }
      if (q && ((l.name || "") + " " + (l.phone || "") + " " + (l.area || "") + " " + (l.business || "")).toLowerCase().indexOf(q) < 0) return false;
      return true;
    }).sort(function (a, b) { return (RANK[tierOf(a)] - RANK[tierOf(b)]) || ((b.score || 0) - (a.score || 0)) || ((b.createdAtMs || 0) - (a.createdAtMs || 0)); });
    var openHot = leads.filter(function (l) { return tierOf(l) === "hot" && isOpen(l); }).length;
    var waiting = leads.filter(function (l) { return (l.status || "new") === "new" && tierOf(l) !== "junk" && Date.now() - (l.createdAtMs || 0) > 10 * 60000; }).length;
    var d30 = leads.filter(function (l) { return (l.createdAtMs || 0) > Date.now() - 30 * 86400e3; });
    var booked = d30.filter(function (l) { return l.status === "booked"; }).length;
    var real = d30.filter(function (l) { return tierOf(l) !== "junk"; }).length;
    $("kpis").innerHTML = [["🔥 Hot open", openHot], ["Waiting >10m", waiting], ["Real leads (30d)", real], ["Booked (30d)", booked], ["Conversion", real ? Math.round(booked * 100 / real) + "%" : "—"]]
      .map(function (k) { return '<div class="kpi"><b>' + k[1] + '</b><span>' + k[0] + '</span></div>'; }).join("");
    $("list").innerHTML = rows.length ? rows.map(card).join("") : '<p class="empty">No leads here.</p>';
    var due = leads.filter(function (l) { return l.followUpAt && isOpen(l) && l.followUpAt <= Date.now() + 86400e3; }).sort(function (a, b) { return a.followUpAt - b.followUpAt; });
    $("fuList").innerHTML = due.length ? due.map(card).join("") : '<p class="empty">No follow-ups due today. Set one from a lead\'s Details.</p>';
    renderReport();
  }
  function renderReport() {
    var since = Date.now() - 30 * 86400e3, by = {};
    leads.filter(function (l) { return (l.createdAtMs || 0) >= since; }).forEach(function (l) {
      var c = l.channel || l.source || "direct", r = by[c] = by[c] || { n: 0, hot: 0, junk: 0, booked: 0, value: 0 };
      r.n++; if (tierOf(l) === "hot") r.hot++; if (tierOf(l) === "junk") r.junk++; if (l.status === "booked") { r.booked++; r.value += Number(l.bookedValue) || 0; }
    });
    var keys = Object.keys(by).sort(function (a, b) { return by[b].booked - by[a].booked || by[b].hot - by[a].hot; });
    var pct = function (a, b) { return b ? Math.round(a * 100 / b) + "%" : "—"; };
    $("rep").innerHTML = '<p class="hint">Last 30 days by source. Spend more where <b>Hot %</b> and <b>Booked</b> are high; cut sources with high <b>Junk %</b>.</p>' +
      '<div class="tbl-wrap"><table><thead><tr><th>Source</th><th>Leads</th><th>Hot %</th><th>Junk %</th><th>Booked</th><th>Conv.</th><th>Value</th></tr></thead><tbody>' +
      (keys.length ? keys.map(function (k) { var r = by[k]; return "<tr><td>" + esc(k) + "</td><td>" + r.n + "</td><td>" + pct(r.hot, r.n) + "</td><td>" + pct(r.junk, r.n) + "</td><td>" + r.booked + "</td><td>" + pct(r.booked, r.n - r.junk) + "</td><td>₹" + r.value.toLocaleString("en-IN") + "</td></tr>"; }).join("") : '<tr><td colspan="7">No leads in the last 30 days.</td></tr>') +
      "</tbody></table></div>";
  }

  /* ---------- actions ---------- */
  document.addEventListener("click", function (e) {
    var a = e.target.closest("[data-act]"); if (!a) return;
    var el = a.closest(".lead"), l = el && leads.find(function (x) { return x.id === el.getAttribute("data-id"); });
    if (!l) return;
    var act = a.getAttribute("data-act");
    if ((act === "call" || act === "wa") && (l.status || "new") === "new") update(l.id, { status: "contacted", firstContactAtMs: Date.now(), history: history("contacted") });
    if (act === "open") openSheet(l);
  });
  var EXTENDED_STAGES = [
    ["new", "New"],
    ["incomplete", "Incomplete"],
    ["unverified_attempt", "Unverified"],
    ["contacted", "Contacted"],
    ["follow_up", "Follow-up"],
    ["quotation_sent", "Quoted"],
    ["negotiation", "Negotiation"],
    ["converted", "Converted"],
    ["rejected", "Rejected"],
    ["not_reachable", "Not reachable"],
    ["closed", "Closed"]
  ];
  function callServerLeadUpdate(leadId, patch) {
    if (window.firebase && firebase.functions) {
      return firebase.app().functions("asia-south1").httpsCallable("adminUpdateLead")(
        Object.assign({ leadId: leadId }, patch || {})
      );
    }
    return Promise.reject(new Error("Functions unavailable"));
  }
  function openSheet(l) {
    var t = tierOf(l);
    var curSt = l.leadStatus || l.status || "new";
    var verBadge = l.phoneVerified
      ? '<span class="badge" style="background:#dcfce7;color:#15803d;">✓ OTP Verified</span>'
      : '<span class="badge" style="background:#fef3c7;color:#92400e;">Unverified</span>';
    var mktBadge = l.marketingConsent ? ' · <span style="color:#15803d;font-weight:600;">Opted in</span>' : "";
    var reqTxt = "";
    if (l.requirements && typeof l.requirements === "object") {
      try {
        reqTxt = Object.keys(l.requirements).filter(function (k) { return l.requirements[k]; })
          .map(function (k) { return k + ": " + l.requirements[k]; }).join(" · ");
      } catch (_) {}
    }
    $("sheetCard").innerHTML = '<button class="x" aria-label="Close">×</button>' +
      '<h2 id="sTitle">' + esc(l.name) + ' <span class="badge b-' + t + '">' + t.toUpperCase() + (l.score != null ? " · " + l.score : "") + '</span> ' + verBadge + '</h2>' +
      '<p class="meta"><a href="tel:' + esc(l.phone) + '">' + esc(l.phone) + '</a> · ' + esc(l.serviceLabel || l.service || "") + (l.homeSize ? " · " + esc(l.homeSize.toUpperCase()) : "") + '<br>' + esc(l.area || "No area") + ' · ' + esc(WHEN[l.when] || l.date || "No date") + ' · source ' + esc(l.channel || l.source || "direct") + mktBadge + (l.originalPageUrl ? ' · <small>' + esc(l.originalPageUrl) + '</small>' : '') + '</p>' +
      (reqTxt ? '<p class="meta" style="background:#f8fafc;padding:8px 10px;border-radius:8px;"><strong>Requirements:</strong> ' + esc(reqTxt) + '</p>' : '') +
      (l.scoreReasons ? '<details><summary>Why this score</summary><ul>' + l.scoreReasons.map(function (r) { return "<li>" + esc(r) + "</li>"; }).join("") + "</ul></details>" : "") +
      '<div class="status-row">' + EXTENDED_STAGES.map(function (pair) {
        var isOn = curSt === pair[0] || (pair[0] === "quotation_sent" && curSt === "quoted") || (pair[0] === "converted" && curSt === "booked") || (pair[0] === "closed" && curSt === "lost");
        return '<button class="chip' + (isOn ? " on" : "") + '" data-st="' + pair[0] + '">' + pair[1] + "</button>";
      }).join("") + "</div>" +
      '<label>Follow-up on<input type="date" id="fuDate" value="' + (l.followUpAt ? new Date(l.followUpAt + 5.5 * 3600e3).toISOString().slice(0, 10) : "") + '"></label>' +
      '<label>Advisor / Owner Email <small>(optional assign)</small><input id="advAssign" type="email" value="' + esc(l.assignedAdvisorEmail || "") + '" placeholder="advisor@packzenblr.in"></label>' +
      '<label>Add a note<textarea id="noteTxt" rows="2" placeholder="Spoke to customer, wants Sunday slot…"></textarea></label>' +
      '<div class="row" style="margin-bottom:10px"><button class="btn" id="sendQuoteBtn">💬 Send quote link</button><button class="btn ghost" id="scriptBtn">📋 Call script</button></div>' +
      (l.quoteToken ? '<p class="meta">Quote sent: ₹' + Number(l.quotedAmount || 0).toLocaleString("en-IN") + (l.quoteOpenedAtMs ? ' · <b style="color:#157A47">opened ' + ago(l.quoteOpenedAtMs) + ' ago — call now</b>' : " · not opened yet") + "</p>" : "") +
      '<div class="row"><button class="btn" id="saveSheet">Save</button>' + (t !== "junk" ? '<button class="btn ghost" id="junkBtn">Mark as junk</button>' : "") + "</div>" +
      (l.notes ? '<pre class="notes">' + esc(l.notes) + "</pre>" : "");
    $("sheet").hidden = false;
    var card = $("sheetCard");
    card.querySelector(".x").onclick = closeSheet;
    card.querySelectorAll("[data-st]").forEach(function (b) {
      b.onclick = function () {
        var s = b.getAttribute("data-st"), extra = { status: s, leadStatus: s, history: history(s) };
        if (s === "closed" || s === "rejected") { var why = prompt("Reason (" + s + ")?", ""); if (why === null) return; extra.lostReason = why.slice(0, 200); extra.lostAtMs = Date.now(); }
        if (s === "quotation_sent") { var amt = prompt("Quoted amount (₹)", String(l.quotedAmount || "")); if (amt === null) return; extra.quotedAmount = Math.round(Number(amt)) || null; }
        if (s === "converted") { var val = prompt("Booking value (₹)", String(l.quotedAmount || "")); if (val === null) return; extra.bookedValue = Math.round(Number(val)) || 0; extra.bookedAtMs = Date.now(); }
        callServerLeadUpdate(l.id, extra).then(function () {
          closeSheet();
        }).catch(function () {
          update(l.id, extra, "Saved: " + s).then(closeSheet);
        });
      };
    });
    $("saveSheet").onclick = function () {
      var patch = {}, d = $("fuDate").value, n = $("noteTxt").value.trim(), adv = ($("advAssign") && $("advAssign").value || "").trim();
      if (d) patch.followUpAt = Date.parse(d + "T10:00:00+05:30");
      if (adv !== (l.assignedAdvisorEmail || "")) patch.assignedAdvisorEmail = adv;
      if (n) patch.note = n;
      if (!Object.keys(patch).length) return closeSheet();
      callServerLeadUpdate(l.id, patch).then(function () {
        closeSheet();
      }).catch(function () {
        if (n) patch.notes = ((l.notes ? l.notes + "\n" : "") + "[" + new Date().toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) + "] " + n).slice(-3000);
        delete patch.note;
        update(l.id, patch, "Saved").then(closeSheet);
      });
    };
    $("sendQuoteBtn").onclick = function () { if (window.pzOpenQuoteForm) window.pzOpenQuoteForm(l); };
    $("scriptBtn").onclick = function () { if (window.pzOpenScript) window.pzOpenScript(l); };
    if ($("junkBtn")) $("junkBtn").onclick = function () {
      callServerLeadUpdate(l.id, { status: "closed", leadStatus: "closed", tierManual: "junk", lostReason: "junk" })
        .then(closeSheet)
        .catch(function () { update(l.id, { status: "lost", lostReason: "junk", tierManual: "junk", history: history("lost") }, "Marked as junk").then(closeSheet); });
    };
  }
  function closeSheet() { $("sheet").hidden = true; }
  $("sheet").addEventListener("click", function (e) { if (e.target === $("sheet")) closeSheet(); });
  document.addEventListener("keydown", function (e) { if (e.key === "Escape") closeSheet(); });
})();
