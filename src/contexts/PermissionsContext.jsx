import PropTypes from "prop-types";
import { useMemo } from "react";
import { PermissionsContext, ALL_PERMISSIONS } from "./usePermissions";
import { useAuth } from "./useAuth";

const DEFAULT_READ = new Set(["dashboard", "livres_voir", "etudiants_voir", "prets_voir", "statistiques"]);

function librarianPermissions(stored) {
  return Object.fromEntries(Object.keys(ALL_PERMISSIONS).map(key => {
    if (key === "admins" || key === "parametres") return [key, false];
    const granted = Object.hasOwn(stored ?? {}, key) ? stored[key] === true : DEFAULT_READ.has(key);
    return [key, granted];
  }));
}

export function PermissionsProvider({ children }) {
  const { session } = useAuth();
  const access = useMemo(() => {
    const rights = librarianPermissions(session?.permissions);
    return {
      librarianPermissions,
      can(permission) {
        if (session?.role === "super_admin") return true;
        if (session?.role !== "librarian") return false;
        if (permission === "recherche") return rights.livres_voir || rights.etudiants_voir || rights.prets_voir;
        return rights[permission] === true;
      },
    };
  }, [session]);
  return <PermissionsContext.Provider value={access}>{children}</PermissionsContext.Provider>;
}

if (import.meta.env.DEV) {
  PermissionsProvider.propTypes = { children: PropTypes.node.isRequired };
}
