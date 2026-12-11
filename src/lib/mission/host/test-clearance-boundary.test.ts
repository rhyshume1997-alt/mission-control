import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { it } from "node:test";

/**
 * The restriction on Codex, Gemini and Grok has no switch in production. The only way to lift it is the programmatic
 * test hook in test-clearance.ts, so no production file may import that module or set the hook's value itself.
 */
const root = join(import.meta.dirname, "..", "..", "..");

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(path);
  }
  return out;
}

it("no production file imports the test clearance module", () => {
  const offenders = walk(root)
    .filter((f) => !/\.test\.tsx?$/.test(f) && !f.endsWith("test-clearance.ts"))
    .filter((f) => /test-clearance/.test(readFileSync(f, "utf8")))
    .map((f) => relative(root, f));
  assert.deepEqual(offenders, []);
});

it("no production file names the lifted clearance value", () => {
  const offenders = walk(root)
    .filter((f) => !/\.test\.tsx?$/.test(f) && !f.endsWith("test-clearance.ts"))
    .filter((f) => /liftedForTests/.test(readFileSync(f, "utf8")))
    .map((f) => relative(root, f));
  assert.deepEqual(offenders, []);
});

it("loading the host configuration never sets the clearance hook", () => {
  const config = readFileSync(join(root, "lib", "mission", "host", "config.ts"), "utf8");
  const body = config.slice(config.indexOf("export function loadConfig"));
  assert.doesNotMatch(body, /companionClearance/);
});
