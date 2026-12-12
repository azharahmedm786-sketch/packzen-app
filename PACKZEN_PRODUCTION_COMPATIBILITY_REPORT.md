# PACKZEN — PRODUCTION COMPATIBILITY & DATA SAFETY REPORT (`packzen-e7539`)

**Comparison Baseline:** Live `packzen-e7539` (`87` Functions, `17` Indexes, `firestore.rules.prod_backup`, `functions_prod_backup/`) vs Unified Workspace (`bca0a195` + local changes).

---

## 1. Compatibility Matrix Across Modules

| Area | Compatibility Finding | Action / Safeguard |
|---|---|---|
| **A. Internal Booking Manager** | Writes to canonical `bookings` collection using existing customer/driver/payment fields (`customerUid`, `customerName`, `phone`, `pickup`, `drop`, `date`, `status`, `total`, `paid`, `balanceDue`, `payments[]`, `division`). Existing live bookings without `payments[]` are safely initialized from `paid` baseline on first payment adjustment (`legacy_initial`). `isHistorical: true` skips live outbox notifications and `leads` creation. | **COMPATIBLE** (`internal-booking.test.js` `9/9`) |
| **B. Partner Management (`PZP-YYYY-XXXXXX`)** | Reuses `partners/{uid}` for self-registered KYC partners (`partner-review.js` assigns `partnerId` on approval only when missing) and stores sensitive KYC/PAN/bank details in `partnerPrivate/{docId}`. Preserves `partners/{uid}/transactions` while adding `partnerPayouts`, `partnerAuditLogs`, `partnerIdIndex`, and `referralCodeIndex`. | **COMPATIBLE** (`partner-management.test.js` `11/11`, `partners.test.js` `6/6`) |
| **C. Central Pricing & V4.2.0** | `pricing-engine-v2.js` identical between `functions/` and `public/`; historical bookings keep their original `pricedInput`/`quoteBreakdown`/`finalAgreedAmount` unaffected by Admin config saves. | **COMPATIBLE** (`pricing-ui-reconciliation.test.js` `3/3`) |
| **D. Finance & Ledger Schema** | Audit-verified `internal-booking.js` and `partner-management.js` write `unified-models.js`-compatible `ledger` types (`collection`, `refund`, `direct_cost`) with `refId`, `subcat`, `paymentRequestId`, preventing double counting or skipped P&L rows in `adminGetExecutiveOverview`. | **COMPATIBLE** |
| **E. Public Customer Booking & Payment Flows** | All `87` live Cloud Functions signatures (`createBooking`, `createServiceBooking`, `createRazorpayOrder`, `verifyRazorpayPayment`, `razorpayWebhook`, `createBalanceOrder`, `adminRefundPayment`, etc.) are preserved (`0` removed from `functions_prod_backup/index.js`). Optional `?partnerRef=` attribution runs in `try/catch` so invalid referral params never block customer checkout. | **BACKWARD COMPATIBLE** |
| **F. Legacy/Duplicate Prototypes Checked** | Duplicate portal HTML trees (`public/pages/advisor/*`, `public/pages/partner/*`) were already replaced with canonical redirects; `notification-service.local.js` is deprecated in favor of `email-templates.js`. Retired `#sectionParcel` admin tab was cleanly removed while historical filter support stayed intact. | **CLEAN / NO CONFLICTS** |

---

## 2. Critical Production Compatibility Findings (Must Address Before Deploy)

### Finding 1 — Firestore Composite Index Diff (`firestore.indexes.json` vs Live `17` Indexes)
Live `packzen-e7539` has `17` unique composite indexes (`__name__` stripped). Comparing against local `firestore.indexes.json` (`29` indexes):
- **`11` match identically.**
- **`18` are new in local** (required for unified Pipeline, Internal Booking Audit, Partner Payouts, Dispatch Offers, Commission Ledger, Operations Alerts, Inventory, and Support Tickets).
- **`6` exist ONLY in live production and NOT in local `firestore.indexes.json`:**
  1. `bookings`: `driverUid ASC, status ASC, createdAt DESC`
  2. `Bookings` *(capital B legacy typo)*: `driverUid ASC, status ASC, createdAt DESC`
  3. `invoices`: `customerUid ASC, createdAt DESC`
  4. `reviews`: `reviews ASC, createdAt DESC` *(legacy malformed field)*
  5. `reviews`: `uid ASC, createdAt ASC`
  6. `reviews`: `uid ASC, createdAt DESC`
- **Risk:** Deploying `firestore.indexes.json` to `packzen-e7539` with `--force` (or confirming CLI cleanup) would **delete** those `6` production-only indexes. Current repo `public/driver.html` and `public/script.js` were checked (`script.js:3155` only queries `reviews.orderBy('createdAt','desc')`), **but if legacy Android app builds (`1:270978358338:android:*`) or old cached clients query `bookings(driverUid, status, createdAt)` or `invoices(customerUid, createdAt)`, deleting them would break those queries until restored.**
- **Recommendation:** Before running `deploy --only firestore:indexes` on production, add `bookings (driverUid, status, createdAt)` and `invoices (customerUid, createdAt)` (or decide cleanly with owner approval whether `reviews (uid, createdAt)` is still queried by Android TWA/native builds).

### Finding 2 — Hardened `firestore.rules` Migration Impact on Existing Live Clients (`47` -> `98` matches)
- All `47` collection matches from `firestore.rules.prod_backup` remain present (`0` removed).
- Hardened rules intentionally block unsafe legacy patterns (e.g., direct admin writes to `bookings.driverUid` / `status = "delivered"` must use server callables `adminAssignDriver` / `adminCompleteBooking` / `adminEditInternalBooking`, and customer reviews must use deterministic doc ID `${bookingId}_${uid}` matching `public/script.js:3141`).
- **Data Migration Note:** Existing live `bookings`, `users`, `partners`, `drivers`, `ledger`, and `reviews` documents do **NOT** require destructive Firestore backfill migrations before launch; old `partners/{uid}` approved crew receive `PZP-...` only on new approvals or optional admin backfill, and `getPartnerPortalSummary` / `adminListPartners` handle partners with or without `partnerId` gracefully.

### Finding 3 — `scripts/pz-release.js` Branch & Clean Working-Tree Gate
- `pz-release.js` strictly enforces `git branch` in `["main", "firebase-hosting-migration"]`, `origin` remote sync, and **0 dirty tracked/unexpected untracked files**. Releasing directly from `feature/unified-packzen3-seo-geo` with `237` dirty entries is blocked by design until reviewed, committed, merged, and pushed.
