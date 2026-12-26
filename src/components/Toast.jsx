import PropTypes from "prop-types";
import { useEffect } from "react";
import { CheckCircle, XCircle, AlertTriangle, X } from "lucide-react";
import { AnimatePresence } from "motion/react";
import * as m from "motion/react-m";
import { noticeMotion } from "../lib/motion";

const ICONS = {
  success: <CheckCircle className="w-5 h-5 text-biblio-success shrink-0" />,
  error: <XCircle className="w-5 h-5 text-biblio-danger shrink-0" />,
  warning: <AlertTriangle className="w-5 h-5 text-biblio-warning shrink-0" />,
};

const BG = {
  success: "bg-biblio-success/10 border-biblio-success/30",
  error: "bg-biblio-danger/10 border-biblio-danger/30",
  warning: "bg-biblio-warning/10 border-biblio-warning/30",
};

/**
 * Composant Toast individuel.
 * Props: id, type ("success"|"error"|"warning"), message, onClose
 */
export function Toast({ id, type = "success", message, onClose }) {
  useEffect(() => {
    const timer = setTimeout(() => onClose(id), 4000);
    return () => clearTimeout(timer);
  }, [id, onClose]);

  return (
    <m.div
      {...noticeMotion}
      role={type === "error" ? "alert" : "status"}
      className={`pointer-events-auto flex items-start gap-3 px-4 py-3 rounded-xl border shadow-lg max-w-sm w-full ${BG[type]}`}
    >
      {ICONS[type]}
      <p className="text-sm text-biblio-text flex-1 leading-snug">{message}</p>
      <button
        type="button"
        aria-label="Fermer le message"
        onClick={() => onClose(id)}
        className="text-biblio-muted hover:text-biblio-text transition-colors shrink-0"
      >
        <X className="w-4 h-4" />
      </button>
    </m.div>
  );
}

/**
 * Conteneur des toasts — à placer en bas à droite du layout.
 * Props: toasts (array), onClose (fn)
 */
export function ToastContainer({ toasts, onClose }) {
  return (
    <div className="fixed bottom-6 inset-x-4 sm:left-auto sm:right-6 pointer-events-none z-[100] flex flex-col gap-2 items-end">
      <AnimatePresence initial={false}>
        {toasts.map((t) => (
          <Toast key={t.id} {...t} onClose={onClose} />
        ))}
      </AnimatePresence>
    </div>
  );
}

if (import.meta.env.DEV) {
  Toast.propTypes = {
    id: PropTypes.number.isRequired,
    type: PropTypes.string,
    message: PropTypes.node.isRequired,
    onClose: PropTypes.func.isRequired,
  };
  ToastContainer.propTypes = {
    toasts: PropTypes.arrayOf(PropTypes.shape({ id: PropTypes.number.isRequired, message: PropTypes.node, type: PropTypes.string })).isRequired,
    onClose: PropTypes.func.isRequired,
  };
}
