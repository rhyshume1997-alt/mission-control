import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { characterIds } from "./manifest.ts";
import { decodePng } from "./png.ts";
import { combinePacks } from "./office-pack.ts";
import { OFFICE_ACTIONS, OFFICE_REACTIONS, OFFICE_WALKS, officeClipNames } from "./office-clips.ts";
import { asPackClips, packV03Characters, parsePackV03Manifest } from "./pack-v03.ts";
import { chooseClip, nextMotion, parsePackManifest, packDirections, type MotionInput } from "./pack-v02.ts";

const ROOT = new URL("../../../../", import.meta.url);
const json = (p: string) => JSON.parse(readFileSync(new URL(p, ROOT), "utf8"));
const text = (p: string) => readFileSync(new URL(p, ROOT), "utf8");
const v02 = () => parsePackManifest(json("public/characters/v0.2/manifest.json"));
const v03 = () => parsePackV03Manifest(json("public/characters/v0.3/manifest.json"));
const SIX = packV03Characters(v03());

it("the office's clips are what nextMotion can reach, and each character's manifest lists exactly those", () => {
  const m = v03();
  assert.equal(SIX.length, 6);
  for (const id of SIX) {
    const all = asPackClips(m, id);
    const names = officeClipNames(all);
    assert.deepEqual(m.characters[id]!.officeClips, names, `${id}: officeClips in the manifest is out of date (run scripts/character-rig/office-atlas.mjs)`);
    for (const n of Object.keys(all)) {
      const lab = /^(run_|turn_|idle_front|blink|sleep)/.test(n);
      assert.equal(names.includes(n), !lab, `${id} ${n}`);
    }
    for (const d of packDirections) for (const a of ["walk", "stand"]) assert.ok(names.includes(`${a}_${d}`), `${id} ${a}_${d}`);
    for (const d of ["NE", "NW"]) for (const a of ["sit", "seated", "type", "standup"]) assert.ok(names.includes(`${a}_${d}`), `${id} ${a}_${d}`);
    for (const a of ["celebrate", ...(id === "sys" ? ["inspect", "patrol_SE", "patrol_SW", "patrol_NE", "patrol_NW"] : [])]) assert.ok(names.includes(a), `${id} ${a}`);
  }
});

it("office-iso.tsx asks for no action, walk or reaction outside the vocabulary the trimmed atlas was derived from", () => {
  const src = text("src/components/mission/characters/office-iso.tsx");
  const line = (re: RegExp) => { const l = src.split("\n").find((x) => re.test(x)); assert.ok(l, String(re)); return l!; };
  const quoted = (l: string) => [...l.matchAll(/[?:] "([a-z]+)"/g)].map((x) => x[1]!);
  const poses = (l: string) => [...l.matchAll(/"([a-z]+)"/g)].map((x) => x[1]!);
  const actionLine = line(/^\s*action: pose ===/);
  for (const q of quoted(actionLine)) assert.ok((OFFICE_ACTIONS as readonly string[]).includes(q), `action ${q}`);
  for (const a of OFFICE_ACTIONS) assert.ok(actionLine.includes(`"${a}"`), `the component no longer uses ${a}`);
  const walkLine = line(/^\s*walkAs:/);
  assert.deepEqual(quoted(walkLine), [...OFFICE_WALKS]);
  const reactLine = line(/^\s*react: agent\.react/);
  assert.deepEqual(poses(reactLine).filter((x) => x === "celebrating" || x === "frustrated"), ["celebrating", "frustrated"]);
  assert.deepEqual([...OFFICE_REACTIONS], ["celebrate", "frustrated"]);
});

it("the office atlas draws each office frame exactly as the full atlas does, in a fraction of the pixels", () => {
  const m = v03();
  let full = 0, office = 0;
  for (const id of SIX) {
    const c = m.characters[id]!;
    assert.ok(c.officeAtlas, `${id} has an office atlas`);
    const dir = `public/characters/v0.3/${id}/`;
    const fa = json(`public/characters/v0.3/${c.atlas}`), oa = json(`public/characters/v0.3/${c.officeAtlas}`);
    const fi = decodePng(readFileSync(new URL(dir + fa.meta.image, ROOT))), oi = decodePng(readFileSync(new URL(dir + oa.meta.image, ROOT)));
    assert.equal(oi.width, oa.meta.size.w); assert.equal(oi.height, oa.meta.size.h);
    full += fi.width * fi.height; office += oi.width * oi.height;
    assert.deepEqual(Object.keys(oa.animations), c.officeClips, id);
    const cell = (img: typeof fi, f: { x: number; y: number; w: number; h: number }, ox: number, ox2: number, oy: number, out: Uint8ClampedArray) => {
      for (let y = 0; y < f.h; y++) for (let x = 0; x < f.w; x++) for (let k = 0; k < 4; k++) out[((oy + y) * 256 + ox + x) * 4 + k] = img.data[((f.y + y) * img.width + f.x + x) * 4 + k]!;
      void ox2;
    };
    for (const [clip, names] of Object.entries<string[]>(oa.animations)) {
      assert.deepEqual(names, fa.animations[clip], `${id} ${clip}: same frame names`);
      for (const n of names) {
        const a = fa.frames[n], b = oa.frames[n];
        assert.deepEqual(b.sourceSize, { w: 256, h: 256 }, `${id} ${n}`);
        assert.deepEqual(b.anchor, a.anchor, `${id} ${n}: ground anchor`);
        assert.ok(b.frame.x >= 0 && b.frame.y >= 0 && b.frame.x + b.frame.w <= oi.width && b.frame.y + b.frame.h <= oi.height, `${id} ${n} inside the atlas`);
        const x = new Uint8ClampedArray(256 * 256 * 4), y = new Uint8ClampedArray(256 * 256 * 4);
        cell(fi, a.frame, 0, 0, 0, x);
        cell(oi, b.frame, b.spriteSourceSize.x, 0, b.spriteSourceSize.y, y);
        assert.ok(Buffer.from(x.buffer).equals(Buffer.from(y.buffer)), `${id} ${n}: same pixels once placed back in its 256 x 256 frame`);
      }
    }
  }
  assert.ok(office < full * 0.4, `office atlases are ${((100 * office) / full).toFixed(0)}% of the full pixels`);
});

it("each pack loads on its own: the office reads the trimmed atlas and keeps the full one for the lab; v0.1 if a manifest fails", () => {
  const p = combinePacks(v02(), v03());
  for (const id of SIX) {
    assert.equal(p[id]!.atlasUrl, `/characters/v0.3/${id}/atlas.json`);
    assert.equal(p[id]!.officeAtlasUrl, `/characters/v0.3/${id}/atlas-office.json`);
    assert.ok(!p[id]!.officeClips.run_SE && !!p[id]!.clips.run_SE, "the lab keeps run, the office does not");
    assert.deepEqual(Object.keys(p[id]!.officeClips), v03().characters[id]!.officeClips);
  }
  for (const id of ["ozo", "claude"] as const) { assert.equal(p[id]!.officeAtlasUrl, p[id]!.atlasUrl); assert.deepEqual(p[id]!.officeClips, p[id]!.clips); }
  // A v0.3 manifest from before the office atlas existed still works from the full atlas.
  const old = v03();
  for (const id of SIX) { delete old.characters[id]!.officeAtlas; delete old.characters[id]!.officeClips; }
  const q = combinePacks(v02(), old);
  for (const id of SIX) { assert.equal(q[id]!.officeAtlasUrl, q[id]!.atlasUrl); assert.deepEqual(q[id]!.officeClips, q[id]!.clips); }
  const none = combinePacks(null, null);
  assert.deepEqual(none, {});
  const only2 = combinePacks(v02(), null);
  for (const id of SIX) assert.ok(!only2[id]?.drives);
});

it("reduced motion shows still stand and seated frames only, from the office's clips alone", () => {
  const p = combinePacks(v02(), v03());
  const base: MotionInput = { now: 0, moving: false, atDesk: false, working: false, heading: "se", desk: "NE", elsewhere: false, reducedMotion: true };
  for (const id of characterIds) {
    const clips = p[id]!.officeClips;
    for (const input of [base, { ...base, moving: true }, { ...base, atDesk: true, working: true }, { ...base, action: "inspect", react: { action: "celebrate" as const, key: "k" } }]) {
      const m = nextMotion(null, input, clips);
      assert.match(m!.clip, /^(stand|seated)_/, `${id} ${m!.clip}`);
      assert.equal(chooseClip(m, 0, clips)!.kind, "clip");
    }
  }
});

it("at a desk every character with seat clips sits, then types or sits still; who lacks which clip is recorded", () => {
  const p = combinePacks(v02(), v03());
  const base: MotionInput = { now: 0, moving: false, atDesk: true, working: false, heading: "ne", desk: "NE", elsewhere: false, reducedMotion: false };
  const lackingDesk: string[] = [], lackingSofa: string[] = [];
  for (const id of characterIds) {
    const clips = p[id]!.officeClips;
    if (!["NE", "NW"].every((d) => ["sit", "seated", "type", "standup"].every((a) => clips[`${a}_${d}`]))) lackingDesk.push(id);
    if (!clips.sit_SW || !clips.seated_SW) lackingSofa.push(id);
    for (const desk of ["NE", "NW"] as const) {
      const i = { ...base, desk };
      const sit = nextMotion(null, i, clips)!;
      assert.equal(sit.clip, `sit_${desk}`, `${id} sits first`);
      const later = { ...i, now: 10_000 };
      assert.equal(nextMotion(sit, { ...later, working: true }, clips)!.clip, `type_${desk}`, `${id} types while working`);
      assert.equal(nextMotion(sit, later, clips)!.clip, `seated_${desk}`, `${id} sits still otherwise`);
      assert.equal(nextMotion(nextMotion(sit, later, clips), { ...later, atDesk: false }, clips)!.clip, `standup_${desk}`);
    }
  }
  // Written down in docs/RENDERER-BENCHMARK.md: every character has a desk set (Ozo and Claude from original frames, the
  // six from the rig, where seated is the standing figure lowered by the rig's sit drop, not bent); nobody has sofa clips.
  assert.deepEqual(lackingDesk, []);
  assert.deepEqual(lackingSofa, [...characterIds]);
});
