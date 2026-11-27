// Funzioni "pure" sul modello dati: niente Firebase qui dentro,
// così le usano sia db.js (dati veri) sia demo.js (dati finti).
//
// Un ristorante (documento nella collezione "restaurants"):
// {
//   name:      "Trattoria da Mario",
//   city:      "Bologna",          // città o quartiere
//   cuisine:   "Emiliana",
//   price:     2,                  // 0 = non indicato, 1–4 = € … €€€€
//   visitedAt: "2026-11-20",       // "" se non indicata
//   address:   "Via Roma 1",
//   status:    "tried",           // "tried" = Hall of Fame, "todo" = da provare (assente = "tried")
//   createdBy: "<uid>",
//   createdByName: "Mario",
//   createdAt: <timestamp>,
//   ratings: {                     // un voto per persona, indicizzato per uid
//     "<uid>": {
//       score: 8,                  // voto complessivo 1–10 (obbligatorio)
//       food: 9, service: 7, value: 8,   // facoltativi, 1–10 oppure null
//       again: "yes",              // ci torneresti? "yes" | "maybe" | "no" | null
//       note: "Tortellini top",
//       name: "Mario Rossi",       // nome Google di chi ha votato
//       updatedAt: <timestamp>
//     }
//   }
// }

export const AGAIN_LABELS = { yes: "Sì", maybe: "Forse", no: "No" };

const str = (s, max) => String(s ?? "").trim().slice(0, max);

function intInRange(v, min, max) {
  if (v === "" || v == null) return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= min && n <= max ? n : null;
}

// Normalizza i dati del form "ristorante" prima di salvarli.
export function cleanInfo(f) {
  return {
    name: str(f.name, 100),
    city: str(f.city, 60),
    cuisine: str(f.cuisine, 60),
    address: str(f.address, 200),
    price: intInRange(f.price, 0, 4) ?? 0,
    visitedAt: /^\d{4}-\d{2}-\d{2}$/.test(f.visitedAt ?? "") ? f.visitedAt : "",
  };
}

// Normalizza un voto prima di salvarlo.
export function cleanRating(x) {
  return {
    score: intInRange(x.score, 1, 10),
    food: intInRange(x.food, 1, 10),
    service: intInRange(x.service, 1, 10),
    value: intInRange(x.value, 1, 10),
    again: Object.hasOwn(AGAIN_LABELS, x.again ?? "") ? x.again : null,
    note: str(x.note, 500),
  };
}

export function averageScore(r) {
  const scores = Object.values(r.ratings || {}).map((x) => x.score).filter(Number.isFinite);
  if (scores.length === 0) return null;
  return scores.reduce((a, b) => a + b, 0) / scores.length;
}

// Riassunto di "ci torneremmo?" sui voti di entrambi.
export function againSummary(r) {
  const answers = Object.values(r.ratings || {}).map((x) => x.again).filter(Boolean);
  if (answers.length === 0) return null;
  if (answers.every((a) => a === "yes")) return { key: "yes", label: "Ci torneremmo" };
  if (answers.every((a) => a === "no")) return { key: "no", label: "Non ci torneremmo" };
  return { key: "maybe", label: "Forse ci torneremmo" };
}

// "Mario Rossi" → "Mario"; se manca il nome e c'è solo l'email, usa la parte prima della @.
export function firstName(name) {
  return String(name || "").split("@")[0].trim().split(/\s+/)[0] || "?";
}

export const isTodo = (r) => r.status === "todo";

// Siamo in due: un posto è "completo" quando ha due voti.
export const PEOPLE = 2;
export const ratingCount = (r) => Object.keys(r.ratings || {}).length;
export const isMissingVotes = (r) => ratingCount(r) < PEOPLE;

// Timestamp Firestore, Date o null (scrittura non ancora confermata = "adesso").
export function toMillis(ts) {
  if (!ts) return Date.now();
  if (typeof ts.toMillis === "function") return ts.toMillis();
  if (ts instanceof Date) return ts.getTime();
  return Number(ts) || 0;
}

export function priceLabel(p) {
  return p > 0 ? "€".repeat(Math.min(p, 4)) : "";
}

export function formatDate(iso, short = false) {
  if (!iso) return "";
  const d = new Date(`${iso}T00:00:00`);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString(
    "it-IT",
    short ? { day: "numeric", month: "short", year: "2-digit" } : { day: "numeric", month: "long", year: "numeric" },
  );
}

export function formatScore(n) {
  if (n == null) return "–";
  return (Math.round(n * 10) / 10).toLocaleString("it-IT", { maximumFractionDigits: 1 });
}

export function scoreTier(n) {
  if (n == null) return "none";
  if (n >= 8) return "high";
  if (n >= 6) return "mid";
  return "low";
}

export function todayISO() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// Per cercare ignorando maiuscole e accenti ("Città" == "citta").
export function normalize(s) {
  return String(s || "").normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().trim();
}
