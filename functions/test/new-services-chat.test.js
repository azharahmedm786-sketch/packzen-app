/** Washing machine / fridge services (painting retired Oct 2026) + chat flows + crew assistant.  node test/new-services-chat.test.js */
"use strict";
const assert = require("assert"); const fs = require("fs"); const path = require("path");
const pub = (f) => fs.readFileSync(path.join(__dirname, "..", "..", "public", f), "utf8");
const A = require("../assistant.js"), I = require("../assistant-i18n.js"), L = require("../leads.js")._leads;
let pass = 0; const ok = (m) => { pass++; console.log("  PASS  " + m); };

const seed = fs.readFileSync(path.join(__dirname, "..", "..", "tools", "seedCatalog.js"), "utf8");
for (const [id, price] of [["wm-repair-visit", 290], ["wm-install", 520], ["wm-uninstall", 350], ["fridge-repair-visit", 290], ["fridge-gas-refill", 2300]])
  assert.ok(new RegExp('id: "' + id + '",\\s+categoryId: "appliance-repair",[^}]*basePrice: ' + price + ",").test(seed), id);
assert.ok(/id: "painting-site-visit", isActive: false,/.test(seed) && /id: "painting",\s+isActive: false/.test(seed));
const eng = fs.readFileSync(path.join(__dirname, "..", "assignment-engine.js"), "utf8");
assert.ok(/"appliance-repair": "appliances"/.test(eng) && /painting: "painting"/.test(eng));
ok("catalog: refrigerator prices match the public catalog; washing machine prices and retired services remain unchanged");

const ask = (q) => A.answer(I.understand(q), {});
assert.ok(ask("my washing machine is not draining").intents.includes("appliance_repair"));
assert.ok(/₹290/.test(ask("fridge repair").reply) && /₹2,300/.test(ask("fridge gas refill").reply));
assert.ok(/no longer offers painting/.test(ask("house painting quote").reply) && ask("फ्रिज ठीक करना है").intents.includes("appliance_repair"));
assert.ok(!/painting|appliance repair/i.test(ask("pest control").reply.replace(/pest control/i, "")));
const tpl = I.TEMPLATES;
assert.ok(tpl.appliance_repair.hi() && tpl.appliance_repair.kn() && /पेंटिंग/.test(tpl.painting.hi()) && /ಪೇಂಟಿಂಗ್/.test(tpl.painting.kn()));
assert.strictEqual(L.validateLead({ name: "Asha", phone: "9845012345", service: "appliance" }).value.serviceLabel, "Washing machine / fridge repair");
ok("assistant answers appliance questions in English, Hindi and Kannada and says painting is no longer offered; leads accept appliance");

const leads = pub("pz-leads.js"), mk = pub("marketplace.js"), chat = pub("pzchatbot.js");
assert.ok(/id: "appliance"/.test(leads) && !/id: "painting"/.test(leads) && /appliance-repair/.test(leads) && !/\["painting", "Painting"\]/.test(leads));
assert.ok(/id: "appliance-repair"/.test(mk) && !/id: "painting"/.test(mk));
for (const f of ["washing-machine-repair-bangalore.html", "refrigerator-repair-bangalore.html"]) {
  const h = pub(f); assert.ok(/"@type": "FAQPage"/.test(h) && (h.match(/<h1/g) || []).length === 1 && pub("sitemap.xml").includes(f) && pub("index.html").includes(f), f);
}
ok("Book picker, callback form, services menu and 3 new SEO pages");

const fridgeGasPage = pub("refrigerator-gas-refill-bangalore.html");
assert.ok(fridgeGasPage.includes("<title>Fridge Gas Refill in Bangalore ₹2,300 with Leak Check | PackZen</title>"));
assert.ok(fridgeGasPage.includes('name="description" content="Refrigerator gas refill in Bangalore for ₹2,300'));
assert.ok(!/₹1,999|₹249/.test(fridgeGasPage));
assert.ok(/data-pz-catalog="services\/fridge-gas-refill">₹2,300/.test(fridgeGasPage));
assert.ok(/data-pz-catalog="services\/fridge-repair-visit">₹290/.test(fridgeGasPage));
const fridgeRepairPage = pub("refrigerator-repair-bangalore.html");
assert.ok(fridgeRepairPage.includes("<title>Refrigerator Repair in Bangalore — Visit ₹290, Gas Refill ₹2,300 | PackZen</title>"));
assert.ok(fridgeRepairPage.includes('name="description" content="Fridge repair in Bangalore: technician visit ₹290'));
assert.ok(fridgeRepairPage.includes('<link rel="canonical" href="https://packzenblr.in/refrigerator-repair-bangalore.html">'));
assert.ok(/data-pz-catalog="services\/fridge-repair-visit">₹290/.test(fridgeRepairPage));
assert.ok(/data-pz-catalog="services\/fridge-gas-refill">₹2,300/.test(fridgeRepairPage));
const fridgeRepairServiceSchema = [...fridgeRepairPage.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)]
  .map(([, json]) => JSON.parse(json))
  .find((schema) => schema["@type"] === "Service");
assert.ok(fridgeRepairServiceSchema, "Refrigerator repair Service JSON-LD must exist");
assert.ok(Array.isArray(fridgeRepairServiceSchema.offers), "Refrigerator repair Service JSON-LD offers must exist");
const fridgeRepairOfferPrices = Object.fromEntries(fridgeRepairServiceSchema.offers.map((offer) => [offer.name, offer.price]));
assert.strictEqual(fridgeRepairOfferPrices["Refrigerator repair — visit & diagnosis"], "290");
assert.strictEqual(fridgeRepairOfferPrices["Refrigerator gas refill with leak check"], "2300");
assert.ok(!/"price":\s*"(?:1999|249)"/.test(fridgeRepairPage), "Unapproved refrigerator prices must not appear in structured data");
ok("Refrigerator gas SEO metadata and catalog-bound prices match Firestore catalog values");

assert.ok(/flow: "book"/.test(chat) && /flow: "manage"/.test(chat) && /flow: "photo"/.test(chat) && /function flowBook/.test(chat) && /function manageForm/.test(chat) && /function flowPhoto/.test(chat));
assert.ok(/callFn\("assistantSupportRequest", \{ name: name, phone: phone, message: msg, topic: kind, consent: true \}\)/.test(chat));
assert.ok(/"reschedule", "cancel", "photo_quote"/.test(fs.readFileSync(path.join(__dirname, "..", "assistant-functions.js"), "utf8")));
assert.ok(/location\.hash !== "#bookings"/.test(pub("script.js")));
ok("chat: book in chat (guided, server prices), reschedule/cancel requests to the team, photo quotes via WhatsApp, My Bookings deep link");

const crew = pub("crew-help.js");
assert.ok(/How do I complete a job\?/.test(crew) && /collect the balance/.test(crew) && /90%/.test(crew) && /crew-help\.js/.test(pub("driver.html")));
ok("crew assistant in the crew app: online, offers, OTP completion, cash/UPI, earnings, parcels, damage, contacts");
console.log(`\nnew-services-chat: ${pass} passed, 0 failed`);
