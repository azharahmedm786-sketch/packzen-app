/**
 * PackZen 3.0 — Admin Internal Booking Manager (Unified 3-Division Operations)
 * Mounts cleanly inside #sectionBookings in admin.html.
 */
(function () {
  "use strict";

  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[c]));
  const num = (v) => { const n = Number(v); return isFinite(n) ? n : 0; };
  const rup = (n) => "₹" + Math.round(num(n)).toLocaleString("en-IN");

  function csvCell(v) {
    let str = String(v == null ? "" : v);
    if (/^[=+\-@\t\r]/.test(str)) str = "'" + str;
    return '"' + str.replace(/"/g, '""') + '"';
  }

  function callFn(name, data) {
    if (!window._firebase || !window._firebase.app) return Promise.reject(new Error("Firebase not initialized"));
    return window._firebase.app.functions("asia-south1").httpsCallable(name)(data || {}).then((r) => r.data);
  }

  function notify(msg) {
    if (typeof window.toast === "function") window.toast(msg);
    else alert(msg);
  }

  const STATUS_LIST = [
    ["enquiry", "Enquiry"],
    ["quotation_sent", "Quotation Sent"],
    ["follow_up_required", "Follow-up Required"],
    ["pending_confirmation", "Pending Confirmation"],
    ["confirmed", "Confirmed"],
    ["advance_pending", "Advance Pending"],
    ["advance_received", "Advance Received"],
    ["scheduled", "Scheduled"],
    ["packing_in_progress", "Packing in Progress"],
    ["pickup_completed", "Pickup Completed"],
    ["in_transit", "In Transit"],
    ["delivered", "Delivered"],
    ["completed", "Completed"],
    ["cancelled", "Cancelled"],
    ["rejected", "Rejected"],
    ["not_converted", "Not Converted"],
    ["on_hold", "On Hold"]
  ];

  const ATTRIBUTION_LIST = [
    ["direct_packzen", "Direct PackZen booking"],
    ["website_enquiry", "Website enquiry"],
    ["whatsapp_enquiry", "WhatsApp enquiry"],
    ["phone_enquiry", "Phone enquiry"],
    ["instagram_enquiry", "Instagram enquiry"],
    ["google_enquiry", "Google enquiry"],
    ["referral_booking", "Referral booking"],
    ["partner_booking", "Partner booking"],
    ["existing_customer", "Existing customer"],
    ["other", "Other"]
  ];

  const state = {
    view: "table", // table | kanban | calendar
    kpis: null,
    bookings: [],
    partners: [],
    filters: {
      query: "", division: "all", status: "all", partnerId: "",
      vendor: "", paymentStatus: "all", serviceType: "", dateFrom: "", dateTo: "", historicalFilter: "all"
    }
  };

  function ensureStyles() {
    if (document.getElementById("pzIbStyles")) return;
    const style = document.createElement("style");
    style.id = "pzIbStyles";
    style.textContent = `
      .pz-ib-kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(145px,1fr));gap:10px;margin-bottom:14px}
      .pz-ib-kpi{background:var(--card-bg,#fff);border:1px solid var(--border,#e2e8f0);border-radius:12px;padding:10px 12px}
      .pz-ib-kpi b{display:block;font-size:1.15rem;color:var(--text,#0f172a)}
      .pz-ib-kpi span{font-size:.76rem;color:var(--text-muted,#64748b);font-weight:700}
      .pz-ib-bar{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:12px}
      .pz-ib-bar input,.pz-ib-bar select,.pz-modal-box input,.pz-modal-box select,.pz-modal-box textarea{padding:7px 9px;border:1px solid var(--border,#cbd5e1);border-radius:8px;font-size:.82rem;background:#fff;color:#0f172a;max-width:100%;box-sizing:border-box}
      .pz-ib-views{display:flex;gap:6px;flex-wrap:wrap}
      .pz-ib-vbtn{padding:7px 12px;border-radius:8px;border:1px solid var(--border,#cbd5e1);background:#fff;font-weight:700;font-size:.8rem;cursor:pointer}
      .pz-ib-vbtn.active{background:#0E6B3E;color:#fff;border-color:#0E6B3E}
      .pz-kanban{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:10px}
      .pz-kcol{background:#f8fafc;border:1px solid var(--border,#e2e8f0);border-radius:12px;padding:10px;min-height:180px}
      .pz-kcol h4{margin:0 0 8px;font-size:.84rem;text-transform:uppercase;letter-spacing:.03em;color:#0E6B3E}
      .pz-kcard{background:#fff;border:1px solid #e2e8f0;border-radius:10px;padding:9px;margin-bottom:8px;cursor:pointer;font-size:.82rem}
      .pz-kcard:hover{border-color:#0E6B3E}
      .pz-pill{display:inline-block;padding:2px 7px;border-radius:999px;font-size:.74rem;font-weight:700;background:#eef2ff;color:#3730a3}
      .pz-item-row{display:grid;grid-template-columns:2fr 70px 105px 95px 34px;gap:6px;align-items:center;margin-bottom:6px}
      @media(max-width:640px){.pz-item-row{grid-template-columns:1fr 64px 86px 32px}.pz-item-total{display:none}.pz-ib-bar input,.pz-ib-bar select{flex:1 1 100%!important;width:100%!important}}
    `;
    document.head.appendChild(style);
  }

  function mountHost() {
    ensureStyles();
    const sec = document.getElementById("sectionBookings");
    if (!sec) return null;
    let host = document.getElementById("pzInternalBookingHost");
    if (!host) {
      host = document.createElement("div");
      host.id = "pzInternalBookingHost";
      host.className = "table-card";
      host.style.cssText = "padding:16px;margin-bottom:16px";
      sec.insertBefore(host, sec.firstChild);
    }
    return host;
  }

  function injectTopbarCTA() {
    const topRight = document.querySelector(".topbar-right");
    if (topRight && !document.getElementById("pzTopCreateBookingBtn")) {
      const b = document.createElement("button");
      b.id = "pzTopCreateBookingBtn";
      b.type = "button";
      b.className = "pz-btn-create";
      b.style.cssText = "padding:7px 13px;font-size:.82rem";
      b.textContent = "+ CREATE NEW BOOKING";
      b.onclick = () => openBookingModal(null);
      topRight.insertBefore(b, topRight.firstChild);
    }
  }

  async function refreshDashboard() {
    const host = mountHost();
    if (!host) return;
    injectTopbarCTA();
    try {
      const [dash, pRes] = await Promise.all([
        callFn("adminGetInternalBookingDashboard", state.filters),
        callFn("adminListPartners", {}).catch(() => ({ partners: [] }))
      ]);
      state.kpis = dash.kpis || {};
      state.bookings = dash.bookings || [];
      state.partners = pRes.partners || [];
      renderDashboard();
    } catch (e) {
      host.innerHTML = `<div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px">
        <strong style="font-size:1.08rem">📋 Internal Booking Manager</strong>
        <button type="button" class="pz-btn-create" onclick="window.PZBookingMgr.openCreate()">+ CREATE NEW BOOKING</button>
      </div><div class="empty-td">Loading internal dashboard… (${esc(e.message)})</div>`;
    }
  }

  function renderDashboard() {
    const host = mountHost();
    if (!host) return;
    const k = state.kpis || {};

    host.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:14px">
        <div>
          <div style="font-size:1.12rem;font-weight:800">📋 Internal Booking Manager (Logistics · Home Services · Digital)</div>
          <div style="font-size:.82rem;color:var(--text-muted)">Create manual &amp; historical bookings, edit items/prices, attribute Partner IDs, track payments &amp; P&amp;L</div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button type="button" class="pz-btn-sec" onclick="window.PZBookingMgr.exportCSV('csv')">⬇ CSV</button>
          <button type="button" class="pz-btn-sec" onclick="window.PZBookingMgr.exportCSV('xls')">⬇ Excel</button>
          <button type="button" class="pz-btn-sec" onclick="window.PZBookingMgr.printReport()">🖨️ Print Report</button>
          <button type="button" class="pz-btn-sec" onclick="window.PZBookingMgr.refresh()">↻ Sync</button>
          <button type="button" class="pz-btn-create" id="btnCreateInternalBooking" onclick="window.PZBookingMgr.openCreate()">+ CREATE NEW BOOKING</button>
        </div>
      </div>

      <div class="pz-ib-kpis">
        <div class="pz-ib-kpi"><span>Total Bookings</span><b>${num(k.totalBookings)}</b></div>
        <div class="pz-ib-kpi"><span>Today / Upcoming</span><b>${num(k.todaysBookings)} / ${num(k.upcomingBookings)}</b></div>
        <div class="pz-ib-kpi"><span>Completed</span><b style="color:#0E6B3E">${num(k.completedBookings)}</b></div>
        <div class="pz-ib-kpi"><span>Pending / Pipeline</span><b>${num(k.pendingBookings)}</b></div>
        <div class="pz-ib-kpi"><span>Cancelled / Rejected / NC</span><b style="color:#B42318">${num(k.cancelledBookings)} / ${num(k.rejectedBookings)} / ${num(k.notConvertedBookings)}</b></div>
        <div class="pz-ib-kpi"><span>Total Booking Value</span><b>${rup(k.totalBookingValue)}</b></div>
        <div class="pz-ib-kpi"><span>Total Advance Collected</span><b style="color:#0E6B3E">${rup(k.totalAdvanceCollected)}</b></div>
        <div class="pz-ib-kpi"><span>Outstanding Balances</span><b style="color:#C2410C">${rup(k.outstandingBalances)}</b></div>
        ${k.totalVendorCosts !== null ? `<div class="pz-ib-kpi"><span>Vendor Costs</span><b>${rup(k.totalVendorCosts)}</b></div>` : ""}
        <div class="pz-ib-kpi"><span>Total Commission</span><b>${rup(k.totalCommission)}</b></div>
        ${k.actualBusinessProfit !== null ? `<div class="pz-ib-kpi"><span>Actual Business Profit</span><b style="color:#0E6B3E">${rup(k.actualBusinessProfit)}</b></div>` : ""}
      </div>

      <div class="pz-ib-bar">
        <input type="search" id="ibFQuery" value="${esc(state.filters.query)}" placeholder="Search Booking ID, name, mobile, partner ID..." oninput="window.PZBookingMgr.setFilter('query',this.value)" style="flex:1;min-width:200px">
        <select onchange="window.PZBookingMgr.setFilter('division',this.value)">
          <option value="all">All Divisions</option>
          <option value="logistics" ${state.filters.division === "logistics" ? "selected" : ""}>Logistics</option>
          <option value="home_services" ${state.filters.division === "home_services" ? "selected" : ""}>Home Services</option>
          <option value="digital" ${state.filters.division === "digital" ? "selected" : ""}>Digital</option>
        </select>
        <select onchange="window.PZBookingMgr.setFilter('status',this.value)">
          <option value="all">All Statuses</option>
          ${STATUS_LIST.map(([id, lbl]) => `<option value="${esc(id)}" ${state.filters.status === id ? "selected" : ""}>${esc(lbl)}</option>`).join("")}
        </select>
        <select onchange="window.PZBookingMgr.setFilter('paymentStatus',this.value)">
          <option value="all">All Payments</option>
          <option value="paid" ${state.filters.paymentStatus === "paid" ? "selected" : ""}>Paid</option>
          <option value="partial" ${state.filters.paymentStatus === "partial" ? "selected" : ""}>Partial</option>
          <option value="unpaid" ${state.filters.paymentStatus === "unpaid" ? "selected" : ""}>Unpaid</option>
        </select>
        <input type="text" value="${esc(state.filters.partnerId)}" placeholder="Partner ID (PZP-...)" onchange="window.PZBookingMgr.setFilter('partnerId',this.value)" style="width:140px">
        <input type="date" value="${esc(state.filters.dateFrom)}" title="From Date" onchange="window.PZBookingMgr.setFilter('dateFrom',this.value)">
        <input type="date" value="${esc(state.filters.dateTo)}" title="To Date" onchange="window.PZBookingMgr.setFilter('dateTo',this.value)">
        <select onchange="window.PZBookingMgr.setFilter('historicalFilter',this.value)">
          <option value="all" ${state.filters.historicalFilter === "all" ? "selected" : ""}>Live + Historical</option>
          <option value="live" ${state.filters.historicalFilter === "live" ? "selected" : ""}>Live Only</option>
          <option value="historical" ${state.filters.historicalFilter === "historical" ? "selected" : ""}>Historical Only</option>
        </select>
      </div>

      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;flex-wrap:wrap;gap:8px">
        <div class="pz-ib-views">
          <button type="button" class="pz-ib-vbtn ${state.view === "table" ? "active" : ""}" onclick="window.PZBookingMgr.setView('table')">📋 Table View</button>
          <button type="button" class="pz-ib-vbtn ${state.view === "kanban" ? "active" : ""}" onclick="window.PZBookingMgr.setView('kanban')">🗂️ Kanban View</button>
          <button type="button" class="pz-ib-vbtn ${state.view === "calendar" ? "active" : ""}" onclick="window.PZBookingMgr.setView('calendar')">📅 Calendar View</button>
        </div>
        <div style="font-size:.82rem;color:var(--text-muted)">Showing <b>${state.bookings.length}</b> bookings</div>
      </div>

      <div id="pzIbViewContainer"></div>
    `;

    const c = document.getElementById("pzIbViewContainer");
    if (state.view === "table") renderTableView(c);
    else if (state.view === "kanban") renderKanbanView(c);
    else renderCalendarView(c);
  }

  function renderTableView(box) {
    if (!state.bookings.length) {
      box.innerHTML = `<div class="empty-td">No bookings match your filters. Click <b>+ CREATE NEW BOOKING</b> to record a booking manually.</div>`;
      return;
    }
    box.innerHTML = `<div style="overflow-x:auto"><table>
      <thead><tr><th>Ref / Date</th><th>Customer</th><th>Division / Service</th><th>Partner</th><th>Agreed / Balance</th><th>Status</th><th>Action</th></tr></thead>
      <tbody>
        ${state.bookings.slice(0, 200).map((b) => {
          const val = window.PZM ? window.PZM.value(b) : num(b.finalAgreedAmount ?? b.total);
          const paid = window.PZM ? window.PZM.paid(b) : num(b.paid);
          const bal = Math.max(0, val - paid);
          return `<tr>
            <td><b>${esc(b.bookingRef || b.id.slice(0, 8))}</b>${b.isHistorical ? ' <span class="pz-pill" style="background:#fef3c7;color:#92400e">HIST</span>' : ""}<br><small>${esc(b.date || "—")}</small></td>
            <td><b>${esc(b.customerName || "—")}</b><br><small>${esc(b.phone || "")}</small></td>
            <td><b>${esc(b.division || "logistics")}</b><br><small>${esc(b.serviceType || b.moveType || "—")}</small></td>
            <td>${b.partnerId ? `<span class="pz-id-pill">${esc(b.partnerId)}</span><br><small>${esc(b.partnerName || "")}</small>` : "—"}</td>
            <td><b>${rup(val)}</b><br><small>Paid ${rup(paid)} · Bal ${rup(bal)}</small></td>
            <td><span class="pz-pill">${esc(b.status || "pending")}</span></td>
            <td style="white-space:nowrap">
              <button type="button" class="pz-btn-sec" onclick="window.PZBookingMgr.openDetail('${esc(b.id)}')">Manage</button>
              <button type="button" class="pz-btn-sec" onclick="window.PZBookingMgr.openQuotation('${esc(b.id)}')" title="Generate PDF Quotation">📄 Quote</button>
            </td>
          </tr>`;
        }).join("")}
      </tbody>
    </table></div>`;
  }

  function renderKanbanView(box) {
    const groups = [
      { title: "Pipeline / Quotes", statuses: ["enquiry", "quotation_sent", "follow_up_required", "pending_confirmation", "pending", "quote"] },
      { title: "Confirmed & Scheduled", statuses: ["confirmed", "advance_pending", "advance_received", "scheduled", "assigned", "accepted"] },
      { title: "In Execution", statuses: ["packing_in_progress", "pickup_completed", "in_transit", "on_the_way", "arrived", "in_progress"] },
      { title: "Completed", statuses: ["delivered", "completed"] },
      { title: "Hold / Closed Lost", statuses: ["on_hold", "cancelled", "rejected", "not_converted"] }
    ];
    box.innerHTML = `<div class="pz-kanban">
      ${groups.map((g) => {
        const cards = state.bookings.filter((b) => g.statuses.includes(String(b.status || "").toLowerCase()));
        return `<div class="pz-kcol">
          <h4>${esc(g.title)} (${cards.length})</h4>
          ${cards.slice(0, 40).map((b) => `<div class="pz-kcard" onclick="window.PZBookingMgr.openDetail('${esc(b.id)}')">
            <div style="display:flex;justify-content:space-between"><b>${esc(b.bookingRef || b.id.slice(0, 6))}</b><span>${rup(b.finalAgreedAmount ?? b.total)}</span></div>
            <div>${esc(b.customerName || "—")} · ${esc(b.division || "")}</div>
            <small style="color:var(--text-muted)">${esc(b.date || "")} · ${esc(b.status || "")}</small>
          </div>`).join("") || `<div style="font-size:.8rem;color:var(--text-muted)">Empty</div>`}
        </div>`;
      }).join("")}
    </div>`;
  }

  function renderCalendarView(box) {
    const byDate = {};
    state.bookings.forEach((b) => {
      const d = b.date || "Unscheduled";
      if (!byDate[d]) byDate[d] = [];
      byDate[d].push(b);
    });
    const dates = Object.keys(byDate).sort().reverse().slice(0, 45);
    box.innerHTML = dates.length ? dates.map((dt) => `<div style="border:1px solid var(--border);border-radius:10px;padding:10px;margin-bottom:8px">
      <div style="font-weight:800;margin-bottom:6px">📅 ${esc(dt)} (${byDate[dt].length})</div>
      <div style="display:flex;flex-wrap:wrap;gap:8px">
        ${byDate[dt].map((b) => `<button type="button" class="pz-btn-sec" onclick="window.PZBookingMgr.openDetail('${esc(b.id)}')">
          <b>${esc(b.bookingRef || b.id.slice(0, 6))}</b> · ${esc(b.customerName || "")} (${esc(b.status || "")}) · ${rup(b.finalAgreedAmount ?? b.total)}
        </button>`).join("")}
      </div>
    </div>`).join("") : `<div class="empty-td">No dated bookings found.</div>`;
  }

  function exportCSV(fmt) {
    const hdr = ["BookingRef", "Date", "Historical", "Division", "Service", "Customer", "Phone", "Status", "Attribution", "PartnerId", "AgreedAmount", "Paid", "BalanceDue", "VendorCost", "Commission", "ActualProfit"];
    const lines = [hdr.map(csvCell).join(",")];
    state.bookings.forEach((b) => {
      const val = window.PZM ? window.PZM.value(b) : num(b.finalAgreedAmount ?? b.total);
      const paid = window.PZM ? window.PZM.paid(b) : num(b.paid);
      const bal = Math.max(0, val - paid);
      lines.push([
        b.bookingRef || b.id, b.date || "", b.isHistorical ? "Yes" : "No", b.division || "logistics",
        b.serviceType || b.moveType || "", b.customerName || "", b.phone || "", b.status || "",
        b.attributionSource || b.source || "", b.partnerId || "", val, paid, bal,
        b.vendorCost ?? "", b.commissionAmount ?? 0, b.actualProfit ?? ""
      ].map(csvCell).join(","));
    });
    const blob = new Blob(["\uFEFF" + lines.join("\n")], { type: fmt === "xls" ? "application/vnd.ms-excel;charset=utf-8" : "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `packzen-internal-bookings-${new Date().toISOString().slice(0, 10)}.${fmt === "xls" ? "xls" : "csv"}`;
    a.click();
  }

  function attachPlacesAutocomplete(el) {
    try {
      if (window.google && google.maps && google.maps.places && el) {
        new google.maps.places.Autocomplete(el, { componentRestrictions: { country: "in" } });
      }
    } catch (_) {}
  }

  function openBookingModal(existing) {
    const old = document.getElementById("pzIbModal");
    if (old) old.remove();
    const b = existing || {};
    const isEdit = !!b.id;
    const today = new Date(Date.now() + 5.5 * 3600000).toISOString().slice(0, 10);
    const items = Array.isArray(b.items) && b.items.length ? b.items : [{ name: "", qty: 1, unitPrice: 0 }];

    const m = document.createElement("div");
    m.id = "pzIbModal";
    m.className = "pz-modal-backdrop";
    m.innerHTML = `<div class="pz-modal-box">
      <div class="pz-modal-hdr">
        <h3 style="margin:0">${isEdit ? `Edit Booking · ${esc(b.bookingRef || b.id)}` : "+ Create New Booking"}</h3>
        <button type="button" class="pz-btn-sec" onclick="document.getElementById('pzIbModal').remove()">✕ Close</button>
      </div>
      <form id="pzIbForm">
        ${!isEdit ? `<div style="background:#f8fafc;border:1px solid #cbd5e1;border-radius:10px;padding:10px;margin-bottom:12px">
          <div style="font-size:.82rem;font-weight:700;margin-bottom:6px">🔎 Existing Customer Lookup</div>
          <div style="display:flex;gap:8px">
            <input id="ibCustSearch" placeholder="Search name or 10-digit mobile..." style="flex:1;padding:7px 9px;border:1px solid #cbd5e1;border-radius:8px">
            <button type="button" class="pz-btn-sec" id="ibCustSearchBtn">Search</button>
          </div>
          <div id="ibCustSearchResults" style="margin-top:6px;display:flex;flex-wrap:wrap;gap:6px"></div>
        </div>` : ""}

        <div class="pz-sec-lbl">1. Customer Information</div>
        <input type="hidden" name="customerUid" value="${esc(b.customerUid || "")}">
        <input type="hidden" name="leadId" value="${esc(b.leadId || "")}">
        <div class="pz-fgrid">
          <div class="pz-fg"><label>Customer Name *</label><input name="customerName" required value="${esc(b.customerName || "")}"></div>
          <div class="pz-fg"><label>Mobile Number *</label><input name="phone" required value="${esc(b.phone || "")}"></div>
          <div class="pz-fg"><label>Alternate Number</label><input name="altPhone" value="${esc(b.altPhone || "")}"></div>
          <div class="pz-fg"><label>Email</label><input name="email" type="email" value="${esc(b.email || "")}"></div>
          <div class="pz-fg"><label>Customer Address</label><input name="customerAddress" value="${esc(b.customerAddress || "")}"></div>
          <div class="pz-fg"><label>Customer Notes</label><input name="customerNotes" value="${esc(b.customerNotes || "")}"></div>
        </div>

        <div class="pz-sec-lbl">2. Service, Division &amp; Logistics Details</div>
        <div class="pz-fgrid">
          <div class="pz-fg"><label>Division</label>
            <select name="division">
              <option value="logistics" ${b.division === "logistics" ? "selected" : ""}>PackZen Logistics</option>
              <option value="home_services" ${b.division === "home_services" ? "selected" : ""}>PackZen Home Services</option>
              <option value="digital" ${b.division === "digital" ? "selected" : ""}>PackZen Digital</option>
            </select>
          </div>
          <div class="pz-fg"><label>Service Category</label><input name="serviceCategory" value="${esc(b.serviceCategory || "")}" placeholder="e.g. house_shifting / ac_service / website"></div>
          <div class="pz-fg"><label>Service Type</label><input name="serviceType" value="${esc(b.serviceType || b.moveType || "")}" placeholder="e.g. 2BHK / Foam-jet / Business Site"></div>
          <div class="pz-fg"><label>Booking Status</label>
            <select name="status">${STATUS_LIST.map(([id, lbl]) => `<option value="${esc(id)}" ${(b.status || "confirmed") === id ? "selected" : ""}>${esc(lbl)}</option>`).join("")}</select>
          </div>
          <div class="pz-fg"><label>Pickup / Service Date</label><input name="date" type="date" value="${esc(b.date || today)}"></div>
          <div class="pz-fg"><label>Preferred Time</label><input name="shiftTime" value="${esc(b.shiftTime || "09:00 AM")}"></div>
          <div class="pz-fg"><label>Drop Date (if applicable)</label><input name="dropDate" type="date" value="${esc(b.dropDate || "")}"></div>
          <div class="pz-fg"><label>Vehicle / Appliance / Tier</label><input name="vehicle" value="${esc(b.vehicle || "")}" placeholder="e.g. 17 ft truck / Split AC"></div>
          <div class="pz-fg"><label>Pickup / Service Address</label><input id="ibPickupInput" name="pickup" value="${esc(b.pickup || "")}"></div>
          <div class="pz-fg"><label>Drop Address</label><input id="ibDropInput" name="drop" value="${esc(b.drop || "")}"></div>
          <div class="pz-fg"><label>Property Type</label><input name="propertyType" value="${esc(b.propertyType || b.house || "")}" placeholder="e.g. 2BHK Apartment"></div>
          <div class="pz-fg"><label>Distance (km)</label><input name="distanceKm" type="number" min="0" step="0.5" value="${esc(b.distance ?? 0)}"></div>
          <div class="pz-fg"><label>Pickup Floor</label><input name="pickupFloor" type="number" min="0" value="${esc(b.pickupFloor ?? 0)}"></div>
          <div class="pz-fg"><label>Drop Floor</label><input name="dropFloor" type="number" min="0" value="${esc(b.dropFloor ?? 0)}"></div>
          <div class="pz-fg" style="grid-column:1/-1"><label>Service Description &amp; Instructions</label><textarea name="description" rows="2">${esc(b.description || b.remarks || "")}</textarea></div>
        </div>
        ${!isEdit ? `<label style="display:flex;align-items:center;gap:8px;margin-top:8px;font-size:.84rem;background:#fef3c7;padding:8px 10px;border-radius:8px"><input type="checkbox" name="isHistorical"> Historical Booking — enter with its original past date without creating a new lead or sending live customer notifications.</label>` : ""}

        <div class="pz-sec-lbl">3. Custom Item Management</div>
        <div id="ibItemsWrap"></div>
        <button type="button" class="pz-btn-sec" id="ibAddItemBtn" style="margin-bottom:10px">+ Add Custom Item</button>
        <div class="pz-fgrid">
          <div class="pz-fg"><label>Packing Charges (₹)</label><input class="ib-calc" name="packingCharges" type="number" min="0" value="${esc(b.packingCharges ?? 0)}"></div>
          <div class="pz-fg"><label>Labour Charges (₹)</label><input class="ib-calc" name="labourCharges" type="number" min="0" value="${esc(b.labourCharges ?? 0)}"></div>
          <div class="pz-fg"><label>Transport Charges (₹)</label><input class="ib-calc" name="transportationCharges" type="number" min="0" value="${esc(b.transportationCharges ?? 0)}"></div>
          <div class="pz-fg"><label>Misc Charges (₹)</label><input class="ib-calc" name="miscCharges" type="number" min="0" value="${esc(b.miscCharges ?? 0)}"></div>
          <div class="pz-fg"><label>Discount (₹)</label><input class="ib-calc" name="discount" type="number" min="0" value="${esc(b.discount ?? 0)}"></div>
          <div class="pz-fg"><label>Taxes / GST (₹)</label><input class="ib-calc" name="taxAmount" type="number" min="0" value="${esc(b.taxAmount ?? 0)}"></div>
        </div>

        <div class="pz-sec-lbl">4. Pricing, Partner Attribution &amp; Financials</div>
        <div class="pz-fgrid">
          <div class="pz-fg"><label>Total Quotation (auto-summed ₹)</label><input name="totalQuotation" id="ibQuoteTot" type="number" min="0" value="${esc(b.totalQuotation ?? b.originalTotal ?? 0)}"></div>
          <div class="pz-fg"><label>Final Agreed Amount (₹) *</label><input class="ib-profit" name="finalAgreedAmount" id="ibAgreed" type="number" min="0" value="${esc(b.finalAgreedAmount ?? b.total ?? 0)}"></div>
          ${!isEdit ? `<div class="pz-fg"><label>Advance Received (₹)</label><input name="advanceReceived" type="number" min="0" value="0"></div>
          <div class="pz-fg"><label>Payment Method</label><select name="paymentMethod"><option value="upi">UPI</option><option value="bank_transfer">Bank Transfer</option><option value="cash">Cash</option><option value="razorpay">Razorpay</option><option value="pay_later">Pay Later</option></select></div>
          <div class="pz-fg"><label>Payment Reference</label><input name="paymentReference" placeholder="UTR / Receipt #"></div>` : ""}
          <div class="pz-fg"><label>Booking Attribution Source</label>
            <select name="attributionSource">${ATTRIBUTION_LIST.map(([id, lbl]) => `<option value="${esc(id)}" ${b.attributionSource === id ? "selected" : ""}>${esc(lbl)}</option>`).join("")}</select>
          </div>
          <div class="pz-fg"><label>Attribute Partner ID</label>
            <select name="partnerId" class="ib-profit">
              <option value="">No Partner</option>
              ${state.partners.filter((p) => p.partnerId).map((p) => `<option value="${esc(p.partnerId)}" ${b.partnerId === p.partnerId ? "selected" : ""}>${esc(p.partnerId)} · ${esc(p.ownerName || p.businessName || "")}</option>`).join("")}
            </select>
          </div>
          <div class="pz-fg"><label>Assigned Vendor / Crew Name</label>
            <input name="vendorName" list="ibVendorList" value="${esc(b.vendorName || b.driverName || "")}" placeholder="Select or type vendor/driver">
            <datalist id="ibVendorList">
              ${state.partners.map((p) => `<option value="${esc(p.ownerName || p.businessName || "")}">${esc(p.partnerId || "")} · ${esc(p.partnerCategory || "")}</option>`).join("")}
            </datalist>
          </div>
          <div class="pz-fg"><label>Vendor Cost (₹)</label><input class="ib-profit" name="vendorCost" type="number" min="0" value="${esc(b.vendorCost ?? 0)}"></div>
          <div class="pz-fg"><label>Additional Expenses (₹)</label><input class="ib-profit" name="additionalExpenses" type="number" min="0" value="${esc(b.additionalExpenses ?? 0)}"></div>
          <div class="pz-fg"><label>Commission Override (optional ₹)</label><input class="ib-profit" name="commissionAmount" type="number" min="0" value="${esc(b.commissionAmount ?? "")}" placeholder="Auto-calculated from partner rule"></div>
          <div class="pz-fg" style="grid-column:1/-1">
            <label>Itemized Job / Vendor Expenses (optional — auto-sums Additional Expenses)</label>
            <div id="ibExpensesWrap"></div>
            <button type="button" class="pz-btn-sec" id="ibAddExpenseBtn" style="align-self:flex-start;margin-top:4px">+ Add Expense</button>
          </div>
          <div class="pz-fg" style="grid-column:1/-1"><label>Internal Notes</label><textarea name="internalNotes" rows="2">${esc(b.internalNotes || "")}</textarea></div>
          ${isEdit ? `<div class="pz-fg" style="grid-column:1/-1"><label>Audit Reason for Edit</label><input name="editReason" placeholder="Short summary of what changed"></div>` : ""}
        </div>

        <div id="ibLiveProfitPreview" style="margin-top:10px;padding:10px;background:#ecfdf5;border:1px solid #a7f3d0;border-radius:8px;font-size:.86rem"></div>
        <div id="ibFormMsg" style="margin-top:8px;font-size:.86rem"></div>
        <div style="display:flex;justify-content:flex-end;gap:10px;margin-top:14px">
          <button type="button" class="pz-btn-sec" onclick="document.getElementById('pzIbModal').remove()">Cancel</button>
          <button type="submit" class="pz-btn-create">${isEdit ? "Save Booking Updates" : "Save &amp; Create Booking"}</button>
        </div>
      </form>
    </div>`;
    document.body.appendChild(m);

    attachPlacesAutocomplete(document.getElementById("ibPickupInput"));
    attachPlacesAutocomplete(document.getElementById("ibDropInput"));

    const itemsWrap = document.getElementById("ibItemsWrap");
    function addRow(it = { name: "", qty: 1, unitPrice: 0 }) {
      const r = document.createElement("div");
      r.className = "pz-item-row";
      r.innerHTML = `
        <input class="it-name" placeholder="Item / Service Name" value="${esc(it.name || "")}" style="padding:7px;border:1px solid #cbd5e1;border-radius:6px">
        <input class="it-qty" type="number" min="0" step="1" value="${esc(it.qty ?? 1)}" style="padding:7px;border:1px solid #cbd5e1;border-radius:6px">
        <input class="it-price" type="number" min="0" value="${esc(it.unitPrice ?? 0)}" placeholder="Unit ₹" style="padding:7px;border:1px solid #cbd5e1;border-radius:6px">
        <span class="pz-item-total" style="font-size:.82rem;font-weight:700;text-align:right">${rup(num(it.qty ?? 1) * num(it.unitPrice ?? 0))}</span>
        <button type="button" class="pz-btn-sec" style="padding:4px 7px" title="Remove">✕</button>`;
      r.querySelector("button").onclick = () => { r.remove(); recalc(); };
      r.querySelectorAll("input").forEach((inp) => inp.addEventListener("input", recalc));
      itemsWrap.appendChild(r);
    }
    items.forEach(addRow);
    document.getElementById("ibAddItemBtn").onclick = () => addRow({ name: "", qty: 1, unitPrice: 0 });

    function readItems() {
      return Array.from(itemsWrap.querySelectorAll(".pz-item-row")).map((r) => {
        const name = r.querySelector(".it-name").value.trim();
        const qty = num(r.querySelector(".it-qty").value);
        const unitPrice = num(r.querySelector(".it-price").value);
        r.querySelector(".pz-item-total").textContent = rup(qty * unitPrice);
        return name ? { name, qty, unitPrice } : null;
      }).filter(Boolean);
    }

    const form = document.getElementById("pzIbForm");
    let agreedDirty = isEdit;
    form.elements.finalAgreedAmount.addEventListener("input", () => { agreedDirty = true; recalcProfit(); });

    function recalc() {
      const itList = readItems();
      const itSum = itList.reduce((s, x) => s + Math.round(x.qty * x.unitPrice), 0);
      const q = Math.max(0, itSum + num(form.elements.packingCharges.value) + num(form.elements.labourCharges.value)
        + num(form.elements.transportationCharges.value) + num(form.elements.miscCharges.value)
        - num(form.elements.discount.value) + num(form.elements.taxAmount.value));
      form.elements.totalQuotation.value = q;
      if (!agreedDirty) form.elements.finalAgreedAmount.value = q;
      recalcProfit();
    }
    function recalcProfit() {
      const agreed = num(form.elements.finalAgreedAmount.value);
      const vCost = num(form.elements.vendorCost.value);
      const exp = num(form.elements.additionalExpenses.value);
      const comm = num(form.elements.commissionAmount.value);
      const est = agreed - vCost - comm - exp;
      document.getElementById("ibLiveProfitPreview").innerHTML =
        `Agreed: <b>${rup(agreed)}</b> · Vendor Cost: <b>${rup(vCost)}</b> · Expenses: <b>${rup(exp)}</b> · Est. Net Profit (before auto-commission if blank): <b style="color:${est >= 0 ? "#0E6B3E" : "#B42318"}">${rup(est)}</b>`;
    }
    form.querySelectorAll(".ib-calc").forEach((el) => el.addEventListener("input", recalc));
    form.querySelectorAll(".ib-profit").forEach((el) => el.addEventListener("input", recalcProfit));

    const expWrap = document.getElementById("ibExpensesWrap");
    function addExpRow(ex = { label: "", category: "general", amount: 0 }) {
      if (!expWrap) return;
      const r = document.createElement("div");
      r.style.cssText = "display:grid;grid-template-columns:2fr 1fr 110px 34px;gap:6px;align-items:center;margin-bottom:6px";
      r.innerHTML = `<input class="ex-lbl" placeholder="Expense (e.g. Fuel, Helper, Toll)" value="${esc(ex.label || "")}">
        <select class="ex-cat"><option value="general" ${ex.category === "general" ? "selected" : ""}>General</option><option value="fuel" ${ex.category === "fuel" ? "selected" : ""}>Fuel / Toll</option><option value="material" ${ex.category === "material" ? "selected" : ""}>Material</option><option value="labour" ${ex.category === "labour" ? "selected" : ""}>Extra Labour</option></select>
        <input class="ex-amt" type="number" min="0" value="${esc(ex.amount ?? 0)}" placeholder="₹">
        <button type="button" class="pz-btn-sec" style="padding:4px 7px">✕</button>`;
      r.querySelector("button").onclick = () => { r.remove(); syncExp(); };
      r.querySelectorAll("input").forEach((i) => i.addEventListener("input", syncExp));
      expWrap.appendChild(r);
    }
    function readExpenses() {
      if (!expWrap) return [];
      return Array.from(expWrap.children).map((r) => ({
        label: r.querySelector(".ex-lbl").value.trim() || "Expense",
        category: r.querySelector(".ex-cat").value,
        amount: Math.max(0, num(r.querySelector(".ex-amt").value))
      })).filter((x) => x.amount > 0);
    }
    function syncExp() {
      const list = readExpenses();
      if (list.length) {
        form.elements.additionalExpenses.value = list.reduce((s, x) => s + Math.round(x.amount), 0);
      }
      recalcProfit();
    }
    if (Array.isArray(b.expenses)) b.expenses.forEach(addExpRow);
    const addExpBtn = document.getElementById("ibAddExpenseBtn");
    if (addExpBtn) addExpBtn.onclick = () => addExpRow({ label: "", category: "general", amount: 0 });
    recalcProfit();

    if (!isEdit) {
      document.getElementById("ibCustSearchBtn").onclick = async () => {
        const q = document.getElementById("ibCustSearch").value.trim();
        const box = document.getElementById("ibCustSearchResults");
        box.innerHTML = "Searching…";
        try {
          const res = await callFn("adminSearchCustomers", { query: q });
          box.innerHTML = (res.customers || []).slice(0, 8).map((c) => `<button type="button" class="pz-btn-sec">${esc(c.name)} (${esc(c.phone)})</button>`).join("") || "No matching customers.";
          Array.from(box.querySelectorAll("button")).forEach((btn, i) => {
            const c = res.customers[i];
            btn.onclick = () => {
              form.elements.customerUid.value = c.customerUid || "";
              form.elements.customerName.value = c.name || "";
              form.elements.phone.value = c.phone || "";
              form.elements.altPhone.value = c.altPhone || "";
              form.elements.email.value = c.email || "";
              form.elements.customerAddress.value = c.address || "";
            };
          });
        } catch (err) { box.innerHTML = esc(err.message); }
      };
    }

    form.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const fd = new FormData(form);
      const payload = {
        customerUid: fd.get("customerUid") || null,
        leadId: fd.get("leadId") || null,
        customerName: fd.get("customerName"),
        phone: fd.get("phone"),
        altPhone: fd.get("altPhone"),
        email: fd.get("email"),
        customerAddress: fd.get("customerAddress"),
        customerNotes: fd.get("customerNotes"),
        division: fd.get("division"),
        serviceCategory: fd.get("serviceCategory"),
        serviceType: fd.get("serviceType"),
        status: fd.get("status"),
        date: fd.get("date"),
        originalBookingDate: fd.get("date"),
        shiftTime: fd.get("shiftTime"),
        dropDate: fd.get("dropDate"),
        vehicle: fd.get("vehicle"),
        pickup: fd.get("pickup"),
        drop: fd.get("drop"),
        propertyType: fd.get("propertyType"),
        distanceKm: Number(fd.get("distanceKm") || 0),
        pickupFloor: Number(fd.get("pickupFloor") || 0),
        dropFloor: Number(fd.get("dropFloor") || 0),
        description: fd.get("description"),
        items: readItems(),
        packingCharges: Number(fd.get("packingCharges") || 0),
        labourCharges: Number(fd.get("labourCharges") || 0),
        transportationCharges: Number(fd.get("transportationCharges") || 0),
        miscCharges: Number(fd.get("miscCharges") || 0),
        discount: Number(fd.get("discount") || 0),
        taxAmount: Number(fd.get("taxAmount") || 0),
        totalQuotation: Number(fd.get("totalQuotation") || 0),
        finalAgreedAmount: Number(fd.get("finalAgreedAmount") || 0),
        attributionSource: fd.get("attributionSource"),
        partnerId: fd.get("partnerId") || null,
        vendorName: fd.get("vendorName"),
        vendorCost: Number(fd.get("vendorCost") || 0),
        expenses: readExpenses(),
        additionalExpenses: Number(fd.get("additionalExpenses") || 0),
        internalNotes: fd.get("internalNotes")
      };
      const formIdemKey = "ib_" + Date.now() + "_" + Math.random().toString(36).slice(2, 8);
      if (fd.get("commissionAmount") !== "") payload.commissionAmount = Number(fd.get("commissionAmount"));

      const msg = document.getElementById("ibFormMsg");
      const subBtn = form.querySelector('button[type="submit"]');
      if (subBtn) subBtn.disabled = true;
      msg.textContent = "Saving…";
      try {
        if (isEdit) {
          payload.bookingId = b.id;
          payload.editReason = fd.get("editReason");
          await callFn("adminEditInternalBooking", payload);
          notify("✅ Booking updated & audited");
        } else {
          payload.requestId = formIdemKey;
          payload.isHistorical = !!fd.get("isHistorical");
          payload.advanceReceived = Number(fd.get("advanceReceived") || 0);
          payload.paymentMethod = fd.get("paymentMethod");
          payload.paymentReference = fd.get("paymentReference");
          const res = await callFn("adminCreateInternalBooking", payload);
          notify(`✅ Created ${res.bookingRef}`);
        }
        m.remove();
        await refreshDashboard();
      } catch (err) {
        if (subBtn) subBtn.disabled = false;
        msg.innerHTML = `<span style="color:#B42318">❌ ${esc(err.message)}</span>`;
      }
    });
  }

  async function openDetail(bookingId) {
    const old = document.getElementById("pzIbModal");
    if (old) old.remove();
    const m = document.createElement("div");
    m.id = "pzIbModal";
    m.className = "pz-modal-backdrop";
    m.innerHTML = `<div class="pz-modal-box"><div class="pz-modal-hdr"><h3>Loading booking…</h3><button type="button" class="pz-btn-sec" onclick="document.getElementById('pzIbModal').remove()">✕ Close</button></div></div>`;
    document.body.appendChild(m);

    try {
      const det = await callFn("adminGetBookingDetail", { bookingId });
      const b = det.booking;
      const val = window.PZM ? window.PZM.value(b) : num(b.finalAgreedAmount ?? b.total);
      const paid = window.PZM ? window.PZM.paid(b) : num(b.paid);
      const bal = Math.max(0, val - paid);
      const pays = Array.isArray(b.payments) ? b.payments : [];

      m.querySelector(".pz-modal-box").innerHTML = `
        <div class="pz-modal-hdr">
          <div>
            <h3 style="margin:0">${esc(b.bookingRef || b.id)} · ${esc(b.customerName || "")}</h3>
            <small style="color:var(--text-muted)">${esc(b.division || "logistics")} · ${esc(b.serviceType || "")} · Date: ${esc(b.date || "—")} · Status: <b>${esc(b.status || "")}</b></small>
          </div>
          <div style="display:flex;gap:6px;flex-wrap:wrap">
            <button type="button" class="pz-btn-sec" id="ibDetPdfBtn">📄 PDF Quotation</button>
            <button type="button" class="pz-btn-create" style="padding:7px 12px;font-size:.8rem" id="ibDetEditBtn">✏️ Edit Booking</button>
            <button type="button" class="pz-btn-sec" onclick="document.getElementById('pzIbModal').remove()">✕ Close</button>
          </div>
        </div>

        <div class="pz-ib-kpis">
          <div class="pz-ib-kpi"><span>Agreed Total</span><b>${rup(val)}</b></div>
          <div class="pz-ib-kpi"><span>Paid Total</span><b style="color:#0E6B3E">${rup(paid)}</b></div>
          <div class="pz-ib-kpi"><span>Balance Due</span><b style="color:#C2410C">${rup(bal)}</b></div>
          <div class="pz-ib-kpi"><span>Partner Commission</span><b>${rup(b.commissionAmount)} (${esc(b.commissionStatus || "none")})</b></div>
          ${b.actualProfit !== undefined ? `<div class="pz-ib-kpi"><span>Actual Profit</span><b>${rup(b.actualProfit)}</b></div>` : ""}
        </div>

        <div style="font-size:.86rem;margin-bottom:12px">
          <b>Mobile:</b> ${esc(b.phone || "—")} · <b>Route:</b> ${esc(b.pickup || "—")} ${b.drop ? "→ " + esc(b.drop) : ""} ·
          <b>Partner:</b> ${b.partnerId ? `<span class="pz-id-pill">${esc(b.partnerId)}</span> (${esc(b.partnerName || "")})` : "Direct PackZen"}
        </div>

        <div class="pz-sec-lbl">Append-Only Payment &amp; Adjustment History</div>
        <div style="margin-bottom:10px">
          ${pays.length ? pays.map((p) => `<div style="display:flex;justify-content:space-between;padding:6px 8px;border-bottom:1px solid #e2e8f0;font-size:.84rem">
            <span><b>${esc(p.kind || "payment")}</b> (${esc(p.paymentMethod || "")}) · Ref: ${esc(p.paymentReference || "—")} · ${esc(p.note || "")}</span>
            <b style="color:${num(p.signedAmount ?? p.amount) < 0 ? "#B42318" : "#0E6B3E"}">${num(p.signedAmount ?? p.amount) < 0 ? "-" : "+"}${rup(Math.abs(num(p.signedAmount ?? p.amount)))}</b>
          </div>`).join("") : `<div style="font-size:.82rem;color:var(--text-muted)">No recorded payments yet.</div>`}
        </div>
        <form id="ibPayAdjForm" style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:14px">
          <select name="kind" style="padding:7px;border:1px solid #cbd5e1;border-radius:6px">
            <option value="additional_payment">+ Additional Payment</option>
            <option value="balance">+ Balance Payment</option>
            <option value="advance">+ Advance</option>
            <option value="adjustment">+ Adjustment</option>
            <option value="refund_reversal">- Refund / Reversal</option>
          </select>
          <input name="amount" type="number" min="1" required placeholder="Amount ₹" style="width:110px;padding:7px;border:1px solid #cbd5e1;border-radius:6px">
          <select name="paymentMethod" style="padding:7px;border:1px solid #cbd5e1;border-radius:6px"><option value="upi">UPI</option><option value="bank_transfer">Bank</option><option value="cash">Cash</option><option value="razorpay">Razorpay</option></select>
          <input name="paymentReference" placeholder="UTR / Ref" style="width:130px;padding:7px;border:1px solid #cbd5e1;border-radius:6px">
          <input name="note" placeholder="Note / reason" style="flex:1;min-width:140px;padding:7px;border:1px solid #cbd5e1;border-radius:6px">
          <button type="submit" class="pz-btn-create" style="padding:7px 12px;font-size:.8rem">Record Entry</button>
        </form>

        <div class="pz-sec-lbl">Job Photographs &amp; Documents (${(b.attachments || []).length})</div>
        <div id="ibAttachList" style="display:flex;flex-wrap:wrap;gap:8px;margin-bottom:8px">
          ${(b.attachments || []).map((a) => `<button type="button" class="pz-btn-sec pz-open-att" data-path="${esc(a.storagePath || a.url || "")}" style="display:inline-flex;align-items:center;gap:6px">📎 ${esc(a.name || "Attachment")}</button>`).join("") || `<span style="font-size:.82rem;color:var(--text-muted)">No photos or documents uploaded yet.</span>`}
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-bottom:14px">
          <input type="file" id="ibPhotoFile" accept="image/*,application/pdf" style="font-size:.8rem;max-width:220px">
          <input type="url" id="ibPhotoUrl" placeholder="Or paste document/photo URL..." style="flex:1;min-width:170px;padding:7px;border:1px solid #cbd5e1;border-radius:6px;font-size:.82rem">
          <input type="text" id="ibPhotoLabel" placeholder="Title (e.g. Pre-pack photo)" style="width:160px;padding:7px;border:1px solid #cbd5e1;border-radius:6px;font-size:.82rem">
          <button type="button" class="pz-btn-sec" id="ibUploadAttachBtn">+ Upload / Attach</button>
        </div>

        <div class="pz-sec-lbl">Audit Log Timeline (${(det.auditLogs || []).length})</div>
        <div style="max-height:200px;overflow-y:auto;font-size:.8rem">
          ${(det.auditLogs || []).map((a) => `<div style="padding:5px 0;border-bottom:1px dashed #e2e8f0">
            <b>${esc(a.action)}</b> by ${esc(a.actorEmail || a.actorUid || "system")} · ${a.timestampMs ? new Date(a.timestampMs).toLocaleString("en-IN") : ""}
            ${a.reason ? ` — <i>${esc(a.reason)}</i>` : ""}
          </div>`).join("") || "No audit events."}
        </div>
      `;

      document.querySelectorAll("#ibAttachList .pz-open-att").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const ref = btn.getAttribute("data-path");
          if (!ref) return;
          try {
            if (window.PackZenStorage) await window.PackZenStorage.openPrivateDocument(ref);
            else if (/^https?:\/\//i.test(ref)) window.open(ref, "_blank", "noopener,noreferrer");
          } catch (err) {
            notify("❌ " + (err.message || "Could not open attachment"));
          }
        });
      });

      document.getElementById("ibDetEditBtn").onclick = () => openBookingModal(b);
      document.getElementById("ibDetPdfBtn").onclick = () => openQuotationPDF(b);
      document.getElementById("ibUploadAttachBtn").onclick = async () => {
        const fileEl = document.getElementById("ibPhotoFile");
        const urlEl = document.getElementById("ibPhotoUrl");
        const labelEl = document.getElementById("ibPhotoLabel");
        const file = fileEl && fileEl.files && fileEl.files[0];
        let finalUrl = urlEl ? urlEl.value.trim() : "";
        let storagePath = "";
        let finalName = (labelEl && labelEl.value.trim()) || (file ? file.name : "Document");
        let mimeType = file ? file.type : "link";

        try {
          if (file) {
            const safeName = Date.now() + "_" + file.name.replace(/[^A-Za-z0-9._-]/g, "_");
            storagePath = "booking-docs/" + bookingId + "/" + safeName;
            notify("⏳ Uploading file…");
            if (window.PackZenStorage && typeof window.PackZenStorage.uploadPrivateFile === "function") {
              await window.PackZenStorage.uploadPrivateFile(storagePath, file);
            } else {
              const storageInst = (window._firebase && window._firebase.storage)
                || (window.firebase && typeof window.firebase.storage === "function" ? window.firebase.storage() : null);
              if (!storageInst || typeof storageInst.ref !== "function") {
                throw new Error("Firebase Storage SDK unavailable — paste a secure URL instead.");
              }
              await storageInst.ref().child(storagePath).put(file);
            }
          }
          if (!finalUrl && !storagePath) throw new Error("Choose a file or enter a document/photo URL.");
          const nextAttachments = (Array.isArray(b.attachments) ? b.attachments : []).concat([{
            name: finalName, url: finalUrl, storagePath, mimeType, addedAtMs: Date.now()
          }]);
          await callFn("adminEditInternalBooking", {
            bookingId, attachments: nextAttachments, editReason: "Added attachment: " + finalName
          });
          notify("✅ Attachment saved");
          await openDetail(bookingId);
        } catch (err) {
          notify("❌ " + (err.message || err));
        }
      };
      const payReqId = "pay_" + Date.now() + "_" + Math.random().toString(36).slice(2, 8);
      document.getElementById("ibPayAdjForm").addEventListener("submit", async (ev) => {
        ev.preventDefault();
        const fd = new FormData(ev.target);
        const btn = ev.target.querySelector('button[type="submit"]');
        if (btn) btn.disabled = true;
        try {
          await callFn("adminRecordInternalPaymentAdjustment", {
            bookingId,
            requestId: payReqId,
            kind: fd.get("kind"),
            amount: Number(fd.get("amount")),
            paymentMethod: fd.get("paymentMethod"),
            paymentReference: fd.get("paymentReference"),
            note: fd.get("note")
          });
          notify("✅ Payment ledger entry recorded");
          await openDetail(bookingId);
          await refreshDashboard();
        } catch (err) {
          if (btn) btn.disabled = false;
          notify("❌ " + err.message);
        }
      });
    } catch (e) {
      m.querySelector(".pz-modal-box").innerHTML += `<div class="empty-td">${esc(e.message)}</div>`;
    }
  }

  function openQuotationPDF(bookingOrId) {
    const b = typeof bookingOrId === "string" ? state.bookings.find((x) => x.id === bookingOrId) : bookingOrId;
    if (!b) return notify("Booking not found");
    const items = Array.isArray(b.items) ? b.items : [];
    const val = window.PZM ? window.PZM.value(b) : num(b.finalAgreedAmount ?? b.total);
    const paid = window.PZM ? window.PZM.paid(b) : num(b.paid);
    const bal = Math.max(0, val - paid);

    const w = window.open("", "_blank", "width=860,height=920");
    if (!w) return notify("⚠️ Pop-up blocked — allow pop-ups to print/save quotation PDF.");
    w.document.open();
    w.document.write(`<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><title>PackZen Quotation · ${esc(b.bookingRef || b.id)}</title>
      <style>
        body{font-family:'Segoe UI',system-ui,sans-serif;color:#0f172a;margin:32px;line-height:1.45}
        .hdr{display:flex;justify-content:space-between;align-items:flex-start;border-bottom:3px solid #0E6B3E;padding-bottom:14px;margin-bottom:18px}
        .brand{font-size:22px;font-weight:900;color:#0E6B3E}.tag{font-size:11px;letter-spacing:.08em;color:#475569;font-weight:700}
        .meta{display:grid;grid-template-columns:1fr 1fr;gap:14px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;padding:14px;margin-bottom:18px;font-size:13px}
        table{width:100%;border-collapse:collapse;margin-bottom:16px;font-size:13px}
        th,td{border:1px solid #cbd5e1;padding:8px 10px;text-align:left}
        th{background:#ecfdf5;color:#065f46;font-weight:800}
        .num{text-align:right}.tot{font-size:15px;font-weight:800;background:#f8fafc}
        .no-print{margin-bottom:16px;display:flex;gap:8px}
        @media print{.no-print{display:none} body{margin:16px}}
      </style></head><body>
      <div class="no-print">
        <button onclick="window.print()" style="background:#0E6B3E;color:#fff;border:none;padding:9px 16px;border-radius:8px;font-weight:700;cursor:pointer">🖨️ Print / Save as PDF</button>
        <button onclick="window.close()" style="background:#fff;border:1px solid #cbd5e1;padding:9px 14px;border-radius:8px;cursor:pointer">Close</button>
      </div>
      <div class="hdr">
        <div><div class="brand">PACKZEN</div><div class="tag">INNOVATION. INTEGRATION. IMPACT.</div>
        <div style="font-size:12px;color:#475569;margin-top:4px">Bengaluru · https://packzenblr.in · +91 99450 95453</div></div>
        <div style="text-align:right"><b>QUOTATION / SUMMARY</b><br>Ref: <b>${esc(b.bookingRef || b.id)}</b><br>Date: ${esc(b.date || new Date().toISOString().slice(0, 10))}<br>Status: ${esc(b.status || "quotation_sent")}</div>
      </div>
      <div class="meta">
        <div><b>Prepared For:</b><br>${esc(b.customerName || "Customer")}<br>${esc(b.phone || "")} ${b.email ? "· " + esc(b.email) : ""}<br>${esc(b.customerAddress || b.pickup || "")}</div>
        <div><b>Service Details:</b><br>Division: <b>${esc(b.division || "logistics")}</b><br>Service: ${esc(b.serviceType || b.moveType || "Custom")}<br>Route: ${esc(b.pickup || "—")}${b.drop ? " → " + esc(b.drop) : ""}</div>
      </div>
      <table><thead><tr><th>Item / Description</th><th class="num">Qty</th><th class="num">Unit Price</th><th class="num">Total</th></tr></thead><tbody>
        ${items.length ? items.map((i) => `<tr><td>${esc(i.name)}</td><td class="num">${num(i.qty)}</td><td class="num">${rup(i.unitPrice)}</td><td class="num">${rup(i.lineTotal ?? Math.round(num(i.qty) * num(i.unitPrice)))}</td></tr>`).join("") : `<tr><td colspan="3">${esc(b.description || b.serviceType || "Agreed Service Package")}</td><td class="num">${rup(b.totalQuotation ?? val)}</td></tr>`}
        ${num(b.packingCharges) ? `<tr><td colspan="3">Packing Charges</td><td class="num">${rup(b.packingCharges)}</td></tr>` : ""}
        ${num(b.labourCharges) ? `<tr><td colspan="3">Labour Charges</td><td class="num">${rup(b.labourCharges)}</td></tr>` : ""}
        ${num(b.transportationCharges) ? `<tr><td colspan="3">Transportation Charges</td><td class="num">${rup(b.transportationCharges)}</td></tr>` : ""}
        ${num(b.miscCharges) ? `<tr><td colspan="3">Additional / Misc Charges</td><td class="num">${rup(b.miscCharges)}</td></tr>` : ""}
        ${num(b.discount) ? `<tr><td colspan="3">Discount Applied</td><td class="num">-${rup(b.discount)}</td></tr>` : ""}
        ${num(b.taxAmount) ? `<tr><td colspan="3">Taxes / GST</td><td class="num">${rup(b.taxAmount)}</td></tr>` : ""}
        <tr class="tot"><td colspan="3">Final Agreed Quotation Amount</td><td class="num">${rup(val)}</td></tr>
        <tr><td colspan="3">Advance / Payments Received</td><td class="num">${rup(paid)}</td></tr>
        <tr class="tot"><td colspan="3">Balance Payable</td><td class="num">${rup(bal)}</td></tr>
      </tbody></table>
      <p style="font-size:12px;color:#475569"><b>Notes:</b> ${esc(b.description || b.remarks || "Thank you for choosing PackZen. Quotation valid for 7 days unless revised upon scope changes.")}</p>
    </body></html>`);
    w.document.close();
  }

  function openCreateFromLead(lead) {
    if (!lead) return openBookingModal(null);
    const src = String(lead.channel || lead.source || "").toLowerCase();
    const mappedSrc = src.includes("whatsapp") ? "whatsapp_enquiry"
      : (src.includes("phone") || src.includes("call") ? "phone_enquiry"
      : (src.includes("instagram") ? "instagram_enquiry"
      : (src.includes("google") ? "google_enquiry" : "website_enquiry")));
    const div = String(lead.division || lead.service || "").toLowerCase();
    const mappedDiv = div.includes("home") || ["ac", "fridge", "washing_machine", "appliance"].includes(div) ? "home_services"
      : (div.includes("digital") || ["website", "ecommerce", "seo"].includes(div) ? "digital" : "logistics");
    openBookingModal({
      leadId: lead.id,
      customerName: lead.name || "",
      phone: lead.phone || "",
      email: lead.email || "",
      pickup: lead.area || "",
      date: lead.date || "",
      division: mappedDiv,
      serviceType: lead.serviceLabel || lead.service || "",
      attributionSource: mappedSrc,
      description: lead.notes || "",
      status: "confirmed"
    });
  }

  function printSummaryReport() {
    const k = state.kpis || {};
    const w = window.open("", "_blank", "width=960,height=860");
    if (!w) return notify("⚠️ Pop-up blocked — allow pop-ups to print report.");
    w.document.open();
    w.document.write(`<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><title>PackZen Operations &amp; P&amp;L Report</title>
      <style>body{font-family:'Segoe UI',system-ui,sans-serif;margin:28px;color:#0f172a} .kpis{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin:14px 0} .k{border:1px solid #cbd5e1;padding:8px;border-radius:8px;font-size:12px} .k b{display:block;font-size:15px} table{width:100%;border-collapse:collapse;font-size:12px} th,td{border:1px solid #cbd5e1;padding:6px 8px;text-align:left} th{background:#ecfdf5} @media print{.no-print{display:none}}</style></head><body>
      <div class="no-print" style="margin-bottom:12px"><button onclick="window.print()" style="background:#0E6B3E;color:#fff;border:none;padding:8px 14px;border-radius:6px;cursor:pointer;font-weight:700">🖨️ Print / Save Report</button></div>
      <h2 style="margin:0;color:#0E6B3E">PACKZEN — INTERNAL BOOKINGS &amp; FINANCE REPORT</h2>
      <small>Generated: ${new Date().toLocaleString("en-IN")} · Filter Division: ${esc(state.filters.division)} · Status: ${esc(state.filters.status)} · Rows: ${state.bookings.length}</small>
      <div class="kpis">
        <div class="k"><span>Total Value</span><b>${rup(k.totalBookingValue)}</b></div>
        <div class="k"><span>Collected</span><b>${rup(k.totalAdvanceCollected)}</b></div>
        <div class="k"><span>Outstanding</span><b>${rup(k.outstandingBalances)}</b></div>
        <div class="k"><span>Commission / Profit</span><b>${rup(k.totalCommission)} / ${k.actualBusinessProfit != null ? rup(k.actualBusinessProfit) : "Restricted"}</b></div>
      </div>
      <table><thead><tr><th>Ref</th><th>Date</th><th>Customer</th><th>Division</th><th>Partner</th><th>Agreed</th><th>Paid</th><th>Status</th></tr></thead><tbody>
        ${state.bookings.map((b) => `<tr><td>${esc(b.bookingRef || b.id)}</td><td>${esc(b.date || "")}</td><td>${esc(b.customerName || "")}</td><td>${esc(b.division || "")}</td><td>${esc(b.partnerId || "—")}</td><td>${rup(b.finalAgreedAmount ?? b.total)}</td><td>${rup(b.paid)}</td><td>${esc(b.status || "")}</td></tr>`).join("")}
      </tbody></table></body></html>`);
    w.document.close();
  }

  window.PZBookingMgr = {
    refresh: refreshDashboard,
    openCreate: () => openBookingModal(null),
    openCreateFromLead,
    openDetail,
    openQuotation: openQuotationPDF,
    printReport: printSummaryReport,
    setView: (v) => { state.view = v; renderDashboard(); },
    setFilter: (k, v) => {
      state.filters[k] = v;
      if (k === "query" || k === "partnerId") {
        clearTimeout(window._pzIbTimer);
        window._pzIbTimer = setTimeout(refreshDashboard, 260);
      } else {
        refreshDashboard();
      }
    },
    exportCSV
  };
})();
