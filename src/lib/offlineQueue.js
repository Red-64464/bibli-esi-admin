import Dexie from "dexie";
import { supabase } from "./supabase";

import { replayTarget, matchesReplay, cleanPayload, transientWriteFailure } from "./offlineReplay.js";

const db = new Dexie("bibliesi-admin-offline");

db.version(1).stores({
  actions: "++id, type, status, createdAt, updatedAt, attempts",
});

export const OFFLINE_QUEUE_EVENT = "bibliesi-offline-queue-change";

function emitQueueChange() {
  window.dispatchEvent(new CustomEvent(OFFLINE_QUEUE_EVENT));
}

async function userId() {
  const { data } = await supabase.auth.getSession();
  return data?.session?.user?.id;
}

export async function enqueueOfflineAction(action) {
  const ownerId = await userId();
  if (!ownerId) throw new Error("Session expirée. Reconnectez-vous pour enregistrer cette action.");
  const now = new Date().toISOString();
  const id = await db.actions.add({
    ...action,
    ownerId,
    payload: cleanPayload(action),
    status: "pending",
    attempts: 0,
    lastError: "",
    createdAt: now,
    updatedAt: now,
  });
  emitQueueChange();
  return id;
}

export async function getPendingOfflineActions() {
  const owner = await userId();
  if (!owner) return [];
  return db.actions.where("status").equals("pending")
    .filter(row => !row.ownerId || row.ownerId === owner).sortBy("createdAt");
}

export async function getPendingOfflineCount() {
  return (await getPendingOfflineActions()).length;
}

export async function deleteOfflineAction(id) {
  await db.actions.delete(id);
  emitQueueChange();
}

async function uploadBlob(bucketName, path, blob, { allowExisting = false } = {}) {
  const { error } = await supabase.storage.from(bucketName).upload(path, blob, {
    contentType: blob?.type || "image/jpeg",
    cacheControl: "86400",
    upsert: false,
  });
  // Un envoi précédent peut avoir réussi juste avant une coupure. Le chemin
  // utilise un UUID propre à l'action : conserver alors le fichier existant.
  if (error && !(allowExisting && String(error.statusCode || error.status) === "409")) throw error;
}

async function publicUrl(bucketName, path) {
  const { data } = supabase.storage.from(bucketName).getPublicUrl(path);
  return data.publicUrl;
}

async function replayAction(action) {
  const target = replayTarget(action.type);
  if (target) {
    const { data, error } = await supabase.from(target.table)
      .select(["id", ...target.fields].join(",")).eq("id", action.payload.id).maybeSingle();
    if (error) throw error;
    if (data) {
      if (!matchesReplay(action, data)) throw new Error("Cette fiche a changé depuis la sauvegarde locale.");
      return;
    }
  }
  if (action.type === "book:create") {
    let couvertureUrl = action.payload.couverture_url || null;
    if (action.files?.cover?.blob && action.files?.cover?.path) {
      await uploadBlob("bibli-covers", action.files.cover.path, action.files.cover.blob, { allowExisting: true });
      couvertureUrl = await publicUrl("bibli-covers", action.files.cover.path);
    }
    const { error } = await supabase.from("bibli_livres").insert([{
      ...action.payload,
      couverture_url: couvertureUrl,
    }]);
    if (error) throw error;
    return;
  }

  if (action.type === "pending-book:create") {
    const { data: authData } = await supabase.auth.getUser();
    if (!authData?.user?.id) throw new Error("Reconnectez-vous pour synchroniser le livre.");
    const { data: existing, error: checkError } = await supabase.from("bibli_pending_books")
      .select("id, created_by, cover_path, evidence_path").eq("id", action.payload.id).maybeSingle();
    if (checkError) throw checkError;
    if (existing) {
      if (existing.created_by !== authData.user.id || existing.cover_path !== action.files.cover.path || existing.evidence_path !== action.files.evidence.path) {
        throw new Error("La fiche existante ne correspond pas à l'envoi en attente.");
      }
      return;
    }
    await uploadBlob("bibli-pending-books", action.files.cover.path, action.files.cover.blob, { allowExisting: true });
    await uploadBlob("bibli-pending-books", action.files.evidence.path, action.files.evidence.blob, { allowExisting: true });
    const { error } = await supabase.from("bibli_pending_books").insert({
      ...action.payload,
      created_by: action.payload.created_by || authData?.user?.id || null,
    });
    if (error) throw error;
    return;
  }

  if (action.type === "student:create") {
    if (action.files?.card?.blob && action.files?.card?.path) {
      await uploadBlob("bibli-student-cards", action.files.card.path, action.files.card.blob, { allowExisting: true });
    }
    const { error } = await supabase.from("bibli_etudiants").insert([action.payload]);
    if (error) throw error;
    return;
  }

  if (action.type === "loan:create") {
    const { error } = await supabase.from("bibli_prets").insert(action.payload);
    if (error) throw error;
    return;
  }

  throw new Error(`Type d'action inconnu : ${action.type}`);
}

async function flushQueue() {
  if (!navigator.onLine) return { synced: 0, failed: 0 };
  const actions = await getPendingOfflineActions();
  let synced = 0;
  let failed = 0;

  for (const action of actions) {
    try {
      // Conserver l'identifiant sur disque avant tout appel, même pour les
      // anciennes sauvegardes. Une réponse perdue ne créera pas une deuxième ligne.
      const ownerId = await userId();
      if (!ownerId || (action.ownerId && action.ownerId !== ownerId)) break;
      action.payload = cleanPayload(action);
      await db.actions.update(action.id, { payload: action.payload, ownerId });
      await replayAction(action);
      await db.actions.delete(action.id);
      synced += 1;
    } catch (error) {
      failed += 1;
      await db.actions.update(action.id, {
        attempts: (action.attempts || 0) + 1,
        lastError: error?.message || "Erreur inconnue",
        updatedAt: new Date().toISOString(),
      });
    }
  }

  emitQueueChange();
  return { synced, failed };
}

let currentSync;
export function processOfflineQueue() {
  if (!currentSync) {
    const task = navigator.locks
      ? navigator.locks.request("bibliesi-offline-sync", flushQueue)
      : flushQueue();
    currentSync = task.finally(() => { currentSync = null; });
  }
  return currentSync;
}

export function shouldQueueWriteError(error) {
  return transientWriteFailure(error, navigator.onLine);
}
