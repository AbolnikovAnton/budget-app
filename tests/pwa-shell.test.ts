import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

test("PWA installs public shell, renders offline, cleans old caches and never intercepts authenticated resources", async () => {
  const origin = "https://budget.example";
  const handlers = new Map<string, (event: any) => void>();
  const stores = new Map<string, Map<string, Response>>();
  const calls: string[] = [];
  let online = true;
  const key = (input: string | Request) => new URL(typeof input === "string" ? input : input.url, origin).href;
  const shell = '<html><script src="/_next/static/app.js"></script><link href="/_next/static/app.css"></html>';
  const source = (await readFile(new URL("../scripts/sw-template.js", import.meta.url), "utf8")).replace(/^import .*?;\n/, "");
  let syncCalls = 0;
  vm.runInNewContext(source, {
    URL, Response, runSync: async () => { syncCalls++; return "ok"; },
    self: { location: { origin }, clients: { claim: async () => {}, matchAll: async () => [] }, addEventListener: (name: string, fn: any) => handlers.set(name, fn) },
    caches: {
      keys: async () => [...stores.keys()], delete: async (name: string) => stores.delete(name),
      open: async (name: string) => {
        if (!stores.has(name)) stores.set(name, new Map());
        const store = stores.get(name)!;
        return { match: async (input: string | Request) => store.get(key(input))?.clone(), put: async (input: string | Request, response: Response) => { store.set(key(input), response.clone()); } };
      }
    },
    fetch: async (input: string | Request) => {
      calls.push(key(input)); if (!online) throw new Error("offline");
      return key(input) === origin + "/" ? new Response(shell, { headers: { "content-type": "text/html" } }) : new Response("static asset");
    }
  });
  async function lifecycle(name: string, extra={}) { let task: Promise<unknown> | undefined; handlers.get(name)!({...extra,waitUntil: (p: Promise<unknown>) => { task = p; }}); await task; }
  const request = (path: string, mode = "navigate", method = "GET") => {
    let response: Promise<Response> | undefined;
    handlers.get("fetch")!({ request: { url: new URL(path, origin).href, method, mode }, respondWith: (p: Promise<Response>) => { response = p; } });
    return response;
  };
  await lifecycle("install");
  assert.deepEqual(new Set(calls), new Set([origin + "/", origin + "/_next/static/app.js", origin + "/_next/static/app.css", origin + "/fonts/manrope-variable.ttf"]));
  stores.set("vmeste-shell-old", new Map()); stores.set("unrelated-cache", new Map());
  await lifecycle("activate");
  assert.equal(stores.has("vmeste-shell-old"), false); assert.equal(stores.has("unrelated-cache"), true);
  online = false;
  assert.equal(await (await request("/")!)!.text(), shell);
  assert.equal(await (await request("/_next/static/app.js", "cors")!)!.text(), "static asset");
  assert.equal(await (await request("/fonts/manrope-variable.ttf", "cors")!)!.text(), "static asset");
  assert.equal(request("/?invite=secret"), undefined);
  assert.equal(request("/api/auth/session", "cors"), undefined);
  assert.equal(request("/api/budget/families", "cors"), undefined);
  assert.equal(request("/api/budget/avatar/user", "cors"), undefined);
  assert.equal(request("/", "navigate", "POST"), undefined);
  await lifecycle("sync",{tag:"vmeste-sync"});
  assert.equal(syncCalls,1);
});
