import PropTypes from "prop-types";
import { useState, useEffect, useCallback, useRef, useMemo } from "react";
import { useParams, useNavigate } from "react-router-dom";
import { readAllRows } from "../lib/readAllRows";
import { usePermissions } from "../contexts/usePermissions";
import { supabase } from "../lib/supabase";
import { useRealtimeTables } from "../lib/realtime";
import { getPretStatut, formatDate } from "../lib/utils";
import { pageReader, studentCustomFields } from "../lib/adminMetrics";
import { useLibraryDay } from "../lib/adminMetricsClock";
import { shiftDay } from "../lib/circulation";
import { payerAmende, annulerAmende } from "../lib/amendes";
import {
  ArrowLeft,
  User,
  BookOpen,
  Loader2,
  AlertCircle,
  Phone,
  Mail,
  Hash,
  Clock,
  CheckCircle,
  AlertTriangle,
  Banknote,
  XCircle,
} from "lucide-react";

function StatusBadge({ statut }) {
  const map = {
    en_cours: "bg-biblio-warning/20 text-biblio-warning",
    en_retard: "bg-biblio-danger/20 text-biblio-danger",
    retourné: "bg-biblio-success/20 text-biblio-success",
    perdu: "bg-biblio-danger/20 text-biblio-danger",
  };
  const labels = {
    en_cours: "En cours",
    en_retard: "En retard",
    retourné: "Rendu",
    perdu: "Perdu",
  };
  return (
    <span
      className={`text-xs px-2 py-0.5 rounded-full font-medium ${map[statut] || "bg-white/10 text-biblio-muted"}`}
    >
      {labels[statut] || statut}
    </span>
  );
}

export default function EtudiantDetail() {
  const { id } = useParams();
  const { can } = usePermissions();
  if (!can("etudiants_voir")) return <p role="status">Tu n’as pas accès aux fiches des étudiants.</p>;
  const seeLoans = can("prets_voir") && can("livres_voir");
  return <StudentProfile key={`${id}/${seeLoans}`} id={id} seeLoans={seeLoans} />;
}

function StudentProfile({ id, seeLoans }) {
  const today = useLibraryDay();
  const navigate = useNavigate();
  const { can } = usePermissions();
  const [etudiant, setEtudiant] = useState(null);
  const [prets, setPrets] = useState([]);
  const [amendes, setAmendes] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const [fineError, setFineError] = useState("");
  const [savingFine, setSavingFine] = useState(false);
  const lastRequest = useRef(0);
  const saving = useRef(false);
  const active = useRef(false);
  const readProfile = useMemo(() => pageReader({
    bibli_etudiants: async () => {
      const { data, error } = await supabase.from("bibli_etudiants")
        .select("id,nom,prenom,email,numero_etudiant,telephone,photo_url,notes_admin,champs_custom,date_inscription,created_at")
        .eq("id", id).single();
      if (error || !data) throw error ?? new Error("Étudiant introuvable.");
      return data;
    },
    bibli_prets: () => seeLoans ? readAllRows(() => supabase.from("bibli_prets")
      .select("id,date_pret,date_retour_prevue,date_retour,rendu,statut,livres:bibli_livres(titre)", { count: "exact" })
      .eq("etudiant_id", id)) : [],
    bibli_amendes: () => {
      const fields = "id,montant,jours_retard,taux_journalier,statut,date_creation";
      return readAllRows(() => supabase.from("bibli_amendes")
        .select(seeLoans ? fields + ",pret_id" : fields, { count: "exact" })
        .eq("etudiant_id", id)).catch(() => null);
    },
  }), [id, seeLoans]);

  const fetchData = useCallback(async changed => {
    const request = ++lastRequest.current;
    try {
      const refresh = changed?.has("bibli_livres") ? new Set([...changed, "bibli_prets"]) : changed;
      const { bibli_etudiants: student, bibli_prets: loans, bibli_amendes: fines } = await readProfile(refresh);
      if (request !== lastRequest.current) return;
      setEtudiant(student);
      setPrets([...loans].sort((a, b) => b.date_pret.localeCompare(a.date_pret)));
      setAmendes([...(fines || [])].sort((a, b) => b.date_creation.localeCompare(a.date_creation)));
      setFineError(fines ? "" : "Chargement des amendes impossible.");
      setError("");
    } catch {
      if (request === lastRequest.current) setError("Profil introuvable ou inaccessible.");
    } finally {
      if (request === lastRequest.current) setLoading(false);
    }
  }, [readProfile]);

  useEffect(() => {
    active.current = true;
    fetchData();
    const invalidate = () => {
      active.current = false;
      lastRequest.current++;
    };
    return invalidate;
  }, [fetchData]);
  useRealtimeTables(["bibli_etudiants", "bibli_amendes", ...(seeLoans ? ["bibli_prets", "bibli_livres"] : [])], fetchData);

  const handleFine = async (amendeId, action) => {
    if (saving.current || !can("etudiants_modifier") || !amendes.some(a => a.id === amendeId && a.statut === "impayee")) return;
    saving.current = true;
    setSavingFine(true);
    setFineError("");
    try {
      await action(amendeId);
      if (active.current) await fetchData(new Set(["bibli_amendes"]));
    } catch {
      if (!active.current) return;
      await fetchData(new Set(["bibli_amendes"]));
      setFineError("Modification non confirmée. Vérifie le statut de l’amende.");
    } finally {
      saving.current = false;
      setSavingFine(false);
    }
  };

  const { pretsEnCours, historique, hasRetard, titles } = useMemo(() => {
    const pretsEnCours = [], historique = [];
    const titles = new Map();
    let hasRetard = false;
    for (const loan of prets) {
      const status = getPretStatut(loan, today);
      if (status === "en_retard") hasRetard = true;
      if (status === "en_cours" || status === "en_retard") pretsEnCours.push(loan);
      if (status === "retourné") historique.push(loan);
      titles.set(loan.id, loan.livres?.titre);
    }
    return { pretsEnCours, historique, hasRetard, titles };
  }, [prets, today]);

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <Loader2 className="w-8 h-8 animate-spin text-biblio-accent" />
      </div>
    );
  }

  if (error) {
    return (
      <div role="alert" className="bg-biblio-danger/10 text-biblio-danger p-4 rounded-lg flex flex-wrap items-center gap-2">
        <AlertCircle className="w-4 h-4 shrink-0" />
        {error}
        <button className="underline" onClick={() => fetchData()}>Réessayer</button>
        <button className="underline" onClick={() => navigate("/etudiants")}>Retour aux étudiants</button>
      </div>
    );
  }

  if (!etudiant) return null;

  const customFields = studentCustomFields(etudiant.champs_custom);

  return (
    <div className="space-y-6">
      {/* En-tête */}
      <div className="flex items-center gap-4">
        <button
          aria-label="Retour"
          onClick={() => window.history.state?.idx > 0 ? navigate(-1) : navigate("/etudiants")}
          className="p-2 rounded-lg bg-white/5 hover:bg-white/10 text-biblio-muted hover:text-biblio-text transition-colors"
        >
          <ArrowLeft className="w-5 h-5" />
        </button>
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-3">
            <User className="w-7 h-7 text-biblio-accent" />
            {etudiant.prenom} {etudiant.nom}
          </h1>
          <p className="text-biblio-muted text-sm mt-0.5">Profil étudiant</p>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Carte profil */}
        <div className="lg:col-span-1 space-y-4">
          <div className="bg-biblio-card rounded-xl border border-white/10 p-6 space-y-4">
            {/* Avatar */}
            <div className="flex flex-col items-center gap-3">
              {etudiant.photo_url ? (
                <img
                  src={etudiant.photo_url}
                  referrerPolicy="no-referrer"
                  alt={`${etudiant.prenom} ${etudiant.nom}`}
                  className="w-20 h-20 rounded-full object-cover border-2 border-biblio-accent"
                />
              ) : (
                <div className="w-20 h-20 rounded-full bg-biblio-accent/20 flex items-center justify-center text-biblio-accent text-2xl font-bold border-2 border-biblio-accent/30">
                  {etudiant.prenom?.[0]?.toUpperCase()}
                  {etudiant.nom?.[0]?.toUpperCase()}
                </div>
              )}
              <div className="text-center">
                <h2 className="font-semibold text-biblio-text">
                  {etudiant.prenom} {etudiant.nom}
                </h2>
                {hasRetard && (
                  <span className="inline-flex items-center gap-1 mt-1 text-xs px-2 py-0.5 rounded-full bg-biblio-danger/20 text-biblio-danger font-medium">
                    <AlertTriangle className="w-3 h-3" />
                    RETARD
                  </span>
                )}
              </div>
            </div>

            {/* Infos contact */}
            <div className="space-y-2 text-sm border-t border-white/10 pt-4">
              {etudiant.email && (
                <div className="flex items-center gap-2 text-biblio-muted">
                  <Mail className="w-4 h-4 shrink-0" />
                  <span className="truncate">{etudiant.email}</span>
                </div>
              )}
              {etudiant.telephone && (
                <div className="flex items-center gap-2 text-biblio-muted">
                  <Phone className="w-4 h-4 shrink-0" />
                  <span>{etudiant.telephone}</span>
                </div>
              )}
              {etudiant.numero_etudiant && (
                <div className="flex items-center gap-2 text-biblio-muted">
                  <Hash className="w-4 h-4 shrink-0" />
                  <span className="font-mono">{etudiant.numero_etudiant}</span>
                </div>
              )}
              {(etudiant.date_inscription || etudiant.created_at) && (
                <div className="flex items-center gap-2 text-biblio-muted">
                  <Clock className="w-4 h-4 shrink-0" />
                  <span>Inscrit le {formatDate(etudiant.date_inscription || etudiant.created_at)}</span>
                </div>
              )}
            </div>

            {/* Champs personnalisés */}
            {customFields.length > 0 && (
              <div className="border-t border-white/10 pt-4">
                <p className="text-xs font-medium text-biblio-muted mb-2">
                  Champs personnalisés
                </p>
                <div className="space-y-1">
                  {customFields.map(([key, value], index) => (
                    <div key={`${key}-${index}`} className="flex flex-wrap gap-2 justify-between text-xs [overflow-wrap:anywhere]">
                      <span className="text-biblio-muted">{key}</span>
                      <span className="text-biblio-text font-medium">
                        {value}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Notes admin */}
            {etudiant.notes_admin && (
              <div className="border-t border-white/10 pt-4">
                <p className="text-xs font-medium text-biblio-muted mb-1">
                  Notes
                </p>
                <p className="text-xs text-biblio-text italic break-words">
                  {etudiant.notes_admin}
                </p>
              </div>
            )}

            {/* Stats rapides */}
            {seeLoans && <div className="grid grid-cols-2 gap-3 border-t border-white/10 pt-4">
              <div className="text-center">
                <p className="text-2xl font-bold text-biblio-accent">
                  {pretsEnCours.length}
                </p>
                <p className="text-xs text-biblio-muted">En cours</p>
              </div>
              <div className="text-center">
                <p className="text-2xl font-bold text-biblio-success">
                  {historique.length}
                </p>
                <p className="text-xs text-biblio-muted">Rendus</p>
              </div>
            </div>}
          </div>
        </div>

        {/* Prêts en cours + historique */}
        <div className="lg:col-span-2 space-y-6">
          {seeLoans && <>
          {/* Prêts en cours */}
          <div className="bg-biblio-card rounded-xl border border-white/10 overflow-hidden">
            <div className="px-6 py-4 border-b border-white/10 flex items-center gap-2">
              <BookOpen className="w-5 h-5 text-biblio-accent" />
              <h3 className="font-semibold text-biblio-text">
                Prêts en cours ({pretsEnCours.length})
              </h3>
            </div>
            {pretsEnCours.length === 0 ? (
              <div className="flex items-center gap-2 px-6 py-4 text-biblio-muted text-sm">
                <CheckCircle className="w-4 h-4 text-biblio-success" />
                Aucun prêt en cours
              </div>
            ) : (
              <div className="divide-y divide-white/5">
                {pretsEnCours.map((p) => {
                  const statut = getPretStatut(p, today);
                  return (
                    <div
                      key={p.id}
                      className="px-6 py-3 flex items-center justify-between gap-4"
                    >
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-biblio-text line-clamp-1">
                          {p.livres?.titre || "—"}
                        </p>
                        <p className="text-xs text-biblio-muted">
                          Prêté le {formatDate(p.date_pret)}
                          {` · Retour prévu : ${formatDate(p.date_retour_prevue || shiftDay(p.date_pret, 30))}`}
                        </p>
                      </div>
                      <StatusBadge statut={statut} />
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Historique */}
          <div className="bg-biblio-card rounded-xl border border-white/10 overflow-hidden">
            <div className="px-6 py-4 border-b border-white/10">
              <h3 className="font-semibold text-biblio-text">
                Historique ({historique.length})
              </h3>
            </div>
            {historique.length === 0 ? (
              <p className="px-6 py-4 text-biblio-muted text-sm">
                Aucun prêt dans l&apos;historique.
              </p>
            ) : (
              <div className="divide-y divide-white/5">
                {historique.map((p) => (
                  <div
                    key={p.id}
                    className="px-6 py-3 flex items-center justify-between gap-4"
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-biblio-text line-clamp-1">
                        {p.livres?.titre || "—"}
                      </p>
                      <p className="text-xs text-biblio-muted">
                        Prêté {formatDate(p.date_pret)}
                        {p.date_retour &&
                          ` · Rendu ${formatDate(p.date_retour)}`}
                      </p>
                    </div>
                    <StatusBadge statut="retourné" />
                  </div>
                ))}
              </div>
            )}
          </div>

          </>}
          {/* Amendes */}
          {fineError && <p role="alert" className="text-sm text-biblio-danger">{fineError} <button className="underline" disabled={savingFine} onClick={() => fetchData()}>Réessayer la lecture</button></p>}
          {amendes.length > 0 && (
            <div className="bg-biblio-card rounded-xl border border-white/10 overflow-hidden">
              <div className="px-6 py-4 border-b border-white/10 flex items-center gap-2">
                <Banknote className="w-5 h-5 text-biblio-warning" />
                <h3 className="font-semibold text-biblio-text">
                  Amendes ({amendes.length})
                </h3>
                {(() => {
                  const totalImpaye = amendes
                    .filter((a) => a.statut === "impayee")
                    .reduce((s, a) => s + Math.round(Number(a.montant) * 100), 0) / 100;
                  return totalImpaye > 0 ? (
                    <span className="ml-auto text-xs px-2 py-0.5 rounded-full bg-biblio-danger/20 text-biblio-danger font-medium">
                      {totalImpaye} DA impayé
                    </span>
                  ) : null;
                })()}
              </div>
              <div className="divide-y divide-white/5">
                {amendes.map((a) => (
                  <div
                    key={a.id}
                    className="px-6 py-3 flex items-center justify-between gap-4"
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-biblio-text">
                        {a.montant} DA
                        <span className="text-xs text-biblio-muted ml-2">
                          ({a.jours_retard}j × {a.taux_journalier} DA)
                        </span>
                      </p>
                      <p className="text-xs text-biblio-muted">
                        {titles.get(a.pret_id) && `${titles.get(a.pret_id)} · `}
                        {formatDate(a.date_creation)}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      {a.statut === "impayee" ? (
                        <>
                          <button
                            disabled={savingFine || !can("etudiants_modifier")}
                            onClick={() => handleFine(a.id, payerAmende)}
                            className="text-xs px-2 py-1 rounded bg-biblio-success/20 text-biblio-success hover:bg-biblio-success/30 transition-colors"
                          >
                            Payer
                          </button>
                          <button
                            disabled={savingFine || !can("etudiants_modifier")}
                            aria-label="Annuler l’amende"
                            onClick={() => handleFine(a.id, annulerAmende)}
                            className="text-xs px-2 py-1 rounded bg-white/5 text-biblio-muted hover:bg-white/10 transition-colors"
                          >
                            <XCircle className="w-3 h-3" />
                          </button>
                        </>
                      ) : (
                        <span
                          className={`text-xs px-2 py-0.5 rounded-full font-medium ${
                            a.statut === "payee"
                              ? "bg-biblio-success/20 text-biblio-success"
                              : "bg-white/10 text-biblio-muted"
                          }`}
                        >
                          {a.statut === "payee" ? "Payée" : "Annulée"}
                        </span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

if (import.meta.env.DEV) {
  StudentProfile.propTypes = { id: PropTypes.string.isRequired, seeLoans: PropTypes.bool.isRequired };
  StatusBadge.propTypes = { statut: PropTypes.string.isRequired };
}
