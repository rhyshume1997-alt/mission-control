import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { createMissionHost } from "./router.ts";

async function fixture(over: Record<string, unknown> = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), "release-host-"));
  const password = "isolated-release-test-pw";
  const host = createMissionHost({ dataDir, operatorEmail: "operator@localhost", operatorPassword: password, previewSession: false, sessionMs: 3_600_000, ...over });
  const raw = (path: string, method = "GET", headers: Record<string, string> = {}, body?: object) => host.handle(new Request("http://localhost/api/v1/" + path, { method, headers, body: body ? JSON.stringify(body) : undefined }));
  const cookie = (await raw("auth/login", "POST", { "x-mc-request": "1" }, { email: "operator@localhost", password })).headers.get("set-cookie")!.split(";")[0]!;
  const call = (path: string, method = "GET", body?: object) => raw(path, method, { "x-mc-request": "1", cookie }, body);
  const json = async (res: Response) => (await res.json()) as any;
  return { host, raw, call, json, cookie, close: () => { host.close(); rmSync(dataDir, { recursive: true, force: true }); } };
}
const cap = (s: any, id: string) => s.capabilities.find((c: any) => c.id === id);

it("the register starts honest: nothing is configured or commissioned and unbuilt capabilities are unavailable", async () => {
  const f = await fixture();
  try {
    const s = await f.json(await f.call("release/state"));
    assert.equal(s.count.configured + s.count.commissioned, 0);
    assert.ok(s.count.unavailable >= 5 && s.count.simulated >= 2 && s.count.implemented >= 8);
    assert.match(s.statement, /do not switch anything on/);
    assert.equal(cap(s, "agent-live").state, "unavailable");
    assert.equal(cap(s, "email-live").state, "unavailable");
    assert.equal(cap(s, "business-live").state, "implemented", "built, and off until you connect and approve it");
    assert.equal(cap(s, "hardware").state, "implemented");
    assert.deepEqual(s.readiness.filter((r: any) => !r.done).map((r: any) => r.id), ["collector", "backup", "rehearsal"]);
  } finally { f.close(); }
});

it("commissioning: prerequisites, the capability being switched on by the owner, and the typed confirmation are all required, and approval enables nothing", async () => {
  const f = await fixture({ hardwareGrants: new Set(["11111111-1111-1111-1111-111111111111"]) });
  try {
    const hw = cap(await f.json(await f.call("release/state")), "hardware");
    assert.equal(hw.state, "configured", "the owner's host setting makes it configured, not commissioned");
    const approve = (confirm: string) => f.call("release/commissioning/hardware/approve", "POST", { confirm });
    const early = await approve("COMMISSION hardware");
    assert.equal(early.status, 409);
    assert.match((await f.json(early)).reasons[0], /Prerequisite not reviewed/);
    for (let i = 0; i < hw.prerequisites.length; i++) assert.equal((await f.call("release/commissioning/hardware/prerequisites", "POST", { index: i })).status, 200);
    assert.equal((await f.call("release/commissioning/hardware/prerequisites", "POST", { index: 99 })).status, 400);
    const wrong = await approve("commission hardware");
    assert.equal(wrong.status, 400);
    assert.equal((await f.json(wrong)).expected, "COMMISSION hardware");
    const ok = await f.json(await approve("COMMISSION hardware"));
    assert.deepEqual(ok, { ok: true, enabled: false });
    const after = await f.json(await f.call("release/state"));
    assert.equal(cap(after, "hardware").state, "commissioned");
    assert.equal((await approve("COMMISSION hardware")).status, 409, "approved once");
    assert.equal((await f.call("release/commissioning/hardware/revoke", "POST", {})).status, 200);
    assert.equal(cap(await f.json(await f.call("release/state")), "hardware").state, "configured");
    const audits = f.host.db.prepare("select action from audit_log").all().map((r) => String(r.action));
    assert.ok(["Commissioning refused", "Commissioning approved", "Commissioning revoked", "Commissioning prerequisite reviewed"].every((a) => audits.includes(a)));
  } finally { f.close(); }
});

it("an approval without the capability switched on does not commission it, and non-commissionable capabilities cannot be approved", async () => {
  const f = await fixture();
  try {
    const s = await f.json(await f.call("release/state"));
    const hw = cap(s, "hardware");
    for (let i = 0; i < hw.prerequisites.length; i++) await f.call("release/commissioning/hardware/prerequisites", "POST", { index: i });
    const refused = await f.call("release/commissioning/hardware/approve", "POST", { confirm: "COMMISSION hardware" });
    assert.equal(refused.status, 409);
    assert.match((await f.json(refused)).reasons.join(" "), /not switched on/);
    for (const id of ["agent-live", "email-live", "wake", "tailscale", "profile", "tablet"]) {
      assert.equal((await f.call(`release/commissioning/${id}/approve`, "POST", { confirm: `COMMISSION ${id}` })).status, 404, id);
      assert.equal(cap(await f.json(await f.call("release/state")), id).gate, null, id);
    }
    assert.equal(f.host.db.prepare("select count(*) as n from commissioning_records where kind='approval'").get()!.n, 0);
  } finally { f.close(); }
});

it("readiness reflects real state: a backup and rehearsal complete their steps", async () => {
  const f = await fixture();
  try {
    const b = await f.json(await f.call("resilience/backups", "POST", {}));
    await f.call(`resilience/backups/${b.id}/rehearse`, "POST", {});
    const s = await f.json(await f.call("release/state"));
    const done = Object.fromEntries(s.readiness.map((r: any) => [r.id, r.done]));
    assert.deepEqual([done.backup, done.rehearsal, done.collector], [true, true, false]);
    assert.equal(cap(s, "backups").state, "configured");
  } finally { f.close(); }
});

it("release routes are invisible to viewers, collectors and anonymous callers", async () => {
  const f = await fixture();
  try {
    assert.equal((await f.call("admin/viewers", "POST", { email: "viewer@localhost", password: "viewer-password-123" })).status, 200);
    const v = (await f.raw("auth/login", "POST", { "x-mc-request": "1" }, { email: "viewer@localhost", password: "viewer-password-123" })).headers.get("set-cookie")!.split(";")[0]!;
    for (const [m, p, b] of [["GET", "release/state"], ["POST", "release/commissioning/hardware/approve", { confirm: "x" }], ["POST", "release/commissioning/hardware/revoke", {}]] as const) {
      assert.equal((await f.raw(p, m, { "x-mc-request": "1", cookie: v }, b as object | undefined)).status, 404);
      assert.equal((await f.raw(p, m, { "x-mc-request": "1" }, b as object | undefined)).status, 404);
    }
  } finally { f.close(); }
});
