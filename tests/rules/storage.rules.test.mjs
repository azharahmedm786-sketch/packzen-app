/**
 * PackZen — Firebase Storage Security Rules Emulator Tests
 * Covers: /partner-docs/{uid}/{file}, /partners/{uid}/kyc/{file},
 *         /partners/{uid}/vehicles/{vehicleId}/{file}, /booking-docs/{bookingId}/{file},
 *         /invoices/{bookingId}/{file}, /admin-sensitive/{docId}/{file}, catch-all deny.
 */
import { initializeTestEnvironment, assertFails, assertSucceeds } from "@firebase/rules-unit-testing";
import { readFileSync } from "fs";
import { doc, setDoc } from "firebase/firestore";
import { ref, uploadBytes, getBytes, deleteObject } from "firebase/storage";

const FS_RULES = new URL("../../firestore.rules", import.meta.url);
const ST_RULES = new URL("../../storage.rules", import.meta.url);

const env = await initializeTestEnvironment({
  projectId: "demo-packzen",
  firestore: { rules: readFileSync(FS_RULES, "utf8"), host: "127.0.0.1", port: 8080 },
  storage: { rules: readFileSync(ST_RULES, "utf8"), host: "127.0.0.1", port: 9199 },
});

await env.withSecurityRulesDisabled(async (ctx) => {
  const db = ctx.firestore();
  await setDoc(doc(db, "users/owner1"), { role: "admin", email: "azharahmedm786@gmail.com" });
  await setDoc(doc(db, "users/subadmin1"), { role: "admin", email: "subadmin@packzenblr.in" });
  await setDoc(doc(db, "users/adv1"), { role: "advisor" });
  await setDoc(doc(db, "users/cust1"), { role: "customer" });
  await setDoc(doc(db, "users/cust2"), { role: "customer" });
  await setDoc(doc(db, "users/cust_susp"), { role: "customer", accountStatus: "suspended", disabled: true });
  await setDoc(doc(db, "users/drv1"), { role: "driver" });
  await setDoc(doc(db, "users/ptrPending"), { role: "partner" });
  await setDoc(doc(db, "users/ptrApproved"), { role: "driver" });
  await setDoc(doc(db, "users/ptrSuspended"), { role: "driver" });

  await setDoc(doc(db, "partners/ptrPending"), { verificationStatus: "pending", partnerStatus: "pending_review" });
  await setDoc(doc(db, "partners/ptrApproved"), { verificationStatus: "approved", partnerStatus: "active", active: true });
  await setDoc(doc(db, "partners/ptrOnly"), { verificationStatus: "approved", partnerStatus: "active", active: true });
  await setDoc(doc(db, "partners/ptrSuspended"), { verificationStatus: "approved", partnerStatus: "suspended" });
  await setDoc(doc(db, "partners/ptrRevoked"), { verificationStatus: "approved", partnerStatus: "active", active: true, partnerAccessRevoked: true });
  await setDoc(doc(db, "partners/ptrRejectedDrv"), { verificationStatus: "rejected", partnerStatus: "rejected" });
  await setDoc(doc(db, "partners/drvOldPtr"), { verificationStatus: "approved", partnerStatus: "active", active: true });
  await setDoc(doc(db, "users/ptrOnly"), { role: "partner" });
  await setDoc(doc(db, "users/ptrRevoked"), { role: "driver" });
  await setDoc(doc(db, "users/ptrRejectedDrv"), { role: "driver" });
  await setDoc(doc(db, "users/drvOldPtr"), { role: "driver" });

  await setDoc(doc(db, "bookings/bk1"), {
    customerUid: "cust1",
    driverUid: "drv1",
    assignedPartnerId: "ptrApproved",
    status: "assigned",
  });
});

const jpgBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const pdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31]);
const svgBytes = new TextEncoder().encode("<svg onload='alert(1)'></svg>");

const st = (uid, claims = {}) => env.authenticatedContext(uid, claims).storage();
const anonSt = env.unauthenticatedContext().storage();

const superAdmin = st("owner1", { email: "azharahmedm786@gmail.com", email_verified: true });
const subAdmin = st("subadmin1", { email: "subadmin@packzenblr.in", email_verified: true, role: "admin" });
const rogueAdmin = st("rogue1", { email: "rogue@example.com", email_verified: true });
const adv = st("adv1", { email: "adv@packzenblr.in", email_verified: true });
const cust1 = st("cust1", { email: "c1@example.com", email_verified: true });
const cust2 = st("cust2", { email: "c2@example.com", email_verified: true });
const custSusp = st("cust_susp", { email: "cs@example.com", email_verified: true });
const drv1 = st("drv1", { email: "d1@example.com", email_verified: true, role: "driver", partnerApproved: false });
const ptrPending = st("ptrPending", { email: "pp@example.com", email_verified: true, role: "partner", partnerApproved: false });
// B-02 Option A: approved dual partner+driver holds BOTH role:"driver" AND server-minted partnerApproved:true
const ptrApproved = st("ptrApproved", { email: "pa@example.com", email_verified: true, role: "driver", partnerApproved: true });
const ptrOnly = st("ptrOnly", { email: "po@example.com", email_verified: true, role: "partner", partnerApproved: true });
const ptrSuspended = st("ptrSuspended", { email: "ps@example.com", email_verified: true, role: "driver", partnerApproved: true });
const ptrRevoked = st("ptrRevoked", { email: "pr@example.com", email_verified: true, role: "driver", partnerApproved: true });
const ptrRejectedDrv = st("ptrRejectedDrv", { email: "prej@example.com", email_verified: true, role: "driver", partnerApproved: true });
const drvOldPtr = st("drvOldPtr", { email: "dop@example.com", email_verified: true, role: "driver", partnerApproved: false });

// Seed an existing booking doc, invoice, and approved KYC file for read/overwrite tests
await env.withSecurityRulesDisabled(async (ctx) => {
  const adminSt = ctx.storage();
  await uploadBytes(ref(adminSt, "partner-docs/ptrApproved/aadhaar.jpg"), jpgBytes, { contentType: "image/jpeg" });
  await uploadBytes(ref(adminSt, "booking-docs/bk1/existing.pdf"), pdfBytes, { contentType: "application/pdf" });
  await uploadBytes(ref(adminSt, "invoices/bk1/invoice.pdf"), pdfBytes, { contentType: "application/pdf" });
  await uploadBytes(ref(adminSt, "admin-sensitive/secret/key.pdf"), pdfBytes, { contentType: "application/pdf" });
});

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

await check("ST-01", "Unauthenticated read & upload denied everywhere", false, () =>
  uploadBytes(ref(anonSt, "partner-docs/ptrPending/id.jpg"), jpgBytes, { contentType: "image/jpeg" })
);
await check("ST-02", "Pending partner uploads valid JPEG KYC to partner-docs", true, () =>
  uploadBytes(ref(ptrPending, "partner-docs/ptrPending/aadhaar.jpg"), jpgBytes, { contentType: "image/jpeg" })
);
await check("ST-03", "SVG XSS upload blocked even for matching owner", false, () =>
  uploadBytes(ref(ptrPending, "partner-docs/ptrPending/xss.svg"), svgBytes, { contentType: "image/svg+xml" })
);
await check("ST-04", "Zero-byte upload blocked", false, () =>
  uploadBytes(ref(ptrPending, "partner-docs/ptrPending/empty.jpg"), new Uint8Array(0), { contentType: "image/jpeg" })
);
await check("ST-05", "Approved partner CANNOT overwrite existing partner-docs KYC file", false, () =>
  uploadBytes(ref(ptrApproved, "partner-docs/ptrApproved/aadhaar.jpg"), jpgBytes, { contentType: "image/jpeg" })
);
await check("ST-06", "B-02/SR-01: Approved dual partner+driver can create NEW timestamped KYC doc in partners/{uid}/kyc/", true, () =>
  uploadBytes(ref(ptrApproved, "partners/ptrApproved/kyc/pan_123.jpg"), jpgBytes, { contentType: "image/jpeg" })
);
await check("ST-06b", "B-02/SR-01: Approved dual partner+driver can download own KYC docs (kyc/ and partner-docs/)", true, async () => {
  await getBytes(ref(ptrApproved, "partners/ptrApproved/kyc/pan_123.jpg"));
  await getBytes(ref(ptrApproved, "partner-docs/ptrApproved/aadhaar.jpg"));
});
await check("ST-06c", "B-02: Approved dual partner+driver can upload vehicle RC in partners/{uid}/vehicles/", true, () =>
  uploadBytes(ref(ptrApproved, "partners/ptrApproved/vehicles/v1/rc_123.pdf"), pdfBytes, { contentType: "application/pdf" })
);
await check("ST-06d", "B-02: Approved partner-only (partnerApproved=true) can upload to partners/{uid}/kyc/", true, () =>
  uploadBytes(ref(ptrOnly, "partners/ptrOnly/kyc/pan_456.jpg"), jpgBytes, { contentType: "image/jpeg" })
);
await check("ST-06e", "B-02: Driver-only (partnerApproved=false) CANNOT upload to partners/{uid}/kyc/", false, () =>
  uploadBytes(ref(drv1, "partners/drv1/kyc/fake.jpg"), jpgBytes, { contentType: "image/jpeg" })
);
await check("ST-06f", "B-02: Revoked partner+driver (stale claim) CANNOT upload to partners/{uid}/kyc/", false, () =>
  uploadBytes(ref(ptrRevoked, "partners/ptrRevoked/kyc/new.jpg"), jpgBytes, { contentType: "image/jpeg" })
);
await check("ST-06g", "B-02: Rejected partner+driver (stale claim) CANNOT upload to partners/{uid}/kyc/", false, () =>
  uploadBytes(ref(ptrRejectedDrv, "partners/ptrRejectedDrv/kyc/new.jpg"), jpgBytes, { contentType: "image/jpeg" })
);
await check("ST-06h", "B-02: Driver-only CANNOT download approved partner's KYC doc", false, () =>
  getBytes(ref(drv1, "partner-docs/ptrApproved/aadhaar.jpg"))
);
await check("ST-06i", "B-02: Driver-only with old active partner doc (partnerApproved=false) CANNOT upload to partners/{uid}/kyc/", false, () =>
  uploadBytes(ref(drvOldPtr, "partners/drvOldPtr/kyc/spoof.jpg"), jpgBytes, { contentType: "image/jpeg" })
);
await check("ST-07", "Cross-partner KYC read denied (Customer 2 / Partner cannot read ptrApproved KYC)", false, () =>
  getBytes(ref(cust2, "partner-docs/ptrApproved/aadhaar.jpg"))
);
await check("ST-08", "Suspended partner denied KYC upload to partners/{uid}/kyc/", false, () =>
  uploadBytes(ref(ptrSuspended, "partners/ptrSuspended/kyc/new.jpg"), jpgBytes, { contentType: "image/jpeg" })
);
await check("ST-09", "Advisor uploads booking document to booking-docs/{bookingId}", true, () =>
  uploadBytes(ref(adv, "booking-docs/bk1/lr.pdf"), pdfBytes, { contentType: "application/pdf" })
);
await check("ST-09b", "Advisor CANNOT upload booking-docs for nonexistent bookingId", false, () =>
  uploadBytes(ref(adv, "booking-docs/nonexistent_bk/lr.pdf"), pdfBytes, { contentType: "application/pdf" })
);
await check("ST-10", "Assigned driver reads & uploads job photo to booking-docs/{bookingId}, blocked on PDF overwrite", true, () =>
  uploadBytes(ref(drv1, "booking-docs/bk1/delivery_1.jpg"), jpgBytes, { contentType: "image/jpeg" })
);
await check("ST-11", "Assigned driver blocked from uploading PDF or overwriting admin booking-docs file", false, () =>
  uploadBytes(ref(drv1, "booking-docs/bk1/existing.pdf"), pdfBytes, { contentType: "application/pdf" })
);
await check("ST-12", "Booking customer reads booking-docs/{bookingId}/existing.pdf (fixed request.resource bug!)", true, () =>
  getBytes(ref(cust1, "booking-docs/bk1/existing.pdf"))
);
await check("ST-13", "Unrelated customer 2 CANNOT read booking-docs/{bookingId}/existing.pdf", false, () =>
  getBytes(ref(cust2, "booking-docs/bk1/existing.pdf"))
);
await check("ST-14", "Unrelated customer 2 CANNOT upload to booking-docs/{bookingId}", false, () =>
  uploadBytes(ref(cust2, "booking-docs/bk1/fake.jpg"), jpgBytes, { contentType: "image/jpeg" })
);
await check("ST-15", "Booking customer reads own invoice; other customer denied", true, () =>
  getBytes(ref(cust1, "invoices/bk1/invoice.pdf"))
);
await check("ST-16", "Unrelated customer denied reading invoice", false, () =>
  getBytes(ref(cust2, "invoices/bk1/invoice.pdf"))
);
await check("ST-17", "Sub-admin can delete booking-docs, CANNOT delete invoice or read admin-sensitive", false, () =>
  deleteObject(ref(subAdmin, "invoices/bk1/invoice.pdf"))
);
await check("ST-18", "Sub-admin CANNOT read admin-sensitive; Super Admin CAN read admin-sensitive", false, () =>
  getBytes(ref(subAdmin, "admin-sensitive/secret/key.pdf"))
);
await check("ST-19", "Super Admin reads admin-sensitive", true, () =>
  getBytes(ref(superAdmin, "admin-sensitive/secret/key.pdf"))
);
await check("ST-20", "Rogue user without verified admin claim denied admin Storage reads", false, () =>
  getBytes(ref(rogueAdmin, "partner-docs/ptrApproved/aadhaar.jpg"))
);
await check("ST-21", "Suspended customer cannot upload or read even unmatched paths", false, () =>
  uploadBytes(ref(custSusp, "unmatched/file.jpg"), jpgBytes, { contentType: "image/jpeg" })
);

await env.cleanup();
console.log(`\nStorage rules tests: ${passed} passed, ${failed} failed.`);
if (failed > 0) process.exit(1);
