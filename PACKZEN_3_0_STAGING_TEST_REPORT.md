# PACKZEN 3.0 — STAGING TEST & VERIFICATION REPORT

**Staging Environment:** `packzen-staging-3` (`https://packzen-staging-3.web.app`)  
**Production Environment:** `packzen-e7539` (UNTOUCHED; verified isolated by predeploy guards)  
**Date:** 2026-12-07

---

## 1. Automated Unit, Security, Pricing & Emulator Results

| Suite | Command | Exit Code | Exact Measured Outcome |
| :--- | :--- | :---: | :--- |
| Functions Full Suite | `npm --prefix functions test` | `0` | All 70+ suites passed (`catalog-pricing`, `catalog-booking.handlers`, `move-payment`, `refund-flow`, `promo-security`, `phase1-hardening` `25/25`, `seo-aeo` `5/5`, `ui-stage2` `12/12`, `assistant` `81/81`, `production-release` `58/58`, `concurrency-security` `6/6`, `pricing-config` `5/5`, `pricing-ui-reconciliation` `3/3`, `packing-pricing-and-sync` `8/8`). |
| Section 6 Packing & Sync Suite | `node functions/test/packing-pricing-and-sync.test.js` | `0` | `8 passed, 0 failed` (covered `1, 2, 5, 6, 10, 11` items; `0, 1, 3, 8` cartons; single vs multi; heavy/fragile & >30 kg; invalid `0/-2/-1/ultra` & missing config fallback; GST 18% across calculator/move/catalog; ₹1 tampered amount rejected; duplicate `requestId` deduplicated; ₹6,500 & ₹400 helper sync; private cost exclusion; EN/HI/KN/AI chatbot sync). |
| V4 Pricing Regression | `node tests/test_pricing.js` | `0` | Verified `₹2,150 / ₹4,200 / ₹6,500 / ₹9,100` vehicle start cards, 1RK Move (`₹3,530`), and 2BHK Move (`₹7,960`) with `₹400/helper`. |
| 384-Scenario Sweep | `node tests/test_50_scenarios.js` | `0` | `384 scenarios` passed promo cap, minimum fare & distance monotonicity. |
| Booking Security Suite | `node tests/test_booking_security.js` | `0` | Distance manipulation & negative quantities rejected. |
| Firestore Rules & Integration | `npm --prefix tests/rules test` | `0` | Local Emulator ran `firestore.rules.test.mjs`, `phase1-unified-security.test.mjs` (`39/39`), `persistence-emulator.test.mjs` (`10/10`), `submitlead-integration.test.mjs` (`11/11`). |
| Repo JS Syntax Scan | `node -c` on `functions`, `public`, `tests` | `0` | `183/183` `.js` files valid (`ERR=0`). |
| Local HTML Link Scan | Recursive `href` verification across `public/` | `0` | `106/106` `.html` files valid (`BROKEN=0`). |

---

## 2. Live Interactive Headless Chrome QA (`https://packzen-staging-3.web.app`)

Executed via `"C:\Program Files\Google\Chrome\Application\chrome.exe"` (`--headless=new --remote-debugging-port=9229`) with CDP interactive events across Desktop (`1280×800`) and Mobile (`390×844`) viewports; visual screenshots inspected (`staging_home_desktop.png`, `staging_packing_calc.png`).

| Journey / Page | Viewport(s) | Exact Observed Browser Outcome |
| :--- | :---: | :--- |
| Homepage (`/index.html`) | `1280×800`, `390×844` | `overflow: false` (desktop & mobile), `has6500: true`, `has6450: false`, helper options `["No Extra Helper (Included)", "+1 Helper (+₹400)", "+2 Helpers (+₹800)", "+3 Helpers (+₹1,200)"]`, `packingOptionsBox` expands on toggle, `pageErrors: []`. |
| Interactive Packing Calculator (`/packing-unpacking-services-bangalore.html`) | `1280×800`, `390×844` | `1 item single 0 cartons` -> `₹1,200`; `5 items multi 3 cartons` -> `Base ₹1,800`, `Cartons ₹180 (3 × ₹60)`, `Subtotal ₹1,980`, `Total ₹1,980`; `10 items multi 2 cartons` -> `₹3,720`; `11 items` -> `Manual Quote` (`Custom Manual Quote Required`); `3 items heavy` -> `Manual Quote`; `0 items invalid` -> `"Check Your Input"`. `leaksInternalCost: false`, `desktopOverflow: false`, `mobileOverflow: false`, `pageErrors: []`. `"Bundle with Move"` button contrast fixed & redeployed. |
| Home Services SEO & Services Hub (`/ac-service-repair`, `/refrigerator-repair`, `/washing-machine-repair`, `/services.html`) | `390×844` | Breadcrumbs show actual service names (`AC Service & Repair Bangalore`, `Refrigerator Repair Bangalore`, `Washing Machine Repair Bangalore`, `All Services`); Quick Answer primary links go to `services.html?category=ac` / `appliance-repair`; `mobileOverflow: false`. |
| PackZen Digital (`/digital/`) | `1280×800` | Starter package click preselects `"Starter Website"`; empty submit validation shows `"Please enter your name."`; `pricesVisible: true` (`₹7,999 / ₹14,999 / ₹29,999 / ₹999`); `overflow: false`. |
| Car Transport (`/car-transport-bangalore.html`) | `1280×800` | `hasComingSoon: true`, `activeQuoteCtas: []`. |
| Legal Refund Policy (`/legal/refund.html`) | `1280×800` | `refundHasAdditionalIns: false`. |

---

## 3. Not Verified Live on Staging (Blocked by Missing Staging Credentials)
- Live Cloud Functions execution on `packzen-staging-3`: All `16` Secret Manager secrets checked via `gcloud secrets describe --project=packzen-staging-3` returned `MISSING`. Functions deploy remains intentionally blocked (`NOT VERIFIED` live: live Firebase Auth sign-in/Admin dashboard callable mutation, live `submitLead`, live Razorpay `rzp_test_*` checkout order/webhook, live Brevo/MSG91/WhatsApp/n8n dispatches).
