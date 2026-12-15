import { readFileSync } from "node:fs";
import type { ChildProcess } from "node:child_process";

// A killed grandchild belongs to the host's init once its parent dies. In some
// containers init never collects the exit status, so signal 0 still succeeds.
// Only an explicit zombie state or a missing PID proves termination.
export function fixtureRunning(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error("Invalid fixture PID");
  try {
    process.kill(pid, 0);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
    throw error;
  }
  if (process.platform !== "linux") return true;
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    return stat.slice(stat.lastIndexOf(")") + 2, stat.lastIndexOf(")") + 4) !== "Z ";
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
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
