// Browser acceptance for the Universe page's default view. Not part of `npm test` (it needs a GPU browser).
// Usage: start the dev server with MC_PREVIEW_SESSION=1, then
//   node scripts/orbit/default-view.mjs http://127.0.0.1:5631 <screenshot dir>
// With no ?renderer and nothing saved, desktop, tablet and phone must open on Realistic and move by themselves; reduced
// motion must open on Realistic and hold still; a saved choice must win; without WebGL the simple map must appear.
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";

const base = process.argv[2] ?? "http://127.0.0.1:5631";
const dir = process.argv[3] ?? "universe-default";
fs.mkdirSync(dir, { recursive: true });
const b = await chromium.launch({
  executablePath: process.env.PW_CHROMIUM_EXE,
  channel: process.env.PW_CHANNEL,
  args: process.platform === "win32" ? ["--enable-gpu", "--use-angle=d3d11"] : ["--enable-gpu"],
});
const cases = [
  { name: "desktop", width: 1440, height: 900, expect: "real", moves: true },
  { name: "tablet-landscape", width: 1280, height: 800, touch: true, query: "&mode=tablet", expect: "real", moves: true },
  { name: "tablet-portrait", width: 800, height: 1280, touch: true, query: "&mode=tablet", expect: "real", moves: true },
  { name: "phone", width: 390, height: 844, touch: true, expect: "real", moves: true },
  { name: "phone-reduced", width: 390, height: 844, touch: true, reduced: true, expect: "real", moves: false },
  { name: "saved-3d", width: 1280, height: 800, saved: "3d", expect: "3d" },
  { name: "saved-simple-map", width: 1280, height: 800, saved: "2d", expect: "2d" },
  { name: "no-webgl", width: 1280, height: 800, noWebgl: true, expect: "2d" },
];
const views = { real: ".mc-orbit canvas[data-ready]", "3d": '[data-testid="universe-3d"]', "2d": '[data-testid="universe-2d"]' };

async function run(c) {
  const ctx = await b.newContext({ viewport: { width: c.width, height: c.height }, hasTouch: !!c.touch, isMobile: !!c.touch, reducedMotion: c.reduced ? "reduce" : "no-preference" });
  const p = await ctx.newPage();
  const problems = [];
  p.on("pageerror", (e) => problems.push(e.message));
  await p.addInitScript(({ saved, noWebgl }) => {
    if (saved) localStorage.setItem("mc.universe.renderer", saved);
    const get = HTMLCanvasElement.prototype.getContext;
    if (noWebgl) HTMLCanvasElement.prototype.getContext = function (kind, ...rest) { return /webgl/.test(kind) ? null : get.call(this, kind, ...rest); };
    // Frames drawn by the realistic scene: one clear or more each, so clears within 4 ms count once.
    window.orbitFrames = 0;
    let last = 0;
    const clear = WebGL2RenderingContext.prototype.clear;
    WebGL2RenderingContext.prototype.clear = function (m) {
      if (this.canvas.closest?.(".mc-orbit") && performance.now() - last > 4) { window.orbitFrames++; last = performance.now(); }
      return clear.call(this, m);
    };
  }, { saved: c.saved ?? null, noWebgl: !!c.noWebgl });
  const result = { name: c.name, expect: c.expect };
  try {
    await p.goto(`${base}/universe?fixture=1${c.query ?? ""}`);
    await p.locator(views[c.expect]).first().waitFor({ timeout: 30000 });
    if (c.expect === "real") {
      await p.waitForTimeout(3000);
      const from = await p.evaluate(() => window.orbitFrames);
      await p.waitForTimeout(2000);
      result.frames = (await p.evaluate(() => window.orbitFrames)) - from;
      if (c.moves ? result.frames < 5 : result.frames > 1) problems.push(`${result.frames} frames in 2 s`);
    }
    result.view = await p.locator("#universe-renderer").evaluate((el) => el.selectedOptions[0].textContent);
    result.overflow = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    if (result.overflow > 0) problems.push(`page is ${result.overflow}px too wide`);
    await p.screenshot({ path: path.join(dir, `${c.name}.png`) });
  } catch (e) { problems.push(e.message.split("\n")[0]); }
  await ctx.close();
  return { ...result, ok: !problems.length, problems };
}

const report = [];
// Two at a time: quick, without starving the frame counts.
for (let i = 0; i < cases.length; i += 2) report.push(...await Promise.all(cases.slice(i, i + 2).map(run)));
await b.close();
for (const r of report) console.log(JSON.stringify(r));
if (report.some((r) => !r.ok)) process.exit(1);
console.log("DEFAULT-VIEW-OK");
