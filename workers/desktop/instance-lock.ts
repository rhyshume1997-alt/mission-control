import { execFile } from "node:child_process";
import { closeSync, existsSync, openSync, readFileSync, unlinkSync, writeFileSync, writeSync } from "node:fs";
import { createHash } from "node:crypto";
import { createServer, connect, type Server } from "node:net";
import { join, resolve } from "node:path";

/**
 * One worker per configuration folder.
 *
 * Windows: the lock is a named pipe. Windows gives a pipe name to one server only, and releases it the instant the owning
 * process ends, however it ends (killed, crashed, task stopped), so the lock can never be stale and a reused process ID can
 * never be mistaken for a live worker. The old design (a file holding a process ID, probed with signal 0) failed both ways: an
 * orphaned worker kept the lock and made every restart exit with code 1, and a reused ID could look like a live worker.
 *
 * Elsewhere: a file holding the process ID, replaced when that process is gone (Linux does not reuse IDs quickly enough
 * for this to matter, and the worker's only supported platform is Windows).
 *
 * `worker.lock` is still written on Windows, as information for installers and people (it names the worker's process ID); it
 * is never what excludes a second worker.
 */
export class AlreadyRunning extends Error {
  holderPid: number | null;
  constructor(holderPid: number | null) {
    super(holderPid ? `another worker is already running (process ${holderPid})` : "another worker is already running");
    this.holderPid = holderPid;
  }
}

export type InstanceLock = { release: () => void; holderPid: number };

export type LockEnv = {
  platform?: NodeJS.Platform;
  pid?: number;
  /** Is this process alive? (POSIX lock only.) */
  alive?: (pid: number) => boolean;
  /** The command line, null only for confirmed absence, or a rejected promise if inspection failed. (Windows only.) */
  commandLineOf?: (pid: number) => Promise<string | null>;
  /** Called with a line about what the lock is doing. */
  say?: (line: string) => void;
  wait?: (ms: number) => Promise<void>;
};

/** The pipe name for a folder: the same folder always gives the same name, whatever its case or spelling. */
export function pipeNameFor(dir: string): string {
  const key = resolve(dir).toLowerCase().replace(/[\\/]+$/, "");
  return `\\\\.\\pipe\\mission-control-worker-${createHash("sha256").update(key).digest("hex").slice(0, 24)}`;
}

const defaultAlive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; } };

/** Reads the process ID the current holder of a pipe lock reports, or null. */
function readHolder(pipe: string): Promise<number | null> {
  return new Promise((resolveHolder) => {
    const socket = connect(pipe);
    let text = "";
    const done = (value: number | null) => { socket.destroy(); resolveHolder(value); };
    socket.setTimeout(1500, () => done(null));
    socket.on("data", (chunk) => { text += chunk.toString("utf8"); });
    socket.on("end", () => { const n = Number(text.trim()); done(Number.isSafeInteger(n) && n > 0 ? n : null); });
    socket.on("error", () => done(null));
  });
}

function listen(pipe: string, pid: number): Promise<Server | "busy"> {
  return new Promise((resolveListen, reject) => {
    const server = createServer((socket) => { socket.on("error", () => undefined); socket.end(String(pid)); });
    server.once("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "EADDRINUSE" || error.code === "EACCES") resolveListen("busy");
      else reject(error);
    });
    server.listen(pipe, () => { server.unref(); resolveListen(server); });
  });
}

/**
 * Takes the lock for `dir`, waiting up to `waitMs` for a previous worker that is still ending (a restart arrives while the
 * old tree is dying). Throws `AlreadyRunning` if it is not free by then.
 */
export async function acquireInstanceLock(dir: string, options: { waitMs?: number } & LockEnv = {}): Promise<InstanceLock> {
  const platform = options.platform ?? process.platform;
  const pid = options.pid ?? process.pid;
  const waitMs = options.waitMs ?? 0;
  const wait = options.wait ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const file = join(dir, "worker.lock");
  const deadline = Date.now() + waitMs;

  if (platform === "win32") {
    const pipe = pipeNameFor(dir);
    for (;;) {
      const server = await listen(pipe, pid);
      if (server !== "busy") {
        // A worker from before this lock existed holds only the lock file. Refuse to run beside it.
        try { await refuseLegacyHolder(file, pid, options, deadline, wait); } catch (error) { server.close(); throw error; }
        try { writeFileSync(file, String(pid), { mode: 0o600 }); } catch { /* advisory */ }
        return {
          holderPid: pid,
          release: () => {
            try { server.close(); } catch { /* already closed */ }
            try { if (readFileSync(file, "utf8").trim() === String(pid)) unlinkSync(file); } catch { /* already gone */ }
          },
        };
      }
      if (Date.now() >= deadline) throw new AlreadyRunning(await readHolder(pipe));
      await wait(250);
    }
  }

  const alive = options.alive ?? defaultAlive;
  for (;;) {
    if (existsSync(file)) {
      const holder = Number(readFileSync(file, "utf8").trim());
      if (holder > 0 && holder !== pid && alive(holder)) {
        if (Date.now() >= deadline) throw new AlreadyRunning(holder);
        await wait(250);
        continue;
      }
      try { unlinkSync(file); } catch { /* another worker replaced it first; the exclusive create below decides */ }
    }
    try {
      const fd = openSync(file, "wx");
      writeSync(fd, String(pid));
      closeSync(fd);
      return { holderPid: pid, release: () => { try { unlinkSync(file); } catch { /* already gone */ } } };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      if (Date.now() >= deadline) throw new AlreadyRunning(null);
      await wait(250);
    }
  }
}

/**
 * Windows only. If `worker.lock` names a live node process whose command line is a worker run, that is a worker started by
 * the old scheduled task (which Stop-ScheduledTask could leave behind). Waits for it like any other holder, then refuses.
 * A process ID that now belongs to something else (not node, or not `main.ts run`) is ignored: that is exactly the reuse the
 * old process-ID lock mistook for a worker.
 */
async function refuseLegacyHolder(file: string, pid: number, options: LockEnv, deadline: number, wait: (ms: number) => Promise<void>): Promise<void> {
  const commandLineOf = options.commandLineOf ?? windowsCommandLine;
  for (;;) {
    let holder: number;
    try {
      holder = Number(readFileSync(file, "utf8").trim());
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw new Error("Cannot check the previous worker lock; refusing to start", { cause: error });
    }
    if (!Number.isSafeInteger(holder) || holder <= 0 || holder > 0xffffffff) {
      throw new Error("The previous worker lock does not name a valid PID; refusing to start");
    }
    if (holder === pid) return;
    const line = await commandLineOf(holder);
    if (line === null || !/main\.ts"?\s+run(\s|$)/i.test(line) || !/node(\.exe)?"?\s/i.test(line)) return;
    if (Date.now() >= deadline) throw new AlreadyRunning(holder);
    options.say?.(`A worker started by an older version is still running (process ${holder}); waiting for it to end`);
    await wait(500);
  }
}

/** A missing process and a failed inspection are different outcomes; only confirmed absence returns null. */
export function windowsCommandLine(pid: number): Promise<string | null> {
  const powershell = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const script = "$ErrorActionPreference = 'Stop'; " +
    '$p = Get-CimInstance Win32_Process -Filter "ProcessId=' + Math.trunc(pid) + '"; ' +
    "if ($null -eq $p) { 'MISSING' } " +
    "elseif ([string]::IsNullOrWhiteSpace($p.CommandLine)) { throw 'Command line unavailable' } " +
    "else { 'FOUND:' + $p.CommandLine }";
  return new Promise((resolveLine, reject) => {
    execFile(powershell, ["-NoProfile", "-NonInteractive", "-Command", script], { encoding: "utf8", windowsHide: true, timeout: 15_000 }, (error, stdout) => {
      const text = String(stdout ?? "").trim();
      if (!error && text === "MISSING") resolveLine(null);
      else if (!error && text.startsWith("FOUND:") && text.slice(6).trim()) resolveLine(text.slice(6));
      else reject(new Error("Cannot inspect the process named in the previous worker lock (PID " + pid + "); refusing to start", { cause: error }));
    });
  });
}
