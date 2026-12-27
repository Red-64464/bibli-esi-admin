import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { Script } from "node:vm";
import * as replay from "../src/lib/offlineReplay.js";
import * as retry from "../src/lib/queueRetry.js";
import * as cipher from "../src/lib/draftCipher.js";

// Exercer la boucle réelle, sans navigateur, jeton ni appel réseau.
const script = new Script(readFileSync(new URL("../src/lib/offlineQueue.js", import.meta.url), "utf8")
  .replace(/^import .* from .*;$/gm, "").replace(/^export /gm, "") + "\nprocessOfflineQueue",
{ filename: "offlineQueue.js" });

async function fixture() {
  const identity = { ownerId: "A", generation: "session-1" };
  const key = await cipher.importDraftKey(btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))));
  const rows = new Map(), writes = [], profiles = [], committed = new Map();
  const state = {
    current: identity, profile: { id: "A", role: "super_admin" }, online: true,
    insert: data => { committed.set(data.id, data); return { status: 201 }; },
    lock: run => run(),
  };
  const secure = {
    where: () => ({ equals: owner => ({
      primaryKeys: () => [...rows.values()].filter(r => r.ownerId === owner).map(r => [owner, r.id]),
    }) }),
    get: ([owner, id]) => structuredClone(rows.get(owner + id)),
    delete: ([owner, id]) => rows.delete(owner + id),
    update: ([owner, id], patch) => {
      assert.deepEqual(Object.keys(patch).sort(), ["attempts", "retryAt"]);
      Object.assign(rows.get(owner + id), patch);
    },
  };
  const client = {
    from(table) {
      return {
        select: () => ({ eq: (_, id) => ({ maybeSingle: () => {
          if (table === "bibli_profiles") {
            profiles.push(id);
            return { data: state.profile };
          }
          assert.equal(table, "bibli_etudiants");
          return { data: committed.get(id) };
        } }) }),
        insert: ([entry]) => { writes.push(entry.id); return state.insert(entry); },
      };
    },
  };
  const sameDraftSession = i => i.ownerId === state.current?.ownerId && i.generation === state.current?.generation;
  const process = script.runInNewContext({
    ...cipher, ...retry, ...replay,
    Dexie: class { secure = secure; version() { return { stores() {} }; } },
    window: { dispatchEvent() {} }, CustomEvent: class {},
    navigator: { get onLine() { return state.online; }, locks: { request: (_, run) => state.lock(run) } },
    draftIdentity: () => state.current, draftKey: () => key,
    sameDraftSession, assertIdentity: i => assert(sameDraftSession(i)),
    pinnedClient: i => { assert(sameDraftSession(i)); return client; },
  });
  async function add(id, ownerId = "A") {
    const row = await cipher.protectDraft(key, {
      type: "student:create", ownerId, payload: { id, numero_etudiant: "test-" + id },
    });
    rows.set(ownerId + id, row);
    return row;
  }
  return { add, process, state, rows, profiles, writes, committed, identity };
}

test("un conflit et une enveloppe illisible restent isolés, sans nouvelle requête ni échec répété", async () => {
  const { add, process, state, rows, profiles, writes } = await fixture();
  await add("1");
  const damaged = await add("2");
  new Uint8Array(damaged.message.content)[0] ^= 1;
  await add("3");
  const other = await add("4", "B");
  state.insert = entry => entry.id === "1" ? { status: 409, error: { code: "23505" } } : { status: 201 };
  const first = await process();
  assert.equal(first.synced, 1);
  assert.equal(first.paused, 2);
  assert.equal((await process()).failed, 0);
  assert.equal((await process()).failed, 0);
  assert.deepEqual(profiles, ["A"]);
  assert.deepEqual(writes, ["1", "3"]);
  assert.deepEqual([...rows.keys()], ["A1", "A2", "B4"]);
  assert.equal(other.attempts, 0);
});

test("un clic relit les droits révoqués puis rétablis, deux envois simultanés partagent la reprise", async () => {
  const { add, process, state, rows, profiles, writes } = await fixture();
  const draft = await add("1");
  state.profile = { id: "A", role: "librarian", permissions: { etudiants_voir: true } };
  assert.equal((await process()).paused, 1);
  assert.equal((await process({ manual: true })).paused, 1);
  assert.equal(draft.attempts, 2);
  assert.deepEqual(writes, []);
  state.profile.permissions.etudiants_ajouter = true;
  const one = process({ manual: true });
  assert.equal(one, process({ manual: true }));
  assert.equal((await one).synced, 1);
  assert.deepEqual(profiles, ["A", "A", "A"]);
  assert.deepEqual(writes, ["1"]);
  assert.equal(rows.size, 0);
});

test("après perte de la réponse, une relance volontaire reconnaît la fiche déjà insérée", async () => {
  const { add, process, state, rows, committed, profiles, writes } = await fixture();
  const draft = await add("1");
  state.online = false;
  await process();
  assert.equal(profiles.length, 0);
  state.online = true;
  state.insert = data => { committed.set(data.id, data); return { status: 503, error: {} }; };
  const result = await process();
  assert.equal(result.failed, 1);
  assert.equal(result.paused, 0);
  assert(draft.retryAt > Date.now());
  assert.equal((await process()).failed, 0);
  assert.deepEqual(profiles, ["A"]);
  assert.equal((await process({ manual: true })).synced, 1);
  assert.deepEqual(writes, ["1"]);
  assert.equal(rows.size, 0);
});

test("changement de session pendant le verrou ou après l’envoi, aucune mutation locale", async () => {
  for (const during of ["lock", "send"]) {
    const { add, process, state, rows, profiles, writes } = await fixture();
    const row = await add("1");
    const change = () => { state.current = { ownerId: "A", generation: "session-2" }; };
    if (during === "lock") state.lock = run => { change(); return run(); };
    else state.insert = () => { change(); return { status: 201 }; };
    const result = await process({ manual: true });
    assert.equal(result.synced + result.failed, 0);
    assert.equal(rows.size, 1);
    assert.equal(row.attempts, 0);
    assert.equal(profiles.length, during === "lock" ? 0 : 1);
    assert.equal(writes.length, during === "lock" ? 0 : 1);
  }
});
