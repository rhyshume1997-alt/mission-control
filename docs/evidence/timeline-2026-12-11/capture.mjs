// Time machine evidence. Run against a LOCAL, DISPOSABLE dev host seeded by seed-fixture.ts (every row says FIXTURE).
// The script asserts its outcomes and exits 1 on any failure.
// Usage: node capture.mjs <outDir> <operatorPasswordFile> [baseUrl=http://127.0.0.1:5473]
// Env: MC_AUDIT_BROWSER (optional browser executable, e.g. Microsoft Edge).
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright";

const [, , outDir, pwFile, base = "http://127.0.0.1:5473"] = process.argv;
mkdirSync(outDir, { recursive: true });
const password = readFileSync(pwFile, "utf8").trim();
let failed = 0;
const check = (name, ok, detail = "") => { if (!ok) failed += 1; console.log(ok ? "ok  " : "FAIL", name, ok ? "" : detail); };
const browser = await chromium.launch({ executablePath: process.env.MC_AUDIT_BROWSER || undefined });
const context = await browser.newContext({ viewport: { width: 1340, height: 1500 } });
const login = await context.request.post(`${base}/api/v1/auth/login`, { headers: { "x-mc-request": "1" }, data: { email: "operator@localhost", password } });
check("operator signs in", login.ok(), `HTTP ${login.status()}`);
const page = await context.newPage();
const requests = [];
page.on("request", (r) => { if (new URL(r.url()).pathname.startsWith("/api/")) requests.push({ method: r.method(), path: new URL(r.url()).pathname }); });
await page.goto(`${base}/timeline`, { waitUntil: "domcontentloaded", timeout: 90000 });
await page.waitForSelector("[data-testid=replay-banner]", { timeout: 60000 });
await page.waitForSelector("[data-testid=cursor]", { timeout: 60000 });
await page.waitForSelector("[data-testid=log-headline]", { timeout: 60000 });
await page.waitForTimeout(800);
const text = () => page.locator("main, body").first().innerText();
let body = await text();
check("REPLAY banner is on screen", /REPLAY\s*—\s*recorded history/i.test(body) && /Not live/.test(body));
check("fixture rows say FIXTURE", /FIXTURE/.test(body));
check("an unknown end is shown as unknown, not filled", /end unknown/.test(body));
check("recorded time shown where the source keeps both", /recorded \d{2} \w{3} \d{4}/.test(body) || /recorded \d/.test(body));
check("Mission Log does not say 'Nothing notable' with notable items present", !/^Nothing notable\./m.test(await page.getByTestId("log-headline").innerText()));
await page.screenshot({ path: join(outDir, "01-timeline-desktop.png"), fullPage: true });

// Playback: only GETs, and only the two read routes, may leave the page.
const beforePlay = requests.length;
const cursor0 = await page.getByTestId("cursor").innerText();
await page.getByRole("button", { name: "Play" }).click();
await page.waitForTimeout(1800);
const cursor1 = await page.getByTestId("cursor").innerText();
check("playback moves the cursor", cursor0 !== cursor1, `${cursor0} -> ${cursor1}`);
await page.screenshot({ path: join(outDir, "02-playing.png"), fullPage: true });
await page.getByRole("button", { name: "Pause" }).click();
await page.getByLabel("Replay speed").selectOption("3600");
await page.getByLabel("Scrub through the recorded range").fill(String(Number(await page.getByLabel("Scrub through the recorded range").getAttribute("max")) - 60_000 * 60));
await page.waitForTimeout(400);
await page.screenshot({ path: join(outDir, "03-scrubbed-late.png"), fullPage: true });
await page.getByRole("button", { name: "Play" }).click();
await page.waitForTimeout(1500);
// At 1 hour per second it reaches the end and stops by itself, which is also correct.
if (await page.getByRole("button", { name: "Pause" }).isEnabled()) await page.getByRole("button", { name: "Pause" }).click();
const duringPlayback = requests.slice(beforePlay);
check("playback made no request at all", duringPlayback.length === 0, JSON.stringify(duringPlayback));

// Filters and range picker.
await page.getByRole("button", { name: "Approvals" }).click();
await page.waitForFunction(() => document.querySelectorAll("ol[aria-label=\"Recorded events\"] li").length === 4, null, { timeout: 15000 }).catch(() => undefined);
const rows = await page.getByRole("list", { name: "Recorded events" }).locator("li").count();
check("kind filter narrows to approval events", rows === 4, String(rows));
check("sources the filter leaves out say Excluded by filter", /Excluded by filter/.test(await text()));
await page.screenshot({ path: join(outDir, "04-filtered-approvals.png"), fullPage: true });
await page.getByRole("button", { name: "Approvals" }).click();
await page.getByLabel("Filter by actor").selectOption("codex");
await page.waitForFunction(() => [...document.querySelectorAll("ol[aria-label=\"Recorded events\"] li strong")].length > 0 && [...document.querySelectorAll("ol[aria-label=\"Recorded events\"] li strong")].every((e) => e.textContent === "codex"), null, { timeout: 15000 }).catch(() => undefined);
check("actor filter shows only that actor", (await page.getByRole("list", { name: "Recorded events" }).locator("strong").allInnerTexts()).length > 0 && (await page.getByRole("list", { name: "Recorded events" }).locator("strong").allInnerTexts()).every((t) => t === "codex"));
await page.getByLabel("Filter by actor").selectOption("");
await page.getByLabel("Range", { exact: true }).selectOption("custom");
check("custom range inputs appear", await page.getByLabel("From (London time)").isVisible());
await page.screenshot({ path: join(outDir, "05-range-picker.png"), fullPage: false });

// Every API request the page made was a GET to the two read routes (plus the shell's own session/state reads).
const bad = requests.filter((r) => r.method !== "GET");
check("the page sent no non-GET request", bad.length === 0, JSON.stringify(bad));
const own = requests.filter((r) => /timeline|mission-log/.test(r.path));
check("timeline and mission-log requests are GET", own.length > 0 && own.every((r) => r.method === "GET"));

await page.setViewportSize({ width: 390, height: 900 });
await page.waitForTimeout(500);
const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
check("no sideways scroll on a phone", !overflow);
await page.screenshot({ path: join(outDir, "06-phone.png"), fullPage: false });
await browser.close();
console.log(failed ? `${failed} FAILED` : "all checks passed");
process.exit(failed ? 1 : 0);
