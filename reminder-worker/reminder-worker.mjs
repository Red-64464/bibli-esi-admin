import { loanSubject } from "./subject.mjs";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { setTimeout as wait } from "node:timers/promises";

const intervalMs = 15 * 60 * 1000;
const settingKeys = ["send_reminder_emails", "reminder_days_before", "remind_on_due_date", "notify_overdue"];
const dateFormat = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Brussels" });
const dayMs = 86_400_000;

function addDays(date, amount) {
  return new Date(Date.parse(date) + amount * dayMs).toISOString().slice(0, 10);
}

function dateFr(date) {
  return date.split("-").reverse().join("/");
}

function activeSettings(rows) {
  const values = Object.fromEntries(rows.map(({ key, value }) => [key, value]));
  return rows.length === settingKeys.length && values.send_reminder_emails === "true" &&
    ["true", "false"].includes(values.remind_on_due_date) &&
    ["true", "false"].includes(values.notify_overdue) &&
    /^([1-9]|[12]\d|30)$/.test(values.reminder_days_before) ? values : null;
}

function sameLoan(first, latest) {
  return latest && first.livre_id && first.etudiant_id &&
    ["id", "livre_id", "etudiant_id", "statut", "date_pret", "date_retour_prevue", "date_rappel"]
      .every(key => first[key] === latest[key]);
}

function sameRecipient(first, latest) {
  return first.bibli_etudiants && latest.bibli_etudiants &&
    ["nom", "prenom", "numero_etudiant", "email"].every(key =>
      first.bibli_etudiants[key] === latest.bibli_etudiants[key]);
}

function candidate(loan, settings, day) {
  const due = loan.date_retour_prevue;
  if (!due || loan.rendu !== false || !["en_cours", "en_retard"].includes(loan.statut) || !loan.date_pret || loan.date_pret > day) return null;
  if (due < day) return settings.notify_overdue === "true" ? "overdue" : null;
  if (due === day) return settings.remind_on_due_date === "true" ? "due_today" : null;
  const reminder = loan.date_rappel || addDays(due, -Number(settings.reminder_days_before));
  return day === reminder ? "before_due" : null;
}

function mailParams(loan, kind, day) {
  const overdue = kind === "overdue";
  const student = loan.bibli_etudiants || {};
  const book = loan.bibli_livres || {};
  const title = book.titre || "Livre emprunté";
  const name = `${student.prenom || ""} ${student.nom || ""}`.trim() || "Étudiant";
  const subject = loanSubject(overdue ? "⚠️ Retard de retour" : "Rappel de retour", title);
  const message = overdue
    ? `Bonjour ${name},\n\nLe livre « ${title} » aurait dû être retourné le ${dateFr(loan.date_retour_prevue)}.\n\nMerci de le retourner dès que possible.\n\nLa Bibliothèque ESI`
    : `Bonjour ${name},\n\nLe retour du livre « ${title} » est prévu le ${dateFr(loan.date_retour_prevue)}.\n\nMerci de penser à le rapporter à temps.\n\nLa Bibliothèque ESI`;
  return {
    to_email: student.email,
    to_name: name,
    subject,
    message,
    titre: title,
    date_retour: dateFr(loan.date_retour_prevue),
    jours_retard: String(overdue ? (Date.parse(day) - Date.parse(loan.date_retour_prevue)) / dayMs : 0),
  };
}

class DeliveryError extends Error {
  constructor(stage, status) {
    super(stage);
    this.status = status;
  }
}

// Les réponses d'erreur peuvent contenir des identifiants, des adresses ou
// des extraits de requête. Seuls le stade et le code HTTP sont journalisés.
async function request(fetchFn, stage, url, options) {
  let response;
  try {
    response = await fetchFn(url, {
      ...options, redirect: "error", signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new DeliveryError(stage);
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new DeliveryError(stage, response.status);
  }
  if (options.method !== "GET") {
    // PostgREST return=minimal accepte notamment les réponses 201 et 204 vides.
    await response.body?.cancel().catch(() => {});
    return;
  }
  const rows = await response.json().catch(() => null);
  if (!Array.isArray(rows)) throw new DeliveryError(stage);
  return rows;
}

export async function run({
  env = process.env, fetchFn = fetch, clock = () => new Date(), sleep = wait, logger = console,
} = {}) {
  const day = dateFormat.format(clock());
  const stats = { sent: 0, failed: 0, unconfirmed: 0, logErrors: 0 };
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!env.SUPABASE_URL || !key) throw new DeliveryError("configuration Supabase absente");
  const base = env.SUPABASE_URL.replace(/\/$/, "") + "/rest/v1/";
  const api = (path, method = "GET", data) => request(fetchFn, "Supabase", base + path, {
    method,
    headers: {
      apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json",
      ...(method !== "GET" && { Prefer: "return=minimal" }),
    },
    body: data === undefined ? undefined : JSON.stringify(data),
  });

  const getSettings = async () => activeSettings(await api(
    "bibli_settings?select=key,value&key=in.(" + settingKeys.join(",") + ")",
  ));
  const settings = await getSettings();
  if (!settings) {
    logger.log("[reminders] désactivés ou paramètres incomplets");
    return stats;
  }
  const service_id = env.VITE_EMAILJS_SERVICE_ID;
  const template_id = env.VITE_EMAILJS_TEMPLATE_REMINDER_ID;
  const user_id = env.VITE_EMAILJS_PUBLIC_KEY;
  if (!service_id || !template_id || !user_id) throw new DeliveryError("configuration EmailJS absente");

  let sentRequest = false;
  const before = addDays(day, Number(settings.reminder_days_before));
  const select = "id,livre_id,etudiant_id,statut,date_pret,date_retour_prevue,date_rappel,rendu";
  const getLoan = async id => (await api(
    "bibli_prets?select=" + select + ",bibli_livres(titre),bibli_etudiants(nom,prenom,numero_etudiant,email)" +
    "&id=eq." + id + "&rendu=eq.false&limit=1",
  ))[0];
  const page = `bibli_prets?select=${select},bibli_notification_logs(kind)&bibli_notification_logs.scheduled_for=eq.${day}` +
    `&rendu=eq.false&date_retour_prevue=not.is.null&date_pret=lte.${day}` +
    `&or=(date_retour_prevue.lte.${day},date_rappel.eq.${day},and(date_rappel.is.null,date_retour_prevue.eq.${before}))` +
    "&order=id.asc&limit=100";
  let cursor = "";
  while (dateFormat.format(clock()) === day) {
    const loans = await api(page + (cursor ? "&id=gt." + cursor : ""));
    if (!loans.length) break;
    const next = loans.at(-1).id;
    if (!next || next <= cursor) throw new DeliveryError("pagination interrompue");
    cursor = next;
    for (const loan of loans) {
      let claimed = false;
      let delivered = false;
      try {
        const kind = candidate(loan, settings, day);
        if (!kind || loan.bibli_notification_logs?.length) continue;
        // EmailJS limite les demandes à une par seconde. Relire le prêt
        // après l'attente, pour exclure un retour ou une prolongation.
        if (sentRequest) {
          await sleep(1000);
          sentRequest = false;
        }
        if (dateFormat.format(clock()) !== day) return stats;
        const current = await getLoan(loan.id);
        if (!sameLoan(loan, current) || candidate(current, settings, day) !== kind) continue;
        const email = current.bibli_etudiants?.email;
        if (!email || !/^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(email)) continue;
        if (dateFormat.format(clock()) !== day) return stats;

        // Réserver avant l'envoi. La clé unique (prêt, type, jour) arbitre
        // deux workers concurrents. -infinity = livraison non confirmée.
        // Le schéma exige un champ recipient_email, pas l'adresse réelle.
        const id = randomUUID();
        try {
          await api("bibli_notification_logs", "POST", {
            id, pret_id: loan.id, kind, scheduled_for: day, recipient_email: "", sent_at: "-infinity",
          });
        } catch (error) {
          if (error.status === 409) continue;
          throw error;
        }
        claimed = true;
        const claim = "bibli_notification_logs?id=eq." + id + "&pret_id=eq." + loan.id +
          "&kind=eq." + kind + "&scheduled_for=eq." + day + "&sent_at=eq.-infinity";
        const release = async () => {
          await api(claim, "DELETE");
          claimed = false;
        };

        // La réservation prend du temps. Revalider le destinataire et le prêt
        // au dernier moment, sans confondre ce refus avec un envoi incertain.
        let latest, preferences;
        try {
          [latest, preferences] = await Promise.all([getLoan(loan.id), getSettings()]);
        } catch (error) {
          await release();
          throw error;
        }
        const sameDay = dateFormat.format(clock()) === day;
        if (!sameDay || !preferences || !sameLoan(current, latest) ||
            !sameRecipient(current, latest) || candidate(latest, preferences, day) !== kind) {
          await release();
          if (!sameDay || !preferences) return stats;
          continue;
        }
        const template_params = mailParams(latest, kind, day);
        sentRequest = true;
        try {
          await request(fetchFn, "EmailJS", "https://api.emailjs.com/api/v1.0/email/send", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ service_id, template_id, user_id, template_params }),
          });
        } catch (error) {
          // Réessai au cycle suivant uniquement en cas de refus explicite
          // et temporaire. Une coupure peut masquer un envoi déjà accepté.
          if (error.status === 429) {
            await release();
          }
          throw error;
        }
        delivered = true;
        stats.sent++;
        await api(claim, "PATCH", { sent_at: clock().toISOString() });
        await api("bibli_activity_logs", "POST", {
          action_type: "notification_envoyee",
          description: `Rappel automatique envoyé (${kind}).`,
          user_info: "worker automatique",
        });
      } catch (error) {
        if (delivered) stats.logErrors++;
        else if (claimed) stats.unconfirmed++;
        else stats.failed++;
        report(error, logger);
      }
    }
  }
  return stats;
}

function report(error, logger) {
  const stage = error instanceof DeliveryError ? error.message : "incident interne";
  const status = error instanceof DeliveryError && error.status ? " HTTP " + error.status : "";
  logger.error("[reminders] " + stage + status);
}

async function loop() {
  try {
    const stats = await run();
    if (Object.values(stats).some(Boolean)) console.log("[reminders]", stats);
  } catch (error) {
    report(error, console);
  }
  setTimeout(loop, intervalMs);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) void loop();
