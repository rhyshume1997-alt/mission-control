// FIXTURE DATA, NOT LIVE: loads /kiosk?fixture=1 from a LOCAL development server (vite dev). The fixture is a
// hand-written office snapshot, shown under a visible "FIXTURE DATA" banner. Nothing here is the real site.
// Usage: node capture.mjs <outDir> [baseUrl=http://127.0.0.1:5391]
// Env: MC_AUDIT_BROWSER (optional Chromium executable); otherwise Playwright's own is used.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright";

const [, , outDir, base = "http://127.0.0.1:5391"] = process.argv;
mkdirSync(outDir, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.MC_AUDIT_BROWSER || undefined });
const sizes = [{ name: "landscape-1280x800", width: 1280, height: 800 }, { name: "portrait-800x1280", width: 800, height: 1280 }];
const report = [];
for (const size of sizes) {
  const context = await browser.newContext({ viewport: { width: size.width, height: size.height }, hasTouch: true, isMobile: false });
  const page = await context.newPage();
  // Ten panels' worth of rotation would make screenshots unpredictable: pin settings (this device's localStorage only).
  await page.addInitScript(() => { if (!sessionStorage.getItem("seeded")) { sessionStorage.setItem("seeded", "1"); localStorage.setItem("mc-kiosk-settings-v1", JSON.stringify({ rotate: false, dimEnabled: false, wakeLock: false })); } });
  await page.goto(`${base}/kiosk?fixture=1`, { waitUntil: "networkidle" });
  await page.waitForSelector("[data-testid=kiosk-connection]");
  await page.waitForTimeout(1500);
  for (const panel of ["Office", "Monitoring", "Services"]) {
    await page.getByRole("tab", { name: panel }).click();
    await page.waitForTimeout(800);
    await page.screenshot({ path: join(outDir, `kiosk-${size.name}-${panel.toLowerCase()}.png`) });
  }
  const overflow = await page.evaluate(() => ({ scrollW: document.documentElement.scrollWidth, vw: document.documentElement.clientWidth, scrollH: document.documentElement.scrollHeight, vh: document.documentElement.clientHeight }));
  const small = await page.evaluate(() => [...document.querySelectorAll("a[href], button, [role=tab], input")].filter((e) => { const b = e.getBoundingClientRect(); return b.width && b.height && (b.height < 44 || b.width < 44) && !e.closest(".office-room"); }).map((e) => `${Math.round(e.getBoundingClientRect().width)}x${Math.round(e.getBoundingClientRect().height)} ${(e.textContent || e.getAttribute("aria-label") || "").trim().slice(0, 30)}`));
  // Night dimming: dim all day, then check the overlay and touch-to-wake.
  await page.evaluate(() => localStorage.setItem("mc-kiosk-settings-v1", JSON.stringify({ rotate: false, dimEnabled: true, dimStart: "00:00", dimEnd: "23:59", wakeLock: false })));
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForSelector(".kiosk-night");
  await page.screenshot({ path: join(outDir, `kiosk-${size.name}-night-dimmed.png`) });
  await page.locator(".kiosk-night").click();
  const wokeGone = await page.locator(".kiosk-night").count() === 0;
  report.push({ size: size.name, ...overflow, smallControls: small, nightOverlayRemovedAfterTouch: wokeGone });
  await context.close();
}
// Reconnection: block the API in a fresh page without the fixture and watch the banner count down.
const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, hasTouch: true });
const page = await context.newPage();
await page.route("**/api/v1/office/state", (route) => route.abort());
await page.addInitScript(() => { if (!sessionStorage.getItem("seeded")) { sessionStorage.setItem("seeded", "1"); localStorage.setItem("mc-kiosk-settings-v1", JSON.stringify({ rotate: false, dimEnabled: false, wakeLock: false })); } });
await page.goto(`${base}/kiosk`, { waitUntil: "domcontentloaded" });
await page.waitForSelector("[data-testid=kiosk-banner]");
await page.waitForTimeout(3500);
report.push({ reconnectBanner: (await page.getByTestId("kiosk-banner").innerText()), connection: await page.getByTestId("kiosk-connection").innerText() });
await page.screenshot({ path: join(outDir, "kiosk-landscape-1280x800-reconnecting-NO-FIXTURE.png") });
await context.close();
await browser.close();
console.log(JSON.stringify(report, null, 2));
