// Collega interfaccia, login e database.
// Navigazione con l'hash dell'indirizzo, così il tasto "indietro" del telefono funziona:
//   #/            classifica
//   #/r/<id>      dettaglio ristorante + il tuo voto
//   #/nuovo       nuovo ristorante
//   #/modifica/<id>
// Il render usa sempre textContent (mai innerHTML con dati utente).
import {
  AGAIN_LABELS,
  averageScore,
  againSummary,
  firstName,
  formatDate,
  formatScore,
  normalize,
  priceLabel,
  scoreTier,
  toMillis,
  todayISO,
} from "./model.js";

const $ = (id) => document.getElementById(id);
const enc = encodeURIComponent;
const DEMO = new URLSearchParams(location.search).has("demo");

// In demo si usano dati finti; altrimenti Firebase (auth.js + db.js).
let api;
try {
  api = DEMO
    ? await import("./demo.js")
    : { ...(await import("./auth.js")), ...(await import("./db.js")) };
} catch (err) {
  console.error(err);
  $("view-loading").textContent = "Impossibile caricare l'app. Controlla la connessione e ricarica la pagina.";
  throw err;
}
$("demo-banner").hidden = !DEMO;

const state = {
  user: null,
  restaurants: [],
  loaded: false,
  route: { name: "list", id: null },
  formsFilled: false, // i form si compilano una volta sola per pagina, per non perdere ciò che stai scrivendo
};
const filters = { q: "", sort: "avg", cuisine: "", city: "", toVote: false };
let stopWatching = null;

// ---------- utilità ----------

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function showView(name) {
  for (const v of ["loading", "login", "app"]) $(`view-${v}`).hidden = v !== name;
}

function showError(target, message) {
  target.textContent = message;
  target.hidden = !message;
}

function fail(err, message) {
  console.error(err);
  showError($("app-error"), message);
  window.scrollTo({ top: 0, behavior: "smooth" });
}

const me = () => state.user?.uid;
const findById = (id) => state.restaurants.find((r) => r.id === id);
const personLabel = (uid, rating) => (uid === me() ? "Tu" : firstName(rating.name));

// I miei voti prima, poi quelli dell'altra persona.
function sortedRatings(r) {
  return Object.entries(r.ratings || {}).sort(([a], [b]) => (a === me() ? -1 : b === me() ? 1 : 0));
}

function scoreBadge(n, extraClass = "") {
  return el("span", `score score-${scoreTier(n)} ${extraClass}`.trim(), formatScore(n));
}

// Valori distinti (ignorando maiuscole/accenti) per filtri e suggerimenti.
function distinct(field) {
  const seen = new Map();
  for (const r of state.restaurants) {
    const v = (r[field] || "").trim();
    if (v && !seen.has(normalize(v))) seen.set(normalize(v), v);
  }
  return [...seen.values()].sort((a, b) => a.localeCompare(b, "it", { sensitivity: "base" }));
}

// ---------- login / logout ----------

const AUTH_ERRORS = {
  "auth/invalid-credential": "Email o password sbagliata.",
  "auth/wrong-password": "Email o password sbagliata.",
  "auth/user-not-found": "Email o password sbagliata.",
  "auth/invalid-email": "L'email non è valida.",
  "auth/missing-password": "Scrivi la password.",
  "auth/too-many-requests": "Troppi tentativi. Aspetta qualche minuto e riprova.",
  "auth/network-request-failed": "Connessione assente. Riprova.",
  "auth/operation-not-allowed": "Questo metodo di accesso non è attivo su Firebase.",
  "auth/admin-restricted-operation": "Questo account non è autorizzato.",
  "auth/popup-closed-by-user": "",
  "auth/cancelled-popup-request": "",
};

function loginFailed(err) {
  console.error(err);
  const msg = AUTH_ERRORS[err?.code];
  showError($("login-error"), msg ?? "Accesso non riuscito. Riprova.");
}

function clearLoginMessages() {
  showError($("login-error"), "");
  showError($("login-info"), "");
}

$("login-btn").addEventListener("click", async () => {
  clearLoginMessages();
  try {
    await api.login();
  } catch (err) {
    loginFailed(err);
  }
});

$("email-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  clearLoginMessages();
  const f = e.currentTarget;
  const btn = f.querySelector("button");
  btn.disabled = true;
  try {
    await api.loginWithEmail(f.elements.email.value, f.elements.password.value);
    f.reset();
  } catch (err) {
    loginFailed(err);
  } finally {
    btn.disabled = false;
  }
});

$("reset-btn").addEventListener("click", async () => {
  clearLoginMessages();
  const email = $("email-form").elements.email.value.trim();
  if (!email) {
    showError($("login-error"), "Scrivi prima la tua email qui sopra.");
    return;
  }
  try {
    await api.resetPassword(email);
    showError($("login-info"), `Se ${email} è un account dell'app, riceverai un'email per scegliere una nuova password (controlla anche lo spam).`);
  } catch (err) {
    loginFailed(err);
  }
});

$("logout-btn").addEventListener("click", () => api.logout());

api.watchAuth(async (user) => {
  stopWatching?.();
  stopWatching = null;
  state.restaurants = [];
  state.loaded = false;

  if (!user) {
    state.user = null;
    $("user-box").hidden = true;
    showView("login");
    return;
  }

  state.user = user;
  $("user-name").textContent = firstName(user.displayName || user.email);
  $("user-box").hidden = false;
  showView("app");
  enterRoute();

  stopWatching = api.watchRestaurants(
    (list) => {
      state.restaurants = list;
      state.loaded = true;
      refreshChoices();
      render();
    },
    async (err) => {
      // Chi può entrare lo decidono le regole del database: un account non ammesso viene rifiutato qui.
      if (err?.code === "permission-denied") {
        const email = user.email;
        await api.logout();
        showError($("login-error"), `L'account ${email} non è autorizzato.`);
        return;
      }
      fail(err, "Impossibile leggere i dati. Riprova più tardi.");
    },
  );
});

// ---------- navigazione ----------

function parseRoute() {
  const [a, b] = location.hash.replace(/^#\/?/, "").split("/");
  if (a === "r" && b) return { name: "detail", id: decodeURIComponent(b) };
  if (a === "nuovo") return { name: "form", id: null };
  if (a === "modifica" && b) return { name: "form", id: decodeURIComponent(b) };
  return { name: "list", id: null };
}

function enterRoute() {
  state.route = parseRoute();
  state.formsFilled = false;
  $("detail-info").replaceChildren();
  showError($("app-error"), "");
  render();
  window.scrollTo(0, 0);
}

window.addEventListener("hashchange", enterRoute);

function render() {
  if (!state.user) return;
  const { name, id } = state.route;
  for (const s of ["list", "detail", "form"]) $(`screen-${s}`).hidden = s !== name;

  if (name === "list") return renderList();
  if (id && !state.loaded) return; // aspetto i dati

  const r = id ? findById(id) : null;
  if (id && !r) {
    // eliminato (magari dall'altra persona) o link sbagliato
    location.hash = "#/";
    return;
  }

  if (name === "detail") {
    renderDetail(r);
    if (!state.formsFilled) fillRatingForm(r);
  } else if (!state.formsFilled) {
    fillInfoForm(r);
  }
  state.formsFilled = true;
}

// ---------- classifica ----------

const byName = (a, b) => a.name.localeCompare(b.name, "it", { sensitivity: "base" });
const SORTERS = {
  avg: (a, b) => (averageScore(b) ?? -1) - (averageScore(a) ?? -1) || byName(a, b),
  visited: (a, b) => (b.visitedAt || "").localeCompare(a.visitedAt || "") || toMillis(b.createdAt) - toMillis(a.createdAt),
  added: (a, b) => toMillis(b.createdAt) - toMillis(a.createdAt),
  name: byName,
};

function fillSelect(select, allLabel, values, current) {
  select.replaceChildren(new Option(allLabel, ""), ...values.map((v) => new Option(v, v)));
  select.value = values.includes(current) ? current : "";
  return select.value;
}

function fillDatalist(list, values) {
  list.replaceChildren(...values.map((v) => new Option(v)));
}

function refreshChoices() {
  const cuisines = distinct("cuisine");
  const cities = distinct("city");
  filters.cuisine = fillSelect($("filter-cuisine"), "Tutte le cucine", cuisines, filters.cuisine);
  filters.city = fillSelect($("filter-city"), "Tutte le città", cities, filters.city);
  fillDatalist($("dl-cuisine"), cuisines);
  fillDatalist($("dl-city"), cities);
}

$("search").addEventListener("input", (e) => { filters.q = e.target.value; renderList(); });
$("sort").addEventListener("change", (e) => { filters.sort = e.target.value; renderList(); });
$("filter-cuisine").addEventListener("change", (e) => { filters.cuisine = e.target.value; renderList(); });
$("filter-city").addEventListener("change", (e) => { filters.city = e.target.value; renderList(); });
$("filter-tovote").addEventListener("change", (e) => { filters.toVote = e.target.checked; renderList(); });

function renderList() {
  const list = $("restaurant-list");
  list.replaceChildren();
  if (!state.loaded) {
    $("list-summary").textContent = "Caricamento…";
    return;
  }

  const q = normalize(filters.q);
  const items = state.restaurants
    .filter((r) =>
      (!filters.cuisine || normalize(r.cuisine) === normalize(filters.cuisine)) &&
      (!filters.city || normalize(r.city) === normalize(filters.city)) &&
      (!filters.toVote || !r.ratings?.[me()]) &&
      (!q || normalize([r.name, r.city, r.cuisine, r.address].join(" ")).includes(q)))
    .sort(SORTERS[filters.sort]);

  const total = state.restaurants.length;
  const toVote = state.restaurants.filter((r) => !r.ratings?.[me()]).length;
  const parts = [items.length === total ? `${total} ristorant${total === 1 ? "e" : "i"}` : `${items.length} di ${total}`];
  if (toVote) parts.push(`${toVote} da votare`);
  $("list-summary").textContent = total ? parts.join(" · ") : "";

  if (total === 0) {
    list.append(el("li", "empty", "Nessun ristorante ancora. Tocca «＋ Aggiungi» per inserire il primo!"));
    return;
  }
  if (items.length === 0) {
    list.append(el("li", "empty", "Nessun ristorante con questi filtri."));
    return;
  }

  const ranked = filters.sort === "avg";
  items.forEach((r, i) => list.append(card(r, ranked && averageScore(r) != null ? i + 1 : null)));
}

function card(r, rank) {
  const li = el("li");
  const a = el("a", "rc");
  a.href = `#/r/${enc(r.id)}`;

  const main = el("div", "rc-main");
  const title = el("span", "rc-name");
  if (rank) title.append(el("span", "rc-rank", `${rank}.`));
  title.append(r.name);
  main.append(title);

  const meta = [r.city, r.cuisine, priceLabel(r.price), formatDate(r.visitedAt, true)].filter(Boolean).join(" · ");
  if (meta) main.append(el("span", "rc-meta", meta));

  const chips = el("span", "chips");
  for (const [uid, rt] of sortedRatings(r)) chips.append(el("span", "chip", `${personLabel(uid, rt)} ${rt.score}`));
  if (!r.ratings?.[me()]) chips.append(el("span", "chip chip-todo", "Da votare"));
  const again = againSummary(r);
  if (again) chips.append(el("span", `chip chip-${again.key}`, again.label));
  main.append(chips);

  a.append(main, scoreBadge(averageScore(r)));
  li.append(a);
  return li;
}

// ---------- dettaglio ----------

function renderDetail(r) {
  const box = $("detail-info");
  box.replaceChildren();

  const head = el("div", "detail-head");
  const text = el("div", "detail-text");
  text.append(el("h2", null, r.name));
  const meta = [r.city, r.cuisine, priceLabel(r.price)].filter(Boolean).join(" · ");
  if (meta) text.append(el("p", "meta", meta));
  if (r.visitedAt) text.append(el("p", "meta", `Visitato il ${formatDate(r.visitedAt)}`));
  const maps = el("a", "maps", `📍 ${r.address || "Cerca su Google Maps"}`);
  maps.href = `https://www.google.com/maps/search/?api=1&query=${enc([r.name, r.address, r.city].filter(Boolean).join(", "))}`;
  maps.target = "_blank";
  maps.rel = "noopener";
  text.append(maps);

  const big = el("div", "score-big");
  big.append(scoreBadge(averageScore(r)), el("small", null, "media"));
  head.append(text, big);
  box.append(head);

  const again = againSummary(r);
  if (again) box.append(el("p", `chip chip-${again.key} chip-lg`, again.label));

  const ratings = sortedRatings(r);
  if (ratings.length === 0) {
    box.append(el("p", "muted", "Nessun voto ancora: inizia tu!"));
  } else {
    const grid = el("div", "ratings-grid");
    for (const [uid, rt] of ratings) grid.append(personCard(uid, rt));
    box.append(grid);
  }

  $("rating-title").textContent = r.ratings?.[me()] ? "Modifica il tuo voto" : "Il tuo voto";
  $("edit-link").href = `#/modifica/${enc(r.id)}`;
}

function personCard(uid, rt) {
  const c = el("div", "card person");
  const top = el("div", "person-top");
  top.append(el("span", "person-name", personLabel(uid, rt)), scoreBadge(rt.score));
  c.append(top);

  const subs = [["Cibo", rt.food], ["Servizio", rt.service], ["Qualità/prezzo", rt.value]]
    .filter(([, v]) => v != null)
    .map(([k, v]) => `${k} ${v}`)
    .join(" · ");
  if (subs) c.append(el("p", "small muted", subs));
  if (rt.again) {
    const q = uid === me() ? "Ci torneresti" : "Ci tornerebbe";
    c.append(el("p", "small", `${q}: ${AGAIN_LABELS[rt.again]}`));
  }
  if (rt.note) c.append(el("p", "note", rt.note));
  return c;
}

// ---------- form voto ----------

(function buildRatingInputs() {
  const pills = $("score-pills");
  for (let i = 1; i <= 10; i++) {
    const label = el("label", "pill");
    const input = el("input");
    input.type = "radio";
    input.name = "score";
    input.value = String(i);
    label.append(input, el("span", null, String(i)));
    pills.append(label);
  }
  for (const select of document.querySelectorAll(".sub-score")) {
    select.append(new Option("—", ""));
    for (let i = 10; i >= 1; i--) select.append(new Option(String(i), String(i)));
  }
})();

function fillRatingForm(r) {
  const f = $("rating-form");
  f.reset();
  $("rating-status").textContent = "";
  const mine = r.ratings?.[me()];
  if (!mine) return;
  f.elements.score.value = String(mine.score ?? "");
  f.elements.food.value = String(mine.food ?? "");
  f.elements.service.value = String(mine.service ?? "");
  f.elements.qp.value = String(mine.value ?? "");
  f.elements.again.value = mine.again ?? "";
  f.elements.note.value = mine.note ?? "";
}

$("rating-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.currentTarget;
  const status = $("rating-status");
  if (!f.elements.score.value) {
    status.textContent = "Scegli un voto da 1 a 10.";
    return;
  }
  const rating = {
    score: f.elements.score.value,
    food: f.elements.food.value,
    service: f.elements.service.value,
    value: f.elements.qp.value,
    again: f.elements.again.value,
    note: f.elements.note.value,
  };
  const btn = f.querySelector("button");
  btn.disabled = true;
  status.textContent = "Salvataggio…";
  try {
    await api.setRating(state.route.id, state.user, rating);
    status.textContent = "Salvato ✓";
  } catch (err) {
    status.textContent = "";
    fail(err, "Voto non salvato. Riprova.");
  } finally {
    btn.disabled = false;
  }
});

$("delete-btn").addEventListener("click", async () => {
  const r = findById(state.route.id);
  if (!r || !confirm(`Eliminare «${r.name}» con tutti i voti? Non si può annullare.`)) return;
  try {
    await api.deleteRestaurant(r.id);
    location.hash = "#/";
  } catch (err) {
    fail(err, "Eliminazione non riuscita.");
  }
});

// ---------- form ristorante (nuovo / modifica) ----------

function fillInfoForm(r) {
  const f = $("info-form");
  f.reset();
  $("info-status").textContent = "";
  $("form-title").textContent = r ? "Modifica ristorante" : "Nuovo ristorante";
  const back = r ? `#/r/${enc(r.id)}` : "#/";
  $("form-back").href = back;
  $("form-cancel").href = back;

  f.elements.name.value = r?.name ?? "";
  f.elements.city.value = r?.city ?? "";
  f.elements.cuisine.value = r?.cuisine ?? "";
  f.elements.address.value = r?.address ?? "";
  f.elements.price.value = String(r?.price ?? 0);
  f.elements.visitedAt.value = r ? r.visitedAt || "" : todayISO();
}

$("info-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.currentTarget;
  const data = {
    name: f.elements.name.value,
    city: f.elements.city.value,
    cuisine: f.elements.cuisine.value,
    address: f.elements.address.value,
    price: f.elements.price.value,
    visitedAt: f.elements.visitedAt.value,
  };
  if (!data.name.trim()) return;

  const btn = f.querySelector("button");
  btn.disabled = true;
  $("info-status").textContent = "Salvataggio…";
  try {
    const id = state.route.id ?? (await api.addRestaurant(data, state.user));
    if (state.route.id) await api.updateRestaurant(id, data);
    location.hash = `#/r/${enc(id)}`; // dopo l'aggiunta si va subito al voto
  } catch (err) {
    $("info-status").textContent = "";
    fail(err, "Salvataggio non riuscito. Riprova.");
  } finally {
    btn.disabled = false;
  }
});

showView("loading");
