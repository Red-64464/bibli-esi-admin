import test from "node:test";
import assert from "node:assert/strict";
import { importCsvBooks, MAX_CSV_BYTES, MAX_CSV_ROWS } from "../src/lib/bookCsvImport.js";

const book = (titre, auteur = "Borland", isbn = null) => ({ titre, auteur, isbn });
const manuals = [book("Turbo Debugger 2.0"), book("Turbo Pascal 6.0")];
const isbn = "9780306406157";
const owner = "bibliothécaire";

function library(initial = [], options = {}) {
  const state = {
    books: initial.map((b, i) => ({ ...b, id: "ancien-" + i })),
    writes: [], reads: 0,
    profile: { id: owner, role: "librarian", permissions: { livres_voir: true, livres_ajouter: true } },
  };
  state.from = table => {
    if (table === "bibli_profiles") return {
      select() { return this; },
      eq(key, id) { assert.equal(key, "id"); assert.equal(id, owner); return this; },
      async maybeSingle() { return { data: state.profile }; },
    };
    assert.equal(table, "bibli_livres");
    return {
      select(fields, { count }) { assert.equal(count, "exact"); this.fields = fields; return this; },
      order(field) { assert.equal(field, "id"); return this; },
      limit(size) { assert.equal(size, 500); return this; },
      gt(field, after) { assert.equal(field, "id"); this.after = after; return this; },
      in(field, values) { assert.equal(field, "isbn"); this.values = values; return this; },
      then(resolve) {
        state.reads++;
        const found = this.values
          ? state.books.filter(b => this.values.includes(b.isbn))
          : state.books.filter(b => !this.after || b.id > this.after).sort((a, b) => a.id.localeCompare(b.id));
        const count = found.length;
        const data = this.values ? found : found.slice(0, 1);
        resolve(options.read?.(state, { data, count }) ?? { data, count });
      },
      async insert(rows, optionsInsert) {
        assert.equal(optionsInsert.defaultToNull, false);
        state.writes.push(rows);
        if (rows.some(row => state.books.some(b => row.id && row.id === b.id || row.isbn && row.isbn === b.isbn))) {
          return { error: { code: "23505" }, status: 409 };
        }
        state.books.push(...rows.map((row, i) => ({ id: "nouveau-" + i, ...row })));
        return options.afterWrite?.() ?? { status: 201 };
      },
    };
  };
  state.run = (rows, guard = () => {}) => importCsvBooks(state, rows, owner, guard);
  return state;
}

test("les deux manuels réimportés dans l’ordre inverse restent à exemplaire constant", async () => {
  const db = library([...manuals, book("Autre titre", "X", isbn)]);
  await assert.rejects(db.run([book("Autre titre", "X", isbn), ...manuals.toReversed()]), /catalogue.*lignes sans ISBN 3, 4/);
  assert.equal(db.reads, 3);
  assert.equal(db.writes.length, 0);
});

test("lignes sans ISBN en doublon, auteur absent et formule protégée à l’export", async () => {
  const db = library([book("Méthodes d’analyse", "=auteur", isbn)]);
  await assert.rejects(db.run([book("METHODES D'ANALYSE ", "'=auteur")]), /catalogue.*sans ISBN 2/);
  await assert.rejects(db.run([book("méthodes d’analyse", null)]), /catalogue.*sans ISBN/);
  await assert.rejects(db.run([book("Analyse", null), book("analyse", "Nom", isbn)]), /fichier.*sans ISBN/);
  await assert.rejects(db.run([book("Test"), book("TEST")]), /fichier.*sans ISBN 2, 3/);
  await assert.rejects(db.run([book("Test", "X", isbn), book("Autre", "Y", isbn)]), /ISBN dupliqué/);
  assert.equal(db.writes.length, 0);
});

test("titres voisins, même titre avec auteurs distincts et éditions identifiées", async () => {
  const db = library([book("C", "A"), book("C++", "B")]);
  const rows = [book("C++", "A"), book("C#", "A"), book("X", "A", isbn), book("X", "A", "9780201633610")];
  const result = await db.run(rows.map(b => ({ ...b, id: "id-forgé" })));
  assert.deepEqual(result, { inserted: 4, skipped: 0 });
  assert.equal(db.writes.length, 1);
  const [cpp, cs, x, y] = db.writes[0];
  assert.match(cpp.id, /^[a-f0-9]{8}-[a-f0-9]{4}-8[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
  assert.notEqual(cpp.id, cs.id);
  assert(!("id" in x || "id" in y));
});

test("deux soumissions concurrentes et réordonnées ne créent qu’un seul lot", async () => {
  const db = library();
  const results = await Promise.allSettled([
    db.run(manuals),
    db.run([book(" TURBO   PASCAL 6.0 ", "borland"), manuals[0]]),
  ]);
  assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
  assert.match(results.find(r => r.status === "rejected").reason.message, /non confirmé/);
  assert.equal(db.writes.length, 2);
  assert.equal(db.writes[0][0].id, db.writes[1][1].id);
  assert.equal(db.writes[0][1].id, db.writes[1][0].id);
  assert.equal(db.books.length, 2);
});

test("réponse perdue après l’insertion, relecture puis rejeu manuel sans deuxième envoi", async () => {
  for (const fail of [() => ({ status: 0 }), () => { throw new Error("Perte réseau"); }]) {
    const db = library([], { afterWrite: fail });
    await assert.rejects(db.run(manuals), /non confirmé.*catalogue/);
    assert.equal(db.reads, 3);
    await assert.rejects(db.run(manuals), /Doublon possible/);
    assert.equal(db.writes.length, 1);
    assert.equal(db.books.length, 2);
  }
  const db = library([], { afterWrite: () => ({ status: 503 }) });
  await assert.rejects(db.run([book("Test", "X", isbn)]), /fiche existe déjà/);
  assert.equal(db.reads, 2);
  assert.equal(db.writes.length, 1);
});

test("arrêt avant insertion si lecture tronquée, catalogue instable ou compte modifié", async () => {
  const before = [book("Livre 1"), book("Livre 2")];
  for (const read of [
    () => ({ count: null, data: [] }),
    () => ({ count: 1, data: [] }),
    (db, page) => db.reads === 2 ? { ...page, count: 3 } : page,
    (db, page) => db.reads === 2 ? { ...page, data: [db.books[0]] } : page,
  ]) {
    const db = library(before, { read });
    await assert.rejects(db.run(manuals), /Lecture incomplète/);
    assert.equal(db.writes.length, 0);
  }
  const db = library(before);
  await assert.rejects(db.run(manuals, () => { if (db.reads) throw new Error("Session fermée"); }), /Session fermée/);
  assert.equal(db.reads, 1);
  db.profile.permissions.livres_ajouter = false;
  await assert.rejects(db.run(manuals), /droit d’ajouter/);
  db.profile = { role: "super_admin", id: "autre" };
  await assert.rejects(db.run(manuals), /droit d’ajouter/);
  assert.equal(db.writes.length, 0);
});

test("limites du nombre de lignes et de la taille UTF-8 du lot final", async () => {
  const db = library();
  await assert.rejects(db.run(Array(MAX_CSV_ROWS + 1).fill(book("Test"))), /5 000/);
  await assert.rejects(db.run([{ ...book("X"), description: "é".repeat(MAX_CSV_BYTES / 2) }]), /5 Mo/);
  assert.equal(db.writes.length, 0);
});
