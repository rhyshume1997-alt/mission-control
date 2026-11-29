import assert from "node:assert/strict";
import { it } from "node:test";
import { github, google, liveAdapters, liveById, microsoft, n8n, supabase, uptime, vercel } from "./adapters.ts";
import type { Results } from "./types.ts";

const NOW = Date.UTC(2026, 5, 1, 12);
const ok = (json: unknown, status = 200): Results[string] => ({ ok: true, status, json, ms: 120 });
const bad = (code: string, status: number | null = null): Results[string] => ({ ok: false, status, code, ms: 50 });

it("the seven adapters exist in the owner's priority order and every request is a documented read", () => {
  assert.deepEqual(liveAdapters.map((a) => a.id), ["github", "vercel", "uptime", "n8n", "supabase", "google_workspace", "microsoft_365", "public_web"]);
  const configs: Record<string, Record<string, unknown>> = {
    github: { repositories: ["octo/app", "octo/site"] }, vercel: { teamId: "team_abcdefgh1234" }, uptime: { sites: ["https://example.test", "https://example.test/health"] },
    n8n: { baseUrl: "https://n8n.example.test" }, supabase: {}, google_workspace: { calendarIds: ["primary"] }, microsoft_365: {}, public_web: { hosts: ["example.test"] },
  };
  for (const a of liveAdapters) {
    const config = a.config.parse(configs[a.id]);
    const plan = a.plan(config, NOW);
    if (a.id === "public_web") { assert.deepEqual(plan, [], "public web is read on demand by workflows, never refreshed"); continue; }
    assert.ok(plan.length >= 1 && plan.length <= a.limits.requests, `${a.id}: ${plan.length} requests within the cap ${a.limits.requests}`);
    for (const r of plan) {
      assert.ok(r.method === "GET" || r.form, `${a.id} ${r.id}`);
      assert.match(r.url, /^https?:\/\//);
      assert.equal(JSON.stringify(r).match(/token|secret|password|bearer/i), null, "no credential is part of a spec");
      if (a.hosts.length) assert.ok(a.hosts.includes(new URL(r.url).hostname), `${a.id} ${r.url}`);
    }
  }
});

it("configuration is strict: unknown keys, bad repositories, too many items and non-https sites are refused", () => {
  assert.throws(() => github.config.parse({ repositories: [] }));
  assert.throws(() => github.config.parse({ repositories: ["a/b", "a/c", "a/d", "a/e", "a/f", "a/g"] }));
  assert.throws(() => github.config.parse({ repositories: ["../etc/passwd"] }));
  assert.throws(() => github.config.parse({ repositories: ["octo/app"], token: "x" }));
  assert.throws(() => uptime.config.parse({ sites: ["http://example.test"] }));
  assert.throws(() => uptime.config.parse({ sites: ["https://user:pw@example.test"] }));
  assert.throws(() => uptime.config.parse({ sites: ["https://example.test/a?x=1"] }));
  assert.throws(() => n8n.config.parse({ baseUrl: "ftp://n8n.test" }));
  assert.throws(() => n8n.config.parse({ baseUrl: "https://user@n8n.test" }));
  assert.throws(() => vercel.config.parse({ teamId: "not a team" }));
  assert.throws(() => google.config.parse({ calendarIds: [] }));
  assert.equal(google.config.parse({ calendarIds: ["primary"] }).includeTitles, false, "event titles are off by default");
});

it("GitHub: pull requests, check state and CI runs, with permission gaps reported rather than hidden", () => {
  const c = github.config.parse({ repositories: ["octo/app", "octo/site"] });
  const r: Results = {
    repo0: ok({ default_branch: "main", pushed_at: new Date(NOW - 3 * 86_400_000).toISOString() }),
    pulls0: ok([{ number: 1 }, { number: 2 }]),
    checks0: ok({ check_runs: [{ status: "completed", conclusion: "success" }, { status: "completed", conclusion: "failure" }] }),
    runs0: ok({ workflow_runs: [{ name: "CI", status: "completed", conclusion: "success", head_branch: "main", created_at: new Date(NOW - 600_000).toISOString() }] }),
    repo1: ok({ default_branch: "trunk", pushed_at: new Date(NOW).toISOString() }),
    pulls1: ok([]),
    checks1: bad("bad_response", 403),
    runs1: bad("bad_response", 403),
  };
  const n = github.normalize(c, r, NOW);
  assert.deepEqual(n.rows.repositories, [
    { repository: "octo/app", openPullRequests: 2, defaultBranchChecks: "failing", lastPushDaysAgo: 3, defaultBranch: "main" },
    { repository: "octo/site", openPullRequests: 0, defaultBranchChecks: "none", lastPushDaysAgo: 0, defaultBranch: "trunk" },
  ]);
  assert.deepEqual(n.rows.ci, [{ repository: "octo/app", workflow: "CI", status: "completed", conclusion: "success", branch: "main", minutesAgo: 10 }]);
  assert.ok(n.notes.some((x) => /check runs unavailable/.test(x)) && n.notes.some((x) => /workflow runs unavailable/.test(x)));
  const down = github.normalize(c, { repo0: bad("unreachable"), repo1: bad("timeout") }, NOW);
  assert.deepEqual(down.rows.repositories, []);
  assert.equal(down.notes.length, 2, "an outage is stated, not shown as an all-clear");
  const pending = github.normalize(github.config.parse({ repositories: ["octo/app"] }), { repo0: ok({}), pulls0: ok([]), checks0: ok({ check_runs: [{ status: "in_progress", conclusion: null }] }), runs0: ok({ workflow_runs: [] }) }, NOW);
  assert.equal(pending.rows.repositories![0]!.defaultBranchChecks, "pending");
});

it("Vercel: the latest deployment per project, filtered, with states preserved", () => {
  const r: Results = { deployments: ok({ deployments: [
    { name: "site", readyState: "READY", created: NOW - 60_000 * 30, target: "production" },
    { name: "site", readyState: "ERROR", created: NOW - 60_000 * 300, target: "production" },
    { name: "api", state: "ERROR", created: NOW - 60_000 * 5 },
    { name: "other", readyState: "READY", created: NOW },
  ] }) };
  const n = vercel.normalize(vercel.config.parse({ projects: ["site", "api"] }), r, NOW);
  assert.deepEqual(n.rows.deployments, [
    { project: "site", state: "ready", target: "production", ciStatus: null, minutesAgo: 30 },
    { project: "api", state: "error", target: "preview", ciStatus: null, minutesAgo: 5 },
  ]);
  assert.match(vercel.normalize(vercel.config.parse({}), { deployments: bad("bad_response", 401) }, NOW).notes[0]!, /Deployments: request failed \(bad_response 401\)/);
});

it("website availability reports status, timing and certificate days, and a failed check as unavailable with a code", () => {
  const c = uptime.config.parse({ sites: ["https://a.example.test", "https://b.example.test"] });
  const n = uptime.normalize(c, { site0: { ok: true, status: 200, json: null, ms: 210, sslDaysLeft: 41 }, site1: bad("timeout") }, NOW);
  assert.deepEqual(n.rows.uptime, [
    { site: "https://a.example.test", available: true, statusCode: 200, responseMs: 210, sslDaysLeft: 41, error: null },
    { site: "https://b.example.test", available: false, statusCode: null, responseMs: 50, sslDaysLeft: null, error: "timeout" },
  ]);
  assert.equal(uptime.normalize(c, { site0: { ok: true, status: 503, json: null, ms: 10 }, site1: bad("x") }, NOW).rows.uptime![0]!.available, false, "a 5xx is not available");
});

it("n8n: executions with workflow names, failures normalised, and missing names stated", () => {
  const r: Results = {
    executions: ok({ data: [{ id: 1, workflowId: "11", status: "success", stoppedAt: new Date(NOW - 2 * 3_600_000).toISOString() }, { id: 2, workflowId: "12", status: "error", stoppedAt: new Date(NOW - 3_600_000).toISOString(), data: "SECRET-EXEC-DATA" }, { id: 3, workflowId: "99", status: "crashed", startedAt: new Date(NOW).toISOString() }] }),
    workflows: ok({ data: [{ id: "11", name: "Lead intake" }, { id: "12", name: "Invoice sync" }] }),
  };
  const n = n8n.normalize(n8n.config.parse({ baseUrl: "https://n8n.example.test" }), r, NOW);
  assert.deepEqual(n.rows.automations, [
    { workflow: "Lead intake", status: "succeeded", hoursAgo: 2, error: null },
    { workflow: "Invoice sync", status: "failed", hoursAgo: 1, error: null },
    { workflow: "workflow 99", status: "failed", hoursAgo: 0, error: null },
  ]);
  assert.equal(JSON.stringify(n).includes("SECRET-EXEC-DATA"), false, "execution payloads are never carried through");
  assert.ok(n8n.normalize(n8n.config.parse({ baseUrl: "https://n8n.example.test" }), { executions: r.executions!, workflows: bad("bad_response") }, NOW).notes.some((x) => /Workflow names unavailable/.test(x)));
});

it("Supabase: project health from the management API, filtered to the named projects", () => {
  const r: Results = { projects: ok([{ id: "abcdefghijklmnopqrst", name: "main-db", region: "eu-west-2", status: "ACTIVE_HEALTHY" }, { id: "zzzzzzzzzzzzzzzzzzzz", name: "old", region: "us-east-1", status: "PAUSED" }]) };
  assert.deepEqual(supabase.normalize(supabase.config.parse({}), r, NOW).rows.services, [{ project: "main-db", status: "ACTIVE_HEALTHY", healthy: true, region: "eu-west-2" }, { project: "old", status: "PAUSED", healthy: false, region: "us-east-1" }]);
  assert.equal(supabase.normalize(supabase.config.parse({ projects: ["abcdefghijklmnopqrst"] }), r, NOW).rows.services!.length, 1);
});

it("calendars: upcoming events become deadlines, titles are withheld unless the owner opts in, and bad dates are skipped", () => {
  const g = { items: [{ summary: "Client call: Acme", start: { dateTime: new Date(NOW + 86_400_000).toISOString() } }, { summary: "All day", start: { date: "2026-06-10" } }, { summary: "Broken", start: {} }] };
  const hidden = google.normalize(google.config.parse({ calendarIds: ["primary"] }), { cal0: ok(g) }, NOW);
  assert.deepEqual(hidden.rows.deadlines!.map((d) => d.project), ["Calendar event", "Calendar event"]);
  assert.equal(JSON.stringify(hidden).includes("Acme"), false);
  const shown = google.normalize(google.config.parse({ calendarIds: ["primary"], includeTitles: true }), { cal0: ok(g) }, NOW);
  assert.equal(shown.rows.deadlines![0]!.project, "Client call: Acme");
  const m = microsoft.normalize(microsoft.config.parse({ includeTitles: true }), { calendar: ok({ value: [{ subject: "Review", start: { dateTime: "2026-06-03T09:00:00.0000000" } }, { subject: "x", start: { dateTime: "garbage" } }] }) }, NOW);
  assert.deepEqual(m.rows.deadlines!.map((d) => d.project), ["Review"]);
  assert.equal(liveById.get("microsoft_365")!.secret, "oauth_microsoft");
});

it("control characters in vendor text are removed and long text is bounded", () => {
  const n = vercel.normalize(vercel.config.parse({}), { deployments: ok({ deployments: [{ name: "evil\u0007name" + "x".repeat(200), readyState: "READY", created: NOW }] }) }, NOW);
  assert.ok(![...String(n.rows.deployments![0]!.project)].some((c) => c.charCodeAt(0) < 32));
  assert.ok(String(n.rows.deployments![0]!.project).length <= 60);
});
