import test from "node:test";
import assert from "node:assert/strict";
import { bookSchema, externalBookSchema, normalizeISBN, isbnVariants } from "../src/lib/validation.js";
import { shelfCode, formatShelfLocation } from "../src/lib/shelfLocation.js";
import { readAllRows } from "../src/lib/readAllRows.js";
import { getSelectableCategories, normalizeCategory, resolveCategorySelection } from "../src/lib/categories.js";

test("L’import distingue les réseaux de neurones des réseaux informatiques", () => {
  assert.equal(normalizeCategory("Neural networks"), "Intelligence artificielle");
  assert.equal(normalizeCategory("Réseaux de neurones"), "Intelligence artificielle");
  assert.equal(normalizeCategory("Computer networks"), "Réseaux & Télécoms");
  assert.equal(resolveCategorySelection("Autres"), "");
  assert.equal(getSelectableCategories([null, "Autre"]).includes("Autre"), false);
});

test("Un même livre est reconnu en ISBN-10 et ISBN-13, y compris avec X", () => {
  assert.deepEqual(isbnVariants("2-10-008181-0"), ["9782100081813", "2100081810"]);
  assert.deepEqual(isbnVariants("978 2 10 008181 3"), ["9782100081813", "2100081810"]);
  assert.deepEqual(isbnVariants("0-8044-2957-x"), ["9780804429573", "080442957X"]);
  assert.deepEqual(isbnVariants("9791090636071"), ["9791090636071"]);
});

test("Les contrôles rejettent notamment les EAN de produits non livres", () => {
  for (const bad of ["4006381333931", "9782100081814", "2100081811", "0000000000", "9782100081813x", "abc", ""]) {
    assert.equal(normalizeISBN(bad), null, bad);
    assert.deepEqual(isbnVariants(bad), []);
  }
});

test("Les 25 étagères sont reconnues dans les deux sens et affichées lettre en premier", () => {
  for (const letter of "ABCDE") for (const digit of "12345") {
    const stored = digit + letter;
    assert.equal(shelfCode(letter.toLowerCase() + digit), stored);
    assert.equal(shelfCode(stored), stored);
    assert.equal(formatShelfLocation(stored), letter + digit);
  }
});

test("Saisie, CSV et scan exigent une étagère valide et ignorent le nombre de pages", () => {
  for (const schema of [bookSchema, externalBookSchema]) {
    const book = { titre: "TCP/IP", annee: 2001, isbn: "2100081810", nb_exemplaires: "2", nb_pages: 500 };
    for (const emplacement of [undefined, "", "A0", "F2", "1A2", "Rayon", null]) {
      assert.equal(schema.safeParse({ ...book, emplacement }).success, false);
    }
    const parsed = schema.parse({ ...book, emplacement: "A1" });
    assert.equal(parsed.isbn, "9782100081813");
    assert.equal(parsed.annee, "2001");
    assert.equal(parsed.nb_exemplaires, 2);
    assert.equal(parsed.emplacement, "1A");
    assert.equal("nb_pages" in parsed, false);
  }
});

test("Une réponse plafonnée ne tronque pas l’export", async () => {
  const data = Array.from({ length: 1251 }, (_, id) => ({ id }));
  const rows = await readAllRows(() => ({
    order() { return this; },
    limit() { return this; },
    gt(_key, after) { this.start = after + 1; return this; },
    then(resolve) {
      const start = this.start || 0;
      resolve({ data: data.slice(start, start + 300), count: data.length - start });
    },
  }));
  assert.deepEqual(rows, data);
});
