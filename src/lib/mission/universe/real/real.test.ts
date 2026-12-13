import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { visibleGraph } from "../access.ts";
import { chooseRenderer, type Environment } from "../fallback.ts";
import { sampleFacts } from "../fixtures.ts";
import { buildUniverse } from "../model.ts";
import { planShips, type ShipView } from "../ships.ts";
import { planTravel } from "../travel.ts";
import { MAX_TRANSITION_MS, planTransition, poseToPosition, positionToPose, sampleTransition, shortestAngle, type OrbitPose } from "./camera.ts";
import { adaptScale, chooseProfile, effectivePixelRatio, frameIntervalMs, PROFILES, PROFILE_IDS, shouldRun } from "./profiles.ts";
import { DEFAULT_MOTION, initialMotion, makePath, pathCurvature, poseAt, stepMotion } from "./ship-motion.ts";
import { facilityGlow, pickSlice, planetShadowFactor, realShipLod, shipJourney } from "./slice.ts";

const strong: Environment = { webgl: true, reducedMotion: false, saveData: false, deviceMemory: 8, cores: 12, smallTouch: false };
const setup = (facts = sampleFacts({ simulated: false })) => { const g = buildUniverse(facts); const plans = planTravel(g, facts); return { facts, g, plans, ships: planShips(g, facts, plans) }; };

describe("real: renderer choice", () => {
  it("only chooses the realistic view when the person asks, and still needs WebGL", () => {
    assert.equal(chooseRenderer(strong).mode, "3d");
    assert.equal(chooseRenderer(strong, "real").mode, "real");
    assert.equal(chooseRenderer({ ...strong, webgl: false }, "real").mode, "2d");
    assert.equal(chooseRenderer(strong, "2d").mode, "2d");
  });
});

describe("real: profiles", () => {
  const ctx = { tablet: false, lightweight: false };
  it("defines six profiles with the agreed frame targets", () => {
    assert.deepEqual([...PROFILE_IDS], ["cinematic", "high", "balanced", "low", "ambient", "static"]);
    assert.equal(PROFILES.cinematic.frameCap, 60); assert.equal(PROFILES.high.frameCap, 60); assert.equal(PROFILES.balanced.frameCap, 60);
    assert.equal(PROFILES.balanced.floorFps, 30); assert.equal(PROFILES.low.frameCap, 30);
    assert.ok(PROFILES.ambient.frameCap! <= 15); assert.equal(PROFILES.static.frameCap, null);
  });
  it("changes meaningful settings between profiles", () => {
    const keys = ["pixelRatioCap", "bloom", "textureSize", "shadows", "clouds", "atmosphere", "frameCap"] as const;
    for (const k of keys) assert.ok(new Set(PROFILE_IDS.map((i) => PROFILES[i][k])).size > 1, k);
    assert.equal(PROFILES.static.frameCap, null);
    assert.equal(frameIntervalMs(PROFILES.static), 0);
    assert.ok(Math.abs(frameIntervalMs(PROFILES.low) - 1000 / 30) < 1e-9);
  });
  it("picks automatically from device signals and favours responsiveness", () => {
    assert.equal(chooseProfile(strong, ctx).profile.id, "high");
    assert.notEqual(chooseProfile(strong, ctx).profile.id, "cinematic");
    assert.equal(chooseProfile({ ...strong, cores: 6, deviceMemory: 8 }, ctx).profile.id, "balanced");
    assert.equal(chooseProfile({ ...strong, deviceMemory: 2 }, ctx).profile.id, "low");
    assert.equal(chooseProfile({ ...strong, saveData: true }, ctx).profile.id, "low");
    assert.equal(chooseProfile({ ...strong, reducedMotion: true }, ctx).profile.id, "static");
  });
  it("gives the tablet Balanced or Low, and Ambient for the lightweight view", () => {
    assert.equal(chooseProfile({ ...strong, smallTouch: true, cores: 8, deviceMemory: 6 }, { tablet: true, lightweight: false }).profile.id, "balanced");
    assert.equal(chooseProfile({ ...strong, smallTouch: true, cores: 4, deviceMemory: 4 }, { tablet: true, lightweight: false }).profile.id, "low");
    assert.equal(chooseProfile(strong, { tablet: true, lightweight: true }).profile.id, "ambient");
  });
  it("lets the person override, and an override always wins", () => {
    const c = chooseProfile({ ...strong, reducedMotion: true, deviceMemory: 1 }, ctx, "cinematic");
    assert.equal(c.profile.id, "cinematic"); assert.equal(c.automatic, false);
  });
  it("lowers the render scale when frames run long and recovers slowly, within bounds", () => {
    const p = PROFILES.high;
    let s = { scale: 1, over: 0, under: 0 };
    for (let i = 0; i < 60; i++) s = adaptScale(s, 40, p);
    assert.ok(s.scale < 1 && s.scale >= p.minScale);
    for (let i = 0; i < 3000; i++) s = adaptScale(s, 5, p);
    assert.equal(s.scale, 1);
    let t = { scale: 1, over: 0, under: 0 };
    for (let i = 0; i < 400; i++) t = adaptScale(t, 200, p);
    assert.equal(t.scale, p.minScale);
    assert.equal(adaptScale({ scale: 0.8, over: 0, under: 0 }, 100, PROFILES.static).scale, 1);
  });
  it("never exceeds the pixel ratio cap and stops when hidden, off screen, lost or disposed", () => {
    assert.equal(effectivePixelRatio(3, PROFILES.low, 1), 1);
    assert.ok(effectivePixelRatio(3, PROFILES.cinematic, 0.5) <= 1);
    assert.equal(shouldRun({ documentHidden: false, onScreen: true, lost: false, disposed: false }), true);
    for (const k of ["documentHidden", "lost", "disposed"] as const) assert.equal(shouldRun({ documentHidden: false, onScreen: true, lost: false, disposed: false, [k]: true }), false, k);
    assert.equal(shouldRun({ documentHidden: false, onScreen: false, lost: false, disposed: false }), false);
  });
});

describe("real: camera transition", () => {
  const a: OrbitPose = { target: { x: 0, y: 0, z: 0 }, azimuth: 0.2, elevation: 0.5, distance: 150 };
  const b: OrbitPose = { target: { x: 60, y: 0, z: -20 }, azimuth: 2.4, elevation: 0.2, distance: 20 };
  it("never takes longer than 2.5 seconds, and starts and ends where it should", () => {
    const plan = planTransition(a, { ...b, target: { x: 4000, y: 0, z: 4000 }, distance: 1 });
    assert.ok(plan.durationMs <= MAX_TRANSITION_MS && plan.durationMs >= 900);
    const p = planTransition(a, b);
    const s0 = sampleTransition(p, 0);
    assert.equal(s0.done, false); assert.ok(Math.abs(s0.pose.distance - a.distance) < 1e-6);
    const end = sampleTransition(p, p.durationMs);
    assert.equal(end.done, true); assert.deepEqual(end.pose, b);
  });
  it("moves monotonically in progress and arcs rather than cutting straight", () => {
    const p = planTransition(a, b);
    let last = -1, maxD = 0;
    for (let t = 0; t <= p.durationMs; t += 40) { const s = sampleTransition(p, t); assert.ok(s.progress >= last); last = s.progress; maxD = Math.max(maxD, s.pose.distance); }
    assert.ok(maxD > a.distance * 0.99);
  });
  it("snaps instantly on skip and on reduced motion", () => {
    const p = planTransition(a, b);
    const skip = sampleTransition(p, Number.POSITIVE_INFINITY);
    assert.equal(skip.done, true); assert.deepEqual(skip.pose, b);
    const rm = planTransition(a, b, { reducedMotion: true });
    assert.equal(rm.durationMs, 0); assert.equal(sampleTransition(rm, 0).done, true);
  });
  it("takes the short way round and converts poses both ways", () => {
    assert.ok(Math.abs(shortestAngle(3.0, -3.0)) < 0.3);
    const pose = positionToPose(poseToPosition(b), b.target);
    assert.ok(Math.abs(pose.distance - b.distance) < 1e-6 && Math.abs(pose.azimuth - b.azimuth) < 1e-6 && Math.abs(pose.elevation - b.elevation) < 1e-6);
  });
});

describe("real: ship motion kinematics", () => {
  const path = makePath({ x: 30, y: 0, z: 0 }, { x: 80, y: 4, z: 60 });
  const run = (active: (t: number) => boolean, seconds: number, allowMotion = true) => {
    let st = initialMotion(); const trace = [st]; const dt = 1 / 60;
    for (let i = 0; i < seconds * 60; i++) { st = stepMotion(st, path, { active: active(i * dt), allowMotion }, dt); trace.push(st); }
    return trace;
  };
  it("stays docked at home forever when there is no journey record", () => {
    for (const st of run(() => false, 20)) { assert.equal(st.s, 0); assert.equal(st.phase, "docked"); assert.equal(st.dockedAt, "home"); assert.equal(st.thrusting, false); }
  });
  it("accelerates and decelerates within the limits, never overshoots, and docks at the destination", () => {
    const trace = run(() => true, 40);
    const dt = 1 / 60;
    for (let i = 1; i < trace.length; i++) {
      const dv = Math.abs(trace[i]!.v - trace[i - 1]!.v) / dt;
      // The last step onto the stopping point can show up to twice the braking rate: that is the 60 Hz time step, not a jump.
      assert.ok(dv <= 2 * Math.max(DEFAULT_MOTION.accel, DEFAULT_MOTION.decel), `acceleration ${dv}`);
      if (!(trace[i]!.dockedAt && !trace[i - 1]!.dockedAt)) assert.ok(dv <= Math.max(DEFAULT_MOTION.accel, DEFAULT_MOTION.decel) + 1e-6, `acceleration ${dv}`);
      assert.ok(trace[i]!.s <= path.length + 1e-9 && trace[i]!.s >= 0);
      assert.ok(Math.abs(trace[i]!.v) <= DEFAULT_MOTION.vMax + 1e-9);
    }
    const last = trace.at(-1)!;
    assert.equal(last.dockedAt, "destination"); assert.equal(last.phase, "holding"); assert.equal(last.s, path.length); assert.equal(last.v, 0);
    assert.ok(trace.some((t) => t.phase === "departing") && trace.some((t) => t.phase === "docking"));
  });
  it("slows to a crawl on the final approach and shows docking lights only then", () => {
    const trace = run(() => true, 40);
    for (const st of trace) {
      if (path.length - st.s < DEFAULT_MOTION.dockRange * 0.5 && st.s < path.length) assert.ok(Math.abs(st.v) <= DEFAULT_MOTION.vDock * 0.75 + 0.2, `final approach speed ${st.v}`);
      if (st.docking) assert.ok(path.length - st.s <= DEFAULT_MOTION.dockRange + 1e-9);
    }
    assert.equal(trace[0]!.docking, false);
  });
  it("shows exhaust only while thrusting, never while docked, coasting down or braking", () => {
    const trace = run(() => true, 40);
    assert.ok(trace.some((t) => t.thrusting));
    for (const st of trace) { if (st.dockedAt) assert.equal(st.thrusting, false); if (st.phase === "braking" || st.phase === "docking") assert.equal(st.thrusting, false); }
  });
  it("keeps banking bounded and level when stopped", () => {
    const trace = run(() => true, 40);
    for (const st of trace) assert.ok(Math.abs(st.bank) <= DEFAULT_MOTION.maxBank + 1e-9);
    assert.ok(trace.some((t) => Math.abs(t.bank) > 0.01), "an arc should bank a little");
    assert.equal(trace.at(-1)!.bank, 0);
    assert.notEqual(pathCurvature(path, path.length / 2), 0);
  });
  it("flies home if the record disappears mid-flight, and never reports docking at the destination without a record", () => {
    const trace = run((t) => t < 4, 40);
    assert.ok(trace.some((t) => t.phase === "returning"));
    for (const st of trace) if (st.dockedAt === "destination") assert.fail("docked at a destination with no record");
    const last = trace.at(-1)!;
    assert.equal(last.s, 0); assert.equal(last.dockedAt, "home");
    const mid = trace.find((t) => t.phase === "returning")!;
    assert.ok(mid.s > 0 && mid.s < path.length);
  });
  it("holds still when motion is not allowed (reduced motion, Static) and never shows an unfinished journey as arrived", () => {
    const up = run(() => true, 1, false).at(-1)!;
    assert.ok(up.s > 0 && up.s < path.length); assert.equal(up.dockedAt, null); assert.equal(up.docking, false); assert.equal(up.thrusting, false); assert.equal(up.v, 0);
    assert.equal(run(() => false, 1, false).at(-1)!.s, 0);
  });
  it("points the nose along the direction of travel and keeps heading and up perpendicular", () => {
    const trace = run(() => true, 8);
    const st = trace[200]!;
    const pose = poseAt(path, st);
    assert.ok(Math.abs(Math.hypot(pose.heading.x, pose.heading.y, pose.heading.z) - 1) < 1e-9);
    assert.ok(Math.abs(pose.heading.x * pose.up.x + pose.heading.y * pose.up.y + pose.heading.z * pose.up.z) < 1e-6);
    assert.ok(pose.heading.x > 0 || pose.heading.z > 0);
  });
});

describe("real: no travel without a record, and access", () => {
  it("only a ship with a journey record may leave home", () => {
    const s = setup();
    const claude = s.ships.find((x) => x.ship === "claude")!;
    const j = shipJourney(claude);
    assert.equal(j.active, true); assert.equal(j.destination, "project:p1"); assert.equal(j.recordId, "t-claude");
    const idle = setup(sampleFacts({ activity: "none" }));
    for (const v of idle.ships) assert.equal(shipJourney(v).active, false, v.ship);
    const noRecord: ShipView = { ...claude, recordId: null };
    assert.equal(shipJourney(noRecord).active, false);
    assert.equal(shipJourney({ ...claude, available: false }).active, false);
    assert.equal(shipJourney({ ...claude, kind: null }).active, false);
    assert.equal(shipJourney({ ...claude, at: claude.home }).active, false);
    assert.equal(shipJourney(undefined).active, false);
  });
  it("carries the demonstration flag through for fixture journeys", () => {
    const s = setup(sampleFacts({ fixture: true, simulated: true }));
    const j = shipJourney(s.ships.find((x) => x.ship === "claude")!);
    assert.equal(j.demo, true);
  });
  it("builds the slice only from the visible graph: a viewer or companion session gets the station and nothing else", () => {
    const s = setup();
    for (const role of ["viewer", "none"] as const) {
      const slice = pickSlice(visibleGraph(s.g, role), s.ships);
      assert.ok(slice.station); assert.equal(slice.claude, null); assert.equal(slice.project, null);
      const json = JSON.stringify(slice);
      assert.ok(!/Tolra|RDH|Build AI|Rebuild the booking/.test(json), "project names must not reach the slice");
    }
    const op = pickSlice(visibleGraph(s.g, "operator"), s.ships);
    assert.equal(op.claude?.id, "agent:claude"); assert.equal(op.project?.id, "project:p1");
  });
  it("dims facility lights from real state and never lights a planned world", () => {
    assert.equal(facilityGlow("operational", "record"), 1);
    assert.ok(facilityGlow("degraded", "record") < facilityGlow("unverified", "record"));
    assert.ok(facilityGlow("unverified", "record") < facilityGlow("operational", "record"));
    assert.equal(facilityGlow("operational", "planned"), 0);
    assert.equal(facilityGlow("not_configured", "record"), 0);
  });
  it("approximates planet shadow and picks level of detail by distance", () => {
    const sun = { x: 1, y: 0, z: 0 };
    assert.equal(planetShadowFactor({ x: -50, y: 0, z: 0 }, sun, [{ pos: { x: 0, y: 0, z: 0 }, radius: 10 }]), 1);
    assert.equal(planetShadowFactor({ x: -50, y: 30, z: 0 }, sun, [{ pos: { x: 0, y: 0, z: 0 }, radius: 10 }]), 0);
    assert.equal(planetShadowFactor({ x: 50, y: 0, z: 0 }, sun, [{ pos: { x: 0, y: 0, z: 0 }, radius: 10 }]), 0);
    assert.equal(realShipLod(10, 2), 0); assert.equal(realShipLod(30, 2), 1); assert.equal(realShipLod(500, 2), 2);
  });
});
