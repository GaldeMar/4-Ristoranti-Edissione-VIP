// Collega interfaccia, login e database.
// Navigazione con l'hash dell'indirizzo, così il tasto "indietro" del telefono funziona:
//   #/                Hall of Fame (posti provati, con voto)
//   #/da-provare      lista dei posti da provare
//   #/grazie          ringraziamenti
//   #/r/<id>          scheda di un posto (voto, o promozione se "da provare")
//   #/nuovo/hof       nuovo posto nella Hall of Fame (voto obbligatorio)
//   #/nuovo/todo      nuovo posto da provare
//   #/modifica/<id>   modifica dei dati
// Il render usa sempre textContent (mai innerHTML con dati utente).
import {
  averageScore,
  firstName,
  formatDate,
  formatScore,
  formatVote,
  splitVote,
  VOTE_MODS,
  isMissingVotes,
  isTodo,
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
  route: { name: "list", mode: "hof", id: null },
  formsFilled: false, // i form si compilano una volta sola per pagina, per non perdere ciò che stai scrivendo
  promoting: false,   // nella scheda di un "da provare": modulo voto aperto
};

// Ricerca per pagina; nella Hall of Fame anche l'ordine (migliori o peggiori prima).
const listState = {
  hof: { q: "", bestFirst: true },
  todo: { q: "" },
};

const LIST_TEXT = {
  hof: {
    title: "🏆 Hall of Fame",
    sub: "I posti che abbiamo provato,\ndal migliore al… meno migliore.",
    empty: "Ancora nessun posto nella Hall of Fame. Aggiungine uno, o promuovine uno dalla lista «Da provare».",
    fab: "#/nuovo/hof",
  },
  todo: {
    title: "📝 Da provare",
    sub: "La lista dei desideri:\nposti che prima o poi dobbiamo provare.",
    empty: "La lista è vuota. Aggiungi i posti che volete provare!",
    fab: "#/nuovo/todo",
  },
};

let stopWatching = null;

// ---------- utilità ----------

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function showView(name) {
  for (const v of ["loading", "login", "name", "app"]) $(`view-${v}`).hidden = v !== name;
  $("topbar").hidden = name !== "app"; // la barra in alto solo dentro l'app
  if (name !== "app") closeMenu();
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
const modeOf = (r) => (isTodo(r) ? "todo" : "hof");
const itemsOf = (mode) => state.restaurants.filter((r) => modeOf(r) === mode);
const personLabel = (uid, rating) => (uid === me() ? "Tu" : firstName(rating.name));
const detailHref = (id) => `#/r/${enc(id)}`;

// I miei voti prima, poi quelli dell'altra persona.
function sortedRatings(r) {
  return Object.entries(r.ratings || {}).sort(([a], [b]) => (a === me() ? -1 : b === me() ? 1 : 0));
}

function scoreBadge(n, extraClass = "") {
  return el("span", `score score-${scoreTier(n)} ${extraClass}`.trim(), formatScore(n));
}

// Voto di una persona: scritto come 9+, 9-, 9½.
function voteBadge(n) {
  return el("span", `score score-${scoreTier(n)}`, formatVote(n));
}

// Al posto del voto quando manca almeno uno dei due voti.
function missingBadge() {
  const b = el("span", "score score-missing", "!");
  b.title = "Manca un voto";
  b.setAttribute("aria-label", "Manca un voto");
  return b;
}

// Link di ricerca: nome + indirizzo + città. Sui dispositivi Apple anche l'app Mappe.
const IS_APPLE = /iPhone|iPad|iPod|Macintosh/.test(navigator.userAgent);
function mapsLinks(r) {
  const q = enc([r.name, r.address, r.city].filter(Boolean).join(", "));
  const links = [];
  if (IS_APPLE) links.push(["Apri in Mappe", `https://maps.apple.com/?q=${q}`]);
  links.push([IS_APPLE ? "Google Maps" : "Apri in Google Maps", `https://www.google.com/maps/search/?api=1&query=${q}`]);
  return links;
}

// Valori distinti (ignorando maiuscole/accenti) per filtri e suggerimenti.
function distinct(field, items) {
  const seen = new Map();
  for (const r of items) {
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

api.watchAuth((user) => {
  stopWatching?.();
  stopWatching = null;
  state.restaurants = [];
  state.loaded = false;

  if (!user) {
    state.user = null;
    showView("login");
    return;
  }

  state.user = user;
  stopWatching = api.watchRestaurants(
    (list) => {
      state.restaurants = list;
      state.loaded = true;
      refreshChoices();
      updateCounts();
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

  if (!user.displayName) {
    showView("name");
    return;
  }
  showApp();
});

function showApp() {
  updateUserName();
  showView("app");
  enterRoute();
}

// Aggiorna il nome nei voti già dati (aspetta che i dati siano arrivati).
async function syncMyName() {
  for (let i = 0; i < 50 && !state.loaded; i++) await new Promise((r) => setTimeout(r, 200));
  try {
    await api.renameEverywhere(state.user, state.restaurants);
  } catch (err) {
    console.error(err);
  }
}

function updateUserName() {
  $("user-name").textContent = firstName(state.user.displayName || state.user.email);
}

// Primo accesso: nome da mostrare accanto ai voti.
$("name-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.currentTarget;
  const name = f.elements.name.value.trim();
  if (!name) return;
  const btn = f.querySelector("button");
  btn.disabled = true;
  try {
    await api.setDisplayName(name);
    showError($("name-error"), "");
    showApp();
    syncMyName();
  } catch (err) {
    console.error(err);
    showError($("name-error"), "Non sono riuscito a salvare il nome. Riprova.");
  } finally {
    btn.disabled = false;
  }
});

$("rename-btn").addEventListener("click", async () => {
  const name = prompt("Come vuoi chiamarti nell'app?", state.user.displayName || "")?.trim();
  if (!name) return;
  try {
    await api.setDisplayName(name);
    updateUserName();
    await syncMyName();
  } catch (err) {
    fail(err, "Non sono riuscito a cambiare il nome.");
  }
});

// ---------- menu laterale ----------

function openMenu() {
  $("drawer").classList.add("open");
  $("drawer-backdrop").classList.add("open");
  $("menu-btn").setAttribute("aria-expanded", "true");
  $("drawer").querySelector(".nav-link").focus();
}

function closeMenu() {
  if (!$("drawer").classList.contains("open")) return;
  $("drawer").classList.remove("open");
  $("drawer-backdrop").classList.remove("open");
  $("menu-btn").setAttribute("aria-expanded", "false");
}

$("menu-btn").addEventListener("click", () => ($("drawer").classList.contains("open") ? closeMenu() : openMenu()));
$("drawer-backdrop").addEventListener("click", closeMenu);
document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeMenu(); });
// Toccare la voce della pagina in cui sei già chiude comunque il menu.
for (const a of document.querySelectorAll(".nav-link")) a.addEventListener("click", closeMenu);

function updateCounts() {
  $("count-hof").textContent = String(itemsOf("hof").length);
  $("count-todo").textContent = String(itemsOf("todo").length);
}

function currentSection() {
  const { name, mode, id } = state.route;
  if (name === "thanks") return "thanks";
  if (name === "list") return mode;
  const r = id ? findById(id) : null;
  return r ? modeOf(r) : mode;
}

function updateNavActive() {
  const section = currentSection();
  for (const a of document.querySelectorAll(".nav-link")) {
    if (a.dataset.section === section) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  }
}

// ---------- navigazione ----------

function parseRoute() {
  const [a, b] = location.hash.replace(/^#\/?/, "").split("/");
  if (a === "r" && b) return { name: "detail", id: decodeURIComponent(b) };
  if (a === "nuovo") return { name: "form", id: null, mode: b === "todo" ? "todo" : "hof" };
  if (a === "modifica" && b) return { name: "form", id: decodeURIComponent(b) };
  if (a === "da-provare") return { name: "list", mode: "todo" };
  if (a === "grazie") return { name: "thanks" };
  return { name: "list", mode: "hof" };
}

function enterRoute() {
  state.route = parseRoute();
  state.formsFilled = false;
  state.promoting = false;
  $("detail-info").replaceChildren();
  showError($("app-error"), "");
  closeMenu();
  if (state.route.name === "list") syncListControls();
  render();
  window.scrollTo(0, 0);
}

window.addEventListener("hashchange", () => {
  if (state.user && !$("view-app").hidden) enterRoute();
});

function render() {
  if (!state.user) return;
  const { name, id } = state.route;
  for (const s of ["list", "detail", "form", "thanks"]) $(`screen-${s}`).hidden = s !== name;
  updateNavActive();

  if (name === "thanks") return;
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
    if (!state.formsFilled) fillRatingForm($("rating-form"), r.ratings?.[me()]);
  } else if (!state.formsFilled) {
    fillInfoForm(r);
  }
  state.formsFilled = true;
}

// ---------- elenchi ----------

const byName = (a, b) => a.name.localeCompare(b.name, "it", { sensitivity: "base" });
const newestFirst = (a, b) => toMillis(b.createdAt) - toMillis(a.createdAt);
const bestFirst = (a, b) => (averageScore(b) ?? -1) - (averageScore(a) ?? -1) || byName(a, b);

const listMode = () => state.route.mode || "hof";

// Suggerimenti per città e cucina nel modulo (da tutti i posti).
function refreshChoices() {
  $("dl-cuisine").replaceChildren(...distinct("cuisine", state.restaurants).map((v) => new Option(v)));
  $("dl-city").replaceChildren(...distinct("city", state.restaurants).map((v) => new Option(v)));
}

// Al cambio di pagina, titolo, ricerca e pulsanti si adattano a quella pagina.
function syncListControls() {
  const mode = listMode();
  $("list-title").textContent = LIST_TEXT[mode].title;
  $("list-sub").textContent = LIST_TEXT[mode].sub;
  $("fab").href = LIST_TEXT[mode].fab;
  $("search").value = listState[mode].q;
  $("order-btn").hidden = mode !== "hof";
  updateOrderButton();
}

function updateOrderButton() {
  $("order-btn").textContent = listState.hof.bestFirst ? "↓ Migliori prima" : "↑ Peggiori prima";
}

$("search").addEventListener("input", (e) => { listState[listMode()].q = e.target.value; renderList(); });
$("order-btn").addEventListener("click", () => {
  listState.hof.bestFirst = !listState.hof.bestFirst;
  updateOrderButton();
  renderList();
});

function renderList() {
  const list = $("restaurant-list");
  list.replaceChildren();
  if (!state.loaded) {
    $("list-summary").textContent = "Caricamento…";
    return;
  }

  const mode = listMode();
  const all = itemsOf(mode);
  const q = normalize(listState[mode].q);
  const found = all.filter((r) => !q || normalize([r.name, r.city, r.cuisine, r.address].join(" ")).includes(q));

  const total = all.length;
  const parts = [found.length === total ? `${total} post${total === 1 ? "o" : "i"}` : `${found.length} di ${total}`];
  const waiting = mode === "hof" ? all.filter(isMissingVotes).length : 0;
  if (waiting) parts.push(`${waiting} in attesa di voto`);
  $("list-summary").textContent = total ? parts.join(" · ") : "";

  if (total === 0) {
    list.append(el("li", "empty", LIST_TEXT[mode].empty));
    return;
  }
  if (found.length === 0) {
    list.append(el("li", "empty", "Nessun posto trovato."));
    return;
  }

  if (mode === "todo") {
    for (const r of found.sort(newestFirst)) list.append(card(r));
    return;
  }

  // Hall of Fame: in cima chi aspetta ancora un voto, poi la classifica.
  const missing = found.filter(isMissingVotes).sort(newestFirst);
  const ranked = found.filter((r) => !isMissingVotes(r)).sort(bestFirst);
  // la posizione in classifica è sempre quella "dal migliore", anche quando l'ordine è invertito
  const rankOf = new Map(all.filter((r) => !isMissingVotes(r)).sort(bestFirst).map((r, i) => [r.id, i + 1]));
  if (!listState.hof.bestFirst) ranked.reverse();
  for (const r of missing) list.append(card(r));
  for (const r of ranked) list.append(card(r, rankOf.get(r.id)));
}

function ideaLabel(r) {
  if (!r.createdBy) return null;
  if (r.createdBy === me()) return "💡 Idea tua";
  return r.createdByName ? `💡 Idea di ${firstName(r.createdByName)}` : null;
}

function card(r, rank) {
  const todo = isTodo(r);
  const li = el("li");
  const a = el("a", `rc${todo ? " rc-todo" : ""}`);
  a.href = detailHref(r.id);

  const main = el("div", "rc-main");
  const title = el("span", "rc-name");
  if (rank) title.append(el("span", "rc-rank", ["🥇", "🥈", "🥉"][rank - 1] ?? `${rank}.`));
  title.append(r.name);
  main.append(title);

  const meta = [r.city, r.cuisine, priceLabel(r.price), todo ? "" : formatDate(r.visitedAt, true)].filter(Boolean).join(" · ");
  if (meta) main.append(el("span", "rc-meta", meta));

  const chips = el("span", "chips");
  if (todo) {
    const idea = ideaLabel(r);
    if (idea) chips.append(el("span", "chip", idea));
  } else {
    for (const [uid, rt] of sortedRatings(r)) chips.append(el("span", "chip", `${personLabel(uid, rt)} ${formatVote(rt.score)}`));
    if (!r.ratings?.[me()]) chips.append(el("span", "chip chip-todo", "Da votare"));
  }
  if (chips.childElementCount) main.append(chips);

  a.append(main, todo ? el("span", "rc-chevron", "›") : isMissingVotes(r) ? missingBadge() : scoreBadge(averageScore(r)));
  li.append(a);
  return li;
}

// ---------- scheda ----------

function renderDetail(r) {
  const todo = isTodo(r);
  const mine = r.ratings?.[me()];
  $("detail-back").href = todo ? "#/da-provare" : "#/";
  $("detail-back").textContent = todo ? "← Da provare" : "← Hall of Fame";

  const box = $("detail-info");
  box.replaceChildren();

  const head = el("div", "detail-head");
  const text = el("div", "detail-text");
  text.append(el("h2", null, r.name));
  const meta = [r.city, r.cuisine, priceLabel(r.price)].filter(Boolean).join(" · ");
  if (meta) text.append(el("p", "meta", meta));
  if (!todo && r.visitedAt) text.append(el("p", "meta", `Visitato il ${formatDate(r.visitedAt)}`));
  if (r.address) text.append(el("p", "meta", `📍 ${r.address}`));
  const maps = el("p", "maps");
  for (const [label, href] of mapsLinks(r)) {
    const a = el("a", "map-link", label);
    a.href = href;
    a.target = "_blank";
    a.rel = "noopener";
    maps.append(a);
  }
  text.append(maps);
  head.append(text);

  if (todo) {
    text.prepend(el("span", "todo-badge", "📝 Da provare"));
  } else {
    const big = el("div", "score-big");
    if (isMissingVotes(r)) big.append(missingBadge(), el("small", null, mine ? "manca un voto" : "manca il tuo voto"));
    else big.append(scoreBadge(averageScore(r)), el("small", null, "media"));
    head.append(big);
  }
  box.append(head);

  if (todo) {
    const idea = ideaLabel(r);
    if (idea) box.append(el("p", "muted small", idea));
  } else {
    const ratings = sortedRatings(r);
    if (ratings.length === 0) {
      box.append(el("p", "muted", "Nessun voto ancora: inizia tu!"));
    } else {
      const grid = el("div", "ratings-grid");
      for (const [uid, rt] of ratings) grid.append(personCard(uid, rt));
      box.append(grid);
    }
  }

  // Voto: sempre per la Hall of Fame; per i "da provare" solo dopo "Ci siamo stati!"
  $("promote-box").hidden = !todo || state.promoting;
  $("rating-section").hidden = todo && !state.promoting;
  $("promote-extra").hidden = !todo; // data e prezzo solo quando lo promuovi
  $("rating-title").textContent = todo ? "Com'è andata?" : mine ? "Modifica il tuo voto" : "Il tuo voto";
  $("rating-submit").textContent = todo ? "🏆 Salva e metti nella Hall of Fame" : "Salva voto";
  $("edit-link").href = `#/modifica/${enc(r.id)}`;
}

function personCard(uid, rt) {
  const c = el("div", "card person");
  const top = el("div", "person-top");
  top.append(el("span", "person-name", personLabel(uid, rt)), voteBadge(rt.score));
  c.append(top);

  const subs = [["Cibo", rt.food], ["Servizio", rt.service], ["Qualità/prezzo", rt.value]]
    .filter(([, v]) => v != null)
    .map(([k, v]) => `${k} ${formatVote(v)}`)
    .join(" · ");
  if (subs) c.append(el("p", "small muted", subs));
  if (rt.note) c.append(el("p", "note", rt.note));
  return c;
}

$("promote-btn").addEventListener("click", () => {
  const r = findById(state.route.id);
  if (!r) return;
  state.promoting = true;
  renderDetail(r);
  $("rating-form").elements.visitedAt.value = todayISO();
  $("rating-section").scrollIntoView({ behavior: "smooth", block: "start" });
});

// ---------- campi del voto (scheda e "nuovo nella Hall of Fame") ----------

for (const slot of document.querySelectorAll(".rating-fields")) {
  slot.append($("tpl-rating").content.cloneNode(true));
  for (const pills of slot.querySelectorAll(".pills-score")) {
    for (let i = 1; i <= 10; i++) {
      const label = el("label", "pill");
      const input = el("input");
      input.type = "radio";
      input.name = pills.dataset.name;
      input.value = String(i);
      label.append(input, el("span", null, String(i)));
      pills.append(label);
    }
    // Ritocco facoltativo: – ½ +  (si toglie toccandolo di nuovo)
    const mods = el("div", "pills pills-mod");
    mods.setAttribute("aria-label", "Ritocco");
    for (const [value, text, title] of [["minus", "–", "meno (9- = 8,75)"], ["half", "½", "e mezzo (9½)"], ["plus", "+", "più (9+ = 9,25)"]]) {
      const label = el("label", "pill");
      label.title = title;
      const input = el("input");
      input.type = "radio";
      input.name = `${pills.dataset.name}_mod`;
      input.value = value;
      label.append(input, el("span", null, text));
      mods.append(label);
    }
    mods.addEventListener("pointerdown", (e) => {
      const input = e.target.closest(".pill")?.querySelector("input");
      if (input) input.dataset.wasChecked = input.checked ? "1" : "";
    });
    mods.addEventListener("click", (e) => {
      if (e.target.tagName === "INPUT" && e.target.dataset.wasChecked === "1") {
        e.target.checked = false;
        e.target.dataset.wasChecked = "";
      }
    });
    pills.after(mods);
  }
}

// Tutti e quattro i voti sono obbligatori: restituisce quelli che mancano.
const RATING_LABELS = [["score", "Voto complessivo"], ["food", "Cibo"], ["service", "Servizio"], ["value", "Qualità/prezzo"]];
function missingVotes(rating) {
  return RATING_LABELS.filter(([k]) => !rating[k]).map(([, label]) => label);
}

// Numero + ritocco → voto (es. 9 e "–" → 8,75). 10+ e 10½ non esistono.
function readVote(f, name) {
  const base = f.elements[name].value;
  if (!base) return "";
  const v = Number(base) + (VOTE_MODS[f.elements[`${name}_mod`].value] ?? 0);
  return Math.min(10, Math.max(1, v));
}

function readRating(f) {
  return {
    score: readVote(f, "score"),
    food: readVote(f, "food"),
    service: readVote(f, "service"),
    value: readVote(f, "qp"),
    note: f.elements.note.value,
  };
}

function fillVote(f, name, v) {
  const { base, mod } = splitVote(v);
  f.elements[name].value = String(base);
  f.elements[`${name}_mod`].value = mod;
}

function fillRatingForm(f, rating) {
  f.reset();
  $("rating-status").textContent = "";
  f.elements.visitedAt.value = todayISO();
  f.elements.price.value = String(findById(state.route.id)?.price ?? 0);
  if (!rating) return;
  fillVote(f, "score", rating.score);
  fillVote(f, "food", rating.food);
  fillVote(f, "service", rating.service);
  fillVote(f, "qp", rating.value);
  f.elements.note.value = rating.note ?? "";
}

$("rating-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.currentTarget;
  const status = $("rating-status");
  const r = findById(state.route.id);
  if (!r) return;
  const rating = readRating(f);
  const missing = missingVotes(rating);
  if (missing.length) {
    status.textContent = `Manca: ${missing.join(", ")}.`;
    return;
  }
  const promoting = isTodo(r);
  const btn = $("rating-submit");
  btn.disabled = true;
  status.textContent = "Salvataggio…";
  try {
    if (promoting) await api.promoteRestaurant(r.id, state.user, rating, f.elements.visitedAt.value, f.elements.price.value);
    else await api.setRating(r.id, state.user, rating);
    state.promoting = false;
    render();
    status.textContent = promoting ? "🏆 Benvenuto nella Hall of Fame!" : "Salvato ✓";
  } catch (err) {
    status.textContent = "";
    fail(err, "Voto non salvato. Riprova.");
  } finally {
    btn.disabled = false;
  }
});

$("delete-btn").addEventListener("click", async () => {
  const r = findById(state.route.id);
  if (!r || !confirm(`Eliminare «${r.name}»${isTodo(r) ? "" : " con tutti i voti"}? Non si può annullare.`)) return;
  try {
    const back = isTodo(r) ? "#/da-provare" : "#/";
    await api.deleteRestaurant(r.id);
    location.hash = back;
  } catch (err) {
    fail(err, "Eliminazione non riuscita.");
  }
});

// ---------- modulo nuovo / modifica ----------

function fillInfoForm(r) {
  const f = $("info-form");
  f.reset();
  $("info-status").textContent = "";
  const mode = r ? modeOf(r) : state.route.mode;
  const newHof = !r && mode === "hof";

  $("form-title").textContent = r
    ? "Modifica"
    : mode === "todo" ? "📝 Nuovo posto da provare" : "🏆 Nuovo nella Hall of Fame";
  const back = r ? detailHref(r.id) : mode === "todo" ? "#/da-provare" : "#/";
  $("form-back").href = back;
  $("form-cancel").href = back;

  // Data e prezzo si sanno solo dopo esserci stati: non per i "da provare".
  $("visited-field").hidden = mode === "todo";
  $("price-field").hidden = mode === "todo";
  $("new-rating").hidden = !newHof;
  $("info-submit").textContent = !r && mode === "todo" ? "Aggiungi alla lista" : "Salva";

  f.elements.name.value = r?.name ?? "";
  f.elements.city.value = r?.city ?? "";
  f.elements.cuisine.value = r?.cuisine ?? "";
  f.elements.address.value = r?.address ?? "";
  f.elements.price.value = String(r?.price ?? 0);
  f.elements.visitedAt.value = r ? r.visitedAt || "" : newHof ? todayISO() : "";
}

$("info-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.currentTarget;
  const status = $("info-status");
  const r = state.route.id ? findById(state.route.id) : null;
  const mode = r ? modeOf(r) : state.route.mode;
  const info = {
    name: f.elements.name.value,
    city: f.elements.city.value,
    cuisine: f.elements.cuisine.value,
    address: f.elements.address.value,
    price: mode === "todo" ? r?.price ?? 0 : f.elements.price.value,
    visitedAt: mode === "todo" ? "" : f.elements.visitedAt.value,
  };
  if (!info.name.trim()) return;

  let rating = null;
  if (!r && mode === "hof") {
    rating = readRating(f);
    const missing = missingVotes(rating);
    if (missing.length) {
      status.textContent = `Per entrare nella Hall of Fame servono tutti i voti. Manca: ${missing.join(", ")}.`;
      f.querySelector(".pills-score").scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }
  }

  const btn = $("info-submit");
  btn.disabled = true;
  status.textContent = "Salvataggio…";
  try {
    if (r) {
      await api.updateRestaurant(r.id, info);
      location.hash = detailHref(r.id);
    } else if (mode === "todo") {
      await api.addRestaurant(info, state.user, { status: "todo" });
      location.hash = "#/da-provare";
    } else {
      const id = await api.addRestaurant(info, state.user, { status: "tried", rating });
      location.hash = detailHref(id);
    }
  } catch (err) {
    status.textContent = "";
    fail(err, "Salvataggio non riuscito. Riprova.");
  } finally {
    btn.disabled = false;
  }
});

showView("loading");
