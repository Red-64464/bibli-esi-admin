import { libraryDay, shiftDay } from "./circulation.js";

const hour = new Intl.DateTimeFormat("fr-BE", { timeZone: "Europe/Brussels", hour: "2-digit", hourCycle: "h23" });
export function registrationHour(timestamp) {
  return Number.parseInt(hour.format(new Date(timestamp)), 10);
}

// Les périodes du tableau de bord et des statistiques suivent le même calendrier.
// Le jour du prêt est une DATE et celui du retour peut inclure une heure.
export function loanSeries(loans, period, today = libraryDay()) {
  const daily = period === "7j";
  const length = daily ? 10 : 7;
  const buckets = new Map();
  const end = today.slice(0, length);
  let first = end;
  function add(day, field) {
    if (!day || day > today) return;
    const key = day.slice(0, length);
    if (key < first) first = key;
    if (!buckets.has(key)) buckets.set(key, { prêts: 0, retours: 0 });
    buckets.get(key)[field]++;
  }
  for (const loan of loans) {
    add(loan.date_pret, "prêts");
    if (loan.rendu && loan.date_retour) add(libraryDay(loan.date_retour), "retours");
  }
  const monthNumber = key => Number(key.slice(0,4)) * 12 + Number(key.slice(5,7)) - 1;
  const size = { "7j": 7, "1m": 1, "3m": 3, "6m": 6, "1an": 12 }[period]
    ?? monthNumber(end) - monthNumber(first) + 1;
  const labels = new Intl.DateTimeFormat("fr-FR", {
    timeZone: "UTC", ...(daily ? { day: "2-digit", month: "2-digit" } : { month: "short", year: "2-digit" }),
  });
  return Array.from({ length: size }, (_, i) => {
    const offset = i - size + 1;
    const month = monthNumber(end) + offset;
    const day = daily ? shiftDay(today, offset)
      : String(Math.floor(month / 12)).padStart(4, "0") + "-" + String(1 + month % 12).padStart(2, "0") + "-01";
    return { name: labels.format(new Date(day)), prêts: 0, retours: 0, ...buckets.get(day.slice(0, length)) };
  });
}

// À Bruxelles, les changements d’heure ont lieu après minuit.
export function startOfLibraryDay(day) {
  const midnight = new Date(day + "T00:00:00Z");
  return new Date(midnight.getTime() - registrationHour(midnight) * 3600000).toISOString();
}
