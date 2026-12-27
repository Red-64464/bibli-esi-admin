const activeStates = new Set(["pending", "researching", "ready"]);
const cleanupWarning = "Fiche supprimée. Le retrait des deux photos privées reste à vérifier.";

// L’instantané n’emporte ni lien signé, ni OCR, ni notes privées.
export function pendingReference(book) {
  const { id, status, updated_at, cover_path, evidence_path } = book;
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id) ||
      !activeStates.has(status) || !updated_at ||
      !cover_path?.startsWith(id + "/") || !/^cover\.(?:jpg|jpeg|webp|png)$/.test(cover_path.slice(id.length + 1)) ||
      !evidence_path?.startsWith(id + "/") || !/^evidence\.(?:jpg|jpeg|webp|png)$/.test(evidence_path.slice(id.length + 1))) {
    throw new Error("Fiche ou photos incohérentes. Actualisez la liste avant de réessayer.");
  }

  return { id, status, updated_at, cover_path, evidence_path };
}

// Ne jamais supprimer des photos d’un autre dossier, même si la fiche est obsolète.
export async function removePendingBook(client, book) {
  const { id, status, updated_at, cover_path, evidence_path } = pendingReference(book);
  const { data, error } = await client.from("bibli_pending_books")
    .delete().eq("id", id).eq("status", status).eq("updated_at", updated_at)
    .eq("cover_path", cover_path).eq("evidence_path", evidence_path)
    .select("id, cover_path, evidence_path");

  if (error || data?.length !== 1 || data[0].id !== id ||
      data[0].cover_path !== cover_path || data[0].evidence_path !== evidence_path) {
    throw new Error("Suppression non confirmée. Vérifiez la fiche et vos droits avant de réessayer.");
  }

  return cleanupPhotos(client, cover_path, evidence_path);
}

// Ce chemin est commun à l’envoi initial et à sa reprise chiffrée hors ligne.
// L’ajout et la clôture du dossier forment une seule transaction côté serveur.
export async function resolvePendingBook(client, pending, payload) {
  const ref = pendingReference(pending);
  if (ref.status !== "researching" || !payload.id || ref.id === payload.id) {
    throw new Error("Préparez à nouveau cette fiche avant de la classer.");
  }
  const { data, error } = await client.rpc("bibli_resolve_pending", {
    pending_id: ref.id, pending_revision: ref.updated_at, cover_name: ref.cover_path,
    evidence_name: ref.evidence_path, book_data: payload,
  });
  if (error) throw error;
  if (data?.id !== payload.id || data.pending_id !== ref.id || data.cover_path !== ref.cover_path ||
    data.evidence_path !== ref.evidence_path || typeof data.removed !== "boolean") {
    throw new Error("Classement non confirmé. Vérifiez le catalogue et les photos avant de réessayer.");
  }
  if (!data.removed) return "";
  return cleanupPhotos(client, ref.cover_path, ref.evidence_path);
}

async function cleanupPhotos(client, cover_path, evidence_path) {
  // La ligne n’existe plus. Une erreur de stockage ne doit pas proposer de la supprimer à nouveau.
  const paths = [cover_path, evidence_path];
  try {
    const { data: files, error: storageError } = await client.storage.from("bibli-pending-books").remove(paths);
    if (!storageError && paths.every(path => files?.some(file => file.name === path))) return "";
  } catch { /* L’état des photos est incertain. */ }
  return cleanupWarning;
}
