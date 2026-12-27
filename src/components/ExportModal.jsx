import PropTypes from "prop-types";
import { useRef, useState } from "react";
import MotionOverlay from "./MotionOverlay";
import { X, FileText, FileCode, Table } from "lucide-react";

const formats = [
  {
    key: "csv",
    label: "CSV",
    desc: "Compatible Excel, Google Sheets",
    icon: FileText,
    color: "text-biblio-success",
  },
  {
    key: "excel",
    label: "Excel (.xls)",
    desc: "Classeur XML pour Microsoft Excel",
    icon: Table,
    color: "text-biblio-accent",
  },
  {
    key: "json",
    label: "JSON",
    desc: "Format pour développeurs / APIs",
    icon: FileCode,
    color: "text-biblio-warning",
  },
];

export default function ExportModal({
  onClose,
  onExport,
  title = "Exporter les données",
  description,
  disabled = false,
}) {
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const runExport = async (format) => {
    if (disabled || running.current) return;
    running.current = true;
    setBusy(true);
    setError("");
    try {
      await onExport(format);
      onClose();
    } catch (err) {
      running.current = false;
      setError(err?.message || "Échec de l’export. Vérifiez la connexion puis réessayez.");
      setBusy(false);
    }
  };
  return (
    <MotionOverlay
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onKeyDown={event => {
        if (event.key === "Escape" && !running.current) onClose();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm overflow-y-auto"
    >
      <div data-motion-panel className="bg-biblio-card rounded-2xl border border-white/10 p-6 w-80 max-w-full my-auto space-y-4 shadow-2xl">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold">{title}</h2>
          <button
            onClick={onClose}
            aria-label="Fermer"
            disabled={busy}
            className="text-biblio-muted hover:text-biblio-text transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {description && <p className="text-sm">{description}</p>}
        <p className="text-sm text-biblio-muted">
          Choisissez le format d&apos;export :
        </p>

        {error && <p role="alert" className="text-sm text-biblio-danger">{error}</p>}
        {busy && <p role="status" className="text-sm text-biblio-muted">Préparation du fichier…</p>}
        <div className="space-y-2">
          {formats.map(({ key, label, desc, icon: Icon, color }) => (
            <button
              key={key}
              disabled={busy || disabled}
              onClick={() => runExport(key)}
              className="w-full flex items-center gap-3 px-4 py-3 rounded-lg bg-white/5 hover:bg-white/10 transition-colors text-left group"
            >
              <Icon className={`w-5 h-5 shrink-0 ${color}`} />
              <div>
                <p className="text-sm font-medium group-hover:text-biblio-text transition-colors">
                  {label}
                </p>
                <p className="text-xs text-biblio-muted">{desc}</p>
              </div>
            </button>
          ))}
        </div>
      </div>
    </MotionOverlay>
  );
}

if (import.meta.env.DEV) {
  ExportModal.propTypes = {
    title: PropTypes.string,
    description: PropTypes.string,
    disabled: PropTypes.bool,
    onExport: PropTypes.func.isRequired,
    onClose: PropTypes.func.isRequired,
  };
}
