import assert from "node:assert/strict";
import test from "node:test";
import { removePendingBook, resolvePendingBook } from "../src/lib/pendingRemoval.js";

const id = "ad9c68a5-43e4-4bd0-8d85-deb831477368";
const book = { id, status: "pending", updated_at: "2026-12-27T15:22:05Z",
  cover_path: id + "/cover.jpg", evidence_path: id + "/evidence.webp" };
const removed = { data: [book] };
const photos = { data: [{ name: book.cover_path }, { name: book.evidence_path }] };

function mockClient(result, cleanup) {
  const calls = [];
  const client = {
    rpc(name, data) {
      calls.push([name, data]);
      return result;
    },
    from(table) {
      assert.equal(table, "bibli_pending_books");
      return {
        delete() { calls.push("delete"); return this; },
        eq(key, value) { calls.push([key, value]); return this; },
        select(fields) { calls.push(fields); return result; },
      };
    },
    storage: { from(bucket) {
      assert.equal(bucket, "bibli-pending-books");
      return { async remove(paths) {
        calls.push(["remove", ...paths]);
        if (cleanup instanceof Error) throw cleanup;
        return cleanup;
      } };
    } },
  };
  return { calls, client };
}

test("supprimer la fiche courante avant de retirer ses seules photos", async () => {
  const { calls, client } = mockClient(removed, photos);
  assert.equal(await removePendingBook(client, book), "");
  assert.deepEqual(calls, [
    "delete", ["id", id], ["status", book.status], ["updated_at", book.updated_at],
    ["cover_path", book.cover_path], ["evidence_path", book.evidence_path],
    "id, cover_path, evidence_path", ["remove", book.cover_path, book.evidence_path],
  ]);
});

test("un dossier déjà traité, incomplet ou des photos extérieures ne sont pas supprimés", async () => {
  const { calls, client } = mockClient(removed, photos);
  for (const bad of [{ status: "added" }, { id: "" }, { updated_at: null }, { cover_path: null },
    { evidence_path: "ailleurs/evidence.jpg" }, { cover_path: id + "/../cover.png" },
    { cover_path: book.evidence_path }, { evidence_path: id + "/evidence.svg" }]) {
    await assert.rejects(removePendingBook(client, { ...book, ...bad }));
  }
  assert.deepEqual(calls, []);
});

test("refus ou conflit sur la ligne : les photos restent intactes", async () => {
  for (const result of [{ error: new Error("Interdit") }, { data: [] }, { data: [book, book] },
    { data: [{ ...book, cover_path: "autre/cover.jpg" }] }]) {
    const { client, calls } = mockClient(result, photos);
    await assert.rejects(removePendingBook(client, book));
    assert(!calls.some(call => call[0] === "remove"));
  }
});

test("nettoyage refusé, incomplet ou indéterminé : signaler la suppression et la réserve", async () => {
  for (const result of [{ error: new Error("Interdit") }, { data: [] }, { data: [photos.data[1]] }, new Error("Réseau")]) {
    assert.match(await removePendingBook(mockClient(removed, result).client, book), /photos/i);
  }
});

const prepared = { ...book, status: "researching", notes: "privé", url: "lien temporaire" };
const payload = { id: "c04fbfef-6825-4e1b-b44e-feac3fcb72bc", titre: "Livre test" };
const receipt = { id: payload.id, pending_id: id, cover_path: book.cover_path,
  evidence_path: book.evidence_path, removed: true };

test("classement indivisible, révision exacte et retrait des seules photos confirmées", async () => {
  const { calls, client } = mockClient({ data: receipt }, photos);
  assert.equal(await resolvePendingBook(client, prepared, payload), "");
  assert.deepEqual(calls, [
    ["bibli_resolve_pending", { pending_id: id, pending_revision: book.updated_at,
      cover_name: book.cover_path, evidence_name: book.evidence_path, book_data: payload }],
    ["remove", book.cover_path, book.evidence_path],
  ]);
});

test("aucune résolution sans préparation ou si l’identifiant du nouveau livre est invalide", async () => {
  const { calls, client } = mockClient({ data: receipt }, photos);
  await assert.rejects(resolvePendingBook(client, book, payload));
  await assert.rejects(resolvePendingBook(client, prepared, { id }));
  await assert.rejects(resolvePendingBook(client, prepared, {}));
  assert.deepEqual(calls, []);
});

test("reçu incomplet, incohérent ou erreur de révision, aucune suppression de photos", async () => {
  const invalid = [{ id }, { pending_id: payload.id }, { cover_path: book.evidence_path },
    { evidence_path: "" }, { removed: 1 }].map(patch => ({ data: { ...receipt, ...patch } }));
  for (const result of [{ error: new Error("Conflit") }, { data: null }, ...invalid]) {
    const { client, calls } = mockClient(result, photos);
    await assert.rejects(resolvePendingBook(client, prepared, payload));
    assert.deepEqual(calls.map(call => call[0]), ["bibli_resolve_pending"]);
  }
});

test("le droit de classer ne donne pas le droit de supprimer les photos", async () => {
  const { client, calls } = mockClient({ data: { ...receipt, removed: false } }, photos);
  assert.equal(await resolvePendingBook(client, prepared, payload), "");
  assert.deepEqual(calls.map(call => call[0]), ["bibli_resolve_pending"]);
  const partial = mockClient({ data: receipt }, { data: [photos.data[0]] });
  assert.match(await resolvePendingBook(partial.client, prepared, payload), /photos/);
  assert.equal(partial.calls.length, 2);
});
