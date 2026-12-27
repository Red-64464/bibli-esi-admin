import PropTypes from "prop-types";
import MotionOverlay from "./MotionOverlay";
import { useCallback, useEffect, useRef, useState } from "react";
import { AlertCircle, Camera, ImagePlus, Lightbulb, Loader2, RefreshCw, Volume2, VolumeX, X } from "lucide-react";

import { parseBookScan, scannerFormats, zxingReader } from "../lib/bookScan";
import { validateImageFile } from "../lib/images";

function scanValue(mode, raw) {
  if (mode === "isbn") return parseBookScan(raw)?.value;
  if (typeof raw !== "string" || raw.length > 254 || !/^[^\p{Cc}]+$/u.test(raw) || raw.startsWith("biblesi://")) return null;
  return raw.trim();
}

async function nativeDetector(mode) {
  const formats = scannerFormats(mode);
  try {
    const supported = await window.BarcodeDetector?.getSupportedFormats?.();
    // Un navigateur capable de lire seulement les QR doit aussi gérer les ISBN.
    if (formats.every(format => supported?.includes(format))) return new window.BarcodeDetector({ formats });
  } catch { /* ZXing est également disponible si le moteur natif refuse ce format. */ }
  return null;
}

function stopMedia(stream) {
  stream?.getTracks?.().forEach((track) => track.stop());
}

/** Scanner hybride : BarcodeDetector natif, ZXing et photo locale. */
export default function ISBNScanner({ onScan, onClose, mode = "isbn" }) {
  const [status, setStatus] = useState("loading");
  const [errorMsg, setErrorMsg] = useState("");
  const [cameraPermissionPending, setCameraPermissionPending] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const confirmation = useRef(null);
  const [torch, setTorch] = useState(false);
  const [changingTorch, setChangingTorch] = useState(false);
  const torchAttempt = useRef(null);
  const [sound, setSound] = useState(true);
  const [pendingCode, setPendingCode] = useState("");
  const [facingMode, setFacingMode] = useState("environment");
  const fileInputRef = useRef(null);
  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const controlsRef = useRef(null);
  const animationRef = useRef(null);
  const permissionTimerRef = useRef(null);
  const lastNativeScanAtRef = useRef(0);
  const scanHandledRef = useRef(false);
  const cameraAttempt = useRef(0);
  const onScanRef = useRef(onScan);
  const soundRef = useRef(sound);
  const isBookQr = mode === "isbn" && Boolean(parseBookScan(pendingCode)?.id);

  useEffect(() => { onScanRef.current = onScan; }, [onScan]);
  useEffect(() => { soundRef.current = sound; }, [sound]);

  const stopEverything = useCallback(async () => {
    cameraAttempt.current += 1;
    if (animationRef.current) cancelAnimationFrame(animationRef.current);
    animationRef.current = null;
    if (permissionTimerRef.current) clearTimeout(permissionTimerRef.current);
    permissionTimerRef.current = null;
    setCameraPermissionPending(false);
    controlsRef.current?.stop?.();
    controlsRef.current = null;
    stopMedia(streamRef.current);
    streamRef.current = null;
    torchAttempt.current = null;
    setChangingTorch(false);
    setTorch(false);
    if (videoRef.current) videoRef.current.srcObject = null;
  }, []);

  const handleDetected = useCallback((raw) => {
    if (scanHandledRef.current) return;
    const value = scanValue(mode, raw);
    if (!value) {
      setErrorMsg(mode === "isbn" ? "Code non reconnu. Cadrez l’ISBN ou le QR Bibl’ESI d’un seul livre." : "Cadrez le QR de la carte étudiante.");
      return;
    }
    scanHandledRef.current = true;
    if (soundRef.current) {
      try {
        navigator.vibrate?.(80);
        const context = new AudioContext();
        const oscillator = context.createOscillator();
        const gain = context.createGain();
        oscillator.frequency.value = 880; gain.gain.value = 0.04;
        oscillator.connect(gain); gain.connect(context.destination);
        oscillator.onended = () => { void context.close().catch(() => undefined); };
        oscillator.start(); oscillator.stop(context.currentTime + 0.08);
      } catch { /* vibration/son optionnels */ }
    }
    void stopEverything();
    setErrorMsg("");
    setPendingCode(value);
    setStatus("detected");
  }, [mode, stopEverything]);

  const startZXing = useCallback(async (attempt, stream, video) => {
    const reader = await zxingReader(mode);
    if (attempt !== cameraAttempt.current) return;
    const controls = await reader.decodeFromStream(stream, video, result => {
      if (result && attempt === cameraAttempt.current) handleDetected(result.getText());
    });
    if (attempt !== cameraAttempt.current) {
      controls.stop();
      return;
    }
    controlsRef.current = controls;
    if (!scanHandledRef.current) setStatus("scanning");
  }, [handleDetected, mode]);

  const startCamera = useCallback(async () => {
    const stopped = stopEverything();
    const attempt = cameraAttempt.current;
    await stopped;
    if (attempt !== cameraAttempt.current) return;
    setStatus("loading");
    setErrorMsg("");
    scanHandledRef.current = false;
    permissionTimerRef.current = setTimeout(() => {
      setCameraPermissionPending(true);
    }, 800);
    try {
      // Demander la caméra avant de charger le décodeur de secours.
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: { ideal: facingMode }, width: { ideal: 1280 }, height: { ideal: 720 } },
      });
      if (attempt !== cameraAttempt.current) {
        stopMedia(stream);
        return;
      }
      streamRef.current = stream;
      if (permissionTimerRef.current) clearTimeout(permissionTimerRef.current);
      permissionTimerRef.current = null;
      setCameraPermissionPending(false);
      const detector = await nativeDetector(mode);
      if (attempt !== cameraAttempt.current) return;
      const video = videoRef.current;
      if (!detector) {
        await startZXing(attempt, stream, video);
        return;
      }
      video.srcObject = stream;
      await video.play();
      if (attempt !== cameraAttempt.current) return;
      setStatus("scanning");
      const scanFrame = async () => {
        if (attempt !== cameraAttempt.current || scanHandledRef.current || !videoRef.current) return;
        const now = performance.now();
        if (now - lastNativeScanAtRef.current >= 100) {
          lastNativeScanAtRef.current = now;
          try {
            const results = await detector.detect(video);
            if (attempt !== cameraAttempt.current) return;
            for (const result of results) {
              handleDetected(result.rawValue);
              if (scanHandledRef.current) break;
            }
          } catch { /* Image momentanément illisible, attendre la suivante. */ }
        }
        if (attempt === cameraAttempt.current) animationRef.current = requestAnimationFrame(scanFrame);
      };
      animationRef.current = requestAnimationFrame(scanFrame);
    } catch (error) {
      if (attempt !== cameraAttempt.current) return;
      await stopEverything();
      setStatus("error");
      setErrorMsg(error?.name === "NotAllowedError" ? "Autorisez la caméra ou utilisez le bouton photo ci-dessous." : "Caméra indisponible. Utilisez une photo du code.");
    }
  }, [facingMode, handleDetected, mode, startZXing, stopEverything]);

  useEffect(() => {
    scanHandledRef.current = false;
    void startCamera();
    return () => { confirmation.current?.abort(); void stopEverything(); };
  }, [startCamera, stopEverything]);

  const handleFileChange = async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    // Permet de réessayer la même photo après une erreur.
    event.target.value = "";
    setStatus("loading");
    setErrorMsg("");
    scanHandledRef.current = false;
    const stopped = stopEverything();
    const attempt = cameraAttempt.current;
    await stopped;
    if (attempt !== cameraAttempt.current) return;
    let url;
    try {
      const invalid = validateImageFile(file);
      if (invalid || !file.size) {
        setStatus("error");
        setErrorMsg(invalid || "La photo est vide. Choisissez une autre image.");
        return;
      }
      url = URL.createObjectURL(file);
      const image = new Image();
      image.src = url;
      await image.decode();
      if (attempt !== cameraAttempt.current) return;
      // Éviter la création d’un très grand canevas pour les photos haute définition.
      const scale = Math.min(1, 2048 / Math.max(image.naturalWidth, image.naturalHeight));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
      canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
      const detector = await nativeDetector(mode);
      if (detector) {
        const results = await detector.detect(canvas).catch(() => []);
        if (attempt !== cameraAttempt.current) return;
        const match = results.find(item => scanValue(mode, item.rawValue));
        if (match) return handleDetected(match.rawValue);
      }
      const reader = await zxingReader(mode);
      if (attempt !== cameraAttempt.current) return;
      const raw = reader.decodeFromCanvas(canvas).getText();
      if (!scanValue(mode, raw)) throw new Error("invalid_code");
      handleDetected(raw);
    } catch {
      if (attempt !== cameraAttempt.current) return;
      setStatus("error"); setErrorMsg("Aucun code valide détecté. Cadrez le code en entier sur une photo nette, sans reflet.");
    } finally {
      if (url) URL.revokeObjectURL(url);
    }
  };

  const toggleTorch = async () => {
    const track = streamRef.current?.getVideoTracks?.()[0];
    const attempt = cameraAttempt.current;
    if (!track || torchAttempt.current !== null) return;
    const target = !torch;
    const currentTrack = () => cameraAttempt.current === attempt && track.readyState !== "ended";
    torchAttempt.current = attempt;
    setChangingTorch(true);
    try {
      if (!track.applyConstraints || !track.getCapabilities?.()?.torch) throw new Error("unsupported");
      await track.applyConstraints({ advanced: [{ torch: target }] });
      if (currentTrack()) {
        setTorch(target);
        setErrorMsg("");
      }
    } catch {
      if (currentTrack()) setErrorMsg("La torche n’est pas disponible sur cette caméra.");
    } finally {
      if (torchAttempt.current === attempt) {
        torchAttempt.current = null;
        setChangingTorch(false);
      }
    }
  };

  const confirmScan = async () => {
    if (!pendingCode || confirmation.current) return;
    const controller = new AbortController();
    confirmation.current = controller;
    setConfirming(true);
    setErrorMsg("");
    try {
      const problem = await onScanRef.current(pendingCode, controller.signal);
      if (!controller.signal.aborted && problem) setErrorMsg(problem);
    } catch {
      if (!controller.signal.aborted) setErrorMsg("Recherche impossible. Vérifiez la connexion et réessayez.");
    } finally {
      if (!controller.signal.aborted) {
        confirmation.current = null;
        setConfirming(false);
      }
    }
  };
  const switchCamera = () => {
    setPendingCode("");
    scanHandledRef.current = false;
    setFacingMode((value) => value === "environment" ? "user" : "environment");
  };

  return (
    <MotionOverlay role="dialog" aria-modal="true" aria-labelledby="scan-title" className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4">
      <div data-motion-panel className="w-full max-w-sm max-h-[90dvh] space-y-4 overflow-y-auto rounded-xl border border-white/10 bg-biblio-card p-5">
        <div className="flex items-center justify-between gap-2">
          <h2 id="scan-title" className="flex items-center gap-2 text-base font-semibold">
            <Camera className="h-5 w-5 shrink-0 text-biblio-accent" aria-hidden="true" />
            {mode === "isbn" ? "Scanner un livre" : "Scanner une carte étudiante"}
          </h2>
          <button type="button" onClick={onClose} aria-label="Fermer le scanner" className="-mr-2 grid size-11 shrink-0 place-items-center rounded-full text-biblio-muted hover:bg-white/10">
            <X className="h-5 w-5" />
          </button>
        </div>
        <div hidden={status === "error" || status === "detected"} className="relative overflow-hidden rounded-lg bg-black">
          <video ref={videoRef} muted playsInline aria-label="Aperçu de la caméra" className="h-56 w-full object-cover" />
          {status === "loading" ? (
            <div role="status" className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-biblio-card p-4">
              <Loader2 className="h-8 w-8 animate-spin text-biblio-accent" aria-hidden="true" />
              <span className="text-center text-sm text-biblio-muted">
                {cameraPermissionPending ? "Autorisez la caméra dans le navigateur ou utilisez une photo." : "Préparation du scanner…"}
              </span>
            </div>
          ) : (
            <div className="pointer-events-none absolute inset-6 rounded-xl border-2 border-white shadow-[0_0_0_999px_rgba(0,0,0,0.35)]" />
          )}
        </div>
        {status === "scanning" && (
          <>
            <p className="text-center text-sm text-biblio-muted">
              {mode === "isbn" ? "Cadrez l’ISBN ou le QR Bibl’ESI du livre." : "Cadrez le QR de la carte étudiante."} Évitez les reflets.
            </p>
            <div className="flex gap-2">
              <button type="button" onClick={toggleTorch} disabled={changingTorch} aria-busy={changingTorch} aria-pressed={torch} className="flex min-h-11 flex-1 items-center justify-center gap-1 rounded-lg bg-white/10 text-sm font-medium hover:bg-white/20">
                <Lightbulb className="h-4 w-4" aria-hidden="true" />Torche
              </button>
              <button type="button" onClick={() => setSound(value => !value)} aria-pressed={sound} className="flex min-h-11 flex-1 items-center justify-center gap-1 rounded-lg bg-white/10 text-sm font-medium hover:bg-white/20">
                {sound ? <Volume2 className="h-4 w-4" /> : <VolumeX className="h-4 w-4" />}Son
              </button>
              <button type="button" onClick={switchCamera} aria-label="Changer de caméra" className="grid size-11 place-items-center rounded-lg bg-white/10 hover:bg-white/20">
                <RefreshCw className="h-4 w-4" />
              </button>
            </div>
          </>
        )}
        {status === "detected" && (
          <div className="space-y-3">
            <div role="status" className="rounded-lg border border-biblio-success/40 bg-biblio-success/10 p-4">
              <p className="text-sm font-medium text-biblio-success">
                {mode !== "isbn" ? "Carte détectée" : isBookQr ? "QR Bibl’ESI détecté" : "ISBN détecté et vérifié"}
              </p>
              <p className="mt-1 break-all font-mono text-base font-semibold text-biblio-text">
                {isBookQr ? "Livre · " + pendingCode.slice(-8) : pendingCode}
              </p>
            </div>
            <button type="button" disabled={confirming} onClick={confirmScan} className="w-full rounded-lg bg-biblio-accent px-2 py-3 text-sm font-semibold text-white hover:bg-biblio-accent-hover disabled:opacity-60">
              {confirming ? "Recherche…" : mode === "isbn" ? "Rechercher ce livre" : "Utiliser ce code"}
            </button>
          </div>
        )}
        {errorMsg && (
          <p role="alert" className="flex items-start gap-2 text-sm text-biblio-danger">
            <AlertCircle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />{errorMsg}
          </p>
        )}
        {(status === "detected" || status === "error") && (
          <button type="button" disabled={confirming} onClick={() => { setPendingCode(""); void startCamera(); }}
            className="w-full rounded-lg bg-white/10 px-2 py-3 text-sm font-medium hover:bg-white/20 disabled:opacity-60">
            {status === "error" ? "Réessayer la caméra" : "Scanner à nouveau"}
          </button>
        )}
        {status !== "detected" && (
          <>
            <input ref={fileInputRef} type="file" accept="image/jpeg,image/png,image/webp,image/heic,image/heif" capture="environment" className="hidden" onChange={handleFileChange} />
            <button type="button" onClick={() => fileInputRef.current?.click()} className="flex w-full items-center justify-center gap-2 rounded-lg bg-biblio-accent py-3 font-medium text-white hover:bg-biblio-accent-hover">
              <ImagePlus className="h-5 w-5" aria-hidden="true" />Prendre une photo
            </button>
            <p className="text-center text-xs text-biblio-muted">Lecture sur cet appareil. Photo de 8 Mo maximum.</p>
          </>
        )}
        <button type="button" onClick={onClose} className="min-h-11 w-full rounded-lg bg-white/10 text-sm font-medium text-biblio-text hover:bg-white/20">Annuler</button>
      </div>
    </MotionOverlay>
  );
}

if (import.meta.env.DEV) {
  ISBNScanner.propTypes = {
    onScan: PropTypes.func.isRequired,
    onClose: PropTypes.func.isRequired,
    mode: PropTypes.oneOf(["isbn", "qr"]),
  };
}
