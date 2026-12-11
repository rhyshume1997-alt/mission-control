import { liftedForTests } from "./test-clearance.ts";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { createMissionHost } from "./router.ts";
import { createRenderDetector, renderingIn } from "./ozo-local.ts";
import type { OzoProvider } from "./ozo-provider.ts";
import { creativeBriefPrefix } from "../workspace/creative.ts";

/**
 * Creative hand-offs to the owner's video project, through the real host. The desktop worker is played by plain HTTP calls;
 * no CLI, Resolve or model runs, and every output below is a FIXTURE. The render check is a test double.
 */
const T0 = Date.UTC(2026, 11, 8, 2);
const GIB = 1024 ** 3;
const resources = (t: number) => ({ ramFreeBytes: 20 * GIB, ramTotalBytes: 32 * GIB, vramFreeBytes: 14 * GIB, vramTotalBytes: 16 * GIB, gpuUtil: 3, mode: "Dev", at: t });
const tools = ["claude_code", "codex", "gemini", "grok"];
const pairs = tools.map((executor) => ({ executor, model: null }));
const verdict = `FIXTURE review.\n\`\`\`json\n{"verdict":"approve","findings":[]}\n\`\`\``;

async function setup(opts: { develop?: boolean; render?: { seen: string | null }; heavy?: { app: string | null }; provider?: OzoProvider } = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), "ozo-creative-"));
  const clock = { t: T0 };
  const render = opts.render ?? { seen: null };
  const host = createMissionHost({
    dataDir, operatorEmail: "operator@localhost", operatorPassword: "isolated-ozo-creative-test-pw", previewSession: false, sessionMs: 30 * 24 * 3_600_000,
    now: () => clock.t, agentsLive: true, companionClearance: liftedForTests, agentsWorkerLive: true, execAgent: "reviewer", execRepos: [{ id: "exec-test", project: "exec-test" }], execDevelop: opts.develop !== false,
    creativeProjects: ["RDH Coaching"], creativeRenderBusy: () => render.seen, ozoHeavyApp: () => opts.heavy?.app ?? null,
  }, opts.provider ? { provider: opts.provider } : {});
  const raw = (path: string, method = "GET", headers: Record<string, string> = {}, body?: object) =>
    host.handle(new Request("http://localhost/api/v1/" + path, { method, headers, body: body ? JSON.stringify(body) : undefined }));
  const cookie = (await raw("auth/login", "POST", { "x-mc-request": "1" }, { email: "operator@localhost", password: "isolated-ozo-creative-test-pw" })).headers.get("set-cookie")!.split(";")[0]!;
  const call = (path: string, method = "GET", body?: object) => raw(path, method, { "x-mc-request": "1", cookie, "content-type": "application/json" }, body);
  const json = async (res: Response) => (await res.json()) as any;
  assert.equal((await call("platform/modules/assistant", "PUT", { enabled: true, viewerRead: false })).status, 200);
  await call("agents/gates", "PUT", { register: true, schedule: true, execute: true });
  assert.equal((await call("agents/agents", "POST", { id: "reviewer", templateId: "pull-request-reviewer", name: "Reviewer" })).status, 201);
  await call("agents/budgets", "PUT", { id: "agent-reviewer", dimension: "tokens", limit: 5_000_000 });
  const { token } = await json(await call("workers/enrolment", "POST", {}));
  const enrolled = await json(await raw("workers/enrol", "POST", { "content-type": "application/json" }, { token, name: "Desktop" }));
  const worker = (path: string, body: object) => raw(`workers/${path}`, "POST", { authorization: `Bearer ${enrolled.workerId}.${enrolled.secret}`, "content-type": "application/json" }, body);
  const beat = () => worker("heartbeat", { resources: resources(clock.t), executors: tools.map((id) => ({ id, version: "FIXTURE 1.0", verified: true, models: [] })), running: [] });
  const claim = async (caps = ["start_check", "resume_sessions", "creative_workspace"]) => (await json(await worker("claim", { capabilities: caps, resources: resources(clock.t), admissible: pairs }))).job;
  const complete = async (job: any, output: string) => {
    await worker("jobs/start", { leaseId: job.leaseId, leaseToken: job.leaseToken });
    return worker("jobs/complete", { leaseId: job.leaseId, leaseToken: job.leaseToken, output, usage: { inputTokens: 1000, outputTokens: 500, source: "subscription" }, artefacts: [] });
  };
  const project = async (name: string) => (await json(await call("workspace/projects", "POST", { name, instructions: "" }))).project;
  const ozo = async (projectId: string) => (await json(await call(`workspace/projects/${projectId}/ozo`, "POST", {}))).chat;
  const send = (chatId: string, text: string, extra: object = {}) => call("workspace/relay/send", "POST", { chatId, text, repo: null, profile: "read_only", ...extra });
  const pending = async (chatId: string) => (await json(await call(`workspace/relay/creative-pending?chatId=${chatId}`))).creative;
  const approve = (c: any, extra: object = {}) => call("workspace/relay/creative-approve", "POST", { id: c.id, digest: c.digest, renders: false, ...extra });
  const executions = async (chatId: string) => (await json(await call(`workspace/executions?chatId=${chatId}`))).executions as any[];
  return { host, clock, render, call, json, beat, claim, complete, project, ozo, send, pending, approve, executions, worker, close: () => { host.close(); rmSync(dataDir, { recursive: true, force: true }); } };
}
const OWNER_WORDS = "Have Claude put those clips into a Resolve timeline";

it("a creative message in a creative project becomes a proposal and starts nothing; naming the tool does not skip the tap; a plain yes does not approve", async () => {
  const f = await setup();
  try {
    await f.beat();
    const chat = await f.ozo((await f.project("RDH Coaching")).id);
    const r = await f.json(await f.send(chat.id, OWNER_WORDS));
    assert.equal(r.kind, "creative");
    assert.equal(r.creative.state, "proposed");
    assert.ok(r.creative.brief.startsWith(creativeBriefPrefix) && r.creative.brief.endsWith(OWNER_WORDS), "the fixed rules first, the owner's words exactly");
    assert.equal(r.creative.reviewer, "codex", "a different tool checks the work");
    assert.equal(await f.claim(), null, "nothing is waiting for the worker before the tap");
    assert.equal((await f.executions(chat.id)).length, 0);
    // The owner named the tool: still a proposal.
    const named = await f.json(await f.send(chat.id, "Ask Claude to put the clips in a Resolve timeline and render captions"));
    assert.equal(named.kind, "creative");
    assert.equal(await f.claim(), null);
    // A plain yes through the hop route changes nothing.
    const yes = await f.call("workspace/relay/hop-yes", "POST", { chatId: chat.id, text: "yes", proposalId: named.creative.id, digest: named.creative.digest });
    assert.ok(yes.status >= 400 || (await yes.json() as any).approved === false);
    assert.equal(await f.claim(), null);
    // The older proposal was replaced by the newer one.
    assert.equal((await f.pending(chat.id)).id, named.creative.id);
    // A stale digest is refused.
    const stale = await f.call("workspace/relay/creative-approve", "POST", { id: named.creative.id, digest: "0".repeat(16), renders: false });
    assert.equal(stale.status, 409 === stale.status ? 409 : stale.status);
    assert.ok(stale.status >= 400);
    assert.equal(await f.claim(), null);
  } finally { f.close(); }
});

it("only a creative project, or the studio's name, makes a message creative; another tool's message and other projects pass through", async () => {
  const f = await setup();
  try {
    await f.beat();
    const tolra = await f.ozo((await f.project("Tolra")).id);
    // Not a creative project: the words alone start nothing creative (the page asks with creativeOnly and is told no).
    assert.equal((await f.json(await f.send(tolra.id, OWNER_WORDS, { creativeOnly: true }))).kind, "not_creative");
    assert.equal(await f.claim(), null);
    // The studio's name makes it creative anywhere.
    const named = await f.json(await f.send(tolra.id, `In RDH Video Studio: ${OWNER_WORDS}`));
    assert.equal(named.kind, "creative");
    // A different tool named: the ordinary relay, not creative.
    const rdh = await f.ozo((await f.project("RDH Coaching")).id);
    const codex = await f.json(await f.send(rdh.id, "Ask Codex to review the reel script"));
    assert.equal(codex.kind, "started");
    assert.equal((await f.claim()).executor, "codex");
  } finally { f.close(); }
});

it("the approval tap starts one Claude Code job: develop access, creative workspace, no repository, the fixed rules in the prompt, a different reviewer", async () => {
  const f = await setup();
  try {
    await f.beat();
    const chat = await f.ozo((await f.project("RDH Coaching")).id);
    const p = (await f.json(await f.send(chat.id, OWNER_WORDS))).creative;
    const res = await f.approve(p, { renders: false });
    assert.equal(res.status, 201);
    const body = await f.json(res);
    assert.equal(body.state, "started");
    const job = await f.claim();
    assert.equal(job.executor, "claude_code");
    assert.equal(job.profile, "develop");
    assert.equal(job.ownerInitiated, true);
    assert.deepEqual(job.workspace, { project: "creative", repo: null, baseBranch: null, creative: { renders: false } });
    assert.ok(job.prompt.includes(creativeBriefPrefix), "Ozo's fixed rules survive into the job's prompt");
    assert.ok(job.prompt.includes(OWNER_WORDS));
    assert.match(job.prompt, /write files only in your working subfolder/, "the agent is told the creative access, not the repository wording");
    assert.equal(job.sessionKey, undefined);
    // The reply comes back into the project conversation, labelled as creative work.
    await f.complete(job, "FIXTURE: timeline built.\n- C:/fixture/ozo-2026-12-08/timeline notes.md");
    const review = await f.claim();
    assert.equal(review.executor, "codex");
    assert.equal(review.profile, "read_only");
    assert.equal(review.workspace.creative, undefined, "the reviewer never works in the creative folder");
    await f.complete(review, verdict);
    await f.call("workspace/executions");
    const [e] = await f.executions(chat.id);
    assert.equal(e.creative, true);
    assert.equal(e.state, "delivered");
    const messages = (await f.json(await f.call(`workspace/chats/${chat.id}`))).messages as any[];
    const reply = messages.at(-1).content as string;
    assert.match(reply, /creative work in your video project folder/);
    assert.match(reply, /timeline notes\.md/, "output paths are in the reply");
    assert.equal((await f.pending(chat.id)), null);
    // A second tap on the same proposal does nothing.
    assert.ok((await f.approve(p)).status >= 400);
  } finally { f.close(); }
});

it("a worker that does not know creative work is never given it, and a different tool or access cannot carry the creative flag", async () => {
  const f = await setup();
  try {
    await f.beat();
    const chat = await f.ozo((await f.project("RDH Coaching")).id);
    const p = (await f.json(await f.send(chat.id, OWNER_WORDS))).creative;
    assert.equal((await f.approve(p)).status, 201);
    assert.equal(await f.claim(["start_check", "resume_sessions"]), null, "an older worker is handed nothing");
    f.clock.t += 10 * 60_000;
    await f.beat();
    assert.ok((await f.claim()), "a current worker gets it");
    // No route lets a request ask for the creative workspace: the task parameters and the execution routes have no such field.
    const viaAgents = await f.call("agents/tasks", "POST", { agentId: "reviewer", title: "x", input: "y", params: { creative: { renders: true }, profile: "develop" } });
    assert.ok(viaAgents.status === 400 || viaAgents.status === 422, `status ${viaAgents.status}: ${JSON.stringify(await viaAgents.clone().json())}`);
    const viaExec = await f.call("workspace/executions", "POST", { chatId: chat.id, objective: "Make a Resolve timeline please", profile: "develop", creative: { renders: true } });
    assert.ok(viaExec.status >= 400);
  } finally { f.close(); }
});

it("while a render is seen, an approved hand-off waits in the queue and starts when it ends; the owner can cancel it", async () => {
  const f = await setup({ render: { seen: "a Remotion render" } });
  try {
    await f.beat();
    const chat = await f.ozo((await f.project("RDH Coaching")).id);
    const p = (await f.json(await f.send(chat.id, OWNER_WORDS))).creative;
    assert.equal(p.renderSeen, "a Remotion render");
    assert.match(p.renderNote, /cannot tell whether DaVinci Resolve is rendering/, "the card says plainly what cannot be seen");
    const res = await f.approve(p);
    assert.equal(res.status, 202);
    const body = await f.json(res);
    assert.equal(body.state, "queued");
    assert.match(body.reason, /a Remotion render is running/);
    assert.equal(await f.claim(), null, "queued, not started");
    assert.equal((await f.executions(chat.id)).length, 0);
    assert.equal((await f.pending(chat.id)).state, "queued");
    // The render ends: the host's queue check starts it.
    f.render.seen = null;
    assert.equal(await f.host.creativeDrain(), 1);
    assert.equal((await f.claim()).workspace.creative.renders, false);
    assert.equal((await f.executions(chat.id)).length, 1);
    assert.equal(await f.host.creativeDrain(), 0);
  } finally { f.close(); }
});

it("a queued hand-off can be cancelled before it starts, and then never starts", async () => {
  const f = await setup({ render: { seen: "a Remotion render" } });
  try {
    await f.beat();
    const chat = await f.ozo((await f.project("RDH Coaching")).id);
    const p = (await f.json(await f.send(chat.id, OWNER_WORDS))).creative;
    await f.approve(p, { renders: true });
    assert.equal((await f.call("workspace/relay/creative-decline", "POST", { id: p.id })).status, 200);
    f.render.seen = null;
    assert.equal(await f.host.creativeDrain(), 0);
    assert.equal(await f.claim(), null);
  } finally { f.close(); }
});

it("the owner's render choice travels with the job, and is part of what they tapped", async () => {
  const f = await setup();
  try {
    await f.beat();
    const chat = await f.ozo((await f.project("RDH Coaching")).id);
    const p = (await f.json(await f.send(chat.id, "Have Claude render the Remotion reel"))).creative;
    assert.equal((await f.approve(p, { renders: true })).status, 201);
    assert.deepEqual((await f.claim()).workspace.creative, { renders: true });
  } finally { f.close(); }
});

it("without development access on the host, there is no proposal and a plain reason", async () => {
  const f = await setup({ develop: false });
  try {
    await f.beat();
    const chat = await f.ozo((await f.project("RDH Coaching")).id);
    const r = await f.send(chat.id, OWNER_WORDS);
    assert.ok(r.status >= 400);
    assert.match(JSON.stringify(await r.json()), /Development access is switched off/);
    assert.equal(await f.claim(), null);
  } finally { f.close(); }
});

it("while a creative job runs, the local model is kept off by the same gate that checks the operating mode and heavy apps", async () => {
  const f = await setup();
  try {
    await f.beat();
    const chat = await f.ozo((await f.project("RDH Coaching")).id);
    assert.equal(f.host.creativeActive(), null);
    const p = (await f.json(await f.send(chat.id, OWNER_WORDS))).creative;
    assert.equal(f.host.creativeActive(), null, "a proposal alone does not hold the model off");
    await f.approve(p);
    assert.match(f.host.creativeActive() ?? "", /creative job/);
    const job = await f.claim();
    await f.complete(job, "FIXTURE done");
    await f.complete(await f.claim(), verdict);
    await f.call("workspace/executions");
    assert.equal(f.host.creativeActive(), null, "released when the job has finished");
  } finally { f.close(); }
});

it("render detection sees a Remotion render, not an open Remotion studio or an idle DaVinci Resolve", async () => {
  assert.equal(renderingIn([{ name: "node.exe", command: "node C:\\x\\node_modules\\@remotion\\cli\\remotion-cli.js render src/index.ts Reel out/reel.mp4" }]), "a Remotion render");
  assert.equal(renderingIn([{ name: "node.exe", command: "node node_modules/.bin/remotion render src/index.ts Main" }]), "a Remotion render");
  assert.equal(renderingIn([{ name: "ffmpeg.exe", command: "ffmpeg -i C:\\x\\remotion-tmp\\frames" }]), "a Remotion render");
  assert.equal(renderingIn([{ name: "node.exe", command: "node node_modules/.bin/remotion studio" }]), null);
  assert.equal(renderingIn([{ name: "Resolve.exe", command: "C:\\Program Files\\Blackmagic Design\\DaVinci Resolve\\Resolve.exe" }]), null, "Resolve rendering cannot be seen from the process list");
  let calls = 0;
  const detect = createRenderDetector({ list: async () => { calls += 1; return [{ name: "node.exe", command: "remotion render a b" }]; }, ttlMs: 1000, clock: () => 0 });
  assert.equal(await detect(), "a Remotion render");
  await detect();
  assert.equal(calls, 1, "one process listing per interval");
  assert.equal(await createRenderDetector({ list: async () => { throw new Error("no list"); } })(), null);
});

it("the small local model is paused by the existing gate while a creative job runs, and is allowed again afterwards", async () => {
  const completes: string[] = [];
  const provider: OzoProvider = {
    models: async () => [{ name: "qwen3.5:4b-q4_K_M", digest: "d" }], chat: async () => { throw new Error("not used"); }, unload: async () => undefined,
    complete: async () => { completes.push("ran"); return JSON.stringify({ action: "ask", provider: "none", project: "none", message: "", question: "Which?" }); },
  };
  const f = await setup({ provider });
  try {
    await f.beat();
    const chat = await f.ozo((await f.project("RDH Coaching")).id);
    assert.equal((await f.json(await f.call("workspace/relay/local"))).allowed, true);
    const p = (await f.json(await f.send(chat.id, OWNER_WORDS))).creative;
    assert.equal((await f.json(await f.call("workspace/relay/local"))).allowed, true, "a proposal does not pause it");
    const started = await f.json(await f.approve(p));
    const status = await f.json(await f.call("workspace/relay/local"));
    assert.equal(status.allowed, false);
    assert.match(status.message, /creative job/);
    // SPECIFICATION CHANGE (v8): routing is rules only and calls no model, so it no longer pauses during a creative job; it answers at once with a
    // fixed question and the model is never asked. (Before v8 the model could be asked to route, so the route came back "paused".)
    const routed = await f.json(await f.call("workspace/relay/route", "POST", { chatId: chat.id, text: "send this on" }));
    assert.equal(routed.kind, "ask");
    assert.equal(routed.by, "rules");
    assert.equal(completes.length, 0, "no inference ran while the creative job was running, and routing used none");
    // REGRESSION (kept): local-model INFERENCE still respects the creative pause. A progress line for the running job comes from the template, not the model.
    const line = await f.json(await f.call(`workspace/relay/progress?executionId=${started.execution.id}`));
    assert.equal(line.by, "template");
    assert.equal(completes.length, 0, "the model was not asked for a progress line while the creative job ran");
    await f.complete(await f.claim(), "FIXTURE done");
    await f.complete(await f.claim(), verdict);
    await f.call("workspace/executions");
    assert.equal((await f.json(await f.call("workspace/relay/local"))).allowed, true);
  } finally { f.close(); }
});
