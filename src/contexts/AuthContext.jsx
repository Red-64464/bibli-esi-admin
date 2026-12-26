import PropTypes from "prop-types";
import { useEffect, useRef, useState } from "react";
import { AuthContext } from "./useAuth";
import { supabase } from "../lib/supabase";
import { useRealtimeTables } from "../lib/realtime";

export function AuthProvider({ children }) {
  const [session, setSession] = useState(undefined);
  const [profileError, setProfileError] = useState("");
  const [logoutState, setLogoutState] = useState("idle");
  const refreshProfile = useRef(null);
  useRealtimeTables(session ? ["bibli_profiles"] : [], () => refreshProfile.current?.());

  useEffect(() => {
    let revision = 0;
    let timer;
    let activeUser;
    let verifiedId;
    const load = (user) => {
      const current = ++revision;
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
            setProfileError("Ce compte ne dispose pas d’un accès administrateur.");
            setSession(null);
            await supabase.auth.signOut({ scope: "local" });
            return;
          }
          verifiedId = user.id;
          setProfileError("");
          setSession({ ...data, username: data.username || user.email, permissions: data.permissions || {} });
        } catch {
          if (current !== revision) return;
          if (verifiedId === user.id && !navigator.onLine) return;
          verifiedId = undefined;
          setProfileError("Impossible de charger votre profil. Réessayez la connexion.");
          setSession(null);
        }
      }, 0);
    };
    refreshProfile.current = () => load(activeUser);
    const { data: subscription } = supabase.auth.onAuthStateChange((_event, authSession) => {
      activeUser = authSession?.user;
      load(activeUser);
    });
    return () => {
      revision++;
      refreshProfile.current = null;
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
    if (logoutState === "pending") return;
    setLogoutState("pending");
    try {
      const { error } = await supabase.auth.signOut({ scope: "local" });
      if (error) throw error;
      setSession(null);
      setLogoutState("idle");
    } catch {
      setLogoutState("error");
    }
  };

  return <AuthContext.Provider value={{ session, profileError, signIn, signOut, logoutState }}>{children}</AuthContext.Provider>;
}

if (import.meta.env.DEV) {
  AuthProvider.propTypes = { children: PropTypes.node.isRequired };
}
