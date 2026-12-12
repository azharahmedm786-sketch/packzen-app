# PACKZEN — PRODUCTION INFRASTRUCTURE INVENTORY (`packzen-e7539`)

All values below were observed via read-only Firebase CLI queries (`2026-12-11`) or static inspection of repository config. **Zero secret values were accessed or printed.**

---

## 1. Core Project & Hosting Inventory
- **Firebase Project ID:** `packzen-e7539` (Display Name: `Packzen`, Project Number: `270978358338`, active `firebase use` target)
- **Hosting Site:** `packzen-e7539` -> `https://packzen-e7539.web.app` (Web App ID: `1:270978358338:web:20827d29d23b654925e1db`; `env-config.js` `PRODUCTION_HOSTS`: `packzenblr.in`, `www.packzenblr.in`, `packzen-e7539.web.app`, `packzen-e7539.firebaseapp.com`)
- **Registered Firebase Apps (`3` total):**
  - `packzen-web` (`WEB`, `1:270978358338:web:20827d29d23b654925e1db`)
  - `PackZen Android` (`ANDROID`, `1:270978358338:android:4a04c1e24507369a25e1db`)
  - `PackZen Android` (`ANDROID`, `1:270978358338:android:84d8b6ea79e820e725e1db`)
- **Firestore Database:** `projects/packzen-e7539/databases/(default)` (`STANDARD`, `FIRESTORE_NATIVE`)
- **Storage Bucket (observed in live function `FIREBASE_CONFIG`):** `packzen-e7539.firebasestorage.app`
- **Functions Service Account:** `packzen-e7539@appspot.gserviceaccount.com`
- **Runtime / Region:** `nodejs22` / `asia-south1`

---

## 2. Cloud Functions Inventory (`87` Deployed Active vs Unified Codebase)

- **Currently Deployed on `packzen-e7539` (`87` `gcfv1` functions, `0` dropped in current codebase):**
  - *HTTP / Webhooks & Orders:* `createRazorpayOrder`, `verifyRazorpayPayment`, `razorpayWebhook`, `createServiceRazorpayOrder`, `verifyServiceRazorpayPayment`, `createBalanceOrder`, `verifyBalancePayment`, `healthCheck`, `site-health` (`healthCheck`)
  - *Callables:* `createBooking`, `createServiceBooking`, `advisorCreateBooking`, `advisorCreateServiceBooking`, `recordBalanceCollection`, `adminRefundPayment`, `adminCompleteBooking`, `adminAssignDriver`, `adminGetAssignmentRecommendation`, `adminUpsertDriverProfile`, `adminReviewPartner`, `acceptJobOffer`, `declineJobOffer`, `getCompletionOtp`, `sendCompletionOtp`, `verifyCompletionOtp`, `submitLead`, `leadFinder`, `assistantAsk`, `assistantSupportRequest`, `createSentQuote`, `getSentQuote`, `adminManageStaff`, `checkAuthProvider`, `syncOAuthUserProfile`, `sendSignupOtpBrevo`, `verifySignupOtpBrevo`, `sendVerificationEmailBrevo`, `sendPasswordResetEmailBrevo`, `sendEmailChangeLinkBrevo`, `retryFailedEmailNotifications`, `sendSMS`, `retrySMS`, `sendWhatsApp`, `retryWhatsApp`, `logClientError`, `createDigitalProject`, `updateDigitalProject`, `updateDigitalProjectMilestone`, `adminGetExecutiveOverview`, `adminGetOwnerActionStream`, `adminGetCustomerUnifiedProfile`, `adminGetAnalyticsReport`, `adminGetSystemHealthReport`, `adminGetAutomationStats`, `adminGetAutomationEventDetail`, `adminRetryOutboxEvent`, `adminReconcileOutbox`, `adminTransitionWorkflowStage`, `adminGetWorkflowHistory`
  - *Firestore Triggers:* `onBookingCreatedNotify`, `onBookingUpdatedNotify`, `onBookingDoneReferral`, `onBookingLinkLead`, `onLeadScore`, `onReviewCreatedNotify`, `onCancelRequestCreatedNotify`, `onDamageClaimCreatedNotify`, `onSupportTicketCreatedNotify`, `onAccountDeletionRequestCreatedNotify`
  - *Scheduled Cron Jobs (`19` unchanged):* `abandonedQuoteSweep`, `cleanupExpiredSignupOtps`, `clientErrorDigest`, `dailyFirestoreBackup`, `intentRadarSweep`, `jobOfferSweep`, `leadNurture`, `leadSlaSweep`, `leadWinback`, `morningBriefing`, `opsDigest`, `postMoveFollowUp`, `processOutboxQueue`, `reconcileDeadLetterAlerts`, `reconcileRazorpayPayments`, `sendBookingReminders`, `sendFeedbackRequests`, `shadowAssignmentSweep`, `weeklyReport`
- **New Functions Added in Unified Workspace (to be added alongside existing `87`, no removals):**
  - *Internal Booking Manager (`6`):* `adminSearchCustomers`, `adminCreateInternalBooking`, `adminEditInternalBooking`, `adminRecordInternalPaymentAdjustment`, `adminGetBookingDetail`, `adminGetInternalBookingDashboard`
  - *Partner ID & Commission System (`7`):* `adminManagePartnerCategories`, `adminCreatePartner`, `adminUpdatePartner`, `adminListPartners`, `adminManageCommission`, `adminRecordPartnerPayout`, `getPartnerPortalSummary`
  - *Central Pricing & Packing (`4`):* `adminSavePricingConfig`, `adminGetPricingHistory`, `getPublicPricingConfig`, `calculatePackingQuote`
  - *Ecosystem & Digital (`5`):* `adminRecordLedgerEntry`, `adminUpsertServicePartner`, `adminUpdateLeadEcosystem`, `adminAddProspect`, `getCustomerDigitalProjects`
  - *Deferred Inbound Webhook Endpoint (`1`, fail-closed without Secret Manager keys):* `whatsappWebhook`

---

## 3. Secret Manager Inventory (`packzen-e7539`, Metadata Only)

| Secret Name | Production State | Latest Active Version | Reused As-Is? |
|---|---|---|---|
| `RAZORPAY_KEY_ID` | `ENABLED` | `v2` | **Yes** |
| `RAZORPAY_KEY_SECRET` | `ENABLED` | `v2` | **Yes** |
| `RAZORPAY_WEBHOOK_SECRET` | `ENABLED` | `v7` | **Yes** |
| `COMPLETION_OTP_PEPPER` | `ENABLED` | `v1` | **Yes** |
| `GOOGLE_MAPS_KEY` | `ENABLED` | `v2` | **Yes** |
| `BREVO_API_KEY` | `ENABLED` | `v1` | **Yes** |
| `BREVO_SENDER_EMAIL` | `ENABLED` | `v1` | **Yes** |
| `BREVO_SENDER_NAME` | `ENABLED` | `v1` | **Yes** |
| `MSG91_AUTHKEY` | `ENABLED` | `v1` | **Yes** |
| `N8N_WEBHOOK_URL`, `N8N_WEBHOOK_SECRET` | `404 Not Found` | — | Deferred fail-closed (`process.env`) |
| `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_BUSINESS_ACCOUNT_ID`, `WHATSAPP_WEBHOOK_VERIFY_TOKEN`, `WHATSAPP_APP_SECRET` | `404 Not Found` | — | Deferred fail-closed (`process.env`) |

---

## 4. Client & Operational Resources Audited

- **Frontend (`public/`):** `106` HTML pages verified with `0` missing local `<script>` paths. `ENV_CONFIGS.production` already holds valid live `apiKey`, `googleMapsKey`, `razorpayKey: "rzp_live_THdb3mnINBhYIr"`; `appCheckRecaptchaV3SiteKey` is `""`. `public/env-config.js` centralizes `supportEmail: "support@packzenblr.in"`.
- **Backup & Rollback Assets:** Verified present in repo root: `firebase.rollback.json`, `firestore.rules.prod_backup`, `functions_prod_backup/` (`48` files), `backup/`, and signing private key path `~/.packzen/packzen_release_key.pem` (`True`).
- **Auth Providers / IAM Inspection Note:** `gcloud` CLI is not installed in this shell environment; service account `packzen-e7539@appspot.gserviceaccount.com` was confirmed on deployed Functions metadata, while Firebase Auth Console provider toggles (`Email`, `Google`, `Phone`) & GCP API quota panels remain owner-verified via Firebase/GCP Console (`packzen-e7539` already serves active auth/email/OTP traffic cleanly).
