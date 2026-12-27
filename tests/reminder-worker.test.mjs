import { test } from "node:test";
import assert from "node:assert/strict";
import { run } from "../reminder-worker/reminder-worker.mjs";

const day = "2026-03-30";
const settings = {
  send_reminder_emails: "true", reminder_days_before: "3",
  remind_on_due_date: "true", notify_overdue: "true",
};
const loan = (id, due = day, reminder = null) => ({
  id, livre_id: "livre-" + id, etudiant_id: "lecteur-" + id, statut: "en_cours", rendu: false, date_pret: "2026-03-15", date_retour_prevue: due, date_rappel: reminder,
  bibli_livres: { titre: "Titre privé" },
  bibli_etudiants: { numero_etudiant: "1000", nom: "Nom privé", email: `${id}@example.invalid` },
});

// Aucun accès réseau. Simule la contrainte d'unicité de la base et des
// pages tronquées par PostgREST même quand une limite supérieure est demandée.
function fixture(loans, overrides = {}) {
  const claims = new Map(), emails = [], events = [], logs = [], waits = [], paths = [];
  const fetchFn = async (target, options) => {
    const url = new URL(target);
    const query = url.searchParams;
    const table = url.pathname.split("/").at(-1);
    const body = options.body && JSON.parse(options.body);
    paths.push(url.pathname + url.search);
    if (table === "bibli_settings") {
      return Response.json(Object.entries(overrides.settings || settings).map(([key, value]) => ({ key, value })));
    }
    if (table === "bibli_prets") {
      const filter = query.get("id") || "";
      if (filter.startsWith("eq.")) {
        return Response.json(loans.filter(item => item.id === filter.slice(3) && item.id !== overrides.returned));
      }
      const after = filter.slice(3);
      return Response.json(loans.filter(item => item.id > after).slice(0, 2).map(item => ({
        ...item, bibli_notification_logs: Array.from(claims.values()).filter(c => c.pret_id === item.id),
      })));
    }
    if (table === "bibli_notification_logs") {
      if (options.method === "POST") {
        if ([...claims.values()].some(c => c.pret_id === body.pret_id && c.kind === body.kind && c.scheduled_for === body.scheduled_for)) {
          return new Response("Nom privé", { status: 409 });
        }
        claims.set(body.id, body);
        overrides.onClaim?.(loans, overrides);
        return new Response(null, { status: 201 });
      }
      const id = query.get("id").slice(3);
      const reserved = claims.get(id);
      assert.equal(query.get("pret_id"), "eq." + reserved.pret_id);
      assert.equal(query.get("scheduled_for"), "eq." + reserved.scheduled_for);
      assert.equal(query.get("kind"), "eq." + reserved.kind);
      assert.equal(query.get("sent_at"), "eq.-infinity");
      if (options.method === "DELETE") claims.delete(id);
      if (options.method === "PATCH") {
        if (overrides.patchFailure) return new Response("Nom privé", { status: 500 });
        Object.assign(claims.get(id), body);
      }
      return new Response(null, { status: 204 });
    }
    if (table === "send") {
      emails.push(body.template_params);
      if (overrides.emailResponse && emails.length === 1) return overrides.emailResponse();
      return new Response("OK");
    }
    if (table === "bibli_activity_logs") {
      if (overrides.activityFailure) return new Response("Nom privé", { status: 500 });
      events.push(body);
      return new Response(null, { status: 201 });
    }
    throw new Error("Appel inattendu");
  };
  const runOnce = () => run({
    fetchFn,
    env: {
      SUPABASE_URL: "https://db.invalid", SUPABASE_SERVICE_ROLE_KEY: "clé simulée",
      VITE_EMAILJS_SERVICE_ID: "service", VITE_EMAILJS_PUBLIC_KEY: "clé simulée",
      VITE_EMAILJS_TEMPLATE_REMINDER_ID: "test",
    },
    clock: () => new Date(overrides.now || "2026-03-29T22:15:00Z"),
    sleep: async ms => waits.push(ms),
    logger: { error: line => logs.push(line), log: line => logs.push(line) },
  });
  return { claims, emails, events, logs, waits, paths, runOnce };
}

test("Bruxelles, pagination, personnalisation, POST 201 vide, retards et absence de doublons", async () => {
  const f = fixture([
    loan("a"), loan("b", "2026-04-02"), loan("c", "2026-04-16", day),
    loan("d", "2026-04-02", "2026-03-31"), loan("e", "2026-03-28"),
  ]);
  assert.deepEqual(await f.runOnce(), { sent: 4, failed: 0, unconfirmed: 0, logErrors: 0 });
  assert.deepEqual([...f.claims.values()].map(item => item.kind), ["due_today", "before_due", "before_due", "overdue"]);
  assert.ok([...f.claims.values()].every(item => item.scheduled_for === day && item.sent_at === "2026-03-29T22:15:00.000Z"));
  assert.equal(f.emails.at(-1).jours_retard, "2");
  assert.deepEqual(f.waits, [1000, 1000, 1000]);
  assert.equal(f.events.length, 4);
  assert.equal((await f.runOnce()).sent, 0);
  assert.equal(f.emails.length, 4);
  assert.doesNotMatch(JSON.stringify([f.logs, f.events, [...f.claims.values()]]), /privé|@|simulée/);
});

test("les quatre paramètres sont obligatoires et les options désactivées sont respectées", async () => {
  for (const key of Object.keys(settings)) {
    const missing = { ...settings };
    delete missing[key];
    const f = fixture([loan("a")], { settings: missing });
    assert.equal((await f.runOnce()).sent, 0);
    assert.equal(f.paths.length, 1);
  }
  const f = fixture([loan("a"), loan("b", "2026-03-27")], {
    settings: { ...settings, remind_on_due_date: "false", notify_overdue: "false" },
  });
  assert.equal((await f.runOnce()).sent, 0);
  const off = fixture([loan("a")], { settings: { ...settings, send_reminder_emails: "false" } });
  assert.equal((await off.runOnce()).sent, 0);
  assert.equal(off.paths.length, 1);
});

test("un retour intervenu pendant le traitement empêche l’envoi", async () => {
  const f = fixture([loan("a"), loan("b")], { returned: "b" });
  assert.equal((await f.runOnce()).sent, 1);
  assert.equal(f.emails[0].to_email, "a@example.invalid");
});

test("la décision est réévaluée après réservation sans transmettre une information périmée", async () => {
  for (const change of [
    row => { row.rendu = true; },
    row => { row.statut = "retourné"; },
    row => { row.livre_id = "autre"; },
    row => { row.etudiant_id = "autre"; },
    row => { row.bibli_etudiants.email = "autre@example.invalid"; },
    row => { row.bibli_etudiants.numero_etudiant = "9000"; },
    row => { row.date_retour_prevue = "2026-04-04"; },
    (_, opts) => { opts.now = "2026-03-30T22:00:00Z"; },
    (_, opts) => { opts.settings = { ...settings, send_reminder_emails: "false" }; },
    (_, opts) => { opts.settings = { ...settings, remind_on_due_date: "false" }; },
    (_, opts) => { opts.settings = {}; },
  ]) {
    const f = fixture([loan("a")], { onClaim: ([row], opts) => change(row, opts) });
    assert.equal((await f.runOnce()).sent, 0);
    assert.equal(f.emails.length, 0);
    assert.equal(f.claims.size, 0);
  }
});

test("les titres longs gardent un sujet monoligne et le corps intégral", async () => {
  const row = loan("a");
  row.bibli_livres.titre = "Réseaux\r\n" + "📚".repeat(90);
  const f = fixture([row]);
  assert.equal((await f.runOnce()).sent, 1);
  const item = f.emails[0];
  assert(item.subject.length <= 160 && item.subject.endsWith("…"));
  assert.equal(item.subject, Buffer.from(item.subject).toString());
  assert.doesNotMatch(item.subject, /[\r\n]/);
  assert(item.message.includes(row.bibli_livres.titre));
});

test("deux instances réservent un seul envoi", async () => {
  const f = fixture([loan("a")]);
  await Promise.all([f.runOnce(), f.runOnce()]);
  assert.equal(f.emails.length, 1);
  assert.equal(f.claims.size, 1);
});

test("une panne d’écriture après succès n’entraîne aucun renvoi", async () => {
  for (const fault of ["patchFailure", "activityFailure"]) {
    const f = fixture([loan("a"), loan("b")], { [fault]: true });
    assert.deepEqual(await f.runOnce(), { sent: 2, failed: 0, unconfirmed: 0, logErrors: 2 });
    assert.equal((await f.runOnce()).sent, 0);
    assert.equal(f.emails.length, 2);
    assert.doesNotMatch(f.logs.join(), /privé|@|simulée/);
  }
});

test("un envoi réseau incertain reste isolé et ne divulgue aucune adresse", async () => {
  const f = fixture([loan("a"), loan("b")], {
    emailResponse: () => { throw new Error("Nom privé a@example.invalid"); },
  });
  assert.deepEqual(await f.runOnce(), { sent: 1, failed: 0, unconfirmed: 1, logErrors: 0 });
  assert.equal((await f.runOnce()).sent, 0);
  assert.equal(f.emails.length, 2);
  assert.doesNotMatch(f.logs.join(), /privé|@|simulée/);
});

test("un refus explicite 429 laisse le prochain cycle réessayer uniquement le refus", async () => {
  const f = fixture([loan("a"), loan("b")], {
    emailResponse: () => new Response("Nom privé a@example.invalid", { status: 429 }),
  });
  assert.equal((await f.runOnce()).failed, 1);
  assert.equal((await f.runOnce()).sent, 1);
  assert.equal(f.emails.length, 3);
  assert.equal(f.emails.at(-1).to_email, "a@example.invalid");
  assert.doesNotMatch(f.logs.join(), /privé|@|simulée/);
});
