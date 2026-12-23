// Browser acceptance for the Glance tablet screen. Start the dev server with MC_PREVIEW_SESSION=1, then
//   node scripts/glance-screens.mjs http://127.0.0.1:5631 <screenshot dir>
// Checks each size fits with nothing cut off, that renewals can be added, kept and removed, and that electricity appears.
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
const [base = "http://127.0.0.1:5631", dir = "glance"] = process.argv.slice(2);
fs.mkdirSync(dir, { recursive: true });
const b = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_EXE, channel: process.env.PW_CHANNEL });
const day = (n) => { const d = new Date(Date.now() + n * 86_400_000); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const seed = [["Car insurance", 12, "yearly"], ["Broadband contract", 41, "none"], ["Gym", 3, "monthly"], ["Domain name", 90, "yearly"]].map(([name, n, repeat], i) => ({ id: `s${i}`, name, date: day(n), repeat }));
const problems = [];
async function run([name, width, height, how]) {
  const c = await b.newContext({ viewport: { width, height }, hasTouch: true, locale: "en-GB" });
  const p = await c.newPage();
  const bad = (m) => problems.push(`${name}: ${m}`);
  p.on("pageerror", (e) => bad(e.message));
  if (how !== "empty") await p.addInitScript((s) => { if (!localStorage.getItem("mc-glance-renewals-v1")) localStorage.setItem("mc-glance-renewals-v1", s); }, JSON.stringify(seed));
  await p.goto(`${base}/kiosk?mode=glance${how === "electric" || how === "empty" ? "" : "&fixture=1"}`);
  if (how === "electric") {
    // The dev fixture has no electricity, so serve it with made-up readings through the real feed route.
    const feed = await p.evaluate(async () => (await import("/src/components/mission/command/command-fixture.ts")).commandFixture());
    const sensor = (id, value) => ({ id, label: id, value, unit: null, ok: true, updatedAt: Date.now(), liveAt: Date.now(), reasonCode: null, reason: null });
    feed.energy = { ...feed.energy, state: "connected", configured: true, current: true, reason: "Connected.", readings: [sensor("usage-power", 1240), sensor("usage-energy", 8.42)], estimateTodayPence: 231 };
    await p.route("**/api/v1/tablet/feed", (r) => r.fulfill({ json: feed }));
    await p.reload();
    await p.getByText("Right now. Today: about £2.31, 8.4 kWh").waitFor({ timeout: 20000 });
  }
  await p.locator('[data-glance="ais"]').waitFor({ timeout: 20000 });
  await p.waitForTimeout(1500);
  const cut = await p.evaluate((phone) => [
    ...(document.documentElement.scrollWidth > innerWidth ? ["page too wide"] : []),
    ...(!phone && document.documentElement.scrollHeight > innerHeight ? ["page scrolls"] : []),
    ...[...document.querySelectorAll(".cc-glance-tile, .cc-glance-big")].filter((e) => e.scrollWidth > e.clientWidth + 1 || (e.matches(".cc-glance-tile") && e.scrollHeight > e.clientHeight + 1)).map((e) => `cut off: ${e.closest(".cc-glance-tile").dataset.glance}`),
  ], width < 641);
  cut.forEach(bad);
  await p.screenshot({ path: path.join(dir, `${name}.png`), fullPage: width < 641 });
  if (how === "edit") {
    await p.getByRole("button", { name: "Edit" }).click();
    await p.getByLabel("What").fill("Passport");
    await p.getByLabel("Date").fill(day(1));
    await p.getByRole("button", { name: "Add", exact: true }).click();
    await p.screenshot({ path: path.join(dir, `${name}-editor.png`) });
    await p.reload();
    await p.locator('[data-glance="coming-up"]').getByText("Passport").waitFor({ timeout: 20000 });
    await p.getByRole("button", { name: "Edit" }).click();
    await p.getByRole("button", { name: "Remove Passport" }).click();
    if (await p.getByText("Passport").count()) bad("Passport was not removed");
  }
  await c.close();
}
const cases = [["landscape", 1340, 800, "edit"], ["portrait", 800, 1340], ["electricity", 1340, 800, "electric"], ["short", 1340, 690], ["phone", 390, 844], ["nothing-set-up", 1340, 800, "empty"]];
for (let i = 0; i < cases.length; i += 3) await Promise.all(cases.slice(i, i + 3).map((x) => run(x).catch((e) => problems.push(`${x[0]}: ${e.message.split("\n")[0]}`))));
await b.close();
if (problems.length) { console.log(problems.join("\n")); process.exit(1); }
console.log("GLANCE-OK");
