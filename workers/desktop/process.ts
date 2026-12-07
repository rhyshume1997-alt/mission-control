import { execFile, spawn, spawnSync, type ChildProcess } from "node:child_process";
import { join } from "node:path";

/**
 * Child processes for jobs. Never through a shell, never with an inherited environment, always killed as a whole tree
 * (the CLI and everything it started) on cancel, timeout or lease loss.
 */
export type RunOptions = {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  /** Written to stdin, then stdin is closed. */
  stdin?: string;
  timeoutMs: number;
  signal?: AbortSignal;
  /** Each complete stdout line, as it arrives. */
  onLine?: (line: string, stream: "stdout" | "stderr") => void;
  /** Stop collecting (and kill the tree) once this many characters of stdout have arrived. */
  maxStdoutChars?: number;
  /**
   * Local time after which the process must not be started (the worker's conservative reading of its lease). Checked,
   * with the signal, immediately before spawn; either one refuses the launch with `NotLaunched` and nothing runs.
   */
  notAfter?: number;
  /** Called synchronously once the process exists, before any output is read. */
  onSpawn?: () => void;
};
export type RunResult = { code: number | null; stdout: string; stderr: string; killed: "timeout" | "aborted" | "output_limit" | null; pid: number | undefined };

const systemRoot = () => process.env.SystemRoot ?? process.env.SYSTEMROOT ?? "C:\\Windows";

/**
 * Windows: processes still running that the exited tool started. Windows does not re-parent them, so they keep the tool's
 * process ID as their parent. Only those created after the tool was spawned count, and nothing is returned if that ID now
 * belongs to a live process (it was reused, so its children are someone else's).
 */
function orphansOf(rootPid: number, spawnedAt: number, then: (pids: number[]) => void): void {
  const powershell = join(systemRoot(), "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const script = `if (Get-CimInstance Win32_Process -Filter "ProcessId=${rootPid}") { exit 0 }; ` +
    `Get-CimInstance Win32_Process -Filter "ParentProcessId=${rootPid}" | ForEach-Object { "$($_.ProcessId) $([DateTimeOffset]::new($_.CreationDate).ToUnixTimeMilliseconds())" }`;
  // Asynchronous: the query takes a few seconds, and the worker's heartbeat must not wait for it.
  execFile(powershell, ["-NoProfile", "-NonInteractive", "-Command", script], { encoding: "utf8", windowsHide: true, timeout: 15_000 }, (_error, stdout) => {
    then(String(stdout ?? "").split(/\r?\n/).map((l) => l.trim().split(" ").map(Number))
      .filter(([pid, created]) => Number.isSafeInteger(pid) && pid! > 0 && Number.isFinite(created) && created! >= spawnedAt - 1000)
      .map(([pid]) => pid!));
  });
}

/**
 * Kills the tool and everything it started, also after the tool itself has exited while something it started (holding
 * its output open, for example) still runs: on POSIX the process group outlives its leader; on Windows the survivors are
 * found by their parent ID (see `orphansOf`) when the spawn time is known.
 *
 * Once the tool itself has exited, its process ID could in principle be given to an unrelated process, so the group is
 * signalled only while `outputOpen` says something the tool started still holds its output: a group with a live member
 * keeps its ID, which is not reused until the group is empty. With the output closed there is nothing left to kill.
 */
export function killTree(child: Pick<ChildProcess, "pid" | "exitCode" | "signalCode" | "kill">, spawnedAt?: number, outputOpen = true): void {
  if (child.pid === undefined) return;
  const exited = child.exitCode !== null || child.signalCode !== null;
  if (exited && !outputOpen) return;
  if (process.platform === "win32") {
    const taskkill = join(systemRoot(), "System32", "taskkill.exe");
    const end = (pid: number) => spawnSync(taskkill, ["/pid", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true, timeout: 10_000 });
    if (!exited) end(child.pid);
    else if (spawnedAt !== undefined) orphansOf(child.pid, spawnedAt, (pids) => pids.forEach(end));
  } else {
    try { process.kill(-child.pid, "SIGKILL"); } catch { if (!exited) { try { child.kill("SIGKILL"); } catch { /* already gone */ } } }
  }
}

/** The launch was refused before spawn: the job was stopped, or the lease could have run out. No process was started. */
export class NotLaunched extends Error {
  reason: "aborted" | "lease_expired";
  constructor(reason: "aborted" | "lease_expired") {
    super(reason === "aborted" ? "stopped before the tool was launched" : "the lease could have run out before the tool was launched");
    this.reason = reason;
  }
}

export function runProcess(options: RunOptions): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    // The last local check, with nothing awaited between it and spawn.
    if (options.signal?.aborted) { reject(new NotLaunched("aborted")); return; }
    if (options.notAfter !== undefined && Date.now() > options.notAfter) { reject(new NotLaunched("lease_expired")); return; }
    let child: ChildProcess;
    const spawnedAt = Date.now();
    try {
      child = spawn(options.command, options.args, {
        cwd: options.cwd, env: options.env, shell: false, windowsHide: true,
        // On POSIX the child leads its own process group so the whole group can be killed.
        detached: process.platform !== "win32",
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch (error) {
      reject(error);
      return;
    }
    try { options.onSpawn?.(); } catch { /* the caller's own bookkeeping; the abort signal still governs the process */ }
    let stdout = "";
    let stderr = "";
    let killed: RunResult["killed"] = null;
    // Set once every stream of the tool's output has closed: nothing it started still holds them.
    let outputClosed = false;
    const partial = { stdout: "", stderr: "" };
    const stop = (why: NonNullable<RunResult["killed"]>) => {
      if (killed) return;
      killed = why;
      killTree(child, spawnedAt, !outputClosed);
    };
    const feed = (stream: "stdout" | "stderr", chunk: Buffer) => {
      const text = chunk.toString("utf8");
      if (stream === "stdout") {
        if (options.maxStdoutChars !== undefined && stdout.length + text.length > options.maxStdoutChars) {
          stdout += text.slice(0, Math.max(0, options.maxStdoutChars - stdout.length));
          stop("output_limit");
        } else stdout += text;
      } else if (stderr.length < 64_000) stderr += text;
      const lines = (partial[stream] + text).split(/\r?\n/);
      partial[stream] = lines.pop() ?? "";
      for (const line of lines) options.onLine?.(line, stream);
    };
    child.stdout?.on("data", (c: Buffer) => feed("stdout", c));
    child.stderr?.on("data", (c: Buffer) => feed("stderr", c));
    child.stdin?.on("error", () => undefined);
    child.stdin?.end(options.stdin ?? "");
    const timer = setTimeout(() => stop("timeout"), options.timeoutMs);
    const onAbort = () => stop("aborted");
    if (options.signal?.aborted) onAbort();
    options.signal?.addEventListener("abort", onAbort, { once: true });
    child.on("error", (error) => {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      reject(error);
    });
    child.on("close", (code) => {
      outputClosed = true;
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      for (const stream of ["stdout", "stderr"] as const) if (partial[stream]) options.onLine?.(partial[stream], stream);
      resolve({ code, stdout, stderr, killed, pid: child.pid });
    });
  });
}

/** A short command for version checks and git. Returns null if it could not run or failed. */
export async function runQuick(command: string, args: string[], cwd: string, env: Record<string, string>, timeoutMs = 15_000): Promise<string | null> {
  try {
    const r = await runProcess({ command, args, cwd, env, timeoutMs, maxStdoutChars: 64_000 });
    return r.code === 0 && !r.killed ? r.stdout.trim() : null;
  } catch {
    return null;
  }
}
