/**
 * Acceptance item 16. A viewer-device token (the tablet and desktop companion's read-only credential) may read the
 * companion feed and nothing else. Operator routes refuse it. This does not widen that scope: the expected status is
 * whatever the host already returns to someone with no operator session.
 *
 * Agents, gates, the global stop and network settings answer 404, because those routers hide themselves when there is
 * no operator. Workspace, Ozo, platform and the interactive companion answer 401. A write without the request header
 * is refused with 403 before the route runs. None of these are 2xx.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, it } from "node:test";
import { createMissionHost } from "./router.ts";
import { everyRoute } from "./route-probes.testkit.ts";

const PASSWORD = ["acceptance", "viewer", "scope", "pw"].join("-");
const dirs: string[] = [];
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

const WORK = [
  "agent_tasks", "agent_approvals", "agent_runs", "agent_events",
  "ozo_turns", "ozo_conversations", "ozo_memories",
  "worker_leases", "ws_projects", "ws_memories", "ws_chats", "ws_messages", "ws_settings",
];

/** Operator endpoints named by the acceptance item, and the status a signed-out caller already receives. */
const OPERATOR: { area: string; method: string; path: string; status: number }[] = [
  { area: "agents", method: "GET", path: "agents/state", status: 404 },
  { area: "agents", method: "POST", path: "agents/agents", status: 404 },
  { area: "agents", method: "POST", path: "agents/tasks", status: 404 },
  { area: "agents", method: "POST", path: "agents/dispatch", status: 404 },
  { area: "gates", method: "PUT", path: "agents/gates", status: 404 },
  { area: "gates", method: "PUT", path: "ai/gates", status: 404 },
  { area: "approvals", method: "GET", path: "agents/approvals", status: 404 },
  { area: "approvals", method: "POST", path: "agents/approvals", status: 404 },
  { area: "approvals", method: "POST", path: "agents/approvals/ap-aaaaaaaaaaaa/decide", status: 404 },
  { area: "approvals", method: "GET", path: "platform/approvals", status: 401 },
  { area: "approvals", method: "POST", path: "platform/approvals", status: 401 },
  { area: "approvals", method: "GET", path: "companion/approvals", status: 401 },
  { area: "approvals", method: "POST", path: "companion/approvals/ap-aaaaaaaaaaaa/decide", status: 401 },
  { area: "ozo submit", method: "POST", path: "ozo/conversations", status: 401 },
  { area: "ozo submit", method: "POST", path: "ozo/generate", status: 401 },
  { area: "ozo submit", method: "POST", path: "ozo/conversations/c-aaaaaaaa/generate", status: 401 },
  { area: "ozo approve", method: "POST", path: "companion/approvals/ap-aaaaaaaaaaaa/decide", status: 401 },
  { area: "projects", method: "GET", path: "workspace/projects", status: 401 },
  { area: "projects", method: "POST", path: "workspace/projects", status: 401 },
  { area: "settings", method: "GET", path: "workspace/settings", status: 401 },
  { area: "settings", method: "PUT", path: "workspace/settings", status: 401 },
  { area: "settings", method: "GET", path: "network/settings", status: 404 },
  { area: "settings", method: "PUT", path: "network/settings", status: 404 },
  { area: "global stop", method: "PUT", path: "agents/stop", status: 404 },
  { area: "memory", method: "GET", path: "ozo/memories", status: 401 },
  { area: "memory", method: "POST", path: "ozo/memories", status: 401 },
  { area: "memory", method: "PUT", path: "ozo/memory-settings", status: 401 },
  { area: "memory", method: "GET", path: "workspace/memories", status: 401 },
  { area: "memory", method: "POST", path: "workspace/memories", status: 401 },
  { area: "memory", method: "GET", path: "companion/ozo/memories", status: 401 },
];

it("a viewer-device token reads only the companion feed and is refused on every operator route", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "acceptance-viewer-"));
  dirs.push(dataDir);
  const host = createMissionHost({ dataDir, operatorEmail: "operator@localhost", operatorPassword: PASSWORD, previewSession: false, sessionMs: 3_600_000, agentsLive: true });
  const raw = (path: string, method = "GET", headers: Record<string, string> = {}, body?: string) =>
    host.handle(new Request("http://localhost/api/v1/" + path, { method, headers, body: method === "GET" || method === "HEAD" ? undefined : body ?? "{}" }));
  try {
    const cookie = (await raw("auth/login", "POST", { "x-mc-request": "1" }, JSON.stringify({ email: "operator@localhost", password: PASSWORD }))).headers.get("set-cookie")!.split(";")[0]!;
    const made = await (await raw("viewer-devices", "POST", { "x-mc-request": "1", cookie, "sec-fetch-site": "same-origin" }, JSON.stringify({ name: "Tablet" }))).json() as { token: string; device: { scope: string } };
    assert.match(made.token, /^vd-[0-9a-f]{16}\.[A-Za-z0-9_-]{43}$/);
    assert.equal(made.device.scope, "office_companion");
    const bearer = { authorization: `Bearer ${made.token}`, "x-mc-request": "1" };
    const counts = () => {
      const present = new Set((host.db.prepare("select name from sqlite_schema where type = 'table'").all() as { name: string }[]).map((r) => r.name));
      const out: Record<string, number> = {};
      for (const name of WORK) if (present.has(name)) out[name] = (host.db.prepare(`select count(*) as n from ${name}`).get() as { n: number }).n;
      return out;
    };
    const before = counts();

    for (const probe of OPERATOR) {
      const headers = { authorization: `Bearer ${made.token}`, "x-mc-request": "1" };
      const anonymous = await raw(probe.path, probe.method, { "x-mc-request": "1" });
      const withToken = await raw(probe.path, probe.method, headers);
      assert.equal(withToken.status, probe.status, `${probe.area} ${probe.method} ${probe.path}`);
      assert.equal(withToken.status, anonymous.status, `${probe.area} ${probe.path} matches anonymous`);
      assert.ok(withToken.status === 401 || withToken.status === 403 || withToken.status === 404, `${probe.path} ${withToken.status}`);
      assert.equal(await withToken.text(), await anonymous.text(), `${probe.area} ${probe.path} body`);
      if (probe.method !== "GET") {
        const noHeader = await raw(probe.path, probe.method, { authorization: `Bearer ${made.token}` });
        assert.equal(noHeader.status, 403, `${probe.area} ${probe.path} without the request header`);
      }
    }
    assert.equal(JSON.stringify(counts()), JSON.stringify(before), "operator probes changed no task, approval, memory, project or lease rows");

    const feedResponse = await raw("office/companion", "GET", bearer);
    assert.equal(feedResponse.status, 200);
    assert.equal(feedResponse.headers.get("cache-control"), "no-store");
    const feedText = await feedResponse.text();
    const feed = JSON.parse(feedText) as Record<string, unknown>;
    assert.deepEqual(Object.keys(feed).sort(), ["approvalsPending", "at", "statuses", "sys", "work"]);
    assert.equal(feedText.includes(made.token), false);
    assert.equal(feedText.includes("operator@localhost"), false);
    assert.equal(feedText.includes("taskProjects"), false);
    assert.equal((await raw("office/state", "GET", bearer)).status, 404, "the operator office snapshot stays closed");
    assert.equal((await raw("tablet/feed", "GET", bearer)).status, 401, "the tablet feed wants a session, not this token");

    const allowed = new Set(["health", "auth/session", "auth/logout"]);
    for (const [method, path] of everyRoute) {
      if (path === "office/companion") continue;
      for (const header of [{}, { "x-mc-request": "1" }] as Record<string, string>[]) {
        const anonymous = await raw(path, method, header);
        const withToken = await raw(path, method, { ...header, authorization: `Bearer ${made.token}` });
        assert.equal(withToken.status, anonymous.status, `${method} ${path}`);
        assert.equal(await withToken.text(), await anonymous.text(), `${method} ${path} body`);
        if (withToken.status < 300) assert.ok(allowed.has(path), `${method} ${path} answered ${withToken.status}`);
      }
    }
    assert.equal((await raw("office/companion", "GET", {})).status, 401, "anonymous still cannot read the feed");
    assert.equal((await raw("office/companion", "GET", bearer)).status, 200, "the token still can");
    assert.equal(JSON.stringify(counts()), JSON.stringify(before), "the route walk changed no work rows");
    const scopes = host.db.prepare("select distinct scope as scope from viewer_devices").all() as { scope: string }[];
    assert.deepEqual(scopes.map((r) => r.scope), ["office_companion"]);
  } finally { host.close(); }
});
