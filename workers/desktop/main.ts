import { closeSync, existsSync, mkdirSync, openSync, readFileSync, unlinkSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { createClient } from "./client.ts";
import { checkServerUrl, configSchema, defaultConfigDir, loadConfig, saveConfig, type WorkerConfig } from "./config.ts";
import { jobEnv, emptyHooksDir } from "./env.ts";
import { buildExecutors } from "./executors.ts";
import { createProbe } from "./resources.ts";
import { createWorker } from "./worker.ts";

/**
 * Mission Control desktop worker.
 *   node workers/desktop/main.ts enrol --server https://<lenovo>.<tailnet>.ts.net --name Desktop
 *   node workers/desktop/main.ts run
 *   node workers/desktop/main.ts status
 * The enrolment token is read from the console, never from the command line, so it does not end up in shell history.
 */
const usage = "usage: main.ts enrol --server <https url> [--name <name>] | run | status";

function arg(args: string[], name: string): string | null {
  const i = args.indexOf(name);
  return i >= 0 && i + 1 < args.length ? args[i + 1]! : null;
}
const say = (line: string) => console.log(`${new Date().toISOString()} ${line}`);

/** One worker per configuration folder. A stale lock (process gone) is replaced. */
function takeLock(dir: string): () => void {
  const file = join(dir, "worker.lock");
  if (existsSync(file)) {
    const pid = Number(readFileSync(file, "utf8").trim());
    let alive = false;
    if (pid > 0) { try { process.kill(pid, 0); alive = true; } catch { alive = false; } }
    if (alive) throw new Error(`another worker is already running (process ${pid})`);
    unlinkSync(file);
  }
  const fd = openSync(file, "wx");
  writeSync(fd, String(process.pid));
  closeSync(fd);
  return () => { try { unlinkSync(file); } catch { /* already gone */ } };
}

async function enrol(args: string[], dir: string) {
  const server = arg(args, "--server");
  const name = arg(args, "--name") ?? "Desktop";
  if (!server) throw new Error(usage);
  const problem = checkServerUrl(server);
  if (problem) throw new Error(problem);
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const token = (await rl.question("Enrolment token from Mission Control: ")).trim();
  rl.close();
  const { workerId, secret } = await createClient(server, null).enrol(token, name);
  const existing = existsSync(join(dir, "worker.json")) ? (() => { try { return loadConfig(dir); } catch { return null; } })() : null;
  const config: WorkerConfig = configSchema.parse({
    ...(existing ?? { mode: "Dev", dataDir: null, repos: {}, executors: {} }),
    server, name, workerId, secret,
  });
  const file = saveConfig(config, dir);
  say(`Enrolled as ${workerId}. Configuration saved to ${file} (readable by you and SYSTEM only).`);
  say("Executors are off until you enable them in that file. See docs/DESKTOP-WORKER.md.");
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  const dir = arg(args, "--config") ?? defaultConfigDir();
  if (command === "enrol") return enrol(args, dir);
  if (command !== "run" && command !== "status") throw new Error(usage);
  const config = loadConfig(dir);
  if (!config.workerId || !config.secret) throw new Error("this worker is not enrolled; run the enrol command first");
  const dataDir = config.dataDir ?? dir;
  mkdirSync(dataDir, { recursive: true });
  // Seen on 6 December 2026: with the data folder under %TEMP%, Codex's Windows sandbox account could not start in the
  // job's worktree, so its commands ran in C:\ and it reviewed without seeing the repository.
  const inTemp = relative(resolve(tmpdir()).toLowerCase(), resolve(dataDir).toLowerCase());
  if (process.platform === "win32" && !inTemp.startsWith("..") && !isAbsolute(inTemp)) {
    say("Warning: the data folder is inside the temporary folder. Codex's Windows sandbox cannot work there, so Codex would not see the repository. Set dataDir in worker.json to a folder outside %TEMP%.");
  }
  const env = jobEnv({ tempDir: dataDir, emptyHooksDir: emptyHooksDir(dataDir) });
  const probe = createProbe(() => config.mode, env, dataDir);
  const client = createClient(config.server, { workerId: config.workerId, secret: config.secret });
  const worker = createWorker({ config, dataDir, client, executors: buildExecutors(config), probe, say });
  if (command === "status") {
    await worker.refreshInfo();
    const r = await probe();
    const gb = (b: number | null) => (b === null ? "unknown" : `${(b / 1024 ** 3).toFixed(1)} GB`);
    say(`Worker ${config.workerId} (${config.name}), mode ${config.mode}, server ${config.server}`);
    say(`RAM free ${gb(r.ramFreeBytes)} of ${gb(r.ramTotalBytes)}; graphics memory free ${gb(r.vramFreeBytes)} of ${gb(r.vramTotalBytes)}; GPU ${r.gpuUtil ?? "unknown"}%`);
    const pairs = worker.admissiblePairs(r);
    say(`Could start now: ${pairs.map((p) => `${p.executor}${p.model ? `/${p.model}` : ""}`).join(", ") || "nothing"}`);
    return;
  }
  const release = takeLock(dir);
  const ac = new AbortController();
  const stop = () => { say("Stopping: running jobs are being stopped and reported"); ac.abort(); };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    say(`Worker ${config.workerId} starting (mode ${config.mode})`);
    await worker.run(ac.signal);
  } finally {
    release();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
