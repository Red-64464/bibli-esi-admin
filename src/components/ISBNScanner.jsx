import PropTypes from "prop-types";
import MotionOverlay from "./MotionOverlay";
import { useCallback, useEffect, useRef, useState } from "react";
import { AlertCircle, Camera, ImagePlus, Lightbulb, Loader2, RefreshCw, Volume2, VolumeX, X } from "lucide-react";

const ISBN_FORMATS = ["ean_13", "ean_8", "upc_a", "upc_e"];

function cleanCode(value) {
  return String(value ?? "").replace(/[^0-9Xx]/g, "").toUpperCase();
}

function isValidISBN10(isbn) {
  if (!/^(?:\d{9}[\dX])$/.test(isbn)) return false;
  return isbn.split("").reduce((sum, char, index) => sum + (char === "X" ? 10 : Number(char)) * (10 - index), 0) % 11 === 0;
}

function isValidISBN13(isbn) {
  if (!/^\d{13}$/.test(isbn) || !/^(978|979)/.test(isbn)) return false;
  return isbn.split("").reduce((sum, char, index) => sum + Number(char) * (index % 2 ? 3 : 1), 0) % 10 === 0;
}

function normalizeISBN(value) {
  const code = cleanCode(value);
  if (isValidISBN13(code)) return code;
  if (!isValidISBN10(code)) return null;
  const body = `978${code.slice(0, 9)}`;
  const check = (10 - body.split("").reduce((sum, char, index) => sum + Number(char) * (index % 2 ? 3 : 1), 0) % 10) % 10;
  return `${body}${check}`;
}

function stopMedia(stream) {
  stream?.getTracks?.().forEach((track) => track.stop());
}

/** Scanner hybride : BarcodeDetector natif, ZXing et photo locale. */
export default function ISBNScanner({ onScan, onClose, mode = "isbn" }) {
  const [status, setStatus] = useState("loading");
  const [errorMsg, setErrorMsg] = useState("");
  const [cameraPermissionPending, setCameraPermissionPending] = useState(false);
  const [engine, setEngine] = useState("");
  const [torch, setTorch] = useState(false);
  const [sound, setSound] = useState(true);
  const [pendingCode, setPendingCode] = useState("");
  const [facingMode, setFacingMode] = useState("environment");
  const fileInputRef = useRef(null);
  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const controlsRef = useRef(null);
  const scannerRef = useRef(null);
  const animationRef = useRef(null);
  const permissionTimerRef = useRef(null);
  const lastNativeScanAtRef = useRef(0);
  const scanHandledRef = useRef(false);
  const cameraAttempt = useRef(0);
  const onScanRef = useRef(onScan);
  const soundRef = useRef(sound);
  const containerId = useRef("isbn-scanner-" + Math.random().toString(36).slice(2, 8));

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
    const scanner = scannerRef.current;
    scannerRef.current = null;
    if (scanner) {
      await scanner.stop?.().catch(() => undefined);
      await scanner.clear?.().catch(() => undefined);
    }
    if (videoRef.current) videoRef.current.srcObject = null;
  }, []);

  const handleDetected = useCallback((raw) => {
    if (scanHandledRef.current) return;
    const value = mode === "isbn" ? normalizeISBN(raw) : String(raw ?? "").trim();
    if (!value) {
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
    setPendingCode(value);
    setStatus("detected");
  }, [mode, stopEverything]);

  const startZXing = useCallback(async (attempt) => {
    const { BarcodeFormat, BrowserMultiFormatReader } = await import("@zxing/browser");
    if (attempt !== cameraAttempt.current) return;
    const reader = new BrowserMultiFormatReader(undefined, { delayBetweenScanAttempts: 250, delayBetweenScanSuccess: 1500 });
    reader.possibleFormats = mode === "isbn"
      ? [BarcodeFormat.EAN_13, BarcodeFormat.EAN_8, BarcodeFormat.UPC_A, BarcodeFormat.UPC_E]
      : [BarcodeFormat.QR_CODE];
    const video = videoRef.current;
    if (!video) throw new Error("video_unavailable");
    setEngine("ZXing");
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: facingMode }, width: { ideal: 1280 }, height: { ideal: 720 } },
    });
    if (attempt !== cameraAttempt.current) {
      stopMedia(stream);
      return;
    }
    streamRef.current = stream;
    const controls = await reader.decodeFromStream(
      stream, video,
      (result) => { if (result && attempt === cameraAttempt.current) handleDetected(result.getText()); },
    );
    if (attempt !== cameraAttempt.current) {
      controls.stop();
      return;
    }
    controlsRef.current = controls;
    if (permissionTimerRef.current) clearTimeout(permissionTimerRef.current);
    permissionTimerRef.current = null;
    setCameraPermissionPending(false);
    if (!scanHandledRef.current) setStatus("scanning");
  }, [facingMode, handleDetected, mode]);

  const startCamera = useCallback(async () => {
    const stopped = stopEverything();
    const attempt = cameraAttempt.current;
    await stopped;
    if (attempt !== cameraAttempt.current) return;
    setStatus("loading");
    setErrorMsg("");
    permissionTimerRef.current = setTimeout(() => {
      setCameraPermissionPending(true);
    }, 800);
    try {
      if ("BarcodeDetector" in window) {
        const formats = await window.BarcodeDetector.getSupportedFormats?.() ?? [];
        if (attempt !== cameraAttempt.current) return;
        const wanted = mode === "isbn" ? ISBN_FORMATS : ["qr_code"];
        if (wanted.some((format) => formats.includes(format))) {
          const detector = new window.BarcodeDetector({ formats: wanted.filter((format) => formats.includes(format)) });
          const stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: facingMode }, width: { ideal: 1280 }, height: { ideal: 720 } } });
          if (attempt !== cameraAttempt.current) {
            stopMedia(stream);
            return;
          }
          if (permissionTimerRef.current) clearTimeout(permissionTimerRef.current);
          permissionTimerRef.current = null;
          setCameraPermissionPending(false);
          streamRef.current = stream;
          const video = videoRef.current;
          video.srcObject = stream;
          await video.play();
          if (attempt !== cameraAttempt.current) return;
          setEngine("natif");
          setStatus("scanning");
          const scanFrame = async () => {
            if (attempt !== cameraAttempt.current || scanHandledRef.current || !videoRef.current) return;
            const now = performance.now();
            if (now - lastNativeScanAtRef.current >= 100) {
              lastNativeScanAtRef.current = now;
              try { const results = await detector.detect(video); if (attempt === cameraAttempt.current && results[0]?.rawValue) handleDetected(results[0].rawValue); } catch { /* frame illisible, on continue */ }
            }
            if (attempt === cameraAttempt.current) animationRef.current = requestAnimationFrame(scanFrame);
          };
          animationRef.current = requestAnimationFrame(scanFrame);
          return;
        }
      }
      await startZXing(attempt);
    } catch (error) {
      if (attempt !== cameraAttempt.current) return;
      await stopEverything();
      setStatus("error");
      setErrorMsg(error?.name === "NotAllowedError" ? "Autorisez la caméra ou utilisez le bouton photo ci-dessous." : "Caméra indisponible. Utilisez une photo du code-barres.");
    }
  }, [facingMode, handleDetected, mode, startZXing, stopEverything]);

  useEffect(() => {
    scanHandledRef.current = false;
    void startCamera();
    return () => { void stopEverything(); };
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
      const { BrowserMultiFormatReader } = await import("@zxing/browser");
      const reader = new BrowserMultiFormatReader();
      url = URL.createObjectURL(file);
      const image = new Image();
      image.src = url;
      await new Promise((resolve, reject) => { image.onload = resolve; image.onerror = reject; });
      const result = await reader.decodeFromImageElement(image);
      if (attempt !== cameraAttempt.current) return;
      if (mode === "isbn" && !normalizeISBN(result.getText())) throw new Error("invalid_isbn");
      handleDetected(result.getText());
    } catch {
      if (attempt !== cameraAttempt.current) return;
      setStatus("error"); setErrorMsg("Aucun code valide détecté. Prenez une photo nette, sans reflet, en cadrant tout le code-barres.");
    } finally {
      if (url) URL.revokeObjectURL(url);
    }
  };

  const toggleTorch = async () => {
    const track = streamRef.current?.getVideoTracks?.()[0];
    if (!track?.applyConstraints) return;
    try { await track.applyConstraints({ advanced: [{ torch: !torch }] }); setTorch((value) => !value); } catch { setErrorMsg("La torche n’est pas disponible sur cette caméra."); }
  };

  const confirmScan = () => onScanRef.current(pendingCode);
  const switchCamera = () => {
    setPendingCode("");
    scanHandledRef.current = false;
    setFacingMode((value) => value === "environment" ? "user" : "environment");
  };

  return (
    <MotionOverlay className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4">
      <div data-motion-panel className="w-full max-w-sm space-y-4 overflow-hidden rounded-xl border border-white/10 bg-biblio-card">
        <div className="flex items-center justify-between px-5 pt-5"><h2 className="flex items-center gap-2 text-base font-semibold"><Camera className="h-5 w-5 text-biblio-accent" />{mode === "isbn" ? "Scanner un ISBN" : "Scanner un QR code"}</h2><button onClick={onClose} aria-label="Fermer" className="rounded-full p-2 text-biblio-muted hover:bg-white/10"><X className="h-5 w-5" /></button></div>
        <div className="space-y-4 px-5">
          {status === "loading" && <div className="flex flex-col items-center gap-3 py-10"><Loader2 className="h-8 w-8 animate-spin text-biblio-accent" /><span className="text-center text-sm text-biblio-muted">{cameraPermissionPending ? "Autorisez la caméra dans le navigateur ou utilisez une photo." : "Préparation du scanner…"}</span></div>}
          <div id={containerId.current} className="relative min-h-44 overflow-hidden rounded-lg bg-black"><video ref={videoRef} muted playsInline className="h-56 w-full object-cover" /><div className="pointer-events-none absolute inset-8 rounded-xl border-2 border-white shadow-[0_0_0_999px_rgba(0,0,0,0.35)]" /></div>
          {status === "scanning" && <p className="text-center text-xs text-biblio-muted">{mode === "isbn" ? "Cadrez le code-barres horizontalement." : "Cadrez le QR code de la carte étudiante."} Évitez les reflets.</p>}
          {status === "detected" && <div className="space-y-3 rounded-lg border border-biblio-success/40 bg-biblio-success/10 p-4"><p className="text-sm font-medium text-biblio-success">{mode === "isbn" ? "ISBN détecté et vérifié" : "QR code détecté"}</p><p className="break-all font-mono text-lg font-semibold text-biblio-text">{pendingCode}</p><div className="flex gap-2"><button onClick={confirmScan} className="flex-1 rounded-lg bg-biblio-success py-3 text-sm font-semibold text-white hover:brightness-110">{mode === "isbn" ? "Rechercher ce livre" : "Utiliser ce code"}</button><button onClick={() => { setPendingCode(""); scanHandledRef.current = false; void startCamera(); }} className="rounded-lg bg-white/10 px-4 py-3 text-sm font-medium hover:bg-white/20">Re-scanner</button></div></div>}
          {engine && status !== "loading" && <p className="text-center text-[11px] text-biblio-muted">Moteur actif : {engine}{mode === "isbn" ? " · validation ISBN activée" : ""}</p>}
          {status === "error" && <div className="flex flex-col items-center gap-3 py-2"><AlertCircle className="h-8 w-8 text-biblio-danger" /><p className="text-center text-sm text-biblio-danger">{errorMsg}</p><button onClick={() => void startCamera()} className="text-sm text-biblio-accent underline">Réessayer</button></div>}
          <div className="flex gap-2"><button onClick={toggleTorch} className="flex flex-1 items-center justify-center gap-2 rounded-lg bg-white/10 py-3 text-sm font-medium hover:bg-white/20"><Lightbulb className="h-4 w-4" />{torch ? "Éteindre" : "Torche"}</button><button onClick={() => setSound((value) => !value)} className="flex flex-1 items-center justify-center gap-2 rounded-lg bg-white/10 py-3 text-sm font-medium hover:bg-white/20">{sound ? <Volume2 className="h-4 w-4" /> : <VolumeX className="h-4 w-4" />}{sound ? "Son" : "Muet"}</button><button onClick={switchCamera} aria-label="Changer de caméra" className="rounded-lg bg-white/10 px-4 py-3 hover:bg-white/20"><RefreshCw className="h-4 w-4" /></button></div>
          <input ref={fileInputRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={handleFileChange} /><button onClick={() => fileInputRef.current?.click()} className="flex w-full items-center justify-center gap-2 rounded-lg bg-biblio-accent py-3 font-medium text-white hover:bg-biblio-accent-hover"><ImagePlus className="h-5 w-5" />Prendre une photo</button>
          <p className="pb-1 text-center text-xs text-biblio-muted">{mode === "isbn" ? "Le code est vérifié et converti automatiquement en ISBN‑13." : "Vous pourrez confirmer le code avant de sélectionner l’étudiant."}</p>
        </div>
        <div className="px-5 pb-5"><button onClick={onClose} className="w-full rounded-lg bg-white/10 py-2.5 text-sm font-medium text-biblio-text hover:bg-white/20">Annuler</button></div>
      </div>
    </MotionOverlay>
  );
}

if (import.meta.env.DEV) {
  ISBNScanner.propTypes = {
    onScan: PropTypes.func.isRequired,
    onClose: PropTypes.func.isRequired,
    mode: PropTypes.string,
  };
}
