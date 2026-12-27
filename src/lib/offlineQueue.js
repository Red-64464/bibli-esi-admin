import Dexie from "dexie";
import { resolvePendingBook } from "./pendingRemoval";
import { assertIdentity, draftIdentity, draftKey, pinnedClient, sameDraftSession } from "./draftSession";
import { protectDraft, revealDraft } from "./draftCipher";
import { canReplayDraft, readyToReplay, retryAfterFailure } from "./queueRetry.js";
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
  // Précharger la clé à la connexion, même sans brouillon, pour que la
  // prochaine saisie reste possible si le réseau vient à manquer.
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
      assertIdentity(identity);
    });
  }
  if (old.length && sameDraftSession(identity)) emitQueueChange();
}

export async function enqueueOfflineAction(action) {
  const key = await draftKey(action);
  const row = await protectDraft(key, { ...action, payload: cleanPayload(action) });
  assertIdentity(action);
  await db.secure.add(row);
  if (sameDraftSession(action)) emitQueueChange();
  return row.id;
}

export async function getPendingOfflineCount(identity = draftIdentity()) {
  if (!sameDraftSession(identity)) return 0;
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

// Le SDK PostgREST renvoie le statut HTTP à côté de l'erreur (429, 503…).
async function checked(query) {
  const { data, error, status } = await query;
  if (error) throw { code: error.code, status: status ?? error.status, message: error.message };
  return data;
}

async function replayContext(identity) {
  const client = await pinnedClient(identity);
  const profile = await checked(client.from("bibli_profiles")
    .select("id,role,permissions").eq("id", identity.ownerId).maybeSingle());
  assertIdentity(identity);
  if (profile?.id !== identity.ownerId) throw new Error("Session non confirmée.");
  return { client, profile, key: await draftKey(identity) };
}

async function replayAction(action, client) {
  const target = replayTarget(action.type);
  if (target) {
    const data = await checked(client.from(target.table)
      .select(["id", ...target.fields].join(",")).eq("id", action.payload.id).maybeSingle());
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
    await checked(client.from("bibli_livres").insert([{
      ...action.payload,
      couverture_url: couvertureUrl,
    }]));
    return;
  }

  if (action.type === "pending-book:create") {
    const existing = await checked(client.from("bibli_pending_books")
      .select("id, created_by, cover_path, evidence_path").eq("id", action.payload.id).maybeSingle());
    if (existing) {
      if (existing.created_by !== action.ownerId || existing.cover_path !== action.files.cover.path || existing.evidence_path !== action.files.evidence.path) {
        throw new Error("La fiche existante ne correspond pas à l'envoi en attente.");
      }
      return;
    }
    await uploadBlob(client, "bibli-pending-books", action.files.cover.path, action.files.cover.blob, { allowExisting: true });
    await uploadBlob(client, "bibli-pending-books", action.files.evidence.path, action.files.evidence.blob, { allowExisting: true });
    await checked(client.from("bibli_pending_books").insert({
      ...action.payload,
      created_by: action.ownerId,
    }));
    return;
  }

  if (action.type === "student:create") {
    if (action.files?.card?.blob && action.files?.card?.path) {
      await uploadBlob(client, "bibli-student-cards", action.files.card.path, action.files.card.blob, { allowExisting: true });
    }
    await checked(client.from("bibli_etudiants").insert([action.payload]));
    return;
  }

  if (action.type === "loan:create") {
    await checked(client.from("bibli_prets").insert(action.payload));
    return;
  }

  throw new Error(`Type d'action inconnu : ${action.type}`);
}

async function flushQueue(identity, manual) {
  const empty = { synced: 0, failed: 0 };
  if (!navigator.onLine || !sameDraftSession(identity)) return empty;
  const { ownerId } = identity;
  const ids = await db.secure.where("ownerId").equals(ownerId).primaryKeys();
  let context;
  let synced = 0, failed = 0, paused = 0, warning = "";
  for (const id of ids) {
    if (!sameDraftSession(identity) || !navigator.onLine) break;
    const row = await db.secure.get(id);
    if (!sameDraftSession(identity) || !navigator.onLine) break;
    if (!row || row.ownerId !== ownerId || !readyToReplay(row, manual)) continue;
    try {
      // Une seule vérification du profil par lot, aucune requête pour
      // les lignes en pause. Le client est lié à la session de ce lot.
      context ??= replayContext(identity);
      const { client, profile, key } = await context;
      assertIdentity(identity);
      const action = await revealDraft(key, row);
      assertIdentity(identity);
      if (!canReplayDraft(action.type, profile, ownerId)) throw new Error("Permission requise.");
      const notice = await replayAction(action, client);
      if (notice) warning = notice;
      // En cas de changement de session après l'envoi, la reprise vérifie
      // l'UUID côté serveur avant de supprimer la copie locale.
      assertIdentity(identity);
      await db.secure.delete(id);
      synced++;
    } catch (error) {
      if (!sameDraftSession(identity)) break;
      const state = retryAfterFailure(row, error);
      await db.secure.update(id, state);
      failed++;
      if (state.retryAt === null) paused++;
    }
  }
  if (!sameDraftSession(identity)) return empty;
  if (synced) emitQueueChange();
  return { synced, failed, paused, warning };
}

const syncing = new Map();
export function processOfflineQueue({ manual = false, identity = draftIdentity() } = {}) {
  if (!sameDraftSession(identity)) return Promise.resolve({ synced: 0, failed: 0 });
  const { generation } = identity;
  if (!syncing.has(generation)) {
    const run = () => flushQueue(identity, manual);
    const task = navigator.locks ? navigator.locks.request("bibliesi-offline-sync", run) : run();
    syncing.set(generation, task.finally(() => syncing.delete(generation)));
  }
  return syncing.get(generation);
}

export function shouldQueueWriteError(error) {
  return transientWriteFailure(error, navigator.onLine);
}
