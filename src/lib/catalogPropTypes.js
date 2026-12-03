import PropTypes from "prop-types";

// Les résultats de recherche peuvent précéder la création d'une fiche et donc de son id.
export const bookType = import.meta.env.DEV ? PropTypes.shape({
  id: PropTypes.string,
  titre: PropTypes.string,
  auteur: PropTypes.string,
  isbn: PropTypes.string,
  editeur: PropTypes.string,
  annee: PropTypes.oneOfType([PropTypes.number, PropTypes.string]),
  nb_pages: PropTypes.number,
  nb_exemplaires: PropTypes.number,
  categorie: PropTypes.string,
  couverture_url: PropTypes.string,
  emplacement: PropTypes.string,
  statut: PropTypes.string,
  disponible: PropTypes.bool,
}) : null;

export const customFieldType = import.meta.env.DEV ? PropTypes.shape({
  key: PropTypes.string,
  value: PropTypes.string,
}) : null;

export const studentType = import.meta.env.DEV ? PropTypes.shape({
  id: PropTypes.string,
  nom: PropTypes.string,
  prenom: PropTypes.string,
  email: PropTypes.string,
  numero_etudiant: PropTypes.string,
  photo: PropTypes.string,
  notes_admin: PropTypes.string,
  champs_custom: PropTypes.oneOfType([
    PropTypes.arrayOf(customFieldType),
    PropTypes.objectOf(PropTypes.string),
  ]),
}) : null;

export const loanType = import.meta.env.DEV ? PropTypes.shape({
  id: PropTypes.string,
  livre_id: PropTypes.string,
  livres: bookType,
  bibli_livres: bookType,
  etudiants: studentType,
  bibli_etudiants: studentType,
  notes: PropTypes.string,
  statut: PropTypes.string,
  rendu: PropTypes.bool,
  date_pret: PropTypes.string,
  date_retour: PropTypes.string,
  date_retour_prevue: PropTypes.string,
  date_rappel: PropTypes.string,
}) : null;

export const chartTooltipProps = import.meta.env.DEV ? {
  active: PropTypes.bool,
  label: PropTypes.node,
  payload: PropTypes.arrayOf(PropTypes.shape({ name: PropTypes.node, value: PropTypes.node })),
} : null;
