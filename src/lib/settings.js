import { supabase } from "./supabase";
import { assertIdentity, pinnedClient } from "./draftSession";
import { settingsRequest } from "./settingsDraft";

const DEFAULT_HOURS = {
  lundi: { ouvert: true, debut: "08:00", fin: "17:00" },
  mardi: { ouvert: true, debut: "08:00", fin: "17:00" },
  mercredi: { ouvert: true, debut: "08:00", fin: "17:00" },
  jeudi: { ouvert: true, debut: "08:00", fin: "17:00" },
  vendredi: { ouvert: true, debut: "08:00", fin: "14:00" },
  samedi: { ouvert: false, debut: "09:00", fin: "12:00" },
  dimanche: { ouvert: false, debut: "", fin: "" },
};

export const SETTING_DEFAULTS = {
  library_name: "Bibl'ESI",
  library_email: "",
  library_logo_url: "",
  default_loan_days: "14",
  max_books_per_student: "3",
  send_reminder_emails: "false",
  reminder_days_before: "3",
  remind_on_due_date: "true",
  notify_overdue: "true",
  accent_color: "indigo",
  library_hours: JSON.stringify(DEFAULT_HOURS),
  library_closed_message: "",
  library_is_closed: "false",
};

export { DEFAULT_HOURS };

// Old tabs/offline drafts must never recreate removed visitor settings.
const RETIRED_SETTINGS = new Set([
  "library_capacity", "library_current_occupancy",
  "library_arrival_video_url", "library_arrival_video_title",
]);

export async function getStoredSettings(client = supabase) {
  const { data, error } = await client.from("bibli_settings").select("key, value");
  if (error || !Array.isArray(data)) throw new Error("Lecture des paramètres impossible.");
  return Object.fromEntries(data.filter(({ key }) => !RETIRED_SETTINGS.has(key))
    .map(({ key, value }) => [key, value]));
}

export async function getSettings() {
  return { ...SETTING_DEFAULTS, ...await getStoredSettings() };
}

export async function saveSettings(changes, stored, identity) {
  const client = await pinnedClient(identity);
  const request = settingsRequest(changes, stored, SETTING_DEFAULTS);
  const count = Object.keys(changes).length;
  if (!count) return client;
  const { data, error } = await client.rpc("bibli_save_settings_if_current", request);
  assertIdentity(identity);
  if (error) throw error;
  if (data !== count) throw new Error("Enregistrement non confirmé.");
  return client;
}

export const ACCENT_COLOR_HEX_MAP = {
  indigo: { color: "#6366f1", hover: "#818cf8" },
  violet: { color: "#8b5cf6", hover: "#a78bfa" },
  cyan: { color: "#06b6d4", hover: "#22d3ee" },
  emerald: { color: "#10b981", hover: "#34d399" },
  orange: { color: "#f97316", hover: "#fb923c" },
  rose: { color: "#f43f5e", hover: "#fb7185" },
};

/** Applique la couleur d'accentuation via CSS custom properties */
export function applyAccentColor() {
  // The shared identity now follows the light/dark theme, including legacy settings.
    document.documentElement.style.removeProperty("--color-biblio-accent");
    document.documentElement.style.removeProperty("--color-biblio-accent-hover");
}
