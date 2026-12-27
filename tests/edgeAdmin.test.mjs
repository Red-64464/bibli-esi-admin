import assert from "node:assert/strict";
import test from "node:test";
import { actor, edge, member, other } from "./helpers/edge.mjs";

const account = {
  email: "RECRUE@example.test", username: "Recrue", role: "librarian",
  password: "passe fictif de vérification", permissions: { livres_voir: true },
};
const admin = options => edge("bibli-admin", options);

test("un compte Auth absent du registre Bibl’ESI reste hors de portée des mutations", async () => {
  for (const action of ["set-role", "set-permissions", "set-password", "update-profile", "delete"]) {
    const mock = admin();
    const res = await mock.send({ action, id: other, ...account });
    assert.equal(res.status, 403);
    assert.deepEqual(mock.writes, []);
    assert(!mock.reads.some(read => read.service));
  }
});

test("l’administrateur ne peut ni changer son rôle ni supprimer son compte", async () => {
  for (const action of ["delete", "set-role", "set-permissions"]) {
    const mock = admin();
    const res = await mock.send({ action, id: actor, ...account });
    assert.equal(res.status, 400);
    assert.deepEqual(mock.writes, []);
  }
});

test("un bibliothécaire ne peut pas se promouvoir, même s’il dispose des autres droits", async () => {
  const mock = admin({ role: "librarian", permissions: { livres_voir: true, notifications: true } });
  const result = await mock.send({ action: "set-role", id: actor, role: "super_admin" });
  assert.equal(result.status, 403);
  assert.deepEqual([...mock.quotas, ...mock.writes], []);
});

test("refuser les rôles, permissions, mots de passe et identifiants invalides", async () => {
  for (const args of [
    { action: "set-role", role: "inconnu" },
    { action: "set-permissions", permissions: { admins: true } },
    { action: "set-permissions", permissions: { livres_voir: "true" } },
    { action: "set-password", password: "court" },
    { action: "delete", id: "pas-un-uuid" },
    { action: "create", permissions: { inconnue: false } },
    { action: "create", password: " ".repeat(20) },
  ]) {
    const mock = admin();
    assert.equal((await mock.send({ ...account, id: member, ...args })).status, 400);
    assert.deepEqual(mock.writes, []);
  }
});

test("création, nouveau profil lié à l’UUID Auth et aucun mot de passe dans le profil", async () => {
  const mock = admin();
  const result = await mock.send({ action: "create", id: other, ...account });
  assert.equal(result.status, 201);
  assert.deepEqual(result.body, { ok: true });
  assert.deepEqual(mock.quotas, [{ actor, operation: "create" }]);
  assert.deepEqual(mock.writes.map(w => w.operation), ["auth.create", "bibli_profiles.insert"]);
  const [created, profile] = mock.writes;
  assert.equal(created.payload.app_metadata.bibli_esi, true);
  assert.equal(profile.payload.id, "44444444-4444-4444-8444-444444444444");
  assert.equal(profile.payload.email, "recrue@example.test");
  assert.deepEqual(profile.payload.permissions, account.permissions);
  assert(!("password" in profile.payload));
});

test("un refus spécifique au quota de création bloque aussi le compte Auth", async () => {
  const mock = admin({ deny: "create" });
  assert.equal((await mock.send({ action: "create", ...account })).status, 429);
  assert.deepEqual(mock.writes, []);
});

test("nettoyer seulement le compte nouvellement créé si le profil est refusé", async () => {
  const mock = admin({ fail: "bibli_profiles.insert" });
  assert.equal((await mock.send({ action: "create", id: other, ...account })).status, 400);
  assert.deepEqual(mock.writes.map(w => w.operation), ["auth.create", "bibli_profiles.insert", "auth.delete"]);
  assert.equal(mock.writes[2].id, mock.writes[1].payload.id);
  assert.notEqual(mock.writes[2].id, other);
});

test("signaler explicitement une compensation de création elle-même refusée", async () => {
  const mock = admin({ fail: ["bibli_profiles.insert", "auth.delete"] });
  const result = await mock.send({ action: "create", ...account });
  assert.equal(result.status, 503);
  assert.equal(mock.writes.at(-1).operation, "auth.delete");
  assert.equal(mock.writes.at(-1).id, mock.writes[1].payload.id);
  assert(mock.logs.length > 0);
  assert.doesNotMatch(JSON.stringify(mock.logs), /recrue|example\.test|44444444-|passe fictif/i);
});

test("les mutations autorisées restent limitées au bibliothécaire choisi et aux champs prévus", async () => {
  for (const [action, operation, payload] of [
    ["set-role", "bibli_profiles.update", { role: "super_admin" }],
    ["set-permissions", "bibli_profiles.update", { permissions: account.permissions }],
    ["set-password", "auth.update", { password: account.password }],
    ["delete", "auth.delete", {}],
  ]) {
    const mock = admin();
    assert.equal((await mock.send({ ...account, ...payload, action, id: member })).status, 200);
    assert.deepEqual(mock.writes, [{ operation, payload, id: member }]);
  }
});

test("si l’écriture du profil échoue, remettre l’adresse initiale dans Auth", async () => {
  const mock = admin({ fail: "bibli_profiles.update" });
  const result = await mock.send({ action: "update-profile", id: member, ...account });
  assert.equal(result.status, 400);
  assert.deepEqual(mock.writes.map(w => [w.operation, w.id, w.payload.email]), [
    ["auth.update", member, "recrue@example.test"],
    ["bibli_profiles.update", member, "recrue@example.test"],
    ["auth.update", member, "member@example.test"],
  ]);
});

test("une collision de nom doit être refusée avant le changement d’adresse Auth", async () => {
  const mock = admin();
  const result = await mock.send({ action: "update-profile", id: actor, ...account, username: "Bibliothécaire" });
  assert.equal(result.status, 409);
  assert.deepEqual(mock.writes, []);
});
