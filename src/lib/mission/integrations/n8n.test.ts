import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { buildAutomationView, parseExecutions, parseWorkflows } from "./n8n.ts";

const fixture = (file: string): unknown => JSON.parse(readFileSync(new URL(`./fixtures/${file}`, import.meta.url), "utf8"));
const NOW = Date.parse("2026-12-10T12:00:00.000Z");

describe("n8n response validation", () => {
  it("reads the workflow list and ignores fields it does not use", () => {
    const r = parseWorkflows(fixture("n8n-workflows.json"));
    assert.ok(r.ok);
    assert.equal(r.rows.length, 4);
    assert.deepEqual(Object.keys(r.rows[0]!).sort(), ["active", "id", "name", "updatedAt"]);
    assert.equal(r.more, false);
  });

  it("reads executions, keeps numeric ids as text and reports that there is more", () => {
    const r = parseExecutions(fixture("n8n-executions.json"));
    assert.ok(r.ok);
    assert.equal(r.rows[0]!.id, "9006");
    assert.equal(r.rows[0]!.status, "error");
    assert.equal(r.more, true);
  });

  it("maps a status it does not know to unknown, never to success", () => {
    const r = parseExecutions({ data: [{ id: "1", workflowId: "a", startedAt: "2026-12-10T10:00:00Z", finished: true, status: "teleported" }, { id: "2", workflowId: "a", startedAt: "2026-12-10T10:00:00Z", finished: true }] });
    assert.ok(r.ok);
    assert.deepEqual(r.rows.map((x) => x.status), ["unknown", "unknown"]);
  });

  it("refuses malformed bodies whole", () => {
    const bad: unknown[] = [null, "ok", [], {}, { data: "x" }, { data: [{}] }, { data: [null] }, { html: "<html>" }];
    for (const body of bad) {
      assert.equal(parseWorkflows(body).ok, false, JSON.stringify(body));
      assert.equal(parseExecutions(body).ok, false, JSON.stringify(body));
    }
    assert.equal(parseWorkflows({ data: [{ id: "a", name: "x", active: "yes" }] }).ok, false, "active must be a boolean");
    assert.equal(parseWorkflows({ data: [{ id: "a", name: "bad\u0007name", active: true }] }).ok, false, "control characters in a name");
    assert.equal(parseWorkflows({ data: [{ id: "a", name: "x".repeat(201), active: true }] }).ok, false);
    assert.equal(parseExecutions({ data: [{ id: "1", workflowId: "a", startedAt: "not a time", status: "success" }] }).ok, false);
    assert.equal(parseExecutions({ data: [{ id: "1", workflowId: "a", startedAt: "2026-12-10T10:00:00Z", status: "success" }, { id: "2" }] }).ok, false, "one bad row refuses the page");
    assert.equal(parseExecutions({ data: Array.from({ length: 1001 }, (_, i) => ({ id: String(i), workflowId: "a", startedAt: "2026-12-10T10:00:00Z", status: "success" })) }).ok, false, "too many rows");
  });
});

describe("n8n automation view", () => {
  const wf = parseWorkflows(fixture("n8n-workflows.json"));
  const ex = parseExecutions(fixture("n8n-executions.json"));
  assert.ok(wf.ok && ex.ok);
  const view = buildAutomationView(wf.rows, ex.rows, NOW, { truncated: ex.more });

  it("summarises what was read", () => {
    assert.deepEqual(view.summary, {
      workflows: 4, active: 3, executionsRead: 6, succeeded: 2, failed: 3, running: 0, waiting: 1, truncated: true,
      lastExecutionAt: Date.parse("2026-12-10T11:00:00.000Z"), lastSuccessAt: Date.parse("2026-12-10T10:00:01.000Z"), needsIntervention: 2,
    });
  });

  it("flags a failed active workflow and a long-waiting run, and no other", () => {
    const flagged = view.workflows.filter((w) => w.needsIntervention);
    assert.deepEqual(flagged.map((w) => w.id), ["wf1", "wf3"]);
    assert.equal(view.workflows[0]!.id, "wf1", "needs-attention first");
    assert.match(flagged[0]!.intervention!, /latest run failed/);
  });

  it("does not flag a workflow that has since succeeded, or an inactive one with an old failure", () => {
    const wf2 = view.workflows.find((w) => w.id === "wf2")!;
    assert.equal(wf2.needsIntervention, false);
    assert.equal(wf2.failures, 1);
    const wf4 = view.workflows.find((w) => w.id === "wf4")!;
    assert.equal(wf4.active, false);
    assert.equal(wf4.needsIntervention, false);
  });

  it("lists failures newest first, with names", () => {
    assert.deepEqual(view.failures.map((f) => f.executionId), ["9006", "9003", "9001"]);
    assert.equal(view.failures[0]!.workflowName, "Hardware alerts (dry run)");
  });

  it("flags a run waiting over a day and a run stuck running", () => {
    const waiting = buildAutomationView(wf.rows, ex.rows.filter((e) => e.id === "9002"), NOW);
    assert.equal(waiting.workflows.find((w) => w.id === "wf3")!.intervention, "A run has been waiting for over a day.");
    const recentWait = buildAutomationView(wf.rows, ex.rows.filter((e) => e.id === "9002"), Date.parse("2026-12-08T12:00:00Z"));
    assert.equal(recentWait.summary.needsIntervention, 0);
    const stuck = buildAutomationView(wf.rows, [{ id: "1", workflowId: "wf1", status: "running", startedAt: NOW - 7 * 3_600_000, stoppedAt: null }], NOW);
    assert.match(stuck.workflows.find((w) => w.id === "wf1")!.intervention!, /six hours/);
  });

  it("names an execution of a workflow it does not know by id, without inventing a name", () => {
    const v = buildAutomationView([], [{ id: "1", workflowId: "zz", status: "error", startedAt: NOW - 1000, stoppedAt: null }], NOW);
    assert.equal(v.failures[0]!.workflowName, "workflow zz");
  });

  it("is empty and honest when n8n has nothing", () => {
    const v = buildAutomationView([], [], NOW);
    assert.equal(v.summary.executionsRead, 0);
    assert.equal(v.summary.lastExecutionAt, null);
    assert.equal(v.summary.lastSuccessAt, null);
  });
});

import { checkN8nRequest, executionsUrl, KEY_SCOPE_UNCHECKED, keyScopeFrom, N8N_PROBE_PATHS, probeUrls, workflowsUrl } from "./n8n.ts";

describe("no scope probes", () => {
  const base = "https://n8n.example.test:5443";
  it("sends no request to users, variables, tags or projects, and reports the scope as Unknown with a manual step", () => {
    assert.equal(N8N_PROBE_PATHS.length, 0);
    assert.deepEqual(probeUrls(base), []);
    for (const p of ["users", "variables", "tags", "projects"]) assert.equal(checkN8nRequest(base, "GET", `${base}/api/v1/${p}?limit=1`).ok, false, p);
    assert.equal(KEY_SCOPE_UNCHECKED.scope, "unknown");
    assert.match(KEY_SCOPE_UNCHECKED.reason, /Confirm in n8n/);
  });
});

describe("n8n request allowlist", () => {
  const base = "https://n8n.example.test:5443";
  it("allows exactly the two read requests the client builds", () => {
    for (const url of [workflowsUrl(base), executionsUrl(base), `${base}/api/v1/executions?status=error&limit=50`]) {
      const r = checkN8nRequest(base, "GET", url);
      assert.ok(r.ok, url);
      assert.equal(r.purpose, "read");
    }
    for (const p of probeUrls(base)) assert.equal(checkN8nRequest(base, "GET", p.url).ok, true, p.url);
  });

  it("refuses every method except GET", () => {
    for (const m of ["POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS", "get"]) {
      const r = checkN8nRequest(base, m, workflowsUrl(base));
      assert.equal(r.ok, false, m);
    }
  });

  it("refuses write, run and activate paths, even with GET", () => {
    for (const path of ["/api/v1/workflows/1/activate", "/api/v1/workflows/1/deactivate", "/api/v1/workflows/1", "/api/v1/executions/9/retry", "/api/v1/executions/9", "/api/v1/credentials", "/api/v1/audit", "/api/v1/source-control/pull", "/rest/workflows", "/webhook/anything", "/api/v1/workflows/", "/api/v1//workflows", "/api/v1/workflows/../credentials", "/api/v1/../rest/login"]) {
      assert.equal(checkN8nRequest(base, "GET", `${base}${path}`).ok, false, path);
    }
  });

  it("refuses other hosts, ports, schemes and embedded credentials", () => {
    for (const url of ["https://evil.example.test/api/v1/workflows", "https://n8n.example.test:5444/api/v1/workflows", "http://n8n.example.test:5443/api/v1/workflows", "https://user:pw@n8n.example.test:5443/api/v1/workflows", "https://n8n.example.test:5443/api/v1/workflows#x", "not a url"]) {
      assert.equal(checkN8nRequest(base, "GET", url).ok, false, url);
    }
  });

  it("refuses execution data and unknown or repeated query parameters", () => {
    for (const q of ["includeData=true", "includeData=false&includeData=false", "limit=0", "limit=251", "limit=abc", "limit=-1", "status=bogus", "workflowId=1", "id=1", "cursor=abc", "active=true"]) {
      assert.equal(checkN8nRequest(base, "GET", `${base}/api/v1/executions?${q}`).ok, false, q);
    }
    assert.equal(checkN8nRequest(base, "GET", `${base}/api/v1/tags?status=error`).ok, false, "probes take only limit");
  });

  it("works under a path prefix and refuses paths outside it", () => {
    const prefixed = "https://host.example.test/n8n";
    assert.ok(checkN8nRequest(prefixed, "GET", workflowsUrl(prefixed)).ok);
    assert.equal(checkN8nRequest(prefixed, "GET", "https://host.example.test/api/v1/workflows?limit=1").ok, false);
  });

  it("classifies the key's reach from the probes without claiming proof", () => {
    assert.equal(keyScopeFrom([403, 403, 403, 401]).scope, "narrow");
    assert.equal(keyScopeFrom([403, 403, 404, 401]).scope, "unknown", "a 404 proves nothing about restriction");
    assert.match(keyScopeFrom([403, 403, 403, 403]).reason, /does not prove/);
    assert.equal(keyScopeFrom([403, 200, 403, 403]).scope, "broad");
    assert.equal(keyScopeFrom([null, null, null, null]).scope, "unknown");
    assert.equal(keyScopeFrom([403, 500, 403, 403]).scope, "unknown");
    assert.equal(keyScopeFrom([]).scope, "unknown");
  });
});
