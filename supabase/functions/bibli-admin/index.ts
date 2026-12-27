import { createClient } from "jsr:@supabase/supabase-js@2";

const supabaseUrl = Deno.env.get("SUPABASE_URL");
const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
import { preflight, readObject, reply as response, takeQuota } from "../_shared/bibliesi.ts";

const allowedPermissions = new Set([
  "dashboard", "livres_voir", "livres_ajouter", "livres_modifier", "livres_supprimer",
  "etudiants_voir", "etudiants_ajouter", "etudiants_modifier", "etudiants_supprimer",
  "prets_voir", "prets_creer", "prets_retourner", "statistiques", "notifications", "historique", "reservations",
]);

function permissionsOK(value: unknown) {
  return value && typeof value === "object" && !Array.isArray(value) &&
    Object.entries(value).every(([key, enabled]) => allowedPermissions.has(key) && typeof enabled === "boolean");
}
const validEmail = (email?: string | null): email is string => !!email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
const validName = (name?: string | null): name is string => !!name && /^[\p{L}\p{N}._@ -]{3,80}$/u.test(name);
const validRole = (role: unknown) => role === "librarian" || role === "super_admin";
const validPassword = (value: unknown): value is string => typeof value === "string" && value.trim().length >= 12 && value.length <= 200;

function text(value: unknown, max = 120) {
  return typeof value === "string" && value.trim() && value.trim().length <= max
    ? value.trim()
    : null;
}

Deno.serve(async (request) => {
  const early = preflight(request);
  if (early) return early;
  if (request.method !== "POST" || !supabaseUrl || !anonKey || !serviceRoleKey)
    return response(request, 400, { error: "Requête ou configuration invalide." });

  const token = request.headers.get("authorization");
  if (!token?.startsWith("Bearer ")) return response(request, 401, { error: "Connexion requise." });

  const callerClient = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: token } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: callerData } = await callerClient.auth.getUser();
  const caller = callerData.user;
  if (!caller) return response(request, 401, { error: "Session invalide." });

  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: callerProfile } = await callerClient
    .from("bibli_profiles")
    .select("role")
    .eq("id", caller.id)
    .maybeSingle();
  if (callerProfile?.role !== "super_admin")
    return response(request, 403, { error: "Accès réservé au super administrateur." });

  const body = await readObject(request, 16_384);
  if (body instanceof Response) return body;
  const action = body.action;
  const id = text(body.id, 80);
  if (!["create", "delete", "set-role", "set-permissions", "set-password", "update-profile"].includes(String(action))) {
    return response(request, 400, { error: "Action inconnue." });
  }
  if (!(await takeQuota(admin, caller.id, action === "create" ? "create" : "admin"))) {
    return response(request, 429, { error: "Opérations trop fréquentes. Réessayez plus tard." });
  }

  try {
    if (action === "create") {
      const email = text(body?.email, 254)?.toLowerCase();
      const username = text(body?.username, 80);
      const password = body.password;
      const role = body.role;
      if (!validRole(role)) return response(request, 400, { error: "Rôle inconnu." });
      const displayName = text(body?.display_name, 120);
      if (!validEmail(email) || !validName(username) || !validPassword(password) || !permissionsOK(body.permissions ?? {}))
        return response(request, 400, { error: "E-mail, nom, et mot de passe de 12 caractères minimum requis." });
      const { data: created, error: createError } = await admin.auth.admin.createUser({
        email,
        password,
        email_confirm: true,
        app_metadata: { bibli_esi: true },
      });
      if (createError || !created.user) throw createError ?? new Error("Création du compte impossible.");
      const { error: profileError } = await admin.from("bibli_profiles").insert({
        id: created.user.id,
        username,
        display_name: displayName,
        email,
        role,
        permissions: role === "librarian" ? body.permissions ?? {} : {},
      });
      if (profileError) {
        const rollback = await admin.auth.admin.deleteUser(created.user.id).catch(() => ({ error: true }));
        if (rollback.error) {
          console.error("bibli-admin account reconciliation required");
          return response(request, 503, { error: "Profil non créé. Le compte doit être vérifié avant de réessayer." });
        }
        throw profileError;
      }
      return response(request, 201, { ok: true });
    }

    if (!id || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id)) return response(request, 400, { error: "Compte invalide." });
    if (id === caller.id && ["delete", "set-role"].includes(String(action)))
      return response(request, 400, { error: "Vous ne pouvez pas modifier ce paramètre sur votre propre compte." });

    // Le service Auth est partagé. Seule une cible du registre Bibl'ESI,
    // inaccessible en écriture au client, peut faire l'objet d'une mutation.
    const { data: target, error: targetError } = await callerClient.from("bibli_profiles")
      .select("id,role,email").eq("id", id).maybeSingle();
    if (targetError || !target || target.id !== id || !validRole(target.role)) {
      return response(request, 403, { error: "Compte non administrable." });
    }
    if (action === "delete") {
      const { error } = await admin.auth.admin.deleteUser(id);
      if (error) throw error;
      return response(request, 200, { ok: true });
    }

    if (action === "set-password") {
      const password = body.password;
      if (!validPassword(password)) return response(request, 400, { error: "Mot de passe de 12 caractères minimum requis." });
      const { error } = await admin.auth.admin.updateUserById(id, { password });
      if (error) throw error;
      return response(request, 200, { ok: true });
    }

    if (action === "set-role") {
      const role = body.role;
      if (!validRole(role)) return response(request, 400, { error: "Rôle inconnu." });
      const { error } = await admin.from("bibli_profiles").update({ role }).eq("id", id);
      if (error) throw error;
      return response(request, 200, { ok: true });
    }

    if (action === "set-permissions") {
      if (target.role !== "librarian" || !permissionsOK(body.permissions))
        return response(request, 400, { error: "Permissions invalides." });
      const { error } = await admin.from("bibli_profiles").update({ permissions: body.permissions }).eq("id", id);
      if (error) throw error;
      return response(request, 200, { ok: true });
    }

    if (action === "update-profile") {
      const username = text(body?.username, 80);
      const displayName = text(body?.display_name, 120);
      const email = text(body?.email, 254)?.toLowerCase();
      if (!validName(username) || !validEmail(email)) return response(request, 400, { error: "Nom et e-mail valides requis." });
      // Prévenir les collisions avant de modifier l’adresse Auth.
      const { data: taken, error: checkError } = await callerClient.from("bibli_profiles")
        .select("id").eq("username", username).neq("id", id).maybeSingle();
      if (taken || checkError) return response(request, 409, { error: "Nom indisponible." });
      const { error: authError } = await admin.auth.admin.updateUserById(id, { email, email_confirm: true });
      if (authError) throw authError;
      const { error } = await admin.from("bibli_profiles").update({ username, display_name: displayName, email }).eq("id", id);
      if (error) {
        if (target.email && target.email !== email) {
          const rollback = await admin.auth.admin.updateUserById(id, { email: target.email, email_confirm: true });
          if (rollback.error) console.error("bibli-admin profile reconciliation required");
        }
        throw error;
      }
      return response(request, 200, { ok: true });
    }

    return response(request, 400, { error: "Action inconnue." });
  } catch {
    console.error("bibli-admin operation failed");
    return response(request, 400, { error: "Opération impossible. Vérifiez les informations du compte." });
  }
});
