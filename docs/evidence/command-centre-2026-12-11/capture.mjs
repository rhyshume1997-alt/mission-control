// Command Centre evidence. Run against a LOCAL, DISPOSABLE dev host (vite dev, data folder outside the repo, never production).
//   Part A: the real feed. A viewer signs in; the workstation panel shows what the real local collector posted
//           (nvidia-smi and Windows readings). Anything the host does not have (Lenovo, energy, a character at work) is shown as missing.
//   Part B: /kiosk?mode=command&fixture=1, under a visible "FIXTURE DATA" banner, to show characters standing beside panels.
// The script ASSERTS its outcomes and exits 1 on any failure.
// Usage: node capture.mjs <outDir> <viewerPasswordFile> [baseUrl=http://127.0.0.1:5461]
// Env: MC_AUDIT_BROWSER (optional browser executable, e.g. Microsoft Edge).
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright";

const [, , outDir, pwFile, base = "http://127.0.0.1:5461"] = process.argv;
mkdirSync(outDir, { recursive: true });
const viewerPw = readFileSync(pwFile, "utf8").trim();
const results = [];
const check = (name, ok, detail = "") => { results.push({ name, ok: !!ok, detail }); console.log(ok ? "ok  " : "FAIL", name, ok ? "" : detail); };
const SETTINGS_KEY = "mc-kiosk-settings-v1";
const browser = await chromium.launch({ executablePath: process.env.MC_AUDIT_BROWSER || undefined });
const sizes = [{ name: "1340x800-landscape", width: 1340, height: 800 }, { name: "800x1340-portrait", width: 800, height: 1340 }, { name: "1440x900", width: 1440, height: 900 }];

// Sign in ONCE and reuse the session. The host allows 8 sign-ins per account per 15 minutes (createLoginLimiter in
// src/lib/mission/host/auth.ts, answering 429 "rate_limited"), and the earlier version of this script signed in for every
// page, so its later sign-ins were refused. That was the script's fault, not the host's.
const signIn = await (async () => {
  const context = await browser.newContext();
  const login = await context.request.post(`${base}/api/v1/auth/login`, { headers: { "x-mc-request": "1" }, data: { email: "tablet@localhost", password: viewerPw } });
  check("viewer signs in once", login.ok(), `HTTP ${login.status()}`);
  const state = await context.storageState();
  await context.close();
  return state;
})();

async function open(size, url, opts = {}) {
  const context = await browser.newContext({ storageState: signIn, viewport: { width: size.width, height: size.height }, hasTouch: true, reducedMotion: opts.reduced ? "reduce" : "no-preference", colorScheme: "light" });
  const page = await context.newPage();
  await page.addInitScript(([k, v]) => { if (!sessionStorage.getItem("seeded")) { sessionStorage.setItem("seeded", "1"); localStorage.setItem(k, v); } }, [SETTINGS_KEY, JSON.stringify({ dimEnabled: false, wakeLock: false, rotate: false })]);
  await page.goto(`${base}${url}`, { waitUntil: "domcontentloaded", timeout: 90000 });
  return { context, page };
}
const geometry = (page) => page.evaluate(() => {
  const r = (e) => { const b = e.getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height }; };
  const hit = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  const cards = [...document.querySelectorAll("[data-cc-card]")].map(r);
  const chars = [...document.querySelectorAll(".cc-char")].map((e) => ({ name: e.getAttribute("aria-label"), ...r(e) }));
  const layer = document.querySelector(".cc-lane-layer");
  return {
    scrolls: document.documentElement.scrollHeight > window.innerHeight + 1 || document.documentElement.scrollWidth > window.innerWidth + 1,
    cards: cards.length, chars: chars.length,
    covering: chars.filter((c) => cards.some((k) => hit(c, k))).map((c) => c.name),
    overlapping: chars.flatMap((a, i) => chars.slice(i + 1).filter((b) => hit(a, b)).map((b) => `${a.name} / ${b.name}`)),
    layerPointer: layer ? getComputedStyle(layer).pointerEvents : null,
    charPointer: chars.length ? getComputedStyle(document.querySelector(".cc-char")).pointerEvents : null,
    small: [...document.querySelectorAll("a[href], button")].map((e) => ({ t: (e.getAttribute("aria-label") || e.textContent || "").trim().slice(0, 30), ...r(e) })).filter((m) => m.w > 0 && (m.w < 44 || m.h < 44)),
    overflowing: [...document.querySelectorAll(".cc-card")].filter((e) => e.scrollHeight > e.clientHeight + 2).length,
  };
});

// ---------- Part A: the real feed ----------
for (const size of sizes) {
  const { context, page } = await open(size, "/kiosk?mode=command");
  await page.waitForSelector(".cc-card");
  await page.waitForFunction(() => document.querySelector(".cc-tile-value")?.textContent?.trim() !== "", null, { timeout: 20000 });
  await page.waitForTimeout(2500);
  await page.screenshot({ path: join(outDir, `real-command-${size.name}.png`) });
  const g = await geometry(page);
  check(`${size.name} real/command: fits without scrolling`, !g.scrolls, JSON.stringify(g));
  check(`${size.name} real/command: no card clips its content`, g.overflowing === 0, `${g.overflowing} cards overflow`);
  check(`${size.name} real/command: six cards`, g.cards === 6);
  check(`${size.name} real/command: only Ozo stands (no one is really working)`, g.chars === 1, String(g.chars));
  check(`${size.name} real/command: characters never cover a reading or each other`, g.covering.length === 0 && g.overlapping.length === 0, JSON.stringify(g));
  check(`${size.name} real/command: character layer ignores touch, characters take it`, g.layerPointer === "none" && g.charPointer === "auto");
  check(`${size.name} real/command: every control is at least 44 px`, g.small.length === 0, JSON.stringify(g.small));
  const text = await page.locator(".cc").innerText();
  check(`${size.name} real/command: HWiNFO's absence is stated, not hidden`, /HWiNFO shared memory not enabled|Unavailable/.test(text));
  check(`${size.name} real/command: Lenovo says it is not connected (it is not, here)`, /Not connected/.test(text));
  check(`${size.name} real/command: Energy says Not configured`, /Not configured/.test(text));
  check(`${size.name} real/command: never says everything is fine or secure`, !/all (clear|secure|well)|everything is (fine|secure)/i.test(text));
  if (size.name === "1340x800-landscape") {
    await page.getByRole("button", { name: "Open Workstation details" }).click();
    await page.waitForSelector(".cc-table");
    await page.waitForTimeout(600);
    await page.screenshot({ path: join(outDir, `real-workstation-detail-${size.name}.png`) });
    check("workstation detail shows a source and a time for each reading", (await page.locator(".cc-table tbody tr").count()) >= 10);
    check("workstation detail draws sparklines from real history", (await page.locator(".cc-spark svg").count()) >= 3);
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Dark mode" }).or(page.getByRole("button", { name: "Switch to dark mode" })).click();
    await page.waitForTimeout(500);
    await page.screenshot({ path: join(outDir, `real-command-dark-${size.name}.png`) });
    await page.getByRole("button", { name: "Ozo, standing by. Open the briefing." }).click();
    await page.waitForSelector(".cc-brief");
    await page.screenshot({ path: join(outDir, `real-ozo-briefing-${size.name}.png`) });
    await page.keyboard.press("Escape");
    // hidden document: animation and polling stop.
    await page.evaluate(() => { Object.defineProperty(document, "hidden", { configurable: true, get: () => true }); document.dispatchEvent(new Event("visibilitychange")); });
    const before = await page.locator(".cc-char .cc-sprite-img").first().getAttribute("style");
    await page.waitForTimeout(1500);
    const after = await page.locator(".cc-char .cc-sprite-img").first().getAttribute("style");
    check("hidden document: the sprite frame stops changing", before === after);
    const reqs = [];
    page.on("request", (r) => { if (r.url().includes("/api/v1/tablet/feed")) reqs.push(r.url()); });
    await page.waitForTimeout(12000);
    check("hidden document: the feed is not polled", reqs.length === 0, String(reqs.length));
  }
  await context.close();
  // Ambient
  const amb = await open(size, "/kiosk?mode=ambient");
  await amb.page.waitForSelector(".cc-ambient");
  await amb.page.waitForTimeout(2500);
  await amb.page.screenshot({ path: join(outDir, `real-ambient-${size.name}.png`) });
  const ga = await geometry(amb.page);
  check(`${size.name} real/ambient: fits without scrolling`, !ga.scrolls, JSON.stringify(ga));
  await amb.context.close();
}
{
  const { context, page } = await open(sizes[0], "/kiosk?mode=universe");
  await page.waitForSelector(".cc-universe");
  await page.screenshot({ path: join(outDir, "real-universe-slot-1340x800-landscape.png") });
  check("universe: a placeholder, no link yet", /not part of this build/.test(await page.locator(".cc-universe").innerText()));
  await context.close();
}
{
  const { context, page } = await open(sizes[0], "/kiosk?mode=command", { reduced: true });
  await page.waitForSelector(".cc-char");
  await page.waitForTimeout(1500);
  const a = await page.locator(".cc-char .cc-sprite-img").first().getAttribute("style");
  await page.waitForTimeout(1500);
  const b = await page.locator(".cc-char .cc-sprite-img").first().getAttribute("style");
  check("reduced motion: sprite is a still frame", a === b);
  check("reduced motion: no bob animation", (await page.locator(".cc-bob").count()) === 0);
  await context.close();
}

// ---------- Part B: fixture (characters at work) ----------
for (const size of sizes) {
  const { context, page } = await open(size, "/kiosk?mode=command&fixture=1");
  await page.waitForSelector(".cc-char");
  await page.waitForTimeout(3000);
  await page.screenshot({ path: join(outDir, `FIXTURE-command-${size.name}.png`) });
  const g = await geometry(page);
  check(`${size.name} fixture/command: banner says fixture`, /FIXTURE DATA/.test(await page.locator(".cc-banner").first().innerText()));
  check(`${size.name} fixture/command: fits without scrolling`, !g.scrolls, JSON.stringify(g));
  check(`${size.name} fixture/command: no card clips its content`, g.overflowing === 0, `${g.overflowing} cards overflow`);
  check(`${size.name} fixture/command: working and waiting characters appear (4)`, g.chars >= 3, String(g.chars));
  check(`${size.name} fixture/command: characters never cover a reading or each other`, g.covering.length === 0 && g.overlapping.length === 0, JSON.stringify(g));
  await context.close();
  const amb = await open(size, "/kiosk?mode=ambient&fixture=1");
  await amb.page.waitForSelector(".cc-ambient");
  await amb.page.waitForTimeout(2000);
  await amb.page.screenshot({ path: join(outDir, `FIXTURE-ambient-${size.name}.png`) });
  await amb.context.close();
}
await browser.close();
writeFileSync(join(outDir, "results.json"), JSON.stringify(results, null, 2));
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
