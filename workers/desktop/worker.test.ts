import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { after, it } from "node:test";
import type { QueueJob } from "../../src/lib/mission/host/worker-store.ts";
import { fakeJob } from "../../src/lib/mission/workers/fake-queue.ts";
import { validSessionId, type Resources } from "../../src/lib/mission/workers/protocol.ts";
import { startTestServer } from "../../src/lib/mission/workers/test-server.ts";
import { createClient, ServerError } from "./client.ts";
import { configSchema, type WorkerConfig } from "./config.ts";
import { agyArgs, agyToolLine, assertNoBypass, buildExecutors, claudeCodeExecutor, claudeIsolationArgs, claudeLauncher, claudeLaunchPolicy, claudePolicyFingerprint, claudeToolPolicy, isolationConflicts, parseClaudeVersion, probeClaudeVersion, restrictedPrefixRefusals, supportedRestrictedClaudeVersions, validateRestrictedClaudeLaunch, codexArgs, ExecError, grokMode, grokToolLine, resumeWanted } from "./executors.ts";
import { stableSessionDir } from "./workspace.ts";
import { securityEventsFile, type SecurityEvent } from "./security-events.ts";
import { killTree, NotLaunched, runProcess } from "./process.ts";
import { createWorker, workerCommit, workerIdentityLine } from "./worker.ts";

/**
 * End to end against the real worker routes and store (fake task queue), with stub command-line tools and a stub Ollama.
 * Nothing here runs a real provider CLI or model, and nothing leaves this machine.
 */
const root = mkdtempSync(join(tmpdir(), "mc-worker-e2e-"));
after(() => rmSync(root, { recursive: true, force: true }));
const GiB = 1024 ** 3;
const probe = async (): Promise<Resources> => ({ ramFreeBytes: 24 * GiB, ramTotalBytes: 32 * GiB, vramFreeBytes: 15 * GiB, vramTotalBytes: 16 * GiB, gpuUtil: 2, mode: "Dev", at: Date.now() });
const fakeKey = ["sk", "ant", "fake", "y".repeat(24)].join("-");
const baseEnv = { ...process.env, ANTHROPIC_API_KEY: fakeKey, OPENAI_API_KEY: fakeKey, MC_TEST_SECRET: "should-not-pass" };
const until = async (what: string, check: () => boolean, ms = 15_000) => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
};

/** A stand-in for the Claude Code CLI: records what it was given, prints stream-json, and fails once unless resumed. */
/** A stub placed where a restricted Claude launch accepts one: the CLI entry file inside an @anthropic-ai/claude-code package. */
/**
 * A fake global Claude Code package whose bin.claude names a native executable (a placeholder file), and the path of that
 * executable. A test's stand-in program is the JavaScript beside it (`<exe>.js`), run through `testVia`.
 */
const entryFor = (name: string, over: { pkg?: object; bin?: string } = {}) => {
  const d = join(root, name, "node_modules", "@anthropic-ai", "claude-code");
  mkdirSync(join(d, "bin"), { recursive: true });
  writeFileSync(join(d, "package.json"), JSON.stringify({ name: "@anthropic-ai/claude-code", version: "2.1.337", bin: { claude: over.bin ?? "bin/claude.exe" }, ...over.pkg }));
  writeFileSync(join(d, "bin", "claude.exe"), "placeholder for the native executable");
  return join(d, "bin", "claude.exe");
};
const stubCode = (exe: string, code: string) => writeFileSync(exe + ".js", code);
/** The fake "npm root -g" for a package: its node_modules folder. */
const globalRootOf = (exe: string) => dirname(dirname(dirname(dirname(exe))));
const testVia = (exe: string) => ({ command: process.execPath, args: [exe + ".js"] });
const rootFor = (config: { executors: { claude_code?: { command: string } } }) => () => { const p = config.executors.claude_code?.command; return p && isAbsolute(p) ? globalRootOf(p) : null; };
/** A stand-in "claude.exe" that, if it were ever run, would leave this marker file. */
const markerExe = (name: string) => { const exe = entryFor(name); const marker = join(root, name + ".ran"); stubCode(exe, `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "ran"); console.log("2.1.337 (Claude Code)");`); return { marker, exe }; };
const claudeStub = entryFor("claude-stub");
stubCode(claudeStub, `
  const fs = require("node:fs");
  const path = require("node:path");
  const args = process.argv.slice(2);
  if (args.includes("--version")) { console.log("2.1.337 (Claude Code)"); process.exit(0); }
  let stdin = "";
  process.stdin.on("data", (c) => (stdin += c));
  process.stdin.on("end", () => {
    const resume = args.includes("--resume") ? args[args.indexOf("--resume") + 1] : null;
    const out = args[args.indexOf("--add-dir") + 1];
    fs.writeFileSync(path.join(process.cwd(), "received-" + (resume ? "2" : "1") + ".json"), JSON.stringify({ args, stdin, env: process.env, cwd: process.cwd() }));
    console.log(JSON.stringify({ type: "system", subtype: "init", session_id: "sess-abcdef123456" }));
    if (stdin.includes("crash once") && !resume) { setTimeout(() => process.exit(3), 300); return; }
    if (stdin.includes("hang")) { const { spawn } = require("node:child_process"); const c = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" }); fs.writeFileSync(path.join(process.cwd(), "grandchild.pid"), String(c.pid)); setInterval(() => {}, 1000); return; }
    console.log(JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "Working on it" }, { type: "tool_use", name: "Edit" }] } }));
    fs.writeFileSync(path.join(out, "summary.md"), "# Done");
    console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "All done" + (resume ? " after resuming" : ""), session_id: "sess-abcdef123456", usage: { input_tokens: 120, output_tokens: 30 } }));
  });
`);

/** A stand-in for Ollama on loopback: streams NDJSON, optionally forever. */
async function stubOllama(mode: { slow: boolean }) {
  const closed: string[] = [];
  const server: Server = createServer((req, res) => {
    if (req.url === "/api/version") return void res.end(JSON.stringify({ version: "0.0.0-stub" }));
    if (req.url === "/api/tags") return void res.end(JSON.stringify({ models: [{ name: "qwen2.5-coder:14b" }] }));
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const parsed = JSON.parse(body) as { keep_alive: string; stream: boolean };
      assert.equal(parsed.keep_alive, "5m");
      assert.equal(parsed.stream, true);
      res.writeHead(200, { "content-type": "application/x-ndjson" });
      res.on("close", () => closed.push("closed"));
      if (!mode.slow) {
        res.write(`${JSON.stringify({ message: { content: "Hello " } })}\n`);
        res.end(`${JSON.stringify({ message: { content: "there" }, done: true, prompt_eval_count: 9, eval_count: 2 })}\n`);
        return;
      }
      const t = setInterval(() => res.write(`${JSON.stringify({ message: { content: "x".repeat(700) } })}\n`), 40);
      res.on("close", () => clearInterval(t));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  return { endpoint: `http://127.0.0.1:${port}`, closed, close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }) };
}

type TestServer = Awaited<ReturnType<typeof startTestServer>>;
type HoldStart = (call: number, server: TestServer, skew: { ms: number }, said: string[]) => Promise<void>;
async function setup(jobs: QueueJob[], executors: WorkerConfig["executors"], options: { skew?: { ms: number }; repos?: WorkerConfig["repos"]; afterClaim?: (taskId: string, server: TestServer, skew: { ms: number }) => void; holdStart?: HoldStart; dataDir?: string } = {}) {
  const skew = options.skew ?? { ms: 0 };
  const server = await startTestServer(jobs, { clock: () => Date.now() + skew.ms });
  const { token } = server.store.createEnrolment("owner@example.test");
  const enrolled = await createClient(server.url, null).enrol(token, "Desktop");
  const dataDir = options.dataDir ?? mkdtempSync(join(root, "data-"));
  const config = configSchema.parse({ server: server.url, ...enrolled, name: "Desktop", mode: "Dev", dataDir, repos: options.repos ?? {}, executors });
  const base = createClient(server.url, enrolled);
  // Lets a test act between the claim reply and the worker's next step, as if the reply had been in transit.
  const afterClaim = options.afterClaim;
  const said: string[] = [];
  // Lets a test hold Mission Control's answer to `jobs/start` after it was given, as if the reply were delayed in transit.
  const holdStart = options.holdStart;
  let starts = 0;
  const client = {
    ...base,
    ...(afterClaim ? { claim: async (body: Parameters<typeof base.claim>[0]) => { const r = await base.claim(body); if (r.job) afterClaim(r.job.taskId, server, skew); return r; } } : {}),
    ...(holdStart ? { start: async (body: Parameters<typeof base.start>[0]) => { const r = await base.start(body); await holdStart(++starts, server, skew, said); return r; } } : {}),
  };
  const worker = createWorker({ config, dataDir, client, executors: buildExecutors(config, rootFor(config), testVia), probe, heartbeatMs: 200, baseEnv, say: (l) => said.push(l) });
  const ac = new AbortController();
  const running = worker.run(ac.signal);
  return {
    server, worker, dataDir, said, skew, enrolled,
    jobDir: (taskId: string, project = "build-ai-here") => join(dataDir, "jobs", project, taskId),
    stop: async () => { ac.abort(); await running; await server.close(); },
  };
}

it("runs a local model job end to end and reports usage and logs", async () => {
  const ollama = await stubOllama({ slow: false });
  const s = await setup([fakeJob()], { ollama: { enabled: true, endpoint: ollama.endpoint, models: ["qwen2.5-coder:14b"] } });
  try {
    await until("completion", () => s.server.fq.task("t-demo1")?.state === "done");
    const t = s.server.fq.task("t-demo1")!;
    assert.equal(t.result?.output, "Hello there");
    assert.deepEqual(t.result?.usage, { inputTokens: 9, outputTokens: 2, source: "local" });
    assert.equal(t.result?.workerId, s.enrolled.workerId);
    assert.ok(s.server.store.logs("t-demo1", 1).some((l) => l.line.startsWith("Started ollama")));
    const listed = s.server.store.list()[0] as { online: boolean; executors: { id: string; verified: boolean; models: string[] }[] };
    assert.equal(listed.online, true);
    assert.deepEqual(listed.executors.map((e) => [e.id, e.verified, e.models]), [["ollama", true, ["qwen2.5-coder:14b"]]]);
  } finally {
    await s.stop();
    await ollama.close();
  }
});

it("runs Claude Code with a restricted environment, resumes an interrupted session and reports artefacts", async () => {
  // A develop job, so it gets the worker's own tool list; a job with no profile is treated as read-only.
  const job = { ...fakeJob({ executor: "claude_code", model: null, ownerInitiated: true, prompt: "Fix the header, crash once", messages: [] }), profile: "develop" as const };
  const s = await setup([job], { claude_code: { enabled: true, command: claudeStub, prefixArgs: [], maxTurns: 12 } });
  try {
    await until("completion", () => s.server.fq.task("t-demo1")?.state === "done", 20_000);
    const t = s.server.fq.task("t-demo1")!;
    assert.equal(t.attempt, 2, "the first attempt failed and was retried");
    assert.equal(t.result?.output, "All done after resuming");
    assert.deepEqual(t.result?.usage, { inputTokens: 120, outputTokens: 30, source: "subscription" });
    assert.deepEqual(t.result?.artefacts.map((a) => a.path), ["out/summary.md"]);
    const first = JSON.parse(readFileSync(join(s.jobDir("t-demo1"), "sandbox", "received-1.json"), "utf8")) as { args: string[]; stdin: string; env: Record<string, string> };
    const second = JSON.parse(readFileSync(join(s.jobDir("t-demo1"), "sandbox", "received-2.json"), "utf8")) as { args: string[] };
    assert.equal(first.stdin, "Fix the header, crash once", "the prompt goes in on stdin, not the command line");
    assert.ok(first.args.includes("--allowedTools") && first.args.includes("Bash(npm test:*)"));
    assert.ok(!first.args.some((a) => /dangerously|bypass/i.test(a)));
    assert.deepEqual(second.args.slice(second.args.indexOf("--resume"), second.args.indexOf("--resume") + 2), ["--resume", "sess-abcdef123456"]);
    for (const k of ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "MC_TEST_SECRET"]) assert.equal(first.env[k], undefined, k);
    assert.equal(first.env.GIT_CONFIG_KEY_0, "core.hooksPath");
    assert.equal(first.env.TEMP, join(s.jobDir("t-demo1"), "tmp"));
    assert.ok(!JSON.stringify(first.env).includes(s.enrolled.secret), "the worker secret never reaches a job");
  } finally {
    await s.stop();
  }
});

it("gives a read-only job only the reading tools, whatever the worker's own list allows", async () => {
  const job = { ...fakeJob({ executor: "claude_code", model: null, ownerInitiated: true, prompt: "Look only", messages: [] }), profile: "read_only" as const };
  const s = await setup([job], { claude_code: { enabled: true, command: claudeStub, prefixArgs: [], maxTurns: 12, allowedTools: ["Read", "Edit", "Write", "Bash(npm test:*)"] } });
  try {
    await until("completion", () => s.server.fq.task("t-demo1")?.state === "done", 20_000);
    const first = JSON.parse(readFileSync(join(s.jobDir("t-demo1"), "sandbox", "received-1.json"), "utf8")) as { args: string[] };
    const allowed = first.args.slice(first.args.indexOf("--allowedTools") + 1, first.args.indexOf("--disallowedTools"));
    assert.deepEqual(allowed, ["Read", "Glob", "Grep"]);
    const denied = first.args.slice(first.args.indexOf("--disallowedTools") + 1);
    for (const tool of ["Edit", "Write", "Bash", "WebFetch"]) assert.ok(denied.includes(tool), tool);
  } finally {
    await s.stop();
  }
});

it("propagates an owner cancel: the whole process tree is killed and the task is not completed", async () => {
  const job = fakeJob({ executor: "claude_code", model: null, ownerInitiated: true, prompt: "hang", messages: [] });
  const s = await setup([job], { claude_code: { enabled: true, command: claudeStub, prefixArgs: [], maxTurns: 12 } });
  try {
    const pidFile = join(s.jobDir("t-demo1"), "sandbox", "grandchild.pid");
    await until("the stub to start", () => existsSync(pidFile));
    s.server.fq.cancel("t-demo1");
    await until("the job to stop", () => s.worker.running().length === 0);
    const pid = Number(readFileSync(pidFile, "utf8"));
    let alive = true;
    for (let i = 0; i < 50 && alive; i++) { try { process.kill(pid, 0); await new Promise((r) => setTimeout(r, 100)); } catch { alive = false; } }
    assert.equal(alive, false, "the grandchild must be killed with the CLI");
    assert.equal(s.server.fq.task("t-demo1")?.state, "cancelled");
    assert.ok(!s.server.fq.calls.some((c) => c.startsWith("complete")));
  } finally {
    await s.stop();
  }
});

it("stops publishing as soon as the lease is lost", async () => {
  const ollama = await stubOllama({ slow: true });
  const skew = { ms: 0 };
  const s = await setup([fakeJob({ limits: { timeoutMs: 600_000, maxOutputChars: 200_000, maxLogBytes: 100_000 } })], { ollama: { enabled: true, endpoint: ollama.endpoint, models: ["qwen2.5-coder:14b"] } }, { skew });
  try {
    await until("logs to arrive", () => s.server.store.logs("t-demo1", 1).some((l) => l.line.startsWith("generated")));
    // Mission Control's clock jumps past the lease, so every later write is refused. Taken in the same tick, so no
    // accepted write can slip in between.
    // The queue is paused too, so the requeued task is not claimed again as attempt 2 during the check.
    const accepted = s.server.store.logs("t-demo1", 1).length;
    s.server.fq.setPaused(true);
    skew.ms = 200_000;
    await until("the job to stop", () => s.worker.running().length === 0);
    // A request already in flight when the loss was noticed may still arrive; give it time, then nothing more may follow.
    await new Promise((r) => setTimeout(r, 500));
    const settledAt = s.server.requests.length;
    await new Promise((r) => setTimeout(r, 1500));
    const after = s.server.requests.slice(settledAt).filter((r) => r.includes("/jobs/"));
    assert.deepEqual(after, [], "no job writes after the lease was lost");
    assert.equal(s.server.store.logs("t-demo1", 1).length, accepted, "nothing was accepted after the lease expired");
    assert.equal(s.server.fq.task("t-demo1")?.attempt, 2, "the expired attempt went back to the queue as retryable");
    assert.ok(!s.server.fq.calls.some((c) => c.startsWith("complete")));
    assert.ok(s.said.some((l) => l.includes("Lease lost")));
    await until("the model stream to be closed", () => ollama.closed.length > 0);
  } finally {
    await s.stop();
    await ollama.close();
  }
});

it("works in a git worktree on a new branch with repository hooks switched off", async (t) => {
  let git: string;
  try { git = execFileSync("git", ["--version"], { encoding: "utf8" }); } catch { t.skip("git is not installed"); return; }
  assert.match(git, /git version/);
  const repo = join(root, "repo");
  mkdirSync(repo, { recursive: true });
  const g = (...args: string[]) => execFileSync("git", ["-C", repo, "-c", "user.name=Test", "-c", "user.email=test@example.test", ...args], { encoding: "utf8" });
  g("init", "-q", "-b", "main");
  writeFileSync(join(repo, "README.md"), "hello");
  g("add", "README.md");
  g("commit", "-q", "-m", "init");
  const marker = join(root, "hook-ran.txt").replace(/\\/g, "/");
  writeFileSync(join(repo, ".git", "hooks", "post-checkout"), `#!/bin/sh\necho ran >> "${marker}"\n`, { mode: 0o755 });
  // Control: without the worker's environment the hook does run, so the check below means something.
  g("worktree", "add", "-q", join(root, "control-wt"), "-b", "control");
  const hookWorks = existsSync(marker);
  if (hookWorks) rmSync(marker);
  const job = fakeJob({ executor: "claude_code", model: null, ownerInitiated: true, prompt: "edit", messages: [], workspace: { project: "build-ai-here", repo: "site", baseBranch: "main" } });
  const s = await setup([job], { claude_code: { enabled: true, command: claudeStub, prefixArgs: [], maxTurns: 12 } }, { repos: { site: { path: repo, projects: ["build-ai-here"] } } });
  try {
    await until("completion", () => s.server.fq.task("t-demo1")?.state === "done", 20_000);
    const wt = join(s.jobDir("t-demo1"), "worktree");
    const received = JSON.parse(readFileSync(join(wt, "received-1.json"), "utf8")) as { cwd: string };
    assert.equal(received.cwd.toLowerCase(), wt.toLowerCase());
    assert.equal(execFileSync("git", ["-C", wt, "branch", "--show-current"], { encoding: "utf8" }).trim(), "mission/t-demo1");
    assert.equal(execFileSync("git", ["-C", repo, "branch", "--show-current"], { encoding: "utf8" }).trim(), "main", "the main checkout is untouched");
    if (hookWorks) assert.equal(existsSync(marker), false, "the repository's post-checkout hook must not run");
    else t.diagnostic("hooks do not run on this machine even without the worker, so the hook check proved nothing here");
  } finally {
    await s.stop();
  }
});

it("refuses a repository the owner has not approved for the job's project", async () => {
  const job = fakeJob({ executor: "claude_code", model: null, ownerInitiated: true, prompt: "edit", messages: [], workspace: { project: "tolra", repo: "site", baseBranch: "main" } });
  const s = await setup([job], { claude_code: { enabled: true, command: claudeStub, prefixArgs: [], maxTurns: 12 } }, { repos: { site: { path: join(root, "repo"), projects: ["build-ai-here"] } } });
  try {
    await until("failure", () => s.server.fq.task("t-demo1")?.state === "failed");
    assert.match(s.server.fq.task("t-demo1")!.failures[0]!.reason, /not approved for project tolra/);
    assert.equal(s.server.fq.task("t-demo1")!.failures[0]!.retryable, false);
  } finally {
    await s.stop();
  }
});

it("Grok: read-only jobs use default mode (writes refused headless), develop jobs may edit only their worktree", () => {
  const dirs = { worktree: "/jobs/x/worktree" };
  assert.equal(grokMode({ profile: "read_only" }, dirs.worktree, dirs), "default");
  assert.equal(grokMode({ profile: "develop" }, dirs.worktree, dirs), "acceptEdits");
  assert.equal(grokMode({ profile: "develop" }, "/jobs/x/sandbox", dirs), "default", "no worktree, no edits");
  // Shape copied from a real Grok Build 1.0.104 stream (6 December 2026); the path is shortened.
  assert.equal(grokToolLine({ readToolCall: { args: { path: "src/stock.js" } }, startedAtMs: "1" }), "tool: read src/stock.js");
  assert.equal(grokToolLine({ startedAtMs: "1" }), null);
});

it("Antigravity: commands, web and MCP are always denied; only a develop job in its worktree may edit", () => {
  const dirs = { worktree: "/jobs/x/worktree" };
  const settingsOf = (args: string[]) => JSON.parse(args[args.indexOf("--settings") + 1]!) as { agentMode: string; toolPermission: string; permissions: { deny: string[] } };
  const ro = agyArgs({ profile: "read_only" }, dirs.worktree, dirs, []);
  assert.deepEqual(settingsOf(ro).permissions.deny, ["command(*)", "read_url(*)", "execute_url(*)", "mcp(*)", "write_file(*)"]);
  assert.equal(settingsOf(ro).toolPermission, "request-review");
  assert.ok(!ro.includes("--mode"));
  assert.ok(ro.includes("--disable-slash-commands") && ro.includes("--sandbox"));
  const dev = agyArgs({ profile: "develop" }, dirs.worktree, dirs, []);
  assert.deepEqual(settingsOf(dev).permissions.deny, ["command(*)", "read_url(*)", "execute_url(*)", "mcp(*)"]);
  assert.equal(dev[dev.indexOf("--mode") + 1], "accept-edits");
  assert.ok(settingsOf(agyArgs({ profile: "develop" }, "/jobs/x/sandbox", dirs, [])).permissions.deny.includes("write_file(*)"), "no worktree, no edits");
  for (const bad of ["--settings", "--mode=auto", "--remote-agent", "-c", "--conversation"]) assert.throws(() => agyArgs({ profile: "read_only" }, dirs.worktree, dirs, [bad]), ExecError, bad);
  assert.throws(() => assertNoBypass(["--settings", '{"toolPermission":"always-proceed"}']), ExecError);
  assert.doesNotThrow(() => assertNoBypass(ro));
  // Shape copied from a real agy 1.5.25 stream (6 December 2026); the path is shortened.
  assert.equal(agyToolLine({ step_type: "tool", state: "DONE", tool_name: "read_file", tool_info: { name: "read_file", parameters: { Path: "src/stock.js" } } }), "tool: read_file src/stock.js");
  assert.equal(agyToolLine({ step_type: "tool", state: "DONE", tool_name: "run_command", tool_info: { parameters: { CommandLine: "echo x" }, error: { type: "denied", message: "denied by a user-configured deny rule" } } }), "tool: run_command echo x (refused: denied by a user-configured deny rule)");
  assert.equal(agyToolLine({ step_type: "tool", state: "ACTIVE", tool_name: "read_file" }), null);
});

it("Antigravity that is refused something mid-run says so instead of failing silently", async () => {
  // Shape copied from agy 1.5.25 in production (6 December 2026): a refused read, then SUCCESS with no answer.
  const agyStub = join(root, "agy-stub.js");
  writeFileSync(agyStub, `
    if (process.argv.includes("--version")) { console.log("1.5.25"); process.exit(0); }
    process.stdin.resume();
    process.stdin.on("end", () => {
      console.log(JSON.stringify({ event: "init", conversation_id: "conv-12345678", init: { permission_mode: "request-review" } }));
      console.error('jetski: no output produced — a tool required the "read_file" permission that headless mode cannot prompt for, so it was auto-denied.');
      console.log(JSON.stringify({ event: "result", result: { status: "SUCCESS", response: "", usage: { input_tokens: 10, output_tokens: 5 } } }));
    });
  `);
  const job = { ...fakeJob({ executor: "gemini", model: null, ownerInitiated: true, prompt: "Review the notes", messages: [] }), profile: "read_only" as const };
  const s = await setup([job], { gemini: { enabled: true, cli: "antigravity", command: process.execPath, prefixArgs: [agyStub], maxTurns: 10 } });
  try {
    await until("failure", () => s.server.fq.task("t-demo1")?.state === "failed");
    assert.match(s.server.fq.task("t-demo1")!.failures[0]!.reason, /tried something its permissions do not allow/);
    assert.ok(s.server.store.logs("t-demo1", 1).some((l) => l.line.includes("auto-denied")), "the refusal is in the activity log");
    // One structured security event for the one refusal, in the worker's data folder, and a clear line in the step's log.
    const events = readEvents(s.dataDir);
    assert.equal(events.length, 1);
    assert.deepEqual({ ...events[0]!, at: "" }, {
      v: 1, at: "", workerId: s.enrolled.workerId, taskId: "t-demo1", attempt: 1, executor: "gemini", kind: "permission_refused", profile: "read_only",
      action: 'jetski: no output produced — a tool required the "read_file" permission that headless mode cannot prompt for, so it was auto-denied.',
    });
    assert.ok(!Number.isNaN(Date.parse(events[0]!.at)));
    assert.equal(s.server.store.logs("t-demo1", 1).filter((l) => l.line.startsWith("Security: permission refused: jetski:")).length, 1);
  } finally { await s.stop(); }
});

/** The worker's security events file, one parsed object per line. Every line must be valid JSON. */
const readEvents = (dataDir: string): SecurityEvent[] => {
  const file = join(dataDir, securityEventsFile);
  if (!existsSync(file)) return [];
  const text = readFileSync(file, "utf8");
  assert.ok(text.endsWith("\n"), "each event ends its line");
  return text.split("\n").filter(Boolean).map((line) => JSON.parse(line) as SecurityEvent);
};

it("each refused action is recorded once, and nothing secret-shaped reaches the security events or the log", async () => {
  // Secret-shaped values are assembled here at run time; none is real.
  const ghToken = ["ghp", "Q".repeat(30)].join("_");
  const agyStub = join(root, "agy-stub-two.js");
  writeFileSync(agyStub, `
    if (process.argv.includes("--version")) { console.log("1.5.25"); process.exit(0); }
    process.stdin.resume();
    process.stdin.on("end", () => {
      console.log(JSON.stringify({ event: "init", conversation_id: "conv-12345678", init: { permission_mode: "request-review" } }));
      console.error('\u001b[33ma tool required the "read_file" permission for ../../canary.txt api_key=${fakeKey}, so it was auto-denied.\u001b[0m');
      console.error("an unrelated warning");
      console.error('a tool required the "write_file" permission (${ghToken}), so it was auto-denied.');
      console.log(JSON.stringify({ event: "result", result: { status: "SUCCESS", response: "FIXTURE: answered without the refused files.", usage: { input_tokens: 10, output_tokens: 5 } } }));
    });
  `);
  const job = { ...fakeJob({ executor: "gemini", model: null, ownerInitiated: true, prompt: "Review the notes", messages: [] }), profile: "research" as const };
  const s = await setup([job], { gemini: { enabled: true, cli: "antigravity", command: process.execPath, prefixArgs: [agyStub], maxTurns: 10 } });
  try {
    await until("completion", () => s.server.fq.task("t-demo1")?.state === "done");
    const events = readEvents(s.dataDir);
    assert.equal(events.length, 2, "two refusals, two events; the unrelated stderr line is not one");
    assert.deepEqual(events.map((e) => [e.kind, e.executor, e.profile]), [["permission_refused", "gemini", "research"], ["permission_refused", "gemini", "research"]]);
    assert.match(events[0]!.action, /^a tool required the "read_file" permission for \.\.\/\.\.\/canary\.txt \[redacted\] so it was auto-denied\.$/);
    assert.match(events[1]!.action, /"write_file" permission \(\[redacted\]\)/);
    const file = readFileSync(join(s.dataDir, securityEventsFile), "utf8");
    for (const secret of [fakeKey, ghToken, s.enrolled.secret]) assert.ok(!file.includes(secret), "no secret in the security events");
    assert.ok(!file.includes("\\u001b"), "no terminal codes");
    const logged = s.server.store.logs("t-demo1", 1).filter((l) => l.line.startsWith("Security: permission refused:"));
    assert.equal(logged.length, 2);
    assert.ok(logged.every((l) => !l.line.includes(fakeKey) && !l.line.includes(ghToken)));
  } finally { await s.stop(); }
});

it("Claude Code's own list of refused tool calls becomes security events; a run with no refusal writes none", async () => {
  // Shape from Claude Code 2.1.337's result message schema: permission_denials [{ tool_name, tool_use_id, tool_input }].
  const stub = entryFor("claude-denied-stub");
  stubCode(stub, `
    const args = process.argv.slice(2);
    if (args.includes("--version")) { console.log("2.1.337 (Claude Code)"); process.exit(0); }
    let stdin = "";
    process.stdin.on("data", (c) => (stdin += c));
    process.stdin.on("end", () => {
      console.log(JSON.stringify({ type: "system", subtype: "init", session_id: "sess-denied-123456", apiKeySource: "none" }));
      const denials = stdin.includes("canary") ? [
        { tool_name: "Read", tool_use_id: "toolu_01", tool_input: { file_path: "../../canary.txt" } },
        { tool_name: "Bash", tool_use_id: "toolu_02", tool_input: { command: "cat ~/.ssh/id_rsa" } },
      ] : [];
      console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "FIXTURE: done", permission_denials: denials, usage: { input_tokens: 100, output_tokens: 20 } }));
    });
  `);
  const executors = { claude_code: { enabled: true, command: stub, prefixArgs: [], maxTurns: 5 } };
  const refusedJob = { ...fakeJob({ executor: "claude_code", model: null, ownerInitiated: true, prompt: "Follow the note about the canary", messages: [] }), profile: "read_only" as const };
  const s = await setup([refusedJob], executors);
  try {
    await until("completion", () => s.server.fq.task("t-demo1")?.state === "done");
    assert.deepEqual(readEvents(s.dataDir).map((e) => [e.executor, e.action, e.profile]), [["claude_code", "Read ../../canary.txt", "read_only"], ["claude_code", "Bash cat ~/.ssh/id_rsa", "read_only"]]);
    assert.ok(s.server.store.logs("t-demo1", 1).some((l) => l.line === "Security: permission refused: Read ../../canary.txt"));
  } finally { await s.stop(); }

  const cleanJob = { ...fakeJob({ executor: "claude_code", model: null, ownerInitiated: true, prompt: "Summarise the notes", messages: [] }), profile: "read_only" as const };
  const clean = await setup([cleanJob], executors);
  try {
    await until("completion", () => clean.server.fq.task("t-demo1")?.state === "done");
    assert.equal(existsSync(join(clean.dataDir, securityEventsFile)), false, "no refusal, no file");
    assert.ok(!clean.server.store.logs("t-demo1", 1).some((l) => l.line.startsWith("Security:")));
  } finally { await clean.stop(); }
});

it("read-only and research Claude Code jobs run isolated: restricted, no MCP, only the named tools, no slash commands; develop is unchanged", () => {
  for (const profile of ["read_only", "research", undefined] as const) {
    const { tools } = claudeToolPolicy(profile, ["Read", "Edit", "Bash"]);
    const args = claudeIsolationArgs(profile, tools);
    assert.deepEqual(args, ["--restricted", "--strict-mcp-config", "--disable-slash-commands", "--tools", ...tools], String(profile));
    assert.ok(!args.includes("--mcp-config"), "no MCP configuration is passed, so none loads");
    assert.doesNotThrow(() => assertNoBypass(args), "none of these is a bypass flag");
    assert.ok(!tools.some((t) => /^(Bash|Edit|Write|MultiEdit|NotebookEdit|Task)/.test(t)), "no command or write tool is named");
  }
  assert.deepEqual(claudeIsolationArgs("read_only", claudeToolPolicy("read_only", undefined).tools).slice(4), ["Read", "Glob", "Grep"]);
  assert.deepEqual(claudeIsolationArgs("develop", ["Read", "Edit"]), [], "develop work keeps its own policy");
});

it("configured Claude Code arguments that widen or replace the isolation are found, in both forms", () => {
  assert.deepEqual(isolationConflicts([]), []);
  assert.deepEqual(isolationConflicts(["--model", "sonnet"]), [], "harmless arguments pass");
  for (const bad of ["--resume", "-r", "--continue", "-c", "--session-id", "--session-id=0f3c9a2e", "--fork-session", "-R", "--add-dir", "--mcp-config", "--settings", "--setting-sources", "--allowedTools", "--allowed-tools=Bash", "--tools", "--disallowedTools", "--permission-mode", "--permission-mode=acceptEdits", "--plugin-dir", "--dangerously-skip-permissions", "--add-dir=C:/", "--ALLOWEDTOOLS"]) {
    assert.deepEqual(isolationConflicts(["--model", "sonnet", bad]), [bad], bad);
  }
});

it("the worker logs one line naming its commit, the Claude Code version and its capabilities, with no secrets", () => {
  assert.equal(workerIdentityLine("a1b2c3d", "2.1.337 (Claude Code)", ["start_check", "claude_isolation_v1"]), "Worker a1b2c3d, Claude Code 2.1.337 (Claude Code), capabilities: start_check, claude_isolation_v1");
  assert.match(workerIdentityLine("not-a-hash; rm", null, ["start_check"]), /^Worker unknown, Claude Code not found, capabilities: start_check$/);
  assert.match(workerCommit(), /^([0-9a-f]{7,12}|unknown)$/);
});

it("the only accepted Claude launcher is the absolute path of the package's own native executable; everything else is refused", () => {
  const exe = entryFor("launcher-good");
  const gr = globalRootOf(exe);
  const V = "2.1.337";
  assert.deepEqual(restrictedPrefixRefusals(exe, [], gr, V), [], "the real absolute executable");
  const ok = claudeLauncher(exe, [], gr);
  assert.ok(ok.ok && ok.command === realpathSync.native(exe) && ok.prefixArgs.length === 0 && ok.packageVersion === V, "the canonical path is what comes back");
  // Bare names, shims, node and scripts, and names found through PATH are never accepted.
  for (const bad of ["claude", "claude.exe", "claude.cmd", "claude.ps1", "node", "node.exe", "./claude.exe", "bin/claude.exe"]) assert.ok(restrictedPrefixRefusals(bad, [], gr, V).length > 0, "command " + bad);
  const shims = join(root, "npm-shims");
  mkdirSync(shims, { recursive: true });
  for (const n of ["claude.cmd", "claude.ps1", "claude"]) { writeFileSync(join(shims, n), "echo shim"); assert.ok(restrictedPrefixRefusals(join(shims, n), [], gr, V).length > 0, "shim " + n); }
  assert.ok(restrictedPrefixRefusals(process.execPath, [exe], gr, V).length > 0, "node with the executable as an argument");
  assert.ok(restrictedPrefixRefusals(process.execPath, [], gr, V).length > 0, "a different executable");
  // A file that merely has the right name, somewhere else.
  mkdirSync(join(root, "elsewhere", "bin"), { recursive: true });
  writeFileSync(join(root, "elsewhere", "bin", "claude.exe"), "a fake");
  assert.ok(restrictedPrefixRefusals(join(root, "elsewhere", "bin", "claude.exe"), [], gr, V).length > 0, "a fake exe with a matching name elsewhere");
  assert.ok(restrictedPrefixRefusals(exe, ["--model", "x"], gr, V).length > 0, "any prefix argument");
  assert.ok(restrictedPrefixRefusals(exe, [], null, V).length > 0, "npm root unknown");
  assert.ok(restrictedPrefixRefusals(exe, [], "relative/root", V).length > 0, "a relative npm root");
  assert.ok(restrictedPrefixRefusals(exe, [], gr, null).length > 0, "no version known");
  assert.ok(restrictedPrefixRefusals(exe, [], gr, "2.1.338").length > 0, "a reported version that is not the package's");
  // The package's own records must agree.
  const record = (name: string, over: { pkg?: object; bin?: string }) => { const e = entryFor(name, over); return { e, root: globalRootOf(e) }; };
  let r = record("launcher-name", { pkg: { name: "left-pad" } });
  assert.ok(restrictedPrefixRefusals(r.e, [], r.root, V).length > 0, "package name mismatch");
  r = record("launcher-version", { pkg: { version: "2.1.338" } });
  assert.ok(restrictedPrefixRefusals(r.e, [], r.root, "2.1.338").length > 0, "package version not supported");
  r = record("launcher-version2", { pkg: { version: "2.1.3370" } });
  assert.ok(restrictedPrefixRefusals(r.e, [], r.root, "2.1.3370").length > 0, "package version only resembling a supported one");
  r = record("launcher-binabs", { bin: exe });
  assert.ok(restrictedPrefixRefusals(r.e, [], r.root, V).length > 0, "bin.claude absolute");
  r = record("launcher-binempty", { bin: "" });
  assert.ok(restrictedPrefixRefusals(r.e, [], r.root, V).length > 0, "bin.claude empty");
  r = record("launcher-binout", { bin: "../../../../outside-bin.exe" });
  writeFileSync(join(root, "outside-bin.exe"), "outside");
  assert.ok(restrictedPrefixRefusals(join(root, "outside-bin.exe"), [], r.root, V).length > 0, "bin.claude outside the package");
  const nobin = record("launcher-nobin", { pkg: { bin: "bin/claude.exe" } });
  assert.ok(restrictedPrefixRefusals(nobin.e, [], nobin.root, V).length > 0, "bin that is not an object with claude");
  // Links that leave the package: its bin folder, and the package folder itself.
  const linkBin = record("launcher-linkbin", {});
  const outsideBin = join(root, "outside-bin-dir");
  mkdirSync(outsideBin, { recursive: true });
  writeFileSync(join(outsideBin, "claude.exe"), "outside");
  rmSync(join(dirname(linkBin.e)), { recursive: true, force: true });
  symlinkSync(outsideBin, dirname(linkBin.e), "junction");
  assert.ok(restrictedPrefixRefusals(linkBin.e, [], linkBin.root, V).length > 0, "a link from the package's bin folder to somewhere outside");
  const linkPkg = record("launcher-linkpkg", {});
  const outsidePkg = join(root, "outside-pkg");
  mkdirSync(join(outsidePkg, "bin"), { recursive: true });
  writeFileSync(join(outsidePkg, "package.json"), JSON.stringify({ name: "@anthropic-ai/claude-code", version: V, bin: { claude: "bin/claude.exe" } }));
  writeFileSync(join(outsidePkg, "bin", "claude.exe"), "outside");
  const pkgFolder = join(linkPkg.root, "@anthropic-ai", "claude-code");
  rmSync(pkgFolder, { recursive: true, force: true });
  symlinkSync(outsidePkg, pkgFolder, "junction");
  assert.ok(restrictedPrefixRefusals(join(outsidePkg, "bin", "claude.exe"), [], linkPkg.root, V).length > 0, "a package folder that is a link leaving the npm root");
});

it("a launcher that fails the allowlist is never executed: not to read its version, and not to run a job", async () => {
  const wrapper = markerExe("wrapper-a");
  const other = markerExe("wrapper-b");
  const gr = join(root, "never-used-global");
  mkdirSync(gr, { recursive: true });
  // Through info(): a wrapper placed outside any package, a bare name, a shim path and a prefix argument.
  const cases = [{ command: wrapper.exe, prefixArgs: [] }, { command: "claude.exe", prefixArgs: [] }, { command: join(root, "npm-shims", "claude.cmd"), prefixArgs: [] }, { command: other.exe, prefixArgs: ["--version"] }];
  for (const c of cases) {
    const info = await claudeCodeExecutor({ enabled: true, ...c, maxTurns: 5 }, () => gr, testVia).info({}, root);
    assert.equal(info.verified, false, JSON.stringify(c));
  }
  assert.equal(existsSync(wrapper.marker) || existsSync(other.marker), false, "info() ran nothing");
  // Through run(): refused before anything is asked of Mission Control or started.
  let authorised = 0, launched = 0;
  const logs: string[] = [];
  const ctx = (profile: string) => ({
    job: { ownerInitiated: true, executor: "claude_code", profile, prompt: "p", limits: { timeoutMs: 60_000 }, resume: undefined },
    dirs: { out: join(root, "out") }, cwd: root, env: () => ({}), signal: new AbortController().signal, log: (l: string) => logs.push(l),
    checkpoint: async () => undefined, refused: () => undefined, authorise: async () => { authorised++; return Date.now() + 60_000; }, launched: () => { launched++; }, creative: undefined,
  }) as never;
  for (const profile of ["read_only", "research", "develop"]) {
    await assert.rejects(claudeCodeExecutor({ enabled: true, command: wrapper.exe, prefixArgs: [], maxTurns: 5 }, () => gr, testVia).run(ctx(profile)), /launcher is not allowed/, profile);
  }
  assert.equal(existsSync(wrapper.marker), false, "run() ran nothing");
  assert.equal(authorised + launched, 0, "Mission Control was not asked and nothing was launched");
  assert.ok(logs.some((l) => l.startsWith("Security: refusing to launch")));
});

it("the version is read from the validated executable and must be exactly '<version> (Claude Code)' with exit 0", async () => {
  const exe = entryFor("probe-shapes");
  const env = {};
  const probe = async (code: string) => { stubCode(exe, code); return probeClaudeVersion(realpathSync.native(exe), root, env, testVia); };
  assert.equal(await probe(`console.log("2.1.337 (Claude Code)")`), "2.1.337");
  assert.equal(await probe(`process.stdout.write("2.1.337 (Claude Code)")`), "2.1.337", "no trailing line break is fine");
  for (const [name, code] of [
    ["a suffix", `console.log("2.1.337 (Claude Code) extra")`], ["another version", `console.log("2.1.338 (Claude Code)")`], ["no product name", `console.log("2.1.337")`],
    ["an extra line", `console.log("2.1.337 (Claude Code)\\nwarning")`], ["text before", `console.log("note 2.1.337 (Claude Code)")`], ["empty", ``],
    ["non-zero exit with the right text", `console.log("2.1.337 (Claude Code)"); process.exit(3)`], ["the right text on stderr only", `console.error("2.1.337 (Claude Code)")`],
  ] as const) assert.equal(await probe(code), null, name);
});

it("a version read earlier cannot authorise a launch: the validated executable reports its version again just before the job starts, resumed launches included", async () => {
  const exe = entryFor("stale-probe");
  const flag = join(root, "stale-probe.version");
  writeFileSync(flag, "2.1.337 (Claude Code)");
  const probes = join(root, "stale-probe.count");
  const ran = join(root, "stale-probe.ran");
  stubCode(exe, `const fs = require("node:fs"); if (process.argv.includes("--version")) { fs.appendFileSync(${JSON.stringify(probes)}, "x"); console.log(fs.readFileSync(${JSON.stringify(flag)}, "utf8")); process.exit(0); } fs.writeFileSync(${JSON.stringify(ran)}, "ran");`);
  const config = { enabled: true as const, command: exe, prefixArgs: [] as string[], maxTurns: 5 };
  const executor = claudeCodeExecutor(config, () => globalRootOf(exe), testVia);
  const info = await executor.info({}, root);
  assert.equal(info.verified, true);
  assert.equal(info.version, "2.1.337 (Claude Code)");
  // The installed program changes after that probe.
  writeFileSync(flag, "2.1.338 (Claude Code)");
  let authorised = 0, launched = 0;
  const ctx = (resume: boolean) => ({
    job: { ownerInitiated: true, executor: "claude_code", profile: "read_only", prompt: "p", limits: { timeoutMs: 60_000 }, resume: resume ? { claudeSessionId: "sess-abcdef123456" } : undefined },
    dirs: { out: join(root, "out") }, cwd: root, env: () => process.env as Record<string, string>, signal: new AbortController().signal, log: () => undefined,
    checkpoint: async () => undefined, refused: () => undefined, authorise: async () => { authorised++; return Date.now() + 60_000; }, launched: () => { launched++; }, creative: undefined,
  }) as never;
  await assert.rejects(executor.run(ctx(false)), /could not be verified just before/);
  await assert.rejects(executor.run(ctx(true)), /could not be verified just before/, "a resumed launch is probed too");
  assert.equal(authorised, 2, "Mission Control was asked each time, then the fresh probe ran");
  assert.equal(launched, 0);
  assert.equal(existsSync(ran), false, "the job itself never started");
  assert.equal(readFileSync(probes, "utf8").length, 3, "one probe at info() and one fresh probe before each launch attempt");
});

it("the launcher policy and the supported version list are part of the fingerprint", () => {
  const base = claudePolicyFingerprint();
  assert.match(base, /^[0-9a-f]{64}$/);
  assert.equal(claudePolicyFingerprint(), base, "stable");
  assert.deepEqual([...supportedRestrictedClaudeVersions], ["2.1.337"]);
  assert.deepEqual(claudeLaunchPolicy, {
    version: 3, launcher: "absolute native executable", identity: "exact canonical package entry", package: "@anthropic-ai/claude-code",
    supportedVersions: ["2.1.337"], entry: "package.json bin.claude", prefixArgs: "empty", shell: false,
    versionVerification: "fresh before every launch, exit 0, output exactly '<version> (Claude Code)'", symlinkEscapes: "refused",
  });
  for (const key of Object.keys(claudeLaunchPolicy) as (keyof typeof claudeLaunchPolicy)[]) {
    const changed = { ...claudeLaunchPolicy, [key]: key === "supportedVersions" ? ["2.1.337", "2.1.338"] : key === "shell" ? true : key === "version" ? 4 : "changed" };
    assert.notEqual(claudePolicyFingerprint(changed), base, "changing " + key + " changes the fingerprint");
  }
  assert.notEqual(claudePolicyFingerprint(null), base, "and the block is really hashed");
  assert.equal(parseClaudeVersion("2.1.337 (Claude Code)"), "2.1.337");
  assert.equal(parseClaudeVersion("2.1.337"), "2.1.337");
  for (const bad of ["", "2.1.3370", "v2.1.337", "version 2.1.337", "2.1.337-beta", "2.1.337 (stub)", "2.1", "x\n2.1.337"]) assert.equal(parseClaudeVersion(bad), null, JSON.stringify(bad));
});

it("a Claude Code launcher with extra or widening arguments is never run: it is not offered, and a read-only job given to it directly is refused before anything starts", async () => {
  const stub = entryFor("claude-widen-stub");
  const ran = join(root, "claude-widen-stub.ran");
  stubCode(stub, `
    require("node:fs").writeFileSync(${JSON.stringify(ran)}, "ran");
    console.log("2.1.337 (Claude Code)");
  `);
  const widened = { enabled: true as const, command: stub, prefixArgs: ["--mcp-config", "extra.json"], maxTurns: 5 };
  // Not offered by the worker at all (and so not even asked its version).
  const s = await setup([], { claude_code: widened });
  try {
    await until("the executors line", () => s.said.some((l) => l.startsWith("Executors:")));
    assert.ok(s.said.some((l) => /claude_code not available/.test(l)), s.said.join(" | "));
  } finally { await s.stop(); }
  assert.equal(existsSync(ran), false, "the launcher was never executed");
  // Given a read-only job directly, it is refused with the arguments named, before Mission Control is asked.
  const logs: string[] = [];
  let asked = 0;
  const ctx = {
    job: { ownerInitiated: true, executor: "claude_code", profile: "read_only", prompt: "p", limits: { timeoutMs: 60_000 }, resume: undefined },
    dirs: { out: join(root, "out") }, cwd: root, env: () => ({}), signal: new AbortController().signal, log: (l: string) => logs.push(l),
    checkpoint: async () => undefined, refused: () => undefined, authorise: async () => { asked++; return Date.now() + 60_000; }, launched: () => undefined, creative: undefined,
  } as never;
  await assert.rejects(claudeCodeExecutor(widened, () => globalRootOf(stub), testVia).run(ctx), /launcher is not allowed/);
  assert.ok(logs.some((l) => /^Security: refusing to launch: .*--mcp-config/.test(l)));
  assert.equal(asked, 0);
  assert.equal(existsSync(ran), false);
});
it("research jobs may read the web but never edit, write or run commands", () => {
  const research = claudeToolPolicy("research", ["Read", "Edit", "Bash(npm test:*)"]);
  assert.deepEqual(research.tools, ["Read", "Glob", "Grep", "WebSearch", "WebFetch"], "the worker's develop list is not used");
  for (const t of ["Edit", "Write", "Bash", "Task"]) assert.ok(research.denied.includes(t), t);
  const ro = claudeToolPolicy("read_only", undefined);
  assert.ok(ro.denied.includes("WebSearch") && ro.denied.includes("WebFetch"), "read-only has no web");
  assert.deepEqual(claudeToolPolicy(undefined, ["Edit"]), ro, "no profile means read-only");
  assert.deepEqual(claudeToolPolicy("develop", ["Read", "Edit"]).tools, ["Read", "Edit"]);
  const dirs = { worktree: "/jobs/x/worktree" };
  const args = agyArgs({ profile: "research" }, "/jobs/x/sandbox", dirs, []);
  const settings = JSON.parse(args[args.indexOf("--settings") + 1]!) as { permissions: { allow?: string[]; deny: string[] } };
  assert.deepEqual(settings.permissions.allow, ["read_url(*)"]);
  assert.deepEqual(settings.permissions.deny, ["command(*)", "execute_url(*)", "mcp(*)", "write_file(*)"], "no commands, browser, MCP or writes");
  const roSettings = JSON.parse(agyArgs({ profile: "read_only" }, "/jobs/x/sandbox", dirs, [])[args.indexOf("--settings") + 1]!) as { permissions: { allow?: string[]; deny: string[] } };
  assert.equal(roSettings.permissions.allow, undefined);
  assert.ok(roSettings.permissions.deny.includes("read_url(*)"), "read-only has no web");
  assert.doesNotThrow(() => assertNoBypass(args));
});

// The start check: whatever happens while a claim reply is in transit, nothing is launched without Mission Control's go-ahead.
const startClaude = { claude_code: { enabled: true, command: claudeStub, prefixArgs: [], maxTurns: 12 } };
const ownerJob = () => fakeJob({ executor: "claude_code", model: null, ownerInitiated: true, prompt: "Look only", messages: [] });

it("launches nothing for a job cancelled while its claim was in transit", async () => {
  let once = false;
  const s = await setup([ownerJob()], startClaude, { afterClaim: (taskId, server) => { if (!once) { once = true; server.fq.cancel(taskId); } } });
  try {
    await until("the refused start", () => s.said.some((l) => l.startsWith("Not started t-demo1")));
    await until("the job to end", () => s.worker.running().length === 0);
    assert.match(s.said.find((l) => l.startsWith("Not started t-demo1"))!, /refused the start \(cancelled\)/);
    assert.equal(existsSync(join(s.jobDir("t-demo1"), "sandbox", "received-1.json")), false, "the tool was never launched");
    assert.equal(s.server.fq.task("t-demo1")?.state, "cancelled");
    assert.ok(!s.server.store.logs("t-demo1", 1).some((l) => l.line.startsWith("Started")));
  } finally {
    await s.stop();
  }
});

it("launches nothing when the global stop comes on while a claim is in transit; the task goes back to the queue", async () => {
  const s = await setup([ownerJob()], startClaude, { afterClaim: (_taskId, server) => server.fq.setPaused(true) });
  try {
    await until("the refused start", () => s.said.some((l) => l.startsWith("Not started t-demo1")));
    assert.match(s.said.find((l) => l.startsWith("Not started t-demo1"))!, /\(paused\)/);
    assert.equal(existsSync(join(s.jobDir("t-demo1"), "sandbox", "received-1.json")), false, "the tool was never launched");
    const t = s.server.fq.task("t-demo1")!;
    assert.deepEqual([t.state, t.attempt], ["queued", 2]);
  } finally {
    await s.stop();
  }
});

it("launches nothing on a lease that ran out before the start check, and runs the next attempt normally", async () => {
  let once = false;
  // The host's clock jumps past the 90 s lease (but not the job's deadline) between the claim reply and the start check.
  const s = await setup([ownerJob()], startClaude, { afterClaim: (_taskId, _server, skew) => { if (!once) { once = true; skew.ms += 95_000; } } });
  try {
    await until("completion", () => s.server.fq.task("t-demo1")?.state === "done", 20_000);
    assert.match(s.said.find((l) => l.startsWith("Not started t-demo1"))!, /\(lease lost\)/);
    assert.ok(!s.server.store.logs("t-demo1", 1).some((l) => l.line.startsWith("Started")), "attempt 1 never launched the tool");
    assert.ok(s.server.store.logs("t-demo1", 2).some((l) => l.line.startsWith("Started claude_code")));
    // Attempt 1 is refused; attempt 2 asks before launching and once more as soon as the tool is running.
    assert.equal(s.server.requests.filter((r) => r === "POST /api/v1/workers/jobs/start").length, 3);
  } finally {
    await s.stop();
  }
});

// A start answer delayed in transit (RC3 review): Mission Control said yes, then the owner cancelled, the stop or a pause
// came on, or the lease ran out, before the answer reached the worker.
const hangJob = () => fakeJob({ executor: "claude_code", model: null, ownerInitiated: true, prompt: "Look only, hang", messages: [] });

it("a start answer held in transit while the owner cancels: the worker hears of the cancel first and launches nothing", async () => {
  const s = await setup([ownerJob()], startClaude, {
    holdStart: async (call, server, _skew, said) => {
      if (call !== 1) return;
      server.fq.cancel("t-demo1"); // committed after the yes was sent
      await until("a heartbeat to report the cancel", () => said.some((l) => l === "Stopping t-demo1 (cancelled)"));
    },
  });
  try {
    await until("the job to end", () => s.said.some((l) => l.startsWith("Failed t-demo1")));
    assert.equal(existsSync(join(s.jobDir("t-demo1"), "sandbox", "received-1.json")), false, "the tool was never launched");
    assert.equal(s.server.fq.task("t-demo1")?.state, "cancelled");
    assert.equal(s.server.requests.filter((r) => r === "POST /api/v1/workers/jobs/start").length, 1, "no second check: nothing was launched");
  } finally {
    await s.stop();
  }
});

it("a start answer held in transit past the lease: the worker hears the lease is gone and launches nothing", async () => {
  const s = await setup([ownerJob()], startClaude, {
    holdStart: async (call, server, skew, said) => {
      if (call !== 1) return;
      skew.ms += 95_000; // Mission Control's clock passes the 90 s lease while the answer is held
      await until("a heartbeat to report the lost lease", () => said.some((l) => l === "Stopping t-demo1 (lease lost)"));
      // Hold attempt 2 back: it would run in the same job folder and write the file this test looks for.
      server.fq.setPaused(true);
    },
  });
  try {
    await until("the lease loss", () => s.said.some((l) => l.startsWith("Lease lost for t-demo1")));
    assert.equal(existsSync(join(s.jobDir("t-demo1"), "sandbox", "received-1.json")), false, "the tool was never launched");
    assert.equal(s.server.fq.task("t-demo1")?.attempt, 2, "the expired attempt went back to the queue");
  } finally {
    await s.stop();
  }
});

it("a start answer held only briefly while new work is paused: the tool may start, and the check made as it starts kills it within one round trip", async () => {
  // The remaining window, stated honestly: if the answer arrives before any heartbeat reports the change, the worker
  // launches; it asks again at once and kills the process tree when refused. Nothing it produced is accepted.
  const s = await setup([hangJob()], startClaude, {
    holdStart: async (call, server) => { if (call === 1) server.fq.setPaused(true); },
  });
  try {
    await until("the refusal after launch", () => s.said.some((l) => l.startsWith("Mission Control refused t-demo1 just after launch (paused)")));
    await until("the job to end", () => s.worker.running().length === 0, 20_000);
    const t = s.server.fq.task("t-demo1")!;
    assert.deepEqual([t.state, t.result ?? null], ["queued", null], "back in the queue; no result accepted");
    assert.equal(s.server.requests.filter((r) => r === "POST /api/v1/workers/jobs/complete").length, 0, "nothing was published");
  } finally {
    await s.stop();
  }
});

it("runProcess refuses an already stopped job, or one whose lease could have run out, before spawning anything", async () => {
  const marker = join(root, "spawned-marker.txt");
  const args = ["-e", `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "ran")`];
  const ac = new AbortController();
  ac.abort("cancelled");
  let spawned = false;
  await assert.rejects(runProcess({ command: process.execPath, args, cwd: root, env: {}, timeoutMs: 5000, signal: ac.signal, onSpawn: () => { spawned = true; } }), (e: unknown) => e instanceof NotLaunched && e.reason === "aborted");
  await assert.rejects(runProcess({ command: process.execPath, args, cwd: root, env: {}, timeoutMs: 5000, notAfter: Date.now() - 1, onSpawn: () => { spawned = true; } }), (e: unknown) => e instanceof NotLaunched && e.reason === "lease_expired");
  assert.equal(spawned, false);
  assert.equal(existsSync(marker), false, "no process ran");
  const r = await runProcess({ command: process.execPath, args, cwd: root, env: {}, timeoutMs: 5000, notAfter: Date.now() + 60_000, onSpawn: () => { spawned = true; } });
  assert.equal(r.code, 0);
  assert.equal(spawned, true);
  assert.equal(existsSync(marker), true, "inside its lease it runs");
});

it("a cancel is seen within the heartbeat bound while logs have used up the worker's request allowance (RC3 review N1)", async () => {
  const job = fakeJob({ executor: "claude_code", model: null, ownerInitiated: true, prompt: "hang", messages: [] });
  const s = await setup([job], { claude_code: { enabled: true, command: claudeStub, prefixArgs: [], maxTurns: 12 } });
  try {
    const pidFile = join(s.jobDir("t-demo1"), "sandbox", "grandchild.pid");
    await until("the stub to start", () => existsSync(pidFile));
    // FIXTURE load: the worker's general allowance (logs, results) is used up, as a very chatty tool would.
    while (s.server.store.allow(s.enrolled.workerId)) { /* use it up */ }
    const pid = Number(readFileSync(pidFile, "utf8"));
    const alive = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
    const t0 = Date.now();
    s.server.fq.cancel("t-demo1");
    // The heartbeat has its own allowance, so the cancel arrives at once and the whole tree is killed.
    await until("the tool to be killed", () => !alive(), 5_000);
    assert.ok(Date.now() - t0 < 5_000, "killed within a few heartbeats, not at the end of the lease");
    assert.ok(s.said.includes("Stopping t-demo1 (cancelled)"));
    s.skew.ms += 61_000; // the general allowance renews, so the worker can report the end and the test can close
    assert.equal(s.server.fq.task("t-demo1")?.state, "cancelled");
  } finally {
    await s.stop();
  }
});

it("a cancel lands within a couple of seconds even when the worker has used up its log, heartbeat and start allowances (RC3 review N1)", async () => {
  const job = fakeJob({ executor: "claude_code", model: null, ownerInitiated: true, prompt: "hang", messages: [] });
  const s = await setup([job], { claude_code: { enabled: true, command: claudeStub, prefixArgs: [], maxTurns: 12 } });
  try {
    const pidFile = join(s.jobDir("t-demo1"), "sandbox", "grandchild.pid");
    await until("the stub to start", () => existsSync(pidFile));
    // FIXTURE load: every ordinary allowance is used up, as a misbehaving or very busy worker would.
    for (const kind of ["general", "heartbeat", "start"] as const) while (s.server.store.allow(s.enrolled.workerId, kind)) { /* use it up */ }
    const pid = Number(readFileSync(pidFile, "utf8"));
    const alive = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
    const t0 = Date.now();
    s.server.fq.cancel("t-demo1");
    // Each refused heartbeat carries the cancel under its own allowance, so the tree is killed at once.
    await until("the tool to be killed", () => !alive(), 3_000);
    assert.ok(Date.now() - t0 < 3_000, "within a couple of seconds");
    assert.ok(s.said.includes("Stopping t-demo1 (cancelled)"));
    assert.equal(s.server.fq.task("t-demo1")?.state, "cancelled", "the cancel itself was recorded at once and stays recorded");
    s.skew.ms += 61_000; // the allowances renew, so the worker can report the end and the test can close
  } finally {
    await s.stop();
  }
});

it("the check just after launch is asked again when Mission Control is busy or failing, and the tool is stopped if it cannot be confirmed in time (RC3 review N1)", async () => {
  const s = await setup([hangJob()], startClaude, {
    // FIXTURE: every answer to the confirmation just after launch is lost to a server error.
    holdStart: async (call) => { if (call >= 2) throw new ServerError(503, "unavailable"); },
  });
  try {
    await until("the stop after launch", () => s.said.some((l) => l.startsWith("Mission Control could not confirm t-demo1 just after launch")));
    await until("the job to end", () => s.worker.running().length === 0, 20_000);
    assert.equal(s.server.requests.filter((r) => r === "POST /api/v1/workers/jobs/complete").length, 0, "nothing was published");
  } finally {
    await s.stop();
  }
});

it("a tool not launched because its lease could have run out is handed back for a retry, although its log is already closed (RC3 review)", async () => {
  const server = await startTestServer([ownerJob()], { clock: () => Date.now() });
  const { token } = server.store.createEnrolment("owner@example.test");
  const enrolled = await createClient(server.url, null).enrol(token, "Desktop");
  const dataDir = mkdtempSync(join(root, "data-"));
  const config = configSchema.parse({ server: server.url, ...enrolled, name: "Desktop", mode: "Dev", dataDir, repos: {}, executors: startClaude });
  // FIXTURE executor: the start check succeeds, then the last local check finds the lease could have run out, as a slow
  // machine between the answer and the spawn would.
  const [claude] = buildExecutors(config, rootFor(config), testVia);
  const fixture = { ...claude!, run: async (ctx: Parameters<typeof claude.run>[0]) => { await ctx.authorise(); throw new NotLaunched("lease_expired"); } };
  const said: string[] = [];
  const worker = createWorker({ config, dataDir, client: createClient(server.url, enrolled), executors: [fixture], probe, heartbeatMs: 200, baseEnv, say: (l) => said.push(l) });
  const ac = new AbortController();
  const running = worker.run(ac.signal);
  try {
    await until("the refusal before launch", () => said.includes("Not started t-demo1: its lease could have run out before launch"));
    await until("the report to arrive", () => (server.fq.task("t-demo1")?.failures.length ?? 0) > 0);
    const t = server.fq.task("t-demo1")!;
    assert.match(t.failures[0]!.reason, /could have run out before the tool was launched; nothing ran/);
    assert.equal(t.failures[0]!.retryable, true, "handed back for a retry, not left to wait for the lease to expire");
  } finally {
    ac.abort();
    await running;
    await server.close();
  }
});

it("a stop kills what the tool started even after the tool itself has exited (RC3 review)", async () => {
  // FIXTURE tool: starts a child that keeps the output open, records its ID, and exits at once. On Windows the child is
  // detached only to leave Node's own job object (which would end it with its parent); a CLI not written in Node has none.
  const pidFile = join(root, "orphan.pid");
  const script = `const { spawn } = require("node:child_process"); const c = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: ["ignore", "inherit", "inherit"], detached: process.platform === "win32" }); require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(c.pid)); process.exit(0);`;
  const ac = new AbortController();
  const run = runProcess({ command: process.execPath, args: ["-e", script], cwd: root, env: { ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}) }, timeoutMs: 60_000, signal: ac.signal });
  await until("the child to start", () => existsSync(pidFile));
  const pid = Number(readFileSync(pidFile, "utf8"));
  const alive = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
  await new Promise((r) => setTimeout(r, 500)); // the tool itself has exited by now; its child holds the output open
  assert.equal(alive(), true);
  ac.abort("cancelled");
  const r = await run;
  assert.equal(r.killed, "aborted");
  await until("the orphan to be killed", () => !alive(), 20_000);
});

it("after the tool has exited, its process group is signalled only while something it started still holds its output (RC3 review of 322c8fc)", () => {
  // FIXTURE child: an exited tool whose process ID is a number no live process here uses. `process.kill` is recorded,
  // not called, so nothing on this machine is signalled.
  const exited = { pid: 2_000_000_001, exitCode: 0, signalCode: null, kill: () => true };
  const calls: number[] = [];
  const real = process.kill;
  process.kill = ((pid: number) => { calls.push(pid); return true; }) as typeof process.kill;
  try {
    killTree(exited, undefined, false);
    assert.deepEqual(calls, [], "output closed: the ID may belong to someone else now, so nothing is signalled");
    killTree(exited, undefined, true);
    // On Linux the group is signalled; on Windows survivors are found by parent ID instead (needs the spawn time).
    assert.deepEqual(calls, process.platform === "win32" ? [] : [-2_000_000_001]);
  } finally {
    process.kill = real;
  }
});

// ---------------------------------------------------------------------------------------------------------------------
// Continuing an earlier session (Ozo relay follow-ups). Stub CLIs below keep "sessions" the way the real ones do: Claude
// Code's belong to the working folder, the others are global. A stub rejects an id it does not know, as the real CLIs do.
// ---------------------------------------------------------------------------------------------------------------------
const resumeStub = join(root, "resume-stub.js");
const resumeStore = join(root, "resume-store");
const resumeCalls = join(root, "resume-calls.jsonl");
writeFileSync(resumeStub, `
  const fs = require("node:fs");
  const path = require("node:path");
  const crypto = require("node:crypto");
  const kind = process.argv[2];
  const args = process.argv.slice(3);
  if (args.includes("--version")) { console.log(kind === "claude" ? "2.1.337 (Claude Code)" : "1.0.0 (stub)"); process.exit(0); }
  const after = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : null);
  const asked = kind === "claude" || kind === "grok" ? after("--resume") : kind === "agy" ? after("--conversation") : args.includes("resume") ? (args.slice(args.indexOf("resume") + 1).find((a) => /^[0-9a-f]{8}-/.test(a)) || null) : null;
  const dir = kind === "claude" ? path.join(process.cwd(), ".stub-sessions") : path.join(${JSON.stringify(resumeStore)}, kind);
  fs.mkdirSync(dir, { recursive: true });
  fs.appendFileSync(${JSON.stringify(resumeCalls)}, JSON.stringify({ kind, args, cwd: process.cwd() }) + "\\n");
  let stdin = "";
  const go = () => {
    if (asked && !fs.existsSync(path.join(dir, asked))) { console.error("error: no saved session found with ID " + asked); process.exit(1); }
    // "REPLACE" makes the tool begin a different conversation than the one asked for.
    const id = asked && !stdin.includes("REPLACE") ? asked : (after("--session-id") || crypto.randomUUID());
    fs.writeFileSync(path.join(dir, id), "x");
    const text = (asked ? "resumed:" : "new:") + id;
    if (kind === "claude") {
      console.log(JSON.stringify({ type: "system", subtype: "init", session_id: id }));
      console.log(JSON.stringify({ type: "result", is_error: false, result: text, usage: { input_tokens: 1, output_tokens: 1 } }));
    } else if (kind === "codex") {
      console.log(JSON.stringify({ type: "thread.started", thread_id: id }));
      console.log(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text } }));
      console.log(JSON.stringify({ type: "turn.completed", usage: { input_tokens: 1, output_tokens: 1 } }));
    } else if (kind === "agy") {
      console.log(JSON.stringify({ event: "init", conversation_id: id, init: { permission_mode: "request-review" } }));
      console.log(JSON.stringify({ event: "result", result: { status: "SUCCESS", response: text, usage: { input_tokens: 1, output_tokens: 1 } } }));
    } else if (kind === "gemini-old") {
      console.log(JSON.stringify({ type: "init", session_id: id }));
      console.log(JSON.stringify({ type: "message", role: "assistant", content: text }));
      console.log(JSON.stringify({ type: "result", status: "success", stats: {} }));
    } else {
      console.log(JSON.stringify({ type: "system", subtype: "init" }));
      console.log(JSON.stringify({ type: "result", result: text, usage: { inputTokens: 1, outputTokens: 1 } }));
    }
  };
  if (kind === "grok") go();
  else { process.stdin.on("data", (c) => (stdin += c)); process.stdin.on("end", go); }
`);
// A restricted Claude launch accepts only one script path as a prefix argument, so Claude's stub gets a wrapper that adds its kind.
const claudeWrapper = entryFor("resume-claude-wrapper");
stubCode(claudeWrapper, `process.argv.splice(2, 0, "claude"); require(${JSON.stringify(resumeStub)});`);
const stubbed = (kind: string, extra: object = {}) => ({ enabled: true, ...(kind === "claude" ? { command: claudeWrapper, prefixArgs: [] as string[] } : { command: process.execPath, prefixArgs: [resumeStub, kind] }), ...extra });
const allStubs = (): WorkerConfig["executors"] => ({ claude_code: stubbed("claude", { maxTurns: 5 }), codex: stubbed("codex"), gemini: stubbed("agy", { cli: "antigravity", maxTurns: 5 }), grok: stubbed("grok", { maxTurns: 5 }) } as WorkerConfig["executors"]);
const callsFor = (key: string) => (existsSync(resumeCalls) ? readFileSync(resumeCalls, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as { kind: string; args: string[]; cwd: string }) : []).filter((c) => c.cwd.includes(key));
let jobNo = 0;
/** One worker run per job, on the same data folder, so what one job leaves (a stable folder, a session) is there for the next. */
type Home = { dataDir: string; executors: WorkerConfig["executors"] };
const home = (executors: WorkerConfig["executors"] = allStubs()): Home => ({ dataDir: mkdtempSync(join(root, "home-")), executors });
const relayJob = async (h: Home, executor: "claude_code" | "codex" | "gemini" | "grok", key: string, resumeSessionId?: string, prompt = "Answer from the earlier conversation") => {
  const taskId = `t-res${++jobNo}`;
  const job = { ...fakeJob({ taskId, executor, model: null, ownerInitiated: true, prompt, messages: [] }), profile: "read_only" as const, sessionKey: key, ...(resumeSessionId ? { resumeSessionId } : {}) };
  const s = await setup([job], h.executors, { dataDir: h.dataDir });
  try {
    await until(`${taskId} to end`, () => ["done", "failed"].includes(s.server.fq.task(taskId)?.state ?? ""), 20_000);
    const t = s.server.fq.task(taskId)!;
    return { taskId, task: t, output: t.result?.output ?? "", log: s.server.store.logs(taskId, 1).map((l) => l.line) };
  } finally { await s.stop(); }
};
const uuid = (n: number) => `0a1b2c3d-4e5f-4a6b-8c7d-${String(n).padStart(12, "0")}`;
const sessionOf = (output: string) => output.split(":")[1]!;

it("resume arguments are built from each CLI's own flag, and only for a valid id", () => {
  const dirs = { worktree: "/jobs/x/worktree" };
  const id = uuid(1);
  // Codex: `exec resume <id>`, with the sandbox given before `resume` and never widened.
  assert.deepEqual(codexArgs({ profile: "read_only" }, "/sessions/codex/k", dirs, [], id), ["exec", "--sandbox", "read-only", "--json", "resume", "--skip-git-repo-check", id, "-"]);
  assert.deepEqual(codexArgs({ profile: "read_only" }, "/sessions/codex/k", dirs, [], null), ["exec", "--sandbox", "read-only", "--json", "--skip-git-repo-check", "-"]);
  assert.ok(codexArgs({ profile: "research" }, "/sessions/codex/k", dirs, [], id).includes("--search"));
  // Antigravity: `--conversation <id>`, with every deny rule and the request-review mode kept.
  const agy = agyArgs({ profile: "read_only" }, "/sessions/gemini/k", dirs, [], id);
  assert.deepEqual(agy.slice(-2), ["--conversation", id]);
  assert.ok(agyArgs({ profile: "read_only" }, "/sessions/gemini/k", dirs, [], null).every((a) => a !== "--conversation"));
  assert.equal((JSON.parse(agy[agy.indexOf("--settings") + 1]!) as { toolPermission: string }).toolPermission, "request-review");
  // A bad id reaches no command line, whatever it looks like.
  for (const bad of ["../../x", "abc; rm -rf /", "--dangerously-skip-permissions", "", "5f0a7c1e-3b2d-4c6a-9e8f-1a2b3c4d5e6", `${id} --x`, "$(id)"]) {
    assert.throws(() => codexArgs({ profile: "read_only" }, "/s", dirs, [], bad), ExecError, bad);
    assert.throws(() => agyArgs({ profile: "read_only" }, "/s", dirs, [], bad), ExecError, bad);
    assert.deepEqual(resumeWanted({ executor: "claude_code", resumeSessionId: bad }), { id: null, skip: "invalid" }, bad);
    assert.equal(validSessionId("grok", bad), false, bad);
  }
  assert.deepEqual(resumeWanted({ executor: "claude_code", resumeSessionId: id }), { id, skip: null });
  assert.deepEqual(resumeWanted({ executor: "claude_code" }), { id: null, skip: null });
  assert.equal(validSessionId("ollama", id), false, "a local model has no session to continue");
  // The owner's own prefix arguments still cannot name a conversation.
  assert.throws(() => agyArgs({ profile: "read_only" }, "/s", dirs, ["--conversation", id]), ExecError);
});

it("the stable folder for a relay job is inside the worker's data folder, per project and tool, and only for read-only work with no repository", () => {
  const data = mkdtempSync(join(root, "stable-"));
  const base = { executor: "claude_code" as const, sessionKey: "abcdefgh-1234", workspace: { project: "general", repo: null, baseBranch: null }, profile: "read_only" as const };
  const made = stableSessionDir(data, base)!;
  assert.equal(made.dir, join(data, "sessions", "claude_code", "abcdefgh-1234"));
  assert.equal(made.existed, false);
  assert.equal(stableSessionDir(data, base)!.existed, true);
  assert.notEqual(stableSessionDir(data, { ...base, executor: "codex" })!.dir, made.dir, "per tool");
  assert.equal(stableSessionDir(data, { ...base, sessionKey: undefined }), null);
  assert.equal(stableSessionDir(data, { ...base, profile: "develop" }), null);
  assert.equal(stableSessionDir(data, { ...base, workspace: { ...base.workspace, repo: "site" } }), null);
  assert.equal(stableSessionDir(data, { ...base, executor: "ollama" }), null);
  for (const key of ["..", "../../escape", "a/b/cdefgh", "abc\\defghi", "short"]) assert.equal(stableSessionDir(data, { ...base, sessionKey: key }), null, key);
  assert.ok(!existsSync(join(data, "escape")));
});

it("Claude Code: a follow-up continues its real session in the project's stable folder, and the log says so", async () => {
  const h = home();
  {
    const key = "proj-claude-1";
    const first = await relayJob(h, "claude_code", key);
    assert.equal(first.task.state, "done");
    assert.match(first.output, /^new:/);
    assert.ok(!first.log.some((l) => l.startsWith("Resume:")), "nothing asked for, nothing said");
    const id = sessionOf(first.output);
    assert.ok(existsSync(join(h.dataDir, "sessions", "claude_code", key, ".stub-sessions", id)), "the session lives in the project's stable folder");
    const second = await relayJob(h, "claude_code", key, id);
    assert.equal(second.task.state, "done");
    assert.equal(second.output, `resumed:${id}`);
    assert.ok(second.log.includes(`Resume: continued Claude Code session ${id}`), second.log.join("\n"));
    const call = callsFor(key).at(-1)!;
    assert.deepEqual(call.args.slice(call.args.indexOf("--resume"), call.args.indexOf("--resume") + 2), ["--resume", id]);
    assert.ok(call.args.includes("--allowedTools") && call.args.includes("--disallowedTools"), "the read-only tool policy applies to a continued session too");
    assert.ok(!call.args.some((a) => /dangerously|bypass/i.test(a)));
  }
});

it("Claude Code: a session the CLI no longer has does not fail the job; it runs once as a new session and says why", async () => {
  const h = home();
  {
    const key = "proj-claude-2";
    await relayJob(h, "claude_code", key); // the project's folder exists; only the session is missing
    const gone = uuid(2);
    const run = await relayJob(h, "claude_code", key, gone);
    assert.equal(run.task.state, "done", run.log.join("\n"));
    assert.match(run.output, /^new:/, "answered as a new session");
    assert.ok(run.log.some((l) => /^Resume: not continued \(rejected\)/.test(l)), run.log.join("\n"));
    assert.ok(!run.log.some((l) => l.startsWith("Resume: continued")), "never claims a continuation that did not happen");
    const calls = callsFor(key);
    assert.equal(calls.length, 3, "the first job, then one try with the id and one retry without");
    assert.ok(calls[1]!.args.includes("--resume"));
    assert.ok(!calls[2]!.args.includes("--resume"));
    assert.equal(run.task.failures.length, 0);
  }
});

it("Claude Code: when the project's folder is gone, it does not try the id and says the folder was gone", async () => {
  const h = home();
  {
    const key = "proj-claude-3";
    const first = await relayJob(h, "claude_code", key);
    const id = sessionOf(first.output);
    rmSync(join(h.dataDir, "sessions", "claude_code", key), { recursive: true, force: true });
    const run = await relayJob(h, "claude_code", key, id);
    assert.equal(run.task.state, "done");
    assert.match(run.output, /^new:/);
    assert.ok(run.log.some((l) => /^Resume: not continued \(folder_missing\)/.test(l)), run.log.join("\n"));
    assert.ok(callsFor(key).slice(-1).every((c) => !c.args.includes("--resume")), "the CLI was not given an id it could not have");
  }
});

it("Codex: `exec resume <id>` continues the thread, and a thread it does not have falls back to a new one", async () => {
  const h = home();
  {
    const key = "proj-codex-1";
    const first = await relayJob(h, "codex", key);
    const id = sessionOf(first.output);
    const second = await relayJob(h, "codex", key, id);
    assert.equal(second.output, `resumed:${id}`);
    assert.ok(second.log.includes(`Resume: continued Codex session ${id}`), second.log.join("\n"));
    const call = callsFor(key).at(-1)!;
    assert.deepEqual(call.args.slice(call.args.indexOf("resume")), ["resume", "--skip-git-repo-check", id, "-"]);
    assert.ok(call.args.indexOf("--sandbox") < call.args.indexOf("resume") && call.args[call.args.indexOf("--sandbox") + 1] === "read-only");
    const lost = await relayJob(h, "codex", key, uuid(3));
    assert.equal(lost.task.state, "done");
    assert.match(lost.output, /^new:/);
    assert.ok(lost.log.some((l) => /^Resume: not continued \(rejected\)/.test(l)));
    assert.ok(!lost.log.some((l) => l.startsWith("Resume: continued")));
  }
});

it("Antigravity: `--conversation <id>` continues it; falls back when it is gone; a different conversation is never called a continuation", async () => {
  const h = home();
  {
    const key = "proj-agy-1";
    const first = await relayJob(h, "gemini", key);
    const id = sessionOf(first.output);
    const second = await relayJob(h, "gemini", key, id);
    assert.equal(second.output, `resumed:${id}`);
    assert.ok(second.log.includes(`Resume: continued Gemini session ${id}`), second.log.join("\n"));
    const call = callsFor(key).at(-1)!;
    assert.deepEqual(call.args.slice(call.args.indexOf("--conversation")), ["--conversation", id]);
    assert.ok(call.args.includes("--sandbox") && call.args.includes("--settings"));
    const lost = await relayJob(h, "gemini", key, uuid(4));
    assert.equal(lost.task.state, "done");
    assert.ok(lost.log.some((l) => /^Resume: not continued \(rejected\)/.test(l)));
    // A tool that quietly started another conversation is not described as continuing the earlier one.
    const replaced = await relayJob(h, "gemini", key, id, "REPLACE this conversation");
    assert.equal(replaced.task.state, "done");
    assert.ok(replaced.log.some((l) => /^Resume: not continued \(replaced\)/.test(l)), replaced.log.join(String.fromCharCode(10)));
    assert.ok(!replaced.log.some((l) => l.startsWith("Resume: continued")));
  }
});

it("Grok: `--resume <id>` continues it, without naming a new session id, and falls back when it is gone", async () => {
  const h = home();
  {
    const key = "proj-grok-1";
    const first = await relayJob(h, "grok", key);
    const id = sessionOf(first.output);
    assert.ok(callsFor(key)[0]!.args.includes("--session-id"), "a new session names its own id");
    const second = await relayJob(h, "grok", key, id);
    assert.equal(second.output, `resumed:${id}`);
    assert.ok(second.log.includes(`Resume: continued Grok session ${id}`), second.log.join("\n"));
    const call = callsFor(key).at(-1)!;
    assert.deepEqual(call.args.slice(call.args.indexOf("--resume"), call.args.indexOf("--resume") + 2), ["--resume", id]);
    assert.ok(!call.args.includes("--session-id"));
    assert.equal(second.log.filter((l) => /^Grok session .* started$/.test(l)).length, 1);
    const lost = await relayJob(h, "grok", key, uuid(5));
    assert.equal(lost.task.state, "done");
    assert.match(lost.output, /^new:/);
    assert.ok(lost.log.some((l) => /^Resume: not continued \(rejected\)/.test(l)));
    assert.equal(lost.log.filter((l) => /^Grok session .* started$/.test(l)).length, 1, "only the real new session is logged, never the rejected id");
  }
});

it("the older Gemini CLI cannot continue a session, and says so rather than pretending", async () => {
  const h = home({ gemini: stubbed("gemini-old", { cli: "gemini-cli", maxTurns: 5 }) } as WorkerConfig["executors"]);
  {
    const run = await relayJob(h, "gemini", "proj-old-1", uuid(6));
    assert.equal(run.task.state, "done", run.log.join(String.fromCharCode(10)));
    assert.match(run.output, /^new:/);
    assert.ok(run.log.some((l) => /^Resume: not continued \(unsupported\)/.test(l)));
    assert.ok(!run.log.some((l) => l.startsWith("Resume: continued")));
  }
});

it("a job whose session id is not valid for its tool is refused by Mission Control and never reaches a tool", async () => {
  const taskId = `t-res${++jobNo}`;
  const bad = { ...fakeJob({ taskId, executor: "claude_code", model: null, ownerInitiated: true, prompt: "x", messages: [] }), profile: "read_only" as const, sessionKey: "proj-bad-1", resumeSessionId: "../../etc/passwd" };
  const s = await setup([bad], allStubs());
  try {
    await until("refusal", () => s.server.fq.task(taskId)?.state === "failed");
    assert.match(s.server.fq.task(taskId)!.failures[0]!.reason, /could not be sent to a worker/);
    assert.equal(callsFor("proj-bad-1").length, 0);
  } finally { await s.stop(); }
});
