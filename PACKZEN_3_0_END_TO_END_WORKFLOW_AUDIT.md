# PACKZEN 3.0 — END-TO-END WORKFLOW AUDIT

**Audit Date:** 2026-12-05  
**Scope:** Tracing every customer, advisor, driver, partner, admin, and webhook workflow from entry point to persistence, outbox emission, and notifications.

---

## 1. Customer Workflows

### 1.1 Logistics Shifting (Quote -> Booking -> Advance Payment -> Tracking -> Balance -> POD/OTP)
1. **Quote:** Customer uses `public/index.html` / `public/estimate.html` (`public/pricing-engine-v2.js`, hydrated by `public/pz-pricing-sync.js`). Calls `calculateServerQuote` in `functions/index.js`, which loads `system_config/pricing` via `functions/pricing-config.js` and runs `PackZenPricing.calculateQuoteV4`. Highway Express (`-10%`) and past-date Weekday Saver (`-3%`) bypasses were hardened on the server.
2. **Checkout & Order Creation:** `handleCreateOrder` (`functions/move-payment.js`) validates environment via `functions/payment-environment-guard.js`, takes a `paymentOrderLocks/{uid}_{requestId}` idempotency lock, creates Razorpay order, and returns `{ orderId, keyId }` (`rzp_live_*` blocked in non-prod).
3. **Payment Capture & Booking Finalization:** `finalizeCapture` (`functions/move-payment.js`) reads `promos/{code}` **before** writes, builds `booking.created`, `booking.confirmed`, and `payment.received` outbox events via `functions/automation-producers.js` **before** Firestore `tx.set`/`tx.update`, atomically increments `promos/{code}.used`, and writes `bookings/{id}` + `payments/{payId}`.
4. **Live Tracking & Modals:** `public/index.html` & `public/script.js` render booking progress accurately (`"packing"` and `"delivered"` mapped). `#chatModal` and `#checklistModal` were detached from hidden `#trackingModal` so they open independently, and `trackingMap` DOM is preserved during updates.
5. **Balance Collection:** Customer pays online via `functions/balance-payment.js` (`balanceOrderLocks`, `refunded`/`cancelled` guard, `balancePaymentId`/`onlinePaymentIds` recorded) OR driver records cash in `functions/balance.js` (excluded from online Razorpay refund caps).
6. **Completion OTP & POD:** `functions/completion-otp.js` (`handleVerifyOtp`, `handleAdminOverride`) emits `booking.completed` before writes. `public/driver.html` retains `"delivered"` jobs until Proof of Delivery (POD) photos are uploaded today (`#photoCard` remains accessible) and no longer exposes raw `Delivery OTP` in client DOM.
- **Status:** **Verified in Automated Integration/Unit Tests** (`move-payment.test.js`, `balance-payment.test.js`, `concurrency-security.test.js`, `booking-confirmation.test.js`).

### 1.2 Home Services Catalog (Browse -> Quote -> Book / Pay -> Assignment -> Completion)
1. **Discovery & Pricing:** `public/services.html` and `public/catalog-booking.js` load active `services`, `addons`, and `packages` (same source used by `loadCatalog` in `functions/assistant-functions.js`, excluding retired categories).
2. **Booking & Payment:** Both `createServiceBooking` / `advisorCreateServiceBooking` (`functions/catalog-booking.js`) and online checkout (`functions/catalog-payment.js` + `finalizeCapture` in `move-payment.js`) enforce server pricing, atomic `bookingIdempotency` / `paymentOrderLocks` locks, normalize `booking.pickup` (fixing `undefined` `serviceAddress`), preserve promo fields, and enqueue `home_service.requested` + booking events before writes.
- **Status:** **Verified** (`catalog-booking.handlers.test.js`, `catalog-pricing.test.js`, `promo-security.test.js` Test 17, `concurrency-security.test.js`).

### 1.3 PackZen Digital (Service Pages -> Lead -> Consultation -> Digital Project -> Milestone Payment)
1. **Service Discovery:** `public/digital/index.html` and `public/digital/*.html` display tier starting prices synchronized dynamically via `[data-pz-price]` + `public/pz-pricing-sync.js`. `og:image` updated to `packzen-og.png`, JSON-LD cleaned of `<em>` markup.
2. **Lead & Sales Quote:** `public/pz-leads.js` -> `functions/leads.js` & `functions/sales.js` (`emitLeadQualifiedTx` moved before writes in `sales.js`).
3. **Project Lifecycle:** `functions/digital-projects.js` creates projects with `digitalProjectIdempotency/{requestId}` lock, deterministic balance idempotency IDs (`bal_${projectId}_${currentAdvance}_${addPay}`), pre-write outbox emissions, and Admin creation in `public/admin-ecosystem.js` reads dynamic `PackZenPricing.config.digital` values and computes revenue via `amount || totalAmount`.
- **Status:** **Verified** (`phase3-digital-projects.test.js`, `sales.test.js`, `concurrency-security.test.js`, `node -c`).

---

## 2. Internal Operations Workflows

### 2.1 Admin Dashboard (`public/admin.html`, `public/admin-pricing.js`, `public/admin-ecosystem.js`)
- Auth-gated initialization (`showShell()` calls `pzEco.init()`; unauthenticated calls blocked).
- Central Pricing & Offers Control Center (`#sectionPricing` & `#sectionPromos`) saves config atomically and logs field-level diffs to `pricing_history`.
- Canonical vehicle selection (`tata_ace`, `truck_*`), honest broadcast status copy, Home Services booking count inclusion (`bookingType === "service"`).
- **Status:** **Code Complete & Syntax/Unit Verified** (`pricing-config.test.js`, `business-ecosystem.test.js`, `dashboard-metrics.test.js`, `node -c`).

### 2.2 Advisor Dashboard (`public/advisor.html`, `public/advisor-booking.js`, `public/advisor-dashboard-patch.js`)
- Multi-division booking entry supports carton quantity (`#nbCartonQty.value`), storage days (`storageNeeded`/`storageDays`), prevents duplicate Maps SDK injection, uses dynamic year, removes unsubstantiated insurance copy, gates error logging (`attachErrorVisibility()`) on authenticated session.
- **Status:** **Code Complete & Verified** (`advisor-booking.test.js`, `node -c`).

### 2.3 Driver & Partner Apps (`public/driver.html`, `public/partner.js`, `functions/assignment.js`)
- Driver online presence updates both `driverPresence/{uid}.online` and `users/{uid}.isOnline`.
- Parcel acceptance fixed (`driverDocData` ReferenceError eliminated).
- Dispatch/assignment atomically enqueues `booking.assigned` + `partner.assigned` via `enqueueOutboxBatchTx` prior to Firestore writes.
- Offline shell (`public/Offline.html`) loads standalone with `/sw.js` registered on `driver.html` and `leads-app/index.html`.
- **Status:** **Code Complete & Verified** (`phase2-assignment.test.js`, `partners.test.js`, `frontend-environment-resolver.test.js`, `concurrency-security.test.js`).

---

## 3. Asynchronous Outbox & Notification Workflows
1. **Outbox Worker (`functions/automation-worker.js`):** Polls `automation_outbox`, honors `retryable` flag (`retryable === false` dead-letters immediately), enforces `maxRetries` on `deliveryUnknown` instead of looping indefinitely (`functions/automation-outbox.js`).
2. **Notifications (`functions/notifications.js`, `functions/scheduled-notifications.js`, `functions/growth.js`):** Avoids duplicate `booking_confirmed` sends when `confirmedVia` is already populated, computes `tomorrowStr` in IST (`UTC+05:30`), uses `users/{customerUid}.email` fallback for follow-ups, applies 15s MSG91 HTTP timeout, injects `BREVO_SECRETS` on `reconcileDeadLetterAlerts`.
- **Status:** **Verified in Unit & Guard Suites** (`phase2c-automation.test.js`, `automation-outbox.test.js`, `notifications.test.js`, `test:notification-guard`). Live external dispatch to WhatsApp/n8n/email requires provisioned staging/prod secrets and test recipients.
