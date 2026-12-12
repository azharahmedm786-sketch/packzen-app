# PACKZEN — INFRASTRUCTURE & COST ASSESSMENT REPORT

**Report Date:** 2026-12-10  
**Production Project:** `packzen-e7539` (Project `#270978358338`, Spark/Blaze — untouched)  
**Staging Project:** `packzen-staging-3` (Project `#109164432166`, Blaze Billing + ₹500 budget alert, Firestore Native `asia-south1`)  
**Sources Grounded:** `firebase.json`, `.firebaserc`, `functions/package.json`, `functions/index.js` (`57` exported functions), `firestore.indexes.json` (`26` indexes), `PACKZEN_3_0_STAGING_ENVIRONMENT_PLAN.md` GCP cost schedule, and `2026-12-10` Firebase CLI checks.

---

## 1. Current Cloud & Third-Party Infrastructure Footprint

| Layer | Technology / Service | Region / Spec | Current State on Staging (`packzen-staging-3`) | Cost / Plan Driver |
|---|---|---|---|---|
| **Web Hosting** | Firebase Hosting (`public/`) | Global CDN (`packzen-staging-3.web.app`) | **LIVE** (`106` HTML, `38` JS, images/WebP assets) | Free up to `10 GB`/mo transfer; `$0.15/GB` overage |
| **Database** | Cloud Firestore Native (`STANDARD`) | `asia-south1` (Mumbai), `26` composite indexes | **LIVE** (Rules + `26` indexes deployed) | `50k` reads, `20k` writes, `20k` deletes, `1 GB`/day free |
| **Object Storage** | Cloud Storage (`firebasestorage.app`) | `packzen-staging-3.firebasestorage.app` | **LIVE** (`storage.rules` deployed; owner to verify bucket region in Console) | `5 GB` storage / `1 GB`/day download free (`asia-south1`) |
| **Serverless Compute** | Cloud Functions (`firebase-functions` v6, Node.js `22`) | `asia-south1`, **`57`** exported triggers/callables/crons | **UNDEPLOYED** (Blocked by missing Secret Manager keys) | `2M` invocations, `400k` GB-s, `200k` CPU-s free/mo |
| **Secret Management** | Google Cloud Secret Manager | `16` total secrets (`9` active core + `7` deferred WA/n8n) | **`404 NOT FOUND`** across all checked secrets | **`6` free active versions/mo** per billing account; `$0.06/version/mo` after + `10k` free ops/mo |
| **Authentication** | Firebase Auth (`Email/Password`, `Google`, `Phone`) | Web App `PackZen Staging Web` (`1:109164432166:web:...`) | **Configured by owner** (Phone SMS quota applies on Blaze beyond free daily SMS) | Email/Google free up to 50k MAU; Phone Auth India SMS billed beyond Blaze free tier (~10 free/day in Blaze identity platform) |
| **Payments** | Razorpay Standard | Web Checkout + Orders + Capture + Refunds + Webhook | **Test Mode (`rzp_test_*`) needed** | `₹0` fixed fee; standard **~2% + GST per transaction** (Test mode `₹0`) |
| **Maps & Distance** | Google Maps JS + Places + Distance Matrix | Client + `GOOGLE_MAPS_KEY` server quotes/lead-finder | **Keys unset on staging** | Usage-based SKU billing (covered within GCP Maps monthly free credit threshold for low traffic; spikes must be bounded) |
| **Email** | Brevo REST API v3 | Transactional emails & auth OTP (`BREVO_API_KEY`) | **Key `404` on staging** | Free tier up to `300 emails/day`; paid Starter tier above |
| **SMS** | MSG91 Transactional Route 4 (`sendSMS`) | `smsQueue` trigger (`kind === "otp"` ONLY) | **Key `404` on staging** | Pay-per-SMS DLT credits (INR) |
| **WhatsApp & n8n** | Meta WhatsApp Cloud API + Railway n8n | `channel-whatsapp.js` + `channel-webhook.js` | **Deferred (`404` secrets)** | Meta utility/auth/service per-conversation pricing (1,000 service conversations/mo free); Railway n8n Hobby/Pro monthly hosting |

---

## 2. Detailed Monthly Cost Analysis

### 2.1 GCP / Firebase Staging Cost Scenarios (`packzen-staging-3`)
*(Sourced from the verified GCP schedule in `PACKZEN_3_0_STAGING_ENVIRONMENT_PLAN.md`; note Secret Manager `6`-version free allowance is shared per billing account — if `packzen-e7539` shares the billing account and already holds >= 6 active secrets, all `16` staging secrets bill at `$0.06/version/mo` = `$0.96/mo` max.)*

| Component | Idle / Smoke Staging | Active Staging QA | Heavy Stress / CI Builds |
|---|---:|---:|---:|
| **Secret Manager (Storage)** | `$0.60–$0.96` | `$0.60–$0.96` | `$0.60–$0.96` |
| **Secret Manager (Access Ops)** | `$0.00` (`<10k`) | `$0.02` (`~15k`) | `$0.21` (`~80k`) |
| **Cloud Functions (Calls + Compute)** | `$0.00` | `$0.00` | `$0.90` |
| **Cloud Functions (Network Egress)** | `$0.00` | `$0.12` (`~1 GB`) | `$1.20` (`~10 GB`) |
| **Cloud Firestore (Ops + `26` Indexes)** | `$0.00` (`<50k reads/day`) | `$0.00` (`~5k reads/day`) | `$2.88` (`~150k/day`) |
| **Hosting & Cloud Build** | `$0.00` | `$0.00` | `$0.60` (build overage) |
| **Google Maps (Staging Tests)** | `$0.00` (unit-mocked) | `~$1.95` (unless free credit covers) | `~$9.00` |
| **Estimated Monthly Total** | **`~$0.60–$0.96 / mo` (`~₹50–₹80`)** | **`~$2.69–$3.05 / mo` (`~₹225–₹255`)** | **`~$15.39–$15.75 / mo` (`~₹1,280–₹1,310`)** |

---

## 3. Hidden Cost & Efficiency Risks Found in Current Codebase

By inspecting the actual Cloud Functions triggers and frontend assets, we identified **5 concrete cost-optimization wins** requiring zero architectural rewrites:

1. **Scheduled Polling Overhead (`processOutboxQueue` + 7 Other Cron Functions in `functions/index.js`):**
   - `processOutboxQueue` runs **`every 1 minutes`** (`43,200` invocations/month), querying `automation_outbox` + `opsAlerts` even when `0` pending events exist.
   - `shadowAssignmentSweep`, `jobOfferSweep`, `opsDigest`, `leadWinback`, `morningBriefing`, `weeklyReport`, `intentRadarSweep`, `reconcileDeadLetterAlerts` add continuous background invocations (`every 1–5 min` / `every 2 hours` / daily).
   - **Impact:** While `~50k–150k` monthly cron invocations sit comfortably inside GCP's `2,000,000` free invocations/month, **Cloud Firestore reads + Cloud Scheduler jobs** (`3` free jobs per billing account, `$0.10/job/month` thereafter!) scale with job count. Having ~`8–10` scheduled Pub/Sub functions incurs `~$0.50–$0.70/month` in Cloud Scheduler fees + idle Firestore read queries.
   - **Optimization (Safe Zero-Spending Fix):** Consider tightening `processOutboxQueue` in staging (e.g., `every 5 minutes`) or adding a lightweight Firestore onCreate trigger / `pause` flag on idle staging sweeps so `packzen-staging-3` burns virtually `0` Firestore reads while idle.

2. **Duplicate Frontend Assets & Redundant Storage/Transfer (`public/`):**
   - Hosting currently deploys stale mirror copies (`public/pages/partner/` `15` pages, `public/pages/advisor/`, `public/js/core/script.js` `197 KB`, `public/js/dashboards/partner.js` `71 KB`, `public/js/core/pricing-engine-v2.js` `18 KB`) alongside the real files, wasting bandwidth and CDN invalidation footprint. Consolidating them cuts transfer and build size cleanly.

3. **Unbounded Maps Distance Matrix / Lead-Finder Usage:**
   - Server-side `GOOGLE_MAPS_KEY` is bound to `createBooking`, `advisorCreateBooking`, `createRazorpayOrder`, `leadFinder`, and `createSentQuote`.
   - **Protection Required:** Set strict Google Cloud API quotas (e.g., daily cap on `Distance Matrix` and `Places Text Search` on staging key + HTTP referrer restrictions on client `googleMapsKey`) so a script loop or spam request cannot breach the `₹500` staging alert.

4. **Shared Analytics Queries (`adminGetExecutiveOverview` & `adminGetAnalyticsReport`):**
   - `functions/unified-command.js` fetches `500` leads + `500` bookings + `200` projects + `1000` ledger + `300` partners (`2,500` Firestore reads per overview refresh!).
   - **Protection Required:** When wiring `admin-ecosystem.js` to server callables (**PZ-008**), debounce Admin dashboard refreshes and preserve short server/client TTL caching (60s like `pricing-config.js`) so repeated tab clicks don't multiply Firestore read costs by `2,500×`.

5. **Deferred Channel Cost Avoidance (`n8n` & `WhatsApp` & `SMS`):**
   - Keeping `SMS` strictly `otp`-only (`sms_otp_only_policy` in `functions/index.js:51`), using Brevo Free Tier (`300/day`) for confirmations/receipts, and keeping Meta WhatsApp + Railway n8n deferred until post-Day-1 revenue growth keeps fixed monthly SaaS overhead near **₹0/month** during initial launch.

---

## 4. Recommended Cost Governance Guardrails

1. **Keep Billing Alerts Active (Note: Alerts Do Not Cap Spend):**
   - Retain the owner's `₹500` staging budget alert on `packzen-staging-3` with `50% / 75% / 90% / 100%` email thresholds, paired with explicit GCP API daily rate quotas on `Maps` and `Cloud Functions` max-instances caps (`maxInstances: 10` on HTTP endpoints when tuning production/staging).
2. **Never Deploy `processOutboxQueue` at `every 1 minutes` on Unused Staging Without Kill Switch:**
   - Keep `STAGING_NOTIFICATION_KILL_SWITCH` fail-closed (`true`) on staging until allowlisted tests run, guaranteeing zero accidental Brevo/MSG91/WhatsApp/Maps spending.
3. **Track Production Unit Economics in Existing `ledger`:**
   - Use `functions/unified-models.js` + `adminGetAnalyticsReport` margin separation (`Collections - Direct Costs (Razorpay 2% fee + partner payout + packing materials) - Shared Opex`) inside `#sectionOwner` once wired.
