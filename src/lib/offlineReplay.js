import { shelfCode } from "./shelfLocation.js";

const targets = {
  "book:create": { table: "bibli_livres", fields: ["titre", "isbn"] },
  "student:create": { table: "bibli_etudiants", fields: ["numero_etudiant"] },
  "loan:create": { table: "bibli_prets", fields: ["etudiant_id", "livre_id", "date_pret"] },
};

export function replayTarget(type) {
  return targets[type];
}

export function matchesReplay(action, existing) {
  const target = replayTarget(action.type);
  return Boolean(target && existing.id && existing.id === action.payload.id &&
    target.fields.every(field => (existing[field] ?? "") === (action.payload[field] ?? "")));
}

export function cleanPayload({ payload, type }) {
  const row = { ...payload, id: payload.id || crypto.randomUUID() };
  if (type === "book:create") delete row.nb_pages;
  if (type === "book:create" || type === "pending-book:create") {
    row.emplacement = shelfCode(row.emplacement) || row.emplacement;
  }
  return row;
}

export function transientWriteFailure(error, online) {
  // Ne jamais transformer un refus, un doublon ou une erreur de validation en succès hors ligne.
  const status = Number(error?.status || error?.statusCode);
  if ((status >= 400 && status < 500 && status !== 408) || /^(?:[0-9A-Z]{5}|PGRST\d+)$/.test(error?.code || "")) return false;
  return !online || [408, 502, 503, 504].includes(status) ||
    /failed to fetch|network(?:error| request failed)|load failed|timed? ?out|\b50[234]\b|fetch failed/i.test(String(error?.message || error || ""));
}
