import { readFileSync } from "node:fs";
import type { ChildProcess } from "node:child_process";

// A killed grandchild belongs to the host's init once its parent dies. In some
// containers init never collects the exit status, so signal 0 still succeeds.
// Only an explicit zombie state or a missing PID proves termination.
// The process can be reaped between the signal check and the procfs read. Linux
// then fails the read with ESRCH (or ENOENT), so both fall through to a fresh
// signal check instead of failing the test. `readStat` is only for tests.
export function fixtureRunning(pid: number, readStat: (path: string) => string = (path) => readFileSync(path, "utf8")): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error("Invalid fixture PID");
  try {
    process.kill(pid, 0);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
    throw error;
  }
  if (process.platform !== "linux") return true;
  try {
    const stat = readStat(`/proc/${pid}/stat`);
    return stat.slice(stat.lastIndexOf(")") + 2, stat.lastIndexOf(")") + 4) !== "Z ";
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "ENOENT" && code !== "ESRCH") throw error;
    // A missing procfs mount must never turn a live child into a pass.
    try { process.kill(pid, 0); return true; }
    catch (again) {
      if ((again as NodeJS.ErrnoException).code === "ESRCH") return false;
      throw again;
    }
  }
}

// Register immediately after spawn, before waiting for readiness or asserting.
export function ownFixture(child: ChildProcess) {
  const closed = new Promise<void>(resolve => child.once("close", () => resolve()));
  return async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await closed;
  };
}
