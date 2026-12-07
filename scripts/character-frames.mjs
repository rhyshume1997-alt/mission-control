// The character asset pipeline: cuts a reference sheet into runtime frame strips for the character pack, aligned to
// the pack's shared cell and ground point, checks every frame, and adds the strips to the manifest.
//
//   node scripts/character-frames.mjs <spec.json> [--write] [--check <png>] [--preview <png>] [--segments <png>]
//                                                 [--manifest <json>] [--allow-problems]
//
// Without --write it only processes, checks and reports (nothing is written apart from --check / --preview images).
// With --write it writes the strips into the spec's outDir and the entries into the manifest
// (public/characters/v0.1/manifest.json by default), after validating the whole manifest. If any frame fails a check
// nothing is written, unless --allow-problems is given. --check writes a check sheet (every frame on a chequerboard and
// on the office floor colour, the ground line in red, and each direction mirrored as the renderer shows west-facing
// headings). --preview writes a small animated PNG playing every strip, mirrored views included. For a segmented sheet
// (spec "segment"), --segments writes the sheet with every frame found outlined and numbered "row.frame", as runs name them.
//
// Sheets: PNG is read directly. Any other format (WebP, JPEG) is decoded in headless Chrome through Playwright, as
// Sys's frames were (BENCH_CHANNEL=chrome uses the installed Chrome). No image library is needed.
//
// Spec format and the steps: docs/ASSET-PIPELINE.md. The image work is in src/lib/mission/characters/frame-pipeline.ts.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { decodePng, encodePng, encodeApng } from "../src/lib/mission/characters/png.ts";
import { checkSheet, createImage, mergeIntoManifest, mirror, over, parseSpec, resample, runPipeline, segmentOverview, segmentSheet, splitStrip } from "../src/lib/mission/characters/frame-pipeline.ts";
import { parseManifest } from "../src/lib/mission/characters/manifest.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const opt = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
const specPath = args.find((a, i) => !a.startsWith("--") && !(i > 0 && ["check", "preview", "manifest", "segments"].includes(args[i - 1].replace(/^--/, ""))));
if (!specPath) {
  console.error("usage: node scripts/character-frames.mjs <spec.json> [--write] [--check <png>] [--preview <png>] [--segments <png>] [--manifest <json>] [--allow-problems]");
  process.exit(2);
}

/** Every path the script reads or writes stays inside the repository. */
function inside(p) {
  const full = resolve(ROOT, p);
  if (full !== ROOT && !full.startsWith(ROOT + sep)) throw new Error(`${p} is outside the repository`);
  return full;
}

async function readSheet(file) {
  const bytes = readFileSync(file);
  if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return decodePng(bytes);
  const { chromium } = await import("playwright");
  const browser = await chromium.launch(process.env.BENCH_CHANNEL ? { channel: process.env.BENCH_CHANNEL } : {});
  try {
    const page = await browser.newPage();
    const type = file.endsWith(".webp") ? "image/webp" : file.endsWith(".jpg") || file.endsWith(".jpeg") ? "image/jpeg" : "application/octet-stream";
    const { width, height, b64 } = await page.evaluate(async (src) => {
      const img = await new Promise((ok, fail) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => fail(new Error("the browser could not decode the sheet")); i.src = src; });
      const c = Object.assign(document.createElement("canvas"), { width: img.naturalWidth, height: img.naturalHeight });
      const cx = c.getContext("2d", { willReadFrequently: true, colorSpace: "srgb" });
      cx.drawImage(img, 0, 0);
      const d = cx.getImageData(0, 0, c.width, c.height).data;
      let s = "";
      for (let i = 0; i < d.length; i += 0x8000) s += String.fromCharCode(...d.subarray(i, i + 0x8000));
      return { width: c.width, height: c.height, b64: btoa(s) };
    }, `data:${type};base64,${bytes.toString("base64")}`);
    return { width, height, data: new Uint8ClampedArray(Buffer.from(b64, "base64")) };
  } finally {
    await browser.close();
  }
}

const spec = parseSpec(JSON.parse(readFileSync(inside(specPath), "utf8")));
const sheetFile = inside(spec.sheet);
const sheetBytes = readFileSync(sheetFile);
const sheet = await readSheet(sheetFile);
const seg = spec.segment ? segmentSheet(sheet, { background: spec.background, minPiece: spec.minPiece, segment: spec.segment }) : undefined;
if (opt("segments") && !seg) throw new Error("--segments needs \"segment\" in the spec");
const strips = runPipeline(sheet, spec, seg);

const problems = strips.flatMap((s) => s.checks.flatMap((c, i) => c.problems.map((p) => `${s.state}.${s.direction} frame ${i + 1}: ${p}`)));
const report = {
  spec: specPath,
  sheet: { path: spec.sheet, sha256: createHash("sha256").update(sheetBytes).digest("hex"), width: sheet.width, height: sheet.height },
  cell: spec.cell, ground: spec.ground, background: spec.background.mode, anchor: spec.anchor, scale: spec.scale,
  strips: strips.map((s) => ({
    state: s.state, direction: s.direction, file: `${spec.outDir}/${s.file}`, frames: s.animation.frames, durationMs: s.animation.durationMs, loop: s.animation.loop,
    // Source size of each figure, and how far its feet and head sat from the shared line before alignment.
    figureHeights: s.frames.map((f) => f.height), figureWidths: s.frames.map((f) => f.width),
    sourceGroundRows: s.frames.map((f) => f.groundRow), sourceAnchorX: s.frames.map((f) => f.anchorX),
    checks: s.checks.every((c) => c.ok) ? "all passed" : s.checks.map((c) => c.problems),
  })),
  // For a segmented sheet: how many frames each row has (runs count from 1, left to right) and how many specks were dropped.
  ...(seg ? { segments: { framesPerRow: seg.rows.map((r) => r.length), droppedPieces: seg.dropped } } : {}),
  problems,
  written: false,
};

if (opt("check")) {
  const out = resolve(ROOT, opt("check")); // a review image: may go anywhere
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, encodePng(resample(checkSheet(strips, spec.cell, spec.ground), 0.5))); // half size keeps it small
  report.checkSheet = out;
}
if (opt("segments")) {
  const out = resolve(ROOT, opt("segments")); // a review image: may go anywhere
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, encodePng(resample(segmentOverview(seg), 0.5))); // half size, as the check sheet
  report.segmentsImage = out;
}
if (opt("preview")) {
  // Each strip plays once as drawn, then once mirrored (the west-facing view), on the office floor colour, half size.
  const frames = [], delays = [];
  for (const s of strips) {
    for (const flip of [false, true]) for (let rep = 0; rep < 1; rep++) {
      splitStrip(s.image, spec.cell[0]).forEach((f, i) => {
        const bg = createImage(spec.cell[0], spec.cell[1]);
        for (let p = 0; p < bg.data.length; p += 4) { bg.data[p] = 0xd9; bg.data[p + 1] = 0xb9; bg.data[p + 2] = 0x8f; bg.data[p + 3] = 255; }
        over(bg, flip ? mirror(f) : f, 0, 0);
        frames.push(resample(bg, 0.5));
        delays.push(s.animation.durationMs[i]);
      });
      if (!s.animation.loop) { frames.push(frames.at(-1)); delays.push(600); } // hold the last frame of a one-shot strip
    }
  }
  const out = resolve(ROOT, opt("preview")); // a review image: may go anywhere
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, encodeApng(frames, delays));
  report.preview = out;
}

if (flag("write")) {
  if (problems.length && !flag("allow-problems")) {
    console.log(JSON.stringify(report, null, 2));
    console.error(`Not written: ${problems.length} problem(s). Fix the spec or the sheet, or pass --allow-problems.`);
    process.exit(1);
  }
  const manifestPath = inside(opt("manifest") ?? "public/characters/v0.1/manifest.json");
  const text = readFileSync(manifestPath, "utf8");
  const next = mergeIntoManifest(JSON.parse(text), spec.character, strips);
  parseManifest(next); // the whole manifest must still validate before anything is written
  const outDir = inside(spec.outDir);
  mkdirSync(outDir, { recursive: true });
  for (const s of strips) writeFileSync(join(outDir, s.file), encodePng(s.image));
  writeFileSync(manifestPath, JSON.stringify(next, null, 2) + (text.endsWith("\n") ? "\n" : ""));
  report.written = true;
  report.manifest = relative(ROOT, manifestPath).replaceAll(sep, "/");
}

console.log(JSON.stringify(report, null, 2));
if (problems.length && !flag("allow-problems")) process.exitCode = 1;
