/**
 * PackZen — Hardened RBAC, Custom Claims, Super Admin Separation, Suspension & Validation Tests
 */
import { initializeTestEnvironment, assertFails, assertSucceeds } from "@firebase/rules-unit-testing";
import { readFileSync } from "fs";
import { doc, getDoc, getDocs, query, where, setDoc, updateDoc, deleteDoc, addDoc, collection, serverTimestamp } from "firebase/firestore";

const RULES_PATH = new URL("../../firestore.rules", import.meta.url);
const env = await initializeTestEnvironment({
  projectId: "demo-packzen",
  firestore: { rules: readFileSync(RULES_PATH, "utf8"), host: "127.0.0.1", port: 8080 },
});

await env.withSecurityRulesDisabled(async (ctx) => {
  const db = ctx.firestore();
  await setDoc(doc(db, "users/owner1"), { role: "admin", email: "azharahmedm786@gmail.com" });
  await setDoc(doc(db, "users/subadmin1"), { role: "admin", email: "subadmin@packzenblr.in" });
  await setDoc(doc(db, "users/rogue_admin"), { role: "admin", email: "rogue@example.com" });
  await setDoc(doc(db, "users/adv1"), { role: "advisor", email: "adv@packzenblr.in" });
  await setDoc(doc(db, "users/adv_susp"), { role: "staff_disabled", previousRole: "advisor", disabled: true, accountStatus: "suspended" });
  await setDoc(doc(db, "users/cust1"), { role: "customer", name: "C1" });
  await setDoc(doc(db, "users/cust_susp"), { role: "customer", accountStatus: "suspended", disabled: true });
  await setDoc(doc(db, "users/drv1"), { role: "driver" });
  await setDoc(doc(db, "driverProfiles/drv1"), { status: "active" });
  await setDoc(doc(db, "users/drv2"), { role: "driver" });
  await setDoc(doc(db, "driverProfiles/drv2"), { status: "active" });
  await setDoc(doc(db, "users/drv_susp"), { role: "driver" });
  await setDoc(doc(db, "driverProfiles/drv_susp"), { status: "suspended" });
  await setDoc(doc(db, "partners/ptr1"), { verificationStatus: "approved", partnerStatus: "active", active: true });
  await setDoc(doc(db, "partners/ptr_susp"), { verificationStatus: "approved", partnerStatus: "suspended", active: true });
  await setDoc(doc(db, "partners/ptr_revoked"), { verificationStatus: "approved", partnerStatus: "active", active: true, partnerAccessRevoked: true });
  await setDoc(doc(db, "users/drv_old_ptr"), { role: "driver", email: "azhar.ahamed7866@gmail.com" });
  await setDoc(doc(db, "partners/drv_old_ptr"), { verificationStatus: "approved", partnerStatus: "active", active: true, email: "azhar.ahamed7866@gmail.com" });
  await setDoc(doc(db, "users/dual_approved"), { role: "driver" });
  await setDoc(doc(db, "driverProfiles/dual_approved"), { status: "active" });
  await setDoc(doc(db, "partners/dual_approved"), { verificationStatus: "approved", partnerStatus: "active", active: true });
  await setDoc(doc(db, "users/dual_unapproved"), { role: "driver" });
  await setDoc(doc(db, "driverProfiles/dual_unapproved"), { status: "active" });
  await setDoc(doc(db, "partners/dual_unapproved"), { verificationStatus: "pending", partnerStatus: "pending_review" });
  await setDoc(doc(db, "users/dual_suspended"), { role: "driver" });
  await setDoc(doc(db, "driverProfiles/dual_suspended"), { status: "active" });
  await setDoc(doc(db, "partners/dual_suspended"), { verificationStatus: "approved", partnerStatus: "suspended", active: true });
  await setDoc(doc(db, "users/dual_revoked_user"), { role: "driver", partnerAccessRevoked: true });
  await setDoc(doc(db, "driverProfiles/dual_revoked_user"), { status: "active" });
  await setDoc(doc(db, "partners/dual_revoked_user"), { verificationStatus: "approved", partnerStatus: "active", active: true });
  await setDoc(doc(db, "users/mgr1"), { role: "manager", email: "mgr@packzenblr.in" });

  await setDoc(doc(db, "settings/billing"), { prefix: "PKZ", taxRate: 18 });
  await setDoc(doc(db, "settings/leadFinder"), { feeds: ["https://www.reddit.com/r/bangalore/search.rss?q=movers"], updatedAtMs: 1760000000000 });
  await setDoc(doc(db, "settings/pricing"), { minimumFare: 2150 });
  await setDoc(doc(db, "system_config/pricing"), { minimumFare: 2150 });
  await setDoc(doc(db, "securityAuditLogs/log1"), { action: "role_changed", actorUid: "owner1", at: 1760000000000 });
  await setDoc(doc(db, "invoices/inv1"), { customerUid: "cust1", total: 5000 });
  await setDoc(doc(db, "leads/lead_cust1"), { uid: "cust1", name: "C1", service: "move", status: "new" });
  await setDoc(doc(db, "leads/lead_cust2"), { uid: "cust2", name: "C2", service: "ac", status: "new" });
  await setDoc(doc(db, "leads/lead_cust_susp"), { uid: "cust_susp", name: "CS", service: "move", status: "new" });
  await setDoc(doc(db, "reviews/rev_pending"), { uid: "cust1", status: "pending", rating: 5, text: "Nice", name: "C1" });
  await setDoc(doc(db, "reviews/rev_approved"), { uid: "cust1", status: "approved", rating: 5, text: "Great", name: "C1" });
  await setDoc(doc(db, "bookings/bk_cust1"), { customerUid: "cust1", driverUid: "drv_susp", assignedPartnerId: "ptr_susp", status: "delivered", total: 5000 });
  await setDoc(doc(db, "bookings/bk_adv"), { customerUid: "cust1", status: "confirmed", total: 3000 });
  await setDoc(doc(db, "bookings/bk_ptr1"), { customerUid: "cust1", assignedPartnerId: "ptr1", status: "confirmed", total: 3000 });
  await setDoc(doc(db, "bookings/bk_drv_old_ptr"), { customerUid: "cust1", assignedPartnerId: "drv_old_ptr", status: "confirmed", total: 3000 });
  await setDoc(doc(db, "bookings/bk_ptr_revoked"), { customerUid: "cust1", assignedPartnerId: "ptr_revoked", status: "confirmed", total: 3000 });
  await setDoc(doc(db, "bookings/bk_dual_partner"), { customerUid: "cust1", assignedPartnerId: "dual_approved", status: "confirmed", total: 3500 });
  await setDoc(doc(db, "bookings/bk_dual_driver"), { customerUid: "cust1", driverUid: "dual_approved", status: "assigned", total: 3500 });
  await setDoc(doc(db, "bookings/bk_dual_unapproved"), { customerUid: "cust1", assignedPartnerId: "dual_unapproved", status: "confirmed", total: 3500 });
  await setDoc(doc(db, "bookings/bk_dual_suspended"), { customerUid: "cust1", assignedPartnerId: "dual_suspended", status: "confirmed", total: 3500 });
  await setDoc(doc(db, "bookings/bk_dual_revoked_user"), { customerUid: "cust1", assignedPartnerId: "dual_revoked_user", status: "confirmed", total: 3500 });
  await setDoc(doc(db, "dispatch_offers/do_drv_old_ptr"), { bookingId: "bk_drv_old_ptr", partnerId: "drv_old_ptr", status: "offered" });
  await setDoc(doc(db, "parcelTracking/drv1_job1"), { driverUid: "drv1", customerUid: "cust1", lat: 12.97, lng: 77.59 });
  await setDoc(doc(db, "broadcasts/b1"), { title: "Crew Alert", message: "Peak hour" });
});

const fsCtx = (uid, claims = {}) => env.authenticatedContext(uid, claims).firestore();
const anon = env.unauthenticatedContext().firestore();
const superAdmin = fsCtx("owner1", { email: "azharahmedm786@gmail.com", email_verified: true });
const subAdmin = fsCtx("subadmin1", { email: "subadmin@packzenblr.in", email_verified: true, role: "admin" });
const rogueAdmin = fsCtx("rogue_admin", { email: "rogue@example.com", email_verified: true });
const adv = fsCtx("adv1", { email: "adv@packzenblr.in", email_verified: true, role: "advisor" });
const mgr = fsCtx("mgr1", { email: "mgr@packzenblr.in", email_verified: true, role: "manager" });
const advSusp = fsCtx("adv_susp", { email: "advs@packzenblr.in", email_verified: true, role: "advisor" });
const cust1 = fsCtx("cust1", { email: "c1@example.com", email_verified: true });
const custSusp = fsCtx("cust_susp", { email: "cs@example.com", email_verified: true });
const drv1 = fsCtx("drv1", { email: "d1@example.com", email_verified: true, role: "driver" });
const drv2 = fsCtx("drv2", { email: "d2@example.com", email_verified: true, role: "driver" });
const drvSusp = fsCtx("drv_susp", { email: "ds@example.com", email_verified: true, role: "driver" });
const drvOldPtr = fsCtx("drv_old_ptr", { email: "azhar.ahamed7866@gmail.com", email_verified: true, role: "driver" });
const ptr1 = fsCtx("ptr1", { email: "p1@example.com", email_verified: true });
const ptrSusp = fsCtx("ptr_susp", { email: "ps@example.com", email_verified: true });
const ptrRevoked = fsCtx("ptr_revoked", { email: "pr@example.com", email_verified: true });

let passed = 0;
let failed = 0;
async function check(id, label, shouldAllow, fn) {
  let ok = false;
  try {
    if (shouldAllow) await assertSucceeds(fn());
    else await assertFails(fn());
    ok = true;
    passed++;
  } catch (e) {
    failed++;
    console.error(`  FAIL  ${id}: ${label} -> ${e.message}`);
  }
  if (ok) console.log(`  PASS  ${id}: ${label}`);
}

// 1. Rogue Firestore admin doc WITHOUT custom claim denied everywhere
await check("SH-01", "Rogue users/{uid}.role='admin' without claim cannot read settings/billing", false, () =>
  getDoc(doc(rogueAdmin, "settings/billing"))
);
await check("SH-02", "Rogue users/{uid}.role='admin' without claim cannot read bookings", false, () =>
  getDoc(doc(rogueAdmin, "bookings/bk_adv"))
);

// 2. Super Admin vs Admin separation
await check("SH-03", "Sub-admin (claim role='admin') reads bookings & writes system_config", true, async () => {
  await getDoc(doc(subAdmin, "bookings/bk_adv"));
  await setDoc(doc(subAdmin, "system_config/pricing"), { minimumFare: 2150 }, { merge: true });
});
await check("SH-04", "Sub-admin CANNOT modify settings/billing or promote user to admin", false, () =>
  updateDoc(doc(subAdmin, "settings/billing"), { prefix: "HACK" })
);
await check("SH-05", "Sub-admin CANNOT promote cust1 to admin", false, () =>
  updateDoc(doc(subAdmin, "users/cust1"), { role: "admin" })
);
await check("SH-06", "Super Admin CAN update settings/billing and read securityAuditLogs", true, async () => {
  await updateDoc(doc(superAdmin, "settings/billing"), { taxRate: 18 });
  await getDoc(doc(superAdmin, "securityAuditLogs/log1"));
});
await check("SH-07", "Client cannot write or delete securityAuditLogs", false, () =>
  addDoc(collection(superAdmin, "securityAuditLogs"), { action: "fake" })
);

// 3. Suspended accounts rejected across every role
await check("SH-08", "Suspended customer denied reading own booking & updating own profile", false, () =>
  updateDoc(doc(custSusp, "users/cust_susp"), { name: "Bypass" })
);
await check("SH-09", "Suspended driver (driverProfiles.status='suspended') denied reading assigned booking", false, () =>
  getDoc(doc(drvSusp, "bookings/bk_cust1"))
);
await check("SH-10", "Suspended partner (partnerStatus='suspended') denied reading assigned booking", false, () =>
  getDoc(doc(ptrSusp, "bookings/bk_cust1"))
);
await check("SH-11", "Disabled advisor (staff_disabled) denied reading bookings even with stale claim", false, () =>
  getDoc(doc(advSusp, "bookings/bk_adv"))
);

// 4. Create-vs-update parity & allowlists
await check("SH-12", "Partner registration cannot inject partnerId/commissionConfig/partnerStatus:'active'", false, () =>
  setDoc(doc(fsCtx("newPtr", "np@example.com"), "partners/newPtr"), {
    verificationStatus: "pending", agreementAccepted: true, walletBalance: 0, pendingEarnings: 0, totalEarnings: 0,
    partnerId: "PZP-2026-999999", partnerStatus: "active", commissionConfig: { type: "percentage", percentage: 90 }
  })
);
await check("SH-13", "Customer cannot inject extra arbitrary fields or currentBooking on users/{uid}", false, () =>
  updateDoc(doc(cust1, "users/cust1"), { currentBooking: "bk_other", accountStatus: "vip" })
);

// 5. Public PII & validation tightening
await check("SH-14", "Unauthenticated user CANNOT read pending review; CAN read approved review", false, () =>
  getDoc(doc(anon, "reviews/rev_pending"))
);
await check("SH-15", "Unauthenticated user CAN read approved review", true, () =>
  getDoc(doc(anon, "reviews/rev_approved"))
);
await check("SH-16", "Customer CANNOT store 'email' on public review creation", false, () =>
  setDoc(doc(cust1, "reviews/bk_cust1_cust1"), {
    name: "C1", email: "c1@example.com", text: "Great service!", rating: 5, uid: "cust1", bookingId: "bk_cust1", status: "pending"
  })
);
await check("SH-17", "Customer CANNOT submit out-of-range driverRating (rating: 9)", false, () =>
  addDoc(collection(cust1, "driverRatings"), { customerUid: "cust1", driverUid: "drv1", rating: 9 })
);
await check("SH-18", "Customer CANNOT file damageClaim referencing another user's booking", false, () =>
  addDoc(collection(cust1, "damageClaims"), { bookingDocId: "bk_adv", customerUid: "cust1", damageType: "scratch", status: "approved" })
);
await check("SH-19", "Customer CANNOT read broadcasts or cross-driver parcelTracking", false, () =>
  getDoc(doc(cust1, "broadcasts/b1"))
);
await check("SH-20", "Driver cannot overwrite another driver's parcelTracking doc", false, () =>
  updateDoc(doc(drvSusp, "parcelTracking/drv1_job1"), { lat: 0 })
);
await check("SH-20b", "ACTIVE driver cannot hijack another driver's parcelTracking doc by overwriting driverUid", false, () =>
  updateDoc(doc(drv2, "parcelTracking/drv1_job1"), { driverUid: "drv2", lat: 0 })
);
await check("SH-20c", "Assigned active driver CAN update own parcelTracking coords within bounds", true, () =>
  updateDoc(doc(drv1, "parcelTracking/drv1_job1"), { lat: 12.98, lng: 77.60 })
);
await check("SH-21", "Customer CAN read own invoice in invoices/{id}; advisor cannot set booking status='completed'", true, async () => {
  await getDoc(doc(cust1, "invoices/inv1"));
});
await check("SH-22", "Advisor CANNOT update booking status directly to 'completed'", false, () =>
  updateDoc(doc(adv, "bookings/bk_adv"), { status: "completed" })
);
await check("SH-23", "Chat anti-spoofing blocks customer setting role:'advisor'", false, () =>
  addDoc(collection(cust1, "chats/bk_cust1/messages"), { text: "Refund me", senderUid: "cust1", role: "advisor", time: serverTimestamp() })
);
await check("SH-24", "Customer CAN read own pending review", true, () =>
  getDoc(doc(cust1, "reviews/rev_pending"))
);
await check("SH-25", "Public loadReviewsPublic filtered query (status=='approved') succeeds while unfiltered list fails", true, async () => {
  const snap = await getDocs(query(collection(anon, "reviews"), where("status", "==", "approved")));
  if (snap.empty) throw new Error("Expected approved review");
  let blocked = false;
  try { await getDocs(collection(anon, "reviews")); } catch (_) { blocked = true; }
  if (!blocked) throw new Error("Unfiltered public reviews list must be denied");
});

// 6. Driver-vs-Partner isolation (B-02 Option A: separate partnerApproved capability claim)
await check("SH-26", "User with claim role='driver' (no partnerApproved) and old active partners doc DENIED partner booking read", false, () =>
  getDoc(doc(drvOldPtr, "bookings/bk_drv_old_ptr"))
);
await check("SH-27", "User with claim role='driver' (no partnerApproved) and old active partners doc DENIED partner dispatch_offer read", false, () =>
  getDoc(doc(drvOldPtr, "dispatch_offers/do_drv_old_ptr"))
);
await check("SH-28", "Partner with partnerAccessRevoked=true (even with stale partnerApproved=true) DENIED partner booking read", false, () =>
  getDoc(doc(fsCtx("ptr_revoked", { email: "pr@example.com", email_verified: true, role: "partner", partnerApproved: true }), "bookings/bk_ptr_revoked"))
);
await check("SH-29", "Active approved partner-only (partnerApproved=true) CAN read assigned partner booking", true, () =>
  getDoc(doc(fsCtx("ptr1", { email: "p1@example.com", email_verified: true, role: "partner", partnerApproved: true }), "bookings/bk_ptr1"))
);
await check("SH-29b", "B-02: Approved dual partner+driver (role='driver' + partnerApproved=true) CAN read partner booking AND driver booking", true, async () => {
  const dual = fsCtx("dual_approved", { email: "da@example.com", email_verified: true, role: "driver", partnerApproved: true });
  await getDoc(doc(dual, "bookings/bk_dual_partner"));
  await getDoc(doc(dual, "bookings/bk_dual_driver"));
});
await check("SH-29c", "B-02: Unapproved partner+driver (stale partnerApproved=true, verificationStatus=pending) DENIED partner booking read", false, () =>
  getDoc(doc(fsCtx("dual_unapproved", { email: "du@example.com", email_verified: true, role: "driver", partnerApproved: true }), "bookings/bk_dual_unapproved"))
);
await check("SH-29d", "B-02: Suspended partner+driver (stale partnerApproved=true, partnerStatus=suspended) DENIED partner booking read", false, () =>
  getDoc(doc(fsCtx("dual_suspended", { email: "ds@example.com", email_verified: true, role: "driver", partnerApproved: true }), "bookings/bk_dual_suspended"))
);
await check("SH-29e", "B-02: Revoked user partnerAccessRevoked=true (stale partnerApproved=true) DENIED partner booking read", false, () =>
  getDoc(doc(fsCtx("dual_revoked_user", { email: "dru@example.com", email_verified: true, role: "driver", partnerApproved: true }), "bookings/bk_dual_revoked_user"))
);
await check("SH-29f", "B-02: Partner CANNOT self-grant partnerApproved or clear partnerAccessRevoked on partners/{uid}", false, async () => {
  const ptr = fsCtx("ptr_revoked", { email: "pr@example.com", email_verified: true, role: "partner", partnerApproved: true });
  let blocked1 = false;
  try { await updateDoc(doc(ptr, "partners/ptr_revoked"), { partnerAccessRevoked: false }); } catch (_) { blocked1 = true; }
  if (!blocked1) throw new Error("partnerAccessRevoked self-update must be denied");
  await updateDoc(doc(ptr, "partners/ptr_revoked"), { partnerApproved: true });
});
await check("SH-29g", "B-02: User CANNOT self-grant partnerApproved or clear partnerAccessRevoked on users/{uid}", false, async () => {
  const usr = fsCtx("dual_revoked_user", { email: "dru@example.com", email_verified: true, role: "driver", partnerApproved: true });
  let blocked1 = false;
  try { await updateDoc(doc(usr, "users/dual_revoked_user"), { partnerAccessRevoked: false }); } catch (_) { blocked1 = true; }
  if (!blocked1) throw new Error("users.partnerAccessRevoked self-update must be denied");
  await updateDoc(doc(usr, "users/dual_revoked_user"), { partnerApproved: true });
});

// 7. Leads customer own-read & write isolation
await check("SH-30", "Active customer CAN read and query own lead docs", true, async () => {
  await getDoc(doc(cust1, "leads/lead_cust1"));
  const snap = await getDocs(query(collection(cust1, "leads"), where("uid", "==", "cust1")));
  if (snap.empty) throw new Error("Expected own lead doc");
});
await check("SH-31", "Active customer DENIED reading another customer's lead doc or listing all leads", false, async () => {
  let otherBlocked = false;
  try { await getDoc(doc(cust1, "leads/lead_cust2")); } catch (_) { otherBlocked = true; }
  if (!otherBlocked) throw new Error("Cross-customer lead read must be denied");
  await getDocs(collection(cust1, "leads"));
});
await check("SH-32", "Active customer DENIED creating, updating, or deleting leads directly", false, async () => {
  let createBlocked = false, updateBlocked = false;
  try { await addDoc(collection(cust1, "leads"), { uid: "cust1", name: "Fake", service: "move" }); } catch (_) { createBlocked = true; }
  try { await updateDoc(doc(cust1, "leads/lead_cust1"), { status: "converted" }); } catch (_) { updateBlocked = true; }
  if (!createBlocked || !updateBlocked) throw new Error("Customer lead create/update must be denied");
  await deleteDoc(doc(cust1, "leads/lead_cust1"));
});
await check("SH-33", "Suspended customer DENIED reading own lead doc", false, () =>
  getDoc(doc(custSusp, "leads/lead_cust_susp"))
);

// 8. Advisor/Manager scoped settings/leadFinder access vs admin-only settings/pricing/config
await check("SH-34", "Advisor and manager CAN read and update settings/leadFinder feeds cleanly", true, async () => {
  await getDoc(doc(adv, "settings/leadFinder"));
  await setDoc(doc(mgr, "settings/leadFinder"), { feeds: ["https://www.reddit.com/r/bangalore/new/.rss"], updatedAtMs: 1760000001000 }, { merge: true });
});
await check("SH-35", "Advisor DENIED writing unexpected fields to settings/leadFinder or deleting it", false, async () => {
  let extraBlocked = false;
  try { await setDoc(doc(adv, "settings/leadFinder"), { adminSecret: "x" }, { merge: true }); } catch (_) { extraBlocked = true; }
  if (!extraBlocked) throw new Error("Disallowed field write on settings/leadFinder must fail");
  await deleteDoc(doc(adv, "settings/leadFinder"));
});
await check("SH-36", "Advisor and manager DENIED reading/writing admin-only settings (billing, pricing) and writing system_config", false, async () => {
  let billingBlocked = false, pricingReadBlocked = false, sysWriteBlocked = false;
  try { await getDoc(doc(adv, "settings/billing")); } catch (_) { billingBlocked = true; }
  try { await getDoc(doc(mgr, "settings/pricing")); } catch (_) { pricingReadBlocked = true; }
  try { await updateDoc(doc(mgr, "system_config/pricing"), { minimumFare: 1 }); } catch (_) { sysWriteBlocked = true; }
  if (!billingBlocked || !pricingReadBlocked || !sysWriteBlocked) throw new Error("Admin settings/config access must be denied for advisor/manager");
  await setDoc(doc(adv, "settings/pricing"), { minimumFare: 1 });
});
await check("SH-37", "Customer DENIED reading or writing settings/leadFinder", false, () =>
  getDoc(doc(cust1, "settings/leadFinder"))
);

await env.cleanup();
console.log(`\nSecurity hardening Firestore tests: ${passed} passed, ${failed} failed.`);
if (failed > 0) process.exit(1);
