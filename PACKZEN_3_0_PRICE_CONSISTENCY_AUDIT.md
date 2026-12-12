# PACKZEN 3.0 — COMPLETE PRICE CONSISTENCY AUDIT

**Date:** 2026-12-07  
**Authoritative Engines Verified Byte-Identical:** [functions/pricing-engine-v2.js](file:///c:/Users/Azhar/.gemini/antigravity/worktrees/packzen-app/missing_open_graph_image/functions/pricing-engine-v2.js) & [public/pricing-engine-v2.js](file:///c:/Users/Azhar/.gemini/antigravity/worktrees/packzen-app/missing_open_graph_image/public/pricing-engine-v2.js)

---

## 1. Authoritative vs Reconciled Logistics Schedule

| Service | Authoritative Engine / Admin Config | Active Customer Surfaces (Homepage, SEO, Chatbot) | Reconciliation Action Taken |
| :--- | :--- | :--- | :--- |
| **1 RK / Tata Ace** | `baseFare: ₹1,750 + (1 × ₹400) = ₹2,150` | `₹2,150` (`index.html`, `house-shifting`, `corporate-relocation`, `19` locality pages, `pzchatbot.js`, `assistant-kb.js`) | Kept `₹2,150` starting fare exact while setting `pricePerHelper = ₹400`. |
| **1 BHK / 14 ft Truck** | `baseFare: ₹3,400 + (2 × ₹400) = ₹4,200` | `₹4,200` across all pages & chatbot | Kept `₹4,200` starting fare exact. |
| **2 BHK / 17 ft Truck** | `baseFare: ₹5,300 + (3 × ₹400) = ₹6,500` | **`₹6,500`** everywhere | Replaced **21+ stale `₹6,450` references** across `pricing-engine-v2.js`, `index.html`, `pzchatbot.js`, `house-shifting-bangalore.html`, `corporate-employee-relocation-bangalore.html`, and all `19` `packers-and-movers-*.html` pages. |
| **3 BHK / 22 ft Truck** | `baseFare: ₹7,500 + (4 × ₹400) = ₹9,100` | `₹9,100` across all pages & chatbot | Kept `₹9,100` starting fare exact. |
| **Additional Helper** | `labour.pricePerHelper = ₹400` | **`+₹400 / helper`** (`+1 +₹400`, `+2 +₹800`, `+3 +₹1,200`) | Updated engine, `index.html` dropdown, `admin-pricing.js`, `pzchatbot.js`, `assistant-kb.js`. |
| **Mini Move Offer** | `offers.miniMove.price = ₹1,499` (`≤5 items`, `≤10 km`, `≤2 floors no-lift`) | `₹1,499` across `index.html`, `llms.txt`, chatbot, `sales.js` | Consistent. |
| **AC Uninstall + Install (Move Add-On)** | `800 + 1,400 = ₹2,200 / AC` | `₹2,200 per AC unit` (`index.html`, dynamically bound `[data-pz-ac-combo]`) | Consistent. |
| **Carpenter / Electrician / Crane (Move Add-On)** | `₹500 / ₹450 / ₹3,500` | Bound dynamically in move form (`index.html` / `pz-pricing-sync.js`) | Consistent. |
| **Multipliers & Minimums** | `minimumFare ₹1,999`, Dense `1.15x`, Night `1.20x`, Interstate `1.12x`, Weekday `3%`, MaxPromo `30%`, FullPayDiscount `₹200`, Advance `15%`, CancelFee `₹300`, Storage `₹250/day`, LongCarry `₹15/m` | Synced via `system_config/pricing` & `pz-pricing-sync.js` | Consistent; Car Transport stays `Coming Soon` with disabled quote/booking controls. |

---

## 2. Confirmed Packing Packages, Cartons & GST-Exclusive Math

| Package / Item | Approved Rate | GST Treatment | Implementation & Leakage Check |
| :--- | :--- | :--- | :--- |
| **1–5 items — Single Layer (Stretch film)** | `₹1,200` | **GST-exclusive** | `calculatePackingQuote` (`taxableSubtotal = packagePrice + cartonTotal`, `taxAmount = round(subtotal * gstPercent / 100)` when Admin `tax.gstEnabled = true`); `total = subtotal + taxAmount`. |
| **1–5 items — Multi Layer (Foam/Bubble + Stretch)** | `₹1,800` | **GST-exclusive** | Checkout UI shows all 5 lines: Base, Carton charges, Taxable subtotal, Applicable GST, Final payable. |
| **6–10 items — Single Layer (Stretch film)** | `₹2,400` | **GST-exclusive** | Verified in `packing-pricing-and-sync.test.js` + live Chrome QA. |
| **6–10 items — Multi Layer (Foam/Bubble + Stretch)** | `₹3,600` | **GST-exclusive** | Verified (`₹3,600 + 2×₹60 = ₹3,720`). |
| **Regular Carton Box (`1.5 × 2 ft`)** | `₹60 / box` | **GST-exclusive** | Added independently on top of package (`₹1,800 + 3×₹60 = ₹1,980`; +18% test = `₹2,336`). |
| **>10 items / Heavy / Oversized / Fragile** | Manual Quote | N/A | `requiresManualQuote: true`; online checkout rejected on server (`calculateServerQuote`). **Zero 30 kg limit.** |
| **Internal Purchase Costs (Private Admin Only)** | Stretch `₹2,500/5kg` (`₹500/kg`), Bubble `₹2,800/5kg` (`₹560/kg`), Foam `₹500/4×6`, Carton `₹60` | Internal | Stored in `internalMaterialCosts` inside `system_config/pricing`; stripped from `publicSnapshot()`, absent from public JS/HTML/chatbot/SEO. |

---

## 3. Home Services & PackZen Digital Reconciliation
- **Home Services:** AC Standard `₹500`, Deep `₹690`, Gas Refill `₹2,760`, Install `₹1,900`, Uninstall `₹920`, Repair Visit `₹290`; Fridge Repair Visit `₹290`, Gas Refill `₹2,300`; Washing Machine Repair Visit `₹290`, Install `₹520`, Uninstall `₹350`. All repair parts/non-standard work are explicitly marked *Quoted on site after ₹290 diagnosis* with zero invented prices.
- **PackZen Digital:** Starter `₹7,999`, Business `₹14,999`, Advanced/E-commerce `from ₹29,999`, Care Plan `₹999/month`, Advance `50%` — synced across `digital/index.html`, Admin Control Center (`#pc_dig_*`), `pricing-config.js`, and Chatbot EN/HI/KN/AI.
