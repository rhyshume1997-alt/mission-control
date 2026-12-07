// Measures the living office in headless Chromium: frame rate, frame times, main-thread CPU and memory, and what the
// characters did. Uses the Character lab's simulated movement test, so no agent has to be running.
//
//   node scripts/office-bench.mjs [--url http://127.0.0.1:5190] [--seconds 30] [--scenario available] [--time 16]
//                                 [--renderer dom|canvas|pixi|iso] [--width 1920] [--height 1080] [--cpu 1]
//                                 [--warmup 5] [--shot office.png] [--out result.json]
//
// --renderer iso is the isometric PixiJS prototype. --cpu 4 slows the page's CPU fourfold (Chrome's own throttling,
// as for a tablet). --warmup runs the scene that many seconds before measuring. Prints one JSON object (and writes it to
// --out). Needs a running server (a preview session is enough) and Playwright's Chromium or BENCH_CHANNEL / BENCH_CHROME.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { chromium } from "playwright";

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] !== undefined ? process.argv[i + 1] : fallback;
};
const url = arg("url", "http://127.0.0.1:5190");
const seconds = Number(arg("seconds", "30"));
const scenario = arg("scenario", "available");
const time = arg("time", "16");
const renderer = arg("renderer", "dom");
const width = Number(arg("width", "1920"));
const height = Number(arg("height", "1080"));

const shot = arg("shot", null);
const cpu = Number(arg("cpu", "1"));
const warmup = Number(arg("warmup", "1.5"));
const out = arg("out", null);

// BENCH_CHROME (a path) or BENCH_CHANNEL (for example "chrome") picks an already-installed browser, so no download is needed.
// Either way Playwright uses a fresh temporary profile.
const browser = await chromium.launch({ args: ["--enable-precise-memory-info"], ...(process.env.BENCH_CHROME ? { executablePath: process.env.BENCH_CHROME } : {}), ...(process.env.BENCH_CHANNEL ? { channel: process.env.BENCH_CHANNEL } : {}) });
try {
  const page = await browser.newPage({ viewport: { width, height } });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Performance.enable");
  await page.goto(`${url}/lab${renderer === "dom" ? "" : `?renderer=${renderer}`}`, { waitUntil: "load" });
  const group = page.getByRole("group", { name: "Simulated office movement test" });
  await group.waitFor({ timeout: 60_000 });
  // The isometric renderer is loaded on demand: wait for its canvas, so the placeholder is not what gets measured.
  if (renderer === "iso") await page.locator("[data-testid=office-layer-iso]").waitFor({ timeout: 60_000 });
  await group.scrollIntoViewIfNeeded();
  await page.getByTestId("sim-scenario").selectOption(scenario);
  await page.getByTestId("sim-time").selectOption(time);
  // Which GPU WebGL reports, so a software fallback would be visible in the results.
  const gpu = await page.evaluate(() => {
    const gl = document.createElement("canvas").getContext("webgl");
    const ext = gl?.getExtension("WEBGL_debug_renderer_info");
    return gl ? (ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)) : null;
  });
  if (cpu > 1) await cdp.send("Emulation.setCPUThrottlingRate", { rate: cpu });
  await page.waitForTimeout(warmup * 1000); // let images decode and the first frames settle

  const metric = async () => Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((m) => [m.name, m.value]));
  // Every Chrome process (browser, renderer, GPU, utility): canvas and WebGL work largely happens outside the page's
  // main thread, so CPU time is summed across all of them, by process type.
  const browserCdp = await browser.newBrowserCDPSession();
  const processes = async () => (await browserCdp.send("SystemInfo.getProcessInfo")).processInfo;
  const cpuByType = (list) => list.reduce((m, p) => ({ ...m, [p.type]: (m[p.type] ?? 0) + p.cpuTime }), {});
  const cpuBefore = cpuByType(await processes());
  const before = await metric();
  const result = await page.evaluate(async (ms) => {
    const g = document.querySelector('[aria-label="Simulated office movement test"]');
    const frames = [];
    const long = [];
    const seen = {};
    const poses = {};
    const art = {};
    const moved = {};
    const lastPos = {};
    const heapStart = performance.memory ? +(performance.memory.usedJSHeapSize / 1048576).toFixed(1) : null;
    const t0 = performance.now();
    let last = t0;
    await new Promise((done) => {
      const tick = (t) => {
        frames.push(t - last);
        if (t - last > 33.4 && frames.length > 1) long.push([+((t - t0) / 1000).toFixed(2), +(t - last).toFixed(1)]);
        last = t;
        for (const a of g.querySelectorAll("[data-activity]")) {
          const id = a.dataset.testid?.replace("office-actor-", "") ?? "?";
          seen[a.dataset.activity] = (seen[a.dataset.activity] ?? 0) + 1;
          if (a.dataset.pose) poses[a.dataset.pose] = (poses[a.dataset.pose] ?? 0) + 1;
          // Which art drew each character (isometric office): the pack and version, or v0.1.
          if (a.dataset.art) { const src = /^pack v[\d.]+/.exec(a.dataset.art)?.[0] ?? "v0.1"; const t = (art[id] ??= {}); t[src] = (t[src] ?? 0) + 1; }
          const pos = a.style.transform;
          if (lastPos[id] !== undefined && lastPos[id] !== pos) moved[id] = (moved[id] ?? 0) + 1;
          lastPos[id] = pos;
        }
        if (t - t0 < ms) requestAnimationFrame(tick); else done();
      };
      requestAnimationFrame(tick);
    });
    const sorted = frames.slice(1).sort((a, b) => a - b);
    const pct = (p) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
    return {
      fps: +(frames.length / (ms / 1000)).toFixed(1),
      frameMs: { median: +pct(0.5).toFixed(1), p95: +pct(0.95).toFixed(1), p99: +pct(0.99).toFixed(1), max: +sorted[sorted.length - 1].toFixed(1) },
      framesOver33ms: sorted.filter((d) => d > 33.4).length,
      // When each frame over 33 ms ended (seconds into the measurement) and how long it took, ms.
      longFrames: long.slice(0, 200),
      activityFrames: seen,
      ...(Object.keys(poses).length ? { poseFrames: poses } : {}),
      framesWithMovementPerCharacter: moved,
      ...(Object.keys(art).length ? { artFramesPerCharacter: art } : {}),
      heapStartMB: heapStart,
      heapMB: performance.memory ? +(performance.memory.usedJSHeapSize / 1048576).toFixed(1) : null,
      domNodes: document.getElementsByTagName("*").length,
    };
  }, seconds * 1000);
  const after = await metric();
  const procs = await processes();
  const cpuAfter = cpuByType(procs);
  const cpuPercent = Object.fromEntries(Object.keys(cpuAfter).map((t) => [t, +(((cpuAfter[t] - (cpuBefore[t] ?? 0)) / seconds) * 100).toFixed(1)]));
  cpuPercent.total = +Object.values(cpuPercent).reduce((s, v) => s + v, 0).toFixed(1);
  // Private memory of those processes, from Windows (Get-Process PagedMemorySize64 is the private commit).
  let privateMB = null;
  if (process.platform === "win32") {
    const ids = procs.map((p) => p.id).filter((id) => id > 0).join(",");
    try {
      const out = execFileSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", `(Get-Process -Id ${ids} -ErrorAction SilentlyContinue | Measure-Object PagedMemorySize64 -Sum).Sum`], { encoding: "utf8", windowsHide: true });
      privateMB = +(Number(out.trim()) / 1048576).toFixed(0);
    } catch { /* leave null */ }
  }
  if (cpu > 1) await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
  if (shot) await group.screenshot({ path: shot });
  const wall = seconds;
  const report = JSON.stringify({
    at: new Date().toISOString(), url, renderer, scenario, timeScale: Number(time), seconds, viewport: `${width}x${height}`,
    cpuThrottle: cpu, warmupSeconds: warmup, gpu,
    chromium: browser.version(),
    ...result,
    // Main-thread busy time as a share of one core over the run (CDP's TaskDuration, ScriptDuration, LayoutDuration).
    chromeCpuPercentOfOneCore: cpuPercent,
    chromePrivateMB: privateMB,
    mainThreadPercent: +(((after.TaskDuration - before.TaskDuration) / wall) * 100).toFixed(1),
    scriptPercent: +(((after.ScriptDuration - before.ScriptDuration) / wall) * 100).toFixed(1),
    layoutPercent: +(((after.LayoutDuration - before.LayoutDuration) / wall) * 100).toFixed(1),
    styleRecalcPercent: +(((after.RecalcStyleDuration - before.RecalcStyleDuration) / wall) * 100).toFixed(1),
  }, null, 2);
  console.log(report);
  if (out) writeFileSync(out, `${report}
`);
} finally {
  await browser.close();
}
