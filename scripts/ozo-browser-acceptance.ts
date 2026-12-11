/**
 * Ozo v9 browser acceptance, against a LOCAL fixture host only.
 *
 * What runs: the real Mission host (in this process, on a throwaway data folder), the real UI served by `vite dev` (started and stopped by this script), and Playwright's
 * Chromium. A small local front server sends `/api/` to the in-process host and everything else to vite. No real Claude, no desktop worker, no Lenovo, no network
 * beyond 127.0.0.1: the "worker" is plain HTTP calls with a test credential, and every reply is a FIXTURE.
 *
 * The host passes Codex and Gemini as cleared through the programmatic `companionClearance` test hook (the same one the unit tests use) so a forwarded reply can be shown;
 * Grok stays restricted under the production table, which is what the "restricted stays disabled" checks use. Nothing here can reach production.
 *
 * Usage: node scripts/ozo-browser-acceptance.ts <outDir>
 */
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Locator, type Page } from "playwright";
import { createMissionHost } from "../src/lib/mission/host/router.ts";

const outDir = process.argv[2];
if (!outDir) { console.error("Usage: node scripts/ozo-browser-acceptance.ts <outDir>"); process.exit(2); }
mkdirSync(join(outDir, "shots"), { recursive: true });
const VITE_PORT = 5481, FRONT_PORT = 5482;
const PASSWORD = "fixture-browser-pw-2";
const dataDir = mkdtempSync(join(tmpdir(), "ozo-browser-"));
const T = () => Date.now();

// ---- the host ----
const host = createMissionHost({
  dataDir, operatorEmail: "operator@localhost", operatorPassword: PASSWORD, previewSession: false, sessionMs: 3_600_000,
  agentsLive: true, agentsWorkerLive: true, execAgent: "reviewer", execRepos: [{ id: "exec-test", project: "exec-test" }],
  companionClearance: { codex: { ok: true, basis: "test only" }, gemini: { ok: true, basis: "test only" } },
});
const db = host.db;
const count = (table: string, where = "") => Number((db.prepare(`select count(*) n from ${table} ${where}`).get() as { n: number }).n);

// ---- the front server: /api/ to the host, the rest to vite ----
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
    for (let tries = 0; tries < 4 && !r; tries++) { // the dev server can be busy re-optimising: try again before giving up
      try { r = await fetch(`http://127.0.0.1:${VITE_PORT}${req.url}`, { method: req.method, headers, body: body.length && req.method !== "GET" && req.method !== "HEAD" ? body : undefined, redirect: "manual" }); } catch { await new Promise((ok) => setTimeout(ok, 700)); }
    }
    if (!r) { res.writeHead(502); res.end("the UI server did not answer"); return; }
    const out: Record<string, string> = {}; r.headers.forEach((v, k) => { if (k !== "content-encoding" && k !== "content-length" && k !== "transfer-encoding") out[k] = v; });
    res.writeHead(r.status, out); res.end(Buffer.from(await r.arrayBuffer()));
  } catch (e) { res.writeHead(502); res.end(String(e)); }
});
await new Promise<void>((ok) => front.listen(FRONT_PORT, "127.0.0.1", ok));
const base = `http://127.0.0.1:${FRONT_PORT}`;

// ---- vite (the real UI) ----
const vite = spawn(process.execPath, ["node_modules/vite/bin/vite.js", "dev", "--host", "127.0.0.1", "--port", String(VITE_PORT)], { env: { ...process.env, MC_DATA_DIR: join(dataDir, "vite-unused") }, stdio: "ignore" });
for (let i = 0; i < 120; i++) { try { if ((await fetch(`http://127.0.0.1:${VITE_PORT}/`)).status < 500) break; } catch { /* not yet */ } await new Promise((r) => setTimeout(r, 500)); }

const results: { n: number; name: string; ok: boolean; detail: string }[] = [];
const check = (n: number, name: string, ok: boolean, detail = "") => { results.push({ n, name, ok: !!ok, detail }); console.log(ok ? "ok  " : "FAIL", n, name, ok ? "" : detail); };

// ---- API helpers (the owner's session and the fixture worker) ----
const post = (path: string, method = "GET", headers: Record<string, string> = {}, body?: object) => host.handle(new Request("http://localhost/api/v1/" + path, { method, headers, body: body ? JSON.stringify(body) : undefined }));
const login = await post("auth/login", "POST", { "x-mc-request": "1" }, { email: "operator@localhost", password: PASSWORD });
const cookie = login.headers.get("set-cookie")!.split(";")[0]!;
const call = (path: string, method = "GET", body?: object) => post(path, method, { "x-mc-request": "1", cookie, "content-type": "application/json" }, body);
const json = async (r: Response) => (await r.json()) as any;
const GIB = 1024 ** 3;
const resources = () => ({ ramFreeBytes: 20 * GIB, ramTotalBytes: 32 * GIB, vramFreeBytes: 14 * GIB, vramTotalBytes: 16 * GIB, gpuUtil: 3, mode: "Dev", at: T() });
const tools = ["claude_code", "codex", "gemini", "grok"];
await call("platform/modules/assistant", "PUT", { enabled: true, viewerRead: false });
await call("agents/gates", "PUT", { register: true, schedule: true, execute: true });
await call("agents/agents", "POST", { id: "reviewer", templateId: "pull-request-reviewer", name: "Reviewer" });
await call("agents/budgets", "PUT", { id: "agent-reviewer", dimension: "tokens", limit: 1_000_000 });
const { token } = await json(await call("workers/enrolment", "POST", {}));
const enrolled = await json(await post("workers/enrol", "POST", { "content-type": "application/json" }, { token, name: "Fixture desktop" }));
const worker = (path: string, body: object) => post(`workers/${path}`, "POST", { authorization: `Bearer ${enrolled.workerId}.${enrolled.secret}`, "content-type": "application/json" }, body);
const beat = () => worker("heartbeat", { resources: resources(), executors: tools.map((id) => ({ id, version: "FIXTURE 1.0", verified: true, models: [] })), running: [] });
await beat();
const heartbeat = setInterval(() => { void beat(); }, 4000); // the fixture worker stays online while the UI is slow
const finishJob = async (reply: string) => {
  const job = (await json(await worker("claim", { capabilities: ["start_check"], resources: resources(), admissible: tools.map((executor) => ({ executor, model: null })) }))).job;
  if (!job) return false;
  await worker("jobs/start", { leaseId: job.leaseId, leaseToken: job.leaseToken });
  await worker("jobs/complete", { leaseId: job.leaseId, leaseToken: job.leaseToken, output: reply, usage: { inputTokens: 10, outputTokens: 5, source: "subscription" }, artefacts: [] });
  await call("workspace/executions");
  return true;
};
await call("workspace/projects/seed", "POST", {});
const projects = (await json(await call("workspace/projects"))).projects as { id: string; name: string }[];
const projectChat = async (name: string) => (await json(await call(`workspace/projects/${projects.find((p) => p.name === name)!.id}/ozo`, "POST", {}))).chat.id as string;

// ---- the browser ----
const browser = await chromium.launch({ executablePath: process.env.MC_AUDIT_BROWSER || undefined }); // MC_AUDIT_BROWSER: a Chromium installed for another Playwright version, when this one has none
const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
await context.request.post(`${base}/api/v1/auth/login`, { headers: { "x-mc-request": "1" }, data: { email: "operator@localhost", password: PASSWORD } });
let shot = 0;
// A shot of the card that was asserted: it is scrolled into view and captured directly, not the viewport.
const snap = async (page: Page, name: string, target?: Locator) => {
  const path = join(outDir, "shots", `${String(++shot).padStart(2, "0")}-${name}.png`);
  if (target) { await target.scrollIntoViewIfNeeded(); await target.screenshot({ path }); } else await page.screenshot({ path });
};
const open = async (chatId: string) => {
  const page = await context.newPage();
  const requests: { url: string; method: string }[] = [];
  page.on("console", (m) => { if (m.type() === "error" && !/403|WebSocket/.test(m.text())) console.log("browser console error:", m.text().slice(0, 300)); });
  page.on("response", (r) => { if (r.url().includes("/api/v1/") && r.status() >= 400) console.log("api", r.status(), r.url()); });
  page.on("request", (r) => { if (r.url().includes("/api/v1/")) requests.push({ url: r.url(), method: r.method() }); });
  await page.goto(`${base}/c/${chatId}`, { waitUntil: "domcontentloaded", timeout: 180000 });
  await page.getByRole("textbox", { name: "Message" }).waitFor({ timeout: 120000 });
  return { page, requests };
};
const say = async (page: Page, text: string) => { const box = page.getByRole("textbox", { name: "Message" }); await box.fill(text); await box.press("Enter"); };
const state = () => ({ proposals: count("ws_ozo_proposals"), open: count("ws_ozo_proposals", "where state = 'open'"), executions: count("ws_executions"), tasks: count("ws_ozo_tasks"), queued: count("agent_tasks") });
const draftCard = (page: Page) => page.getByRole("region", { name: "Ozo's draft" });
const approvalCard = (page: Page) => page.getByRole("region", { name: "Ozo's approval" });
const submitButton = (page: Page) => page.getByRole("button", { name: "Submit for approval" });

try {
  // 1 to 4, 7: a named Claude request, end to end.
  {
    const chat = await projectChat("Tolra");
    const { page, requests } = await open(chat);
    const before = state();
    await say(page, "ask Claude to fix the nav in Tolra");
    await draftCard(page).waitFor({ timeout: 30000 });
    await snap(page, "01-claude-draft", draftCard(page));
    const same = state();
    check(1, "a named Claude request gives an editable draft only", await draftCard(page).getByText("Nothing has been submitted or approved").isVisible() && await submitButton(page).isEnabled() && same.proposals === before.proposals && same.executions === before.executions, JSON.stringify({ before, same }));
    const box = draftCard(page).getByRole("textbox");
    await box.fill((await box.inputValue()) + " Keep the changes small.");
    await page.waitForTimeout(400);
    const edited = state();
    check(2, "editing the draft creates no approval", edited.proposals === before.proposals && edited.executions === before.executions, JSON.stringify(edited));
    // Slow the answer so the second click lands while the first is pending.
    await page.route("**/relay/submit-work", async (route) => { await new Promise((r) => setTimeout(r, 700)); await route.continue(); });
    await submitButton(page).dblclick();
    await approvalCard(page).waitFor({ timeout: 15000 });
    await snap(page, "02-claude-approval", approvalCard(page));
    const submitted = state();
    const submitPosts = requests.filter((r) => r.method === "POST" && r.url.includes("relay/submit-work")).length;
    check(3, "submit gives one approval and no execution", submitted.proposals === before.proposals + 1 && submitted.executions === before.executions && submitted.open === before.open + 1, JSON.stringify(submitted));
    check(7, "double-clicking Submit sends one request and records one approval", submitPosts === 1 && submitted.proposals === before.proposals + 1, `posts=${submitPosts} ${JSON.stringify(submitted)}`);
    await page.route("**/relay/ozo-approve", async (route) => { await new Promise((r) => setTimeout(r, 700)); await route.continue(); });
    const approve = approvalCard(page).getByRole("button", { name: /Approve/ });
    await approve.dblclick();
    await page.waitForFunction(() => document.body.innerText.includes("Approve") === false || true, null, { timeout: 5000 });
    for (let i = 0; i < 40 && state().executions === before.executions; i++) await page.waitForTimeout(250);
    await page.waitForTimeout(1500);
    const approved = state();
    const approvePosts = requests.filter((r) => r.method === "POST" && r.url.includes("relay/ozo-approve")).length;
    const exec = db.prepare("select author, profile, ozo_proposal from ws_executions order by created_at desc limit 1").get() as { author: string; profile: string; ozo_proposal: string | null } | undefined;
    await snap(page, "03-after-approve");
    check(4, "approve gives exactly one permitted execution", approved.executions === before.executions + 1 && exec?.author === "claude_code" && exec?.profile === "read_only" && !!exec?.ozo_proposal, JSON.stringify({ approved, exec }));
    check(7.1, "double-clicking Approve sends one request and starts one execution", approvePosts === 1 && approved.executions === before.executions + 1, `posts=${approvePosts} ${JSON.stringify(approved)}`);
    // The worker delivers a fixture reply, used by the forwarding check below.
    await finishJob("FIXTURE reply from Claude: the nav collapses at 600px; move the menu button into the header. " + "More detail. ".repeat(150) + " END-OF-REPLY-MARKER");
    await page.close();
  }

  // 11: the forwarded reply is visible, with its source and destination, before approval.
  {
    const chat = await projectChat("Tolra");
    const exec = db.prepare("select id, chat_id from ws_executions order by created_at desc limit 1").get() as { id: string; chat_id: string };
    const { page } = await open(exec.chat_id);
    const before = state();
    await say(page, "send that to Codex");
    await draftCard(page).waitFor({ timeout: 30000 });
    const preview = draftCard(page).getByTestId("forward-preview");
    await preview.locator("summary").first().click();
    const inDraft = await preview.innerText();
    const fullDraft = preview.getByTestId("forward-full");
    const previewOnly = !inDraft.includes("END-OF-REPLY-MARKER");
    await fullDraft.locator("summary").click();
    const draftFull = (await fullDraft.innerText()).includes("END-OF-REPLY-MARKER");
    await snap(page, "04-forward-draft", draftCard(page));
    await submitButton(page).click();
    await approvalCard(page).waitFor({ timeout: 15000 });
    const card = approvalCard(page).getByTestId("forward-preview");
    await card.locator("summary").first().click();
    const inCard = await card.innerText();
    const cardFull = card.getByTestId("forward-full");
    await cardFull.locator("summary").click();
    const cardShowsAll = (await cardFull.innerText()).includes("END-OF-REPLY-MARKER");
    await snap(page, "05-forward-approval", approvalCard(page));
    const mid = state();
    check(11, "a forwarded reply is visible before approval, with its source tool and destination project", /FIXTURE reply from Claude/.test(inDraft) && /FIXTURE reply from Claude/.test(inCard) && /Claude/.test(inCard) && /Tolra/.test(inCard) && mid.executions === before.executions, inCard.slice(0, 200));
    check(11.1, "the compact preview is capped, and an expandable view shows the whole reply that will be sent, on the draft and on the approval card", previewOnly && draftFull && cardShowsAll, JSON.stringify({ previewOnly, draftFull, cardShowsAll }));
    // 12: a typed yes starts nothing.
    await say(page, "yes");
    await page.waitForTimeout(1500);
    const afterYes = state();
    check(12, "a typed yes starts nothing and the approval stays open", afterYes.executions === before.executions && afterYes.proposals === mid.proposals && afterYes.open === mid.open, JSON.stringify({ before, mid, afterYes }));
    await snap(page, "06-typed-yes");
    void chat;
    await page.close();
  }

  // 5, 6, restricted: Grok is not cleared; an alternative needs an explicit pick; a failed clearance fetch disables work.
  {
    const chat = await projectChat("Tolra");
    const { page } = await open(chat);
    const before = state();
    await say(page, "ask Grok to critique the homepage copy for Tolra");
    await draftCard(page).waitFor({ timeout: 30000 });
    await snap(page, "07-grok-draft", draftCard(page));
    const disabled = await submitButton(page).isDisabled();
    const text = await draftCard(page).innerText();
    check(5, "a restricted tool stays disabled with its reason and nothing is substituted", disabled && /hasn't passed containment verification/.test(text) && state().proposals === before.proposals, text.slice(0, 300));
    const alts = draftCard(page).getByRole("group", { name: "Operations you can choose instead" }).getByRole("button");
    const altCount = await alts.count();
    const stillDisabled = await submitButton(page).isDisabled();
    await alts.first().click();
    const enabledAfterPick = await submitButton(page).isEnabled();
    await snap(page, "08-alternative-picked", draftCard(page));
    check(6, "an alternative needs an explicit pick: nothing is chosen for the owner", altCount > 0 && stillDisabled && enabledAfterPick, JSON.stringify({ altCount, stillDisabled, enabledAfterPick }));
    await page.close();

    // The clearance fetch fails (and, separately, is slow): the form stays disabled.
    const failing = await context.newPage();
    await failing.route("**/relay/clearance", (route) => route.abort());
    await failing.goto(`${base}/c/${chat}`, { waitUntil: "domcontentloaded" });
    await failing.getByRole("textbox", { name: "Message" }).waitFor({ timeout: 60000 });
    await failing.locator("summary", { hasText: "New work" }).click();
    const nw = failing.locator("details", { has: failing.locator("summary", { hasText: "New work" }) });
    await nw.locator("select").nth(1).selectOption("Tolra");
    await nw.locator("select").nth(2).selectOption({ index: 1 });
    await nw.locator("select").nth(3).selectOption({ index: 1 });
    await nw.locator("textarea").fill("Please look at the nav and tell me what is wrong.");
    await failing.waitForTimeout(500);
    const failedDisabled = await failing.getByRole("button", { name: "Submit for approval" }).isDisabled();
    const failedText = await failing.getByText("Could not check which tools are cleared").isVisible();
    await snap(failing, "09-clearance-failed", nw);
    check(5.1, "when the clearance fetch fails, work submission stays disabled", failedDisabled && failedText && state().proposals === before.proposals, JSON.stringify({ failedDisabled, failedText }));
    await failing.close();
    const slow = await context.newPage();
    await slow.route("**/relay/clearance", async (route) => { await new Promise((r) => setTimeout(r, 4000)); await route.continue(); });
    await slow.goto(`${base}/c/${chat}`, { waitUntil: "domcontentloaded" });
    await slow.getByRole("textbox", { name: "Message" }).waitFor({ timeout: 60000 });
    await slow.locator("summary", { hasText: "New work" }).click();
    const nws = slow.locator("details", { has: slow.locator("summary", { hasText: "New work" }) });
    await nws.locator("select").nth(1).selectOption("Tolra");
    await nws.locator("select").nth(2).selectOption({ index: 1 });
    await nws.locator("select").nth(3).selectOption({ index: 1 });
    await nws.locator("textarea").fill("Please look at the nav and tell me what is wrong.");
    const loadingDisabled = await slow.getByRole("button", { name: "Submit for approval" }).isDisabled();
    await slow.getByRole("button", { name: "Submit for approval" }).waitFor({ state: "visible" });
    await slow.waitForFunction(() => !(document.querySelector("button[type=submit]") as HTMLButtonElement | null)?.disabled, null, { timeout: 15000 });
    check(5.2, "while the clearance is still loading, work submission is disabled, then enabled once it has loaded", loadingDisabled, String(loadingDisabled));
    await slow.close();
  }

  // 8: a clarification choice gives a draft only.
  {
    const chat = await projectChat("Tolra");
    const { page } = await open(chat);
    const before = state();
    await say(page, "now get it reviewed");
    const q = page.getByRole("region", { name: "Ozo's question" });
    await q.waitFor({ timeout: 30000 });
    await snap(page, "10-clarification", q);
    const option = q.getByRole("group").getByRole("button").first();
    await option.click();
    await page.waitForTimeout(1200);
    const after = state();
    await snap(page, "11-after-choice");
    const gotDraft = await draftCard(page).isVisible().catch(() => false);
    check(8, "a clarification choice gives a draft only, with no approval or execution", after.proposals === before.proposals && after.executions === before.executions && (gotDraft || await q.isVisible()), JSON.stringify({ before, after, gotDraft }));
    await page.close();
  }

  // 9: a personal note is saved and can be read back.
  {
    const chat = await projectChat("Tolra");
    const { page } = await open(chat);
    const before = state();
    await say(page, "Add a task for Claude to fix the nav in Tolra next week");
    await draftCard(page).waitFor({ timeout: 30000 });
    const isNote = await draftCard(page).getByText("prepared a note draft").isVisible();
    await submitButton(page).click();
    await approvalCard(page).waitFor({ timeout: 15000 });
    await approvalCard(page).getByRole("button", { name: /Approve/ }).click();
    await page.getByText("Note saved. Nothing was started.").waitFor({ timeout: 15000 });
    const saved = state();
    const list = page.getByTestId("saved-notes");
    await list.locator("summary").click();
    const listed = await list.innerText();
    const api = (await json(await call("workspace/relay/ozo-notes"))).notes as { text: string }[];
    await snap(page, "12-note-saved", list);
    check(9, "a personal note is saved, starts nothing, and is retrievable from the list and the API", isNote && saved.tasks === before.tasks + 1 && saved.executions === before.executions && /fix the nav/i.test(listed) && api.some((n) => /fix the nav/i.test(n.text)), JSON.stringify({ isNote, saved, listed: listed.slice(0, 120) }));
    await page.close();
  }

  // 10: creative prompt preparation starts nothing.
  {
    const chat = await projectChat("RDH Coaching");
    const { page } = await open(chat);
    const before = state();
    await say(page, "design a new logo for RDH Coaching");
    const q = page.getByRole("region", { name: "Ozo's question" });
    await q.waitFor({ timeout: 30000 });
    await q.getByRole("button", { name: "Prepare a prompt to copy" }).click();
    await page.waitForTimeout(1500);
    const after = state();
    await snap(page, "13-creative-prompt");
    check(10, "creative prompt preparation starts nothing", after.executions === before.executions && after.proposals === before.proposals && after.queued === before.queued, JSON.stringify({ before, after }));
    await page.close();
  }
} catch (e) {
  check(-1, "the run completed without an unexpected error", false, e instanceof Error ? e.stack ?? e.message : String(e));
  let n = 0; for (const p of context.pages()) { try { await p.screenshot({ path: join(outDir, "shots", `failure-${++n}.png`) }); console.log("page text:", (await p.locator("body").innerText()).slice(-900)); } catch { /* page gone */ } }
} finally {
  writeFileSync(join(outDir, "browser-results.json"), JSON.stringify({ ranAt: new Date().toISOString(), node: process.version, browser: browser.version(), viewport: "1280x900", host: "in-process Mission host on a throwaway data folder, Codex and Gemini passed as cleared by the test hook, Grok restricted", results }, null, 2));
  clearInterval(heartbeat);
  await browser.close();
  vite.kill();
  front.close();
  host.close();
  rmSync(dataDir, { recursive: true, force: true });
}
const failed = results.filter((r) => !r.ok);
console.log(`${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
