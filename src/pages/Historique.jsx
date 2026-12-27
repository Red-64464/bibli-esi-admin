import { readAllRows } from "../lib/readAllRows";
import { filterLogs, logFields, logPageSize, logQuery } from "../lib/adminMetricsHistory";
import { useLibraryDay } from "../lib/adminMetricsClock";
import { useDebounce, formatDate } from "../lib/utils";
import { startOfLibraryDay } from "../lib/loanMetrics";
import { libraryDay, shiftDay } from "../lib/circulation";
import { AnimatePresence } from "motion/react";
import MotionOverlay from "../components/MotionOverlay";
import { useState, useEffect, useCallback, useRef, useMemo } from "react";
import { supabase } from "../lib/supabase";
import { useRealtimeTables } from "../lib/realtime";
import { exportCSV as exportToCSV } from "../lib/exports";
import {
  History,
  Search,
  Filter,
  Loader2,
  AlertCircle,
  RefreshCw,
  BookOpen,
  BookCheck,
  BookX,
  UserPlus,
  UserMinus,
  Settings,
  ArrowLeftRight,
  Shield,
  Pencil,
  Download,
  CalendarDays,
  User,
  TrendingUp,
  MoreHorizontal,
  X,
  Bell,
} from "lucide-react";

const ACTION_CONFIG = {
  reservation_creee: { label: "Réservation créée", icon: CalendarDays, color: "text-biblio-accent bg-biblio-accent/10" },
  reservation_convertie: { label: "Réservation convertie", icon: BookCheck, color: "text-biblio-success bg-biblio-success/10" },
  reservation_annulee: { label: "Réservation annulée", icon: BookX, color: "text-biblio-muted bg-white/10" },
  pret_modifie: { label: "Prêt modifié", icon: Pencil, color: "text-biblio-accent bg-biblio-accent/10" },
  notifications_test: { label: "Test de notification", icon: Bell, color: "text-biblio-success bg-biblio-success/10" },
  pret_cree: {
    label: "Prêt créé",
    icon: ArrowLeftRight,
    color: "text-biblio-accent bg-biblio-accent/10",
  },
  pret_retourne: {
    label: "Livre retourné",
    icon: BookCheck,
    color: "text-biblio-success bg-biblio-success/10",
  },
  livre_ajoute: {
    label: "Livre ajouté",
    icon: BookOpen,
    color: "text-biblio-accent bg-biblio-accent/10",
  },
  livre_modifie: {
    label: "Livre modifié",
    icon: Pencil,
    color: "text-biblio-warning bg-biblio-warning/10",
  },
  livre_supprime: {
    label: "Livre supprimé",
    icon: BookX,
    color: "text-biblio-danger bg-biblio-danger/10",
  },
  etudiant_cree: {
    label: "Étudiant créé",
    icon: UserPlus,
    color: "text-biblio-accent bg-biblio-accent/10",
  },
  etudiant_modifie: {
    label: "Étudiant modifié",
    icon: Pencil,
    color: "text-biblio-warning bg-biblio-warning/10",
  },
  etudiant_supprime: {
    label: "Étudiant supprimé",
    icon: UserMinus,
    color: "text-biblio-danger bg-biblio-danger/10",
  },
  admin_cree: {
    label: "Admin créé",
    icon: Shield,
    color: "text-biblio-accent bg-biblio-accent/10",
  },
  admin_supprime: {
    label: "Admin supprimé",
    icon: Shield,
    color: "text-biblio-danger bg-biblio-danger/10",
  },
  settings_modifie: {
    label: "Paramètres modifiés",
    icon: Settings,
    color: "text-biblio-muted bg-white/5",
  },
  notification_envoyee: {
    label: "Notification envoyée",
    icon: Bell,
    color: "text-biblio-success bg-biblio-success/10",
  },
};

const ALL_FILTER = "tous";
const dayLabel = new Intl.DateTimeFormat("fr-FR", {
  weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Brussels",
});
const timeLabel = new Intl.DateTimeFormat("fr-FR", {
  hour: "2-digit", minute: "2-digit", timeZone: "Europe/Brussels",
});
const csvDate = new Intl.DateTimeFormat("fr-FR", {
  dateStyle: "short", timeStyle: "medium", timeZone: "Europe/Brussels",
});

function actionConfig(type) {
  if (Object.hasOwn(ACTION_CONFIG, type)) return ACTION_CONFIG[type];
  return { label: "Activité", icon: History, color: "text-biblio-muted bg-white/10" };
}

function timeAgo(dateStr) {
  const diff = Date.now() - new Date(dateStr).getTime();
  const mins = Math.floor(diff / 60000);
  const hrs = Math.floor(diff / 3600000);
  const days = Math.floor(diff / 86400000);
  if (mins < 1) return "à l'instant";
  if (mins < 60) return `il y a ${mins} min`;
  if (hrs < 24) return `il y a ${hrs}h`;
  if (days === 1) return "hier";
  if (days < 30) return `il y a ${days} j`;
  return formatDate(dateStr);
}

export default function Historique() {
  const [logs, setLogs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState(ALL_FILTER);
  const [dateDebut, setDateDebut] = useState("");
  const [dateFin, setDateFin] = useState("");
  const [userFilter, setUserFilter] = useState("");
  const [users, setUsers] = useState([]);
  const [updates, setUpdates] = useState(false);
  const [statsError, setStatsError] = useState(false);
  const [usersError, setUsersError] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [statsToday, setStatsToday] = useState(null);
  const [statsWeek, setStatsWeek] = useState(null);
  const [exporting, setExporting] = useState(false);
  const [selectedLog, setSelectedLog] = useState(null);

  const debouncedSearch = useDebounce(search.trim(), 250);
  const today = useLibraryDay();
  const timeline = useRef(null);
  const counters = useRef(null);
  const profiles = useRef(null);
  const file = useRef(null);
  const [appending, setAppending] = useState(false);
  const enteringSearch = search.trim() !== debouncedSearch;
  const invalidDates = Boolean(dateDebut && dateFin && dateDebut > dateFin);
  const filters = useMemo(() => ({
    filter, search: debouncedSearch, dateDebut, dateFin, userFilter,
  }), [filter, debouncedSearch, dateDebut, dateFin, userFilter]);

  const fetchLogs = useCallback(async (cursor, silent = false) => {
    if (invalidDates) return;
    if (cursor && timeline.current) return;
    timeline.current?.abort();
    const request = new AbortController();
    timeline.current = request;
    try {
      setError("");
      setAppending(Boolean(cursor));
      if (!cursor && !silent) setLoading(true);
      const { data, error } = await logQuery(supabase, filters, cursor).abortSignal(request.signal);
      if (request.signal.aborted) return;
      if (error) throw error;
      const rows = data.slice(0, logPageSize);
      setLogs(previous => cursor ? [...previous, ...rows] : rows);
      setHasMore(data.length > logPageSize);
      if (!cursor) setUpdates(false);
    } catch {
      if (request.signal.aborted) return;
      if (!cursor) {
        setLogs([]);
        setHasMore(false);
      }
      setError("Impossible de charger l’historique. Réessaie dans un instant.");
    } finally {
      if (!request.signal.aborted) {
        timeline.current = null;
        setLoading(false);
        setAppending(false);
      }
    }
  }, [filters, invalidDates]);

  const loadStats = useCallback(async () => {
    counters.current?.abort();
    const request = new AbortController();
    counters.current = request;
    const countFrom = day => supabase.from("bibli_activity_logs")
      .select("id", { count: "exact", head: true })
      .gte("created_at", startOfLibraryDay(day))
      .lt("created_at", startOfLibraryDay(shiftDay(today, 1)))
      .abortSignal(request.signal);
    try {
      const [daily, weekly] = await Promise.all([countFrom(today), countFrom(shiftDay(today, -6))]);
      if (request.signal.aborted) return;
      if (daily.error || weekly.error || daily.count == null || weekly.count == null) throw new Error();
      setStatsToday(daily.count);
      setStatsWeek(weekly.count);
      setStatsError(false);
    } catch {
      if (request.signal.aborted) return;
      setStatsToday(null);
      setStatsWeek(null);
      setStatsError(true);
    }
  }, [today]);

  const loadUsers = useCallback(async () => {
    profiles.current?.abort();
    const request = new AbortController();
    profiles.current = request;
    try {
      const { data, error } = await supabase.from("bibli_profiles")
        .select("username").order("username").abortSignal(request.signal);
      if (request.signal.aborted) return;
      if (error) throw error;
      setUsers(data.map(u => u.username).filter(Boolean));
      setUsersError(false);
    } catch {
      if (!request.signal.aborted) setUsersError(true);
    }
  }, []);

  const exportCSV = async () => {
    if (file.current || invalidDates || enteringSearch || loading) return;
    const request = new AbortController();
    file.current = request;
    try {
      setExporting(true);
      setError("");
      const data = await readAllRows(() => filterLogs(supabase.from("bibli_activity_logs")
        .select(logFields, { count: "exact" }), filters).abortSignal(request.signal));
      if (request.signal.aborted) return;
      data.sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id));
      const rows = data.map(r => ({
        Date: csvDate.format(new Date(r.created_at)),
        Action: r.action_type,
        Description: r.description || "",
        Utilisateur: r.user_info || "",
      }));
      exportToCSV(rows, `historique-${libraryDay()}`);
    } catch {
      if (!request.signal.aborted) setError("Export de l’historique impossible.");
    } finally {
      file.current = null;
      if (!request.signal.aborted) setExporting(false);
    }
  };

  useEffect(() => {
    loadUsers();
    const invalidate = () => {
      profiles.current?.abort();
      file.current?.abort();
    };
    return invalidate;
  }, [loadUsers]);
  useEffect(() => {
    loadStats();
    const invalidate = () => counters.current?.abort();
    return invalidate;
  }, [loadStats]);
  useEffect(() => {
    setUpdates(false);
    setSelectedLog(null);
    if (!invalidDates) fetchLogs();
    else {
      setError("");
      setLoading(false);
      setAppending(false);
    }
    const invalidate = () => {
      timeline.current?.abort();
      timeline.current = null;
    };
    return invalidate;
  }, [fetchLogs, invalidDates]);

  useRealtimeTables(["bibli_activity_logs", "bibli_profiles"], changed => {
    const tasks = [];
    if (!changed || changed.has("bibli_profiles")) tasks.push(loadUsers());
    if (!changed || changed.has("bibli_activity_logs")) {
      tasks.push(loadStats());
      // Un ajout en direct ne doit pas faire perdre la position de lecture.
      if (logs.length > logPageSize || appending) setUpdates(true);
      else tasks.push(fetchLogs(null, true));
    }
    return Promise.all(tasks);
  });

  const loadMore = () => {
    if (!hasMore || appending || loading || enteringSearch) return;
    fetchLogs(logs.at(-1));
  };

  const filterOptions = [
    { key: ALL_FILTER, label: "Toutes" },
    { key: "pret_cree", label: "Prêts" },
    { key: "pret_retourne", label: "Retours" },
    { key: "livre_ajoute", label: "Livres" },
    { key: "etudiant_cree", label: "Étudiants" },
    { key: "reservation_creee", label: "Réservations" },
    { key: "settings_modifie", label: "Paramètres" },
    { key: "notification_envoyee", label: "Notifications" },
  ];

  return (
    <div className="space-y-6 max-w-3xl mx-auto">
      {/* En-tête */}
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold flex items-center gap-3">
            <History className="w-7 h-7 text-biblio-accent" />
            Historique
          </h1>
          <p className="text-biblio-muted mt-1 text-sm">
            Journal de toutes les actions du système.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={exportCSV}
            disabled={exporting || invalidDates || enteringSearch || loading || !logs.length}
            className="flex items-center gap-2 px-4 py-2 bg-white/10 hover:bg-white/20 text-sm text-biblio-text rounded-lg transition-colors disabled:opacity-60"
          >
            {exporting ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Download className="w-4 h-4" />
            )}
            Exporter CSV
          </button>
          <button
            disabled={loading || enteringSearch}
            onClick={() => {
              loadStats();
              loadUsers();
              fetchLogs();
            }}
            className="flex items-center gap-2 px-4 py-2 bg-white/10 hover:bg-white/20 text-sm text-biblio-text rounded-lg transition-colors"
          >
            <RefreshCw className="w-4 h-4" />
            Actualiser
          </button>
        </div>
      </div>

      {/* Statistiques rapides */}
      {(statsToday !== null || statsWeek !== null) && (
        <div className="grid grid-cols-2 gap-3">
          <div className="bg-biblio-card border border-white/10 rounded-xl p-4 flex items-center gap-3">
            <div className="p-2 bg-biblio-accent/10 rounded-lg">
              <TrendingUp className="w-4 h-4 text-biblio-accent" />
            </div>
            <div>
              <p className="text-2xl font-bold text-biblio-text">
                {statsToday ?? "—"}
              </p>
              <p className="text-xs text-biblio-muted">actions aujourd&apos;hui</p>
            </div>
          </div>
          <div className="bg-biblio-card border border-white/10 rounded-xl p-4 flex items-center gap-3">
            <div className="p-2 bg-biblio-accent/10 rounded-lg">
              <CalendarDays className="w-4 h-4 text-biblio-accent" />
            </div>
            <div>
              <p className="text-2xl font-bold text-biblio-text">
                {statsWeek ?? "—"}
              </p>
              <p className="text-xs text-biblio-muted">sur les 7 derniers jours</p>
            </div>
          </div>
        </div>
      )}

      {statsError && <p role="status" className="text-sm text-biblio-muted">Compteurs indisponibles.</p>}
      {usersError && <p role="status" className="text-sm text-biblio-muted">Liste des utilisateurs indisponible.</p>}
      {/* Barre de recherche */}
      <div className="relative">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-biblio-muted" />
        <input
          type="text"
          aria-label="Rechercher dans l’historique" maxLength={200}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Rechercher dans l'historique…"
          className="w-full bg-biblio-card border border-white/10 rounded-lg pl-10 pr-4 py-2.5 text-sm text-biblio-text placeholder-biblio-muted focus:outline-none focus:ring-2 focus:ring-biblio-accent"
        />
      </div>

      {/* Filtres dates + utilisateur */}
      <div className="flex flex-wrap gap-3 items-center">
        <div className="flex w-full sm:w-auto flex-wrap items-center gap-2">
          <CalendarDays className="hidden sm:block w-4 h-4 text-biblio-muted shrink-0" />
          <input
            type="date"
            value={dateDebut}
            onChange={(e) => setDateDebut(e.target.value)}
            aria-label="Date de début" aria-invalid={invalidDates} title="Date de début"
            className="min-w-0 flex-1 sm:flex-none bg-biblio-card border border-white/10 rounded-lg px-1 sm:px-3 py-2 text-sm text-biblio-text focus:outline-none focus:ring-2 focus:ring-biblio-accent"
          />
          <span className="text-biblio-muted text-xs">→</span>
          <input
            type="date"
            value={dateFin}
            onChange={(e) => setDateFin(e.target.value)}
            aria-label="Date de fin" aria-invalid={invalidDates} title="Date de fin"
            className="min-w-0 flex-1 sm:flex-none bg-biblio-card border border-white/10 rounded-lg px-1 sm:px-3 py-2 text-sm text-biblio-text focus:outline-none focus:ring-2 focus:ring-biblio-accent"
          />
          {(dateDebut || dateFin) && (
            <button aria-label="Effacer les dates"
              onClick={() => {
                setDateDebut("");
                setDateFin("");
              }}
              className="text-xs text-biblio-muted hover:text-biblio-danger transition-colors"
            >
              ✕
            </button>
          )}
        </div>
        <div className="flex items-center gap-2">
          <User className="w-4 h-4 text-biblio-muted shrink-0" />
          <select
            aria-label="Filtrer par utilisateur"
            value={userFilter}
            onChange={(e) => setUserFilter(e.target.value)}
            className="max-w-[70vw] bg-biblio-card border border-white/10 rounded-lg px-3 py-2 text-sm text-biblio-text focus:outline-none focus:ring-2 focus:ring-biblio-accent"
          >
            <option value="">Tous les utilisateurs</option>
            {userFilter && !users.includes(userFilter) && <option value={userFilter}>{userFilter}</option>}
            {users.map((u) => (
              <option key={u} value={u}>
                {u}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Filtres */}
      <div className="flex gap-2 flex-wrap">
        <Filter className="w-4 h-4 text-biblio-muted self-center shrink-0" />
        {filterOptions.map(({ key, label }) => (
          <button
            key={key}
            aria-pressed={filter === key}
            onClick={() => setFilter(key)}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${
              filter === key
                ? "bg-biblio-accent text-white"
                : "bg-white/5 text-biblio-muted hover:bg-white/10"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {invalidDates && <p role="alert" className="text-sm text-biblio-danger">La date de début doit précéder ou égaler la date de fin.</p>}
      {updates && !invalidDates && (
        <button className="underline text-sm" disabled={loading || enteringSearch} onClick={() => fetchLogs()}>
          Le journal a changé. Afficher les activités récentes
        </button>
      )}
      {error && (
        <div role="alert" className="bg-biblio-danger/10 text-biblio-danger p-4 rounded-lg text-sm flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          {error}
        </div>
      )}

      {/* Timeline */}
      {invalidDates || (error && !logs.length) ? null : loading || enteringSearch ? (
        <div className="flex justify-center py-16">
          <Loader2 className="w-8 h-8 animate-spin text-biblio-accent" />
        </div>
      ) : logs.length === 0 ? (
        <div className="text-center py-16 text-biblio-muted">
          <History className="w-10 h-10 mx-auto mb-3 opacity-30" />
          <p>Aucune entrée dans l&apos;historique.</p>
          {(search || filter !== ALL_FILTER || dateDebut || dateFin || userFilter) && (
            <button
              onClick={() => {
                setFilter(ALL_FILTER);
                setSearch("");
                setDateDebut("");
                setDateFin("");
                setUserFilter("");
              }}
              className="mt-2 text-sm text-biblio-accent hover:underline"
            >
              Réinitialiser les filtres
            </button>
          )}
        </div>
      ) : (
        <div data-motion-results key={JSON.stringify(filters)} className="space-y-1">
          {logs.map((log, idx) => {
            const conf = actionConfig(log.action_type);
            const Icon = conf.icon;
            const showDate =
              idx === 0 ||
              libraryDay(log.created_at) !== libraryDay(logs[idx - 1].created_at);

            return (
              <div key={log.id}>
                {showDate && (
                  <div className="text-xs font-semibold text-biblio-muted uppercase tracking-wider py-3 first:pt-0">
                    {dayLabel.format(new Date(log.created_at))}
                  </div>
                )}
                <div className="flex items-start gap-3 p-3 rounded-lg hover:bg-white/5 transition-colors group">
                  <div
                    className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${conf.color}`}
                  >
                    <Icon className="w-4 h-4" />
                  </div>
                  <div className="flex-1 min-w-0 [overflow-wrap:anywhere]">
                    <p className="text-sm text-biblio-text leading-snug">
                      {/* Affiche uniquement la partie avant la première parenthèse pour garder la ligne courte */}
                      {log.description?.split(" (")[0] || log.description}
                    </p>
                    <div className="flex flex-wrap items-center gap-2 mt-0.5">
                      {log.user_info && (
                        <span className="text-xs text-biblio-muted">
                          {log.user_info}
                        </span>
                      )}
                      {log.user_info && (
                        <span className="text-xs text-white/20">·</span>
                      )}
                      <span className="text-xs text-biblio-muted">
                        {timeAgo(log.created_at)}
                      </span>
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <span className="text-xs text-biblio-muted hidden sm:block opacity-0 group-hover:opacity-100 transition-opacity">
                      {timeLabel.format(new Date(log.created_at))}
                    </span>
                    <button
                      onClick={() => setSelectedLog(log)}
                      aria-label={`Voir les détails de l’activité du ${csvDate.format(new Date(log.created_at))}`}
                      className="transition-opacity p-2 rounded-lg hover:bg-white/10 text-biblio-muted hover:text-biblio-text"
                      title="Voir les détails"
                    >
                      <MoreHorizontal className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}

          {hasMore && (
            <div className="pt-4 text-center">
              <button
                disabled={appending}
                onClick={loadMore}
                className="px-6 py-2.5 bg-white/10 hover:bg-white/20 text-biblio-text rounded-lg text-sm font-medium transition-colors"
              >
                Charger plus
              </button>
            </div>
          )}
        </div>
      )}

      {/* ── MODAL : Détails d'un log ── */}
      <AnimatePresence>{selectedLog &&
        (() => {
          const conf = actionConfig(selectedLog.action_type);
          const Icon = conf.icon;
          // Décompose la description : titre avant la parenthèse, détails dedans
          const parenIdx = selectedLog.description?.indexOf(" (");
          const mainDesc =
            parenIdx > -1
              ? selectedLog.description.slice(0, parenIdx)
              : selectedLog.description;
          const detailsRaw =
            parenIdx > -1
              ? selectedLog.description.slice(parenIdx + 2).replace(/\)$/, "")
              : "";
          // Convertit "Clé: val | Clé: val" en tableau [{key, val}]
          const details = detailsRaw
            ? detailsRaw.split(" | ").map((part) => {
                const sep = part.indexOf(": ");
                return sep > -1
                  ? { key: part.slice(0, sep), val: part.slice(sep + 2) }
                  : { key: part, val: "" };
              })
            : [];

          return (
            <MotionOverlay
              className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm px-4"
              onClick={() => setSelectedLog(null)}
            >
              <div data-motion-panel role="dialog" aria-modal="true" aria-label="Détails de l’activité"
                onKeyDown={event => { if (event.key === "Escape") setSelectedLog(null); }}
                className="max-h-[90dvh] overflow-y-auto [overflow-wrap:anywhere] bg-biblio-card rounded-2xl border border-white/10 w-full max-w-md shadow-2xl"
                onClick={(e) => e.stopPropagation()}
              >
                {/* Header */}
                <div className="flex items-center justify-between px-6 py-4 border-b border-white/10">
                  <div className="flex items-center gap-3">
                    <div
                      className={`w-8 h-8 rounded-lg flex items-center justify-center ${conf.color}`}
                    >
                      <Icon className="w-4 h-4" />
                    </div>
                    <span className="font-semibold text-biblio-text">
                      {conf.label}
                    </span>
                  </div>
                  <button
                    aria-label="Fermer les détails"
                    onClick={() => setSelectedLog(null)}
                    className="text-biblio-muted hover:text-biblio-text"
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>

                {/* Body */}
                <div className="p-6 space-y-4">
                  <p className="text-sm text-biblio-text font-medium">
                    {mainDesc}
                  </p>

                  {details.length > 0 && (
                    <div className="bg-white/5 rounded-xl divide-y divide-white/5">
                      {details.map(({ key, val }, index) => (
                        <div
                          key={`${key}-${index}`}
                          className="flex items-center justify-between px-4 py-2.5 gap-3"
                        >
                          <span className="min-w-0 text-xs text-biblio-muted">
                            {key}
                          </span>
                          <span className="text-xs text-biblio-text text-right font-mono break-all">
                            {val || "—"}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}

                  <div className="bg-white/5 rounded-xl divide-y divide-white/5">
                    <div className="flex items-center justify-between px-4 py-2.5 gap-3">
                      <span className="text-xs text-biblio-muted">
                        Utilisateur
                      </span>
                      <span className="text-xs text-biblio-text">
                        {selectedLog.user_info || "—"}
                      </span>
                    </div>
                    <div className="flex items-center justify-between px-4 py-2.5 gap-3">
                      <span className="text-xs text-biblio-muted">
                        Date exacte
                      </span>
                      <span className="text-xs text-biblio-text">
                        {new Date(selectedLog.created_at).toLocaleString(
                          "fr-FR",
                          {
                            timeZone: "Europe/Brussels",
                            day: "2-digit",
                            month: "long",
                            year: "numeric",
                            hour: "2-digit",
                            minute: "2-digit",
                            second: "2-digit",
                          },
                        )}
                      </span>
                    </div>
                    <div className="flex items-center justify-between px-4 py-2.5 gap-3">
                      <span className="text-xs text-biblio-muted">Type</span>
                      <span className="text-xs font-mono text-biblio-muted">
                        {selectedLog.action_type}
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            </MotionOverlay>
          );
        })()}</AnimatePresence>
    </div>
  );
}
