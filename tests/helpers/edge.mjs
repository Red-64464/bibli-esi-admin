// Exécuter les vrais handlers et leur module partagé sans démarrer Deno.
// Aucune importation du SDK, aucune lecture de .env et aucune sortie réseau.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { Script } from "node:vm";

function source(path) {
  const file = new URL("../../supabase/functions/" + path + ".ts", import.meta.url);
  return stripTypeScriptTypes(readFileSync(file, "utf8"));
}

const shared = source("_shared/bibliesi").replace(/^export /gm, "");
const scripts = new Map();
function handler(name) {
  if (!scripts.has(name)) {
    const code = source(name + "/index")
      .replace(/import\s*\{\s*createClient\s*\}\s*from\s*["']jsr:@supabase\/supabase-js@2["'];?/, "")
      .replace(/import\s*\{([^}]+)\}\s*from\s*["']\.\.\/_shared\/bibliesi\.ts["'];?/,
        (_, names) => "const {" + names.replace(/\s+as\s+/g, ": ") + "} = shared;");
    // Tout nouvel import non simulé fait échouer la compilation.
    scripts.set(name, new Script('"use strict"; const shared = (() => {\n' + shared +
      "\nreturn { allowedOrigin, preflight, readObject, reply, takeQuota }; })();\n" + code,
    { filename: name + "/index.ts" }));
  }
  return scripts.get(name);
}

export const actor = "11111111-1111-4111-8111-111111111111";
export const member = "22222222-2222-4222-8222-222222222222";
export const other = "33333333-3333-4333-8333-333333333333";
export const origin = "https://bibliesi-admin.75.119.140.201.nip.io";
export const student = "lecteur@example.test";
const token = "Bearer fixture-session";
const ok = data => ({ data, error: null });
const failed = { data: null, error: { message: "fixture-confidential" } };

export function edge(name, options = {}) {
  const env = {
    SUPABASE_URL: "https://database.invalid",
    SUPABASE_ANON_KEY: "fixture-anon",
    SUPABASE_SERVICE_ROLE_KEY: "fixture-service",
    RESEND_API_KEY: "fixture-resend",
    FROM_EMAIL: "sender@example.test",
    BIBLIESI_OPENAI_API_KEY: "fixture-ai",
    GOOGLE_BOOKS_API_KEY: "fixture-google",
    ...options.env,
  };
  const tables = {
    bibli_profiles: [
      { id: actor, role: options.role ?? "super_admin", permissions: options.permissions ?? {} },
      { id: member, role: "librarian", email: "member@example.test", username: "Bibliothécaire" },
    ],
    bibli_etudiants: [{ id: "reader", email: student }],
    bibli_livres: options.books ?? [],
    bibli_book_lookup_cache: options.cache ?? [],
  };
  const calls = [], writes = [], reads = [], quotas = [], logs = [], unexpected = [];
  let serve, identified = false;

  function write(operation, payload, id) {
    writes.push(structuredClone({ operation, payload, id }));
    if (options.throwOn === operation) throw new Error("fixture-confidential");
    if ([options.fail].flat().includes(operation)) return failed;
    return ok({ user: { id: "44444444-4444-4444-8444-444444444444" } });
  }

  function createClient(url, key, config) {
    assert.equal(url, env.SUPABASE_URL);
    const service = key === env.SUPABASE_SERVICE_ROLE_KEY;
    if (service) {
      assert(!config.global?.headers?.Authorization);
    } else {
      assert.equal(key, env.SUPABASE_ANON_KEY);
      assert.equal(config.global.headers.Authorization, token);
    }
    const auth = service ? { admin: {
      createUser: async body => write("auth.create", body),
      deleteUser: async id => write("auth.delete", {}, id),
      updateUserById: async (id, body) => write("auth.update", body, id),
    } } : { getUser() {
      identified = !options.invalidSession;
      return ok({ user: identified ? { id: actor } : null });
    } };

    return {
      auth,
      rpc(proc, args) {
        assert.equal(proc, "bibli_take_quota");
        assert(service && identified);
        quotas.push(structuredClone(args));
        if (options.quotaOffline) throw new Error("fixture-confidential");
        return ok(args.operation !== options.deny);
      },
      from(table) {
        assert(identified);
        const read = (rows, single) => {
          reads.push({ table, service });
          if (options.fail === table + ".select") return failed;
          if (!service && (options.inactive || (options.revokeAfterQuota && quotas.length > 0))) return ok(single ? null : []);
          return ok(single ? rows[0] ?? null : rows);
        };
        return {
          select() {
            let rows = tables[table];
            assert(rows, "Table factice inconnue " + table);
            return {
              eq(k, v) { rows = rows.filter(r => r[k] === v); return this; },
              neq(k, v) { rows = rows.filter(r => r[k] !== v); return this; },
              gt(k, v) { rows = rows.filter(r => r[k] > v); return this; },
              in(k, allowed) { rows = rows.filter(r => allowed.includes(r[k])); return this; },
              maybeSingle() { return read(rows, true); },
              limit(n) { return read(rows.slice(0, n), false); },
            };
          },
          insert(body) { return write(table + ".insert", body); },
          upsert(body) { return write(table + ".upsert", body); },
          update(body) {
            return { eq(k, id) { assert.equal(k, "id"); return write(table + ".update", body, id); } };
          },
        };
      },
    };
  }
  const log = (...args) => logs.push(args);
  handler(name).runInNewContext({
    createClient, Deno: { serve(fn) { serve = fn; }, env: { get: key => env[key] } },
    Request, Response, Headers, AbortController, AbortSignal, TextDecoder, URL, atob, setTimeout, clearTimeout,
    console: { warn: log, error: log, log },
    async fetch(input, init) {
      const url = new URL(input);
      calls.push({ url, init });
      const response = await options.provider?.(url, init);
      if (!(response instanceof Response)) {
        unexpected.push(url.hostname);
        throw new Error("Requête sans réponse factice");
      }
      return response;
    },
  });
  async function send(body, { method = "POST", headers = {}, raw } = {}) {
    const request = new Request("https://library.invalid/" + name, {
      method,
      headers: { authorization: token, origin, "content-type": "application/json", ...headers },
      body: method === "POST" ? raw ?? JSON.stringify(body) : undefined,
    });
    const res = await serve(request);
    const text = await res.text();
    assert.deepEqual(unexpected, [], "Appel fournisseur inattendu");
    assert.doesNotMatch(text + JSON.stringify(logs), /fixture-(session|service|resend|ai|google|confidential)/);
    assert.equal(res.headers.get("cache-control"), "no-store");
    return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : null };
  }
  return { send, calls, writes, reads, quotas, logs };
}
