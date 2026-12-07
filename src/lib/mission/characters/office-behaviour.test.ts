import assert from "node:assert/strict";
import { it } from "node:test";
import { capabilityRegistry, type CapabilityEvidence } from "../agents/capabilities.ts";
import type { SysMonitoringView } from "../sys/monitoring.ts";
import { characterIds, type CharacterManifest } from "./manifest.ts";
import { officeState, type CharacterStatus, type OfficeSnapshot, type OfficeTask } from "./office-state.ts";
import { positionFor } from "./office-layout.ts";
import { callHome, createWorld, seeded, step, type World } from "./office-sim.ts";
import {
  SCREEN_CHECK_SECONDS, advanceCheck, deskScreen, facingPiece, hasTypingFrames, idlePoses, isChecking, isoPose, noScreenCheck, noteReadings, poseLabel, readingStamps, seatPhase, sofaPoses, sysCanCheck,
} from "./office-behaviour.ts";

const NOW = Date.UTC(2026, 11, 7, 12);
const evidence = (over: Partial<CapabilityEvidence> = {}): CapabilityEvidence => ({ workerExecutors: [], workerOnline: false, localModels: [], cloudBlockers: {}, succeededRoutes: [], ...over });
const claudeReady = { workerOnline: true, workerExecutors: [{ id: "claude_code", verified: true, models: [] }] };
const snap = (over: Partial<OfficeSnapshot> = {}, ev: Partial<CapabilityEvidence> = claudeReady): OfficeSnapshot => ({
  at: NOW, ozo: { configured: true, admission: null, generation: "idle", warmModel: null }, tasks: [], runs: [], approvals: [], reviews: [], workers: [],
  capabilities: capabilityRegistry(evidence(ev)), localModels: [], inferenceBusy: false, ...over,
});
const task = (over: Partial<OfficeTask> = {}): OfficeTask => ({ id: "t-1", agentId: "builder", title: "Contact section", kind: "coding", state: "running", providerId: "worker-claude_code", modelId: "default", createdAt: NOW - 60_000, startedAt: NOW - 30_000, finishedAt: null, ...over });
const counts = { online: 2, offline: 0, pending: 0, maintenance: 0, stale: 0, unknown: 0, unmonitored: 0 };
const monitoring = (at: number, over: Partial<SysMonitoringView> = {}): SysMonitoringView => ({ source: "uptime-kuma", status: "current", presence: "available", reason: "Watching 2 services: 2 online.", statusPage: "homelab", lastReportAt: at, lastSuccessfulAt: at, counts, monitors: [], truncated: false, ...over });
const of = (s: OfficeSnapshot, id: string) => officeState(s).find((c) => c.id === id)!;

/** Runs the office for `seconds` in 0.1 s steps. */
function run(world: World, statuses: CharacterStatus[], seconds: number, rng = seeded(3), each?: (w: World) => void) {
  for (let t = 0; t < seconds; t += 0.1) { step(world, statuses, 0.1, rng); each?.(world); }
}
const agentOf = (w: World, id: string) => w.agents.find((a) => a.id === id)!;
const manifestWith = (typeFrames: boolean) => ({ characters: Object.fromEntries(characterIds.map((id) => [id, { states: typeFrames && id === "claude" ? { type: {} } : {} }])) }) as unknown as CharacterManifest;

it("sits at its own desk only while a real task is running, typing only if typing frames exist", () => {
  const statuses = officeState(snap({ tasks: [task()] }));
  const claude = statuses.find((s) => s.id === "claude")!;
  assert.equal(claude.presence, "live");
  const world = createWorld(statuses, seeded(1));
  run(world, statuses, 1);
  const agent = agentOf(world, "claude");
  assert.equal(agent.activity, "working");
  assert.deepEqual({ x: agent.x, y: agent.y }, positionFor(claude, statuses), "at its own station");
  assert.equal(isoPose(agent, claude, { typingFrames: false, checking: false }), "seated");
  assert.equal(isoPose(agent, claude, { typingFrames: true, checking: false }), "seated-typing");
  assert.equal(hasTypingFrames(manifestWith(false), "claude"), false, "no character has typing frames today");
  assert.equal(hasTypingFrames(manifestWith(true), "claude"), true);
  assert.deepEqual(deskScreen(claude), { mode: "working", text: "Working on a recorded task" });

  // The same character with no task: available, not seated, screen on standby. A queued task is not running work.
  for (const s of [snap(), snap({ tasks: [task({ state: "queued", startedAt: null })] }), snap({ tasks: [task({ state: "succeeded", finishedAt: NOW - 600_000 })] })]) {
    const st = officeState(s);
    const w = createWorld(st, seeded(1));
    run(w, st, 1);
    const c = st.find((x) => x.id === "claude")!;
    assert.notEqual(isoPose(agentOf(w, "claude"), c, { typingFrames: true, checking: false }), "seated");
    assert.notEqual(isoPose(agentOf(w, "claude"), c, { typingFrames: true, checking: false }), "seated-typing");
    assert.equal(deskScreen(c).mode, "available");
  }
  // A fixture task animates nobody and lights no screen.
  const fixture = officeState(snap({ tasks: [task({ providerId: "fixture", modelId: "fixture-small" })] }));
  assert.ok(fixture.every((s) => deskScreen(s).mode !== "working"));
});

it("walks to the approvals station only while a real approval is pending, and back when it is decided", () => {
  const waiting = officeState(snap({ tasks: [task({ state: "awaiting_approval", startedAt: null })], approvals: [{ id: "a-1", taskId: "t-1", state: "pending" }] }));
  const claude = waiting.find((s) => s.id === "claude")!;
  assert.equal(claude.place, "approvals");
  const idle = officeState(snap());
  const world = createWorld(idle, seeded(2));
  run(world, waiting, 30);
  const agent = agentOf(world, "claude");
  assert.deepEqual({ x: agent.x, y: agent.y }, positionFor(claude, waiting));
  assert.equal(isoPose(agent, claude, { typingFrames: false, checking: false }), "approvals");
  assert.deepEqual(deskScreen(claude), { mode: "away", text: "Waiting for your approval" });
  // Approved: the task runs, and Claude walks back to sit at the desk.
  const approved = officeState(snap({ tasks: [task()], approvals: [{ id: "a-1", taskId: "t-1", state: "approved" }] }));
  run(world, approved, 30);
  assert.deepEqual({ x: agent.x, y: agent.y }, positionFor(approved.find((s) => s.id === "claude")!, approved));
  assert.equal(isoPose(agent, approved.find((s) => s.id === "claude")!, { typingFrames: false, checking: false }), "seated");
  // Nobody else went to the approvals station.
  for (const s of waiting) if (s.id !== "claude") assert.notEqual(s.place, "approvals", s.id);
});

it("Sys looks at his screens only when a new reading arrives, judged by the reading's own timestamp", () => {
  let check = noScreenCheck;
  // The first reading a page sees is a baseline, not a new reading.
  let r = noteReadings(check, readingStamps(snap({ monitoring: monitoring(NOW) })));
  check = r.check;
  assert.equal(r.started, false);
  // Polling again with the same reading: nothing.
  r = noteReadings(check, readingStamps(snap({ at: NOW + 5_000, monitoring: monitoring(NOW) })));
  check = r.check;
  assert.equal(r.started, false);
  // A newer reading: he goes to look, for SCREEN_CHECK_SECONDS once he is at his desk.
  r = noteReadings(check, readingStamps(snap({ monitoring: monitoring(NOW + 30_000) })));
  check = r.check;
  assert.equal(r.started, true);
  assert.equal(check.due, true);
  assert.equal(isChecking(advanceCheck(check, false, 10), false, 10), false, "not while still walking");
  check = advanceCheck(check, true, 12);
  assert.equal(isChecking(check, true, 12 + SCREEN_CHECK_SECONDS - 0.1), true);
  assert.equal(isChecking(check, true, 12 + SCREEN_CHECK_SECONDS + 0.1), false);
  // A new desktop security reading counts too; a source going quiet does not.
  r = noteReadings(check, { monitoring: NOW + 30_000, windows: NOW + 31_000 });
  assert.equal(r.started, true);
  r = noteReadings(r.check, { monitoring: null, windows: NOW + 31_000 });
  assert.equal(r.started, false);
  // No snapshot (no feed): nothing.
  assert.equal(noteReadings(r.check, readingStamps(null)).started, false);
  assert.equal(r.check.readings, 2);
});

it("Sys only goes to check while his real status has him available; a reading while he is not is not saved up", () => {
  const available = of(snap({ monitoring: monitoring(NOW) }), "sys");
  assert.equal(sysCanCheck(available), true);
  const asleep = of(snap({ monitoring: monitoring(NOW, { status: "unavailable", presence: "disconnected", reason: "Monitoring unavailable: Kuma did not answer.", counts: null }) }), "sys");
  assert.equal(sysCanCheck(asleep), false);
  assert.equal(sysCanCheck(of(snap(), "sys")), false, "not connected");
  let check = noteReadings(noScreenCheck, { monitoring: NOW, windows: null }).check;
  const r = noteReadings(check, { monitoring: NOW + 30_000, windows: null }, false);
  assert.equal(r.started, false);
  check = advanceCheck(r.check, true, 100);
  assert.equal(isChecking(check, true, 100), false);
});

it("a new reading brings a strolling Sys back to his desk, where he stays while he looks", () => {
  const statuses = officeState(snap({ monitoring: monitoring(NOW) }));
  const sys = statuses.find((s) => s.id === "sys")!;
  const world = createWorld(statuses, seeded(5));
  const agent = agentOf(world, "sys");
  agent.restless = 0; // make him stroll now
  run(world, statuses, 3);
  assert.equal(agent.wandering, true, "he set off on a stroll");
  assert.equal(callHome(world, "sys", SCREEN_CHECK_SECONDS + 1), true);
  assert.equal(agent.wandering, false);
  let arrived = -1;
  run(world, statuses, 40, seeded(5), (w) => { if (arrived < 0 && agent.activity === "idle") arrived = w.time; });
  assert.ok(arrived > 0, "he got back to his desk");
  assert.deepEqual({ x: agent.x, y: agent.y }, positionFor(sys, statuses));
  assert.equal(isoPose(agent, sys, { typingFrames: false, checking: true }), "checking-screens");
  assert.deepEqual(deskScreen(sys, true), { mode: "checking", text: "New reading" });
  // He does not wander off again for the length of the look.
  const w2 = createWorld(statuses, seeded(9));
  const a2 = agentOf(w2, "sys");
  callHome(w2, "sys", SCREEN_CHECK_SECONDS + 1);
  let left = false;
  run(w2, statuses, SCREEN_CHECK_SECONDS, seeded(9), () => { if (a2.wandering) left = true; });
  assert.equal(left, false);
  // Asleep or not connected, he is not moved.
  const asleep = officeState(snap({ monitoring: monitoring(NOW, { status: "unavailable", presence: "disconnected", reason: "Monitoring unavailable.", counts: null }) }));
  const w3 = createWorld(asleep, seeded(1));
  run(w3, asleep, 1);
  const before = { ...agentOf(w3, "sys") };
  assert.equal(callHome(w3, "sys", 7), false);
  assert.equal(agentOf(w3, "sys").x, before.x);
});

it("idle strolls stay idle: labelled idle, never seated or working, and screens never invent work", () => {
  const statuses = officeState(snap({ monitoring: monitoring(NOW) }));
  const world = createWorld(statuses, seeded(11));
  for (const a of world.agents) a.restless = 0;
  const seen = new Set<string>();
  run(world, statuses, 60, seeded(11), (w) => {
    for (const a of w.agents) {
      const s = statuses.find((x) => x.id === a.id);
      const pose = isoPose(a, s, { typingFrames: true, checking: false });
      if (a.wandering) { assert.ok(idlePoses.has(pose), `${a.id} on an idle trip is ${pose}`); assert.match(poseLabel[pose], /^Idle/); seen.add(a.id); }
      assert.notEqual(pose, "seated");
      assert.notEqual(pose, "seated-typing");
    }
  });
  assert.ok(seen.size >= 2, `only ${seen.size} strolled`);
  for (const s of statuses) assert.notEqual(deskScreen(s).mode, "working", s.id);
  assert.deepEqual(deskScreen(statuses.find((s) => s.id === "grok")), { mode: "off", text: "Not connected" });
  assert.deepEqual(deskScreen({ ...statuses.find((s) => s.id === "claude")!, presence: "disconnected" }), { mode: "disconnected", text: "Disconnected" });
});

it("a settled character faces what its pose is about, and only resting poses (and the simulated idle sofa) sit on the sofa", () => {
  assert.equal(facingPiece("seated", "claude"), "claude");
  assert.equal(facingPiece("seated-typing", "claude"), "claude");
  assert.equal(facingPiece("checking-screens", "sys"), "sys");
  assert.equal(facingPiece("approvals", "chatgpt"), "approvals");
  assert.equal(facingPiece("talking", "gemini"), "collab");
  for (const pose of ["idle", "strolling", "walking", "resting", "sleeping", "absent"] as const) assert.equal(facingPiece(pose, "ozo"), null, pose);
  assert.equal(facingPiece("inspecting", "sys"), "sys");
  assert.equal(facingPiece("idle-doze", "gemini"), "gemini");
  assert.deepEqual([...sofaPoses].sort(), ["absent", "idle-sofa", "resting", "sleeping"]);
});

it("sitting down plays once when a character becomes seated, standing up plays in reverse only while it stays put", () => {
  // No sit-down frames: no transition at all.
  assert.deepEqual(seatPhase(true, 1000, 1100, null, false), { phase: "seated" });
  // Opening the office on someone already seated does not replay sitting down.
  assert.deepEqual(seatPhase(true, -Infinity, 5000, 550, false), { phase: "seated" });
  assert.deepEqual(seatPhase(true, 1000, 1200, 550, false), { phase: "sitting-down", elapsed: 200 });
  assert.deepEqual(seatPhase(true, 1000, 1600, 550, false), { phase: "seated" });
  assert.deepEqual(seatPhase(false, 1000, 1100, 550, false), { phase: "standing-up", elapsed: 100 });
  assert.deepEqual(seatPhase(false, 1000, 1100, 550, true), { phase: "standing" }, "walking away cuts straight to the walk");
  assert.deepEqual(seatPhase(false, 1000, 2000, 550, false), { phase: "standing" });
});
