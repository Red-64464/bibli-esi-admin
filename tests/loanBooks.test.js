import { test } from "node:test";
import assert from "node:assert/strict";
import { bookOptionLabel, createBookMatcher } from "../src/lib/loanBooks.js";

const book = { titre: "TCP/IP", emplacement: "1A", isbn: "2100081810" };

test("les choix de prêt et de réservation affichent la rangée dans le sens A1", () => {
  assert.equal(bookOptionLabel(book), "TCP/IP · A1 · 2100081810");
  assert.equal(bookOptionLabel({ titre: "Livre", emplacement: "B3" }), "Livre · B3");
  assert.equal(bookOptionLabel({ titre: "Livre" }), "Livre");
});

test("les deux écritures d'une même rangée donnent les mêmes prêts", () => {
  for (const q of ["A1", "1A", " a1 "]) {
    const matches = createBookMatcher(q);
    assert.ok(matches(book));
    assert.ok(matches({ emplacement: "A1" }));
    assert.equal(matches({ emplacement: "1B" }), false);
    assert.equal(matches(null), false);
  }
});

test("un ISBN complet retrouve le prêt dans les deux sens, y compris avec X", () => {
  assert.ok(createBookMatcher("978-2-10-008181-3")(book));
  assert.ok(createBookMatcher("0-8044-2957-x")({ isbn: "9780804429573" }));
  assert.equal(createBookMatcher("9780804429573")(book), false);
  assert.equal(createBookMatcher("9782100081814")(book), false);
});

test("le titre et l'ISBN partiels restent recherchables", () => {
  assert.ok(createBookMatcher("tcp")(book));
  assert.ok(createBookMatcher("8181")(book));
  assert.ok(createBookMatcher(" ")(null));
  assert.equal(createBookMatcher("absent")({}), false);
});
