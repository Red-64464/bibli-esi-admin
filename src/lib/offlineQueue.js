import Dexie from "dexie";
import { resolvePendingBook } from "./pendingRemoval";
import { assertIdentity, draftIdentity, draftKey, pinnedClient, sameDraftSession } from "./draftSession";
import { protectDraft, revealDraft } from "./draftCipher";

import { replayTarget, matchesReplay, cleanPayload, prepareLegacyDraft, transientWriteFailure } from "./offlineReplay.js";

const db = new Dexie("bibliesi-admin-offline");

db.version(1).stores({
  actions: "++id, type, status, createdAt, updatedAt, attempts",
});

db.version(2).stores({ secure: "[ownerId+id], ownerId" });

export const OFFLINE_QUEUE_EVENT = "bibliesi-offline-queue-change";

function emitQueueChange() {
  window.dispatchEvent(new CustomEvent(OFFLINE_QUEUE_EVENT));
}

// L'ancien magasin n'est consulté que pour migrer les actions appartenant
// explicitement à la session. Une action orpheline n'est jamais réattribuée.
export async function prepareOfflineQueue(identity) {
  const key = await draftKey(identity);
  const old = await db.actions.where("status").equals("pending")
    .filter(row => row.ownerId === identity.ownerId).toArray();
  for (const action of old) {
    assertIdentity(identity);
    const row = await protectDraft(key, prepareLegacyDraft(action, identity.ownerId));
    await db.transaction("rw", db.actions, db.secure, async () => {
      const current = await db.actions.get(action.id);
      assertIdentity(identity);
      if (current?.ownerId !== identity.ownerId || current.updatedAt !== action.updatedAt) return;
      await db.secure.add(row);
      assertIdentity(identity);
      await db.actions.delete(action.id);
    });
  }
  if (old.length) emitQueueChange();
}

export async function enqueueOfflineAction(action) {
  const key = await draftKey(action);
  const row = await protectDraft(key, { ...action, payload: cleanPayload(action) });
  assertIdentity(action);
  await db.secure.add(row);
  if (sameDraftSession(action)) emitQueueChange();
  return row.id;
}

export async function getPendingOfflineCount() {
  const identity = draftIdentity();
  if (!identity) return 0;
  const count = await db.secure.where("ownerId").equals(identity.ownerId).count();
  return sameDraftSession(identity) ? count : 0;
}

async function uploadBlob(client, bucketName, path, blob, { allowExisting = false } = {}) {
  const { error } = await client.storage.from(bucketName).upload(path, blob, {
    contentType: blob?.type || "image/jpeg",
    cacheControl: bucketName === "bibli-covers" ? "86400" : "0",
    upsert: false,
  });
  // Un envoi précédent peut avoir réussi juste avant une coupure. Le chemin
  // utilise un UUID propre à l'action : conserver alors le fichier existant.
  if (error && !(allowExisting && String(error.statusCode || error.status) === "409")) throw error;
}

function publicUrl(client, bucketName, path) {
  const { data } = client.storage.from(bucketName).getPublicUrl(path);
  return data.publicUrl;
}

async function replayAction(action, client) {
  const target = replayTarget(action.type);
  if (target) {
    const { data, error } = await client.from(target.table)
      .select(["id", ...target.fields].join(",")).eq("id", action.payload.id).maybeSingle();
    if (error) throw error;
    if (data) {
      if (!matchesReplay(action, data)) throw new Error("Cette fiche a changé depuis la sauvegarde locale.");
      // Après perte de l'accusé, ne jamais effacer les photos sans le reçu de la transaction.
      if (action.type === "book:resolve") return "Livre déjà enregistré. Vérifiez les photos privées du dossier identifié.";
      return;
    }
  }
  if (action.type === "book:create" || action.type === "book:resolve") {
    let couvertureUrl = action.payload.couverture_url || null;
    if (action.files?.cover?.blob && action.files?.cover?.path) {
      await uploadBlob(client, "bibli-covers", action.files.cover.path, action.files.cover.blob, { allowExisting: true });
      couvertureUrl = publicUrl(client, "bibli-covers", action.files.cover.path);
    }
    if (action.type === "book:resolve") {
      const { pending, ...book } = action.payload;
      return resolvePendingBook(client, pending, { ...book, couverture_url: couvertureUrl });
    }
    const { error } = await client.from("bibli_livres").insert([{
      ...action.payload,
      couverture_url: couvertureUrl,
    }]);
    if (error) throw error;
    return;
  }

  if (action.type === "pending-book:create") {
    const { data: existing, error: checkError } = await client.from("bibli_pending_books")
      .select("id, created_by, cover_path, evidence_path").eq("id", action.payload.id).maybeSingle();
    if (checkError) throw checkError;
    if (existing) {
      if (existing.created_by !== action.ownerId || existing.cover_path !== action.files.cover.path || existing.evidence_path !== action.files.evidence.path) {
        throw new Error("La fiche existante ne correspond pas à l'envoi en attente.");
      }
      return;
    }
    await uploadBlob(client, "bibli-pending-books", action.files.cover.path, action.files.cover.blob, { allowExisting: true });
    await uploadBlob(client, "bibli-pending-books", action.files.evidence.path, action.files.evidence.blob, { allowExisting: true });
    const { error } = await client.from("bibli_pending_books").insert({
      ...action.payload,
      created_by: action.ownerId,
    });
    if (error) throw error;
    return;
  }

  if (action.type === "student:create") {
    if (action.files?.card?.blob && action.files?.card?.path) {
      await uploadBlob(client, "bibli-student-cards", action.files.card.path, action.files.card.blob, { allowExisting: true });
    }
    const { error } = await client.from("bibli_etudiants").insert([action.payload]);
    if (error) throw error;
    return;
  }

  if (action.type === "loan:create") {
    const { error } = await client.from("bibli_prets").insert(action.payload);
    if (error) throw error;
    return;
  }

  throw new Error(`Type d'action inconnu : ${action.type}`);
}

async function flushQueue(identity) {
  const empty = { synced: 0, failed: 0 };
  if (!navigator.onLine || !sameDraftSession(identity)) return empty;
  await prepareOfflineQueue(identity);
  const { ownerId } = identity;
  const ids = await db.secure.where("ownerId").equals(ownerId).primaryKeys();
  if (!ids.length) return empty;
  const key = await draftKey(identity);
  const client = await pinnedClient(identity);
  let synced = 0, failed = 0, warning = "";
  for (const id of ids) {
    if (!sameDraftSession(identity) || !navigator.onLine) break;
    const row = await db.secure.get(id);
    if (!row || row.ownerId !== ownerId) continue;
    try {
      const action = await revealDraft(key, row);
      assertIdentity(identity);
      const notice = await replayAction(action, client);
      if (notice) warning = notice;
      // En cas de changement de session après l'envoi, la reprise vérifie
      // l'UUID côté serveur avant de supprimer la copie locale.
      assertIdentity(identity);
      await db.secure.delete(id);
      synced++;
    } catch {
      if (!sameDraftSession(identity)) break;
      failed++;
      await db.secure.update(id, { attempts: Math.min(255, row.attempts + 1) });
    }
  }
  if (!sameDraftSession(identity)) return empty;
  emitQueueChange();
  return { synced, failed, warning };
}

const syncing = new Map();
export function processOfflineQueue() {
  const identity = draftIdentity();
  if (!identity) return Promise.resolve({ synced: 0, failed: 0 });
  const { generation } = identity;
  if (!syncing.has(generation)) {
    const run = () => flushQueue(identity);
    const task = navigator.locks ? navigator.locks.request("bibliesi-offline-sync", run) : run();
    syncing.set(generation, task.finally(() => syncing.delete(generation)));
  }
  return syncing.get(generation);
}

export function shouldQueueWriteError(error) {
  return transientWriteFailure(error, navigator.onLine);
}
