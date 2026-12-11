import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { it } from "node:test";

/**
 * Ozo v9, requirement 2, enforced by reading the code: the natural-language path has NO ability to create an execution record or issue an approval id.
 * Its three files, and everything they import (followed all the way down), must never reach the execution service, the relay, the approval store, plans,
 * device work, or the router that wires them together. Adding such an import, even a type-only one, fails this test.
 */
const root = join(import.meta.dirname, "..", "..", "..");
const here = import.meta.dirname;
const languageFiles = [join(here, "workspace-ozo-language.ts"), join(here, "ozo-clarifications.ts"), join(root, "lib", "mission", "workspace", "ozo-draft.ts")];
const forbidden = ["workspace-executions.ts", "workspace-relay.ts", "workspace-ozo-approvals.ts", "workspace-ozo.ts", "workspace-plans.ts", "workspace-router.ts", "companion-work.ts", "router.ts", "workspace-hops.ts", "workers/admission.ts", "workers/delegation-clearance.ts"];
const importsOf = (file: string): string[] => {
  const src = readFileSync(file, "utf8");
  const found = [...src.matchAll(/(?:^|\n)\s*(?:import|export)\s[^;]*?from\s+["']([^"']+)["']|(?:^|\n)\s*import\s+["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)|require\(\s*["']([^"']+)["']\s*\)/g)].map((m) => m[1] ?? m[2] ?? m[3] ?? m[4]!);
  return found;
};
/** Every project file reachable from these files, and every bare or node: module they name. */
function closure(entries: string[]): { files: Set<string>; external: Set<string> } {
  const files = new Set<string>(), external = new Set<string>(), queue = [...entries];
  while (queue.length) {
    const f = queue.pop()!;
    if (files.has(f)) continue;
    files.add(f);
    for (const spec of importsOf(f)) {
      if (!spec.startsWith(".")) { external.add(spec); continue; }
      const target = resolve(dirname(f), spec);
      assert.ok(existsSync(target), `${relative(root, f)} imports ${spec}, which does not resolve to a file (use explicit .ts imports)`);
      queue.push(target);
    }
  }
  return { files, external };
}

it("the language endpoint's files cannot reach the execution service, the relay, the approval store or the router, directly or through anything they import", () => {
  for (const f of languageFiles) assert.ok(existsSync(f), `${f} exists`);
  const { files } = closure(languageFiles);
  const reached = [...files].map((f) => relative(root, f).replaceAll("\\", "/")).filter((f) => forbidden.some((x) => f.endsWith(x)));
  assert.deepEqual(reached, [], "the language path reaches code that can start work");
  assert.ok(files.size >= 6, "the scan followed the imports (policy, route and parsers are in the closure)");
});

it("the language endpoint's only outside modules are the database type, crypto for question ids, and the files above", () => {
  const { external } = closure(languageFiles);
  assert.deepEqual([...external].sort(), ["node:crypto", "node:sqlite"]);
});

it("the language endpoint touches no table except the recorded questions", () => {
  const sql = languageFiles.map((f) => readFileSync(f, "utf8")).join("\n");
  const tables = [...sql.matchAll(/\b(?:from|into|update|join)\s+(ws_[a-z_]+)/gi)].map((m) => m[1]!.toLowerCase());
  assert.deepEqual([...new Set(tables)], ["ws_ozo_clarifications"]);
  assert.doesNotMatch(sql, /\.(?:start|send|forward|approve|submit|issue|claim)\s*\(/, "no call to anything that starts, sends, approves or submits");
});

it("only the router's draft routes call the language endpoint, and they call nothing that submits or approves", () => {
  const router = readFileSync(join(here, "workspace-router.ts"), "utf8");
  const draftBlock = router.slice(router.indexOf('rid === "draft"'), router.indexOf('rid === "submit-work"'));
  assert.match(draftBlock, /ozoRouting\.draft\(/);
  assert.match(draftBlock, /ozoRouting\.chooseDraft\(/);
  assert.doesNotMatch(draftBlock, /submit|approve|relay\.|executions\./);
  assert.doesNotMatch(router, /rid === "(?:route|route-choose|new-work)"/, "the v8 endpoints that recorded proposals from free text are gone");
});
