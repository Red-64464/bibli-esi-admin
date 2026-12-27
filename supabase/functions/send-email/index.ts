// Bibl'ESI — secure mail relay.
// Secrets stay server-side. The caller must be a library member with the
// notification and reader/book permissions (or a super administrator).

import { createClient } from "jsr:@supabase/supabase-js@2";

declare const Deno: {
  serve: (fn: (req: Request) => Promise<Response> | Response) => void;
  env: { get: (key: string) => string | undefined };
};

const supabaseUrl = Deno.env.get("SUPABASE_URL");
const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
const resendApiKey = Deno.env.get("RESEND_API_KEY");
const fromEmail = Deno.env.get("FROM_EMAIL");
const emailJsServiceId = Deno.env.get("EMAILJS_SERVICE_ID");
const emailJsTemplateId = Deno.env.get("EMAILJS_TEMPLATE_ID");
const emailJsReminderTemplateId = Deno.env.get("EMAILJS_TEMPLATE_REMINDER_ID");
const emailJsPublicKey = Deno.env.get("EMAILJS_PUBLIC_KEY");
import { allowedOrigin, preflight, readObject, reply, takeQuota } from "../_shared/bibliesi.ts";

function shortText(value: unknown, maxLength: number) {
  return typeof value === "string" && value.trim().length <= maxLength ? value.trim() : null;
}

function oneLine(value: unknown, limit: number) {
  if (typeof value !== "string" || /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(value)) return null;
  return shortText(value, limit);
}

function email(value: unknown) {
  const result = oneLine(value, 254)?.toLowerCase();
  return result && /^[a-z0-9._%+'-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(result) ? result : null;
}

async function sendWithTimeout(payload: Record<string, unknown>) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10_000);
  try {
    return await fetch("https://api.resend.com/emails", {
      method: "POST",
      redirect: "error",
      headers: {
        Authorization: `Bearer ${resendApiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeout);
  }
}

async function sendWithEmailJs(payload: Record<string, unknown>) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10_000);
  try {
    return await fetch("https://api.emailjs.com/api/v1.0/email/send", {
      method: "POST",
      redirect: "error",
      headers: { "Content-Type": "application/json", Origin: allowedOrigin, Referer: `${allowedOrigin}/` },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeout);
  }
}

Deno.serve(async (request) => {
  const early = preflight(request);
  if (early) return early;
  const resendReady = Boolean(resendApiKey && fromEmail);
  const emailJsReady = Boolean(emailJsServiceId && emailJsTemplateId && emailJsPublicKey);
  if (request.method !== "POST" || !supabaseUrl || !anonKey || !serviceRoleKey || (!resendReady && !emailJsReady))
    return reply(request, 503, { error: "Service e-mail indisponible." });

  const token = request.headers.get("authorization");
  if (!token?.startsWith("Bearer ")) return reply(request, 401, { error: "Connexion requise." });

  const caller = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: token } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: callerData } = await caller.auth.getUser();
  if (!callerData.user) return reply(request, 401, { error: "Session invalide." });
  const actor = callerData.user.id;
  const canNotify = async () => {
    const { data: profile, error } = await caller.from("bibli_profiles")
      .select("role, permissions").eq("id", actor).maybeSingle();
    if (error || !profile) return false;
    return profile.role === "super_admin" || (profile.role === "librarian"
      && profile.permissions?.notifications === true
      && profile.permissions?.livres_voir === true
      && profile.permissions?.etudiants_voir === true);
  };
  if (!await canNotify()) return reply(request, 403, { error: "Permission de notification requise." });
  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  if (!(await takeQuota(admin, callerData.user.id, "mail"))) {
    return reply(request, 429, { error: "Trop d'envois. Patientez avant de réessayer." });
  }
  const body = await readObject(request, 24_576);
  if (body instanceof Response) return body;
  const to = email(body?.to);
  const subject = oneLine(body.subject, 160);
  const text = shortText(body.text ?? "", 5_000);
  const toName = oneLine(body.toName ?? "", 120);
  const titre = oneLine(body.titre ?? "", 240);
  const dateRetour = oneLine(body.dateRetour ?? "", 32);
  if (!to || !subject || text === null || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)
    || toName === null || titre === null || dateRetour === null
    || (body.templateType !== undefined && body.templateType !== "confirmation" && body.templateType !== "reminder")) {
    return reply(request, 400, { error: "Destinataire, sujet ou message invalide." });
  }
  const joursRetard = typeof body?.joursRetard === "number" && Number.isInteger(body.joursRetard)
    ? Math.max(0, Math.min(body.joursRetard, 9_999))
    : 0;
  const templateType = body?.templateType === "reminder" ? "reminder" : "confirmation";

  // A notification may target an enrolled student or another library account,
  // never an arbitrary address supplied by an attacker.
  const [{ data: student }, { data: member }] = await Promise.all([
    admin.from("bibli_etudiants").select("id").eq("email", to).maybeSingle(),
    admin.from("bibli_profiles").select("id").eq("email", to).maybeSingle(),
  ]);
  if (!student && !member) return reply(request, 400, { error: "Le destinataire doit être un étudiant inscrit ou un compte bibliothèque." });

  // Le droit ou la session ont pu être révoqués pendant la lecture du corps.
  if (!await canNotify()) return reply(request, 403, { error: "Session ou permission expirée." });
  const uncertain = () => reply(request, 502, {
    uncertain: true, error: "Envoi non confirmé. Vérifiez la réception avant de réessayer.",
  });
  let response: Response;
  try {
    response = resendReady
      ? await sendWithTimeout({ from: `Bibliothèque ESI <${fromEmail}>`, to: [to], subject, text })
      : await sendWithEmailJs({
          service_id: emailJsServiceId,
          template_id: templateType === "reminder" ? (emailJsReminderTemplateId || emailJsTemplateId) : emailJsTemplateId,
          user_id: emailJsPublicKey,
          template_params: {
            to_email: to,
            to_name: toName,
            subject,
            message: text,
            titre,
            date_retour: dateRetour,
            jours_retard: String(joursRetard),
          },
    });
  } catch {
    console.error("send-email provider unavailable");
    return uncertain();
  }
  // Aucun nouvel envoi après une réponse perdue ou un journal indisponible.
  await response.body?.cancel().catch(() => undefined);
  if (!response.ok) {
    console.warn("send-email provider", response.status);
    if (response.status < 400 || response.status >= 500 || response.status === 408) return uncertain();
    return reply(request, 502, { uncertain: false, error: "Le fournisseur a refusé le message." });
  }
  try {
    const { error } = await admin.from("bibli_activity_logs").insert({
      actor_id: actor,
      action_type: "email_envoye",
      description: "Notification envoyée par e-mail",
      user_info: "fonction sécurisée send-email",
    });
    if (error) console.warn("send-email journal unavailable");
  } catch {
    console.warn("send-email journal unavailable");
  }
  return reply(request, 200, { ok: true });

});
