import { spawn, spawnSync, type ChildProcess } from "node:child_process";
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
};
export type RunResult = { code: number | null; stdout: string; stderr: string; killed: "timeout" | "aborted" | "output_limit" | null; pid: number | undefined };

export function killTree(child: ChildProcess): void {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === "win32") {
    const taskkill = join(process.env.SystemRoot ?? process.env.SYSTEMROOT ?? "C:\\Windows", "System32", "taskkill.exe");
    spawnSync(taskkill, ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true, timeout: 10_000 });
  } else {
    try { process.kill(-child.pid, "SIGKILL"); } catch { try { child.kill("SIGKILL"); } catch { /* already gone */ } }
  }
}

export function runProcess(options: RunOptions): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    let child: ChildProcess;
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
    let stdout = "";
    let stderr = "";
    let killed: RunResult["killed"] = null;
    const partial = { stdout: "", stderr: "" };
    const stop = (why: NonNullable<RunResult["killed"]>) => {
      if (killed) return;
      killed = why;
      killTree(child);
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
