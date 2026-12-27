import assert from "node:assert/strict";
import test from "node:test";
import { actor, edge } from "./helpers/edge.mjs";

const isbn = "9782870371381";
const identification = "bibli-book-lookup";

const google = {
  title: "Les algorithmes", authors: ["Ada Exemple"], publishedDate: "1987",
  industryIdentifiers: [{ type: "ISBN_13", identifier: isbn }],
};
const bnf = ({ count = 1, title = google.title, date = "1987", identifier = isbn } = {}) =>
  "<srw:searchRetrieveResponse><srw:numberOfRecords>" + count + "</srw:numberOfRecords>" +
  "<srw:records><srw:record><srw:recordData><dc:title>" + title + "</dc:title>" +
  "<dc:identifier>ISBN " + identifier + "</dc:identifier><dc:date>" + date + "</dc:date>" +
  "<dc:publisher>Éditions Test</dc:publisher></srw:recordData></srw:record></srw:records></srw:searchRetrieveResponse>";

function catalogue({ xml = bnf(), volumes = [google], open = {}, crossref = [] } = {}) {
  return url => {
    switch (url.hostname) {
      case "www.googleapis.com": return Response.json({ items: volumes.map(volumeInfo => ({ volumeInfo })) });
      case "catalogue.bnf.fr": return new Response(xml);
      case "openlibrary.org": return Response.json(open);
      case "api.crossref.org": return Response.json({ message: { items: crossref } });
    }
  };
}

for (const [problem, change] of [
  ["plusieurs notices", { count: 2 }],
  ["deux titres incompatibles", { title: "La musique" }],
  ["deux années incompatibles", { date: "2010" }],
  ["ISBN différent indiqué dans la notice", { identifier: "9782100081813" }],
]) {
  test("ISBN • " + problem + ", demander une vérification sans mélanger ni mémoriser les données", async () => {
    const mock = edge(identification, { provider: catalogue({ xml: bnf(change) }) });
    const result = await mock.send({ isbn });
    assert.equal(result.status, 409);
    assert(!result.body.book);
    assert.equal(mock.calls.length, 4);
    assert.deepEqual(mock.quotas, [{ actor, operation: "lookup" }]);
    assert.deepEqual(mock.writes, []);
  });
}

for (const [source, records] of [
  ["Google", code => ({ volumes: [{ ...google, industryIdentifiers: [
    { type: "ISBN_10", identifier: "2870371381" }, { type: "ISBN_13", identifier: code },
  ] }] })],
  ["Open Library", code => ({ open: { ["ISBN:" + isbn]: {
    title: google.title, identifiers: { isbn_10: ["2870371381"], isbn_13: [code] },
  } } })],
  ["BnF", code => ({ xml: bnf().replace("</dc:identifier>",
    "</dc:identifier><dc:identifier>ISBN " + code + "</dc:identifier>") })],
  ["Crossref", code => ({ crossref: [{ type: "book", title: [google.title], ISBN: ["2870371381", code] }] })],
]) {
  test(source + " • distinguer deux codes équivalents de deux éditions dans une même notice", async () => {
    for (const [code, expected] of [[isbn, 200], ["9782100081813", 409]]) {
      const provider = catalogue({ xml: bnf({ count: 0 }), volumes: [], ...records(code) });
      const mock = edge(identification, { provider, env: { BIBLIESI_OPENAI_API_KEY: undefined } });
      const result = await mock.send({ isbn });
      assert.equal(result.status, expected);
      if (expected === 200) assert.equal(result.body.book.isbn, isbn);
      else assert.deepEqual(mock.writes, []);
    }
  });
}

test("ISBN • reconnaître les variantes 10 et 13 du même livre avant toute recherche externe", async () => {
  const books = [{ id: "ancien-exemplaire", isbn: "2870371381", titre: "Fiche locale", nb_exemplaires: 2 }];
  for (const query of ["2-87037-138-1", isbn]) {
    const mock = edge(identification, { books });
    const result = await mock.send({ query });
    assert.equal(result.status, 200);
    assert.equal(result.body.source, "catalogue");
    assert.equal(result.body.book.id, books[0].id);
    assert.deepEqual([...mock.calls, ...mock.writes], []);
    assert(!mock.reads.some(read => read.service));
  }
});

test("ISBN • la forme à dix chiffres pouvant finir par X retrouve aussi la fiche existante", async () => {
  const books = [{ id: "ancien-exemplaire", isbn: "003078946X", titre: "Fiche locale" }];
  const mock = edge(identification, { books });
  const { status, body } = await mock.send({ query: "0-030-78946-x" });
  assert.equal(status, 200);
  assert.equal(body.book.id, books[0].id);
  assert.equal(body.source, "catalogue");
  assert.deepEqual(mock.calls, []);
});

test("ISBN • une lecture locale en panne doit empêcher la création d’un doublon", async () => {
  const mock = edge(identification, { fail: "bibli_livres.select" });
  assert.equal((await mock.send({ isbn })).status, 503);
  assert.deepEqual([...mock.calls, ...mock.writes], []);
});

test("ISBN • refuser le mauvais chiffre de contrôle et les recherches web sans code", async () => {
  const mock = edge(identification);
  for (const body of [{ isbn: "9782870371380" }, { isbn: "0000000000" }, { mode: "web", query: "titre" }]) {
    assert.equal((await mock.send(body)).status, 400);
  }
  assert.deepEqual([...mock.calls, ...mock.writes], []);
  assert(!mock.quotas.some(q => q.operation === "ai"));
});

const cacheEntry = {
  isbn, found: true, expires_at: "2999-01-01T00:00:00Z", sources: ["BnF"],
  metadata: { isbn, titre: "Notice en cache", lookup_version: 2, confidentiel: "fixture-confidential" },
};

test("cache • accepter la notice fraîche de la même édition et limiter les champs de sortie", async () => {
  const mock = edge(identification, { cache: [cacheEntry] });
  const { status, body } = await mock.send({ isbn });
  assert.equal(status, 200);
  assert.equal(body.source, "cache");
  assert.equal(body.book.titre, cacheEntry.metadata.titre);
  assert.deepEqual([...mock.calls, ...mock.writes], []);
});

test("cache • ignorer les entrées périmées, anciennes ou d'une autre édition et réécrire une notice recoupée", async () => {
  for (const entry of [
    { ...cacheEntry, expires_at: "1990-01-01T00:00:00Z" },
    { ...cacheEntry, metadata: { ...cacheEntry.metadata, lookup_version: undefined } },
    { ...cacheEntry, metadata: { ...cacheEntry.metadata, isbn: "9782100081813" } },
  ]) {
    const mock = edge(identification, { cache: [entry], provider: catalogue() });
    const { status, body } = await mock.send({ isbn });
    assert.equal(status, 200);
    assert.equal(body.source, "catalogues");
    assert.equal(body.book.isbn, isbn);
    assert.equal(body.book.titre, google.title);
    assert.equal(body.book.auteur, "Ada Exemple");
    assert.equal(body.book.editeur, "Éditions Test");
    assert.equal(mock.calls.length, 4);
    assert.equal(mock.writes.length, 1);
    assert.equal(mock.writes[0].operation, "bibli_book_lookup_cache.upsert");
    assert.equal(mock.writes[0].payload.metadata.lookup_version, 2);
  }
});

test("recherche par titre • dédoublonner les deux formes d’ISBN sans mélanger les éditions", async () => {
  const provider = catalogue({ open: { docs: [{ title: google.title, editions: { docs: [{ isbn: ["2870371381"] }] } }] } });
  const mock = edge(identification, { provider });
  const { status, body } = await mock.send({ query: google.title });
  assert.equal(status, 200);
  assert.equal(body.results.length, 1);
  assert.equal(body.results[0].isbn, isbn);
  assert.equal(mock.calls.length, 2);
  assert.deepEqual(mock.writes, []);
});

test("catalogues • deux titres Google différents pour un ISBN ne sont pas un résultat fiable", async () => {
  const provider = catalogue({ volumes: [google, { ...google, title: "La musique" }] });
  const mock = edge(identification, { provider });
  const { status, body } = await mock.send({ isbn });
  assert.equal(status, 409);
  assert(!body.book);
  assert.deepEqual(mock.writes, []);
});

test("catalogues • distinguer panne et absence lorsque l’IA est désactivée", async () => {
  for (const unavailable of [true, false]) {
    const empty = catalogue({ xml: bnf({ count: 0 }), volumes: [] });
    const mock = edge(identification, {
      env: { BIBLIESI_OPENAI_API_KEY: undefined },
      provider: url => unavailable && url.hostname === "www.googleapis.com"
        ? new Response("fixture-confidential", { status: 429 }) : empty(url),
    });
    const result = await mock.send({ isbn });
    assert.equal(result.status, unavailable ? 503 : 404);
    assert.equal(mock.calls.length, 4);
    assert(!mock.calls.some(c => c.url.hostname === "api.openai.com"));
    assert.deepEqual(mock.writes, []);
  }
});

const photo = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const photos = { mode: "photo", images: [photo, photo] };
const web = { mode: "web", isbn };
const aiMessage = fields => ({
  type: "message", content: [{ type: "output_text", text: JSON.stringify(fields) }],
});

test("IA • exiger deux images et contrôler les octets du format indiqué avant tout appel", async () => {
  const mock = edge(identification);
  for (const images of [[photo], [photo, photo.replace("png", "jpeg")], [photo, "texte"]]) {
    assert.equal((await mock.send({ mode: "photo", images })).status, 400);
  }
  assert.deepEqual([...mock.calls, ...mock.writes], []);
  assert(!mock.quotas.some(q => q.operation === "ai"));
});

test("IA • un quota distinct limite les photos et la recherche web avant l’appel payant", async () => {
  for (const body of [photos, web]) {
    const mock = edge(identification, { deny: "ai" });
    assert.equal((await mock.send(body)).status, 429);
    assert.deepEqual(mock.quotas, [{ actor, operation: "lookup" }, { actor, operation: "ai" }]);
    assert.deepEqual([...mock.calls, ...mock.writes], []);
  }
});

test("IA photo • retourner une simple proposition, sans conservation des photos", async () => {
  const suggestion = { titre: google.title, auteur: google.authors[0] };
  const provider = () => Response.json({ output: [aiMessage(suggestion)] });
  const mock = edge(identification, { provider });
  const result = await mock.send(photos);
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, { suggestion });
  assert.equal(mock.calls.length, 1);
  const [{ url, init }] = mock.calls;
  assert.equal(url.href, "https://api.openai.com/v1/responses");
  const request = JSON.parse(init.body);
  assert.equal(request.store, false);
  assert.equal(request.input[0].content.filter(x => x.type === "input_image").length, 2);
  assert.deepEqual(mock.writes, []);
  assert(!JSON.stringify(mock.logs).includes(photo));
});

test("IA web • ne proposer le titre que si une source admise confirme le titre et l’ISBN", async () => {
  const trusted = "https://www.eyrolles.com/Livre/" + isbn;
  for (const confirmed of [false, true]) {
    const provider = url => url.hostname === "api.openai.com" ? Response.json({ output: [
      { type: "web_search_call", action: { sources: [
        { type: "url", url: "https://inconnu.invalid/" + isbn }, { type: "url", url: trusted },
      ] } },
      aiMessage({ titre: google.title, isbn_source: isbn }),
    ] }) : new Response(google.title + " " + (confirmed ? isbn : "9782100081813"));
    const mock = edge(identification, { provider });
    const { body, status } = await mock.send(web);
    assert.equal(status, confirmed ? 200 : 404);
    assert.equal(body.book?.titre, confirmed ? google.title : undefined);
    assert.deepEqual(mock.calls.map(c => c.url.hostname), ["api.openai.com", "www.eyrolles.com"]);
    assert.equal(mock.calls[1].init.redirect, "error");
    assert.deepEqual(mock.writes, []);
  }
});
