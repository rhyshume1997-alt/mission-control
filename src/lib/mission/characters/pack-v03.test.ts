import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { decodePng } from "./png.ts";
import { asPackClips, atlasUrl, clipKinds, labClips, packV03Characters, parsePackV03Manifest, PACK_V03_BASE } from "./pack-v03.ts";
import { clipFrame } from "./pack-v02.ts";

const ROOT = new URL("../../../../", import.meta.url);
const read = (p: string) => readFileSync(new URL(p, ROOT));
const pack = () => parsePackV03Manifest(JSON.parse(read("public/characters/v0.3/manifest.json").toString("utf8")));
type Atlas = { frames: Record<string, { frame: { x: number; y: number; w: number; h: number }; anchor: { x: number; y: number } }>; animations: Record<string, string[]>; meta: { image: string; size: { w: number; h: number } } };

const REQUIRED = [
  ...["SE", "SW", "NE", "NW"].flatMap((d) => [`walk_${d}`, `run_${d}`, `stand_${d}`]),
  ...["NE", "NW"].flatMap((d) => [`sit_${d}`, `seated_${d}`, `type_${d}`, `standup_${d}`]),
  "idle_front", "blink", "talk", "listen", "sleep", "celebrate",
  "turn_SE_SW", "turn_SW_SE", "turn_NE_NW", "turn_NW_NE", "turn_SE_NE", "turn_NE_SE", "turn_SW_NW", "turn_NW_SW",
];

it("pack v0.3 registers the six characters v0.2 left without motion, each with every required clip", () => {
  const m = pack();
  assert.deepEqual(packV03Characters(m), ["chatgpt", "gemini", "qwen", "meta", "grok", "sys"]);
  for (const id of packV03Characters(m)) {
    const c = m.characters[id]!;
    for (const name of REQUIRED) assert.ok(c.clips[name], `${id} ${name}`);
    assert.deepEqual(c.missing, [], `${id} lists no missing clips`);
    for (const [name, clip] of Object.entries(c.clips)) {
      assert.ok(clipKinds.includes(clip.kind), `${id} ${name} kind`);
      if (/N[EW]/.test(name)) assert.equal(clip.derived, c.backView.kind === "derived", `${id} ${name} says whether its back view is derived`);
    }
    assert.equal(atlasUrl(m, id), `${PACK_V03_BASE}${id}/atlas.json`);
  }
  assert.equal(m.characters.sys!.backView.kind, "approved-art");
  assert.ok(m.characters.sys!.clips.inspect && m.characters.sys!.clips.patrol_SE, "Sys patrols and inspects");
});

it("every registered clip's frames exist in its atlas, inside the atlas image, on the shared ground point", () => {
  const m = pack();
  for (const id of packV03Characters(m)) {
    const c = m.characters[id]!;
    const atlas = JSON.parse(read(`public/characters/v0.3/${c.atlas}`).toString("utf8")) as Atlas;
    const png = decodePng(read(`public/characters/v0.3/${id}/${atlas.meta.image}`));
    assert.deepEqual([png.width, png.height], [atlas.meta.size.w, atlas.meta.size.h], `${id} atlas size`);
    assert.ok(png.width <= 4096 && png.height <= 4096, `${id} atlas fits a 4096 px texture`);
    for (const [name, clip] of Object.entries(c.clips)) {
      assert.deepEqual(atlas.animations[name], clip.frameIds, `${id} ${name}: atlas animation matches the manifest`);
      for (const f of clip.frameIds) {
        const e = atlas.frames[f];
        assert.ok(e, `${id} ${f} is in the atlas`);
        assert.deepEqual([e.frame.w, e.frame.h], [256, 256]);
        assert.ok(e.frame.x + 256 <= png.width && e.frame.y + 256 <= png.height, `${id} ${f} inside the image`);
        assert.deepEqual([e.anchor.x, e.anchor.y], [0.5, 244 / 256]);
      }
    }
    const sheet = decodePng(read(`public/characters/v0.3/${c.sourceSheet}`));
    assert.deepEqual([sheet.width, sheet.height], [2048, 768], `${id} source sheet is the agreed 8 x 3 layout`);
  }
});

it("the clips work with the v0.2 motion rules, and the lab lists every clip with its kind", () => {
  const m = pack();
  const clips = asPackClips(m, "gemini");
  assert.equal(clipFrame(clips.walk_SE!, 0), 0);
  assert.equal(clipFrame(clips.walk_SE!, 8 * 110 + 5), 0, "walk loops");
  assert.equal(clipFrame(clips.sit_NE!, 10_000), 3, "sit holds its last frame");
  const lab = labClips(m);
  assert.equal(lab.length, packV03Characters(m).reduce((n, id) => n + Object.keys(m.characters[id]!.clips).length, 0));
  assert.ok(lab.every((r) => r.frames > 0 && r.fps > 0));
  assert.ok(lab.some((r) => r.kind === "procedural-effect") && lab.some((r) => r.kind === "rigged-animation"));
});

it("rejects a manifest with an unknown clip kind", () => {
  const raw = JSON.parse(read("public/characters/v0.3/manifest.json").toString("utf8"));
  raw.characters.gemini.clips.walk_SE.kind = "generated";
  assert.throws(() => parsePackV03Manifest(raw), /kind/);
});
