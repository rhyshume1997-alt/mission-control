#!/usr/bin/env node
/**
 * Real Windows scheduled-task test of the worker and collector process lifecycle.
 *
 *   node scripts/lifecycle-task-test.mjs [--out docs/WORKER-LIFECYCLE-TEST-RESULTS.md] [--skip-legacy] [--skip-collector] [--collector-only]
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
import { randomUUID } from "node:crypto";
import { execFile, spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { cpus, release } from "node:os";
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
const runId = randomUUID();
const workerTask = `${TASK_PREFIX}${runId}-Worker`;
const collectorTask = `${TASK_PREFIX}${runId}-Collector`;
const base = join(repo, ".codex-test-tmp", "lifecycle", runId);
const localAppData = process.env.LOCALAPPDATA?.toLowerCase();
if (localAppData && base.toLowerCase().startsWith(localAppData + "\\")) {
  throw new Error("The test folder must be outside LOCALAPPDATA.");
}
mkdirSync(base, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function ps(script, { env = {}, timeout = 120_000 } = {}) {
  const r = spawnSync(powershellExe, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script], { encoding: "utf8", windowsHide: true, timeout, env: { ...process.env, ...env } });
  return { status: r.status, out: (r.stdout ?? "").trim(), err: (r.stderr ?? "").trim() };
}
/** Runs scripts/lifecycle/windows.ps1 and returns the windows it found (it prints one JSON line). */
function windowsOf(pids, close = false) { return windowsRaw(["-Pids", pids.join(","), ...(close ? ["-Close"] : [])]); }
function windowsRaw(extra) {
  const r = psFile(join(here, "lifecycle", "windows.ps1"), extra);
  const line = r.out.split(/\r?\n/).reverse().find((l) => l.startsWith("["));
  if (!line) throw new Error(`windows.ps1 gave no result: ${r.out.slice(0, 300)}`);
  return JSON.parse(line);
}
/** Console windows: a classic console, or a Windows Terminal window (Windows 11 hosts Task Scheduler consoles there). */
// Windows' pseudoconsole HWND is a message target, not a window displayed on the desktop.
const hasVisibleWindow = (window) => window.visible && window.class !== "PseudoConsoleWindow";
function consoleAttachment(process) {
  const reply = psFile(join(here, "lifecycle", "windows.ps1"), ["-ConsolePid", String(process.pid)]);
  return { pid: process.pid, result: Number(reply.out), status: reply.status };
}
const detached = ({ result, status }) => result === 6 && status === 0;
function psFile(file, fileArgs, { timeout = 180_000 } = {}) {
  const r = spawnSync(powershellExe, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", file, ...fileArgs], { encoding: "utf8", windowsHide: true, timeout });
  return { status: r.status, out: ((r.stdout ?? "") + (r.stderr ?? "")).trim() };
}
function installCollector(file, args) {
  return new Promise((resolveResult) => {
    execFile(powershellExe, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", file, ...args],
      { encoding: "utf8", windowsHide: true, timeout: 120_000,
        env: { ...process.env, PSModulePath: join(dirname(powershellExe), "Modules") } }, (error, stdout, stderr) => {
        resolveResult({ status: error ? error.code ?? 1 : 0, out: (stdout + stderr).trim() });
      });
  });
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
function guard(name) { if (name !== workerTask && name !== collectorTask) throw new Error(`refusing to touch task "${name}": test tasks are named ${TASK_PREFIX}*`); }
const taskState = (name) => {
  guard(name);
  const reply = ps(`(Get-ScheduledTask -TaskName '${name}' -ErrorAction SilentlyContinue).State`);
  return reply.out || (reply.status === 0 ? "Missing" : "Unknown");
};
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

async function runWorkerScenarios(cfg, decoys, decoyProcs, decoysAlive) {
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
    // Task Scheduler sometimes reports result 1 for a console task that never launched (seen on this computer, no log written).
    // The start is retried and each retry is recorded, so a launcher fault is not mistaken for a fault in the code under test.
    for (let attempt = 1; attempt <= 3; attempt++) {
      startTask(workerTask);
      await sleep(3000);
      await waitFor("the stand-in tool to start", () => pidFiles(cfg).length >= 1 || taskState(workerTask) !== "Running", 25_000).catch(() => null);
      if (pidFiles(cfg).length >= 1 || taskState(workerTask) === "Running" || attempt === 3) break;
      note(`start attempt ${attempt}: the task ended with result ${ps(`(Get-ScheduledTaskInfo -TaskName '${workerTask}').LastTaskResult`).out} before the worker started; starting it again`);
    }
    await waitFor("the stand-in tool to start", () => pidFiles(cfg).length >= 1, 120_000).catch((e) => {
      note(`DIAGNOSTIC task result ${ps(`(Get-ScheduledTaskInfo -TaskName '${workerTask}').LastTaskResult`).out}; log: ${existsSync(logFile) ? readFileSync(logFile, "utf8").slice(-1500) : "(none)"}`); throw e; });
    let snap = snapshot();
    const legacyRoot = [...snap.values()].find((p) => p.name === "cmd.exe" && (p.cmd ?? "").includes(cfg));
    if (!legacyRoot) note(`DIAGNOSTIC no cmd.exe for the task; task state ${taskState(workerTask)}, result ${ps(`(Get-ScheduledTaskInfo -TaskName '${workerTask}').LastTaskResult`).out}; processes for this folder: ${[...snap.values()].filter((p) => (p.cmd ?? "").includes(cfg)).map((p) => `${brief(p)}<-${p.ppid}`).join(", ")}; log: ${existsSync(logFile) ? readFileSync(logFile, "utf8").slice(-1200) : "(none)"}`);
    if (!legacyRoot) throw new Error("The legacy task root was not found.");
    const legacyTree = [legacyRoot, ...descendants(snap, legacyRoot.pid)];
    remember(...legacyTree);
    note(`process tree: ${legacyTree.map(brief).join(" > ")}`);
    const pids2 = readPids(cfg, pidFiles(cfg)[0]);
    const root2 = legacyRoot;
    const tree2 = legacyTree;
    stopTask(workerTask);
    await sleep(4000);
    snap = snapshot();
    const survivors = tree2.filter((p) => p.pid !== root2.pid && same(snap, p) && /node/.test(p.name));
    record([1], "old task: Stop-ScheduledTask ends only cmd.exe; the worker and its tool are left running (the fault)", !same(snap, root2) && survivors.length >= 3,
      `cmd.exe#${root2.pid} ended; still running: ${survivors.map(brief).join(", ")} (stand-in tool #${pids2.stub}, its helper #${pids2.grandchild})`);
    // The owner migration is required and neither installer invocation may terminate the orphan.
    server.fq.cancel("t-legacy-1");
    const lockedPid = Number(readFileSync(join(cfg, "worker.lock"), "utf8"));
    if (!survivors.some((process) => process.pid === lockedPid && /main\.ts/.test(process.cmd ?? ""))) {
      throw new Error("The legacy lock does not name a recorded worker PID.");
    }
    const installer = join(repo, "workers", "desktop", "install-worker.ps1");
    const installArgs = ["-TaskName", workerTask, "-ConfigDirectory", cfg];
    const refuse = psFile(installer, installArgs);
    const disable = ps("Disable-ScheduledTask -TaskName '" + workerTask + "' -ErrorAction Stop | Out-Null");
    if (disable.status !== 0) throw new Error("Could not disable the isolated legacy task: " + disable.err);
    const stillAlive = psFile(installer, [...installArgs, "-LegacyMigrationConfirmed"]);
    snap = snapshot();
    record([3], "the installer requires owner migration and refuses to overwrite a disabled legacy task while its worker lives",
      refuse.status !== 0 && /LegacyMigrationConfirmed/.test(refuse.out) && stillAlive.status !== 0
        && /previous worker is still running/.test(stillAlive.out) && survivors.every((p) => same(snap, p)),
      "installer exits: without owner migration " + refuse.status + "; confirmed with a live orphan " + stillAlive.status);
    const second = spawnSync(node, [mainTs, "run", "--config", cfg, "--lock-wait", "2"], { encoding: "utf8", windowsHide: true, timeout: 60_000 });
    record([3], "a second worker refuses to start while the old worker is alive",
      second.status === 3 && /already running/.test(second.stderr), "second worker exit " + second.status);
    // Fixture-only stand-in for the owner. Nothing in the installer terminates these processes.
    killTracked(survivors);
    await waitFor("the fixture's manual migration cleanup", () => {
      const current = snapshot();
      return legacyTree.every((p) => !same(current, p));
    }, 30_000);
    summariseDecoys("A (before upgrade)", decoysAlive, decoyProcs.length);
  }

  // ============================================================ B. Upgrade with the real installer, then the fixed task
  section("B. The fixed task (installed by the real installer): stop, restart, duplicates, closing windows, lease recovery");
  if (flag("--skip-legacy")) { mkdirSync(join(cfg, "logs"), { recursive: true }); }
  const install = psFile(join(repo, "workers", "desktop", "install-worker.ps1"), ["-TaskName", workerTask, "-ConfigDirectory", cfg, ...(flag("--skip-legacy") ? [] : ["-LegacyMigrationConfirmed"])]);
  await sleep(2000);
  record([1, 3], "installer registers the supervisor once the isolated owner migration is complete", install.status === 0 && snapshotGone(), `installer exit ${install.status}: ${install.out.split(/\r?\n/).filter(Boolean).slice(-3).join(" | ")}`);
  function snapshotGone() { const s = snapshot(); return mine.filter((p) => !decoyProcs.some((d) => d.pid === p.pid)).every((p) => !same(s, p)) && decoysAlive() === decoyProcs.length; }
  const action = taskAction(workerTask);
  record([2], "new task action runs the supervisor, hidden, not cmd.exe or node directly", /powershell\.exe/i.test(action) && /mc-supervisor\.ps1/.test(action) && /-WindowStyle Hidden/.test(action), action.slice(0, 220));

  const pidFilesBefore = pidFiles(cfg).length;
  queue("t-fixed-1");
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
  const windowPids = fixedTree.map((process) => process.pid);
  const wins = windowsOf(windowPids);
  record([2], "the supervised worker's process tree has no visible console", !wins.some(hasVisibleWindow),
    `windows owned by the tree: ${JSON.stringify(wins)}`);
  const consoleProbe = fixedTree.filter((p) => p.pid === sup.pid || workerProcs(snap, cfg).some((worker) => worker.pid === p.pid));
  const attachments = consoleProbe.map(consoleAttachment);
  windowsOf(windowPids, true);
  await sleep(5000);
  snap = snapshot();
  record([2], "the worker and supervisor are detached from any console and survive WM_CLOSE on their own windows",
    attachments.length === 2 && attachments.every(detached)
      && fixedTree.every((p) => same(snap, p)), `AttachConsole results (6 means no console): ${JSON.stringify(attachments)}; after WM_CLOSE: ${fixedTree.filter((p) => same(snap, p)).length}/${fixedTree.length} recorded processes remain.`);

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
  const { state: beforeState, attempt: beforeAttempt } = taskOf("t-fixed-1");
  const stillRunning = beforeState === "running" && beforeAttempt === 1;
  skew.ms += 120_000; // Mission Control's clock passes the lease the dead worker can no longer renew
  writeFileSync(join(cfg, "ctl", "mode"), "finish");
  startTask(workerTask); // restart
  const recovered = await waitFor("the job to be re-leased and finished by the restarted worker", () => taskOf("t-fixed-1").state === "done", 150_000, 1000).then(() => true, () => false);
  const t1b = taskOf("t-fixed-1");
  record([5], "after the worker is killed mid-job, the lease expires, the job goes back to the queue and the restarted worker finishes it as attempt 2",
    stillRunning && recovered && t1b.attempt === 2 && /Finished by the second worker/.test(t1b.result?.output ?? ""),
    `before: ${beforeState} attempt ${beforeAttempt}; failures recorded by Mission Control: ${JSON.stringify(t1b.failures)}; after: ${t1b.state} attempt ${t1b.attempt}, output "${t1b.result?.output ?? ""}", worker ${t1b.result?.workerId === workerId ? "is the enrolled test worker" : "UNEXPECTED"}`);
  record([5], "the killed attempt published nothing after it died (no completion for attempt 1)", !server.fq.calls.some((c) => /^complete t-fixed-1#1/.test(c)), `queue calls: ${server.fq.calls.filter((c) => /t-fixed-1/.test(c)).join(" | ")}`);
  note(`worker log tail: ${existsSync(logFile) ? readFileSync(logFile, "utf8").trim().split(/\r?\n/).slice(-3).join(" || ") : "(no log)"}`);

  // Crash just the worker, not the task or its supervisor, while an executor and its helper are alive.
  writeFileSync(join(cfg, "ctl", "mode"), "hang");
  const beforeCrash = pidFiles(cfg).length;
  queue("t-worker-crash");
  await waitFor("the crashing worker's executor and helper", () => pidFiles(cfg).length > beforeCrash, 150_000);
  const crashSnap = snapshot();
  const crashWorker = workerProcs(crashSnap, cfg)[0];
  const crashSupervisor = crashWorker && crashSnap.get(crashWorker.ppid);
  const crashPids = readPids(cfg, pidFiles(cfg).at(-1));
  if (!crashSupervisor || !(crashSupervisor.cmd ?? "").includes("supervisor-worker.json")
      || !(crashSupervisor.cmd ?? "").includes(cfg)) throw new Error("No isolated supervisor for the crash regression.");
  const crashTree = [crashSupervisor, ...descendants(crashSnap, crashSupervisor.pid)];
  if (![crashWorker.pid, crashPids.stub, crashPids.grandchild].every((id) => crashTree.some((p) => p.pid === id))) {
    throw new Error("The old worker, executor and helper must all be alive and in the fixture tree before the crash.");
  }
  remember(...crashTree);
  guard(workerTask);
  const crash = ps(
    '$ErrorActionPreference = "Stop"; $set = ConvertFrom-Json -InputObject $env:T_PROCESSES; $tracked = @{}; ' +
    'foreach ($i in $set) { ' +
    '  $p = Get-Process -Id ([int]$i.pid) -ErrorAction Stop; $null = $p.Handle; ' +
    '  $c = Get-CimInstance Win32_Process -Filter ("ProcessId=" + $i.pid) -ErrorAction Stop; ' +
    '  if (!$c -or $c.CreationDate.ToUniversalTime().ToString("o") -ne $i.created -or $p.HasExited) { throw "Test process identity changed" }; ' +
    '  $tracked[[int]$i.pid] = $p ' +
    '}; ' +
    '$worker = $tracked[[int]$env:T_WORKER]; $worker.Kill(); ' +
    'Start-ScheduledTask -TaskName $env:T_TASK -TaskPath \\; ' +
    '$exits = @($set | ForEach-Object { $p = $tracked[[int]$_.pid]; if (!$p.WaitForExit(20000)) { throw "Old test process survived" }; $p.ExitTime.ToUniversalTime().ToString("o") }); ' +
    '$exits | ConvertTo-Json -Compress',
    { env: { T_PROCESSES: JSON.stringify(crashTree.map(({ pid, created }) => ({ pid, created }))), T_WORKER: String(crashWorker.pid), T_TASK: workerTask } },
  );
  if (crash.status !== 0) throw new Error("Isolated worker crash probe failed: " + crash.err);
  const exits = JSON.parse(crash.out);
  if (!Array.isArray(exits) || exits.length !== crashTree.length || exits.some((t) => !Number.isFinite(Date.parse(t)))) {
    throw new Error("The OS did not report an exit time for every old test process.");
  }
  const lastExit = exits.sort().at(-1);
  // The immediate request can be ignored by IgnoreNew while the old task winds down. Retry after it settles, without
  // stopping the supervisor ourselves. Preserve the first replacement's creation time even if it already started.
  const restarted = await waitFor("a replacement after the worker crash", () => {
    const s = snapshot();
    const newWorkers = workerProcs(s, cfg).filter((p) => !same(crashSnap, p));
    if (newWorkers.length) return newWorkers;
    if (taskState(workerTask) !== "Running") startTask(workerTask);
    return null;
  }, 90_000);
  record([1, 3], "after a worker-only crash, immediate restart never overlaps the old executor or helper",
    restarted.length === 1 && restarted[0].created >= lastExit,
    "OS exit time of last old process: " + lastExit + "; first new worker creation: " + restarted[0].created +
      "; every old PID was held and observed to exit.");
  const newSnap = snapshot();
  const newParent = newSnap.get(restarted[0].ppid);
  remember(newParent, ...restarted, ...(newParent ? descendants(newSnap, newParent.pid) : []));
  writeFileSync(join(cfg, "ctl", "mode"), "finish");
  skew.ms += 120_000;

  // Criterion 3 again: stop and restart straight away, repeatedly, while the previous tree may still be dying.
  let maxWorkers = 0;
  let maxSupervisors = 0;
  for (let i = 0; i < 3; i++) {
    stopTask(workerTask);
    startTask(workerTask);
    await waitFor("one restarted worker", () => workerProcs(snapshot(), cfg).length === 1, 45_000).catch(() => null);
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
}

// Identify only this fixture’s windowless launcher and its directly supervised collector.
const collectorLaunchers = (snap, directory) => {
  const launcher = join(directory, "mc-collector-launcher.pyw").toLowerCase();
  const config = join(directory, "logs", "supervisor-collector.json").toLowerCase();
  return [...snap.values()].filter((p) => {
    const command = (p.cmd ?? "").toLowerCase();
    return p.name?.toLowerCase() === "pythonw.exe" && command.includes(launcher) && command.includes(config);
  });
};
const collectorChildren = (snap, launcher, directory) => {
  const script = join(directory, "windows_collector.py").toLowerCase();
  return descendants(snap, launcher.pid).filter((p) => p.ppid === launcher.pid
    && p.name?.toLowerCase() === "python.exe" && (p.cmd ?? "").toLowerCase().includes(script));
};

async function main() {
  const commit = spawnSync("git", ["rev-parse", "--short=12", "HEAD"], { cwd: repo, encoding: "utf8" }).stdout.trim();
  console.log(`Lifecycle task test at ${commit}, ${new Date().toISOString()}, Windows ${release()}, node ${process.version}`);
  note(`test folder ${base}`);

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

  if (flag("--collector-only") && flag("--skip-collector")) throw new Error("Choose one collector test mode.");
  if (!flag("--collector-only")) await runWorkerScenarios(cfg, decoys, decoyProcs, decoysAlive);
  // ============================================================ C. The collector
  if (!flag("--skip-collector")) {
    section("C. The windowless Windows collector (real installer, real collector, stand-in telemetry endpoint)");
    const posts = [];
    const telemetry = createServer((req, res) => {
      req.resume();
      req.on("end", () => { if (req.method === "POST" && req.url === "/api/v1/telemetry") posts.push(Date.now()); res.writeHead(200, { "content-type": "application/json" }); res.end('{"ok":true}'); });
    });
    await new Promise((r) => telemetry.listen(0, "127.0.0.1", r));
    const install2 = join(base, "collector");
    mkdirSync(install2, { recursive: true });
    const configPath = join(base, "collector-source.json");
    writeFileSync(configPath, JSON.stringify({ baseUrl: `http://127.0.0.1:${telemetry.address().port}`, token: "lifecycle-test-token-not-a-real-credential", intervalSec: 5 }));
    startDecoy("plain node (collector scenario)", []);
    const decoyC = snapshot().get(decoys.at(-1).pid);
    remember(decoyC);
    const python = process.env.MC_LIFECYCLE_PYTHON ?? "python.exe";
    // Exercise replacement of a running unsupervised legacy task, not just a fresh registration. The fixture
    // uses an absolute script argument so its command line cannot be confused with Rhys's live, relative action.
    const legacyScript = join(install2, "windows_collector.py");
    const installedConfig = join(install2, "collector.json");
    const oldConfig = '{"fixture":"not the new configuration"}';
    writeFileSync(installedConfig, oldConfig);
    writeFileSync(legacyScript, "from pathlib import Path\nimport time\nPath('legacy-running').write_text('started')\nwhile True: time.sleep(1)\n");
    const legacyRegistration = ps(
      '$ErrorActionPreference = "Stop"; ' +
      '$a = New-ScheduledTaskAction -Execute $env:T_PY -Argument ([string][char]34 + $env:T_SCRIPT + [char]34) -WorkingDirectory $env:T_WD; ' +
      '$p = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\\$env:USERNAME" -LogonType Interactive -RunLevel Limited; ' +
      'Register-ScheduledTask -TaskName $env:T_TASK -Action $a -Principal $p -Force | Out-Null; ' +
      'Start-ScheduledTask -TaskName $env:T_TASK',
      { env: { T_PY: python, T_SCRIPT: legacyScript, T_WD: install2, T_TASK: collectorTask } },
    );
    if (legacyRegistration.status !== 0) throw new Error("Legacy collector fixture did not start: " + legacyRegistration.err);
    await waitFor("the isolated legacy collector marker", () => existsSync(join(install2, "legacy-running")), 60_000);
    const legacySnap = snapshot();
    const legacyCollectors = [...legacySnap.values()].filter((p) => /python/i.test(p.name) && (p.cmd ?? "").includes(legacyScript));
    if (!legacyCollectors.length) throw new Error("The isolated legacy collector was not observed running.");
    remember(...legacyCollectors);
    const survivedUntilEnrolment = [];
    const checkAtEnrolment = (req) => {
      if (req.method !== "POST" || req.url !== "/api/v1/telemetry" || survivedUntilEnrolment.length) return;
      const atEnrolment = snapshot();
      survivedUntilEnrolment.push(legacyCollectors.some((p) => same(atEnrolment, p)));
    };
    telemetry.on("request", checkAtEnrolment);
    const ci = await installCollector(join(repo, "deploy", "install-windows-collector.ps1"), ["-ConfigPath", configPath, "-TaskName", collectorTask, "-InstallDirectory", install2, "-Python", python]);
    const action = taskAction(collectorTask);
    record([7], "the real installer registers the interactive test collector under pythonw",
      ci.status === 0 && /pythonw\.exe(?:["\s]|$)/i.test(action)
        && action.toLowerCase().includes(join(install2, "mc-collector-launcher.pyw").toLowerCase()),
      `installer exit ${ci.status}; action: ${action.slice(0, 240)}${ci.status === 0 ? "" : `\n${ci.out.slice(-600)}`}`);
    telemetry.off("request", checkAtEnrolment);
    const afterInstall = snapshot();
    record([7], "replacing the real legacy task ends the old collector before the one-off enrolment",
      ci.status === 0 && survivedUntilEnrolment.length === 1 && !survivedUntilEnrolment[0]
        && legacyCollectors.every((p) => !same(afterInstall, p))
        && readFileSync(installedConfig, "utf8") !== oldConfig,
      "legacy PIDs: " + legacyCollectors.map(brief).join(", ") + "; active at enrolment: " + survivedUntilEnrolment[0]);
    if (ci.status !== 0) throw new Error("The collector installer did not complete.");
    await waitFor("the enrolment check and five scheduled collector reports", () => posts.length >= 6, 120_000);
    let s = snapshot();
    const launchers = collectorLaunchers(s, install2);
    if (launchers.length !== 1) throw new Error(`Expected one windowless collector launcher, found ${launchers.length}.`);
    const [csup] = launchers;
    const ctree = [csup, ...descendants(s, csup.pid)];
    remember(...ctree);
    note(`collector tree: ${ctree.map(brief).join(" > ")}`);
    const children = collectorChildren(s, csup, install2);
    if (children.length !== 1) throw new Error(`Expected one core collector, found ${children.length}.`);
    const longLived = [csup, children[0]];
    const collectorPids = longLived.map((p) => p.pid);
    const cw = windowsOf(collectorPids);
    const collectorAttachments = longLived.map(consoleAttachment);
    const beforeClose = posts.length;
    windowsOf(collectorPids, true);
    const reportedAgain = await waitFor("the next telemetry report after closing the collector windows", () => posts.length > beforeClose, 60_000)
      .then(() => true, () => false);
    const snapshotAfterClose = snapshot();
    record([7, 2], "the collector is detached and still sends telemetry after WM_CLOSE",
      !cw.some(hasVisibleWindow) && collectorAttachments.length === 2 && collectorAttachments.every(detached)
        && reportedAgain && longLived.every((p) => same(snapshotAfterClose, p)),
      `core windows: ${JSON.stringify(cw)}; AttachConsole results: ${JSON.stringify(collectorAttachments)}; telemetry reports: ${beforeClose} before, ${posts.length} after`);
    const env = { ...process.env, MC_COLLECTOR_CONFIG: join(install2, "collector.json") };
    const second = spawnSync(python, ["windows_collector.py"], { cwd: install2, env, encoding: "utf8", windowsHide: true, timeout: 60_000 });
    startTask(collectorTask);
    await sleep(3000);
    s = snapshot();
    const currentLaunchers = collectorLaunchers(s, install2);
    const pythons = currentLaunchers.length === 1 ? collectorChildren(s, currentLaunchers[0], install2) : [];
    record([7, 3], "a second collector (hand-started, or the task started again) does not run beside the first",
      second.status === 3 && currentLaunchers.length === 1 && pythons.length === 1 && longLived.every((p) => same(s, p)),
      `hand-started collector exit ${second.status}: ${second.stderr.trim().split(/\r?\n/).pop()}; launchers: ${currentLaunchers.length}; collectors: ${pythons.length}`);
    const decoysC = decoysAlive();
    const activeCollectorTree = [csup, ...descendants(s, csup.pid)];
    remember(...activeCollectorTree);
    stopTask(collectorTask);
    const cgone = await waitFor("the collector tree to end", () => { const x = snapshot(); return activeCollectorTree.every((p) => !same(x, p)); }, 30_000).then(() => true, () => false);
    const n0 = posts.length;
    await sleep(12_000);
    record([7, 1], "Stop-ScheduledTask ends the collector and everything it started; no more reports arrive", cgone && posts.length === n0, `tree ${ctree.map(brief).join(", ")} gone: ${cgone}; reports after the stop: ${posts.length - n0}`);
    startTask(collectorTask);
    const resumed = await waitFor("reports to resume", () => posts.length > n0, 90_000).then(() => true, () => false);
    s = snapshot();
    const restarted = collectorLaunchers(s, install2);
    const restartedChildren = restarted.length === 1 ? collectorChildren(s, restarted[0], install2) : [];
    const oldTreeGone = activeCollectorTree.every((p) => !same(s, p));
    record([7, 3], "restart brings back exactly one windowless launcher and collector, without overlap",
      resumed && restarted.length === 1 && restartedChildren.length === 1 && oldTreeGone,
      `reports resumed: ${resumed}; launchers: ${restarted.length}; collectors: ${restartedChildren.length}; old tree gone: ${oldTreeGone}`);
    const ctree2 = restarted.flatMap((p) => [p, ...descendants(s, p.pid)]);
    remember(...ctree2);
    stopTask(collectorTask);
    const restartTreeGone = await waitFor("the restarted collector tree to end", () => {
      const stopped = snapshot();
      return ctree2.length > 0 && ctree2.every((p) => !same(stopped, p));
    }, 30_000).then(() => true, () => false);
    record([7, 1], "stopping the restarted collector leaves no descendant", restartTreeGone,
      `restarted tree (${ctree2.map(brief).join(", ")}) gone: ${restartTreeGone}`);
    unregisterTask(collectorTask);
    record([4, 7], "decoys still alive after the collector scenarios", decoysAlive() === decoysC && decoysAlive() >= decoyProcs.length, `${decoysAlive()} alive`);
    await new Promise((r) => telemetry.close(() => r()));
  }

  section("D. Existing credential handling and executor boundaries");
  // Compare our branch to the common ancestor, not to unrelated changes already on github/main.
  const common = spawnSync("git", ["merge-base", "HEAD", "github/main"], { cwd: repo, encoding: "utf8" });
  if (common.status !== 0 || !/^[0-9a-f]{40}$/.test(common.stdout.trim())) throw new Error("Could not establish the GitHub base for the containment check.");
  const baseCommit = common.stdout.trim();
  const unchanged = spawnSync("git", ["diff", "--exit-code", baseCommit, "--",
    "workers/desktop/config.ts", "workers/desktop/env.ts", "workers/desktop/client.ts",
    "workers/desktop/executors.ts", "workers/desktop/worker.ts",
    "src/lib/mission/workers/protocol.ts", "src/lib/mission/workers/delegation-clearance.ts"],
  { cwd: repo, encoding: "utf8" });
  record([6], "worker configuration, credential handling and executor containment files match the base",
    unchanged.status === 0, `git diff --exit-code ${baseCommit} (common ancestor with github/main) on the listed files returned ${unchanged.status}`);
  return { commit };
}

function summariseDecoys(label, decoysAlive, total) { record([4], `decoys alive after ${label}`, decoysAlive() === total, `${decoysAlive()}/${total}`); }

let outcome = null;
let crashed = null;
try { outcome = await main(); } catch (error) { crashed = error; console.error(`\nERROR: ${error instanceof Error ? error.stack : error}`); }
finally {
  // Clean-up: only things this script registered, and only processes it recorded (by ID and creation time).
  for (const name of [workerTask, collectorTask]) { try { stopTask(name); unregisterTask(name); } catch { /* not registered */ } }
  await sleep(1500);
  killTracked(mine);
  await server.close().catch(() => undefined);
  await sleep(1000);
  if (!flag("--keep")) { try { rmSync(base, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch (e) { console.log(`Clean-up: could not remove ${base} (${e.code}); remove it by hand`); } }
  const snapshotAfterCleanup = snapshot();
  const left = [workerTask, collectorTask].filter((name) => taskState(name) !== "Missing").join(", ");
  record([8], "this run removed its scheduled tasks and left no tracked process running", !left && mine.every((p) => !same(snapshotAfterCleanup, p)), left || "Both test tasks are absent.");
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
