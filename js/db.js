// Accesso a Firestore. Tutto quello che legge/scrive dati passa da qui.
// Il modello dati è descritto in model.js.
import {
  collection,
  doc,
  addDoc,
  updateDoc,
  deleteDoc,
  onSnapshot,
  query,
  orderBy,
  serverTimestamp,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import { db } from "./firebase.js";
import { cleanInfo, cleanRating } from "./model.js";

const restaurantsCol = collection(db, "restaurants");

// Ascolta la lista in tempo reale: se l'altra persona aggiunge un voto, lo vedi comparire subito.
export function watchRestaurants(onChange, onError) {
  const q = query(restaurantsCol, orderBy("createdAt", "desc"));
  return onSnapshot(
    q,
    (snap) => onChange(snap.docs.map((d) => ({ id: d.id, ...d.data() }))),
    onError,
  );
}

// Restituisce l'id del nuovo ristorante.
export async function addRestaurant(fields, user) {
  const ref = await addDoc(restaurantsCol, {
    ...cleanInfo(fields),
    ratings: {},
    createdBy: user.uid,
    createdAt: serverTimestamp(),
  });
  return ref.id;
}

export function updateRestaurant(id, fields) {
  return updateDoc(doc(db, "restaurants", id), cleanInfo(fields));
}

export function deleteRestaurant(id) {
  return deleteDoc(doc(db, "restaurants", id));
}

// Salva (o sovrascrive) il voto dell'utente loggato, senza toccare quello dell'altro.
export function setRating(restaurantId, user, rating) {
  return updateDoc(doc(db, "restaurants", restaurantId), {
    [`ratings.${user.uid}`]: {
      ...cleanRating(rating),
      name: user.displayName || user.email,
      updatedAt: serverTimestamp(),
    },
  });
}
