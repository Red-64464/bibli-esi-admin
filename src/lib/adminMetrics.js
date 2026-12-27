import { libraryDay, loanEndDay, shiftDay } from "./circulation.js";
import { registrationHour } from "./loanMetrics.js";
import { getPretStatut } from "./utils.js";

// Comme getPretStatut, une échéance absente vaut trente jours après
// le prêt. Le jour d'échéance reste inclus, même aux changements d'heure.
export function overdueQuery(client, today = libraryDay()) {
  const cutoff = shiftDay(today, -30);
  return client.from("bibli_prets")
    .select("id,livres:bibli_livres(titre),etudiants:bibli_etudiants(nom,prenom)", { count: "exact" })
    .eq("rendu", false)
    .in("statut", ["en_cours", "en_retard"])
    .or(`date_retour_prevue.lt.${today},and(date_retour_prevue.is.null,date_pret.lt.${cutoff})`)
    .order("date_retour_prevue", { ascending: true, nullsFirst: true })
    .order("date_pret")
    .order("id")
    .limit(5);
}

// Le diagramme reste lisible et ses parts représentent bien tout le fonds.
export function categoryBreakdown(books, limit = Infinity) {
  const counts = new Map();
  for (const book of books) {
    const name = book.categorie?.trim() || "Non classé";
    counts.set(name, (counts.get(name) || 0) + 1);
  }
  const sorted = [...counts].map(([name, value]) => ({ name, value }))
    .sort((a, b) => b.value - a.value || a.name.localeCompare(b.name, "fr"));
  return groupCategories(sorted, limit);
}

function groupCategories(sorted, limit) {
  if (sorted.length <= limit) return sorted;
  const rest = sorted.slice(limit - 1);
  return [...sorted.slice(0, limit - 1), {
    name: `${rest.length} catégories réunies`,
    value: rest.reduce((sum, item) => sum + item.value, 0),
  }];
}

export function dashboardLoans(loans, day) {
  const pretsEnCours = [], retards = [], pretsCeMois = [], rappelsDuJour = [], due = [];
  const books = new Map(), students = new Map();
  const month = day.slice(0, 7);
  const next = shiftDay(day, 3);
  for (const loan of loans) {
    if (loan.date_pret?.startsWith(month)) pretsCeMois.push(loan);
    const status = getPretStatut(loan, day);
    if (status === "en_cours" || status === "en_retard") {
      pretsEnCours.push(loan);
      if (status === "en_retard") retards.push(loan);
      else if (loanEndDay(loan) <= next) due.push(loan);
      if (loan.date_rappel?.slice(0, 10) === day) rappelsDuJour.push(loan);
    }
    const { livre_id, etudiant_id, livres, etudiants } = loan;
    if (livres?.titre) {
      if (!books.has(livre_id)) books.set(livre_id, { id: livre_id, titre: livres.titre, count: 0 });
      books.get(livre_id).count++;
    }
    if (etudiants) {
      if (!students.has(etudiant_id)) students.set(etudiant_id, {
        id: etudiant_id, nom: `${etudiants.prenom} ${etudiants.nom}`, count: 0,
      });
      students.get(etudiant_id).count++;
    }
  }
  const top = counts => [...counts.values()].sort((a, b) => b.count - a.count).slice(0, 5);
  return {
    pretsEnCours, retards, pretsCeMois, rappelsDuJour,
    prochainsRetours: due.sort((a, b) => loanEndDay(a).localeCompare(loanEndDay(b))).slice(0, 5),
    topLivres: top(books).map(book => ({
      ...book,
      titre: book.titre.length > 25 ? book.titre.slice(0, 22) + "…" : book.titre,
    })),
    topLecteurs: top(students),
  };
}

export function statisticsSummary({ bibli_prets: prets, bibli_livres: livres, bibli_etudiants: totalEtudiants }, day) {
  const borrowed = new Map(), students = new Map();
  const heatmapJours = ["Lun", "Mar", "Mer", "Jeu", "Ven", "Sam", "Dim"].map(name => ({ name, prêts: 0 }));
  const hours = Array.from({ length: 24 }, (_, i) => ({ name: `${i}h`, prêts: 0 }));
  let enCours = 0, enRetard = 0, returned = 0, duration = 0;
  for (const loan of prets) {
    const status = getPretStatut(loan, day);
    if (status === "en_cours") enCours++;
    if (status === "en_retard") enRetard++;
    if (loan.rendu && loan.date_retour && loan.date_pret) {
      returned++;
      duration += (Date.parse(libraryDay(loan.date_retour)) - Date.parse(loan.date_pret)) / 86_400_000;
    }
    const weekday = new Date(loan.date_pret).getUTCDay();
    heatmapJours[(weekday + 6) % 7].prêts++;
    if (loan.created_at) hours[registrationHour(loan.created_at)].prêts++;
    borrowed.set(loan.livre_id, (borrowed.get(loan.livre_id) || 0) + 1);
    const student = loan.etudiants;
    if (student) {
      if (!students.has(student.id)) students.set(student.id, {
        name: `${student.prenom} ${student.nom}`, prêts: 0,
      });
      students.get(student.id).prêts++;
    }
  }
  const dormantBooks = [], books = [];
  const month = day.slice(0, 7);
  let livresAjoutees = 0;
  for (const book of livres) {
    if (book.date_ajout && libraryDay(book.date_ajout).startsWith(month)) livresAjoutees++;
    const count = borrowed.get(book.id);
    if (count) books.push({ name: book.titre.slice(0, 25), prêts: count });
    else dormantBooks.push({
      id: book.id, titre: book.titre, categorie: book.categorie || "—", ajout: book.date_ajout,
    });
  }
  const allCategories = categoryBreakdown(livres);
  const byCount = (a, b) => b.prêts - a.prêts;
  return {
    kpis: {
      totalLivres: livres.length, totalEtudiants, enCours, enRetard, totalPrets: prets.length, livresAjoutees,
      tauxRotation: livres.length ? Math.round((prets.length / livres.length) * 10) / 10 : 0,
      dureeMoyenne: returned ? Math.round(duration / returned) : 0,
    },
    prets, dormantBooks, heatmapJours, allCategories,
    categories: groupCategories(allCategories, 8),
    topLivres: books.sort(byCount).slice(0, 10),
    topEtudiants: [...students.values()].sort(byCount).slice(0, 5),
    heatmapHeures: hours.filter((hour, i) => hour.prêts > 0 || (i >= 8 && i <= 18)),
  };
}

// Les anciennes fiches utilisent aussi [{ key, value }]. Un champ JSON
// incomplet ne doit ni casser la page ni devenir un objet enfant React.
export function studentCustomFields(raw) {
  if (!raw || typeof raw !== "object") return [];
  const entries = Array.isArray(raw)
    ? raw.map(item => [item?.key, item?.value])
    : Object.entries(raw);
  return entries
    .filter(([name, value]) => typeof name === "string" && name.trim()
      && ["string", "number", "boolean"].includes(typeof value))
    .map(([name, value]) => [name.trim(), typeof value === "boolean" ? (value ? "Oui" : "Non") : String(value)]);
}

// Une promesse par ressource uniquement pendant la vie de la page.
// Un changement partiel réutilise la lecture en cours des autres tables.
// Un échec n’est jamais mis en cache et une actualisation explicite relit tout.
export function pageReader(queries) {
  const sources = Object.entries(queries);
  const current = new Map();
  return async changed => {
    const rows = await Promise.all(sources.map(([name, load]) => {
      const entry = current.get(name);
      if (entry && changed instanceof Set && !changed.has(name) && entry.until > Date.now()) return entry.promise;
      const promise = Promise.resolve().then(load).catch(error => {
        if (current.get(name)?.promise === promise) current.delete(name);
        throw error;
      });
      current.set(name, { promise, until: Date.now() + 60_000 });
      return promise;
    }));
    return Object.fromEntries(sources.map(([name], i) => [name, rows[i]]));
  };
}

// Les jointures sont déjà disponibles en mémoire sur le tableau de bord.
// Construire les relations une fois évite de retransmettre les coordonnées
// du même étudiant pour chacun de ses prêts.
export function attachLoanDetails(loans, books, students) {
  const titles = new Map(books.map(book => [book.id, book]));
  const readers = new Map(students.map(student => [student.id, student]));
  return loans.map(loan => ({
    ...loan,
    livres: titles.get(loan.livre_id) ?? null,
    etudiants: readers.get(loan.etudiant_id) ?? null,
  }));
}
