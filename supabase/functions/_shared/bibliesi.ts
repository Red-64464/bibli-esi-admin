export const allowedOrigin = "https://bibliesi-admin.75.119.140.201.nip.io";

export function headers(request: Request) {
  const origin = request.headers.get("origin");
  return {
    ...(origin === allowedOrigin ? { "Access-Control-Allow-Origin": origin } : {}),
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Type": "application/json; charset=utf-8",
    Vary: "Origin",
  };
}

export function reply(request: Request, status: number, body: Record<string, unknown>) {
  if ([401, 403, 413, 429].includes(status)) {
    // Ne jamais enregistrer l'URL, le jeton, l'e-mail ou le contenu.
    console.warn("bibli-request-denied", status);
  }
  return new Response(JSON.stringify(body), { status, headers: headers(request) });
}

export function preflight(req: Request) {
  const origin = req.headers.get("origin");
  if (origin !== null && origin !== allowedOrigin) return reply(req, 403, { error: "Origine refusée." });
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: headers(req) });
  if (req.method !== "POST") return reply(req, 405, { error: "Méthode refusée." });
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers.get("content-type") ?? "")) {
    return reply(req, 415, { error: "Un objet JSON est attendu." });
  }
  return null;
}

export async function readObject(request: Request, maxBytes: number): Promise<Record<string, unknown> | Response> {
  const tooLarge = () => reply(request, 413, { error: "Envoi trop volumineux." });
  if (Number(request.headers.get("content-length")) > maxBytes) return tooLarge();
  try {
    const reader = request.body?.getReader();
    if (reader) {
      let size = 0, text = "";
      const decoder = new TextDecoder("utf-8", { fatal: true });
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > maxBytes) { await reader.cancel().catch(() => {}); return tooLarge(); }
        text += decoder.decode(value, { stream: true });
      }
      const result = JSON.parse(text + decoder.decode());
      if (result && typeof result === "object" && !Array.isArray(result)) return result;
    }
  } catch { /* Requête incomplète ou invalide. */ }
  return reply(request, 400, { error: "Corps de requête invalide." });
}

type QuotaClient = {
  rpc: (name: "bibli_take_quota", args: { actor: string; operation: string }) =>
    PromiseLike<{ data: unknown; error: unknown }>;
};
export async function takeQuota(client: QuotaClient, actor: string, operation: string) {
  try {
    const { data, error } = await client.rpc("bibli_take_quota", { actor, operation });
    if (!error && data === true) return true;
    console.warn("bibli-quota", operation, error ? "unavailable" : "denied");
  } catch { console.warn("bibli-quota", operation, "unavailable"); }
  return false;
}
