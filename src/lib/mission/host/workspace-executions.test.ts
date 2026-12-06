import { test } from "node:test";
import assert from "node:assert/strict";
import { consolidate, progressText, sessionsFrom, tidyPath, type ChainView } from "./workspace-executions.ts";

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
