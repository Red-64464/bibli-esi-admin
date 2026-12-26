import { createContext, useContext } from "react";

export const PermissionsContext = createContext(null);

/**
 * Présélection du formulaire de création uniquement. Ne pas l'utiliser
 * pour déduire les droits d'un compte existant.
 */
export const ALL_PERMISSIONS = {
  dashboard: true,
  livres_voir: true,
  livres_ajouter: true,
  livres_modifier: true,
  livres_supprimer: true,
  etudiants_voir: true,
  etudiants_ajouter: true,
  etudiants_modifier: true,
  etudiants_supprimer: true,
  prets_voir: true,
  prets_creer: true,
  prets_retourner: true,
  statistiques: true,
  notifications: true,
  historique: true,
  reservations: true,
  admins: false,
  parametres: false,
};

export const usePermissions = () => {
  const ctx = useContext(PermissionsContext);
  if (!ctx)
    throw new Error("usePermissions must be used inside <PermissionsProvider>");
  return ctx;
};
