import { spawnSync } from "node:child_process";
import { availableParallelism } from "node:os";

// Windows desktops can expose many CPUs while running under a much smaller host quota.
// Bound file-level concurrency so loopback fixtures and their deadlines get time to run.
const concurrency = process.platform === "win32"
  ? [`--test-concurrency=${Math.min(6, availableParallelism())}`]
  : [];
const result = spawnSync(process.execPath, ["--test", ...concurrency, ...process.argv.slice(2)], { stdio: "inherit" });
if (result.error) console.error(result.error.message);
process.exitCode = result.status ?? 1;
