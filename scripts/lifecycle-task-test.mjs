#!/usr/bin/env node
/**
 * Real Windows scheduled-task test of the worker and collector process lifecycle.
 *
 *   node scripts/lifecycle-task-test.mjs [--out docs/WORKER-LIFECYCLE-TEST-RESULTS.md] [--skip-legacy] [--skip-collector]
 *
 * It registers SEPARATELY NAMED test tasks ("MC-Lifecycle-Test-*"), runs the real installers against throw-away folders, runs the
 * real worker (workers/desktop/main.ts) against the real worker routes (an in-memory test server on 127.0.0.1) with a stand-in
 * OpenCode command line, and runs the real Windows collector against a stand-in telemetry endpoint. It then stops, restarts and
 * "closes the console window" of those tasks and checks what happens to every process.
 *
 * What it never touches: the live "Mission Control Worker" and "Mission Control Collector" tasks, %LOCALAPPDATA%\MissionWorker
 * (worker.json, worker.lock, logs), %LOCALAPPDATA%\MissionControlCollector, or any credential file. It refuses to run if a task name
 * or folder would overlap those, kills only process IDs it started or found in its own tasks' process trees (checked against the
 * process creation time, so a reused ID is never touched), and never kills by image name.
 *
 * Exit code 0 = every check passed; 1 = a check failed; 2 = could not run (reason printed, nothing registered).
 */
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { cpus, homedir, release } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "../workers/desktop/client.ts";
import { configSchema, saveConfig } from "../workers/desktop/config.ts";
import { fakeJob } from "../src/lib/mission/workers/fake-queue.ts";
import { startTestServer } from "../src/lib/mission/workers/test-server.ts";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "..");
const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);

if (process.platform !== "win32") { console.error("NOT RUN: this test needs Windows Task Scheduler."); process.exit(2); }

const TASK_PREFIX = "MC-Lifecycle-Test-";
const powershellExe = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
const liveConfig = resolve(process.env.LOCALAPPDATA ?? "", "MissionWorker").toLowerCase();
const liveCollector = resolve(process.env.LOCALAPPDATA ?? "", "MissionControlCollector").toLowerCase();
const stamp = new Date().toISOString().replace(/\D/g, "").slice(0, 14);
// Not under %LOCALAPPDATA%: the Claude desktop app sees a private copy of that folder, and a scheduled task (which runs outside the app)
// cannot open files in a folder that only exists in the copy. The user profile folder is the same for both.
const base = join(homedir(), "MissionControlLifecycleTest", stamp);
for (const dir of [base]) if ([liveConfig, liveCollector].some((live) => resolve(dir).toLowerCase().startsWith(live))) { console.error("NOT RUN: the test folder overlaps a live folder."); process.exit(2); }
mkdirSync(base, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function ps(script, { env = {}, timeout = 120_000 } = {}) {
  const r = spawnSync(powershellExe, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script], { encoding: "utf8", windowsHide: true, timeout, env: { ...process.env, ...env } });
  return { status: r.status, out: (r.stdout ?? "").trim(), err: (r.stderr ?? "").trim() };
}
/** Runs scripts/lifecycle/windows.ps1 and returns the windows it found (it prints one JSON line). */
function windowsOf(pids, close = false) { return windowsRaw(["-Pids", pids.join(","), ...(close ? ["-Close"] : [])]); }
const visibleWindows = () => windowsRaw(["-AllVisible"]);
const closeWindows = (hwnds) => windowsRaw(["-CloseHwnds", hwnds.join(",")]);
function windowsRaw(extra) {
  const r = psFile(join(here, "lifecycle", "windows.ps1"), extra);
  const line = r.out.split(/\r?\n/).reverse().find((l) => l.startsWith("["));
  if (!line) throw new Error(`windows.ps1 gave no result: ${r.out.slice(0, 300)}`);
  return JSON.parse(line);
}
/** Console windows: a classic console, or a Windows Terminal window (Windows 11 hosts Task Scheduler consoles there). */
const isConsoleWindow = (w) => /^(ConsoleWindowClass|CASCADIA_HOSTING_WINDOW_CLASS)$/.test(w.class);
function psFile(file, fileArgs, { timeout = 180_000 } = {}) {
  const r = spawnSync(powershellExe, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", file, ...fileArgs], { encoding: "utf8", windowsHide: true, timeout });
  return { status: r.status, out: ((r.stdout ?? "") + (r.stderr ?? "")).trim() };
}
async function waitFor(what, check, ms = 60_000, every = 500) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out after ${Math.round(ms / 1000)} s waiting for ${what}`);
    await sleep(every);
  }
}

// ---------------------------------------------------------------- results
const results = [];
let currentSection = "";
const section = (title) => { currentSection = title; console.log(`\n== ${title}`); };
function record(criteria, title, pass, evidence) {
  results.push({ section: currentSection, criteria, title, pass, evidence });
  console.log(`${pass ? "PASS" : "FAIL"}  [${criteria.join(",") || "-"}] ${title}\n      ${evidence.replace(/\n/g, "\n      ")}`);
}
const note = (text) => console.log(`      note: ${text}`);

// ---------------------------------------------------------------- processes
/** Every process, with its creation time: a process is "the same one" only if its ID AND creation time match. */
function snapshot() {
  const r = ps('Get-CimInstance Win32_Process | ForEach-Object { [pscustomobject]@{ pid = [int]$_.ProcessId; ppid = [int]$_.ParentProcessId; name = $_.Name; cmd = $_.CommandLine; created = $_.CreationDate.ToUniversalTime().ToString("o") } } | ConvertTo-Json -Compress', { timeout: 60_000 });
  const list = JSON.parse(r.out);
  return new Map((Array.isArray(list) ? list : [list]).map((p) => [p.pid, p]));
}
/** The descendants of a process: a child counts only if it was created after its parent, so a reused parent ID matches nothing old. */
function descendants(snap, rootPid) {
  const out = [];
  const queue = [snap.get(rootPid)].filter(Boolean);
  while (queue.length) {
    const parent = queue.shift();
    for (const p of snap.values()) if (p.ppid === parent.pid && p.pid !== parent.pid && p.created >= parent.created && !out.some((o) => o.pid === p.pid)) { out.push(p); queue.push(p); }
  }
  return out;
}
const same = (snap, p) => snap.get(p.pid)?.created === p.created;
const brief = (p) => `${p.name}#${p.pid}`;
const mine = []; // every process this script knows it started, for the final clean-up (by ID and creation time)
const remember = (...ps_) => { for (const p of ps_) if (p && !mine.some((m) => m.pid === p.pid && m.created === p.created)) mine.push(p); };
function killTracked(procs) {
  const snap = snapshot();
  const live = procs.filter((p) => same(snap, p)).reverse();
  for (const p of live) spawnSync(join(process.env.SystemRoot, "System32", "taskkill.exe"), ["/PID", String(p.pid), "/F"], { stdio: "ignore", windowsHide: true });
}

// ---------------------------------------------------------------- tasks
function guard(name) { if (!name.startsWith(TASK_PREFIX) || name.length <= TASK_PREFIX.length) throw new Error(`refusing to touch task "${name}": test tasks are named ${TASK_PREFIX}*`); }
const taskState = (name) => { guard(name); return ps(`(Get-ScheduledTask -TaskName '${name}' -ErrorAction SilentlyContinue).State`).out || "Missing"; };
const startTask = (name) => { guard(name); return ps(`Start-ScheduledTask -TaskName '${name}'`); };
const stopTask = (name) => { guard(name); return ps(`Stop-ScheduledTask -TaskName '${name}'`); };
const unregisterTask = (name) => { guard(name); return ps(`Unregister-ScheduledTask -TaskName '${name}' -Confirm:$false -ErrorAction SilentlyContinue`); };
const taskAction = (name) => { guard(name); return ps(`$a=(Get-ScheduledTask -TaskName '${name}').Actions[0]; "$($a.Execute) $($a.Arguments)"`).out; };
/** The task exactly as the ORIGINAL installer registered it (cmd.exe wrapper, Interactive logon, not hidden). */
function registerLegacyTask(name, cmdArguments, workingDirectory) {
  guard(name);
  return ps(`
    $a = New-ScheduledTaskAction -Execute "$env:SystemRoot\\System32\\cmd.exe" -Argument $env:T_ARGS -WorkingDirectory $env:T_WD
    $t = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\\$env:USERNAME"
    $p = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\\$env:USERNAME" -LogonType Interactive -RunLevel Limited
    $s = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 5)
    Register-ScheduledTask -TaskName '${name}' -Action $a -Trigger $t -Principal $p -Settings $s -Force | Out-Null`, { env: { T_ARGS: cmdArguments, T_WD: workingDirectory } });
}

/** Read-only: the live tasks' state and definition, and the size and modified time of the live files (never their contents). */
function liveFingerprint() {
  const tasks = ps(`Get-ScheduledTask | Where-Object { $_.TaskName -in 'Mission Control Worker','Mission Control Collector' } | Sort-Object TaskName | ForEach-Object { "$($_.TaskName)=$($_.State) [$($_.Actions[0].Execute) $($_.Actions[0].Arguments)]" }`).out.replace(/\r?\n/g, "; ");
  const files = [join(process.env.LOCALAPPDATA ?? "", "MissionWorker", "worker.json"), join(process.env.LOCALAPPDATA ?? "", "MissionWorker", "worker.lock"), join(process.env.LOCALAPPDATA ?? "", "MissionControlCollector", "collector.json")]
    .map((f) => { try { const st = statSync(f); return `${f.split("\\").slice(-2).join("/")}:${st.size}:${st.mtimeMs}`; } catch { return `${f.split("\\").slice(-2).join("/")}:absent`; } });
  return `${tasks} | ${files.join(" ")}`;
}

// ---------------------------------------------------------------- worker fixtures
const node = process.execPath;
const stubScript = join(here, "lifecycle", "fake-opencode.mjs");
const decoyScript = join(here, "lifecycle", "decoy.mjs");
const model = "stub:7b"; // a footprint the admission rules know (about 6 GB of graphics memory)
const job = (taskId) => fakeJob({ taskId, executor: "opencode", model, title: "Lifecycle test", prompt: "stand-in job", messages: [{ role: "user", content: "stand-in job" }], limits: { timeoutMs: 600_000, maxOutputChars: 10_000, maxLogBytes: 4096 } });
const skew = { ms: 0 };
const server = await startTestServer([], { clock: () => Date.now() + skew.ms });
const enrol = async (cfgDir, name) => {
  mkdirSync(join(cfgDir, "ctl"), { recursive: true });
  const { token } = server.store.createEnrolment("owner@example.test");
  const enrolled = await createClient(server.url, null).enrol(token, name);
  const config = configSchema.parse({
    server: server.url, ...enrolled, name, mode: "Dev", dataDir: cfgDir, repos: {},
    executors: { opencode: { enabled: true, command: node, prefixArgs: [stubScript, "--control", join(cfgDir, "ctl")], models: [model], allowEdits: false } },
  });
  saveConfig(config, cfgDir);
  return enrolled.workerId;
};
const queue = (taskId) => server.fq.tasks.push({ ...job(taskId), state: "queued", failures: [] });
const taskOf = (taskId) => server.fq.task(taskId);
const pidFiles = (cfgDir) => readdirSync(join(cfgDir, "ctl")).filter((f) => /^pids-\d+\.json$/.test(f)).sort();
const readPids = (cfgDir, file) => JSON.parse(readFileSync(join(cfgDir, "ctl", file), "utf8"));
const workerProcs = (snap, cfgDir) => [...snap.values()].filter((p) => p.name === "node.exe" && /main\.ts/i.test(p.cmd ?? "") && (p.cmd ?? "").toLowerCase().includes(cfgDir.toLowerCase()) && /\srun(\s|$)/.test(p.cmd ?? ""));

async function main() {
  const commit = spawnSync("git", ["rev-parse", "--short=12", "HEAD"], { cwd: repo, encoding: "utf8" }).stdout.trim();
  console.log(`Lifecycle task test at ${commit}, ${new Date().toISOString()}, Windows ${release()}, node ${process.version}`);
  note(`test folder ${base}`);

  // Preconditions: nothing registered yet; the live tasks exist and are only READ (their state is reported at the end).
  const liveBefore = liveFingerprint();
  note(`live tasks before (read only): ${liveBefore || "none"}`);
  const liveProcsBefore = (() => { const s = snapshot(); return [...s.values()].filter((p) => /MissionWorker|MissionControlCollector|mc-worker/i.test(p.cmd ?? "") && /node|python/i.test(p.name)).map((p) => ({ pid: p.pid, created: p.created })); })();
  note(`live worker/collector processes seen before: ${liveProcsBefore.map((p) => p.pid).join(", ") || "none"} (they are never touched; the test checks them again at the end)`);

  const workerTask = `${TASK_PREFIX}Worker`;
  const cfg = join(base, "worker");
  const decoys = [];
  const startDecoy = (label, extraArgs) => {
    const child = spawn(node, [decoyScript, ...extraArgs], { stdio: "ignore", detached: true, windowsHide: true });
    child.unref();
    decoys.push({ label, pid: child.pid });
  };
  startDecoy("plain node", []);
  startDecoy("node that looks like a worker (main.ts run, other folder)", ["C:\\elsewhere\\workers\\desktop\\main.ts", "run"]);
  startDecoy("node that looks like Claude", ["claude", "--print", "claude.exe"]);
  await sleep(1500);
  const snap0 = snapshot();
  const decoyProcs = decoys.map((d) => snap0.get(d.pid)).filter(Boolean);
  remember(...decoyProcs);
  const decoysAlive = () => { const s = snapshot(); return decoyProcs.filter((p) => same(s, p)).length; };
  note(`decoys started: ${decoys.map((d) => `${d.label} (#${d.pid})`).join("; ")}`);

  // Is the machine able to admit the stand-in job right now? (Real memory and GPU readings decide.)
  const workerId = await enrol(cfg, "LifecycleTest");
  // The worker's own admission rules read real free memory and GPU use, so a busy computer can refuse the stand-in job (it needs
  // about 7 GB of free RAM and 6 GB of graphics memory). Wait for room, up to ten minutes, rather than fail for that reason.
  let status = null;
  for (let attempt = 0; attempt < 40; attempt++) {
    status = spawnSync(node, [join(repo, "workers", "desktop", "main.ts"), "status", "--config", cfg], { encoding: "utf8", windowsHide: true, timeout: 60_000 });
    if (status.stdout.includes(`opencode/${model}`)) break;
    if (attempt === 0) note("waiting for enough free memory for the stand-in job (the worker's admission rules decide)");
    await sleep(15_000);
  }
  if (!status.stdout.includes(`opencode/${model}`)) {
    console.error(`NOT RUN: this computer could not admit the stand-in job within ten minutes (${status.stdout.split(/\r?\n/).filter((l) => /RAM|Could start/.test(l)).join(" | ")}). Close some programs, then run again.`);
    killTracked(mine);
    await server.close();
    rmSync(base, { recursive: true, force: true });
    process.exit(2);
  }
  note(`worker ${workerId} enrolled in a throw-away folder; status says it could start opencode/${model}`);
  const mainTs = join(repo, "workers", "desktop", "main.ts");
  const logFile = join(cfg, "logs", "worker.log");

  // ============================================================ A. The old task: reproduce the problems
  if (!flag("--skip-legacy")) {
    section("A. The old task shape (cmd.exe wrapper, visible console): reproduce the faults on this computer");
    mkdirSync(join(cfg, "logs"), { recursive: true });
    const legacyArgs = `/d /c ""${node}" --use-system-ca "${mainTs}" run --config "${cfg}" >> "${logFile}" 2>&1"`;
    registerLegacyTask(workerTask, legacyArgs, dirname(mainTs));
    note(`registered ${workerTask}: ${taskAction(workerTask).slice(0, 160)}...`);
    queue("t-legacy-1");
    const windowsBeforeLegacy = new Set(visibleWindows().map((w) => w.hwnd));
    // Task Scheduler sometimes reports result 1 for a console task that never launched (seen on this computer, no log written).
    // The start is retried and each retry is recorded, so a launcher fault is not mistaken for a fault in the code under test.
    for (let attempt = 1; attempt <= 3; attempt++) {
      startTask(workerTask);
      await sleep(3000);
      await waitFor("the stand-in tool to start", () => pidFiles(cfg).length >= 1 || taskState(workerTask) !== "Running", 25_000).catch(() => null);
      if (pidFiles(cfg).length >= 1 || attempt === 3) break;
      note(`start attempt ${attempt}: the task ended with result ${ps(`(Get-ScheduledTaskInfo -TaskName '${workerTask}').LastTaskResult`).out} before the worker started; starting it again`);
    }
    await waitFor("the stand-in tool to start", () => pidFiles(cfg).length >= 1, 120_000).catch((e) => {
      const direct = spawnSync(node, ["--use-system-ca", mainTs, "run", "--config", cfg], { encoding: "utf8", windowsHide: true, timeout: 15_000, killSignal: "SIGKILL", cwd: dirname(mainTs) });
      note(`DIAGNOSTIC the same command run directly for 15 s: status ${direct.status} signal ${direct.signal}; output: ${((direct.stdout ?? "") + (direct.stderr ?? "")).slice(-1200)}`);
      note(`DIAGNOSTIC task result ${ps(`(Get-ScheduledTaskInfo -TaskName '${workerTask}').LastTaskResult`).out}; log: ${existsSync(logFile) ? readFileSync(logFile, "utf8").slice(-1500) : "(none)"}`); throw e; });
    let snap = snapshot();
    const legacyRoot = [...snap.values()].find((p) => p.name === "cmd.exe" && (p.cmd ?? "").includes(cfg));
    if (!legacyRoot) note(`DIAGNOSTIC no cmd.exe for the task; task state ${taskState(workerTask)}, result ${ps(`(Get-ScheduledTaskInfo -TaskName '${workerTask}').LastTaskResult`).out}; processes for this folder: ${[...snap.values()].filter((p) => (p.cmd ?? "").includes(cfg)).map((p) => `${brief(p)}<-${p.ppid}`).join(", ")}; log: ${existsSync(logFile) ? readFileSync(logFile, "utf8").slice(-1200) : "(none)"}`);
    const legacyTree = [legacyRoot, ...descendants(snap, legacyRoot.pid)];
    remember(...legacyTree);
    note(`process tree: ${legacyTree.map(brief).join(" > ")}`);
    await sleep(2500);
    // Windows 11 hosts a Task Scheduler console in Windows Terminal. Only the NEW console window that appeared since just before the
    // start is considered, and only that exact window is closed (never one of the user's own).
    const newConsole = visibleWindows().filter((w) => !windowsBeforeLegacy.has(w.hwnd) && isConsoleWindow(w));
    record([2], "old task: a visible console window exists for the worker", newConsole.length === 1, `new visible console windows since the start: ${JSON.stringify(newConsole)}`);
    if (newConsole.length === 1) closeWindows([newConsole[0].hwnd]); // what the X button does: WM_CLOSE
    await sleep(6000);
    snap = snapshot();
    const workerNode = legacyTree.find((p) => p.name === "node.exe" && /main\.ts/.test(p.cmd ?? ""));
    const diedOnClose = !same(snap, workerNode);
    record([2], "old task: closing the console window ends the worker (the fault)", diedOnClose && newConsole.length === 1, diedOnClose ? `worker ${brief(workerNode)} ended when the window was closed` : `worker survived the window being closed`);
    await sleep(3000);
    stopTask(workerTask);
    await sleep(2000);
    killTracked(legacyTree);

    // Second run of the old task: Stop leaves the worker behind.
    skew.ms += 120_000; // Mission Control's clock passes the 90 s lease, so the interrupted job goes back to the queue
    startTask(workerTask);
    await waitFor("the second stand-in tool", () => pidFiles(cfg).length >= 2, 120_000);
    snap = snapshot();
    const root2 = [...snap.values()].find((p) => p.name === "cmd.exe" && (p.cmd ?? "").includes(cfg) && !legacyTree.some((l) => l.pid === p.pid && l.created === p.created));
    const tree2 = [root2, ...descendants(snap, root2.pid)];
    remember(...tree2);
    const pids2 = readPids(cfg, pidFiles(cfg)[1]);
    stopTask(workerTask);
    await sleep(4000);
    snap = snapshot();
    const survivors = tree2.filter((p) => p.pid !== root2.pid && same(snap, p) && /node/.test(p.name));
    record([1], "old task: Stop-ScheduledTask ends only cmd.exe; the worker and its tool are left running (the fault)", !same(snap, root2) && survivors.length >= 3,
      `cmd.exe#${root2.pid} ended; still running: ${survivors.map(brief).join(", ")} (stand-in tool #${pids2.stub}, its helper #${pids2.grandchild})`);
    // Upgrade path: the installer refuses to replace the task while that orphan lives, unless asked.
    server.fq.cancel("t-legacy-1");
    const refuse = psFile(join(repo, "workers", "desktop", "install-worker.ps1"), ["-TaskName", workerTask, "-ConfigDirectory", cfg]);
    record([3], "installer refuses to replace the old task while its orphaned worker still runs, and says how to proceed", refuse.status !== 0 && /StopRunningWorker/.test(refuse.out) && survivors.every((p) => same(snapshot(), p)), `installer exit ${refuse.status}: ${refuse.out.split(/\r?\n/).filter(Boolean).slice(-2).join(" ")}`);
    snap = snapshot();
    record([3], "the orphaned worker also refuses to be joined by a new one (single instance), exit code 3", (() => {
      const second = spawnSync(node, [mainTs, "run", "--config", cfg, "--lock-wait", "2"], { encoding: "utf8", windowsHide: true, timeout: 60_000 });
      note(`second worker: exit ${second.status}, ${second.stderr.trim() || second.stdout.trim()}`);
      return second.status === 3 && /already running/.test(second.stderr);
    })(), "a second `main.ts run` for the same folder, while the orphan lives, exited 3 with \"another worker is already running\"");
    summariseDecoys("A (before upgrade)", decoysAlive, decoyProcs.length);
  }

  // ============================================================ B. Upgrade with the real installer, then the fixed task
  section("B. The fixed task (installed by the real installer): stop, restart, duplicates, closing windows, lease recovery");
  if (flag("--skip-legacy")) { mkdirSync(join(cfg, "logs"), { recursive: true }); }
  const install = psFile(join(repo, "workers", "desktop", "install-worker.ps1"), ["-TaskName", workerTask, "-ConfigDirectory", cfg, "-StopRunningWorker"]);
  await sleep(2000);
  record([1, 3], "installer replaces the old task, ending the orphaned worker and the tool it started (and nothing else)", install.status === 0 && snapshotGone(), `installer exit ${install.status}: ${install.out.split(/\r?\n/).filter(Boolean).slice(-3).join(" | ")}`);
  function snapshotGone() { const s = snapshot(); return mine.filter((p) => !decoyProcs.some((d) => d.pid === p.pid)).every((p) => !same(s, p)) && decoysAlive() === decoyProcs.length; }
  const action = taskAction(workerTask);
  record([2], "new task action runs the supervisor, hidden, not cmd.exe or node directly", /powershell\.exe/i.test(action) && /mc-supervisor\.ps1/.test(action) && /-WindowStyle Hidden/.test(action), action.slice(0, 220));

  const pidFilesBefore = pidFiles(cfg).length;
  queue("t-fixed-1");
  const windowsBeforeFixed = new Set(visibleWindows().map((w) => w.hwnd));
  const autoStarted = taskState(workerTask);
  note(`task state after installer: ${autoStarted}`);
  if (autoStarted !== "Running") startTask(workerTask);
  await waitFor("the stand-in tool under the supervisor", () => pidFiles(cfg).length > pidFilesBefore, 150_000);
  let snap = snapshot();
  const sup = [...snap.values()].find((p) => p.name === "powershell.exe" && (p.cmd ?? "").includes("supervisor-worker.json") && (p.cmd ?? "").includes(cfg));
  if (!sup) throw new Error("the supervisor process was not found");
  const fixedTree = [sup, ...descendants(snap, sup.pid)];
  remember(...fixedTree);
  const pids3 = readPids(cfg, pidFiles(cfg).at(-1));
  note(`process tree: ${fixedTree.map(brief).join(" > ")}`);
  record([1], "the supervised worker runs and has started its tool", fixedTree.some((p) => p.pid === pids3.stub) && fixedTree.some((p) => p.pid === pids3.grandchild), `stand-in tool #${pids3.stub} and its helper #${pids3.grandchild} are both inside the supervisor's tree`);
  // Window checks (criterion 2) on the fixed task.
  await sleep(2500);
  const newVisible = visibleWindows().filter((w) => !windowsBeforeFixed.has(w.hwnd));
  const newConsoleFixed = newVisible.filter(isConsoleWindow);
  const conhosts = fixedTree.filter((p) => p.name === "conhost.exe" || /Terminal|OpenConsole/i.test(p.name)).map((p) => p.pid);
  const windowPids = [...fixedTree.map((p) => p.pid), ...conhosts];
  const wins = windowsOf(windowPids);
  record([2], "no console window appears for the supervised worker (none new and visible since the start; none visible among the windows its tree owns)", newConsoleFixed.length === 0 && wins.filter((w) => w.visible).length === 0,
    `new visible console windows since the start: ${JSON.stringify(newConsoleFixed)}; other new visible windows (not from this test): ${newVisible.length - newConsoleFixed.length}; windows owned by the tree, visible or hidden: ${JSON.stringify(wins)}`);
  windowsOf(windowPids, true); // close everything the tree owns that can be closed, hidden ones included
  await sleep(5000);
  snap = snapshot();
  record([2], "closing every window the tree owns (WM_CLOSE, as the X button sends) leaves the worker, its tool and the supervisor running", fixedTree.every((p) => same(snap, p)), `after WM_CLOSE to ${wins.length} window(s): ${fixedTree.filter((p) => same(snap, p)).length}/${fixedTree.length} processes still running`);

  // Criterion 3: duplicates.
  startTask(workerTask); // Task Scheduler is told to start a task that is already running
  const extraSup = spawnSync(powershellExe, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", join(repo, "deploy", "windows", "mc-supervisor.ps1"), "-ConfigFile", join(cfg, "logs", "supervisor-worker.json")], { encoding: "utf8", windowsHide: true, timeout: 90_000 });
  // The config says wait 30 s for the lock; the second supervisor must give up with 3 and start nothing.
  const manual = spawnSync(node, [mainTs, "run", "--config", cfg, "--lock-wait", "2"], { encoding: "utf8", windowsHide: true, timeout: 60_000 });
  await sleep(3000);
  snap = snapshot();
  const workersNow = workerProcs(snap, cfg);
  record([3], "a second start (Task Scheduler start while running, a second supervisor, a hand-started worker) never creates a second worker", workersNow.length === 1 && extraSup.status === 3 && manual.status === 3,
    `worker processes for this folder: ${workersNow.length} (${workersNow.map(brief).join(", ")}); second supervisor exit ${extraSup.status}; hand-started worker exit ${manual.status}: ${manual.stderr.trim()}`);

  // Criterion 1 and 4: stop the task.
  const decoysBefore = decoysAlive();
  const taskPidsBefore = fixedTree.map(brief);
  stopTask(workerTask);
  const gone = await waitFor("the whole tree to end", () => { const s = snapshot(); return fixedTree.every((p) => !same(s, p)); }, 30_000, 500).then(() => true, () => false);
  snap = snapshot();
  record([1], "Stop-ScheduledTask ends the worker AND the tool it manages AND that tool's helper", gone, `${taskPidsBefore.join(", ")} -> still running: ${fixedTree.filter((p) => same(snap, p)).map(brief).join(", ") || "none"}; task state ${taskState(workerTask)}`);
  record([4], "unrelated node and Claude-looking processes are left alone", decoysAlive() === decoysBefore && decoysBefore === decoyProcs.length, `decoys alive after the stop: ${decoysAlive()}/${decoyProcs.length} (${decoys.map((d) => d.label).join("; ")})`);

  // Criterion 5: lease recovery after the unexpected death.
  const t1 = taskOf("t-fixed-1");
  const stillRunning = t1.state === "running" && t1.attempt === 1;
  skew.ms += 120_000; // Mission Control's clock passes the lease the dead worker can no longer renew
  writeFileSync(join(cfg, "ctl", "mode"), "finish");
  startTask(workerTask); // restart
  const recovered = await waitFor("the job to be re-leased and finished by the restarted worker", () => taskOf("t-fixed-1").state === "done", 150_000, 1000).then(() => true, () => false);
  const t1b = taskOf("t-fixed-1");
  record([5], "after the worker is killed mid-job, the lease expires, the job goes back to the queue and the restarted worker finishes it as attempt 2",
    stillRunning && recovered && t1b.attempt === 2 && /Finished by the second worker/.test(t1b.result?.output ?? ""),
    `before: ${t1.state} attempt ${t1.attempt}; failures recorded by Mission Control: ${JSON.stringify(t1b.failures)}; after: ${t1b.state} attempt ${t1b.attempt}, output "${t1b.result?.output ?? ""}", worker ${t1b.result?.workerId === workerId ? "is the enrolled test worker" : "UNEXPECTED"}`);
  record([5], "the killed attempt published nothing after it died (no completion for attempt 1)", !server.fq.calls.some((c) => /^complete t-fixed-1#1/.test(c)), `queue calls: ${server.fq.calls.filter((c) => /t-fixed-1/.test(c)).join(" | ")}`);
  note(`worker log tail: ${existsSync(logFile) ? readFileSync(logFile, "utf8").trim().split(/\r?\n/).slice(-3).join(" || ") : "(no log)"}`);

  // Criterion 3 again: stop and restart straight away, repeatedly, while the previous tree may still be dying.
  let maxWorkers = 0;
  let maxSupervisors = 0;
  for (let i = 0; i < 3; i++) {
    stopTask(workerTask);
    startTask(workerTask);
    await sleep(i === 0 ? 12_000 : 6_000);
    const s = snapshot();
    maxWorkers = Math.max(maxWorkers, workerProcs(s, cfg).length);
    maxSupervisors = Math.max(maxSupervisors, [...s.values()].filter((p) => p.name === "powershell.exe" && (p.cmd ?? "").includes("supervisor-worker.json") && (p.cmd ?? "").includes(cfg)).length);
  }
  await sleep(4000);
  const finalSnap = snapshot();
  const finalWorkers = workerProcs(finalSnap, cfg);
  record([3], "three immediate stop-then-start restarts: never more than one worker or supervisor, and one worker running at the end", maxWorkers <= 1 && maxSupervisors <= 1 && finalWorkers.length === 1, `most workers seen at once: ${maxWorkers}; most supervisors: ${maxSupervisors}; running at the end: ${finalWorkers.length} (${finalWorkers.map(brief).join(", ")})`);
  const supLog = existsSync(join(cfg, "logs", "supervisor-worker.log")) ? readFileSync(join(cfg, "logs", "supervisor-worker.log"), "utf8").trim().split(/\r?\n/) : [];
  note(`supervisor log: ${supLog.length} lines; last: ${supLog.at(-1) ?? ""}`);
  const finalTree = (() => { const s = snapshot(); const r = [...s.values()].find((p) => p.name === "powershell.exe" && (p.cmd ?? "").includes("supervisor-worker.json") && (p.cmd ?? "").includes(cfg)); return r ? [r, ...descendants(s, r.pid)] : []; })();
  remember(...finalTree);
  stopTask(workerTask);
  await sleep(3000);
  unregisterTask(workerTask);
  record([4], "decoys still alive at the end of the worker scenarios", decoysAlive() === decoyProcs.length, `${decoysAlive()}/${decoyProcs.length}`);

  // ============================================================ C. The collector
  if (!flag("--skip-collector")) {
    section("C. The Windows collector under the same supervisor (real installer, real collector, stand-in telemetry endpoint)");
    const posts = [];
    const telemetry = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => { body += c; });
      req.on("end", () => { if (req.method === "POST" && req.url === "/api/v1/telemetry") posts.push(Date.now()); res.writeHead(200, { "content-type": "application/json" }); res.end('{"ok":true}'); });
    });
    await new Promise((r) => telemetry.listen(0, "127.0.0.1", r));
    const collectorTask = `${TASK_PREFIX}Collector`;
    const install2 = join(base, "collector");
    mkdirSync(install2, { recursive: true });
    const configPath = join(base, "collector-source.json");
    writeFileSync(configPath, JSON.stringify({ baseUrl: `http://127.0.0.1:${telemetry.address().port}`, token: "lifecycle-test-token-not-a-real-credential", intervalSec: 5 }));
    startDecoy("plain node (collector scenario)", []);
    const decoyC = snapshot().get(decoys.at(-1).pid);
    remember(decoyC);
    const ci = psFile(join(repo, "deploy", "install-windows-collector.ps1"), ["-ConfigPath", configPath, "-TaskName", collectorTask, "-InstallDirectory", install2], { timeout: 300_000 });
    record([7], "the real collector installer registers the test collector under the supervisor", ci.status === 0 && /mc-supervisor\.ps1/.test(taskAction(collectorTask)), `installer exit ${ci.status}; action: ${taskAction(collectorTask).slice(0, 200)}${ci.status === 0 ? "" : `\n${ci.out.slice(-600)}`}`);
    await waitFor("the collector to post twice", () => posts.length >= 3, 120_000);
    let s = snapshot();
    const csup = [...s.values()].find((p) => p.name === "powershell.exe" && (p.cmd ?? "").includes("supervisor-collector.json") && (p.cmd ?? "").includes(install2));
    const ctree = [csup, ...descendants(s, csup.pid)];
    remember(...ctree);
    note(`collector tree: ${ctree.map(brief).join(" > ")}`);
    const cw = windowsOf(ctree.map((p) => p.pid));
    record([7, 2], "no visible window for the collector; closing every window it owns does not stop it", cw.filter((w) => w.visible).length === 0 && await (async () => {
      const n = posts.length;
      windowsOf(ctree.map((p) => p.pid), true);
      await sleep(12_000);
      return posts.length > n && ctree.every((p) => same(snapshot(), p));
    })(), `windows owned by the tree: ${JSON.stringify(cw)}; posts kept arriving`);
    const env = { ...process.env, MC_COLLECTOR_CONFIG: join(install2, "collector.json") };
    const second = spawnSync("python.exe", ["windows_collector.py"], { cwd: install2, env, encoding: "utf8", windowsHide: true, timeout: 60_000 });
    startTask(collectorTask);
    await sleep(3000);
    s = snapshot();
    const pythons = [...s.values()].filter((p) => p.name === "python.exe" && (p.cmd ?? "").includes("windows_collector.py") && ctree.some((c) => c.pid === p.ppid));
    record([7, 3], "a second collector (hand-started, or the task started again) does not run beside the first", second.status === 3 && pythons.length === 1, `hand-started second collector exit ${second.status}: ${second.stderr.trim().split(/\r?\n/).pop()}; collector processes under the supervisor: ${pythons.length}`);
    const decoysC = decoysAlive();
    stopTask(collectorTask);
    const cgone = await waitFor("the collector tree to end", () => { const x = snapshot(); return ctree.every((p) => !same(x, p)); }, 30_000).then(() => true, () => false);
    const n0 = posts.length;
    await sleep(12_000);
    record([7, 1], "Stop-ScheduledTask ends the collector and everything it started; no more reports arrive", cgone && posts.length === n0, `tree ${ctree.map(brief).join(", ")} gone: ${cgone}; reports after the stop: ${posts.length - n0}`);
    startTask(collectorTask);
    const resumed = await waitFor("reports to resume", () => posts.length > n0, 90_000).then(() => true, () => false);
    s = snapshot();
    record([7, 3], "restart brings back exactly one collector", resumed && [...s.values()].filter((p) => p.name === "powershell.exe" && (p.cmd ?? "").includes("supervisor-collector.json") && (p.cmd ?? "").includes(install2)).length === 1, `reports resumed: ${resumed}`);
    const ctree2 = (() => { const x = snapshot(); const r = [...x.values()].find((p) => p.name === "powershell.exe" && (p.cmd ?? "").includes("supervisor-collector.json") && (p.cmd ?? "").includes(install2)); return r ? [r, ...descendants(x, r.pid)] : []; })();
    remember(...ctree2);
    stopTask(collectorTask);
    await sleep(3000);
    unregisterTask(collectorTask);
    record([4, 7], "decoys still alive after the collector scenarios", decoysAlive() === decoysC && decoysAlive() >= decoyProcs.length, `${decoysAlive()} alive`);
    await new Promise((r) => telemetry.close(() => r()));
  }

  // ============================================================ D. The live tasks were not touched
  section("D. The live tasks and files were not touched");
  const liveAfter = liveFingerprint();
  const s = snapshot();
  const liveStill = liveProcsBefore.filter((p) => s.get(p.pid)?.created === p.created).length;
  record([6, 8], "the live tasks (state and definition), the live config and lock files (size and time, never their contents) and the live worker and collector processes are unchanged", liveAfter === liveBefore && liveStill === liveProcsBefore.length, `before: ${liveBefore}; after: ${liveAfter}; live processes still running: ${liveStill}/${liveProcsBefore.length}`);

  return { commit };
}

function summariseDecoys(label, decoysAlive, total) { record([4], `decoys alive after ${label}`, decoysAlive() === total, `${decoysAlive()}/${total}`); }

let outcome = null;
let crashed = null;
try { outcome = await main(); } catch (error) { crashed = error; console.error(`\nERROR: ${error instanceof Error ? error.stack : error}`); }
finally {
  // Clean-up: only things this script registered, and only processes it recorded (by ID and creation time).
  for (const name of [`${TASK_PREFIX}Worker`, `${TASK_PREFIX}Collector`]) { try { stopTask(name); unregisterTask(name); } catch { /* not registered */ } }
  await sleep(1500);
  // Anything still running from this run's own folder (the folder name is unique to this run) is also ended, by ID and creation time.
  try { remember(...[...snapshot().values()].filter((p) => p.pid !== process.pid && (p.cmd ?? "").toLowerCase().includes(base.toLowerCase()))); } catch { /* best effort */ }
  killTracked(mine);
  await server.close().catch(() => undefined);
  await sleep(1000);
  if (!flag("--keep")) { try { rmSync(base, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch (e) { console.log(`Clean-up: could not remove ${base} (${e.code}); remove it by hand`); } }
  const left = ps(`Get-ScheduledTask | Where-Object { $_.TaskName -like '${TASK_PREFIX}*' } | ForEach-Object { $_.TaskName }`).out;
  console.log(`\nClean-up: test tasks left registered: ${left || "none"}`);
}

const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} checks passed${crashed ? " (the run stopped early with an error)" : ""}`);
const out = option("--out");
if (out) {
  const lines = [
    "# Worker and collector lifecycle: real scheduled-task test results", "",
    `Generated by \`node scripts/lifecycle-task-test.mjs\` on ${new Date().toISOString()}.`,
    `Commit: \`${outcome?.commit ?? "unknown"}\` (working tree at the time of the run). Windows ${release()}, ${cpus().length} logical CPUs, node ${process.version}.`,
    "Test tasks were named `MC-Lifecycle-Test-*`, ran against throw-away folders and an in-memory Mission Control (the real worker routes), and were removed afterwards.", "",
    `**Result: ${results.length - failed.length} of ${results.length} checks passed${failed.length ? `, ${failed.length} FAILED` : ""}${crashed ? "; the run stopped early with an error" : ""}.**`, "",
    "| # | Criteria | Check | Result |", "| - | - | - | - |",
    ...results.map((r, i) => `| ${i + 1} | ${r.criteria.join(", ")} | ${r.title.replace(/\|/g, "/")} | ${r.pass ? "PASS" : "**FAIL**"} |`), "",
    "## Evidence", "",
    ...results.flatMap((r, i) => [`${i + 1}. **${r.pass ? "PASS" : "FAIL"}** [${r.criteria.join(", ")}] ${r.title}`, "   ```", ...r.evidence.split(/\r?\n/).map((l) => `   ${l}`), "   ```"]),
    ...(crashed ? ["", "## Error", "", "```", String(crashed instanceof Error ? crashed.stack : crashed), "```"] : []),
  ];
  writeFileSync(resolve(repo, out), `${lines.join("\n")}\n`);
  console.log(`Results written to ${out}`);
}
process.exit(crashed ? 1 : failed.length ? 1 : 0);
