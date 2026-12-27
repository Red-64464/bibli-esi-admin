import assert from "node:assert/strict";
import test from "node:test";
import { actor, edge, origin, student } from "./helpers/edge.mjs";

const message = { to: student, subject: "Votre prêt", text: "Exemplaire fictif" };
const mail = options => edge("send-email", {
  role: "librarian", permissions: { livres_voir: true, etudiants_voir: true, notifications: true },
  ...options,
});

test("e-mail • refuser le destinataire inconnu, les messages invalides et les objets multilignes", async () => {
  for (const change of [
    { to: "absent@example.test" }, { to: "incomplet" }, { subject: "a\r\nb" },
    { subject: "x".repeat(161) }, { text: "x".repeat(5001) },
  ]) {
    const mock = mail();
    const res = await mock.send({ ...message, ...change });
    assert.equal(res.status, 400);
    assert.deepEqual([...mock.calls, ...mock.writes], []);
  }
});

test("e-mail • Resend limité au destinataire inscrit et trace sans données du lecteur", async () => {
  const mock = mail({ provider: () => Response.json({ id: "interne" }) });
  const result = await mock.send({ ...message, to: student.toUpperCase(), from: "tiers@example.test" });
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, { ok: true });
  assert.deepEqual(mock.quotas, [{ actor, operation: "mail" }]);
  assert.equal(mock.calls.length, 1);
  const [{ url, init }] = mock.calls;
  assert.equal(url.href, "https://api.resend.com/emails");
  assert.equal(init.method, "POST");
  assert.equal(init.redirect, "error");
  assert(init.signal instanceof AbortSignal);
  const body = JSON.parse(init.body);
  assert.deepEqual(body.to, [student]);
  assert(body.from.includes("sender@example.test"));
  assert.equal(body.text, message.text);
  assert.equal(mock.writes.length, 1);
  assert.equal(mock.writes[0].operation, "bibli_activity_logs.insert");
  assert.equal(mock.writes[0].payload.actor_id, actor);
  assert.doesNotMatch(JSON.stringify([mock.writes, mock.logs]), /example\.test|Exemplaire fictif|Votre prêt/);
});

test("e-mail • EmailJS utilise le modèle de rappel prévu et borne les jours de retard", async () => {
  const mock = mail({
    env: {
      RESEND_API_KEY: undefined, EMAILJS_PUBLIC_KEY: "public-test",
      EMAILJS_TEMPLATE_ID: "confirmation", EMAILJS_TEMPLATE_REMINDER_ID: "rappel",
      EMAILJS_SERVICE_ID: "service-test",
    },
    provider: () => new Response("OK"),
  });
  const result = await mock.send({
    ...message, to: "member@example.test", templateType: "reminder", joursRetard: 1_000_000,
  });
  assert.equal(result.status, 200);
  assert.equal(mock.calls.length, 1);
  const [{ url, init }] = mock.calls;
  assert.equal(url.hostname, "api.emailjs.com");
  assert.equal(init.headers.Origin, origin);
  assert.equal(init.redirect, "error");
  const body = JSON.parse(init.body);
  assert.equal(body.template_id, "rappel");
  assert.equal(body.template_params.to_email, "member@example.test");
  assert.equal(body.template_params.jours_retard, "9999");
});

test("e-mail • fournisseur indisponible, aucune fausse confirmation ni fuite de sa réponse", async () => {
  for (const provider of [
    () => new Response("fixture-confidential", { status: 503 }),
    () => { throw new Error("fixture-confidential"); },
  ]) {
    const mock = mail({ provider });
    const result = await mock.send(message);
    assert.equal(result.status, 502);
    assert.equal(mock.calls.length, 1);
    assert.deepEqual(mock.writes, []);
    assert.equal(result.body.uncertain, true);
  }
});

test("e-mail • tous les droits de lecture sont requis avec un rôle valide à l’envoi", async () => {
  const full = { livres_voir: true, etudiants_voir: true, notifications: true };
  for (const options of [
    { role: "student", permissions: full }, { inactive: true },
    ...Object.keys(full).flatMap(key => [undefined, false, "true"].map(v => ({ permissions: { ...full, [key]: v } }))),
  ]) {
    const mock = mail(options);
    assert.equal((await mock.send(message)).status, 403);
    assert.deepEqual([...mock.quotas, ...mock.calls, ...mock.writes], []);
    assert(!mock.reads.some(r => r.service));
  }
  const expired = mail({ revokeAfterQuota: true });
  assert.equal((await expired.send(message)).status, 403);
  assert.deepEqual([...expired.calls, ...expired.writes], []);
});

test("e-mail • un seul destinataire, aucun en-tête injecté, pas de requête ambiguë", async () => {
  for (const patch of [
    { to: "une,deux@example.test" }, { to: ";dest@example.test" }, { to: student + "\r\n" },
    { subject: "Sujet\u001b" }, { subject: "Sujet\r" }, { toName: "Nom\nCopie" },
    { text: "Bonjour\u0000" }, { templateType: "indéfini" },
  ]) {
    const mock = mail();
    const res = await mock.send({ ...message, ...patch });
    assert.equal(res.status, 400);
    assert(!mock.reads.some(r => r.service), "rejet avant recherche");
    assert.deepEqual([...mock.calls, ...mock.writes], []);
  }
});

test("e-mail • le fournisseur a accepté, même si la journalisation échoue ensuite", async () => {
  for (const condition of ["fail", "throwOn"]) {
    const mock = mail({ [condition]: "bibli_activity_logs.insert", provider: () => new Response("OK") });
    const res = await mock.send(message);
    assert.equal(res.status, 200);
    assert.equal(res.body.ok, true);
    assert.equal(mock.calls.length, 1);
    assert.equal(mock.writes.length, 1);
    assert(mock.logs.length && !JSON.stringify(mock.logs).includes(student));
  }
  const stopped = mail({ provider: () => new Response("fixture-confidential", { status: 422 }) });
  const result = await stopped.send(message);
  assert.equal(result.status, 502);
  assert.equal(result.body.uncertain, false);
  assert.equal(stopped.calls.length, 1);
  assert.equal(stopped.writes.length, 0);
});
