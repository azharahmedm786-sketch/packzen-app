/**
 * PackZen — Authenticated Storage Upload & Zero-Token Viewer Helper
 * -------------------------------------------------------------------
 * Migrates private uploads/reads (`partner-docs/`, `partners/{uid}/kyc/`,
 * `partners/{uid}/vehicles/`, `booking-docs/`) from long-lived tokenized
 * `getDownloadURL()` links (`?token=...`) to canonical `storagePath`
 * records fetched authenticated against active `storage.rules` (`getBlob` / `getBytes`).
 */
(function (root) {
  "use strict";

  var _blobCache = new Map();

  function getStorageInstance() {
    if (window._firebase && window._firebase.storage) return window._firebase.storage;
    if (window.firebase && typeof window.firebase.storage === "function") return window.firebase.storage();
    return null;
  }

  /**
   * Extract canonical Storage object path from a firebasestorage URL or pass through a raw path.
   */
  function extractStoragePath(pathOrUrl) {
    if (!pathOrUrl || typeof pathOrUrl !== "string") return "";
    var raw = pathOrUrl.trim();
    if (!/^https?:\/\//i.test(raw)) return raw.replace(/^\/+/, "");
    try {
      var u = new URL(raw);
      var m = u.pathname.match(/\/o\/(.+)$/);
      if (m && m[1]) return decodeURIComponent(m[1]);
    } catch (_) {}
    return "";
  }

  /**
   * Upload a file cleanly and return canonical metadata WITHOUT generating/storing `?token=` URLs.
   */
  async function uploadPrivateFile(storagePath, file, onProgress) {
    var st = getStorageInstance();
    if (!st || typeof st.ref !== "function") {
      throw new Error("Firebase Storage SDK unavailable.");
    }
    var ref = st.ref().child(storagePath);
    var task = ref.put(file);
    await new Promise(function (resolve, reject) {
      task.on(
        "state_changed",
        function (snap) {
          if (typeof onProgress === "function" && snap.totalBytes > 0) {
            onProgress(Math.round((snap.bytesTransferred / snap.totalBytes) * 100));
          }
        },
        reject,
        resolve
      );
    });
    return {
      storagePath: storagePath,
      mimeType: file.type || "application/octet-stream",
      size: file.size || 0,
      name: file.name || storagePath.split("/").pop(),
    };
  }

  /**
   * Fetch private Storage file using the signed-in user's active Firebase Auth ID token
   * (`Authorization: Firebase <token>`) against active Storage Security Rules — zero `?token=` bypass.
   */
  async function resolveAuthenticatedObjectUrl(pathOrUrl) {
    var path = extractStoragePath(pathOrUrl);
    if (!path) {
      if (typeof pathOrUrl === "string" && /^https?:\/\//i.test(pathOrUrl)) return pathOrUrl;
      throw new Error("Missing storage path.");
    }
    if (_blobCache.has(path)) return _blobCache.get(path);

    var st = getStorageInstance();
    var auth = window._firebase && window._firebase.auth ? window._firebase.auth : (window.firebase && window.firebase.auth ? window.firebase.auth() : null);
    var bucket = (window.ENV && window.ENV.FIREBASE_CONFIG && window.ENV.FIREBASE_CONFIG.storageBucket) ||
      (st && st.app && st.app.options && st.app.options.storageBucket) ||
      "";
    if (!bucket) {
      throw new Error("Storage bucket is not configured for the active Firebase app.");
    }

    if (auth && auth.currentUser) {
      var idToken = await auth.currentUser.getIdToken();
      var mediaUrl = "https://firebasestorage.googleapis.com/v0/b/" + encodeURIComponent(bucket) + "/o/" + encodeURIComponent(path) + "?alt=media";
      var headers = { Authorization: "Firebase " + idToken };
      if (window.PackZenEnv && typeof window.PackZenEnv.attachAppCheckHeader === "function") {
        await window.PackZenEnv.attachAppCheckHeader(headers);
      }
      var res = await fetch(mediaUrl, { headers: headers });
      if (!res.ok) {
        if (res.status === 401 || res.status === 403) throw new Error("Access denied by Storage rules.");
        throw new Error("Storage fetch failed (" + res.status + ").");
      }
      var blob = await res.blob();
      var objUrl = URL.createObjectURL(blob);
      _blobCache.set(path, objUrl);
      return objUrl;
    }

    if (typeof pathOrUrl === "string" && /^https?:\/\//i.test(pathOrUrl)) return pathOrUrl;
    throw new Error("Sign in required to view this file.");
  }

  /**
   * Open an authenticated Storage file safely in a new tab/window without leaking tokens in DOM.
   */
  async function openPrivateDocument(pathOrUrl) {
    var url = await resolveAuthenticatedObjectUrl(pathOrUrl);
    var win = window.open(url, "_blank", "noopener,noreferrer");
    if (!win) location.href = url;
    return url;
  }

  root.PackZenStorage = {
    extractStoragePath: extractStoragePath,
    uploadPrivateFile: uploadPrivateFile,
    resolveAuthenticatedObjectUrl: resolveAuthenticatedObjectUrl,
    openPrivateDocument: openPrivateDocument,
  };
})(typeof window !== "undefined" ? window : globalThis);
