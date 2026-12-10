import assert from "node:assert/strict";
import { it } from "node:test";
import { capabilityRegistry, type CapabilityEvidence } from "../agents/capabilities.ts";
import { characterForRoute, officeState, usageFor, type OfficeSnapshot, type OfficeTask } from "./office-state.ts";

const NOW = Date.UTC(2026, 11, 6, 12);
const evidence = (over: Partial<CapabilityEvidence> = {}): CapabilityEvidence => ({ workerExecutors: [], workerOnline: false, localModels: [], cloudBlockers: {}, succeededRoutes: [], ...over });
const snap = (over: Partial<OfficeSnapshot> = {}, ev: Partial<CapabilityEvidence> = {}): OfficeSnapshot => ({
  at: NOW, ozo: { configured: true, admission: null, generation: "idle", warmModel: null }, tasks: [], runs: [], approvals: [], reviews: [], workers: [],
  capabilities: capabilityRegistry(evidence(ev)), localModels: [], inferenceBusy: false, ...over,
});
const task = (over: Partial<OfficeTask>): OfficeTask => ({ id: "t-1", agentId: "builder", title: "Contact section", kind: "coding", state: "running", providerId: "worker-claude_code", modelId: "default", createdAt: NOW - 60_000, startedAt: NOW - 30_000, finishedAt: null, ...over });
const by = (s: OfficeSnapshot) => Object.fromEntries(officeState(s).map((c) => [c.id, c]));

it("binds routes to characters, and fixtures to nobody", () => {
  assert.equal(characterForRoute("worker-claude_code", "default"), "claude");
  assert.equal(characterForRoute("worker-codex", "default"), "chatgpt");
  assert.equal(characterForRoute("worker-ollama", "qwen2.5-coder:14b"), "qwen");
  assert.equal(characterForRoute("cloud-gemini", "gemini-x"), "gemini");
  assert.equal(characterForRoute("fixture", "fixture-small"), null);
  assert.equal(characterForRoute("workflow", "deterministic-workflow"), null);
});

it("with no channels and no tasks, nobody works and nobody is shown as available", () => {
  const c = by(snap({ ozo: null }));
  for (const id of ["claude", "chatgpt", "gemini", "qwen", "meta", "grok", "ozo"]) {
    assert.notEqual(c[id].presence, "live", id);
    assert.notEqual(c[id].presence, "available", id);
    assert.equal(c[id].place, "rest", id);
  }
  assert.equal(c.grok.presence, "not_connected");
  assert.match(c.gemini.reason, /by hand/);
});

it("a running task makes exactly its character work, at its own station", () => {
  const c = by(snap({ tasks: [task({})] }, { workerOnline: true, workerExecutors: [{ id: "claude_code", verified: true, models: [] }] }));
  assert.equal(c.claude.presence, "live");
  assert.equal(c.claude.state, "build");
  assert.equal(c.claude.place, "station");
  assert.equal(c.claude.taskId, "t-1");
  assert.equal(c.chatgpt.presence, "not_connected");
  assert.equal(by(snap({ tasks: [task({ kind: "research", providerId: "worker-ollama", modelId: "qwen2.5-coder:14b" })] })).qwen.state, "research");
  // A fixture task animates no one.
  const fixture = by(snap({ tasks: [task({ providerId: "fixture", modelId: "fixture-small" })] }));
  assert.ok(Object.values(fixture).every((x) => x.presence !== "live"));
});

it("approval and queue waits are real waits; a disconnected worker sends its characters to rest", () => {
  const ready = { workerOnline: true, workerExecutors: [{ id: "claude_code", verified: true, models: [] }] };
  const waiting = by(snap({ tasks: [task({ state: "awaiting_approval", startedAt: null })] }, ready)).claude;
  assert.deepEqual([waiting.state, waiting.place, waiting.presence], ["wait", "approvals", "live"]);
  const queued = by(snap({ tasks: [task({ state: "queued", startedAt: null })] }, ready)).claude;
  assert.deepEqual([queued.state, queued.place, queued.presence], ["wait", "station", "available"]);
  const offline = by(snap({}, { workerOnline: false, workerExecutors: [{ id: "claude_code", verified: true, models: [] }] })).claude;
  assert.deepEqual([offline.presence, offline.state, offline.place], ["disconnected", "sleep", "rest"]);
  const paused = by(snap({ ozo: { configured: true, admission: "gaming", generation: "idle", warmModel: null } })).ozo;
  assert.deepEqual([paused.presence, paused.state], ["disconnected", "sleep"]);
  assert.equal(by(snap({ ozo: { configured: true, admission: null, generation: "busy", warmModel: "qwen3:4b" } })).ozo.state, "think");
});

it("a review chain puts the reviewer and the author at the collaboration table together", () => {
  const review = task({ id: "t-2", providerId: "worker-codex", kind: "coding" });
  const author = task({ id: "t-1", state: "succeeded", finishedAt: NOW - 120_000 });
  const c = by(snap({
    tasks: [review, author],
    reviews: [{ id: "rv-1", state: "in_progress", phase: "review", currentTaskId: "t-2", rootTaskId: "t-1", revisions: 0, authorRoute: { providerId: "worker-claude_code", modelId: "default" }, reviewerRoute: { providerId: "worker-codex", modelId: "default" }, updatedAt: NOW }],
  }, { workerOnline: true, workerExecutors: [{ id: "claude_code", verified: true, models: [] }, { id: "codex", verified: true, models: [] }] }));
  assert.deepEqual([c.chatgpt.state, c.chatgpt.place, c.chatgpt.partner], ["review", "collab", "claude"]);
  assert.deepEqual([c.claude.state, c.claude.place, c.claude.partner], ["wait", "collab", "chatgpt"]);
});

it("celebrates or grumbles once per real finished run, keyed so polling never replays a different event", () => {
  const run = { id: "r-1", taskId: "t-1", providerId: "worker-claude_code", modelId: "default", locality: "cloud", finishedAt: NOW - 5_000, outcome: "succeeded", tokens: null, apiUsdMicro: 0 };
  const first = by(snap({ runs: [run], tasks: [task({ state: "succeeded", finishedAt: NOW - 5_000 })] })).claude.oneShot;
  assert.deepEqual(first && [first.state, first.key], ["celebrate", "run:r-1"]);
  const later = by(snap({ at: NOW + 1_000, runs: [run] })).claude.oneShot;
  assert.equal(later?.key, "run:r-1", "the same key on the next poll, so the client does not replay it");
  assert.equal(by(snap({ at: NOW + 60_000, runs: [run] })).claude.oneShot, null, "outside the window there is no reaction");
  const failed = by(snap({ tasks: [task({ state: "failed", finishedAt: NOW - 2_000 })] })).claude.oneShot;
  assert.equal(failed?.state, "frustrated");
  const fixtureRun = by(snap({ runs: [{ ...run, providerId: "fixture", modelId: "fixture-small" }] }));
  assert.ok(Object.values(fixtureRun).every((x) => x.oneShot === null), "fixture runs are not celebrated");
});

it("reports usage only from recorded runs, leaving unknown tokens unknown", () => {
  const runs = [
    { id: "r-1", taskId: "t-1", providerId: "cloud-anthropic", modelId: "m", locality: "cloud", finishedAt: NOW - 1_000, outcome: "succeeded", tokens: 1200, apiUsdMicro: 4_500 },
    { id: "r-2", taskId: "t-2", providerId: "worker-claude_code", modelId: "default", locality: "cloud", finishedAt: NOW - 2_000, outcome: "succeeded", tokens: null, apiUsdMicro: 0 },
  ];
  assert.deepEqual(usageFor("claude", snap({ runs })), { runs: 2, tokens: 1200, apiUsd: 0.0045, tokensPartial: true });
  assert.deepEqual(usageFor("chatgpt", snap({ runs })), { runs: 0, tokens: null, apiUsd: 0, tokensPartial: false });
});

it("Sys is never shown working or available until a verified monitoring source exists", () => {
  // Even with every other channel ready and real work running, Sys has no channel of his own and reports nothing.
  const s = by(snap({ tasks: [task({})], inferenceBusy: true }, { workerExecutors: ["claude_code", "codex", "ollama"].map((id) => ({ id, verified: true, models: [] })), workerOnline: true, localModels: ["qwen2.5-coder:14b"] }));
  assert.equal(s.sys.presence, "not_connected");
  assert.equal(s.sys.state, "idle");
  assert.equal(s.sys.place, "rest");
  assert.equal(s.sys.taskId, null);
  assert.match(s.sys.reason, /No verified monitoring source/);
});

it("Sys follows the host's monitoring view: at his desk only while the reading is current, asleep when it is not", () => {
  const counts = { online: 2, offline: 1, pending: 0, maintenance: 0, stale: 0, unknown: 0, unmonitored: 0 };
  const current = { source: "uptime-kuma" as const, status: "current" as const, presence: "available" as const, reason: "Watching 3 services: 2 online, 1 offline.", statusPage: "homelab", lastReportAt: NOW, lastSuccessfulAt: NOW, counts, monitors: [], truncated: false };
  let s = by(snap({ monitoring: current }));
  assert.equal(s.sys.presence, "available");
  assert.equal(s.sys.place, "station");
  assert.equal(s.sys.reason, "Watching 3 services: 2 online, 1 offline.");
  s = by(snap({ monitoring: { ...current, status: "unavailable", presence: "disconnected", reason: "Monitoring unavailable: Kuma did not answer.", counts: null } }));
  assert.equal(s.sys.presence, "disconnected");
  assert.equal(s.sys.state, "sleep");
  assert.equal(s.sys.place, "rest");
  // An older host sends no monitoring field: Sys stays not connected.
  assert.equal(by(snap({ monitoring: undefined })).sys.presence, "not_connected");
});

it("Sys is available while either source is current, and an unavailable source is still said", () => {
  const security = { source: "windows-security" as const, device: "desktop", status: "current" as const, presence: "available" as const, reason: "Desktop security: 1 thing to look at. 1 part not read.", lastReportAt: NOW, lastSuccessfulAt: NOW, reading: null, attention: [], notRead: [] };
  let s = by(snap({ windowsSecurity: security }));
  assert.equal(s.sys.presence, "available");
  assert.equal(s.sys.reason, security.reason);
  const kumaDown = { source: "uptime-kuma" as const, status: "unavailable" as const, presence: "disconnected" as const, reason: "Monitoring unavailable: Kuma did not answer.", statusPage: "homelab", lastReportAt: NOW, lastSuccessfulAt: null, counts: null, monitors: [], truncated: false };
  s = by(snap({ monitoring: kumaDown, windowsSecurity: security }));
  assert.equal(s.sys.presence, "available");
  assert.equal(s.sys.reason, `${kumaDown.reason} ${security.reason}`);
  s = by(snap({ monitoring: kumaDown, windowsSecurity: { ...security, status: "unavailable", presence: "disconnected", reason: "Desktop security reading unavailable: no recent reading from the desktop." } }));
  assert.equal(s.sys.presence, "disconnected");
  assert.equal(by(snap({ windowsSecurity: { ...security, status: "not_connected", presence: "not_connected" } })).sys.presence, "not_connected");
});
