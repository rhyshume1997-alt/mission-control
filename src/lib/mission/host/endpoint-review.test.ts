import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { createMissionHost } from "./router.ts";

/**
 * Executable permission review. Every API route is probed as an anonymous caller, a viewer, a collector and an operator
 * without the request header. A route that should be operator-only must never answer 2xx to anyone else.
 */
const operatorOnly: [string, string][] = [
  ["POST", "collectors"], ["POST", "collectors/revoke"], ["GET", "admin/backup"], ["POST", "admin/restore"], ["POST", "admin/viewers"],
  ["GET", "ai/state"], ["PUT", "ai/gates"], ["POST", "ai/actions"], ["PUT", "ai/runtimes/workstation"],
  ["GET", "agents/state"], ["PUT", "agents/gates"], ["PUT", "agents/stop"], ["PUT", "agents/mode"], ["POST", "agents/agents"], ["POST", "agents/tasks"], ["POST", "agents/dispatch"], ["POST", "agents/schedule/tick"], ["POST", "agents/handover"], ["POST", "agents/briefing"], ["PUT", "agents/actions/ac-aaaaaaaaaaaa"], ["POST", "agents/runs/r-aaaaaaaaaaaa/handover"], ["PUT", "agents/budgets"],
  ["GET", "business/state"], ["GET", "business/workspaces/rdh/data"], ["PUT", "business/workspaces/rdh/integrations/github"], ["POST", "business/workspaces/rdh/actions"], ["POST", "business/transfer"], ["POST", "business/workspaces/rdh/live/github/connect"], ["POST", "business/workspaces/rdh/live/github/approve"], ["POST", "business/workspaces/rdh/live/github/refresh"], ["POST", "business/workspaces/rdh/live/github/disconnect"],
  ["GET", "commissioning/state"], ["POST", "commissioning/steps/install/signoff"], ["POST", "commissioning/steps/install/revoke"], ["POST", "commissioning/measurements"], ["POST", "commissioning/env"], ["POST", "agents/stop/drill"],
  ["GET", "release/state"], ["POST", "release/commissioning/hardware/approve"], ["POST", "release/commissioning/hardware/prerequisites"], ["POST", "release/commissioning/hardware/revoke"],
  ["GET", "resilience/state"], ["POST", "resilience/backups"], ["POST", "resilience/maintenance"], ["POST", "resilience/incidents"], ["PUT", "resilience/wake/gate"], ["POST", "resilience/wake/plan"], ["POST", "resilience/rotation/operator_password"],
];
const signedIn: [string, string][] = [["GET", "state"], ["GET", "fleet"]];
const collectorOnly: [string, string][] = [["POST", "telemetry"], ["POST", "heartbeat"]];

function fixture() {
  const dataDir = mkdtempSync(join(tmpdir(), "endpoint-review-"));
  const password = "isolated-review-test-pw";
  const host = createMissionHost({ dataDir, operatorEmail: "operator@localhost", operatorPassword: password, previewSession: false, sessionMs: 3_600_000 });
  const raw = (path: string, method: string, headers: Record<string, string> = {}, body = "{}") => host.handle(new Request("http://localhost/api/v1/" + path, { method, headers, body: method === "GET" ? undefined : body }));
  const login = async (email: string, pw: string) => (await raw("auth/login", "POST", { "x-mc-request": "1" }, JSON.stringify({ email, password: pw }))).headers.get("set-cookie")!.split(";")[0]!;
  return { host, raw, login, password, close: () => { host.close(); rmSync(dataDir, { recursive: true, force: true }); } };
}

it("operator-only routes refuse anonymous callers, viewers and collectors, and mutations refuse a missing request header", async () => {
  const f = fixture();
  try {
    const op = await f.login("operator@localhost", f.password);
    const h = { "x-mc-request": "1", cookie: op };
    assert.equal((await f.raw("admin/viewers", "POST", h, JSON.stringify({ email: "viewer@localhost", password: "viewer-password-123" }))).status, 200);
    const viewer = await f.login("viewer@localhost", "viewer-password-123");
    const reg = (await (await f.raw("collectors", "POST", h, JSON.stringify({ name: "c", platform: "ubuntu" }))).json()) as { token: string };
    const callers: Record<string, Record<string, string>> = {
      anonymous: { "x-mc-request": "1" },
      viewer: { "x-mc-request": "1", cookie: viewer },
      collector: { "x-mc-request": "1", authorization: "Bearer " + reg.token },
    };
    let probes = 0;
    for (const [method, path] of operatorOnly) {
      for (const [who, headers] of Object.entries(callers)) {
        const res = await f.raw(path, method, headers);
        probes += 1;
        assert.ok(res.status >= 400 && res.status < 500, `${who} ${method} ${path} answered ${res.status}`);
        assert.equal(res.headers.get("set-cookie"), null, `${who} ${method} ${path} must not set a cookie`);
      }
      if (method !== "GET") {
        const res = await f.raw(path, method, { cookie: op });
        assert.ok(res.status === 403 || res.status === 404 || res.status === 400, `operator without the request header ${method} ${path} answered ${res.status}`);
        assert.notEqual(res.status, 200);
        probes += 1;
      }
    }
    assert.ok(probes > 100, `${probes} probes`);
    // The operator, with the header, reaches the read routes.
    for (const path of ["ai/state", "agents/state", "business/state", "resilience/state"]) assert.equal((await f.raw(path, "GET", h)).status, 200, path);
  } finally { f.close(); }
});

it("signed-in routes refuse anonymous callers and collectors; collector routes refuse sessions and anonymous callers; unknown routes are 404", async () => {
  const f = fixture();
  try {
    const op = await f.login("operator@localhost", f.password);
    const h = { "x-mc-request": "1", cookie: op };
    const reg = (await (await f.raw("collectors", "POST", h, JSON.stringify({ name: "c", platform: "ubuntu" }))).json()) as { token: string };
    for (const [method, path] of signedIn) {
      assert.equal((await f.raw(path, method, { "x-mc-request": "1" })).status, 401, `anonymous ${path}`);
      assert.ok((await f.raw(path, method, { "x-mc-request": "1", authorization: "Bearer " + reg.token })).status >= 400, `collector ${path}`);
      assert.equal((await f.raw(path, method, h)).status, 200, `operator ${path}`);
    }
    for (const [method, path] of collectorOnly) {
      assert.ok((await f.raw(path, method, { "x-mc-request": "1" })).status >= 400, `anonymous ${path}`);
      assert.ok((await f.raw(path, method, { "x-mc-request": "1", cookie: op })).status >= 400, `session ${path} must not be accepted as a collector`);
    }
    for (const path of ["nope", "admin/unknown", "ai/unknown", "agents/unknown", "business/unknown", "resilience/unknown", "../../etc/passwd"]) {
      const res = await f.raw(path, "GET", h);
      assert.ok(res.status === 404 || res.status === 400, `${path} answered ${res.status}`);
    }
    assert.equal((await f.raw("health", "GET")).status, 200, "health is the only public read");
  } finally { f.close(); }
});

it("a revoked collector token stops working immediately, and an expired session is refused", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "endpoint-review-"));
  const clock = { t: Date.UTC(2026, 5, 1, 12) };
  const host = createMissionHost({ dataDir, operatorEmail: "operator@localhost", operatorPassword: "isolated-review-test-pw", previewSession: false, sessionMs: 3_600_000, now: () => clock.t });
  try {
    const raw = (path: string, method: string, headers: Record<string, string>, body = "{}") => host.handle(new Request("http://localhost/api/v1/" + path, { method, headers, body: method === "GET" ? undefined : body }));
    const cookie = (await raw("auth/login", "POST", { "x-mc-request": "1" }, JSON.stringify({ email: "operator@localhost", password: "isolated-review-test-pw" }))).headers.get("set-cookie")!.split(";")[0]!;
    const h = { "x-mc-request": "1", cookie };
    const reg = (await (await raw("collectors", "POST", h, JSON.stringify({ name: "c", platform: "ubuntu" }))).json()) as { token: string; id: string };
    const send = () => raw("heartbeat", "POST", { "x-mc-request": "1", authorization: "Bearer " + reg.token }, JSON.stringify({ collectedAt: clock.t }));
    assert.equal((await send()).status, 200);
    assert.equal((await raw("collectors/revoke", "POST", h, JSON.stringify({ id: reg.id }))).status, 200);
    clock.t += 120_000;
    assert.ok((await send()).status === 401 || (await send()).status === 403, "revoked tokens are refused");
    assert.equal((await raw("resilience/state", "GET", h)).status, 200);
    host.db.prepare("update sessions set expires_at = ?").run(Date.now() - 1);
    assert.equal((await raw("resilience/state", "GET", h)).status, 404, "an expired session is no longer an operator");
  } finally { host.close(); rmSync(dataDir, { recursive: true, force: true }); }
});
