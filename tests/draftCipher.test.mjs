import test from "node:test";
import assert from "node:assert/strict";
import { prepareLegacyDraft } from "../src/lib/offlineReplay.js";
import { importDraftKey, protectDraft, revealDraft } from "../src/lib/draftCipher.js";

const key = () => importDraftKey(btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))));
const sample = () => ({
  type: "student",
  ownerId: "test-owner",
  payload: { id: "local-entry", nom: "Fictif", matricule: "000099" },
  label: "Fiche de test",
  files: {
    recto: { path: "test/recto", blob: new Blob(["Image fictive"], { type: "image/png" }) },
    verso: { path: "test/verso", blob: new Blob(["Verso fictif"], { type: "image/png" }) },
  },
});

test("une fiche et ses deux images restent privées jusqu’à la reprise par le propriétaire", async () => {
  const local = await key();
  assert.equal(local.extractable, false);
  const action = sample();
  const first = await protectDraft(local, action);
  const repeat = await protectDraft(local, action);
  assert.doesNotMatch(JSON.stringify(first), /Fictif|matricule|000099|test\/recto|Fiche de test/);
  assert.notDeepEqual(first.message.iv, repeat.message.iv);
  assert.notDeepEqual(first.files.recto.iv, first.files.verso.iv);
  const restored = await revealDraft(local, structuredClone(first));
  assert.deepEqual(restored.payload, action.payload);
  assert.equal(restored.ownerId, action.ownerId);
  assert.equal(await restored.files.recto.blob.text(), "Image fictive");
  assert.equal(restored.files.verso.blob.type, "image/png");
  assert.equal(await restored.files.verso.blob.text(), "Verso fictif");
});

test("une fiche réattribuée, altérée, incomplète ou lue avec la clé d’un autre compte est refusée", async () => {
  const local = await key();
  const row = await protectDraft(local, sample());
  await assert.rejects(revealDraft(await key(), row));
  await assert.rejects(revealDraft(local, { ...row, ownerId: "test-other" }));
  await assert.rejects(revealDraft(local, { ...row, id: "other-entry" }));
  await assert.rejects(revealDraft(local, { ...row, files: {} }));
  await assert.rejects(revealDraft(local, { ...row, files: { ...row.files, recto: row.files.verso } }));
  const damaged = structuredClone(row);
  new Uint8Array(damaged.message.content)[0] ^= 1;
  await assert.rejects(revealDraft(local, damaged));
});

test("les anciennes cartes dont le propriétaire est connu migrent avec la fiche correspondante", () => {
  const blob = new Blob(["Photo fictive"], { type: "image/jpeg" });
  const a = {
    type: "student:create", ownerId: "proprietaire",
    payload: { id: "lecteur", photo_carte_recto_path: "offline/ancienne-recto.jpg" },
    files: { card: { path: "offline/ancienne-recto.jpg", blob } },
  };
  const next = prepareLegacyDraft(a, "proprietaire");
  assert.equal(next.payload.id, a.payload.id);
  assert.equal(next.payload.photo_carte_recto_path, "proprietaire/lecteur-recto.jpg");
  assert.equal(next.files.card.path, next.payload.photo_carte_recto_path);
  assert.equal(next.files.card.blob, blob);
  assert.equal(a.files.card.path, "offline/ancienne-recto.jpg");
  assert.throws(() => prepareLegacyDraft(a, "autre"));
  assert.throws(() => prepareLegacyDraft({ ...a, ownerId: undefined }, "proprietaire"));
});

test("aucune fiche sans clé, propriétaire ou référence", async () => {
  assert.throws(() => importDraftKey(""), /indisponible/);
  await assert.rejects(protectDraft(await key(), { ...sample(), ownerId: null }));
  await assert.rejects(protectDraft(await key(), { ...sample(), payload: {} }));
});
