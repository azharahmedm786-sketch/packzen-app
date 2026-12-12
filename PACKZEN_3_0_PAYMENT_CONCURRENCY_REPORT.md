# PACKZEN 3.0 — PAYMENT & CONCURRENCY REPORT

**Audit Date:** 2026-12-05  
**Scope:** Razorpay environment isolation, Firestore transaction ordering (`read-before-write`), idempotency deduplication, webhook concurrency leases, balance payment guards, and refund reconciliation.

---

## 1. Concurrency & Transaction Ordering Fixes Verified

| Module | Issue Addressed | Remediation Implemented |
| --- | --- | --- |
| **Firestore Transaction Read-Before-Write** (`functions/digital-projects.js`, `functions/sales.js`, `functions/completion-otp.js`, `functions/assignment.js`, `functions/balance.js`, `functions/balance-payment.js`, `functions/move-payment.js`, `functions/payment-refund.js`) | Outbox helpers or payment record lookups performed reads after `tx.set`/`tx.update`, which fails Firestore transactions at runtime. | Added pure event builders (`buildBookingCreatedEvent`, `buildBookingConfirmedEvent`, `buildBookingAssignedEvent`, `buildPaymentReceivedEvent`, `buildPartnerAssignedEvent`) and `outbox.enqueueOutboxBatchTx`; moved all `emit*Tx` / `readRecords` / `promos/{code}` reads **before** any `tx.set` or `tx.update` calls. |
| **Order Creation Dedup** (`functions/move-payment.js`, `functions/catalog-payment.js`, `functions/balance-payment.js`) | Duplicate client clicks could create redundant Razorpay orders. | Added `paymentOrderLocks/{uid}_{requestId}` and optional `balanceOrderLocks` idempotency locks before order creation. |
| **Booking & Digital Project Idempotency** (`functions/index.js`, `functions/catalog-booking.js`, `functions/digital-projects.js`) | Retried booking/project requests could create duplicate documents or omit promo counters. | Enforced `bookingIdempotency` / `advisorBookingIdempotency` / `digitalProjectIdempotency/{requestId}` atomic transaction locks, deterministic balance idempotency IDs (`bal_${projectId}_${currentAdvance}_${addPay}`), and atomic `promos/{code}.used` increments. |
| **Webhook Concurrency Lease** (`functions/payment-webhook.js`) | Concurrent Razorpay webhook deliveries for the same payment could double-process or stall on transient errors. | Implemented active `"processing"` lease guard (`leaseExpiresAtMs`, cleared on transient 500 errors so retries succeed); moved `needs_review` updates into transactions checking `status !== "consumed"`; accurately recorded non-captured `pay.status` instead of marking `failed`/`refunded` as `"authorized"`. |
| **Balance & Refund Caps** (`functions/balance.js`, `functions/balance-payment.js`, `functions/payment-refund.js`, `functions/ops-alerts.js`) | Refunded bookings could accept balance payments; physical cash inflated online refund caps; balance payments couldn't be refunded cleanly; noteless webhooks double-counted admin refunds. | Blocked cash/online balance collection on `refunded`/`cancelled` bookings; excluded `cashCollected` from `onlinePaidPaiseFor`; enabled refunds across `balancePaymentId` and `onlinePaymentIds`; matched noteless webhooks to `"unknown"`/`"requested"` admin refund records; added `overpaid_refund_review` scanning in `ops-alerts.js`. |
| **Outbox Retry Bounds** (`functions/automation-outbox.js`, `functions/automation-worker.js`) | `deliveryUnknown` could retry indefinitely. | Enforced `(data.maxRetries || maxRetries)` in `recordOutboxResultTx` to dead-letter exhausted events and propagated `retryable: res.retryable === false ? false : true` in worker dispatch. |

---

## 2. Razorpay Environment Security
- `functions/payment-environment-guard.js` and `public/env-config.js` strictly reject `rzp_live_` keys in any non-production or ambiguous environment using server-side Firebase project identification (client overrides ignored).

---

## 3. Test Verification Results

| Suite | Result |
| --- | --- |
| `functions/test/concurrency-security.test.js` (strict `makeStrictDb()` failing on read-after-write) | **5 passed, 0 failed** |
| `functions/test/payment-environment-guard.test.js` | **PASS (exit 0)** |
| `functions/test/refund-flow.test.js` | **9 passed, 0 failed** |
| `functions/test/r3-payments.test.js` | **35 passed, 0 failed** |
| `functions/test/move-payment.test.js` | **40 passed, 0 failed** |
| `functions/test/balance-payment.test.js` | **PASS (exit 0)** |
| `functions/test/booking-idempotency.test.js` | **PASS (exit 0)** |
| `functions/test/phase2c-automation.test.js` | **17 passed, 0 failed** |
| `functions/test/automation-outbox.test.js` | **PASS (exit 0)** |
