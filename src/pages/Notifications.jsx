import { useAuth } from "../contexts/useAuth";
import { usePermissions } from "../contexts/usePermissions";
import { pageReader } from "../lib/adminMetrics";
import { useLibraryDay } from "../lib/adminMetricsClock";
import { reminderKeys, reminderLists, verifyReminder } from "../lib/adminMetricsReminders";
import { shiftDay } from "../lib/circulation";
import { readAllRows } from "../lib/readAllRows";
import { useDebounce, formatDate } from "../lib/utils";
import PropTypes from "prop-types";
import { AnimatePresence } from "motion/react";
import MotionOverlay from "../components/MotionOverlay";
import { useState, useEffect, useCallback, useRef, useMemo } from "react";
import { supabase } from "../lib/supabase";
import { draftIdentity, pinnedClient, sameDraftSession } from "../lib/draftSession";
import { useRealtimeTables } from "../lib/realtime";
import { SETTING_DEFAULTS, saveSettings } from "../lib/settings";
import { confirmedChanges, editSetting, pendingSettings, remainingSettings } from "../lib/settingsDraft";
import { sendEmail, buildReminderEmail } from "../lib/email";
import {
  Bell,
  Mail,
  Clock,
  AlertTriangle,
  Save,
  Loader2,
  CheckCircle,
  CalendarCheck,
  RefreshCw,
  Send,
  CalendarClock,
  PenLine,
  X,
  Search,
  User,
} from "lucide-react";

const INPUT_CLASS =
  "bg-white/5 border border-white/10 rounded-lg px-4 py-2.5 text-biblio-text placeholder-biblio-muted focus:outline-none focus:ring-2 focus:ring-biblio-accent w-full text-sm";

function Toggle({ checked, onChange, label, description }) {
  return (
    <div className="flex items-start justify-between gap-4 py-4 border-b border-white/5 last:border-0">
      <div>
        <p className="text-sm font-medium text-biblio-text">{label}</p>
        {description && (
          <p className="text-xs text-biblio-muted mt-0.5">{description}</p>
        )}
      </div>
      <button
        type="button"
        role="switch" aria-checked={checked} aria-label={label}
        onClick={() => onChange(!checked)}
        className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors focus:outline-none focus:ring-2 focus:ring-biblio-accent focus:ring-offset-2 focus:ring-offset-biblio-bg ${
          checked ? "bg-biblio-accent" : "bg-white/20"
        }`}
      >
        <span
          className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow ring-0 transition-transform ${
            checked ? "translate-x-5" : "translate-x-0"
          }`}
        />
      </button>
    </div>
  );
}

export default function Notifications() {
  const { session } = useAuth();
  const { can } = usePermissions();
  if (!can("notifications") || !can("etudiants_voir") || !can("livres_voir")) {
    return <p role="status">Tu n’as pas accès aux notifications.</p>;
  }
  const canEdit = session?.role === "super_admin";
  const seeLoans = can("prets_voir");
  return <ReminderPage key={`${session?.generation}/${canEdit}/${seeLoans}`} canEdit={canEdit} seeLoans={seeLoans} />;
}

function ReminderPage({ canEdit, seeLoans }) {
  const { session } = useAuth();
  const today = useLibraryDay();
  const [storedSettings, setStoredSettings] = useState(null);
  const [draft, setDraft] = useState({});
  const { patch, conflict } = pendingSettings(draft, storedSettings);
  const confirmed = { ...SETTING_DEFAULTS, ...storedSettings };
  const settings = { ...confirmed, ...patch };
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(null);
  const [error, setError] = useState("");
  const [loadError, setLoadError] = useState("");

  // Rappels du jour (date_rappel = today)
  const [todayReminders, setTodayReminders] = useState([]);
  const [todayLoading, setTodayLoading] = useState(false);

  // Prêts bientôt dus / en retard pour la prévisualisation
  const [previewLoans, setPreviewLoans] = useState([]);
  const [previewLoading, setPreviewLoading] = useState(false);

  // Composer un rappel manuel
  const [showComposer, setShowComposer] = useState(false);
  const [composerSearch, setComposerSearch] = useState("");
  const [searchState, setSearchState] = useState("");
  const [composerStudents, setComposerStudents] = useState([]);
  const [composerStudent, setComposerStudent] = useState(null); // {id, nom, prenom, email}
  const [composerSubject, setComposerSubject] = useState("");
  const [composerBody, setComposerBody] = useState("");
  const [composerMeta, setComposerMeta] = useState({ titre: "", dateRetour: "", isOverdue: false });
  const [composerSending, setComposerSending] = useState(false);
  const [composerSent, setComposerSent] = useState(false);
  const [composerError, setComposerError] = useState("");

  const revision = useRef(0);
  const closeTimer = useRef();
  const savedTimer = useRef();
  const sending = useRef(false);
  const writing = useRef(false);
  const active = useRef(false);
  const readReminders = useMemo(() => pageReader({
    bibli_settings: async () => {
      if (!seeLoans && !canEdit) return {};
      const { data, error } = await supabase.from("bibli_settings").select("key,value").in("key", reminderKeys);
      if (error) throw error;
      return Object.fromEntries(data.map(row => [row.key, row.value]));
    },
    bibli_prets: () => seeLoans ? readAllRows(() => supabase.from("bibli_prets")
      .select("id,etudiant_id,date_retour_prevue,date_rappel,livres:bibli_livres(titre),etudiants:bibli_etudiants(nom,prenom,email)", {count:"exact"})
      .eq("rendu", false).in("statut", ["en_cours", "en_retard"]).lte("date_pret", today)
      .not("date_retour_prevue", "is", null)
      .or(`date_retour_prevue.lte.${shiftDay(today, 30)},date_rappel.eq.${today}`)) : [],
  }), [today, canEdit, seeLoans]);

  const loadAll = useCallback(async (changed, discard = false) => {
    const current = ++revision.current;
    try {
      if (!changed) {
        setPreviewLoading(true);
        setTodayLoading(true);
      }
      const refresh = changed?.has("bibli_etudiants") || changed?.has("bibli_livres")
        ? new Set([...changed, "bibli_prets"]) : changed;
      const { bibli_settings: settings, bibli_prets: loans } = await readReminders(refresh);
      if (revision.current !== current) return;
      const lists = reminderLists(loans, { ...SETTING_DEFAULTS, ...settings }, today);
      setStoredSettings(settings);
      setSaved(previous => confirmedChanges(previous, settings));
      setDraft(previous => discard === true ? {} : remainingSettings(previous, settings, SETTING_DEFAULTS));
      if (discard === true) setError("");
      setTodayReminders(lists.current);
      setPreviewLoans(lists.preview);
      setLoadError("");
      return settings;
    } catch {
      if (revision.current === current) {
        setSaved(null);
        setLoadError("Impossible de charger les rappels.");
      }
    } finally {
      if (revision.current === current) {
        setLoading(false);
        setTodayLoading(false);
        setPreviewLoading(false);
      }
    }
  }, [readReminders, today]);

  useEffect(() => {
    active.current = true;
    const invalidate = () => {
      active.current = false;
      clearTimeout(closeTimer.current);
      clearTimeout(savedTimer.current);
    };
    return invalidate;
  }, []);
  useEffect(() => {
    loadAll();
    const invalidate = () => { revision.current++; };
    return invalidate;
  }, [loadAll]);
  useRealtimeTables([
    ...(seeLoans || canEdit ? ["bibli_settings"] : []),
    ...(seeLoans ? ["bibli_prets", "bibli_etudiants", "bibli_livres"] : []),
  ], loadAll);

  const discardChanges = async () => {
    if (!canEdit || writing.current) return;
    writing.current = true;
    setSaving(true);
    try {
      await loadAll(undefined, true);
    } finally {
      writing.current = false;
      setSaving(false);
    }
  };

  const handleSave = async () => {
    if (!canEdit || !storedSettings || writing.current || loadError || conflict || !Object.keys(patch).length) return;
    const identity = { ownerId: session.id, generation: session.generation };
    const reminderDays = Number(settings.reminder_days_before);
    if (!Number.isInteger(reminderDays) || reminderDays < 1 || reminderDays > 30) {
      setError("Le délai doit être un nombre entier entre 1 et 30 jours.");
      return;
    }
    writing.current = true;
    try {
      setSaving(true);
      setSaved(null);
      setError("");
      const changed = { ...patch };
      if ("reminder_days_before" in changed) changed.reminder_days_before = String(reminderDays);
      await saveSettings(changed, storedSettings, identity);
      if (!active.current || !sameDraftSession(identity)) return;
      setDraft({});
      const latest = await loadAll(new Set(["bibli_settings"]));
      if (!active.current || !sameDraftSession(identity)) return;
      if (!latest) {
        setError("Enregistrement effectué. Vérifie les valeurs après actualisation.");
      } else if (!confirmedChanges(changed, latest)) {
        setError("Paramètres modifiés ailleurs après l’enregistrement. La dernière version est affichée.");
      } else {
        setSaved(changed);
        clearTimeout(savedTimer.current);
        savedTimer.current = setTimeout(() => setSaved(null), 3000);
      }
    } catch (problem) {
      if (!active.current || !sameDraftSession(identity)) return;
      setError(problem?.code === "PT409"
        ? "Les paramètres ont changé. Vérifie les valeurs enregistrées."
        : "Enregistrement non confirmé. Vérifie les paramètres avant de réessayer.");
      await loadAll(new Set(["bibli_settings"]));
    } finally {
      writing.current = false;
      setSaving(false);
    }
  };

  const search = useDebounce(composerSearch.trim(), 250);
  useEffect(() => {
    setComposerStudents([]);
    setSearchState("");
    if (!showComposer || composerStudent || !search || search !== composerSearch.trim()) return;
    const request = new AbortController();
    const q = search.replace(/[^\p{L}\p{N} .@'-]/gu, "").trim();
    if (!q) return;
    setSearchState("Recherche…");
    supabase.from("bibli_etudiants").select("id,nom,prenom,email")
      .or(`nom.ilike."%${q}%",prenom.ilike."%${q}%",email.ilike."%${q}%"`)
      .order("nom").order("prenom").order("id").limit(8).abortSignal(request.signal)
      .then(({ data, error }) => {
        if (request.signal.aborted) return;
        setSearchState(!error && !data?.length ? "Aucun étudiant trouvé." : "");
        setComposerError(error ? "Impossible de rechercher les étudiants." : "");
        setComposerStudents(data || []);
      });
    return () => request.abort();
  }, [composerSearch, search, showComposer, composerStudent]);

  const openComposer = (prefillLoan = null) => {
    clearTimeout(closeTimer.current);
    setComposerError("");
    if (prefillLoan) {
      const s = prefillLoan.etudiants ?? prefillLoan.bibli_etudiants;
      const livre = prefillLoan.livres ?? prefillLoan.bibli_livres;
      setComposerStudent({ id: prefillLoan.etudiant_id, ...s });
      const { subject, text, titre, dateRetour, isOverdue } = buildReminderEmail({
        prenom: s?.prenom || "",
        nom: s?.nom || "",
        titre: livre?.titre || "",
        dateRetour: prefillLoan.date_retour_prevue,
      });
      setComposerSubject(subject);
      setComposerBody(text);
      setComposerMeta({ loanId: prefillLoan.id, titre, dateRetour, isOverdue });
    } else {
      setComposerStudent(null);
      setComposerSubject("");
      setComposerBody("");
      setComposerMeta({ titre: "", dateRetour: "", isOverdue: false });
    }
    setComposerSearch("");
    setComposerStudents([]);
    setComposerSent(false);
    setShowComposer(true);
  };

  const handleComposerSend = async () => {
    if (sending.current || composerSent || !composerStudent?.email || !composerSubject.trim() || !composerBody.trim()) return;
    if (composerSubject.length > 160 || /[\r\n]/.test(composerSubject) || composerBody.length > 5000) {
      setComposerError("Limite l’objet à 160 caractères sur une ligne et le message à 5 000 caractères.");
      return;
    }
    sending.current = true;
    setComposerSending(true);
    setComposerError("");
    try {
      const identity = draftIdentity();
      await verifyReminder(await pinnedClient(identity), composerStudent, composerMeta);
      if (!active.current) return;
      await sendEmail({
        identity, to: composerStudent.email,
        toName: `${composerStudent.prenom} ${composerStudent.nom}`,
        subject: composerSubject,
        text: composerBody,
        titre: composerMeta.titre,
        dateRetour: composerMeta.dateRetour,
        templateType: "reminder",
      });
      if (!active.current) return;
      setComposerSent(true);
      closeTimer.current = setTimeout(() => {
        setShowComposer(false);
        setComposerSent(false);
        setComposerError("");
      }, 1500);
    } catch (err) {
      setComposerError(err.message || "Erreur inconnue.");
    } finally {
      sending.current = false;
      setComposerSending(false);
    }
  };

  const set = (key, value) => {
    if (!canEdit || writing.current) return;
    setSaved(null);
    setError("");
    setDraft(previous => editSetting(previous, storedSettings, SETTING_DEFAULTS, key, value));
  };

  if (loading) {
    return (
      <div className="flex justify-center py-20">
        <Loader2 className="w-8 h-8 animate-spin text-biblio-accent" />
      </div>
    );
  }

  return (
    <div className="space-y-6 max-w-2xl mx-auto">
      {/* En-tête */}
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold flex items-center gap-3">
            <Bell className="w-7 h-7 text-biblio-accent" />
            Notifications
          </h1>
          <p className="text-biblio-muted mt-1 text-sm">
            {canEdit ? "Configure les rappels automatiques pour les prêts." : "Envoie un rappel aux étudiants inscrits."}
          </p>
        </div>
        <button
          onClick={() => openComposer()}
          className="flex items-center gap-2 px-4 py-2 bg-biblio-accent hover:bg-biblio-accent-hover text-white rounded-lg text-sm font-medium transition-colors shrink-0"
        >
          <PenLine className="w-4 h-4" />
          Nouveau rappel
        </button>
      </div>

      {loadError && (
        <p role="alert" className="text-sm text-biblio-danger">{loadError}{" "}
          <button disabled={todayLoading} className="underline" onClick={() => loadAll()}>Réessayer</button>
        </p>
      )}

      {seeLoans && !loadError && <>
      {/* Rappels du jour */}
      <div className="bg-biblio-card rounded-xl border border-white/10 p-5">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-base font-semibold flex items-center gap-2">
            <CalendarClock className="w-4 h-4 text-biblio-accent" />
            Rappels du jour
            {todayReminders.length > 0 && (
              <span className="ml-1 px-2 py-0.5 bg-biblio-accent/20 text-biblio-accent text-xs rounded-full font-semibold">
                {todayReminders.length}
              </span>
            )}
          </h2>
          <button
            aria-label="Actualiser les rappels du jour" disabled={todayLoading} onClick={() => loadAll()}
            className="text-biblio-muted hover:text-biblio-text transition-colors"
          >
            <RefreshCw className="w-4 h-4" />
          </button>
        </div>

        {confirmed.send_reminder_emails !== "true" && (
          <p className="text-sm text-biblio-muted mb-3">Envoi automatique suspendu. Les rappels manuels restent disponibles.</p>
        )}
        {todayLoading ? (
          <div className="flex justify-center py-6">
            <Loader2 className="w-5 h-5 animate-spin text-biblio-accent" />
          </div>
        ) : todayReminders.length === 0 ? (
          <p className="text-center text-biblio-muted text-sm py-4">
            Aucun rappel programmé pour aujourd’hui.
          </p>
        ) : (
          <div className="space-y-2">
            {todayReminders.map((loan) => (
              <div
                key={loan.id}
                className="flex flex-col items-start sm:flex-row sm:items-center justify-between gap-3 p-3 rounded-lg bg-biblio-accent/10 [overflow-wrap:anywhere]"
              >
                <div className="min-w-0 max-w-full">
                  <p className="text-sm font-medium text-biblio-text sm:truncate">
                    {(loan.livres ?? loan.bibli_livres)?.titre || "—"}
                  </p>
                  <p className="text-xs text-biblio-muted">
                    {(loan.etudiants ?? loan.bibli_etudiants)
                      ? `${(loan.etudiants ?? loan.bibli_etudiants).prenom} ${(loan.etudiants ?? loan.bibli_etudiants).nom}`
                      : "—"}
                    {(loan.etudiants ?? loan.bibli_etudiants)?.email ? ` · ${(loan.etudiants ?? loan.bibli_etudiants).email}` : ""}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => openComposer(loan)}
                  title="Envoyer un rappel manuel"
                  className="shrink-0 flex items-center gap-1.5 px-3 py-1.5 bg-biblio-accent/15 hover:bg-biblio-accent/25 text-biblio-text text-xs font-medium rounded-lg transition-colors"
                >
                  <Send className="w-3.5 h-3.5" />
                  Rappel
                </button>
              </div>
            ))}
          </div>
        )}
      </div>



      </>}
      {canEdit && !loadError && storedSettings && <>
      {/* Bloc : Rappels */}
      <fieldset disabled={saving} className="min-w-0 bg-biblio-card rounded-xl border border-white/10 p-5">
        <h2 className="text-base font-semibold flex items-center gap-2 mb-4">
          <Clock className="w-4 h-4 text-biblio-accent" />
          Paramètres de rappel
        </h2>

        <Toggle
          checked={settings.send_reminder_emails === "true"}
          onChange={v => set("send_reminder_emails", String(v))}
          label="Rappels automatiques par e-mail"
          description="Active ou suspend tous les envois automatiques."
        />
        <Toggle
          checked={settings.notify_overdue === "true"}
          onChange={(v) => set("notify_overdue", String(v))}
          label="Notification de retard"
          description="Notifier quand un livre n'est pas retourné à la date prévue."
        />

        <Toggle
          checked={settings.remind_on_due_date === "true"}
          onChange={(v) => set("remind_on_due_date", String(v))}
          label="Rappel le jour du retour"
          description="Envoyer un rappel le jour exact de la date de retour prévue."
        />

        <div className="mt-4 pt-4 border-t border-white/5">
          <label className="text-xs font-medium text-biblio-muted block mb-1">
            Rappel avant retour (nombre de jours)
          </label>
          <div className="flex items-center gap-3">
            <input
              type="number" aria-label="Nombre de jours avant le retour"
              min="1"
              max="30"
              value={settings.reminder_days_before}
              onChange={(e) => set("reminder_days_before", e.target.value)}
              className={INPUT_CLASS + " max-w-[120px]"}
            />
            <span className="text-sm text-biblio-muted">
              jours avant la date de retour
            </span>
          </div>
        </div>
      </fieldset>

      {(conflict || error) && (
        <div role="alert" className="bg-biblio-danger/10 text-biblio-danger p-4 rounded-lg text-sm">
          <p>{conflict ? "Ces paramètres ont changé ailleurs. Vérifie la dernière version avant de les modifier." : error}</p>
          <button type="button" disabled={saving} className="mt-2 min-h-11 underline"
            onClick={discardChanges}>
            Recharger les paramètres et abandonner le brouillon
          </button>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <button
          onClick={handleSave}
          disabled={saving || conflict || !storedSettings || !Object.keys(patch).length}
          className="flex items-center gap-2 px-6 py-2.5 bg-biblio-accent hover:bg-biblio-accent-hover text-white rounded-lg font-medium transition-colors disabled:opacity-60"
        >
          {saving ? (
            <Loader2 className="w-4 h-4 animate-spin" />
          ) : (
            <Save className="w-4 h-4" />
          )}
          Enregistrer
        </button>
        <span
          role="status"
          aria-atomic="true"
          className={saved ? "flex items-center gap-1.5 text-sm text-biblio-success" : "sr-only"}
        >
          {saved && (
            <>
              <CheckCircle className="w-4 h-4" aria-hidden="true" />
              Paramètres enregistrés
            </>
          )}
        </span>
      </div>
      </>}

      {seeLoans && !loadError && <>
      {/* Aperçu des prêts concernés */}
      <div className="bg-biblio-card rounded-xl border border-white/10 p-5">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-base font-semibold flex items-center gap-2">
            <CalendarCheck className="w-4 h-4 text-biblio-accent" />
            Prêts concernés ({previewLoans.length})
          </h2>
          <button
            aria-label="Actualiser les prêts à rappeler" disabled={todayLoading} onClick={() => loadAll()}
            className="text-biblio-muted hover:text-biblio-text transition-colors"
          >
            <RefreshCw className="w-4 h-4" />
          </button>
        </div>

        {previewLoading ? (
          <div className="flex justify-center py-6">
            <Loader2 className="w-5 h-5 animate-spin text-biblio-accent" />
          </div>
        ) : previewLoans.length === 0 ? (
          <p className="text-center text-biblio-muted text-sm py-4">
            Aucun prêt ne nécessite de rappel pour l’instant.
          </p>
        ) : (
          <div className="space-y-2">
            {previewLoans.map((p) => (
              <div
                key={p.id}
                className={`flex flex-col items-start sm:flex-row sm:items-center gap-3 justify-between p-3 rounded-lg [overflow-wrap:anywhere] ${
                  p._type === "overdue"
                    ? "bg-biblio-danger/10"
                    : "bg-biblio-warning/10"
                }`}
              >
                <div className="min-w-0 max-w-full">
                  <p className="text-sm font-medium text-biblio-text sm:truncate">
                    {(p.livres ?? p.bibli_livres)?.titre || "—"}
                  </p>
                  <p className="text-xs text-biblio-muted">
                    {(p.etudiants ?? p.bibli_etudiants)
                      ? `${(p.etudiants ?? p.bibli_etudiants).prenom} ${(p.etudiants ?? p.bibli_etudiants).nom}`
                      : "—"}
                    {(p.etudiants ?? p.bibli_etudiants)?.email ? ` · ${(p.etudiants ?? p.bibli_etudiants).email}` : ""}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2 sm:shrink-0">
                  <button
                    type="button"
                    onClick={() => openComposer(p)}
                    title="Envoyer un rappel manuel"
                    className={`flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-lg transition-colors ${
                      p._type === "overdue"
                        ? "bg-biblio-danger/15 hover:bg-biblio-danger/25 text-biblio-text"
                        : "bg-biblio-warning/15 hover:bg-biblio-warning/25 text-biblio-text"
                    }`}
                  >
                    <Send className="w-3 h-3" />
                    Rappel
                  </button>
                  <span
                    className={`text-xs px-2 py-1 rounded-full font-medium ${
                      p._type === "overdue"
                        ? "bg-biblio-danger/15 text-biblio-text"
                        : "bg-biblio-warning/15 text-biblio-text"
                    }`}
                  >
                    {p._type === "overdue"
                      ? "En retard"
                      : `Dû le ${formatDate(p.date_retour_prevue)}`}
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>



      </>}
      {/* Composer modal */}
      <AnimatePresence>{showComposer && (
        <MotionOverlay className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm px-4">
          <div role="dialog" aria-modal="true" aria-label="Composer un rappel" data-motion-panel
            onKeyDown={event => {
              if (event.key === "Escape" && !sending.current) setShowComposer(false);
            }}
            className="bg-biblio-card rounded-2xl border border-white/10 w-full max-w-lg max-h-[90dvh] overflow-y-auto p-6 space-y-4 shadow-2xl">
            {/* Header */}
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold flex items-center gap-2">
                <Mail className="w-4 h-4 text-biblio-accent" />
                Composer un rappel
              </h2>
              <button
                aria-label="Fermer le rappel"
                disabled={composerSending} onClick={() => setShowComposer(false)}
                className="text-biblio-muted hover:text-biblio-text transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Destinataire */}
            <div>
              <label className="text-xs font-medium text-biblio-muted block mb-1">
                Destinataire
              </label>
              {composerStudent ? (
                <div className="flex items-center justify-between gap-2 bg-biblio-accent/10 border border-biblio-accent/20 rounded-lg px-3 py-2">
                  <div className="flex min-w-0 items-center gap-2 [overflow-wrap:anywhere]">
                    <User className="w-4 h-4 text-biblio-accent shrink-0" />
                    <div>
                      <p className="text-sm font-medium text-biblio-text">
                        {composerStudent.prenom} {composerStudent.nom}
                      </p>
                      <p className="text-xs text-biblio-muted">
                        {composerStudent.email || (
                          <span className="text-biblio-danger">
                            Pas d’email
                          </span>
                        )}
                      </p>
                    </div>
                  </div>
                  <button aria-label="Changer le destinataire" disabled={composerSending || composerSent}
                    onClick={() => {
                      setComposerStudent(null);
                      setComposerError("");
                      setComposerMeta({ titre: "", dateRetour: "", isOverdue: false });
                      setComposerBody("");
                      setComposerSubject("");
                      setComposerSearch("");
                    }}
                    className="text-biblio-muted hover:text-biblio-text"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              ) : (
                <div className="relative">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-biblio-muted" />
                  <input
                    type="text"
                    aria-label="Rechercher un étudiant"
                    maxLength={100}
                    value={composerSearch}
                    onChange={(e) => setComposerSearch(e.target.value)}
                    placeholder="Rechercher un étudiant..."
                    className="bg-white/5 border border-white/10 rounded-lg pl-9 pr-4 py-2.5 text-biblio-text placeholder-biblio-muted focus:outline-none focus:ring-2 focus:ring-biblio-accent w-full text-sm"
                    autoFocus
                  />
                  {searchState && <p role="status" className="mt-1 text-xs text-biblio-muted">{searchState}</p>}
                  {composerStudents.length > 0 && (
                    <div className="absolute top-full mt-1 left-0 right-0 bg-biblio-card border border-white/10 rounded-lg shadow-xl z-10 max-h-48 overflow-y-auto">
                      {composerStudents.map((s) => (
                        <button
                          key={s.id}
                          onClick={() => {
                            setComposerStudent(s);
                            setComposerSearch("");
                            setComposerStudents([]);
                            if (!composerSubject)
                              setComposerSubject(
                                "Rappel de la bibliothèque ESI",
                              );
                            if (!composerBody)
                              setComposerBody(
                                `Bonjour ${s.prenom} ${s.nom},\n\n`,
                              );
                          }}
                          className="w-full flex items-center gap-3 px-3 py-2.5 hover:bg-white/5 text-left transition-colors"
                        >
                          <User className="w-4 h-4 text-biblio-muted shrink-0" />
                          <div>
                            <p className="text-sm text-biblio-text">
                              {s.prenom} {s.nom}
                            </p>
                            <p className="text-xs text-biblio-muted">
                              {s.email || (
                                <span className="text-biblio-danger">
                                  pas d’email
                                </span>
                              )}
                            </p>
                          </div>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Sujet */}
            <div>
              <label className="text-xs font-medium text-biblio-muted block mb-1">
                Sujet
              </label>
              <input
                type="text"
                disabled={composerSending || composerSent} maxLength={160}
                aria-label="Objet du rappel" value={composerSubject}
                onChange={(e) => setComposerSubject(e.target.value)}
                placeholder="Rappel de retour..."
                className="bg-white/5 border border-white/10 rounded-lg px-4 py-2.5 text-biblio-text placeholder-biblio-muted focus:outline-none focus:ring-2 focus:ring-biblio-accent w-full text-sm"
              />
            </div>

            {/* Message */}
            <div>
              <label className="text-xs font-medium text-biblio-muted block mb-1">
                Message
              </label>
              <textarea
                disabled={composerSending || composerSent} maxLength={5000}
                aria-label="Message du rappel" value={composerBody}
                onChange={(e) => setComposerBody(e.target.value)}
                rows={7}
                className="bg-white/5 border border-white/10 rounded-lg px-4 py-2.5 text-biblio-text placeholder-biblio-muted focus:outline-none focus:ring-2 focus:ring-biblio-accent w-full text-sm resize-none font-mono"
                placeholder="Votre message..."
              />
            </div>

            {!composerStudent?.email && composerStudent && (
              <p className="text-xs text-biblio-danger flex items-center gap-1">
                <AlertTriangle className="w-3.5 h-3.5" />
                Cet étudiant n’a pas d’email enregistré. Ajoutez-en un dans sa
                fiche.
              </p>
            )}

            {composerError && (
              <p role="alert" className="text-xs text-biblio-danger flex items-center gap-2 bg-biblio-danger/10 rounded-lg px-3 py-2">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                {composerError}
              </p>
            )}

            {/* Actions */}
            <div className="flex items-center justify-end gap-3 pt-1">
              <button
                disabled={composerSending} onClick={() => setShowComposer(false)}
                className="px-4 py-2 text-sm text-biblio-muted hover:text-biblio-text transition-colors"
              >
                Annuler
              </button>
              <button
                onClick={handleComposerSend}
                disabled={
                  composerSending ||
                  !composerStudent?.email ||
                  !composerSubject.trim() || !composerBody.trim() ||
                  composerSent
                }
                className="flex items-center gap-2 px-5 py-2 bg-biblio-accent hover:bg-biblio-accent-hover text-white text-sm font-medium rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {composerSent ? (
                  <>
                    <CheckCircle className="w-4 h-4" /> Envoyé !
                  </>
                ) : composerSending ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" /> Envoi...
                  </>
                ) : (
                  <>
                    <Send className="w-4 h-4" /> Envoyer
                  </>
                )}
              </button>
            </div>
          </div>
        </MotionOverlay>
      )}</AnimatePresence>
    </div>
  );
}

if (import.meta.env.DEV) {
  ReminderPage.propTypes = { canEdit: PropTypes.bool.isRequired, seeLoans: PropTypes.bool.isRequired };
  Toggle.propTypes = {
    checked: PropTypes.bool.isRequired,
    onChange: PropTypes.func.isRequired,
    label: PropTypes.string.isRequired,
    description: PropTypes.string,
  };
}
