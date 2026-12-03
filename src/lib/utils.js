import { useState, useEffect } from "react";

const DAY = 86_400_000;

// PostgreSQL renvoie des dates civiles. Un prêt à rendre aujourd’hui reste en cours toute la journée.
function daysPastDue(loan, today) {
  const date = loan.date_retour_prevue || loan.date_pret;
  if (!date) return 0;
  const due = Date.parse(date.slice(0, 10)) + (loan.date_retour_prevue ? 0 : 30 * DAY);
  const current = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
  return Number.isFinite(due) ? Math.max(0, (current - due) / DAY) : 0;
}

/**
 * Retourne le statut calculé d'un prêt.
 * Valeurs possibles : "en_cours" | "en_retard" | "retourné" | "perdu"
 */
export const getPretStatut = (p, today = new Date()) => {
  if (p.statut && p.statut !== "en_cours") {
    // Normalise "retourne" sans accent → "retourné"
    if (p.statut === "retourne") return "retourné";
    return p.statut;
  }
  if (p.rendu) return "retourné";
  return daysPastDue(p, today) > 0 ? "en_retard" : "en_cours";
};

/**
 * Calcule le nombre de jours de retard pour un prêt.
 * Retourne 0 si le prêt n'est pas en retard.
 */
export const joursRetard = (p, today = new Date()) => daysPastDue(p, today);

/**
 * Formate une date en français (ex: "12/03/2025").
 */
export const formatDate = (dateStr) => {
  if (!dateStr) return "—";
  return new Date(dateStr).toLocaleDateString("fr-FR");
};

/**
 * Hook debounce — retourne la valeur après le délai spécifié.
 * @param {*} value
 * @param {number} delay en ms (défaut 300)
 */
export function useDebounce(value, delay = 300) {
  const [debouncedValue, setDebouncedValue] = useState(value);

  useEffect(() => {
    const handler = setTimeout(() => {
      setDebouncedValue(value);
    }, delay);
    return () => clearTimeout(handler);
  }, [value, delay]);

  return debouncedValue;
}
