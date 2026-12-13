import { fixtureMode } from "./fixture-mode.ts";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { createMissionHost } from "./router.ts";

const T0 = Date.UTC(2026, 5, 1, 12);
async function fixture(over: Record<string, unknown> = {}, base = "http://localhost", mode: number | null | undefined = process.platform === "win32" ? 0o700 : undefined) {
  const dataDir = mkdtempSync(join(tmpdir(), "commissioning-"));
  const password = "isolated-commissioning-pw";
  const clock = { t: T0 };
  const host = createMissionHost({ dataDir, operatorEmail: "operator@localhost", operatorPassword: password, previewSession: false, sessionMs: 3_600_000, now: () => clock.t, ...over });
  const raw = (path: string, method = "GET", headers: Record<string, string> = {}, body?: object) => host.handle(new Request(`${base}/api/v1/${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined }));
  const login = async (ua = "") => (await raw("auth/login", "POST", { "x-mc-request": "1", ...(ua ? { "user-agent": ua } : {}) }, { email: "operator@localhost", password })).headers.get("set-cookie")!.split(";")[0]!;
  const cookie = await login();
  const call = (path: string, method = "GET", body?: object) => raw(path, method, { "x-mc-request": "1", cookie }, body);
  const json = async (res: Response) => (await res.json()) as any;
  const state = async () => json(await call("commissioning/state"));
  const step = (s: any, id: string) => s.steps.find((x: any) => x.id === id);
  const restore = mode === undefined ? undefined : fixtureMode(dataDir, mode);
  return { host, raw, login, call, json, state, step, clock, close: () => { restore?.(); host.close(); rmSync(dataDir, { recursive: true, force: true }); } };
}

it("a fresh installation verifies only what it can read, waits on everything physical, and offers no sign-off for unverified steps", async () => {
  const f = await fixture();
  try {
    const s = await f.state();
    assert.equal(s.steps.length, 11);
    assert.match(s.statement, /performs no step on any device/);
    assert.equal(f.step(s, "install").evaluation.status, "verified");
    for (const id of ["collectors", "ollama", "hardware", "inference", "agent_task", "backup", "devices", "measurements", "stop_drill"]) assert.equal(f.step(s, id).evaluation.status, "waiting", id);
    assert.equal(f.step(s, "connectivity").evaluation.status, "failing");
    assert.equal(s.complete, false);
    assert.equal(s.signedOff, 0);
    const refused = await f.call("commissioning/steps/collectors/signoff", "POST", { confirm: "SIGN OFF collectors" });
    assert.equal(refused.status, 409);
    assert.equal((await f.json(refused)).error, "not_ready");
  } finally { f.close(); }
});

it("sign-off needs a verified step, the typed phrase and, where the server cannot verify, a typed attestation; it can be revoked and enables nothing", async () => {
  const f = await fixture();
  try {
    assert.equal((await f.call("commissioning/steps/install/signoff", "POST", { confirm: "yes" })).status, 400);
    assert.equal((await f.call("commissioning/steps/install/signoff", "POST", { confirm: "SIGN OFF install", note: "checked\u0007 on the Lenovo" })).status, 200);
    assert.equal((await f.call("commissioning/steps/install/signoff", "POST", { confirm: "SIGN OFF install" })).status, 409, "once only");
    const s = await f.state();
    assert.deepEqual([s.signedOff, f.step(s, "install").signedOff.by, f.step(s, "install").signedOff.note], [1, "operator@localhost", "checked on the Lenovo"]);
    assert.equal((await f.call("commissioning/steps/install/revoke", "POST", {})).status, 200);
    assert.equal((await f.state()).signedOff, 0);
    assert.equal((await f.call("commissioning/steps/nonsense/signoff", "POST", { confirm: "x" })).status, 404);
    const gates = await f.json(await f.call("agents/state"));
    assert.deepEqual(gates.gates, { register: false, schedule: false, execute: false }, "a sign-off never opens a gate");
    const audits = f.host.db.prepare("select action from audit_log").all().map((r) => String(r.action));
    assert.ok(["Commissioning step signed off", "Commissioning sign-off refused", "Commissioning step sign-off revoked"].filter((a) => a !== "Commissioning sign-off refused").every((a) => audits.includes(a)));
  } finally { f.close(); }
});

it("private connectivity is verified from the configured origin and the request itself, and needs the owner's attestation about outside reachability", async () => {
  const f = await fixture({ publicOrigin: "https://mc.example.ts.net" }, "https://mc.example.ts.net");
  try {
    const s = await f.state();
    const c = f.step(s, "connectivity");
    assert.equal(c.evaluation.status, "attest");
    assert.ok(c.evaluation.checks.every((x: any) => x.ok));
    assert.match(c.attestation, /outside my tailnet/);
    const noAttest = await f.call("commissioning/steps/connectivity/signoff", "POST", { confirm: "SIGN OFF connectivity" });
    assert.equal(noAttest.status, 400);
    assert.equal((await f.json(noAttest)).error, "attestation_required");
    assert.equal((await f.call("commissioning/steps/connectivity/signoff", "POST", { confirm: "SIGN OFF connectivity", attested: true })).status, 200);
  } finally { f.close(); }
  const wrong = await fixture({ publicOrigin: "https://mc.example.ts.net" }, "https://other.example.test");
  try {
    const c = wrong.step(await wrong.state(), "connectivity");
    assert.equal(c.evaluation.status, "failing");
    assert.ok(c.evaluation.checks.some((x: any) => x.label === "This request arrived on that origin" && !x.ok), "reaching it by another address is flagged");
  } finally { wrong.close(); }
});

it("iPhone and tablet access is evidenced by recorded sightings, not by the full user agent, and a second sign-in the same day adds nothing", async () => {
  const f = await fixture();
  try {
    assert.equal(f.step(await f.state(), "devices").evaluation.status, "waiting");
    await f.login("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148");
    await f.login("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)");
    await f.login("Mozilla/5.0 (Linux; Android 13; SM-T870) AppleWebKit/537.36 Chrome/120 Safari/537.36");
    const events = f.host.db.prepare("select kind, detail from commissioning_events where kind like 'device_%' order by seq").all().map((r) => ({ ...r }));
    assert.deepEqual(events.map((e: any) => e.kind), ["device_iphone", "device_tablet"]);
    assert.ok(events.every((e: any) => e.detail === "{}"), "no user agent text is stored");
    const d = f.step(await f.state(), "devices");
    assert.equal(d.evaluation.status, "attest");
    assert.ok(d.evaluation.checks.every((c: any) => c.ok));
  } finally { f.close(); }
});

it("the emergency stop drill cancels unfinished work, proves claims are refused and the stop persists, releases cleanly, and records the evidence", async () => {
  const f = await fixture();
  try {
    await f.call("agents/gates", "PUT", { register: true, schedule: true, execute: true });
    await f.call("agents/agents", "POST", { id: "worker", templateId: "ai-skill-developer", name: "Worker" });
    await f.call("agents/budgets", "PUT", { id: "main", dimension: "tokens", limit: 10_000 });
    for (let i = 0; i < 2; i++) await f.call("agents/tasks", "POST", { agentId: "worker", title: `Queued ${i}`, input: "x", budgetId: "main", budget: { tokens: 500 }, route: { providerId: "fixture", modelId: "fixture-model" } });
    assert.equal((await f.call("agents/stop/drill", "POST", { confirm: "nope" })).status, 400);
    const drill = await f.json(await f.call("agents/stop/drill", "POST", { confirm: "RUN STOP DRILL" }));
    assert.equal(drill.passed, true, JSON.stringify(drill));
    assert.deepEqual([drill.persisted, drill.claimRefused, drill.nothingRunning, drill.allAborted, drill.released, drill.cancelled], [true, true, true, true, true, 2]);
    assert.ok(drill.latencyMs < 2000);
    const s = await f.json(await f.call("agents/state"));
    assert.equal(s.control.globalStop.engaged, false, "the drill released the stop");
    assert.deepEqual(s.tasks.map((t: any) => t.state), ["cancelled", "cancelled"]);
    const st = await f.state();
    assert.equal(f.step(st, "stop_drill").evaluation.status, "verified");
    assert.equal((await f.call("commissioning/steps/stop_drill/signoff", "POST", { confirm: "SIGN OFF stop_drill" })).status, 200);
    await f.call("agents/stop", "PUT", { engaged: true, reason: "owner" });
    assert.equal((await f.call("agents/stop/drill", "POST", { confirm: "RUN STOP DRILL" })).status, 409, "a real stop is never overwritten by a drill");
    assert.equal((await f.json(await f.call("agents/state"))).control.globalStop.engaged, true);
    assert.ok(f.host.db.prepare("select action from audit_log").all().some((r) => r.action === "Stop drill passed"));
  } finally { f.close(); }
});

it("measurements are captured as read, recorded, bounded and honest about missing hardware evidence", async () => {
  const f = await fixture();
  try {
    const m = await f.json(await f.call("commissioning/measurements", "POST", {}));
    assert.ok(m.process.rssMiB > 10 && m.process.uptimeSec >= 0);
    assert.ok(m.storage.dbMiB >= 0 && (m.storage.freeGiB === null || m.storage.freeGiB > 0));
    assert.deepEqual(m.hardware, []);
    assert.equal(m.gpuMemory, null);
    assert.equal(m.lastGeneration, null, "no generation has run, so none is reported");
    const s = await f.state();
    assert.equal(s.measurements.length, 1);
    const step = f.step(s, "measurements");
    assert.equal(step.evaluation.status, "failing");
    assert.deepEqual(step.evaluation.checks.map((c: any) => c.ok), [true, false]);
    f.host.db.prepare("insert into commissioning_events(at,kind,detail) values (?,?,?)").run(T0, "measurement", JSON.stringify({ hardware: [{ device: "d", metric: "vramUsed", resource: "gpu0", value: 1 }] }));
    assert.equal(f.step(await f.state(), "measurements").evaluation.status, "verified");
  } finally { f.close(); }
});

it("the environment generator validates input and never returns secrets", async () => {
  const f = await fixture();
  try {
    const id = "11111111-1111-1111-1111-111111111111";
    const ok = await f.json(await f.call("commissioning/env", "POST", { switches: ["hardware", "ai_inspect"], origin: "https://mc.example.ts.net", collectorIds: [id] }));
    assert.equal(ok.ok, true);
    assert.match(ok.text, /MC_HARDWARE_COLLECTORS=11111111/);
    const bad = await f.call("commissioning/env", "POST", { switches: ["agents"], origin: "https://mc.example.ts.net", collectorIds: [] });
    assert.equal(bad.status, 400);
    assert.equal((await f.json(bad)).ok, false);
    assert.equal((await f.call("commissioning/env", "POST", { switches: [], origin: "https://a.test", collectorIds: [], extra: 1 })).status, 400);
  } finally { f.close(); }
});

it("commissioning routes are invisible to viewers, collectors and anonymous callers", async () => {
  const f = await fixture();
  try {
    assert.equal((await f.call("admin/viewers", "POST", { email: "viewer@localhost", password: "viewer-password-123" })).status, 200);
    const v = (await f.raw("auth/login", "POST", { "x-mc-request": "1" }, { email: "viewer@localhost", password: "viewer-password-123" })).headers.get("set-cookie")!.split(";")[0]!;
    for (const [m, p] of [["GET", "commissioning/state"], ["POST", "commissioning/steps/install/signoff"], ["POST", "commissioning/measurements"], ["POST", "commissioning/env"], ["POST", "agents/stop/drill"]] as const) {
      assert.equal((await f.raw(p, m, { "x-mc-request": "1", cookie: v }, m === "POST" ? {} : undefined)).status, 404, p);
      assert.equal((await f.raw(p, m, { "x-mc-request": "1" }, m === "POST" ? {} : undefined)).status, 404, p);
    }
  } finally { f.close(); }
});

it("preserves the installation decision for private, shared and unreadable directories", async () => {
  for (const [mode, status, code] of [[0o700, "verified", 200], [0o750, "failing", 409], [0o707, "failing", 409], [null, "verified", 200]] as const) {
    const f = await fixture({}, "http://localhost", mode);
    try {
      const install = f.step(await f.state(), "install");
      assert.equal(install.evaluation.status, status, String(mode));
      assert.equal(install.canSignOff, code === 200);
      const res = await f.call("commissioning/steps/install/signoff", "POST", { confirm: "SIGN OFF install" });
      assert.equal(res.status, code);
      if (code === 409) assert.equal((await f.json(res)).error, "not_ready");
    } finally { f.close(); }
  }
});
