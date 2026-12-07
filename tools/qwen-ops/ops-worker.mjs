// Qwen Ops' Mission Control worker: takes "ops" tasks from Mission Control, has Qwen run each step through OpenCode, and
// reports what the tool events prove. It only pulls; Mission Control never connects to it.
//
//   node ops-worker.mjs enrol --url <Mission Control URL> --name <name>   (reads the one-time enrolment token from stdin)
//   node ops-worker.mjs run                                               (the loop; normally started by supervisor.mjs)
//   node ops-worker.mjs status
//
// Safety model
// - The credential is scoped to ops tasks: Mission Control accepts it only on the ops worker routes, and a desktop worker's
//   credential is not accepted there. It is stored encrypted with Windows DPAPI (lib/credential.mjs).
// - Every step is an operation from the closed allowlist (lib/allowlist.mjs), checked here, checked by Mission Control
//   when the task was created, and checked again by ops/run-op.mjs before it runs. Qwen is asked to run one exact command.
// - Before each step the worker asks Mission Control's start check; a cancelled, paused, revoked or expired task runs no
//   further step.
// - Each step is graded from OpenCode's tool events (lib/grading.mjs): with no matching tool event it is "unverified".
// - Free memory is checked before claiming, so Qwen never pushes the desktop into swapping.
import { randomBytes } from "node:crypto";
import { appendFileSync, mkdirSync } from "node:fs";
import { freemem } from "node:os";
import { join } from "node:path";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ROOT, loadConfig } from "./lib/config.mjs";
import { encodeParams, validateOp } from "./lib/allowlist.mjs";
import { gradeOpStep, opCommand, taskState } from "./lib/grading.mjs";
import { opPrompt, runStep as runOpenCodeStep, clip } from "./lib/opencode.mjs";
import { loadCredential, saveCredential } from "./lib/credential.mjs";

const MIN_FREE_RAM = 3 * 1024 ** 3;
const EVIDENCE_CHARS = 2000;
const newNonce = () => `n-${randomBytes(8).toString("hex")}`;

/** The evidence text sent back for a step: the operation's own result, clipped. Never Qwen's prose. */
function evidenceText(graded) {
  if (graded.evidence) {
    const e = graded.evidence;
    return clip(JSON.stringify({ ok: e.ok, result: e.result, error: e.error }), EVIDENCE_CHARS);
  }
  return graded.reason;
}

/**
 * Runs one claimed task. `api.start(step)` must resolve true to continue; `runStep(prompt, session)` runs one OpenCode step.
 * Returns the graded steps and the task's state. Exported for tests.
 */
export async function executeTask(task, { api, runStep, root = ROOT, nonce = newNonce }) {
  const steps = [];
  let session = null, stopped = null;
  for (const [i, step] of task.steps.entries()) {
    const v = validateOp(step.op, step.params);
    if (!v.ok) { steps.push({ op: String(step.op).slice(0, 60), status: "refused", evidence: `refused before running: ${v.reason}` }); continue; }
    const go = await api.start(i);
    if (go !== true) { stopped = typeof go === "string" ? go : "stopped"; break; }
    const n = nonce();
    const command = opCommand(root, v.op, encodeParams(v.params), n);
    const r = await runStep(opPrompt(command), session);
    session ??= r.session ?? null;
    const graded = gradeOpStep({ command, op: v.op, nonce: n }, r.tools);
    steps.push({ op: v.op, status: graded.status, evidence: evidenceText(graded) });
  }
  return { steps, stopped, state: stopped ? "stopped" : taskState(steps.map((s) => s.status)) };
}

function client(credential) {
  const base = credential.url.replace(/\/+$/, "") + "/api/v1/ops/worker/";
  return async function call(path, body) {
    const res = await fetch(base + path, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${credential.workerId}.${credential.secret}` },
      body: JSON.stringify(body ?? {}),
      signal: AbortSignal.timeout(30_000),
    });
    const data = await res.json().catch(() => ({}));
    return { status: res.status, data };
  };
}

const log = (msg) => {
  mkdirSync(join(ROOT, "queue"), { recursive: true });
  const line = `${new Date().toISOString()} ops-worker ${msg}`;
  console.log(line);
  appendFileSync(join(ROOT, "queue", "ops-worker.log"), line + "\n");
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function run() {
  const config = loadConfig();
  const credential = loadCredential();
  if (!credential) { log("not enrolled: run `node ops-worker.mjs enrol` first"); process.exit(2); }
  if (!config.opencodeCli) { log("opencodeCli is not set in qwen-ops.local.json"); process.exit(2); }
  const call = client(credential);
  log(`started (worker ${credential.workerId})`);
  let waitingForMemory = false;
  for (;;) {
    if (freemem() < MIN_FREE_RAM) {
      if (!waitingForMemory) log(`waiting: only ${(freemem() / 1024 ** 3).toFixed(1)} GB of RAM free (needs 3 GB)`);
      waitingForMemory = true;
      await sleep(20_000);
      continue;
    }
    waitingForMemory = false;
    let claimed;
    try { claimed = await call("claim", { ramFreeGB: +(freemem() / 1024 ** 3).toFixed(1) }); } catch (e) { log(`claim failed: ${e.name}`); await sleep(30_000); continue; }
    if (claimed.status === 401) { log("Mission Control refused the credential (revoked?); stopping"); process.exit(3); }
    const task = claimed.data?.task;
    if (!task) { await sleep(Math.min(120_000, Math.max(10_000, Number(claimed.data?.retryAfterMs) || 30_000))); continue; }
    const auth = { leaseId: task.leaseId, leaseToken: task.leaseToken };
    log(`start ${task.taskId} (${task.steps.length} steps)`);
    try {
      const result = await executeTask(task, {
        api: {
          start: async (step) => {
            const r = await call("tasks/start", { ...auth, step });
            return r.status === 200 && r.data?.ok === true ? true : String(r.data?.error ?? `status ${r.status}`);
          },
        },
        runStep: (prompt, session) => runOpenCodeStep({ cli: config.opencodeCli, root: ROOT, workspace: config.workspace }, `qwen-ops ${task.taskId}`, session, prompt),
      });
      if (result.stopped) { log(`stopped ${task.taskId}: ${result.stopped}`); continue; }
      const done = await call("tasks/complete", { ...auth, steps: result.steps });
      log(`end ${task.taskId} ${result.state} (${result.steps.filter((s) => s.status === "verified").length}/${result.steps.length} verified; report ${done.status})`);
    } catch (e) {
      log(`task ${task.taskId} failed: ${e.name}`);
      await call("tasks/fail", { ...auth, reason: "the ops worker failed while running the task" }).catch(() => undefined);
    }
  }
}

async function enrol() {
  const args = process.argv.slice(3);
  const opt = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
  const url = opt("url"), name = opt("name") ?? "qwen-ops";
  if (!url || !/^https?:\/\//.test(url)) { console.error("Give --url with Mission Control's address."); process.exit(2); }
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  const token = Buffer.concat(chunks).toString("utf8").trim();
  if (!/^[A-Za-z0-9_-]{32,128}$/.test(token)) { console.error("Pipe the one-time enrolment token in on standard input."); process.exit(2); }
  const res = await fetch(url.replace(/\/+$/, "") + "/api/v1/ops/worker/enrol", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token, name }), signal: AbortSignal.timeout(30_000) });
  const data = await res.json().catch(() => ({}));
  if (res.status !== 201 || !data.workerId) { console.error(`Enrolment refused (${res.status} ${String(data.error ?? "")}).`); process.exit(1); }
  saveCredential({ url, workerId: data.workerId, secret: data.secret });
  console.log(`Enrolled as ${data.workerId}. The credential is stored encrypted for this Windows account.`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  const cmd = process.argv[2];
  if (cmd === "run") await run();
  else if (cmd === "enrol") await enrol();
  else if (cmd === "status") {
    const c = (() => { try { return loadCredential(); } catch { return "unreadable"; } })();
    console.log(JSON.stringify({ enrolled: c !== null && c !== "unreadable", credential: c === "unreadable" ? "cannot be decrypted by this account" : c ? { url: c.url, workerId: c.workerId } : null }, null, 2));
  } else { console.error("Usage: enrol --url <url> [--name <name>] | run | status"); process.exit(2); }
}
