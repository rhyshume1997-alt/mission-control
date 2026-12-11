import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import type { RequestSpec, Result } from "../business/live/types.ts";
import { homeConfigSchema } from "../integrations/home.ts";
import { createMissionHost } from "./router.ts";

const fx = (n: string): unknown => JSON.parse(readFileSync(new URL(`../integrations/fixtures/${n}`, import.meta.url), "utf8"));
const home = homeConfigSchema.parse(fx("home-config.fixture.json"));
const TOKEN = ["ha", "llat", Math.random().toString(36).slice(2), "t".repeat(24)].join("_");

async function setup(over: Record<string, unknown> = {}, realStates = false) {
  const dir = mkdtempSync(join(tmpdir(), "energy-host-"));
  const tokenFile = join(dir, "token");
  writeFileSync(tokenFile, `${TOKEN}\n`, { mode: 0o600 });
  const homeFetcher = async (_: RequestSpec): Promise<Result> => ({ ok: true, status: 200, json: fx("ha-states.fixture.json"), ms: 1 });
  const password = "isolated-energy-test-pw";
  const host = createMissionHost({ dataDir: dir, operatorEmail: "operator@localhost", operatorPassword: password, previewSession: false, sessionMs: 86_400_000, now: () => Date.parse("2026-12-10T12:00:00.000Z"), homeFetcher, ...(realStates ? { home: { home, tokenFile } } : {}), ...over } as never);
  const login = await host.handle(new Request("http://localhost/api/v1/auth/login", { method: "POST", headers: { "x-mc-request": "1" }, body: JSON.stringify({ email: "operator@localhost", password }) }));
  const cookie = login.headers.get("set-cookie")!.split(";")[0]!;
  const get = (path: string, method = "GET", withCookie = true) => host.handle(new Request(`http://localhost${path}`, { method, headers: withCookie ? { cookie, "x-mc-request": "1" } : {} }));
  return { get, close: () => { host.close(); rmSync(dir, { recursive: true, force: true }); } };
}

describe("GET /api/v1/energy", () => {
  it("is Not configured in production until Home Assistant is set up, with no numbers and no demo", async () => {
    const f = await setup();
    try {
      const body = (await (await f.get("/api/v1/energy")).json()) as any;
      assert.equal(body.view.status, "not_configured");
      assert.ok(body.view.nodes.every((n: any) => !n.watts.available));
      assert.equal(body.demoNotice, null);
      assert.deepEqual(body.ozo.facts, []);
    } finally { f.close(); }
  });
  it("is operator only (404 without a session), GET only (405), and refuses demo outside a preview host", async () => {
    const f = await setup();
    try {
      assert.equal((await f.get("/api/v1/energy", "GET", false)).status, 404);
      assert.equal((await f.get("/api/v1/energy", "POST")).status, 405);
      assert.equal((await f.get("/api/v1/energy?demo=1")).status, 404);
    } finally { f.close(); }
  });
  it("serves the labelled demonstration only when the host allows it, and Ozo gets no facts from it", async () => {
    const f = await setup({ energyDemo: true });
    try {
      const body = (await (await f.get("/api/v1/energy?demo=1")).json()) as any;
      assert.equal(body.view.status, "demo");
      assert.equal(body.view.demo, true);
      assert.match(body.demoNotice, /DEMONSTRATION/);
      assert.deepEqual(body.ozo.facts, []);
      assert.equal((await (await f.get("/api/v1/energy")).json() as any).view.status, "not_configured", "the real route never shows demo data");
    } finally { f.close(); }
  });
  it("with Home Assistant configured and readable, real readings are measured and the token never appears", async () => {
    const f = await setup({}, true);
    try {
      const r = await f.get("/api/v1/energy");
      const text = await r.text();
      assert.ok(!text.includes(TOKEN));
      const body = JSON.parse(text);
      assert.ok(["live", "stale", "unavailable"].includes(body.view.status), body.view.status);
      for (const n of body.view.nodes) if (n.watts.available) assert.ok(["measured", "estimate"].includes(n.watts.label));
    } finally { f.close(); }
  });
});
