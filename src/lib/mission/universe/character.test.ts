import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { aboard, characterPose, CREW_CLIP_NAMES, crewClip, crewFrame, RESTING_POSE } from "./character.ts";
import type { RoamPhase } from "./ambient.ts";

const PHASES: RoamPhase[] = ["resting", "setting off", "travelling", "visiting", "heading home", "pottering"];

describe("AI characters", () => {
  it("are never working, whatever they are doing", () => {
    for (const ph of PHASES) for (let t = 0; t < 60; t += 0.37) assert.equal(characterPose("claude", ph, t).working, false);
  });

  it("light the thruster only when moving, and keep it off at rest and on a visit", () => {
    for (let t = 0; t < 30; t += 0.5) {
      assert.ok(characterPose("gemini", "travelling", t).flame > 0.5);
      assert.ok(characterPose("gemini", "heading home", t).flame > 0.5);
      assert.equal(characterPose("gemini", "resting", t).flame, 0);
      assert.equal(characterPose("gemini", "visiting", t).flame, 0);
    }
  });

  it("wave at the world they visit, now and then", () => {
    let waved = 0, down = 0;
    for (let t = 0; t < 30; t += 0.1) {
      const p = characterPose("grok", "visiting", t);
      if (p.armRight > 1.5) waved++;
      else down++;
    }
    assert.ok(waved > 20 && down > 20, `waved ${waved}, down ${down}`);
  });

  it("lean into trips and into turns, within limits", () => {
    assert.ok(characterPose("qwen", "travelling", 3).lean > 0.2);
    assert.equal(characterPose("qwen", "resting", 3).lean, 0);
    assert.ok(characterPose("qwen", "travelling", 3, 1).bank < 0);
    assert.ok(characterPose("qwen", "travelling", 3, -1).bank > 0);
    assert.ok(Math.abs(characterPose("qwen", "travelling", 3, 50).bank) <= 0.45);
  });

  it("move all the time when allowed: the pose changes from moment to moment", () => {
    for (const ph of PHASES) {
      const a = characterPose("sys", ph, 1), b = characterPose("sys", ph, 1.4);
      assert.notDeepEqual(a, b, ph);
    }
  });

  it("do not bob in step with each other", () => {
    assert.notEqual(characterPose("claude", "resting", 5).bob, characterPose("gemini", "resting", 5).bob);
  });

  it("stay exactly still under reduced motion or the Static quality", () => {
    for (const ph of PHASES) for (const t of [0, 3.3, 1000]) assert.deepEqual(characterPose("meta", ph, t, 2, true), RESTING_POSE);
    assert.equal(RESTING_POSE.flame, 0);
    assert.equal(RESTING_POSE.bob, 0);
  });
});

describe("the AIs' own art in the Universe", () => {
  it("walks while travelling or pottering, celebrates on a visit, rests at home, and never works", () => {
    for (const p of ["travelling", "heading home", "setting off"] as const) assert.equal(crewClip(p), "ride");
    assert.equal(crewClip("pottering"), "walk");
    assert.equal(crewClip("visiting"), "visit");
    assert.equal(crewClip("resting"), "rest");
    assert.equal(crewClip(null), "rest");
    const all = Object.values(CREW_CLIP_NAMES).flat();
    assert.ok(all.every((n) => !/^(type|sit|seated|standup)_/.test(n)), "no working clip is ever used");
  });

  it("ride their ship between worlds and stay aboard when parked, stepping off only to potter round home", () => {
    for (const p of ["travelling", "heading home", "setting off", "visiting", "resting"] as const) assert.equal(aboard(p), true);
    assert.equal(aboard(null), true);
    assert.equal(aboard("pottering"), false);
  });

  it("loops frames at the clip's rate and holds the first frame when still", () => {
    assert.equal(crewFrame(0, 8, 10), 0);
    assert.equal(crewFrame(0.35, 8, 10), 3);
    assert.equal(crewFrame(1.05, 8, 10), 2);
    assert.equal(crewFrame(5, 8, 10, true), 0);
    assert.equal(crewFrame(5, 1, 10), 0);
    assert.equal(crewFrame(Number.NaN, 8, 10), 0);
  });
});
