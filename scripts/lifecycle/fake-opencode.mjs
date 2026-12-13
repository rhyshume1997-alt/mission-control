// A stand-in for the OpenCode command line, used only by scripts/lifecycle-task-test.mjs.
//   --version                -> prints a version
//   run ...                  -> reads <control>/mode: "hang" starts a long-lived grandchild (like an executor's own helper) and
//                               never finishes; "finish" prints one text event and exits 0.
// Records its own process ID and its grandchild's in <control>/pids-<n>.json so the test can check they end with the task.
import { spawn } from "node:child_process";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
const control = args[args.indexOf("--control") + 1];
if (args.includes("--version")) { console.log("fake-opencode 1.0"); process.exit(0); }
const modeFile = join(control, "mode");
const mode = existsSync(modeFile) ? readFileSync(modeFile, "utf8").trim() : "hang";
if (mode === "finish") {
  console.log(JSON.stringify({ part: { type: "text", text: "Finished by the second worker" } }));
  process.exit(0);
}
const grandchild = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
const n = readdirSync(control).filter((f) => /^pids-\d+\.json$/.test(f)).length + 1;
writeFileSync(join(control, `pids-${n}.json`), JSON.stringify({ stub: process.pid, grandchild: grandchild.pid }));
setInterval(() => {}, 1000);
