import { libraryDay, shiftDay } from "./circulation.js";

export const reminderKeys = ["send_reminder_emails", "reminder_days_before", "remind_on_due_date", "notify_overdue"];

// Même fenêtre que le worker, avec une liste séparée pour les rappels
// manuels. La sélection du jour ne prouve pas qu’un e-mail a été envoyé.
export function reminderLists(loans, settings, today) {
  const days = Number(settings.reminder_days_before);
  const end = shiftDay(today, Number.isInteger(days) && days > 0 && days <= 30 ? days : 3);
  const current = [], preview = [];
  for (const loan of loans) {
    const due = loan.date_retour_prevue;
    if (!due || loan.rendu || loan.date_pret > today) continue;
    const scheduled = due < today ? settings.notify_overdue === "true"
      : due === today ? settings.remind_on_due_date === "true"
      : loan.date_rappel ? loan.date_rappel === today : due === end;
    if (scheduled) current.push(loan);
    if (due <= end) preview.push({ ...loan, _type: due < today ? "overdue" : "upcoming" });
  }
  const byDue = (a, b) => a.date_retour_prevue.localeCompare(b.date_retour_prevue);
  return { current: current.sort(byDue), preview: preview.sort(byDue) };
}

// Le brouillon a pu rester ouvert pendant qu’un autre bibliothécaire
// enregistrait un retour, modifiait une adresse ou changeait l’échéance.
export async function verifyReminder(client, recipient, meta, day = libraryDay()) {
  const person = "id,nom,prenom,email";
  const { data, error } = meta.loanId
    ? await client.from("bibli_prets")
      .select(`id,date_retour_prevue,livres:bibli_livres(titre),etudiants:bibli_etudiants(${person})`)
      .eq("id", meta.loanId).eq("etudiant_id", recipient.id).eq("rendu", false)
      .in("statut", ["en_cours", "en_retard"]).maybeSingle()
    : await client.from("bibli_etudiants").select(person).eq("id", recipient.id).maybeSingle();
  if (error) throw new Error("Vérification du destinataire impossible. Aucun e-mail envoyé.");
  if (meta.loanId && (!data || data.date_retour_prevue !== meta.dateRetour
    || data.livres?.titre !== meta.titre || (data.date_retour_prevue < day) !== meta.isOverdue)) {
    throw new Error("Le prêt a changé ou n’est plus actif. Rouvre le rappel depuis la liste.");
  }
  const student = meta.loanId ? data.etudiants : data;
  if (!student?.email || ["id", "email", "nom", "prenom"].some(key => student[key] !== recipient[key])) {
    throw new Error("La fiche de l’étudiant a changé. Vérifie le destinataire avant tout envoi.");
  }
}
