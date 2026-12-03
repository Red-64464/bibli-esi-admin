import PropTypes from "prop-types";
import { AnimatePresence } from "motion/react";
import MotionOverlay from "../components/MotionOverlay";
import { useState, useEffect, useCallback } from "react";
import { supabase } from "../lib/supabase";
import { useRealtimeTables } from "../lib/realtime";
import { getSettings, saveSettings } from "../lib/settings";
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

function localDateKey(date = new Date()) {
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map((part) => String(part).padStart(2, "0"))
    .join("-");
}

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
  const [storedSettings, setStoredSettings] = useState(null);
  const [draft, setDraft] = useState({});
  const settings = { ...storedSettings, ...draft };
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");

  // Rappels du jour (date_rappel = today)
  const [todayReminders, setTodayReminders] = useState([]);
  const [todayLoading, setTodayLoading] = useState(false);

  // Prêts bientôt dus / en retard pour la prévisualisation
  const [previewLoans, setPreviewLoans] = useState([]);
  const [previewLoading, setPreviewLoading] = useState(false);

  // Composer un rappel manuel
  const [showComposer, setShowComposer] = useState(false);
  const [composerSearch, setComposerSearch] = useState("");
  const [composerStudents, setComposerStudents] = useState([]);
  const [composerStudent, setComposerStudent] = useState(null); // {id, nom, prenom, email}
  const [composerSubject, setComposerSubject] = useState("");
  const [composerBody, setComposerBody] = useState("");
  const [composerMeta, setComposerMeta] = useState({ titre: "", dateRetour: "", isOverdue: false });
  const [composerSending, setComposerSending] = useState(false);
  const [composerSent, setComposerSent] = useState(false);
  const [composerError, setComposerError] = useState("");

  const loadTodayReminders = useCallback(async () => {
    try {
      setTodayLoading(true);
      const todayStr = localDateKey();
      const { data, error: err } = await supabase
        .from("bibli_prets")
        .select("*, livres:bibli_livres(titre), etudiants:bibli_etudiants(nom, prenom, email)")
        .eq("rendu", false)
        .eq("date_rappel", todayStr)
        .order("date_retour_prevue", { ascending: true });
      if (err) throw err;
      setTodayReminders(data || []);
    } catch (err) {
      setError("Impossible de charger les rappels du jour : " + err.message);
    } finally {
      setTodayLoading(false);
    }
  }, []);

  const loadPreview = useCallback(async (daysBefore) => {
    try {
      setPreviewLoading(true);
      const today = new Date();
      const futureDate = new Date(
        today.getTime() + daysBefore * 24 * 60 * 60 * 1000,
      );
      const futureDateStr = localDateKey(futureDate);
      const todayStr = localDateKey(today);

      // Prêts dans la fenêtre de rappel (bientôt dus)
      const { data: upcoming, error: upcomingError } = await supabase
        .from("bibli_prets")
        .select("*, livres:bibli_livres(titre), etudiants:bibli_etudiants(nom, prenom, email)")
        .eq("rendu", false)
        .gte("date_retour_prevue", todayStr)
        .lte("date_retour_prevue", futureDateStr)
        .order("date_retour_prevue", { ascending: true });
      if (upcomingError) throw upcomingError;

      // Prêts en retard
      const { data: overdue, error: overdueError } = await supabase
        .from("bibli_prets")
        .select("*, livres:bibli_livres(titre), etudiants:bibli_etudiants(nom, prenom, email)")
        .eq("rendu", false)
        .lt("date_retour_prevue", todayStr)
        .order("date_retour_prevue", { ascending: true });
      if (overdueError) throw overdueError;

      setPreviewLoans([
        ...(upcoming || []).map((p) => ({ ...p, _type: "upcoming" })),
        ...(overdue || []).map((p) => ({ ...p, _type: "overdue" })),
      ]);
    } catch (err) {
      setError("Impossible de charger les prêts à rappeler : " + err.message);
    } finally {
      setPreviewLoading(false);
    }
  }, []);

  const loadAll = useCallback(async () => {
    try {
      const s = await getSettings();
      setStoredSettings(s);
      await Promise.all([
        loadTodayReminders(),
        loadPreview(parseInt(s.reminder_days_before, 10) || 3),
      ]);
    } catch (err) {
      setError("Impossible de charger les paramètres : " + err.message);
    } finally {
      setLoading(false);
    }
  }, [loadTodayReminders, loadPreview]);

  useEffect(() => { loadAll(); }, [loadAll]);
  useRealtimeTables(["bibli_settings", "bibli_prets", "bibli_etudiants", "bibli_livres"], loadAll);

  const handleSave = async () => {
    try {
      setSaving(true);
      setError("");
      const reminderDays = Number(settings.reminder_days_before);
      if (!Number.isInteger(reminderDays) || reminderDays < 1 || reminderDays > 30) {
        throw new Error("Le délai doit être un nombre entier entre 1 et 30 jours.");
      }
      const changed = { ...draft };
      if ("reminder_days_before" in changed) changed.reminder_days_before = String(reminderDays);
      await saveSettings(changed);
      setStoredSettings(previous => ({ ...previous, ...changed }));
      setDraft(current => Object.fromEntries(Object.entries(current).filter(([key, value]) => value !== draft[key])));
      setSaved(true);
      setTimeout(() => setSaved(false), 3000);
      await loadPreview(reminderDays);
    } catch (err) {
      setError("Erreur lors de la sauvegarde : " + err.message);
    } finally {
      setSaving(false);
    }
  };

  const sendManualReminder = async (loan) => {
    openComposer(loan);
  };

  // Search students for composer
  useEffect(() => {
    if (!composerSearch.trim()) {
      setComposerStudents([]);
      return;
    }
    const q = composerSearch.toLowerCase();
    supabase
      .from("bibli_etudiants")
      .select("id, nom, prenom, email")
      .or(`nom.ilike.%${q}%,prenom.ilike.%${q}%,email.ilike.%${q}%`)
      .limit(8)
      .then(({ data }) => setComposerStudents(data || []));
  }, [composerSearch]);

  const openComposer = (prefillLoan = null) => {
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
      setComposerMeta({ titre, dateRetour, isOverdue });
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
    if (!composerStudent?.email || !composerSubject.trim()) return;
    setComposerSending(true);
    setComposerError("");
    try {
      await sendEmail({
        to: composerStudent.email,
        toName: `${composerStudent.prenom} ${composerStudent.nom}`,
        subject: composerSubject,
        text: composerBody,
        titre: composerMeta.titre,
        dateRetour: composerMeta.dateRetour,
        templateType: "reminder",
      });
      setComposerSent(true);
      setTimeout(() => {
        setShowComposer(false);
        setComposerSent(false);
        setComposerError("");
      }, 1500);
    } catch (err) {
      setComposerError(err.message || "Erreur inconnue.");
    } finally {
      setComposerSending(false);
    }
  };

  const set = (key, value) =>
    setDraft((prev) => ({ ...prev, [key]: value }));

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
            Configurez les rappels automatiques pour les prêts.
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

      {error && (
        <div className="bg-biblio-danger/10 text-biblio-danger p-4 rounded-lg text-sm flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          {error}
        </div>
      )}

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
            onClick={loadTodayReminders}
            className="text-biblio-muted hover:text-biblio-text transition-colors"
          >
            <RefreshCw className="w-4 h-4" />
          </button>
        </div>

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
                className="flex items-center justify-between gap-3 p-3 rounded-lg bg-biblio-accent/10"
              >
                <div className="min-w-0">
                  <p className="text-sm font-medium text-biblio-text truncate">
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
                  onClick={() => sendManualReminder(loan)}
                  title="Envoyer un rappel manuel"
                  className="shrink-0 flex items-center gap-1.5 px-3 py-1.5 bg-biblio-accent/20 hover:bg-biblio-accent/40 text-biblio-accent text-xs font-medium rounded-lg transition-colors"
                >
                  <Send className="w-3.5 h-3.5" />
                  Rappel
                </button>
              </div>
            ))}
          </div>
        )}
      </div>



      {/* Bloc : Rappels */}
      <div className="bg-biblio-card rounded-xl border border-white/10 p-5">
        <h2 className="text-base font-semibold flex items-center gap-2 mb-4">
          <Clock className="w-4 h-4 text-biblio-accent" />
          Paramètres de rappel
        </h2>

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
              type="number"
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
      </div>

      {/* Bouton de sauvegarde */}
      <div className="flex items-center gap-3">
        <button
          onClick={handleSave}
          disabled={saving}
          className="flex items-center gap-2 px-6 py-2.5 bg-biblio-accent hover:bg-biblio-accent-hover text-white rounded-lg font-medium transition-colors disabled:opacity-60"
        >
          {saving ? (
            <Loader2 className="w-4 h-4 animate-spin" />
          ) : (
            <Save className="w-4 h-4" />
          )}
          Enregistrer
        </button>
        {saved && (
          <span className="flex items-center gap-1.5 text-sm text-biblio-success">
            <CheckCircle className="w-4 h-4" />
            Paramètres enregistrés
          </span>
        )}
      </div>

      {/* Aperçu des prêts concernés */}
      <div className="bg-biblio-card rounded-xl border border-white/10 p-5">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-base font-semibold flex items-center gap-2">
            <CalendarCheck className="w-4 h-4 text-biblio-accent" />
            Prêts concernés ({previewLoans.length})
          </h2>
          <button
            onClick={() =>
              loadPreview(parseInt(settings.reminder_days_before, 10) || 3)
            }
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
                className={`flex items-center justify-between p-3 rounded-lg ${
                  p._type === "overdue"
                    ? "bg-biblio-danger/10"
                    : "bg-biblio-warning/10"
                }`}
              >
                <div className="min-w-0">
                  <p className="text-sm font-medium text-biblio-text truncate">
                    {(p.livres ?? p.bibli_livres)?.titre || "—"}
                  </p>
                  <p className="text-xs text-biblio-muted">
                    {(p.etudiants ?? p.bibli_etudiants)
                      ? `${(p.etudiants ?? p.bibli_etudiants).prenom} ${(p.etudiants ?? p.bibli_etudiants).nom}`
                      : "—"}
                    {(p.etudiants ?? p.bibli_etudiants)?.email ? ` · ${(p.etudiants ?? p.bibli_etudiants).email}` : ""}
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0 ml-3">
                  <button
                    type="button"
                    onClick={() => sendManualReminder(p)}
                    title="Envoyer un rappel manuel"
                    className={`flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-lg transition-colors ${
                      p._type === "overdue"
                        ? "bg-biblio-danger/20 hover:bg-biblio-danger/40 text-biblio-danger"
                        : "bg-biblio-warning/20 hover:bg-biblio-warning/40 text-biblio-warning"
                    }`}
                  >
                    <Send className="w-3 h-3" />
                    Rappel
                  </button>
                  <span
                    className={`text-xs px-2 py-1 rounded-full font-medium ${
                      p._type === "overdue"
                        ? "bg-biblio-danger/20 text-biblio-danger"
                        : "bg-biblio-warning/20 text-biblio-warning"
                    }`}
                  >
                    {p._type === "overdue"
                      ? "En retard"
                      : `Dû le ${new Date(p.date_retour_prevue).toLocaleDateString("fr-FR")}`}
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>



      {/* Composer modal */}
      <AnimatePresence>{showComposer && (
        <MotionOverlay className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm px-4">
          <div data-motion-panel className="bg-biblio-card rounded-2xl border border-white/10 w-full max-w-lg p-6 space-y-4 shadow-2xl">
            {/* Header */}
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold flex items-center gap-2">
                <Mail className="w-4 h-4 text-biblio-accent" />
                Composer un rappel
              </h2>
              <button
                onClick={() => setShowComposer(false)}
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
                  <div className="flex items-center gap-2">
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
                  <button
                    onClick={() => {
                      setComposerStudent(null);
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
                    value={composerSearch}
                    onChange={(e) => setComposerSearch(e.target.value)}
                    placeholder="Rechercher un étudiant..."
                    className="bg-white/5 border border-white/10 rounded-lg pl-9 pr-4 py-2.5 text-biblio-text placeholder-biblio-muted focus:outline-none focus:ring-2 focus:ring-biblio-accent w-full text-sm"
                    autoFocus
                  />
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
                value={composerSubject}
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
                value={composerBody}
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
              <p className="text-xs text-biblio-danger flex items-center gap-2 bg-biblio-danger/10 rounded-lg px-3 py-2">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                {composerError}
              </p>
            )}

            {/* Actions */}
            <div className="flex items-center justify-end gap-3 pt-1">
              <button
                onClick={() => setShowComposer(false)}
                className="px-4 py-2 text-sm text-biblio-muted hover:text-biblio-text transition-colors"
              >
                Annuler
              </button>
              <button
                onClick={handleComposerSend}
                disabled={
                  composerSending ||
                  !composerStudent?.email ||
                  !composerSubject.trim() ||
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
  Toggle.propTypes = {
    checked: PropTypes.bool.isRequired,
    onChange: PropTypes.func.isRequired,
    label: PropTypes.string.isRequired,
    description: PropTypes.string,
  };
}
