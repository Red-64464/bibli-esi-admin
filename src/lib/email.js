import { loanSubject } from "../../reminder-worker/subject.mjs";
import { libraryDay, shiftDay } from "./circulation.js";
import { formatDate } from "./utils.js";
import { assertIdentity, draftIdentity, pinnedClient } from "./draftSession";

export function normalizeNotificationRecipient(value) {
  const recipient = String(value || "").trim().toLowerCase();
  return /^\d+$/.test(recipient) ? `${recipient}@etu.he2b.be` : recipient;
}

/**
 * Envoie un email via EmailJS.
 * - templateType "confirmation" → TEMPLATE_ID (envoi auto à la création d'un prêt)
 * - templateType "reminder"     → TEMPLATE_REMINDER_ID (livre en retard, envoi manuel)
 * Variables : to_email, to_name, subject, message, titre, date_retour, jours_retard
 */
export async function sendEmail({
  to,
  toName = "",
  subject,
  text,
  titre = "",
  dateRetour = "",
  templateType = "confirmation",
  identity = draftIdentity(),
}) {
  if (!to) throw new Error("Adresse email manquante.");

  let joursRetard = 0;
  if (templateType === "reminder" && dateRetour) {
    const diff = Date.parse(libraryDay()) - Date.parse(libraryDay(dateRetour));
    joursRetard = Math.max(0, diff / 86_400_000);
  }

  const client = await pinnedClient(identity);
  const { data, error } = await client.functions.invoke("send-email", {
    body: {
      to,
      subject: subject ?? "",
      text: text ?? "",
      templateType,
      // Ces informations restent utiles aux futurs fournisseurs, mais le
      // serveur ne laisse jamais l'adresse ou le contenu être envoyés sans
      // session et permission de notification.
      toName,
      titre,
      dateRetour,
      joursRetard,
    },
  });
  assertIdentity(identity);
  if (error || !data?.ok) {
    let details = data;
    if (error?.context instanceof Response) {
      details = await error.context.clone().json().catch(() => null);
    }
    const status = error?.context?.status;
    const uncertain = details?.uncertain === true || !status || status === 408
      || (status >= 500 && details?.uncertain !== false && status !== 503)
      || (status === 503 && !details?.error);
    const message = uncertain
      ? "Envoi non confirmé. Vérifiez la réception avant de réessayer."
      : details?.error || "Ce message n’a pas pu être envoyé.";
    throw Object.assign(new Error(message), { uncertain });
  }
  return { ok: true };
}

// En cas d'échec du rappel, ne pas renvoyer la confirmation dans le même formulaire.
export async function sendNotificationTest(recipient, confirmedRecipient) {
  const to = normalizeNotificationRecipient(recipient);
  if (to.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
    throw new Error("Indiquez un matricule ou une adresse e-mail valide.");
  }
  const today = libraryDay();
  const book = { prenom: "Test", nom: "Notification", titre: "Livre de test Bibl'ESI" };
  const identity = draftIdentity();
  assertIdentity(identity);
  const target = { to, toName: "Test Notification", identity };
  const confirmationId = identity.generation + "/" + to;
  if (confirmedRecipient.current !== confirmationId) {
    await sendEmail({
      ...target,
      ...buildLoanConfirmationEmail({ ...book, datePret: today, dateRetour: shiftDay(today, 1) }),
    });
    confirmedRecipient.current = confirmationId;
  }
  try {
    await sendEmail({ ...target, ...buildReminderEmail({ ...book, dateRetour: shiftDay(today, -1) }) });
    confirmedRecipient.current = null;
  } catch (error) {
    const help = error.uncertain ? "Confirmation envoyée. Rappel en attente de vérification. "
      : "Confirmation envoyée. Réessayez pour envoyer uniquement le rappel. ";
    throw new Error(help + error.message);
  }
}

/** Construit les données pour la confirmation de prêt (envoi automatique depuis Prêts) */
export function buildLoanConfirmationEmail({
  prenom,
  nom,
  titre,
  datePret,
  dateRetour,
}) {
  const dueDateStr = formatDate(dateRetour);
  const pretDateStr = formatDate(datePret);
  return {
    subject: loanSubject("Confirmation de prêt", titre),
    text: `Bonjour ${prenom} ${nom},\n\nVotre emprunt a bien été enregistré.\n\nLivre : ${titre}\nDate du prêt : ${pretDateStr}\nRetour prévu : ${dueDateStr}\n\nMerci de retourner le livre avant cette date.\n\nCordialement,\nLa Bibliothèque ESI`,
    titre,
    dateRetour,
    templateType: "confirmation",
  };
}

/** Construit les données pour un email de retard (livre non rendu après la date prévue) */
export function buildReminderEmail({ prenom, nom, titre, dateRetour }) {
  const dueDateStr = formatDate(dateRetour);
  const isOverdue = !!dateRetour && libraryDay(dateRetour) < libraryDay();
  if (!isOverdue) {
    return {
      subject: loanSubject("Rappel de retour", titre),
      text: `Bonjour ${prenom} ${nom},\n\nLe retour du livre « ${titre} » est prévu le ${dueDateStr}. Merci de le rapporter à temps.\n\nLa Bibliothèque ESI`,
      titre, dateRetour, templateType: "reminder", isOverdue,
    };
  }
  return {
    isOverdue,
    subject: loanSubject("⚠️ Retard de retour", titre),
    text: `Bonjour ${prenom} ${nom},\n\nLe livre "${titre}" aurait dû être retourné le ${dueDateStr}.\n\nMerci de le retourner dès que possible.\n\nCordialement,\nLa Bibliothèque ESI`,
    titre,
    dateRetour,
    templateType: "reminder",
  };
}
