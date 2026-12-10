/**
 * Mission tests. Every model and every research tool here is a labelled FIXTURE defined in this file, so these tests
 * prove Mission Control's own behaviour (planning, persistence, budgets, cancellation, recovery, citations, artefacts),
 * not any live provider or website. The live run is recorded separately in the report.
 */
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, it } from "node:test";
import { applyMigrations } from "./db.ts";
import type { SessionUser } from "./auth.ts";
import { createWorkspace } from "./workspace-router.ts";
import type { Adapter } from "./workspace-adapters.ts";
import { checkClaims, fitSourceBlock, missionTitle, parseQueries, pickTeam, reviewAccepts, unknownCitations } from "./workspace-missions.ts";
import { isPrivateAddress, publicFetch, type Tool } from "./workspace-tools.ts";

const dirs: string[] = [];
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

type Call = { model: string; system: string; prompt: string };
function fixtureModel(id: string, local: boolean, opts: { slowMs?: number; draft?: string } = {}): Adapter & { calls: Call[] } {
  const calls: Call[] = [];
  return {
    calls, id, provider: id, method: local ? "local" : "api", label: `FIXTURE ${id}`,
    async status() { return { state: "connected", detail: "fixture" }; },
    async models() { return [{ id: `${id}-model`, label: `FIXTURE ${id} model`, local, price: local ? null : { inputPerM: 2, outputPerM: 10 }, contextTokens: null }]; },
    async stream(model, system, turns, _o, hooks) {
      const prompt = turns[0]!.content;
      calls.push({ model, system, prompt });
      let text = "Notes: evidence suggests X [S1].";
      if (system.includes("plan research")) text = '{"queries": ["local ai tools", "ai coding agents"]}';
      else if (system.includes("You are the writer") && system.includes("revising")) text = "## Ideas (revised)\n1. Idea one [S1]";
      else if (system.includes("You are the writer")) text = opts.draft ?? "## Ideas\n1. Idea one [S1]\n2. Idea two [S2]";
      else if (system.includes("You are the reviewer")) text = "## Evidence check\nIdea two overstates [S2].\n## Editorial\nFine.\nVERDICT: REVISE";
      for (const w of text.split(/(?<= )/)) {
        if (hooks.signal.aborted) throw Object.assign(new Error("aborted"), { name: "AbortError" });
        hooks.delta(w);
        await new Promise((r) => setTimeout(r, opts.slowMs ?? 0));
      }
      if (hooks.signal.aborted) throw new Error("aborted");
      return { text, inputTokens: 1000, outputTokens: 100, stop: "end_turn" };
    },
  };
}
const fixtureTools = (log: string[] = []): Tool[] => ["hacker_news", "github", "wikipedia", "fetch_page"].map((id) => ({
  id, label: `FIXTURE ${id}`, description: "fixture",
  async run(input) { log.push(`${id}:${input}`); return { ok: true, text: "fixture", sources: [{ url: `https://example.org/${id}/${encodeURIComponent(input)}`, title: `FIXTURE ${id} result for ${input}`, excerpt: "fixture excerpt" }] }; },
}));

function setup(adapters: Adapter[], opts: { db?: DatabaseSync; tools?: Tool[]; prices?: Record<string, { inputPerM: number; outputPerM: number }> } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "mc-mission-"));
  dirs.push(dir);
  let db = opts.db;
  if (!db) {
    db = new DatabaseSync(":memory:");
    db.exec("pragma foreign_keys = on");
    applyMigrations(db);
    db.prepare("insert into users (id, email, password_hash, role, created_at) values ('u1', 'owner@localhost', 'x', 'operator', 0)").run();
    db.prepare("insert into users (id, email, password_hash, role, created_at) values ('u2', 'other@localhost', 'x', 'operator', 0)").run();
  }
  const ws = createWorkspace(db, { adapters, secretsDir: join(dir, "secrets"), prices: () => opts.prices ?? { "cloud-model": { inputPerM: 2, outputPerM: 10 } }, tools: opts.tools ?? fixtureTools(), runMissions: false });
  const call = async (method: string, path: string, body?: object, who = "u1") => {
    const user: SessionUser = { id: who, email: `${who}@localhost`, role: "operator", sessionId: "s", expiresAt: Infinity, preview: false };
    const request = new Request(`http://127.0.0.1/api/v1/workspace/${path}`, { method });
    const res = await ws.handle({ request, path: `/api/v1/workspace/${path}`, url: new URL(request.url), json: (b, s = 200) => new Response(JSON.stringify(b), { status: s }), user: () => user, allowed: () => true, read: async () => (body ?? {}) as Record<string, unknown> });
    return { status: res.status, res, json: async () => (await res.json()) as Record<string, any> };
  };
  return { db, ws, call };
}

it("pure parts: queries, citations and team choice", () => {
  assert.deepEqual(parseQueries('Sure! {"queries": ["a b c", "d e f"]}', "x"), ["a b c", "d e f"]);
  assert.deepEqual(parseQueries("1. local llm youtube\n2. ai agents 2026", "x"), ["local llm youtube", "ai agents 2026"]);
  assert.equal(parseQueries("", "Research content opportunities for Build AI Here").length, 1);
  assert.deepEqual(unknownCitations("a [S1] b [S4] c [S0]", 3), ["S4", "S0"]);
  assert.equal(reviewAccepts("All good.\nVERDICT: ACCEPT"), true);
  assert.equal(reviewAccepts("- Unsupported claims: the Yale article is not in the sources.\nVERDICT: ACCEPT"), false, "a review that names unsupported claims cannot accept");
  assert.equal(reviewAccepts("No unsupported claims found.\nVERDICT: ACCEPT"), true);
  assert.equal(reviewAccepts("VERDICT: REVISE"), false);
  assert.equal(reviewAccepts("Unsupported or overstated claims: none.\nVERDICT: ACCEPT"), true);
  assert.equal(missionTitle("Research content opportunities for Build AI Here and produce five YouTube video ideas with supporting evidence"), "Research content opportunities for Build AI Here and produce five YouTube video…");
  assert.equal(missionTitle("Short one. Then more"), "Short one");
  const src = [
    { n: 1, title: "Show HN: Track AI trends in real time", url: "https://news.ycombinator.com/item?id=1", excerpt: "312 points, 88 comments, 2026-11-02" },
    { n: 2, title: "ollama/ollama", url: "https://github.com/ollama/ollama", excerpt: "150,000 stars; last push 2026-12-01. Get up and running with Llama and other models." },
  ];
  assert.deepEqual(checkClaims("- **Evidence**: A Show HN tracker drew 312 points [S1].\n- Ollama has 150000 stars [S2].", src, "Build AI Here"), [], "supported specifics pass");
  const invented = checkClaims("1. **Evidence**: The Budget Lab at Yale found 47% of jobs changed [S1].", src, "Build AI Here");
  assert.equal(invented.length, 1);
  assert.deepEqual(invented[0]!.missing.sort(), ["47", "The Budget Lab at Yale"].sort());
  assert.deepEqual(checkClaims("See [S9].", src, "x")[0]!.missing, ["the cited source does not exist"]);
  assert.deepEqual(checkClaims("- **Evidence**: A Hacker News post on GitHub tools [S1, S2].", src, "x"), [], "site names and grouped citations are understood");
  assert.equal(checkClaims("Projects like The Budget Lab at Yale [S1, S2].", src, "x").length, 1, "grouped citations are checked");
  assert.deepEqual(unknownCitations("a [S1, S7] b", 3), ["S7"]);
  assert.deepEqual(checkClaims("- Mentions AI trends in real time [S1].", src, "x"), [], "a sentence-initial capital is not a name");
  assert.deepEqual(checkClaims("No citations here, The Budget Lab at Yale.", src, "x"), [], "uncited lines are the reviewer's job");
  const many = Array.from({ length: 40 }, (_, i) => ({ n: i + 1, title: `Source ${i + 1}`, url: `https://example.com/${i + 1}`, retrievedAt: 0, excerpt: "x".repeat(400) }));
  assert.equal(fitSourceBlock(many.slice(0, 2), 10_000).includes("x".repeat(400)), true, "short lists are untouched");
  const fitted = fitSourceBlock(many, 6_000);
  assert.ok(fitted.length <= 6_000, "the list fits its budget");
  assert.ok(fitted.startsWith("[S1] Source 1"), "numbering is kept");
  const tight = fitSourceBlock(many, 2_000);
  assert.ok(tight.length <= 2_000 && /further sources left out/.test(tight), "sources that cannot fit are named as left out");
  const local = { adapter: "ollama", model: "q", label: "Q", local: true, price: null };
  const cloud = { adapter: "anthropic", model: "s", label: "S", local: false, price: { inputPerM: 2, outputPerM: 10 } };
  const prefs = { everyday: "s", deep: "o", local: "q" };
  const both = pickTeam([local, cloud], prefs, false)!;
  assert.equal(both.writer.model, "q");
  assert.equal(both.researcher.model, "s");
  assert.equal(both.reviewer.model, "s");
  assert.equal(both.selfReview, false);
  const alone = pickTeam([local, cloud], prefs, true)!;
  assert.equal(alone.reviewer.model, "q");
  assert.equal(alone.selfReview, true);
  assert.equal(pickTeam([], prefs, false), null);
});

it("a local-only mission runs every step, logs tools and sources, labels the self review, and saves an artefact", async () => {
  const local = fixtureModel("ollama", true);
  const toolLog: string[] = [];
  const { call, ws, db } = setup([local], { tools: fixtureTools(toolLog) });
  const created = await call("POST", "missions", { objective: "Research content opportunities for a channel and produce five video ideas with evidence", localOnly: true });
  assert.equal(created.status, 201);
  const id = (await created.json()).mission.id as string;
  await ws.missions.pump();
  const view = await (await call("GET", `missions/${id}`)).json();
  assert.equal(view.mission.state, "completed", view.mission.error);
  assert.deepEqual(view.steps.map((s: { role: string; state: string }) => `${s.role}:${s.state}`), ["plan:done", "gather:done", "analyse:done", "draft:done", "review:done", "revise:done", "deliver:done"]);
  assert.ok(toolLog.includes("hacker_news:local ai tools") && toolLog.includes("hacker_news:ai coding agents"), toolLog.join());
  assert.deepEqual(toolLog.filter((t) => t.startsWith("github:")), ["github:local ai tools"], "repository search gets the first query only");
  assert.ok(view.toolCalls.length >= 4 && view.sources.length >= 4, `${view.toolCalls.length} calls, ${view.sources.length} sources`);
  assert.match(view.steps[4].instruction, /Self review/);
  const reviewCall = local.calls.find((c) => c.system.includes("You are the reviewer"))!;
  assert.match(reviewCall.system, /self review/);
  assert.match(reviewCall.prompt, /<sources>/);
  const art = await (await call("GET", `artefacts/${view.mission.result}`)).json();
  assert.match(art.artefact.content, /## Sources/);
  assert.match(art.artefact.content, /\[S1\] \[FIXTURE hacker_news/);
  assert.match(art.artefact.content, /self review by the same model/);
  assert.match(art.artefact.content, /revised/);
  assert.equal(Number((db.prepare("select coalesce(sum(cost_micro),0) s from ws_usage").get() as { s: number }).s), 0, "no cloud spending");
  // Another owner cannot see it.
  assert.equal((await call("GET", `missions/${id}`, undefined, "u2")).status, 404);
  assert.equal((await call("GET", `artefacts/${view.mission.result}`, undefined, "u2")).status, 404);
});

it("two runtimes collaborate, spending is reserved then settled, and a too-small mission budget sends nothing", async () => {
  const local = fixtureModel("ollama", true);
  const cloud = fixtureModel("anthropic", false);
  const { call, ws, db } = setup([local, cloud], { prices: { "anthropic-model": { inputPerM: 2, outputPerM: 10 } } });
  await call("PUT", "settings", { models: { everyday: "anthropic-model", deep: "anthropic-model", local: "ollama-model" } });
  const id = (await (await call("POST", "missions", { objective: "Research local AI tooling and write three ideas with evidence" })).json()).mission.id as string;
  await ws.missions.pump();
  const view = await (await call("GET", `missions/${id}`)).json();
  assert.equal(view.mission.state, "completed", view.mission.error);
  assert.equal(view.mission.plan.team.selfReview, false);
  assert.ok(cloud.calls.some((c) => c.system.includes("You are the researcher")));
  assert.ok(cloud.calls.some((c) => c.system.includes("You are the reviewer") && c.system.includes("You did not write the draft")));
  assert.ok(local.calls.some((c) => c.system.includes("You are the writer")));
  const usage = db.prepare("select cost_micro, estimated from ws_usage where mission_id = ? and adapter = 'anthropic'").all(id) as { cost_micro: number; estimated: number }[];
  assert.equal(usage.length, 2);
  for (const u of usage) { assert.equal(u.cost_micro, 3000); assert.equal(u.estimated, 0); }
  assert.equal(view.mission.spentMicro, 6000);

  await call("PUT", "settings", { limits: { monthMicro: 90_000_000, chatMicro: 3_000_000, missionMicro: 100 } });
  const before = cloud.calls.length;
  const id2 = (await (await call("POST", "missions", { objective: "Research local AI tooling and write three ideas with evidence" })).json()).mission.id as string;
  await ws.missions.pump();
  const v2 = await (await call("GET", `missions/${id2}`)).json();
  assert.equal(v2.mission.state, "failed");
  assert.match(v2.mission.error, /budget.*Nothing was sent/);
  assert.equal(cloud.calls.length, before, "the cloud model was never called");
});

it("cancelling stops the running step and the rest of the plan", async () => {
  const local = fixtureModel("ollama", true, { slowMs: 30 });
  const { call, ws } = setup([local]);
  const id = (await (await call("POST", "missions", { objective: "Research something slowly for the cancel test", localOnly: true })).json()).mission.id as string;
  const run = ws.missions.pump();
  await new Promise((r) => setTimeout(r, 120));
  assert.equal((await call("POST", `missions/${id}/cancel`)).status, 200);
  await run;
  const view = await (await call("GET", `missions/${id}`)).json();
  assert.equal(view.mission.state, "cancelled");
  assert.ok(view.steps.every((s: { state: string }) => ["done", "cancelled"].includes(s.state)));
  assert.equal(view.steps.at(-1).state, "cancelled");
  // Retry picks up where it stopped.
  await call("POST", `missions/${id}/retry`);
  await ws.missions.pump();
  assert.equal((await (await call("GET", `missions/${id}`)).json()).mission.state, "completed");
});

it("after a restart an interrupted mission resumes; finished steps are not run again", async () => {
  const local = fixtureModel("ollama", true);
  const first = setup([local]);
  const id = (await (await first.call("POST", "missions", { objective: "Research local AI tooling for the restart test", localOnly: true })).json()).mission.id as string;
  // Pretend the service stopped during the draft step.
  first.db.prepare("update ws_missions set state = 'executing' where id = ?").run(id);
  first.db.prepare("update ws_steps set state = 'done', output = ? where mission_id = ? and role = 'plan'").run('{"queries":["a b c"]}', id);
  first.db.prepare("update ws_steps set state = 'done', output = 'ok' where mission_id = ? and role in ('gather','analyse')").run(id);
  first.db.prepare("insert into ws_sources (id, tool_call_id, mission_id, message_id, url, title, excerpt, retrieved_at) values ('s1', null, ?, null, 'https://example.org/a', 'FIXTURE source', 'x', 1)").run(id);
  first.db.prepare("update ws_steps set state = 'running', attempts = 1 where mission_id = ? and role = 'draft'").run(id);
  first.ws.close();
  const local2 = fixtureModel("ollama", true);
  const second = setup([local2], { db: first.db });
  await second.ws.missions.pump();
  const view = await (await second.call("GET", `missions/${id}`)).json();
  assert.equal(view.mission.state, "completed", view.mission.error);
  assert.ok(!local2.calls.some((c) => c.system.includes("plan research")), "the plan step was not run again");
  assert.equal(view.steps.find((s: { role: string }) => s.role === "draft").attempts, 2);
  assert.ok(view.events.some((e: { kind: string }) => e.kind === "state"));
});

it("citations to sources that do not exist are flagged in the deliverable", async () => {
  const local = fixtureModel("ollama", true, { draft: "1. Idea [S1] and [S99]" });
  const { call, ws } = setup([local]);
  const id = (await (await call("POST", "missions", { objective: "Research for the citation test please", localOnly: true, maxRounds: 1 })).json()).mission.id as string;
  await ws.missions.pump();
  const view = await (await call("GET", `missions/${id}`)).json();
  assert.equal(view.steps.find((s: { role: string }) => s.role === "revise").state, "skipped");
  const reviewer = local.calls.find((c) => c.system.includes("You are the reviewer"))!;
  assert.match(reviewer.prompt, /do not match any source: S99/);
  const art = await (await call("GET", `artefacts/${view.mission.result}`)).json();
  assert.match(art.artefact.content, /Citation check: S99 does not match/);
});

it("artefacts keep versions, can be reused in a chat as a cited reference, and download as a file", async () => {
  const local = fixtureModel("ollama", true);
  const { call } = setup([local]);
  const a1 = (await (await call("POST", "artefacts", { title: "Video ideas", kind: "markdown", content: "Idea: local AI on a budget GPU" })).json()).artefact;
  const a2 = (await (await call("PUT", `artefacts/${a1.id}`, { content: "Idea: local AI on a 16 GB GPU" })).json()).artefact;
  assert.equal(a2.version, 2);
  assert.equal((await call("PUT", `artefacts/${a1.id}`, { content: "stale edit" })).status, 409);
  const list = (await (await call("GET", "artefacts")).json()).artefacts;
  assert.deepEqual(list.map((a: { id: string }) => a.id), [a2.id]);
  const detail = await (await call("GET", `artefacts/${a1.id}`)).json();
  assert.deepEqual(detail.versions.map((v: { version: number }) => v.version), [1, 2]);
  const chat = (await (await call("POST", "chats", {})).json()).chat;
  const sent = await (await call("POST", `chats/${chat.id}/messages`, { content: "Turn the attached ideas into a title", artefactIds: [a2.id], choice: { kind: "local" } })).json();
  for (let i = 0; i < 200 && local.calls.length === 0; i++) await new Promise((r) => setTimeout(r, 5));
  await new Promise((r) => setTimeout(r, 30));
  assert.match(local.calls[0]!.prompt, /Artefact: Video ideas \(version 2\)[\s\S]*16 GB GPU/);
  const reply = await (await call("GET", `chats/${chat.id}`)).json();
  const r = reply.messages.find((m: { id: string }) => m.id === sent.reply.id);
  assert.ok(r.refs.some((x: { kind: string; id: string }) => x.kind === "artefact" && x.id === a2.id));
  const file = await call("GET", `artefacts/${a2.id}/download`);
  assert.match(file.res.headers.get("content-disposition") ?? "", /attachment; filename="Video ideas-v2.md"/);
  assert.equal(await file.res.text(), "Idea: local AI on a 16 GB GPU");
  assert.equal((await call("POST", `chats/${chat.id}/messages`, { content: "x", artefactIds: [a2.id] }, "u2")).status, 404);
});

it("the public fetcher refuses this machine, the private network and Tailscale", async () => {
  for (const a of ["127.0.0.1", "10.1.2.3", "192.168.1.10", "172.20.0.1", "100.101.102.103", "169.254.169.254", "::1", "fd00::1", "fe80::1", "::ffff:127.0.0.1", "0.0.0.0"]) assert.equal(isPrivateAddress(a), true, a);
  for (const a of ["1.1.1.1", "140.82.112.3", "2606:4700::1111"]) assert.equal(isPrivateAddress(a), false, a);
  const signal = AbortSignal.timeout(5000);
  for (const url of ["http://127.0.0.1:5180/api/v1/state", "http://localhost/", "https://homelab.example.ts.net/", "file:///etc/passwd", "http://user:pw@example.org/", "http://[::1]/"]) {
    await assert.rejects(publicFetch(url, signal), url);
  }
});

it("the runner keeps picking up new missions after finding the queue empty", async () => {
  const local = fixtureModel("ollama", true);
  const { call, ws } = setup([local]);
  await ws.missions.pump();
  assert.equal(ws.missions.runner().busy, false);
  const id = (await (await call("POST", "missions", { objective: "Research something after an idle check", localOnly: true })).json()).mission.id as string;
  await ws.missions.pump();
  assert.equal((await (await call("GET", `missions/${id}`)).json()).mission.state, "completed");
});

it("two runners on one database never run the same mission at once", async () => {
  const a = fixtureModel("ollama", true, { slowMs: 5 });
  const first = setup([a]);
  const b = fixtureModel("ollama", true, { slowMs: 5 });
  const second = setup([b], { db: first.db });
  const id = (await (await first.call("POST", "missions", { objective: "Research something for the two runner test", localOnly: true })).json()).mission.id as string;
  await Promise.all([first.ws.missions.pump(), second.ws.missions.pump()]);
  const view = await (await first.call("GET", `missions/${id}`)).json();
  assert.equal(view.mission.state, "completed", view.mission.error);
  assert.ok(a.calls.length === 0 || b.calls.length === 0, `both runners worked on it: ${a.calls.length} and ${b.calls.length}`);
  assert.ok(view.steps.every((s: { attempts: number; role: string }) => s.attempts <= 1), "no step ran twice");
});

it("the office sees finished mission steps and chat replies as real runs, under their real routes", async () => {
  const local = fixtureModel("ollama", true);
  const cloud = fixtureModel("anthropic", false);
  const { call, ws } = setup([local, cloud], { prices: { "anthropic-model": { inputPerM: 2, outputPerM: 10 } } });
  await call("PUT", "settings", { models: { everyday: "anthropic-model", deep: "anthropic-model", local: "ollama-model" } });
  assert.deepEqual(ws.office(), { tasks: [], runs: [], reviews: [] }, "nothing happened, so nothing is shown");
  await call("POST", "missions", { objective: "Research local AI tooling for the office test" });
  await ws.missions.pump();
  const office = ws.office() as { runs: { providerId: string; modelId: string; outcome: string; locality: string }[]; tasks: unknown[]; reviews: unknown[] };
  assert.ok(office.runs.some((r) => r.providerId === "cloud-anthropic" && r.modelId === "anthropic-model" && r.locality === "cloud"));
  assert.ok(office.runs.some((r) => r.providerId === "local-ollama" && r.modelId === "ollama-model" && r.locality === "local"));
  assert.equal(office.tasks.length, 0, "nothing is running any more");
  assert.equal(office.reviews.length, 0);
});

it("a session that ends while model discovery is pending creates no mission (RC3 review)", async () => {
  // A FIXTURE runtime whose model list waits until the test lets it answer, as a slow provider would.
  let answer: () => void = () => undefined;
  const pending = new Promise<void>((r) => { answer = r; });
  let asked = false;
  const base = fixtureModel("ollama", true);
  const slow: Adapter = { ...base, async models(signal: AbortSignal) { asked = true; await pending; return base.models(signal); } };
  const { db, ws } = setup([slow]);
  let session = "s1";
  const user = (): SessionUser | null => (session ? { id: "u1", email: "u1@localhost", role: "operator", sessionId: session, expiresAt: Infinity, preview: false } : null);
  const request = new Request("http://127.0.0.1/api/v1/workspace/missions", { method: "POST" });
  const res = ws.handle({ request, path: "/api/v1/workspace/missions", url: new URL(request.url), json: (b, s = 200) => new Response(JSON.stringify(b), { status: s }), user, allowed: () => true, read: async () => ({ objective: "FIXTURE: research local AI tools for a small team", localOnly: true }) });
  while (!asked) await new Promise((r) => setTimeout(r, 5));
  session = ""; // signed out (or the session expired) while the providers were being asked
  answer();
  const done = await res;
  assert.equal(done.status, 401, await done.clone().text());
  assert.equal(Number((db.prepare("select count(*) as n from ws_missions").get() as { n: number }).n), 0, "no mission");
  assert.equal(Number((db.prepare("select count(*) as n from ws_steps").get() as { n: number }).n), 0, "and no steps");
});
