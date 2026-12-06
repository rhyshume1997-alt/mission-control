import assert from "node:assert/strict";
import { it } from "node:test";
import { capabilityRegistry } from "../agents/capabilities.ts";
import { officeState, type OfficeSnapshot } from "../characters/office-state.ts";
import type { NormalizedTelemetry } from "../host/telemetry.ts";
import { attentionItems, briefing, greetingFor, machineHealth, recentActivity, DAY_MS } from "./briefing.ts";

const NOW = Date.UTC(2026, 11, 7, 8);
const GIB = 1024 ** 3;
const telemetry = (over: Partial<NormalizedTelemetry> = {}): NormalizedTelemetry => ({
  hostname: "test", cpu: { percent: 12, tempC: 50 }, memory: { usedBytes: 8 * GIB, totalBytes: 32 * GIB }, storage: [{ mount: "C:", usedBytes: 200 * GIB, totalBytes: 1000 * GIB }],
  network: { rxBytesPerSec: 0, txBytesPerSec: 0 }, gpu: { name: "GPU", utilPercent: 3, tempC: 45, powerW: 20, vramUsedBytes: 2 * GIB, vramTotalBytes: 16 * GIB, source: "test" },
  uptimeSec: 100, temperatures: null, docker: null, errors: [], ...over,
});
const snap = (over: Partial<OfficeSnapshot> = {}): OfficeSnapshot => ({
  at: NOW, ozo: { configured: true, admission: null, generation: "idle", warmModel: null }, tasks: [], runs: [], approvals: [], reviews: [], workers: [],
  capabilities: capabilityRegistry({ workerExecutors: [], workerOnline: false, localModels: [], cloudBlockers: {}, succeededRoutes: [] }), localModels: [], inferenceBusy: false, ...over,
});

it("describes machines in plain words, with the measurements kept underneath", () => {
  const calm = machineHealth({ name: "Desktop", collectedAt: NOW - 30_000, payload: telemetry() }, NOW);
  assert.equal(calm.mood, "comfortable");
  assert.ok(calm.facts.some((f) => f.label === "Memory" && f.value === "8.0 GB of 32.0 GB"));
  const busy = machineHealth({ name: "Desktop", collectedAt: NOW - 30_000, payload: telemetry({ cpu: { percent: 72, tempC: 60 } }) }, NOW);
  assert.equal(busy.mood, "busy");
  assert.match(busy.reasons[0]!, /processor is at 72%/i);
  const hot = machineHealth({ name: "Desktop", collectedAt: NOW - 30_000, payload: telemetry({ gpu: { name: "GPU", utilPercent: 99, tempC: 88, powerW: 300, vramUsedBytes: 15.8 * GIB, vramTotalBytes: 16 * GIB, source: "t" } }) }, NOW);
  assert.equal(hot.mood, "struggling");
  assert.ok(hot.reasons.some((r) => /88°C/.test(r)) && hot.reasons.some((r) => /graphics memory is 99% full/i.test(r)));
});

it("never guesses: no readings and old readings are said plainly", () => {
  assert.equal(machineHealth({ name: "Phone", collectedAt: null, payload: null }, NOW).mood, "no_data");
  const old = machineHealth({ name: "Laptop", collectedAt: NOW - 3 * 60 * 60_000, payload: telemetry({ cpu: { percent: 99, tempC: 99 } }) }, NOW);
  assert.equal(old.mood, "stale", "an old reading is not presented as a current struggle");
  assert.match(old.reasons[0]!, /3 hours old/);
});

it("an empty system has a calm, honest briefing and nothing to attend to", () => {
  const s = snap();
  const b = briefing(s, officeState(s), [], attentionItems(s, [], NOW), NOW, 8, "Rhys");
  assert.equal(b.greeting, "Good morning, Rhys");
  assert.equal(b.calm, true);
  assert.ok(b.lines.includes("No agent work ran in the last 24 hours."));
  assert.ok(b.lines.includes("No machine has reported readings yet."));
  assert.ok(b.lines.some((l) => /Ozo is ready/.test(l)));
  assert.equal(recentActivity(s).length, 0);
  assert.equal(briefing(null, [], [], [], NOW, 8, "").lines[0], "I cannot reach Mission Control's records right now, so I will not guess what happened.");
});

it("puts real decisions first, then failures and machine trouble, and counts only the last day", () => {
  const s = snap({
    tasks: [
      { id: "t1", agentId: "a", title: "Contact form", kind: "coding", state: "awaiting_approval", providerId: "worker-claude_code", modelId: "default", createdAt: NOW - 1000, startedAt: null, finishedAt: null },
      { id: "t2", agentId: "a", title: "Price page", kind: "coding", state: "failed", providerId: "worker-claude_code", modelId: "default", createdAt: NOW - 5000, startedAt: NOW - 4000, finishedAt: NOW - 3000 },
      { id: "t3", agentId: "a", title: "Old failure", kind: "coding", state: "failed", providerId: "worker-claude_code", modelId: "default", createdAt: NOW - 3 * DAY_MS, startedAt: NOW - 3 * DAY_MS, finishedAt: NOW - 2 * DAY_MS },
    ],
    approvals: [{ id: "ap1", taskId: "t1", state: "pending" }, { id: "ap0", taskId: "t1", state: "used" }],
    runs: [
      { id: "r1", taskId: "t2", providerId: "worker-claude_code", modelId: "default", locality: "desktop", finishedAt: NOW - 3000, outcome: "failed", tokens: null, apiUsdMicro: 0 },
      { id: "r2", taskId: "t1", providerId: "worker-claude_code", modelId: "default", locality: "desktop", finishedAt: NOW - 2 * DAY_MS, outcome: "succeeded", tokens: null, apiUsdMicro: 0 },
    ],
  });
  const hot = machineHealth({ name: "Desktop", collectedAt: NOW - 1000, payload: telemetry({ cpu: { percent: 95, tempC: 60 } }) }, NOW);
  const items = attentionItems(s, [hot], NOW);
  assert.deepEqual(items.map((i) => i.kind), ["approval", "failure", "machine"]);
  assert.match(items[0]!.title, /Contact form/);
  assert.ok(!items.some((i) => /Old failure/.test(i.title)), "failures older than a day are history, not attention");
  const b = briefing(s, officeState(s), [hot], items, NOW, 14, "");
  assert.equal(b.greeting, "Good afternoon");
  assert.ok(b.lines.includes("In the last 24 hours, 0 tasks finished and 1 run did not succeed."));
  assert.ok(b.lines.includes("1 decision is waiting for you."));
  assert.ok(b.lines.includes("Desktop is struggling."));
  assert.equal(b.calm, false);
  const feed = recentActivity(s);
  assert.equal(feed[0]!.text, "Price page failed");
  assert.equal(feed[0]!.tone, "bad");
});

it("greets by the time of day", () => {
  assert.equal(greetingFor(3, ""), "Still up");
  assert.equal(greetingFor(19, "Sam"), "Good evening, Sam");
});
