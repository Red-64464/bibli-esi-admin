// Un bibliothécaire ne reçoit que les droits accordés explicitement.
// Les dépendances suivent les politiques RLS de la base.
export function prerequisites(key) {
  if (key.startsWith("livres_") && key !== "livres_voir") return ["livres_voir"];
  if (key.startsWith("etudiants_") && key !== "etudiants_voir") return ["etudiants_voir"];
  if (key.startsWith("prets_") || key === "reservations" || key === "notifications") {
    const required = ["livres_voir", "etudiants_voir"];
    if (key.startsWith("prets_") && key !== "prets_voir") required.push("prets_voir");
    return required;
  }
  return [];
}

export function effectivePermissions(stored, keys) {
  return Object.fromEntries(keys.map(key => [
    key, !["admins", "parametres"].includes(key) && stored?.[key] === true &&
      prerequisites(key).every(needed => stored?.[needed] === true),
  ]));
}
