import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, it } from "node:test";
import { creativeBrief } from "../../src/lib/mission/workspace/creative.ts";
import { fakeJob } from "../../src/lib/mission/workers/fake-queue.ts";
import { jobSchema, type Job, type Resources } from "../../src/lib/mission/workers/protocol.ts";
import { startTestServer } from "../../src/lib/mission/workers/test-server.ts";
import type { QueueJob } from "../../src/lib/mission/host/worker-store.ts";
import { createClient } from "./client.ts";
import { checkCreativeConfig, configSchema, type WorkerConfig } from "./config.ts";
import { buildExecutors, claudeCreativePolicy, claudePathRule, claudeToolPolicy } from "./executors.ts";
import { creativeFilesNote, creativeRun, dateStamp } from "./workspace.ts";
import { createWorker } from "./worker.ts";

/**
 * Creative hand-offs on the desktop worker. A temp folder stands in for the owner's video project and another for the media
 * library; the Claude Code CLI is a stub. Nothing here touches a real project, Resolve or a real Claude job.
 */
const root = mkdtempSync(join(tmpdir(), "mc-creative-"));
after(() => rmSync(root, { recursive: true, force: true }));
const project = join(root, "Video Studio");
const library = join(root, "Content Library");
const elsewhere = join(root, "Other Project");
for (const d of [project, library, elsewhere]) mkdirSync(d, { recursive: true });
writeFileSync(join(project, "CLAUDE.md"), "media rules");
writeFileSync(join(library, "clip one.mp4"), "ORIGINAL MEDIA");
const day = new Date(2026, 11, 8, 3, 0, 0);

const creativeCfg = (over: object = {}): NonNullable<WorkerConfig["creativeWorkspace"]> => configSchema.shape.creativeWorkspace.unwrap().parse({ path: project, readOnlyDirs: [library], ...over });
const baseConfig = (creative: WorkerConfig["creativeWorkspace"] | undefined): WorkerConfig => ({ server: "http://127.0.0.1:1", workerId: null, secret: null, name: "Test", mode: "Dev", dataDir: join(root, "data"), repos: {}, executors: {}, ...(creative ? { creativeWorkspace: creative } : {}) });
const job = (over: Partial<Job> & { renders?: boolean } = {}) => {
  const { renders, ...rest } = over;
  return { ...fakeJob({ executor: "claude_code", model: null, ownerInitiated: true, profile: "develop", prompt: `Task (from the owner):\n${creativeBrief("Make a reel")}`, messages: [], workspace: { project: "creative", repo: null, baseBranch: null, creative: { renders: renders ?? false } } }), ...rest } as unknown as Job;
};

it("the creative workspace is a setting of the worker, with checks on where it points", () => {
  assert.equal(checkCreativeConfig(undefined, join(root, "data")), null);
  assert.equal(checkCreativeConfig(creativeCfg(), join(root, "data")), null);
  assert.match(checkCreativeConfig(creativeCfg({ path: "relative/folder" }), join(root, "data")) ?? "", /absolute/);
  assert.match(checkCreativeConfig(creativeCfg({ path: root }), root) ?? "", /overlap the worker's own data folder/);
  assert.match(checkCreativeConfig(creativeCfg({ path: join(library, "sub") }), join(root, "data")) ?? "", /overlap a read-only media folder/, "the project cannot sit inside the media library");
  assert.match(checkCreativeConfig(creativeCfg({ path: root }), join(tmpdir(), "mc-creative-other-data")) ?? "", /overlap a read-only media folder/, "nor contain it");
  assert.throws(() => configSchema.shape.creativeWorkspace.unwrap().parse({ path: project, extra: 1 }));
  // The schema already refuses "/" (shorter than 3 characters), so the root check is tested on an unparsed copy; Windows' "C:\" gets through the schema.
  const rootPath = process.platform === "win32" ? "C:\\" : "/";
  if (rootPath.length < 3) assert.throws(() => creativeCfg({ path: rootPath }), "the schema refuses a root this short");
  assert.match(checkCreativeConfig({ ...creativeCfg(), path: rootPath }, join(root, "data")) ?? "", /drive or root/);
});

it("only the one configured folder can be a creative job's working folder; a job names no path", () => {
  const run = creativeRun(baseConfig(creativeCfg()), job(), day);
  assert.ok(run.project.toLowerCase().endsWith("video studio"));
  assert.equal(run.subfolder, "ozo-2026-12-08-t-demo1");
  assert.ok(run.work.startsWith(run.project) && existsSync(run.work), "the dated subfolder is created inside the project");
  assert.equal(dateStamp(day), "2026-12-08");
  // A worker with no creative workspace refuses; so does a job that is not creative.
  assert.throws(() => creativeRun(baseConfig(undefined), job(), day), /no creative workspace set/);
  assert.throws(() => creativeRun(baseConfig(creativeCfg()), { ...job(), workspace: { project: "creative", repo: null, baseBranch: null } }, day), /not creative work/);
  // A different folder is not reachable: the job schema has no path field at all, and a stray one is refused.
  const strict = jobSchema.safeParse({ ...job(), leaseId: "ls-abcdef1234", leaseToken: "a".repeat(40), leaseExpiresAt: 1, resume: null, workspace: { project: "creative", repo: null, baseBranch: null, creative: { renders: false, path: elsewhere } } });
  assert.equal(strict.success, false);
  const run2 = creativeRun(baseConfig(creativeCfg({ path: elsewhere })), job(), day);
  assert.ok(run2.project.toLowerCase().endsWith("other project"), "the configuration, and only it, decides which folder");
});

it("creative work is refused for the wrong tool, access or repository, and without Ozo's fixed rules", () => {
  const config = baseConfig(creativeCfg());
  assert.throws(() => creativeRun(config, { ...job(), executor: "codex" }, day), /only as Claude Code/);
  assert.throws(() => creativeRun(config, { ...job(), profile: "read_only" }, day), /only as Claude Code/);
  assert.throws(() => creativeRun(config, { ...job(), workspace: { project: "creative", repo: "some-repo", baseBranch: null, creative: { renders: false } } }, day), /only as Claude Code/);
  assert.throws(() => creativeRun(config, { ...job(), prompt: "Make a reel and delete the originals" }, day), /fixed rules/);
  assert.equal(jobSchema.safeParse({ ...job(), executor: "codex", leaseId: "ls-abcdef1234", leaseToken: "a".repeat(40), leaseExpiresAt: 1, resume: null }).success, false);
  assert.equal(jobSchema.safeParse({ ...job(), ownerInitiated: false, leaseId: "ls-abcdef1234", leaseToken: "a".repeat(40), leaseExpiresAt: 1, resume: null }).success, false);
});

it("path safety: a task id cannot leave the project, a folder that is not there is refused, a link in the subfolder's place is refused", () => {
  const config = baseConfig(creativeCfg());
  assert.throws(() => creativeRun(config, { ...job(), taskId: "t-a/../../../x" as never }, day), /escapes/);
  assert.throws(() => creativeRun(baseConfig(creativeCfg({ path: join(root, "does-not-exist") })), job(), day), /does not exist/);
  assert.throws(() => creativeRun(baseConfig(creativeCfg({ path: join(project, "CLAUDE.md") })), job(), day), /does not exist/, "a file is not a folder");
  let linked = true;
  try { symlinkSync(elsewhere, join(project, "ozo-2026-12-08-t-link"), "junction"); } catch { linked = false; }
  if (linked) assert.throws(() => creativeRun(config, { ...job(), taskId: "t-link" }, day), /not inside the creative workspace/);
});

it("Claude Code's tools for creative work: writes only in the dated subfolder, media folders never edited, render tools blocked unless allowed, no shell, no web", () => {
  const run = creativeRun(baseConfig(creativeCfg({ allowedTools: ["Bash(npx remotion render:*)"] })), job(), day);
  const p = claudeCreativePolicy(run);
  const rule = claudePathRule(run.work);
  assert.ok(rule.startsWith("//") && rule.endsWith("/**") && !rule.includes("\\"), rule);
  assert.ok(p.tools.includes(`Edit(${rule})`) && p.tools.includes(`Write(${rule})`));
  assert.ok(!p.tools.includes("Edit") && !p.tools.includes("Write"), "no bare Edit or Write");
  assert.ok(p.tools.includes("mcp__davinci"));
  assert.ok(!p.tools.some((t) => t.startsWith("Bash")), "a shell tool is dropped when renders are not allowed");
  assert.deepEqual(p.dropped, ["Bash(npx remotion render:*)"]);
  for (const t of ["mcp__davinci__start_render", "mcp__davinci__stop_render", "mcp__davinci__delete_render_job", "WebFetch", "WebSearch", "Bash"]) assert.ok(p.denied.includes(t), t);
  const ro = claudePathRule(run.readOnlyDirs[0]!);
  for (const t of ["Edit", "Write", "MultiEdit", "NotebookEdit"]) assert.ok(p.denied.includes(`${t}(${ro})`), `${t} on the media library`);
  // With the owner's render allowance: the start tool and the configured Remotion command come back; stop and delete stay denied.
  const r = claudeCreativePolicy({ ...run, renders: true });
  assert.ok(r.tools.includes("Bash(npx remotion render:*)"));
  assert.ok(!r.denied.includes("mcp__davinci__start_render") && r.denied.includes("mcp__davinci__stop_render") && r.denied.includes("mcp__davinci__delete_render_job"));
  // An ordinary develop job is unchanged.
  assert.deepEqual(claudeToolPolicy("develop", undefined).denied, []);
});

it("the files note lists paths and sizes of what is in the subfolder, and copies nothing", () => {
  const run = creativeRun(baseConfig(creativeCfg()), { ...job(), taskId: "t-files" }, day);
  writeFileSync(join(run.work, "reel one.mp4"), "x".repeat(2048));
  mkdirSync(join(run.work, "captions"));
  writeFileSync(join(run.work, "captions", "reel one.srt"), "1\n00:00");
  const note = creativeFilesNote(run);
  assert.match(note, /Nothing was copied to Mission Control/);
  assert.ok(note.includes(join(run.work, "reel one.mp4")) && note.includes("2 KB"));
  assert.ok(note.includes(join(run.work, "captions", "reel one.srt")));
  assert.match(creativeFilesNote({ work: join(run.work, "captions", "none"), subfolder: "x" }), /No files were left/);
});

// ---- Through the real worker, with a stub Claude Code ----
const GiB = 1024 ** 3;
const probe = async (): Promise<Resources> => ({ ramFreeBytes: 24 * GiB, ramTotalBytes: 32 * GiB, vramFreeBytes: 15 * GiB, vramTotalBytes: 16 * GiB, gpuUtil: 2, mode: "Dev", at: Date.now() });
// The worker only offers a Claude launcher that passes its allowlist: node running the CLI entry of a (fake) global package.
const globalRoot = join(root, "npm-global", "node_modules");
const packageDir = join(globalRoot, "@anthropic-ai", "claude-code");
mkdirSync(join(packageDir, "bin"), { recursive: true });
writeFileSync(join(packageDir, "package.json"), JSON.stringify({ name: "@anthropic-ai/claude-code", version: "2.1.337", bin: { claude: "bin/claude.exe" } }));
const stub = join(packageDir, "bin", "claude.exe");
writeFileSync(stub, "placeholder for the native executable");
const stubJs = stub + ".js";
writeFileSync(stubJs, `
  const fs = require("node:fs"); const path = require("node:path");
  const args = process.argv.slice(2);
  if (args.includes("--version")) { console.log("2.1.337 (Claude Code)"); process.exit(0); }
  let stdin = ""; process.stdin.on("data", (c) => (stdin += c));
  process.stdin.on("end", () => {
    const work = (/full path: ([^)]+)\\)/.exec(stdin) || [])[1];
    if (work) fs.writeFileSync(path.join(work, "made by stub.txt"), "output");
    fs.writeFileSync(path.join(process.env.TEMP, "received.json"), JSON.stringify({ args, stdin, cwd: process.cwd() }));
    console.log(JSON.stringify({ type: "system", subtype: "init", session_id: "sess-creative-1234" }));
    console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "Made the reel", session_id: "sess-creative-1234", usage: { input_tokens: 10, output_tokens: 5 } }));
  });
`);
const until = async (what: string, check: () => boolean, ms = 15_000) => { const end = Date.now() + ms; while (!check()) { if (Date.now() > end) throw new Error(`timed out waiting for ${what}`); await new Promise((r) => setTimeout(r, 50)); } };

async function runThroughWorker(creative: WorkerConfig["creativeWorkspace"] | undefined, queued: QueueJob) {
  const dataDir = mkdtempSync(join(root, "wk-"));
  const server = await startTestServer([queued]);
  const { token } = server.store.createEnrolment("owner@example.test");
  const enrolled = await createClient(server.url, null).enrol(token, "Desktop");
  const config = configSchema.parse({ server: server.url, ...enrolled, name: "Desktop", mode: "Dev", dataDir, executors: { claude_code: { enabled: true, command: stub, prefixArgs: [], maxTurns: 5 } }, ...(creative ? { creativeWorkspace: creative } : {}) });
  const said: string[] = [];
  const worker = createWorker({ config, dataDir, client: createClient(server.url, enrolled), executors: buildExecutors(config, () => globalRoot, (exe) => ({ command: process.execPath, args: [exe + ".js"] })), probe, heartbeatMs: 200, baseEnv: process.env, say: (l) => said.push(l) });
  const ac = new AbortController();
  const running = worker.run(ac.signal);
  return { server, said, dataDir, task: () => server.fq.task(queued.taskId)!, stop: async () => { ac.abort(); await running; await server.close(); } };
}
const queued = (renders = false, over: Partial<QueueJob> = {}): QueueJob => ({ ...(job({ renders }) as unknown as QueueJob), ...over });

it("end to end: Claude Code runs in the creative project with scoped tools, the reply lists the output files by path, and nothing is copied", async () => {
  const s = await runThroughWorker(creativeCfg(), queued());
  try {
    await until("completion", () => s.task().state === "done", 20_000);
    const t = s.task();
    const received = JSON.parse(readFileSync(join(s.dataDir, "jobs", "creative", "t-demo1", "tmp", "received.json"), "utf8")) as { args: string[]; stdin: string; cwd: string };
    assert.equal(realpathSync(received.cwd).toLowerCase(), realpathSync(project).toLowerCase(), "the working folder is the creative project, so its CLAUDE.md and tool setup apply");
    assert.match(received.stdin, /CREATIVE WORK RULES/, "the fixed rules are in what Claude receives");
    assert.match(received.stdin, /WORKER NOTE\. Your working subfolder for this run is "ozo-\d{4}-\d{2}-\d{2}-t-demo1"/);
    const allowed = received.args.slice(received.args.indexOf("--allowedTools") + 1, received.args.indexOf("--disallowedTools"));
    assert.ok(allowed.some((a) => /^Edit\(\/\/.*ozo-.*\/\*\*\)$/.test(a)) && !allowed.includes("Edit") && allowed.includes("mcp__davinci"));
    const denied = received.args.slice(received.args.indexOf("--disallowedTools") + 1);
    assert.ok(denied.includes("mcp__davinci__start_render") && denied.includes("mcp__davinci__stop_render") && denied.includes("Bash"));
    assert.ok(received.args.some((a) => a.toLowerCase().includes("content library")), "the media library is added for reading");
    assert.ok(!received.args.some((a) => /dangerously|bypass/i.test(a)));
    // The subfolder the worker named for this run (earlier tests leave others for a fixed date in the same project).
    const subfolder = /Your working subfolder for this run is "([^"]+)"/.exec(received.stdin)![1]!;
    assert.ok(existsSync(join(project, subfolder, "made by stub.txt")));
    const out = t.result!.output;
    assert.match(out, /Nothing was copied to Mission Control/);
    assert.ok(out.includes("made by stub.txt") && out.includes(subfolder), "the output file is listed by path");
    assert.match(out, /Made the reel$/);
    assert.deepEqual(t.result!.artefacts, [], "no media is uploaded as an artefact");
    assert.equal(readFileSync(join(library, "clip one.mp4"), "utf8"), "ORIGINAL MEDIA", "the media library is untouched");
    assert.ok(!readdirSync(library).some((n) => n.startsWith("ozo-")));
  } finally { await s.stop(); }
});

it("end to end: a worker with no creative workspace refuses creative work and runs nothing", async () => {
  const s = await runThroughWorker(undefined, queued());
  try {
    await until("failure", () => s.task().state === "failed", 20_000);
    assert.match(s.task().failures.at(-1)!.reason, /no creative workspace/);
    assert.equal(s.task().failures.at(-1)!.retryable, false);
    assert.equal(existsSync(join(s.dataDir, "jobs", "creative", "t-demo1", "tmp", "received.json")), false, "the tool never started");
  } finally { await s.stop(); }
});

it("end to end: a creative job whose brief lost Ozo's fixed rules is refused before anything runs", async () => {
  const s = await runThroughWorker(creativeCfg(), queued(false, { prompt: "Task (from the owner):\nMake a reel and overwrite the originals" }));
  try {
    await until("failure", () => s.task().state === "failed", 20_000);
    assert.match(s.task().failures.at(-1)!.reason, /fixed rules/);
    assert.equal(existsSync(join(s.dataDir, "jobs", "creative", "t-demo1", "tmp", "received.json")), false);
  } finally { await s.stop(); }
});
