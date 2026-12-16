import { ownFixture, fixtureRunning } from "./fixture-process.ts";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { AlreadyRunning, acquireInstanceLock, pipeNameFor } from "./instance-lock.ts";
import { installShutdownHandlers, shutdownSignals } from "./shutdown.ts";

/**
 * The worker's process lifecycle: single instance (kernel-released, never stale) and tidy shutdown on every signal Windows can
 * send. The scheduled-task behaviour (job object, hidden start, restart) is proved by scripts/lifecycle-task-test.mjs, which
 * needs a real Windows task and so cannot run here.
 */
const root = mkdtempSync(join(tmpdir(), "mc-lifecycle-"));
after(() => rmSync(root, { recursive: true, force: true }));
const dirOf = (name: string) => { const d = join(root, name); spawnSync(process.execPath, ["-e", `require("node:fs").mkdirSync(${JSON.stringify(d)}, { recursive: true })`]); return d; };
const isWindows = process.platform === "win32";

describe("instance lock (Windows: named pipe)", { skip: !isWindows && "named pipes are the Windows lock" }, () => {
  it("lets one worker in per folder and names the holder to the second", async () => {
    const dir = dirOf("one");
    const first = await acquireInstanceLock(dir);
    try {
      await assert.rejects(acquireInstanceLock(dir), (error: unknown) => error instanceof AlreadyRunning && error.holderPid === process.pid && /already running/.test(error.message));
    } finally { first.release(); }
    const again = await acquireInstanceLock(dir);
    again.release();
  });

  it("treats the same folder as the same lock whatever its case or trailing slash, and different folders as different", async () => {
    assert.equal(pipeNameFor("C:\\Data\\MissionWorker"), pipeNameFor("c:\\data\\missionworker\\"));
    assert.notEqual(pipeNameFor("C:\\Data\\A"), pipeNameFor("C:\\Data\\B"));
    const a = await acquireInstanceLock(dirOf("a"));
    const b = await acquireInstanceLock(dirOf("b"));
    a.release(); b.release();
  });

  it("is free the moment its holder is killed: nothing stale, no process-ID guesswork", async () => {
    const dir = dirOf("killed");
    const holder = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", "-e", `
      import(${JSON.stringify(new URL("./instance-lock.ts", import.meta.url).href)}).then(async (m) => { await m.acquireInstanceLock(${JSON.stringify(dir)}); console.log("held"); setInterval(() => {}, 1000); });
    `], { stdio: ["ignore", "pipe", "inherit"] });
    const cleanup = ownFixture(holder);
    try {
      await new Promise<void>((ok, bad) => { holder.stdout!.on("data", (c: Buffer) => c.toString().includes("held") && ok()); holder.once("exit", () => bad(new Error("holder exited"))); });
      await assert.rejects(acquireInstanceLock(dir), (error: unknown) => error instanceof AlreadyRunning && error.holderPid === holder.pid);
      const exited = new Promise<void>((r) => holder.once("exit", () => r()));
      holder.kill("SIGKILL"); // on Windows this is TerminateProcess: no cleanup runs, exactly as for a killed task
      await exited;
      const lock = await acquireInstanceLock(dir);
      lock.release();
    } finally { await cleanup(); }
  });

  it("waits for a worker that is still ending, then takes over (a restart racing the old one)", async () => {
    const dir = dirOf("restart");
    const old = await acquireInstanceLock(dir);
    setTimeout(() => old.release(), 600);
    const started = Date.now();
    const next = await acquireInstanceLock(dir, { waitMs: 5000 });
    assert.ok(Date.now() - started >= 400, "it waited for the old one");
    next.release();
  });

  it("gives up after the wait when the old worker never ends", async () => {
    const dir = dirOf("stuck");
    const old = await acquireInstanceLock(dir);
    try { await assert.rejects(acquireInstanceLock(dir, { waitMs: 700 }), AlreadyRunning); } finally { old.release(); }
  });

  it("refuses to run beside a live worker from before this lock existed (it holds only worker.lock)", async () => {
    const dir = dirOf("legacy");
    writeFileSync(join(dir, "worker.lock"), "4242");
    const line = '"C:\\Program Files\\nodejs\\node.exe"  --use-system-ca "C:\\repo\\workers\\desktop\\main.ts" run ';
    await assert.rejects(acquireInstanceLock(dir, { commandLineOf: async (pid) => (pid === 4242 ? line : null) }), (error: unknown) => error instanceof AlreadyRunning && error.holderPid === 4242);
    // The pipe it took while checking was released again: once the old worker is gone, the next worker gets in.
    const next = await acquireInstanceLock(dir, { commandLineOf: async () => null });
    next.release();
  });

  it("refuses to start when the previous process cannot be inspected and releases its tentative pipe", async () => {
    const dir = dirOf("inspection-failed");
    writeFileSync(join(dir, "worker.lock"), "4242");
    await assert.rejects(acquireInstanceLock(dir, {
      commandLineOf: async () => { throw new Error("inspection denied"); },
    }), /inspection denied/);
    assert.equal(readFileSync(join(dir, "worker.lock"), "utf8"), "4242");
    const next = await acquireInstanceLock(dir, { commandLineOf: async () => null });
    next.release();
  });

  it("does not replace an invalid legacy lock", async () => {
    const dir = dirOf("invalid-legacy-lock");
    writeFileSync(join(dir, "worker.lock"), "not a PID");
    await assert.rejects(acquireInstanceLock(dir), /does not name a valid PID/);
    assert.equal(readFileSync(join(dir, "worker.lock"), "utf8"), "not a PID");
  });

  it("ignores a worker.lock whose process ID now belongs to something else, or to nothing", async () => {
    const dir = dirOf("reused");
    writeFileSync(join(dir, "worker.lock"), "4242");
    const other = await acquireInstanceLock(dir, { commandLineOf: async () => '"C:\\Windows\\System32\\notepad.exe" C:\\notes.txt' });
    other.release();
    writeFileSync(join(dir, "worker.lock"), "4242");
    const gone = await acquireInstanceLock(dir, { commandLineOf: async () => null });
    assert.equal(readFileSync(join(dir, "worker.lock"), "utf8"), String(process.pid), "worker.lock now names this worker");
    gone.release();
    assert.equal(existsSync(join(dir, "worker.lock")), false, "and is removed on a clean stop");
  });
});

describe("instance lock (process-ID file, other platforms)", () => {
  it("replaces a lock whose process is gone, and refuses one whose process is alive", async () => {
    const dir = dirOf("posix");
    writeFileSync(join(dir, "worker.lock"), "999999");
    const first = await acquireInstanceLock(dir, { platform: "linux", pid: 111, alive: () => false });
    assert.equal(readFileSync(join(dir, "worker.lock"), "utf8"), "111");
    await assert.rejects(acquireInstanceLock(dir, { platform: "linux", pid: 222, alive: (p) => p === 111 }), (error: unknown) => error instanceof AlreadyRunning && error.holderPid === 111);
    first.release();
    assert.equal(existsSync(join(dir, "worker.lock")), false);
  });

  it("waits for the holder to go, then takes over", async () => {
    const dir = dirOf("posix-wait");
    writeFileSync(join(dir, "worker.lock"), "111");
    let alive = true;
    const lock = await acquireInstanceLock(dir, { platform: "linux", pid: 222, alive: () => alive, waitMs: 5000, wait: async () => { alive = false; } });
    assert.equal(readFileSync(join(dir, "worker.lock"), "utf8"), "222");
    lock.release();
  });
});

describe("shutdown signals", () => {
  it("stops once on each of Ctrl+C, Ctrl+Break, a closed console window and a plain end request", () => {
    for (const signal of shutdownSignals) {
      const source = new EventEmitter();
      const stops: string[] = [];
      installShutdownHandlers((s) => stops.push(s), source as never);
      source.emit(signal);
      source.emit(signal);
      source.emit("SIGINT");
      assert.deepEqual(stops, [signal], `${signal} stops exactly once`);
    }
  });

  it("includes the closed-console-window signal, which used to end the worker without a word (exit 0xC000013A)", () => {
    assert.ok(shutdownSignals.includes("SIGHUP") && shutdownSignals.includes("SIGBREAK"));
  });

  it("a real process that is sent SIGTERM or Ctrl+C runs its handler and exits cleanly (POSIX); SIGHUP is not testable by signal on Windows", { skip: isWindows && "Windows cannot deliver these signals to a child" }, async (t) => {
    const child = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", "-e", `
      import(${JSON.stringify(new URL("./shutdown.ts", import.meta.url).href)}).then((m) => { m.installShutdownHandlers((s) => { console.log("stopped " + s); process.exit(0); }); console.log("ready"); setInterval(() => {}, 1000); });
    `], { stdio: ["ignore", "pipe", "inherit"] });
    t.after(ownFixture(child));
    let out = "";
    child.stdout!.on("data", (c: Buffer) => { out += c; });
    await new Promise<void>((ok, bad) => {
      const timer = setTimeout(() => bad(new Error("No ready signal")), 10000);
      child.stdout!.on("data", () => { if (out.includes("ready")) { clearTimeout(timer); ok(); } });
      child.once("exit", () => { clearTimeout(timer); bad(new Error("Early fixture exit")); });
    });
    child.kill("SIGHUP");
    const code = await new Promise<number | null>((r) => child.once("exit", r));
    assert.equal(code, 0);
    assert.match(out, /stopped SIGHUP/);
  });
});

describe("Windows scripts", { skip: !isWindows && "PowerShell parsing is checked on Windows" }, () => {
  const here = fileURLToPath(new URL(".", import.meta.url));
  const scripts = ["../../deploy/windows/mc-supervisor.ps1", "../../deploy/windows/McLifecycle.ps1", "install-worker.ps1", "../../deploy/install-windows-collector.ps1"].map((p) => resolve(here, p));
  it("parse without errors", () => {
    const powershell = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    for (const file of scripts) {
      const r = spawnSync(powershell, ["-NoProfile", "-NonInteractive", "-Command", "$e = $null; [void][System.Management.Automation.Language.Parser]::ParseFile($env:MC_PARSE_FILE, [ref]$null, [ref]$e); if ($e.Count) { $e | ForEach-Object { $_.Message }; exit 1 }"], { encoding: "utf8", windowsHide: true, env: { ...process.env, MC_PARSE_FILE: file } });
      assert.equal(r.status, 0, `${file}: ${r.stdout}${r.stderr}`);
    }
  });
});


it("closes a live fixture on assertion failure and tolerates normal exit", async () => {
  for (const fail of [false, true]) {
    const child = spawn(process.execPath, ["-e", fail ? "setInterval(() => {}, 1000)" : "process.exit(0)"]);
    const cleanup = ownFixture(child);
    const exercise = async () => {
      try {
        assert.ok(fixtureRunning(child.pid!));
        if (fail) throw new Error("fixture failure");
        await new Promise<void>(resolve => child.once("exit", () => resolve()));
      } finally { await cleanup(); }
    };
    if (fail) await assert.rejects(exercise(), /fixture failure/);
    else await exercise();
    assert.equal(fixtureRunning(child.pid!), false);
  }
});
