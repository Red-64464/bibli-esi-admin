import { useToast } from "../contexts/useToast";
import PropTypes from "prop-types";
import { AnimatePresence } from "motion/react";
import MotionOverlay from "../components/MotionOverlay";
import { useState, useEffect, useRef, useCallback, useId, cloneElement, Children, isValidElement } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import Papa from "papaparse";
import { supabase } from "../lib/supabase";
import { logActivity } from "../lib/activityLog";
import { useAuth } from "../contexts/useAuth";
import { useDebounce, formatDate, getPretStatut } from "../lib/utils";
import {
  BookOpen,
  Loader2,
  Search,
  Download,
  X,
  Save,
  Pencil,
  AlertCircle,
  ImagePlus,
  PlusCircle,
  Camera,
  QrCode,
  History,
  LayoutGrid,
  List,
  Upload,
  FileText,
  CheckCircle2,
  Trash2,
} from "lucide-react";
import SearchISBN from "../components/SearchISBN";
import UnresolvedBookModal from "../components/UnresolvedBookModal";
import PendingBooksModal from "../components/PendingBooksModal";
import {
  CREATE_CATEGORY,
  getSelectableCategories,
  normalizeCategory,
  resolveCategorySelection,
} from "../lib/categories";
import { useRealtimeTables } from "../lib/realtime";
import ISBNScanner from "../components/ISBNScanner";
import QRCodeModal from "../components/QRCodeModal";
import LivreCard from "../components/LivreCard";
import ExportModal from "../components/ExportModal";
import ConfirmModal from "../components/ConfirmModal";
import Pagination from "../components/Pagination";
import { exportCSV, exportJSON, exportExcel } from "../lib/exports";
import { printLabels } from "../lib/print";
import { compressImage, imageExtension, validateImageFile } from "../lib/images";
import { usePermissions } from "../contexts/usePermissions";
import { readAllRows } from "../lib/readAllRows";
import { parseBookScan, readScannedBook } from "../lib/bookScan";
import { pendingReference, resolvePendingBook } from "../lib/pendingRemoval";
import { assertIdentity, pinnedClient, sameDraftSession } from "../lib/draftSession";
import { importCsvBooks, MAX_CSV_BYTES, MAX_CSV_ROWS } from "../lib/bookCsvImport";
import { formatShelfLocation, shelfCode } from "../lib/shelfLocation";
import { bookSchema, externalBookSchema, parseOrMessage, isbnVariants, normalizeISBN } from "../lib/validation";
import { enqueueOfflineAction, shouldQueueWriteError } from "../lib/offlineQueue";

const PRET_LABELS = { en_cours: "En cours", en_retard: "En retard", retourné: "Rendu", perdu: "Perdu" };

const STATUTS_LIVRE = [
  { value: "disponible", label: "Disponible" },
  { value: "emprunte", label: "Emprunté" },
  { value: "reserve", label: "Réservé" },
  { value: "perdu", label: "Perdu" },
  { value: "en_reparation", label: "En réparation" },
];

const STATUT_LABEL = Object.fromEntries(
  STATUTS_LIVRE.map((s) => [s.value, s.label]),
);

const STATUT_STYLE = {
  disponible: "bg-biblio-success/20 text-biblio-success",
  emprunte: "bg-biblio-danger/15 text-biblio-danger border border-biblio-danger/30",
  reserve: "bg-biblio-accent/20 text-biblio-accent",
  perdu: "bg-biblio-danger/20 text-biblio-danger",
  en_reparation: "bg-white/10 text-biblio-muted",
};

const normaliseStatut = (raw) => {
  if (!raw) return "disponible";
  const map = {
    disponible: "disponible",
    emprunté: "emprunte",
    emprunte: "emprunte",
    réservé: "reserve",
    reserve: "reserve",
    perdu: "perdu",
    "en réparation": "en_reparation",
    en_reparation: "en_reparation",
  };
  return map[raw.toLowerCase()] ?? raw;
};

const INPUT_CLASS =
  "bg-white/5 border border-white/10 rounded-lg px-4 py-2.5 text-biblio-text placeholder-biblio-muted focus:outline-none focus:ring-2 focus:ring-biblio-accent w-full text-sm";

const emptyManualForm = {
  titre: "",
  auteur: "",
  isbn: "",
  editeur: "",
  annee: "",
  langue: "",
  categorie: "",
  tags: "",
  emplacement: "",

  nb_exemplaires: 1,
  statut: "disponible",
  couverture_url: "",
  resume: "",
  description: "",
};

const PAGE_SIZE_GRID = 24;
const PAGE_SIZE_LIST = 50;
const HISTORY_PAGE_SIZE = 25;

const TRI_OPTIONS = [
  { value: "date_ajout", label: "Date ajout" },
  { value: "titre_az", label: "Titre A→Z" },
  { value: "titre_za", label: "Titre Z→A" },
  { value: "auteur", label: "Auteur" },
  { value: "statut", label: "Statut" },
];

// CSV columns expected (case-insensitive headers)
const CSV_COLUMNS = [
  "titre",
  "auteur",
  "isbn",
  "editeur",
  "annee",
  "langue",
  "categorie",
  "emplacement",
];

function ImageUploadZone({
  preview,
  onFileChange,
  label = "Cliquer pour ajouter (PNG, JPG…)",
}) {
  const [previewError, setPreviewError] = useState(false);
  useEffect(() => setPreviewError(false), [preview]);
  return (
    <div>
      {preview ? (
        <div className="relative inline-block">
          {previewError ? (
            <div className="flex h-32 w-24 flex-col items-center justify-center gap-1 rounded-lg border border-biblio-danger/50 bg-biblio-danger/10 p-2 text-center text-[11px] text-biblio-danger"><AlertCircle className="h-5 w-5" />Aperçu impossible</div>
          ) : (
            <img src={preview} alt="Aperçu" onError={() => setPreviewError(true)} className="h-32 max-w-40 rounded-lg border border-white/10 object-contain" />
          )}
          <button
            type="button"
            aria-label="Retirer la couverture"
            onClick={() => onFileChange(null)}
            className="absolute -top-2 -right-2 bg-biblio-danger rounded-full p-0.5"
          >
            <X className="w-3.5 h-3.5 text-white" />
          </button>
        </div>
      ) : (
        <label className="focus-within:ring-2 focus-within:ring-biblio-accent flex flex-col items-center justify-center gap-2 h-24 w-48 border-2 border-dashed border-white/20 rounded-lg cursor-pointer hover:border-biblio-accent/50 hover:bg-biblio-accent/5 transition-colors">
          <ImagePlus className="w-6 h-6 text-biblio-muted" />
          <span className="text-xs text-biblio-muted text-center px-2">
            {label}
          </span>
          <input
            type="file"
            accept="image/jpeg,image/png,image/webp,image/heic,image/heif"
            className="sr-only"
            onChange={(e) => {
              const file = e.target.files[0];
              if (file) onFileChange(file);
              e.target.value = "";
            }}
          />
        </label>
      )}
    </div>
  );
}

async function findExistingBook(book, excludeId, client = supabase) {
  let query = client.from("bibli_livres").select("id, titre, auteur, isbn, emplacement, nb_exemplaires, couverture_url, editeur, annee");
  if (excludeId) query = query.neq("id", excludeId);
  if (book.isbn) {
    const { data, error } = await query.in("isbn", isbnVariants(book.isbn)).limit(1);
    if (error) throw error;
    return data?.[0];
  }
  // Deux ISBN différents peuvent désigner deux éditions du même titre.
  if (!book.auteur) return null;
  const { data, error } = await query.ilike("titre", book.titre.replace(/[\\%_]/g, "\\$&"));
  if (error) throw error;
  if (data?.some(row => row.auteur?.toLowerCase() === book.auteur.toLowerCase())) {
    throw new Error("Ce titre du même auteur existe déjà. Vérifiez son édition ou indiquez son ISBN.");
  }
  return null;
}

function Field({ label, children, col2 = false }) {
  const id = useId();
  return (
    <div className={col2 ? "sm:col-span-2" : ""}>
      <label htmlFor={id} className="text-xs font-medium text-biblio-muted block mb-1">
        {label}
      </label>
      {Children.map(children, (child, index) => index === 0 && isValidElement(child) ? cloneElement(child, { id }) : child)}
    </div>
  );
}

export default function Livres() {
  const toast = useToast();
  const { session } = useAuth();
  const navigate = useNavigate();
  const { can } = usePermissions();
  const canAdd = can("livres_ajouter");
  const canEdit = can("livres_modifier");
  const canDelete = can("livres_supprimer");
  const canSeeLoans = can("prets_voir");

  const [livres, setLivres] = useState([]);
  const [totalCount, setTotalCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [filtreStatut, setFiltreStatut] = useState("tous");
  const [filtreCategorie, setFiltreCategorie] = useState("");
  const [filtreEtagere, setFiltreEtagere] = useState("");
  const [shelves, setShelves] = useState(null);
  const [shelvesError, setShelvesError] = useState(false);
  const activeShelf = shelves?.find(({ shelf }) => shelf === filtreEtagere);
  const bookRequest = useRef(null);
  const shelfRequest = useRef(0);
  const [catalogueError, setCatalogueError] = useState("");

  // Search with debounce
  const [searchParams] = useSearchParams();
  const initialQuery = searchParams.get("q") || "";
  const [searchInput, setSearchInput] = useState(initialQuery);
  useEffect(() => { setSearchInput(initialQuery); }, [initialQuery]);
  const recherche = useDebounce(searchInput, 300);

  // View + sort + pagination
  const [vue, setVue] = useState("grille"); // 'grille' | 'liste'
  const [tri, setTri] = useState("date_ajout");
  const [page, setPage] = useState(1);

  // Borrow counts
  const [borrowCounts, setBorrowCounts] = useState({});
  const borrowRequest = useRef(null);
  const pendingRequest = useRef(0);
  const categoriesRequest = useRef(0);
  const visibleBookIds = livres.map(livre => livre.id).join(",");

  // Edit modal
  const [editLivre, setEditLivre] = useState(null);
  const [editForm, setEditForm] = useState({});
  const [editLoading, setEditLoading] = useState(false);
  const [editImageFile, setEditImageFile] = useState(null);
  // Une seule reprise en mémoire. L'objet déposé peut déjà être utilisé en ligne.
  const [uploadedCover, setUploadedCover] = useState(null);
  const recoverable = uploadedCover && uploadedCover.bookId === editLivre?.id
    && uploadedCover.generation === session?.generation && uploadedCover.url !== editLivre.couverture_url
    ? uploadedCover : null;
  const [editImagePreview, setEditImagePreview] = useState(null);
  const [editImagePreviewError, setEditImagePreviewError] = useState(false);
  const previewUrl = useDebounce(editForm.couverture_url, 350);
  const editCover = editImagePreview || (editLivre && previewUrl && previewUrl === editForm.couverture_url
    ? bookSchema.shape.couverture_url.safeParse(previewUrl).data : null);

  // Manual add modal
  const [showManualForm, setShowManualForm] = useState(false);
  const [manualForm, setManualForm] = useState(emptyManualForm);
  const [manualLoading, setManualLoading] = useState(false);
  const bookWrite = useRef(false);
  const [manualImageFile, setManualImageFile] = useState(null);
  const [manualImagePreview, setManualImagePreview] = useState(null);
  const [manualCustomCategory, setManualCustomCategory] = useState("");
  const [editCustomCategory, setEditCustomCategory] = useState("");
  const [allCategories, setAllCategories] = useState([]);

  // History modal
  const [historique, setHistorique] = useState(null);
  const historyRequest = useRef(null);
  useEffect(() => () => {
    bookRequest.current?.abort();
    borrowRequest.current?.abort();
    historyRequest.current?.abort();
  }, []);

  // Camera scanner
  const [showCameraScanner, setShowCameraScanner] = useState(false);
  const [scannedIsbn, setScannedIsbn] = useState(null);
  const [copyBook, setCopyBook] = useState(null);
  const [showUnresolvedBook, setShowUnresolvedBook] = useState(false);
  const [unresolvedRawScan, setUnresolvedRawScan] = useState("");
  const [showPendingBooks, setShowPendingBooks] = useState(false);
  const [pendingCount, setPendingCount] = useState(0);
  const [pendingToAdd, setPendingToAdd] = useState(null);

  useEffect(() => () => { if (manualImagePreview) URL.revokeObjectURL(manualImagePreview); }, [manualImagePreview]);
  useEffect(() => () => { if (editImagePreview) URL.revokeObjectURL(editImagePreview); }, [editImagePreview]);

  // QR code modal
  const [qrLivre, setQrLivre] = useState(null);

  // Export modal
  const [showExportModal, setShowExportModal] = useState(false);

  // Confirm delete modal
  const [confirmDelete, setConfirmDelete] = useState(null);

  // CSV Import modal
  const [showImportModal, setShowImportModal] = useState(false);
  const [csvRows, setCsvRows] = useState([]); // all parsed rows
  const [importLoading, setImportLoading] = useState(false);
  const [importSuccess, setImportSuccess] = useState(null); // { inserted, skipped }
  const importIdentity = useRef(null);
  useEffect(() => {
    importIdentity.current = null;
    setCsvRows([]);
    setShowImportModal(false);
    setImportLoading(false);
    setImportSuccess(null);
    return () => { importIdentity.current = null; };
  }, [session?.generation, canAdd]);

  // Figer la version à la sélection. Un rafraîchissement ne doit pas valider une autre version.
  const [selectedIds, setSelectedIds] = useState(new Map());
  const [bulkLoading, setBulkLoading] = useState(false);
  const [confirmBulk, setConfirmBulk] = useState(false);

  useEffect(() => {
    setSelectedIds(new Map());
    setConfirmBulk(false);
  }, [page, vue, tri, filtreStatut, filtreCategorie, filtreEtagere, recherche]);

  useEffect(() => {
    if (bulkLoading || !selectedIds.size) return;
    const versions = new Map(livres.map(book => [book.id, book.updated_at]));
    if ([...selectedIds].some(([id, version]) => versions.get(id) !== version)) {
      setSelectedIds(new Map());
      setConfirmBulk(false);
      setError("Une fiche sélectionnée a changé. Vérifiez le catalogue, puis refaites votre sélection.");
    }
  }, [livres, selectedIds, bulkLoading]);

  const toggleSelect = livre => {
    setSelectedIds(previous => {
      const next = new Map(previous);
      if (next.has(livre.id)) next.delete(livre.id);
      else next.set(livre.id, livre.updated_at);
      return next;
    });
  };

  const toggleSelectAll = () => {
    setSelectedIds(selectedIds.size === livres.length ? new Map() :
      new Map(livres.map(livre => [livre.id, livre.updated_at])));
  };

  const applySelection = async (operation, nextStatus = null) => {
    const remove = operation === "delete";
    if (!selectedIds.size || bulkLoading || !(remove ? canDelete : canEdit)) return;
    setBulkLoading(true);
    setError("");
    try {
      const entries = Array.from(selectedIds, ([id, updated_at]) => ({ id, updated_at }));
      if (entries.some(item => !item.updated_at)) throw new Error("Actualisez le catalogue avant de modifier ces fiches.");
      const { data: count, error: err } = await supabase.rpc("bibli_apply_book_batch", {
        entries, operation, next_status: nextStatus,
      });
      if (err) throw err;
      if (count !== entries.length) throw new Error("Nombre de modifications non confirmé. Vérifiez le catalogue.");
      await logActivity({
        action_type: remove ? "livres_suppression_masse" : "livres_statut_masse",
        description: remove ? `${count} livre(s) supprimé(s) en masse` : `${count} livre(s) → statut "${nextStatus}"`,
        user_info: session?.username || "",
      });
      setSelectedIds(new Map());
    } catch (err) {
      setError("Opération sur la sélection interrompue. " + err.message);
    } finally {
      setConfirmBulk(false);
      await Promise.all([fetchLivres(), ...(remove ? [fetchShelves()] : [])]);
      setBulkLoading(false);
    }
  };

  useEffect(() => {
    fetchCategories();
    fetchShelves();
  }, []);

  useRealtimeTables([
    "bibli_livres", "bibli_categories",
    ...(canSeeLoans ? ["bibli_prets"] : []),
    ...(canAdd ? ["bibli_pending_books"] : []),
  ], (changed) => {
    const requests = [];
    if (changed.has("bibli_livres")) requests.push(fetchLivres(true), fetchShelves());
    if (changed.has("bibli_prets")) requests.push(fetchBorrowCounts());
    if (changed.has("bibli_pending_books")) requests.push(fetchPendingCount());
    if (changed.has("bibli_categories")) requests.push(fetchCategories());
    return Promise.all(requests);
  });

  // Reset page when filters/search/view change
  useEffect(() => {
    setPage(1);
  }, [recherche, filtreStatut, filtreCategorie, filtreEtagere, vue, tri]);

  const fetchLivres = useCallback(async (background = false) => {
    bookRequest.current?.abort();
    const request = new AbortController();
    bookRequest.current = request;
    try {
      if (!background) setLoading(true);
      const pageSize = vue === "grille" ? PAGE_SIZE_GRID : PAGE_SIZE_LIST;
      const from = (page - 1) * pageSize;
      const to = from + pageSize - 1;

      let query = supabase.from("bibli_livres").select("*", { count: "exact" });

      // Server-side search
      if (recherche.trim()) {
        const match = recherche.trim().replace(/[\\%_]/g, "\\$&");
        const pattern = JSON.stringify(`%${match}%`);
        const conditions = ["titre", "auteur", "isbn", "categorie"].map(field => `${field}.ilike.${pattern}`);
        for (const isbn of isbnVariants(recherche)) conditions.push(`isbn.eq.${isbn}`);
        const shelf = shelfCode(recherche);
        if (shelf) conditions.push("emplacement.eq." + shelf);
        query = query.or(conditions.join(","));
      }

      // Server-side status filter
      if (filtreStatut !== "tous") {
        query = query.eq("statut", filtreStatut);
      }

      // Server-side category filter
      if (filtreCategorie) {
        query = query.eq("categorie", filtreCategorie);
      }

      if (activeShelf) {
        query = query.in("emplacement", activeShelf.locations);
      }

      // Server-side sort
      switch (tri) {
        case "titre_az":
          query = query.order("titre", { ascending: true });
          break;
        case "titre_za":
          query = query.order("titre", { ascending: false });
          break;
        case "auteur":
          query = query.order("auteur", { ascending: true, nullsFirst: false });
          break;
        case "statut":
          query = query.order("statut", { ascending: true });
          break;
        default:
          query = query.order("date_ajout", { ascending: false });
      }

      query = query.order("id").range(from, to).abortSignal(request.signal);

      const { data, error: err, count } = await query;
      if (request.signal.aborted) return;
      if (page > 1 && (err?.code === "PGRST103" || (!err && !data?.length))) {
        setPage(Math.max(1, Math.min(page - 1, Math.ceil((count || 0) / pageSize))));
        return;
      }
      if (err) throw err;
      setCatalogueError("");
      setLivres(data || []);
      setTotalCount(count || 0);
    } catch (err) {
      if (!request.signal.aborted) {
        setCatalogueError("Impossible de charger les livres. " + err.message);
        setSelectedIds(new Map());
        setConfirmBulk(false);
        if (!background) { setLivres([]); setTotalCount(0); }
      }
    } finally {
      if (!request.signal.aborted) setLoading(false);
    }
  }, [recherche, filtreStatut, filtreCategorie, activeShelf, vue, tri, page]);

  useEffect(() => { fetchLivres(); }, [fetchLivres]);

  const fetchBorrowCounts = useCallback(async () => {
    borrowRequest.current?.abort();
    if (!canSeeLoans || !visibleBookIds) return;
    const request = new AbortController();
    borrowRequest.current = request;
    try {
      const ids = visibleBookIds.split(",");
      const rows = await readAllRows(() => supabase.from("bibli_prets")
        .select("id, livre_id", { count: "exact" })
        .in("livre_id", ids).abortSignal(request.signal));
      if (request.signal.aborted) return;
      const counts = Object.fromEntries(ids.map(id => [id, 0]));
      for (const row of rows) counts[row.livre_id]++;
      setBorrowCounts(counts);
    } catch {
      if (!request.signal.aborted) setBorrowCounts({});
    }
  }, [canSeeLoans, visibleBookIds]);

  useEffect(() => { void fetchBorrowCounts(); }, [fetchBorrowCounts]);

  const fetchPendingCount = useCallback(async () => {
    const request = ++pendingRequest.current;
    if (!canAdd) return;
    const { count, error: countError } = await supabase
      .from("bibli_pending_books")
      .select("id", { count: "exact", head: true })
      .in("status", ["pending", "researching", "ready"]);
    if (request === pendingRequest.current && !countError) setPendingCount(count || 0);
  }, [canAdd]);

  useEffect(() => { void fetchPendingCount(); }, [fetchPendingCount]);

  const uploadCover = async (file, client, book) => {
    const { data: current, error: checkError } = await client.from("bibli_livres")
      .select("id,updated_at").eq("id", book.id).eq("updated_at", book.updated_at).maybeSingle();
    if (checkError) throw checkError;
    if (current?.id !== book.id || current.updated_at !== book.updated_at) {
      throw new Error("La fiche a changé. Rouvrez-la avant d’envoyer la couverture.");
    }
    const { blob, path } = await prepareCoverUpload(file);
    const { error } = await client.storage
      .from("bibli-covers")
      .upload(path, blob, {
        contentType: blob.type || "image/jpeg",
        cacheControl: "86400",
      });
    if (error) throw new Error("Envoi de la couverture impossible. " + error.message);
    const { data } = client.storage.from("bibli-covers").getPublicUrl(path);
    return data.publicUrl;
  };

  const prepareCoverUpload = async (file) => {
    const validation = validateImageFile(file, 8);
    if (validation) throw new Error(validation);
    const compressed = await compressImage(file, {
      maxInputSizeMb: 8,
      maxSizeMB: 0.65,
      maxWidthOrHeight: 1400,
    });
    const ext = imageExtension(compressed);
    const filename = `cover_${crypto.randomUUID()}.${ext}`;
    return { blob: compressed, path: filename };
  };

  const handleAddBook = async (bookData) => {
    if (!canAdd) return;
    const { data: catalogBook, error: validationError } = parseOrMessage(externalBookSchema, bookData);
    if (validationError || !catalogBook.categorie?.trim()) {
      setError(validationError || "Choisissez une catégorie avant d’ajouter le livre.");
      return;
    }
    const payload = {
      ...catalogBook, id: crypto.randomUUID(), statut: "disponible", disponible: true, nb_exemplaires: 1,
    };
    setError("");
    try {
      const existing = await findExistingBook(catalogBook);
      if (existing) return { existing };
      const { error: err } = await supabase.from("bibli_livres").insert([payload]);
      if (err?.code === "23505") {
        const concurrent = await findExistingBook(catalogBook);
        if (concurrent) return { existing: concurrent };
      }
      if (err) throw err;
    } catch (err) {
      if (!shouldQueueWriteError(err)) throw err;
      try {
        await enqueueOfflineAction({
          ownerId: session?.id, generation: session?.generation,
          type: "book:create", label: `Livre : ${catalogBook.titre}`, payload,
        });
      } catch {
        throw new Error("Sauvegarde locale impossible. Gardez les informations du livre et vérifiez votre session.");
      }
      return { saved: true, offline: true };
    }
    await logActivity({
      action_type: "livre_ajoute",
      description: `Livre « ${catalogBook.titre} » ajouté (ISBN: ${catalogBook.isbn || "—"} | Catégorie: ${catalogBook.categorie})`,
      user_info: session?.username || "",
    });
    await Promise.all([fetchLivres(), fetchCategories(), fetchShelves()]);
    return { saved: true };
  };

  const handleCameraScan = async (raw, signal) => {
    const code = parseBookScan(raw);
    if (!canAdd || !code) return "Code de livre non reconnu.";
    if (code.id) {
      const found = await readScannedBook(supabase, raw, { signal });
      if (signal.aborted) return;
      if (!found) return "Livre absent du catalogue ou inaccessible avec ce compte.";
      if (canEdit) openEdit(found);
      else setCopyBook(found);
    } else {
      setScannedIsbn(code.value);
    }
    setShowCameraScanner(false);
  };

  const handleManualAdd = async (e) => {
    e.preventDefault();
    if (!canAdd || bookWrite.current || !manualForm.titre.trim()) return;
    const categorie = resolveCategorySelection(
      manualForm.categorie,
      manualCustomCategory,
    );
    if (!categorie) {
      setError("Choisissez une catégorie ou indiquez le nom de la nouvelle catégorie.");
      return;
    }
    const bookInput = { ...manualForm, categorie, couverture_url: manualImageFile ? null : manualForm.couverture_url };
    const { data: validatedBook, error: validationError } = parseOrMessage(bookSchema, {
      ...bookInput,
      tags: bookInput.tags.split(",").map(t => t.trim()).filter(Boolean),
    });
    if (validationError) return setError(validationError);
    const id = crypto.randomUUID();
    let queuedCover = null;
    let committed = false;
    bookWrite.current = true;
    setManualLoading(true);
    setError("");
    try {
      const existing = await findExistingBook(validatedBook);
      if (existing) {
        if (pendingToAdd) {
          setError("Cette édition est déjà au catalogue. Vérifiez sa quantité et actualisez les livres à identifier.");
          return;
        }
        setShowManualForm(false);
        setCopyBook(existing);
        return;
      }
      const client = pendingToAdd
        ? await pinnedClient({ ownerId: session.id, generation: session.generation })
        : supabase;
      let couverture_url = validatedBook.couverture_url;
      if (manualImageFile) {
        queuedCover = await prepareCoverUpload(manualImageFile);
        const { error: uploadError } = await client.storage
          .from("bibli-covers")
          .upload(queuedCover.path, queuedCover.blob, {
            contentType: queuedCover.blob.type || "image/jpeg",
            cacheControl: "86400",
          });
        if (uploadError) throw uploadError;
        const { data } = supabase.storage.from("bibli-covers").getPublicUrl(queuedCover.path);
        couverture_url = data.publicUrl;
      }

      const payload = {
        ...validatedBook,
        id,
        tags: validatedBook.tags || [],
        disponible: validatedBook.statut === "disponible",
        couverture_url: couverture_url || null,
      };
      let pendingCleanupError = "";
      if (pendingToAdd) {
        const warning = await resolvePendingBook(client, pendingToAdd, payload);
        if (warning) pendingCleanupError = "Livre ajouté. " + warning;
      } else {
        const { error: err } = await client.from("bibli_livres").insert([payload]).select("id").single();
        if (err) throw err;
      }
      committed = true;
      setShowManualForm(false);
      setManualForm(emptyManualForm);
      setManualCustomCategory("");
      setManualImageFile(null);
      setManualImagePreview(null);
      setPendingToAdd(null);
      setError(pendingCleanupError);
      await logActivity({
        action_type: "livre_ajoute",
        description: `Livre « ${bookInput.titre.trim()} » ajouté manuellement (ISBN: ${bookInput.isbn || "—"} | Auteur: ${bookInput.auteur || "—"} | Catégorie: ${bookInput.categorie || "—"} | Langue: ${bookInput.langue || "—"} | Année: ${bookInput.annee || "—"} | Éditeur: ${bookInput.editeur || "—"} | Exemplaires: ${bookInput.nb_exemplaires || 1})`,
        user_info: session?.username || "",
      });
      await Promise.all([fetchLivres(), fetchCategories(), fetchPendingCount(), fetchShelves()]);
    } catch (err) {
      if (!committed && shouldQueueWriteError(err)) {
        try {
          const coverFile = queuedCover || (manualImageFile && await prepareCoverUpload(manualImageFile));
          await enqueueOfflineAction({
            ownerId: session?.id, generation: session?.generation,
            type: pendingToAdd ? "book:resolve" : "book:create",
            label: `Livre manuel : ${validatedBook.titre}`,
            payload: {
              ...validatedBook, id, disponible: validatedBook.statut === "disponible",
              ...(pendingToAdd && { pending: pendingReference(pendingToAdd) }),
            },
            files: coverFile ? { cover: coverFile } : {},
          });
          setShowManualForm(false);
          setManualForm(emptyManualForm);
          setManualCustomCategory("");
          setManualImageFile(null);
          setManualImagePreview(null);
          setPendingToAdd(null);
          setError("Le livre est sauvegardé sur cet appareil et sera synchronisé plus tard." + (pendingToAdd ? " Vérifiez ensuite sa fiche dans « À identifier »." : ""));
        } catch (queueError) {
          setError("Sauvegarde locale impossible. " + queueError.message);
        }
        return;
      }
      if (pendingToAdd && (err.code === "PT409" || err.code === "23505")) {
        setError("Cette fiche a changé ou l’édition est déjà classée. Actualisez le catalogue avant de continuer.");
        await Promise.all([fetchLivres(), fetchPendingCount()]);
        return;
      }
      setError("Erreur lors de l'ajout manuel : " + err.message);
    } finally {
      bookWrite.current = false;
      setManualLoading(false);
    }
  };

  const handleDeleteConfirmed = async () => {
    if (!confirmDelete || !canDelete) return;
    const livre = confirmDelete;
    const id = livre.id;
    setConfirmDelete(null);
    try {
      if (!livre.updated_at) throw new Error("Actualisez le catalogue avant de supprimer la fiche.");
      const { data: modified, error: err } = await supabase
        .from("bibli_livres")
        .delete()
        .eq("id", id).eq("updated_at", livre.updated_at).select("id");
      if (err) throw err;
      if (modified?.[0]?.id !== id) throw new Error("Fiche modifiée, absente ou inaccessible. Actualisez le catalogue.");
      await logActivity({
        action_type: "livre_supprime",
        description: `Livre « ${livre?.titre || id} » supprimé (ISBN: ${livre?.isbn || "—"} | Auteur: ${livre?.auteur || "—"} | Catégorie: ${livre?.categorie || "—"} | Éditeur: ${livre?.editeur || "—"} | Année: ${livre?.annee || "—"} | Exemplaires: ${livre?.nb_exemplaires || "—"})`,
        user_info: session?.username || "",
      });
      await Promise.all([fetchLivres(), fetchShelves()]);
    } catch (err) {
      setError("Erreur lors de la suppression : " + err.message);
    }
  };

  const handleDuplicate = (livre) => {
    setError("");
    setCopyBook(livre);
  };

  const handleCreatePretFromLivre = (livre) => {
    navigate("/prets", { state: { livreId: livre.id } });
  };

  const openEdit = (livre) => {
    setError("");
    setEditLivre(livre);
    setEditImageFile(null);
    setEditImagePreview(null);
    setEditImagePreviewError(false);
    setEditCustomCategory("");
    setEditForm({
      titre: livre.titre || "",
      auteur: livre.auteur || "",
      isbn: livre.isbn || "",
      editeur: livre.editeur || "",
      annee: livre.annee || "",
      langue: livre.langue || "",
      categorie: livre.categorie || "",
      tags: Array.isArray(livre.tags)
        ? livre.tags.join(", ")
        : livre.tags || "",
      resume: livre.resume || "",
      description: livre.description || "",
      emplacement: formatShelfLocation(livre.emplacement) || "",

      nb_exemplaires: livre.nb_exemplaires ?? 1,
      statut: normaliseStatut(
        livre.statut || (livre.disponible ? "disponible" : "emprunte"),
      ),
      couverture_url: livre.couverture_url || "",
    });
  };

  const handleEditSave = async (e) => {
    e.preventDefault();
    if (!canEdit || !editLivre || bookWrite.current) return;
    if (!editLivre.updated_at) return setError("Actualisez le catalogue avant de modifier cette fiche.");
    bookWrite.current = true;
    setEditLoading(true);
    setError("");
    const identity = { ownerId: session.id, generation: session.generation };
    let receipt;
    let checkVersion = false;
    try {
      const categorie = resolveCategorySelection(
        editForm.categorie,
        editCustomCategory,
      );
      if (!categorie) {
        setError("Choisissez une catégorie ou indiquez le nom de la nouvelle catégorie.");
        return;
      }
      const editInput = { ...editForm, categorie };
      const statut = editForm.statut;
      const disponible = statut === "disponible";
      const tagsArray = editInput.tags
        ? editInput.tags
            .split(",")
            .map((t) => t.trim())
            .filter(Boolean)
        : [];
      let couverture_url = editImageFile ? null : editInput.couverture_url;
      const { data: validatedBook, error: validationError } = parseOrMessage(bookSchema, {
        ...editInput,
        couverture_url,
        tags: tagsArray,
      });
      if (validationError) {
        setError(validationError);
        return;
      }
      const client = await pinnedClient(identity);
      if (validatedBook.isbn && validatedBook.isbn !== normalizeISBN(editLivre.isbn)
        && await findExistingBook(validatedBook, editLivre.id, client)) {
        throw new Error("Cet ISBN appartient déjà à une autre fiche.");
      }
      checkVersion = true;
      if (editImageFile) {
        couverture_url = recoverable?.file === editImageFile ? recoverable.url
          : await uploadCover(editImageFile, client, editLivre);
        assertIdentity(identity);
        receipt = { bookId: editLivre.id, generation: identity.generation, file: editImageFile, url: couverture_url };
      } else {
        couverture_url = validatedBook.couverture_url;
      }

      const updateData = {
        ...validatedBook,
        tags: validatedBook.tags || [],
        couverture_url: couverture_url || null,
        disponible,
      };

      const update = client.from("bibli_livres").update(updateData)
        .eq("id", editLivre.id).eq("updated_at", editLivre.updated_at);
      const { data: saved, error: err } = await update.select("id");
      assertIdentity(identity);
      if (err) throw err;
      if (saved?.[0]?.id !== editLivre.id) throw new Error("La fiche a changé ou n’est plus modifiable. Rouvrez-la avant de réessayer.");

      checkVersion = false;
      receipt = undefined;
      setUploadedCover(previous => previous?.bookId === editLivre.id ? null : previous);
      await logActivity({
        action_type: "livre_modifie",
        description: `Livre « ${editInput.titre} » modifié (ISBN: ${editInput.isbn || "—"} | Auteur: ${editInput.auteur || "—"} | Catégorie: ${editInput.categorie || "—"} | Éditeur: ${editInput.editeur || "—"} | Année: ${editInput.annee || "—"} | Statut: ${editInput.statut || "—"})`,
        user_info: session?.username || "",
      }, client);
      if (!sameDraftSession(identity)) return;

      setEditLivre(null);
      setEditCustomCategory("");
      setEditImageFile(null);
      setEditImagePreview(null);
      await Promise.all([fetchLivres(), fetchCategories(), fetchShelves()]);
    } catch (err) {
      if (!sameDraftSession(identity)) return;
      if (receipt) setUploadedCover(receipt);
      // Le temps réel peut avoir manqué la modification. Ne pas écraser le brouillon ouvert.
      if (checkVersion && navigator.onLine) {
        await fetchLivres(true);
        if (!sameDraftSession(identity)) return;
      }
      const message = shouldQueueWriteError(err)
        ? "Connexion indisponible. Vérifiez la fiche après reconnexion."
        : "Erreur lors de la modification. " + (err?.message || "Réessayez.");
      setError(message + (receipt ? " Couverture envoyée. Son association reste à vérifier. Vous pouvez la reprendre sans la renvoyer." : ""));
    } finally {
      bookWrite.current = false;
      setEditLoading(false);
    }
  };

  const closeHistorique = () => {
    historyRequest.current?.abort();
    setHistorique(null);
  };

  const openHistorique = async (livre, number = 1) => {
    if (!canSeeLoans) return;
    historyRequest.current?.abort();
    const controller = new AbortController();
    historyRequest.current = controller;
    setHistorique({ livre, page: number, loading: true });
    try {
      const from = (number - 1) * HISTORY_PAGE_SIZE;
      const { data, error: err, count } = await supabase
        .from("bibli_prets")
        .select("id, date_pret, date_retour_prevue, rendu, statut, etudiants:bibli_etudiants(nom, prenom)", { count: "exact" })
        .eq("livre_id", livre.id)
        .order("date_pret", { ascending: false })
        .order("id", { ascending: false })
        .range(from, from + HISTORY_PAGE_SIZE - 1)
        .abortSignal(controller.signal);
      if (controller.signal.aborted) return;
      if (number > 1 && (err?.code === "PGRST103" || (!err && !data?.length))) return openHistorique(livre, 1);
      if (err) throw err;
      setHistorique({ livre, page: number, data: data || [], totalPages: Math.ceil(count / HISTORY_PAGE_SIZE) });
    } catch {
      if (!controller.signal.aborted) setHistorique({ livre, page: number, failed: true });
    }
  };

  const handleExport = async (format) => {
    const data = await readAllRows(() => supabase.from("bibli_livres").select(
      "id, isbn, titre, auteur, editeur, annee, langue, categorie, tags, statut, disponible, emplacement, nb_exemplaires, date_ajout, resume, description, couverture_url, sous_titre",
      { count: "exact" },
    ));
    if (!data.length) throw new Error("Le catalogue est vide.");
    const rows = (data || []).map((l) => ({
      ISBN: l.isbn,
      Titre: l.titre,
      Auteur: l.auteur || "",
      Editeur: l.editeur || "",
      Annee: l.annee || "",
      Langue: l.langue || "",
      Categorie: l.categorie || "",
      Tags: Array.isArray(l.tags) ? l.tags.join(", ") : "",
      Statut:
        STATUT_LABEL[l.statut] ||
        l.statut ||
        (l.disponible ? "Disponible" : "Emprunté"),
      Emplacement: formatShelfLocation(l.emplacement) || "",
      Sous_titre: l.sous_titre || "",
      Resume: l.resume || "",
      Description: l.description || "",
      Couverture_url: l.couverture_url || "",
      Exemplaires: l.nb_exemplaires || 1,
      "Date ajout": l.date_ajout
        ? new Date(l.date_ajout).toLocaleDateString("fr-FR")
        : "",
    }));
    const filename = `catalogue_livres_${new Date().toISOString().slice(0, 10)}`;
    if (format === "csv") exportCSV(rows, filename);
    else if (format === "excel") exportExcel(rows, filename, "Livres");
    else exportJSON(rows, filename);
  };

  // ── CSV Import handlers ──
  const closeImport = () => {
    if (importLoading) return;
    importIdentity.current = null;
    setShowImportModal(false);
    setError("");
    setCsvRows([]);
    setImportSuccess(null);
  };

  const handleCsvFileChange = (e) => {
    const file = e.target.files[0];
    if (!file || importLoading || !canAdd) return;
    const identity = { ownerId: session.id, generation: session.generation };
    importIdentity.current = identity;
    const current = () => importIdentity.current === identity && sameDraftSession(identity);
    e.target.value = "";
    setError("");
    setCsvRows([]);
    setImportSuccess(null);
    if (!/\.csv$/i.test(file.name) || !file.size || file.size > MAX_CSV_BYTES) {
      setError("Choisissez un fichier CSV non vide de 5 Mo maximum.");
      return;
    }
    setImportLoading(true);
    Papa.parse(file, {
      header: true,
      skipEmptyLines: "greedy",
      preview: MAX_CSV_ROWS + 1,
      transformHeader: (h) => h.trim().normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase(),
      error: () => {
        if (!current()) return;
        setImportLoading(false);
        setError("Impossible de lire ce fichier CSV.");
      },
      complete: (results) => {
        if (!current()) return;
        setImportLoading(false);
        if (results.meta?.truncated || results.data?.length > MAX_CSV_ROWS) {
          return setError("Limitez chaque fichier à 5 000 lignes de livres.");
        }
        if (!results.meta?.fields?.includes("titre")) return setError("La colonne « titre » est obligatoire.");
        if (Object.keys(results.meta.renamedHeaders || {}).length) return setError("En-têtes en double dans le fichier CSV.");
        if (!results.data?.length) return setError("Aucune ligne à importer.");
        if (results.errors?.length) {
          setError(`CSV invalide : ${results.errors[0].message}`);
          setCsvRows([]);
          return;
        }
        setCsvRows(results.data || []);
      },
    });
  };

  const handleCsvImport = async () => {
    if (!canAdd || !csvRows.length || importLoading || bookWrite.current) return;
    const identity = importIdentity.current;
    if (!identity || !sameDraftSession(identity)) return;
    const guard = () => {
      assertIdentity(identity);
      if (importIdentity.current !== identity) throw new Error("Import interrompu.");
    };
    bookWrite.current = true;
    setImportLoading(true);
    setError("");
    try {
      const invalidRows = [];
      const categoriesByName = new Map(
        getSelectableCategories(allCategories).map((name) => [name.toLocaleLowerCase("fr-FR"), name]),
      );
      const candidates = csvRows.flatMap((row, index) => {
        const originalCategory = row.categorie?.trim() || "";
        const category = resolveCategorySelection(originalCategory);
        if (!category || category.length > 80) {
          invalidRows.push(`ligne ${index + 2} : indiquez une catégorie précise`);
          return [];
        }
        const { data, error: validationError } = parseOrMessage(bookSchema, {
          titre: row.titre || "",
          sous_titre: row.sous_titre || null,
          resume: row.resume || null,
          description: row.description || null,
          couverture_url: row.couverture_url || null,
          auteur: row.auteur || null,
          isbn: row.isbn || null,
          editeur: row.editeur || null,
          annee: row.annee || null,
          langue: row.langue || null,
          categorie:
            categoriesByName.get(category.toLocaleLowerCase("fr-FR")) ||
            normalizeCategory(category) ||
            category ||
            null,
          emplacement: row.emplacement || null,
          tags: (row.tags || "").split(",").map(tag => tag.trim()).filter(Boolean),
          statut: normaliseStatut(row.statut?.trim()),
          nb_exemplaires: row.nb_exemplaires || row.exemplaires || 1,
        });
        if (validationError) {
          invalidRows.push(`ligne ${index + 2} : ${validationError}`);
          return [];
        }
        return [{ ...data, disponible: data.statut === "disponible" }];
      });
      if (invalidRows.length) {
        throw new Error(`Corrigez ${invalidRows.slice(0, 3).join(" ; ")}${invalidRows.length > 3 ? "…" : ""}`);
      }

      const client = await pinnedClient(identity);
      guard();
      const { inserted, skipped } = await importCsvBooks(client, candidates, identity.ownerId, guard);
      guard();
      // Garder le journal sur le même compte, sans renvoyer le lot si le journal échoue.
      try {
        await client.from("bibli_activity_logs").insert([{
          action_type: "livre_ajoute",
          description: `Import CSV : ${inserted} livre(s) importé(s)`,
          user_info: session?.username || "",
        }]);
      } catch { /* L’import est déjà enregistré. */ }
      guard();
      setImportSuccess({ inserted, skipped });
      setCsvRows([]);
      await Promise.all([fetchLivres(), fetchCategories(), fetchShelves()]);
    } catch (err) {
      if (importIdentity.current === identity && sameDraftSession(identity)) {
        setError("Erreur lors de l'import CSV : " + err.message);
      }
    } finally {
      bookWrite.current = false;
      if (importIdentity.current === identity && sameDraftSession(identity)) setImportLoading(false);
    }
  };

  // ── Filtering + sorting + pagination (server-side) ──
  const fetchCategories = async () => {
    const request = ++categoriesRequest.current;
    const { data, error: categoriesError } = await supabase
      .from("bibli_categories")
      .select("name")
      .order("name", { ascending: true });

    if (request === categoriesRequest.current && !categoriesError) {
      setAllCategories((data || []).map((category) => category.name));
    }
  };

  const fetchShelves = async () => {
    const request = ++shelfRequest.current;
    const { data, error: shelfError } = await supabase.rpc("bibli_used_book_shelves");
    if (request !== shelfRequest.current) return;
    if (shelfError) {
      setShelvesError(true);
      return;
    }

    const usedShelves = data || [];
    setShelves(current => JSON.stringify(current) === JSON.stringify(usedShelves) ? current : usedShelves);
    setShelvesError(false);
    setFiltreEtagere((current) =>
      usedShelves.some(({ shelf }) => shelf === current) ? current : "",
    );
  };

  let allShelvesLabel = "Chargement…";
  if (shelves?.length) allShelvesLabel = "Toutes";
  else if (shelvesError) allShelvesLabel = "Indisponibles";
  else if (shelves) allShelvesLabel = "Aucune étagère";

  const selectableCategories = getSelectableCategories(allCategories);

  // Server-side: livres IS the current page already
  const livresFiltres = livres;
  const pageSize = vue === "grille" ? PAGE_SIZE_GRID : PAGE_SIZE_LIST;
  const totalPages = Math.ceil(totalCount / pageSize);
  const livresPage = livres;

  return (
    <div className="space-y-6">
      {/* ── Header ── */}
      <div className="flex flex-col items-center gap-5 text-center">
        <div>
          <h1 className="text-3xl font-bold flex items-center gap-3">
            <BookOpen className="w-8 h-8 text-biblio-accent" />
            Gestion des livres
          </h1>
          <p className="text-biblio-muted mt-1">
            {totalCount} livre{totalCount !== 1 ? "s" : ""}{" "}
            {recherche.trim() || filtreStatut !== "tous" || filtreCategorie || activeShelf
              ? "dans cette sélection" : "dans le catalogue"}
          </p>
        </div>
        <div className="grid w-full max-w-2xl grid-cols-2 justify-center gap-3 sm:flex sm:flex-wrap sm:items-center sm:justify-center">
          <button
            onClick={() => { setError(""); setShowExportModal(true); }}
            className="min-h-12 justify-center px-5 py-3 bg-white/10 hover:bg-white/20 text-biblio-text rounded-xl font-semibold transition-colors flex items-center gap-2 text-base"
          >
            <Download className="w-5 h-5" /> Export
          </button>
          {canAdd && <>
          <button
            onClick={() => {
              setError("");
              setCsvRows([]);
              setImportSuccess(null);
              setShowImportModal(true);
            }}
            className="min-h-12 justify-center px-5 py-3 bg-white/10 hover:bg-white/20 text-biblio-text rounded-xl font-semibold transition-colors flex items-center gap-2 text-base"
          >
            <Upload className="w-5 h-5" /> Import CSV
          </button>
          <button
            onClick={() => setShowCameraScanner(true)}
            className="min-h-12 justify-center px-5 py-3 bg-white/10 hover:bg-white/20 text-biblio-text rounded-xl font-semibold transition-colors flex items-center gap-2 text-base"
          >
            <Camera className="w-5 h-5" /> Scanner ISBN
          </button>
          <button
            onClick={() => setShowPendingBooks(true)}
            className="min-h-12 justify-center px-5 py-3 bg-white/10 hover:bg-white/20 text-biblio-text rounded-xl font-semibold transition-colors flex items-center gap-2 text-base"
          >
            <BookOpen className="w-5 h-5" /> À identifier{pendingCount ? ` (${pendingCount})` : ""}
          </button>
          <button
            onClick={() => {
              setPendingToAdd(null);
              setManualForm(emptyManualForm);
              setManualCustomCategory("");
              setManualImageFile(null);
              setManualImagePreview(null);
              setError("");
              setShowManualForm(true);
            }}
            className="col-span-2 min-h-12 justify-center px-6 py-3 bg-biblio-accent hover:bg-biblio-accent-hover text-white rounded-xl font-semibold transition-colors flex items-center gap-2 text-base sm:col-span-1"
          >
            <PlusCircle className="w-5 h-5" /> Ajouter manuellement
          </button>
          </>}
        </div>
      </div>

      {canAdd && <SearchISBN
        defaultBook={copyBook}
        onBookFound={handleAddBook}
        onCopyAdded={() => { fetchLivres(); fetchShelves(); }}
        canAddCopy={canEdit}
        categories={selectableCategories}
        defaultIsbn={scannedIsbn}
        onDefaultIsbnUsed={() => { setScannedIsbn(null); setCopyBook(null); }}
        onUnresolved={(raw) => {
          setUnresolvedRawScan(raw);
          setShowUnresolvedBook(true);
        }}
      />}

      {error && !showManualForm && !editLivre && !showImportModal && (
        <div role="alert" className="bg-biblio-danger/10 text-biblio-danger p-4 rounded-lg text-sm flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          {error}
        </div>
      )}

      {catalogueError && <p role="alert" className="text-sm text-biblio-danger">{catalogueError} <button type="button" className="underline" onClick={() => fetchLivres()}>Réessayer</button></p>}

      {/* ── Search + status filters ── */}
      <div className="flex flex-col sm:flex-row gap-3">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-biblio-muted" />
          <input
            type="text"
            aria-label="Rechercher dans le catalogue"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="Rechercher (titre, auteur, ISBN, catégorie)..."
            className="w-full bg-biblio-card border border-white/10 rounded-lg pl-10 pr-4 py-3 text-biblio-text placeholder-biblio-muted focus:outline-none focus:ring-2 focus:ring-biblio-accent"
          />
        </div>
        <div className="flex gap-2 flex-wrap items-center">
          {[{ value: "tous", label: "Tous" }, ...STATUTS_LIVRE].map(
            ({ value, label }) => (
              <button
                key={value}
                onClick={() => setFiltreStatut(value)}
                className={`px-3 py-2 rounded-lg text-sm font-medium transition-colors ${
                  filtreStatut === value
                    ? "bg-biblio-accent text-white"
                    : "bg-white/5 text-biblio-muted hover:bg-white/10"
                }`}
              >
                {label}
              </button>
            ),
          )}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-x-3 gap-y-2 sm:max-w-xl sm:grid-cols-[minmax(0,1fr)_minmax(0,0.75fr)]">
        <label className="block min-w-0 text-sm font-medium text-biblio-muted">
          Catégorie
          <select
            value={filtreCategorie}
            onChange={(event) => {
              setFiltreCategorie(event.target.value);
              setPage(1);
            }}
            className="mt-1 block h-11 w-full min-w-0 truncate rounded-lg border border-white/10 bg-biblio-card px-3 text-base font-normal text-biblio-text focus:outline-none focus:ring-2 focus:ring-biblio-accent sm:text-sm"
          >
            <option value="">Toutes</option>
            {allCategories.map((category) => (
              <option key={category} value={category}>{category}</option>
            ))}
          </select>
        </label>
        <label className="block min-w-0 text-sm font-medium text-biblio-muted">
          Étagère
          <select
            value={filtreEtagere}
            onChange={(event) => {
              setFiltreEtagere(event.target.value);
              setPage(1);
            }}
            disabled={!shelves?.length}
            className="mt-1 block h-11 w-full min-w-0 truncate rounded-lg border border-white/10 bg-biblio-card px-3 text-base font-normal text-biblio-text focus:outline-none focus:ring-2 focus:ring-biblio-accent disabled:opacity-70 sm:text-sm"
          >
            <option value="">{allShelvesLabel}</option>
            {shelves?.map(({ shelf }) => (
              <option key={shelf} value={shelf}>{shelf}</option>
            ))}
          </select>
        </label>
        {shelvesError && (
          <button
            type="button"
            onClick={fetchShelves}
            className="col-span-2 justify-self-start text-sm text-biblio-accent underline"
          >
            Réessayer de charger les étagères
          </button>
        )}
      </div>

      {/* ── Tri + Vue toggle ── */}
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <p className="text-sm text-biblio-muted">
          {totalCount} résultat{totalCount !== 1 ? "s" : ""}
        </p>
        <div className="flex items-center gap-3">
          {/* Sort select */}
          <div className="relative">
            <select
              aria-label="Trier les livres"
              value={tri}
              onChange={(e) => setTri(e.target.value)}
              className="appearance-none bg-white/5 border border-white/10 rounded-lg pl-3 pr-8 py-2 text-sm text-biblio-text focus:outline-none focus:ring-2 focus:ring-biblio-accent cursor-pointer"
              style={{ colorScheme: "dark" }}
            >
              {TRI_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  Trier par : {o.label}
                </option>
              ))}
            </select>
          </div>

          {/* View toggle */}
          <div className="flex items-center bg-white/5 border border-white/10 rounded-lg p-1 gap-1">
            <button
              onClick={() => setVue("grille")}
              className={`p-1.5 rounded-md transition-colors ${
                vue === "grille"
                  ? "bg-biblio-accent text-white"
                  : "text-biblio-muted hover:text-biblio-text"
              }`}
              title="Vue grille" aria-pressed={vue === "grille"}
            >
              <LayoutGrid className="w-4 h-4" />
            </button>
            <button
              onClick={() => setVue("liste")}
              className={`p-1.5 rounded-md transition-colors ${
                vue === "liste"
                  ? "bg-biblio-accent text-white"
                  : "text-biblio-muted hover:text-biblio-text"
              }`}
              title="Vue liste" aria-pressed={vue === "liste"}
            >
              <List className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>

      {/* ── Bulk actions bar ── */}
      {selectedIds.size > 0 && (
        <div className="flex items-center gap-3 px-4 py-3 bg-biblio-accent/10 border border-biblio-accent/20 rounded-lg flex-wrap">
          <span className="text-sm font-medium text-biblio-accent">
            {selectedIds.size} sélectionné{selectedIds.size > 1 ? "s" : ""}
          </span>
          <button
            disabled={bulkLoading}
            onClick={() => setSelectedIds(new Map())}
            className="text-xs px-2 py-1 rounded bg-white/10 text-biblio-muted hover:bg-white/20 transition-colors"
          >
            Désélectionner
          </button>
          <div className="flex flex-wrap items-center gap-2 ml-auto">
            <button
              onClick={() => {
                const selected = livres.filter((l) => selectedIds.has(l.id));
                if (!printLabels(selected)) toast.warning("Autorisez les fenêtres d’impression dans votre navigateur, puis réessayez.");
              }}
              className="text-xs px-3 py-1 rounded bg-white/10 text-biblio-text hover:bg-white/20 transition-colors flex items-center gap-1"
            >
              Imprimer étiquettes
            </button>
            <select
              onChange={(e) => {
                if (e.target.value) applySelection("status", e.target.value);
                e.target.value = "";
              }}
              className="text-xs bg-white/10 border border-white/10 rounded px-2 py-1 text-biblio-text"
              defaultValue=""
              aria-label="Changer le statut des livres sélectionnés"
              disabled={bulkLoading || !canEdit}
            >
              <option value="" disabled>
                Changer statut…
              </option>
              {STATUTS_LIVRE.map((s) => (
                <option key={s.value} value={s.value}>
                  {s.label}
                </option>
              ))}
            </select>
            <button
              onClick={() => setConfirmBulk(true)}
              disabled={bulkLoading || !canDelete}
              className="text-xs px-3 py-1 rounded bg-biblio-danger/20 text-biblio-danger hover:bg-biblio-danger/30 transition-colors flex items-center gap-1 disabled:opacity-50"
            >
              <Trash2 className="w-3 h-3" />
              Supprimer
            </button>
          </div>
        </div>
      )}

      {/* ── Book display ── */}
      {loading ? (
        <div className="flex justify-center py-12">
          <Loader2 className="w-8 h-8 animate-spin text-biblio-accent" />
        </div>
      ) : catalogueError && !livresFiltres.length ? null : livresFiltres.length === 0 ? (
        <div className="text-center py-12 text-biblio-muted">
          {searchInput || filtreStatut !== "tous" || filtreCategorie || filtreEtagere
            ? "Aucun livre ne correspond à votre recherche."
            : "Aucun livre dans le catalogue. Ajoutez-en un par ISBN ou manuellement !"}
        </div>
      ) : vue === "grille" ? (
        <>
          <div data-motion-results key={livresPage.map(({ id }) => id).join("|")} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-5">
            {livresPage.map((livre) => (
              <LivreCard
                key={livre.id}
                livre={livre}
                onDelete={canDelete ? () => setConfirmDelete(livre) : undefined}
                onEdit={canEdit ? openEdit : undefined}
                onHistorique={canSeeLoans ? () => openHistorique(livre) : undefined}
                onQrCode={(l) => setQrLivre(l)}
                onDuplicate={canAdd && canEdit ? handleDuplicate : undefined}
                onCreatePret={can("prets_creer") ? handleCreatePretFromLivre : undefined}
                borrowCount={canSeeLoans ? borrowCounts[livre.id] : undefined}
              />
            ))}
          </div>
          <Pagination page={page} totalPages={totalPages} onPage={setPage} />
        </>
      ) : (
        <>
          <div className="bg-biblio-card border border-white/10 rounded-xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-white/10 text-left">
                    <th className="px-3 py-3 w-8">
                      <input
                        type="checkbox"
                        aria-label="Sélectionner tous les livres de cette page"
                        checked={
                          livres.length > 0 &&
                          selectedIds.size === livres.length
                        }
                        disabled={bulkLoading}
                        onChange={toggleSelectAll}
                        className="rounded accent-biblio-accent"
                      />
                    </th>
                    <th className="px-4 py-3 text-xs font-medium text-biblio-muted w-12">
                      Couverture
                    </th>
                    <th className="px-4 py-3 text-xs font-medium text-biblio-muted">
                      Titre
                    </th>
                    <th className="px-4 py-3 text-xs font-medium text-biblio-muted hidden md:table-cell">
                      Auteur
                    </th>
                    <th className="px-4 py-3 text-xs font-medium text-biblio-muted hidden lg:table-cell">
                      Catégorie
                    </th>
                    <th className="px-4 py-3 text-xs font-medium text-biblio-muted">
                      Statut
                    </th>
                    <th className="px-4 py-3 text-xs font-medium text-biblio-muted hidden xl:table-cell">
                      Emprunts
                    </th>
                    <th className="px-4 py-3 text-xs font-medium text-biblio-muted text-right">
                      Actions
                    </th>
                  </tr>
                </thead>
                <tbody data-motion-results key={livresPage.map(({ id }) => id).join("|")}>
                  {livresPage.map((livre) => {
                    const statut = normaliseStatut(
                      livre.statut ||
                        (livre.disponible ? "disponible" : "emprunte"),
                    );
                    const badgeClass =
                      STATUT_STYLE[statut] || "bg-white/10 text-biblio-muted";
                    return (
                      <tr
                        key={livre.id}
                        className={`border-b border-white/5 hover:bg-white/5 transition-colors ${selectedIds.has(livre.id) ? "bg-biblio-accent/5" : ""}`}
                      >
                        {/* Checkbox */}
                        <td className="px-3 py-2">
                          <input
                            type="checkbox"
                            aria-label={`Sélectionner ${livre.titre}`}
                            checked={selectedIds.has(livre.id)}
                            disabled={bulkLoading}
                            onChange={() => toggleSelect(livre)}
                            className="rounded accent-biblio-accent"
                          />
                        </td>
                        {/* Mini cover */}
                        <td className="px-4 py-2">
                          {livre.couverture_url ? (
                            <img
                              loading="lazy" decoding="async"
                              src={livre.couverture_url}
                              alt=""
                              className="w-8 h-10 object-contain rounded"
                            />
                          ) : (
                            <div className="w-8 h-10 bg-white/5 rounded flex items-center justify-center">
                              <BookOpen className="w-3.5 h-3.5 text-biblio-muted" />
                            </div>
                          )}
                        </td>
                        {/* Titre */}
                        <td className="px-4 py-2">
                          <p className="font-medium text-biblio-text line-clamp-1">
                            {livre.titre}
                          </p>
                          {livre.isbn && (
                            <p className="text-xs text-biblio-muted font-mono">
                              {livre.isbn}
                            </p>
                          )}
                        </td>
                        {/* Auteur */}
                        <td className="px-4 py-2 text-biblio-muted hidden md:table-cell">
                          {livre.auteur || "—"}
                        </td>
                        {/* Catégorie */}
                        <td className="px-4 py-2 hidden lg:table-cell">
                          {livre.categorie ? (
                            <span className="text-xs text-biblio-accent">
                              {livre.categorie}
                            </span>
                          ) : (
                            <span className="text-biblio-muted">—</span>
                          )}
                        </td>
                        {/* Statut */}
                        <td className="px-4 py-2">
                          <span
                            className={`text-xs font-medium px-2.5 py-1 rounded-full ${badgeClass}`}
                          >
                            {STATUT_LABEL[statut] ||
                              statut.charAt(0).toUpperCase() + statut.slice(1)}
                          </span>
                        </td>
                        {/* Emprunts */}
                        <td className="px-4 py-2 text-biblio-muted hidden xl:table-cell text-center">
                          {canSeeLoans && borrowCounts[livre.id] != null ? borrowCounts[livre.id] + "×" : "—"}
                        </td>
                        {/* Actions */}
                        <td className="px-4 py-2">
                          <div className="flex items-center gap-1 justify-end">
                            <button
                              onClick={() => setQrLivre(livre)}
                              className="p-1.5 rounded-lg text-biblio-muted hover:text-biblio-accent hover:bg-biblio-accent/10 transition-colors"
                              title="QR Code"
                            >
                              <QrCode className="w-3.5 h-3.5" />
                            </button>
                            {canSeeLoans && (
                              <button
                                type="button" title="Historique"
                                aria-label={`Historique de ${livre.titre}`}
                                onClick={() => openHistorique(livre)}
                                className="p-1.5 rounded-lg text-biblio-muted hover:text-biblio-text hover:bg-white/10 transition-colors"
                              >
                                <History className="w-3.5 h-3.5" />
                              </button>
                            )}
                            <button
                              onClick={() => handleDuplicate(livre)}
                              className="p-1.5 rounded-lg text-biblio-muted hover:text-biblio-text hover:bg-white/10 transition-colors"
                              title="Ajouter un exemplaire"
                              disabled={!canAdd || !canEdit}
                            >
                              <FileText className="w-3.5 h-3.5" />
                            </button>
                            <button
                              onClick={() => openEdit(livre)}
                              className="p-1.5 rounded-lg text-biblio-muted hover:text-biblio-text hover:bg-white/10 transition-colors"
                              title="Modifier"
                              disabled={!canEdit}
                            >
                              <Pencil className="w-3.5 h-3.5" />
                            </button>
                            <button
                              onClick={() => setConfirmDelete(livre)}
                              className="p-1.5 rounded-lg text-biblio-muted hover:text-biblio-danger hover:bg-biblio-danger/10 transition-colors"
                              title="Supprimer"
                              disabled={!canDelete}
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
          <Pagination page={page} totalPages={totalPages} onPage={setPage} />
        </>
      )}

      {/* ── MODAL : Ajout manuel ── */}
      <AnimatePresence>{canAdd && showManualForm && (
        <MotionOverlay role="dialog" aria-modal="true" aria-labelledby="manual-book-title" className="fixed inset-0 z-50 flex items-start justify-center bg-black/70 backdrop-blur-sm overflow-y-auto py-8 px-4">
          <div data-motion-panel className="bg-biblio-card rounded-2xl border border-white/10 w-full max-w-2xl shadow-2xl">
            <div className="flex items-center justify-between px-6 py-5 border-b border-white/10">
              <h2 id="manual-book-title" className="text-lg font-semibold flex items-center gap-2">
                <PlusCircle className="w-5 h-5 text-biblio-accent" /> Ajouter un
                livre manuellement
              </h2>
              <button
                aria-label="Fermer l’ajout manuel"
                disabled={manualLoading}
                onClick={() => {
                  if (manualLoading) return;
                  setShowManualForm(false);
                  setManualImagePreview(null);
                  setManualImageFile(null);
                  setPendingToAdd(null);
                }}
                className="text-biblio-muted hover:text-biblio-text"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleManualAdd} className="p-4 sm:p-6">
              <fieldset disabled={manualLoading} className="min-w-0 space-y-5">
              <div>
                <label className="text-xs font-medium text-biblio-muted block mb-2">
                  Image de couverture
                </label>
                <div className="flex gap-4 items-start flex-wrap">
                  <ImageUploadZone
                    preview={manualImagePreview}
                    onFileChange={(file) => {
                      if (!file) {
                        setManualImageFile(null);
                        setManualImagePreview(null);
                        return;
                      }
                      const invalid = validateImageFile(file);
                      if (invalid || !file.size) return setError(invalid || "L’image est vide.");
                      setError("");
                      setManualImageFile(file);
                      setManualImagePreview(URL.createObjectURL(file));
                    }}
                  />
                  {!manualImagePreview && (
                    <div className="flex-1 min-w-[180px]">
                      <p className="text-xs text-biblio-muted mb-1">
                        Ou entrer une URL
                      </p>
                      <input
                        aria-label="URL de la couverture"
                        value={manualForm.couverture_url}
                        onChange={(e) =>
                          setManualForm({
                            ...manualForm,
                            couverture_url: e.target.value,
                          })
                        }
                        placeholder="https://…"
                        className={INPUT_CLASS}
                      />
                    </div>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <Field label="Titre *" col2>
                  <input
                    required
                    value={manualForm.titre}
                    onChange={(e) =>
                      setManualForm({ ...manualForm, titre: e.target.value })
                    }
                    placeholder="Titre du livre"
                    className={INPUT_CLASS}
                  />
                </Field>
                <Field label="Auteur">
                  <input
                    value={manualForm.auteur}
                    onChange={(e) =>
                      setManualForm({ ...manualForm, auteur: e.target.value })
                    }
                    placeholder="Auteur"
                    className={INPUT_CLASS}
                  />
                </Field>
                <Field label="ISBN (optionnel)">
                  <input
                    value={manualForm.isbn}
                    onChange={(e) =>
                      setManualForm({ ...manualForm, isbn: e.target.value })
                    }
                    placeholder="978…"
                    className={INPUT_CLASS}
                  />
                </Field>
                <Field label="Éditeur">
                  <input
                    value={manualForm.editeur}
                    onChange={(e) =>
                      setManualForm({ ...manualForm, editeur: e.target.value })
                    }
                    placeholder="Éditeur"
                    className={INPUT_CLASS}
                  />
                </Field>
                <Field label="Année">
                  <input
                    value={manualForm.annee}
                    onChange={(e) =>
                      setManualForm({ ...manualForm, annee: e.target.value })
                    }
                    placeholder="2024"
                    className={INPUT_CLASS}
                  />
                </Field>
                <Field label="Langue">
                  <input
                    value={manualForm.langue}
                    onChange={(e) =>
                      setManualForm({ ...manualForm, langue: e.target.value })
                    }
                    placeholder="ex: Français"
                    className={INPUT_CLASS}
                  />
                </Field>
                <Field label="Catégorie *">
                  <select
                    value={manualForm.categorie}
                    onChange={(e) => {
                      setManualForm({ ...manualForm, categorie: e.target.value });
                      if (e.target.value !== CREATE_CATEGORY) setManualCustomCategory("");
                    }}
                    className={INPUT_CLASS}
                    style={{ colorScheme: "dark" }}
                  >
                    <option value="">— Choisir une catégorie —</option>
                    {selectableCategories.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                    <option value={CREATE_CATEGORY}>Créer une catégorie…</option>
                  </select>
                  {manualForm.categorie === CREATE_CATEGORY && (
                    <input
                      aria-label="Nom de la nouvelle catégorie"
                      value={manualCustomCategory}
                      onChange={(e) => setManualCustomCategory(e.target.value)}
                      placeholder="Nom de la nouvelle catégorie"
                      maxLength={80}
                      className={INPUT_CLASS + " mt-2"}
                    />
                  )}
                </Field>
                <Field label="Tags (séparés par virgules)">
                  <input
                    value={manualForm.tags}
                    onChange={(e) =>
                      setManualForm({ ...manualForm, tags: e.target.value })
                    }
                    placeholder="ex: science, jeunesse"
                    className={INPUT_CLASS}
                  />
                </Field>
                <Field label="Étagère *">
                  <input required autoCapitalize="characters"
                    value={manualForm.emplacement}
                    onChange={(e) =>
                      setManualForm({
                        ...manualForm,
                        emplacement: e.target.value,
                      })
                    }
                    placeholder="A1 à E5"
                    className={INPUT_CLASS}
                  />
                </Field>
                <Field label="Nb. exemplaires">
                  <input
                    type="number"
                    min="1"
                    value={manualForm.nb_exemplaires}
                    onChange={(e) =>
                      setManualForm({
                        ...manualForm,
                        nb_exemplaires: e.target.value,
                      })
                    }
                    className={INPUT_CLASS}
                  />
                </Field>
                <Field label="Statut initial" col2>
                  <select
                    value={manualForm.statut}
                    onChange={(e) =>
                      setManualForm({ ...manualForm, statut: e.target.value })
                    }
                    className={INPUT_CLASS}
                    style={{ colorScheme: "dark" }}
                  >
                    {STATUTS_LIVRE.map((s) => (
                      <option key={s.value} value={s.value}>
                        {s.label}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Résumé" col2>
                  <textarea
                    rows={3}
                    value={manualForm.resume}
                    onChange={(e) =>
                      setManualForm({ ...manualForm, resume: e.target.value })
                    }
                    placeholder="Résumé du livre…"
                    className={INPUT_CLASS + " resize-none"}
                  />
                </Field>
              </div>

              {error && <p role="alert" className="rounded-lg bg-biblio-danger/10 p-3 text-sm text-biblio-danger">{error}</p>}
              <div className="flex gap-3 pt-2">
                <button
                  type="submit"
                  disabled={manualLoading}
                  className="flex-1 py-2.5 bg-biblio-accent hover:bg-biblio-accent-hover disabled:opacity-50 text-white rounded-lg font-medium transition-colors flex items-center justify-center gap-2"
                >
                  {manualLoading ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Save className="w-4 h-4" />
                  )}
                  {manualLoading ? "Enregistrement…" : "Ajouter le livre"}
                </button>
                <button
                  type="button"
                  disabled={manualLoading}
                  onClick={() => {
                    setShowManualForm(false);
                    setManualImagePreview(null);
                    setManualImageFile(null);
                    setPendingToAdd(null);
                  }}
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

      {/* ── MODAL : Édition livre ── */}
      <AnimatePresence>{canEdit && editLivre && (
        <MotionOverlay role="dialog" aria-modal="true" aria-labelledby="edit-book-title" className="fixed inset-0 z-50 flex items-start justify-center bg-black/70 backdrop-blur-sm overflow-y-auto py-8 px-4">
          <div data-motion-panel className="bg-biblio-card rounded-2xl border border-white/10 w-full max-w-2xl shadow-2xl">
            <div className="flex items-center justify-between px-6 py-5 border-b border-white/10">
              <h2 id="edit-book-title" className="text-lg font-semibold flex items-center gap-2">
                <Pencil className="w-5 h-5 text-biblio-accent" /> Modifier le
                livre
              </h2>
              <button
                aria-label="Fermer la modification"
                disabled={editLoading}
                onClick={() => { setEditLivre(null); setEditImagePreview(null); setEditImageFile(null); }}
                className="text-biblio-muted hover:text-biblio-text"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleEditSave} className="p-4 sm:p-6">
              <fieldset disabled={editLoading} className="min-w-0 space-y-5">
              <div>
                <label className="text-xs font-medium text-biblio-muted block mb-2">
                  Image de couverture
                </label>
                <div className="flex gap-4 items-start flex-wrap">
                  {editCover && (
                    <div className="relative inline-block">
                      {editImagePreviewError ? (
                        <div className="flex h-32 w-24 flex-col items-center justify-center gap-1 rounded-lg border border-biblio-danger/50 bg-biblio-danger/10 p-2 text-center text-[11px] text-biblio-danger"><AlertCircle className="h-5 w-5" />Aperçu impossible</div>
                      ) : (
                        <img src={editCover} referrerPolicy="no-referrer" alt="Aperçu de couverture" className="h-32 max-w-40 rounded-lg border border-white/10 object-contain" onError={() => setEditImagePreviewError(true)} />
                      )}
                      {editImagePreview && (
                        <button
                          type="button"
                          aria-label="Annuler le changement de couverture"
                          onClick={() => {
                            setEditImageFile(null);
                            setEditImagePreview(null);
                            setEditImagePreviewError(false);
                          }}
                          className="absolute -top-2 -right-2 bg-biblio-danger rounded-full p-0.5"
                        >
                          <X className="w-3.5 h-3.5 text-white" />
                        </button>
                      )}
                    </div>
                  )}
                  <div className="flex-1 min-w-[180px] space-y-2">
                    {recoverable && !editImageFile && (
                      <button type="button" className="min-h-11 text-sm text-biblio-accent underline" onClick={() => {
                        setEditImageFile(recoverable.file);
                        setEditImagePreview(URL.createObjectURL(recoverable.file));
                        setEditImagePreviewError(false);
                      }}>
                        Reprendre la couverture déjà envoyée
                      </button>
                    )}
                    <label className="focus-within:ring-2 focus-within:ring-biblio-accent flex items-center gap-2 px-3 py-2 bg-white/5 border border-white/10 rounded-lg cursor-pointer hover:bg-white/10 text-sm text-biblio-muted transition-colors">
                      <ImagePlus className="w-4 h-4" />
                      {editImageFile ? editImageFile.name : "Changer l'image…"}
                      <input
                        type="file"
                        accept="image/jpeg,image/png,image/webp,image/heic,image/heif"
                        className="sr-only"
                        onChange={(e) => {
                          const file = e.target.files[0];
                          if (!file) return;
                          e.target.value = "";
                          const invalid = validateImageFile(file);
                          if (invalid || !file.size) return setError(invalid || "L’image est vide.");
                          setError("");
                          setEditImageFile(file);
                          setEditImagePreview(URL.createObjectURL(file));
                          setEditImagePreviewError(false);
                        }}
                      />
                    </label>
                    {!editImageFile && (
                      <input
                        aria-label="URL de la couverture"
                        value={editForm.couverture_url}
                        onChange={(e) => {
                          setEditImagePreviewError(false);
                          setEditForm({ ...editForm, couverture_url: e.target.value });
                        }}
                        placeholder="ou coller une URL…"
                        className={INPUT_CLASS + " text-xs"}
                      />
                    )}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <Field label="Titre *" col2>
                  <input
                    required
                    value={editForm.titre}
                    onChange={(e) =>
                      setEditForm({ ...editForm, titre: e.target.value })
                    }
                    placeholder="Titre"
                    className={INPUT_CLASS}
                  />
                </Field>
                <Field label="Auteur">
                  <input
                    value={editForm.auteur}
                    onChange={(e) =>
                      setEditForm({ ...editForm, auteur: e.target.value })
                    }
                    placeholder="Auteur"
                    className={INPUT_CLASS}
                  />
                </Field>
                <Field label="ISBN">
                  <input
                    value={editForm.isbn}
                    onChange={(e) =>
                      setEditForm({ ...editForm, isbn: e.target.value })
                    }
                    placeholder="ISBN"
                    className={INPUT_CLASS}
                  />
                </Field>
                <Field label="Éditeur">
                  <input
                    value={editForm.editeur}
                    onChange={(e) =>
                      setEditForm({ ...editForm, editeur: e.target.value })
                    }
                    placeholder="Éditeur"
                    className={INPUT_CLASS}
                  />
                </Field>
                <Field label="Année">
                  <input
                    value={editForm.annee}
                    onChange={(e) =>
                      setEditForm({ ...editForm, annee: e.target.value })
                    }
                    placeholder="Année"
                    className={INPUT_CLASS}
                  />
                </Field>
                <Field label="Langue">
                  <input
                    value={editForm.langue}
                    onChange={(e) =>
                      setEditForm({ ...editForm, langue: e.target.value })
                    }
                    placeholder="ex: Français, Anglais…"
                    className={INPUT_CLASS}
                  />
                </Field>
                <Field label="Catégorie *">
                  <select
                    value={editForm.categorie}
                    onChange={(e) => {
                      setEditForm({ ...editForm, categorie: e.target.value });
                      if (e.target.value !== CREATE_CATEGORY) setEditCustomCategory("");
                    }}
                    className={INPUT_CLASS}
                    style={{ colorScheme: "dark" }}
                  >
                    <option value="">— Choisir une catégorie —</option>
                    {selectableCategories.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                    <option value={CREATE_CATEGORY}>Créer une catégorie…</option>
                  </select>
                  {editForm.categorie === CREATE_CATEGORY && (
                    <input
                      aria-label="Nom de la nouvelle catégorie"
                      value={editCustomCategory}
                      onChange={(e) => setEditCustomCategory(e.target.value)}
                      placeholder="Nom de la nouvelle catégorie"
                      maxLength={80}
                      className={INPUT_CLASS + " mt-2"}
                    />
                  )}
                </Field>
                <Field label="Tags (séparés par virgules)">
                  <input
                    value={editForm.tags}
                    onChange={(e) =>
                      setEditForm({ ...editForm, tags: e.target.value })
                    }
                    placeholder="ex: algorithme, python, débutant"
                    className={INPUT_CLASS}
                  />
                </Field>
                <Field label="Étagère *">
                  <input required autoCapitalize="characters"
                    value={editForm.emplacement}
                    onChange={(e) =>
                      setEditForm({ ...editForm, emplacement: e.target.value })
                    }
                    placeholder="A1 à E5"
                    className={INPUT_CLASS}
                  />
                </Field>
                <Field label="Nb. exemplaires">
                  <input
                    type="number"
                    min="1"
                    value={editForm.nb_exemplaires}
                    onChange={(e) =>
                      setEditForm({
                        ...editForm,
                        nb_exemplaires: e.target.value,
                      })
                    }
                    className={INPUT_CLASS}
                  />
                </Field>
                <Field label="Statut" col2>
                  <select
                    value={editForm.statut}
                    onChange={(e) =>
                      setEditForm({ ...editForm, statut: e.target.value })
                    }
                    className={INPUT_CLASS}
                    style={{ colorScheme: "dark" }}
                  >
                    {STATUTS_LIVRE.map((s) => (
                      <option key={s.value} value={s.value}>
                        {s.label}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Résumé" col2>
                  <textarea
                    rows={3}
                    value={editForm.resume}
                    onChange={(e) =>
                      setEditForm({ ...editForm, resume: e.target.value })
                    }
                    placeholder="Résumé du livre…"
                    className={INPUT_CLASS + " resize-none"}
                  />
                </Field>
                <Field label="Description" col2>
                  <textarea
                    rows={3}
                    value={editForm.description}
                    onChange={(e) =>
                      setEditForm({ ...editForm, description: e.target.value })
                    }
                    placeholder="Description détaillée…"
                    className={INPUT_CLASS + " resize-none"}
                  />
                </Field>
              </div>

              {error && <p role="alert" className="rounded-lg bg-biblio-danger/10 p-3 text-sm text-biblio-danger">{error}</p>}
              <div className="flex gap-3 pt-2">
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
                  disabled={editLoading}
                onClick={() => { setEditLivre(null); setEditImagePreview(null); setEditImageFile(null); }}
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

      {/* ── MODAL : Historique ── */}
      <AnimatePresence>{canSeeLoans && historique && (
        <MotionOverlay role="dialog" aria-modal="true" aria-labelledby="book-history-title" className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm px-4">
          <div data-motion-panel className="max-h-[90dvh] overflow-y-auto bg-biblio-card rounded-2xl border border-white/10 w-full max-w-xl shadow-2xl">
            <div className="flex items-center justify-between gap-2 px-6 py-4 border-b border-white/10">
              <h2 id="book-history-title" className="min-w-0 text-base font-semibold [overflow-wrap:anywhere]">
                Historique — {historique.livre.titre}
              </h2>
              <button
                aria-label="Fermer l’historique"
                onClick={closeHistorique}
                className="grid size-11 shrink-0 place-items-center text-biblio-muted hover:text-biblio-text"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-6 max-h-96 overflow-y-auto">
              {historique.loading ? (
                <p role="status" className="py-4 text-center text-sm text-biblio-muted">Chargement de l’historique…</p>
              ) : historique.failed ? (
                <div role="alert" className="text-sm text-biblio-danger">
                  Historique indisponible. <button type="button" className="underline" onClick={() => openHistorique(historique.livre, historique.page)}>Réessayer</button>
                </div>
              ) : historique.data.length === 0 ? (
                <p className="text-sm text-biblio-muted text-center py-4">
                  Aucun prêt enregistré pour ce livre.
                </p>
              ) : (
                <div className="space-y-3">
                  {historique.data.map((p) => {
                    const status = getPretStatut(p);
                    const badge = status === "retourné" ? "bg-biblio-success/20 text-biblio-success"
                      : status === "en_cours" ? "bg-biblio-warning/20 text-biblio-warning"
                      : "bg-biblio-danger/20 text-biblio-danger";
                    return <div
                      key={p.id}
                      className="flex items-center justify-between text-sm border-b border-white/5 pb-3"
                    >
                      <div>
                        <p>
                          {p.etudiants
                            ? `${p.etudiants.prenom} ${p.etudiants.nom}`
                            : "—"}
                        </p>
                        <p className="text-xs text-biblio-muted">
                          {formatDate(p.date_pret)}
                        </p>
                      </div>
                      <span className={`shrink-0 rounded-full px-2 py-1 text-xs ${badge}`}>
                        {PRET_LABELS[status]}
                      </span>
                    </div>;
                  })}
                </div>
              )}
            </div>
            {historique.totalPages > 1 && (
              <nav className="px-4 pb-5" aria-label="Pages de l’historique des prêts">
                <Pagination page={historique.page} totalPages={historique.totalPages} onPage={number => openHistorique(historique.livre, number)} />
              </nav>
            )}
          </div>
        </MotionOverlay>
      )}</AnimatePresence>

      {/* ── MODAL : Import CSV ── */}
      <AnimatePresence>{canAdd && showImportModal && (
        <MotionOverlay role="dialog" aria-modal="true" aria-labelledby="csv-book-title" className="fixed inset-0 z-50 flex items-start justify-center bg-black/70 backdrop-blur-sm overflow-y-auto py-8 px-4">
          <div data-motion-panel className="bg-biblio-card rounded-2xl border border-white/10 w-full max-w-3xl shadow-2xl">
            <div className="flex items-center justify-between px-6 py-5 border-b border-white/10">
              <h2 id="csv-book-title" className="text-lg font-semibold flex items-center gap-2">
                <Upload className="w-5 h-5 text-biblio-accent" /> Import CSV
              </h2>
              <button
                aria-label="Fermer l’import"
                disabled={importLoading} onClick={closeImport}
                className="text-biblio-muted hover:text-biblio-text"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-6 space-y-5">
              {error && <p role="alert" className="text-sm text-biblio-danger">{error}</p>}
              {importSuccess !== null ? (
                <div className="flex flex-col items-center gap-3 py-6">
                  <CheckCircle2 className="w-12 h-12 text-biblio-success" />
                  <p className="text-lg font-semibold text-biblio-text">
                    {importSuccess.inserted} livre{importSuccess.inserted !== 1 ? "s" : ""}{" "}
                    importé
                    {importSuccess.inserted !== 1 ? "s" : ""} avec succès !
                  </p>
                  {importSuccess.skipped > 0 && (
                    <p className="text-sm text-biblio-muted">
                      {importSuccess.skipped} doublon{importSuccess.skipped !== 1 ? "s" : ""} ignoré{importSuccess.skipped !== 1 ? "s" : ""}.
                    </p>
                  )}
                  <button
                    disabled={importLoading} onClick={closeImport}
                    className="mt-2 px-6 py-2.5 bg-biblio-accent hover:bg-biblio-accent-hover text-white rounded-lg font-medium transition-colors"
                  >
                    Fermer
                  </button>
                </div>
              ) : (
                <>
                  <div className="space-y-2">
                    <p className="text-sm text-biblio-muted">
                      Titre, catégorie et emplacement (A1 à E5) sont obligatoires. Colonnes principales :{" "}
                      <span className="font-mono text-biblio-accent">
                        {CSV_COLUMNS.join(", ")}
                      </span>
                    </p>
                    <label className="focus-within:ring-2 focus-within:ring-biblio-accent flex items-center gap-3 px-4 py-3 bg-white/5 border-2 border-dashed border-white/20 rounded-lg cursor-pointer hover:border-biblio-accent/50 hover:bg-biblio-accent/5 transition-colors w-full">
                      <Upload className="w-5 h-5 text-biblio-muted shrink-0" />
                      <span className="text-sm text-biblio-muted">
                        {csvRows.length > 0
                          ? `${csvRows.length} ligne(s) chargée(s) — cliquer pour changer`
                          : "Cliquer pour sélectionner un fichier CSV"}
                      </span>
                      <input
                        type="file"
                        disabled={importLoading}
                        accept=".csv,text/csv"
                        className="sr-only"
                        onChange={handleCsvFileChange}
                      />
                    </label>
                  </div>

                  {/* Preview */}
                  {csvRows.length > 0 && (
                    <div>
                      <p className="text-xs font-medium text-biblio-muted mb-2">
                        Aperçu (5 premières lignes sur {csvRows.length}) :
                      </p>
                      <div className="overflow-x-auto rounded-lg border border-white/10">
                        <table className="w-full text-xs">
                          <thead>
                            <tr className="bg-white/5 border-b border-white/10">
                              {CSV_COLUMNS.map((col) => (
                                <th
                                  key={col}
                                  className="px-3 py-2 text-left text-biblio-muted font-medium capitalize"
                                >
                                  {col}
                                </th>
                              ))}
                            </tr>
                          </thead>
                          <tbody>
                            {csvRows.slice(0, 5).map((row, i) => (
                              <tr
                                key={i}
                                className="border-b border-white/5 hover:bg-white/5"
                              >
                                {CSV_COLUMNS.map((col) => (
                                  <td
                                    key={col}
                                    className="px-3 py-2 text-biblio-text max-w-[140px] truncate"
                                  >
                                    {row[col] || "—"}
                                  </td>
                                ))}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}

                  <div className="flex gap-3 pt-2">
                    <button
                      onClick={handleCsvImport}
                      disabled={csvRows.length === 0 || importLoading}
                      className="flex-1 py-2.5 bg-biblio-accent hover:bg-biblio-accent-hover disabled:opacity-50 text-white rounded-lg font-medium transition-colors flex items-center justify-center gap-2"
                    >
                      {importLoading ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <Upload className="w-4 h-4" />
                      )}
                      {importLoading
                        ? "Import en cours…"
                        : `Importer ${csvRows.length} livre${csvRows.length !== 1 ? "s" : ""}`}
                    </button>
                    <button
                      type="button"
                      disabled={importLoading} onClick={closeImport}
                      className="px-6 py-2.5 bg-white/10 hover:bg-white/20 text-biblio-text rounded-lg font-medium transition-colors"
                    >
                      Annuler
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        </MotionOverlay>
      )}</AnimatePresence>

      {/* ── Confirm delete ── */}
      <AnimatePresence>
        {canDelete && confirmBulk && selectedIds.size > 0 && (
          <ConfirmModal
            key="bulk-delete"
            title="Supprimer la sélection"
            message={`Supprimer définitivement les ${selectedIds.size} fiche(s) sélectionnée(s) sur cette page, avec tous leurs exemplaires ?`}
            danger
            onConfirm={() => applySelection("delete")}
            onCancel={() => setConfirmBulk(false)}
          />
        )}
        {canDelete && confirmDelete && (
          <ConfirmModal
            key="single-delete"
            title="Supprimer le livre"
            message={`Supprimer définitivement « ${confirmDelete.titre} » et tous ses exemplaires ?`}
            danger
            onConfirm={handleDeleteConfirmed}
            onCancel={() => setConfirmDelete(null)}
          />
        )}
      </AnimatePresence>

      <AnimatePresence>
        {showExportModal && (
          <ExportModal
            title="Exporter le catalogue"
            onClose={() => setShowExportModal(false)}
            onExport={handleExport}
          />
        )}
      </AnimatePresence>

      {canAdd && showCameraScanner && (
        <ISBNScanner
          mode="isbn"
          onScan={handleCameraScan}
          onClose={() => setShowCameraScanner(false)}
        />
      )}

      <AnimatePresence>
        {canAdd && showUnresolvedBook && (
          <UnresolvedBookModal
            rawScan={unresolvedRawScan}
            onClose={() => setShowUnresolvedBook(false)}
            onQueued={(result) => {
              setShowUnresolvedBook(false);
              if (result?.offline) setError("Livre enregistré sur cet appareil : il sera synchronisé au retour de la connexion. Ne videz pas les données du navigateur avant la synchronisation.");
              fetchPendingCount();
            }}
          />
        )}
      </AnimatePresence>

      <AnimatePresence>
        {canAdd && showPendingBooks && (
          <PendingBooksModal
            onClose={() => {
              setShowPendingBooks(false);
              fetchPendingCount();
            }}
            onCreate={() => {
              setShowPendingBooks(false);
              setUnresolvedRawScan("");
              setShowUnresolvedBook(true);
            }}
            onAdd={(book) => {
              setPendingToAdd(book);
              setManualImageFile(null);
              setManualImagePreview(null);
              setManualCustomCategory("");
              setManualForm({
                ...emptyManualForm,
                titre: book.titre_suggere || "",
                auteur: book.auteur_suggere || "",
                isbn: book.isbn || "",
                emplacement: formatShelfLocation(book.emplacement) || "",
                // Les textes OCR des photos privées ne sont pas des descriptions publiques.
              });
              setShowPendingBooks(false);
              setError("");
              setShowManualForm(true);
            }}
          />
        )}
      </AnimatePresence>

      <AnimatePresence>
        {qrLivre && (
          <QRCodeModal livre={qrLivre} onClose={() => setQrLivre(null)} />
        )}
      </AnimatePresence>
    </div>
  );
}

if (import.meta.env.DEV) {
  ImageUploadZone.propTypes = {
    preview: PropTypes.string,
    onFileChange: PropTypes.func.isRequired,
    label: PropTypes.string,
  };
  Field.propTypes = {
    label: PropTypes.string.isRequired,
    children: PropTypes.node.isRequired,
    col2: PropTypes.bool,
  };
}
