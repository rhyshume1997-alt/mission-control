// Checks the installable app against a PRODUCTION build served locally (vite preview). No fixture. Asserts and exits 1 on failure.
// Usage: node pwa-check.mjs <outDir> [baseUrl=http://127.0.0.1:8081]
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright";
const [, , outDir, base = "http://127.0.0.1:8081"] = process.argv;
mkdirSync(outDir, { recursive: true });
const results = [];
const check = (name, ok, detail = "") => { results.push({ name, ok: !!ok, detail }); if (!ok) console.error("FAIL:", name, detail); };
const browser = await chromium.launch({ executablePath: process.env.MC_AUDIT_BROWSER || undefined });
const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, hasTouch: true });
const page = await context.newPage();
await page.route("**/api/v1/office/state", (route) => route.fulfill({ status: 401, body: "{}" })); // a signed-out tablet
await page.goto(`${base}/kiosk`, { waitUntil: "networkidle" });
const manifestHref = await page.evaluate(() => document.querySelector("link[rel=manifest]")?.getAttribute("href"));
check("the page points at the kiosk manifest", manifestHref === "/kiosk.webmanifest", String(manifestHref));
const manifest = await (await page.request.get(`${base}/kiosk.webmanifest`)).json();
check("manifest: start_url /kiosk, fullscreen, sage and cream, three icons", manifest.start_url === "/kiosk" && manifest.display === "fullscreen" && manifest.theme_color === "#a8b5a2" && manifest.background_color === "#f5f1e8" && manifest.icons.length === 3, JSON.stringify(manifest).slice(0, 200));
for (const icon of manifest.icons) {
  const r = await page.request.get(`${base}${icon.src}`);
  check(`icon ${icon.src} is served as a PNG`, r.ok() && (r.headers()["content-type"] ?? "").includes("image/png"), `${r.status()} ${r.headers()["content-type"]}`);
}
await page.waitForFunction(() => navigator.serviceWorker?.controller || navigator.serviceWorker?.getRegistration("/kiosk").then((r) => !!r?.active), null, { timeout: 15000 }).catch(() => {});
const reg = await page.evaluate(async () => { const r = await navigator.serviceWorker.getRegistration("/kiosk"); return r ? { scope: r.scope, active: !!r.active } : null; });
check("the service worker is registered with scope /kiosk and active", reg && reg.active && reg.scope.endsWith("/kiosk"), JSON.stringify(reg));
const caches = await page.evaluate(async () => Object.fromEntries(await Promise.all((await globalThis.caches.keys()).map(async (k) => [k, (await (await globalThis.caches.open(k)).keys()).map((r) => new URL(r.url).pathname)]))));
check("the shell cache holds only the offline page", Object.entries(caches).filter(([k]) => k.startsWith("mc-kiosk-shell-")).every(([, v]) => v.length === 1 && v[0] === "/kiosk-offline.html"), JSON.stringify(caches));
check("nothing under /api/ or any page is cached", Object.values(caches).flat().every((p) => !p.startsWith("/api/") && p !== "/kiosk" && p !== "/"), JSON.stringify(caches));
await page.reload({ waitUntil: "networkidle" });
check("a 401 from the API shows 'Signed out' and the page is still the live page, not an offline copy", /Signed out/.test(await page.getByTestId("kiosk-connection").innerText()));
await context.setOffline(true);
await page.goto(`${base}/kiosk`, { waitUntil: "domcontentloaded" }).catch(() => {});
await page.waitForTimeout(800);
const offlineText = await page.locator("body").innerText();
check("with the network off, the installed app shows the calm offline page", /Mission Control is not reachable/.test(offlineText), offlineText.slice(0, 120));
await page.screenshot({ path: join(outDir, "kiosk-pwa-offline-page.png") });
await context.close();
await browser.close();
console.log(JSON.stringify({ passed: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok) }, null, 2));
process.exit(results.some((r) => !r.ok) ? 1 : 0);
