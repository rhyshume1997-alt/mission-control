import { spawnSync } from "node:child_process";

let failed = false;
for (const suite of ["template", "mission", "rig", "collectors"]) {
  const result = spawnSync(process.execPath, [process.env.npm_execpath, "run", `test:${suite}`], {
    stdio: "inherit",
  });
  console.log(`${suite}: ${result.status === 0 ? "PASS" : `FAIL (${result.status ?? result.signal ?? result.error})`}`);
  failed ||= result.status !== 0;
}
process.exitCode = Number(failed);
