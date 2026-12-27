import assert from "node:assert/strict";
import test from "node:test";
import { actor, edge, origin } from "./helpers/edge.mjs";

for (const [name, operation, limit] of [
  ["bibli-admin", "admin", 16_384],
  ["send-email", "mail", 24_576],
  ["bibli-book-lookup", "lookup", 3_000_000],
]) {
  test(name + " • limiter CORS, la méthode et le type de corps avant tout accès", async () => {
    const mock = edge(name);
    const preflight = await mock.send({}, { method: "OPTIONS" });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get("access-control-allow-origin"), origin);
    assert.equal(preflight.headers.get("vary"), "Origin");
    const refused = await mock.send({}, { headers: { origin: "https://ailleurs.invalid" } });
    assert.equal(refused.status, 403);
    assert.equal(refused.headers.get("access-control-allow-origin"), null);
    assert.equal((await mock.send({}, { method: "GET" })).status, 405);
    assert.equal((await mock.send({}, { headers: { "content-type": "text/plain" } })).status, 415);
    assert.deepEqual([...mock.calls, ...mock.writes, ...mock.reads, ...mock.quotas], []);
  });

  test(name + " • refuser anonyme, session invalide, profil invisible et bibliothécaire sans le droit", async () => {
    for (const [options, headers, status] of [
      [{}, { authorization: "" }, 401],
      [{ invalidSession: true }, {}, 401],
      [{ inactive: true }, {}, 403],
      [{ role: "librarian" }, {}, 403],
      [{ fail: "bibli_profiles.select" }, {}, 403],
    ]) {
      const mock = edge(name, options);
      const result = await mock.send({ action: "delete", role: "super_admin" }, { headers });
      assert.equal(result.status, status);
      assert(!mock.reads.some(read => read.service));
      assert.deepEqual([...mock.calls, ...mock.writes, ...mock.quotas], []);
    }
  });

  test(name + " • rejeter les données invalides et borner aussi les octets reçus sans Content-Length", async () => {
    const mock = edge(name);
    assert.equal((await mock.send([])).status, 400);
    assert.equal((await mock.send({}, { raw: new Uint8Array([0xff]) })).status, 400);
    assert.equal((await mock.send({}, { headers: { "content-length": String(limit + 1) } })).status, 413);
    assert.equal((await mock.send({ x: "é".repeat(limit / 2) })).status, 413);
    assert.deepEqual([...mock.calls, ...mock.writes], []);
  });

  test(name + " • quota dépassé ou indisponible, aucune écriture ni sortie", async () => {
    for (const options of [{ deny: operation }, { quotaOffline: true }]) {
      const mock = edge(name, options);
      const result = await mock.send({ action: "delete", actor: "tiers", isbn: "9782870371381" });
      assert.equal(result.status, 429);
      assert.deepEqual(mock.quotas, [{ actor, operation }]);
      assert.deepEqual([...mock.calls, ...mock.writes], []);
    }
  });
}
