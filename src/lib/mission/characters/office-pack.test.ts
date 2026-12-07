import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { characterIds } from "./manifest.ts";
import { combinePacks } from "./office-pack.ts";
import { parsePackManifest, nextMotion, chooseClip, type Motion, type MotionInput, type PackClip } from "./pack-v02.ts";
import { parsePackV03Manifest } from "./pack-v03.ts";
import { buildRegistry, coverage, isDirectional, registryRows } from "./clip-registry.ts";

const ROOT = new URL("../../../../", import.meta.url);
const json = (p: string) => JSON.parse(readFileSync(new URL(p, ROOT), "utf8"));
const v02 = () => parsePackManifest(json("public/characters/v0.2/manifest.json"));
const v03 = () => parsePackV03Manifest(json("public/characters/v0.3/manifest.json"));
const SIX = ["chatgpt", "gemini", "grok", "qwen", "meta", "sys"] as const;

it("the office draws Ozo and Claude from pack v0.2 and the six others from pack v0.3", () => {
  const p = combinePacks(v02(), v03());
  for (const id of ["ozo", "claude"] as const) {
    assert.equal(p[id]?.source, "v0.2", id);
    assert.equal(p[id]?.drives, true, id);
    assert.match(p[id]!.atlasUrl, /^\/characters\/v0\.2\//);
  }
  for (const id of SIX) {
    assert.equal(p[id]?.source, "v0.3", id);
    assert.equal(p[id]?.drives, true, id);
    assert.equal(p[id]!.atlasUrl, `/characters/v0.3/${id}/atlas.json`);
  }
  const r = buildRegistry(v02(), v03());
  for (const id of characterIds) assert.ok(isDirectional(r, id), `${id} walks from a pack`);
});

it("either pack missing: its characters keep v0.1 and the other pack still applies", () => {
  const only2 = combinePacks(v02(), null);
  assert.equal(only2.ozo?.drives, true);
  for (const id of SIX) assert.ok(!only2[id]?.drives, `${id} is not drawn from a pack without v0.3`);
  const only3 = combinePacks(null, v03());
  assert.equal(only3.ozo, undefined);
  for (const id of SIX) assert.equal(only3[id]?.drives, true);
  assert.deepEqual(combinePacks(null, null), {});
});

it("the lab labels every v0.3 clip with the pack's own kind, marks derived views, and shows front-facing clips once", () => {
  const r = buildRegistry(v02(), v03());
  for (const id of SIX) {
    for (const c of Object.values(r[id].clips)) {
      assert.ok(c.method === "rigged animation" || c.method === "procedural effect", `${id} ${c.name}: ${c.method}`);
    }
  }
  assert.equal(r.chatgpt.clips.walk_NE!.derived, true, "ChatGPT's back view is derived");
  assert.equal(r.chatgpt.clips.walk_SE!.derived, false);
  assert.ok(Object.values(r.sys.clips).every((c) => !c.derived), "Sys's back view is from approved art");
  assert.equal(r.sys.clips.talk!.method, "procedural effect");
  const rows = registryRows(r, "chatgpt");
  const celebrate = rows.filter((x) => x.action === "celebrate");
  assert.equal(celebrate.length, 1, "one front-facing celebrate row, not four missing ones");
  assert.equal(celebrate[0]!.kind, "produced");
  assert.ok(rows.some((x) => x.kind === "other" && x.clip.name === "turn_SE_SW"), "turns are listed");
  assert.ok(rows.some((x) => x.kind === "missing" && x.action === "drink"), "a clip the pack lacks is still marked missing");
  const sys = registryRows(r, "sys");
  assert.ok(packDirectionsAll(sys, "patrol"), "Sys's patrol clips fill the patrol slots");
  assert.ok(sys.some((x) => x.kind === "produced" && x.action === "inspect" && x.direction === null));
  assert.ok(coverage(r, "sys").produced > coverage(r, "chatgpt").produced, "Sys has patrol and inspect as well");
});
const packDirectionsAll = (rows: ReturnType<typeof registryRows>, action: string) => ["SE", "SW", "NE", "NW"].every((d) => rows.some((x) => x.kind === "produced" && x.action === action && x.direction === d));

const base: MotionInput = { now: 0, moving: false, atDesk: false, working: false, heading: "se", desk: "NE", elsewhere: false, reducedMotion: false };
const sysClips = () => combinePacks(v02(), v03()).sys!.clips as Record<string, PackClip>;

it("pack v0.3 clips in the office: Sys patrols with patrol_*, inspects with his front-facing inspect, and walks otherwise", () => {
  const clips = sysClips();
  assert.equal(nextMotion(null, { ...base, moving: true, walkAs: "patrol" }, clips)!.clip, "patrol_SE");
  assert.equal(nextMotion(null, { ...base, moving: true, heading: "nw", walkAs: "patrol" }, clips)!.clip, "patrol_NW");
  assert.equal(nextMotion(null, { ...base, moving: true }, clips)!.clip, "walk_SE", "a real walk is a walk");
  assert.equal(nextMotion(null, { ...base, action: "inspect" }, clips)!.clip, "inspect");
  assert.equal(nextMotion(null, { ...base, action: "drink" }, clips)!.clip, "stand_SE", "no drink clip: he stands");
  const gem = combinePacks(v02(), v03()).gemini!.clips;
  assert.equal(nextMotion(null, { ...base, action: "talk" }, gem)!.clip, "talk");
  assert.equal(nextMotion(null, { ...base, action: "listen" }, gem)!.clip, "listen");
});

it("pack v0.3 reactions play their front-facing clip once per real event; a missing one leaves the v0.1 reaction", () => {
  const clips = sysClips();
  const react = { action: "celebrate" as const, key: "run-1" };
  let m: Motion | null = nextMotion({ kind: "stand", clip: "stand_SE", startedAt: 0 }, { ...base, now: 10, react }, clips);
  assert.equal(m!.clip, "celebrate");
  const len = clips.celebrate!.durationMs.reduce((a, b) => a + b, 0);
  m = nextMotion(m, { ...base, now: 10 + len + 1, react }, clips);
  assert.equal(m!.clip, "stand_SE");
  assert.equal(m!.played, "run-1");
  m = nextMotion(m, { ...base, now: 10 + len + 500, react }, clips);
  assert.equal(m!.clip, "stand_SE", "not replayed");
  assert.equal(nextMotion(null, { ...base, react: { action: "frustrated", key: "run-2" } }, clips), null, "no frustrated clip: the v0.1 reaction shows");
});

it("pack v0.3 at the desk: sits, types only while working, dozes seated (the front-facing sleep is not used), stands up facing the desk", () => {
  const clips = sysClips();
  let m = nextMotion(null, { ...base, atDesk: true }, clips);
  assert.equal(m!.clip, "sit_NE");
  m = nextMotion(m, { ...base, atDesk: true, now: 5000 }, clips);
  assert.equal(m!.clip, "seated_NE");
  assert.equal(nextMotion(m, { ...base, atDesk: true, now: 5100, working: true }, clips)!.clip, "type_NE");
  const dozing = nextMotion(m, { ...base, atDesk: true, now: 5200, dozing: true }, clips);
  assert.equal(dozing!.clip, "seated_NE");
  assert.equal(nextMotion(dozing, { ...base, now: 5300 }, clips)!.clip, "standup_NE");
  assert.equal(chooseClip({ kind: "react", clip: "celebrate", startedAt: 0 }, 50, clips)!.kind, "clip");
});
