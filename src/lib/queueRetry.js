import { effectivePermissions } from "./access.js";
import { transientWriteFailure } from "./offlineReplay.js";

const delays = [30_000, 120_000, 600_000];
const required = {
  "book:create": ["livres_ajouter"],
  "book:resolve": ["livres_ajouter", "livres_modifier"],
  "pending-book:create": ["livres_ajouter"],
  "student:create": ["etudiants_ajouter"],
  "loan:create": ["prets_creer"],
};

// Le profil vient du serveur, jamais de la sauvegarde. Les politiques RLS
// restent appliquées à chaque requête, même en cas de changement entre-temps.
export function canReplayDraft(type, profile, ownerId) {
  if (!ownerId || profile?.id !== ownerId || !Object.hasOwn(required, type)) return false;
  if (profile.role === "super_admin") return true;
  if (profile.role !== "librarian") return false;
  const keys = required[type];
  const granted = effectivePermissions(profile.permissions, keys);
  return keys.every(key => granted[key]);
}

export function readyToReplay(row, manual, now = Date.now()) {
  if (manual || row.attempts === 0) return true;
  // Sans échéance, y compris pour un ancien échec de nature inconnue,
  // seul un clic volontaire peut relancer cette ligne.
  return Number.isInteger(row.attempts) && row.attempts > 0 && row.attempts <= delays.length &&
    Number.isFinite(row.retryAt) && row.retryAt <= now;
}

export function retryAfterFailure(row, error, now = Date.now()) {
  const prior = row.attempts;
  const attempts = Number.isInteger(prior) && prior >= 0
    ? Math.min(prior + 1, delays.length + 1) : delays.length + 1;
  const status = Number(error?.status || error?.statusCode);
  const temporary = status === 429 || transientWriteFailure(error, true);
  // Ni contenu ni texte de l'erreur dans les données non chiffrées.
  const delay = temporary && delays[attempts - 1];
  return { attempts, retryAt: delay ? now + delay : null };
}
