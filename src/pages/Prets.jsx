import { AnimatePresence } from "motion/react";
import MotionOverlay from "../components/MotionOverlay";
import { useState, useEffect, useMemo, useRef } from "react";
import { useLocation, useSearchParams } from "react-router-dom";
import { usePermissions } from "../contexts/usePermissions";
import { readAllRows } from "../lib/readAllRows";
import { readScannedBook } from "../lib/bookScan";
import { bookOptionLabel, createBookMatcher } from "../lib/loanBooks";
import { getSettings } from "../lib/settings";
import { useLibraryDay } from "../lib/adminMetricsClock";
import { loanDates, updateLoanDates } from "../lib/circulation";
import { supabase } from "../lib/supabase";
import { logActivity } from "../lib/activityLog";
import { useAuth } from "../contexts/useAuth";
import { getPretStatut, useDebounce, formatDate } from "../lib/utils";
import { sendEmail, buildLoanConfirmationEmail } from "../lib/email";
import { useRealtimeTables } from "../lib/realtime";
import {
  ArrowLeftRight,
  Camera,
  Loader2,
  Plus,
  Download,
  AlertCircle,
  Search,
  Save,
  X,
} from "lucide-react";
import PretRow, { PretCard } from "../components/PretRow";
import PretDetailModal from "../components/PretDetailModal";
import ExportModal from "../components/ExportModal";
import ConfirmModal from "../components/ConfirmModal";
import ISBNScanner from "../components/ISBNScanner";
import Pagination from "../components/Pagination";
import { exportCSV, exportJSON, exportExcel } from "../lib/exports";
import { loanSchema, parseOrMessage } from "../lib/validation";
import { enqueueOfflineAction, shouldQueueWriteError } from "../lib/offlineQueue";

const INPUT_CLASS =
  "bg-white/5 border border-white/10 rounded-lg px-4 py-3 text-biblio-text placeholder-biblio-muted focus:outline-none focus:ring-2 focus:ring-biblio-accent";

const PAGE_SIZE = 25;

const EMPTY_ROWS = [];
const BLANK_LOAN = { livre_id: "", etudiant_id: "", notes: "" };

async function loadLoans(signal) {
  const rows = await readAllRows(() => supabase.from("bibli_prets")
    .select("*, livres:bibli_livres(titre, isbn, auteur, editeur, annee, categorie, couverture_url, langue, emplacement), etudiants:bibli_etudiants(nom, prenom, email, numero_etudiant)", { count: "exact" })
    .abortSignal(signal));
  return rows.sort((a, b) => b.date_pret.localeCompare(a.date_pret) || b.created_at.localeCompare(a.created_at));
}

async function loadAvailableBooks(signal) {
  const rows = await readAllRows(() => supabase.from("bibli_livres")
    .select("id, titre, isbn, emplacement", { count: "exact" }).eq("disponible", true)
    .abortSignal(signal));
  return rows.sort((a, b) => a.titre.localeCompare(b.titre, "fr"));
}

async function loadStudents(signal) {
  const rows = await readAllRows(() => supabase.from("bibli_etudiants")
    .select("id, nom, prenom, email, numero_etudiant", { count: "exact" })
    .abortSignal(signal));
  return rows.sort((a, b) => a.nom.localeCompare(b.nom, "fr"));
}

// Les listes du formulaire sont chargées à l’ouverture. Une nouvelle lecture
// d’une table annule seulement la requête précédente de cette même table.
function useLoanData(load, revision, enabled = true) {
  const [result, setResult] = useState({});
  useEffect(() => {
    if (!enabled) {
      setResult({});
      return;
    }
    const controller = new AbortController();
    load(controller.signal).then(data => {
      if (!controller.signal.aborted) setResult({ data, revision });
    }).catch(() => {
      if (!controller.signal.aborted) setResult(old => ({ ...old, failed: true }));
    });
    return () => controller.abort();
  }, [load, revision, enabled]);
  return result;
}

export default function Prets() {
  const { session } = useAuth();
  const { can } = usePermissions();
  const canCreate = can("prets_creer");
  const canEdit = can("prets_retourner");
  const writing = useRef(false);
  const [revision, setRevision] = useState({ loans: 0, books: 0, students: 0, prefs: 0 });
  const [returning, setReturning] = useState(false);
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const [error, setError] = useState("");
  const [showForm, setShowForm] = useState(false);
  const [creating, setCreating] = useState(false);
  const [filtre, setFiltre] = useState("en_cours");
  const [showExportModal, setShowExportModal] = useState(false);
  const [searchInput, setSearchInput] = useState("");
  const search = useDebounce(searchInput, 300);
  const [page, setPage] = useState(1);
  const [confirmReturn, setConfirmReturn] = useState(null); // {pretId, livreId}
  const [viewPretId, setViewPretId] = useState("");
  const [scanMode, setScanMode] = useState("");
  const [studentSearch, setStudentSearch] = useState("");
  const [editPret, setEditPret] = useState(null);
  const [editForm, setEditForm] = useState(null);
  const [editLoading, setEditLoading] = useState(false);

  const needChoices = (showForm && canCreate) || (Boolean(editPret) && canEdit);
  const loans = useLoanData(loadLoans, revision.loans);
  const choices = useLoanData(loadAvailableBooks, revision.books, needChoices);
  const students = useLoanData(loadStudents, revision.students, needChoices);
  const prefs = useLoanData(getSettings, revision.prefs, canCreate || canEdit);
  const settings = prefs.data;
  const prets = loans.data || EMPTY_ROWS;
  const livres = choices.data || EMPTY_ROWS;
  const etudiants = students.data || EMPTY_ROWS;
  const loading = !loans.data && !loans.failed;
  const optionsReady = Boolean(settings && choices.data && students.data && !students.failed && !choices.failed && !prefs.failed);
  const loadError = loans.failed || prefs.failed || choices.failed || students.failed;
  const viewPret = viewPretId && prets.find(pret => pret.id === viewPretId);

  const today = useLibraryDay();
  const [form, setForm] = useState(BLANK_LOAN);
  const dates = loanDates(settings || {}, today);
  const newLoan = { ...dates, ...form };

  const refresh = (changed) => {
    const includes = table => !changed || changed.has(table);
    const books = includes("bibli_livres");
    const studentsChanged = includes("bibli_etudiants");
    setRevision(current => ({
      // Les prêts intègrent le titre et le nom de l’emprunteur.
      loans: current.loans + Number(books || studentsChanged || includes("bibli_prets")),
      books: current.books + Number(books),
      students: current.students + Number(studentsChanged),
      prefs: current.prefs + Number(includes("bibli_settings")),
    }));
  };

  useRealtimeTables(["bibli_prets", "bibli_livres", "bibli_etudiants", "bibli_settings"], refresh);

  // Les raccourcis du tableau de bord et de la recherche peuvent changer
  // les paramètres sans que le routeur remonte la page des prêts.
  useEffect(() => {
    const status = searchParams.get("statut");
    setFiltre(["en_cours", "en_retard", "historique", "tous"].includes(status) ? status : "en_cours");
    setSearchInput(searchParams.get("q") || "");
    setPage(1);
    const requested = searchParams.get("pret") || "";
    setConfirmReturn(null);
    setShowExportModal(false);
    setViewPretId(/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(requested) ? requested.toLowerCase() : "");
    setScanMode("");
    setShowForm(false);
    setEditPret(null);
    setEditForm(null);
    setStudentSearch("");
    setForm(BLANK_LOAN);
    setError("");
  }, [searchParams, location.key]);

  useEffect(() => {
    const { livreId, etudiantId } = location.state || {};
    if (!canCreate || (!livreId && !etudiantId)) return;
    setForm({ ...BLANK_LOAN, livre_id: livreId || "", etudiant_id: etudiantId || "" });
    setShowForm(true);
  }, [location.key, location.state, canCreate]);

  // Reset page quand filtre ou search change
  useEffect(() => {
    setPage(1);
  }, [filtre, search]);

  const filteredEtudiantsForForm = useMemo(() => {
    const q = studentSearch.trim().toLowerCase();
    if (!q) return etudiants;
    return etudiants.filter(etudiant =>
      etudiant.id === form.etudiant_id || etudiant.id === editForm?.etudiant_id ||
      etudiant.numero_etudiant?.toLowerCase().includes(q) ||
      etudiant.email?.toLowerCase().includes(q) ||
      `${etudiant.prenom || ""} ${etudiant.nom || ""}`.toLowerCase().includes(q)
    );
  }, [etudiants, studentSearch, form.etudiant_id, editForm?.etudiant_id]);

  const openEditPret = (pret) => {
    if (!canEdit || writing.current) return;
    setError("");
    setEditPret(pret);
    setStudentSearch("");
    setEditForm({
      livre_id: pret.livre_id || "",
      etudiant_id: pret.etudiant_id || "",
      date_pret: pret.date_pret || today,
      date_retour_prevue: pret.date_retour_prevue || "",
      date_rappel: pret.date_rappel || "",
      notes: pret.notes || "",
    });
  };

  const handleCreatePret = async (e) => {
    e.preventDefault();
    if (!canCreate || !settings || !optionsReady || !form.livre_id || !form.etudiant_id || writing.current) return;
    if (!livres.some(book => book.id === form.livre_id) || !etudiants.some(student => student.id === form.etudiant_id)) {
      return setError("Le livre ou l’étudiant ne peut plus être sélectionné. Vérifiez le formulaire.");
    }
    const { data: validatedLoan, error: validationError } = parseOrMessage(loanSchema, newLoan);
    if (validationError) return setError(validationError);
    const payload = { ...validatedLoan, id: crypto.randomUUID() };
    writing.current = true;
    setCreating(true);
    try {
      const { error: insertError } = await supabase.from("bibli_prets").insert(payload).select("id").single();
      if (insertError) throw insertError;
    } catch (err) {
      if (!shouldQueueWriteError(err)) {
        writing.current = false;
        setCreating(false);
        return setError("Erreur lors du prêt : " + err.message);
      }
      try {
        await enqueueOfflineAction({
          ownerId: session?.id, generation: session?.generation,
          type: "loan:create",
          label: `Prêt : ${livres.find((l) => l.id === payload.livre_id)?.titre || "livre"}`,
          payload,
        });
        setShowForm(false);
        setForm(BLANK_LOAN);
        setStudentSearch("");
        setError("Prêt enregistré sur cet appareil. La disponibilité sera vérifiée à la synchronisation.");
      } catch (queueError) {
        setError("Sauvegarde locale impossible : " + queueError.message);
      } finally {
        writing.current = false;
        setCreating(false);
      }
      return;
    }

    try {
      setError("");

      // Journaliser l'activité
      const livreNom =
        livres.find((l) => l.id === validatedLoan.livre_id)?.titre || validatedLoan.livre_id;
      const etudNom = etudiants.find((e) => e.id === validatedLoan.etudiant_id);
      await logActivity({
        action_type: "pret_cree",
        description: `${etudNom ? `${etudNom.prenom} ${etudNom.nom}` : "Étudiant"} a emprunté « ${livreNom} »`,
        user_info: session?.username || "",
      });

      // Envoyer email de confirmation si l'étudiant a un email
      if (etudNom?.email && can("notifications")) {
        const { subject, text, titre: t, dateRetour: dr, templateType } = buildLoanConfirmationEmail({
          prenom: etudNom.prenom,
          nom: etudNom.nom,
          titre: livreNom,
          datePret: validatedLoan.date_pret,
          dateRetour: validatedLoan.date_retour_prevue,
        });
        void sendEmail({ identity: { ownerId: session.id, generation: session.generation }, to: etudNom.email, toName: `${etudNom.prenom} ${etudNom.nom}`, subject, text, titre: t, dateRetour: dr, templateType })
          .catch(err => setError(err.uncertain
            ? "Prêt enregistré. E-mail de confirmation peut-être déjà envoyé. Vérifiez la réception avant de réessayer."
            : "Prêt enregistré. L’e-mail de confirmation n’a pas pu être envoyé."));
      }

      setShowForm(false);
      setForm(BLANK_LOAN);
      setStudentSearch("");
      refresh(new Set(["bibli_prets", "bibli_livres"]));
    } finally {
      writing.current = false;
      setCreating(false);
    }
  };

  const handleEditPretSave = async (e) => {
    e.preventDefault();
    if (!canEdit || !optionsReady || writing.current || !editPret || !editForm?.livre_id || !editForm?.etudiant_id) return;
    if (!editPret.updated_at) return setError("Actualisez les prêts avant de modifier cette fiche.");
    if ((editForm.livre_id !== editPret.livre_id && !livres.some(book => book.id === editForm.livre_id))
      || !etudiants.some(student => student.id === editForm.etudiant_id)) {
      return setError("Le livre ou l’étudiant ne peut plus être sélectionné. Vérifiez le formulaire.");
    }
    writing.current = true;
    setEditLoading(true);
    setError("");
    try {
      const { data: validatedLoan, error: validationError } = parseOrMessage(loanSchema, editForm);
      if (validationError) {
        setError(validationError);
        return;
      }
      const newLivreId = validatedLoan.livre_id;
      const { data: updated, error: updateError } = await supabase
        .from("bibli_prets")
        .update(editPret.rendu ? validatedLoan : { ...validatedLoan, statut: "en_cours" })
        .eq("id", editPret.id)
        .eq("updated_at", editPret.updated_at)
        .select("id")
        .maybeSingle();
      if (updateError) throw updateError;
      if (!updated) throw new Error("Ce prêt a changé ou vous n’avez pas les droits nécessaires. Rouvrez sa fiche.");

      const livreNom = livres.find((l) => l.id === newLivreId)?.titre || editPret.livres?.titre || editPret.bibli_livres?.titre || "Livre";
      const etudiant = etudiants.find((item) => item.id === validatedLoan.etudiant_id);
      await logActivity({
        action_type: "pret_modifie",
        description: `Prêt « ${livreNom} » modifié${etudiant ? ` pour ${etudiant.prenom} ${etudiant.nom}` : ""}`,
        user_info: session?.username || "",
      });

      setEditPret(null);
      setEditForm(null);
      refresh(new Set(["bibli_prets", "bibli_livres"]));
    } catch (err) {
      setError("Erreur lors de la modification du prêt : " + err.message);
    } finally {
      writing.current = false;
      setEditLoading(false);
    }
  };

  const handleReturn = (pretId, livreId) => {
    if (!canEdit || writing.current) return;
    const updatedAt = prets.find(p => p.id === pretId)?.updated_at;
    if (!updatedAt) return setError("Actualisez les prêts avant de confirmer ce retour.");
    setConfirmReturn({ pretId, livreId, updatedAt });
  };

  const doReturn = async (pretId) => {
    if (writing.current || !canEdit || !confirmReturn?.updatedAt) return;
    writing.current = true;
    setReturning(true);
    setError("");
    try {
      const { data: returned, error: err1 } = await supabase
        .from("bibli_prets")
        .update({
          rendu: true,
          date_retour: new Date().toISOString(),
          statut: "retourné",
        })
        .eq("id", pretId)
        .eq("rendu", false)
        .eq("updated_at", confirmReturn.updatedAt)
        .select("id")
        .maybeSingle();
      if (err1) throw err1;
      if (!returned) throw new Error("Prêt déjà rendu, modifié ou inaccessible. Vérifiez sa fiche.");
      // Journaliser le retour
      const pret = prets.find((p) => p.id === pretId);
      await logActivity({
        action_type: "pret_retourne",
        description: `Livre « ${(pret?.livres ?? pret?.bibli_livres)?.titre || "—"} » retourné${(pret?.etudiants ?? pret?.bibli_etudiants) ? ` par ${(pret.etudiants ?? pret.bibli_etudiants).prenom} ${(pret.etudiants ?? pret.bibli_etudiants).nom}` : ""}`,
        user_info: session?.username || "",
      });

      refresh(new Set(["bibli_prets", "bibli_livres"]));
    } catch (err) {
      setError("Erreur lors du retour : " + err.message);
    } finally {
      writing.current = false;
      setReturning(false);
      setConfirmReturn(null);
    }
  };

  const handleExport = async (format) => {
    if (!exportReady) throw new Error("Vérifiez la liste des prêts avant de l’exporter.");
    const rows = pretsFiltres.map((p) => ({
      Livre: (p.livres ?? p.bibli_livres)?.titre || "",
      ISBN: (p.livres ?? p.bibli_livres)?.isbn || "",
      Étudiant: (p.etudiants ?? p.bibli_etudiants) ? `${(p.etudiants ?? p.bibli_etudiants).prenom} ${(p.etudiants ?? p.bibli_etudiants).nom}` : "",
      Email: (p.etudiants ?? p.bibli_etudiants)?.email || "",
      "Date de prêt": formatDate(p.date_pret),
      "Retour prévu": formatDate(p.date_retour_prevue),
      Rappel: formatDate(p.date_rappel),
      Statut: getPretStatut(p, today),
      Notes: p.notes || "",
    }));
    const filename = `prets_${today}`;
    if (format === "csv") exportCSV(rows, filename);
    else if (format === "excel") exportExcel(rows, filename, "Prêts");
    else exportJSON(rows, filename);
  };

  const handleScan = async (raw, signal) => {
    if (!canCreate || !showForm || !optionsReady) return "Vérifiez les données du prêt avant de continuer.";
    if (scanMode === "isbn") {
      const book = await readScannedBook(supabase, raw, { forLoan: true, signal });
      if (signal.aborted) return;
      if (!book) {
        setForm(current => ({ ...current, livre_id: "" }));
        return "Aucun exemplaire disponible pour ce code dans la bibliothèque.";
      }
      if (!livres.some(item => item.id === book.id)) {
        setRevision(current => ({ ...current, books: current.books + 1 }));
      }
      setForm(current => ({ ...current, livre_id: book.id }));
    } else {
      const code = raw.trim();
      const matches = etudiants.filter(student =>
        student.numero_etudiant === code || student.email === code || student.id === code);
      if (matches.length !== 1) {
        setForm(current => ({ ...current, etudiant_id: "" }));
        return "Carte absente ou ambiguë. Vérifiez le matricule de l’étudiant.";
      }
      setStudentSearch("");
      setForm(current => ({ ...current, etudiant_id: matches[0].id }));
    }
    setError("");
    setScanMode("");
  };

  const q = search.trim().toLowerCase();
  const { pretsFiltres, pretsEnRetardCount, activeCount } = useMemo(() => {
    const matchesBook = createBookMatcher(q);
    let pretsEnRetardCount = 0;
    let activeCount = 0;
    const pretsFiltres = prets.filter(p => {
      const status = getPretStatut(p, today);
      if (status === "en_retard") pretsEnRetardCount++;
      if (status === "en_cours" || status === "en_retard") activeCount++;
      if (filtre === "historique" ? status !== "retourné" : filtre !== "tous" && status !== filtre) return false;
      if (!q || matchesBook(p.livres ?? p.bibli_livres)) return true;
      const student = p.etudiants ?? p.bibli_etudiants;
      return student && [student.prenom, student.nom, student.email, student.numero_etudiant]
        .filter(Boolean).join(" ").toLowerCase().includes(q);
    });
    return { pretsFiltres, pretsEnRetardCount, activeCount };
  }, [q, prets, filtre, today]);

  const exportReady = !loans.failed && loans.revision === revision.loans && searchInput === search && pretsFiltres.length > 0;
  const totalPages = Math.max(1, Math.ceil(pretsFiltres.length / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);
  const pretsPaged = pretsFiltres.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);
  const editBookOptions = editPret && !livres.some((livre) => livre.id === editPret.livre_id)
    ? [
        {
          id: editPret.livre_id,
          titre: (editPret.livres ?? editPret.bibli_livres)?.titre || "Livre actuel",
          isbn: (editPret.livres ?? editPret.bibli_livres)?.isbn || "",
          emplacement: (editPret.livres ?? editPret.bibli_livres)?.emplacement,
        },
        ...livres,
      ]
    : livres;

  return (
    <div className="space-y-6">
      {/* En-tête */}
      <div className="flex items-center justify-between flex-wrap gap-4">
        <div>
          <h1 className="text-3xl font-bold flex items-center gap-3">
            <ArrowLeftRight className="w-8 h-8 text-biblio-accent" />
            Gestion des prêts
          </h1>
          <p className="text-biblio-muted mt-1">
            {loading ? "Chargement des prêts…" : loans.failed ? "Décompte indisponible" :
              `${activeCount} prêt${activeCount !== 1 ? "s" : ""} en cours`}
            {!loans.failed && pretsEnRetardCount > 0 && (
              <span className="ml-2 text-xs px-2 py-0.5 rounded-full bg-biblio-danger/20 text-biblio-danger font-medium">
                {pretsEnRetardCount} en retard
              </span>
            )}
          </p>
        </div>
        <div className="flex gap-3">
          <button
            disabled={!exportReady}
            onClick={() => setShowExportModal(true)}
            className="px-4 py-2.5 bg-white/10 hover:bg-white/20 text-biblio-text rounded-lg font-medium transition-colors flex items-center gap-2 text-sm"
          >
            <Download className="w-4 h-4" /> Export
          </button>
          <button
            disabled={!canCreate || creating || !settings || prefs.failed}
            onClick={() => setShowForm(!showForm)}
            className="px-5 py-2.5 bg-biblio-accent hover:bg-biblio-accent-hover text-white rounded-lg font-medium transition-colors flex items-center gap-2"
          >
            <Plus className="w-5 h-5" /> Nouveau prêt
          </button>
        </div>
      </div>

      {loadError && !editPret && (
        <p role="alert" className="text-sm text-biblio-danger">
          Certaines données sont indisponibles. {loans.failed && loans.data && "La liste affichée date du dernier chargement réussi. "}
          <button type="button" className="underline" onClick={() => refresh()}>Réessayer</button>
        </p>
      )}
      {viewPretId && !loading && !loans.failed && !viewPret && (
        <p role="alert" className="text-sm text-biblio-danger">
          Ce prêt est introuvable ou inaccessible. <button type="button" className="underline" onClick={() => setViewPretId("")}>Fermer</button>
        </p>
      )}
      {/* Formulaire nouveau prêt */}
      {showForm && canCreate && settings && (
        <form
          onSubmit={handleCreatePret}
          className="bg-biblio-card rounded-xl border border-white/10 p-6 space-y-5"
        >
          <h2 className="text-lg font-semibold">Nouveau prêt</h2>
          {!optionsReady && !loadError && <p role="status" className="text-sm text-biblio-muted">Chargement des livres et étudiants…</p>}
          <fieldset disabled={creating || !optionsReady} className="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="min-w-0">
              <label htmlFor="loan-book" className="text-xs font-medium text-biblio-muted block mb-1">
                Livre disponible *
              </label>
              <select
                id="loan-book"
                name="livre_id"
                value={form.livre_id}
                onChange={(e) => setForm({ ...form, livre_id: e.target.value })}
                required
                className={INPUT_CLASS + " w-full"}
                style={{ colorScheme: "dark" }}
              >
                <option value="">-- Choisir un livre --</option>
                {livres.map((l) => (
                  <option key={l.id} value={l.id}>
                    {bookOptionLabel(l)}
                  </option>
                ))}
              </select>
              <button type="button" onClick={() => setScanMode("isbn")}
                className="mt-2 inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-lg bg-biblio-accent/20 px-3 py-2 text-sm font-medium text-biblio-accent hover:bg-biblio-accent/30">
                <Camera className="h-4 w-4" aria-hidden="true" /> Scanner un livre
              </button>
              {optionsReady && form.livre_id && !livres.some(book => book.id === form.livre_id) && (
                <p role="alert" className="mt-2 text-sm text-biblio-danger">Ce livre n’est plus disponible. Choisissez un autre exemplaire.</p>
              )}
            </div>
            <div className="min-w-0">
              <label htmlFor="loan-student-search" className="text-xs font-medium text-biblio-muted block mb-1">
                Étudiant *
              </label>
              <input
                id="loan-student-search"
                type="search"
                value={studentSearch}
                onChange={(e) => setStudentSearch(e.target.value)}
                placeholder="Matricule, nom ou prénom"
                className={INPUT_CLASS + " w-full mb-2"}
              />
              <div className="flex flex-col gap-2 xl:flex-row">
                <select
                  aria-label="Étudiant à sélectionner"
                  value={form.etudiant_id}
                  onChange={(e) =>
                    setForm({ ...form, etudiant_id: e.target.value })
                  }
                  required
                  className={INPUT_CLASS + " w-full min-w-0 xl:flex-1"}
                  style={{ colorScheme: "dark" }}
                >
                  <option value="">-- Choisir un étudiant --</option>
                  {filteredEtudiantsForForm.map((e) => (
                    <option key={e.id} value={e.id}>
                      {e.prenom} {e.nom}{e.nom !== e.numero_etudiant ? ` (${e.numero_etudiant || "sans numéro"})` : ""}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => setScanMode("qr")}
                  className="min-h-11 px-3 py-2 bg-biblio-accent/20 text-biblio-accent rounded-lg hover:bg-biblio-accent/30 transition-colors text-sm font-medium whitespace-nowrap"
                >
                  Scanner carte
                </button>
              </div>
            </div>
            <div>
              <label htmlFor="loan-start" className="text-xs font-medium text-biblio-muted block mb-1">
                Date du prêt
              </label>
              <input
                id="loan-start"
                type="date"
                value={newLoan.date_pret}
                max={today}
                required
                onChange={(e) =>
                  setForm(updateLoanDates(newLoan, "date_pret", e.target.value, settings))
                }
                className={INPUT_CLASS + " w-full"}
              />
            </div>
            <div>
              <label htmlFor="loan-due" className="text-xs font-medium text-biblio-muted block mb-1">
                Date de retour prévue
              </label>
              <input
                id="loan-due"
                type="date"
                value={newLoan.date_retour_prevue}
                onChange={(e) =>
                  setForm(updateLoanDates(newLoan, "date_retour_prevue", e.target.value, settings))
                }
                className={INPUT_CLASS + " w-full"}
                min={newLoan.date_pret}
              />
            </div>
            <div>
              <label htmlFor="loan-reminder" className="text-xs font-medium text-biblio-muted block mb-1">
                Date de rappel
              </label>
              <input
                id="loan-reminder"
                type="date"
                value={newLoan.date_rappel}
                min={newLoan.date_pret}
                max={newLoan.date_retour_prevue}
                onChange={(e) =>
                  setForm({ ...form, date_rappel: e.target.value })
                }
                className={INPUT_CLASS + " w-full"}
              />
            </div>
            <div className="sm:col-span-2">
              <label htmlFor="loan-notes" className="text-xs font-medium text-biblio-muted block mb-1">
                Notes
              </label>
              <textarea
                id="loan-notes"
                rows={2}
                value={form.notes}
                onChange={(e) => setForm({ ...form, notes: e.target.value })}
                placeholder="Notes sur le prêt…"
                className={INPUT_CLASS + " w-full resize-none"}
              />
            </div>
          </fieldset>
          <div className="flex flex-wrap gap-3">
            <button
              type="submit"
              disabled={creating || !optionsReady}
              className="px-5 py-2.5 bg-biblio-success hover:bg-biblio-success/80 text-white rounded-lg font-medium transition-colors disabled:opacity-50"
            >
              {creating ? "Enregistrement…" : "Confirmer le prêt"}
            </button>
            <button
              type="button"
              disabled={creating}
              onClick={() => {
                setShowForm(false);
                setStudentSearch("");
                setForm(BLANK_LOAN);
              }}
              className="px-5 py-2.5 bg-white/10 hover:bg-white/20 text-biblio-text rounded-lg font-medium transition-colors"
            >
              Annuler
            </button>
          </div>
        </form>
      )}

      {error && !editPret && (
        <div role="alert" className="bg-biblio-danger/10 text-biblio-danger p-4 rounded-lg text-sm flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          {error}
        </div>
      )}

      {/* Barre de recherche */}
      <div className="relative">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-biblio-muted pointer-events-none" />
        <input
          type="text"
          aria-label="Rechercher un prêt"
          value={searchInput}
          onChange={(e) => setSearchInput(e.target.value)}
          placeholder="Livre, ISBN, étagère ou étudiant…"
          className={INPUT_CLASS + " w-full pl-10"}
        />
      </div>

      {/* Filtres */}
      <div className="flex gap-2 flex-wrap">
        {[
          { key: "en_cours", label: "En cours" },
          {
            key: "en_retard",
            label: `En retard${pretsEnRetardCount > 0 ? ` (${pretsEnRetardCount})` : ""}`,
          },
          { key: "historique", label: "Retournés" },
          { key: "tous", label: "Tous" },
        ].map(({ key, label }) => (
          <button
            key={key}
            aria-pressed={filtre === key}
            onClick={() => setFiltre(key)}
            className={`px-4 py-2 rounded-lg text-sm font-medium transition-colors ${
              filtre === key
                ? key === "en_retard"
                  ? "bg-biblio-danger text-white"
                  : "bg-biblio-accent text-white"
                : "bg-white/5 text-biblio-muted hover:bg-white/10"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Tableau */}
      {loading ? (
        <div className="flex justify-center py-12">
          <Loader2 className="w-8 h-8 animate-spin text-biblio-accent" />
        </div>
      ) : loans.failed && !pretsFiltres.length ? null : pretsFiltres.length === 0 ? (
        <div className="text-center py-12 text-biblio-muted">
          Aucun prêt à afficher.
        </div>
      ) : (
        <>
          {/* Desktop : tableau */}
          <div className="hidden md:block bg-biblio-card rounded-xl border border-white/10 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left">
                <thead>
                  <tr className="border-b border-white/10 bg-white/5">
                    {[
                      "Livre",
                      "Étudiant",
                      "Date prêt",
                      "Retour prévu",
                      "Statut",
                      "Action",
                    ].map((h) => (
                      <th
                        key={h}
                        className="px-4 py-3 text-xs font-semibold text-biblio-muted uppercase tracking-wider"
                      >
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody data-motion-results key={pretsPaged.map(({ id }) => id).join("|")}>
                  {pretsPaged.map((pret) => (
                    <PretRow
                      key={pret.id}
                      pret={pret}
                      onReturn={handleReturn}
                      onEdit={openEditPret}
                      onView={pret => setViewPretId(pret.id)}
                    />
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Mobile : cartes */}
          <div data-motion-results key={pretsPaged.map(({ id }) => id).join("|")} className="md:hidden space-y-3">
            {pretsPaged.map((pret) => (
              <PretCard
                key={pret.id}
                pret={pret}
                onReturn={handleReturn}
                onEdit={openEditPret}
                onView={pret => setViewPretId(pret.id)}
              />
            ))}
          </div>

          {/* Pagination */}
          {totalPages > 1 && (
            <Pagination page={currentPage} totalPages={totalPages} onPage={setPage} />
          )}
        </>
      )}

      <AnimatePresence>{editPret && editForm && (
        <MotionOverlay role="dialog" aria-modal="true" aria-labelledby="edit-loan-title" className="fixed inset-0 z-50 flex items-start justify-center bg-black/70 backdrop-blur-sm overflow-y-auto py-8 px-4">
          <div data-motion-panel className="bg-biblio-card rounded-2xl border border-white/10 w-full max-w-2xl shadow-2xl">
            <div className="flex items-center justify-between px-6 py-5 border-b border-white/10">
              <h2 id="edit-loan-title" className="text-lg font-semibold flex items-center gap-2">
                <ArrowLeftRight className="w-5 h-5 text-biblio-accent" />
                Modifier le prêt
              </h2>
              <button
                aria-label="Fermer"
                disabled={editLoading}
                onClick={() => {
                  setEditPret(null);
                  setEditForm(null);
                }}
                className="text-biblio-muted hover:text-biblio-text"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleEditPretSave} className="p-6 space-y-5">
              {loadError && <p role="alert" className="text-sm text-biblio-danger">Certaines données sont indisponibles. <button type="button" className="underline" onClick={() => refresh()}>Réessayer</button></p>}
              {!optionsReady && !loadError && <p role="status" className="text-sm text-biblio-muted">Chargement des livres et étudiants…</p>}
              {error && <p role="alert" className="text-sm text-biblio-danger">{error}</p>}
              <fieldset disabled={editLoading || !optionsReady} className="grid min-w-0 grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="loan-edit-book" className="text-xs font-medium text-biblio-muted block mb-1">
                    Livre *
                  </label>
                  <select
                    id="loan-edit-book"
                    value={editForm.livre_id}
                    onChange={(e) => setEditForm({ ...editForm, livre_id: e.target.value })}
                    required
                    className={INPUT_CLASS + " w-full"}
                    style={{ colorScheme: "dark" }}
                  >
                    <option value="">-- Choisir un livre --</option>
                    {editBookOptions.map((livre) => (
                      <option key={livre.id} value={livre.id}>
                        {bookOptionLabel(livre)}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="loan-edit-student-search" className="text-xs font-medium text-biblio-muted block mb-1">
                    Étudiant *
                  </label>
                  <input
                    id="loan-edit-student-search"
                    type="search"
                    value={studentSearch}
                    onChange={(e) => setStudentSearch(e.target.value)}
                    placeholder="Matricule, nom ou prénom"
                    className={INPUT_CLASS + " w-full mb-2"}
                  />
                  <select
                    aria-label="Étudiant à sélectionner"
                    value={editForm.etudiant_id}
                    onChange={(e) => setEditForm({ ...editForm, etudiant_id: e.target.value })}
                    required
                    className={INPUT_CLASS + " w-full"}
                    style={{ colorScheme: "dark" }}
                  >
                    <option value="">-- Choisir un étudiant --</option>
                    {filteredEtudiantsForForm.map((etudiant) => (
                      <option key={etudiant.id} value={etudiant.id}>
                        {etudiant.prenom} {etudiant.nom}{etudiant.nom !== etudiant.numero_etudiant ? ` (${etudiant.numero_etudiant || "sans numéro"})` : ""}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="loan-edit-start" className="text-xs font-medium text-biblio-muted block mb-1">
                    Date du prêt
                  </label>
                  <input
                    id="loan-edit-start"
                    type="date"
                    value={editForm.date_pret}
                    max={today}
                    required
                    onChange={(e) => setEditForm(updateLoanDates(editForm, "date_pret", e.target.value, settings))}
                    className={INPUT_CLASS + " w-full"}
                  />
                </div>
                <div>
                  <label htmlFor="loan-edit-due" className="text-xs font-medium text-biblio-muted block mb-1">
                    Date de retour prévue
                  </label>
                  <input
                    id="loan-edit-due"
                    type="date"
                    value={editForm.date_retour_prevue}
                    onChange={(e) => setEditForm(updateLoanDates(editForm, "date_retour_prevue", e.target.value, settings))}
                    className={INPUT_CLASS + " w-full"}
                    min={editForm.date_pret}
                  />
                </div>
                <div>
                  <label htmlFor="loan-edit-reminder" className="text-xs font-medium text-biblio-muted block mb-1">
                    Date de rappel
                  </label>
                  <input
                    id="loan-edit-reminder"
                    type="date"
                    value={editForm.date_rappel}
                    min={editForm.date_pret}
                    max={editForm.date_retour_prevue}
                    onChange={(e) => setEditForm({ ...editForm, date_rappel: e.target.value })}
                    className={INPUT_CLASS + " w-full"}
                  />
                </div>
                <div className="sm:col-span-2">
                  <label htmlFor="loan-edit-notes" className="text-xs font-medium text-biblio-muted block mb-1">
                    Notes
                  </label>
                  <textarea
                    id="loan-edit-notes"
                    rows={2}
                    value={editForm.notes}
                    onChange={(e) => setEditForm({ ...editForm, notes: e.target.value })}
                    placeholder="Notes sur le prêt…"
                    className={INPUT_CLASS + " w-full resize-none"}
                  />
                </div>
              </fieldset>
              <div className="flex gap-3 pt-2">
                <button
                  type="submit"
                  disabled={editLoading || !optionsReady}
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
                  disabled={editLoading}
                  onClick={() => {
                    setEditPret(null);
                    setEditForm(null);
                  }}
                  className="px-6 py-2.5 bg-white/10 hover:bg-white/20 text-biblio-text rounded-lg font-medium transition-colors"
                >
                  Annuler
                </button>
              </div>
            </form>
          </div>
        </MotionOverlay>
      )}</AnimatePresence>

      <AnimatePresence>
        {showExportModal && (
          <ExportModal
            title="Exporter les prêts"
            description={exportReady
              ? `${pretsFiltres.length} prêt${pretsFiltres.length > 1 ? "s" : ""} de la sélection, toutes pages confondues.`
              : "Export indisponible. Vérifiez la liste des prêts."}
            disabled={!exportReady}
            onClose={() => setShowExportModal(false)}
            onExport={handleExport}
          />
        )}
      </AnimatePresence>

      <AnimatePresence>
        {confirmReturn && (
          <ConfirmModal
            title="Confirmer le retour"
            message="Marquer ce prêt comme retourné ?"
            onConfirm={() =>
              doReturn(confirmReturn.pretId)
            }
            onCancel={() => !returning && setConfirmReturn(null)}
          />
        )}
      </AnimatePresence>

      <AnimatePresence>
        {viewPret && <PretDetailModal pret={viewPret} onClose={() => setViewPretId("")} />}
      </AnimatePresence>

      {scanMode && canCreate && showForm && (
        <ISBNScanner
          mode={scanMode}
          onScan={handleScan}
          onClose={() => setScanMode("")}
        />
      )}
    </div>
  );
}
