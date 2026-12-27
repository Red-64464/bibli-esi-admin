import { useState } from "react";
import { Navigate } from "react-router-dom";
import { useAuth } from "../contexts/useAuth";
import { useTheme } from "../contexts/useTheme";
import { Loader2, LogIn, Eye, EyeOff } from "lucide-react";

export default function Login() {
  const { session, profileError, signIn } = useAuth();
  const { theme } = useTheme();
  const usernameLogin = import.meta.env.DEV && import.meta.env.VITE_AUTH_LOGIN_MODE === "username";
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  if (session) return <Navigate to="/" replace />;

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (loading || session === undefined) return;
    setLoading(true);
    setError("");
    try {
      await signIn(identifier.trim(), password);
    } catch (err) {
      setError(err.message || "Identifiants incorrects. Veuillez réessayer.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="admin-login min-h-screen flex items-center justify-center px-4">
      <div className="w-full max-w-md">
        <div data-motion-reveal className="bg-biblio-card rounded-2xl border border-white/10 p-8 space-y-7 shadow-2xl">
          {/* Logo */}
          <div className="flex flex-col items-center gap-3">
            <img
              src={theme === "light" ? "/images/brand/logo-light-156.webp" : "/images/brand/logo-dark-156.webp"}
              alt="Bibl'ESI"
              className="h-16 w-auto object-contain"
            />
            <p className="text-sm text-biblio-muted">
              Panneau d&apos;administration
            </p>
          </div>

          {/* Divider */}
          <div className="border-t border-white/10" />

          {/* Form */}
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="space-y-1">
              <label htmlFor="login-identifier" className="text-xs font-medium text-biblio-muted uppercase tracking-wider">
                {usernameLogin ? "Nom d’utilisateur" : "E-mail"}
              </label>
              <input
                type={usernameLogin ? "text" : "email"}
                id="login-identifier"
                name="username"
                value={identifier}
                onChange={(e) => setIdentifier(e.target.value)}
                placeholder={usernameLogin ? "admin" : "admin@exemple.com"}
                required
                autoComplete="username"
                className="w-full bg-white/5 border border-white/10 rounded-lg px-4 py-3 text-biblio-text placeholder-biblio-muted focus:outline-none focus:ring-2 focus:ring-biblio-accent transition-colors"
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="login-password" className="text-xs font-medium text-biblio-muted uppercase tracking-wider">
                Mot de passe
              </label>
              <div className="relative">
                <input
                  id="login-password"
                  name="password"
                  type={showPassword ? "text" : "password"}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  required
                  autoComplete="current-password"
                  className="w-full bg-white/5 border border-white/10 rounded-lg px-4 py-3 pr-12 text-biblio-text placeholder-biblio-muted focus:outline-none focus:ring-2 focus:ring-biblio-accent transition-colors"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  className="absolute right-1 top-1/2 -translate-y-1/2 grid place-items-center h-10 w-10 text-biblio-muted hover:text-biblio-text transition-colors"
                  aria-label={showPassword ? "Masquer le mot de passe" : "Afficher le mot de passe"}
                >
                  {showPassword ? (
                    <EyeOff className="w-4 h-4" />
                  ) : (
                    <Eye className="w-4 h-4" />
                  )}
                </button>
              </div>
            </div>

            {(error || profileError) && (
              <div role="alert" className="text-biblio-danger text-sm bg-biblio-danger/10 border border-biblio-danger/20 p-3 rounded-lg">
                {error || profileError}
              </div>
            )}

            <button
              type="submit"
              disabled={loading || session === undefined || !identifier.trim() || !password}
              className="w-full py-3 bg-biblio-accent hover:bg-biblio-accent-hover disabled:opacity-50 disabled:cursor-not-allowed text-white rounded-lg font-semibold transition-colors flex items-center justify-center gap-2 mt-2"
            >
              {loading ? (
                <Loader2 className="w-5 h-5 animate-spin" />
              ) : (
                <LogIn className="w-5 h-5" />
              )}
              {loading || session === undefined ? "Connexion…" : "Se connecter"}
            </button>
          </form>

          <p className="text-center text-xs text-biblio-muted">
            Accès réservé aux administrateurs
          </p>
        </div>
      </div>
    </div>
  );
}
