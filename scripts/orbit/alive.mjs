// Browser acceptance for ambient life in the realistic Universe. Not part of `npm test` (it needs a GPU browser).
// Usage: start the dev server with MC_PREVIEW_SESSION=1, then
//   node scripts/orbit/alive.mjs http://127.0.0.1:5631 <screenshot dir>
// Checks, at 1440x900 and 1280x800 (and once at 1280x800 with reduced motion), with no input at all:
//   1. normal motion: the universe moves on its own (frames keep drawing and two canvas shots differ);
//      reduced motion: it stays still (frames flat, the two shots identical),
//   2. a hidden tab stops drawing, and drawing resumes when it is visible again (normal motion only),
//   3. the whole-universe shot stays within budget: at most 12 draw calls and 50,000 triangles a frame,
//   4. two full-page screenshots ~4 s apart (alive-<w>x<h>[-reduced].png and ...-later.png) so a reviewer can see motion,
//   5. no page errors or console errors.
// Prints a JSON report and writes <dir>/report.json. Exits 1 if any check fails.
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";

const base = process.argv[2] ?? "http://127.0.0.1:5631";
const dir = process.argv[3] ?? "universe-alive";
fs.mkdirSync(dir, { recursive: true });
const MAX_CALLS = 12;
const MAX_TRIS = 50_000;
const b = await chromium.launch({
  executablePath: process.env.PW_CHROMIUM_EXE,
  channel: process.env.PW_CHANNEL,
  args: process.platform === "win32" ? ["--enable-gpu", "--use-angle=d3d11"] : ["--enable-gpu"],
});
const report = [];
const failures = [];
const check = (tag, name, ok, detail) => {
  report.push({ tag, check: name, ok: !!ok, ...detail });
  if (!ok) failures.push(`${tag}: ${name} ${JSON.stringify(detail)}`);
};
try {
  for (const [width, height, reduced] of [
    [1440, 900, false],
    [1280, 800, false],
    [1280, 800, true],
  ]) {
    const tag = `${width}x${height}${reduced ? "-reduced" : ""}`;
    const p = await b.newPage({ viewport: { width, height }, reducedMotion: reduced ? "reduce" : "no-preference" });
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    p.on("console", (m) => { if (m.type() === "error" && !/favicon|Failed to load resource/.test(m.text())) errors.push(m.text()); });
    await p.addInitScript(() => {
      // Count draw calls and triangles on the orbital canvas, per frame, and the frames themselves.
      // A frame is a clear of the on-screen buffer of the .mc-orbit canvas; clears within 4 ms of each other are one frame
      // (several render passes to the screen in one animation frame).
      const proto = WebGL2RenderingContext.prototype;
      const stats = { calls: 0, tris: 0, last: { calls: 0, tris: 0 }, frames: 0, lastClear: -1e9 };
      window.orbitStats = stats;
      let offscreen = false;
      const bind = proto.bindFramebuffer;
      proto.bindFramebuffer = function (t, buf) { if (t !== this.READ_FRAMEBUFFER) offscreen = !!buf; return bind.call(this, t, buf); };
      const clear = proto.clear;
      proto.clear = function (m) {
        if (!offscreen && this.canvas.closest?.(".mc-orbit")) {
          const now = performance.now();
          if (now - stats.lastClear > 4) { stats.frames++; stats.last = { calls: stats.calls, tris: stats.tris }; stats.calls = 0; stats.tris = 0; }
          stats.lastClear = now;
        }
        return clear.call(this, m);
      };
      const count = (mode, n, inst = 1) => { if (offscreen) return; stats.calls++; if (mode === 4) stats.tris += (n / 3) * inst; };
      for (const [name, fn] of [
        ["drawArrays", (m, f, c) => count(m, c)],
        ["drawElements", (m, c) => count(m, c)],
        ["drawArraysInstanced", (m, f, c, i) => count(m, c, i)],
        ["drawElementsInstanced", (m, c, t, o, i) => count(m, c, i)],
      ]) {
        const old = proto[name];
        proto[name] = function (...a) { if (this.canvas.closest?.(".mc-orbit")) fn(...a); return old.apply(this, a); };
      }
    });
    await p.goto(base + "/universe?renderer=real&fixture=1");
    const stage = p.locator(".mc-orbit");
    const canvas = stage.locator("canvas[data-ready]");
    await canvas.waitFor({ timeout: 30000 });
    // Let first paint, texture swaps and the opening shot settle.
    await p.waitForTimeout(3000);
    const frames = () => p.evaluate(() => window.orbitStats.frames);
    // Shots of the canvas element are composited by the browser, so they work without preserveDrawingBuffer.
    const shot = () => canvas.screenshot({ animations: "disabled" });

    // 1. Moves on its own, or stays still under reduced motion.
    const f0 = await frames();
    const a = await shot();
    await p.waitForTimeout(2500);
    const bShot = await shot();
    await p.waitForTimeout(500);
    const f1 = await frames();
    // Compare decoded pixels, not PNG bytes: the compositor's capture of a WebGL canvas can re-encode identically drawn
    // frames differently. A pixel counts as changed when any channel moves by more than 8.
    const changed = await p.evaluate(async ([x, y]) => {
      const load = (b64) => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = "data:image/png;base64," + b64; });
      const [ia, ib] = await Promise.all([load(x), load(y)]);
      const px = (img) => { const c = document.createElement("canvas"); c.width = img.width; c.height = img.height; const g = c.getContext("2d"); g.drawImage(img, 0, 0); return g.getImageData(0, 0, c.width, c.height).data; };
      const da = px(ia), db = px(ib);
      let n = 0;
      for (let i = 0; i < da.length; i += 4) if (Math.abs(da[i] - db[i]) > 8 || Math.abs(da[i + 1] - db[i + 1]) > 8 || Math.abs(da[i + 2] - db[i + 2]) > 8) n++;
      return n / (da.length / 4);
    }, [a.toString("base64"), bShot.toString("base64")]);
    const differ = changed > 0.0005;
    const drawn = f1 - f0;
    if (reduced) {
      check(tag, "still: frames flat over 3 s", Math.abs(drawn) <= 1, { frames: drawn });
      check(tag, "still: canvas unchanged 2.5 s apart", !differ, { differ, changed });
    } else {
      // Ambient frames run at 24 fps (10 after a long quiet spell): expect well over 10 in 3 s.
      check(tag, "alive: frames keep drawing with no input", drawn >= 10, { frames: drawn });
      check(tag, "alive: canvas changes 2.5 s apart with no input", differ, { differ, changed });
    }

    // 3. Budget at the whole-universe shot (the opening shot; nothing has been clicked).
    const status = await stage.locator(".orbit-caption [role=status]").innerText().catch(() => "");
    const last = await p.evaluate(() => window.orbitStats.last);
    check(tag, `budget: draw calls <= ${MAX_CALLS}, triangles <= ${MAX_TRIS}`, last.calls <= MAX_CALLS && last.tris <= MAX_TRIS, { status, calls: last.calls, tris: Math.round(last.tris) });

    // 4. Two full-page shots for a reviewer.
    await p.screenshot({ path: path.join(dir, `alive-${tag}.png`) });
    await p.waitForTimeout(4000);
    await p.screenshot({ path: path.join(dir, `alive-${tag}-later.png`) });

    // 2. A hidden tab pauses, and drawing resumes when visible.
    if (!reduced) {
      await p.evaluate(() => {
        Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
        Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await p.waitForTimeout(300);
      const h0 = await frames();
      await p.waitForTimeout(2000);
      const h1 = await frames();
      check(tag, "hidden: no frames while the tab is hidden", h1 - h0 <= 1, { frames: h1 - h0 });
      await p.evaluate(() => {
        // Drop the overrides so the prototype getters answer again.
        delete document.hidden;
        delete document.visibilityState;
        document.dispatchEvent(new Event("visibilitychange"));
      });
      const v0 = await frames();
      await p.waitForTimeout(2000);
      const v1 = await frames();
      check(tag, "hidden: drawing resumes when visible", v1 - v0 >= 5, { frames: v1 - v0, hidden: await p.evaluate(() => document.hidden) });
    }

    // 5. No errors.
    check(tag, "no page or console errors", errors.length === 0, { errors });
    await p.close();
  }
} catch (e) {
  failures.push(`aborted: ${e?.stack ?? e}`);
} finally {
  await b.close();
  const out = { base, ok: failures.length === 0, failures, checks: report };
  fs.writeFileSync(path.join(dir, "report.json"), JSON.stringify(out, null, 1));
  console.log(JSON.stringify(out, null, 1));
  if (failures.length) process.exitCode = 1;
}
