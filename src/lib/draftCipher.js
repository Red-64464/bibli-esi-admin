// Seuls le propriétaire, un identifiant et l'état de synchronisation sont publics.
// Les données et chaque fichier ont un IV neuf et sont liés à la même enveloppe.
const bytes = new TextEncoder();
const json = new TextDecoder("utf-8", { fatal: true });

export function importDraftKey(encoded) {
  const raw = Uint8Array.from(atob(encoded), c => c.charCodeAt(0));
  if (raw.length !== 32) throw new Error("Clé indisponible.");
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

function options(row, part, iv) {
  return {
    name: "AES-GCM", iv,
    additionalData: bytes.encode(JSON.stringify(["bibli-draft", 2, row.ownerId, row.id, part])),
  };
}

async function seal(key, row, name, data) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  return { iv, content: await crypto.subtle.encrypt(options(row, name, iv), key, data) };
}

function open(key, row, name, value) {
  return crypto.subtle.decrypt(options(row, name, value.iv), key, value.content);
}

export async function protectDraft(key, action) {
  const row = {
    ownerId: action.ownerId,
    id: action.payload.id,
    createdAt: action.createdAt || new Date().toISOString(),
    attempts: 0,
    files: {},
  };
  if (!row.id || !row.ownerId) throw new Error("Propriétaire ou référence manquant.");
  const files = {};
  for (const [name, file] of Object.entries(action.files ?? {})) {
    if (!file?.blob) continue;
    files[name] = { path: file.path, type: file.blob.type };
    row.files[name] = await seal(key, row, "file:" + name, await file.blob.arrayBuffer());
  }
  const message = { type: action.type, label: action.label, payload: action.payload, files };
  row.message = await seal(key, row, "action", bytes.encode(JSON.stringify(message)));
  return row;
}

export async function revealDraft(key, row) {
  const action = JSON.parse(json.decode(await open(key, row, "action", row.message)));
  if (!row.id || action.payload.id !== row.id) throw new Error("Fiche locale invalide.");
  for (const [name, file] of Object.entries(action.files)) {
    const data = await open(key, row, "file:" + name, row.files[name]);
    file.blob = new Blob([data], { type: file.type });
  }
  return { ...action, ownerId: row.ownerId };
}
