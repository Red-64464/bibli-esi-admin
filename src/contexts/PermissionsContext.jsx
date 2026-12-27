import PropTypes from "prop-types";
import { useMemo } from "react";
import { PermissionsContext, ALL_PERMISSIONS } from "./usePermissions";
import { useAuth } from "./useAuth";

import { effectivePermissions } from "../lib/access.js";

function librarianPermissions(stored) {
  return effectivePermissions(stored, Object.keys(ALL_PERMISSIONS));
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
