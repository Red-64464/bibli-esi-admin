import PropTypes from "prop-types";
import { useEffect, useRef, useState } from "react";
import { AuthContext } from "./useAuth";
import { supabase, forgetLocalSession } from "../lib/supabase";
import { clearDraftSession, startDraftSession } from "../lib/draftSession";
import { prepareOfflineQueue } from "../lib/offlineQueue";
import { useRealtimeTables } from "../lib/realtime";

export function AuthProvider({ children }) {
  const [session, setSession] = useState(undefined);
  const [profileError, setProfileError] = useState("");
  const [logoutState, setLogoutState] = useState("idle");
  const refreshProfile = useRef(null);
  const invalidate = useRef(null);
  const leaving = useRef(false);
  useRealtimeTables(session ? ["bibli_profiles"] : [], () => refreshProfile.current?.());

  useEffect(() => {
    let revision = 0;
    let timer;
    let activeUser;
    let verifiedId;
    const load = (user) => {
      const current = ++revision;
      const generation = startDraftSession(user);
      clearTimeout(timer);
      if (!user) {
        verifiedId = undefined;
        setLogoutState("idle");
        setSession(null);
        return;
      }
      if (verifiedId !== user.id) {
        verifiedId = undefined;
        setSession(undefined);
      }
      // Laisse Supabase libérer son verrou d'authentification avant la lecture du profil.
      timer = setTimeout(async () => {
        try {
          const { data, error } = await supabase.from("bibli_profiles")
            .select("id, username, display_name, email, role, permissions")
            .eq("id", user.id)
            .maybeSingle();
          if (revision !== current) return;
          if (error) throw error;
          if (!data || data.id !== user.id || !["librarian", "super_admin"].includes(data.role)) {
            verifiedId = undefined;
            clearDraftSession();
            setProfileError("Ce compte ne dispose pas d’un accès administrateur.");
            setSession(null);
            await supabase.auth.signOut({ scope: "local" });
            return;
          }
          if (verifiedId !== user.id) {
            prepareOfflineQueue({ ownerId: user.id, generation }).catch(() => {
              // L’interface indiquera l'indisponibilité si une sauvegarde est demandée.
            });
          }
          verifiedId = user.id;
          setProfileError("");
          const verified = { ...data, generation, username: data.username || user.email, permissions: data.permissions || {} };
          setSession(previous => JSON.stringify(previous) === JSON.stringify(verified) ? previous : verified);
        } catch {
          if (current !== revision) return;
          if (verifiedId === user.id && !navigator.onLine) return;
          verifiedId = undefined;
          clearDraftSession();
          setProfileError("Impossible de charger votre profil. Réessayez la connexion.");
          setSession(null);
        }
      }, 0);
    };
    invalidate.current = () => {
      revision++;
      clearTimeout(timer);
      verifiedId = undefined;
      activeUser = undefined;
      clearDraftSession();
      setSession(null);
    };
    const forget = event => {
      if (event.key !== "bibliesi-signed-out") return;
      activeUser = undefined;
      load(null);
      window.location.replace("/");
    };
    window.addEventListener("storage", forget);
    refreshProfile.current = () => load(activeUser);
    const { data: subscription } = supabase.auth.onAuthStateChange((_event, authSession) => {
      if (leaving.current && authSession) return;
      activeUser = authSession?.user;
      load(activeUser);
    });
    return () => {
      revision++;
      window.removeEventListener("storage", forget);
      clearDraftSession();
      refreshProfile.current = null;
      invalidate.current = null;
      clearTimeout(timer);
      subscription.subscription.unsubscribe();
    };
  }, []);

  const signIn = async (identifier, password) => {
    setProfileError("");
    const localUsernameLogin =
      import.meta.env.DEV && import.meta.env.VITE_AUTH_LOGIN_MODE === "username";
    const username = identifier.trim();
    if (localUsernameLogin && !/^[a-zA-Z0-9._-]{3,80}$/.test(username)) {
      throw new Error("Saisissez un nom d’utilisateur valide.");
    }
    const email = localUsernameLogin
      ? `${username.toLowerCase()}@local.bibliesi.test`
      : username;
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    if (error?.status === 429) throw new Error("Trop de tentatives. Patientez avant de réessayer.");
    if (error && (!error.status || error.status >= 500)) throw new Error("Connexion indisponible. Vérifiez votre réseau puis réessayez.");
    if (error) throw new Error("E-mail ou mot de passe incorrect.");
  };

  const signOut = async () => {
    if (leaving.current || logoutState === "pending") return;
    leaving.current = true;
    setLogoutState("pending");
    invalidate.current?.();
    try {
      if (!navigator.onLine) throw new Error("Hors ligne");
      const { error } = await supabase.auth.signOut({ scope: "local" });
      if (error) throw error;
      setLogoutState("idle");
    } catch {
      try {
        forgetLocalSession();
        window.location.replace("/");
      } catch {
        setProfileError("Déconnexion locale incomplète. Fermez les onglets et effacez les données du site.");
        setLogoutState("error");
      }
    } finally { leaving.current = false; }
  };

  return <AuthContext.Provider value={{ session, profileError, signIn, signOut, logoutState }}>{children}</AuthContext.Provider>;
}

if (import.meta.env.DEV) {
  AuthProvider.propTypes = { children: PropTypes.node.isRequired };
}
