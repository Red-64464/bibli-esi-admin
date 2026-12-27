import PropTypes from "prop-types";
import { customFieldType } from "../lib/catalogPropTypes";
import { useNavigate } from "react-router-dom";
import { AnimatePresence } from "motion/react";
import MotionOverlay from "../components/MotionOverlay";
import { useState, useEffect, useRef, useMemo, useCallback } from "react";
import Papa from "papaparse";
import { usePermissions } from "../contexts/usePermissions";
import { readAllRows } from "../lib/readAllRows";
import { libraryDay } from "../lib/circulation";
import { supabase } from "../lib/supabase";
import { studentCustomFields } from "../lib/adminMetrics";
import { useRealtimeTables } from "../lib/realtime";
import { logActivity } from "../lib/activityLog";
import { useAuth } from "../contexts/useAuth";
import {
  Users,
  Loader2,
  UserPlus,
  Search,
  Download,
  X,
  Save,
  Pencil,
  Plus,
  Trash2,
  StickyNote,
  AlertCircle,
  Upload,
  ArrowUpDown,
} from "lucide-react";
import EtudiantCard from "../components/EtudiantCard";
import ExportModal from "../components/ExportModal";
import ConfirmModal from "../components/ConfirmModal";
import Pagination from "../components/Pagination";
import { exportCSV, exportJSON, exportExcel } from "../lib/exports";
import { useDebounce, getPretStatut } from "../lib/utils";
import { parseOrMessage, studentSchema } from "../lib/validation";
import { enqueueOfflineAction, shouldQueueWriteError } from "../lib/offlineQueue";

const INPUT_CLASS =
  "bg-white/5 border border-white/10 rounded-lg px-4 py-2.5 text-biblio-text placeholder-biblio-muted focus:outline-none focus:ring-2 focus:ring-biblio-accent w-full text-sm";

const PAGE_SIZE = 20;

function buildStudentEmail(numeroEtudiant = "") {
  const cleaned = String(numeroEtudiant).replace(/[^0-9]/g, "").trim();
  return cleaned ? `${cleaned}@etu.he2b.be` : "";
}

// Defined OUTSIDE the component so React doesn't remount it on every keystroke
function CustomFieldsEditor({ fields, onChange }) {
  const addField = () => onChange([...fields, { key: "", value: "" }]);
  const removeField = (i) => onChange(fields.filter((_, idx) => idx !== i));
  const updateField = (i, k, v) => {
    const updated = [...fields];
    updated[i] = { ...updated[i], [k]: v };
    onChange(updated);
  };
  return (
    <div className="space-y-2">
      {fields.map((f, i) => (
        <div key={i} className="grid grid-cols-[minmax(0,1fr)_auto] gap-2 items-center sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]">
          <input
            aria-label="Nom du champ personnalisé"
            value={f.key}
            onChange={(e) => updateField(i, "key", e.target.value)}
            placeholder="Clé (ex: promotion)"
            className="bg-white/5 border border-white/10 rounded-lg px-3 py-2 text-sm text-biblio-text placeholder-biblio-muted focus:outline-none focus:ring-2 focus:ring-biblio-accent min-w-0 w-full"
          />
          <input
            aria-label="Valeur du champ personnalisé"
            value={f.value}
            onChange={(e) => updateField(i, "value", e.target.value)}
            placeholder="Valeur (ex: BAC2)"
            className="bg-white/5 border border-white/10 rounded-lg px-3 py-2 text-sm text-biblio-text placeholder-biblio-muted focus:outline-none focus:ring-2 focus:ring-biblio-accent min-w-0 w-full"
          />
          <button
            type="button"
            aria-label="Supprimer le champ personnalisé"
            onClick={() => removeField(i)}
            className="text-biblio-muted hover:text-biblio-danger transition-colors grid place-items-center size-10 col-start-2 row-start-1 row-span-2 sm:col-start-3 sm:row-span-1"
          >
            <Trash2 className="w-4 h-4" />
          </button>
        </div>
      ))}
      <button
        type="button"
        onClick={addField}
        className="flex items-center gap-1.5 text-xs text-biblio-accent hover:text-biblio-accent-hover transition-colors"
      >
        <Plus className="w-3.5 h-3.5" /> Ajouter un champ
      </button>
    </div>
  );
}

// CSV import modal
function ImportCSVModal({ onClose, onImported }) {
  const fileRef = useRef(null);
  const currentFile = useRef(0);
  const [loading, setLoading] = useState(false);
  const [preview, setPreview] = useState([]);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");

  const handleFile = (e) => {
    const file = e.target.files?.[0];
    if (!file || loading) return;
    const request = ++currentFile.current;
    setError("");
    setSuccess("");
    setPreview([]);
    e.target.value = "";
    if (!/\.csv$/i.test(file.name) || !file.size || file.size > 5 * 1024 * 1024) {
      return setError("Choisissez un fichier CSV non vide de 5 Mo maximum.");
    }
    Papa.parse(file, {
      header: true,
      skipEmptyLines: "greedy",
      transformHeader: (header) => header.trim().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
        .toLowerCase().replace(/\s+/g, "_"),
      complete: (results) => {
        if (request !== currentFile.current) return;
        if (Object.keys(results.meta.renamedHeaders || {}).length) return setError("En-têtes en double dans le fichier CSV.");
        if (!["nom", "prenom", "numero_etudiant"].every((key) => results.meta.fields?.includes(key))) {
          return setError("Les colonnes nom, prenom et numero_etudiant sont obligatoires.");
        }
        if (results.errors.length) return setError("CSV illisible. Vérifiez les colonnes et le séparateur.");
        const rows = [];
        for (const [index, raw] of results.data.entries()) {
          const { data, error: validationError } = parseOrMessage(studentSchema, {
            nom: raw.nom || "",
            prenom: raw.prenom || "",
            numero_etudiant: raw.numero_etudiant || "",
            notes_admin: raw.notes_admin || raw.notes,
          });
          if (validationError) return setError(`Ligne ${index + 2} · ${validationError}`);
          rows.push(data);
        }
        if (!rows.length) return setError("Le fichier ne contient aucun étudiant.");
        setPreview(rows);
      },
      error: (err) => {
        if (request === currentFile.current) setError("Erreur de lecture : " + err.message);
      },
    });
  };

  const handleImport = async () => {
    if (loading || !preview.length) return;
    setLoading(true);
    setError("");
    try {
      const { count, error: err } = await supabase
        .from("bibli_etudiants")
        .upsert(preview, { onConflict: "numero_etudiant", ignoreDuplicates: true, count: "exact" });
      if (err) throw err;
      setSuccess(count == null ? "Nombre de fiches non confirmé. Vérifiez la liste des étudiants." :
        `${count} étudiant(s) importé(s), ${preview.length - count} doublon(s) ignoré(s).`);
      setPreview([]);
      onImported();
    } catch (err) {
      setError("Erreur lors de l'import : " + err.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <MotionOverlay className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div
        className="absolute inset-0 bg-black/60 backdrop-blur-sm"
        onClick={loading ? undefined : onClose}
      />
      <div data-motion-panel className="relative bg-biblio-card border border-white/10 rounded-2xl shadow-xl p-6 w-full max-w-2xl space-y-5 max-h-[90vh] overflow-y-auto">
        <button
          aria-label="Fermer"
          disabled={loading}
          onClick={onClose}
          className="absolute top-4 right-4 text-biblio-muted hover:text-biblio-text transition-colors"
        >
          <X className="w-5 h-5" />
        </button>

        <div className="flex items-center gap-3">
          <Upload className="w-6 h-6 text-biblio-accent" />
          <h2 className="text-lg font-semibold text-biblio-text">
            Import CSV — Étudiants
          </h2>
        </div>

        <p className="text-sm text-biblio-muted">
          Le fichier CSV doit contenir les colonnes :{" "}
          <code className="text-biblio-accent">
            nom, prenom, numero_etudiant
          </code>
          . L&apos;e-mail est créé automatiquement depuis le matricule.
        </p>

        {/* File input */}
        <div>
          <label className="flex flex-col items-center justify-center gap-3 border-2 border-dashed border-white/20 focus-within:ring-2 focus-within:ring-biblio-accent rounded-xl p-8 cursor-pointer hover:border-biblio-accent/50 transition-colors group">
            <Upload className="w-8 h-8 text-biblio-muted group-hover:text-biblio-accent transition-colors" />
            <span className="text-sm text-biblio-muted group-hover:text-biblio-text transition-colors">
              Cliquer pour sélectionner un fichier CSV
            </span>
            <input
              ref={fileRef}
              disabled={loading}
              type="file"
              accept=".csv,text/csv"
              className="sr-only"
              onChange={handleFile}
            />
          </label>
        </div>

        {error && (
          <p className="text-sm text-biblio-danger flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" /> {error}
          </p>
        )}
        {success && (
          <p className="text-sm text-biblio-success font-medium">{success}</p>
        )}

        {/* Preview */}
        {preview.length > 0 && (
          <div className="space-y-2">
            <p className="text-sm text-biblio-muted font-medium">
              Aperçu — {preview.length} ligne(s) détectée(s)
            </p>
            <div className="overflow-x-auto rounded-lg border border-white/10">
              <table className="w-full text-xs">
                <thead>
                  <tr className="bg-white/5 text-biblio-muted">
                    {["Prénom", "Nom", "Email auto", "N° étudiant"].map(
                      (h) => (
                        <th key={h} className="px-3 py-2 text-left font-medium">
                          {h}
                        </th>
                      ),
                    )}
                  </tr>
                </thead>
                <tbody>
                  {preview.slice(0, 10).map((r, i) => (
                    <tr
                      key={i}
                      className="border-t border-white/5 hover:bg-white/5"
                    >
                      <td className="px-3 py-2 text-biblio-text">
                        {r.prenom || "—"}
                      </td>
                      <td className="px-3 py-2 text-biblio-text">
                        {r.nom || "—"}
                      </td>
                      <td className="px-3 py-2 text-biblio-muted">
                        {r.email || "—"}
                      </td>
                      <td className="px-3 py-2 text-biblio-muted">
                        {r.numero_etudiant || "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {preview.length > 10 && (
                <p className="text-xs text-biblio-muted px-3 py-2">
                  … et {preview.length - 10} autre(s) ligne(s)
                </p>
              )}
            </div>
          </div>
        )}

        <div className="flex flex-wrap gap-3 justify-end pt-2">
          <button
            disabled={loading}
            onClick={onClose}
            className="px-4 py-2 rounded-lg bg-white/10 hover:bg-white/20 text-biblio-text text-sm font-medium transition-colors"
          >
            Fermer
          </button>
          {preview.length > 0 && (
            <button
              onClick={handleImport}
              disabled={loading}
              className="px-4 py-2 rounded-lg bg-biblio-accent hover:bg-biblio-accent-hover disabled:opacity-50 text-white text-sm font-medium transition-colors flex items-center gap-2"
            >
              {loading ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Upload className="w-4 h-4" />
              )}
              Importer {preview.length} étudiant(s)
            </button>
          )}
        </div>
      </div>
    </MotionOverlay>
  );
}

const emptyForm = {
  nom: "",
  prenom: "",
  numero_etudiant: "",
  notes_admin: "",
  champs_custom: [],
};

const SORT_OPTIONS = [
  { value: "nom_az", label: "Nom A–Z" },
  { value: "nom_za", label: "Nom Z–A" },
  { value: "date_inscription", label: "Date inscription" },
  { value: "nb_prets", label: "Nb prêts en cours" },
];

const FILTER_OPTIONS = [
  { value: "tous", label: "Tous" },
  { value: "en_retard", label: "En retard" },
  { value: "avec_prets", label: "Avec prêts en cours" },
  { value: "sans_prets", label: "Sans prêts" },
];

export default function Etudiants() {
  const navigate = useNavigate();
  const { session } = useAuth();
  const { can } = usePermissions();
  const lastRequest = useRef(0);
  const canReadLoans = can("prets_voir");
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [etudiants, setEtudiants] = useState([]);
  const [prets, setPrets] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [recherche, setRecherche] = useState("");
  const debouncedRecherche = useDebounce(recherche, 300);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState(emptyForm);
  const [editEtudiant, setEditEtudiant] = useState(null);
  const [editForm, setEditForm] = useState(emptyForm);
  const [editLoading, setEditLoading] = useState(false);
  const [showExportModal, setShowExportModal] = useState(false);
  const [showImportModal, setShowImportModal] = useState(false);

  // Confirm delete
  const [confirmDelete, setConfirmDelete] = useState(null); // etudiant id

  // Filter / Sort / Pagination
  const [filterMode, setFilterMode] = useState("tous");
  const [sortMode, setSortMode] = useState("nom_az");
  const [page, setPage] = useState(1);

  const fetchData = useCallback(async () => {
    const request = ++lastRequest.current;
    try {
      const [students, loans] = await Promise.all([
        readAllRows(() => supabase.from("bibli_etudiants")
          .select("id, nom, prenom, email, numero_etudiant, notes_admin, champs_custom, photo_url, date_inscription, updated_at", { count: "exact" })),
        canReadLoans ? readAllRows(() => supabase.from("bibli_prets")
          .select("id, etudiant_id, date_pret, date_retour_prevue, statut, rendu, livres:bibli_livres(titre)", { count: "exact" })
          .eq("rendu", false)) : [],
      ]);
      if (request !== lastRequest.current) return;
      setEtudiants(students);
      setPrets(loans);
      setError((message) => message.startsWith("Impossible de charger") ? "" : message);
    } catch (err) {
      if (request === lastRequest.current) setError("Impossible de charger les données : " + err.message);
    } finally {
      if (request === lastRequest.current) setLoading(false);
    }
  }, [canReadLoans]);
  useEffect(() => {
    fetchData();
    const invalidate = () => { lastRequest.current += 1; };
    return invalidate;
  }, [fetchData]);
  useRealtimeTables(canReadLoans ? ["bibli_etudiants", "bibli_prets", "bibli_livres"] : ["bibli_etudiants"], fetchData);

  // Normalise champs_custom depuis la DB (JSON object → array of {key, value})
  const parseCustomFields = raw => studentCustomFields(raw).map(([key, value]) => ({ key, value }));

  // Transforme [{ key, value }] → { key: value } pour stockage
  const serializeCustomFields = (arr) => {
    const obj = Object.create(null);
    arr.forEach(({ key, value }) => {
      const name = key.trim();
      if (!name && !value.trim()) return;
      if (!name) throw new Error("Indiquez le nom du champ personnalisé.");
      if (Object.hasOwn(obj, name)) throw new Error("Deux champs personnalisés portent le même nom.");
      obj[name] = value;
    });
    return obj;
  };

  // Un seul parcours des prêts actifs, y compris pendant le tri par nombre de prêts.
  const loansByStudent = useMemo(() => {
    const map = new Map();
    for (const loan of canReadLoans ? prets : []) {
      if (!map.has(loan.etudiant_id)) map.set(loan.etudiant_id, []);
      map.get(loan.etudiant_id).push(loan);
    }
    return map;
  }, [prets, canReadLoans]);
  const getPretsEtudiant = id => loansByStudent.get(id) || [];
  const getLivresEmpruntes = id => getPretsEtudiant(id).map(p => p.livres?.titre || "Titre inconnu");
  const hasRetard = id => getPretsEtudiant(id).some(p => getPretStatut(p) === "en_retard");
  const nbPretsEnCours = id => getPretsEtudiant(id).length;

  const handleAdd = async (e) => {
    e.preventDefault();
    if (creating || !can("etudiants_ajouter")) return;
    const id = crypto.randomUUID();
    setCreating(true);
    try {
      const { data: payload, error: validationError } = parseOrMessage(studentSchema, {
        nom: form.numero_etudiant.trim(),
        prenom: "Étudiant",
        numero_etudiant: form.numero_etudiant,
        notes_admin: form.notes_admin,
        champs_custom: serializeCustomFields(form.champs_custom),
      });
      if (validationError) {
        setError(validationError);
        return;
      }
      const { error: err } = await supabase.from("bibli_etudiants").insert({ ...payload, id }).select("id").single();
      if (err) {
        if (err.code === "23505")
          setError("Cet email ou numéro étudiant existe déjà.");
        else throw err;
        return;
      }
      await logActivity({
        action_type: "etudiant_cree",
        description: `Étudiant « ${payload.prenom} ${payload.nom} » créé`,
        user_info: session?.username || "",
      });
      setForm(emptyForm);
      setShowForm(false);
      setError("");
      await fetchData();
    } catch (err) {
      if (shouldQueueWriteError(err)) {
        const { data: payload } = parseOrMessage(studentSchema, {
          nom: form.numero_etudiant.trim(),
          prenom: "Étudiant",
          numero_etudiant: form.numero_etudiant,
          notes_admin: form.notes_admin,
          champs_custom: serializeCustomFields(form.champs_custom),
        });
        if (payload) {
          try {
            await enqueueOfflineAction({
              ownerId: session?.id, generation: session?.generation,
              type: "student:create",
              label: `Étudiant : ${payload.numero_etudiant}`,
              payload: { ...payload, id },
            });
          } catch (queueError) {
            return setError("Sauvegarde locale impossible : " + queueError.message);
          }
          setForm(emptyForm);
          setShowForm(false);
          setError("Supabase est indisponible : l'étudiant est sauvegardé localement et sera synchronisé plus tard.");
          return;
        }
      }
      setError("Erreur lors de l'ajout : " + err.message);
    } finally {
      setCreating(false);
    }
  };

  const handleDeleteConfirmed = async (id) => {
    if (deleting || !can("etudiants_supprimer")) return;
    setDeleting(true);
    setError("");
    try {
      const etudiant = etudiants.find((e) => e.id === id);
      const { error: err } = await supabase.rpc("bibli_delete_student", { student_id: id });
      if (err) throw err;
      await logActivity({
        action_type: "etudiant_supprime",
        description: `Étudiant « ${etudiant ? `${etudiant.prenom} ${etudiant.nom}` : id} » supprimé`,
        user_info: session?.username || "",
      });
      setEtudiants((prev) => prev.filter((e) => e.id !== id));
      setPrets((prev) => prev.filter((p) => p.etudiant_id !== id));
    } catch (err) {
      setError("Erreur lors de la suppression : " + err.message);
    } finally {
      setDeleting(false);
      setConfirmDelete(null);
    }
  };

  const openEdit = (etudiant) => {
    setError("");
    setEditEtudiant(etudiant);
    setEditForm({
      nom: etudiant.nom || "",
      prenom: etudiant.prenom || "",
      numero_etudiant: etudiant.numero_etudiant || "",
      notes_admin: etudiant.notes_admin || "",
      champs_custom: parseCustomFields(etudiant.champs_custom),
    });
  };

  const handleEditSave = async (e) => {
    e.preventDefault();
    if (!editEtudiant || editLoading || !can("etudiants_modifier")) return;
    setError("");
    setEditLoading(true);
    try {
      const { data: payload, error: validationError } = parseOrMessage(studentSchema, {
        nom: editForm.nom.trim(),
        prenom: editForm.prenom.trim(),
        numero_etudiant: editForm.numero_etudiant,
        notes_admin: editForm.notes_admin,
        // Une correction du nom ne doit pas écraser les champs historiques non éditables.
        ...(JSON.stringify(editForm.champs_custom) === JSON.stringify(parseCustomFields(editEtudiant.champs_custom))
          ? {} : { champs_custom: serializeCustomFields(editForm.champs_custom) }),
      });
      if (validationError) {
        setError(validationError);
        setEditLoading(false);
        return;
      }
      const { data: updated, error: err } = await supabase
        .from("bibli_etudiants")
        .update(payload)
        .eq("id", editEtudiant.id)
        .eq("updated_at", editEtudiant.updated_at)
        .select("id")
        .maybeSingle();
      if (err) throw err;
      if (!updated) throw new Error("Cette fiche a changé ou n’est plus accessible. Rouvrez-la.");
      await logActivity({
        action_type: "etudiant_modifie",
        description: `Étudiant « ${payload.prenom} ${payload.nom} » modifié`,
        user_info: session?.username || "",
      });
      setEditEtudiant(null);
      await fetchData();
    } catch (err) {
      setError("Erreur lors de la modification : " + err.message);
    } finally {
      setEditLoading(false);
    }
  };

  const handleExport = async (format) => {
    const rows = etudiants.map((e) => ({
      Prénom: e.prenom,
      Nom: e.nom,
      Email: e.email || "",
      "Numéro étudiant": e.numero_etudiant || "",
      "Date inscription": e.date_inscription
        ? new Date(e.date_inscription).toLocaleDateString("fr-FR")
        : "",
      Notes: e.notes_admin || "",
    }));
    const filename = `etudiants_${libraryDay()}`;
    if (format === "csv") exportCSV(rows, filename);
    else if (format === "excel") exportExcel(rows, filename, "Étudiants");
    else exportJSON(rows, filename);
  };

  // Filter → Sort → Paginate pipeline
  const etudiantsApresFiltre = etudiants
    .filter((e) => {
      const q = debouncedRecherche.trim().toLowerCase();
      const matchSearch =
        !q ||
        e.nom?.toLowerCase().includes(q) ||
        e.prenom?.toLowerCase().includes(q) ||
        e.email?.toLowerCase().includes(q) ||
        e.numero_etudiant?.toLowerCase().includes(q);
      if (!matchSearch) return false;

      if (!canReadLoans) return true;
      if (filterMode === "en_retard") return hasRetard(e.id);
      if (filterMode === "avec_prets") return nbPretsEnCours(e.id) > 0;
      if (filterMode === "sans_prets") return nbPretsEnCours(e.id) === 0;
      return true;
    })
    .sort((a, b) => {
      if (sortMode === "nom_az")
        return (a.nom || "").localeCompare(b.nom || "");
      if (sortMode === "nom_za")
        return (b.nom || "").localeCompare(a.nom || "");
      if (sortMode === "date_inscription")
        return (
          new Date(b.date_inscription || 0) -
          new Date(a.date_inscription || 0)
        );
      if (sortMode === "nb_prets")
        return nbPretsEnCours(b.id) - nbPretsEnCours(a.id);
      return 0;
    });

  const totalPages = Math.max(1, Math.ceil(etudiantsApresFiltre.length / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);
  const etudiantsFiltres = etudiantsApresFiltre.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);

  // Reset page when filter/search changes
  const handleFilterChange = (v) => {
    setFilterMode(v);
    setPage(1);
  };
  const handleSortChange = (v) => {
    setSortMode(v);
    setPage(1);
  };
  const handleSearchChange = (v) => {
    setRecherche(v);
    setPage(1);
  };

  // Dynamic filter badge counts
  const filterCounts = {
    tous: etudiants.length,
    en_retard: etudiants.filter((e) => hasRetard(e.id)).length,
    avec_prets: etudiants.filter((e) => nbPretsEnCours(e.id) > 0).length,
    sans_prets: etudiants.filter((e) => nbPretsEnCours(e.id) === 0).length,
  };

  return (
    <div className="space-y-6">
      {/* En-tête */}
      <div className="flex items-center justify-between flex-wrap gap-4">
        <div>
          <h1 className="text-3xl font-bold flex items-center gap-3">
            <Users className="w-8 h-8 text-biblio-accent" />
            Gestion des étudiants
          </h1>
          <p className="text-biblio-muted mt-1">
            {etudiants.length} étudiant{etudiants.length !== 1 ? "s" : ""}{" "}
            inscrit{etudiants.length !== 1 ? "s" : ""}
          </p>
        </div>
        <div className="flex gap-3 flex-wrap">
          <button
            disabled={!can("etudiants_ajouter")}
            onClick={() => setShowImportModal(true)}
            className="px-4 py-2.5 bg-white/10 hover:bg-white/20 text-biblio-text rounded-lg font-medium transition-colors flex items-center gap-2 text-sm"
          >
            <Upload className="w-4 h-4" /> Import CSV
          </button>
          <button
            disabled={loading || !etudiants.length}
            onClick={() => setShowExportModal(true)}
            className="px-4 py-2.5 bg-white/10 hover:bg-white/20 text-biblio-text rounded-lg font-medium transition-colors flex items-center gap-2 text-sm"
          >
            <Download className="w-4 h-4" /> Export
          </button>
          <button
            disabled={!can("etudiants_ajouter") || creating}
            onClick={() => setShowForm(!showForm)}
            className="px-5 py-2.5 bg-biblio-accent hover:bg-biblio-accent-hover text-white rounded-lg font-medium transition-colors flex items-center gap-2"
          >
            <UserPlus className="w-5 h-5" />
            Ajouter un étudiant
          </button>
        </div>
      </div>

      {/* Formulaire d'ajout */}
      {showForm && can("etudiants_ajouter") && (
        <form
          data-motion-reveal
          onSubmit={handleAdd}
          className="bg-biblio-card rounded-xl border border-white/10 p-6 space-y-5"
        >
          <h2 className="text-lg font-semibold">Nouvel étudiant</h2>
          <div>
            <label htmlFor="student-id" className="text-xs font-medium text-biblio-muted block mb-1">
              Matricule *
            </label>
            <input
              id="student-id"
              disabled={creating}
              required
              inputMode="numeric"
              pattern="[0-9]{4,12}"
              value={form.numero_etudiant}
              onChange={(e) => setForm({ ...form, numero_etudiant: e.target.value })}
              placeholder="Ex. 64464"
              className={INPUT_CLASS}
            />
            <p className="mt-2 text-xs text-biblio-muted">
              L&apos;identité technique et l&apos;e-mail sont générés automatiquement.
            </p>
          </div>
          <div className="flex flex-wrap gap-3">
            <button
              type="submit"
              disabled={creating}
              className="px-5 py-2.5 bg-biblio-success hover:bg-biblio-success/80 text-white rounded-lg font-medium transition-colors"
            >
              Enregistrer
            </button>
            <button
              type="button"
              disabled={creating}
              onClick={() => setShowForm(false)}
              className="px-5 py-2.5 bg-white/10 hover:bg-white/20 text-biblio-text rounded-lg font-medium transition-colors"
            >
              Annuler
            </button>
          </div>
        </form>
      )}

      {error && !editEtudiant && (
        <div className="bg-biblio-danger/10 text-biblio-danger p-4 rounded-lg text-sm flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          {error}
        </div>
      )}

      {/* Recherche */}
      <div className="relative">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-biblio-muted" />
        <input
          type="text"
          aria-label="Rechercher un étudiant"
          value={recherche}
          onChange={(e) => handleSearchChange(e.target.value)}
          placeholder="Rechercher un étudiant (nom, prénom, email, numéro)…"
          className="w-full bg-biblio-card border border-white/10 rounded-lg pl-10 pr-4 py-3 text-biblio-text placeholder-biblio-muted focus:outline-none focus:ring-2 focus:ring-biblio-accent"
        />
      </div>

      {/* Filter bar + Sort */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        {/* Filter tabs */}
        <div className="flex flex-wrap gap-2">
          {FILTER_OPTIONS.filter(opt => canReadLoans || opt.value === "tous").map((opt) => (
            <button
              key={opt.value}
              aria-pressed={filterMode === opt.value}
              onClick={() => handleFilterChange(opt.value)}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors flex items-center gap-1.5 ${
                filterMode === opt.value
                  ? "bg-biblio-accent text-white"
                  : "bg-white/5 hover:bg-white/10 text-biblio-muted hover:text-biblio-text"
              }`}
            >
              {opt.label}
              <span
                className={`px-1.5 py-0.5 rounded-full text-[10px] font-semibold ${
                  filterMode === opt.value
                    ? "ring-1 ring-current/50 text-inherit"
                    : "bg-white/10 text-biblio-muted"
                }`}
              >
                {filterCounts[opt.value]}
              </span>
            </button>
          ))}
        </div>

        {/* Sort select */}
        <div className="flex items-center gap-2">
          <ArrowUpDown className="w-4 h-4 text-biblio-muted shrink-0" />
          <select
            aria-label="Trier les étudiants"
            value={sortMode}
            onChange={(e) => handleSortChange(e.target.value)}
            className="bg-white/5 border border-white/10 rounded-lg px-3 py-1.5 text-sm text-biblio-text focus:outline-none focus:ring-2 focus:ring-biblio-accent"
          >
            {SORT_OPTIONS.filter(opt => canReadLoans || opt.value !== "nb_prets").map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Liste */}
      {loading ? (
        <div className="flex justify-center py-12">
          <Loader2 className="w-8 h-8 animate-spin text-biblio-accent" />
        </div>
      ) : etudiantsFiltres.length === 0 ? (
        <div className="text-center py-12 text-biblio-muted">
          {debouncedRecherche || filterMode !== "tous"
            ? "Aucun étudiant trouvé."
            : "Aucun étudiant inscrit. Ajoutez-en un !"}
        </div>
      ) : (
        <>
          <div data-motion-results key={etudiantsFiltres.map(({ id }) => id).join("|")} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
            {etudiantsFiltres.map((etudiant) => (
              <EtudiantCard
                key={etudiant.id}
                etudiant={etudiant}
                livresEmpruntes={getLivresEmpruntes(etudiant.id)}
                hasRetard={hasRetard(etudiant.id)}
                onDelete={can("etudiants_supprimer") ? setConfirmDelete : undefined}
                onEdit={can("etudiants_modifier") ? openEdit : undefined}
                onNouveauPret={can("prets_creer") && can("prets_voir") ? (student) => navigate("/prets", { state: { etudiantId: student.id } }) : undefined}
              />
            ))}
          </div>

          {/* Pagination */}
          <Pagination
            page={currentPage}
            totalPages={totalPages}
            onPage={setPage}
          />
        </>
      )}

      {/* Modal édition étudiant */}
      <AnimatePresence>{editEtudiant && (
        <MotionOverlay className="fixed inset-0 z-50 flex items-start justify-center bg-black/70 backdrop-blur-sm overflow-y-auto py-8 px-4">
          <div data-motion-panel className="bg-biblio-card rounded-2xl border border-white/10 w-full max-w-xl shadow-2xl">
            <div className="flex items-center justify-between px-6 py-5 border-b border-white/10">
              <h2 className="text-lg font-semibold flex items-center gap-2">
                <Pencil className="w-5 h-5 text-biblio-accent" /> Modifier
                l&apos;étudiant
              </h2>
              <button
                aria-label="Fermer"
                disabled={editLoading}
                onClick={() => setEditEtudiant(null)}
                className="text-biblio-muted hover:text-biblio-text"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleEditSave} className="p-4 sm:p-6">
              <fieldset disabled={editLoading} className="space-y-5 min-w-0">
              {error && <p role="alert" className="text-sm text-biblio-danger">{error}</p>}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="student-edit-first" className="text-xs font-medium text-biblio-muted block mb-1">
                    Prénom *
                  </label>
                  <input
                    id="student-edit-first"
                    required
                    value={editForm.prenom}
                    onChange={(e) =>
                      setEditForm({ ...editForm, prenom: e.target.value })
                    }
                    placeholder="Prénom"
                    className={INPUT_CLASS}
                  />
                </div>
                <div>
                  <label htmlFor="student-edit-last" className="text-xs font-medium text-biblio-muted block mb-1">
                    Nom *
                  </label>
                  <input
                    id="student-edit-last"
                    required
                    value={editForm.nom}
                    onChange={(e) =>
                      setEditForm({ ...editForm, nom: e.target.value })
                    }
                    placeholder="Nom"
                    className={INPUT_CLASS}
                  />
                </div>
                <div>
                  <label htmlFor="student-edit-id" className="text-xs font-medium text-biblio-muted block mb-1">
                    Numéro étudiant
                  </label>
                  <input
                    id="student-edit-id"
                    required
                    inputMode="numeric"
                    pattern="[0-9]{4,12}"
                    value={editForm.numero_etudiant}
                    onChange={(e) =>
                      setEditForm({
                        ...editForm,
                        numero_etudiant: e.target.value,
                      })
                    }
                    className={INPUT_CLASS}
                  />
                </div>
                <div>
                  <p className="text-xs font-medium text-biblio-muted block mb-1">
                    Email automatique
                  </p>
                  <div className={`${INPUT_CLASS} bg-white/3 text-biblio-muted [overflow-wrap:anywhere]`}>
                    {buildStudentEmail(editForm.numero_etudiant) || "matricule@etu.he2b.be"}
                  </div>
                </div>
                <div className="sm:col-span-2">
                  <label htmlFor="student-notes" className="text-xs font-medium text-biblio-muted block mb-1 flex items-center gap-1">
                    <StickyNote className="w-3 h-3" /> Notes administrateur
                  </label>
                  <textarea
                    id="student-notes"
                    rows={2}
                    value={editForm.notes_admin}
                    onChange={(e) =>
                      setEditForm({ ...editForm, notes_admin: e.target.value })
                    }
                    className={INPUT_CLASS + " resize-none"}
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="text-xs font-medium text-biblio-muted block mb-2">
                    Champs personnalisés
                  </label>
                  <CustomFieldsEditor
                    fields={editForm.champs_custom}
                    onChange={(v) =>
                      setEditForm({ ...editForm, champs_custom: v })
                    }
                  />
                </div>
              </div>
              <div className="flex flex-wrap gap-3 pt-2">
                <button
                  type="submit"
                  disabled={editLoading}
                  className="flex-1 py-2.5 bg-biblio-accent hover:bg-biblio-accent-hover disabled:opacity-50 text-white rounded-lg font-medium transition-colors flex items-center justify-center gap-2"
                >
                  {editLoading ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Save className="w-4 h-4" />
                  )}
                  Enregistrer
                </button>
                <button
                  type="button"
                  onClick={() => setEditEtudiant(null)}
                  className="px-6 py-2.5 bg-white/10 hover:bg-white/20 text-biblio-text rounded-lg font-medium transition-colors"
                >
                  Annuler
                </button>
              </div>
              </fieldset>
            </form>
          </div>
        </MotionOverlay>
      )}</AnimatePresence>

      {/* Confirm delete modal */}
      <AnimatePresence>
        {confirmDelete !== null && (
          <ConfirmModal
            title="Supprimer l'étudiant"
            message="Supprimer définitivement cette fiche et son historique de prêts, de réservations et d’amendes ? Les prêts et réservations en cours ou les amendes impayées bloquent la suppression."
            danger
            onConfirm={() => handleDeleteConfirmed(confirmDelete)}
            onCancel={() => !deleting && setConfirmDelete(null)}
          />
        )}
      </AnimatePresence>

      <AnimatePresence>
        {showExportModal && (
          <ExportModal
            title="Exporter les étudiants"
            onClose={() => setShowExportModal(false)}
            onExport={handleExport}
          />
        )}
      </AnimatePresence>

      <AnimatePresence>
        {showImportModal && can("etudiants_ajouter") && (
          <ImportCSVModal
            onClose={() => setShowImportModal(false)}
            onImported={() => {
              fetchData();
            }}
          />
        )}
      </AnimatePresence>
    </div>
  );
}

if (import.meta.env.DEV) {
  CustomFieldsEditor.propTypes = {
    fields: PropTypes.arrayOf(customFieldType).isRequired,
    onChange: PropTypes.func.isRequired,
  };
  ImportCSVModal.propTypes = {
    onClose: PropTypes.func.isRequired,
    onImported: PropTypes.func.isRequired,
  };
}
