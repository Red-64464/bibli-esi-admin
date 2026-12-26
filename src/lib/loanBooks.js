import { formatShelfLocation, shelfCode } from "./shelfLocation.js";
import { normalizeISBN } from "./validation.js";

export function bookOptionLabel({ titre, isbn, emplacement }) {
  const shelf = formatShelfLocation(shelfCode(emplacement) || emplacement);
  return [titre, shelf, isbn].filter(Boolean).join(" · ");
}

export function createBookMatcher(query) {
  const text = query.trim().toLowerCase();
  const shelf = shelfCode(text);
  const isbn = normalizeISBN(text);
  return (book) => !text || Boolean(
    book?.titre?.toLowerCase().includes(text) ||
    book?.isbn?.toLowerCase().includes(text) ||
    (shelf && shelfCode(book?.emplacement) === shelf) ||
    (isbn && normalizeISBN(book?.isbn) === isbn)
  );
}
