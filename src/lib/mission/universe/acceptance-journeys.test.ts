/**
 * Acceptance: every Universe journey is a recorded task, review (handoff) or worker lease.
 * A missing or ended record produces none. Simulated and fixture hosts label that activity as a demonstration.
 * This branch has no time-based stale hold: a task that is still running is still a journey, however old its start is.
 * A record that has finished, closed, or left the snapshot is not.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { buildUniverse, type UniverseFacts, type UniverseGraph } from "./model.ts";
import { planShips, type ShipView } from "./ships.ts";
import { buildTraffic, type Journey } from "./traffic.ts";
import { planTravel } from "./travel.ts";
import { sampleFacts, SAMPLE_NOW } from "./fixtures.ts";

const DAY = 86_400_000;
const read = (name: string) => readFileSync(new URL(`./${name}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");

function shown(facts: UniverseFacts) {
  const g = buildUniverse(facts);
  const plans = planTravel(g, facts);
  return { facts, g, plans, ships: planShips(g, facts, plans), traffic: buildTraffic(g, facts, plans) };
}

/** Every journey names a task that is still running. A review journey also names an in-progress review on that task. */
function support(facts: UniverseFacts, recordId: string) {
  const office = facts.office;
  return {
    task: !!office?.tasks.some((t) => t.id === recordId && t.state === "running"),
    review: !!office?.reviews.some((r) => r.state === "in_progress" && r.currentTaskId === recordId),
  };
}

function assertBacked(facts: UniverseFacts, journeys: Journey[], ships: ShipView[]) {
  assert.ok(journeys.length > 0, "the fixture records journeys, so the check is not empty");
  const travelling = ships.filter((s) => s.status === "in_transit");
  assert.deepEqual(travelling.map((s) => s.recordId).sort(), journeys.map((j) => j.recordId).sort());
  for (const j of journeys) {
    const row = support(facts, j.recordId);
    assert.equal(row.task, true, j.recordId);
    assert.equal(row.review, j.kind === "review", j.recordId);
    assert.match(j.record, new RegExp(j.recordId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    assert.equal(j.id, `${j.ship}:${j.recordId}`);
    assert.equal(j.label, "in transit");
  }
  for (const s of ships) {
    if (s.status === "docked") {
      assert.equal(s.recordId, null, s.ship);
      assert.equal(s.kind, null, s.ship);
      assert.equal(s.demo, false, s.ship);
    } else {
      const row = support(facts, s.recordId!);
      assert.equal(row.task, true, s.ship);
      assert.equal(row.review, s.kind === "review", s.ship);
    }
  }
  const flags = new Set(journeys.map((j) => j.demo));
  assert.equal(flags.size, 1, "one board never mixes demonstration journeys with real ones");
}

function activityEdges(g: UniverseGraph) {
  return g.edges.filter((e) => /task |review /.test(e.evidence) && /^(Running "|Working: |Review in progress|Demonstration: )/.test(e.label));
}

describe("17 Universe journeys match recorded rows", () => {
  it("backs every journey with a running task, an in-progress review, or a current worker lease", () => {
    const facts = sampleFacts({ simulated: false });
    const { g, plans, ships, traffic } = shown(facts);
    assert.equal(g.provenance, "real");
    assertBacked(facts, traffic.journeys, ships);
    assert.ok(traffic.journeys.some((j) => j.kind === "task" && j.recordId === "t-claude"));
    assert.ok(traffic.journeys.some((j) => j.kind === "review" && j.recordId === "t-chatgpt-review"));
    const leased = sampleFacts({ simulated: false });
    leased.office!.taskProjects = {};
    const leaseJourney = shown(leased).traffic.journeys.find((j) => j.recordId === "t-claude");
    assert.equal(leaseJourney?.kind, "worker lease");
    assert.ok(leased.overview!.workerActivity.workers.some((w) => w.leases.some((l) => l.taskId === "t-claude")));
    assert.ok(plans.filter((p) => p.destination).every((p) => support(facts, p.recordId!).task));
    for (const j of traffic.journeys) {
      assert.equal(j.demo, false, j.recordId);
      if (j.kind === "worker lease") {
        assert.ok(facts.overview!.workerActivity.workers.some((w) => w.leases.some((l) => l.taskId === j.recordId)));
      }
    }
    for (const e of activityEdges(g)) {
      assert.ok(e.kind === "task" || e.kind === "handoff" || e.kind === "operational", e.label);
      const task = /task ([A-Za-z0-9-]+)/.exec(e.evidence);
      const review = /review ([A-Za-z0-9-]+)/.exec(e.evidence);
      if (task) assert.equal(support(facts, task[1]!).task, true, e.evidence);
      if (review) assert.ok(facts.office!.reviews.some((r) => r.id === review[1] && r.state === "in_progress"), e.evidence);
    }
    assert.equal(g.edges.some((e) => e.kind === "demo"), false);
  });

  it("draws nothing when the record is missing, finished, closed, or only an ended lease", () => {
    const gone = sampleFacts();
    gone.office!.tasks = gone.office!.tasks.filter((t) => t.id !== "t-claude");
    assert.equal(shown(gone).traffic.journeys.some((j) => j.recordId === "t-claude"), false);

    const finished = sampleFacts();
    finished.office!.tasks = finished.office!.tasks.map((t) => (t.id === "t-claude" ? { ...t, state: "succeeded", finishedAt: SAMPLE_NOW } : t));
    assert.equal(shown(finished).traffic.journeys.some((j) => j.recordId === "t-claude"), false);
    assert.equal(shown(finished).ships.find((s) => s.ship === "claude")!.status, "docked");

    const closed = sampleFacts();
    closed.office!.reviews = closed.office!.reviews.map((r) => ({ ...r, state: "concluded" }));
    closed.office!.tasks = closed.office!.tasks.map((t) => (t.id === "t-chatgpt-review" ? { ...t, state: "succeeded", finishedAt: SAMPLE_NOW } : t));
    const afterClose = shown(closed);
    assert.equal(afterClose.traffic.journeys.some((j) => j.kind === "review"), false);
    assert.equal(afterClose.ships.find((s) => s.ship === "chatgpt")!.status, "docked");

    // The review row still says in progress, but the task it names has finished. That is not a journey.
    const staleReview = sampleFacts();
    staleReview.office!.tasks = staleReview.office!.tasks.map((t) => (t.id === "t-chatgpt-review" ? { ...t, state: "succeeded", finishedAt: SAMPLE_NOW - DAY } : t));
    assert.equal(shown(staleReview).traffic.journeys.some((j) => j.recordId === "t-chatgpt-review" || j.kind === "review"), false);

    const endedLease = sampleFacts();
    endedLease.office!.taskProjects = {};
    const worker = endedLease.overview!.workerActivity.workers.find((w) => w.leases.some((l) => l.taskId === "t-claude"))!;
    const [lease] = worker.leases.splice(worker.leases.findIndex((l) => l.taskId === "t-claude"), 1);
    endedLease.overview!.workerActivity.recent.push({ workerName: worker.name, taskId: lease!.taskId, title: lease!.title, state: "expired", endedAt: SAMPLE_NOW, reason: "The lease ended." });
    const parked = shown(endedLease);
    assert.equal(parked.ships.find((s) => s.ship === "claude")!.status, "docked");
    assert.equal(parked.traffic.journeys.some((j) => j.recordId === "t-claude"), false);

    const quiet = sampleFacts({ activity: "none" });
    quiet.office!.runs = [{ id: "run-old", taskId: "no-such-task", providerId: "worker-claude_code", modelId: "claude-code", locality: "local", finishedAt: SAMPLE_NOW - 1000, outcome: "succeeded", tokens: null, apiUsdMicro: null }];
    const idle = shown(quiet);
    assert.equal(idle.traffic.journeys.length, 0);
    assert.equal(idle.ships.some((s) => s.status === "in_transit"), false);
    assert.equal(idle.traffic.emptyText, "No recorded journeys");
  });

  it("keeps a still-running task on its journey however old the start is", () => {
    const facts = sampleFacts();
    const task = facts.office!.tasks.find((t) => t.id === "t-claude")!;
    task.startedAt = SAMPLE_NOW - 40 * DAY;
    const aged = shown(facts).traffic.journeys.find((j) => j.recordId === "t-claude");
    assert.ok(aged);
    assert.equal(aged!.demo, false);
    assert.equal(aged!.kind, "task");
    task.state = "succeeded";
    task.finishedAt = SAMPLE_NOW - 39 * DAY;
    assert.equal(shown(facts).traffic.journeys.some((j) => j.recordId === "t-claude"), false);
  });

  it("labels simulated and fixture journeys as demonstrations and never draws them as real links", () => {
    for (const facts of [sampleFacts({ simulated: true }), sampleFacts({ fixture: true }), sampleFacts({ simulated: true, fixture: true })]) {
      const { g, plans, ships, traffic } = shown(facts);
      assert.notEqual(g.provenance, "real");
      assertBacked(facts, traffic.journeys, ships);
      assert.ok(traffic.journeys.every((j) => j.demo));
      assert.ok(ships.filter((s) => s.status === "in_transit").every((s) => s.demo && s.reason.startsWith("Demonstration (not real work): ")));
      assert.ok(plans.filter((p) => p.activity !== "decorative-idle").every((p) => p.demo && p.reason.startsWith("Demonstration (not real work): ")));
      assert.ok(traffic.reviews.every((r) => r.demo));
      assert.ok(traffic.beacons.every((b) => b.demo));
      for (const e of activityEdges(g)) {
        assert.equal(e.kind, "demo", e.label);
        assert.match(e.label, /^Demonstration: /);
      }
      assert.equal(g.edges.some((e) => (e.kind === "task" || e.kind === "handoff" || e.kind === "operational") && /^Running "|^Working: |^Review in progress/.test(e.label)), false);
    }
    const real = shown(sampleFacts({ simulated: false }));
    assert.ok(real.traffic.journeys.every((j) => j.demo === false));
    assert.equal(real.g.edges.some((e) => e.kind === "demo"), false);
    assert.ok(real.traffic.reviews.every((r) => r.demo === false));
  });

  it("does not invent a real journey when the overview is missing, or show any journey to a viewer", () => {
    const missing = { ...sampleFacts({ simulated: false }), overview: null };
    const { g, plans, traffic, ships } = shown(missing);
    assert.equal(g.provenance, "unknown");
    assert.equal(activityEdges(g).length, 0);
    assert.equal(plans.some((p) => p.destination && p.demo === false), false);
    assert.equal(traffic.journeys.some((j) => j.demo === false), false);
    assert.equal(ships.some((s) => s.status === "in_transit" && s.demo === false), false);

    for (const role of ["viewer", "none"] as const) {
      const board = shown(sampleFacts({ viewer: role }));
      assert.equal(board.traffic.visible, false);
      assert.equal(board.traffic.journeys.length, 0);
      assert.equal(board.ships.some((s) => s.status === "in_transit"), false);
    }
  });

  it("plans journeys without calling the network", () => {
    for (const name of ["travel.ts", "ships.ts", "traffic.ts", "model.ts"]) {
      const src = read(name);
      assert.equal(/\bfetch\s*\(|XMLHttpRequest|\bPOST\b|\bPUT\b|\bPATCH\b|\bDELETE\b/.test(src), false, name);
    }
  });
});
