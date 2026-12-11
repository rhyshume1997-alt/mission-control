import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import type { RequestSpec, Result } from "../business/live/types.ts";
import { homeConfigSchema } from "../integrations/home.ts";
import { loadConfig } from "./config.ts";
import { createMissionHost } from "./router.ts";

const fx = (n: string): unknown => JSON.parse(readFileSync(new URL(`../integrations/fixtures/${n}`, import.meta.url), "utf8"));
const home = homeConfigSchema.parse(fx("home-config.fixture.json"));
const TOKEN = ["ha", "llat", Math.random().toString(36).slice(2), "t".repeat(24)].join("_");

async function setup(over: Record<string, unknown> = {}, realStates = false, homeCfg = home, states: unknown = fx("ha-states.fixture.json")) {
  const dir = mkdtempSync(join(tmpdir(), "energy-host-"));
  const tokenFile = join(dir, "token");
  writeFileSync(tokenFile, `${TOKEN}\n`, { mode: 0o600 });
  const homeFetcher = async (_: RequestSpec): Promise<Result> => ({ ok: true, status: 200, json: states, ms: 1 });
  const password = "isolated-energy-test-pw";
  const host = createMissionHost({ dataDir: dir, operatorEmail: "operator@localhost", operatorPassword: password, previewSession: false, sessionMs: 86_400_000, now: () => Date.parse("2026-12-10T12:00:00.000Z"), homeFetcher, ...(realStates ? { home: { home: homeCfg, tokenFile } } : {}), ...over } as never);
  const login = await host.handle(new Request("http://localhost/api/v1/auth/login", { method: "POST", headers: { "x-mc-request": "1" }, body: JSON.stringify({ email: "operator@localhost", password }) }));
  const cookie = login.headers.get("set-cookie")!.split(";")[0]!;
  const asViewer = async () => {
    const created = await host.handle(new Request("http://localhost/api/v1/admin/viewers", { method: "POST", headers: { cookie, "x-mc-request": "1" }, body: JSON.stringify({ email: "viewer@localhost", password: "isolated-viewer-test-pw" }) }));
    assert.equal(created.status, 200);
    const vl = await host.handle(new Request("http://localhost/api/v1/auth/login", { method: "POST", headers: { "x-mc-request": "1" }, body: JSON.stringify({ email: "viewer@localhost", password: "isolated-viewer-test-pw" }) }));
    const vc = vl.headers.get("set-cookie")!.split(";")[0]!;
    return (path: string) => host.handle(new Request(`http://localhost${path}`, { headers: { cookie: vc, "x-mc-request": "1" } }));
  };
  const get = (path: string, method = "GET", withCookie = true) => host.handle(new Request(`http://localhost${path}`, { method, headers: withCookie ? { cookie, "x-mc-request": "1" } : {} }));
  return { get, asViewer, close: () => { host.close(); rmSync(dir, { recursive: true, force: true }); } };
}

describe("MC_ENERGY_DEMO gating (loadConfig)", () => {
  const dir = mkdtempSync(join(tmpdir(), "energy-cfg-"));
  const cfg = (env: Record<string, string>) => loadConfig({ MC_DATA_DIR: dir, ...env } as NodeJS.ProcessEnv).energyDemo;
  it("production: disabled whether the variable is absent or set", () => {
    assert.equal(cfg({ NODE_ENV: "production" }), false);
    assert.equal(cfg({ NODE_ENV: "production", MC_ENERGY_DEMO: "1" }), false);
  });
  it("preview: enabled only when set", () => {
    assert.equal(cfg({ MC_PREVIEW_SESSION: "1", MC_ENERGY_DEMO: "1" }), true);
    assert.equal(cfg({ MC_PREVIEW_SESSION: "1" }), false);
  });
  it("simulation: enabled only when set", () => {
    assert.equal(cfg({ MC_PLATFORM_SIMULATION: "1", MC_ENERGY_DEMO: "1" }), true);
    assert.equal(cfg({ MC_PLATFORM_SIMULATION: "1" }), false);
  });
  it("a plain host with the variable set is still disabled", () => {
    assert.equal(cfg({ MC_ENERGY_DEMO: "1" }), false);
    rmSync(dir, { recursive: true, force: true });
  });
});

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
  it("an authenticated viewer gets 404 on both the real and the demo route", async () => {
    const f = await setup({ energyDemo: true });
    try {
      const viewer = await f.asViewer();
      assert.equal((await viewer("/api/v1/energy")).status, 404);
      assert.equal((await viewer("/api/v1/energy?demo=1")).status, 404);
    } finally { f.close(); }
  });
  it("normalises the battery sign: positive is discharging by default, and a charging-positive sensor is flipped", async () => {
    const base = fx("home-config.fixture.json") as any;
    const withFlag = homeConfigSchema.parse({ ...base, entities: { ...base.entities, battery: { ...base.entities.battery, powerPositiveMeans: "charging" } } });
    const watts = async (cfg: typeof home) => {
      const f = await setup({}, true, cfg);
      try {
        const body = (await (await f.get("/api/v1/energy")).json()) as any;
        return body.view.nodes.find((n: any) => n.id === "battery").watts;
      } finally { f.close(); }
    };
    const plain = await watts(home);
    const flipped = await watts(withFlag);
    assert.equal(plain.available, true);
    assert.equal(plain.value, -450, "the sensor reports -450 W and the default means negative is charging");
    assert.equal(flipped.value, 450, "with powerPositiveMeans charging, the same reading is flipped to +450 W (discharging)");
  });
  it("fresh grid, stale solar, successful fetch: grid is kept, solar is withheld, and the response says why", async () => {
    const states = (fx("ha-states.fixture.json") as any[]).map((s) => (s.entity_id === "sensor.solar_power" ? { ...s, last_updated: "2026-12-10T10:30:00+00:00" } : s));
    const f = await setup({}, true, home, states);
    try {
      const text = await (await f.get("/api/v1/energy")).text();
      const body = JSON.parse(text);
      const node = (id: string) => body.view.nodes.find((n: any) => n.id === id).watts;
      assert.equal(body.view.status, "live");
      assert.equal(node("grid").available, true);
      assert.equal(node("grid").value, 1250);
      assert.equal(node("solar").available, false);
      assert.match(node("solar").reason, /too old to count as current/);
      assert.ok(!text.includes("2100"), "the rejected solar value is never passed on");
      assert.match(body.view.statusText, /withheld/);
      assert.ok(body.ozo.unavailable.some((u: any) => /Solar/.test(u.name) && /too old/.test(u.reason)));
      assert.equal(body.view.nodes.find((n: any) => n.id === "house").watts.available, false, "house load needs solar too");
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
