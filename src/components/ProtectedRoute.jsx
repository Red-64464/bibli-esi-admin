import PropTypes from "prop-types";
import { Navigate } from "react-router-dom";
import { useAuth } from "../contexts/useAuth";
import { Loader2 } from "lucide-react";

export default function ProtectedRoute({ children }) {
  const { session, signOut, logoutState } = useAuth();

  if (logoutState === "error") {
    return (
      <main className="min-h-screen flex flex-col gap-4 items-center justify-center p-6 text-center">
        <p role="alert">La déconnexion n’a pas abouti. Vérifiez votre connexion avant de quitter cet appareil.</p>
        <button type="button" className="rounded-lg bg-biblio-accent px-4 py-3 text-white" onClick={signOut}>
          Réessayer la déconnexion
        </button>
      </main>
    );
  }
  if (session === undefined || logoutState === "pending") {
    return (
      <div className="min-h-screen flex items-center justify-center" role="status" aria-label="Vérification de la session">
        <Loader2 className="w-10 h-10 animate-spin text-biblio-accent" />
      </div>
    );
  }

  // Not authenticated → redirect to login
  if (!session) return <Navigate to="/login" replace />;

  return children;
}

if (import.meta.env.DEV) {
  ProtectedRoute.propTypes = { children: PropTypes.node.isRequired };
}
