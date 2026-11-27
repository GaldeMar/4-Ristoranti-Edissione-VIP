// Modalità demo (apri la pagina con ?demo in fondo all'indirizzo).
// Stesse funzioni di auth.js + db.js, ma con dati finti in memoria:
// serve a provare l'interfaccia senza Firebase. Ricaricando la pagina si riparte da capo.
import { cleanInfo, cleanRating } from "./model.js?v=202611272145";

const ME = { uid: "demo-io", displayName: "Demo", email: "demo@example.com" };
const OTHER = "demo-altro";

const daysAgo = (n) => {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return d;
};
const iso = (d) => d.toISOString().slice(0, 10);

function sample(id, info, days, ratings) {
  return { id, ...cleanInfo({ ...info, visitedAt: iso(daysAgo(days)) }), status: "tried", ratings, createdBy: ME.uid, createdByName: "Demo", createdAt: daysAgo(days) };
}
function wish(id, info, days, byMe) {
  return { id, ...cleanInfo(info), status: "todo", ratings: {}, createdBy: byMe ? ME.uid : OTHER, createdByName: byMe ? "Demo" : "Alex", createdAt: daysAgo(days) };
}
const vote = (name, score, extra = {}) => ({ ...cleanRating({ score, ...extra }), name, updatedAt: new Date() });

let data = [
  sample("r1", { name: "Trattoria del Portico", city: "Bologna", cuisine: "Emiliana", price: 2, address: "Via dei Portici 12" }, 3, {
    [ME.uid]: vote("Demo", 9, { food: 9, service: 8, value: 9, again: "yes", note: "Tortellini in brodo pazzeschi" }),
    [OTHER]: vote("Alex", 8, { food: 9, service: 7, again: "yes" }),
  }),
  sample("r2", { name: "Kenzo Sushi Bar", city: "Milano", cuisine: "Giapponese", price: 3 }, 12, {
    [ME.uid]: vote("Demo", 7, { again: "maybe" }),
    [OTHER]: vote("Alex", 6, { food: 7, service: 5, value: 5, again: "no", note: "Buono ma caro, servizio lento" }),
  }),
  sample("r3", { name: "Pizzeria Forno Antico", city: "Bologna", cuisine: "Pizza", price: 1 }, 20, {
    [OTHER]: vote("Alex", 8, { again: "yes" }),
  }),
  sample("r4", { name: "Osteria La Lanterna", city: "Firenze", cuisine: "Toscana", price: 3 }, 45, {
    [ME.uid]: vote("Demo", 5, { food: 6, service: 4, again: "no" }),
    [OTHER]: vote("Alex", 6, { again: "no" }),
  }),
  wish("t1", { name: "Ramen Ichiban", city: "Milano", cuisine: "Giapponese" }, 2, false),
  wish("t2", { name: "Agriturismo Le Querce", city: "Colli Bolognesi", cuisine: "Emiliana" }, 9, true),
];

let current = ME;
let authCb = null;
const listeners = new Set();

const snapshot = () => structuredClone(data);
const emit = () => listeners.forEach((cb) => cb(snapshot()));
const find = (id) => {
  const r = data.find((x) => x.id === id);
  if (!r) throw new Error("Ristorante non trovato");
  return r;
};

export function watchAuth(cb) {
  authCb = cb;
  setTimeout(() => cb(current), 150);
  return () => { authCb = null; };
}
export async function login() { current = ME; authCb?.(current); }
export async function loginWithEmail() { return login(); }
export async function resetPassword() {}
export async function logout() { current = null; authCb?.(null); }

export function watchRestaurants(onChange) {
  listeners.add(onChange);
  setTimeout(() => onChange(snapshot()), 150);
  return () => listeners.delete(onChange);
}

export async function addRestaurant(fields, user, { status = "tried", rating = null } = {}) {
  const id = `r${Date.now()}`;
  const ratings = rating ? { [user.uid]: { ...cleanRating(rating), name: user.displayName, updatedAt: new Date() } } : {};
  data.unshift({ id, ...cleanInfo(fields), status, ratings, createdBy: user.uid, createdByName: user.displayName, createdAt: new Date() });
  emit();
  return id;
}

export async function updateRestaurant(id, fields) {
  Object.assign(find(id), cleanInfo(fields));
  emit();
}

export async function deleteRestaurant(id) {
  data = data.filter((r) => r.id !== id);
  emit();
}

export async function promoteRestaurant(id, user, rating, visitedAt, price) {
  const r = find(id);
  const info = cleanInfo({ visitedAt, price });
  r.status = "tried";
  r.visitedAt = info.visitedAt;
  r.price = info.price;
  r.ratings[user.uid] = { ...cleanRating(rating), name: user.displayName, updatedAt: new Date() };
  emit();
}

export async function setDisplayName(name) { ME.displayName = name.trim().slice(0, 30); }
export async function renameEverywhere(user) {
  for (const r of data) {
    if (r.ratings[user.uid]) r.ratings[user.uid].name = user.displayName;
    if (r.createdBy === user.uid) r.createdByName = user.displayName;
  }
  emit();
}

export async function setRating(id, user, rating) {
  find(id).ratings[user.uid] = { ...cleanRating(rating), name: user.displayName, updatedAt: new Date() };
  emit();
}
