import { supabase, replayClient } from "./supabase";
import { importDraftKey } from "./draftCipher";

let current;

export function clearDraftSession() {
  current?.controller.abort();
  current = undefined;
}

export function startDraftSession(user) {
  if (!user?.id) { clearDraftSession(); return; }
  if (current?.id !== user.id || current.login !== user.last_sign_in_at) {
    clearDraftSession();
    current = {
      id: user.id, login: user.last_sign_in_at, generation: crypto.randomUUID(),
      controller: new AbortController(),
    };
  }
  return current.generation;
}

export function sameDraftSession(identity) {
  return !!current && current.id === identity?.ownerId && current.generation === identity?.generation;
}

export function draftIdentity() {
  return current && { ownerId: current.id, generation: current.generation };
}

export function assertIdentity(identity) {
  if (!sameDraftSession(identity)) throw new Error("La session a changé. Reconnectez-vous.");
}

export async function pinnedClient(identity) {
  assertIdentity(identity);
  const state = current;
  const { data } = await supabase.auth.getSession();
  assertIdentity(identity);
  if (!data.session?.access_token || data.session.user.id !== identity.ownerId) {
    throw new Error("Session expirée.");
  }
  return replayClient(data.session.access_token, state.controller.signal, () => assertIdentity(identity));
}

export async function draftKey(identity) {
  assertIdentity(identity);
  const state = current;
  state.ready ??= (async () => {
    const client = await pinnedClient(identity);
    const { data, error } = await client.rpc("bibli_draft_key");
    if (error || data?.actor !== state.id || !data.material) throw new Error("Stockage protégé indisponible.");
    const key = await importDraftKey(data.material);
    assertIdentity(identity);
    return key;
  })().catch(error => { state.ready = undefined; throw error; });
  const result = await state.ready;
  assertIdentity(identity);
  return result;
}
