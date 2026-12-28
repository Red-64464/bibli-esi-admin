import PropTypes from "prop-types";
import { AnimatePresence } from "motion/react";
import { Children, cloneElement, isValidElement, useId, useState, useEffect, useRef, useCallback } from "react";
import {
  getStoredSettings,
  saveSettings,
  SETTING_DEFAULTS,
  DEFAULT_HOURS,
} from "../lib/settings";
import { confirmedChanges } from "../lib/settingsDraft";
import { logActivity } from "../lib/activityLog";
import { pinnedClient, sameDraftSession } from "../lib/draftSession";
import { useRealtimeTables } from "../lib/realtime";
import { useAuth } from "../contexts/useAuth";
import { sendNotificationTest } from "../lib/email";
import ConfirmModal from "../components/ConfirmModal";
import {
  Settings,
  Save,
  Loader2,
  CheckCircle,
  AlertTriangle,
  Library,
  Mail,
  Clock,
  Bell,
  Palette,
  RotateCcw,
  CalendarDays,
  Send,
  Info,
} from "lucide-react";

const INPUT_CLASS =
  "bg-white/5 border border-white/10 rounded-lg px-4 py-2.5 text-biblio-text placeholder-biblio-muted focus:outline-none focus:ring-2 focus:ring-biblio-accent w-full text-sm";

function Section({ icon: Icon, title, children }) {
  return (
    <div className="bg-biblio-card rounded-xl border border-white/10 p-5 space-y-4">
      <h2 className="text-base font-semibold flex items-center gap-2 border-b border-white/5 pb-3">
        <Icon className="w-4 h-4 text-biblio-accent" />
        {title}
      </h2>
      {children}
    </div>
  );
}

function Field({ label, hint, children }) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="text-xs font-medium text-biblio-muted block mb-1">
        {label}
      </label>
      {Children.map(children, child => isValidElement(child) && child.type === "input"
        ? cloneElement(child, { id }) : child)}
      {hint && <p className="text-xs text-biblio-muted mt-1">{hint}</p>}
    </div>
  );
}

function Toggle({ checked, onChange, label, description }) {
  return (
    <div className="flex items-start justify-between gap-4 py-3 border-b border-white/5 last:border-0">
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

const SETTINGS_LABELS = {
  library_name: "Nom de la bibliothèque",
  library_email: "Email",
  library_logo_url: "Logo URL",
  default_loan_days: "Durée de prêt (jours)",
  max_books_per_student: "Livres max/étudiant",
  send_reminder_emails: "Emails automatiques",
  reminder_days_before: "Rappel avant retour (jours)",
  remind_on_due_date: "Rappel jour du retour",
  notify_overdue: "Notification retard",
  accent_color: "Couleur d'accentuation",
  library_hours: "Horaires d'ouverture",
  library_closed_message: "Message de fermeture",
  library_is_closed: "Fermeture exceptionnelle",
};

const JOURS = [
  { key: "lundi", label: "Lundi" },
  { key: "mardi", label: "Mardi" },
  { key: "mercredi", label: "Mercredi" },
  { key: "jeudi", label: "Jeudi" },
  { key: "vendredi", label: "Vendredi" },
  { key: "samedi", label: "Samedi" },
  { key: "dimanche", label: "Dimanche" },
];

function validLogo(value, preview = false) {
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || (preview && url.origin === window.location.origin)) && !url.username && !url.password && value.length <= 2048;
  } catch { return false; }
}

function parseHours(value) {
  try {
    const data = JSON.parse(value);
    if (data && typeof data === "object" && !Array.isArray(data)) {
      return Object.fromEntries(JOURS.map(({key}) => {
        const day = data[key];
        return [key, typeof day?.ouvert === "boolean" &&
          typeof day.debut === "string" && typeof day.fin === "string" ? day : DEFAULT_HOURS[key]];
      }));
    }
  } catch { /* Ancien paramètre illisible. */ }
  return { ...DEFAULT_HOURS };
}

export default function Parametres() {
  const { session } = useAuth();
  return session?.role === "super_admin"
    ? <SettingsEditor key={session.generation} />
    : <p role="status">Tu n’as pas accès aux paramètres.</p>;
}

function SettingsEditor() {
  const { session } = useAuth();
  const originalFormRef = useRef(null);
  const writing = useRef(false);
  const savedTimer = useRef(null);
  const [confirmedClosed, setConfirmedClosed] = useState(false);
  const [needsReload, setNeedsReload] = useState(false);
  const [form, setForm] = useState(null);
  const [hours, setHours] = useState(null); // parsed library_hours
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(null);
  const [error, setError] = useState("");
  const [showConfirmReset, setShowConfirmReset] = useState(false);
  const confirmedTest = useRef(null);
  const testing = useRef(false);
  const [testEmail, setTestEmail] = useState("");
  const [testingNotifications, setTestingNotifications] = useState(false);
  const [testSent, setTestSent] = useState(false);
  const [testError, setTestError] = useState("");
  const [dirty, setDirty] = useState(false);
  const editing = useRef(false);
  editing.current = dirty || saving;
  const [customHours, setCustomHours] = useState({ debut: "08:00", fin: "10:00" });
  const revision = useRef(0);
  const showStored = useCallback((stored) => {
    const next = { ...SETTING_DEFAULTS, ...stored };
    originalFormRef.current = stored;
    setSaved(previous => confirmedChanges(previous, stored));
    setForm(next);
    setConfirmedClosed(next.library_is_closed === "true");
    setHours(parseHours(next.library_hours));
    setDirty(false);
    setNeedsReload(false);
    setError("");
  }, []);

  const readSettings = useCallback(async () => {
    if (editing.current || writing.current) return;
    const request = ++revision.current;
    try {
      const stored = await getStoredSettings();
      if (request === revision.current && !editing.current && !writing.current) showStored(stored);
    } catch {
      if (request === revision.current) {
        setSaved(null);
        setError("Impossible de charger les paramètres.");
      }
    } finally {
      if (request === revision.current) setLoading(false);
    }
  }, [showStored]);
  useEffect(() => {
    readSettings();
    const invalidate = () => {
      revision.current++;
      clearTimeout(savedTimer.current);
    };
    return invalidate;
  }, [readSettings]);
  useRealtimeTables(["bibli_settings"], readSettings);

  const set = (key, value) => {
    setSaved(null);
    setDirty(true);
    setForm((prev) => ({ ...prev, [key]: value }));
  };

  const setHour = (jour, field, value) => {
    setSaved(null);
    setDirty(true);
    setHours((prev) => ({
      ...prev,
      [jour]: { ...prev[jour], [field]: value },
    }));
  };

  const applyHoursPreset = (preset) => {
    setSaved(null);
    setDirty(true);
    setHours((prev) => {
      const next = { ...prev };
      JOURS.forEach(({ key }) => {
        next[key] = preset === "closed"
          ? { ouvert: false, debut: "", fin: "" }
          : { ouvert: !["samedi", "dimanche"].includes(key), debut: "08:00", fin: "17:00" };
      });
      return next;
    });
  };

  const applyCustomHours = () => {
    if (!customHours.debut || !customHours.fin || customHours.debut >= customHours.fin) {
      setError("Le raccourci personnel doit avoir une heure de début avant l'heure de fin.");
      return;
    }
    setError("");
    setSaved(null);
    setDirty(true);
    setHours((prev) => {
      const next = { ...prev };
      JOURS.forEach(({ key }) => {
        next[key] = { ouvert: true, debut: customHours.debut, fin: customHours.fin };
      });
      return next;
    });
  };

  const validateSettings = () => {
    if (!form.library_name?.trim()) return "Le nom de la bibliothèque est obligatoire.";
    if (form.library_logo_url && !validLogo(form.library_logo_url)) return "Utilisez une adresse HTTPS valide pour le logo.";
    const email = form.library_email?.trim();
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return "L'adresse e-mail de la bibliothèque n'est pas valide.";
    }
    const loanDays = Number(form.default_loan_days);
    const maxBooks = Number(form.max_books_per_student);
    const reminderDays = Number(form.reminder_days_before);
    if (!Number.isInteger(loanDays) || loanDays < 1 || loanDays > 365) {
      return "La durée de prêt doit être comprise entre 1 et 365 jours.";
    }
    if (!String(form.max_books_per_student ?? "").trim() || !Number.isInteger(maxBooks) || maxBooks < 0 || maxBooks > 50) {
      return "La limite de livres doit être comprise entre 0 et 50.";
    }
    if (!Number.isInteger(reminderDays) || reminderDays < 1 || reminderDays > 30) {
      return "Le rappel doit être compris entre 1 et 30 jours.";
    }
    for (const { key, label } of JOURS) {
      const jour = hours?.[key];
      if (jour?.ouvert && (!jour.debut || !jour.fin || jour.debut >= jour.fin)) {
        return `Les horaires du ${label.toLowerCase()} sont invalides : l'ouverture doit être avant la fermeture.`;
      }
    }
    return "";
  };

  const persist = async (reset = false) => {
    if (writing.current || needsReload || !originalFormRef.current) return;
    const identity = { ownerId: session.id, generation: session.generation };
    const previous = originalFormRef.current;
    const original = { ...SETTING_DEFAULTS, ...previous };
    const changes = {};
    if (reset) Object.assign(changes, SETTING_DEFAULTS);
    else {
      const validationError = validateSettings();
      if (validationError) return setError(validationError);
      for (const key of Object.keys(SETTING_DEFAULTS)) {
        if (key === "library_hours") {
          if (JSON.stringify(hours) !== JSON.stringify(parseHours(original[key]))) changes[key] = JSON.stringify(hours);
        } else if (form[key] !== original[key]) {
          changes[key] = ["default_loan_days", "max_books_per_student", "reminder_days_before"].includes(key)
            ? String(Number(form[key])) : form[key];
        }
      }
    }
    const keys = Object.keys(changes);
    const request = ++revision.current;
    const current = () => revision.current === request && sameDraftSession(identity);
    writing.current = true;
    setSaving(true);
    setSaved(null);
    setError("");
    try {
      const client = await saveSettings(changes, previous, identity);
      if (!current()) return;
      const latest = await getStoredSettings(client).catch(() => null);
      if (!current()) return;
      showStored(latest ?? { ...previous, ...changes });
      if (keys.length) {
        const labels = keys.map(key => SETTINGS_LABELS[key]).join(" | ");
        await logActivity({
          action_type: "settings_modifie",
          description: reset ? "Paramètres réinitialisés aux valeurs par défaut" : "Paramètres modifiés — " + labels,
          user_info: session.username || "",
        }, client);
        if (!current()) return;
      }
      if (!latest) {
        setError("Enregistrement effectué. Rechargez les paramètres pour vérifier la dernière version.");
        setNeedsReload(true);
      } else if (!confirmedChanges(changes, latest)) {
        setError("Paramètres modifiés ailleurs après l’enregistrement. La dernière version est affichée.");
      } else {
        setSaved(changes);
        clearTimeout(savedTimer.current);
        savedTimer.current = setTimeout(() => setSaved(null), 3000);
      }
    } catch (problem) {
      if (!current()) return;
      // Une coupure peut survenir après la transaction. Aucune relance automatique.
      const latest = await pinnedClient(identity).then(getStoredSettings).catch(() => null);
      if (!current()) return;
      if (latest) setConfirmedClosed(latest.library_is_closed === "true");
      if (keys.length && confirmedChanges(changes, latest)) {
        showStored(latest);
        setError("Les valeurs souhaitées sont déjà enregistrées. Aucun nouvel envoi nécessaire.");
      } else if (problem?.code === "PT409" || !latest || keys.some(key => latest[key] !== previous[key])) {
        setNeedsReload(true);
        setError(latest ? "Les paramètres ont changé ailleurs. Aucune modification concurrente n’a été écrasée."
          : "Enregistrement non confirmé. La dernière version est indisponible.");
      } else {
        setError(reset ? "Erreur lors de la réinitialisation. Vérifiez vos droits."
          : "Erreur lors de la sauvegarde. Vérifiez les valeurs et vos droits avant de réessayer.");
      }
    } finally {
      writing.current = false;
      setSaving(false);
      setShowConfirmReset(false);
    }
  };

  const handleSave = (event) => {
    event.preventDefault();
    void persist();
  };
  const handleReset = () => persist(true);

  const handleTestNotifications = async () => {
    if (testing.current || testingNotifications) return;
    testing.current = true;
    try {
      setTestingNotifications(true);
      setTestSent(false);
      setTestError("");
      setSaved(null);
      await sendNotificationTest(testEmail, confirmedTest);
      await logActivity({
        action_type: "notifications_test",
        description: "Deux e-mails de test envoyés",
        user_info: session?.username || "",
      });
      setTestSent(true);
    } catch (err) {
      setTestError(err.message);
    } finally {
      testing.current = false;
      setTestingNotifications(false);
    }
  };

  if (loading) {
    return (
      <div className="flex justify-center py-20">
        <Loader2 className="w-8 h-8 animate-spin text-biblio-accent" />
      </div>
    );
  }

  if (!form) {
    return <div role="alert" className="space-y-4">
      <p>{error || "Paramètres indisponibles."}</p>
      <button type="button" onClick={() => window.location.reload()} className="text-biblio-accent">Réessayer</button>
    </div>;
  }

  return (
    <form onSubmit={handleSave} className="max-w-2xl mx-auto">
      <fieldset disabled={saving} aria-busy={saving} className="min-w-0 space-y-6">
      {/* En-tête */}
      <div>
        <h1 className="text-2xl sm:text-3xl font-bold flex items-center gap-3">
          <Settings className="w-7 h-7 text-biblio-accent" />
          Paramètres
        </h1>
        <p className="text-biblio-muted mt-1 text-sm">
          Configuration générale de la bibliothèque.
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
          <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 ${
            confirmedClosed
              ? "bg-biblio-danger/10 text-biblio-danger"
              : "bg-biblio-success/10 text-biblio-success"
          }`}>
            <span className="h-1.5 w-1.5 rounded-full bg-current" />
            {confirmedClosed ? "Fermeture exceptionnelle active" : "Ouverture selon les horaires"}
          </span>
          {dirty && (
            <span className="inline-flex items-center gap-1.5 text-biblio-warning">
              <Info className="w-3.5 h-3.5" /> Modifications non enregistrées
            </span>
          )}
        </div>
      </div>

      {/* Section : Identité */}
      <Section icon={Library} title="Identité">
        <Field label="Nom de la bibliothèque">
          <input
            type="text"
            value={form.library_name}
            onChange={(e) => set("library_name", e.target.value)}
            placeholder="Bibl'ESI"
            className={INPUT_CLASS}
          />
        </Field>

        <Field
          label="URL du logo"
          hint="Lien direct vers votre logo (PNG, JPG). Laissez vide pour utiliser le logo par défaut."
        >
          <input
            type="url"
            value={form.library_logo_url}
            onChange={(e) => set("library_logo_url", e.target.value)}
            placeholder="https://example.com/logo.png"
            className={INPUT_CLASS}
          />
          {validLogo(form.library_logo_url, true) && (
            <img
              key={form.library_logo_url}
              referrerPolicy="no-referrer"
              src={form.library_logo_url}
              alt="Aperçu logo"
              className="mt-2 h-12 object-contain rounded border border-white/10"
              onError={(e) => (e.currentTarget.style.display = "none")}
            />
          )}
        </Field>
      </Section>

      {/* Section : Contact */}
      <Section icon={Mail} title="Contact">
        <Field label="Email de la bibliothèque">
          <input
            type="email"
            value={form.library_email}
            onChange={(e) => set("library_email", e.target.value)}
            placeholder="bibliotheque@esi.dz"
            className={INPUT_CLASS}
          />
        </Field>
      </Section>

      {/* Section : Règles de prêt */}
      <Section icon={Clock} title="Règles de prêt">
        <Field
          label="Durée de prêt par défaut (jours)"
          hint="Utilisée lors de la création d'un nouveau prêt."
        >
          <input
            type="number"
            min="1"
            max="365"
            value={form.default_loan_days}
            onChange={(e) => set("default_loan_days", e.target.value)}
            className={INPUT_CLASS + " max-w-[140px]"}
          />
        </Field>

        <Field
          label="Nombre maximum de livres par étudiant"
          hint="0 = pas de limite."
        >
          <input
            type="number"
            min="0"
            max="50"
            value={form.max_books_per_student}
            onChange={(e) => set("max_books_per_student", e.target.value)}
            className={INPUT_CLASS + " max-w-[140px]"}
          />
        </Field>
      </Section>

      {/* Section : Notifications */}
      <Section icon={Bell} title="Notifications">
        <Toggle
          checked={form.send_reminder_emails === "true"}
          onChange={(v) => set("send_reminder_emails", String(v))}
          label="Activer les emails automatiques"
          description="Envoyer des emails de rappel aux étudiants."
        />

        <Toggle
          checked={form.remind_on_due_date === "true"}
          onChange={(v) => set("remind_on_due_date", String(v))}
          label="Rappel le jour du retour"
          description="Envoyer un rappel le jour exact de la date de retour prévue."
        />

        <Toggle
          checked={form.notify_overdue === "true"}
          onChange={(v) => set("notify_overdue", String(v))}
          label="Notification de retard"
          description="Notifier quand un livre n'est pas retourné à la date prévue."
        />

        <Field
          label="Rappel avant retour (nombre de jours)"
          hint="Nombre de jours avant la date de retour pour envoyer un rappel."
        >
          <input
            type="number"
            min="1"
            max="30"
            value={form.reminder_days_before}
            onChange={(e) => set("reminder_days_before", e.target.value)}
            className={INPUT_CLASS + " max-w-[140px]"}
          />
        </Field>

        <div className="rounded-lg border border-white/10 bg-white/5 p-4 space-y-3">
          <div>
            <p className="text-sm font-medium text-biblio-text">
              Tester les notifications par e-mail
            </p>
            <p className="text-xs text-biblio-muted mt-0.5">
              Envoie une confirmation de prêt et un rappel de retard à l&apos;adresse choisie. Vous pouvez saisir un matricule ou une adresse e-mail.
            </p>
          </div>
          <Field label="Adresse e-mail ou matricule de test">
            <input
              type="text"
              inputMode="email"
              disabled={testingNotifications}
              value={testEmail}
              onChange={(e) => {
                setTestEmail(e.target.value);
                setTestSent(false);
                setTestError("");
              }}
              placeholder="ex : 64957 ou 64957@etu.he2b.be"
              className={INPUT_CLASS}
              autoComplete="email"
            />
          </Field>
          {testSent && (
            <div role="status" className="bg-biblio-success/10 text-biblio-success p-3 rounded-lg text-xs flex items-center gap-2">
              <CheckCircle className="w-4 h-4 shrink-0" />
              Les deux e-mails de test ont été envoyés.
            </div>
          )}
          {testError && (
            <div role="alert" className="bg-biblio-danger/10 text-biblio-danger p-3 rounded-lg text-xs flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{testError}</span>
            </div>
          )}
          <button
            type="button"
            onClick={handleTestNotifications}
            disabled={testingNotifications || !testEmail.trim()}
            className="flex items-center gap-2 px-4 py-2 bg-biblio-accent hover:bg-biblio-accent-hover text-white rounded-lg text-sm font-medium transition-colors disabled:opacity-60"
          >
            {testingNotifications ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Send className="w-4 h-4" />
            )}
            Envoyer le test
          </button>
        </div>
      </Section>

      {/* Section : Apparence */}
      <Section icon={Palette} title="Apparence">
        <Field label="Identité Bibl’ESI">
          <div className="flex items-center gap-3 mt-2" aria-hidden="true">
            {['#fbf9f5', '#7b2d3b', '#191718', '#e6a7b2'].map(color => <span key={color} className="w-9 h-9 rounded-full border border-white/10" style={{ background: color }} />)}
          </div>
          <p className="text-sm text-biblio-muted mt-3">
            La palette et le logo s’adaptent au thème clair ou sombre, comme sur le catalogue public. Utilisez le bouton soleil ou lune en haut de la page pour changer de thème.
          </p>
        </Field>
      </Section>

      {/* Section : Horaires */}
      <Section icon={CalendarDays} title="Horaires d'ouverture">
        {/* Fermeture exceptionnelle */}
        <Toggle
          checked={form.library_is_closed === "true"}
          onChange={(v) => set("library_is_closed", String(v))}
          label="Fermeture exceptionnelle"
          description="Marque la bibliothèque comme fermée indépendamment des horaires habituels."
        />
        {form.library_is_closed === "true" && (
          <Field
            label="Message de fermeture"
            hint="Affiché aux étudiants à la place des horaires."
          >
            <input
              type="text"
              value={form.library_closed_message || ""}
              onChange={(e) => set("library_closed_message", e.target.value)}
              placeholder="Ex : Fermée du 10 au 15 mars pour les vacances"
              className={INPUT_CLASS}
            />
          </Field>
        )}

        {/* Grille 7 jours */}
        <div className="flex flex-wrap gap-2 rounded-lg border border-white/10 bg-white/5 p-3">
          <span className="w-full text-xs text-biblio-muted">Raccourcis utiles</span>
          <button type="button" onClick={() => applyHoursPreset("week")}
            className="rounded-lg bg-white/10 px-3 py-2 text-xs text-biblio-text hover:bg-white/20 transition-colors">
            Semaine 08:00–17:00
          </button>
          <button type="button" onClick={() => applyHoursPreset("closed")}
            className="rounded-lg bg-white/10 px-3 py-2 text-xs text-biblio-text hover:bg-white/20 transition-colors">
            Fermer tous les jours
          </button>
          <div className="flex w-full flex-wrap items-center gap-2 pt-1">
            <span className="text-xs text-biblio-muted">Raccourci personnel (tous les jours)</span>
            <input
              aria-label="Début du raccourci personnel"
              type="time"
              value={customHours.debut}
              onChange={(e) => setCustomHours((prev) => ({ ...prev, debut: e.target.value }))}
              className="rounded-lg border border-white/10 bg-white/5 px-2 py-1.5 text-xs text-biblio-text"
            />
            <span className="text-xs text-biblio-muted">→</span>
            <input
              aria-label="Fin du raccourci personnel"
              type="time"
              value={customHours.fin}
              onChange={(e) => setCustomHours((prev) => ({ ...prev, fin: e.target.value }))}
              className="rounded-lg border border-white/10 bg-white/5 px-2 py-1.5 text-xs text-biblio-text"
            />
            <button type="button" onClick={applyCustomHours}
              className="rounded-lg bg-biblio-accent/20 px-3 py-2 text-xs font-medium text-biblio-accent hover:bg-biblio-accent/30 transition-colors">
              Appliquer partout
            </button>
          </div>
        </div>
        <div className="space-y-2 mt-2">
          <div className="hidden sm:grid grid-cols-[110px_60px_1fr_16px_1fr] gap-2 items-center mb-1">
            <span className="text-xs text-biblio-muted">Jour</span>
            <span className="text-xs text-biblio-muted text-center">
              Ouvert
            </span>
            <span className="text-xs text-biblio-muted">Ouverture</span>
            <span />
            <span className="text-xs text-biblio-muted">Fermeture</span>
          </div>
          {hours &&
            JOURS.map(({ key, label }) => {
              const jour = hours[key] || { ouvert: false, debut: "", fin: "" };
              return (
                <div
                  key={key}
                  className={`grid grid-cols-[minmax(0,1fr)_12px_minmax(0,1fr)] sm:grid-cols-[110px_60px_1fr_16px_1fr] gap-2 items-center rounded-lg px-2 py-1.5 transition-colors ${
                    jour.ouvert ? "bg-white/5" : "opacity-50"
                  }`}
                >
                  <span className="col-span-2 sm:col-span-1 text-sm text-biblio-text font-medium">
                    {label}
                  </span>

                  {/* Toggle ouvert */}
                  <div className="flex justify-end sm:justify-center">
                    <button
                      type="button"
                      role="switch" aria-checked={jour.ouvert} aria-label={"Ouvert le " + label}
                      onClick={() => setHour(key, "ouvert", !jour.ouvert)}
                      className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors focus:outline-none ${
                        jour.ouvert ? "bg-biblio-accent" : "bg-white/20"
                      }`}
                    >
                      <span
                        className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                          jour.ouvert ? "translate-x-4" : "translate-x-0"
                        }`}
                      />
                    </button>
                  </div>

                  {/* Heure début */}
                  <input
                    type="time"
                    aria-label={"Ouverture le " + label}
                    value={jour.debut}
                    disabled={!jour.ouvert}
                    onChange={(e) => setHour(key, "debut", e.target.value)}
                    className="min-w-0 bg-white/5 border border-white/10 rounded-lg px-1 sm:px-3 py-1.5 text-biblio-text text-sm focus:outline-none focus:ring-2 focus:ring-biblio-accent w-full disabled:opacity-40 disabled:cursor-not-allowed"
                  />

                  <span className="text-biblio-muted text-center text-xs">
                    →
                  </span>

                  {/* Heure fin */}
                  <input
                    type="time"
                    aria-label={"Fermeture le " + label}
                    value={jour.fin}
                    disabled={!jour.ouvert}
                    onChange={(e) => setHour(key, "fin", e.target.value)}
                    className="min-w-0 bg-white/5 border border-white/10 rounded-lg px-1 sm:px-3 py-1.5 text-biblio-text text-sm focus:outline-none focus:ring-2 focus:ring-biblio-accent w-full disabled:opacity-40 disabled:cursor-not-allowed"
                  />
                </div>
              );
            })}
        </div>
      </Section>

      {error && (
        <div role="alert" className="bg-biblio-danger/10 text-biblio-danger p-4 rounded-lg text-sm">
          <p className="flex items-center gap-2"><AlertTriangle className="w-4 h-4 shrink-0" />{error}</p>
          {needsReload && (
            <button type="button" className="mt-2 min-h-11 underline" onClick={() => window.location.reload()}>
              Recharger les paramètres et abandonner le brouillon
            </button>
          )}
        </div>
      )}

      {/* Actions */}
      <div className="flex items-center gap-3 flex-wrap">
        <button
          type="submit"
          disabled={saving || needsReload}
          className="flex items-center gap-2 px-6 py-2.5 bg-biblio-accent hover:bg-biblio-accent-hover text-white rounded-lg font-medium transition-colors disabled:opacity-60"
        >
          {saving ? (
            <Loader2 className="w-4 h-4 animate-spin" />
          ) : (
            <Save className="w-4 h-4" />
          )}
          Enregistrer
        </button>
        <button
          type="button"
          onClick={() => setShowConfirmReset(true)}
          disabled={saving || needsReload}
          className="flex items-center gap-2 px-4 py-2.5 bg-white/5 hover:bg-white/10 text-biblio-muted hover:text-biblio-text rounded-lg font-medium transition-colors text-sm disabled:opacity-60"
        >
          <RotateCcw className="w-4 h-4" />
          Réinitialiser par défaut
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

      </fieldset>
      <AnimatePresence>
        {showConfirmReset && (
          <ConfirmModal
            title="Réinitialiser les paramètres"
            message="Tous les paramètres seront remis à leurs valeurs par défaut. Cette action est irréversible."
            danger
            onConfirm={handleReset}
            onCancel={() => setShowConfirmReset(false)}
          />
        )}
      </AnimatePresence>
    </form>
  );
}

if (import.meta.env.DEV) {
  Section.propTypes = {
    icon: PropTypes.elementType.isRequired,
    title: PropTypes.string.isRequired,
    children: PropTypes.node.isRequired,
  };
  Field.propTypes = {
    label: PropTypes.string.isRequired,
    hint: PropTypes.string,
    children: PropTypes.node.isRequired,
  };
  Toggle.propTypes = {
    checked: PropTypes.bool.isRequired,
    onChange: PropTypes.func.isRequired,
    label: PropTypes.string.isRequired,
    description: PropTypes.string,
  };
}
