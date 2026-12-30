/* ============================================================
   OAUTH PROFILE SYNC — PackZen
   Handles Firestore profile creation/merge for Google & Apple
   sign-in. Runs entirely server-side with the Admin SDK so it
   never needs a client-side `where("email","==",...)` query
   across the /users collection (which Firestore Security Rules
   correctly reject — a signed-in user can only read/write their
   OWN user doc, not query the whole collection by email).

   Provider identity is read from the verified Firebase Auth ID
   token (context.auth.token.firebase.sign_in_provider), never
   trusted from client input — this is what Phase 4 of the audit
   requires: provider detection must come from Firebase Auth, not
   from data the client hands us.
   ============================================================ */
const functions = require("firebase-functions/v1");
const admin     = require("firebase-admin");

const PROVIDER_MAP = { "google.com": "google", "apple.com": "apple" };
const authRbac = require("./auth-rbac");

exports.syncOAuthUserProfile = functions
  .region("asia-south1")
  .https.onCall(async (data, context) => {
    if (!context.auth) {
      throw new functions.https.HttpsError("unauthenticated", "Must be signed in.");
    }
    const callerId = await authRbac.resolveCallerIdentity(admin, context);
    if (callerId.suspended) {
      throw new functions.https.HttpsError("permission-denied", "Your account is suspended. Contact support.");
    }

    const uid = context.auth.uid;
    const signInProvider = context.auth.token?.firebase?.sign_in_provider || "";
    const providerName = PROVIDER_MAP[signInProvider];
    if (!providerName) {
      // Not an OAuth sign-in (e.g. password/custom-token) — nothing to sync here.
      throw new functions.https.HttpsError("failed-precondition", "Not an OAuth sign-in.");
    }

    const db = admin.firestore();
    const userRecord = await admin.auth().getUser(uid);
    const userRef = db.collection("users").doc(uid);
    const existingDoc = await userRef.get();

    // Case 1 — profile already exists at this UID (returning OAuth user).
    if (existingDoc.exists) {
      const role = existingDoc.data().role || "customer";
      if (role !== "customer") return { role }; // never touch a driver/admin/advisor/partner doc further
      const providers = Array.isArray(userRecord.providerData)
        ? userRecord.providerData.map((p) => p && p.providerId).filter(Boolean)
        : [signInProvider];
      await userRef.update({
        lastLoginAt: admin.firestore.FieldValue.serverTimestamp(),
        loginMethod: providerName,
        emailVerified: !!userRecord.emailVerified,
        authProviders: providers,
        accountStatus: "active"
      });
      return { role };
    }

    // Case 2 — no doc at this UID yet. Look for a pre-existing profile with
    // the same Firebase-verified email — e.g. someone who signed up with
    // a password and is now using "Continue with Google" for the first
    // time. Require BOTH Auth record and token email_verified === true so an
    // unverified OAuth claim can never hijack an existing customer profile.
    const email = userRecord.email;
    const isEmailVerified = userRecord.emailVerified === true
      && context.auth.token
      && context.auth.token.email_verified === true;
    const providers = Array.isArray(userRecord.providerData)
      ? userRecord.providerData.map((p) => p && p.providerId).filter(Boolean)
      : [signInProvider];
    if (email && isEmailVerified) {
      const emailSnap = await db.collection("users").where("email", "==", email).limit(1).get();
      if (!emailSnap.empty) {
        const existingData = emailSnap.docs[0].data() || {};
        const oldDocId = emailSnap.docs[0].id;
        if (authRbac.isRecordSuspended(existingData, {})) {
          throw new functions.https.HttpsError("permission-denied", "Your account is suspended. Contact support.");
        }
        const role = existingData.role || "customer";
        if (role !== "customer") return { role }; // do NOT migrate/delete a driver, admin, advisor, or partner doc
        const migrated = {
          ...existingData,
          email,
          emailVerified: true,
          phoneVerified: !!(userRecord.phoneNumber && (!existingData.phone || String(existingData.phone).replace(/\D/g, "").slice(-10) === String(userRecord.phoneNumber).replace(/\D/g, "").slice(-10))),
          authProviders: providers,
          loginMethod: providerName,
          [`${providerName}Linked`]: true,
          migratedFromUid: oldDocId !== uid ? oldDocId : (existingData.migratedFromUid || null),
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
          lastLoginAt: admin.firestore.FieldValue.serverTimestamp()
        };
        const oldRef = db.collection("users").doc(oldDocId);
        if (typeof db.runTransaction === "function" && oldDocId !== uid) {
          await db.runTransaction(async (tx) => {
            const freshOld = await tx.get(oldRef);
            if (!freshOld.exists) {
              tx.set(userRef, migrated);
              return;
            }
            const fd = freshOld.data() || {};
            if (authRbac.isRecordSuspended(fd, {})) {
              throw new functions.https.HttpsError("permission-denied", "Your account is suspended. Contact support.");
            }
            if ((fd.role || "customer") !== "customer") return;
            tx.set(userRef, migrated);
            tx.delete(oldRef);
          });
        } else {
          await userRef.set(migrated);
          if (oldDocId !== uid) {
            await oldRef.delete().catch((err) => {
              functions.logger.warn("oauth_migration_old_doc_delete_failed", { oldDocId, uid, error: err && err.message });
            });
          }
        }
        return { role };
      }
    }

    // Case 3 — brand new user, create a fresh customer profile.
    const refCode = uid.slice(0, 8).toUpperCase();
    await userRef.set({
      name: userRecord.displayName || (email ? email.split("@")[0] : "PackZen User"),
      email: email || "",
      phone: userRecord.phoneNumber || "",
      role: "customer",
      accountStatus: "active",
      authProviders: providers,
      loginMethod: providerName,
      phoneVerified: !!userRecord.phoneNumber,
      emailVerified: !!userRecord.emailVerified,
      prefEmail: true,
      prefSMS: true,
      marketingConsent: false,
      referralCode: refCode,
      referralCount: 0,
      referralCredits: 0,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
      lastLoginAt: admin.firestore.FieldValue.serverTimestamp()
    });
    return { role: "customer" };
  });
