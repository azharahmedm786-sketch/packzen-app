/**
 * PackZen 3.0 — Centralized Customer Support Contact Configuration
 * ----------------------------------------------------------------
 * Keep support@packzenblr.in as the default until a dedicated support
 * mailbox is configured via PACKZEN_SUPPORT_EMAIL. Changing the address here
 * (or via env var) propagates across server emails, receipts, and API responses.
 */
"use strict";

const SUPPORT_EMAIL = (process.env.PACKZEN_SUPPORT_EMAIL || "support@packzenblr.in").trim();
const SUPPORT_PHONE_DISPLAY = "+91 99450 95453";
const SUPPORT_PHONE_E164 = "+919945095453";
const WHATSAPP_E164 = "919945095453";

module.exports = {
  SUPPORT_EMAIL,
  SUPPORT_PHONE_DISPLAY,
  SUPPORT_PHONE_E164,
  WHATSAPP_E164
};
