import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import type { RequestSpec, Result } from "../business/live/types.ts";
import { homeConfigSchema } from "../integrations/home.ts";
import { loadConfig } from "./config.ts";
import { parseEnergyConfig } from "../energy/config-file.ts";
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
  describe("battery: installed is a fact about configuration, not about the current reading", () => {
    const states = (over: Record<string, unknown>) => (fx("ha-states.fixture.json") as any[]).map((s) => (s.entity_id === "sensor.battery_power" ? { ...s, ...over } : s));
    const get = async (st: unknown, cfg = home) => {
      const f = await setup({}, true, cfg, st);
      try {
        const text = await (await f.get("/api/v1/energy")).text();
        const body = JSON.parse(text);
        return { body, text, node: (id: string) => body.view.nodes.find((n: any) => n.id === id) };
      } finally { f.close(); }
    };
    it("installed with a fresh reading: the battery is shown and the house load is available", async () => {
      const r = await get(fx("ha-states.fixture.json"));
      assert.equal(r.node("battery").name, "Battery");
      assert.equal(r.node("battery").watts.available, true);
      assert.equal(r.node("house").watts.available, true);
      assert.equal(r.node("house").watts.value, 1250 + 2100 - 450);
    });
    it("installed with a stale reading: the battery stays installed with its reason, and the house load is withheld", async () => {
      const r = await get(states({ last_updated: "2026-12-10T10:30:00+00:00" }));
      assert.equal(r.node("battery").name, "Battery", "a stale reading does not make the battery 'not installed'");
      assert.equal(r.node("battery").futureBattery, false);
      assert.equal(r.node("battery").watts.available, false);
      assert.match(r.node("battery").watts.reason, /too old to count as current/);
      assert.equal(r.node("house").watts.available, false, "the house load must not assume the battery contributes 0 W");
      assert.match(r.node("house").watts.reason, /Battery power is not available/);
      assert.equal(r.body.view.battery.installed, true);
    });
    it("installed and genuinely at 0 W: the house load is available", async () => {
      const r = await get(states({ state: "0", last_updated: "2026-12-10T11:55:00+00:00" }));
      assert.equal(r.node("battery").watts.available, true);
      assert.equal(r.node("battery").watts.value, 0);
      assert.equal(r.node("house").watts.available, true);
      assert.equal(r.node("house").watts.value, 1250 + 2100);
    });
    it("only the battery charge is configured (no power entity): the battery is still installed and the house load is withheld with the reason", async () => {
      const { battery, ...entities } = (home as any).entities;
      const { power: _p, ...socOnly } = battery;
      const r = await get(fx("ha-states.fixture.json"), { ...home, entities: { ...entities, battery: socOnly } } as typeof home);
      assert.equal(r.node("battery").name, "Battery");
      assert.equal(r.node("battery").futureBattery, false);
      assert.equal(r.node("battery").watts.available, false);
      assert.equal(r.node("house").watts.available, false);
      assert.match(r.node("house").watts.reason, /Battery power is not available/);
      assert.equal(r.body.view.battery.installed, true);
    });
    it("explicitly not installed (no battery entity configured): a 0 W contribution is allowed", async () => {
      const { battery: _drop, ...entities } = (home as any).entities;
      const r = await get(fx("ha-states.fixture.json"), { ...home, entities } as typeof home);
      assert.equal(r.node("battery").name, "Battery (not installed)");
      assert.equal(r.node("battery").futureBattery, true);
      assert.equal(r.node("house").watts.available, true);
      assert.equal(r.node("house").watts.value, 1250 + 2100);
      assert.equal(r.body.view.battery.installed, false);
    });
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

describe("energy file and /api/v1/energy/recommendations", () => {
  // Invented numbers: nothing here is a real price.
  const file = { standingChargePencePerDay: 10, import: { kind: "timeOfUse", bands: [{ from: "00:00", to: "05:00", pencePerKwh: 6 }, { from: "05:00", to: "24:00", pencePerKwh: 30 }] }, notify: { ntfy: { enabled: true } } };
  const withFile = () => { const r = parseEnergyConfig(file); assert.ok(r.ok); return { energyConfig: r }; };
  it("loads the file from MC_ENERGY_CONFIG_FILE and reports a bad one without using it", () => {
    const dir = mkdtempSync(join(tmpdir(), "energy-file-"));
    const good = join(dir, "good.json"), bad = join(dir, "bad.json");
    writeFileSync(good, JSON.stringify(file));
    writeFileSync(bad, JSON.stringify({ standingChargePencePerDay: 1 }));
    const live = { MC_DATA_DIR: dir } as Record<string, string>;
    assert.equal(loadConfig({ ...live, MC_ENERGY_CONFIG_FILE: good } as NodeJS.ProcessEnv).energyConfig?.ok, true);
    const b = loadConfig({ ...live, MC_ENERGY_CONFIG_FILE: bad } as NodeJS.ProcessEnv).energyConfig;
    assert.ok(b && !b.ok);
    assert.equal(loadConfig({ ...live } as NodeJS.ProcessEnv).energyConfig, undefined);
    rmSync(dir, { recursive: true, force: true });
  });
  it("gives plain advice, a notification preview and never sends", async () => {
    const f = await setup(withFile());
    try {
      const res = await f.get("/api/v1/energy/recommendations");
      assert.equal(res.status, 200);
      const b = (await res.json()) as any;
      assert.equal(b.sent, false);
      assert.match(b.advice.lines[0].text, /^Cheapest 3 hours (tonight|tomorrow): 00:00 to 03:00 \(from your tariff file\)/);
      assert.equal(b.advice.label, "forecast");
      assert.equal(b.ntfyPreview.ok, true);
      assert.ok(!/p per kWh/.test(b.ntfyPreview.message.message));
      assert.equal((await f.get("/api/v1/energy/recommendations", "POST")).status, 405);
    } finally { f.close(); }
  });
  it("the energy page view uses the file's tariff even before Home Assistant exists, and stays Not configured", async () => {
    const f = await setup(withFile());
    try {
      const b = (await (await f.get("/api/v1/energy")).json()) as any;
      assert.equal(b.view.status, "not_configured");
      assert.ok(b.view.advice.lines.length > 0);
      assert.equal(b.view.nodes.every((n: any) => !n.watts.available), true);
    } finally { f.close(); }
  });
  it("reports a bad file and gives no advice", async () => {
    const f = await setup({ energyConfig: { ok: false, error: "The energy file could not be read as JSON." } });
    try {
      const b = (await (await f.get("/api/v1/energy/recommendations")).json()) as any;
      assert.equal(b.advice.lines.length, 0);
      assert.match(b.configError, /could not be read/);
    } finally { f.close(); }
  });
  it("is operator only", async () => {
    const f = await setup(withFile());
    try {
      assert.equal((await f.get("/api/v1/energy/recommendations", "GET", false)).status, 404);
      const viewer = await f.asViewer();
      assert.equal((await viewer("/api/v1/energy/recommendations")).status, 404);
    } finally { f.close(); }
  });
});
