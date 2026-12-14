/**
 * Session-tied cache, in Chromium, against a LOCAL fixture host only.
 *
 * The real Mission host runs in this process on a throwaway data folder with disposable test accounts; the real UI is served by
 * `vite dev`; the browser uses the REAL sign-in and sign-out through the Settings page. For the cache checks, interception controls timing: a chat-list
 * or search request is answered by the real host at once (so its content is what that session saw) and the answer is HELD, then
 * released later. The station check separately stubs the local catalogue and a delayed Send acknowledgement. No real Claude, no worker, no network beyond 127.0.0.1.
 *
 * Journeys: (1) A signs in and A's chat-list and search answers are held; A signs out; B signs in (no A content); A signs back in;
 * the ORIGINAL held answers are released (neither they nor B's content appear; fresh answers fill the page). (2) The same with A's
 * role changed from operator to viewer between the held requests and the release.
 *
 * Usage: node scripts/session-cache-browser.ts
 */
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Page, type Route } from "playwright";
import { createMissionHost } from "../src/lib/mission/host/router.ts";
import { createUser } from "../src/lib/mission/host/auth.ts";

const VITE_PORT = 5483, FRONT_PORT = 5484;
// Test-only credentials for throwaway accounts in a throwaway database; assembled at run time, never real.
const pw = (who: string) => ["fixture", who, "pw", String(process.pid)].join("-") + "-aaaa";
const A = "owner-a@localhost", B = "owner-b@localhost";
const dataDir = mkdtempSync(join(tmpdir(), "session-cache-"));
const host = createMissionHost({ dataDir, operatorEmail: A, operatorPassword: pw("a"), previewSession: false, sessionMs: 3_600_000, agentsLive: true, agentsWorkerLive: true });
const made = createUser(host.db, B, pw("b"), "operator");
if (!made.ok) throw new Error(made.error);

const front = createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const body = Buffer.concat(chunks);
  try {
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
      try { r = await fetch(`http://127.0.0.1:${VITE_PORT}${req.url}`, { method: req.method, headers, body: body.length && req.method !== "GET" && req.method !== "HEAD" ? body : undefined, redirect: "manual" }); } catch { await new Promise((ok) => setTimeout(ok, 500)); }
    }
    if (!r) { res.writeHead(502); res.end("the UI server did not answer"); return; }
    const out: Record<string, string> = {}; r.headers.forEach((v, k) => { if (k !== "content-encoding" && k !== "content-length" && k !== "transfer-encoding") out[k] = v; });
    res.writeHead(r.status, out); res.end(Buffer.from(await r.arrayBuffer()));
  } catch (e) { res.writeHead(502); res.end(String(e)); }
});
await new Promise<void>((ok) => front.listen(FRONT_PORT, "127.0.0.1", ok));
const base = `http://127.0.0.1:${FRONT_PORT}`;
const vite = spawn(process.execPath, ["node_modules/vite/bin/vite.js", "dev", "--host", "127.0.0.1", "--port", String(VITE_PORT)], { env: { ...process.env, MC_DATA_DIR: join(dataDir, "vite-unused") }, stdio: "ignore" });
for (let i = 0; i < 120; i++) { try { if ((await fetch(`http://127.0.0.1:${VITE_PORT}/`)).status < 500) break; } catch { /* not yet */ } await new Promise((r) => setTimeout(r, 500)); }

const results: { name: string; ok: boolean; detail: string }[] = [];
const check = (name: string, ok: boolean, detail = "") => { results.push({ name, ok: !!ok, detail }); console.log(ok ? "ok  " : "FAIL", name, ok ? "" : detail); };

// ---- seed: each account's chats, made through the real API under that account's own session ----
const call = (cookie: string, path: string, method = "GET", body?: object) => host.handle(new Request("http://localhost/api/v1/" + path, { method, headers: { "x-mc-request": "1", cookie, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined }));
const signInApi = async (email: string, password: string) => (await host.handle(new Request("http://localhost/api/v1/auth/login", { method: "POST", headers: { "x-mc-request": "1", "content-type": "application/json" }, body: JSON.stringify({ email, password }) }))).headers.get("set-cookie")!.split(";")[0]!;
const newChat = async (cookie: string, title: string) => {
  const c = (await (await call(cookie, "workspace/chats", "POST", {})).json() as any).chat;
  const r = await call(cookie, `workspace/chats/${c.id}`, "PATCH", { title });
  if (!r.ok) throw new Error(`rename failed ${r.status}`);
  return c.id as string;
};
const cookieA = await signInApi(A, pw("a")), cookieB = await signInApi(B, pw("b"));
await call(cookieA, "platform/modules/assistant", "PUT", { enabled: true, viewerRead: false });
const aChat = await newChat(cookieA, "ALPHA-V0-title");
let title = "ALPHA-V0-title";
const rename = async (to: string) => { const r = await call(cookieA, `workspace/chats/${aChat}`, "PATCH", { title: to }); if (!r.ok) throw new Error(`rename failed ${r.status}`); const old = title; title = to; return old; };
await newChat(cookieB, "BRAVO-ONLY-title");

// ---- the browser: real sign-in and sign-out; interception only holds the answers of the chat list and search ----
const browser = await chromium.launch({ executablePath: process.env.MC_AUDIT_BROWSER || undefined });
const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
type Held = { label: string; release: () => Promise<void> };
let mode: "pass" | "hold" = "pass";
let held: Held[] = [];
const workspaceCalls: string[] = [];
await context.route(/\/api\/v1\/workspace\/(state|search)/, async (route: Route) => {
  const url = new URL(route.request().url());
  workspaceCalls.push(url.pathname + url.search);
  if (mode !== "hold" || route.request().method() !== "GET") return route.continue();
  const answer = await route.fetch(); // the host's answer for the session that asked, taken now
  held.push({ label: url.pathname + url.search, release: () => route.fulfill({ response: answer }).catch(() => undefined) });
});
const page = await context.newPage();
page.on("console", (m) => { if (m.type() === "error" && !/40[13]|WebSocket/.test(m.text())) console.log("browser console error:", m.text().slice(0, 200)); });

const signIn = async (email: string, password: string) => {
  // The page may not have finished starting when the form first shows (a click then submits the form natively), so it is retried.
  for (let attempt = 0; attempt < 4; attempt++) {
    const emailBox = page.getByLabel("Email");
    await emailBox.waitFor({ timeout: 120000 });
    await page.waitForTimeout(attempt === 0 ? 2500 : 1000);
    await emailBox.fill(email);
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();
    if (await page.getByRole("button", { name: "Sign out" }).waitFor({ timeout: 15000 }).then(() => true, () => false)) return;
    if (!page.url().endsWith("/settings")) await page.goto(`${base}/settings`, { waitUntil: "domcontentloaded" });
  }
  throw new Error("could not sign in through the page");
};
const signOut = async () => {
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.getByRole("button", { name: "Sign in" }).waitFor({ timeout: 60000 });
};
const sidebar = () => page.locator("[data-mc-sidebar]");
const bodyText = async () => await page.locator("body").innerText();
const settle = () => page.waitForTimeout(1500);
const openSearch = async (term: string) => {
  await sidebar().getByRole("button", { name: /Search/ }).first().click();
  await page.getByLabel("Search", { exact: true }).fill(term);
};
const closeSearch = async () => { await page.keyboard.press("Escape"); await page.waitForTimeout(300); };

try {
  await page.goto(`${base}/settings`, { waitUntil: "domcontentloaded", timeout: 180000 });

  // Warm both caches before changing account in the same tab.
  await signIn(A, pw("a"));
  await sidebar().getByText(title).waitFor();
  await openSearch("ALPHA");
  await page.getByRole("dialog").getByText(title).first().waitFor();
  await closeSearch();
  const sessionCookie = async () => (await context.cookies(base)).find(c => c.name === "mc_session")?.value;
  const previous = await sessionCookie();
  if (!previous) throw new Error("A has no browser session");
  await signOut();
  const expired = await call("mc_session=" + previous, "workspace/state");
  check("A's signed-out session cannot read the workspace", expired.status === 401);
  await signIn(B, pw("b"));
  const current = await sessionCookie();
  check("B receives a separate session", !!current && current !== previous);
  for (const stage of ["after switching", "after reloading"]) {
    await sidebar().getByText("BRAVO-ONLY-title").waitFor();
    const session = await (await context.request.get(base + "/api/v1/auth/session")).json();
    const state = await context.request.get(base + "/api/v1/workspace/state");
    check(stage + ": only B is signed in", session.authenticated && session.email === B);
    check(stage + ": B cannot see A's cached chats", state.ok() && !(await state.text()).includes(title) && !(await bodyText()).includes(title));
    await openSearch("BRAVO");
    await page.getByRole("dialog").getByText("BRAVO-ONLY-title").first().waitFor();
    check(stage + ": search belongs to B", !(await bodyText()).includes(title));
    await closeSearch();
    if (stage === "after switching") await page.reload({ waitUntil: "domcontentloaded" });
  }
  await signOut();

  // A local fixture, never an inference call. Keep the document alive across sign-out.
  const ticket = "10000000-4000-4000-8000-000000000001";
  const station = base + "/?home=classic&ask=qwen";
  let sends = 0;
  let delivery: Route | undefined;
  let catalogues = 0;
  await context.route("**/api/v1/workspace/station-models", route => {
    catalogues++;
    return route.fulfill({ json: { requestId: ticket, models: [
      { model: "qwen3:8b", character: "qwen", label: "Qwen", adapter: "ollama", local: true, price: null },
    ] } });
  });
  await context.route("**/api/v1/workspace/station-question", route => { sends++; delivery = route; });
  await signIn(A, pw("a"));
  await page.goto(station, { waitUntil: "domcontentloaded" });
  await page.getByLabel("Local model").selectOption("qwen3:8b");
  await page.getByLabel("Your question").fill("ALPHA-private-prompt");
  await page.getByRole("button", { name: /Send to qwen/ }).dblclick();
  await settle();
  if (!delivery || sends !== 1) throw new Error("Expected one pending station request");
  check("one Send, with prompt and ticket confined to the POST body",
    delivery.request().method() === "POST" && delivery.request().postDataJSON().content === "ALPHA-private-prompt" &&
    delivery.request().postDataJSON().requestId === ticket && !delivery.request().url().includes("?") &&
    !/ALPHA|10000000-4000/.test(await page.locator("a").evaluateAll(links => links.map(a => a.href).join(" "))) &&
    !/ALPHA|10000000-4000/.test(page.url()));
  const more = sidebar().getByTitle("Every other page");
  if (await more.getAttribute("aria-expanded") !== "true") await more.click({ timeout: 5000 });
  await sidebar().getByRole("link", { name: "Settings", exact: true }).click({ timeout: 5000 });
  await signOut();
  await signIn(B, pw("b"));
  await sidebar().getByText("BRAVO-ONLY-title").waitFor();
  await delivery.fulfill({ json: { chatId: aChat, replyId: "ALPHA-response" } });
  await settle();
  check("B never opens A's late acknowledgement or sees A's prompt or records",
    !page.url().includes(aChat) && !/ALPHA/.test(await bodyText()) && await sidebar().getByText("BRAVO-ONLY-title").isVisible());
  await signOut();

  for (const scenario of ["a different account in between", "A demoted from operator to viewer in between"] as const) {
    const demote = scenario !== "a different account in between";
    // 1. Sign in as A with the chat-list and search answers held.
    mode = "hold"; held = []; workspaceCalls.length = 0;
    await signIn(A, pw("a"));
    await sidebar().getByRole("button", { name: /Search/ }).first().waitFor({ timeout: 60000 });
    await openSearch("ALPHA");
    await page.waitForTimeout(800);
    await closeSearch();
    const kinds = held.map((h) => h.label.includes("search") ? "search" : "state");
    check(`[${scenario}] A's chat-list and search answers are held`, kinds.includes("state") && kinds.includes("search"), JSON.stringify(held.map((h) => h.label)));
    const originals = held; held = [];

    // 2. Sign out, then the next session.
    mode = "pass";
    await signOut();
    await settle();
    check(`[${scenario}] nothing of A's is on the page after signing out`, !/ALPHA/.test(await bodyText()), (await bodyText()).slice(0, 300));
    // The chat is renamed while A is signed out: the held answers know the old title, only a fresh answer knows the new one.
    const staleTitle = await rename(`ALPHA-V${Date.now() % 100000}-title`);
    if (!demote) {
      await signIn(B, pw("b"));
      await sidebar().getByText("BRAVO-ONLY-title").waitFor({ timeout: 60000 });
      await settle();
      check(`[${scenario}] B sees B's chats and no A content`, !/ALPHA/.test(await bodyText()));
      await signOut();
      await settle();
    } else {
      host.db.prepare("update users set role = 'viewer' where email = ?").run(A);
    }

    // 3. A signs back in (a viewer, in the second journey); then the ORIGINAL held answers are released.
    workspaceCalls.length = 0;
    await signIn(A, pw("a"));
    if (!demote) {
      // A fresh chat that the held answers cannot know about, and the old one renamed: only fresh answers can show these.
      await sidebar().getByText(title).waitFor({ timeout: 60000 });
      await openSearch("ALPHA");
      await page.getByRole("dialog").getByText(title).first().waitFor({ timeout: 30000 });
      await closeSearch();
    }
    for (const h of originals) await h.release();
    await settle();
    const text = await bodyText();
    check(`[${scenario}] the held answers, released late, show nothing stale and nothing of B's`, !/BRAVO/.test(text) && !text.includes(staleTitle) && (demote ? !/ALPHA/.test(text) : true), text.slice(0, 400));
    if (!demote) {
      check(`[${scenario}] fresh requests fill the page for the new session`, await sidebar().getByText(title).isVisible() && workspaceCalls.some((c) => c.includes("/workspace/state")), JSON.stringify(workspaceCalls));
      // A late search answer must not replace the fresh one either: search again and release another old answer afterwards is covered by the held search above.
      await openSearch("ALPHA");
      await page.getByRole("dialog").getByText(title).first().waitFor({ timeout: 30000 });
      check(`[${scenario}] search shows the fresh results, not the held ones`, !(await page.getByRole("dialog").innerText()).includes(staleTitle));
      await closeSearch();
    } else {
      check(`[${scenario}] a viewer sees no chats, no search and makes no workspace calls`, (await sidebar().getByRole("button", { name: /Search/ }).count()) === 0 && workspaceCalls.length === 0, JSON.stringify(workspaceCalls));
    }
    if (demote) {
      const count = catalogues;
      await page.goto(station, { waitUntil: "domcontentloaded" });
      await settle();
      check("a viewer opening a direct question link gets no composer or catalogue",
        catalogues === count && !(await page.getByLabel("Your question").count()) && !/ALPHA/.test(await bodyText()));
      host.db.prepare("update users set role = 'operator' where email = ?").run(A);
      await page.goto(base + "/settings", { waitUntil: "domcontentloaded" });
    }
    await signOut();
    await settle();
  }
} catch (e) {
  check("the run completed without an unexpected error", false, e instanceof Error ? e.stack ?? e.message : String(e));
  try { console.log("page text:", (await page.locator("body").innerText()).slice(0, 600)); console.log("url", page.url());} catch { /* page gone */ }
} finally {
  await browser.close();
  vite.kill();
  front.close();
  host.close();
  rmSync(dataDir, { recursive: true, force: true });
}
const failed = results.filter((r) => !r.ok);
console.log(`${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
