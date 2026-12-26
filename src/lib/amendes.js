import { supabase } from "./supabase";
import { readAllRows } from "./readAllRows";
import { libraryDay, shiftDay } from "./circulation";

/**
 * Calcule et crée une amende pour un prêt en retard.
 * @param {object} pret - Le prêt (doit avoir date_retour_prevue, date_pret, id, etudiant_id)
 * @param {number} tauxJournalier - Taux en DA/jour (défaut: 50)
 * @param {string} createdBy - Identité de l'admin
 * @returns {object|null} L'amende créée ou null
 */
export async function createAmende(pret, tauxJournalier = 50, createdBy = null) {
  const ref = pret.date_retour_prevue || shiftDay(pret.date_pret, 30);
  const stop = libraryDay(pret.date_retour || new Date());
  const jours = Math.max(0, (Date.parse(stop) - Date.parse(ref)) / 86400000);
  if (jours <= 0) return null;

  const montant = jours * tauxJournalier;

  const { data, error } = await supabase
    .from("bibli_amendes")
    .insert([
      {
        pret_id: pret.id,
        etudiant_id: pret.etudiant_id,
        montant,
        jours_retard: jours,
        taux_journalier: tauxJournalier,
        statut: "impayee",
        created_by: createdBy || null,
      },
    ])
    .select()
    .single();

  if (error) throw error;
  return data;
}

/**
 * Marque une amende comme payée.
 */
export async function payerAmende(amendeId) {
  const { data, error } = await supabase
    .from("bibli_amendes")
    .update({ statut: "payee", date_paiement: new Date().toISOString() })
    .eq("id", amendeId)
    .eq("statut", "impayee")
    .select("id, statut, date_paiement").maybeSingle();
  if (error) throw error;
  if (!data) throw new Error("Amende déjà traitée ou inaccessible.");
  return data;
}

/**
 * Annule une amende.
 */
export async function annulerAmende(amendeId) {
  const { data, error } = await supabase
    .from("bibli_amendes")
    .update({ statut: "annulee" })
    .eq("id", amendeId)
    .eq("statut", "impayee")
    .select("id, statut, date_paiement").maybeSingle();
  if (error) throw error;
  if (!data) throw new Error("Amende déjà traitée ou inaccessible.");
  return data;
}

/**
 * Récupère toutes les amendes d'un étudiant.
 */
export async function getAmendesEtudiant(etudiantId) {
  const rows = await readAllRows(() => supabase
    .from("bibli_amendes")
    .select("*, prets:bibli_prets(livres:bibli_livres(titre))", { count: "exact" })
    .eq("etudiant_id", etudiantId));
  return rows.sort((a, b) => b.date_creation.localeCompare(a.date_creation));
}

/**
 * Récupère le total impayé d'un étudiant.
 */
export async function getTotalImpaye(etudiantId) {
  const rows = await readAllRows(() => supabase
    .from("bibli_amendes")
    .select("id, montant", { count: "exact" })
    .eq("etudiant_id", etudiantId)
    .eq("statut", "impayee"));
  return rows.reduce((sum, a) => sum + Number(a.montant), 0);
}

/**
 * Vérifie si un étudiant est bloqué (a des amendes impayées).
 */
export async function isEtudiantBloque(etudiantId) {
  const total = await getTotalImpaye(etudiantId);
  return total > 0;
}

/**
 * Récupère toutes les amendes impayées (pour Dashboard / page globale).
 */
export async function getAllAmendesImpayees() {
  const rows = await readAllRows(() => supabase
    .from("bibli_amendes")
    .select("*, bibli_etudiants(nom, prenom, email), prets:bibli_prets(livres:bibli_livres(titre))", { count: "exact" })
    .eq("statut", "impayee"));
  return rows.sort((a, b) => b.date_creation.localeCompare(a.date_creation));
}
