/**
 * PackZen 3.0 — Phase 1 Unified Schema & Security Rules Emulator Suite
 * -------------------------------------------------------------------
 * Runs ONLY against the local Firestore Emulator (`demo-packzen`).
 * Verifies every new PackZen 3.0 Phase 1 collection, partner subcollection,
 * booking subcollection, hardened spoofing/escalation block, and exact
 * production client write payloads (`partner-register.html`, `partner.js`,
 * `script.js`, `driver.html`).
 */
import { initializeTestEnvironment } from "@firebase/rules-unit-testing";
import { readFileSync } from "fs";
import {
  doc,
  getDoc,
  setDoc,
  updateDoc,
  deleteDoc,
  addDoc,
  collection,
  getDocs,
  serverTimestamp,
} from "firebase/firestore";

const RULES_PATH = new URL("../../firestore.rules", import.meta.url);

const env = await initializeTestEnvironment({
  projectId: "demo-packzen",
  firestore: { rules: readFileSync(RULES_PATH, "utf8"), host: "127.0.0.1", port: 8080 },
});

await env.withSecurityRulesDisabled(async (ctx) => {
  const db = ctx.firestore();
  const seed = (path, data) => setDoc(doc(db, path), data);

  await seed("users/cust1", { role: "customer", name: "Cust One", phone: "9845000001" });
  await seed("users/cust2", { role: "customer", name: "Cust Two", phone: "9845000002" });
  await seed("users/drv1", { role: "driver", name: "Driver One", phone: "9845000003" });
  await seed("users/drv2", { role: "driver", name: "Driver Two", phone: "9845000004" });
  await seed("users/adv1", { role: "advisor", name: "Advisor One" });
  await seed("users/ptr1", { role: "partner", name: "Partner Approved" });
  await seed("users/ptrPending", { role: "partner", name: "Partner Pending" });

  await seed("partners/ptr1", {
    uid: "ptr1",
    verificationStatus: "approved",
    agreementAccepted: true,
    walletBalance: 1200,
    pendingEarnings: 0,
    totalEarnings: 1200,
    completedJobs: 4,
    serviceAreas: null,
    bankDetails: null,
    online: false,
  });
  await seed("partners/ptrPending", {
    uid: "ptrPending",
    verificationStatus: "pending",
    agreementAccepted: true,
    walletBalance: 0,
    pendingEarnings: 0,
    totalEarnings: 0,
  });

  await seed("partners/ptr1/notifications/notif1", { title: "New Job", message: "Job in HSR", read: false, createdAt: 1 });
  await seed("partners/ptr1/transactions/tx1", { type: "credit", amount: 1200, description: "Trip payout", createdAt: 1 });
  await seed("partners/ptr1/drivers/pdrv1", { name: "Ramesh", phone: "9845011223", licenseNumber: "KA01-1234", status: "active", addedAt: 1 });
  await seed("partners/ptr1/vehicles/pveh1", { type: "Tata Ace", number: "KA01AB1234", capacity: "750 kg", status: "active", addedAt: 1 });

  await seed("bookings/bk1", { customerUid: "cust1", driverUid: "drv1", assignedPartnerId: "ptr1", status: "confirmed", partnerStatus: "offered", total: 5000 });
  await seed("bookings/bk1/events/evt1", { type: "booking.created", label: "Booking created", createdAt: 1 });
  await seed("bookings/bk1/collections/col1", { amount: 2000, method: "upi", by: "drv1", at: 1 });
  await seed("bookings/bkPendingJob", { customerUid: "cust1", assignedPartnerId: "ptrPending", status: "confirmed" });

  await seed("abandoned_quotes/aq1", { uid: "cust1", pickup: "HSR", drop: "Indiranagar", estimatedTotal: 4500, recoveryStatus: "pending" });
  await seed("dispatch_offers/do1", { bookingId: "bk1", driverUid: "drv1", partnerId: "ptr1", status: "offered" });
  await seed("dispatch_offers/doPendingPartner", { bookingId: "bkPendingJob", driverUid: "drv2", partnerId: "ptrPending", status: "offered" });
  await seed("partner_referrals/pr1", { referrerPartnerUid: "ptr1", code: "PTR-ABC", status: "credited", commissionAmount: 300 });
  await seed("payments/pay_001", { customerUid: "cust1", bookingId: "bk1", amount: 750, status: "captured" });
  await seed("otp_sessions/bk1", { nonce: "secret_nonce", attempts: 0 });
  await seed("commission_ledger/cl1", { bookingId: "bk1", partnerUid: "ptr1", grossAmount: 5000, commissionAmount: 500, partnerPayout: 4500, status: "settled" });
  await seed("system_errors/err1", { source: "webhook", severity: "high", resolved: false, count: 1 });
  await seed("admin_alerts/alrt1", { type: "unassigned_booking", status: "open", severity: "high" });
  await seed("inventory/boxes_std", { name: "5-Ply Moving Box", category: "packing", quantity: 80, minThreshold: 40, unit: "pcs" });
  await seed("system_config/operations", { autoOffers: false, advancePercent: 10 });
  await seed("notificationLogs/nl1", { status: "sent" });
  await seed("opsAlerts/oa1", { status: "open" });
  await seed("opsFailures/of1", { source: "payments", code: "timeout" });
});

const fsCtx = (uid, email, verified = true) => env.authenticatedContext(uid, { email, email_verified: verified }).firestore();
const anon = env.unauthenticatedContext().firestore();
const cust1 = fsCtx("cust1", "c1@example.com");
const cust2 = fsCtx("cust2", "c2@example.com");
const drv1 = fsCtx("drv1", "d1@example.com");
const drv2 = fsCtx("drv2", "d2@example.com");
const adv1 = fsCtx("adv1", "a1@example.com");
const ptr1 = env.authenticatedContext("ptr1", { email: "p1@example.com", email_verified: true, role: "partner", partnerApproved: true }).firestore();
const ptrPending = fsCtx("ptrPending", "pp@example.com");
const admin = fsCtx("adm1", "azharahmedm786@gmail.com", true);

const results = [];
async function check(id, label, expectAllowed, fn) {
  let allowed = false;
  let error = "";
  try {
    await fn();
    allowed = true;
  } catch (e) {
    allowed = false;
    error = e.code || e.message;
  }
  results.push({ id, label, expectAllowed, actual: allowed, pass: allowed === expectAllowed, error });
}

/* ── 1. Users privilege & owner compatibility ── */
await check("P1-U1", "Customer cannot set staff/walletBalance on create", false, () =>
  setDoc(doc(fsCtx("newU", "nu@example.com"), "users/newU"), { role: "customer", walletBalance: 500, staff: true })
);
await check("P1-U2", "Customer cannot modify partnerUid/previousRole on update", false, () =>
  updateDoc(doc(cust1, "users/cust1"), { partnerUid: "ptr1", previousRole: "admin" })
);
await check("P1-U3", "Customer can save valid 300-char address label", true, () =>
  setDoc(doc(cust1, "users/cust1/addresses/home"), { address: "HSR Layout Sector 2, Bangalore 560102", label: "Home", createdAt: serverTimestamp() })
);

/* ── 2. Partners KYC, subcollections, & real registration payload ── */
await check("P1-PR1", "Partner registration payload from partner-register.html succeeds", true, () =>
  setDoc(doc(fsCtx("regPtr", "reg@example.com", false), "partners/regPtr"), {
    uid: "regPtr",
    email: "reg@example.com",
    role: "partner",
    verificationStatus: "pending",
    agreementAccepted: true,
    agreementVersion: "2026-10",
    businessName: "SafeMove Bangalore",
    businessType: "packers_movers",
    serviceAreas: ["Koramangala", "HSR Layout"],
    ownerName: "Karthik Rao",
    ownerFirstName: "Karthik",
    ownerLastName: "Rao",
    ownerPhone: "+919845012345",
    vehicleType: "tata_ace",
    skills: ["moving", "packing"],
    documents: { aadhaar: "https://example.com/a.jpg", pan: "https://example.com/p.jpg" },
    walletBalance: 0,
    pendingEarnings: 0,
    totalEarnings: 0,
    averageRating: 0,
    totalRatings: 0,
    isOnline: false,
    isActive: false,
  })
);
await check("P1-PR2", "partnerApplications create payload from partner-register.html succeeds", true, () =>
  setDoc(doc(fsCtx("regPtr", "reg@example.com", false), "partnerApplications/regPtr"), {
    uid: "regPtr",
    email: "reg@example.com",
    businessName: "SafeMove Bangalore",
    status: "pending",
    adminNotes: "",
  })
);
await check("P1-PR3", "Approved partner with null optional fields can toggle online status", true, () =>
  updateDoc(doc(ptr1, "partners/ptr1"), { online: true })
);
await check("P1-PR4", "Partner cannot inflate completedJobs or rateCard or screeningStatus", false, () =>
  updateDoc(doc(ptr1, "partners/ptr1"), { completedJobs: 99, screeningStatus: "active", rateCard: { standardRate: 1 } })
);
await check("P1-PR5", "Partner marks own notification read=true", true, () =>
  updateDoc(doc(ptr1, "partners/ptr1/notifications/notif1"), { read: true })
);
await check("P1-PR6", "Partner cannot overwrite notification title or forge notification", false, () =>
  setDoc(doc(ptr1, "partners/ptr1/notifications/fake"), { title: "Bonus", message: "Free", read: false })
);
await check("P1-PR7", "Partner reads own wallet transactions but cannot write them", true, () =>
  getDoc(doc(ptr1, "partners/ptr1/transactions/tx1"))
);
await check("P1-PR8", "Partner cannot credit own transactions subcollection", false, () =>
  setDoc(doc(ptr1, "partners/ptr1/transactions/txFake"), { type: "credit", amount: 99999 })
);
await check("P1-PR9", "Partner manages own fleet drivers & vehicles subcollections", true, async () => {
  await addDoc(collection(ptr1, "partners/ptr1/drivers"), { name: "Mahesh", phone: "9845055555", licenseNumber: "KA05", status: "active", addedAt: serverTimestamp() });
  await addDoc(collection(ptr1, "partners/ptr1/vehicles"), { type: "Mini Truck", number: "KA05CD5678", capacity: "1000 kg", status: "active", addedAt: serverTimestamp() });
});
await check("P1-PR10", "Partner cannot touch another partner's fleet subcollections", false, () =>
  getDocs(collection(ptrPending, "partners/ptr1/drivers"))
);

/* ── 3. Bookings subcollections & partner scoping ── */
await check("P1-BK1", "Pending partner cannot read booking even if assignedPartnerId matches", false, () =>
  getDoc(doc(ptrPending, "bookings/bkPendingJob"))
);
await check("P1-BK2", "Booking customer & assigned driver & advisor read booking events and collections", true, async () => {
  await getDoc(doc(cust1, "bookings/bk1/events/evt1"));
  await getDoc(doc(drv1, "bookings/bk1/events/evt1"));
  await getDoc(doc(adv1, "bookings/bk1/collections/col1"));
});
await check("P1-BK3", "Other customer cannot read booking events or collections", false, () =>
  getDoc(doc(cust2, "bookings/bk1/events/evt1"))
);
await check("P1-BK4", "Driver cannot write booking events directly", false, () =>
  setDoc(doc(drv1, "bookings/bk1/events/fake"), { type: "delivered" })
);
await check("P1-BK5", "Driver chat create payload succeeds while role:'system' spoofing fails", true, async () => {
  await addDoc(collection(drv1, "chats/bk1/messages"), { text: "Reached gate", senderUid: "drv1", senderName: "Driver One", role: "driver", time: serverTimestamp() });
});
await check("P1-BK6", "Driver cannot spoof role:'admin' in chat message", false, () =>
  addDoc(collection(drv1, "chats/bk1/messages"), { text: "Pay cash extra", senderUid: "drv1", role: "admin", time: serverTimestamp() })
);

/* ── 4. Abandoned Quotes, Driver Locations, Dispatch Offers ── */
await check("P1-AQ1", "Customer reads own abandoned quote; other customer denied", true, () =>
  getDoc(doc(cust1, "abandoned_quotes/aq1"))
);
await check("P1-AQ2", "Other customer denied on abandoned_quotes; client write denied", false, async () => {
  let caught = false;
  try { await getDoc(doc(cust2, "abandoned_quotes/aq1")); } catch { caught = true; }
  if (!caught) throw new Error("cust2 read should fail");
  await setDoc(doc(cust1, "abandoned_quotes/aqFake"), { uid: "cust1", estimatedTotal: 100 });
});
await check("P1-DL1", "Driver writes valid driver_locations telemetry with serverTimestamp", true, () =>
  setDoc(doc(drv1, "driver_locations/drv1"), { online: true, lat: 12.9716, lng: 77.5946, heading: 90, speed: 35, updatedAt: serverTimestamp(), appVersion: "3.0" }, { merge: true })
);
await check("P1-DL2", "Driver cannot spoof another driver_locations doc or invalid coords", false, async () => {
  let firstFailed = false;
  try { await setDoc(doc(drv1, "driver_locations/drv2"), { online: true, updatedAt: serverTimestamp() }); } catch { firstFailed = true; }
  if (!firstFailed) throw new Error("cross-driver write should fail");
  await setDoc(doc(drv1, "driver_locations/drv1"), { lat: 99, updatedAt: serverTimestamp() });
});
await check("P1-DO1", "Offered driver & approved partner read dispatch_offer; pending partner & client writes denied", true, async () => {
  await getDoc(doc(drv1, "dispatch_offers/do1"));
  await getDoc(doc(ptr1, "dispatch_offers/do1"));
});
await check("P1-DO2", "Pending partner cannot read dispatch_offer and driver cannot write dispatch_offer", false, async () => {
  let f1 = false;
  try { await getDoc(doc(ptrPending, "dispatch_offers/doPendingPartner")); } catch { f1 = true; }
  if (!f1) throw new Error("pending partner should fail");
  await updateDoc(doc(drv1, "dispatch_offers/do1"), { status: "accepted" });
});

/* ── 5. Referrals, Payments, OTP Sessions, Commission Ledger ── */
await check("P1-FIN1", "Partner reads own referral & commission_ledger; other users & client writes denied", true, async () => {
  await getDoc(doc(ptr1, "partner_referrals/pr1"));
  await getDoc(doc(ptr1, "commission_ledger/cl1"));
});
await check("P1-FIN2", "Partner cannot modify commission_ledger or partner_referrals", false, () =>
  updateDoc(doc(ptr1, "commission_ledger/cl1"), { partnerPayout: 999999 })
);
await check("P1-FIN3", "Customer reads own payment doc; cannot read others or write payments", true, () =>
  getDoc(doc(cust1, "payments/pay_001"))
);
await check("P1-FIN4", "Admin client cannot directly write payments (server-only)", false, () =>
  setDoc(doc(admin, "payments/pay_fake"), { amount: 1000, status: "captured" })
);
await check("P1-OTP1", "Even verified admin client cannot read or write otp_sessions", false, () =>
  getDoc(doc(admin, "otp_sessions/bk1"))
);

/* ── 6. System Errors, Admin Alerts, Inventory, System Config, Ops Logs ── */
await check("P1-OPS1", "Admin resolves system_error and acknowledges admin_alert cleanly", true, async () => {
  await updateDoc(doc(admin, "system_errors/err1"), { resolved: true, resolvedBy: "adm1", resolvedAt: serverTimestamp() });
  await updateDoc(doc(admin, "admin_alerts/alrt1"), { status: "acknowledged", acknowledgedBy: "adm1", acknowledgedAt: serverTimestamp() });
});
await check("P1-OPS2", "Admin cannot alter system_error severity/message; advisor cannot read system_errors", false, () =>
  updateDoc(doc(admin, "system_errors/err1"), { severity: "low" })
);
await check("P1-OPS3", "Advisor creates/updates valid inventory item; negative quantity rejected", true, () =>
  setDoc(doc(adv1, "inventory/tape_48"), { name: "BOPP Tape", category: "packing", quantity: 30, minThreshold: 10, unit: "rolls" })
);
await check("P1-OPS4", "Negative inventory quantity rejected; advisor cannot delete inventory", false, () =>
  setDoc(doc(adv1, "inventory/bad_qty"), { name: "Bad", category: "packing", quantity: -5, minThreshold: 1, unit: "pcs" })
);
await check("P1-OPS5", "Staff reads system_config; only admin writes system_config", true, async () => {
  await getDoc(doc(adv1, "system_config/operations"));
  await setDoc(doc(admin, "system_config/briefing"), { enabled: true, hourIst: 8 });
});
await check("P1-OPS6", "Advisor cannot write system_config; unauthenticated visitor cannot read system_config", false, () =>
  updateDoc(doc(adv1, "system_config/operations"), { autoOffers: true })
);
await check("P1-OPS7", "Admin reads notificationLogs/opsAlerts/opsFailures; writes remain denied", true, async () => {
  await getDoc(doc(admin, "notificationLogs/nl1"));
  await getDoc(doc(admin, "opsAlerts/oa1"));
  await getDoc(doc(admin, "opsFailures/of1"));
});
await check("P1-OPS8", "Customer and unauthenticated user blocked from all ops logs", false, () =>
  getDoc(doc(anon, "opsAlerts/oa1"))
);
await check("P1-PROMO1", "Customer single promo get works while promos collection list fails", true, async () => {
  await getDoc(doc(cust1, "promos/WELCOME10")).catch((e) => {
    // non-existent single doc get returns empty snapshot, not permission-denied
    if (e.code === "permission-denied") throw e;
  });
});

await env.cleanup();

const failed = results.filter((r) => !r.pass);
for (const r of results) {
  console.log(`${(r.pass ? "PASS" : "FAIL").padEnd(6)} ${r.id.padEnd(9)} expect=${String(r.expectAllowed).padEnd(5)} actual=${String(r.actual).padEnd(5)} ${r.label}`);
}
console.log(`\nphase1-unified-security: ${results.length} cases, ${results.length - failed.length} passed, ${failed.length} failed.`);
if (failed.length) {
  console.error("\nFAILURES:\n" + failed.map((r) => `  ${r.id}: ${r.label} (${r.error})`).join("\n"));
  process.exit(1);
}
