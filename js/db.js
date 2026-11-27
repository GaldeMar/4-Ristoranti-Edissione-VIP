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
import { db } from "./firebase.js?v=202611272145";
import { cleanInfo, cleanRating } from "./model.js?v=202611272145";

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

const ratingDoc = (user, rating) => ({
  ...cleanRating(rating),
  name: user.displayName || user.email,
  updatedAt: serverTimestamp(),
});

// status "tried" (Hall of Fame, con il voto di chi lo aggiunge) o "todo" (da provare).
// Restituisce l'id del nuovo ristorante.
export async function addRestaurant(fields, user, { status = "tried", rating = null } = {}) {
  const ref = await addDoc(restaurantsCol, {
    ...cleanInfo(fields),
    status,
    ratings: rating ? { [user.uid]: ratingDoc(user, rating) } : {},
    createdBy: user.uid,
    createdByName: user.displayName || "",
    createdAt: serverTimestamp(),
  });
  return ref.id;
}

// Da "da provare" alla Hall of Fame: data della visita, prezzo e voto di chi lo promuove.
export function promoteRestaurant(id, user, rating, visitedAt, price) {
  const info = cleanInfo({ visitedAt, price });
  return updateDoc(doc(db, "restaurants", id), {
    status: "tried",
    visitedAt: info.visitedAt,
    price: info.price,
    [`ratings.${user.uid}`]: ratingDoc(user, rating),
  });
}

export function updateRestaurant(id, fields) {
  return updateDoc(doc(db, "restaurants", id), cleanInfo(fields));
}

// Dopo un cambio di nome: aggiorna il nome nei voti già dati e nei posti aggiunti da questa persona.
export async function renameEverywhere(user, restaurants) {
  const name = user.displayName || user.email;
  await Promise.all(
    restaurants
      .filter((r) => r.ratings?.[user.uid] || r.createdBy === user.uid)
      .map((r) => {
        const fields = {};
        if (r.ratings?.[user.uid]) fields[`ratings.${user.uid}.name`] = name;
        if (r.createdBy === user.uid) fields.createdByName = user.displayName || "";
        return updateDoc(doc(db, "restaurants", r.id), fields);
      }),
  );
}

export function deleteRestaurant(id) {
  return deleteDoc(doc(db, "restaurants", id));
}

// Salva (o sovrascrive) il voto dell'utente loggato, senza toccare quello dell'altro.
export function setRating(restaurantId, user, rating) {
  return updateDoc(doc(db, "restaurants", restaurantId), {
    [`ratings.${user.uid}`]: ratingDoc(user, rating),
  });
}
