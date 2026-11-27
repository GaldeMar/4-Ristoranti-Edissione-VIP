import {
  GoogleAuthProvider,
  signInWithPopup,
  signInWithEmailAndPassword,
  sendPasswordResetEmail,
  signOut,
  onAuthStateChanged,
  updateProfile,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import { auth } from "./firebase.js?v=202611272145";

const provider = new GoogleAuthProvider();
provider.setCustomParameters({ prompt: "select_account" });

export function login() {
  return signInWithPopup(auth, provider);
}

// Email + password: gli account si creano dalla console Firebase (Authentication → Utenti).
export function loginWithEmail(email, password) {
  return signInWithEmailAndPassword(auth, email.trim(), password);
}

export function resetPassword(email) {
  auth.languageCode = "it";
  return sendPasswordResetEmail(auth, email.trim());
}

// Il nome mostrato nell'app (con email/password Google non lo conosce).
export function setDisplayName(name) {
  return updateProfile(auth.currentUser, { displayName: name.trim().slice(0, 30) });
}

export function logout() {
  return signOut(auth);
}

// Chiama cb(user) a ogni login/logout (user è null se non loggato).
export function watchAuth(cb) {
  return onAuthStateChanged(auth, cb);
}
