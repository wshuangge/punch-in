// Punch In: Firebase connection (Google sign-in + one shared Firestore document).
// Loaded as a module; app.js waits for the "punchin-backend" event.
//
// Who may read and write is enforced by Firestore security rules (an email
// allowlist), not by anything in this file.
import { initializeApp } from "https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js";
import {
  initializeAuth, indexedDBLocalPersistence, browserLocalPersistence, browserPopupRedirectResolver,
  GoogleAuthProvider, onAuthStateChanged, signInWithPopup, signInWithRedirect, getRedirectResult, signOut,
} from "https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js";
import {
  initializeFirestore, persistentLocalCache, doc, onSnapshot, runTransaction,
} from "https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js";

const app = initializeApp(window.PUNCHIN_FIREBASE);
const auth = initializeAuth(app, {
  persistence: [indexedDBLocalPersistence, browserLocalPersistence],
  popupRedirectResolver: browserPopupRedirectResolver,
});
// Local cache: the app opens instantly and works briefly offline.
const db = initializeFirestore(app, { localCache: persistentLocalCache() });
const ref = doc(db, "spaces", "main");

const provider = new GoogleAuthProvider();
provider.setCustomParameters({ prompt: "select_account" });

// Errors where a popup can't work (e.g. some home-screen apps): fall back to a full-page redirect.
const NEEDS_REDIRECT = new Set([
  "auth/popup-blocked",
  "auth/operation-not-supported-in-this-environment",
  "auth/web-storage-unsupported",
]);

window.PunchBackend = {
  onUser(cb) {
    getRedirectResult(auth).catch(e => console.warn("redirect sign-in:", e.code));
    return onAuthStateChanged(auth, u => cb(u ? { email: u.email, name: u.displayName } : null));
  },
  async signIn() {
    try {
      await signInWithPopup(auth, provider);
    } catch (e) {
      if (NEEDS_REDIRECT.has(e.code)) return signInWithRedirect(auth, provider);
      throw e;
    }
  },
  signOut: () => signOut(auth),
  // Fresh Google-verified ID token, so the email helper knows who is asking.
  idToken: () => (auth.currentUser ? auth.currentUser.getIdToken() : Promise.resolve(null)),
  // onData(data | null, fromCache): null means the document doesn't exist yet.
  subscribe(onData, onError) {
    return onSnapshot(ref, { includeMetadataChanges: false },
      snap => onData(snap.exists() ? snap.data() : null, snap.metadata.fromCache),
      onError);
  },
  // update(current | null) -> next. May run more than once if both phones save at the same moment.
  transact(update) {
    return runTransaction(db, async tx => {
      const snap = await tx.get(ref);
      const next = update(snap.exists() ? snap.data() : null);
      tx.set(ref, next);
      return next;
    });
  },
};
window.dispatchEvent(new Event("punchin-backend"));
