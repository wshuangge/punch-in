// Firebase web config for Punch In. These values are public by design: what
// protects the data is the email allowlist in the Firestore security rules.
window.PUNCHIN_FIREBASE = {
  apiKey: "AIzaSyCIGCx7hzfnuFBH256GBQ-rkPNezhx71DA",
  authDomain: "punch-in-e53hk.firebaseapp.com",
  projectId: "punch-in-e53hk",
  storageBucket: "punch-in-e53hk.firebasestorage.app",
  messagingSenderId: "9390613741",
  appId: "1:9390613741:web:d8c33e0611301896b398e4",
};

// Email helper (Google Apps Script web app, see notify/). It checks the
// caller's Google sign-in itself, so this URL being public is fine.
window.PUNCHIN_NOTIFY_URL = "https://script.google.com/macros/s/AKfycbx9saAr5FfGrF00N-kFE9po-_xoosQGmQn8TDKmVcrzSj6vQ-g0gi7zJAUcvJt0LjNkBQ/exec";
