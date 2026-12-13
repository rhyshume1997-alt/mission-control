/**
 * Energy twin browser acceptance, against a LOCAL fixture host only.
 *
 * Starts `vite dev` (with a preview session and optional host demonstration API, on a throwaway data folder), drives
 * Playwright's Chromium through the Actual and Demo views in both the 3D and the flat diagram, asserts what is on screen and
 * writes screenshots. The demonstration is invented data; nothing here reaches a real service.
 *
 * Usage: node scripts/energy-browser-acceptance.ts <outDir> [--mode-switch-only] [--local-demo]
 */
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type BrowserContext, type Page } from "playwright";

const outDir = process.argv[2];
if (!outDir) { console.error("Usage: node scripts/energy-browser-acceptance.ts <outDir> [--mode-switch-only]"); process.exit(2); }
mkdirSync(outDir, { recursive: true });
const localDemo = process.argv.includes("--local-demo");
const PORT = 5491;
const BASE = `http://127.0.0.1:${PORT}`;
const dataDir = mkdtempSync(join(tmpdir(), "energy-browser-"));
const results: { name: string; ok: boolean; detail?: string }[] = [];
const check = (name: string, ok: boolean, detail?: string) => { results.push({ name, ok, ...(detail ? { detail } : {}) }); console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`); };

let vite: ChildProcess | null = null;
async function start() {
  vite = spawn(process.execPath, ["node_modules/vite/bin/vite.js", "dev", "--host", "127.0.0.1", "--port", String(PORT), "--strictPort"], { env: { ...process.env, VITE_AUTH_ENABLED: "true", MC_PREVIEW_SESSION: "1", MC_ENERGY_DEMO: localDemo ? "0" : "1", VITE_GROK_EXTENSIONS: "0", MC_DATA_DIR: dataDir }, stdio: "ignore" });
  for (let i = 0; i < 120; i++) {
    if (vite.exitCode !== null) throw new Error("Energy preview server exited");
    try { if ((await fetch(`${BASE}/energy`)).status === 200) return; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error("vite did not start");
}

type Scenario = { name: string; path: string; demo: boolean; renderer: "3d" | "2d" };
const scenarios: Scenario[] = [
  { name: "actual-3d", path: "/energy?tab=twin&twin=3d", demo: false, renderer: "3d" },
  { name: "actual-2d", path: "/energy?tab=twin&twin=2d", demo: false, renderer: "2d" },
  { name: "demo-3d", path: "/energy?demo=1&tab=twin&twin=3d", demo: true, renderer: "3d" },
  { name: "demo-2d", path: "/energy?demo=1&tab=twin&twin=2d", demo: true, renderer: "2d" },
];

async function run(page: Page, s: Scenario) {
  await page.goto(BASE + s.path, { waitUntil: "domcontentloaded" });
  const panel = page.locator('[data-testid=twin-panel]');
  await panel.waitFor({ timeout: 90_000 });
  await page.waitForFunction((r) => document.querySelector("[data-testid=twin-panel]")?.getAttribute("data-renderer") === r, s.renderer, { timeout: 30_000 });
  check(`${s.name}: renderer is ${s.renderer}`, true);
  const title = page.locator('[data-testid=twin-title]');
  check(`${s.name}: illustrative title visible`, (await title.isVisible()) && /Illustrative model, not your actual house layout/.test(await title.innerText()));
  // Does view.demo reach the rendered component? The API says what the view is; the DOM must agree with it.
  const apiDemo = await page.evaluate(async (u) => (((await (await fetch(u, { headers: { "x-mc-request": "1" } })).json()) as { view: { demo: boolean } }).view.demo), s.demo ? "/api/v1/energy?demo=1" : "/api/v1/energy");
  check(`${s.name}: the view's demo flag is ${s.demo}`, apiDemo === s.demo);
  const fixture = page.locator('[data-testid=twin-fixture]');
  const model = page.locator(s.renderer === "3d" ? "[data-testid=twin-3d]" : "[data-testid=twin-2d]");
  await model.waitFor({ timeout: 60_000 });
  if (s.demo) {
    check(`${s.name}: FIXTURE warning is visible`, await fixture.isVisible());
    check(`${s.name}: FIXTURE text`, /^FIXTURE/.test(await fixture.innerText()));
    const fb = (await fixture.boundingBox())!, mb = (await model.boundingBox())!, tb = (await title.boundingBox())!;
    check(`${s.name}: FIXTURE warning sits above the model and the title`, fb.y + fb.height <= mb.y && fb.y < tb.y, `warning bottom ${Math.round(fb.y + fb.height)}, title top ${Math.round(tb.y)}, model top ${Math.round(mb.y)}`);
  } else {
    check(`${s.name}: no FIXTURE warning element`, (await fixture.count()) === 0);
    check(`${s.name}: no FIXTURE text anywhere on the page`, !/FIXTURE|DEMONSTRATION/.test(await page.locator("body").innerText()));
  }
  const links = await page.locator('[data-testid=twin-links] li').evaluateAll((els) => els.map((e) => ({ id: e.getAttribute("data-link"), state: e.getAttribute("data-state"), animate: e.getAttribute("data-animate") })));
  if (!s.demo) check(`${s.name}: every link is Not measured and still`, links.length > 0 && links.every((l) => l.state === "not_measured" && l.animate === "0"));
  else check(`${s.name}: measured links animate, the idle one does not`, links.some((l) => l.animate === "1") && links.filter((l) => l.state === "idle").every((l) => l.animate === "0") && links.every((l) => l.state !== "not_measured"), links.map((l) => `${l.id}:${l.state}`).join(","));
  if (s.renderer === "3d") {
    await page.waitForFunction(() => ((window as unknown as { __twinDebug?: () => { meshes: number } }).__twinDebug?.().meshes ?? 0) > 0, null, { timeout: 60_000 });
    const dbg = await page.evaluate(() => (window as unknown as { __twinDebug: () => { beads: number; labels: string[]; meshes: number } }).__twinDebug());
    check(`${s.name}: the model loaded`, dbg.meshes > 0);
    check(`${s.name}: beads only when measured flows exist`, s.demo ? dbg.beads > 0 : dbg.beads === 0, `beads ${dbg.beads}`);
    if (!s.demo) check(`${s.name}: grey links are labelled Not measured`, dbg.labels.length > 0 && dbg.labels.every((t) => /Not measured/.test(t ?? "")));
    // Captions must not overlap each other.
    await page.waitForTimeout(800);
    const boxes = await page.locator("[data-twin-labels] > div").evaluateAll((els) => els.filter((e) => (e as HTMLElement).style.display !== "none").map((e) => { const r = e.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, text: e.textContent }; }));
    let overlap = 0;
    for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) { const a = boxes[i]!, b = boxes[j]!; if (a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b) overlap += 1; }
    check(`${s.name}: no two 3D captions overlap`, overlap === 0, `${boxes.length} captions, ${overlap} overlaps`);
  }
  await panel.scrollIntoViewIfNeeded();
  await panel.screenshot({ path: join(outDir, `${s.name}-twin-panel.png`) });
  await page.screenshot({ path: join(outDir, `${s.name}-page.png`), fullPage: false });
}

async function checkModeSwitch(ctx: BrowserContext) {
  // Use the page controls so the same component switches modes without a reload.
  const overview = await ctx.newPage();
  const reads: string[] = [];
  overview.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname === "/api/v1/energy") reads.push(`${request.method()} ${url.search}`.trim());
  });
  const status = overview.locator("section").filter({ has: overview.getByRole("heading", { name: "Status", exact: true }) });
  const flows = overview.getByRole("img", { name: /Energy flow between/ });
  const history = overview.locator("section").filter({ has: overview.getByRole("heading", { name: "History", exact: true }) });
  const demoBanner = overview.getByRole("note").filter({ hasText: "DEMONSTRATION" });
  const assertActual = async (label: string) => {
    await status.getByText(/^Not configured\. Add Home Assistant energy sensors/).waitFor({ timeout: 60_000 });
    check(`${label}: Actual has no demonstration data`, (await demoBanner.count()) === 0
      && !/420 W|1850 W/.test(await flows.textContent() ?? "")
      && await history.getByText(/^No energy history is stored yet/).isVisible());
  };
  await overview.goto(`${BASE}/energy`, { waitUntil: "domcontentloaded" });
  await assertActual("before switching");
  await overview.getByRole("button", { name: "Preview the page with demonstration data" }).click();
  await demoBanner.waitFor({ timeout: 60_000 });
  check("Preview selects Demo in the header", await overview.getByRole("group", { name: "Data mode" }).getByRole("button", { name: "Demo" }).getAttribute("aria-pressed") === "true");
  check("Demo labels the invented readings and history", /invented readings/.test(await demoBanner.innerText())
    && /420 W/.test(await flows.textContent() ?? "")
    && await history.getByText("Demo · Measured", { exact: true }).isVisible()
    && !/your own (history|earlier readings|assumptions)|measured at the wall/.test(await overview.locator("body").textContent() ?? ""));
  await overview.getByRole("tab", { name: "Twin", exact: true }).click();
  await overview.getByTestId("part-meter").click();
  const meter = overview.getByTestId("twin-detail");
  check("the Demo twin labels the meter as invented", await meter.getByText("Demo · Measured", { exact: true }).isVisible()
    && await meter.getByText("Invented demonstration reading.", { exact: true }).isVisible());
  await overview.getByRole("button", { name: "Back to real data" }).click();
  await assertActual("after switching");
  check("switching in both directions uses GET only", (localDemo ? reads.every((r) => r === "GET") : reads.includes("GET ?demo=1"))
    && reads.filter((request) => request === "GET").length >= 2
    && reads.every((request) => request === "GET" || request === "GET ?demo=1"), reads.join(", "));
  const toggle = overview.getByRole("group", { name: "Data mode" });
  const actual = toggle.getByRole("button", { name: "Actual" });
  const demo = toggle.getByRole("button", { name: "Demo" });
  check("returning from Preview selects Actual", await actual.getAttribute("aria-pressed") === "true");
  await demo.click();
  await demoBanner.waitFor({ timeout: 60_000 });
  check("the header Demo control shows labelled invented readings", await demo.getAttribute("aria-pressed") === "true"
    && /invented readings/.test(await demoBanner.innerText()) && /420 W/.test(await flows.textContent() ?? "")
    && /1850 W/.test(await flows.textContent() ?? "")
    && await history.getByText("Demo · Measured", { exact: true }).isVisible());
  if (localDemo) {
    await overview.getByLabel("Capacity (kWh)").fill("6");
    await overview.getByRole("button", { name: "Work it out" }).click();
    await overview.getByTestId("scenario-at").waitFor();
    check("the invented battery calculation stays in Demo", await demoBanner.isVisible());
  }
  await actual.click();
  await assertActual("after header Actual");
  if (localDemo) {
    check("local preview never asks the host for demo readings", reads.every((r) => r === "GET"));
    check("Actual drops the demonstration calculation", (await overview.getByTestId("scenario-at").count()) === 0);
    await overview.route("**/api/v1/energy", async (route) => {
      const response = await route.fetch();
      const payload = await response.json();
      payload.view.demo = true;
      await route.fulfill({ response, json: payload });
    });
    await overview.reload();
    await overview.getByText("The readings did not match the selected data mode.").waitFor();
    check("Actual rejects a mislabelled response", (await flows.count()) === 0 && (await demoBanner.count()) === 0);
  }
  await overview.close();
}

async function main() {
  await start();
  const exe = process.env.PW_CHROMIUM_EXE; // set when the installed Chromium build differs from the one Playwright expects
  const browser = await chromium.launch({ ...(exe ? { executablePath: exe } : {}), args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
  try {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 1100 } });
    await checkModeSwitch(ctx);
    if (localDemo || process.argv.includes("--mode-switch-only")) return;
    const page = await ctx.newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    for (const s of scenarios) { try { await run(page, s); } catch (e) { check(`${s.name}: ran`, false, (e as Error).message.split("\n")[0]); } }
    await page.close();
    // The battery what-if is one POST on submit. Background refreshes every 30 seconds must be GET only and never re-send the inputs.
    const page2 = await ctx.newPage();
    await page2.clock.install();
    const calls: { method: string; url: string }[] = [];
    page2.on("request", (r) => { if (/\/api\/v1\/energy(\?|$)/.test(r.url())) calls.push({ method: r.method(), url: r.url() }); });
    await page2.goto(`${BASE}/energy?demo=1`, { waitUntil: "domcontentloaded" });
    await page2.getByLabel("Capacity (kWh)").waitFor({ timeout: 90_000 });
    await page2.getByLabel("Capacity (kWh)").fill("6");
    await page2.getByLabel(/Installed cost/).fill("3500");
    const posted = page2.waitForResponse((r) => r.request().method() === "POST" && /\/api\/v1\/energy/.test(r.url()), { timeout: 60_000 });
    await page2.getByRole("button", { name: "Work it out" }).click();
    check("what-if POST succeeds", (await posted).status() === 200);
    const calculation = page2.getByTestId("scenario-at");
    await calculation.waitFor({ timeout: 60_000 });
    const calculatedAt = await calculation.innerText();
    const before = calls.filter((c) => c.method === "GET").length;
    await page2.clock.fastForward(95_000); // three 30 second refreshes
    await page2.waitForTimeout(3000);
    const posts = calls.filter((c) => c.method === "POST").length, gets = calls.filter((c) => c.method === "GET").length;
    check("exactly one POST after the calculation and 95 seconds of refreshes", posts === 1, `${posts} POST`);
    check("the background refreshes ran and were all GET", gets > before, `${before} GET before, ${gets} after`);
    check("no query string carries battery inputs", calls.every((c) => !/battery/i.test(c.url)));
    check("the what-if result stays on screen across refreshes", await calculation.isVisible() && await calculation.innerText() === calculatedAt);
    await page2.close();
    // Stale what-if answers must never show. POSTs are delayed on purpose so responses arrive late or out of order.
    const submitOn = async (pg: Page, kwh: string, cost = "") => {
      await pg.getByLabel("Capacity (kWh)").fill(kwh);
      await pg.getByLabel(/Installed cost/).fill(cost);
      await pg.getByRole("button", { name: "Work it out" }).click();
    };
    const open = async (delayFor: (kwh: number) => number, hits: { kwh: number; done: boolean }[]) => {
      const pg = await ctx.newPage();
      await pg.route(/\/api\/v1\/energy/, async (route) => {
        const req = route.request();
        if (req.method() !== "POST") return route.continue();
        const kwh = (req.postDataJSON() as { batteryKwh: number }).batteryKwh;
        const hit = { kwh, done: false };
        hits.push(hit);
        await new Promise((r) => setTimeout(r, delayFor(kwh)));
        await route.continue();
        hit.done = true;
      });
      await pg.goto(`${BASE}/energy?demo=1`, { waitUntil: "domcontentloaded" });
      await pg.getByLabel("Capacity (kWh)").waitFor({ timeout: 90_000 });
      return pg;
    };
    const settle = async (hits: { done: boolean }[]) => { for (let i = 0; i < 40 && !(hits.length > 0 && hits.every((h) => h.done)); i++) await new Promise((r) => setTimeout(r, 500)); await new Promise((r) => setTimeout(r, 1500)); };
    const text = (pg: Page) => pg.evaluate(() => document.body.textContent ?? "");
    {
      const hits: { kwh: number; done: boolean }[] = [];
      const pg = await open(() => 5000, hits);
      await submitOn(pg, "6", "3000");
      await pg.getByRole("button", { name: "Back to real data" }).click(); // leave Demo while the answer is still on its way
      await pg.locator("text=Not configured").first().waitFor({ timeout: 60_000 });
      await settle(hits);
      check("a late Demo what-if answer does not appear in Actual", hits.length === 1 && hits[0]!.done && (await pg.locator('[data-testid=scenario-at]').count()) === 0 && !/Battery: 6 kWh/.test(await text(pg)));
      await pg.close();
    }
    {
      const hits: { kwh: number; done: boolean }[] = [];
      const pg = await open((k) => (k === 4 ? 6000 : 0), hits);
      await submitOn(pg, "4", "2000"); // slow
      await submitOn(pg, "9", "2000"); // fast, and later
      await settle(hits);
      const t = await text(pg);
      check("with answers in reverse order only the latest submission shows", hits.length === 2 && /Battery: 9 kWh/.test(t) && !/Battery: 4 kWh/.test(t));
      check("the retained result says when it was calculated", await pg.locator('[data-testid=scenario-at]').isVisible());
      await pg.close();
    }
    {
      const hits: { kwh: number; done: boolean }[] = [];
      const pg = await open(() => 5000, hits);
      await submitOn(pg, "7", "2500");
      await submitOn(pg, "", ""); // clear while the request is pending
      await settle(hits);
      check("clearing while a request is pending leaves nothing shown", hits.length === 1 && (await pg.locator('[data-testid=scenario-at]').count()) === 0 && !/Battery: 7 kWh/.test(await text(pg)));
      await pg.close();
    }
    check("no uncaught page errors", errors.length === 0, errors.slice(0, 2).join(" | "));
  } finally {
    await browser.close();
  }
}

main().catch((e) => { check("acceptance run", false, (e as Error).message); }).finally(() => {
  vite?.kill();
  const failed = results.filter((r) => !r.ok);
  writeFileSync(join(outDir, "browser-acceptance.json"), JSON.stringify({ passed: results.length - failed.length, failed: failed.length, results }, null, 2));
  console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
  setTimeout(() => { try { rmSync(dataDir, { recursive: true, force: true }); } catch { /* ignore */ } process.exit(failed.length ? 1 : 0); }, 1500);
});
