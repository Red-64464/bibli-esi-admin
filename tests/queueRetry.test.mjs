import test from "node:test";
import assert from "node:assert/strict";
import { canReplayDraft, readyToReplay, retryAfterFailure } from "../src/lib/queueRetry.js";

test("un refus ou un conflit conserve la sauvegarde en pause, même après rechargement", () => {
  for (const error of [
    { status: 401 }, { status: 403 }, { status: 409 }, { status: 422 },
    { code: "23505" }, { code: "PT409" }, { code: "42501" }, { statusCode: "403" },
    new DOMException("Déchiffrement impossible", "OperationError"),
    new Error("Un autre exemplaire existe déjà."),
  ]) {
    const state = retryAfterFailure({ attempts: 0 }, error, 0);
    assert.deepEqual(state, { attempts: 1, retryAt: null });
    const saved = structuredClone(state);
    assert.equal(readyToReplay(saved, false, 30_000), false);
    assert.equal(readyToReplay(saved, false, 86_400_000), false);
    assert.equal(readyToReplay(saved, true, 30_000), true);
  }
});

test("trois reprises automatiques au plus, espacées même si le réseau revient", () => {
  for (const error of [
    { status: 429 }, { status: 503 }, { status: 408 }, { status: 0, message: "Failed to fetch" },
    new TypeError("NetworkError when attempting to fetch resource."),
  ]) {
    let row = { attempts: 0 }, now = 100;
    assert(readyToReplay(row, false, now));
    for (const delay of [30_000, 120_000, 600_000]) {
      row = retryAfterFailure(row, error, now);
      assert.equal(row.retryAt, now + delay);
      assert.equal(readyToReplay(row, false, row.retryAt - 1), false);
      assert.equal(readyToReplay(row, true, now), true);
      now += delay;
      assert.equal(readyToReplay(row, false, now), true);
    }
    row = retryAfterFailure(row, error, now);
    assert.deepEqual(row, { attempts: 4, retryAt: null });
    assert.equal(readyToReplay(row, false, now + 86_400_000), false);
    assert.equal(readyToReplay(row, true, now), true);
    assert.deepEqual(retryAfterFailure(row, error, now + 1), row);
  }
});

test("aucune donnée de requête dans les métadonnées et aucun ancien échec sans délai rejoué en boucle", () => {
  const error = { code: "23505", message: "Failed to fetch https://example.test/123456", details: "nom fictif" };
  assert.deepEqual(retryAfterFailure({ attempts: 1 }, error, 0), { attempts: 2, retryAt: null });
  for (const row of [{ attempts: 1 }, { attempts: 255 }, { attempts: -1 }, { attempts: 8, retryAt: 1 }]) {
    assert.equal(readyToReplay(row, false, 1000), false);
    assert.equal(readyToReplay(row, true, 1000), true);
  }
});

test("les droits relus du propriétaire encadrent chaque type de brouillon", () => {
  const id = "compte-A";
  const superAdmin = { id, role: "super_admin" };
  const roles = {
    "book:create": ["livres_voir", "livres_ajouter"],
    "book:resolve": ["livres_voir", "livres_ajouter", "livres_modifier"],
    "pending-book:create": ["livres_voir", "livres_ajouter"],
    "student:create": ["etudiants_voir", "etudiants_ajouter"],
    "loan:create": ["livres_voir", "etudiants_voir", "prets_voir", "prets_creer"],
  };
  for (const [type, keys] of Object.entries(roles)) {
    const permissions = Object.fromEntries(keys.map(key => [key, true]));
    const profile = { id, role: "librarian", permissions };
    assert(canReplayDraft(type, profile, id));
    assert(canReplayDraft(type, superAdmin, id));
    assert.equal(canReplayDraft(type, superAdmin, "compte-B"), false);
    assert.equal(canReplayDraft(type, undefined, id), false);
    assert.equal(canReplayDraft(type, { ...profile, role: "inconnu" }, id), false);
    for (const key of keys) {
      const revoked = { ...profile, permissions: { ...permissions, [key]: false } };
      assert.equal(canReplayDraft(type, revoked, id), false);
    }
  }
  assert.equal(canReplayDraft("inconnu", superAdmin, id), false);
  assert.equal(canReplayDraft("constructor", superAdmin, id), false);
});
