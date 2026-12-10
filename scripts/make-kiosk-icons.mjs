// Renders the kiosk app icons from existing art (the Ozo portrait in public/characters) on the sage and cream palette.
// Usage: node scripts/make-kiosk-icons.mjs   (needs Playwright and a Chromium; set MC_AUDIT_BROWSER to use an installed one)
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright";

const out = "public/kiosk-icons";
mkdirSync(out, { recursive: true });
const art = `data:image/png;base64,${readFileSync("public/characters/v0.1/characters/ozo.png").toString("base64")}`;
const html = (size, scale, rounded) => `<html><body style="margin:0;width:${size}px;height:${size}px;background:#f5f1e8;display:grid;place-items:center;overflow:hidden">
<div style="width:${size}px;height:${size}px;background:#a8b5a2;${rounded ? `border-radius:${size * 0.22}px;` : ""}display:grid;place-items:center">
<img src="${art}" style="width:${size * scale}px;height:${size * scale}px;object-fit:contain"></div></body></html>`;
const browser = await chromium.launch({ executablePath: process.env.MC_AUDIT_BROWSER || undefined });
for (const [name, size, scale, rounded] of [["icon-192.png", 192, 0.82, true], ["icon-512.png", 512, 0.82, true], ["icon-512-maskable.png", 512, 0.6, false]]) {
  const page = await browser.newPage({ viewport: { width: size, height: size } });
  await page.setContent(html(size, scale, rounded));
  await page.waitForTimeout(200);
  await page.screenshot({ path: join(out, name), omitBackground: false });
  await page.close();
}
await browser.close();
console.log("icons written to", out);
