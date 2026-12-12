/**
 * PackZen — "Our Work" Photo Gallery & Accessible Native <dialog> Lightbox
 * Zero external dependencies; follows native <dialog> + progressive closedby enhancement.
 */
(function () {
  "use strict";

  var ITEMS = [
    {
      src: "images/gallery/packzen-refrigerator-packing.png",
      width: 1199,
      height: 1312,
      title: "Refrigerator Packing",
      badge: "Appliance Protection",
      alt: "PackZen crew multi-layer bubble wrap and stretch film wrapping around a refrigerator for damage-free relocation",
      desc: "Multi-layer bubble wrap and tight stretch-film sealing to shield cooling finishes, panels and edges from transit shock and moisture."
    },
    {
      src: "images/gallery/packzen-wheelchair-packing.png",
      width: 1199,
      height: 1312,
      title: "Wheelchair Packing",
      badge: "Specialised Care",
      alt: "PackZen multi-layer protective stretch wrapping around a folded wheelchair for safe relocation",
      desc: "Contour cushioning and full stretch-film protection so wheelchairs and mobility equipment arrive clean, aligned and scratch-free."
    },
    {
      src: "images/gallery/packzen-carton-box-packing.png",
      width: 1199,
      height: 1312,
      title: "Carton Box Packing",
      badge: "Structured Sorting",
      alt: "PackZen cross-taped carton boxes and stretch-wrapped household parcels prepared for moving",
      desc: "Strong corrugated cartons sealed with reinforced taping and stretch film for neat, crush-resistant household sorting."
    },
    {
      src: "images/gallery/packzen-door-packing.png",
      width: 1199,
      height: 1312,
      title: "Door Packing",
      badge: "Edge & Surface Shield",
      alt: "PackZen cushioned pad, corner protection and full stretch wrap on a wooden and glass panel door",
      desc: "Padded cushioning, corner safety and full outer wrapping to keep tall doors and glass panels free from chips and dents."
    },
    {
      src: "images/gallery/packzen-glass-items-packing.png",
      width: 1199,
      height: 1312,
      title: "Glass Items Packing",
      badge: "Fragile Layering",
      alt: "PackZen packer individually bubble-wrapping bowls and delicate glassware inside a cushioned moving box",
      desc: "Individual bubble-wrap buffering inside divided cartons so crockery, mirrors and fragile glassware survive transit safely."
    },
    {
      src: "images/gallery/packzen-projector-packing.png",
      width: 1254,
      height: 1254,
      title: "Projector Packing",
      badge: "Sensitive Electronics",
      alt: "PackZen technician wrapping an Epson projector in bubble wrap and placing it into a foam-lined box",
      desc: "Multi-layer bubble wrap paired with protective foam inserts inside rigid boxes to safeguard optics and sensitive electronics."
    }
  ];

  function initOurWorkGallery() {
    var dialog = document.getElementById("pzWorkLightbox");
    var grid = document.getElementById("pzOurWorkGrid");
    if (!dialog || !grid) return;

    var imgEl = document.getElementById("pzLbImg");
    var titleEl = document.getElementById("pzLightboxTitle");
    var descEl = document.getElementById("pzLbDesc");
    var badgeEl = document.getElementById("pzLbBadge");
    var counterEl = document.getElementById("pzLbCounter");
    var prevBtn = document.getElementById("pzLbPrev");
    var nextBtn = document.getElementById("pzLbNext");
    var closeBtn = document.getElementById("pzLbClose");
    var quoteBtn = document.getElementById("pzLbQuoteBtn");

    var currentIndex = 0;
    var touchStartX = null;

    function renderSlide(index) {
      currentIndex = (index + ITEMS.length) % ITEMS.length;
      var item = ITEMS[currentIndex];
      imgEl.src = item.src;
      imgEl.width = item.width;
      imgEl.height = item.height;
      imgEl.alt = item.alt;
      titleEl.textContent = item.title;
      descEl.textContent = item.desc;
      if (badgeEl) badgeEl.textContent = item.badge;
      if (counterEl) counterEl.textContent = (currentIndex + 1) + " of " + ITEMS.length;
    }

    function openAt(index) {
      renderSlide(index);
      if (typeof dialog.showModal === "function") {
        if (!dialog.open) dialog.showModal();
      } else {
        dialog.setAttribute("open", "open");
      }
    }

    function closeLightbox() {
      if (dialog.open && typeof dialog.close === "function") {
        dialog.close();
      } else {
        dialog.removeAttribute("open");
      }
    }

    grid.addEventListener("click", function (ev) {
      var trigger = ev.target && ev.target.closest ? ev.target.closest("[data-work-index]") : null;
      if (!trigger) return;
      var idx = parseInt(trigger.getAttribute("data-work-index"), 10);
      if (!Number.isNaN(idx)) openAt(idx);
    });

    if (prevBtn) prevBtn.addEventListener("click", function () { renderSlide(currentIndex - 1); });
    if (nextBtn) nextBtn.addEventListener("click", function () { renderSlide(currentIndex + 1); });
    if (closeBtn) closeBtn.addEventListener("click", closeLightbox);

    if (quoteBtn) {
      quoteBtn.addEventListener("click", function () {
        closeLightbox();
        if (typeof window.openBookingSheet === "function") {
          window.openBookingSheet();
        }
      });
    }

    dialog.addEventListener("keydown", function (ev) {
      if (!dialog.open) return;
      if (ev.key === "ArrowLeft") {
        ev.preventDefault();
        renderSlide(currentIndex - 1);
      } else if (ev.key === "ArrowRight") {
        ev.preventDefault();
        renderSlide(currentIndex + 1);
      }
    });

    dialog.addEventListener("close", function () {
      dialog.returnValue = "";
    });

    // Touch swipe navigation on mobile
    dialog.addEventListener("touchstart", function (ev) {
      if (ev.touches && ev.touches.length === 1) touchStartX = ev.touches[0].clientX;
    }, { passive: true });

    dialog.addEventListener("touchend", function (ev) {
      if (touchStartX === null || !ev.changedTouches || !ev.changedTouches.length) return;
      var dx = ev.changedTouches[0].clientX - touchStartX;
      touchStartX = null;
      if (Math.abs(dx) > 48) {
        renderSlide(dx > 0 ? currentIndex - 1 : currentIndex + 1);
      }
    }, { passive: true });

    // Light-dismiss fallback only for browsers lacking HTMLDialogElement closedby support
    if (!("closedBy" in HTMLDialogElement.prototype)) {
      var pressedOutside = false;
      var isOutside = function (e) {
        var r = dialog.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      };
      dialog.addEventListener("pointerdown", function (e) { pressedOutside = isOutside(e); });
      dialog.addEventListener("pointerup", function (e) {
        if (pressedOutside && isOutside(e)) closeLightbox();
        pressedOutside = false;
      });
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initOurWorkGallery);
  } else {
    initOurWorkGallery();
  }
})();
