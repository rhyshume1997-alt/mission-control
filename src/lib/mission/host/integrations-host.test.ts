import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import type { RequestSpec, Result } from "../business/live/types.ts";
import { checkN8nRequest } from "../integrations/n8n.ts";
import { loadConfig } from "./config.ts";
import { createMissionHost } from "./router.ts";

const fixture = (name: string): unknown => JSON.parse(readFileSync(new URL(`../integrations/fixtures/${name}`, import.meta.url), "utf8"));
// A secret-shaped value assembled at run time, so no key-like text is committed.
const KEY = ["n8n", "api", Math.random().toString(36).slice(2), "k".repeat(12)].join("_");
const BASE = "http://127.0.0.1:5678";
type Calls = { method: string; url: string; auth: Record<string, string> }[];

function fakeN8n(mode: { current: "ok" | "down" | "refused" | "garbage" | "broad" }) {
  const calls: Calls = [];
  const fetcher = async (spec: RequestSpec, auth: Record<string, string>): Promise<Result> => {
    calls.push({ method: spec.method, url: spec.url, auth });
    const path = new URL(spec.url).pathname;
    if (mode.current === "down") return { ok: false, status: null, code: "unreachable", ms: 1 };
    if (mode.current === "refused") return { ok: false, status: 401, code: "bad_response", ms: 1 };
    if (mode.current === "garbage") return { ok: true, status: 200, json: { html: "<p>login</p>" }, ms: 1 };
    if (path === "/api/v1/workflows") return { ok: true, status: 200, json: fixture("n8n-workflows.json"), ms: 1 };
    if (path === "/api/v1/executions") return { ok: true, status: 200, json: fixture("n8n-executions.json"), ms: 1 };
    if (mode.current === "broad" && path === "/api/v1/tags") return { ok: true, status: 200, json: { data: [] }, ms: 1 };
    return { ok: false, status: 403, code: "bad_response", ms: 1 };
  };
  return { fetcher, calls };
}

async function setup(over: Record<string, unknown> = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), "integrations-host-"));
  const password = "isolated-integrations-test-pw";
  const clock = { now: Date.parse("2026-12-10T12:00:00.000Z") };
  const mode = { current: "ok" as "ok" | "down" | "refused" | "garbage" | "broad" };
  const fake = fakeN8n(mode);
  const host = createMissionHost({ dataDir, operatorEmail: "operator@localhost", operatorPassword: password, previewSession: false, sessionMs: 3_600_000 * 24, now: () => clock.now, ...over, ...(over.n8n === undefined ? {} : { n8nFetcher: fake.fetcher }) } as never);
  const raw = (path: string, method = "GET", headers: Record<string, string> = {}, body?: object) => host.handle(new Request(`http://localhost/api/v1/${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined }));
  const cookie = (await raw("auth/login", "POST", { "x-mc-request": "1" }, { email: "operator@localhost", password })).headers.get("set-cookie")!.split(";")[0]!;
  const call = (path: string, method = "GET") => raw(path, method, { "x-mc-request": "1", cookie });
  const get = async (path: string) => { const r = await call(path); return { status: r.status, text: await r.clone().text(), body: (await r.json()) as any }; };
  const asViewer = async () => {
    const created = await raw("admin/viewers", "POST", { "x-mc-request": "1", cookie }, { email: "viewer@localhost", password: "isolated-viewer-test-pw" });
    assert.equal(created.status, 200);
    const vl = await raw("auth/login", "POST", { "x-mc-request": "1" }, { email: "viewer@localhost", password: "isolated-viewer-test-pw" });
    const vc = vl.headers.get("set-cookie")!.split(";")[0]!;
    return (path: string) => raw(path, "GET", { "x-mc-request": "1", cookie: vc });
  };
  return { host, raw, call, get, asViewer, clock, mode, fake, dir: dataDir, close: () => { host.close(); rmSync(dataDir, { recursive: true, force: true }); } };
}
const service = (body: any, id: string) => body.services.find((s: any) => s.id === id);

describe("integrations routes are operator only", () => {
  it("an authenticated viewer gets 404 with no-store on the overview and the n8n centre", async () => {
    const f = await setup({ n8n: { baseUrl: BASE, apiKey: KEY } });
    try {
      const viewer = await f.asViewer();
      for (const path of ["integrations/overview", "integrations/n8n"]) {
        const r = await viewer(path);
        assert.equal(r.status, 404, path);
        assert.equal(r.headers.get("cache-control"), "no-store", path);
        assert.deepEqual(await r.json(), { error: "not_found" });
      }
      for (const path of ["integrations/overview", "integrations/n8n"]) assert.equal((await f.call(path)).headers.get("cache-control"), "no-store", `operator ${path}`);
    } finally { f.close(); }
  });

  it("refuses anyone who is not signed in, on every route and method", async () => {
    const f = await setup();
    try {
      for (const path of ["integrations/overview", "integrations/n8n", "integrations/other"]) {
        for (const method of ["GET", "POST", "PUT", "DELETE"]) {
          const r = await f.raw(path, method, method === "GET" ? {} : { "x-mc-request": "1" });
          assert.equal(r.status, 404, `${method} ${path}`);
          assert.deepEqual(await r.json(), { error: "not_found" });
        }
      }
      const forged = await f.raw("integrations/overview", "GET", { cookie: "mc_session=not-a-session" });
      assert.equal(forged.status, 404);
    } finally { f.close(); }
  });

  it("accepts only GET from the operator and has no route that writes", async () => {
    const f = await setup();
    try {
      for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
        const r = await f.call("integrations/overview", method);
        assert.equal(r.status, 405, method);
        assert.equal(r.headers.get("allow"), "GET");
      }
      assert.equal((await f.call("integrations/nothing")).status, 404);
    } finally { f.close(); }
  });

  it("decides every state itself: a state or source sent by the client changes nothing", async () => {
    const f = await setup();
    try {
      const plain = (await f.get("integrations/overview")).body;
      const sneaky = (await f.get("integrations/overview?state=operational&provenance=real&simulated=0&n8n=ok")).body;
      assert.deepEqual({ ...sneaky, at: 0 }, { ...plain, at: 0 });
      assert.equal(service(sneaky, "n8n").state, "not_configured");
    } finally { f.close(); }
  });
});

describe("overview with nothing set up", () => {
  it("says plainly that each source is not configured and shows no invented data", async () => {
    const f = await setup();
    try {
      const { body } = await f.get("integrations/overview");
      assert.equal(service(body, "n8n").state, "not_configured");
      assert.equal(service(body, "uptime-kuma").state, "not_configured");
      assert.equal(body.summary.counts.operational, 0);
      assert.equal(body.summary.counts.connected, 0);
      assert.equal(body.automation.configured, false);
      assert.equal(body.automation.summary, null);
      assert.equal(body.approvals.pending, 0);
      assert.deepEqual(body.demonstration, []);
      assert.equal(body.infrastructure.monitoring.status, "not_connected");
      assert.equal(f.fake.calls.length, 0, "no n8n request without configuration");
    } finally { f.close(); }
  });
});

describe("n8n through the host", () => {
  it("is operational only after real, validated reads, sends only allowlisted GETs, and never returns the key", async () => {
    const f = await setup({ n8n: { baseUrl: BASE, apiKey: KEY } });
    try {
      const { body, text } = await f.get("integrations/overview");
      const n8n = service(body, "n8n");
      assert.equal(n8n.state, "operational");
      assert.equal(n8n.source, "real");
      assert.equal(body.automation.summary.workflows, 4);
      assert.equal(body.automation.summary.needsIntervention, 2);
      assert.deepEqual(body.automation.needsAttention.map((w: any) => w.id).sort(), ["wf1", "wf3"]);
      assert.equal(body.automation.keyScope.scope, "unknown");
      assert.match(body.automation.keyScope.reason, /Confirm in n8n/);
      assert.ok(f.fake.calls.length >= 2);
      for (const c of f.fake.calls) {
        assert.equal(c.method, "GET");
        assert.equal(checkN8nRequest(BASE, c.method, c.url).ok, true, c.url);
        assert.equal(c.auth["x-n8n-api-key"], KEY);
        assert.deepEqual(Object.keys(c.auth), ["x-n8n-api-key"]);
      }
      assert.ok(!text.includes(KEY), "the key is never in a response");
      const detail = await f.get("integrations/n8n");
      assert.ok(!detail.text.includes(KEY));
      assert.equal(detail.body.view.failures.length, 3);
      assert.equal(detail.body.service.state, "operational");
    } finally { f.close(); }
  });

  it("reads from a key file and refuses to run on a missing or empty one", async () => {
    const f = await setup();
    f.close();
    const dir = mkdtempSync(join(tmpdir(), "n8n-key-"));
    try {
      const file = join(dir, "key");
      writeFileSync(file, `${KEY}\n`, { mode: 0o600 });
      const ok = await setup({ n8n: { baseUrl: BASE, apiKeyFile: file } });
      try { assert.equal(service((await ok.get("integrations/overview")).body, "n8n").state, "operational"); assert.equal(ok.fake.calls[0]!.auth["x-n8n-api-key"], KEY); } finally { ok.close(); }
      writeFileSync(file, "\n");
      const empty = await setup({ n8n: { baseUrl: BASE, apiKeyFile: file } });
      try {
        const { body, text } = await empty.get("integrations/overview");
        assert.equal(service(body, "n8n").state, "unverified", "no request reached n8n, so it is unverified, not degraded");
        assert.match(service(body, "n8n").reason, /does not hold a key/);
        assert.equal(empty.fake.calls.length, 0);
        assert.ok(!text.includes(file), "no path in the answer");
      } finally { empty.close(); }
      const missing = await setup({ n8n: { baseUrl: BASE, apiKeyFile: join(dir, "nope") } });
      try { const s = service((await missing.get("integrations/overview")).body, "n8n"); assert.equal(s.state, "unverified"); assert.match(s.reason, /missing/); assert.equal(s.lastVerifiedAt, null); assert.equal(missing.fake.calls.length, 0); } finally { missing.close(); }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("maps unreachable, refused and invalid answers to Degraded, with the reason, and keeps the last verified time", async () => {
    const f = await setup({ n8n: { baseUrl: BASE, apiKey: KEY } });
    try {
      const first = service((await f.get("integrations/overview")).body, "n8n");
      assert.equal(first.state, "operational");
      const verified = first.lastVerifiedAt;
      assert.equal(verified, f.clock.now);
      for (const [mode, reason] of [["down", /could not be reached/], ["refused", /refused the API key/], ["garbage", /shape n8n documents/]] as const) {
        f.clock.now += 31_000;
        f.mode.current = mode;
        const { body, text } = await f.get("integrations/overview");
        const s = service(body, "n8n");
        assert.equal(s.state, "degraded", mode);
        assert.match(s.reason, reason, mode);
        assert.equal(s.lastVerifiedAt, verified, `${mode} keeps the last good time`);
        assert.equal(body.automation.summary, null, "no stale figures shown as current");
        assert.ok(!text.includes(KEY));
      }
      f.clock.now += 31_000;
      f.mode.current = "ok";
      assert.equal(service((await f.get("integrations/overview")).body, "n8n").state, "operational", "recovers on a later good read");
    } finally { f.close(); }
  });

  it("serves a recent read from cache instead of asking n8n again", async () => {
    const f = await setup({ n8n: { baseUrl: BASE, apiKey: KEY } });
    try {
      await f.get("integrations/overview");
      const n = f.fake.calls.length;
      f.clock.now += 5_000;
      await f.get("integrations/overview");
      await f.get("integrations/n8n");
      assert.equal(f.fake.calls.length, n);
    } finally { f.close(); }
  });

  it("only ever requests the workflow and execution lists, never users, variables or other endpoints", async () => {
    const f = await setup({ n8n: { baseUrl: BASE, apiKey: KEY } });
    try {
      await f.get("integrations/overview");
      const paths = new Set(f.fake.calls.map((c) => new URL(c.url).pathname));
      assert.deepEqual([...paths].sort(), ["/api/v1/executions", "/api/v1/workflows"]);
    } finally { f.close(); }
  });

  it("takes its address and key only from the environment, and ignores them in preview and simulation hosts", () => {
    const env = { MC_N8N_URL: "https://n8n.example.test:5443/", MC_N8N_API_KEY: KEY };
    assert.deepEqual(loadConfig(env as never).n8n, { baseUrl: "https://n8n.example.test:5443", apiKey: KEY });
    assert.deepEqual(loadConfig({ ...env, MC_N8N_API_KEY_FILE: "/run/secrets/n8n" } as never).n8n, { baseUrl: "https://n8n.example.test:5443", apiKeyFile: "/run/secrets/n8n" }, "a file wins over the environment value");
    assert.equal(loadConfig({ ...env, MC_PREVIEW_SESSION: "1" } as never).n8n, undefined);
    assert.equal(loadConfig({ ...env, MC_PLATFORM_SIMULATION: "1" } as never).n8n, undefined);
    assert.equal(loadConfig({} as never).n8n, undefined);
    assert.throws(() => loadConfig({ MC_N8N_URL: "https://user:pw@n8n.example.test/" } as never), /credentials in url/ as never);
    assert.throws(() => loadConfig({ MC_N8N_URL: "http://n8n.example.test:5678" } as never), /not accepted/);
  });
});

describe("losing the n8n key invalidates the evidence", () => {
  for (const [name, start] of [["after a successful read", "ok"], ["after a failed read", "refused"]] as const) {
    it(`unverified with the real reason, no new request and no new attempt, ${name}`, async () => {
      const dir = mkdtempSync(join(tmpdir(), "n8n-lost-"));
      const file = join(dir, "key");
      writeFileSync(file, `${KEY}\n`, { mode: 0o600 });
      const f = await setup({ n8n: { baseUrl: BASE, apiKeyFile: file } });
      f.mode.current = start;
      try {
        const first = service((await f.get("integrations/overview")).body, "n8n");
        assert.equal(first.state, start === "ok" ? "operational" : "degraded");
        const calls = f.fake.calls.length;
        assert.ok(calls > 0);
        rmSync(file);
        f.clock.now += 31_000;
        const after = service((await f.get("integrations/overview")).body, "n8n");
        assert.equal(after.state, "unverified", "a removed key never leaves it looking healthy");
        assert.match(after.reason, /API key file is missing/);
        assert.equal(after.lastVerifiedAt, null, "the old success time must not make the current state look verified");
        assert.equal(f.fake.calls.length, calls, "no request is sent without a key");
        f.clock.now += 31_000;
        assert.equal(service((await f.get("integrations/overview")).body, "n8n").state, "unverified");
        assert.equal(f.fake.calls.length, calls);
      } finally { f.close(); rmSync(dir, { recursive: true, force: true }); }
    });
  }
});
