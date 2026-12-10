import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { characterIds, frameAt, parseManifest, resolveState, resolveVisual, stateIds, type CharacterManifest } from "./manifest.ts";
import { cast } from "./cast.ts";

const served = () => parseManifest(JSON.parse(readFileSync(new URL("../../../../public/characters/v0.1/manifest.json", import.meta.url), "utf8")));

it("validates the served character pack manifest: eight characters, 23 states (sit added for the isometric office), one duration per frame", () => {
  const m = served();
  assert.equal(m.version, "0.1.0");
  assert.deepEqual(Object.keys(m.characters).sort(), [...characterIds].sort());
  assert.equal(Object.keys(m.states).length, 23);
  for (const id of characterIds) {
    assert.equal(m.characters[id]!.idle.durationMs.length, m.characters[id]!.idle.frames);
    assert.ok(cast[id], `cast entry for ${id}`);
  }
  for (const s of stateIds) assert.ok(m.states[s]);
});

it("refuses manifests with unsafe paths, missing characters or mismatched frame timings", () => {
  const raw = JSON.parse(readFileSync(new URL("../../../../public/characters/v0.1/manifest.json", import.meta.url), "utf8"));
  assert.throws(() => parseManifest({ ...raw, characters: { ...raw.characters, claude: { ...raw.characters.claude, still: "../../etc/passwd.png" } } }));
  assert.throws(() => parseManifest({ ...raw, characters: { ...raw.characters, claude: { ...raw.characters.claude, still: "https://example.com/x.png" } } }));
  const { grok: _grok, ...six } = raw.characters;
  assert.throws(() => parseManifest({ ...raw, characters: six }));
  assert.throws(() => parseManifest({ ...raw, characters: { ...raw.characters, qwen: { ...raw.characters.qwen, idle: { ...raw.characters.qwen.idle, durationMs: [150] } } } }));
});

it("maps server words to states and falls back to idle for anything unknown", () => {
  assert.equal(resolveState("running"), "type");
  assert.equal(resolveState("awaiting_approval"), "wait");
  assert.equal(resolveState("timed_out"), "frustrated");
  assert.equal(resolveState("review"), "review");
  assert.equal(resolveState("something new"), "idle");
});

it("uses procedural stand-ins today, and a dedicated sheet as soon as the manifest names one", () => {
  const m = served();
  assert.deepEqual(resolveVisual(m, "claude", "walk", { reducedMotion: false }), { kind: "image", src: "characters/claude.png", motion: null, quality: "frames-missing" }, "no fake walk from a bouncing still");
  assert.equal(resolveVisual(m, "ozo", "idle", { reducedMotion: false }).quality, "dedicated-preview");
  assert.equal(resolveVisual(m, "ozo", "think", { reducedMotion: false, experimentalPoses: true }).quality, "key-pose");
  assert.equal(resolveVisual(m, "claude", "type", { reducedMotion: true }).quality, "still", "reduced motion shows a still");

  // Replacing a sprite sheet is a manifest edit: add a walk cycle for Claude and the renderer uses it.
  const walk = { frames: 8, frameSize: [256, 256] as [number, number], durationMs: [90, 90, 90, 90, 90, 90, 90, 90], loop: true, sheet: "sheets/claude-walk.png" };
  const next: CharacterManifest = { ...m, characters: { ...m.characters, claude: { ...m.characters.claude!, states: { walk } } } };
  assert.deepEqual(resolveVisual(parseManifest(next), "claude", "walk", { reducedMotion: false }), { kind: "strip", animation: walk, quality: "dedicated" });
  assert.equal(resolveVisual(parseManifest(next), "chatgpt", "walk", { reducedMotion: false }).quality, "frames-missing", "other characters are unaffected");
});

it("steps frames by their own durations, looping or holding the last frame", () => {
  const a = { frames: 3, frameSize: [256, 256] as [number, number], durationMs: [100, 200, 300], loop: true, sheet: "x.png" };
  assert.deepEqual([0, 99, 100, 299, 300, 599, 600, 700].map((t) => frameAt(a, t)), [0, 0, 1, 1, 2, 2, 0, 1]);
  assert.deepEqual([0, 650, 5000].map((t) => frameAt({ ...a, loop: false }, t)), [0, 2, 2]);
});

it("Sys walks with his own converted frames and stands as a single still of the same proportions; nobody else gains a walk", () => {
  const m = served();
  const walk = resolveVisual(m, "sys", "walk", { reducedMotion: false, preferStrip: true });
  assert.equal(walk.kind, "strip");
  assert.equal(walk.kind === "strip" && walk.quality, "dedicated");
  assert.equal(walk.kind === "strip" && walk.animation.sheet, "sys/sys-walk.png");
  const idle = resolveVisual(m, "sys", "idle", { reducedMotion: false, preferStrip: true });
  assert.ok(idle.kind === "strip" && idle.animation.frames === 1 && idle.animation.sheet === m.characters.sys!.still, "idle is the still, not the taller idle row");
  assert.equal(walk.kind === "strip" && walk.animation.frameSize[1], m.characters.sys!.idle.frameSize[1], "walk and still share one cell");
  for (const id of characterIds.filter((c) => c !== "sys")) assert.equal(resolveVisual(m, id, "walk", { reducedMotion: false }).kind, "image", id);
  // Reduced motion shows the still, as for everyone.
  assert.deepEqual(resolveVisual(m, "sys", "walk", { reducedMotion: true }), { kind: "image", src: "sys/sys-still.png", motion: null, quality: "still" });
});
