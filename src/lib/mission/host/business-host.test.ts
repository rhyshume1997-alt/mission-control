import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { createMissionHost } from "./router.ts";

const T0 = Date.UTC(2026, 5, 1, 12);
function fixture() {
  const dataDir = mkdtempSync(join(tmpdir(), "business-host-"));
  const password = "isolated-business-test-pw";
  const host = createMissionHost({ dataDir, operatorEmail: "operator@localhost", operatorPassword: password, previewSession: false, sessionMs: 3_600_000, now: () => T0 });
  let cookie = "";
  const call = (path: string, method = "GET", body?: object, headers: Record<string, string> = {}) =>
    host.handle(new Request("http://localhost/api/v1/" + path, { method, headers: { "x-mc-request": "1", cookie, ...headers }, body: body ? JSON.stringify(body) : undefined }));
  const ready = (async () => { cookie = (await call("auth/login", "POST", { email: "operator@localhost", password })).headers.get("set-cookie")!.split(";")[0]!; })();
  const json = async (res: Response) => (await res.json()) as any;
  const audits = () => host.db.prepare("select workspace_id, adapter, action, outcome, detail from business_audit order by seq").all().map((r) => ({ ...r }) as any);
  return { host, call, json, ready, audits, close: () => { host.close(); rmSync(dataDir, { recursive: true, force: true }); } };
}

it("six workspaces exist, every integration is disabled, and nothing is visible to viewers, collectors or anonymous callers", async () => {
  const f = fixture();
  try {
    await f.ready;
    const s = await f.json(await f.call("business/state"));
    assert.deepEqual(s.workspaces.map((w: any) => w.id).sort(), ["build-ai-here", "clients", "jnr", "marpet", "rdh", "tolra"]);
    assert.ok(s.workspaces.every((w: any) => w.integrations.every((i: any) => i.enabled === false)));
    assert.equal(s.adapters.length, 11);
    assert.match(s.network, /Fixture feeds never contact anything/);
    const data = await f.json(await f.call("business/workspaces/rdh/data"));
    assert.deepEqual(data.feeds, {}, "nothing is shown until an integration is enabled");
    assert.equal(data.unavailable.length, 11);
    assert.equal((await f.call("admin/viewers", "POST", { email: "viewer@localhost", password: "viewer-password-123" })).status, 200);
    const login = await f.host.handle(new Request("http://localhost/api/v1/auth/login", { method: "POST", headers: { "x-mc-request": "1" }, body: JSON.stringify({ email: "viewer@localhost", password: "viewer-password-123" }) }));
    const viewer = login.headers.get("set-cookie")!.split(";")[0]!;
    for (const [method, path, body] of [["GET", "business/state"], ["GET", "business/workspaces/rdh/data"], ["PUT", "business/workspaces/rdh/integrations/github", { enabled: true, scopes: ["pull_requests_read"] }], ["POST", "business/transfer", {}]] as const) {
      const res = await f.host.handle(new Request("http://localhost/api/v1/" + path, { method, headers: { "x-mc-request": "1", cookie: viewer }, body: body ? JSON.stringify(body) : undefined }));
      assert.equal(res.status, 404, `${method} ${path}`);
    }
    assert.equal((await f.host.handle(new Request("http://localhost/api/v1/business/state", { headers: { "x-mc-request": "1" } }))).status, 404);
    const reg = await f.json(await f.call("collectors", "POST", { name: "c", platform: "ubuntu" }));
    assert.equal((await f.host.handle(new Request("http://localhost/api/v1/business/state", { headers: { "x-mc-request": "1", authorization: "Bearer " + reg.token } }))).status, 404);
  } finally { f.close(); }
});

it("enabling an integration is scoped, validated and audited, and only then does its fixture feed appear", async () => {
  const f = fixture();
  try {
    await f.ready;
    const put = (ws: string, adapter: string, body: object) => f.call(`business/workspaces/${ws}/integrations/${adapter}`, "PUT", body);
    assert.equal((await put("rdh", "github", { enabled: true, scopes: [] })).status, 400, "a scope is required");
    assert.equal((await put("rdh", "github", { enabled: true, scopes: ["admin_write"] })).status, 400, "write scopes do not exist");
    assert.equal((await put("rdh", "nope", { enabled: true, scopes: ["x"] })).status, 404);
    assert.equal((await put("nope", "github", { enabled: true, scopes: ["pull_requests_read"] })).status, 404);
    assert.equal((await put("rdh", "github", { enabled: true, scopes: ["pull_requests_read"], extra: 1 })).status, 400);
    assert.equal((await put("rdh", "github", { enabled: true, scopes: ["pull_requests_read", "checks_read"] })).status, 200);
    const data = await f.json(await f.call("business/workspaces/rdh/data"));
    assert.deepEqual(Object.keys(data.feeds).sort(), ["ci", "deployments", "repositories"]);
    assert.equal(data.feeds.repositories.source, "fixture");
    assert.match(data.label, /Fixture data/);
    assert.deepEqual(data.unavailable.includes("revenue"), true);
    const trail = f.audits();
    assert.ok(trail.some((a: any) => a.action.startsWith("integration enabled (fixture feed only)") && a.detail === "scopes: pull_requests_read, checks_read"));
    assert.ok(trail.some((a: any) => a.action === "scope change" && a.outcome === "refused"));
    assert.equal((await put("rdh", "github", { enabled: false, scopes: [] })).status, 200);
    assert.deepEqual((await f.json(await f.call("business/workspaces/rdh/data"))).feeds, {});
  } finally { f.close(); }
});

it("workspace data never leaks across workspaces", async () => {
  const f = fixture();
  try {
    await f.ready;
    await f.call("business/workspaces/rdh/integrations/analytics", "PUT", { enabled: true, scopes: ["reports_read"] });
    const rdh = await f.json(await f.call("business/workspaces/rdh/data"));
    const tolra = await f.json(await f.call("business/workspaces/tolra/data"));
    assert.ok(rdh.feeds.revenue);
    assert.deepEqual(tolra.feeds, {}, "enabling analytics for one workspace does not feed another");
    await f.call("business/workspaces/tolra/integrations/analytics", "PUT", { enabled: true, scopes: ["reports_read"] });
    const tolraNow = await f.json(await f.call("business/workspaces/tolra/data"));
    assert.notDeepEqual(tolraNow.feeds.revenue.rows, rdh.feeds.revenue.rows, "each workspace has its own records");
    assert.equal(JSON.stringify(tolraNow).includes("rdh-"), false);
  } finally { f.close(); }
});

it("every outward action is refused and audited whether or not the integration is enabled; reads are dry-run plans only", async () => {
  const f = fixture();
  try {
    await f.ready;
    const act = (ws: string, adapter: string, action: string) => f.call(`business/workspaces/${ws}/actions`, "POST", { adapter, action });
    for (const [adapter, action] of [["email", "send_email"], ["github", "modify_repository"], ["vercel", "deploy"], ["n8n", "execute_workflow"], ["google_workspace", "write_calendar"], ["supabase", "write_data"]] as const) {
      const res = await act("rdh", adapter, action);
      assert.equal(res.status, 403, `${adapter} ${action}`);
      assert.deepEqual(await f.json(res), { executed: false, error: "not_permitted_in_this_release" });
    }
    await f.call("business/workspaces/rdh/integrations/github", "PUT", { enabled: true, scopes: ["pull_requests_read"] });
    assert.equal((await act("rdh", "github", "modify_repository")).status, 403, "enabling never permits writes");
    assert.equal((await act("rdh", "github", "delete_everything")).status, 400, "unknown actions are not allowed");
    assert.equal((await act("rdh", "vercel", "read")).status, 403, "a disabled integration cannot even plan");
    const plan = await f.json(await act("rdh", "github", "read"));
    assert.equal(plan.executed, false);
    assert.equal(plan.dryRun, true);
    assert.equal(plan.plan.sent, false);
    assert.match(plan.plan.statement, /was not contacted/);
    const refused = f.audits().filter((a: any) => a.outcome === "refused");
    assert.ok(refused.length >= 8);
    assert.equal(JSON.stringify(f.audits()).match(/token|password|secret/i), null, "the trail holds no payload or credential text");
  } finally { f.close(); }
});

it("cross-workspace transfers: credentials never, sensitive data only with the exact typed confirmation, and nothing moves", async () => {
  const f = fixture();
  try {
    await f.ready;
    const transfer = (body: object) => f.call("business/transfer", "POST", body);
    const denied = await transfer({ kind: "credentials", from: "rdh", to: "tolra", confirm: "TRANSFER credentials rdh to tolra" });
    assert.equal(denied.status, 403);
    assert.equal((await f.json(denied)).needs, "never");
    assert.equal((await transfer({ kind: "clients", from: "rdh", to: "jnr" })).status, 403);
    const ok = await f.json(await transfer({ kind: "clients", from: "rdh", to: "jnr", confirm: "TRANSFER clients rdh to jnr" }));
    assert.deepEqual([ok.allowed, ok.moved], [true, false]);
    assert.equal((await transfer({ kind: "clients", from: "rdh", to: "ghost" })).status, 404);
    assert.equal((await transfer({ kind: "x", from: "rdh" })).status, 400);
    assert.ok(f.audits().filter((a: any) => a.action === "transfer decision").length >= 3);
  } finally { f.close(); }
});

it("workspaces can be created and renamed within bounds", async () => {
  const f = fixture();
  try {
    await f.ready;
    assert.equal((await f.call("business/workspaces", "POST", { id: "side-project", name: "Side project" })).status, 201);
    assert.equal((await f.call("business/workspaces", "POST", { id: "side-project", name: "Again" })).status, 409);
    assert.equal((await f.call("business/workspaces", "POST", { id: "Bad Id", name: "x" })).status, 400);
    assert.equal((await f.call("business/workspaces/side-project", "PUT", { name: "Renamed" })).status, 200);
    for (let i = 0; i < 5; i++) await f.call("business/workspaces", "POST", { id: `extra-${i}`, name: `Extra ${i}` });
    assert.equal((await f.call("business/workspaces", "POST", { id: "one-more", name: "One more" })).status, 409, "at most twelve workspaces");
  } finally { f.close(); }
});
