/* ============================================================================
 * PackZen 3.0 — Firebase Client Configuration & Dynamic App Initializer
 * ============================================================================
 * Author: Principal Frontend Security Architect
 * Target: Production (packzen-e7539) & Dedicated Staging (packzen-staging-3)
 *
 * Security Requirements:
 * 1. Resolves project identity dynamically via window.PackZenEnv.
 * 2. Production initializes packzen-e7539; Staging initializes packzen-staging-3.
 * 3. Unknown environments FAIL CLOSED and do not initialize against production.
 * 4. Checks firebase.apps.length to prevent duplicate app initialization.
 * 5. Safely handles unprovisioned staging credentials without crashing.
 * ============================================================================ */

(function initFirebase() {
  "use strict";

  try {
    if (!window.PackZenEnv && !window.ENV) {
      console.error("❌ env-config.js not loaded! Make sure it's included before firebase-config.js");
      return;
    }

    var env = window.PackZenEnv ? window.PackZenEnv.getEnvironment() : (window.ENV && window.ENV.ENVIRONMENT);
    if (!env || env === "unknown") {
      console.error("❌ Firebase initialization blocked: unknown or unapproved environment (" + (location && location.hostname) + ")");
      return;
    }

    var fbConfig = window.PackZenEnv
      ? window.PackZenEnv.getFirebaseConfig()
      : {
          apiKey: window.ENV && window.ENV.FIREBASE_AUTH_KEY,
          projectId: window.ENV && window.ENV.PROJECT_ID,
          authDomain: (window.ENV && window.ENV.PROJECT_ID) ? window.ENV.PROJECT_ID + ".firebaseapp.com" : "",
          storageBucket: (window.ENV && window.ENV.PROJECT_ID) ? window.ENV.PROJECT_ID + ".firebasestorage.app" : ""
        };

    if (!fbConfig || !fbConfig.projectId) {
      console.error("❌ Firebase initialization blocked: invalid project configuration");
      return;
    }

    // Handle unprovisioned staging environment safely
    if ((env === "staging" || env === "development") && !fbConfig.apiKey) {
      console.warn("⚠️ Staging environment detected (" + fbConfig.projectId + "), but Firebase credentials are not yet provisioned. Awaiting Phase 3C setup.");
      window._firebase = { auth: null, db: null, storage: null, functions: null };
      return;
    }

    // Initialize only if no app currently exists (prevents duplicate initialization)
    if (!firebase.apps.length) {
      firebase.initializeApp({
        apiKey: fbConfig.apiKey,
        authDomain: fbConfig.authDomain,
        projectId: fbConfig.projectId,
        storageBucket: fbConfig.storageBucket,
        messagingSenderId: fbConfig.messagingSenderId || undefined,
        appId: fbConfig.appId || undefined,
        measurementId: fbConfig.measurementId || undefined
      });
      console.log("✅ Firebase initialized for project: " + fbConfig.projectId);
    } else {
      console.log("ℹ️ Firebase app already initialized: " + firebase.app().name);
    }

    // ── Firebase App Check (Monitoring Mode Only) ──────────────────────────────
    try {
      var appCheckKey = fbConfig.appCheckRecaptchaV3SiteKey || (window.ENV && window.ENV.APPCHECK_RECAPTCHA_V3_SITE_KEY);
      if (window.firebase && firebase.appCheck && appCheckKey) {
        var isLocalhost = (
          location.hostname === "localhost" ||
          location.hostname === "127.0.0.1"
        );
        if (isLocalhost && typeof self.FIREBASE_APPCHECK_DEBUG_TOKEN === "undefined") {
          self.FIREBASE_APPCHECK_DEBUG_TOKEN = true;
        }

        var provider = new firebase.appCheck.ReCaptchaV3Provider(appCheckKey);
        firebase.appCheck().activate(provider, /* isTokenAutoRefreshEnabled */ true);
        console.log("✅ App Check activated in monitoring mode (reCAPTCHA v3)");
      } else if (!appCheckKey) {
        var pzEnv = (window.PackZenEnv && typeof window.PackZenEnv.getEnvironment === "function")
          ? window.PackZenEnv.getEnvironment()
          : "";
        if (pzEnv === "production" || pzEnv === "staging") {
          console.warn("⚠️ App Check is inactive: appCheckRecaptchaV3SiteKey is not configured for " + pzEnv + ".");
        }
      }
    } catch (err) {
      console.warn("⚠️ App Check initialization skipped or failed:", err);
    }

    var appRef = firebase.apps.length ? firebase.app() : null;
    var auth = firebase.auth ? firebase.auth() : null;
    var db = firebase.firestore ? firebase.firestore() : null;
    var storage = firebase.storage ? firebase.storage() : null;
    var functionsRef = firebase.functions && appRef ? appRef.functions("asia-south1") : null;

    // Make Firebase globally accessible (including app reference for legacy portal callers)
    window._firebase = { app: appRef, auth: auth, db: db, storage: storage, functions: functionsRef };

    // Centralized Frontend RBAC & Account-Status Helper
    // Note: Frontend checks only control UI visibility; backend rules & functions are authoritative.
    var OWNER_EMAILS = [
      "azharahmedm786@gmail.com",
      "azharahmednaz@gmail.com",
      "moveeasyblr@gmail.com"
    ];
    window.PackZenAuth = {
      OWNER_EMAILS: OWNER_EMAILS.slice(),
      async resolveSession(opts) {
        var forceRefresh = !!(opts && opts.forceRefresh);
        if (!auth || !auth.currentUser) {
          return { authenticated: false, uid: null, role: "public", suspended: false, isSuperAdmin: false, isAdmin: false, isAdvisor: false, isDriver: false, isPartner: false };
        }
        var u = auth.currentUser;
        var claims = {};
        try {
          var tokenRes = await u.getIdTokenResult(forceRefresh);
          claims = (tokenRes && tokenRes.claims) || {};
        } catch (err) {
          if (err && (err.code === "auth/user-disabled" || err.code === "auth/user-token-expired")) {
            return { authenticated: true, uid: u.uid, role: "suspended", suspended: true, isSuperAdmin: false, isAdmin: false, isAdvisor: false, isDriver: false, isPartner: false, emailVerified: !!u.emailVerified, claims: {} };
          }
        }
        var uData = null;
        if (db) {
          try {
            var snap = await db.collection("users").doc(u.uid).get();
            uData = snap && snap.exists ? (snap.data() || {}) : null;
          } catch (_) {}
        }
        var email = String(u.email || "").trim().toLowerCase();
        var emailVerified = u.emailVerified === true;
        var claimRole = typeof claims.role === "string" ? claims.role : "";
        var docRole = uData ? (uData.role || null) : null;
        var suspended =
          claims.suspended === true ||
          ["suspended", "revoked", "disabled", "inactive"].includes(String(claims.accountStatus || "").toLowerCase()) ||
          !!(uData && (uData.disabled === true || docRole === "staff_disabled" ||
            ["suspended", "revoked", "disabled", "inactive"].includes(String(uData.accountStatus || "").toLowerCase())));
        var isOwner = emailVerified && OWNER_EMAILS.includes(email);
        var isSuperAdmin = !suspended && emailVerified && (claimRole === "super_admin" || (!claimRole && isOwner));
        var isAdmin = !suspended && (isSuperAdmin || (emailVerified && claimRole === "admin"));
        var isAdvisor = !suspended && (isAdmin || ["advisor", "manager"].includes(claimRole) || (!claimRole && ["advisor", "manager"].includes(docRole)));
        var isDriver = !suspended && (claimRole === "driver" || (!claimRole && docRole === "driver"));
        // B-02 Option A: partner capability requires server-minted partnerApproved custom claim
        var hasPartnerClaim = claims.partnerApproved === true;
        var isPartner = !suspended && hasPartnerClaim;
        var role = suspended ? "suspended"
          : (isSuperAdmin ? "super_admin"
          : (isAdmin ? "admin"
          : (isAdvisor ? (docRole || claimRole || "advisor")
          : (isDriver ? "driver" : (claimRole || docRole || "customer")))));
        return {
          authenticated: true,
          uid: u.uid,
          user: u,
          email: email,
          emailVerified: emailVerified,
          role: role,
          claims: claims,
          userData: uData,
          suspended: suspended,
          isSuperAdmin: isSuperAdmin,
          isAdmin: isAdmin,
          isAdvisor: isAdvisor,
          isDriver: isDriver,
          isPartner: isPartner,
          partnerApproved: hasPartnerClaim,
          isDualPartnerDriver: isDriver && isPartner
        };
      },
      _claimSyncInFlight: null,
      _claimSyncAttempted: {},
      async ensureClaimsSynced(opts) {
        if (!auth || !auth.currentUser) return { ok: false, skipped: "signed_out" };
        var u = auth.currentUser;
        var uid = u.uid;
        var storageKey = "pz_csync_v3_" + uid;
        try {
          // 1. Check current cached JWT without forcing a network refresh first
          var curRes = await u.getIdTokenResult(false);
          var curClaims = (curRes && curRes.claims) || {};
          if (curClaims.suspended === true || ["suspended", "revoked", "disabled", "inactive"].includes(String(curClaims.accountStatus || "").toLowerCase())) {
            await this.safeSignOut("Your account has been suspended. Please contact support.");
            return { ok: false, suspended: true, claims: curClaims };
          }
          if (Number(curClaims.claimVersion || 0) >= 3 && typeof curClaims.partnerApproved === "boolean") {
            return { ok: true, refreshed: false, claims: curClaims };
          }
          // 2. Avoid refresh loops: attempt server claim sync at most once per UID per session
          var already = !!this._claimSyncAttempted[uid];
          try { if (!already && window.sessionStorage && sessionStorage.getItem(storageKey) === "1") already = true; } catch (_) {}
          if (already && !(opts && opts.force)) {
            return { ok: false, skipped: "already_attempted", claims: curClaims };
          }
          if (!functionsRef) {
            return { ok: false, skipped: "functions_unavailable", claims: curClaims };
          }
          if (this._claimSyncInFlight) return await this._claimSyncInFlight;
          this._claimSyncAttempted[uid] = true;
          try { if (window.sessionStorage) sessionStorage.setItem(storageKey, "1"); } catch (_) {}
          var selfRef = this;
          this._claimSyncInFlight = (async function () {
            try {
              var res = await functionsRef.httpsCallable("adminManageRoles")({ op: "syncMyClaims" });
              var refreshed = await u.getIdTokenResult(true);
              var nextClaims = (refreshed && refreshed.claims) || (res && res.data && res.data.claims) || {};
              if (nextClaims.suspended === true) {
                await selfRef.safeSignOut("Your account has been suspended. Please contact support.");
                return { ok: false, suspended: true, refreshed: true, claims: nextClaims };
              }
              return { ok: true, refreshed: true, claims: nextClaims };
            } catch (err) {
              var code = err && err.code || "";
              if (code === "auth/user-disabled" || code === "auth/user-token-expired" || code === "auth/id-token-revoked" || code === "permission-denied" || code === "functions/permission-denied") {
                await selfRef.safeSignOut("Your session expired or access was suspended. Please sign in again.");
                return { ok: false, signedOut: true, error: code };
              }
              return { ok: false, error: code || "sync_failed", claims: curClaims };
            } finally {
              selfRef._claimSyncInFlight = null;
            }
          })();
          return await this._claimSyncInFlight;
        } catch (err) {
          var topCode = err && err.code || "";
          if (topCode === "auth/user-disabled" || topCode === "auth/user-token-expired" || topCode === "auth/id-token-revoked") {
            await this.safeSignOut("Your session expired. Please sign in again.");
            return { ok: false, signedOut: true, error: topCode };
          }
          return { ok: false, error: topCode || "token_read_failed" };
        }
      },
      async checkAndSyncClaims() {
        return this.ensureClaimsSynced({ force: true });
      },
      async safeSignOut(msg) {
        try { if (auth) await auth.signOut(); } catch (_) {}
        if (msg && typeof window.toast === "function") window.toast(msg);
      }
    };
    console.log("✅ PackZen Firebase ready (" + fbConfig.projectId + ")!");
  } catch (e) {
    console.error("❌ Firebase init failed:", e);
  }
})();
