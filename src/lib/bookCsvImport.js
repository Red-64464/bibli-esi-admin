import { isbnVariants, normalizeISBN } from "./validation.js";

export const MAX_CSV_ROWS = 5000;
export const MAX_CSV_BYTES = 5 * 1024 * 1024;

const incomplete = () => new Error("Lecture incomplète du catalogue. Actualisez la liste avant de réessayer.");

// L’apostrophe peut avoir été ajoutée par l’export pour neutraliser une formule.
// On garde les signes distinctifs des titres, par exemple C, C++ et C#.
function normalise(text) {
  return (text ?? "").normalize("NFKD").toLocaleLowerCase("fr")
    .replace(/[\p{M}\u200B\uFEFF]/gu, "").replace(/[’‘ʼ]/g, "'").replace(/\p{Pd}/gu, "-")
    .replace(/^'(?=\s*[=+@-])/, "").replace(/\s+/g, " ").trim();
}

function indexBook(index, { titre, auteur }) {
  const title = normalise(titre);
  const author = normalise(auteur);
  const entry = index.get(title) ?? { count: 0, authors: new Map() };
  entry.count++;
  entry.authors.set(author, (entry.authors.get(author) ?? 0) + 1);
  index.set(title, entry);
}

function checkAmbiguities(books, index, sameFile) {
  const lines = [];
  books.forEach(({ titre, auteur, isbn }, i) => {
    if (isbn) return;
    const entry = index.get(normalise(titre));
    if (!entry) return;
    const author = normalise(auteur);
    const matches = !author || entry.authors.has("") ? entry.count : entry.authors.get(author) ?? 0;
    if (matches > (sameFile ? 1 : 0)) lines.push(i + 2);
  });
  if (lines.length) {
    const where = sameFile ? "dans le fichier" : "dans le catalogue";
    throw new Error("Doublon possible " + where + " pour les lignes sans ISBN " + lines.join(", ") +
      ". Vérifiez les éditions et retirez ces lignes du fichier. Ajoutez manuellement toute édition distincte.");
  }
}

// Même identifiant pour deux imports concurrents d’une notice sans ISBN.
// Il empêche une seconde insertion, sans autoriser de fusion ni de modification.
async function importId(book) {
  const key = JSON.stringify(["bibliesi/import-csv/v1", normalise(book.titre), normalise(book.auteur)]);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key)));
  hash[6] = (hash[6] & 15) | 0x80; // UUIDv8
  hash[8] = (hash[8] & 63) | 0x80;
  const hex = Array.from(hash.subarray(0, 16), n => n.toString(16).padStart(2, "0")).join("");
  return hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
}

async function findExisting(client, books, guard) {
  const existing = new Set();
  if (books.every(book => book.isbn)) {
    const variants = books.flatMap(book => isbnVariants(book.isbn));
    for (let i = 0; i < variants.length; i += 100) {
      const { data, error, count } = await client.from("bibli_livres").select("isbn", { count: "exact" })
        .in("isbn", variants.slice(i, i + 100));
      guard();
      if (error || !Array.isArray(data) || count !== data.length) throw incomplete();
      for (const book of data) existing.add(normalizeISBN(book.isbn));
    }
    return existing;
  }

  // Une notice sans ISBN peut aussi correspondre à un livre dont l’ISBN a été complété.
  // Seuls les titres recherchés sont conservés en mémoire.
  const titles = new Set(books.filter(book => !book.isbn).map(book => normalise(book.titre)));
  const wanted = new Set(books.map(book => book.isbn).filter(Boolean));
  const index = new Map();
  let after, remaining;
  do {
    let query = client.from("bibli_livres").select("id,isbn,titre,auteur", { count: "exact" }).order("id").limit(500);
    if (after) query = query.gt("id", after);
    const { data, error, count } = await query;
    guard();
    if (error || !Array.isArray(data) || !Number.isSafeInteger(count) || count < data.length ||
      (remaining !== undefined && remaining !== count) || (count > 0 && !data.length)) throw incomplete();
    for (const row of data) {
      if (!row.id || (after && row.id <= after) || !row.titre) throw incomplete();
      after = row.id;
      const isbn = normalizeISBN(row.isbn);
      if (wanted.has(isbn)) existing.add(isbn);
      if (titles.has(normalise(row.titre))) indexBook(index, row);
    }
    remaining = count - data.length;
  } while (remaining);
  checkAmbiguities(books, index, false);
  return existing;
}

export async function importCsvBooks(client, books, ownerId, guard) {
  guard();
  if (!books.length || books.length > MAX_CSV_ROWS) throw new Error("Choisissez entre 1 et 5 000 lignes.");
  const seen = new Set();
  const file = new Map();
  for (const book of books) {
    if (book.isbn) {
      if (seen.has(book.isbn)) throw new Error("ISBN dupliqué dans le fichier : " + book.isbn);
      seen.add(book.isbn);
    }
    indexBook(file, book);
  }
  checkAmbiguities(books, file, true);

  const existing = await findExisting(client, books, guard);
  guard();
  const rows = books.filter(book => !book.isbn || !existing.has(book.isbn)).map(book => {
    const row = { ...book };
    delete row.id;
    return row;
  });
  if (!rows.length) throw new Error("Aucun livre importé : tous les ISBN sont déjà présents dans le catalogue.");
  const withoutIsbn = rows.filter(row => !row.isbn);
  for (let i = 0; i < withoutIsbn.length; i += 32) {
    const batch = withoutIsbn.slice(i, i + 32);
    const ids = await Promise.all(batch.map(importId));
    guard();
    batch.forEach((row, j) => { row.id = ids[j]; });
  }
  if (new TextEncoder().encode(JSON.stringify(rows)).byteLength > MAX_CSV_BYTES) {
    throw new Error("Les fiches à enregistrer dépassent 5 Mo. Répartissez-les dans plusieurs fichiers.");
  }

  const { data: profile, error } = await client.from("bibli_profiles")
    .select("id,role,permissions").eq("id", ownerId).maybeSingle();
  guard();
  if (error || profile?.id !== ownerId || !(profile.role === "super_admin" ||
    (profile.role === "librarian" && profile.permissions?.livres_voir === true && profile.permissions?.livres_ajouter === true))) {
    throw new Error("Impossible de confirmer votre droit d’ajouter des livres. Actualisez la page.");
  }

  // Une transaction pour tout le lot. Pour une ligne avec ISBN, PostgreSQL
  // doit produire l’identifiant même si les lignes voisines en possèdent un.
  let response;
  try {
    response = await client.from("bibli_livres").insert(rows, { defaultToNull: false });
  } catch {
    response = { status: 0 };
  }
  guard();
  if (response.error?.code === "23505" || response.status === 0 || response.status >= 500) {
    let present;
    try {
      present = await findExisting(client, rows, guard);
    } catch (failure) {
      guard();
      throw new Error("Import non confirmé. " + failure.message);
    }
    guard();
    const reason = present.size || response.error?.code === "23505" ?
      "Une fiche existe déjà." : "La confirmation n’est pas arrivée.";
    throw new Error(reason + " Vérifiez le catalogue avant de relancer l’import.");
  }
  if (response.error) throw response.error;
  return { inserted: rows.length, skipped: books.length - rows.length };
}
