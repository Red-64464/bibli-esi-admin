import { AnimatePresence } from "motion/react";
import { pageReader } from "../lib/adminMetrics";
import { useLibraryDay } from "../lib/adminMetricsClock";
import { useState, useEffect, useRef, useMemo, useCallback } from "react";
import { usePermissions } from "../contexts/usePermissions";
import { readAllRows } from "../lib/readAllRows";
import { bookOptionLabel } from "../lib/loanBooks";
import { getSettings } from "../lib/settings";
import { libraryDay, loanDates } from "../lib/circulation";
import { supabase } from "../lib/supabase";
import { formatDate } from "../lib/utils";
import { useAuth } from "../contexts/useAuth";
import { logActivity } from "../lib/activityLog";
import { useRealtimeTables } from "../lib/realtime";
import {
  BookMarked,
  Loader2,
  Plus,
  AlertCircle,
  CheckCircle,
  Trash2,
  ArrowLeftRight,
} from "lucide-react";
import ConfirmModal from "../components/ConfirmModal";

const INPUT_CLASS =
  "bg-white/5 border border-white/10 rounded-lg px-4 py-3 text-biblio-text placeholder-biblio-muted focus:outline-none focus:ring-2 focus:ring-biblio-accent";

const STATUT_STYLE = {
  en_attente: "bg-biblio-warning/20 text-biblio-warning",
  confirmee: "bg-biblio-accent/20 text-biblio-accent",
  honorée: "bg-biblio-success/20 text-biblio-success",
  annulée: "bg-white/10 text-biblio-muted",
};

const STATUT_LABEL = {
  en_attente: "En attente",
  confirmee: "Confirmée",
  honorée: "Convertie en prêt",
  annulée: "Annulée",
};

export default function Reservations() {
  const { can } = usePermissions();
  if (!can("reservations") || !can("livres_voir") || !can("etudiants_voir")) {
    return <p role="status">Tu n’as pas accès aux réservations.</p>;
  }
  return <ReservationsContent />;
}

function ReservationsContent() {
  const { session } = useAuth();
  const { can } = usePermissions();
  const lastRequest = useRef(0);
  const lastOptions = useRef(0);
  const writing = useRef(false);
  const active = useRef(false);
  const [busy, setBusy] = useState(false);
  const [reservations, setReservations] = useState([]);
  const [livres, setLivres] = useState([]);
  const [etudiants, setEtudiants] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [loadError, setLoadError] = useState("");
  const [optionsError, setOptionsError] = useState("");
  const [loadingOptions, setLoadingOptions] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(null);

  const today = useLibraryDay();
  const [form, setForm] = useState({
    livre_id: "",
    etudiant_id: "",
    date_souhaitee: "",
    notes: "",
  });

  const fetchData = useCallback(async () => {
    const request = ++lastRequest.current;
    try {
      const bookings = await readAllRows(() => supabase.from("bibli_reservations")
        .select("id,statut,date_reservation,date_souhaitee,notes,created_at,livres:bibli_livres(titre,disponible),etudiants:bibli_etudiants(nom,prenom)", { count: "exact" }));
      if (request !== lastRequest.current) return;
      setReservations(bookings.sort((a, b) => b.created_at.localeCompare(a.created_at)));
      setLoadError("");
    } catch {
      if (request === lastRequest.current) setLoadError("Impossible de charger les réservations.");
    } finally {
      if (request === lastRequest.current) setLoading(false);
    }
  }, []);

  // Le catalogue et la liste des étudiants ne servent qu’au formulaire.
  // Une modification d’un livre ne force pas à recharger les étudiants.
  const readOptions = useMemo(() => pageReader({
    bibli_livres: () => readAllRows(() => supabase.from("bibli_livres")
      .select("id,titre,isbn,emplacement,disponible", { count: "exact" })),
    bibli_etudiants: () => readAllRows(() => supabase.from("bibli_etudiants")
      .select("id,nom,prenom,numero_etudiant", { count: "exact" })),
  }), []);
  const fetchOptions = useCallback(async changed => {
    const revision = ++lastOptions.current;
    try {
      const { bibli_livres: books, bibli_etudiants: students } = await readOptions(changed);
      if (revision !== lastOptions.current) return;
      setLivres([...books].sort((a, b) => a.titre.localeCompare(b.titre, "fr")));
      setEtudiants([...students].sort((a, b) => a.nom.localeCompare(b.nom, "fr")));
      setOptionsError("");
    } catch {
      if (revision === lastOptions.current) setOptionsError("Impossible de charger les livres et les étudiants.");
    } finally {
      if (revision === lastOptions.current) setLoadingOptions(false);
    }
  }, [readOptions]);

  useEffect(() => {
    active.current = true;
    fetchData();
    const invalidate = () => {
      active.current = false;
      lastRequest.current++;
    };
    return invalidate;
  }, [fetchData]);
  useEffect(() => {
    if (!showForm) return;
    fetchOptions();
    const invalidate = () => { lastOptions.current++; };
    return invalidate;
  }, [showForm, fetchOptions]);
  useRealtimeTables(["bibli_reservations", "bibli_livres", "bibli_etudiants"], changed => {
    const optionsChanged = !changed || changed.has("bibli_livres") || changed.has("bibli_etudiants");
    return Promise.all([
      fetchData(),
      showForm && optionsChanged ? fetchOptions(changed) : null,
    ]);
  });

  function toggleForm() {
    if (writing.current) return;
    setError("");
    setOptionsError("");
    setLoadingOptions(true);
    setShowForm(visible => !visible);
  }

  const handleCreate = async (e) => {
    e.preventDefault();
    if (!can("reservations") || writing.current || loadingOptions || optionsError || loadError) return;
    if (form.date_souhaitee && form.date_souhaitee < libraryDay()) {
      setError("Choisis une date à partir d’aujourd’hui.");
      return;
    }
    const book = livres.find(l => l.id === form.livre_id);
    const student = etudiants.find(e => e.id === form.etudiant_id);
    if (!book || !student) {
      setError("Sélectionne un livre et un étudiant encore disponibles dans la liste.");
      return;
    }
    writing.current = true;
    setBusy(true);
    setError("");
    try {
      const { error: err } = await supabase.from("bibli_reservations").insert([
        {
          livre_id: form.livre_id,
          etudiant_id: form.etudiant_id,
          date_reservation: libraryDay(),
          date_souhaitee: form.date_souhaitee || null,
          notes: form.notes,
          statut: "en_attente",
        },
      ]).select("id").single();
      if (err) throw err;

      if (!active.current) return;
      await logActivity({
        action_type: "reservation_creee",
        description: `Réservation de « ${book.titre} »`,
        user_info: session?.username || "",
      });

      setShowForm(false);
      setForm({ livre_id: "", etudiant_id: "", date_souhaitee: "", notes: "" });
      setError("");
      if (active.current) await fetchData();
    } catch (err) {
      setError(err.code === "23505" ? "Cet étudiant a déjà une réservation active pour ce livre." : "Réservation non confirmée. Vérifie la liste avant de réessayer.");
      if (active.current) await fetchData();
    } finally {
      writing.current = false;
      setBusy(false);
    }
  };

  const handleConvertToPret = async (res) => {
    if (writing.current || loadError || !can("reservations") || !can("prets_creer") || res.livres?.disponible !== true) return;
    writing.current = true;
    setBusy(true);
    setError("");
    try {
      const { date_retour_prevue } = loanDates(await getSettings());
      if (!active.current) return;
      const { data: loanId, error: convertError } = await supabase.rpc("bibli_convert_reservation", {
        reservation_id: res.id,
        expected_return: date_retour_prevue,
      });
      if (convertError) throw convertError;
      if (!active.current) return;
      if (!loanId) throw new Error("La création du prêt n’a pas été confirmée.");

      await logActivity({
        action_type: "reservation_convertie",
        description: `Réservation de « ${(res.livres ?? res.bibli_livres)?.titre || "livre"} » convertie en prêt`,
        user_info: session?.username || "",
      });

      if (active.current) await fetchData();
    } catch {
      setError("Conversion non confirmée. Vérifie la disponibilité du livre et la liste des prêts.");
      if (active.current) await fetchData();
    } finally {
      writing.current = false;
      setBusy(false);
    }
  };

  const handleCancel = async (id) => {
    if (writing.current || loadError || !can("reservations")) return;
    writing.current = true;
    setBusy(true);
    setError("");
    try {
      const { data: cancelled, error: err } = await supabase
        .from("bibli_reservations")
        .update({ statut: "annulée" })
        .eq("id", id)
        .in("statut", ["en_attente", "confirmee"])
        .select("id")
        .maybeSingle();
      if (err) throw err;
      if (!active.current) return;
      if (!cancelled) throw new Error("Cette réservation a déjà été traitée ou n’est plus accessible.");
      await logActivity({ action_type: "reservation_annulee", description: "Réservation annulée", user_info: session?.username || "" });
      if (active.current) await fetchData();
    } catch {
      setError("Annulation non confirmée. Vérifie que cette réservation est encore active.");
      if (active.current) await fetchData();
    } finally {
      writing.current = false;
      setBusy(false);
      setConfirmDelete(null);
    }
  };

  const activeReservations = reservations.filter(
    (r) => r.statut === "en_attente" || r.statut === "confirmee",
  );
  const doneReservations = reservations.filter(
    (r) => r.statut === "honorée" || r.statut === "annulée",
  );

  return (
    <div className="space-y-6">
      {/* En-tête */}
      <div className="flex items-center justify-between flex-wrap gap-4">
        <div>
          <h1 className="text-3xl font-bold flex items-center gap-3">
            <BookMarked className="w-8 h-8 text-biblio-accent" />
            Réservations
          </h1>
          {!loading && !loadError && <p className="text-biblio-muted mt-1">
            {activeReservations.length} réservation
            {activeReservations.length !== 1 ? "s" : ""} active
            {activeReservations.length !== 1 ? "s" : ""}
          </p>}
        </div>
        <button
          disabled={busy || (!showForm && (loading || Boolean(loadError)))}
          aria-expanded={showForm}
          onClick={toggleForm}
          className="px-5 py-2.5 bg-biblio-accent hover:bg-biblio-accent-hover text-white rounded-lg font-medium transition-colors flex items-center gap-2"
        >
          <Plus className="w-5 h-5" /> Nouvelle réservation
        </button>
      </div>

      {/* Formulaire */}
      {showForm && can("reservations") && (
        <form
          data-motion-reveal
          onSubmit={handleCreate}
          className="bg-biblio-card rounded-xl border border-white/10 p-6 space-y-5"
        >
          <h2 className="text-lg font-semibold">Nouvelle réservation</h2>
          {loadingOptions ? (
            <p role="status">Chargement des livres et des étudiants…</p>
          ) : optionsError ? (
            <p role="alert">{optionsError} <button type="button" className="underline" onClick={() => fetchOptions()}>Réessayer</button></p>
          ) : (
          <fieldset disabled={busy || Boolean(loadError)} className="min-w-0 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="booking-book" className="text-xs font-medium text-biblio-muted block mb-1">
                Livre *
              </label>
              <select
                id="booking-book"
                value={form.livre_id}
                onChange={(e) => setForm({ ...form, livre_id: e.target.value })}
                required
                className={INPUT_CLASS + " w-full"}
              >
                <option value="">-- Choisir un livre --</option>
                {livres.map((l) => (
                  <option key={l.id} value={l.id}>
                    {bookOptionLabel(l)}{!l.disponible ? " (non disponible)" : ""}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="booking-student" className="text-xs font-medium text-biblio-muted block mb-1">
                Étudiant *
              </label>
              <select
                id="booking-student"
                value={form.etudiant_id}
                onChange={(e) =>
                  setForm({ ...form, etudiant_id: e.target.value })
                }
                required
                className={INPUT_CLASS + " w-full"}
              >
                <option value="">-- Choisir un étudiant --</option>
                {etudiants.map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.prenom} {e.nom}{e.nom !== e.numero_etudiant ? ` (${e.numero_etudiant || "sans numéro"})` : ""}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="booking-date" className="text-xs font-medium text-biblio-muted block mb-1">
                Date souhaitée
              </label>
              <input
                id="booking-date"
                type="date"
                value={form.date_souhaitee}
                onChange={(e) =>
                  setForm({ ...form, date_souhaitee: e.target.value })
                }
                className={INPUT_CLASS + " w-full"}
                min={today}
              />
            </div>
            <div className="sm:col-span-2">
              <label htmlFor="booking-notes" className="text-xs font-medium text-biblio-muted block mb-1">
                Notes
              </label>
              <textarea
                id="booking-notes"
                maxLength={10000}
                rows={2}
                value={form.notes}
                onChange={(e) => setForm({ ...form, notes: e.target.value })}
                placeholder="Notes…"
                className={INPUT_CLASS + " w-full resize-none"}
              />
            </div>
          </div>
          <div className="flex flex-wrap gap-3">
            <button
              type="submit"
              disabled={busy}
              className="px-5 py-2.5 bg-biblio-success hover:bg-biblio-success/80 text-white rounded-lg font-medium transition-colors"
            >
              {busy ? "Enregistrement…" : "Créer la réservation"}
            </button>
            <button
              type="button"
              onClick={toggleForm}
              className="px-5 py-2.5 bg-white/10 hover:bg-white/20 text-biblio-text rounded-lg font-medium transition-colors"
            >
              Annuler
            </button>
          </div>
          </fieldset>
          )}
        </form>
      )}

      {error && (
        <div role="alert" className="bg-biblio-danger/10 text-biblio-danger p-4 rounded-lg text-sm flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          {error}
        </div>
      )}

      {loadError ? (
        <p role="alert">{loadError} <button className="underline" onClick={fetchData}>Réessayer</button></p>
      ) : loading ? (
        <div className="flex justify-center py-12">
          <Loader2 className="w-8 h-8 animate-spin text-biblio-accent" />
        </div>
      ) : (
        <>
          {/* Réservations actives */}
          <div className="bg-biblio-card rounded-xl border border-white/10 overflow-hidden">
            <div className="px-6 py-4 border-b border-white/10">
              <h2 className="font-semibold text-biblio-text">
                Réservations actives ({activeReservations.length})
              </h2>
            </div>
            {activeReservations.length === 0 ? (
              <div className="flex items-center gap-2 px-6 py-4 text-biblio-muted text-sm">
                <CheckCircle className="w-4 h-4 text-biblio-success" />
                Aucune réservation active.
              </div>
            ) : (
              <div data-motion-results key={activeReservations.map(({ id }) => id).join("|")} className="divide-y divide-white/5">
                {activeReservations.map((r) => (
                  <div
                    key={r.id}
                    className="px-6 py-4 flex items-center justify-between gap-4 flex-wrap"
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-biblio-text">
                        {(r.livres ?? r.bibli_livres)?.titre || "—"}
                      </p>
                      <p className="text-xs text-biblio-muted">
                        {(r.etudiants ?? r.bibli_etudiants)
                          ? `${(r.etudiants ?? r.bibli_etudiants).prenom} ${(r.etudiants ?? r.bibli_etudiants).nom}`
                          : "—"}{" "}
                        · Réservé le {formatDate(r.date_reservation)}
                        {r.date_souhaitee &&
                          ` · Souhaité pour ${formatDate(r.date_souhaitee)}`}
                      </p>
                      {r.notes && (
                        <p className="text-xs text-biblio-muted italic mt-0.5 break-words">
                          {r.notes}
                        </p>
                      )}
                    </div>
                    <div className="flex items-center flex-wrap gap-2">
                      <span
                        className={`text-xs px-2 py-0.5 rounded-full font-medium ${STATUT_STYLE[r.statut] || "bg-white/10 text-biblio-muted"}`}
                      >
                        {STATUT_LABEL[r.statut] || r.statut}
                      </span>
                      <button
                        disabled={busy || !can("reservations") || !can("prets_creer") || r.livres?.disponible !== true}
                        onClick={() => handleConvertToPret(r)}
                        className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium disabled:opacity-50 bg-biblio-accent hover:bg-biblio-accent-hover text-white rounded-lg transition-colors"
                        title={r.livres?.disponible !== true ? "Aucun exemplaire disponible" : "Convertir en prêt"}
                      >
                        <ArrowLeftRight className="w-3.5 h-3.5" />
                        Prêt
                      </button>
                      <button
                        disabled={busy || !can("reservations")}
                        onClick={() => setConfirmDelete(r.id)}
                        className="p-1.5 rounded-lg text-biblio-muted hover:text-biblio-danger hover:bg-biblio-danger/10 transition-colors"
                        aria-label={`Annuler la réservation de ${r.livres?.titre || "ce livre"}`}
                        title="Annuler"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Historique des réservations */}
          {doneReservations.length > 0 && (
            <div className="bg-biblio-card rounded-xl border border-white/10 overflow-hidden">
              <div className="px-6 py-4 border-b border-white/10">
                <h2 className="font-semibold text-biblio-text">
                  Historique ({doneReservations.length})
                </h2>
              </div>
              <div data-motion-results key={doneReservations.map(({ id }) => id).join("|")} className="divide-y divide-white/5">
                {doneReservations.map((r) => (
                  <div
                    key={r.id}
                    className="px-6 py-3 flex items-center justify-between gap-4"
                  >
                    <div className="min-w-0">
                      <p className="text-sm text-biblio-text line-clamp-1">
                        {(r.livres ?? r.bibli_livres)?.titre || "—"}
                      </p>
                      <p className="text-xs text-biblio-muted">
                        {(r.etudiants ?? r.bibli_etudiants)
                          ? `${(r.etudiants ?? r.bibli_etudiants).prenom} ${(r.etudiants ?? r.bibli_etudiants).nom}`
                          : "—"}{" "}
                        · {formatDate(r.date_reservation)}
                      </p>
                    </div>
                    <span
                      className={`text-xs px-2 py-0.5 rounded-full font-medium ${STATUT_STYLE[r.statut] || "bg-white/10 text-biblio-muted"}`}
                    >
                      {STATUT_LABEL[r.statut] || r.statut}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      )}

      <AnimatePresence>
        {confirmDelete && (
          <ConfirmModal
            title="Annuler la réservation"
            message="Êtes-vous sûr de vouloir annuler cette réservation ?"
            danger
            onConfirm={() => handleCancel(confirmDelete)}
            onCancel={() => !writing.current && setConfirmDelete(null)}
          />
        )}
      </AnimatePresence>
    </div>
  );
}
