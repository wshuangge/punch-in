// Punch In: Firebase connection (Google sign-in + one shared Firestore document).
// Loaded as a module; app.js waits for the "punchin-backend" event.
//
// Who may read and write is enforced by Firestore security rules (an email
// allowlist), not by anything in this file.
import { initializeApp } from "https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js";
import {
  initializeAuth, indexedDBLocalPersistence, browserLocalPersistence, browserPopupRedirectResolver,
  GoogleAuthProvider, onAuthStateChanged, signInWithPopup, signInWithRedirect, getRedirectResult, signOut,
  reauthenticateWithPopup, reauthenticateWithRedirect,
} from "https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js";
import {
  initializeFirestore, persistentLocalCache, doc, onSnapshot, runTransaction, setDoc,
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

// Read-only Google Calendar access, asked for separately (only when you connect it).
const CAL_SCOPE = "https://www.googleapis.com/auth/calendar.readonly";
// Google gives the browser a 1-hour access token (no refresh without a server):
// keep it on this device until it expires.
function keepCalendarToken(result) {
  const cred = result && GoogleAuthProvider.credentialFromResult(result);
  if (!cred || !cred.accessToken) return null;
  localStorage.setItem("punchin.calToken", JSON.stringify({ token: cred.accessToken, exp: Date.now() + 55 * 60 * 1000 }));
  return cred.accessToken;
}

// Errors where a popup can't work (e.g. some home-screen apps): fall back to a full-page redirect.
const NEEDS_REDIRECT = new Set([
  "auth/popup-blocked",
  "auth/operation-not-supported-in-this-environment",
  "auth/web-storage-unsupported",
]);

window.PunchBackend = {
  onUser(cb) {
    getRedirectResult(auth).then(keepCalendarToken).catch(e => console.warn("redirect sign-in:", e.code));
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
  // A still-valid calendar token on this device, or null.
  calendarToken() {
    try {
      const t = JSON.parse(localStorage.getItem("punchin.calToken") || "null");
      return t && t.exp > Date.now() ? t.token : null;
    } catch (_) { return null; }
  },
  forgetCalendarToken: () => localStorage.removeItem("punchin.calToken"),
  // Ask Google (one tap) for read-only calendar access for the signed-in account.
  async connectCalendar() {
    const p = new GoogleAuthProvider();
    p.addScope(CAL_SCOPE);
    if (auth.currentUser && auth.currentUser.email) p.setCustomParameters({ login_hint: auth.currentUser.email });
    try {
      return keepCalendarToken(await reauthenticateWithPopup(auth.currentUser, p));
    } catch (e) {
      if (NEEDS_REDIRECT.has(e.code)) { await reauthenticateWithRedirect(auth.currentUser, p); return null; }
      throw e;
    }
  },
  // Small side documents (each person's calendar), next to the main one.
  writeDoc: (id, data) => setDoc(doc(db, "spaces", id), data),
  subscribeDoc(id, onData, onError) {
    return onSnapshot(doc(db, "spaces", id), snap => onData(snap.exists() ? snap.data() : null), onError || (() => {}));
  },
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
