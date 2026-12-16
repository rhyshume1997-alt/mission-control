import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, cpSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { decodePng, encodePng } from "../../src/lib/mission/characters/png.ts";
import { existsSync } from "node:fs";
import { CHARACTERS, REQUIRED_CLIPS, validateAnimations } from "./validate-animations.mjs";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

test("the committed art: all eight characters declare idle, standing and walking both ways, with no errors", () => {
  const r = validateAnimations(repo);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(Object.keys(r.summary), CHARACTERS);
  for (const id of CHARACTERS) {
    for (const clip of REQUIRED_CLIPS) assert.ok(r.summary[id].clips[clip], `${id} ${clip}`);
    assert.ok(r.summary[id].clips.walk_SE.frames >= 6 && r.summary[id].clips.walk_SW.frames >= 6, id);
  }
});

/** A small throwaway copy of the manifests and one character's atlas to break on purpose. */
function sandbox(mutate) {
  const dir = mkdtempSync(join(tmpdir(), "anim-validate-"));
  try {
    for (const p of ["public/characters/v0.2/manifest.json", "public/characters/v0.3/manifest.json"]) {
      mkdirSync(dirname(join(dir, p)), { recursive: true });
      cpSync(join(repo, p), join(dir, p));
    }
    for (const id of CHARACTERS) {
      const from = CHARACTERS.indexOf(id) < 2 ? `public/characters/v0.2/characters/${id}` : `public/characters/v0.3/${id}`;
      mkdirSync(join(dir, from), { recursive: true });
      cpSync(join(repo, from, "atlas.json"), join(dir, from, "atlas.json"));
      cpSync(join(repo, from, "atlas.png"), join(dir, from, "atlas.png"));
      for (const f of ["atlas-office.json", "atlas-office.png"]) if (existsSync(join(repo, from, f))) cpSync(join(repo, from, f), join(dir, from, f));
    }
    mutate(dir);
    return validateAnimations(dir);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
const editJson = (path, fn) => { const j = JSON.parse(readFileSync(path, "utf8")); fn(j); writeFileSync(path, JSON.stringify(j)); };

test("a missing walk clip is reported for that character", () => {
  const r = sandbox((d) => editJson(join(d, "public/characters/v0.3/grok/atlas.json"), (a) => { delete a.animations.walk_SW; }));
  assert.ok(r.errors.some((e) => e.startsWith("grok: clip walk_SW is missing")), r.errors.join("\n"));
});

test("a frame outside the atlas image, a short walk, and a wrong anchor are each reported", () => {
  const r = sandbox((d) => {
    editJson(join(d, "public/characters/v0.3/qwen/atlas.json"), (a) => { a.frames["walk_SE/00"].frame.x = 99999; a.animations.walk_SW = a.animations.walk_SW.slice(0, 3); });
    editJson(join(d, "public/characters/v0.3/manifest.json"), (m) => { m.characters.meta.clips.stand_SE.anchor = [10, 10]; });
  });
  assert.ok(r.errors.some((e) => /qwen: walk_SE: frame walk_SE\/00 lies outside/.test(e)));
  assert.ok(r.errors.some((e) => /qwen: walk_SW: 3 frames/.test(e)));
  assert.ok(r.errors.some((e) => /meta: stand_SE: anchor/.test(e)));
});

test("one repeated cell is not accepted as a walk cycle, and a character without art is reported", () => {
  const r = sandbox((d) => {
    editJson(join(d, "public/characters/v0.3/gemini/atlas.json"), (a) => { for (const f of a.animations.walk_SE) a.frames[f].frame = { ...a.frames["walk_SE/00"].frame }; });
    editJson(join(d, "public/characters/v0.3/manifest.json"), (m) => { delete m.characters.sys; });
    editJson(join(d, "public/characters/v0.2/manifest.json"), (m) => { m.characters.sys = undefined; });
  });
  assert.ok(r.errors.some((e) => /gemini: walk_SE: some frames share one cell/.test(e)));
  assert.ok(r.errors.some((e) => e === "sys: no atlas in pack v0.3 or v0.2"));
});

const v3 = (d, id, f = "atlas.json") => join(d, "public/characters/v0.3", id, f);
/** Copies one frame's pixels over another frame's cell in an atlas image. */
function pastePixels(pngPath, jsonPath, fromId, toId) {
  const a = JSON.parse(readFileSync(jsonPath, "utf8")), img = decodePng(readFileSync(pngPath));
  const s = a.frames[fromId].frame, t = a.frames[toId].frame;
  for (let y = 0; y < s.h; y++) for (let x = 0; x < s.w; x++) for (let k = 0; k < 4; k++) img.data[((t.y + y) * img.width + t.x + x) * 4 + k] = img.data[((s.y + y) * img.width + s.x + x) * 4 + k];
  writeFileSync(pngPath, encodePng(img));
}

test("eight cells holding the same decoded picture are not a walk cycle, even when the cells are all different", () => {
  const r = sandbox((d) => { const a = JSON.parse(readFileSync(v3(d, "qwen"), "utf8")); for (const f of a.animations.walk_SE.slice(1)) pastePixels(v3(d, "qwen", "atlas.png"), v3(d, "qwen"), a.animations.walk_SE[0], f); });
  assert.ok(r.errors.some((e) => /qwen: walk_SE: some frames are the same picture once decoded/.test(e)), r.errors.join("\n"));
});

test("a left walk that is pixel-for-pixel the right walk is refused", () => {
  const r = sandbox((d) => { const a = JSON.parse(readFileSync(v3(d, "meta"), "utf8")); a.animations.walk_SE.forEach((f, i) => pastePixels(v3(d, "meta", "atlas.png"), v3(d, "meta"), f, a.animations.walk_SW[i])); });
  assert.ok(r.errors.some((e) => /meta: walk_SE and walk_SW are identical pictures once decoded/.test(e)), r.errors.join("\n"));
});

test("durations must be finite numbers of at least 16 ms: strings, NaN-like nulls and short frames fail", () => {
  const r = sandbox((d) => editJson(v3(d, "grok", "../manifest.json"), (m) => {
    m.characters.grok.clips.walk_SE.durationMs[0] = "110";
    m.characters.grok.clips.walk_SW.durationMs[1] = null;
    m.characters.grok.clips.idle_front.durationMs[2] = 15;
  }));
  for (const c of ["walk_SE", "walk_SW", "idle_front"]) assert.ok(r.errors.some((e) => e.startsWith(`grok: ${c}: needs one finite number duration`)), c);
});

test("frame coordinates must be whole numbers inside the atlas", () => {
  const r = sandbox((d) => editJson(v3(d, "gemini"), (a) => { a.frames["walk_SE/00"].frame.x = 10.5; a.frames["walk_SW/00"].frame.y = 99999; }));
  assert.ok(r.errors.some((e) => /gemini: walk_SE: frame walk_SE\/00: frame coordinates must be whole numbers/.test(e)), r.errors.join("\n"));
  assert.ok(r.errors.some((e) => /gemini: walk_SW: frame walk_SW\/00 lies outside/.test(e)));
});

test("a walk must say loop: true; leaving it out fails", () => {
  const r = sandbox((d) => editJson(v3(d, "chatgpt", "../manifest.json"), (m) => { delete m.characters.chatgpt.clips.walk_SE.loop; m.characters.chatgpt.clips.walk_SW.loop = "true"; }));
  assert.ok(r.errors.some((e) => /chatgpt: walk_SE: a walk must say loop: true/.test(e)));
  assert.ok(r.errors.some((e) => /chatgpt: walk_SW: a walk must say loop: true/.test(e)));
});

test("the office atlas is checked on its own: bounds, offsets, size, and that it shows what the full atlas shows", () => {
  const r = sandbox((d) => {
    editJson(v3(d, "sys", "atlas-office.json"), (o) => {
      o.frames["walk_SE/00"].frame.x = 99999;
      o.frames["walk_SE/01"].spriteSourceSize.x = 250;
      o.meta.size.w = 12;
    });
    const o = JSON.parse(readFileSync(v3(d, "chatgpt", "atlas-office.json"), "utf8"));
    const img = decodePng(readFileSync(v3(d, "chatgpt", "atlas-office.png")));
    const f = o.frames[o.animations.walk_NE[0]].frame;
    for (let y = 0; y < f.h; y++) for (let x = 0; x < f.w; x++) img.data[((f.y + y) * img.width + f.x + x) * 4] ^= 0xff;
    writeFileSync(v3(d, "chatgpt", "atlas-office.png"), encodePng(img));
  });
  assert.ok(r.errors.some((e) => /sys: atlas-office frame walk_SE\/00 lies outside/.test(e)), r.errors.join("\n"));
  assert.ok(r.errors.some((e) => /sys: atlas-office frame walk_SE\/01: reconstruction offset/.test(e)));
  assert.ok(r.errors.some((e) => /sys: atlas-office meta\.size 12x/.test(e)));
  assert.ok(r.errors.some((e) => /chatgpt: atlas-office: walk_NE frame 0 does not reconstruct/.test(e)));
});

test("the report names all eight characters as passing", () => {
  const r = validateAnimations(repo);
  assert.equal(Object.keys(r.summary).length, 8);
  assert.deepEqual(Object.keys(r.summary).sort(), [...CHARACTERS].sort());
});

test("a v0.3 character with no office JSON, or no office PNG, fails; the v0.2 pack is the only exemption", () => {
  const noJson = sandbox((d) => rmSync(v3(d, "grok", "atlas-office.json")));
  assert.ok(noJson.errors.some((e) => /grok: pack v0\.3 expects atlas-office\.json and it is missing/.test(e)), noJson.errors.join("\n"));
  const noPng = sandbox((d) => rmSync(v3(d, "meta", "atlas-office.png")));
  assert.ok(noPng.errors.some((e) => /meta: .*atlas-office\.png/.test(e)), noPng.errors.join("\n"));
  const exempt = sandbox(() => {});
  assert.deepEqual(exempt.errors, [], "ozo and claude (v0.2) need none");
});

test("an office clip with fewer or more frames than the full atlas fails", () => {
  const r = sandbox((d) => editJson(v3(d, "qwen", "atlas-office.json"), (o) => {
    o.animations.walk_SE = o.animations.walk_SE.slice(0, 5);
    o.animations.walk_SW = [...o.animations.walk_SW, o.animations.walk_SW[0]];
  }));
  assert.ok(r.errors.some((e) => /qwen: atlas-office: walk_SE has 5 frames but the full atlas has 8/.test(e)), r.errors.join("\n"));
  assert.ok(r.errors.some((e) => /qwen: atlas-office: walk_SW has 9 frames but the full atlas has 8/.test(e)), r.errors.join("\n"));
});
