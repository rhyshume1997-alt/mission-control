// Interface audit capture: signs in to the LOCAL test server, then visits every page at three widths,
// records overflow, small touch targets and placeholder words, and saves viewport screenshots.
// Usage: node capture.mjs <playwright-module-path> <outDir> <label> [dataMode=demo|actual] [routes,comma]
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const [, , pwPath, outDir, label, dataMode = "demo", only] = process.argv;
const { chromium } = await import(pathToFileURL(pwPath).href);
const BASE = process.env.MC_AUDIT_BASE ?? "http://127.0.0.1:5312";
const DATA = process.env.MC_AUDIT_DATA ?? "./mcdata";
const THEME = process.env.MC_AUDIT_THEME ?? "light";
const password = readFileSync(join(DATA, "operator-pass.txt"), "utf8").trim();
const routes = only ? only.split(",") : ["/", "/projects", "/missions", "/executions", "/artefacts", "/agents", "/approvals", "/office", "/memory", "/connections", "/activity", "/notifications", "/assistant", "/businesses", "/automations", "/ai", "/systems", "/devices", "/network", "/storage", "/settings", "/integrations", "/tablet", "/lab", "/docs", "/onboarding", "/commissioning", "/kiosk", "/security"];
const viewports = [
  { name: "tablet", width: 768, height: 1024, isMobile: true, hasTouch: true, deviceScaleFactor: 1 },
  { name: "phone", width: 375, height: 812, isMobile: true, hasTouch: true, deviceScaleFactor: 1 },
  { name: "desktop", width: 1280, height: 800, isMobile: false, hasTouch: false, deviceScaleFactor: 1 },
];
mkdirSync(outDir, { recursive: true });

const probe = () => {
  const vw = document.documentElement.clientWidth;
  const res = { coarse: matchMedia("(pointer: coarse)").matches, scroll: document.documentElement.scrollWidth, vw, overflow: [], small: [], words: [] };
  const clipsX = (el) => { for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) { const s = getComputedStyle(p); if (/(auto|scroll|hidden|clip)/.test(s.overflowX)) return true; } return false; };
  for (const el of document.querySelectorAll("main *, header *, nav *, aside *")) {
    const b = el.getBoundingClientRect();
    if (!b.width || !b.height) continue;
    const s = getComputedStyle(el);
    if (s.visibility === "hidden" || el.closest(".sr-only")) continue;
    if (b.right > vw + 1 && !clipsX(el)) res.overflow.push(`${el.tagName.toLowerCase()} r=${Math.round(b.right)} "${(el.textContent || "").trim().slice(0, 40)}"`);
  }
  for (const el of document.querySelectorAll("a[href], button, [role=button], [role=switch], [role=tab], input, select, textarea, summary")) {
    const b = el.getBoundingClientRect();
    if (!b.width || !b.height || el.closest(".sr-only") || el.closest("[aria-hidden=true]")) continue;
    if (getComputedStyle(el).visibility === "hidden") continue;
    if (el.tagName === "A" && getComputedStyle(el).display === "inline" && el.closest("p, li, span")) continue; // links inside running text are exempt (WCAG 2.5.8 inline exception)
    let h = b.height, w = b.width;
    const lab = el.closest("label");
    if (lab && el.tagName === "INPUT" && /checkbox|radio/.test(el.type)) { const lb = lab.getBoundingClientRect(); h = lb.height; w = lb.width; }
    if (el.getAttribute("role") === "switch") { const before = getComputedStyle(el, "::before"); if (before.content !== "none" && before.position === "absolute") { h -= 2 * (parseFloat(before.top) || 0); w -= 2 * (parseFloat(before.left) || 0); } }
    if (h < 44 || w < 44) {
      const name = (el.getAttribute("aria-label") || el.textContent || el.getAttribute("placeholder") || el.getAttribute("name") || el.tagName).trim().replace(/\s+/g, " ").slice(0, 32);
      res.small.push(`${Math.round(w)}x${Math.round(h)} ${el.tagName.toLowerCase()} "${name}"`);
    }
  }
  const text = document.body.innerText.toLowerCase();
  for (const word of ["coming soon", "placeholder", "lorem", "todo", "tbd", "not yet built", "not implemented", "under construction", "stub", "dummy"]) {
    let i = text.indexOf(word);
    if (i >= 0) res.words.push(`${word}: "${document.body.innerText.slice(Math.max(0, i - 60), i + 60).replace(/\s+/g, " ")}"`);
  }
  const uniq = (a) => { const m = new Map(); for (const x of a) m.set(x, (m.get(x) || 0) + 1); return [...m].map(([k, v]) => (v > 1 ? `${k} x${v}` : k)); };
  res.smallCount = res.small.length;
  res.small = uniq(res.small);
  res.overflow = uniq(res.overflow).slice(0, 30);
  return res;
};

const browser = await chromium.launch({ executablePath: process.env.MC_AUDIT_CHROMIUM });
const report = {};
for (const vp of viewports) {
  const context = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, isMobile: vp.isMobile, hasTouch: vp.hasTouch, deviceScaleFactor: vp.deviceScaleFactor });
  await context.addInitScript(([mode, theme]) => {
    try {
      const raw = localStorage.getItem("mc-prefs");
      const j = raw ? JSON.parse(raw) : { state: {}, version: 3 };
      j.state = { ...(j.state || {}), theme: theme, dataMode: mode };
      localStorage.setItem("mc-prefs", JSON.stringify(j));
    } catch {}
  }, [dataMode, THEME]);
  const page = await context.newPage();
  await page.goto(`${BASE}/settings`, { waitUntil: "networkidle" });
  const status = await page.evaluate(async ([email, pw]) => (await fetch("/api/v1/auth/login", { method: "POST", headers: { "content-type": "application/json", "x-mc-request": "1" }, body: JSON.stringify({ email, password: pw }), credentials: "same-origin" })).status, ["audit@localhost.test", password]);
  if (status !== 200) console.error(`login ${status}`);
  if (vp.name === "tablet") await page.evaluate(async () => {
    const m = await (await fetch("/api/v1/platform/modules", { credentials: "same-origin" })).json();
    for (const mod of m.modules ?? []) if (!mod.canRead && mod.availability !== "unsupported") await fetch(`/api/v1/platform/modules/${mod.id}`, { method: "PUT", headers: { "content-type": "application/json", "x-mc-request": "1" }, credentials: "same-origin", body: JSON.stringify({ enabled: true, viewerRead: false }) });
  });
  await page.goto(`${BASE}/settings`, { waitUntil: "networkidle" });
  await page.waitForTimeout(1500);
  if ((await page.evaluate(() => document.documentElement.dataset.theme)) !== THEME) {
    await page.locator('header button[aria-label^="Use the"]').click();
    await page.waitForTimeout(2500);
  }
  console.error(`${vp.name} theme ${await page.evaluate(() => document.documentElement.dataset.theme)}`);
  for (const r of routes) {
    await page.goto(`${BASE}${r}`, { waitUntil: "networkidle" }).catch(() => {});
    await page.waitForTimeout(r === "/office" || r === "/lab" ? 2500 : 1200);
    const res = await page.evaluate(probe);
    report[`${vp.name} ${r}`] = res;
    const slug = r === "/" ? "home" : r.slice(1).replace(/\//g, "-");
    await page.screenshot({ path: join(outDir, `${label}-${vp.name}-${slug}.png`) });
  }
  await context.close();
}
await browser.close();
writeFileSync(join(outDir, `${label}-report.json`), JSON.stringify(report, null, 1));
for (const [k, v] of Object.entries(report)) console.log(`${k.padEnd(24)} scroll ${v.scroll}/${v.vw} overflow ${v.overflow.length} small ${v.smallCount}${v.words.length ? " WORDS " + v.words.join(" | ") : ""}`);
