import PropTypes from "prop-types";
import { bookType } from "../lib/catalogPropTypes";
import MotionOverlay from "./MotionOverlay";
import { useRef, useState } from "react";
import { bookQrValue } from "../lib/bookScan";
import QRCode from "react-qr-code";
import { X, Download, QrCode } from "lucide-react";

/**
 * Modal affichant le QR code d'un livre.
 * La valeur encodée dans le QR est l'ID du livre (UUID).
 * On peut également scanner ce QR depuis la page Prêts pour lancer un prêt.
 */
export default function QRCodeModal({ livre, onClose }) {
  const qrRef = useRef(null);

  const qrValue = bookQrValue(livre.id);
  const [exportError, setExportError] = useState(false);

  const handleDownload = async () => {
    const svg = qrRef.current?.querySelector("svg")?.cloneNode(true);
    if (!svg || !qrValue) return;
    setExportError(false);
    // Garder une bordure blanche autour du code, même sur une étiquette foncée.
    const size = 600;
    svg.setAttribute("width", String(size));
    svg.setAttribute("height", String(size));
    const blob = new Blob([new XMLSerializer().serializeToString(svg)], { type: "image/svg+xml" });
    const url = URL.createObjectURL(blob);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      const canvas = document.createElement("canvas");
      canvas.width = size + 176;
      canvas.height = size + 240;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 88, 88);
      ctx.fillStyle = "#1e293b";
      ctx.font = "bold 28px sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(livre.titre || "Livre", canvas.width / 2, canvas.height - 32, canvas.width - 64);

      const a = document.createElement("a");
      a.download = "qr_" + (livre.titre?.replace(/[^\p{L}\p{N}-]+/gu, "_").slice(0, 70) || livre.id) + ".png";
      a.href = canvas.toDataURL("image/png");
      a.click();
    } catch {
      setExportError(true);
    } finally {
      URL.revokeObjectURL(url);
    }
  };

  return (
    <MotionOverlay role="dialog" aria-modal="true" aria-labelledby="book-qr-title" className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4">
      <div data-motion-panel className="bg-biblio-card rounded-xl border border-white/10 max-h-[90dvh] w-full max-w-xs space-y-5 overflow-y-auto">
        {/* Header */}
        <div className="flex items-center justify-between px-5 pt-5">
          <h2 id="book-qr-title" className="text-base font-semibold flex items-center gap-2">
            <QrCode className="w-5 h-5 text-biblio-accent" />
            QR Code livre
          </h2>
          <button
            type="button" aria-label="Fermer le QR du livre" onClick={onClose}
            className="grid size-11 shrink-0 place-items-center text-biblio-muted hover:text-biblio-danger transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* QR Code */}
        <div className="flex flex-col items-center gap-3 px-5" ref={qrRef}>
          {qrValue ? (
            <div className="max-w-full rounded-xl bg-white p-6">
              <QRCode value={qrValue} size={180} level="M" className="h-auto max-w-full" title="QR Bibl’ESI du livre" />
            </div>
          ) : <p role="alert">Identifiant de livre non valide.</p>}
          <div className="max-w-full text-center [overflow-wrap:anywhere]">
            <p className="text-sm font-medium text-biblio-text">
              {livre.titre}
            </p>
            {livre.auteur && (
              <p className="text-xs text-biblio-muted">{livre.auteur}</p>
            )}
            {livre.isbn && (
              <p className="text-xs text-biblio-muted mt-0.5">
                ISBN : {livre.isbn}
              </p>
            )}
          </div>
        </div>

        {exportError && <p role="alert" className="px-5 text-sm text-biblio-danger">Téléchargement impossible. Réessayez.</p>}
        <div className="flex flex-wrap gap-2 px-5 pb-5">
          <button
            type="button" disabled={!qrValue} onClick={handleDownload}
            className="flex min-h-11 flex-1 items-center justify-center gap-2 px-2 py-2.5 bg-biblio-accent hover:bg-biblio-accent-hover text-white rounded-lg text-sm font-medium transition-colors"
          >
            <Download className="w-4 h-4" />
            Télécharger
          </button>
          <button
            type="button" onClick={onClose}
            className="min-h-11 flex-1 px-2 py-2.5 bg-white/10 hover:bg-white/20 text-biblio-text rounded-lg text-sm font-medium transition-colors"
          >
            Fermer
          </button>
        </div>
      </div>
    </MotionOverlay>
  );
}

if (import.meta.env.DEV) {
  QRCodeModal.propTypes = { livre: bookType.isRequired, onClose: PropTypes.func.isRequired };
}
