// Les champs SQL DATE sont des jours civils. Une date de retour effective
// est en revanche un instant, à interpréter dans le fuseau de la bibliothèque.
const libraryDate = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Europe/Brussels", year: "numeric", month: "2-digit", day: "2-digit",
});

export function libraryDay(value = new Date()) {
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  return libraryDate.format(new Date(value));
}

export function shiftDay(day, offset) {
  const date = new Date(day + "T00:00:00Z");
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

function days(value, max, fallback) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 && n <= max ? n : fallback;
}

export function loanDates(settings, start = libraryDay(), due) {
  const end = due ?? shiftDay(start, days(settings.default_loan_days, 365, 14));
  const reminder = end && shiftDay(end, -days(settings.reminder_days_before, 30, 3));
  return {
    date_pret: start,
    date_retour_prevue: end,
    date_rappel: reminder && reminder < start ? start : reminder,
  };
}

// Conserver les choix manuels encore valides lorsqu'on change la date du prêt.
export function updateLoanDates(form, key, value, settings) {
  const next = { ...form, [key]: value };
  if (!next.date_pret) return next;
  const oldDue = form.date_retour_prevue;
  if (key === "date_pret" && oldDue && (!form.date_pret || oldDue < value ||
      oldDue === loanDates(settings, form.date_pret).date_retour_prevue)) {
    next.date_retour_prevue = loanDates(settings, value).date_retour_prevue;
  }
  if (form.date_rappel && (!form.date_pret || !next.date_retour_prevue ||
      form.date_rappel < next.date_pret || form.date_rappel > next.date_retour_prevue ||
      form.date_rappel === loanDates(settings, form.date_pret, oldDue).date_rappel)) {
    next.date_rappel = loanDates(settings, next.date_pret, next.date_retour_prevue).date_rappel;
  }
  return next;
}

export function loanEndDay(loan) {
  if (loan.date_retour) return libraryDay(loan.date_retour);
  return loan.date_retour_prevue || shiftDay(loan.date_pret, 30);
}

export function loansByDay(loans, monthStart, monthEnd) {
  const days = {};
  for (const loan of loans) {
    if (!loan.date_pret) continue;
    const end = loanEndDay(loan);
    if (loan.date_pret > monthEnd || end < monthStart) continue;
    const first = loan.date_pret < monthStart ? 1 : Number(loan.date_pret.slice(8));
    const last = Number((end > monthEnd ? monthEnd : end).slice(8));
    for (let day = first; day <= last; day++) {
      (days[day] ??= []).push(loan);
    }
  }
  return days;
}
