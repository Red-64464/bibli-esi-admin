import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createServer as vite } from "vite";
import config from "../vite.config.js";

test("Le relais local conserve les en-têtes du SDK, refuse une origine tierce et isole les cookies", async t => {
  const events = [];
  const upstream = createServer(async (req, res) => {
    const data = [];
    for await (const chunk of req) data.push(chunk);
    events.push({ path: req.url, headers: req.headers, method: req.method, size: Buffer.concat(data).length });
    res.writeHead(200, { "content-type": "application/json", "set-cookie": "qa=sentinel", "content-range": "0-1/2" });
    res.end("[]");
  });
  await new Promise(resolve => upstream.listen(0, "127.0.0.1", resolve));
  t.after(() => { upstream.closeAllConnections(); upstream.close(); });
  const target = "http://127.0.0.1:" + upstream.address().port;
  const proxy = { ...config.server.proxy["/bibli-api/"], target };
  const instance = await vite({
    configFile: false, publicDir: false, logLevel: "silent",
    server: { host: "127.0.0.1", port: 0, proxy: { "/bibli-api/": proxy }, hmr: false, cors: false },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  t.after(() => instance.close());
  await instance.listen();
  const url = "http://127.0.0.1:" + instance.httpServer.address().port;
  const headers = {
    origin: url, cookie: "fictif", "proxy-authorization": "test", "x-forwarded-for": "192.0.2.1",
    referer: url, apikey: "test", authorization: "Bearer fictif", "x-client-info": "bibli-esi",
    "x-upsert": "false", prefer: "return=representation", range: "0-1", "accept-profile": "public",
  };
  for (const [path, method, body] of [
    ["/rest/v1/bibli_livres", "GET"],
    ["/storage/v1/object/bibli-covers/qa.png", "POST", new Uint8Array(80)],
    ["/auth/v1/token", "POST", "{}"],
    ["/rest/v1/rpc/bibli_resolve_pending", "POST", "{}"],
  ]) {
    const r = await fetch(url + "/bibli-api" + path, { method, headers, body });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("set-cookie"), null);
    assert.equal(r.headers.get("content-range"), "0-1/2");
    await r.text();
    const seen = events.at(-1);
    assert.equal(seen.path, path);
    assert.equal(seen.method, method);
    assert.equal(seen.size, body?.length || 0);
    for (const name of ["cookie", "proxy-authorization", "origin", "x-forwarded-for", "referer"]) {
      assert.equal(seen.headers[name], undefined, name);
    }
    for (const name of ["authorization", "apikey", "x-client-info", "x-upsert", "prefer", "range", "accept-profile"]) {
      assert.equal(seen.headers[name], headers[name], name);
    }
  }
  for (const patch of [{ origin: "https://other.invalid" }, { authorization: "Basic test" }]) {
    const r = await fetch(url + "/bibli-api/rest/v1/bibli_livres", { headers: { ...headers, ...patch } });
    assert.equal(r.status, 404);
    await r.text();
  }
  assert.equal(events.length, 4);
});
