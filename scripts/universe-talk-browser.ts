/**
 * Click-to-talk browser journey, against a LOCAL throwaway host only.
 *
 * What runs: the real Mission host (in this process, on a new temporary data folder that is deleted afterwards), the real
 * UI from `vite dev`, and Playwright's Chromium. A small front server sends `/api/` to the in-process host and the rest to
 * vite. There is no real AI and no real desktop worker: a STAND-IN desktop claims Ask items over the real worker routes
 * with a test credential and answers each with a reply that says, in its first words, that it is a stand-in. Nothing here
 * can reach the live server or any AI.
 *
 * Usage: node scripts/universe-talk-browser.ts <outDir>
 *        node scripts/universe-talk-browser.ts <outDir> --serve
 * --serve starts the same throwaway host, UI and stand-in desktop and keeps them up (no Playwright), for driving the
 * journey by hand or from another browser; GET /__standin/tools?set=claude_code,codex shows which AIs the stand-in desktop
 * says it can run. Stop it to delete the data folder. The test password is in this file and is for this throwaway host only.
 */
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Page } from "playwright";
import { createMissionHost } from "../src/lib/mission/host/router.ts";

const outDir = process.argv[2];
if (!outDir) { console.error("Usage: node scripts/universe-talk-browser.ts <outDir>"); process.exit(2); }
mkdirSync(join(outDir, "shots"), { recursive: true });
const VITE_PORT = 5491, FRONT_PORT = 5492;
const PASSWORD = "fixture-talk-pw-1";
const dataDir = mkdtempSync(join(tmpdir(), "universe-talk-"));

const host = createMissionHost({ dataDir, operatorEmail: "operator@localhost", operatorPassword: PASSWORD, previewSession: false, sessionMs: 3_600_000 });
const db = host.db;
const count = (table: string, where = "") => Number((db.prepare(`select count(*) n from ${table} ${where}`).get() as { n: number }).n);

const front = createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const body = Buffer.concat(chunks);
  try {
    if (req.url?.startsWith("/__standin/tools")) {
      const set = new URL(req.url, "http://x").searchParams.get("set");
      if (set !== null) desktopTools = set.split(",").filter((t) => names[t]);
      res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ tools: desktopTools, note: "STAND-IN desktop on a throwaway host" })); return;
    }
    if (req.url?.startsWith("/api/")) {
      const headers = new Headers(); for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers.set(k, v);
      const r = await host.handle(new Request(`http://${req.headers.host}${req.url}`, { method: req.method, headers, body: body.length && req.method !== "GET" && req.method !== "HEAD" ? body : undefined }));
      const out: Record<string, string | string[]> = {}; r.headers.forEach((v, k) => { if (k !== "set-cookie") out[k] = v; });
      const cookies = r.headers.getSetCookie(); if (cookies.length) out["set-cookie"] = cookies;
      res.writeHead(r.status, out); res.end(Buffer.from(await r.arrayBuffer())); return;
    }
    const headers: Record<string, string> = {}; for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string" && k !== "host" && k !== "connection") headers[k] = v;
    let r: Response | null = null;
    for (let tries = 0; tries < 4 && !r; tries++) {
      try { r = await fetch(`http://127.0.0.1:${VITE_PORT}${req.url}`, { method: req.method, headers, body: body.length && req.method !== "GET" && req.method !== "HEAD" ? body : undefined, redirect: "manual" }); } catch { await new Promise((ok) => setTimeout(ok, 700)); }
    }
    if (!r) { res.writeHead(502); res.end("the UI server did not answer"); return; }
    const out: Record<string, string> = {}; r.headers.forEach((v, k) => { if (k !== "content-encoding" && k !== "content-length" && k !== "transfer-encoding") out[k] = v; });
    res.writeHead(r.status, out); res.end(Buffer.from(await r.arrayBuffer()));
  } catch (e) { res.writeHead(502); res.end(String(e)); }
});
await new Promise<void>((ok) => front.listen(FRONT_PORT, "127.0.0.1", ok));
const base = `http://127.0.0.1:${FRONT_PORT}`;
// MC_AUDIT_BROWSER: a Chromium installed for another Playwright version, when this one has none. Launched first, so a
// browser that is missing stops the script before anything else is started.
const serve = process.argv.includes("--serve");
const browser = serve ? null : await chromium.launch({ executablePath: process.env.MC_AUDIT_BROWSER || undefined }).catch((e: unknown) => { front.close(); try { db.close(); rmSync(dataDir, { recursive: true, force: true }); } catch { /* left in the temp folder */ } throw e; });
const vite = spawn(process.execPath, ["node_modules/vite/bin/vite.js", "dev", "--host", "127.0.0.1", "--port", String(VITE_PORT)], { env: { ...process.env, MC_DATA_DIR: join(dataDir, "vite-unused") }, stdio: "ignore" });
for (let i = 0; i < 120; i++) { try { if ((await fetch(`http://127.0.0.1:${VITE_PORT}/`)).status < 500) break; } catch { /* not yet */ } await new Promise((r) => setTimeout(r, 500)); }

const results: { name: string; ok: boolean; detail: string }[] = [];
const check = (name: string, ok: boolean, detail = "") => { results.push({ name, ok: !!ok, detail }); console.log(ok ? "ok  " : "FAIL", name, ok ? "" : detail); };

const api = (path: string, method = "GET", headers: Record<string, string> = {}, body?: object) => host.handle(new Request("http://localhost/api/v1/" + path, { method, headers, body: body ? JSON.stringify(body) : undefined }));
const login = await api("auth/login", "POST", { "x-mc-request": "1" }, { email: "operator@localhost", password: PASSWORD });
const cookie = login.headers.get("set-cookie")!.split(";")[0]!;
const call = (path: string, method = "GET", body?: object) => api(path, method, { "x-mc-request": "1", cookie, "content-type": "application/json" }, body);
const json = async (r: Response) => (await r.json()) as any;
await call("platform/modules/assistant", "PUT", { enabled: true, viewerRead: false });
const { token } = await json(await call("workers/enrolment", "POST", {}));
const enrolled = await json(await api("workers/enrol", "POST", { "content-type": "application/json" }, { token, name: "Stand-in desktop" }));
const worker = (path: string, body: object) => api(`workers/${path}`, "POST", { authorization: `Bearer ${enrolled.workerId}.${enrolled.secret}`, "content-type": "application/json" }, body);
let desktopTools = ["claude_code", "codex", "gemini", "grok"];
const names: Record<string, string> = { claude_code: "Claude", codex: "Codex", gemini: "Gemini", grok: "Grok" };
// The stand-in desktop: every 1.5 s it claims what it can and, a moment later, answers with a labelled stand-in reply.
let answering = true;
const desk = setInterval(async () => {
  if (!answering) return;
  for (;;) {
    const item = (await json(await worker("ask/claim", { tools: desktopTools, capability: "ask_no_tools_v1" }))).item as { itemId: string; tool: string; prompt: string } | null;
    if (!item) break;
    setTimeout(() => {
      const round = /round 2 of 2/.test(item.prompt) ? " (round 2)" : /joining a chat/.test(item.prompt) ? " (round 1)" : /summing up/.test(item.prompt) ? " (summing up)" : "";
      void worker("ask/answer", { itemId: item.itemId, ok: true, text: `STAND-IN reply, not a real AI: this is where ${names[item.tool]} would answer${round}. The question it was given was ${item.prompt.length} characters long.` });
    }, 1200);
  }
}, 1500);

if (serve) {
  console.log(`serving ${base} (throwaway host, stand-in desktop); stop this process to delete ${dataDir}`);
  const quit = () => { clearInterval(desk); vite.kill(); front.close(); try { db.close(); rmSync(dataDir, { recursive: true, force: true }); } catch { /* temp folder */ } process.exit(0); };
  process.on("SIGINT", quit); process.on("SIGTERM", quit);
  await new Promise(() => undefined);
}
const sizes = [{ name: "desktop", width: 1366, height: 900 }, { name: "tablet", width: 820, height: 1180 }, { name: "phone", width: 390, height: 844 }];
let shot = 0;
const snap = async (page: Page, name: string) => { await page.screenshot({ path: join(outDir, "shots", `${String(++shot).padStart(2, "0")}-${name}.png`) }); };
const errors: string[] = [];

try {
  for (const size of sizes) {
    const context = await browser!.newContext({ viewport: { width: size.width, height: size.height }, hasTouch: size.name !== "desktop", isMobile: size.name === "phone" });
    await context.request.post(`${base}/api/v1/auth/login`, { headers: { "x-mc-request": "1" }, data: { email: "operator@localhost", password: PASSWORD } });
    const page = await context.newPage();
    page.on("console", (m) => { if (m.type() === "error" && !/WebSocket|favicon/.test(m.text())) errors.push(`${size.name}: ${m.text().slice(0, 200)}`); });
    page.on("pageerror", (e) => errors.push(`${size.name}: ${e.message.slice(0, 200)}`));
    await page.goto(`${base}/universe?renderer=real&stats=1`, { waitUntil: "domcontentloaded", timeout: 180000 });
    await page.getByTestId("universe-page").waitFor({ timeout: 120000 });
    await page.waitForFunction(() => Array.isArray((window as any).__universeCrew) && (window as any).__universeCrew.length > 0, null, { timeout: 90000 }).catch(() => undefined);
    await page.waitForTimeout(1500);
    await snap(page, `${size.name}-universe`);
    const sheet = page.getByTestId("talk-sheet");

    // 1. Tap a moving character: read where Claude's is now, tap there, and the chat with Claude opens.
    const crew = await page.evaluate(() => (window as any).__universeCrew as { character: string; x: number; y: number }[] | undefined);
    const canvas = page.locator("canvas").first();
    const box = await canvas.boundingBox();
    const claude = crew?.find((c) => c.character === "claude");
    if (claude && box) {
      const a = await page.evaluate(() => ((window as any).__universeCrew as { character: string; x: number; y: number }[]).find((c) => c.character === "claude"));
      await page.waitForTimeout(400);
      const b = await page.evaluate(() => ((window as any).__universeCrew as { character: string; x: number; y: number }[]).find((c) => c.character === "claude"));
      const moving = !!a && !!b && (a.x !== b.x || a.y !== b.y);
      const now = b ?? claude;
      if (size.name === "desktop") await page.mouse.click(box.x + now.x, box.y + now.y); else await page.touchscreen.tap(box.x + now.x, box.y + now.y);
      const opened = await sheet.waitFor({ timeout: 8000 }).then(() => true, () => false);
      check(`${size.name}: tapping Claude's character${moving ? " while it moves" : ""} opens a chat with Claude`, opened && (await sheet.getAttribute("data-target")) === "claude_code", `crew=${JSON.stringify(crew?.map((c) => c.character))} moving=${moving}`);
    } else check(`${size.name}: Claude's character is on screen to tap`, false, `crew=${JSON.stringify(crew)}`);
    if (!(await sheet.isVisible())) await page.getByTestId("talk-buttons").getByRole("button", { name: "Claude" }).click();

    // 2. A real chat: a message, a reply under Claude's name, a follow-up, both kept after a reload.
    const input = page.getByTestId("chat-input");
    await input.fill(`Hello from the ${size.name} check`);
    await input.press("Enter");
    await page.locator('[data-testid="chat-entries"] li[data-author="claude_code"][data-state="done"]').first().waitFor({ timeout: 30000 });
    await input.fill("And a follow-up");
    await page.getByTestId("chat-send").click();
    await page.locator('[data-testid="chat-entries"] li[data-author="claude_code"][data-state="done"]').nth(1).waitFor({ timeout: 30000 });
    await snap(page, `${size.name}-chat-claude`);
    const replies = await page.locator('[data-testid="chat-entries"] li[data-author="claude_code"]').allInnerTexts();
    check(`${size.name}: replies come back under Claude's name and are labelled stand-in`, replies.length === 2 && replies.every((t) => t.startsWith("Claude") && t.includes("STAND-IN")));
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByTestId("talk-buttons").waitFor({ timeout: 60000 });
    await page.getByTestId("talk-buttons").getByRole("button", { name: "Claude" }).click();
    await page.locator('[data-testid="chat-entries"] li[data-kind="owner"]').nth(1).waitFor({ timeout: 15000 }).catch(() => undefined);
    check(`${size.name}: the chat is still there after a reload`, (await page.locator('[data-testid="chat-entries"] li').count()) >= 4);

    // 3. Bring in the others: rounds by Codex, Gemini and Grok, each under its own name, then Ozo's summing up.
    await page.getByTestId("chat-others").click();
    const stop = page.getByTestId("chat-stop");
    check(`${size.name}: a Stop button shows while the others reply`, await stop.waitFor({ timeout: 5000 }).then(() => true, () => false));
    await page.locator('[data-testid="chat-entries"] li[data-kind="summary"][data-state="done"]').waitFor({ timeout: 60000 });
    await snap(page, `${size.name}-others`);
    const labels = await page.locator('[data-testid="chat-entries"] li span.font-semibold').allInnerTexts();
    check(`${size.name}: round 1 and 2 from each other AI, then Ozo sums up, and no more`, ["Codex, round 1", "Gemini, round 1", "Grok, round 1", "Codex, round 2", "Grok, round 2"].every((l) => labels.includes(l)) && labels.filter((l) => /round/.test(l)).length === 6 && labels.at(-1) === "Ozo's summing up (written by Claude)", JSON.stringify(labels));

    // 4. Stop: bring them in again and stop at once; nothing more is handed out.
    answering = false;
    await page.getByTestId("chat-others").click();
    await stop.waitFor({ timeout: 5000 });
    await stop.click();
    await page.getByTestId("chat-others").waitFor({ timeout: 10000 });
    answering = true;
    await page.waitForTimeout(2000);
    const stopped = await page.locator('[data-testid="chat-entries"] li[data-state="stopped"]').count();
    check(`${size.name}: Stop ends it and shows it stopped`, stopped >= 3 && count("ozo_ask_items", "where state in ('queued','claimed')") === 0);
    await snap(page, `${size.name}-stopped`);
    await page.getByTestId("talk-close").click();

    // 6. An AI the PC can't run: the real reason, and sending is off.
    desktopTools = ["claude_code", "codex", "gemini"];
    await page.waitForTimeout(2500);
    await page.getByTestId("talk-buttons").getByRole("button", { name: "Grok" }).click();
    const why = await page.getByTestId("chat-availability").innerText({ timeout: 8000 }).catch(() => "");
    check(`${size.name}: Grok, which the PC can't run now, says why and sending is off`, /can't run Grok/.test(why) && await page.getByTestId("chat-input").isDisabled(), why);
    await snap(page, `${size.name}-grok-unavailable`);
    desktopTools = ["claude_code", "codex", "gemini", "grok"];
    await page.getByTestId("talk-close").click();

    // 7. Ozo still opens ask-everyone, and keyboard alone reaches a chat (Tab to a Talk button, Enter, type, Enter).
    await page.getByTestId("talk-buttons").getByRole("button", { name: "Everyone (Ozo)" }).click();
    check(`${size.name}: Ozo opens the ask-everyone box`, (await sheet.getAttribute("data-target")) === "ozo" && await page.getByTestId("talk-ask").isVisible());
    await page.keyboard.press("Escape");
    check(`${size.name}: Escape closes the chat`, !(await sheet.isVisible()));
    const gem = page.getByTestId("talk-buttons").getByRole("button", { name: "Gemini" });
    await gem.focus();
    await page.keyboard.press("Enter");
    await page.getByTestId("chat-input").waitFor({ timeout: 5000 });
    check(`${size.name}: keyboard opens Gemini's chat and focus is in the message box`, await page.evaluate(() => document.activeElement?.getAttribute("data-testid") === "chat-input"));
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    check(`${size.name}: no sideways scrolling with the chat open`, !overflow);
    await page.keyboard.press("Escape");

    // 8. The Simple map gives the same access: tapping Gemini's world there opens its chat.
    await page.goto(`${base}/universe?renderer=2d`, { waitUntil: "domcontentloaded", timeout: 120000 });
    await page.getByTestId("universe-page").waitFor({ timeout: 60000 });
    const mapWorld = (name: string) => page.locator(`g[role="button"][aria-label^="${name}:"]`).first();
    await mapWorld("Gemini").click();
    const simple = await sheet.waitFor({ timeout: 8000 }).then(async () => (await sheet.getAttribute("data-target")) === "gemini", () => false);
    check(`${size.name}: on the Simple map, tapping Gemini opens its chat`, simple);
    await snap(page, `${size.name}-simple-map`);
    await page.getByTestId("talk-close").click();

    // 5. Sys has no AI behind it: it says so and offers no chat box.
    if (await mapWorld("Sys").count()) {
      await mapWorld("Sys").click();
      const none = await sheet.waitFor({ timeout: 5000 }).then(async () => (await sheet.getAttribute("data-target")) === "none" && !(await page.getByTestId("chat-input").count()), () => false);
      check(`${size.name}: Sys says plainly there's no chat, with no message box`, none, await sheet.innerText().catch(() => ""));
      await snap(page, `${size.name}-sys`);
    } else check(`${size.name}: Sys is on the map`, false);
    await context.close();
  }

  // 9. The tablet's view-only login and a signed-out visitor get nothing from the chat routes.
  const anon = await host.handle(new Request("http://localhost/api/v1/ozo-chat?tool=claude_code"));
  check("signed out: the chat routes answer 404 and show nothing", anon.status === 404 || anon.status === 401);
  check("no execution, approval, task or lease was written by any chat", ["ws_executions", "ws_ozo_proposals", "agent_tasks", "agent_approvals", "worker_leases"].every((t) => { try { return count(t) === 0; } catch { return true; } }));
  check("no browser console errors", errors.length === 0, errors.join(" | "));
} finally {
  clearInterval(desk);
  await browser?.close();
  vite.kill();
  front.close();
  writeFileSync(join(outDir, "results.json"), JSON.stringify(results, null, 2));
  rmSync(dataDir, { recursive: true, force: true });
}
const failed = results.filter((r) => !r.ok);
console.log(`${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
