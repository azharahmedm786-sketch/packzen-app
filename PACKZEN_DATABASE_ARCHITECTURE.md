# PACKZEN — DATABASE ARCHITECTURE & MIGRATION PLAN

**Database Engine:** Google Cloud Firestore (Native Mode, `STANDARD` Edition, Region `asia-south1`)  
**Storage Bucket Rules:** `storage.rules` (`/partner-docs/{uid}/{file}`: images/PDF `< 10 MB`, owner/admin read; all other paths denied)  
**Composite Indexes Deployed:** `26` composite indexes in `firestore.indexes.json` (`0` field overrides)  
**Security Boundary:** `firestore.rules` (enforces `B16`, `D15`, `O7`, role claims, and server-only financial/secret writes)

---

## 1. Domain-Grouped Collection Inventory (Grounded in `firestore.rules` & Code)

### 1.1 Identity, Staff, Drivers & Partners
| Collection / Path | Primary Writers | Security Rule Model | Status |
|---|---|---|---|
| `users/{uid}` (+ `users/{uid}/addresses/{addrId}`) | Auth signup sync (`syncOAuthUserProfile`), client safe profile updates, `adminManageStaff` | Self/staff read; restricted fields (`role`, `walletBalance`, `referralCode` protected) | **Active** |
| `partners/{uid}` (+ `notifications`, `transactions`, `drivers`, `vehicles` subcollections) | Partner reg, `adminReviewPartner`, `partner-review.js`, `admin-ecosystem.js` | Approved/self read; admin status control | **Active** |
| `partnerApplications/{uid}` | Partner KYC intake (`partner-register.html`), `partner-review.js` | Self create/read; admin approval | **Active** |
| `drivers/{driverUid}`, `driverProfiles/{uid}`, `driverPresence/{uid}`, `driverSchedule/{lockId}` | `driver-profile.js`, `driver.html` status sync, `assignment.js` schedule locks | Staff/self scoped; `driverSchedule` server-only | **Active** |
| `accountDeletionRequests/{requestId}` | Customer `delete-account.html`, Admin triage | User create / staff triage | **Active** |

### 1.2 Core Unified Commerce (Bookings, Digital Projects, Quotes & Operations)
| Collection / Path | Primary Writers | Normalized Alias Layer | Status |
|---|---|---|---|
| `bookings/{bookingId}` (+ `events`, `collections` subcollections) | `createBooking`, `advisorCreateBooking`, `createServiceBooking`, `move-payment.js`, `assignment.js`, `completion-otp.js`, `balance.js` | `unified-models.js` (`normalizeBooking`: infers `division` from `flow` `"move"\|"parcel"\|"service"`; blocks client `deliveryOtp`/`deliveryOTP`) | **Active (Primary)** |
| `projects/{projectId}` | `digital-projects.js` (`createDigitalProject`, `updateDigitalProject`, `updateDigitalProjectMilestone`) | `unified-models.js` (`normalizeProject`: `division: "digital"`, `milestones[]`, `totalAmount`, `paidAmount`, `balanceDue`) | **Active (Primary)** |
| `quotes/{quoteId}`, `abandoned_quotes/{quoteId}`, `sentQuotes/{token}` | `index.js`, `sales.js` (`createSentQuote`/`getSentQuote`) | Quote persistence & tokenized share links | **Active** |
| `jobOffers/{offerId}`, `assignmentRecommendations/{bookingId}` | `job-offers.js`, `assignment-engine.js` | Dispatch candidate scoring & 5-min timed offers (no customer PII in offer payload) | **Active** |
| `chats/{bookingId}`, `messages/{msgId}` | Customer & staff booking chat modals | Scoped by booking participant/staff | **Active** |
| `reviews/{reviewId}`, `driverRatings/{ratingId}` | Verified customers (`reviewId == bookingId + '_' + uid`), drivers/admin | Enforces `delivered`/`completed` booking ownership (`O7`) | **Active** |
| `cancelRequests/{requestId}`, `damageClaims/{claimId}` | Customer cancel/claim forms, Admin review | Customer create, Admin resolve | **Active** |

### 1.3 Financial Ledger, Payments, Pricing & Catalog
| Collection / Path | Primary Writers | Security & Integrity Model | Status |
|---|---|---|---|
| `ledger/{entryId}`, `commission_ledger/{entryId}` | `digital-projects.js`, `move-payment.js`, `payment-refund.js`, `admin-ecosystem.js` *(target: server-only)* | Admin read (`firestore.rules` blocks non-admin); double-entry `collection`, `direct_cost`, `shared_opex`, `refund`, `discount` | **Active (Needs Server-Only Enforcement for `admin-ecosystem.js`)** |
| `payments/{paymentId}`, `pendingPayments/{orderId}`, `pendingServicePayments/{orderId}`, `balanceOrders/{orderId}` | Payment Cloud Functions (`razorpay`, `move-payment`, `catalog-payment`, `balance-payment`) | Server-only write (`allow write: if false` to clients) | **Active** |
| `bookingIdempotency/{docId}`, `bookingSecrets/{bookingId}`, `razorpayWebhookEvents/{eventId}` | Transaction locks, `completion-otp.js` (HMAC nonce), `payment-webhook.js` (`processing` lease) | **Strict Server-Only** (`allow read, write: if false` in `firestore.rules`) | **Active** |
| `system_config/pricing`, `pricing_history/{historyId}` | `pricing-config.js` (`adminSavePricingConfig`) | Staff read `pricing_history`; server-only writes; private material costs stripped in `getPublicPricingConfig` | **Active (Authoritative)** |
| `serviceCategories/{id}`, `services/{id}`, `packages/{id}`, `addons/{id}` | `public/admin-services.js`, `pricing-config.js` optional package sync, `tools/seedCatalog.js` | Public read active items; Admin write | **Active** |
| `promos/{code}`, `bills/{billId}`, `inventory/{itemId}`, `settings/{billCounter\|billing\|inventory\|leadFinder\|scenario}`, `partner_referrals/{id}` | `promo.js`, `admin-bills.js`, `lead-finder.js`, `growth.js` | Promo `get` public, `list` admin-only; settings admin-only | **Active** |

### 1.4 CRM Leads, Support, Automation Outbox & Telemetry
| Collection / Path | Purpose | Duplicate / Overlap Note | Status |
|---|---|---|---|
| `leads/{leadId}`, `opportunities/{id}`, `prospects/{placeId}` | Cross-division inbound leads (`division`), sales pipeline (`sales.js`), Maps B2B prospects (`lead-finder.js`) | Clean logical separation; `admin-ecosystem.js` writes `leads` & `prospects` directly from client | **Active** |
| `supportTickets/{ticketId}`, `supportRequests/{requestId}`, `assistantGaps/{gapId}` | Partner support (`supportTickets`) vs customer chatbot callback tasks (`supportRequests`) & unanswered AI logs (`assistantGaps`) | Overlap between two support ticket collections; keep separate read scopes unless unified intentionally | **Active** |
| `automation_outbox/{eventId}`, `automation_logs/{logId}`, `automation_templates/{templateId}`, `whatsapp_status_logs/{logId}`, `whatsapp_opt_outs/{phone}` | Phase 2C/3 transactional outbox (SHA-256 idempotency, 60s leases, 5 retries, dead-letter) & WhatsApp webhook dedup/opt-out | Canonical async automation bus | **Active (Pending Staging Secrets & Webhook Wiring)** |
| `emailOutbox/{docId}`, `notificationLogs/{logId}`, `smsQueue/{docId}`, `whatsappQueue/{docId}` | Legacy triggers/logs: `smsQueue` (`sendSMS` OTP-only), `whatsappQueue` (`sendWhatsApp` `not_sent` stub), `notification-service.js` (`emailOutbox`/`notificationLogs`) | **Duplicate async queues vs `automation_outbox`/`automation_logs`** | **Consolidation Candidate** |
| `workflow_history/{historyId}`, `admin_alerts/{id}`, `opsAlerts/{id}`, `opsFailures/{id}`, `clientErrors/{id}`, `ops/rateLimits/*`, `signupOtps/*`, `authEmailRateLimits/*`, `phoneIndex/*`, `rateLimits/*` | Audit history, dead-letter & Ops alerts, rate limiting & OTP throttling | Notice `appConfig/{configId}` also exists in rules alongside `system_config` | **Active** |

### 1.5 Unreferenced / Legacy Collections Still Permitted in `firestore.rules`
Codebase scan across `functions/*.js` and `public/*.js` found **`0` active references** for:
- `dispatch_offers/{offerId}` (`0` refs — superseded by `jobOffers`)
- `driver_locations/{uid}` (`0` refs — superseded by `driverPresence`)
- `system_errors/{errorId}` (`0` refs — superseded by `opsFailures` / `clientErrors` / `admin_alerts`)
- `parcelBookings/{bookingId}`, `parcelTracking/{docId}`, `parcelPricing/{docId}`, `parcelRiders/{riderId}`, `parcelTransactions/{txId}` (`0` backend JS refs — parcel now uses `bookings` with `flow: "parcel"`)
- `appConfig/{configId}` (only `2` minor refs vs `system_config/pricing`)

---

## 2. Composite Index Inventory (`firestore.indexes.json`)
All **26 composite indexes** cover:
- `leads`: `(division, status, createdAt)`, `(status, urgencyScore)`, `(status, slaAlerted)`
- `bookings`: `(division, status, date)`, `(driverUid, status, date)`, `(customerUid, createdAt)`, `(assignedPartnerId, partnerStatus, createdAt)`, `(assignedPartnerId, createdAt)`
- `quotes` / `abandoned_quotes`, `jobOffers`, `dispatch_offers`, `parcelBookings`, `supportTickets`, `partner_referrals`, `payments` (`2` indexes), `commission_ledger`, `projects` `(status, balanceDue)`, `ledger` (`2` indexes), `automation_outbox` (`2` indexes), `system_errors`, `admin_alerts`, `inventory`.
*(Note: When M2 archives unused collections, remove `dispatch_offers`, `parcelBookings`, and `system_errors` indexes only after verifying `0` production docs.)*

---

## 3. Non-Destructive Schema Evolution & Migration Plan

Zero destructive rewrites will be run on live `packzen-e7539` collections.

### Phase M0 — Baseline Protection (Pre-Migration)
1. Export read-only collection document counts on `packzen-staging-3` (and confirm `packzen-e7539` backup via Firestore managed export prior to any production change).
2. Keep `functions/unified-models.js` (`normalizeBooking`, `normalizeProject`, `normalizeLead`, `normalizeLedgerEntry`) as the mandatory read compatibility layer so legacy documents missing `division` continue working transparently.

### Phase M1 — Additive Field Standardization (No Downtime)
1. **Explicit `division` Stamp on New Writes:** Ensure `createBooking`, `createServiceBooking`, `submitLead`, and `createDigitalProject` always persist `division` (`"logistics" | "home_services" | "digital"`) alongside legacy `flow` / `bookingType`.
2. **Idempotent Backfill Script (Staging Tested First):** Modeled on [`scripts/backfill-driver-profiles.js`](file:///c:/Users/Azhar/.gemini/antigravity/worktrees/packzen-app/missing_open_graph_image/scripts/backfill-driver-profiles.js), run a batched `LIMIT 400` idempotent backfill on `bookings` and `leads` missing `division` (read-only `--dry-run` first) — strictly optional since `unified-models.js` already infers `division` in-memory.
3. **Move `admin-ecosystem.js` Writes Behind Callables:** Add server-validated callables for `ledger` / `partner` admin adjustments so client Firestore rules for `ledger` can stay write-locked to server transactions only.

### Phase M2 — Notification & Queue Consolidation (Incremental)
1. Migrate remaining direct `booking-notifications.js` callers (`verifyRazorpayPayment`, `adminAssignDriver`) cleanly to transactional `automation_outbox` once `processOutboxQueue` latency (`every 1 minutes`) is verified acceptable on staging (keep immediate critical alerts only if sub-10s SLA is required).
2. Decommission legacy `whatsappQueue` (`sendWhatsApp` already marks `"not_sent"`) once Meta WhatsApp Cloud API or n8n outbox delivery is live.

### Phase M3 — Legacy Collection & Rule Pruning (Post-Verification Only)
1. Query production `packzen-e7539` document counts (read-only) for `dispatch_offers`, `driver_locations`, `system_errors`, `parcelBookings`, `parcelTracking`, `parcelPricing`, `parcelRiders`, `parcelTransactions`, and `appConfig`.
2. Only for collections with **0 documents and 0 callers** (after archival export if non-empty): remove unused rules in `firestore.rules` and indexes in `firestore.indexes.json` in a dedicated release commit, re-running `npm --prefix tests/rules test`.
