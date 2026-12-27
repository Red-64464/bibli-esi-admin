import test from "node:test";
import assert from "node:assert/strict";
import { BarcodeFormat, BinaryBitmap, HybridBinarizer, QRCodeWriter, RGBLuminanceSource } from "@zxing/library";
import { bookQrValue, parseBookScan, scannerFormats, readScannedBook, zxingReader } from "../src/lib/bookScan.js";

const id = "ad9c68a5-43e4-4bd0-8d85-deb831477368";
const qr = "biblesi://livre/" + id;

test("le QR généré ouvre uniquement la fiche interne attendue", () => {
  assert.equal(bookQrValue(id), qr);
  assert.deepEqual(parseBookScan(qr), { id, value: qr });
  for (const input of [
    "", id, "biblesi://etudiant/" + id, "https://example.test/" + qr,
    "biblesi://livre/inconnu", qr + "/", qr + "?isbn=9782100081813", qr + "#123",
    qr + "\n", " " + qr, qr + " ", "biblesi://livre/../" + id, "9782100081814",
    "https://exemple.fr/9782100081813", null, undefined, [],
  ]) assert.equal(parseBookScan(input), null, String(input));
});

test("ISBN à 10 et 13 chiffres et formats des deux modes du lecteur", () => {
  for (const code of ["9782100081813", "2-10-008181-0"]) {
    assert.deepEqual(parseBookScan(code), { value: "9782100081813" });
  }
  assert.deepEqual(scannerFormats("isbn"), ["ean_13", "qr_code"]);
  assert.deepEqual(scannerFormats("qr"), ["qr_code"]);
});

function bitmap(width, height, blackAt) {
  const bytes = Uint8ClampedArray.from({ length: width * height }, (_, i) =>
    blackAt(i % width, Math.floor(i / width)) ? 0 : 255);
  return new BinaryBitmap(new HybridBinarizer(new RGBLuminanceSource(bytes, width, height)));
}

test("ZXing lit les pixels du QR local et de l’EAN-13, le mode carte ignore l’EAN", async () => {
  const books = await zxingReader("isbn");
  const cards = await zxingReader("qr");
  const matrix = new QRCodeWriter().encode(qr, BarcodeFormat.QR_CODE, 270, 270, new Map());
  const qrPixels = bitmap(270, 270, (x, y) => matrix.get(x, y));
  assert.equal(books.decodeBitmap(qrPixels).getText(), qr);
  const cardMatrix = new QRCodeWriter().encode("ETU-123", BarcodeFormat.QR_CODE, 270, 270, new Map());
  assert.equal(cards.decodeBitmap(bitmap(270, 270, (x, y) => cardMatrix.get(x, y))).getText(), "ETU-123");

  // Séquence des barres de 9782100081813, indépendamment du lecteur.
  const bars = "101 0111011 0001001 0011011 0011001 0100111 0001101 01010 1110010 1001000 1100110 1001000 1100110 1000010 101".replaceAll(" ", "");
  const eanPixels = bitmap(460, 180, x => bars[Math.floor(x / 4) - 10] === "1");
  assert.equal(books.decodeBitmap(eanPixels).getText(), "9782100081813");
  assert.throws(() => cards.decodeBitmap(eanPixels));
});

function catalogue(rows) {
  const calls = [];
  return {
    calls,
    from(table) {
      assert.equal(table, "bibli_livres");
      return {
        select(fields) { calls.push(["select", fields]); return this; },
        eq(key, value) { calls.push(["eq", key, value]); return this; },
        in(key, values) { calls.push(["in", key, values]); return this; },
        maybeSingle() { return rows; },
      };
    },
  };
}

test("un livre hors page est demandé par UUID sans recherche externe", async () => {
  const client = catalogue({ data: { id, titre: "Livre hors page" } });
  assert.equal((await readScannedBook(client, qr)).id, id);
  assert.deepEqual(client.calls, [["select", "*"], ["eq", "id", id]]);
  await assert.rejects(readScannedBook(client, "biblesi://livre/incorrect"));
  assert.equal(client.calls.length, 2);
});

test("prêt par ISBN ou QR : vérification ciblée de disponibilité et refus sans fuite", async () => {
  const client = catalogue({ data: null });
  assert.equal(await readScannedBook(client, "9782100081813", { forLoan: true }), null);
  assert.deepEqual(client.calls.slice(1), [
    ["in", "isbn", ["9782100081813", "2100081810"]],
    ["eq", "disponible", true],
  ]);
  assert.equal(await readScannedBook(client, qr, { forLoan: true }), null);
  assert.deepEqual(client.calls.slice(-2), [["eq", "id", id], ["eq", "disponible", true]]);
  await assert.rejects(readScannedBook(catalogue({ error: new Error("refus") }), qr));
});
