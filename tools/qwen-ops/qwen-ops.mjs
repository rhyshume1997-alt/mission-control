// Qwen Ops queue: hand approved local operations to Qwen (OpenCode + Ollama) and collect grounded results.
//
//   node qwen-ops.mjs submit --title "Daily checks" --step "..." [--step "..."] [--wait]
//   node qwen-ops.mjs serve              # the runner: takes tasks from queue/inbox one at a time, forever
//   node qwen-ops.mjs result <id> [--wait]
//   node qwen-ops.mjs status
//
// Safety model
// - What Qwen may do is decided by ./opencode.json, not by the task text: edits only inside ./workspace, shell commands only
//   from an exact allow-list of read-only checks, no web, nothing outside the workspace. Tested: refusals are enforced.
// - A task is a file in queue/inbox. Only this Windows account can write there; the runner never takes work from the network.
// - Results are grounded: the runner records every tool call and its real output from OpenCode's event stream. A step in
//   which Qwen made no successful tool call is marked "unverified", because Qwen has been seen inventing outcomes.
// - Before each task the runner checks free memory, so it never pushes the desktop into swapping.
// - A task interrupted by a stop is filed as failed, never rerun, so no step can run twice.
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync, appendFileSync, unlinkSync, statSync, copyFileSync } from "node:fs";
import { freemem } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { ROOT, loadConfig } from "./lib/config.mjs";
import { gradePromptStep } from "./lib/grading.mjs";
import { STEP_PREFIX, runStep as runOpenCodeStep } from "./lib/opencode.mjs";

const config = loadConfig();
const Q = (...p) => join(ROOT, "queue", ...p);
const WORKSPACE = config.workspace;
const REPORTS = join(ROOT, "reports");
const MIN_FREE_RAM = 3 * 1024 ** 3;
const POLL_MS = 10_000;
for (const d of ["inbox", "working", "done", "failed"]) mkdirSync(Q(d), { recursive: true });
mkdirSync(REPORTS, { recursive: true });
mkdirSync(WORKSPACE, { recursive: true });

const now = () => new Date().toISOString();
const log = (msg) => { const line = `${now()} ${msg}`; console.log(line); appendFileSync(join(ROOT, "queue", "runner.log"), line + "\n"); };
const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const many = (name) => args.flatMap((a, i) => (a === `--${name}` && args[i + 1] !== undefined ? [args[i + 1]] : []));
const one = (name) => many(name)[0];
const runStep = (title, session, prompt) => {
  if (!config.opencodeCli) throw new Error("opencodeCli is not set in qwen-ops.local.json");
  return runOpenCodeStep({ cli: config.opencodeCli, root: ROOT, workspace: WORKSPACE }, title, session, prompt);
};

function findTask(id) {
  for (const state of ["done", "failed", "working", "inbox"]) {
    const f = readdirSync(Q(state)).find((n) => n.endsWith(`-${id}.json`));
    if (f) return { state, file: Q(state, f), task: JSON.parse(readFileSync(Q(state, f), "utf8")) };
  }
  return null;
}

async function waitFor(id, timeoutMs = 45 * 60_000) {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const t = findTask(id);
    if (t && (t.state === "done" || t.state === "failed")) return t;
    if (Date.now() > until) return t;
    await new Promise((r) => setTimeout(r, 3000));
  }
}

async function runTask(entry) {
  const { file } = entry;
  const task = JSON.parse(readFileSync(file, "utf8"));
  const working = Q("working", file.split(/[\\/]/).pop());
  renameSync(file, working);
  task.startedAt = now();
  task.steps = task.steps.map((s) => (typeof s === "string" ? { prompt: s } : s));
  log(`start ${task.id} "${task.title}" (${task.steps.length} steps)`);
  const before = new Map(readdirSync(WORKSPACE).map((n) => [n, statSync(join(WORKSPACE, n)).mtimeMs]));
  let session = null, failed = false;
  for (const [i, step] of task.steps.entries()) {
    const r = await runStep(`qwen-ops ${task.id}`, session, STEP_PREFIX + step.prompt);
    session ??= r.session;
    step.result = {
      at: now(), exitCode: r.code, timedOut: r.timedOut, tokensIn: r.tokensIn, tokensOut: r.tokensOut,
      tools: r.tools, answer: r.text,
      grounding: gradePromptStep(r.tools),
      stderr: r.stderr,
    };
    log(`  step ${i + 1}: ${r.tools.map((t) => `${t.tool}:${t.status}`).join(", ") || "no tool calls"}${r.timedOut ? " (timed out)" : ""}`);
    if (r.code !== 0 || r.timedOut) { failed = true; break; }
  }
  const changed = readdirSync(WORKSPACE).filter((n) => !before.has(n) || statSync(join(WORKSPACE, n)).mtimeMs !== before.get(n));
  task.workspaceFilesChanged = changed;
  task.saved = [];
  for (const n of changed) {
    const dest = join(REPORTS, `${task.id}-${n}`);
    copyFileSync(join(WORKSPACE, n), dest);
    task.saved.push(dest);
  }
  task.session = session;
  task.finishedAt = now();
  task.state = failed ? "failed" : "done";
  task.summary = {
    steps: task.steps.length,
    verifiedSteps: task.steps.filter((s) => s.result?.grounding.startsWith("verified")).length,
    unverifiedSteps: task.steps.filter((s) => s.result?.grounding.startsWith("unverified")).length,
    toolCalls: task.steps.reduce((n, s) => n + (s.result?.tools.length ?? 0), 0),
  };
  const out = Q(task.state, working.split(/[\\/]/).pop());
  writeFileSync(out, JSON.stringify(task, null, 2));
  unlinkSync(working);
  appendFileSync(join(ROOT, "queue", "ledger.jsonl"), JSON.stringify({ id: task.id, title: task.title, state: task.state, submittedAt: task.submittedAt, finishedAt: task.finishedAt, ...task.summary }) + "\n");
  log(`end ${task.id} ${task.state}: ${task.summary.verifiedSteps}/${task.summary.steps} steps verified; saved ${task.saved.length} file(s)`);
}

async function serve() {
  const lock = join(ROOT, "queue", "runner.lock");
  if (existsSync(lock)) {
    const pid = Number(readFileSync(lock, "utf8"));
    let alive = false; try { process.kill(pid, 0); alive = true; } catch { /* gone */ }
    if (alive) { console.error(`A runner is already running (process ${pid}).`); process.exit(1); }
  }
  writeFileSync(lock, String(process.pid));
  process.on("exit", () => { try { unlinkSync(lock); } catch { /* already gone */ } });
  for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => process.exit(0));
  // A task left in working/ by a runner that stopped mid-task is never run again automatically: some of its steps may
  // already have run, and running them twice could repeat an action. It is filed as failed ("interrupted") for review.
  for (const n of readdirSync(Q("working"))) {
    const t = JSON.parse(readFileSync(Q("working", n), "utf8"));
    Object.assign(t, { state: "failed", finishedAt: now(), error: "interrupted: the runner stopped during this task; not rerun automatically, so no step runs twice. Resubmit it if it is still wanted." });
    writeFileSync(Q("failed", n), JSON.stringify(t, null, 2));
    unlinkSync(Q("working", n));
    log(`filed interrupted task ${n} as failed (not rerun)`);
  }
  log(`runner started (process ${process.pid})`);
  let waitingForMemory = false;
  for (;;) {
    const next = readdirSync(Q("inbox")).filter((n) => n.endsWith(".json")).sort()[0];
    if (next) {
      if (freemem() < MIN_FREE_RAM) {
        if (!waitingForMemory) log(`waiting: only ${(freemem() / 1024 ** 3).toFixed(1)} GB of RAM free (needs 3 GB)`);
        waitingForMemory = true;
      } else {
        waitingForMemory = false;
        try { await runTask({ file: Q("inbox", next) }); } catch (e) { log(`runner error on ${next}: ${e.message}`); }
        continue;
      }
    }
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
}

const cmd = args[0];
if (cmd === "submit") {
  const steps = many("step");
  if (!steps.length) { console.error("Give at least one --step."); process.exit(2); }
  const id = `${Date.now().toString(36)}${randomBytes(2).toString("hex")}`;
  const task = { id, title: one("title") ?? steps[0].slice(0, 60), submittedBy: one("by") ?? "claude-code", submittedAt: now(), state: "queued", steps };
  writeFileSync(Q("inbox", `${task.submittedAt.replace(/[:.]/g, "-")}-${id}.json`), JSON.stringify(task, null, 2));
  console.log(id);
  if (flag("wait")) { const t = await waitFor(id); console.log(JSON.stringify(t?.task ?? { id, state: "not found" }, null, 2)); }
} else if (cmd === "result") {
  const t = flag("wait") ? await waitFor(args[1]) : findTask(args[1]);
  console.log(JSON.stringify(t ? t.task : { error: "no such task" }, null, 2));
} else if (cmd === "status") {
  const lock = join(ROOT, "queue", "runner.lock");
  console.log(JSON.stringify({
    runner: existsSync(lock) ? `process ${readFileSync(lock, "utf8")}` : "not running",
    ...Object.fromEntries(["inbox", "working", "done", "failed"].map((s) => [s, readdirSync(Q(s)).length])),
  }, null, 2));
} else if (cmd === "serve") {
  await serve();
} else {
  console.error("Usage: submit | serve | result <id> [--wait] | status");
  process.exit(2);
}
