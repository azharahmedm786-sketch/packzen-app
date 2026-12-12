# PACKZEN — REMAINING TASKS & BLOCKERS (`packzen-e7539` ONLY)

| Task ID | Item | Classification | Owner / Blocker |
|---|---|---|---|
| **PZ-001..004** | Staging `packzen-staging-3` provisioning & deploy | **EXCLUDED BY OWNER (`2026-12-11`)** | Owner elected to release using existing production infrastructure `packzen-e7539` only |
| **PZ-013** | Provision Firebase App Check (reCAPTCHA v3) site key in `ENV_CONFIGS.production` (`public/env-config.js`) | **BLOCKED BY OWNER** | Recommended monitoring-mode key from Firebase Console |
| **PZ-014** | Confirm & activate `tax.gstEnabled` / `tax.gstPercent` in Admin Pricing Control Center | **BLOCKED BY OWNER** | Commercial/tax sign-off |
| **PZ-015** | Legal approval/removal of `up to ₹10,000` damage-cover claim | **BLOCKED BY OWNER** | Owner policy sign-off |
| **PZ-016** | Verify `support@packzenblr.in` Zoho Mail MX/SPF/DKIM/DMARC | **BLOCKED BY OWNER** | Domain DNS + Zoho Mail admin |
| **PZ-017..020** | Bind `N8N_SECRETS` & `WHATSAPP_SECRETS`, enable Railway n8n & Meta WhatsApp Cloud API | **DEFERRED / FAIL-CLOSED** | Intentionally fail-closed until credentials exist (`7` secrets `404` on `packzen-e7539`) |
| **PZ-021** | Live post-deploy production browser smoke verification (`https://packzenblr.in`, `1366×768` & `360×800`) | **POST-DEPLOY** | Execute immediately upon `packzen-e7539` deploy |
| **PZ-022** | Build/update Android TWA (`twa/`) + `.well-known/assetlinks.json` + device QA | **BLOCKED BY OWNER** | Requires Android release signing SHA-256 & Android SDK/device |
| **PZ-023** | Git repository consolidation: discard 2 accidental root `t ===== ...` redirect files, preserve rollback backups, commit, merge into `main` & push to `origin` | **BLOCKED BY OWNER** | Required by `scripts/pz-release.js`; awaits owner approval |
| **PZ-024** | Controlled Production deploy (`packzen-e7539`) via `node scripts/pz-release.js` | **BLOCKED BY OWNER** | Awaits PZ-014/PZ-015 confirmations, PZ-023 Git sync & explicit `--confirm-production-release=packzen-e7539` approval |
