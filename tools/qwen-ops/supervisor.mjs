// Qwen Ops supervisor: keeps the tool-call adapter, the queue runner and (once enrolled) the Mission Control ops worker running, restarts either if it stops or the
// adapter stops answering, and makes sure only one copy of everything runs. Started hidden at Windows logon (see
// README.md), or by hand: node supervisor.mjs. Stop it with: node supervisor.mjs stop
import { execFileSync, spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { CREDENTIAL_FILE } from "./lib/credential.mjs";

const ROOT = dirname(fileURLToPath(import.meta.url));
mkdirSync(join(ROOT, "queue"), { recursive: true });
mkdirSync(join(ROOT, "reports"), { recursive: true });
const LOCK = join(ROOT, "queue", "supervisor.lock");
const LOG = join(ROOT, "queue", "supervisor.log");
const NODE = process.execPath;
const ADAPTER_URL = "http://127.0.0.1:11435/api/version";
const log = (m) => appendFileSync(LOG, `${new Date().toISOString()} ${m}\n`);
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

/** Adapter and runner processes from this folder, found by command line (Windows: a killed parent leaves its children). */
function strays() {
  try {
    const out = execFileSync("powershell", ["-NoProfile", "-NonInteractive", "-Command",
      "Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { $_.CommandLine -match '(toolcall-adapter\\.mjs|qwen-ops\\.mjs\"? serve|ops-worker\\.mjs\"? run)' } | ForEach-Object { $_.ProcessId }"],
      { encoding: "utf8", windowsHide: true, timeout: 20_000 });
    return out.split(/\s+/).filter(Boolean).map(Number).filter((n) => n !== process.pid);
  } catch { return []; }
}
const killTree = (pid) => { try { execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" }); } catch { /* already gone */ } };

if (process.argv[2] === "stop") {
  const pid = existsSync(LOCK) ? Number(readFileSync(LOCK, "utf8")) : 0;
  if (pid && alive(pid)) { killTree(pid); console.log(`stopped supervisor ${pid} and its services`); } else console.log("supervisor not running");
  for (const s of strays()) { killTree(s); console.log(`stopped stray service ${s}`); }
  try { unlinkSync(LOCK); } catch { /* gone */ }
  process.exit(0);
}

// One supervisor only. A lock left by a crashed supervisor (its process gone) is replaced.
if (existsSync(LOCK)) {
  const pid = Number(readFileSync(LOCK, "utf8"));
  if (pid && pid !== process.pid && alive(pid)) process.exit(0);
}
writeFileSync(LOCK, String(process.pid));
// Services left running by a supervisor that was killed are stopped, so this one starts the only copies.
for (const pid of strays()) { killTree(pid); log(`stopped a stray service left by an earlier run (process ${pid})`); }

const services = [
  { name: "adapter", args: [join(ROOT, "ops", "toolcall-adapter.mjs")], out: join(ROOT, "reports", "adapter.log") },
  { name: "runner", args: [join(ROOT, "qwen-ops.mjs"), "serve"], out: join(ROOT, "reports", "runner-stdout.log") },
];
// The Mission Control ops worker runs only once it has been enrolled (its encrypted credential exists).
if (existsSync(CREDENTIAL_FILE)) services.push({ name: "ops-worker", args: [join(ROOT, "ops-worker.mjs"), "run"], out: join(ROOT, "reports", "ops-worker-stdout.log") });
let stopping = false;

function start(s) {
  if (stopping) return;
  s.startedAt = Date.now();
  s.child = spawn(NODE, s.args, { cwd: ROOT, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  const write = (d) => appendFileSync(s.out, d);
  s.child.stdout.on("data", write);
  s.child.stderr.on("data", write);
  log(`${s.name} started (process ${s.child.pid})`);
  s.child.on("exit", (code, signal) => {
    s.child = null;
    if (stopping) return;
    // Back off 2 s, 4 s ... up to 2 minutes; a service that ran for 5 minutes starts again from 2 s.
    s.failures = Date.now() - s.startedAt > 5 * 60_000 ? 1 : (s.failures ?? 0) + 1;
    const wait = Math.min(120_000, 1000 * 2 ** s.failures);
    log(`${s.name} stopped (code ${code}, signal ${signal}); restarting in ${wait / 1000} s`);
    setTimeout(() => start(s), wait);
  });
}

// The adapter can be running but stuck: three failed health checks in a row restart it.
let adapterMisses = 0;
setInterval(async () => {
  const adapter = services[0];
  if (!adapter.child || Date.now() - adapter.startedAt < 10_000) return;
  try {
    const r = await fetch(ADAPTER_URL, { signal: AbortSignal.timeout(5000) });
    if (!r.ok) throw new Error(`status ${r.status}`);
    adapterMisses = 0;
  } catch (e) {
    adapterMisses++;
    log(`adapter health check failed (${adapterMisses}/3): ${e.message}`);
    if (adapterMisses >= 3) { adapterMisses = 0; adapter.child?.kill(); }
  }
}, 30_000);

function shutdown() {
  stopping = true;
  for (const s of services) s.child?.kill();
  try { if (readFileSync(LOCK, "utf8") === String(process.pid)) unlinkSync(LOCK); } catch { /* gone */ }
  log("supervisor stopped");
  setTimeout(() => process.exit(0), 500);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
log(`supervisor started (process ${process.pid})`);
for (const s of services) start(s);
