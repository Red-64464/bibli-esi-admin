import PropTypes from "prop-types";
import { AnimatePresence } from "motion/react";
import MotionOverlay from "../components/MotionOverlay";
import { useState, useEffect, useRef, useCallback } from "react";
import { useNavigate } from "react-router-dom";
import Papa from "papaparse";
import { supabase } from "../lib/supabase";
import { logActivity } from "../lib/activityLog";
import { useAuth } from "../contexts/AuthContext";
import { useDebounce } from "../lib/utils";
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
import { bookSchema, externalBookSchema, parseOrMessage } from "../lib/validation";
import { enqueueOfflineAction, shouldQueueWriteError } from "../lib/offlineQueue";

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
  nb_pages: "",
  nb_exemplaires: 1,
  statut: "disponible",
  couverture_url: "",
  resume: "",
  description: "",
};

const PAGE_SIZE_GRID = 24;
const PAGE_SIZE_LIST = 50;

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
            onClick={() => onFileChange(null)}
            className="absolute -top-2 -right-2 bg-biblio-danger rounded-full p-0.5"
          >
            <X className="w-3.5 h-3.5 text-white" />
          </button>
        </div>
      ) : (
        <label className="flex flex-col items-center justify-center gap-2 h-24 w-48 border-2 border-dashed border-white/20 rounded-lg cursor-pointer hover:border-biblio-accent/50 hover:bg-biblio-accent/5 transition-colors">
          <ImagePlus className="w-6 h-6 text-biblio-muted" />
          <span className="text-xs text-biblio-muted text-center px-2">
            {label}
          </span>
          <input
            type="file"
            accept="image/*"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files[0];
              if (file) onFileChange(file);
            }}
          />
        </label>
      )}
    </div>
  );
}

const CATALOG_COLUMNS = [
  "titre", "sous_titre", "auteur", "isbn", "editeur", "annee", "langue",
  "categorie", "tags", "resume", "description", "emplacement", "nb_pages", "nb_exemplaires",
  "statut", "disponible", "couverture_url",
];

function catalogInsertPayload(book) {
  return Object.fromEntries(
    CATALOG_COLUMNS
      .filter((column) => book[column] !== undefined)
      .map((column) => [column, book[column]]),
  );
}

function Field({ label, children, col2 = false }) {
  return (
    <div className={col2 ? "sm:col-span-2" : ""}>
      <label className="text-xs font-medium text-biblio-muted block mb-1">
        {label}
      </label>
      {children}
    </div>
  );
}

export default function Livres() {
  const { session } = useAuth();
  const navigate = useNavigate();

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
  const bookRequest = useRef(0);

  // Search with debounce
  const [searchInput, setSearchInput] = useState("");
  const recherche = useDebounce(searchInput, 300);

  // View + sort + pagination
  const [vue, setVue] = useState("grille"); // 'grille' | 'liste'
  const [tri, setTri] = useState("date_ajout");
  const [page, setPage] = useState(1);

  // Borrow counts
  const [borrowCounts, setBorrowCounts] = useState({});

  // Edit modal
  const [editLivre, setEditLivre] = useState(null);
  const [editForm, setEditForm] = useState({});
  const [editLoading, setEditLoading] = useState(false);
  const [editImageFile, setEditImageFile] = useState(null);
  const [editImagePreview, setEditImagePreview] = useState(null);
  const [editImagePreviewError, setEditImagePreviewError] = useState(false);

  // Manual add modal
  const [showManualForm, setShowManualForm] = useState(false);
  const [manualForm, setManualForm] = useState(emptyManualForm);
  const [manualLoading, setManualLoading] = useState(false);
  const [manualImageFile, setManualImageFile] = useState(null);
  const [manualImagePreview, setManualImagePreview] = useState(null);
  const [manualCustomCategory, setManualCustomCategory] = useState("");
  const [editCustomCategory, setEditCustomCategory] = useState("");
  const [allCategories, setAllCategories] = useState([]);

  // History modal
  const [historique, setHistorique] = useState(null);

  // Camera scanner
  const [showCameraScanner, setShowCameraScanner] = useState(false);
  const [scannedIsbn, setScannedIsbn] = useState(null);
  const [showUnresolvedBook, setShowUnresolvedBook] = useState(false);
  const [unresolvedRawScan, setUnresolvedRawScan] = useState("");
  const [showPendingBooks, setShowPendingBooks] = useState(false);
  const [pendingCount, setPendingCount] = useState(0);
  const [pendingToAdd, setPendingToAdd] = useState(null);

  // QR code modal
  const [qrLivre, setQrLivre] = useState(null);

  // Export modal
  const [showExportModal, setShowExportModal] = useState(false);

  // Confirm delete modal
  const [confirmDelete, setConfirmDelete] = useState(null); // livre id

  // CSV Import modal
  const [showImportModal, setShowImportModal] = useState(false);
  const [csvRows, setCsvRows] = useState([]); // all parsed rows
  const [importLoading, setImportLoading] = useState(false);
  const [importSuccess, setImportSuccess] = useState(null); // { inserted, skipped }

  // Bulk selection
  const [selectedIds, setSelectedIds] = useState(new Set());
  const [bulkLoading, setBulkLoading] = useState(false);

  const toggleSelect = (id) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectAll = () => {
    if (selectedIds.size === livres.length) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(livres.map((l) => l.id)));
    }
  };

  const handleBulkDelete = async () => {
    if (!selectedIds.size) return;
    setBulkLoading(true);
    try {
      const ids = [...selectedIds];
      const { error: err } = await supabase
        .from("bibli_livres")
        .delete()
        .in("id", ids);
      if (err) throw err;
      await logActivity({
        action_type: "livres_suppression_masse",
        description: `${ids.length} livre(s) supprimé(s) en masse`,
        user_info: session?.username || "",
      });
      setSelectedIds(new Set());
      await fetchLivres();
    } catch (err) {
      setError("Erreur suppression en masse : " + err.message);
    } finally {
      setBulkLoading(false);
    }
  };

  const handleBulkStatusChange = async (newStatut) => {
    if (!selectedIds.size) return;
    setBulkLoading(true);
    try {
      const ids = [...selectedIds];
      const { error: err } = await supabase
        .from("bibli_livres")
        .update({
          statut: newStatut,
          disponible: newStatut === "disponible",
        })
        .in("id", ids);
      if (err) throw err;
      await logActivity({
        action_type: "livres_statut_masse",
        description: `${ids.length} livre(s) → statut "${newStatut}"`,
        user_info: session?.username || "",
      });
      setSelectedIds(new Set());
      await fetchLivres();
    } catch (err) {
      setError("Erreur changement statut en masse : " + err.message);
    } finally {
      setBulkLoading(false);
    }
  };

  useEffect(() => {
    fetchBorrowCounts();
    fetchPendingCount();
    fetchCategories();
    fetchShelves();
  }, []);

  useRealtimeTables(["bibli_livres", "bibli_categories", "bibli_prets", "bibli_pending_books"], (changed) => {
    if (changed.has("bibli_livres")) {
      fetchLivres(true);
      fetchShelves();
    }
    if (changed.has("bibli_prets")) fetchBorrowCounts();
    if (changed.has("bibli_pending_books")) fetchPendingCount();
    if (changed.has("bibli_categories")) fetchCategories();
  });

  // Reset page when filters/search/view change
  useEffect(() => {
    setPage(1);
  }, [recherche, filtreStatut, filtreCategorie, filtreEtagere, vue, tri]);

  const fetchLivres = useCallback(async (background = false) => {
    const request = ++bookRequest.current;
    try {
      if (!background) setLoading(true);
      const pageSize = vue === "grille" ? PAGE_SIZE_GRID : PAGE_SIZE_LIST;
      const from = (page - 1) * pageSize;
      const to = from + pageSize - 1;

      let query = supabase.from("bibli_livres").select("*", { count: "exact" });

      // Server-side search
      if (recherche) {
        query = query.or(
          `titre.ilike.%${recherche}%,auteur.ilike.%${recherche}%,isbn.ilike.%${recherche}%,categorie.ilike.%${recherche}%`,
        );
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

      query = query.range(from, to);

      const { data, error: err, count } = await query;
      if (request !== bookRequest.current) return;
      if (err) throw err;
      setLivres(data || []);
      setTotalCount(count || 0);
    } catch (err) {
      if (request === bookRequest.current) {
        setError("Impossible de charger les livres : " + err.message);
      }
    } finally {
      if (request === bookRequest.current) setLoading(false);
    }
  }, [recherche, filtreStatut, filtreCategorie, activeShelf, vue, tri, page]);

  useEffect(() => { fetchLivres(); }, [fetchLivres]);

  const fetchBorrowCounts = async () => {
    try {
      const { data } = await supabase.from("bibli_prets").select("livre_id");
      const counts = {};
      (data || []).forEach((p) => {
        counts[p.livre_id] = (counts[p.livre_id] || 0) + 1;
      });
      setBorrowCounts(counts);
    } catch {
      // non-critical, ignore
    }
  };

  const fetchPendingCount = async () => {
    const { count } = await supabase
      .from("bibli_pending_books")
      .select("id", { count: "exact", head: true })
      .in("status", ["pending", "researching", "ready"]);
    setPendingCount(count || 0);
  };

  const uploadCover = async (file) => {
    const { blob, path } = await prepareCoverUpload(file);
    const { error } = await supabase.storage
      .from("bibli-covers")
      .upload(path, blob, {
        contentType: blob.type || "image/jpeg",
        cacheControl: "86400",
      });
    if (error)
      throw new Error(
        "Upload image échoué : " +
          error.message +
          " (créez un bucket public nommé 'covers' dans Supabase Storage)",
      );
    const { data } = supabase.storage.from("bibli-covers").getPublicUrl(path);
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
    const filename = `cover_${Date.now()}.${ext}`;
    return { blob: compressed, path: filename };
  };

  const removePendingBook = async (pendingBook) => {
    const paths = [pendingBook.cover_path, pendingBook.evidence_path].filter(Boolean);
    if (paths.length) {
      const { error: storageError } = await supabase.storage
        .from("bibli-pending-books")
        .remove(paths);
      if (storageError) throw storageError;
    }
    const { error: recordError } = await supabase
      .from("bibli_pending_books")
      .delete()
      .eq("id", pendingBook.id);
    if (recordError) throw recordError;
  };

  const handleAddBook = async (bookData) => {
    try {
      // Ne transmettre que les colonnes prises en charge par bibli_livres.
      const { data: catalogBook, error: validationError } = parseOrMessage(externalBookSchema, {
        titre: bookData.titre?.trim() || "Livre sans titre",
        sous_titre: bookData.sous_titre || null,
        auteur: bookData.auteur || null,
        isbn: bookData.isbn || null,
        editeur: bookData.editeur || null,
        annee: bookData.annee || null,
        langue: bookData.langue || null,
        categorie: bookData.categorie || null,
        tags: Array.isArray(bookData.tags) ? bookData.tags : [],
        resume: bookData.resume || null,
        description: bookData.description || null,
        emplacement: bookData.emplacement || null,
        nb_pages: bookData.nb_pages ?? null,
        couverture_url: bookData.couverture_url || null,
      });
      if (validationError) {
        setError(validationError);
        return;
      }
      if (!catalogBook.categorie?.trim()) {
        setError("Choisissez une catégorie avant d'ajouter le livre.");
        return;
      }
      // Duplicate detection: check by ISBN or exact title+author
      if (catalogBook.isbn) {
        const { data: existing } = await supabase
          .from("bibli_livres")
          .select("id, titre, isbn")
          .eq("isbn", catalogBook.isbn)
          .limit(1);
        if (existing?.length) {
          setError(
            `Doublon détecté : « ${existing[0].titre} » a déjà cet ISBN (${catalogBook.isbn}).`,
          );
          return;
        }
      }
      if (catalogBook.titre) {
        const { data: byTitle } = await supabase
          .from("bibli_livres")
          .select("id, titre, auteur")
          .ilike("titre", catalogBook.titre);
        const dup = byTitle?.find(
          (l) =>
            l.auteur?.toLowerCase() === (catalogBook.auteur || "").toLowerCase(),
        );
        if (dup) {
          setError(
            `Doublon possible : « ${dup.titre} » du même auteur existe déjà.`,
          );
          return;
        }
      }

      const payload = {
        ...catalogBook,
        statut: "disponible",
        disponible: true,
        nb_exemplaires: 1,
      };
      const { error: err } = await supabase.from("bibli_livres").insert([payload]);
      if (err) {
        if (err.code === "23505")
          setError("Ce livre (ISBN) existe déjà dans la base.");
        else throw err;
        return;
      }
      await logActivity({
        action_type: "livre_ajoute",
        description: `Livre « ${bookData.titre} » ajouté (ISBN: ${bookData.isbn || "—"} | Auteur: ${bookData.auteur || "—"} | Catégorie: ${bookData.categorie || "—"} | Langue: ${bookData.langue || "—"} | Année: ${bookData.annee || "—"})`,
        user_info: session?.username || "",
      });
      setError("");
      await fetchLivres();
      await fetchCategories();
    } catch (err) {
      if (shouldQueueWriteError(err)) {
        await enqueueOfflineAction({
          type: "book:create",
          label: `Livre : ${bookData.titre || "sans titre"}`,
          payload: {
            titre: bookData.titre?.trim() || "Livre sans titre",
            auteur: bookData.auteur || null,
            isbn: bookData.isbn || null,
            editeur: bookData.editeur || null,
            annee: bookData.annee || null,
            langue: bookData.langue || null,
            categorie: bookData.categorie || null,
            tags: Array.isArray(bookData.tags) ? bookData.tags : [],
            resume: bookData.resume || null,
            description: bookData.description || null,
            emplacement: bookData.emplacement || null,
            nb_pages: bookData.nb_pages ?? null,
            couverture_url: bookData.couverture_url || null,
            statut: "disponible",
            disponible: true,
            nb_exemplaires: 1,
          },
        });
        setError("Supabase est indisponible : le livre est sauvegardé localement et sera synchronisé plus tard.");
        return;
      }
      setError("Erreur lors de l'ajout : " + err.message);
    }
  };

  const handleCameraScan = async (raw) => {
    setShowCameraScanner(false);
    if (raw.startsWith("biblesi://livre/")) {
      const id = raw.replace("biblesi://livre/", "");
      const found = livres.find((l) => l.id === id);
      if (found) {
        openEdit(found);
        return;
      }
    }
    const cleanIsbn = raw.replace(/[-\s]/g, "").trim();
    setScannedIsbn(cleanIsbn);
  };

  const handleManualAdd = async (e) => {
    e.preventDefault();
    if (!manualForm.titre.trim()) return;
    const categorie = resolveCategorySelection(
      manualForm.categorie,
      manualCustomCategory,
    );
    if (!categorie) {
      setError("Choisissez une catégorie ou indiquez le nom de la nouvelle catégorie.");
      return;
    }
    const bookInput = { ...manualForm, categorie };
    setManualLoading(true);
    setError("");
    try {
      // Duplicate detection
      if (bookInput.isbn) {
        const { data: existing } = await supabase
          .from("bibli_livres")
          .select("id, titre, isbn")
          .eq("isbn", bookInput.isbn.trim())
          .limit(1);
        if (existing?.length) {
          setError(
            `Doublon détecté : « ${existing[0].titre} » a déjà cet ISBN (${bookInput.isbn}).`,
          );
          setManualLoading(false);
          return;
        }
      }

      const tagsArray = bookInput.tags
        ? bookInput.tags
            .split(",")
            .map((t) => t.trim())
            .filter(Boolean)
        : [];
      const { data: validatedBook, error: validationError } = parseOrMessage(bookSchema, {
        ...bookInput,
        tags: tagsArray,
      });
      if (validationError) {
        setError(validationError);
        setManualLoading(false);
        return;
      }
      if (validatedBook.titre) {
        const { data: byTitle } = await supabase
          .from("bibli_livres")
          .select("id, titre, auteur")
          .ilike("titre", validatedBook.titre);
        const duplicate = byTitle?.find(
          (book) =>
            book.auteur?.toLowerCase() ===
            (validatedBook.auteur || "").toLowerCase(),
        );
        if (duplicate) {
          setError(
            `Doublon possible : « ${duplicate.titre} » du même auteur existe déjà.`,
          );
          setManualLoading(false);
          return;
        }
      }
      let couverture_url = validatedBook.couverture_url;
      let queuedCover = null;
      if (manualImageFile) {
        queuedCover = await prepareCoverUpload(manualImageFile);
        const { error: uploadError } = await supabase.storage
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
        tags: validatedBook.tags || [],
        disponible: validatedBook.statut === "disponible",
        couverture_url: couverture_url || null,
      };
      const { data: createdBook, error: err } = await supabase.from("bibli_livres").insert([payload]).select("id").single();
      if (err) throw err;
      let pendingCleanupError = "";
      if (pendingToAdd && createdBook?.id) {
        try {
          await removePendingBook(pendingToAdd);
        } catch (pendingError) {
          pendingCleanupError =
            "Le livre a été ajouté, mais la fiche à identifier doit encore être supprimée : " +
            pendingError.message;
        }
      }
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
      await fetchLivres();
      await fetchCategories();
      await fetchPendingCount();
    } catch (err) {
      if (shouldQueueWriteError(err)) {
        const tagsArray = bookInput.tags
          ? bookInput.tags.split(",").map((t) => t.trim()).filter(Boolean)
          : [];
        const { data: validatedBook } = parseOrMessage(bookSchema, {
          ...bookInput,
          tags: tagsArray,
        });
        let coverFile = null;
        if (manualImageFile) {
          coverFile = await prepareCoverUpload(manualImageFile);
        }
        await enqueueOfflineAction({
          type: "book:create",
          label: `Livre manuel : ${validatedBook?.titre || bookInput.titre || "sans titre"}`,
          payload: {
            ...validatedBook,
            tags: validatedBook?.tags || [],
            disponible: validatedBook?.statut === "disponible",
            couverture_url: validatedBook?.couverture_url || null,
          },
          files: coverFile ? { cover: coverFile } : {},
        });
        setShowManualForm(false);
        setManualForm(emptyManualForm);
        setManualCustomCategory("");
        setManualImageFile(null);
        setManualImagePreview(null);
        setError("Supabase/Storage est indisponible : le livre est sauvegardé localement et sera synchronisé plus tard.");
        return;
      }
      setError("Erreur lors de l'ajout manuel : " + err.message);
    } finally {
      setManualLoading(false);
    }
  };

  const handleDeleteConfirmed = async () => {
    if (!confirmDelete) return;
    const id = confirmDelete;
    setConfirmDelete(null);
    try {
      const livre = livres.find((l) => l.id === id);
      const { error: err } = await supabase
        .from("bibli_livres")
        .delete()
        .eq("id", id);
      if (err) throw err;
      await logActivity({
        action_type: "livre_supprime",
        description: `Livre « ${livre?.titre || id} » supprimé (ISBN: ${livre?.isbn || "—"} | Auteur: ${livre?.auteur || "—"} | Catégorie: ${livre?.categorie || "—"} | Éditeur: ${livre?.editeur || "—"} | Année: ${livre?.annee || "—"} | Exemplaires: ${livre?.nb_exemplaires || "—"})`,
        user_info: session?.username || "",
      });
      setLivres((prev) => prev.filter((l) => l.id !== id));
    } catch (err) {
      setError("Erreur lors de la suppression : " + err.message);
    }
  };

  const handleDuplicate = async (livre) => {
    try {
      const duplicate = catalogInsertPayload({
        ...livre,
        titre: `${livre.titre} (Copie)`,
        disponible: true,
        statut: "disponible",
        isbn: null,
        nb_exemplaires: Number(livre.nb_exemplaires) || 1,
        tags: Array.isArray(livre.tags) ? livre.tags : [],
      });
      const { error: err } = await supabase.from("bibli_livres").insert([
        duplicate,
      ]);
      if (err) throw err;
      await logActivity({
        action_type: "livre_ajoute",
        description: `Livre « ${livre.titre} » dupliqué`,
        user_info: session?.username || "",
      });
      await fetchLivres();
      await fetchCategories();
    } catch (err) {
      setError("Erreur lors de la duplication : " + err.message);
    }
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
      emplacement: livre.emplacement || "",
      nb_pages: livre.nb_pages ?? "",
      nb_exemplaires: livre.nb_exemplaires ?? 1,
      statut: normaliseStatut(
        livre.statut || (livre.disponible ? "disponible" : "emprunte"),
      ),
      couverture_url: livre.couverture_url || "",
    });
  };

  const handleEditSave = async (e) => {
    e.preventDefault();
    if (!editLivre) return;
    setEditLoading(true);
    setError("");
    try {
      const categorie = resolveCategorySelection(
        editForm.categorie,
        editCustomCategory,
      );
      if (!categorie) {
        setError("Choisissez une catégorie ou indiquez le nom de la nouvelle catégorie.");
        setEditLoading(false);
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
      let couverture_url = editInput.couverture_url;
      const { data: validatedBook, error: validationError } = parseOrMessage(bookSchema, {
        ...editInput,
        couverture_url,
        tags: tagsArray,
      });
      if (validationError) {
        setError(validationError);
        setEditLoading(false);
        return;
      }
      if (editImageFile) couverture_url = await uploadCover(editImageFile);

      const updateData = {
        ...validatedBook,
        tags: validatedBook.tags || [],
        couverture_url: couverture_url || null,
        disponible,
      };

      const { error: err } = await supabase
        .from("bibli_livres")
        .update(updateData)
        .eq("id", editLivre.id);
      if (err) throw err;

      await logActivity({
        action_type: "livre_modifie",
        description: `Livre « ${editInput.titre} » modifié (ISBN: ${editInput.isbn || "—"} | Auteur: ${editInput.auteur || "—"} | Catégorie: ${editInput.categorie || "—"} | Éditeur: ${editInput.editeur || "—"} | Année: ${editInput.annee || "—"} | Statut: ${editInput.statut || "—"})`,
        user_info: session?.username || "",
      });

      setEditLivre(null);
      setEditCustomCategory("");
      setEditImageFile(null);
      setEditImagePreview(null);
      await fetchLivres();
      await fetchCategories();
    } catch (err) {
      const msg = err?.message || String(err);
      if (
        msg.includes("NetworkError") ||
        msg.includes("Failed to fetch") ||
        msg.includes("column")
      ) {
        setError(
          "Erreur de mise à jour — Assurez-vous d'avoir exécuté le script src/sql/migration.sql dans Supabase.",
        );
      } else {
        setError("Erreur lors de la modification : " + msg);
      }
    } finally {
      setEditLoading(false);
    }
  };

  const openHistorique = async (livre) => {
    try {
      const { data, error: err } = await supabase
        .from("bibli_prets")
        .select("*, bibli_etudiants(nom, prenom)")
        .eq("livre_id", livre.id)
        .order("date_pret", { ascending: false });
      if (err) throw err;
      setHistorique({ livre, data: data || [] });
    } catch (err) {
      setError("Impossible de charger l'historique : " + err.message);
    }
  };

  const handleExport = async (format) => {
    const { data } = await supabase.from("bibli_livres").select("*");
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
      Emplacement: l.emplacement || "",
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
  const handleCsvFileChange = (e) => {
    const file = e.target.files[0];
    if (!file) return;
    setImportSuccess(null);
    Papa.parse(file, {
      header: true,
      skipEmptyLines: true,
      transformHeader: (h) => h.trim().toLowerCase(),
      complete: (results) => {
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
    if (!csvRows.length) return;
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
        if (originalCategory && !category) {
          invalidRows.push(`ligne ${index + 2} : indiquez une catégorie précise`);
          return [];
        }
        const { data, error: validationError } = parseOrMessage(bookSchema, {
          titre: row.titre || "",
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
          tags: [],
          disponible: true,
          statut: "disponible",
          nb_exemplaires: 1,
        });
        if (validationError) {
          invalidRows.push(`ligne ${index + 2} : ${validationError}`);
          return [];
        }
        return [{ ...data, disponible: true, statut: "disponible" }];
      });
      if (invalidRows.length) {
        throw new Error(`Corrigez ${invalidRows.slice(0, 3).join(" ; ")}${invalidRows.length > 3 ? "…" : ""}`);
      }

      const duplicateIsbnInFile = new Set();
      const seenIsbns = new Set();
      candidates.forEach((book) => {
        if (!book.isbn) return;
        if (seenIsbns.has(book.isbn)) duplicateIsbnInFile.add(book.isbn);
        seenIsbns.add(book.isbn);
      });
      if (duplicateIsbnInFile.size) {
        throw new Error(`ISBN dupliqué dans le fichier : ${[...duplicateIsbnInFile].slice(0, 3).join(", ")}`);
      }

      const existingIsbns = new Set();
      const isbns = [...seenIsbns];
      const LOOKUP_CHUNK = 100;
      for (let i = 0; i < isbns.length; i += LOOKUP_CHUNK) {
        const { data: existing, error: existingError } = await supabase
          .from("bibli_livres")
          .select("isbn")
          .in("isbn", isbns.slice(i, i + LOOKUP_CHUNK));
        if (existingError) throw existingError;
        existing?.forEach((book) => existingIsbns.add(book.isbn));
      }
      const toInsert = candidates.filter((book) => !book.isbn || !existingIsbns.has(book.isbn));
      const skipped = candidates.length - toInsert.length;
      if (!toInsert.length) {
        setError("Aucun livre importé : tous les ISBN sont déjà présents dans le catalogue.");
        return;
      }

      // Batch insert in chunks of 100
      const CHUNK = 100;
      let inserted = 0;
      for (let i = 0; i < toInsert.length; i += CHUNK) {
        const chunk = toInsert.slice(i, i + CHUNK);
        const { error: err } = await supabase.from("bibli_livres").insert(chunk);
        if (err) throw err;
        inserted += chunk.length;
      }

      await logActivity({
        action_type: "livre_ajoute",
        description: `Import CSV : ${inserted} livre(s) importé(s)`,
        user_info: session?.username || "",
      });
      setImportSuccess({ inserted, skipped });
      setCsvRows([]);
      await fetchLivres();
      await fetchCategories();
    } catch (err) {
      setError("Erreur lors de l'import CSV : " + err.message);
    } finally {
      setImportLoading(false);
    }
  };

  // ── Filtering + sorting + pagination (server-side) ──
  const fetchCategories = async () => {
    const { data, error: categoriesError } = await supabase
      .from("bibli_categories")
      .select("name")
      .order("name", { ascending: true });

    if (!categoriesError) {
      setAllCategories((data || []).map((category) => category.name));
    }
  };

  const fetchShelves = async () => {
    const { data, error: shelfError } = await supabase.rpc("bibli_used_book_shelves");
    if (shelfError) {
      setShelvesError(true);
      return;
    }

    const usedShelves = data || [];
    setShelves(usedShelves);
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
            {totalCount} livre{totalCount !== 1 ? "s" : ""} dans le catalogue
          </p>
        </div>
        <div className="grid w-full max-w-2xl grid-cols-2 justify-center gap-3 sm:flex sm:flex-wrap sm:items-center sm:justify-center">
          <button
            onClick={() => setShowExportModal(true)}
            className="min-h-12 justify-center px-5 py-3 bg-white/10 hover:bg-white/20 text-biblio-text rounded-xl font-semibold transition-colors flex items-center gap-2 text-base"
          >
            <Download className="w-5 h-5" /> Export
          </button>
          <button
            onClick={() => {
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
              setError("");
              setShowManualForm(true);
            }}
            className="col-span-2 min-h-12 justify-center px-6 py-3 bg-biblio-accent hover:bg-biblio-accent-hover text-white rounded-xl font-semibold transition-colors flex items-center gap-2 text-base sm:col-span-1"
          >
            <PlusCircle className="w-5 h-5" /> Ajouter manuellement
          </button>
        </div>
      </div>

      <SearchISBN
        onBookFound={handleAddBook}
        onCopyAdded={fetchLivres}
        categories={selectableCategories}
        defaultIsbn={scannedIsbn}
        onDefaultIsbnUsed={() => setScannedIsbn(null)}
        onUnresolved={(raw) => {
          setUnresolvedRawScan(raw);
          setShowUnresolvedBook(true);
        }}
      />

      {error && !showManualForm && !editLivre && (
        <div role="alert" className="bg-biblio-danger/10 text-biblio-danger p-4 rounded-lg text-sm flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          {error}
        </div>
      )}

      {/* ── Search + status filters ── */}
      <div className="flex flex-col sm:flex-row gap-3">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-biblio-muted" />
          <input
            type="text"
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
              title="Vue grille"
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
              title="Vue liste"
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
            onClick={() => setSelectedIds(new Set())}
            className="text-xs px-2 py-1 rounded bg-white/10 text-biblio-muted hover:bg-white/20 transition-colors"
          >
            Désélectionner
          </button>
          <div className="flex items-center gap-2 ml-auto">
            <button
              onClick={() => {
                const selected = livres.filter((l) => selectedIds.has(l.id));
                printLabels(selected);
              }}
              className="text-xs px-3 py-1 rounded bg-white/10 text-biblio-text hover:bg-white/20 transition-colors flex items-center gap-1"
            >
              Imprimer étiquettes
            </button>
            <select
              onChange={(e) => {
                if (e.target.value) handleBulkStatusChange(e.target.value);
                e.target.value = "";
              }}
              className="text-xs bg-white/10 border border-white/10 rounded px-2 py-1 text-biblio-text"
              defaultValue=""
              disabled={bulkLoading}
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
              onClick={handleBulkDelete}
              disabled={bulkLoading}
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
      ) : livresFiltres.length === 0 ? (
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
                onDelete={(id) => setConfirmDelete(id)}
                onEdit={openEdit}
                onHistorique={openHistorique}
                onQrCode={(l) => setQrLivre(l)}
                onDuplicate={handleDuplicate}
                onCreatePret={handleCreatePretFromLivre}
                borrowCount={borrowCounts[livre.id]}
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
                        checked={
                          livres.length > 0 &&
                          selectedIds.size === livres.length
                        }
                        onChange={toggleSelectAll}
                        className="rounded accent-biblio-accent"
                      />
                    </th>
                    <th className="px-4 py-3 text-xs font-medium text-biblio-muted w-12">
                      Cover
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
                            checked={selectedIds.has(livre.id)}
                            onChange={() => toggleSelect(livre.id)}
                            className="rounded accent-biblio-accent"
                          />
                        </td>
                        {/* Mini cover */}
                        <td className="px-4 py-2">
                          {livre.couverture_url ? (
                            <img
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
                          {borrowCounts[livre.id] ?? 0}×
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
                            <button
                              onClick={() => handleDuplicate(livre)}
                              className="p-1.5 rounded-lg text-biblio-muted hover:text-biblio-text hover:bg-white/10 transition-colors"
                              title="Dupliquer"
                            >
                              <FileText className="w-3.5 h-3.5" />
                            </button>
                            <button
                              onClick={() => openEdit(livre)}
                              className="p-1.5 rounded-lg text-biblio-muted hover:text-biblio-text hover:bg-white/10 transition-colors"
                              title="Modifier"
                            >
                              <Pencil className="w-3.5 h-3.5" />
                            </button>
                            <button
                              onClick={() => setConfirmDelete(livre.id)}
                              className="p-1.5 rounded-lg text-biblio-muted hover:text-biblio-danger hover:bg-biblio-danger/10 transition-colors"
                              title="Supprimer"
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
      <AnimatePresence>{showManualForm && (
        <MotionOverlay className="fixed inset-0 z-50 flex items-start justify-center bg-black/70 backdrop-blur-sm overflow-y-auto py-8 px-4">
          <div data-motion-panel className="bg-biblio-card rounded-2xl border border-white/10 w-full max-w-2xl shadow-2xl">
            <div className="flex items-center justify-between px-6 py-5 border-b border-white/10">
              <h2 className="text-lg font-semibold flex items-center gap-2">
                <PlusCircle className="w-5 h-5 text-biblio-accent" /> Ajouter un
                livre manuellement
              </h2>
              <button
                onClick={() => {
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
            <form onSubmit={handleManualAdd} className="p-6 space-y-5">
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
                <Field label="Catégorie">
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
                <Field label="Emplacement">
                  <input
                    value={manualForm.emplacement}
                    onChange={(e) =>
                      setManualForm({
                        ...manualForm,
                        emplacement: e.target.value,
                      })
                    }
                    placeholder="ex: Étagère A3"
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
                <Field label="Nombre de pages">
                  <input
                    type="number"
                    min="1"
                    value={manualForm.nb_pages}
                    onChange={(e) =>
                      setManualForm({ ...manualForm, nb_pages: e.target.value })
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
            </form>
          </div>
        </MotionOverlay>
      )}</AnimatePresence>

      {/* ── MODAL : Édition livre ── */}
      <AnimatePresence>{editLivre && (
        <MotionOverlay className="fixed inset-0 z-50 flex items-start justify-center bg-black/70 backdrop-blur-sm overflow-y-auto py-8 px-4">
          <div data-motion-panel className="bg-biblio-card rounded-2xl border border-white/10 w-full max-w-2xl shadow-2xl">
            <div className="flex items-center justify-between px-6 py-5 border-b border-white/10">
              <h2 className="text-lg font-semibold flex items-center gap-2">
                <Pencil className="w-5 h-5 text-biblio-accent" /> Modifier le
                livre
              </h2>
              <button
                onClick={() => setEditLivre(null)}
                className="text-biblio-muted hover:text-biblio-text"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleEditSave} className="p-6 space-y-5">
              <div>
                <label className="text-xs font-medium text-biblio-muted block mb-2">
                  Image de couverture
                </label>
                <div className="flex gap-4 items-start flex-wrap">
                  {(editImagePreview || editForm.couverture_url) && (
                    <div className="relative inline-block">
                      {editImagePreviewError ? (
                        <div className="flex h-32 w-24 flex-col items-center justify-center gap-1 rounded-lg border border-biblio-danger/50 bg-biblio-danger/10 p-2 text-center text-[11px] text-biblio-danger"><AlertCircle className="h-5 w-5" />Aperçu impossible</div>
                      ) : (
                        <img src={editImagePreview || editForm.couverture_url} alt="Aperçu de couverture" className="h-32 max-w-40 rounded-lg border border-white/10 object-contain" onError={() => setEditImagePreviewError(true)} />
                      )}
                      {editImagePreview && (
                        <button
                          type="button"
                          onClick={() => {
                            setEditImageFile(null);
                            setEditImagePreview(null);
                          }}
                          className="absolute -top-2 -right-2 bg-biblio-danger rounded-full p-0.5"
                        >
                          <X className="w-3.5 h-3.5 text-white" />
                        </button>
                      )}
                    </div>
                  )}
                  <div className="flex-1 min-w-[180px] space-y-2">
                    <label className="flex items-center gap-2 px-3 py-2 bg-white/5 border border-white/10 rounded-lg cursor-pointer hover:bg-white/10 text-sm text-biblio-muted transition-colors">
                      <ImagePlus className="w-4 h-4" />
                      {editImageFile ? editImageFile.name : "Changer l'image…"}
                      <input
                        type="file"
                        accept="image/*"
                        className="hidden"
                        onChange={(e) => {
                          const file = e.target.files[0];
                          if (!file) return;
                          setEditImageFile(file);
                          setEditImagePreview(URL.createObjectURL(file));
                          setEditImagePreviewError(false);
                          setEditForm({ ...editForm, couverture_url: "" });
                        }}
                      />
                    </label>
                    {!editImageFile && (
                      <input
                        value={editForm.couverture_url}
                        onChange={(e) =>
                          setEditForm({
                            ...editForm,
                            couverture_url: e.target.value,
                          })
                        }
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
                <Field label="Catégorie">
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
                <Field label="Emplacement">
                  <input
                    value={editForm.emplacement}
                    onChange={(e) =>
                      setEditForm({ ...editForm, emplacement: e.target.value })
                    }
                    placeholder="ex: Étagère A3, Rayon 2…"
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
                <Field label="Nombre de pages">
                  <input
                    type="number"
                    min="1"
                    value={editForm.nb_pages}
                    onChange={(e) =>
                      setEditForm({ ...editForm, nb_pages: e.target.value })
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
                  onClick={() => setEditLivre(null)}
                  className="px-6 py-2.5 bg-white/10 hover:bg-white/20 text-biblio-text rounded-lg font-medium transition-colors"
                >
                  Annuler
                </button>
              </div>
            </form>
          </div>
        </MotionOverlay>
      )}</AnimatePresence>

      {/* ── MODAL : Historique ── */}
      <AnimatePresence>{historique && (
        <MotionOverlay className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm px-4">
          <div data-motion-panel className="bg-biblio-card rounded-2xl border border-white/10 w-full max-w-xl shadow-2xl">
            <div className="flex items-center justify-between px-6 py-5 border-b border-white/10">
              <h2 className="text-base font-semibold">
                Historique — {historique.livre.titre}
              </h2>
              <button
                onClick={() => setHistorique(null)}
                className="text-biblio-muted hover:text-biblio-text"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-6 max-h-96 overflow-y-auto">
              {historique.data.length === 0 ? (
                <p className="text-sm text-biblio-muted text-center py-4">
                  Aucun prêt enregistré pour ce livre.
                </p>
              ) : (
                <div className="space-y-3">
                  {historique.data.map((p) => (
                    <div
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
                          {new Date(p.date_pret).toLocaleDateString("fr-FR")}
                        </p>
                      </div>
                      <span
                        className={`text-xs px-2 py-1 rounded-full ${p.rendu ? "bg-biblio-success/20 text-biblio-success" : "bg-biblio-warning/20 text-biblio-warning"}`}
                      >
                        {p.rendu ? "Rendu" : "En cours"}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </MotionOverlay>
      )}</AnimatePresence>

      {/* ── MODAL : Import CSV ── */}
      <AnimatePresence>{showImportModal && (
        <MotionOverlay className="fixed inset-0 z-50 flex items-start justify-center bg-black/70 backdrop-blur-sm overflow-y-auto py-8 px-4">
          <div data-motion-panel className="bg-biblio-card rounded-2xl border border-white/10 w-full max-w-3xl shadow-2xl">
            <div className="flex items-center justify-between px-6 py-5 border-b border-white/10">
              <h2 className="text-lg font-semibold flex items-center gap-2">
                <Upload className="w-5 h-5 text-biblio-accent" /> Import CSV
              </h2>
              <button
                onClick={() => {
                  setShowImportModal(false);
                  setCsvRows([]);
                  setImportSuccess(null);
                }}
                className="text-biblio-muted hover:text-biblio-text"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-6 space-y-5">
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
                    onClick={() => {
                      setShowImportModal(false);
                      setCsvRows([]);
                      setImportSuccess(null);
                    }}
                    className="mt-2 px-6 py-2.5 bg-biblio-accent hover:bg-biblio-accent-hover text-white rounded-lg font-medium transition-colors"
                  >
                    Fermer
                  </button>
                </div>
              ) : (
                <>
                  <div className="space-y-2">
                    <p className="text-sm text-biblio-muted">
                      Le fichier CSV doit avoir les colonnes (insensible à la
                      casse) :{" "}
                      <span className="font-mono text-biblio-accent">
                        {CSV_COLUMNS.join(", ")}
                      </span>
                    </p>
                    <label className="flex items-center gap-3 px-4 py-3 bg-white/5 border-2 border-dashed border-white/20 rounded-lg cursor-pointer hover:border-biblio-accent/50 hover:bg-biblio-accent/5 transition-colors w-full">
                      <Upload className="w-5 h-5 text-biblio-muted shrink-0" />
                      <span className="text-sm text-biblio-muted">
                        {csvRows.length > 0
                          ? `${csvRows.length} ligne(s) chargée(s) — cliquer pour changer`
                          : "Cliquer pour sélectionner un fichier CSV"}
                      </span>
                      <input
                        type="file"
                        accept=".csv,text/csv"
                        className="hidden"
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
                      onClick={() => {
                        setShowImportModal(false);
                        setCsvRows([]);
                        setImportSuccess(null);
                      }}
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
        {confirmDelete && (
          <ConfirmModal
            title="Supprimer le livre"
            message="Êtes-vous sûr de vouloir supprimer ce livre ? Cette action est irréversible."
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

      {showCameraScanner && (
        <ISBNScanner
          mode="isbn"
          onScan={handleCameraScan}
          onClose={() => setShowCameraScanner(false)}
        />
      )}

      <AnimatePresence>
        {showUnresolvedBook && (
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
        {showPendingBooks && (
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
              setManualForm({
                ...emptyManualForm,
                titre: book.titre_suggere || "",
                auteur: book.auteur_suggere || "",
                isbn: book.isbn || "",
                emplacement: book.emplacement || "",
                description: book.ocr_text || "",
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
