import { createClient } from "@supabase/supabase-js";

const url = import.meta.env.VITE_SUPABASE_URL;
const anon = import.meta.env.VITE_SUPABASE_ANON_KEY;
if (!url || !anon) throw new Error("Configuration Bibl’ESI incomplète.");

// Conserver la clé de stockage du SDK pour les sessions existantes.
const storageKey = "sb-" + new URL(url).hostname.split(".")[0] + "-auth-token";
const headers = { "x-client-info": "bibli-esi" };
function request(input, init) {
  if (import.meta.env.DEV && url === "https://supabase.75.119.140.201.nip.io" && String(input).startsWith(url + "/")) {
    return fetch("/bibli-api" + String(input).slice(url.length), init);
  }
  return fetch(input, init);
}
export const supabase = createClient(url, anon, {
  auth: { storageKey, detectSessionInUrl: false },
  global: { headers, fetch: request },
});

// Ne jamais emprunter le jeton du compte suivant pour rejouer une action.
// L'annulation couvre aussi un transfert de fichier déjà commencé.
export function replayClient(token, signal, check) {
  return createClient(url, anon, {
    accessToken: async () => { check(); return token; },
    global: {
      headers,
      fetch: (input, init) => {
        check();
        const signals = [signal, init?.signal].filter(Boolean);
        return request(input, { ...init, signal: AbortSignal.any ? AbortSignal.any(signals) : signal, cache: "no-store" });
      },
    },
  });
}

export function forgetLocalSession() {
  for (const suffix of ["", "-code-verifier", "-user"]) {
    localStorage.removeItem(storageKey + suffix);
  }
  // Les autres onglets doivent eux aussi fermer leur session en mémoire.
  localStorage.setItem("bibliesi-signed-out", crypto.randomUUID());
}
