import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, cpSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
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
