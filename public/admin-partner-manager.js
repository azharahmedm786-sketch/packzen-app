/**
 * PackZen 3.0 — Admin Partner ID, Commission & Payout Manager
 * Integrates into #sectionPartners in admin.html while preserving all existing
 * crew KYC review controls (#partnerFilter, #partnerTrack, #partnersList, adminReviewPartner).
 */
(function () {
  "use strict";

  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[c]));
  const num = (v) => { const n = Number(v); return isFinite(n) ? n : 0; };
  const rup = (n) => "₹" + Math.round(num(n)).toLocaleString("en-IN");

  function callFn(name, data) {
    if (!window._firebase || !window._firebase.app) return Promise.reject(new Error("Firebase not initialized"));
    const fn = window._firebase.app.functions("asia-south1").httpsCallable(name);
    return fn(data || {}).then((r) => r.data);
  }

  function notify(msg) {
    if (typeof window.toast === "function") window.toast(msg);
    else alert(msg);
  }

  const state = {
    partners: [],
    categories: [],
    bookings: [],
    activeSubTab: "directory", // directory | commissions | kyc
    loaded: false
  };

  function ensureStyles() {
    if (document.getElementById("pzPmStyles")) return;
    const style = document.createElement("style");
    style.id = "pzPmStyles";
    style.textContent = `
      .pz-pm-toolbar{display:flex;flex-wrap:wrap;gap:10px;align-items:center;justify-content:space-between;margin-bottom:14px}
      .pz-pm-tabs{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:14px;border-bottom:1px solid var(--border);padding-bottom:10px}
      .pz-pm-tab{padding:8px 14px;border-radius:10px;border:1px solid var(--border);background:var(--card-bg,#fff);font-weight:700;font-size:.86rem;cursor:pointer;color:var(--text,#0f172a)}
      .pz-pm-tab.active{background:#0E6B3E;color:#fff;border-color:#0E6B3E}
      .pz-btn-create{background:linear-gradient(135deg,#0E6B3E,#15803d);color:#fff;border:none;border-radius:10px;padding:10px 16px;font-weight:800;font-size:.88rem;cursor:pointer;display:inline-flex;align-items:center;gap:6px;box-shadow:0 4px 12px rgba(14,107,62,.22)}
      .pz-btn-create:hover{filter:brightness(1.06)}
      .pz-btn-sec{background:#fff;color:#0f172a;border:1px solid var(--border,#cbd5e1);border-radius:8px;padding:7px 12px;font-weight:700;font-size:.82rem;cursor:pointer}
      .pz-id-pill{display:inline-block;font-family:monospace;font-size:.82rem;font-weight:800;background:#ecfdf5;color:#065f46;border:1px solid #a7f3d0;padding:2px 8px;border-radius:999px}
      .pz-modal-backdrop{position:fixed;inset:0;background:rgba(15,23,42,.58);z-index:9999;display:flex;align-items:center;justify-content:center;padding:14px;overflow-y:auto}
      .pz-modal-box{background:var(--card-bg,#fff);color:var(--text,#0f172a);width:min(820px,100%);max-height:92vh;overflow-y:auto;border-radius:16px;padding:20px;box-shadow:0 24px 60px rgba(0,0,0,.28)}
      .pz-modal-hdr{display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;border-bottom:1px solid var(--border,#e2e8f0);padding-bottom:10px}
      .pz-fgrid{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:12px}
      .pz-fg{display:flex;flex-direction:column;gap:4px;font-size:.82rem}
      .pz-fg label{font-weight:700;color:var(--text-muted,#475569)}
      .pz-fg input,.pz-fg select,.pz-fg textarea{padding:9px 10px;border:1px solid var(--border,#cbd5e1);border-radius:8px;font-size:.88rem;background:#fff;color:#0f172a}
      .pz-sec-lbl{font-size:.78rem;text-transform:uppercase;letter-spacing:.05em;color:#0E6B3E;font-weight:800;margin:16px 0 8px;border-bottom:1px dashed #cbd5e1;padding-bottom:4px}
      @media(max-width:640px){.pz-modal-box{padding:14px}.pz-fgrid{grid-template-columns:1fr}}
    `;
    document.head.appendChild(style);
  }

  function mountHost() {
    ensureStyles();
    const sec = document.getElementById("sectionPartners");
    if (!sec) return null;
    let host = document.getElementById("pzPartnerMgmtHost");
    if (!host) {
      host = document.createElement("div");
      host.id = "pzPartnerMgmtHost";
      host.className = "table-card";
      host.style.cssText = "padding:16px;margin-bottom:16px";
      sec.insertBefore(host, sec.firstChild);
    }
    return host;
  }

  async function refreshAll() {
    const host = mountHost();
    if (!host) return;
    try {
      const [pRes, cRes] = await Promise.all([
        callFn("adminListPartners", {}),
        callFn("adminManagePartnerCategories", { op: "list" }).catch(() => ({ categories: [] }))
      ]);
      state.partners = pRes.partners || [];
      state.categories = cRes.categories || [];
      state.loaded = true;
      renderShell();
      if (state.activeSubTab === "commissions") await loadCommissionBookings();
    } catch (e) {
      host.innerHTML = `<div class="pz-pm-toolbar"><div><strong style="font-size:1.05rem">🤝 Partner ID Management</strong></div>
        <button class="pz-btn-create" type="button" onclick="window.PZPartnerMgr.openCreateModal()">+ CREATE PARTNER</button></div>
        <div class="empty-td">Could not load Partner Directory: ${esc(e.message)}</div>`;
    }
  }

  function catLabel(catId) {
    const f = state.categories.find((c) => c.id === catId);
    return f ? f.label : (catId || "Partner");
  }

  function renderShell() {
    const host = mountHost();
    if (!host) return;

    const activeCount = state.partners.filter((p) => (p.partnerStatus || p.verificationStatus) === "active" || p.verificationStatus === "approved").length;
    const totalPaid = state.partners.reduce((s, p) => s + num(p.totalCommissionPaid), 0);
    const totalPending = state.partners.reduce((s, p) => s + num(p.commissionPending) + num(p.commissionPayable), 0);

    host.innerHTML = `
      <div class="pz-pm-toolbar">
        <div>
          <div style="font-size:1.08rem;font-weight:800">🤝 Partner ID, Referral &amp; Commission Center</div>
          <div style="font-size:.82rem;color:var(--text-muted)">
            <b>${state.partners.length}</b> total partners · <b>${activeCount}</b> active ·
            Commission Pending/Payable: <b>${rup(totalPending)}</b> · Paid: <b>${rup(totalPaid)}</b>
          </div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button class="pz-btn-sec" type="button" onclick="window.PZPartnerMgr.openCategoriesModal()">🏷️ Categories</button>
          <button class="pz-btn-sec" type="button" onclick="window.PZPartnerMgr.refresh()">↻ Refresh</button>
          <button class="pz-btn-create" type="button" id="btnCreatePartner" onclick="window.PZPartnerMgr.openCreateModal()">+ CREATE PARTNER</button>
        </div>
      </div>

      <div class="pz-pm-tabs">
        <button type="button" class="pz-pm-tab ${state.activeSubTab === "directory" ? "active" : ""}" onclick="window.PZPartnerMgr.setTab('directory')">Partner IDs Directory</button>
        <button type="button" class="pz-pm-tab ${state.activeSubTab === "commissions" ? "active" : ""}" onclick="window.PZPartnerMgr.setTab('commissions')">Commission Approvals &amp; Payouts</button>
        <button type="button" class="pz-pm-tab ${state.activeSubTab === "analytics" ? "active" : ""}" onclick="window.PZPartnerMgr.setTab('analytics')">Performance Analytics</button>
        <button type="button" class="pz-pm-tab ${state.activeSubTab === "kyc" ? "active" : ""}" onclick="window.PZPartnerMgr.setTab('kyc')">Crew KYC Applications</button>
      </div>
      <div id="pzPartnerSubContent"></div>
    `;

    // Toggle visibility of legacy #partnersList card cleanly inside KYC tab vs Directory
    const legacyCard = host.nextElementSibling;
    if (legacyCard && legacyCard.querySelector("#partnersList")) {
      legacyCard.style.display = state.activeSubTab === "kyc" ? "block" : "none";
    }

    if (state.activeSubTab === "directory") renderDirectory();
    else if (state.activeSubTab === "commissions") renderCommissionsView();
    else if (state.activeSubTab === "analytics") renderAnalyticsView();
  }

  function renderDirectory() {
    const box = document.getElementById("pzPartnerSubContent");
    if (!box) return;
    const q = (document.getElementById("pzPmSearch")?.value || "").toLowerCase();
    const catF = document.getElementById("pzPmCat")?.value || "all";
    const stF = document.getElementById("pzPmStatus")?.value || "all";

    const rows = state.partners.filter((p) => {
      if (catF !== "all" && p.partnerCategory !== catF) return false;
      const st = p.partnerStatus || (p.verificationStatus === "approved" ? "active" : p.verificationStatus) || "active";
      if (stF !== "all" && st !== stF) return false;
      if (q) {
        const hay = [p.partnerId, p.ownerName, p.businessName, p.phone, p.ownerPhone, p.email, p.referralCode].join(" ").toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    box.innerHTML = `
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px">
        <input id="pzPmSearch" type="search" value="${esc(q)}" placeholder="Search PZP ID, name, mobile, referral code..." oninput="window.PZPartnerMgr.filterDir()" style="flex:1;min-width:180px;max-width:100%;box-sizing:border-box;padding:8px 10px;border:1px solid var(--border);border-radius:8px">
        <select id="pzPmCat" onchange="window.PZPartnerMgr.filterDir()" style="padding:8px;border:1px solid var(--border);border-radius:8px">
          <option value="all">All Categories</option>
          ${state.categories.map((c) => `<option value="${esc(c.id)}" ${catF === c.id ? "selected" : ""}>${esc(c.label)}</option>`).join("")}
        </select>
        <select id="pzPmStatus" onchange="window.PZPartnerMgr.filterDir()" style="padding:8px;border:1px solid var(--border);border-radius:8px">
          <option value="all">All Statuses</option>
          <option value="active" ${stF === "active" ? "selected" : ""}>Active</option>
          <option value="inactive" ${stF === "inactive" ? "selected" : ""}>Inactive</option>
          <option value="suspended" ${stF === "suspended" ? "selected" : ""}>Suspended</option>
        </select>
      </div>
      <div style="overflow-x:auto">
        <table>
          <thead>
            <tr>
              <th>Partner ID</th><th>Partner / Business</th><th>Category</th><th>Commission Rule</th>
              <th>Payable / Paid</th><th>Referral Link</th><th>Actions</th>
            </tr>
          </thead>
          <tbody>
            ${rows.length ? rows.map((p) => {
              const cfg = p.commissionConfig || {};
              const ruleText = cfg.type === "fixed" ? `₹${cfg.fixedAmount || 0} flat` : `${cfg.percentage ?? 5}%`;
              const refLink = p.referralLink || (p.partnerId ? `https://packzenblr.in/?partnerRef=${encodeURIComponent(p.partnerId)}` : "");
              return `<tr>
                <td><span class="pz-id-pill">${esc(p.partnerId || "PENDING-KYC")}</span><br><small style="color:var(--text-muted)">${esc(p.partnerStatus || p.verificationStatus || "")}</small></td>
                <td><b>${esc(p.ownerName || "-")}</b>${p.businessName ? `<br><small>${esc(p.businessName)}</small>` : ""}<br><small>${esc(p.ownerPhone || p.phone || "")}</small></td>
                <td>${esc(catLabel(p.partnerCategory))}</td>
                <td><b>${esc(ruleText)}</b><br><small>${esc(p.agreementStatus || "active")}</small></td>
                <td>Payable: <b>${rup(p.commissionPayable)}</b><br><small>Pending: ${rup(p.commissionPending)} · Paid: ${rup(p.totalCommissionPaid)}</small></td>
                <td>${refLink ? `<button type="button" class="pz-btn-sec" onclick="navigator.clipboard.writeText(${esc(JSON.stringify(refLink))}).then(()=>window.toast&&window.toast('Referral link copied'))">Copy Link</button>` : "—"}</td>
                <td style="white-space:nowrap">
                  <button type="button" class="pz-btn-sec" onclick="window.PZPartnerMgr.openEditModal('${esc(p.partnerDocId || p.id)}')">Edit</button>
                  <button type="button" class="pz-btn-sec" style="background:#eef8f2;color:#0E6B3E;border-color:#a7f3d0" onclick="window.PZPartnerMgr.openPayoutModal('${esc(p.partnerDocId || p.id)}')">Pay</button>
                </td>
              </tr>`;
            }).join("") : `<tr><td colspan="7" class="empty-td">No partners match your filters. Click <b>+ CREATE PARTNER</b> to add one.</td></tr>`}
          </tbody>
        </table>
      </div>
    `;
  }

  function renderAnalyticsView() {
    const box = document.getElementById("pzPartnerSubContent");
    if (!box) return;
    const rows = state.partners.slice().sort((a, b) => num(b.totalReferralRevenue) - num(a.totalReferralRevenue));
    box.innerHTML = `<div style="overflow-x:auto"><table>
      <thead><tr><th>Partner ID</th><th>Name / Category</th><th>Enquiries / Converted</th><th>Conv. Rate</th><th>Completed / Cancelled</th><th>Referral Revenue</th><th>Earned vs Paid Commission</th></tr></thead>
      <tbody>
        ${rows.length ? rows.map((p) => {
          const enq = num(p.totalEnquiries);
          const conv = num(p.totalConvertedBookings);
          const tot = enq + conv;
          const pct = tot > 0 ? Math.round((conv / tot) * 100) + "%" : "—";
          return `<tr>
            <td><span class="pz-id-pill">${esc(p.partnerId || "PENDING")}</span></td>
            <td><b>${esc(p.ownerName || "-")}</b><br><small>${esc(catLabel(p.partnerCategory))}</small></td>
            <td>${enq} enq / <b>${conv}</b> booked</td>
            <td><b>${pct}</b></td>
            <td><span style="color:#0E6B3E">${num(p.totalCompletedBookings)}</span> / <span style="color:#B42318">${num(p.totalCancelledBookings)}</span></td>
            <td><b>${rup(p.totalReferralRevenue)}</b></td>
            <td>Earned: <b>${rup(p.totalCommissionEarned)}</b><br><small>Paid: ${rup(p.totalCommissionPaid)}</small></td>
          </tr>`;
        }).join("") : `<tr><td colspan="7" class="empty-td">No partner performance data yet.</td></tr>`}
      </tbody>
    </table></div>`;
  }

  async function loadCommissionBookings() {
    try {
      const dash = await callFn("adminGetInternalBookingDashboard", {});
      state.bookings = (dash.bookings || []).filter((b) => b.partnerId || b.partnerDocId);
      renderCommissionsView();
    } catch (e) {
      const box = document.getElementById("pzPartnerSubContent");
      if (box) box.innerHTML = `<div class="empty-td">Could not load partner bookings: ${esc(e.message)}</div>`;
    }
  }

  function renderCommissionsView() {
    const box = document.getElementById("pzPartnerSubContent");
    if (!box) return;
    if (!state.bookings.length) {
      box.innerHTML = `<div class="empty-td">Loading partner-attributed bookings &amp; commissions…</div>`;
      return;
    }
    box.innerHTML = `<div style="overflow-x:auto"><table>
      <thead><tr><th>Booking</th><th>Partner</th><th>Division</th><th>Status</th><th>Booking Value</th><th>Commission</th><th>Action</th></tr></thead>
      <tbody>
        ${state.bookings.map((b) => {
          const cst = b.commissionStatus || "pending";
          return `<tr>
            <td><b>${esc(b.bookingRef || b.id.slice(0, 8))}</b><br><small>${esc(b.customerName || "")} · ${esc(b.date || "")}</small></td>
            <td><span class="pz-id-pill">${esc(b.partnerId || "-")}</span><br><small>${esc(b.partnerName || "")}</small></td>
            <td>${esc(b.division || "logistics")}</td>
            <td>${esc(b.status || "")}</td>
            <td><b>${rup(b.finalAgreedAmount ?? b.total)}</b></td>
            <td><b>${rup(b.commissionAmount)}</b><br><small>${esc(cst)}</small></td>
            <td style="white-space:nowrap">
              ${cst === "pending" ? `<button type="button" class="pz-btn-sec" onclick="window.PZPartnerMgr.commAction('${esc(b.id)}','approve')">Approve</button> ` : ""}
              ${(cst === "pending" || cst === "approved") ? `<button type="button" class="pz-btn-sec" onclick="window.PZPartnerMgr.commAction('${esc(b.id)}','mark_payable')">Mark Payable</button> ` : ""}
              ${cst !== "reversed" && cst !== "paid" ? `<button type="button" class="pz-btn-sec" onclick="window.PZPartnerMgr.commAction('${esc(b.id)}','adjust')">Adjust</button> ` : ""}
              ${cst !== "reversed" ? `<button type="button" class="pz-btn-sec" style="color:#B42318" onclick="window.PZPartnerMgr.commAction('${esc(b.id)}','reverse')">Reverse</button>` : ""}
            </td>
          </tr>`;
        }).join("")}
      </tbody>
    </table></div>`;
  }

  async function commAction(bookingId, action) {
    let amount = null;
    let reason = "";
    if (action === "adjust") {
      const raw = prompt("Enter adjusted commission amount (₹):");
      if (raw === null) return;
      amount = Number(raw);
      reason = prompt("Reason for commission adjustment:", "Admin rate adjustment") || "";
    } else if (action === "reverse") {
      reason = prompt("Reason for reversing this commission:", "Booking cancelled / refunded") || "";
      if (!reason) return;
    }
    try {
      await callFn("adminManageCommission", { bookingId, action, amount, reason });
      notify(`✅ Commission ${action} complete`);
      await refreshAll();
      await loadCommissionBookings();
    } catch (e) {
      notify("❌ " + (e.message || e));
    }
  }

  function closeModal() {
    const m = document.getElementById("pzPmModal");
    if (m) m.remove();
  }

  async function openCreateModal() {
    await openPartnerFormModal(null);
  }

  async function openEditModal(partnerDocId) {
    try {
      const res = await callFn("adminListPartners", { includePrivateDocId: partnerDocId });
      const partner = (res.partners || []).find((p) => (p.partnerDocId || p.id) === partnerDocId);
      if (!partner) return notify("Partner not found");
      await openPartnerFormModal(partner, res.privateDetail || {});
    } catch (e) {
      notify("❌ " + e.message);
    }
  }

  async function openPartnerFormModal(partner, priv = {}) {
    closeModal();
    if (!state.categories.length) {
      const cRes = await callFn("adminManagePartnerCategories", { op: "list" }).catch(() => ({ categories: [] }));
      state.categories = cRes.categories || [];
    }
    const isEdit = !!partner;
    const cfg = (partner && partner.commissionConfig) || { type: "percentage", percentage: 5, fixedAmount: 0, divisionRates: {} };
    const bank = priv.bankDetails || {};

    const m = document.createElement("div");
    m.id = "pzPmModal";
    m.className = "pz-modal-backdrop";
    m.innerHTML = `<div class="pz-modal-box">
      <div class="pz-modal-hdr">
        <h3 style="margin:0">${isEdit ? `Edit Partner · ${esc(partner.partnerId || partner.partnerDocId)}` : "+ Create New Partner"}</h3>
        <button type="button" class="pz-btn-sec" onclick="window.PZPartnerMgr.closeModal()">✕ Close</button>
      </div>
      <form id="pzPartnerForm">
        ${isEdit ? `<div style="margin-bottom:10px;padding:8px 12px;background:#f8fafc;border-radius:8px;font-size:.85rem">Permanent Partner ID: <span class="pz-id-pill">${esc(partner.partnerId)}</span> (immutable)</div>` : ""}
        <div class="pz-sec-lbl">Partner Profile</div>
        <div class="pz-fgrid">
          <div class="pz-fg"><label>Partner Name *</label><input name="ownerName" required value="${esc(partner?.ownerName || "")}"></div>
          <div class="pz-fg"><label>Mobile Number *</label><input name="phone" required value="${esc(partner?.phone || String(partner?.ownerPhone || "").replace(/^\+91/, ""))}"></div>
          <div class="pz-fg"><label>Alternate Mobile</label><input name="altPhone" value="${esc(String(partner?.altPhone || "").replace(/^\+91/, ""))}"></div>
          <div class="pz-fg"><label>Email Address</label><input name="email" type="email" value="${esc(partner?.email || "")}"></div>
          <div class="pz-fg"><label>Business Name</label><input name="businessName" value="${esc(partner?.businessName || "")}"></div>
          <div class="pz-fg"><label>Partner Category</label>
            <select name="partnerCategory">
              ${state.categories.filter((c) => c.active !== false).map((c) => `<option value="${esc(c.id)}" ${partner?.partnerCategory === c.id ? "selected" : ""}>${esc(c.label)}</option>`).join("")}
            </select>
          </div>
          <div class="pz-fg"><label>City</label><input name="city" value="${esc(partner?.city || "Bengaluru")}"></div>
          <div class="pz-fg"><label>State</label><input name="state" value="${esc(partner?.state || "Karnataka")}"></div>
          <div class="pz-fg" style="grid-column:1/-1"><label>Address</label><input name="address" value="${esc(partner?.address || "")}"></div>
        </div>

        <div class="pz-sec-lbl">Tax &amp; Payout Details (Encrypted / Restricted Access)</div>
        <div class="pz-fgrid">
          <div class="pz-fg"><label>GSTIN</label><input name="gstNumber" value="${esc(priv.gstNumber || "")}" placeholder="29ABCDE1234F1Z5"></div>
          <div class="pz-fg"><label>PAN Number</label><input name="panNumber" value="${esc(priv.panNumber || "")}" placeholder="ABCDE1234F"></div>
          <div class="pz-fg"><label>Account Holder Name</label><input name="accHolder" value="${esc(bank.accountHolderName || "")}"></div>
          <div class="pz-fg"><label>Bank Account Number</label><input name="accNumber" value="${esc(bank.accountNumber || "")}"></div>
          <div class="pz-fg"><label>IFSC Code</label><input name="ifsc" value="${esc(bank.ifsc || "")}"></div>
          <div class="pz-fg"><label>UPI ID</label><input name="upiId" value="${esc(bank.upiId || "")}"></div>
        </div>

        <div class="pz-sec-lbl">Commission, Agreement &amp; Status</div>
        <div class="pz-fgrid">
          <div class="pz-fg"><label>Commission Type</label>
            <select name="commissionType">
              <option value="percentage" ${cfg.type === "percentage" ? "selected" : ""}>Percentage (%)</option>
              <option value="fixed" ${cfg.type === "fixed" ? "selected" : ""}>Fixed Amount (₹)</option>
              <option value="division_specific" ${cfg.type === "division_specific" ? "selected" : ""}>Division-Specific Rules</option>
            </select>
          </div>
          <div class="pz-fg"><label>Default Percentage (%)</label><input name="commissionPct" type="number" step="0.1" min="0" max="100" value="${esc(cfg.percentage ?? 5)}"></div>
          <div class="pz-fg"><label>Default Fixed Amount (₹)</label><input name="commissionFixed" type="number" min="0" value="${esc(cfg.fixedAmount ?? 0)}"></div>
          <div class="pz-fg"><label>Agreement Status</label>
            <select name="agreementStatus">
              ${["active", "pending_signature", "paused", "terminated"].map((s) => `<option value="${s}" ${partner?.agreementStatus === s ? "selected" : ""}>${s}</option>`).join("")}
            </select>
          </div>
          <div class="pz-fg"><label>Partner Status</label>
            <select name="partnerStatus">
              ${["active", "inactive", "suspended", "pending_review"].map((s) => `<option value="${s}" ${partner?.partnerStatus === s ? "selected" : ""}>${s}</option>`).join("")}
            </select>
          </div>
          <div class="pz-fg"><label>Referral Source</label><input name="referralSource" value="${esc(partner?.referralSource || "direct")}"></div>
          <div class="pz-fg"><label>Logistics Rate (optional %)</label><input name="divLogisticsPct" type="number" step="0.1" min="0" max="100" value="${esc(cfg.divisionRates?.logistics?.type === "percentage" ? cfg.divisionRates.logistics.value : "")}" placeholder="Leave blank for default"></div>
          <div class="pz-fg"><label>Home Services Rate (optional ₹ fixed)</label><input name="divHomeFixed" type="number" min="0" value="${esc(cfg.divisionRates?.home_services?.type === "fixed" ? cfg.divisionRates.home_services.value : "")}" placeholder="Leave blank for default"></div>
          <div class="pz-fg"><label>Digital Rate (optional %)</label><input name="divDigitalPct" type="number" step="0.1" min="0" max="100" value="${esc(cfg.divisionRates?.digital?.type === "percentage" ? cfg.divisionRates.digital.value : "")}" placeholder="Leave blank for default"></div>
          <div class="pz-fg" style="grid-column:1/-1"><label>Internal Notes</label><textarea name="notes" rows="2">${esc(partner?.notes || "")}</textarea></div>
        </div>
        ${!isEdit ? `<label style="display:flex;align-items:center;gap:8px;margin-top:10px;font-size:.86rem"><input type="checkbox" name="createPortalLogin" checked> Auto-create Partner Portal login if email is provided (generates one-time password link)</label>` : ""}
        <div id="pzPartnerModalMsg" style="margin-top:10px;font-size:.86rem"></div>
        <div style="display:flex;justify-content:flex-end;gap:10px;margin-top:14px">
          <button type="button" class="pz-btn-sec" onclick="window.PZPartnerMgr.closeModal()">Cancel</button>
          <button type="submit" class="pz-btn-create">${isEdit ? "Save Changes" : "Create Partner &amp; Generate ID"}</button>
        </div>
      </form>
    </div>`;
    document.body.appendChild(m);

    document.getElementById("pzPartnerForm").addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const fd = new FormData(ev.target);
      const divisionRates = {};
      if (fd.get("divLogisticsPct") !== "") divisionRates.logistics = { type: "percentage", value: Number(fd.get("divLogisticsPct")) };
      if (fd.get("divHomeFixed") !== "") divisionRates.home_services = { type: "fixed", value: Number(fd.get("divHomeFixed")) };
      if (fd.get("divDigitalPct") !== "") divisionRates.digital = { type: "percentage", value: Number(fd.get("divDigitalPct")) };

      const payload = {
        ownerName: fd.get("ownerName"),
        phone: fd.get("phone"),
        altPhone: fd.get("altPhone"),
        email: fd.get("email"),
        businessName: fd.get("businessName"),
        partnerCategory: fd.get("partnerCategory"),
        city: fd.get("city"),
        state: fd.get("state"),
        address: fd.get("address"),
        gstNumber: fd.get("gstNumber"),
        panNumber: fd.get("panNumber"),
        bankDetails: {
          accountHolderName: fd.get("accHolder"),
          accountNumber: fd.get("accNumber"),
          ifsc: fd.get("ifsc"),
          upiId: fd.get("upiId")
        },
        referralSource: fd.get("referralSource"),
        agreementStatus: fd.get("agreementStatus"),
        partnerStatus: fd.get("partnerStatus"),
        notes: fd.get("notes"),
        commissionConfig: {
          type: fd.get("commissionType"),
          percentage: Number(fd.get("commissionPct") || 0),
          fixedAmount: Number(fd.get("commissionFixed") || 0),
          divisionRates
        }
      };

      const msgEl = document.getElementById("pzPartnerModalMsg");
      msgEl.innerHTML = "Saving…";
      try {
        if (isEdit) {
          payload.partnerDocId = partner.partnerDocId || partner.id;
          await callFn("adminUpdatePartner", payload);
          notify("✅ Partner updated");
          closeModal();
          await refreshAll();
        } else {
          payload.createPortalLogin = !!fd.get("createPortalLogin");
          const created = await callFn("adminCreatePartner", payload);
          notify(`✅ Created Partner ${created.partnerId}`);
          if (created.setPasswordLink) {
            msgEl.innerHTML = `<div style="background:#ecfdf5;border:1px solid #a7f3d0;padding:10px;border-radius:8px">
              <b>Partner ID:</b> <span class="pz-id-pill">${esc(created.partnerId)}</span><br>
              <b>Portal Password Link:</b> <code style="word-break:break-all">${esc(created.setPasswordLink)}</code><br>
              <button type="button" class="pz-btn-sec" style="margin-top:6px" onclick="navigator.clipboard.writeText(${esc(JSON.stringify(created.setPasswordLink))})">Copy Link</button>
            </div>`;
            await refreshAll();
          } else {
            closeModal();
            await refreshAll();
          }
        }
      } catch (err) {
        msgEl.innerHTML = `<span style="color:#B42318">❌ ${esc(err.message)}</span>`;
      }
    });
  }

  function openCategoriesModal() {
    closeModal();
    const m = document.createElement("div");
    m.id = "pzPmModal";
    m.className = "pz-modal-backdrop";
    m.innerHTML = `<div class="pz-modal-box" style="max-width:520px">
      <div class="pz-modal-hdr"><h3 style="margin:0">🏷️ Partner Categories</h3><button type="button" class="pz-btn-sec" onclick="window.PZPartnerMgr.closeModal()">✕ Close</button></div>
      <form id="pzCatForm" style="display:flex;gap:8px;margin-bottom:14px">
        <input id="pzNewCatLabel" required placeholder="Add new category (e.g. Interior Designer)" style="flex:1;padding:9px;border:1px solid var(--border);border-radius:8px">
        <button type="submit" class="pz-btn-create">Add</button>
      </form>
      <div id="pzCatList" style="display:flex;flex-direction:column;gap:6px">
        ${state.categories.map((c) => `<div style="display:flex;justify-content:space-between;align-items:center;padding:8px 10px;border:1px solid var(--border);border-radius:8px">
          <span><b>${esc(c.label)}</b> <small style="color:var(--text-muted)">(${esc(c.id)})</small></span>
          <span style="font-size:.8rem;color:${c.active !== false ? "#0E6B3E" : "#B42318"}">${c.active !== false ? "Active" : "Inactive"}</span>
        </div>`).join("")}
      </div>
    </div>`;
    document.body.appendChild(m);
    document.getElementById("pzCatForm").addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const label = document.getElementById("pzNewCatLabel").value.trim();
      if (!label) return;
      try {
        const res = await callFn("adminManagePartnerCategories", { op: "upsert", category: { label, active: true } });
        state.categories = res.categories || [];
        notify("✅ Category added");
        openCategoriesModal();
      } catch (e) { notify("❌ " + e.message); }
    });
  }

  function openPayoutModal(partnerDocId) {
    closeModal();
    const partner = state.partners.find((p) => (p.partnerDocId || p.id) === partnerDocId);
    if (!partner) return;
    const m = document.createElement("div");
    m.id = "pzPmModal";
    m.className = "pz-modal-backdrop";
    m.innerHTML = `<div class="pz-modal-box" style="max-width:520px">
      <div class="pz-modal-hdr"><h3 style="margin:0">💸 Record Payout · ${esc(partner.partnerId || partnerDocId)}</h3><button type="button" class="pz-btn-sec" onclick="window.PZPartnerMgr.closeModal()">✕ Close</button></div>
      <div style="font-size:.86rem;margin-bottom:12px">Payable Balance: <b>${rup(partner.commissionPayable)}</b> · Pending: <b>${rup(partner.commissionPending)}</b></div>
      <form id="pzPayoutForm">
        <div class="pz-fgrid">
          <div class="pz-fg"><label>Payout Amount (₹) *</label><input name="amount" type="number" min="1" required value="${esc(Math.max(0, Math.round(num(partner.commissionPayable))))}"></div>
          <div class="pz-fg"><label>Payment Method</label>
            <select name="paymentMethod"><option value="upi">UPI</option><option value="neft">NEFT / IMPS</option><option value="bank_transfer">Bank Transfer</option><option value="cash">Cash</option></select>
          </div>
          <div class="pz-fg"><label>Payment Reference / UTR *</label><input name="paymentReference" required placeholder="UTR1234567890"></div>
          <div class="pz-fg"><label>Paid Date</label><input name="paidAt" type="date" value="${new Date(Date.now() + 5.5 * 3600000).toISOString().slice(0, 10)}"></div>
          <div class="pz-fg" style="grid-column:1/-1"><label>Notes</label><textarea name="notes" rows="2" placeholder="Optional settlement note"></textarea></div>
        </div>
        <div style="display:flex;justify-content:flex-end;gap:10px;margin-top:14px">
          <button type="button" class="pz-btn-sec" onclick="window.PZPartnerMgr.closeModal()">Cancel</button>
          <button type="submit" class="pz-btn-create">Record Payout</button>
        </div>
      </form>
    </div>`;
    document.body.appendChild(m);
    const payoutReqId = "payout_" + Date.now() + "_" + Math.random().toString(36).slice(2, 8);
    document.getElementById("pzPayoutForm").addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const fd = new FormData(ev.target);
      const btn = ev.target.querySelector('button[type="submit"]');
      if (btn) btn.disabled = true;
      try {
        await callFn("adminRecordPartnerPayout", {
          partnerDocId,
          requestId: payoutReqId,
          amount: Number(fd.get("amount")),
          paymentMethod: fd.get("paymentMethod"),
          paymentReference: fd.get("paymentReference"),
          paidAt: fd.get("paidAt"),
          notes: fd.get("notes")
        });
        notify("✅ Partner payout recorded");
        closeModal();
        await refreshAll();
      } catch (e) {
        if (btn) btn.disabled = false;
        notify("❌ " + e.message);
      }
    });
  }

  window.PZPartnerMgr = {
    refresh: refreshAll,
    setTab: async function (tab) {
      state.activeSubTab = tab;
      renderShell();
      if (tab === "commissions") await loadCommissionBookings();
    },
    filterDir: renderDirectory,
    openCreateModal,
    openEditModal,
    openCategoriesModal,
    openPayoutModal,
    closeModal,
    commAction
  };
})();
