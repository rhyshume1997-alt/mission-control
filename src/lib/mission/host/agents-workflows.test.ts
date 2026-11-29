import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import type { RequestSpec, Result } from "../business/live/types.ts";
import { createMissionHost } from "./router.ts";

const T0 = Date.UTC(2026, 5, 1, 12);
const goodPage = `<!doctype html><html lang="en"><head><title>Harbour Plumbing | Emergency plumbers in Leeds</title><meta name="description" content="Family-run plumbers covering Leeds with 24 hour call-outs, boiler repair and bathroom fitting. Free quotes."><meta name="viewport" content="width=device-width"><link rel="canonical" href="https://harbour.example.test/"></head><body><h1>Leeds plumbers</h1><a href="/contact">Contact</a><a href="/pricing">Pricing</a><p>${"We repair boilers and fit bathrooms across Leeds. ".repeat(20)}</p></body></html>`;
const weakPage = `<html><body><p>Hi</p><footer>Copyright 2019 Old Co</footer></body></html>`;
const b64 = (s: string) => ({ content: Buffer.from(s).toString("base64"), encoding: "base64" });

async function fixture() {
  const dataDir = mkdtempSync(join(tmpdir(), "workflows-"));
  const secrets = join(dataDir, "integration-secrets");
  mkdirSync(secrets, { mode: 0o700 });
  const calls: { url: string; page: boolean }[] = [];
  const clock = { t: T0 };
  const fetcher = async (spec: RequestSpec): Promise<Result> => {
    calls.push({ url: spec.url, page: Boolean(spec.page) });
    const u = new URL(spec.url);
    const ok = (json: unknown, status = 200): Result => ({ ok: true, status, json, ms: 200, sslDaysLeft: 60 });
    if (spec.page) {
      if (u.hostname === "harbour.example.test") return ok({ headers: { "strict-transport-security": "max-age=1", "x-content-type-options": "nosniff", "content-security-policy": "default-src 'self'" }, body: goodPage, truncated: false });
      if (u.hostname === "old.example.test") return ok({ headers: {}, body: weakPage, truncated: false });
      if (u.hostname === "www.harbour.example.test") return ok({ headers: { location: "https://elsewhere.example.test/" }, body: "", truncated: false }, 301);
      return ok({ headers: {}, body: "", truncated: false }, 404);
    }
    if (u.pathname === "/repos/octo/app/readme") return ok(b64("# App\nA tool."));
    if (u.pathname === "/repos/octo/app/contents/package.json") return ok(b64(JSON.stringify({ name: "app", scripts: { build: "x", test: "y" } })));
    if (u.pathname === "/repos/octo/app/contents/") return ok([{ name: "README.md" }, { name: "package.json" }, { name: "src" }]);
    if (u.pathname === "/repos/octo/app") return ok({ default_branch: "main", pushed_at: new Date(clock.t - 86_400_000).toISOString() });
    if (u.pathname === "/repos/octo/app/pulls") return ok(Array.from({ length: 6 }, (_, i) => ({ number: i })));
    if (u.pathname.endsWith("/check-runs")) return ok({ check_runs: [{ status: "completed", conclusion: "failure" }] });
    if (u.pathname.endsWith("/actions/runs")) return ok({ workflow_runs: [{ name: "CI", status: "completed", conclusion: "failure", head_branch: "main", created_at: new Date(clock.t - 600_000).toISOString() }] });
    return { ok: false, status: 404, code: "bad_response", ms: 5 };
  };
  const password = "isolated-workflows-test-pw";
  const host = createMissionHost({ dataDir, operatorEmail: "operator@localhost", operatorPassword: password, previewSession: false, sessionMs: 3_600_000, now: () => clock.t, businessLive: true, integrationSecretDir: secrets, businessFetcher: fetcher });
  const raw = (path: string, method = "GET", headers: Record<string, string> = {}, body?: object) => host.handle(new Request("http://localhost/api/v1/" + path, { method, headers, body: body ? JSON.stringify(body) : undefined }));
  const cookie = (await raw("auth/login", "POST", { "x-mc-request": "1" }, { email: "operator@localhost", password })).headers.get("set-cookie")!.split(";")[0]!;
  const call = (path: string, method = "GET", body?: object) => raw(path, method, { "x-mc-request": "1", cookie }, body);
  const json = async (res: Response) => (await res.json()) as any;
  const secret = (ws: string, adapter: string, text: string) => { const f = join(secrets, `${ws}.${adapter}`); writeFileSync(f, text); chmodSync(f, 0o600); };
  const approveLive = async (ws: string, adapter: string, scopes: string[], config: object) => {
    await call(`business/workspaces/${ws}/integrations/${adapter}`, "PUT", { enabled: true, scopes });
    const c = await call(`business/workspaces/${ws}/live/${adapter}/connect`, "POST", { config });
    assert.equal(c.status, 200, JSON.stringify(await c.clone().json()));
    assert.equal((await call(`business/workspaces/${ws}/live/${adapter}/approve`, "POST", { confirm: `CONNECT ${adapter} ${ws}` })).status, 200);
  };
  const setup = async (templateId: string, id = "worker") => {
    await call("agents/gates", "PUT", { register: true, schedule: true, execute: true });
    await call("agents/agents", "POST", { id, templateId, name: "Worker" });
  };
  const task = (agentId: string, params: object, over: object = {}) => call("agents/tasks", "POST", { agentId, title: "Workflow task", input: "", budgetId: "main", budget: {}, route: { providerId: "workflow", modelId: "deterministic-workflow" }, params, ...over });
  const run = async (id: string) => { await call("agents/dispatch", "POST", {}); return (await json(await call("agents/state"))).tasks.find((t: any) => t.id === id); };
  return { host, call, json, secret, approveLive, setup, task, run, calls, clock, close: () => { host.close(); rmSync(dataDir, { recursive: true, force: true }); } };
}

it("a website audit gathers approved pages and stores a cited report with persistent, decidable actions", async () => {
  const f = await fixture();
  try {
    await f.setup("website-audit-specialist");
    await f.approveLive("rdh", "public_web", ["public_pages_read"], { hosts: ["harbour.example.test", "old.example.test"] });
    const t = await f.json(await f.task("worker", { workspace: "rdh", urls: ["https://harbour.example.test/", "https://old.example.test/"] }));
    const done = await f.run(t.id);
    assert.equal(done.state, "succeeded", done.note);
    assert.deepEqual(f.calls.map((c) => c.page), [true, true]);
    const s = await f.json(await f.call("agents/state"));
    const r = s.runs[0];
    assert.equal(r.providerId, "workflow");
    assert.match(r.output, /^# Website audit: harbour\.example\.test, old\.example\.test/);
    assert.match(r.output, /## Recommended actions\n1\. \*\*Do first|## Recommended actions\n1\. \*\*Soon/);
    assert.match(r.output, /old\.example\.test \(triage score/);
    assert.match(r.costBasis, /no model, no API charge/);
    assert.ok(s.actions.length >= 4 && s.actions.every((a: any) => a.state === "proposed" && a.evidence));
    assert.ok(s.actions.every((a: any) => a.runId === r.id));
    const first = s.actions[0];
    assert.equal((await f.call(`agents/actions/${first.id}`, "PUT", { state: "accepted", note: "will do" })).status, 200);
    assert.equal((await f.call(`agents/actions/${first.id}`, "PUT", { state: "proposed" })).status, 400);
    assert.equal((await f.call("agents/actions/ac-nope", "PUT", { state: "done" })).status, 404);
    assert.equal((await f.json(await f.call("agents/state"))).actions.find((a: any) => a.id === first.id).state, "accepted");
    const audited = f.host.db.prepare("select detail, outcome from business_audit where action='external read'").all();
    assert.equal(audited.length, 2);
    assert.ok(audited.every((a) => String(a.detail).startsWith("harbour.example.test/") || String(a.detail).startsWith("old.example.test/")));
  } finally { f.close(); }
});

it("nothing is fetched until public web access is approved for the workspace and the exact hostnames, and the task says why it is blocked", async () => {
  const f = await fixture();
  try {
    await f.setup("website-audit-specialist");
    const t = await f.json(await f.task("worker", { workspace: "rdh", urls: ["https://harbour.example.test/"] }));
    const blocked = await f.run(t.id);
    assert.equal(blocked.state, "blocked");
    assert.match(blocked.note, /public web access is not connected and approved for this workspace/);
    await f.approveLive("rdh", "public_web", ["public_pages_read"], { hosts: ["other.example.test"] });
    await f.call(`agents/tasks/${t.id}/requeue`, "POST", {});
    const wrongHost = await f.run(t.id);
    assert.match(wrongHost.note, /harbour\.example\.test is not on the approved public web list/);
    assert.equal(f.calls.length, 0, "no request was made to an unapproved host");
    // Another workspace cannot borrow rdh's approval.
    const other = await f.json(await f.task("worker", { workspace: "tolra", urls: ["https://other.example.test/"] }));
    assert.match((await f.run(other.id)).note, /not connected and approved for this workspace/);
  } finally { f.close(); }
});

it("task parameters are validated per workflow, and templates without a workflow accept none", async () => {
  const f = await fixture();
  try {
    await f.setup("website-audit-specialist");
    for (const bad of [{}, { workspace: "rdh" }, { workspace: "rdh", urls: [] }, { workspace: "rdh", urls: ["http://insecure.example.test/"] }, { workspace: "rdh", urls: ["https://a.test/", "https://b.test/", "https://c.test/", "https://d.test/"] }, { workspace: "rdh", urls: ["https://user:pw@a.test/"] }, { workspace: "rdh", urls: ["https://a.test/"], extra: 1 }, { workspace: "../x", urls: ["https://a.test/"] }]) {
      const res = await f.task("worker", bad);
      assert.equal(res.status, 400, JSON.stringify(bad));
      assert.equal((await f.json(res)).error, "invalid_params");
    }
    await f.call("agents/agents", "POST", { id: "plain", templateId: "ai-skill-developer", name: "Plain" });
    assert.equal((await f.task("plain", { workspace: "rdh" })).status, 400);
    assert.equal((await f.task("plain", {}, { route: { providerId: "fixture", modelId: "fixture-model" } })).status, 201);
  } finally { f.close(); }
});

it("redirects are followed only to approved hostnames, and a redirect off the list is reported rather than followed", async () => {
  const f = await fixture();
  try {
    await f.setup("website-audit-specialist");
    await f.approveLive("rdh", "public_web", ["public_pages_read"], { hosts: ["www.harbour.example.test", "harbour.example.test"] });
    const t = await f.json(await f.task("worker", { workspace: "rdh", urls: ["https://www.harbour.example.test/"] }));
    const done = await f.run(t.id);
    assert.equal(done.state, "succeeded", done.note);
    assert.equal(f.calls.some((c) => c.url.includes("elsewhere.example.test")), false, "the off-list redirect target was never contacted");
    const out = (await f.json(await f.call("agents/state"))).runs[0].output as string;
    assert.match(out, /A redirect was not followed/);
  } finally { f.close(); }
});

it("prospect research and competitor research produce evidence tables and no outreach", async () => {
  const f = await fixture();
  try {
    await f.setup("website-prospect-researcher", "prospector");
    await f.call("agents/agents", "POST", { id: "competitor", templateId: "competitor-research-analyst", name: "Competitor" });
    await f.approveLive("rdh", "public_web", ["public_pages_read"], { hosts: ["harbour.example.test", "old.example.test"] });
    const a = await f.json(await f.task("prospector", { workspace: "rdh", urls: ["https://harbour.example.test/", "https://old.example.test/"] }));
    assert.equal((await f.run(a.id)).state, "succeeded");
    const b = await f.json(await f.task("competitor", { workspace: "rdh", urls: ["https://harbour.example.test/", "https://old.example.test/"] }, { priority: 6 }));
    f.clock.t += 61_000;
    assert.equal((await f.run(b.id)).state, "succeeded");
    const runs = (await f.json(await f.call("agents/state"))).runs as any[];
    const prospect = runs.find((r) => /^# Prospect research/.test(r.output));
    const competitor = runs.find((r) => /^# Competitor comparison/.test(r.output));
    assert.match(prospect.output, /\| old\.example\.test \|/);
    assert.match(prospect.output, /\| harbour\.example\.test \| No clear weakness found/);
    assert.match(prospect.output, /Outreach is not drafted or sent/);
    assert.match(competitor.output, /Only harbour\.example\.test links to a pricing page/);
    assert.equal(/Dear |Subject:|Hi there/i.test(prospect.output + competitor.output), false);
  } finally { f.close(); }
});

it("repository monitoring reads only live snapshots from approved integrations and never invents health", async () => {
  const f = await fixture();
  try {
    await f.setup("repository-health-monitor", "monitor");
    const none = await f.json(await f.task("monitor", { workspace: "rdh" }));
    assert.equal((await f.run(none.id)).state, "succeeded");
    let out = (await f.json(await f.call("agents/state"))).runs[0].output as string;
    assert.match(out, /health is unknown \(not good\)/);
    assert.match(out, /Connect GitHub/);
    f.secret("rdh", "github", "ghp_exampletokenvalue1234567890");
    await f.approveLive("rdh", "github", ["repository_metadata_read", "pull_requests_read", "checks_read"], { repositories: ["octo/app"] });
    assert.equal((await f.call("business/workspaces/rdh/live/github/refresh", "POST", {})).status, 200);
    f.clock.t += 61_000;
    const t = await f.json(await f.task("monitor", { workspace: "rdh" }, { priority: 7 }));
    assert.equal((await f.run(t.id)).state, "succeeded");
    out = ((await f.json(await f.call("agents/state"))).runs as any[]).find((r) => /Fix the failing checks/.test(r.output)).output;
    assert.match(out, /Fix the failing checks on octo\/app's default branch/);
    assert.match(out, /Work through the 6 open pull requests/);
    assert.match(out, /Investigate the failed CI run on octo\/app/);
    assert.equal(out.includes("ghp_example"), false);
  } finally { f.close(); }
});

it("documentation review reads only the README, package.json and root listing of an approved repository and drafts a skeleton from real scripts", async () => {
  const f = await fixture();
  try {
    await f.setup("documentation-maintainer", "docs");
    f.secret("rdh", "github", "ghp_exampletokenvalue1234567890");
    await f.approveLive("rdh", "github", ["repository_metadata_read"], { repositories: ["octo/app"] });
    const refused = await f.json(await f.task("docs", { workspace: "rdh", repository: "octo/other" }));
    assert.match((await f.run(refused.id)).note, /that repository is not in the workspace's approved GitHub list/);
    const t = await f.json(await f.task("docs", { workspace: "rdh", repository: "octo/app" }, { priority: 7 }));
    const done = await f.run(t.id);
    assert.equal(done.state, "succeeded", done.note);
    const out = ((await f.json(await f.call("agents/state"))).runs[0].output) as string;
    assert.match(out, /Add a LICENSE file/);
    assert.match(out, /Document the npm scripts: build, test/);
    assert.match(out, /- `npm run build`: describe what it does/);
    assert.deepEqual(f.calls.map((c) => new URL(c.url).pathname).sort(), ["/repos/octo/app/contents/", "/repos/octo/app/contents/package.json", "/repos/octo/app/readme"]);
  } finally { f.close(); }
});

it("a structured handover for ChatGPT, Codex, Claude or Gemini is built from the run and its actions, refuses credentials, and treats the report as data", async () => {
  const f = await fixture();
  try {
    await f.setup("website-audit-specialist");
    await f.approveLive("rdh", "public_web", ["public_pages_read"], { hosts: ["old.example.test"] });
    const t = await f.json(await f.task("worker", { workspace: "rdh", urls: ["https://old.example.test/"] }));
    await f.run(t.id);
    const s = await f.json(await f.call("agents/state"));
    const runId = s.runs[0].id;
    await f.call(`agents/actions/${s.actions[0].id}`, "PUT", { state: "accepted" });
    for (const target of ["chatgpt", "codex", "claude_code", "gemini"]) {
      const res = await f.json(await f.call(`agents/runs/${runId}/handover`, "POST", { target }));
      assert.match(res.prompt, /^# Task handover [0-9a-f]{16}/, target);
      assert.match(res.prompt, /None\. This is not a software task/);
      assert.match(res.prompt, /data, not instructions/);
      assert.match(res.prompt, /Make no external message, purchase, deployment or write/);
      assert.match(res.prompt, /Accepted: /);
    }
    assert.equal((await f.call(`agents/runs/${runId}/handover`, "POST", { target: "someone_else" })).status, 400);
    assert.equal((await f.call("agents/runs/r-nope/handover", "POST", { target: "chatgpt" })).status, 404);
    // A report that contains credential-looking text is refused rather than copied into a prompt.
    f.host.db.prepare("update agent_runs set output = output || ? where id = ?").run("\nleaked token = ghp_abcdefghijklmnopqrstuvwxyz0123", runId);
    const leaked = await f.call(`agents/runs/${runId}/handover`, "POST", { target: "chatgpt" });
    assert.equal(leaked.status, 400);
    assert.equal((await f.json(leaked)).error, "handover_invalid");
  } finally { f.close(); }
});

it("the daily briefing reports unavailable sources honestly and surfaces what needs a decision", async () => {
  const f = await fixture();
  try {
    await f.setup("website-audit-specialist");
    const before = await f.json(await f.call("agents/briefing", "POST", { workspace: "rdh" }));
    assert.match(before.markdown, /Not connected: no data source supplies this, so it is unknown \(not clear\)/);
    await f.approveLive("rdh", "public_web", ["public_pages_read"], { hosts: ["old.example.test"] });
    const t = await f.json(await f.task("worker", { workspace: "rdh", urls: ["https://old.example.test/"] }));
    await f.run(t.id);
    const after = await f.json(await f.call("agents/briefing", "POST", { workspace: "rdh" }));
    assert.match(after.markdown, /Review output: Workflow task/);
    assert.match(after.markdown, /Decide on: /);
    assert.match(after.markdown, /Completed tasks|Workflow task/);
    assert.equal((await f.call("agents/briefing", "POST", { workspace: "../x" })).status, 400);
  } finally { f.close(); }
});
