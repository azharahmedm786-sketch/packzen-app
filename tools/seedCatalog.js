#!/usr/bin/env node
/**
 * PackZen — Service Catalog Seeder
 * ---------------------------------------------------------------
 * Populates: serviceCategories, services, packages, addons
 *
 * IDEMPOTENT: every document has a fixed ID and is written with
 *   .set(data, { merge: true })
 * so re-running updates prices/fields in place and never creates
 * duplicates. Fields you add by hand in the admin panel that are NOT
 * listed here are left untouched.
 *
 * !! Re-running resets the fields listed below (including basePrice and
 * !! isActive) back to the values in this file. Edit prices HERE if you
 * !! want the script to be your source of truth, or stop re-running it
 * !! once you manage prices from the admin panel.
 *
 * USAGE
 *   1. cd functions && npm install            (installs firebase-admin)
 *   2. Download a service-account key: Firebase Console → Project settings
 *      → Service accounts → Generate new private key  (keep it OUT of git)
 *   3. Windows PowerShell:
 *        $env:GOOGLE_APPLICATION_CREDENTIALS="C:\keys\packzen-admin.json"
 *        node tools/seedCatalog.js
 *      macOS / Linux:
 *        GOOGLE_APPLICATION_CREDENTIALS=/path/key.json node tools/seedCatalog.js
 *
 *   Preview without writing anything:   node tools/seedCatalog.js --dry-run
 */

"use strict";

const path = require("path");

const PROJECT_ID = process.env.GCLOUD_PROJECT || "packzen-e7539";
const DRY_RUN = process.argv.includes("--dry-run");

/* ================================================================
   SEED DATA
   Common fields on every service / package / add-on:
     name, categoryId, basePrice, pricingUnit, isActive, displayOrder
   ================================================================ */

// ── Categories ──────────────────────────────────────────────────
const categories = [
  { id: "moving",      name: "Moving Services",   icon: "🚚", displayOrder: 1, description: "Home, office and intercity relocation" },
  { id: "packing",     name: "Packing Services",  icon: "📦", displayOrder: 2, description: "Packing and unpacking with quality material tiers" },
  { id: "ac-services", name: "AC Services",       icon: "❄️", displayOrder: 3, description: "AC installation, uninstallation, servicing, gas refill and repair" },
  { id: "digital",     name: "PackZen Digital",   icon: "💻", displayOrder: 4, description: "Websites, booking & e-commerce builds, and monthly care plans" },
  { id: "appliances",  name: "Appliance Services",icon: "📺", displayOrder: 5, description: "TV mounting and appliance handling" },
  { id: "cleaning",    isActive: false, name: "Cleaning Services", icon: "\u{1F9F9}", displayOrder: 6, description: "Deep home, kitchen and bathroom cleaning" },
  { id: "handyman",    isActive: false, name: "Handyman Services", icon: "🛠️", displayOrder: 5, description: "Electrician, carpenter and plumber visits" },
  { id: "appliance-repair", name: "Washing Machine & Fridge", icon: "🧺", displayOrder: 7, description: "Washing machine and refrigerator repair, installation and gas refill" },
  { id: "painting",    isActive: false, name: "Painting",          icon: "🎨", displayOrder: 8, description: "Home and room painting — free site visit, fixed written quote" },
].map((c) => ({ isActive: true, ...c }));   // an explicit isActive: false (e.g. cleaning) wins

// ── Services ────────────────────────────────────────────────────
// pricingUnit: "fixed" | "starting_from" | "per_item" | "per_carton" | "quote"
// 1999 = minimumFare in pricing-engine-v2.js. 0 + "quote" = priced per enquiry.
const services = [
  { id: "local-house-shifting",  categoryId: "moving", name: "Local House Shifting (within Bangalore)", basePrice: 1999, pricingUnit: "starting_from", displayOrder: 1, description: "Door-to-door household shifting within the city" },
  { id: "intercity-relocation",  categoryId: "moving", name: "Intercity Relocation",                    basePrice: 0,    pricingUnit: "quote",         displayOrder: 2, description: "Long-distance household moves — quoted per route" },
  { id: "office-relocation",     categoryId: "moving", name: "Office Relocation",                       basePrice: 0,    pricingUnit: "quote",         displayOrder: 3, description: "Commercial and office shifting — quoted per inventory" },
  // Home services — owner-approved prices (2026-10-11), set just below NoBroker's Bangalore rates.
  { id: "ac-repair-inspection", categoryId: "ac-services", name: "AC Repair (inspection)", basePrice: 290,  pricingUnit: "fixed",    displayOrder: 10, description: "Technician visit and diagnosis; repair and parts quoted on site" },
  { id: "ac-service-standard",  categoryId: "ac-services", name: "AC Service",             basePrice: 500,  pricingUnit: "per_item", displayOrder: 11, description: "Filter, coil and drain cleaning, per AC" },
  { id: "ac-service-deep",      categoryId: "ac-services", name: "AC Deep Service",        basePrice: 690,  pricingUnit: "per_item", displayOrder: 12, description: "Foam/jet deep cleaning of indoor unit, per AC" },
  { id: "ac-gas-refill",        categoryId: "ac-services", name: "AC Gas Refill",          basePrice: 2760, pricingUnit: "per_item", displayOrder: 13, description: "Gas charging with leak check, per AC" },
  { id: "deep-cleaning-1bhk", isActive: false,   categoryId: "cleaning",    name: "Deep Cleaning — 1 BHK",  basePrice: 3299, pricingUnit: "fixed",    displayOrder: 20, description: "Full-home deep cleaning, furnished 1 BHK" },
  { id: "deep-cleaning-2bhk", isActive: false,   categoryId: "cleaning",    name: "Deep Cleaning — 2 BHK",  basePrice: 4299, pricingUnit: "fixed",    displayOrder: 21, description: "Full-home deep cleaning, furnished 2 BHK" },
  { id: "deep-cleaning-3bhk", isActive: false,   categoryId: "cleaning",    name: "Deep Cleaning — 3 BHK",  basePrice: 5499, pricingUnit: "fixed",    displayOrder: 22, description: "Full-home deep cleaning, furnished 3 BHK" },
  { id: "kitchen-cleaning", isActive: false,     categoryId: "cleaning",    name: "Kitchen Deep Cleaning",  basePrice: 999,  pricingUnit: "fixed",    displayOrder: 23, description: "Cabinets, slab, tiles and appliances exterior" },
  { id: "bathroom-cleaning", isActive: false,    categoryId: "cleaning",    name: "Bathroom Cleaning",      basePrice: 449,  pricingUnit: "per_item", displayOrder: 24, description: "Machine deep cleaning, per bathroom" },
  { id: "plumber-visit", isActive: false,        categoryId: "handyman",    name: "Plumber Visit",          basePrice: 149,  pricingUnit: "fixed",    displayOrder: 30, description: "Visit charge, adjusted in the final bill; work priced on site" },
  // Washing machine & refrigerator (Oct 2026 — prices approved by the owner)
  { id: "wm-repair-visit",      categoryId: "appliance-repair", name: "Washing Machine Repair (visit)",   basePrice: 290,  pricingUnit: "fixed",    displayOrder: 40, description: "Technician visit and diagnosis; repair and parts quoted on site before work" },
  { id: "wm-install",           categoryId: "appliance-repair", name: "Washing Machine Installation",     basePrice: 520,  pricingUnit: "per_item", displayOrder: 41, description: "Install and test, per machine (inlet/outlet fittings extra if needed)" },
  { id: "wm-uninstall",         categoryId: "appliance-repair", name: "Washing Machine Uninstallation",   basePrice: 350,  pricingUnit: "per_item", displayOrder: 42, description: "Safe disconnect and drain, per machine — ideal before a move" },
  { id: "fridge-repair-visit",  categoryId: "appliance-repair", name: "Refrigerator Repair (visit)",      basePrice: 290,  pricingUnit: "fixed",    displayOrder: 43, description: "Technician visit and diagnosis; repair and parts quoted on site before work" },
  { id: "fridge-gas-refill",    categoryId: "appliance-repair", name: "Refrigerator Gas Refill",          basePrice: 2300, pricingUnit: "per_item", displayOrder: 44, description: "Gas charging with leak check, per refrigerator" },
  // Painting: free site visit, then a fixed written quote
  { id: "painting-site-visit", isActive: false,  categoryId: "painting",         name: "Painting — Free Site Visit & Quote", basePrice: 0,  pricingUnit: "quote",    displayOrder: 50, description: "We inspect walls, measure and give a fixed written quote — no charge for the visit" },
].map((s) => ({ isActive: true, ...s }));

// ── Packages ────────────────────────────────────────────────────
// Moving packages by home size.
// !! PLACEHOLDER PRICES — review before going live. They are starting
// !! points only and are NOT yet connected to pricing-engine-v2.js.
const movingPackages = [
  { id: "moving-1rk",  homeSize: "1 RK / Studio", name: "1 RK / Studio Move", basePrice: 2999,  displayOrder: 1, includes: ["Tata Ace / mini truck", "1 helper", "Loading & unloading"] },
  { id: "moving-1bhk", homeSize: "1 BHK",         name: "1 BHK Move",         basePrice: 4999,  displayOrder: 2, includes: ["14 ft truck", "2 helpers", "Loading & unloading"] },
  { id: "moving-2bhk", homeSize: "2 BHK",         name: "2 BHK Move",         basePrice: 7999,  displayOrder: 3, includes: ["17 ft truck", "3 helpers", "Loading & unloading"] },
  { id: "moving-3bhk", homeSize: "3 BHK",         name: "3 BHK Move",         basePrice: 11999, displayOrder: 4, includes: ["17 ft truck", "4 helpers", "Loading & unloading"] },
  { id: "moving-4bhk", homeSize: "4 BHK / Villa", name: "4 BHK / Villa Move", basePrice: 16999, displayOrder: 5, includes: ["22 ft truck", "5 helpers", "Loading & unloading"] },
].map((p) => ({
  ...p,
  categoryId: "moving",
  pricingUnit: "starting_from",
  description: `Complete ${p.homeSize} household shifting package`,
  // Inactive: moves are priced by pricing-engine-v2.js (the booking sheet); these
  // placeholder package prices conflicted with the engine (2026-10-11 review).
  isActive: false,
}));

// Confirmed PackZen Logistics packing packages & regular carton box (Dec 2026)
// + legacy per-carton SKUs retained for compatibility; placeholder "Standard" (28) disabled.
const packingPackages = [
  { id: "packing-5-single",   name: "Up to 5 items — Single layer",  basePrice: 1200, pricingUnit: "fixed",      isActive: true,  displayOrder: 1, description: "Single-layer stretch film packing for 1–5 items (no 30 kg limit)", includes: ["Stretch film only", "1–5 items", "No 30 kg weight limit"] },
  { id: "packing-5-multi",    name: "Up to 5 items — Multi layer",   basePrice: 1800, pricingUnit: "fixed",      isActive: true,  displayOrder: 2, description: "Multi-layer foam sheet or bubble wrap + stretch film for 1–5 items (no 30 kg limit)", includes: ["Foam sheet or bubble wrap", "Outer stretch film", "1–5 items"] },
  { id: "packing-10-single",  name: "Up to 10 items — Single layer", basePrice: 2400, pricingUnit: "fixed",      isActive: true,  displayOrder: 3, description: "Single-layer stretch film packing for 6–10 items (no 30 kg limit)", includes: ["Stretch film only", "6–10 items", "No 30 kg weight limit"] },
  { id: "packing-10-multi",   name: "Up to 10 items — Multi layer",  basePrice: 3600, pricingUnit: "fixed",      isActive: true,  displayOrder: 4, description: "Multi-layer foam sheet or bubble wrap + stretch film for 6–10 items (no 30 kg limit)", includes: ["Foam sheet or bubble wrap", "Outer stretch film", "6–10 items"] },
  { id: "packing-carton-box", name: "Regular Carton Box (1.5 × 2 ft)", basePrice: 60, pricingUnit: "per_carton", isActive: true,  displayOrder: 5, description: "Regular 1.5 × 2 ft carton box (additional to packing package)", includes: ["1.5 × 2 ft regular carton box", "Additional to package"] },
  { id: "packing-basic",      name: "Basic Packing",                 basePrice: 20,   pricingUnit: "per_carton", isActive: true,  displayOrder: 11, description: "Standard corrugated cartons and tape", includes: ["Corrugated cartons", "Tape & labelling"] },
  { id: "packing-standard",   name: "Standard Packing",              basePrice: 28,   pricingUnit: "per_carton", isActive: false, displayOrder: 12, description: "Retired placeholder tier", includes: ["Retired"] },
  { id: "packing-premium",    name: "Premium Bubble Packing",        basePrice: 35,   pricingUnit: "per_carton", isActive: true,  displayOrder: 13, description: "3-layer bubble wrap and film for fragile items", includes: ["3-layer bubble wrap", "Stretch film", "Fragile-safe cartons"] },
  { id: "packing-crating",    name: "Wooden Crating",                basePrice: 60,   pricingUnit: "per_carton", isActive: true,  displayOrder: 14, description: "Wooden crating and waterproofing for high-value items", includes: ["Wooden crate", "Waterproofing", "Corner protection"] },
].map((p) => ({ ...p, categoryId: "packing" }));

const digitalPackages = [
  { id: "digital-starter",   name: "Starter Website Package",     basePrice: 7999,  displayOrder: 10, categoryId: "digital", pricingUnit: "fixed", description: "Up to 5 pages, mobile-first design, WhatsApp/call buttons & basic SEO" },
  { id: "digital-growth",    name: "Business Growth Website",     basePrice: 14999, displayOrder: 11, categoryId: "digital", pricingUnit: "fixed", description: "Up to 10 pages, booking form, Google Business Profile & analytics setup" },
  { id: "digital-ecommerce", name: "Advanced / Booking Website",  basePrice: 29999, displayOrder: 12, categoryId: "digital", pricingUnit: "starting_from", description: "Online bookings or catalog with Razorpay payments and admin panel" },
  { id: "digital-care-plan", name: "Website Care Plan (Monthly)", basePrice: 999,   displayOrder: 13, categoryId: "digital", pricingUnit: "fixed", description: "SSL monitoring, backups, updates and small monthly content changes" },
].map((p) => ({ ...p, isActive: true }));

const packages = [...movingPackages, ...packingPackages, ...digitalPackages];

// ── Add-ons ─────────────────────────────────────────────────────
// Standalone prices approved 2026-10-11. (Inside a move, the moving engine still prices AC/TV add-ons itself.)
const addons = [
  { id: "ac-installation",   categoryId: "ac-services", name: "AC Installation",    basePrice: 1900, pricingUnit: "per_item", displayOrder: 1, description: "Per AC unit" },
  { id: "ac-uninstallation", categoryId: "ac-services", name: "AC Uninstallation",  basePrice: 920,  pricingUnit: "per_item", displayOrder: 2, description: "Per AC unit" },
  { id: "tv-wall-mount", isActive: false,     categoryId: "appliances",  name: "TV Wall Mount",      basePrice: 499,  pricingUnit: "per_item", displayOrder: 3, description: "Wall-mount install / removal per TV" },
  { id: "carpenter", isActive: false,         categoryId: "handyman",    name: "Carpenter Visit",    basePrice: 149,  pricingUnit: "fixed",    displayOrder: 4, description: "Dismantling and reassembly of furniture" },
  { id: "electrician", isActive: false,       categoryId: "handyman",    name: "Electrician Visit",  basePrice: 149,  pricingUnit: "fixed",    displayOrder: 5, description: "Visit charge, adjusted in the final bill; fans, lights and fittings priced on site" },
].map((a) => ({ ...a, isActive: true }));

/* ================================================================
   WRITE LOGIC
   ================================================================ */

const COLLECTIONS = [
  { name: "serviceCategories", docs: categories },
  { name: "services",          docs: services },
  { name: "packages",          docs: packages },
  { name: "addons",            docs: addons },
];

// Light sanity checks so a typo can't seed a broken catalog.
function validate() {
  const categoryIds = new Set(categories.map((c) => c.id));
  const problems = [];
  for (const { name, docs } of COLLECTIONS) {
    const seen = new Set();
    for (const d of docs) {
      if (!d.id) problems.push(`${name}: document without id`);
      if (seen.has(d.id)) problems.push(`${name}: duplicate id "${d.id}"`);
      seen.add(d.id);
      if (!d.name) problems.push(`${name}/${d.id}: missing name`);
      if (typeof d.isActive !== "boolean") problems.push(`${name}/${d.id}: isActive must be boolean`);
      if (typeof d.displayOrder !== "number") problems.push(`${name}/${d.id}: displayOrder must be a number`);
      if (name !== "serviceCategories") {
        if (typeof d.basePrice !== "number") problems.push(`${name}/${d.id}: basePrice must be a number`);
        if (!categoryIds.has(d.categoryId)) problems.push(`${name}/${d.id}: unknown categoryId "${d.categoryId}"`);
      }
    }
  }
  return problems;
}

async function main() {
  const problems = validate();
  if (problems.length) {
    console.error("Seed data problems:\n - " + problems.join("\n - "));
    process.exit(1);
  }

  const total = COLLECTIONS.reduce((n, c) => n + c.docs.length, 0);

  if (DRY_RUN) {
    console.log(`DRY RUN — nothing written. Project: ${PROJECT_ID}`);
    for (const { name, docs } of COLLECTIONS) {
      console.log(`  ${name}: ${docs.length} docs → ${docs.map((d) => d.id).join(", ")}`);
    }
    console.log(`Total: ${total} documents.`);
    return;
  }

  // Resolve firebase-admin from /functions (where it is already a dependency).
  let admin;
  try {
    const resolved = require.resolve("firebase-admin", {
      paths: [path.join(__dirname, "..", "functions"), __dirname, process.cwd()],
    });
    admin = require(resolved);
  } catch (e) {
    console.error("firebase-admin not found. Run:  cd functions && npm install");
    process.exit(1);
  }

  admin.initializeApp({
    projectId: PROJECT_ID,
    credential: admin.credential.applicationDefault(),
  });
  const db = admin.firestore();
  const serverTs = admin.firestore.FieldValue.serverTimestamp();

  console.log(`Seeding project "${PROJECT_ID}" (${total} documents)…`);

  // Firestore batches hold up to 500 writes; we are far below, but chunk anyway.
  const writes = [];
  for (const { name, docs } of COLLECTIONS) {
    for (const { id, ...fields } of docs) {
      writes.push({ ref: db.collection(name).doc(id), data: { ...fields, updatedAt: serverTs } });
    }
  }

  for (let i = 0; i < writes.length; i += 400) {
    const batch = db.batch();
    writes.slice(i, i + 400).forEach(({ ref, data }) => batch.set(ref, data, { merge: true }));
    await batch.commit();
  }

  for (const { name, docs } of COLLECTIONS) console.log(`  ✔ ${name}: ${docs.length}`);
  console.log("Done. Safe to re-run — existing documents are updated, never duplicated.");
}

main().catch((err) => {
  console.error("Seed failed:", err.message || err);
  process.exit(1);
});
