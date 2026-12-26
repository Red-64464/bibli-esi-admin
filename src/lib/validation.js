import { z } from "zod";
import { shelfCode } from "./shelfLocation.js";

const optionalTrimmed = z.preprocess(
  (value) => (typeof value === "string" && value.trim() === "" ? null : value),
  z.string().trim().nullable().optional(),
);

// Même contrôle pour la caméra, la saisie manuelle, les photos et le CSV.
// Les codes à 10 chiffres et leur équivalent à 13 chiffres désignent la même édition.
export function normalizeISBN(value) {
  const code = String(value ?? "").replace(/[\p{Pd}\s]/gu, "").toUpperCase();
  const isShort = /^\d{9}[\dX]$/.test(code);
  if (isShort) {
    const sum = [...code].reduce((n, c, i) => n + (c === "X" ? 10 : Number(c)) * (10 - i), 0);
    if (sum % 11 !== 0 || code === "0000000000") return null;
  } else if (!/^97[89]\d{10}$/.test(code)) return null;
  const base = isShort ? "978" + code.slice(0, 9) : code.slice(0, 12);
  const sum = [...base].reduce((n, c, i) => n + Number(c) * (i % 2 ? 3 : 1), 0);
  const canonical = base + (10 - sum % 10) % 10;
  return isShort || code === canonical ? canonical : null;
}

export function isbnVariants(value) {
  const isbn = normalizeISBN(value);
  if (!isbn) return [];
  if (!isbn.startsWith("978")) return [isbn];
  const digits = isbn.slice(3, 12);
  const sum = [...digits].reduce((n, c, i) => n + Number(c) * (10 - i), 0);
  const check = (11 - sum % 11) % 11;
  return [isbn, digits + (check === 10 ? "X" : check)];
}

const isbnSchema = optionalTrimmed.refine(
  (value) => !value || normalizeISBN(value),
  "ISBN invalide. Vérifiez les 10 ou 13 caractères et le chiffre de contrôle.",
).transform(normalizeISBN);

const shelfSchema = z.string({ error: "Indiquez une étagère de A1 à E5." })
  .transform(shelfCode)
  .refine(Boolean, "Indiquez une étagère de A1 à E5.");

export const bookSchema = z.object({
  titre: z.string().trim().min(1, "Le titre est obligatoire.").max(220, "Titre trop long."),
  sous_titre: optionalTrimmed,
  auteur: optionalTrimmed,
  isbn: isbnSchema,
  editeur: optionalTrimmed,
  annee: z.preprocess(
    (value) => typeof value === "number" ? String(value) : value,
    optionalTrimmed.refine((value) => !value || (/^\d{4}$/.test(value) && Number(value) >= 1000 && Number(value) <= 2100),
      "L’année doit être comprise entre 1000 et 2100."),
  ),
  langue: optionalTrimmed,
  categorie: optionalTrimmed,
  tags: z.array(z.string().trim().min(1)).default([]),
  emplacement: shelfSchema,
  nb_exemplaires: z.coerce.number().int().min(1, "Minimum 1 exemplaire.").max(500, "Nombre trop élevé."),
  statut: z.enum(["disponible", "emprunte", "reserve", "perdu", "en_reparation"]).default("disponible"),
  couverture_url: optionalTrimmed.refine(
    (value) => !value || /^https?:\/\//i.test(value),
    "L'URL de couverture doit commencer par http:// ou https://.",
  ),
  resume: optionalTrimmed,
  description: optionalTrimmed,
});

export const externalBookSchema = bookSchema
  .partial()
  .extend({
    titre: z.string().trim().min(1, "Le titre est obligatoire.").max(220, "Titre trop long."),
    emplacement: shelfSchema,
  })
  .transform((book) => ({
    ...book,
    nb_exemplaires: book.nb_exemplaires || 1,
    statut: book.statut || "disponible",
  }));

export const studentSchema = z.object({
  nom: z.string().trim().min(1, "Le nom est obligatoire.").max(120, "Nom trop long."),
  prenom: z.string().trim().min(1, "Le prénom est obligatoire.").max(120, "Prénom trop long."),
  numero_etudiant: z.string().trim().regex(/^\d{4,12}$/, "Le matricule doit contenir uniquement des chiffres."),
  notes_admin: optionalTrimmed,
  champs_custom: z.any().optional(),
}).transform((student) => ({
  ...student,
  email: `${student.numero_etudiant}@etu.he2b.be`,
}));

export const loanSchema = z.object({
  livre_id: z.string().min(1, "Choisissez un livre."),
  etudiant_id: z.string().min(1, "Choisissez un étudiant."),
  date_pret: z.string().min(1, "La date de prêt est obligatoire."),
  date_retour_prevue: optionalTrimmed,
  date_rappel: optionalTrimmed,
  notes: optionalTrimmed,
}).refine(
  (loan) => !loan.date_retour_prevue || loan.date_retour_prevue >= loan.date_pret,
  { path: ["date_retour_prevue"], message: "La date de retour doit être après la date de prêt." },
).refine(
  (loan) => !loan.date_rappel || !loan.date_retour_prevue || loan.date_rappel <= loan.date_retour_prevue,
  { path: ["date_rappel"], message: "La date de rappel ne peut pas être après le retour." },
);

export function parseOrMessage(schema, value) {
  const result = schema.safeParse(value);
  if (result.success) return { data: result.data, error: "" };
  return {
    data: null,
    error: result.error.issues.map((issue) => issue.message).join(" "),
  };
}
