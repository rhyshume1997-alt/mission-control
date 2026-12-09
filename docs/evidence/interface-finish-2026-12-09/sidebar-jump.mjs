// Records every width the sidebar paints at on a fresh load, and the layout-shift total, on the LOCAL test server.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
const [, , pwPath] = process.argv;
const { chromium } = await import(pathToFileURL(pwPath).href);
const BASE = process.env.MC_AUDIT_BASE ?? "http://127.0.0.1:5312";
const password = readFileSync(process.env.MC_AUDIT_PASSWORD_FILE ?? "./mcdata/operator-pass.txt", "utf8").trim();
const browser = await chromium.launch({ executablePath: process.env.MC_AUDIT_CHROMIUM });
const cases = [
  { name: "tablet portrait, touch, no stored choice", vp: { width: 768, height: 1024 }, touch: true, stored: null },
  { name: "tablet, touch, stored wide", vp: { width: 768, height: 1024 }, touch: true, stored: "0" },
  { name: "desktop 1280, mouse, no stored choice", vp: { width: 1280, height: 800 }, touch: false, stored: null },
  { name: "desktop 900, mouse, stored narrow", vp: { width: 900, height: 800 }, touch: false, stored: "1" },
  { name: "tablet, touch, storage blocked", vp: { width: 768, height: 1024 }, touch: true, stored: "BLOCK" },
  { name: "tablet, touch, junk stored value", vp: { width: 768, height: 1024 }, touch: true, stored: "yes" },
];
let cookies = null;
for (const c of cases) {
  const context = await browser.newContext({ viewport: c.vp, isMobile: c.touch, hasTouch: c.touch });
  if (cookies) await context.addCookies(cookies);
  const page = await context.newPage();
  if (!cookies) {
    await page.goto(`${BASE}/settings`, { waitUntil: "networkidle" });
    const s = await page.evaluate(async (pw) => (await fetch("/api/v1/auth/login", { method: "POST", headers: { "content-type": "application/json", "x-mc-request": "1" }, body: JSON.stringify({ email: "audit@localhost.test", password: pw }), credentials: "same-origin" })).status, password);
    if (s !== 200) throw new Error(`login ${s}`);
    cookies = await context.cookies();
  }
  await context.addInitScript((stored) => {
    if (stored === "BLOCK") { Storage.prototype.getItem = () => { throw new Error("blocked"); }; }
    else if (sessionStorage.getItem("seeded") !== "1") {
      sessionStorage.setItem("seeded", "1");
      if (stored === null) localStorage.removeItem("mc-sidebar-collapsed"); else localStorage.setItem("mc-sidebar-collapsed", stored);
    }
    window.__widths = []; window.__cls = 0;
    new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__cls += e.value; }).observe({ type: "layout-shift", buffered: true });
    const t0 = performance.now();
    const tick = () => {
      const a = document.querySelector('aside[aria-label="Main navigation"]');
      if (a) { const w = Math.round(a.getBoundingClientRect().width); const last = window.__widths.at(-1); if (!last || last.w !== w) window.__widths.push({ w, at: Math.round(performance.now() - t0) }); }
      if (performance.now() - t0 < 4000) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, c.stored);
  await page.goto(`${BASE}/office`, { waitUntil: "networkidle" });
  await page.waitForTimeout(4200);
  const r = await page.evaluate(() => ({ widths: window.__widths, cls: Math.round(window.__cls * 1000) / 1000, html: document.documentElement.dataset.sidebar }));
  console.log(`${c.name}: widths ${r.widths.map((x) => `${x.w}px@${x.at}ms`).join(" -> ")} | boot ${r.html} | CLS ${r.cls}`);
  await context.close();
}
await browser.close();
