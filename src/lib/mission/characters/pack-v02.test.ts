import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { decodePng } from "./png.ts";
import { chooseClip, clipFrame, floorDeltaToScreen, nextHeading, nextMotion, parsePackManifest, rearFacing, standUpHold, usesPack, type Motion, type MotionInput, type PackClip } from "./pack-v02.ts";
import { characterIds } from "./manifest.ts";

const ROOT = new URL("../../../../", import.meta.url);
const read = (p: string) => readFileSync(new URL(p, ROOT));
const pack = () => parsePackManifest(JSON.parse(read("public/characters/v0.2/manifest.json").toString("utf8")));

it("v0.2 runtime files are byte-for-byte copies of the stored pack, and v0.1 is still there", () => {
  for (const p of ["manifest.json", ...["ozo", "claude", "chatgpt", "gemini", "grok", "qwen", "meta"].flatMap((id) => [`characters/${id}/atlas.json`, `characters/${id}/atlas.png`])]) {
    assert.ok(read(`public/characters/v0.2/${p}`).equals(read(`docs/art/animation-handover-v0.2/pack/${p}`)), p);
  }
  assert.ok(read("public/characters/v0.1/manifest.json").length > 0);
});

it("the pack's manifest validates; every clip's frames are in its character's atlas, 256 px on the shared ground point", () => {
  const m = pack();
  assert.deepEqual(m.groundAnchor, [128, 244]);
  assert.deepEqual(characterIds.filter((id) => usesPack(m, id)), ["ozo", "claude"]);
  for (const id of characterIds) {
    const c = m.characters[id];
    if (!c?.atlas) continue;
    const atlas = JSON.parse(read(`public/characters/v0.2/${c.atlas}`).toString("utf8")) as { frames: Record<string, { frame: { w: number; h: number }; anchor: { x: number; y: number } }>; animations: Record<string, string[]>; meta: { image: string; size: { w: number; h: number } } };
    const png = decodePng(read(`public/characters/v0.2/characters/${id}/${atlas.meta.image}`));
    assert.deepEqual([png.width, png.height], [atlas.meta.size.w, atlas.meta.size.h], `${id} atlas size`);
    for (const [name, clip] of Object.entries(c.clips)) {
      assert.deepEqual(atlas.animations[name], clip.frameIds, `${id} ${name}: atlas animation matches the manifest`);
      for (const f of clip.frameIds) {
        assert.deepEqual([atlas.frames[f]!.frame.w, atlas.frames[f]!.frame.h], [256, 256], `${id} ${f}`);
        assert.equal(atlas.frames[f]!.anchor.y, 244 / 256);
      }
    }
  }
  const ozo = m.characters.ozo!.clips;
  for (const d of ["SE", "SW", "NE", "NW"]) for (const k of ["walk", "stand"]) assert.ok(ozo[`${k}_${d}`], `ozo ${k}_${d}`);
  for (const d of ["NE", "NW"]) for (const k of ["sit", "seated", "type", "standup"]) assert.ok(ozo[`${k}_${d}`], `ozo ${k}_${d}`);
  assert.throws(() => parsePackManifest({ ...JSON.parse(read("public/characters/v0.2/manifest.json").toString("utf8")), groundAnchor: [128, 240] }), /groundAnchor/);
});

it("direction: right/down SE, right/up NE, left/down SW, left/up NW, with hysteresis near the boundaries", () => {
  assert.equal(nextHeading(null, 1, 1), "se");
  assert.equal(nextHeading(null, 1, -1), "ne");
  assert.equal(nextHeading(null, -1, 1), "sw");
  assert.equal(nextHeading(null, -1, -1), "nw");
  // Straight down the screen (a diagonal step on the floor grid): keep east or west from before.
  assert.equal(nextHeading("ne", 0.01, 1), "se");
  assert.equal(nextHeading("nw", 0.01, 1), "sw");
  assert.equal(nextHeading("sw", -0.01, -1), "nw");
  // Straight across: keep north or south.
  assert.equal(nextHeading("ne", 1, 0.02), "ne");
  assert.equal(nextHeading("se", -1, -0.02), "sw");
  // A clear move changes both halves; no movement keeps the heading.
  assert.equal(nextHeading("nw", 1, 0.8), "se");
  assert.equal(nextHeading("nw", 0, 0), "nw");
  // A step along the floor's u axis is screen right and down.
  const { dx, dy } = floorDeltaToScreen(1, 0);
  assert.equal(nextHeading(null, dx, dy), "se");
  assert.equal(rearFacing("se"), "NE");
  assert.equal(rearFacing("sw"), "NW");
  assert.equal(rearFacing(null), "NE");
});

const C = (n: number, ms: number, loop: boolean): PackClip => ({ frameIds: Array.from({ length: n }, (_, i) => `x/${String(i).padStart(2, "0")}`), durationMs: Array(n).fill(ms), loop, quality: "test", mirrored: false, anchor: [128, 244] });
const clips: Record<string, PackClip> = {
  walk_SE: C(8, 100, true), walk_NW: C(8, 100, true), stand_SE: C(1, 1000, false), stand_NE: C(1, 1000, false), stand_NW: C(1, 1000, false),
  sit_NE: C(4, 125, false), seated_NE: C(1, 1000, false), type_NE: C(4, 140, true), standup_NE: C(4, 125, false),
};
const base: MotionInput = { now: 0, moving: false, atDesk: false, working: false, heading: "se", desk: "NE", elsewhere: false, reducedMotion: false };
function play(steps: Partial<MotionInput>[], start: Motion | null = null) {
  let m = start;
  return steps.map((s) => (m = nextMotion(m, { ...base, ...s }, clips)));
}

it("motion: walk only while moving, stand on arrival, sit once then seated, type only for genuine work, stand up once", () => {
  const seq = play([
    { now: 0, moving: true },
    { now: 50, moving: true, heading: "nw" },
    { now: 100 }, // arrived, not at the desk
    { now: 200, atDesk: true }, // sat down at the desk
    { now: 400, atDesk: true, working: true }, // still sitting down: the transition finishes first
    { now: 700, atDesk: true, working: true }, // sit (500 ms) done: typing, because work is recorded
    { now: 900, atDesk: true }, // the work stopped: seated at once, no typing
    { now: 1000 }, // no longer at the desk, not walking: stand up once
    { now: 1300 },
    { now: 1600 }, // stood up: standing
  ]);
  assert.deepEqual(seq.map((m) => m!.clip), ["walk_SE", "walk_NW", "stand_SE", "sit_NE", "sit_NE", "type_NE", "seated_NE", "standup_NE", "standup_NE", "stand_SE"]);
  assert.equal(seq[1]!.startedAt, 50, "a new direction starts its own clip");
  // A clip keeps its start while it continues, so a looping walk is not restarted every frame.
  assert.equal(play([{ now: 0, moving: true }, { now: 30, moving: true }])[1]!.startedAt, 0);
  // Without recorded work the character only sits: no typing.
  assert.ok(play([{ now: 0, atDesk: true }, { now: 600, atDesk: true }, { now: 5000, atDesk: true }]).every((m) => m!.kind !== "type"));
});

it("motion: walking, the sofa or a disconnection cancel a transition at once; reduced motion shows still frames only", () => {
  const sitting = play([{ now: 0, atDesk: true }])[0]!;
  assert.equal(nextMotion(sitting, { ...base, now: 100, moving: true }, clips)!.clip, "walk_SE", "walking cuts the sit");
  assert.equal(nextMotion(sitting, { ...base, now: 100, elsewhere: true }, clips), null, "disconnected: nothing from the pack");
  const standingUp = play([{ now: 0, atDesk: true }, { now: 600, atDesk: true }, { now: 700 }])[2]!;
  assert.equal(standingUp.kind, "standup");
  assert.equal(nextMotion(standingUp, { ...base, now: 750, moving: true }, clips)!.kind, "walk");
  const reduced = play([{ now: 0, moving: true, reducedMotion: true }, { now: 100, atDesk: true, reducedMotion: true }, { now: 200, atDesk: true, working: true, reducedMotion: true }]);
  assert.deepEqual(reduced.map((m) => m!.clip), ["stand_SE", "seated_NE", "seated_NE"]);
});

it("clip frames follow the pack's durations; a missing clip gets a static stand-in and says so", () => {
  const walk = clips.walk_SE!;
  assert.deepEqual([0, 99, 100, 799, 800, 1650].map((t) => clipFrame(walk, t)), [0, 0, 1, 7, 0, 0]);
  assert.deepEqual([0, 124, 125, 499, 5000].map((t) => clipFrame(clips.sit_NE!, t)), [0, 0, 1, 3, 3], "one-shots hold their last frame");
  const walkSw: Motion = { kind: "walk", clip: "walk_SW", startedAt: 0 };
  const c = chooseClip(walkSw, 500, clips);
  assert.ok(c && c.kind === "static");
  assert.deepEqual([c.clip, c.frame, c.missing], ["stand_SE", 0, "walk_SW"], "no SW standing frame either: another standing frame, still");
  assert.equal(chooseClip({ kind: "walk", clip: "walk_SE", startedAt: 0 }, 250, clips)!.frame, 2);
  assert.equal(chooseClip(null, 0, clips), null);
});

it("the hand points used to seat pack characters are what their typing frames measure", async () => {
  const { PACK_REACH } = await import("./pack-v02.ts");
  const dirs = { ozo: "v0.2/characters/ozo", claude: "v0.2/characters/claude", chatgpt: "v0.3/chatgpt", gemini: "v0.3/gemini", qwen: "v0.3/qwen", meta: "v0.3/meta", sys: "v0.3/sys" } as const;
  assert.deepEqual(Object.keys(PACK_REACH).sort(), Object.keys(dirs).sort(), "every hand point is measured here");
  for (const [id, dir] of Object.entries(dirs) as [keyof typeof dirs, string][]) {
    const atlas = JSON.parse(read(`public/characters/${dir}/atlas.json`).toString("utf8")) as { frames: Record<string, { frame: { x: number; y: number } }>; animations: Record<string, string[]> };
    const png = decodePng(read(`public/characters/${dir}/atlas.png`));
    const points = atlas.animations.type_NE!.map((name) => {
      const { x: fx, y: fy } = atlas.frames[name]!.frame;
      for (let x = 255; x >= 0; x--) {
        const ys: number[] = [];
        for (let y = 0; y < 256; y++) if (png.data[((fy + y) * png.width + fx + x) * 4 + 3]! >= 128) ys.push(y);
        if (ys.length) return [x, Math.round(ys.reduce((a, b) => a + b, 0) / ys.length)] as const;
      }
      return [0, 0] as const;
    });
    const median = (k: 0 | 1) => [...points.map((p) => p[k])].sort((a, b) => a - b)[Math.floor(points.length / 2)]!;
    const [hx, hy] = PACK_REACH[id]!;
    assert.ok(Math.abs(median(0) - hx) <= 1 && Math.abs(median(1) - hy) <= 1, `${id}: measured ${median(0)},${median(1)}, table ${hx},${hy}`);
  }
});

it("the stand-up hold is the clip's length in simulation time, bounded, and none without the clip or with reduced motion", () => {
  const c = (ms: number[]): PackClip => ({ frameIds: ms.map((_, i) => `f${i}`), durationMs: ms, loop: false }) as PackClip;
  const clips = { standup_NW: c([100, 100, 100, 100, 100, 100, 100, 100]) };
  assert.equal(standUpHold(clips, "NW", 1, false), 0.8);
  assert.equal(standUpHold(clips, "NW", 20, false), 16);
  assert.equal(standUpHold({ standup_NW: c(Array(40).fill(100)) }, "NW", 1, false), 1.5, "at most 1.5 s of real time");
  assert.equal(standUpHold(clips, "NE", 1, false), 0, "no clip, no hold");
  assert.equal(standUpHold(clips, "NW", 1, true), 0, "reduced motion has no transitions");
});
