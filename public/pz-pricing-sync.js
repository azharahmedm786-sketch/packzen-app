/**
 * PackZen 3.0 — Client Runtime Pricing & Catalog Synchronizer
 * -------------------------------------------------------------
 * Hydrates `window.PackZenPricing` and DOM pricing elements across
 * Logistics, Home Services SEO, Advisor, Driver & Digital pages from the
 * server's `getPublicPricingConfig` endpoint (60s sessionStorage cache).
 */
(function (root) {
  "use strict";

  var CACHE_KEY = "pz_pub_pricing_v2";
  var CACHE_TTL_MS = 60 * 1000;
  var _promise = null;
  var _latest = null;
  var _latestCatalog = null;

  function fmtRs(n) {
    return "₹" + Math.round(Number(n) || 0).toLocaleString("en-IN");
  }

  function formatBinding(el, val) {
    var fmt = el.getAttribute("data-pz-fmt") || "rs";
    var prefix = el.getAttribute("data-pz-prefix") || "";
    var suffix = el.getAttribute("data-pz-suffix") || "";
    var core;
    if (fmt === "pct") core = Math.round(Number(val) || 0) + "%";
    else if (fmt === "num") core = String(Math.round(Number(val) || 0));
    else core = fmtRs(val);
    el.textContent = prefix + core + suffix;
  }

  function applyDomUpdates(pricing, catalog) {
    if (typeof document === "undefined") return;
    try {
      if (pricing) {
        // 1. Extra helper dropdown options
        var helperRate = pricing.labour && Number(pricing.labour.pricePerHelper);
        var sel = document.getElementById("extraHelpers");
        if (sel && Number.isFinite(helperRate)) {
          Array.prototype.forEach.call(sel.options, function (opt) {
            var q = parseInt(opt.value, 10) || 0;
            if (q > 0) {
              opt.textContent = "+" + q + " Helper" + (q > 1 ? "s" : "") + " (+" + fmtRs(q * helperRate) + ")";
            }
          });
        }

        // 1b. Floor dropdown labels synced cleanly to per-floor charge
        var floorNoLift = pricing.floor && Number(pricing.floor.withoutLift);
        if (Number.isFinite(floorNoLift)) {
          ["pickupFloor", "dropFloor"].forEach(function (fid) {
            var fs = document.getElementById(fid);
            if (!fs) return;
            Array.prototype.forEach.call(fs.options, function (opt) {
              var fl = parseInt(opt.value, 10) || 0;
              if (fl === 2) opt.textContent = "2nd – 4th (" + fmtRs(floorNoLift) + "/floor)";
              else if (fl === 5) opt.textContent = "5th – 8th (" + fmtRs(floorNoLift) + "/floor)";
              else if (fl === 9) opt.textContent = "9th and above (" + fmtRs(floorNoLift) + "/floor)";
            });
          });
        }

        // 2. Payment notes on Logistics booking sheet
        var advPct = (pricing.payment && pricing.payment.advancePercent) || pricing.advancePercent;
        var fullDisc = (pricing.payment && pricing.payment.fullPaymentDiscount) != null
          ? pricing.payment.fullPaymentDiscount
          : pricing.fullPaymentDiscount;
        if (advPct) {
          var advNote = document.getElementById("advanceNoteText");
          if (advNote) advNote.textContent = "· " + advPct + "% now, rest on moving day";
          var optAdvNote = document.getElementById("optAdvanceNote");
          if (optAdvNote) optAdvNote.textContent = advPct + "% now · rest on day";
        }
        if (Number.isFinite(Number(fullDisc))) {
          var fullNote = document.querySelector("#optFull .po-note");
          if (fullNote) fullNote.textContent = fmtRs(fullDisc) + " instant discount";
        }

        // 3. AC uninstall + reinstall checkbox hint
        if (pricing.specializedServices) {
          var acSum = (Number(pricing.specializedServices.acUninstallation) || 0) +
                      (Number(pricing.specializedServices.acInstallation) || 0);
          document.querySelectorAll("[data-pz-ac-combo]").forEach(function (el) {
            var suffix = el.getAttribute("data-pz-suffix") || " per AC unit";
            el.textContent = fmtRs(acSum) + suffix;
          });
        }

        // 4. Declarative price bindings [data-pz-price="path"]
        document.querySelectorAll("[data-pz-price]").forEach(function (el) {
          var path = el.getAttribute("data-pz-price") || "";
          var parts = path.split(".");
          var cur = pricing;
          for (var i = 0; i < parts.length && cur != null; i++) {
            cur = cur[parts[i]];
          }
          if (typeof cur === "number" && Number.isFinite(cur)) {
            formatBinding(el, cur);
          }
        });

        // 5. Vehicle starting base estimates (baseFare + includedHelpers * helperRate)
        if (pricing.vehicles && Number.isFinite(helperRate)) {
          ["tata_ace", "truck_14ft", "truck_17ft", "truck_22ft"].forEach(function (vid) {
            var v = pricing.vehicles[vid];
            if (!v) return;
            var startFare = Math.round(Number(v.baseFare || 0) + (Number(v.helpersIncluded || 0) * helperRate));
            document.querySelectorAll('[data-pz-vehicle-start="' + vid + '"]').forEach(function (el) {
              formatBinding(el, startFare);
            });
          });
        }

        // 6. Platform commission sync for Driver dashboard if loaded
        if (Number.isFinite(Number(pricing.platformCommissionPercent))) {
          root.RIDER_PLATFORM_PCT = Number(pricing.platformCommissionPercent);
        }
      }

      // 7. Home Services / Catalog item bindings [data-pz-catalog="services/id|addons/id|packages/id"]
      if (catalog && typeof catalog === "object") {
        document.querySelectorAll("[data-pz-catalog]").forEach(function (el) {
          var key = el.getAttribute("data-pz-catalog") || "";
          var price = catalog[key];
          if (typeof price === "number" && Number.isFinite(price)) {
            formatBinding(el, price);
          }
        });
      }

      if (typeof root.calculateQuote === "function" && window._lastCalculatedKm) {
        root.calculateQuote(true);
      }

      if (typeof root.pzRecalcPackingWidget === "function") {
        root.pzRecalcPackingWidget();
      }

      var taxCfg = pricing && pricing.tax ? pricing.tax : {};
      document.querySelectorAll("[data-pz-gst-status]").forEach(function (el) {
        el.textContent = taxCfg.gstEnabled && Number(taxCfg.gstPercent) > 0
          ? "GST " + Number(taxCfg.gstPercent) + "% applied separately on GST-exclusive subtotal"
          : "GST status: GST-exclusive base rate shown (applicable GST applied per Admin setting)";
      });

      try {
        if (typeof root.dispatchEvent === "function" && typeof root.CustomEvent === "function") {
          root.dispatchEvent(new root.CustomEvent("packzen:pricing-synced", {
            detail: { pricing: pricing || _latest, catalog: catalog || _latestCatalog }
          }));
        }
      } catch (_) {}
    } catch (_) {}
  }

  function applyPricing(pricing, catalog) {
    if (!pricing && !catalog) return null;
    if (pricing) {
      _latest = pricing;
      if (root.PackZenPricing && typeof root.PackZenPricing.applyConfig === "function") {
        root.PackZenPricing.applyConfig(pricing);
      }
    }
    if (catalog) _latestCatalog = catalog;
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", function () { applyDomUpdates(_latest, _latestCatalog); });
    } else {
      applyDomUpdates(_latest, _latestCatalog);
    }
    return _latest;
  }

  function fetchPricing(force) {
    if (!force && _promise) return _promise;
    try {
      if (!force) {
        var cachedRaw = sessionStorage.getItem(CACHE_KEY);
        if (cachedRaw) {
          var cached = JSON.parse(cachedRaw);
          if (cached && cached.ts && (Date.now() - cached.ts < CACHE_TTL_MS) && (cached.pricing || cached.catalog)) {
            applyPricing(cached.pricing || null, cached.catalog || null);
            return Promise.resolve({ pricing: _latest, catalog: _latestCatalog });
          }
        }
      }
    } catch (_) {}

    var url = (root.PackZenEnv && typeof root.PackZenEnv.getFunctionUrl === "function" && root.PackZenEnv.getFunctionUrl("getPublicPricingConfig")) ||
              (root.ENV && typeof root.ENV.getFunctionUrl === "function" && root.ENV.getFunctionUrl("getPublicPricingConfig")) ||
              null;
    if (!url || typeof fetch !== "function") {
      return Promise.resolve({ pricing: _latest, catalog: _latestCatalog });
    }

    _promise = fetch(url)
      .then(function (r) { return r.json(); })
      .then(function (data) {
        if (data && data.ok && (data.pricing || data.catalog)) {
          try {
            sessionStorage.setItem(CACHE_KEY, JSON.stringify({
              ts: Date.now(),
              pricing: data.pricing || null,
              catalog: data.catalog || null
            }));
          } catch (_) {}
          applyPricing(data.pricing || null, data.catalog || null);
          return { pricing: _latest, catalog: _latestCatalog };
        }
        if (data && data.ok && data.payment && root.PackZenPricing && typeof root.PackZenPricing.applyConfig === "function") {
          root.PackZenPricing.applyConfig({ payment: data.payment });
        }
        return { pricing: _latest, catalog: _latestCatalog };
      })
      .catch(function () { return { pricing: _latest, catalog: _latestCatalog }; });
    return _promise;
  }

  root.PackZenPricingSync = {
    ready: function () { return fetchPricing(false); },
    refresh: function () { return fetchPricing(true); },
    getConfig: function () { return _latest || (root.PackZenPricing && root.PackZenPricing.config) || null; },
    getCatalog: function () { return _latestCatalog || {}; },
    applyToDom: applyDomUpdates
  };

  fetchPricing(false);
})(typeof window !== "undefined" ? window : globalThis);
