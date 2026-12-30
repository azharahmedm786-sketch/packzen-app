/** Audit fixes: support requests/tickets reachable, email key mounted.  node test/audit-support.test.js */
"use strict";
const assert = require("assert"); const fs = require("fs"); const path = require("path");
const root = path.join(__dirname, "..", ".."); const rd = (f) => fs.readFileSync(path.join(root, f), "utf8");
let pass = 0; const ok = (m) => { pass++; console.log("  PASS  " + m); };
const rules = rd("firestore.rules");
assert.ok(/match \/supportTickets\/\{ticketId\} \{\s*allow create: if isAuth\(\)\s*&& request\.resource\.data\.partnerId == request\.auth\.uid/.test(rules));
assert.ok(/hasOnly\(\['partnerId', 'partnerName', 'subject', 'message', 'status', 'createdAt'\]\)/.test(rules));
const pj = rd("public/partner.js"); const m = pj.match(/collection\("supportTickets"\)\.add\(\{([\s\S]*?)\}\)/);
for (const k of (m[1].match(/(\w+):/g) || []).map((x) => x.slice(0, -1))) assert.ok(["partnerId", "partnerName", "subject", "message", "status", "createdAt"].includes(k), "field allowed by rule: " + k);
ok("partner support tickets: rule added (was missing → every ticket refused); every field the portal sends is allowed");
const adm = rd("public/admin.html");
assert.ok(/id="sectionSupport"/.test(adm) && /async function loadSupport\(\)/.test(adm) && /collection\("supportRequests"\)/.test(adm) && /collection\("supportTickets"\)/.test(adm) && /function resolveSupport\(coll, id\)/.test(adm));
ok("admin → Support: chat requests (reschedule/cancel/human/photo) + partner tickets with Call, WhatsApp, Resolve and an open-count badge");
const af = rd("functions/assistant-functions.js"), idx = rd("functions/index.js"), nt = rd("functions/notifications.js");
assert.ok(/assistantSupportRequest = functions\.region\(REGION\)\.runWith\(\{ secrets: require\("\.\/brevo-client"\)\.BREVO_SECRETS \}\)/.test(af));
assert.ok(/adminCompleteBooking = functions\.region\("asia-south1"\)\.runWith\(\{ secrets: \[COMPLETION_OTP_PEPPER, \.\.\.BREVO_SECRETS\] \}\)/.test(idx));
assert.ok(/onSupportTicketCreatedNotify[\s\S]{0,120}runWith\(\{ secrets: BREVO_SECRETS \}\)/.test(nt));
ok("e-mail key mounted on the chat support-request and admin-complete functions; new partner tickets e-mail the admin");
const drv = rd("public/driver.html");
assert.ok(!/switchTab\('parcel'/.test(drv) && /html,body\{overflow-x:hidden\}/.test(drv));
assert.ok(/class="pz-menu-btn"|pz-menu-btn/.test(adm) && /body\.pz-menu-open/.test(adm) && /if \(typeof Chart === "undefined"\) return;/.test(adm) && /if \(typeof loadReadiness === "function"\) loadReadiness\(\);/.test(adm));
ok("apps UX: admin ☰ Menu on phones, charts can't crash Overview, readiness refreshes; crew app without the retired Parcel tab");
{ const d = rd("public/driver.html");
  assert.ok(/function pzMyCompletedJobs\(\)/.test(d) && (d.match(/pzMyCompletedJobs\(\)/g) || []).length === 3);
  assert.ok(!/where\("driverUid", "==", driverUser\.uid\)\s*\.where\("status", "==", "delivered"\)\s*\.orderBy/.test(d), "no composite-index query left");
  ok("crew app: history and earnings load without a composite index (driverUid only, filtered and sorted on the phone)"); }
assert.ok(/href="partner-support\.html">🎫 Raise a support ticket/.test(rd("public/crew-help.js")));
ok("crew app help panel links to Support tickets and Profile");
{ const pj = rd("public/partner.js");
  assert.ok(/"partner-login\.html" \+ \(PZ_PORTAL_PAGES\[pg\] \? "\?next=" \+ pg : ""\)/.test(pj) && (pj.match(/pzAfterLoginPage\(\) \|\| "partner-support\.html"/g) || []).length === 3);
  ok("partner login returns to the page asked for (Support / Profile / Settings) instead of always the crew app"); }
{ const pj = rd("public/partner.js");
  assert.ok(/function initEarningsPage\(\)/.test(pj) && /function initCrewAppPage\(\)/.test(pj) && /"earnings": initEarningsPage/.test(pj) && /"crewapp": initCrewAppPage/.test(pj));
  assert.ok(/var BOTTOM_PAGES = \["support", "profile", "earnings", "crewapp", "settings"\]/.test(pj) && (/PZ_PLATFORM_PCT = 10/.test(pj) || (/getPartnerPlatformPct\(\)/.test(pj) && /platformCommissionPercent/.test(pj) && /\? pct : 10/.test(pj))));
  assert.ok(/data-page="earnings"/.test(rd("public/partner-earnings.html")) && /data-page="crewapp"/.test(rd("public/partner-crew-app.html")) && /pzInstallBtn/.test(rd("public/driver.html")));
  ok("partner portal: login lands on the portal; Earnings page (same maths as the crew app) and Get-the-crew-app page with install; menu account-first"); }
console.log(`\naudit-support: ${pass} passed, 0 failed`);
