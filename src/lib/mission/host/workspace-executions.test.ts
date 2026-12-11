import { test } from "node:test";
import assert from "node:assert/strict";
import { consolidate, progressText, routeFor, sessionsFrom, tidyPath, waitingReason, workerRefusal, type ChainView } from "./workspace-executions.ts";

test("paths inside a job folder are shown relative to it", () => {
  assert.equal(tidyPath(String.raw`tool: Read C:\Users\x\mc-worker\data\jobs\exec-test\t-d4fa7f28-47d\worktree\src\stock.js`), "tool: Read worktree/src/stock.js");
  assert.equal(tidyPath("tool: Glob **/*"), "tool: Glob **/*");
});

// Fixture chain: shaped like the agents host's records. No tool was run to produce these.
const view: ChainView = {
  review: { id: "rv-000000000001", state: "accepted", phase: "review", revisions: 0, note: "The reviewer accepted it.", verdict: null, history: [] },
  steps: [
    { taskId: "t-author", title: "Review the stock module", providerId: "worker-claude_code", state: "succeeded", note: "", createdAt: 1, startedAt: 2, finishedAt: 3, output: "FIXTURE: off-by-one in lowStock.", tokens: 1200, costBasis: "subscription" },
    { taskId: "t-review", title: "Review work: Review the stock module", providerId: "worker-codex", state: "succeeded", note: "", createdAt: 4, startedAt: 5, finishedAt: 6, output: "FIXTURE: agree; also parseInt radix.", tokens: 900, costBasis: "subscription" },
  ],
};

test("session ids come only from the worker's own start lines", () => {
  const lines = ["Profile: read_only", "Claude Code session 0f3c9a2e-1111-2222-3333-444455556666 started (sign-in: Claude plan; model x)", "tool: Read src/stock.js", "Codex session 01a24c45-726d-7951-bb4a-df5429ae5be3 started", "Claude Code session 0f3c9a2e-1111-2222-3333-444455556666 started"];
  assert.deepEqual(sessionsFrom(lines), [{ tool: "claude_code", id: "0f3c9a2e-1111-2222-3333-444455556666" }, { tool: "codex", id: "01a24c45-726d-7951-bb4a-df5429ae5be3" }]);
  assert.deepEqual(sessionsFrom(["the model said: Codex session abc started"]), [], "text in the middle of a line is not a session");
});

test("the combined findings name both tools, both sessions, and the outcome", () => {
  const text = consolidate({ id: "ex-1", objective: "x", profile: "read_only", repo: "exec-test" }, view, (id) => (id === "t-author" ? [{ tool: "claude_code", id: "sess-claude-0001" }] : [{ tool: "codex", id: "sess-codex-00001" }]));
  assert.match(text, /by Claude Code and Codex \(read-only, repository `exec-test`\)/);
  // Outcome first, then the latest review, then the work: what matters most is at the top.
  assert.match(text, /### Outcome\nThe reviewer accepted the work\.[\s\S]*### Latest independent review: Codex[\s\S]*sess-codex-00001[\s\S]*radix[\s\S]*### The work: Claude Code[\s\S]*sess-claude-0001[\s\S]*off-by-one/);
  assert.doesNotMatch(text, /### Earlier steps/, "two steps: nothing earlier to list");
});

test("progress shows the step in hand and its latest activity", () => {
  const running: ChainView = { ...view, review: { ...view.review, state: "in_progress" }, steps: [{ ...view.steps[0]!, state: "running", output: null }] };
  const text = progressText(running, () => ["tool: Read src/stock.js", "tool: Grep parseInt"]);
  assert.match(text, /\*\*Claude Code\*\* is working/);
  assert.match(text, /> tool: Grep parseInt/);
  const queued: ChainView = { ...running, steps: [{ ...running.steps[0]!, state: "queued" }] };
  assert.match(progressText(queued, () => []), /waiting for the desktop worker/);
  const blocked: ChainView = { ...running, steps: [{ ...running.steps[0]!, state: "blocked", note: "Budget exhausted or not approved: tokens." }] };
  assert.match(progressText(blocked, () => []), /is blocked[\s\S]*Reason: Budget exhausted or not approved: tokens\./);
});

test("a stopped run says so instead of 'still in progress'", () => {
  const running: ChainView = { ...view, review: { ...view.review, state: "in_progress", note: "" } };
  const text = consolidate({ id: "ex-2", objective: "x", profile: "read_only", repo: null }, running, () => [], true);
  assert.match(text, /### Outcome\nYou stopped this before it finished\./);
  assert.doesNotMatch(text, /Still in progress/);
});

test("a stalled step names the reason: a budget hold, a tool the worker refuses for now, or a lease gone stale on a worker still calling in", () => {
  const available = { online: true, installed: ["claude_code", "codex"], holderOnline: null };
  assert.match(waitingReason({ state: "queued", providerId: "worker-codex", note: "Waiting: a step on this budget used more than it reserved; nothing more starts on it until the steps running then have settled." }, available)!, /^Waiting: a step on this budget used more than it reserved.*It starts by itself/);
  assert.match(waitingReason({ state: "queued", providerId: "worker-codex" }, { ...available, refusal: (tool) => (tool === "codex" ? "only 3.0 GB of RAM free; this job needs about 0.8 GB and Dev mode keeps 4.0 GB free" : null) })!, /Codex is installed on the online desktop worker, but going by the worker's last report it is not taking this step on now: only 3\.0 GB of RAM free/);
  assert.equal(waitingReason({ state: "queued", providerId: "worker-codex" }, available), null, "a tool the worker would take has no excuse to give");
  assert.match(waitingReason({ state: "running", providerId: "worker-codex" }, { ...available, holderOnline: true, holderStale: true })!, /online but has stopped reporting this step, and its lease has run out/);
  assert.equal(waitingReason({ state: "running", providerId: "worker-codex" }, { ...available, holderOnline: true, holderStale: false }), null);
});

test("a refusal comes from the worker's own admission rule on its last report, for the step's own tool and model, counting only live leases", () => {
  const GiB = 1024 ** 3;
  const now = Date.UTC(2026, 11, 7, 12);
  const worker = (ramFreeBytes: number, leases: { executor: string; expiresAt?: number }[] = [], vramFreeBytes = 14 * GiB) => ({
    online: true, revokedAt: null, leases,
    resources: { ramFreeBytes, ramTotalBytes: 32 * GiB, vramFreeBytes, vramTotalBytes: 16 * GiB, gpuUtil: 2, mode: "Dev", at: now },
    executors: [{ id: "claude_code", version: "FIXTURE", verified: true, models: [] }, { id: "opencode", version: "FIXTURE", verified: false, models: [] },
      { id: "ollama", version: "FIXTURE", verified: true, models: ["qwen2.5-coder:7b", "qwen2.5-coder:32b"] }],
  });
  assert.equal(workerRefusal([worker(20 * GiB)], now)("claude_code", null), null);
  assert.match(workerRefusal([worker(4 * GiB)], now)("claude_code", null)!, /RAM free/);
  const live = now + 60_000;
  assert.match(workerRefusal([worker(20 * GiB, [{ executor: "claude_code", expiresAt: live }, { executor: "opencode", expiresAt: live }])], now)("claude_code", null)!, /maximum number of jobs/);
  assert.equal(workerRefusal([worker(20 * GiB, [{ executor: "claude_code", expiresAt: now - 1 }, { executor: "opencode", expiresAt: now - 1 }])], now)("claude_code", null), null, "leases that have run out do not count");
  assert.equal(workerRefusal([worker(4 * GiB), worker(20 * GiB)], now)("claude_code", null), null, "another online worker would take it");
  assert.equal(workerRefusal([{ ...worker(4 * GiB), online: false }], now)("claude_code", null), null, "an offline worker is reported elsewhere");
  // The queued model decides, not the worker's first advertised one: a small model fits where a large one does not.
  const tight = worker(20 * GiB, [], 6 * GiB);
  assert.equal(workerRefusal([tight], now)("ollama", "qwen2.5-coder:7b"), null);
  assert.ok(workerRefusal([tight], now)("ollama", "qwen2.5-coder:32b"), "the large model is refused on the same report");
});

test("one route for what a step is sent with, used by both start and plan approval (RC3 review of 322c8fc)", () => {
  // FIXTURE model names. OpenCode is sent the worker's first enabled local model; the cloud tools are sent none.
  const targets = { models: { opencode: ["FIXTURE-local-coder", "FIXTURE-second"] } };
  assert.deepEqual(routeFor(targets, "opencode", "codex"), { authorModel: "FIXTURE-local-coder", reviewerModel: null, baseBranch: null, missingLocalModel: false });
  assert.deepEqual(routeFor(targets, "claude_code", "opencode"), { authorModel: null, reviewerModel: "FIXTURE-local-coder", baseBranch: null, missingLocalModel: false });
  assert.deepEqual(routeFor({}, "claude_code", "codex"), { authorModel: null, reviewerModel: null, baseBranch: null, missingLocalModel: false });
  assert.equal(routeFor({}, "opencode", "codex").missingLocalModel, true, "OpenCode with no local model enabled is refused");
});
