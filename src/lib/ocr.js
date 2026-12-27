// Le moteur et les deux dictionnaires sont servis par l’admin, à la demande.
// Aucune photo ni donnée OCR n'est envoyée à un CDN.
export async function createLocalWorker(options = {}) {
  const { createWorker } = await import("tesseract.js");
  const base = new URL("/ocr/", window.location.origin).href;
  return createWorker(["fra", "eng"], 1, {
    ...options,
    workerPath: base + "worker.min.js",
    workerBlobURL: false,
    corePath: base,
    langPath: base,
    gzip: false,
    cachePath: "bibliesi-ocr-v1",
  });
}
