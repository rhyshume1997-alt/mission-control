// The service worker is plain browser JavaScript in public/. This runs it in a sandbox with stand-in caches and fetch,
// all hand-written (fixtures, not a real browser), to check what it will and will not cache.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import vm from "node:vm";

const source = readFileSync(fileURLToPath(new URL("../../../../public/kiosk-sw.js", import.meta.url)), "utf8");
const ORIGIN = "https://tablet.example.test";

function boot(respond: (url: string, mode: string) => Promise<Response>) {
  const stores = new Map<string, Map<string, Response>>();
  const cache = (name: string) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const m = stores.get(name)!;
    return { add: async (req: Request) => { m.set(new URL(req.url).pathname, new Response("offline page", { status: 200 })); }, match: async (req: Request | string) => m.get(new URL(typeof req === "string" ? req : req.url, ORIGIN).pathname)?.clone(), put: async (req: Request, res: Response) => { m.set(new URL(req.url).pathname, res); }, keys: async () => [...m.keys()].map((k) => new Request(ORIGIN + k)), delete: async (req: Request) => m.delete(new URL(req.url).pathname) };
  };
  const listeners: Record<string, (e: any) => void> = {};
  const fetches: string[] = [];
  const sandbox: any = {
    self: { location: { origin: ORIGIN }, addEventListener: (t: string, fn: (e: any) => void) => { listeners[t] = fn; }, skipWaiting: async () => {}, clients: { claim: async () => {} } },
    caches: { open: async (n: string) => cache(n), keys: async () => [...stores.keys()], delete: async (n: string) => stores.delete(n), match: async (u: string) => { for (const m of stores.values()) { const h = m.get(u); if (h) return h.clone(); } return undefined; } },
    fetch: async (req: Request) => { fetches.push(new URL(req.url).pathname); return respond(req.url, req.mode); },
    // A real worker resolves a relative address against its own origin.
    Request: class extends Request { constructor(u: RequestInfo | URL, i?: RequestInit) { super(typeof u === "string" ? new URL(u, ORIGIN).href : u, i); } },
    Response, URL,
  };
  vm.runInNewContext(source, sandbox);
  const run = async (path: string, init: { method?: string; mode?: string } = {}) => {
    const request = Object.assign(new Request(ORIGIN + path, { method: init.method ?? "GET" }), {});
    Object.defineProperty(request, "mode", { value: init.mode ?? "no-cors" });
    let responded: Promise<Response> | null = null;
    await listeners.fetch!({ request, respondWith: (p: Promise<Response>) => { responded = p; } });
    return responded ? await (responded as Promise<Response>) : null;
  };
  const install = async () => { let p: Promise<unknown> = Promise.resolve(); await listeners.install!({ waitUntil: (x: Promise<unknown>) => { p = x; } }); await p; };
  return { run, install, stores, fetches };
}
const ok = (headers: Record<string, string> = {}) => { const r = new Response("body", { status: 200, headers }); Object.defineProperty(r, "type", { value: "basic" }); return r; };

test("API requests and non-GET requests are never touched", async () => {
  const sw = boot(async () => ok());
  assert.equal(await sw.run("/api/v1/office/state"), null);
  assert.equal(await sw.run("/assets/kiosk-CYSOIZSm.js", { method: "POST" }), null);
  assert.deepEqual(sw.fetches, []);
});

test("a hashed build file is cached; an unhashed file, a private one and an error are not", async () => {
  let next: Response = ok();
  const sw = boot(async () => next);
  await sw.run("/assets/kiosk-CYSOIZSm.js");
  assert.ok(sw.stores.get("mc-kiosk-assets")?.has("/assets/kiosk-CYSOIZSm.js"));
  assert.equal(await sw.run("/characters/v0.1/manifest.json"), null, "unhashed files are left to the network");
  next = ok({ "cache-control": "private, no-store" });
  await sw.run("/assets/secret-ABCDEFGH.js");
  assert.equal(sw.stores.get("mc-kiosk-assets")?.has("/assets/secret-ABCDEFGH.js"), false);
  next = new Response("nope", { status: 401 });
  await sw.run("/assets/other-ABCDEFGH.js");
  assert.equal(sw.stores.get("mc-kiosk-assets")?.has("/assets/other-ABCDEFGH.js"), false);
});

test("a navigation passes a 401 sign-in page straight through and never caches it", async () => {
  const sw = boot(async () => new Response("sign in", { status: 401 }));
  await sw.install();
  const res = (await sw.run("/kiosk", { mode: "navigate" }))!;
  assert.equal(res.status, 401);
  assert.equal([...sw.stores.values()].some((m) => m.has("/kiosk")), false);
});

test("when the network fails, or a proxy answers 502/503/504, the offline page is shown", async () => {
  let mode: "down" | 502 | 200 = "down";
  const sw = boot(async () => { if (mode === "down") throw new TypeError("network"); return new Response(mode === 200 ? "app" : "bad gateway", { status: mode }); });
  await sw.install();
  assert.equal(await (await sw.run("/kiosk", { mode: "navigate" }))!.text(), "offline page");
  mode = 502;
  assert.equal(await (await sw.run("/kiosk", { mode: "navigate" }))!.text(), "offline page");
  mode = 200;
  assert.equal(await (await sw.run("/kiosk", { mode: "navigate" }))!.text(), "app");
});

test("only the offline page is stored by install, and the cache name carries the version", async () => {
  const sw = boot(async () => ok());
  await sw.install();
  const names = [...sw.stores.keys()];
  assert.equal(names.length, 1);
  assert.match(names[0]!, /^mc-kiosk-shell-\d{4}-\d{2}-\d{2}\.\d+$/);
  assert.deepEqual([...sw.stores.get(names[0]!)!.keys()], ["/kiosk-offline.html"]);
});
