import { shiftDay } from "./circulation.js";
import { startOfLibraryDay } from "./loanMetrics.js";
import { formatDate } from "./utils.js";

// Reproduit loanEndDay côté PostgREST pour ne lire que les prêts du mois.
// Un retour effectif prime sur la date prévue. Il est horodaté, contrairement
// aux dates du prêt et de l'échéance qui sont des jours civils.
export function calendarQuery(client, start, end) {
  return client.from("bibli_prets")
    .select("id,date_retour_prevue,date_retour,date_pret,date_rappel,rendu,statut,notes,livres:bibli_livres(titre,isbn),etudiants:bibli_etudiants(nom,prenom,numero_etudiant)", { count: "exact" })
    .lte("date_pret", end)
    .or([
      `date_retour.gte."${startOfLibraryDay(start)}"`,
      `and(date_retour.is.null,date_retour_prevue.gte.${start})`,
      `and(date_retour.is.null,date_retour_prevue.is.null,date_pret.gte.${shiftDay(start, -30)})`,
    ].join(","));
}

function addDays(dateStr, days) {
  return shiftDay(dateStr, days).replaceAll("-", "");
}

// RFC 5545 §3.1, 75 octets UTF-8, caractère entier et espace de continuation.
function foldIcsLine(line) {
  if (line.length <= 25) return line;
  let result = "", bytes = 0;
  for (const char of line) {
    const code = char.codePointAt(0);
    const size = code < 128 ? 1 : code < 2048 ? 2 : code < 65536 ? 3 : 4;
    if (bytes + size > 75) {
      result += "\r\n ";
      bytes = 1;
    }
    result += char;
    bytes += size;
  }
  return result;
}

function escapeIcsText(value = "") {
  return String(value)
    .replace(/\\/g, "\\\\")
    .replace(/\r\n?|\n/g, "\\n")
    .replace(/,/g, "\\,")
    .replace(/;/g, "\\;");
}

export function buildCalendarFile(pretsToExport, reminderDays, includeNames = false) {
  const now = new Date().toISOString().replace(/[-:]/g, "").split(".")[0] + "Z";
  const trigger = reminderDays === 0 ? "PT0M" : `-P${reminderDays}D`;
  const events = pretsToExport.flatMap((pret) => {
    const livre = pret.livres ?? pret.bibli_livres;
    const etudiant = pret.etudiants ?? pret.bibli_etudiants;
    const title = livre?.titre || "Livre à retourner";
    const student = includeNames && etudiant
      ? `${etudiant.prenom || ""} ${etudiant.nom || ""}`.trim()
      : "";
    const loanDate = pret.date_pret || pret.date_retour_prevue;
    const returnDate = pret.date_retour_prevue || shiftDay(loanDate, 30);
    const description = [
      `Livre : ${title}`,
      student ? `Étudiant : ${student}` : "",
      loanDate ? `Prêt : ${formatDate(loanDate)}` : "",
      `Retour prévu : ${formatDate(returnDate)}`,
    ].filter(Boolean).join("\n");

    const periodEvent = [
      "BEGIN:VEVENT",
      `UID:bibliesi-loan-${pret.id}@bibliesi`,
      `DTSTAMP:${now}`,
      `DTSTART;VALUE=DATE:${addDays(loanDate, 0)}`,
      `DTEND;VALUE=DATE:${addDays(returnDate, 1)}`,
      `SUMMARY:${escapeIcsText(`Prêt - ${title}`)}`,
      `DESCRIPTION:${escapeIcsText(description)}`,
      "STATUS:CONFIRMED",
      "CLASS:PRIVATE",
      "TRANSP:TRANSPARENT",
      "END:VEVENT",
    ];

    const returnEvent = [
      "BEGIN:VEVENT",
      `UID:bibliesi-return-${pret.id}@bibliesi`,
      `DTSTAMP:${now}`,
      `DTSTART;VALUE=DATE:${addDays(returnDate, 0)}`,
      `DTEND;VALUE=DATE:${addDays(returnDate, 1)}`,
      `SUMMARY:${escapeIcsText(`Retour livre - ${title}`)}`,
      `DESCRIPTION:${escapeIcsText(description)}`,
      "STATUS:CONFIRMED",
      "CLASS:PRIVATE",
      "TRANSP:OPAQUE",
      "BEGIN:VALARM",
      `TRIGGER:${trigger}`,
      "ACTION:DISPLAY",
      `DESCRIPTION:${escapeIcsText(`Retour livre - ${title}`)}`,
      "END:VALARM",
      "END:VEVENT",
    ];

    return [...periodEvent, ...returnEvent];
  });

  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//BiblESI//Calendrier des retours//FR",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "X-WR-CALNAME:Bibl'ESI - Retours de livres",
    ...events,
    "END:VCALENDAR",
  ].map(foldIcsLine).join("\r\n") + "\r\n";
}
