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
// A secret-shaped value assembled at run time.
const TOKEN = ["ha", "llat", Math.random().toString(36).slice(2), "t".repeat(24)].join("_");
const HOME_IDS = ["home-assistant", "electricity", "solar-battery", "sunshine", "notifications"];
const find = (b: any, id: string) => b.services.find((s: any) => s.id === id);

async function setup(over: Record<string, unknown> = {}, mode: { current: "ok" | "down" | "refused" } = { current: "ok" }) {
  const dir = mkdtempSync(join(tmpdir(), "home-host-"));
  const tokenFile = join(dir, "token");
  writeFileSync(tokenFile, `${TOKEN}\n`, { mode: 0o600 });
  const calls: { method: string; url: string; auth: Record<string, string> }[] = [];
  const homeFetcher = async (spec: RequestSpec, auth: Record<string, string>): Promise<Result> => {
    calls.push({ method: spec.method, url: spec.url, auth });
    if (mode.current === "down") return { ok: false, status: null, code: "unreachable", ms: 1 };
    if (mode.current === "refused") return { ok: false, status: 401, code: "bad_response", ms: 1 };
    return { ok: true, status: 200, json: fx("ha-states.fixture.json"), ms: 1 };
  };
  const clock = { now: Date.parse("2026-12-10T12:00:00.000Z") };
  const password = "isolated-home-test-pw";
  const host = createMissionHost({ dataDir: dir, operatorEmail: "operator@localhost", operatorPassword: password, previewSession: false, sessionMs: 86_400_000, now: () => clock.now, homeFetcher, ...over } as never);
  const login = await host.handle(new Request("http://localhost/api/v1/auth/login", { method: "POST", headers: { "x-mc-request": "1" }, body: JSON.stringify({ email: "operator@localhost", password }) }));
  const cookie = login.headers.get("set-cookie")!.split(";")[0]!;
  const overview = async () => { const r = await host.handle(new Request("http://localhost/api/v1/integrations/overview", { headers: { cookie } })); return { text: await r.clone().text(), body: (await r.json()) as any }; };
  return { overview, calls, clock, tokenFile, dir, close: () => { host.close(); rmSync(dir, { recursive: true, force: true }); } };
}

describe("home integrations in the five-state model", () => {
  it("are all Not configured until real config exists, and no request is made", async () => {
    const f = await setup();
    try {
      const { body } = await f.overview();
      for (const id of HOME_IDS) assert.equal(find(body, id).state, "not_configured", id);
      assert.equal(body.home.configured, false);
      assert.deepEqual(body.home.groups.flatMap((g: any) => g.readings), []);
      assert.equal(body.home.estimateTodayPence, null);
      assert.equal(f.calls.length, 0);
    } finally { f.close(); }
  });

  it("recorded-shape fixture data can never be Connected or Operational, and shows no readings", async () => {
    const f = await setup({ home: { home }, homeFixtureStates: fx("ha-states.fixture.json") });
    try {
      const { body, text } = await f.overview();
      for (const id of ["home-assistant", "electricity", "solar-battery", "sunshine"]) {
        assert.equal(find(body, id).state, "unverified", id);
        assert.equal(find(body, id).source, "fixture");
      }
      assert.equal(body.summary.counts.operational + body.summary.counts.connected, 0);
      assert.deepEqual(body.home.groups.flatMap((g: any) => g.readings), []);
      assert.equal(body.home.estimateTodayPence, null);
      assert.ok(!text.includes("2100"), "no fixture reading is shown");
      assert.equal(f.calls.length, 0, "a fixture never touches the network");
    } finally { f.close(); }
  });

  it("with a real (test-double) Home Assistant: readings are checked, a bad entity degrades only its group, and the token never leaves the server", async () => {
    const dir = mkdtempSync(join(tmpdir(), "home-tok-"));
    const tokenFile = join(dir, "token");
    writeFileSync(tokenFile, `${TOKEN}\n`, { mode: 0o600 });
    const real = await setup({ home: { home, tokenFile } });
    try {
      const { body, text } = await real.overview();
      assert.equal(find(body, "home-assistant").state, "operational");
      assert.equal(find(body, "home-assistant").source, "real");
      assert.equal(find(body, "electricity").state, "operational");
      assert.equal(find(body, "sunshine").state, "operational");
      const solar = find(body, "solar-battery");
      assert.equal(solar.state, "degraded");
      assert.match(solar.reason, /solar today/);
      assert.equal(find(body, "notifications").state, "not_configured");
      const usage = body.home.groups.find((x: any) => x.id === "electricity").readings;
      assert.deepEqual(usage.map((r: any) => [r.id, r.value, r.unit]), [["usage-power", 1250, "W"], ["usage-energy", 8.4, "kWh"]]);
      assert.equal(body.home.estimateTodayPence, 259);
      assert.equal(body.home.tariff.unitRatePencePerKwh, 25.5);
      assert.equal(real.calls.length, 1);
      assert.equal(real.calls[0]!.method, "GET");
      assert.equal(new URL(real.calls[0]!.url).pathname, "/api/states");
      assert.deepEqual(real.calls[0]!.auth, { authorization: `Bearer ${TOKEN}` });
      assert.ok(!text.includes(TOKEN) && !text.includes(tokenFile));
    } finally { real.close(); rmSync(dir, { recursive: true, force: true }); }
  });

  it("a sensor that Home Assistant last changed hours ago is not a fresh check, even when the fetch just succeeded", async () => {
    const dir = mkdtempSync(join(tmpdir(), "home-tok-"));
    const tokenFile = join(dir, "token");
    writeFileSync(tokenFile, `${TOKEN}\n`, { mode: 0o600 });
    const f = await setup({ home: { home, tokenFile } });
    try {
      assert.equal(find((await f.overview()).body, "electricity").state, "operational");
      f.clock.now += 3 * 3_600_000;
      const { body } = await f.overview();
      const e = find(body, "electricity");
      assert.equal(e.state, "degraded");
      assert.match(e.reason, /too old to count as current/);
      const power = body.home.groups.find((x: any) => x.id === "electricity").readings.find((r: any) => r.id === "usage-power");
      assert.equal(power.ok, false);
      assert.equal(power.updatedAt, Date.parse("2026-12-10T11:59:30+00:00"), "the source update time is shown, not the fetch time");
      assert.equal(body.home.estimateTodayPence, null, "no cost is estimated from a stale reading");
    } finally { f.close(); rmSync(dir, { recursive: true, force: true }); }
  });

  it("an unreachable, refusing or token-less Home Assistant is Degraded with a reason, and shows no readings", async () => {
    const dir = mkdtempSync(join(tmpdir(), "home-tok-"));
    const tokenFile = join(dir, "token");
    writeFileSync(tokenFile, `${TOKEN}\n`, { mode: 0o600 });
    const mode = { current: "ok" as "ok" | "down" | "refused" };
    const f = await setup({ home: { home, tokenFile } }, mode);
    try {
      const first = find((await f.overview()).body, "home-assistant");
      assert.equal(first.state, "operational");
      for (const [m, re] of [["down", /could not be reached/], ["refused", /refused the token/]] as const) {
        f.clock.now += 31_000;
        mode.current = m;
        const { body, text } = await f.overview();
        const s = find(body, "home-assistant");
        assert.equal(s.state, "degraded");
        assert.match(s.reason, re);
        assert.equal(s.lastVerifiedAt, first.lastVerifiedAt);
        assert.deepEqual(body.home.groups.flatMap((x: any) => x.readings), []);
        assert.ok(!text.includes(TOKEN));
      }
    } finally { f.close(); rmSync(dir, { recursive: true, force: true }); }
    const missing = await setup({ home: { home, tokenFile: join(tmpdir(), "no-such-token-file") } });
    try {
      const s = find((await missing.overview()).body, "home-assistant");
      assert.equal(s.state, "unverified", "no request reached Home Assistant, so it is unverified, not degraded");
      assert.match(s.reason, /token file is missing/);
      assert.equal(s.lastVerifiedAt, null);
      assert.equal(missing.calls.length, 0);
    } finally { missing.close(); }
  });

  it("loads from environment files, and ignores them in preview and simulation hosts", () => {
    const dir = mkdtempSync(join(tmpdir(), "home-env-"));
    try {
      const cfg = join(dir, "home.json");
      writeFileSync(cfg, JSON.stringify(fx("home-config.fixture.json")));
      const env = { MC_HOME_CONFIG_FILE: cfg, MC_HA_TOKEN_FILE: "/run/secrets/ha" };
      const loaded = loadConfig(env as never).home!;
      assert.equal(loaded.tokenFile, "/run/secrets/ha");
      assert.equal(loaded.home.haUrl, "https://homeassistant.example.test:8123");
      assert.equal(loadConfig({ ...env, MC_PREVIEW_SESSION: "1" } as never).home, undefined);
      assert.equal(loadConfig({ ...env, MC_PLATFORM_SIMULATION: "1" } as never).home, undefined);
      writeFileSync(cfg, JSON.stringify({ ...(fx("home-config.fixture.json") as object), haUrl: "http://homeassistant.local:8123" }));
      assert.throws(() => loadConfig(env as never), /not accepted/);
      writeFileSync(cfg, JSON.stringify({ haUrl: "https://x.example.test", vendorCloud: true }));
      assert.throws(() => loadConfig(env as never), /not a valid home configuration/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe("losing the Home Assistant token invalidates the evidence", () => {
  for (const [name, start] of [["after a successful read", "ok"], ["after a failed read", "refused"]] as const) {
    it(`unverified with the real reason, no new request and no new attempt, ${name}`, async () => {
      const dir = mkdtempSync(join(tmpdir(), "home-lost-"));
      const tokenFile = join(dir, "token");
      writeFileSync(tokenFile, `${TOKEN}\n`, { mode: 0o600 });
      const mode = { current: start as "ok" | "down" | "refused" };
      const f = await setup({ home: { home, tokenFile } }, mode);
      try {
        const first = find((await f.overview()).body, "home-assistant");
        assert.equal(first.state, start === "ok" ? "operational" : "degraded");
        const calls = f.calls.length;
        assert.ok(calls > 0);
        rmSync(tokenFile);
        f.clock.now += 31_000;
        const { body } = await f.overview();
        for (const id of ["home-assistant", "electricity", "solar-battery", "sunshine"]) {
          const s = find(body, id);
          assert.equal(s.state, "unverified", id);
          assert.equal(s.lastVerifiedAt, null, id);
        }
        assert.match(find(body, "home-assistant").reason, /token file is missing/);
        assert.deepEqual(body.home.groups.flatMap((g: any) => g.readings), []);
        assert.equal(f.calls.length, calls, "no request is sent without a token");
      } finally { f.close(); rmSync(dir, { recursive: true, force: true }); }
    });
  }
});
