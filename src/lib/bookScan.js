import { normalizeISBN, isbnVariants } from "./validation.js";

const prefix = "biblesi://livre/";
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export function bookQrValue(id) {
  return typeof id === "string" && uuid.test(id) ? prefix + id.toLowerCase() : null;
}

export function parseBookScan(raw) {
  if (typeof raw !== "string" || raw.length > 64) return null;
  if (raw.startsWith(prefix)) {
    const id = raw.slice(prefix.length).toLowerCase();
    const value = bookQrValue(id);
    return value ? { id, value } : null;
  }
  const value = normalizeISBN(raw);
  return value ? { value } : null;
}

export function scannerFormats(mode) {
  return mode === "isbn" ? ["ean_13", "qr_code"] : ["qr_code"];
}

// Une seule image est partagée entre les deux décodeurs. Le lecteur générique
// de ZXing 0.23 affiche un avertissement à chaque image sans code-barres.
export async function zxingReader(mode) {
  const [{ BrowserCodeReader }, { EAN13Reader, QRCodeReader }] = await Promise.all([
    import("@zxing/browser"), import("@zxing/library"),
  ]);
  const qr = new QRCodeReader();
  const ean = mode === "isbn" ? new EAN13Reader() : null;
  const reader = {
    decode(image, hints) {
      if (ean) {
        try { return ean.decode(image, hints); } catch { /* Essayer le QR sur la même image. */ }
      }
      return qr.decode(image, hints);
    },
    reset() { ean?.reset(); qr.reset(); },
  };
  return new BrowserCodeReader(reader, undefined, { delayBetweenScanAttempts: 250, delayBetweenScanSuccess: 800 });
}

// Le QR contient l'identifiant local. Même si la fiche est inaccessible,
// on ne le transmet jamais aux services de recherche bibliographique.
export async function readScannedBook(client, raw, { forLoan = false, signal } = {}) {
  const code = parseBookScan(raw);
  if (!code) throw new Error("Code de livre non reconnu.");
  let query = client.from("bibli_livres").select(forLoan ? "id, titre, isbn, emplacement" : "*");
  query = code.id ? query.eq("id", code.id) : query.in("isbn", isbnVariants(code.value));
  if (forLoan) query = query.eq("disponible", true);
  if (signal) query = query.abortSignal(signal);
  const { data, error } = await query.maybeSingle();
  if (error) throw error;
  return data;
}
