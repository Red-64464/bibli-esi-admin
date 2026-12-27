// Le sujet généré doit tenir dans le champ de l’API sans couper un emoji.
// Le titre complet reste dans le message et dans la fiche.
export function loanSubject(label, title) {
  const subject = (label + " : " + title).replace(/\s+/gu, " ").trim();
  if (subject.length <= 160) return subject;
  let short = "";
  for (const char of subject) {
    if (short.length + char.length > 159) break;
    short += char;
  }
  return short.trimEnd() + "…";
}
