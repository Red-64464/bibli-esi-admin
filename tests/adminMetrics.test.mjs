import test from "node:test";
import assert from "node:assert/strict";
import { createClient } from "@supabase/supabase-js";
import { getPretStatut } from "../src/lib/utils.js";
import { readAllRows } from "../src/lib/readAllRows.js";
import {
  attachLoanDetails, categoryBreakdown, dashboardLoans, overdueQuery,
  pageReader, statisticsSummary, studentCustomFields,
} from "../src/lib/adminMetrics.js";
import { calendarQuery, buildCalendarFile } from "../src/lib/adminMetricsCalendar.js";
import { logQuery, logPageSize } from "../src/lib/adminMetricsHistory.js";
import { reminderLists, verifyReminder } from "../src/lib/adminMetricsReminders.js";

// Le SDK construit les vraies requêtes. Le transport renvoie seulement des
// données synthétiques en mémoire et ne fait aucun appel HTTP.
function fakeClient(respond) {
  const calls = [];
  const client = createClient("https://bibli-fixture.invalid", "synthetic-only", {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: {
      fetch: async (url, init) => {
        const { pathname, searchParams } = new URL(url);
        const headers = new Headers(init.headers);
        const { rows, count = rows.length, status = 200 } = respond(searchParams);
        const body = JSON.stringify(rows);
        calls.push({ pathname, headers, params: searchParams, bytes: Buffer.byteLength(body) });
        return new Response(body, {
          status, headers: { "Content-Type": "application/json", "Content-Range": `0-${rows.length - 1}/${count}` },
        });
      },
    },
  });
  return { client, calls };
}

const day = "2026-03-30";
const reader = { id: "reader", prenom: "Exemple", nom: "Fictif", email: "lecteur@example.invalid" };
const book = { id: "book", titre: "Données", categorie: "Programmation", date_ajout: "2026-02-28T23:15:00Z" };
const loan = {
  id: "loan", livre_id: book.id, etudiant_id: reader.id, rendu: false,
  statut: "en_cours", date_pret: "2026-02-27", date_retour_prevue: null,
  created_at: "2026-02-26T23:30:00Z",
};

test("La cloche lit cinq lignes, demande le total exact et respecte le dernier jour inclus", async t => {
  const active = Array.from({ length: 1071 }, (_, index) => ({
    id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
    statut: "en_cours", rendu: false, date_pret: "2026-02-27",
    date_retour_prevue: [null, "2026-03-29", day, "2026-03-31"][index % 4],
    livres: { titre: book.titre }, etudiants: { nom: reader.nom, prenom: reader.prenom },
  }));
  const old = fakeClient(params => {
    const after = params.get("id")?.slice(3) || "";
    const rows = active.filter(row => row.id > after);
    return { rows: rows.slice(0, Number(params.get("limit"))), count: rows.length };
  });
  const previous = await readAllRows(() => old.client.from("bibli_prets")
    .select("id,statut,rendu,date_pret,date_retour_prevue,livres:bibli_livres(titre),etudiants:bibli_etudiants(nom,prenom)", { count: "exact" })
    .eq("rendu", false));
  const overdue = previous.filter(row => getPretStatut(row, day) === "en_retard");
  const current = fakeClient(params => ({
    rows: overdue.slice(0, Number(params.get("limit"))).map(({ id, livres, etudiants }) => ({ id, livres, etudiants })),
    count: overdue.length,
  }));
  const result = await overdueQuery(current.client, day);
  assert.ifError(result.error);
  assert.equal(old.calls.length, 3);
  assert.equal(current.calls.length, 1);
  assert.equal(result.data.length, 5);
  assert.equal(result.count, 536);
  const { headers, params, bytes } = current.calls[0];
  assert.equal(headers.get("prefer"), "count=exact");
  assert.equal(params.get("limit"), "5");
  assert.equal(params.get("rendu"), "eq.false");
  assert.equal(params.get("statut"), "in.(en_cours,en_retard)");
  assert.equal(params.get("or"), "(date_retour_prevue.lt.2026-03-30,and(date_retour_prevue.is.null,date_pret.lt.2026-02-28))");
  assert.equal(params.get("order"), "date_retour_prevue.asc.nullsfirst,date_pret.asc,id.asc");
  assert.equal(params.get("select"), "id,livres:bibli_livres(titre),etudiants:bibli_etudiants(nom,prenom)");
  const oldBytes = old.calls.reduce((sum, call) => sum + call.bytes, 0);
  t.diagnostic(`Cloche simulée, ${previous.length} prêts actifs, ${result.count} retards. Corps JSON non compressés, avant ${old.calls.length} requêtes et ${oldBytes} octets, après ${current.calls.length} requête et ${bytes} octets.`);
});

test("Lecture par table, réutilisation bornée, invalidation complète et isolation des pages", async () => {
  const source = () => {
    let a = 0, b = 0;
    return pageReader({ a: () => ++a, b: () => ++b });
  };
  const page = source();
  assert.deepEqual(await page(), { a: 1, b: 1 });
  assert.deepEqual(await page(new Set(["b"])), { a: 1, b: 2 });
  assert.deepEqual(await page(), { a: 2, b: 3 });
  assert.deepEqual(await source()(new Set(["a"])), { a: 1, b: 1 });
  const now = Date.now;
  try {
    Date.now = () => now() + 61_000;
    assert.deepEqual(await page(new Set(["a"])), { a: 3, b: 4 });
  } finally { Date.now = now; }
});

test("Une erreur tardive n’efface pas une lecture plus récente et les erreurs sont retentables", async () => {
  let rejectOld;
  const old = new Promise((_, reject) => { rejectOld = reject; });
  let calls = 0;
  const read = pageReader({ a: () => ++calls === 1 ? old : calls });
  const obsolete = read();
  assert.deepEqual(await read(), { a: 2 });
  rejectOld(new Error("ancienne lecture"));
  await assert.rejects(obsolete, /ancienne lecture/);
  assert.deepEqual(await read(new Set()), { a: 2 });
  const retry = pageReader({ b: () => { if (++calls === 3) throw new Error("offline"); return calls; } });
  await assert.rejects(retry(), /offline/);
  assert.deepEqual(await retry(new Set()), { b: 4 });
});

test("Les catégories rares restent comptées dans le graphique et la liste complète", () => {
  const books = Array.from({ length: 10 }, (_, i) => ({ categorie: String(i) }));
  books.push({ categorie: " 0 " }, { categorie: "__proto__" }, { categorie: "" });
  const grouped = categoryBreakdown(books, 8);
  assert.equal(grouped.length, 8);
  assert.equal(grouped[0].value, 2);
  assert.equal(grouped.reduce((sum, row) => sum + row.value, 0), books.length);
  assert.equal(categoryBreakdown(books).length, 12);
});

test("Le tableau de bord sépare homonymes, retours, échéances et rappels", () => {
  const readers = [reader, { ...reader, id: "other" }];
  const loans = [
    loan,
    { ...loan, id: "otherLoan", etudiant_id: "other", date_pret: "2026-02-28", date_rappel: day },
    { ...loan, id: "returned", date_pret: day, rendu: true, date_rappel: day },
    { ...loan, id: "missing", date_pret: day, livre_id: "none", etudiant_id: "none" },
  ];
  const rows = attachLoanDetails(loans, [book], readers);
  const summary = dashboardLoans(rows, day);
  assert.equal(summary.pretsEnCours.length, 3);
  assert.equal(summary.pretsCeMois.length, 2);
  assert.deepEqual(summary.retards.map(r => r.id), ["loan"]);
  assert.deepEqual(summary.prochainsRetours.map(r => r.id), ["otherLoan"]);
  assert.deepEqual(summary.rappelsDuJour.map(r => r.id), ["otherLoan"]);
  assert.deepEqual(summary.topLecteurs.map(r => r.count), [2, 1]);
  assert.equal(summary.topLivres[0].count, 3);
  assert.equal(rows.at(-1).livres, null);
  assert.equal(rows.at(-1).etudiants, null);
});

test("Les statistiques comptent les jours civils et utilisent la date d’ajout du livre", () => {
  const returned = {
    ...loan, id: "returned", date_pret: "2026-03-28", date_retour: "2026-03-29T22:15:00Z", rendu: true,
  };
  const stats = statisticsSummary({
    bibli_prets: [loan, returned].map(row => ({ ...row, etudiants: reader })),
    bibli_livres: [book, { ...book, id: "dormant", date_ajout: "2026-02-28T22:10:00Z" }],
    bibli_etudiants: 10,
  }, day);
  assert.equal(stats.kpis.totalEtudiants, 10);
  assert.equal(stats.kpis.livresAjoutees, 1);
  assert.equal(stats.kpis.dureeMoyenne, 2);
  assert.equal(stats.kpis.enRetard, 1);
  assert.equal(stats.heatmapHeures[0].prêts, 2);
  assert.deepEqual(stats.dormantBooks.map(row => row.id), ["dormant"]);
  assert.equal(stats.topEtudiants[0].prêts, 2);
  assert.equal(stats.topLivres[0].prêts, 2);
});

test("Les champs personnalisés résistent aux valeurs anciennes, vides et imbriquées", () => {
  assert.deepEqual(studentCustomFields(null), []);
  assert.deepEqual(studentCustomFields({ a: 0, b: false, c: null }), [["a", "0"], ["b", "Non"]]);
  assert.deepEqual(studentCustomFields([null, {}, { key: " a ", value: "b" }, { key: "c", value: {} }]), [["a", "b"]]);
});

test("Le calendrier lit chaque mois depuis minuit à Bruxelles, pour les deux décalages horaires", async () => {
  const fixture = fakeClient(() => ({ rows: [] }));
  await calendarQuery(fixture.client, "2026-04-01", "2026-04-30");
  await calendarQuery(fixture.client, "2026-11-01", "2026-11-30");
  const { params } = fixture.calls[0];
  assert.equal(params.get("date_pret"), "lte.2026-04-30");
  assert.equal(params.get("or"), "(date_retour.gte.\"2026-03-31T22:00:00.000Z\",and(date_retour.is.null,date_retour_prevue.gte.2026-04-01),and(date_retour.is.null,date_retour_prevue.is.null,date_pret.gte.2026-03-02))");
  assert.match(fixture.calls[1].params.get("or"), /2026-10-31T23:00:00/);
});

test("L’export iCalendar reste privé par défaut, conserve les accents et replie les lignes longues", () => {
  const title = "É📘".repeat(90) + "\nBEGIN:VEVENT,;fin";
  const rows = [{ ...loan, livres: { titre: title }, etudiants: reader }];
  const ics = buildCalendarFile(rows, 1);
  assert.ok(ics.endsWith("END:VCALENDAR\r\n"));
  assert.ok(ics.split("\r\n").every(line => Buffer.byteLength(line) <= 75));
  assert.equal(ics.split("\r\nBEGIN:VEVENT\r\n").length, 3);
  const unfolded = ics.replaceAll("\r\n ", "");
  assert.match(unfolded, /CLASS:PRIVATE/);
  assert.match(unfolded, /DTSTART;VALUE=DATE:20260329/);
  assert.match(unfolded, /DTEND;VALUE=DATE:20260330/);
  assert.match(unfolded, /TRIGGER:-P1D/);
  assert.ok(unfolded.includes("É📘".repeat(90)));
  assert.doesNotMatch(unfolded, /Fictif/);
  assert.match(buildCalendarFile(rows, 0, true).replaceAll("\r\n ", ""), /Exemple Fictif/);
});

test("Le journal couvre toute la journée de Bruxelles, les modifications et les égalités d’horodatage", async () => {
  const fixture = fakeClient(() => ({ rows: [] }));
  const cursor = { created_at: "2026-03-29T08:30:01.123456+00:00", id: "00000000-0000-4000-8000-000000000123" };
  await logQuery(fixture.client, { filter: "livre_ajoute", dateDebut: "2026-03-29", dateFin: "2026-03-29", search: "10%_" }, cursor);
  const { params, headers } = fixture.calls[0];
  assert.doesNotMatch(headers.get("prefer") || "", /count=exact/);
  assert.deepEqual(params.getAll("created_at"), ["gte.2026-03-28T23:00:00.000Z", "lt.2026-03-29T22:00:00.000Z"]);
  assert.equal(params.get("limit"), String(logPageSize + 1));
  assert.equal(params.get("description"), "ilike.%10\\%\\_%");
  assert.match(params.get("action_type"), /livre_modifie/);
  assert.equal(params.get("or"), `(created_at.lt."${cursor.created_at}",and(created_at.eq."${cursor.created_at}",id.lt.${cursor.id}))`);
});

test("Les rappels suivent les échéances, exceptions et préférences du worker", () => {
  const settings = { notify_overdue: "true", remind_on_due_date: "true", reminder_days_before: "3" };
  const rows = [
    { ...loan, id: 1, date_retour_prevue: "2026-03-29" },
    { ...loan, id: 2, date_retour_prevue: day },
    { ...loan, id: 3, date_retour_prevue: "2026-04-02" },
    { ...loan, id: 4, date_retour_prevue: "2026-04-03", date_rappel: day },
    { ...loan, id: 5, date_retour_prevue: "2026-04-02", date_rappel: "2026-04-01" },
    { ...loan, id: 6, rendu: true, date_retour_prevue: day },
    { ...loan, id: 7, date_retour_prevue: day, date_pret: "2026-04-03" },
  ];
  const result = reminderLists(rows, settings, day);
  assert.deepEqual(result.current.map(row => row.id), [1, 2, 3, 4]);
  assert.deepEqual(result.preview.map(row => row.id), [1, 2, 3, 5]);
  assert.deepEqual(reminderLists(rows, { ...settings, notify_overdue: "false", remind_on_due_date: "false" }, day)
    .current.map(row => row.id), [3, 4]);
});

test("Un changement de destinataire, un retour ou une échéance modifiée bloquent le rappel", async () => {
  const meta = { loanId: loan.id, titre: book.titre, dateRetour: day, isOverdue: false };
  const data = { ...loan, livres: book, etudiants: reader, date_retour_prevue: day };
  const source = row => fakeClient(() => ({ rows: [row] })).client;
  await verifyReminder(source(reader), reader, {}, day);
  await verifyReminder(source(data), reader, meta, day);
  await assert.rejects(verifyReminder(source({ ...reader, email: "autre@example.invalid" }), reader, {}, day), /fiche/);
  await assert.rejects(verifyReminder(source({ ...data, date_retour_prevue: "2026-04-01" }), reader, meta, day), /prêt/);
  await assert.rejects(verifyReminder(source(data), reader, meta, "2026-03-31"), /prêt/);
  const gone = fakeClient(() => ({ rows: [] }));
  await assert.rejects(verifyReminder(gone.client, reader, meta, day), /prêt/);
  assert.equal(gone.calls[0].params.get("rendu"), "eq.false");
  assert.equal(gone.calls[0].params.get("etudiant_id"), "eq.reader");
});
