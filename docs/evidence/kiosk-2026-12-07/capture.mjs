// FIXTURE DATA, NOT LIVE: part A loads /kiosk?fixture=1 from a LOCAL dev server (vite dev), under a visible "FIXTURE DATA"
// banner. Part B loads /kiosk with the office-state request answered by this script (a hand-written snapshot, and
// failures it injects). Nothing here is the real site. The script ASSERTS its outcomes and exits 1 on any failure.
// Usage: node capture.mjs <outDir> [baseUrl=http://127.0.0.1:5391]
// Env: MC_AUDIT_BROWSER (optional Chromium executable); otherwise Playwright's own is used.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright";

const [, , outDir, base = "http://127.0.0.1:5391"] = process.argv;
mkdirSync(outDir, { recursive: true });
const results = [];
const check = (name, ok, detail = "") => { results.push({ name, ok: !!ok, detail }); if (!ok) console.error("FAIL:", name, detail); };
const SETTINGS_KEY = "mc-kiosk-settings-v1";
const seed = (page, settings) => page.addInitScript(([k, v]) => { if (!sessionStorage.getItem("seeded")) { sessionStorage.setItem("seeded", "1"); localStorage.setItem(k, v); } }, [SETTINGS_KEY, JSON.stringify(settings)]);
const text = (page, id) => page.getByTestId(id).innerText();
const waitText = (page, id, re, timeout = 15000) => page.waitForFunction(([i, src]) => new RegExp(src).test(document.querySelector(`[data-testid=${i}]`)?.textContent ?? ""), [id, re.source], { timeout });

const browser = await chromium.launch({ executablePath: process.env.MC_AUDIT_BROWSER || undefined });

// ---------- Part A: fixture screenshots, layout, touch targets, keyboard ----------
const sizes = [{ name: "landscape-1280x800", width: 1280, height: 800 }, { name: "portrait-800x1280", width: 800, height: 1280 }];
const targets = [];
for (const size of sizes) {
  const context = await browser.newContext({ viewport: { width: size.width, height: size.height }, hasTouch: true });
  const page = await context.newPage();
  await seed(page, { rotate: false, dimEnabled: false, wakeLock: false });
  await page.goto(`${base}/kiosk?fixture=1`, { waitUntil: "networkidle" });
  await page.waitForSelector("[data-testid=kiosk-connection]");
  await page.waitForTimeout(1500);
  check(`${size.name}: fixture banner is shown`, (await page.locator("[role=note]").innerText()).includes("FIXTURE DATA"));
  for (const panel of ["Office", "Work", "Security", "Monitoring", "Services", "Hardware"]) {
    await page.getByRole("tab", { name: panel }).click();
    await page.waitForTimeout(700);
    await page.screenshot({ path: join(outDir, `kiosk-${size.name}-${panel.toLowerCase()}.png`) });
    check(`${size.name}/${panel}: no page overflow`, await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth));
    // Every control on the screen, including roster buttons, Settings and (on Office) the office hotspots, is measured.
    const measured = await page.evaluate(() => [...document.querySelectorAll("a[href], button, [role=tab], input")].filter((e) => !e.closest("[inert]") || true).map((e) => { const b = (e.type === "checkbox" && e.closest("label") ? e.closest("label") : e).getBoundingClientRect(); return { w: Math.round(b.width), h: Math.round(b.height), room: !!e.closest(".office-room"), name: (e.getAttribute("aria-label") || e.textContent || "").trim().slice(0, 30) }; }).filter((m) => m.w && m.h));
    const ui = measured.filter((m) => !m.room);
    check(`${size.name}/${panel}: every control outside the office room is at least 44 px`, ui.every((m) => m.w >= 44 && m.h >= 44), JSON.stringify(ui.filter((m) => m.w < 44 || m.h < 44)));
    const rooms = measured.filter((m) => m.room);
    if (rooms.length) {
      check(`${size.name}/${panel}: every office hotspot is at least 44 px`, rooms.every((m) => m.w >= 44 && m.h >= 44), JSON.stringify(rooms.filter((m) => m.w < 44 || m.h < 44)));
      targets.push({ size: size.name, panel, officeHotspots: rooms.length, smallest: `${Math.min(...rooms.map((m) => m.w))}x${Math.min(...rooms.map((m) => m.h))}`, largest: `${Math.max(...rooms.map((m) => m.w))}x${Math.max(...rooms.map((m) => m.h))}` });
    }
  }
  // Tabs: roles, panel association, arrow keys.
  await page.getByRole("tab", { name: "Office" }).focus();
  await page.keyboard.press("ArrowRight");
  await page.waitForTimeout(250);
  check(`${size.name}: ArrowRight selects the next tab and moves focus`, (await page.evaluate(() => document.activeElement?.id)) === "kiosk-tab-monitoring" && (await page.getByRole("tab", { name: "Monitoring" }).getAttribute("aria-selected")) === "true");
  check(`${size.name}: the tabpanel is labelled by the selected tab`, (await page.getByRole("tabpanel").getAttribute("aria-labelledby")) === "kiosk-tab-monitoring");
  // Profile sheet and Settings dialog: measured and keyboard-checked.
  await page.getByRole("tab", { name: "Office" }).click();
  await page.locator("ul[aria-label='Who is doing what'] button").first().click();
  await page.waitForTimeout(600);
  await page.screenshot({ path: join(outDir, `kiosk-${size.name}-profile.png`) });
  const sheet = await page.evaluate(() => [...document.querySelectorAll(".office-sheet button, .office-sheet a[href]")].map((e) => { const b = e.getBoundingClientRect(); return { w: Math.round(b.width), h: Math.round(b.height), name: (e.getAttribute("aria-label") || e.textContent || "").trim().slice(0, 24) }; }));
  check(`${size.name}: profile sheet controls are at least 44 px`, sheet.length > 0 && sheet.every((m) => m.w >= 44 && m.h >= 44), JSON.stringify(sheet.filter((m) => m.w < 44 || m.h < 44)));
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Settings" }).click();
  await page.waitForTimeout(400);
  check(`${size.name}: opening Settings moves focus inside the dialog`, await page.evaluate(() => !!document.activeElement?.closest("[role=dialog]")));
  await page.screenshot({ path: join(outDir, `kiosk-${size.name}-settings.png`) });
  const settingsSmall = await page.evaluate(() => [...document.querySelectorAll("[role=dialog] button, [role=dialog] input")].map((e) => { const b = (e.type === "checkbox" && e.closest("label") ? e.closest("label") : e).getBoundingClientRect(); /* a checkbox is tapped through its whole label */ return { w: Math.round(b.width), h: Math.round(b.height) }; }).filter((m) => m.w && m.h && (m.w < 44 || m.h < 44)));
  check(`${size.name}: Settings controls are at least 44 px`, settingsSmall.length === 0, JSON.stringify(settingsSmall));
  for (let i = 0; i < 80; i++) await page.keyboard.press("Tab");
  check(`${size.name}: Tab stays inside the Settings dialog`, await page.evaluate(() => !!document.activeElement?.closest("[role=dialog]")));
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);
  check(`${size.name}: Escape closes Settings and focus returns to the Settings button`, (await page.locator("[role=dialog]").count()) === 0 && (await page.evaluate(() => document.activeElement?.textContent?.includes("Settings"))));
  await context.close();

  // Night dimming: overlay, inert content, keyboard wake.
  const c2 = await browser.newContext({ viewport: { width: size.width, height: size.height }, hasTouch: true });
  const p2 = await c2.newPage();
  await seed(p2, { rotate: false, dimEnabled: true, dimStart: "00:00", dimEnd: "23:59", wakeLock: false });
  await p2.goto(`${base}/kiosk?fixture=1`, { waitUntil: "networkidle" });
  await p2.waitForSelector(".kiosk-night");
  await p2.screenshot({ path: join(outDir, `kiosk-${size.name}-night-dimmed.png`) });
  check(`${size.name}: covered content is inert while dimmed`, await p2.evaluate(() => document.querySelector(".kiosk").inert === true));
  check(`${size.name}: the overlay has focus`, await p2.evaluate(() => document.activeElement?.classList.contains("kiosk-night")));
  await p2.keyboard.press("Enter");
  check(`${size.name}: Enter wakes the screen and content is no longer inert`, (await p2.locator(".kiosk-night").count()) === 0 && (await p2.evaluate(() => document.querySelector(".kiosk").inert === false)));
  await c2.close();
}

// Removing ?fixture=1 by client-side navigation drops the fixture data and resumes real polling.
{
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, hasTouch: true });
  const page = await context.newPage();
  await page.route("**/api/v1/office/state", (route) => route.abort());
  await seed(page, { rotate: false, dimEnabled: false, wakeLock: false });
  await page.goto(`${base}/kiosk?fixture=1`, { waitUntil: "networkidle" });
  await page.waitForSelector("[role=note]");
  check("fixture: shown with its banner and Connected", /Connected/.test(await text(page, "kiosk-connection")) && (await page.locator("[role=note]").innerText()).includes("FIXTURE DATA"));
  await page.evaluate(() => { history.pushState({}, "", "/kiosk"); });
  await page.waitForFunction(() => !document.querySelector("[role=note]"), null, { timeout: 8000 });
  await waitText(page, "kiosk-connection", /Reconnecting|Connecting/, 15000);
  check("removing ?fixture=1 by client-side navigation drops the fixture and starts real polling", !/Connected/.test(await text(page, "kiosk-connection")) && /unavailable/i.test(await text(page, "kiosk-monitoring")));
  await context.close();
}

// Night starting while Settings is open closes Settings; Shift+Tab cannot reach covered controls.
{
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, hasTouch: true });
  const page = await context.newPage();
  await seed(page, { rotate: false, dimEnabled: false, wakeLock: false });
  await page.goto(`${base}/kiosk?fixture=1`, { waitUntil: "networkidle" });
  await page.waitForSelector("[data-testid=kiosk-connection]");
  await page.getByRole("button", { name: "Settings" }).click();
  await page.locator("#k-end").fill("23:59");
  await page.locator("#k-start").fill("00:00");
  await page.getByText("Dim at night").click();
  await page.waitForSelector(".kiosk-night");
  check("dimming while Settings is open closes the Settings dialog", (await page.locator("[role=dialog]").count()) === 0);
  for (let i = 0; i < 12; i++) await page.keyboard.press("Shift+Tab");
  check("Shift+Tab from the wake button cannot reach any covered control", await page.evaluate(() => { const a = document.activeElement; return !a || a === document.body || a.classList.contains("kiosk-night") || !a.closest("[role=dialog], .kiosk"); }));
  await context.close();
}

// Rotation never removes the panel that has focus.
{
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, hasTouch: true });
  const page = await context.newPage();
  await seed(page, { rotate: true, rotateSeconds: 10, pauseAfterTouchSeconds: 10, dimEnabled: false, wakeLock: false });
  await page.goto(`${base}/kiosk?fixture=1`, { waitUntil: "networkidle" });
  await page.waitForSelector("ul[aria-label='Who is doing what'] button");
  await page.locator("ul[aria-label='Who is doing what'] button").first().focus();
  await page.waitForTimeout(26000);
  check("rotation: focus inside the Office panel keeps it on screen well past its interval and pause", (await page.getByRole("tab", { name: "Office" }).getAttribute("aria-selected")) === "true" && (await page.evaluate(() => !!document.activeElement?.closest("ul[aria-label='Who is doing what']"))));
  check("inactive tabs do not reference an absent panel", await page.evaluate(() => [...document.querySelectorAll("[role=tab]")].every((t) => !t.getAttribute("aria-controls") || document.getElementById(t.getAttribute("aria-controls")))));
  await context.close();
}

// Rotation pauses on keyboard use.
{
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, hasTouch: true });
  const page = await context.newPage();
  await seed(page, { rotate: true, rotateSeconds: 10, pauseAfterTouchSeconds: 30, dimEnabled: false, wakeLock: false });
  await page.goto(`${base}/kiosk?fixture=1`, { waitUntil: "networkidle" });
  await page.waitForSelector("[data-testid=kiosk-connection]");
  await page.waitForTimeout(8000);
  await page.keyboard.press("Tab");
  await page.waitForTimeout(6000);
  check("rotation: a key press pauses rotation (still on Office after 14 s with a 10 s interval)", (await page.getByRole("tab", { name: "Office" }).getAttribute("aria-selected")) === "true");
  await context.close();
}

// ---------- Part B: loss after success, recovery, sign-out, offline (script-supplied responses) ----------
{
  let mode = "ok"; // ok | abort | 401
  // A private-looking marker, assembled at run time, put in every free-text field a record has. It must never reach the screen.
  const marker = ["private", "brief", String(Date.now())].join("-");
  const snapshot = () => ({ at: Date.now(), ozo: null, tasks: [{ id: "s-t1", agentId: "a", title: marker, kind: "k", state: "running", providerId: "worker-claude_code", modelId: "m", createdAt: Date.now(), startedAt: Date.now(), finishedAt: null }], runs: [], reviews: [], workers: [], capabilities: [], localModels: [], inferenceBusy: false, windowsSecurity: null,
    approvals: [{ id: "script-1", taskId: "script-task", state: "pending", kind: "send_message" }, { id: "script-2", taskId: "script-task", state: "pending", kind: marker }], kiosk: { conversations: { total: 9, activeLast24h: 2 }, missions: { queued: 0, executing: 1, blocked: 0, failedLast24h: 0, completedLast24h: 1 } },
    monitoring: { source: "uptime-kuma", status: "current", presence: "available", reason: "All 2 services online.", statusPage: "script-fixture", lastReportAt: Date.now(), lastSuccessfulAt: Date.now(), truncated: false,
      counts: { online: 2, offline: 0, pending: 0, maintenance: 0, stale: 0, unknown: 0, unmonitored: 0 },
      monitors: [{ id: 1, name: "Script fixture A", state: "online", lastBeatAt: Date.now(), lastOnlineAt: Date.now(), uptime24: 1 }, { id: 2, name: "Script fixture B", state: "online", lastBeatAt: Date.now(), lastOnlineAt: Date.now(), uptime24: 1 }] } });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, hasTouch: true });
  const page = await context.newPage();
  await page.route("**/api/v1/office/state", (route) => mode === "abort" ? route.abort() : mode === "401" ? route.fulfill({ status: 401, body: "{}" }) : route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(snapshot()) }));
  await seed(page, { rotate: false, dimEnabled: false, wakeLock: false });
  await page.goto(`${base}/kiosk`, { waitUntil: "domcontentloaded" });
  await waitText(page, "kiosk-connection", /Connected/);
  await waitText(page, "kiosk-monitoring", /All online/);
  check("healthy: Connected, All online, approvals 1", (await text(page, "kiosk-approvals")).includes("1"));
  await page.screenshot({ path: join(outDir, "kiosk-1280x800-script-healthy.png") });
  // Kiosk privacy: visit every panel; no title, brief or free text from any record may appear.
  for (const panel of ["Office", "Work", "Security", "Monitoring", "Services", "Hardware"]) {
    await page.getByRole("tab", { name: panel }).click();
    await page.waitForTimeout(500);
    check(`privacy: no record text on the ${panel} panel`, !(await page.locator("body").innerText()).includes(marker));
    if (panel === "Work") {
      const t = await page.getByTestId("kiosk-work-panel").innerText();
      check("work panel: approvals show count and kind, conversations a count", /2\s*[\s\S]*send message/.test(t) && /other/.test(t) && /active in the last 24 hours, of 9/.test(t), t.slice(0, 300));
      await page.screenshot({ path: join(outDir, "kiosk-1280x800-script-work.png") });
    }
    if (panel === "Hardware") {
      const t = await page.getByTestId("kiosk-hardware-panel").innerText();
      check("hardware panel: desktop-off is said plainly, not an error", /Desktop not connected|Desktop offline/.test(t) && !/error|failed|undefined|NaN/i.test(t), t.slice(0, 300));
      await page.screenshot({ path: join(outDir, "kiosk-1280x800-script-hardware-desktop-off.png") });
    }
    if (panel === "Security") check("security panel: no security reading means 'not connected', not 'safe'", /not connected|Desktop offline/i.test(await page.getByTestId("kiosk-security-panel").innerText()));
  }
  await page.getByRole("tab", { name: "Office" }).click();

  // Sample continuously: Connected or a monitoring figure must never sit beside a known failure.
  const contradictions = [];
  const sampler = setInterval(async () => {
    try {
      const [c, m, a] = await page.evaluate(() => ["kiosk-connection", "kiosk-monitoring", "kiosk-approvals"].map((i) => document.querySelector(`[data-testid=${i}]`)?.textContent ?? "")); // one atomic read
      if (!/Connected/.test(c) && (/All online|offline|need a look/.test(m) || !/unknown/.test(a))) contradictions.push(`${c} | ${m} | ${a.replace(/\s+/g, " ")}`);
    } catch { /* page busy */ }
  }, 150);

  mode = "abort";
  await waitText(page, "kiosk-connection", /Reconnecting/, 20000);
  check("failed poll after success: monitoring is unavailable", /unavailable/i.test(await text(page, "kiosk-monitoring")));
  check("failed poll after success: approvals unknown", /unknown/.test(await text(page, "kiosk-approvals")));
  check("failed poll after success: the banner shows a countdown", /Next try in \d+ s/.test(await text(page, "kiosk-banner")), await text(page, "kiosk-banner"));
  await page.screenshot({ path: join(outDir, "kiosk-1280x800-script-reconnecting-after-success.png") });
  mode = "ok";
  await waitText(page, "kiosk-connection", /Connected/, 75000);
  await waitText(page, "kiosk-monitoring", /All online/);
  check("recovery after a failed poll: Connected and All online again", true);

  mode = "401";
  await waitText(page, "kiosk-connection", /Signed out/, 40000);
  check("401 after success: monitoring unavailable at once", /unavailable/i.test(await text(page, "kiosk-monitoring")));
  await page.getByRole("tab", { name: "Services" }).click();
  check("signed out: service addresses are hidden", (await page.getByTestId("kiosk-services-hidden").count()) === 1 && !(await page.locator("body").innerText()).includes("3443"));
  await page.screenshot({ path: join(outDir, "kiosk-1280x800-script-signed-out.png") });
  mode = "abort"; // a later timeout must not unlock the addresses
  await waitText(page, "kiosk-connection", /Reconnecting/, 50000);
  await page.waitForTimeout(1500);
  check("after a 401 then a failed poll: addresses still hidden", (await page.getByTestId("kiosk-services-hidden").count()) === 1 && !(await page.locator("body").innerText()).includes("3443"));
  mode = "ok";
  await waitText(page, "kiosk-connection", /Connected/, 75000);
  check("recovery after sign-out: Connected again", true);

  await context.setOffline(true);
  await waitText(page, "kiosk-connection", /No network/, 3000);
  check("offline event: monitoring unavailable and approvals unknown immediately", /unavailable/i.test(await text(page, "kiosk-monitoring")) && /unknown/.test(await text(page, "kiosk-approvals")));
  await page.screenshot({ path: join(outDir, "kiosk-1280x800-script-no-network.png") });
  mode = "abort"; // the network returns but Mission Control is still down
  await context.setOffline(false);
  await page.waitForTimeout(3000);
  check("network back while the server is down: not Connected", !/Connected/.test(await text(page, "kiosk-connection")), await text(page, "kiosk-connection"));
  mode = "ok";
  await waitText(page, "kiosk-connection", /Connected/, 75000);
  check("recovery after offline: Connected again", true);

  clearInterval(sampler);
  check("no moment showed Connected or a monitoring figure beside a known failure", contradictions.length === 0, contradictions.slice(0, 3).join(" ;; "));
  await context.close();
}

// A fresh tab that is not signed in never shows service addresses.
{
  const context = await browser.newContext({ viewport: { width: 800, height: 1280 }, hasTouch: true });
  const page = await context.newPage();
  await page.route("**/api/v1/office/state", (route) => route.fulfill({ status: 401, body: "{}" }));
  await seed(page, { rotate: false, dimEnabled: false, wakeLock: false });
  await page.goto(`${base}/kiosk`, { waitUntil: "domcontentloaded" });
  await waitText(page, "kiosk-connection", /Signed out/);
  await page.getByRole("tab", { name: "Services" }).click();
  check("signed-out fresh tab: no service addresses", !(await page.locator("body").innerText()).match(/3443|8920|5443|homelab/));
  await context.close();
}

await browser.close();
console.log(JSON.stringify({ passed: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok), officeHotspotSizes: targets }, null, 2));
process.exit(results.some((r) => !r.ok) ? 1 : 0);
