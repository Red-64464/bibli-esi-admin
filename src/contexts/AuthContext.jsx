import PropTypes from "prop-types";
import { createContext, useContext, useEffect, useState } from "react";
import { supabase } from "../lib/supabase";

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [session, setSession] = useState(undefined);
  const [profileError, setProfileError] = useState("");

  useEffect(() => {
    let revision = 0;
    let timer;
    const { data: subscription } = supabase.auth.onAuthStateChange((event, authSession) => {
      if (event === "TOKEN_REFRESHED") return;
      const current = ++revision;
      clearTimeout(timer);
      const user = authSession?.user;
      if (!user) {
        setSession(null);
        return;
      }
      // Laisse Supabase libérer son verrou d'authentification avant la lecture du profil.
      timer = setTimeout(async () => {
        const { data, error } = await supabase.from("bibli_profiles")
          .select("id, username, display_name, email, role, permissions")
          .eq("id", user.id)
          .maybeSingle();
        if (revision !== current) return;
        if (error || !data) {
          setProfileError(error ? "Impossible de charger votre profil. Réessayez la connexion." : "Ce compte ne dispose pas d’un accès administrateur.");
          setSession(null);
          if (!error) await supabase.auth.signOut({ scope: "local" });
          return;
        }
        setProfileError("");
        setSession({ ...data, username: data.username || user.email, permissions: data.permissions || {} });
      }, 0);
    });
    return () => {
      revision++;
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
    if (error) throw new Error("E-mail ou mot de passe incorrect.");
  };

  const signOut = async () => {
    await supabase.auth.signOut();
    setSession(null);
  };

  return <AuthContext.Provider value={{ session, profileError, signIn, signOut }}>{children}</AuthContext.Provider>;
}

export const useAuth = () => useContext(AuthContext);

if (import.meta.env.DEV) {
  AuthProvider.propTypes = { children: PropTypes.node.isRequired };
}
