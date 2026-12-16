import { fixtureRunning } from "./fixture-process.ts";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, it } from "node:test";
import { collectArtefacts } from "./artefacts.ts";
import { checkLoopbackEndpoint, checkServerUrl, resolveInside, restrictCommand } from "./config.ts";
import { jobEnv } from "./env.ts";
import { assertNoBypass, claudeCodeExecutor, codexExecutor, ExecError, openCodeConfig } from "./executors.ts";
import { runProcess } from "./process.ts";
import { parseNvidiaSmi } from "./resources.ts";

const root = mkdtempSync(join(tmpdir(), "mc-worker-unit-"));
after(() => rmSync(root, { recursive: true, force: true }));
const fakeKey = ["sk", "ant", "fake", "x".repeat(24)].join("-");

it("passes only allow-listed variables to a job, disables git hooks and drops API keys", () => {
  const env = jobEnv({
    tempDir: "T", emptyHooksDir: "H",
    source: { PATH: "/bin", USERPROFILE: "/home/me", ANTHROPIC_API_KEY: fakeKey, OPENAI_API_KEY: fakeKey, GITHUB_TOKEN: fakeKey, MC_SECRET: "x", NODE_OPTIONS: "--require evil.js" },
  });
  assert.equal(env.PATH, "/bin");
  assert.equal(env.USERPROFILE, "/home/me");
  for (const k of ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GITHUB_TOKEN", "MC_SECRET", "NODE_OPTIONS"]) assert.equal(env[k], undefined, k);
  assert.equal(env.TEMP, "T");
  assert.equal(env.GIT_CONFIG_KEY_0, "core.hooksPath");
  assert.equal(env.GIT_CONFIG_VALUE_0, "H");
  assert.equal(env.GIT_TERMINAL_PROMPT, "0");
  assert.ok(!JSON.stringify(env).includes(fakeKey));
  assert.throws(() => jobEnv({ tempDir: "T", emptyHooksDir: "H", source: {}, extra: { ANTHROPIC_API_KEY: "x" } }), /refusing/);
  assert.throws(() => jobEnv({ tempDir: "T", emptyHooksDir: "H", source: {}, extra: { SOME_TOKEN: "x" } }), /refusing/);
});

it("refuses permission-bypass flags in any position", () => {
  for (const bad of ["--dangerously-skip-permissions", "--dangerously-bypass-approvals-and-sandbox", "--yolo", "--full-auto", "bypassPermissions", "--permission-mode=bypassPermissions", "danger-full-access"])
    assert.throws(() => assertNoBypass(["-p", bad]), ExecError, bad);
  assert.doesNotThrow(() => assertNoBypass(["exec", "--sandbox", "read-only", "--json", "-"]));
});

it("subscription executors refuse unattended jobs before starting anything", async () => {
  const job = { ownerInitiated: false } as never;
  const ctx = { job } as never;
  await assert.rejects(claudeCodeExecutor({ command: "does-not-exist", prefixArgs: [], enabled: true, maxTurns: 5 }).run(ctx), /only runs jobs the owner started/);
  await assert.rejects(codexExecutor({ command: "does-not-exist", prefixArgs: [], enabled: true }).run(ctx), /only runs jobs the owner started/);
});

it("keeps artefacts inside out/ and never follows links", async () => {
  const out = join(root, "art", "out");
  mkdirSync(join(out, "site"), { recursive: true });
  writeFileSync(join(out, "report.md"), "# Report");
  writeFileSync(join(out, "site", "hero.png"), Buffer.from([1, 2, 3]));
  writeFileSync(join(out, ".env"), "hidden");
  writeFileSync(join(root, "art", "outside.txt"), "outside");
  let linked = false;
  try { symlinkSync(join(root, "art", "outside.txt"), join(out, "link.txt")); linked = true; } catch { /* links need extra rights on some Windows setups */ }
  const { artefacts, skipped } = await collectArtefacts(out);
  assert.deepEqual(artefacts.map((a) => [a.path, a.bytes, a.mime]), [["out/report.md", 8, "text/markdown"], ["out/site/hero.png", 3, "image/png"]]);
  assert.match(artefacts[0]!.sha256, /^[a-f0-9]{64}$/);
  assert.ok(skipped.some((s) => s.startsWith(".env")));
  if (linked) assert.ok(skipped.some((s) => s.startsWith("link.txt")));
  assert.throws(() => resolveInside(root, "..", "elsewhere"));
  assert.throws(() => resolveInside(root, "jobs", "../../x"));
  assert.ok(resolveInside(root, "jobs", "p", "t-1").startsWith(root));
});

it("only talks to Mission Control over tailnet HTTPS and to Ollama on this machine", () => {
  assert.equal(checkServerUrl("https://lenovo.tail1234.ts.net"), null);
  assert.equal(checkServerUrl("https://100.101.102.103:8443"), null);
  assert.equal(checkServerUrl("http://127.0.0.1:3000"), null);
  assert.match(checkServerUrl("http://lenovo.tail1234.ts.net") ?? "", /https/);
  assert.match(checkServerUrl("https://example.com") ?? "", /tailnet/);
  assert.match(checkServerUrl("https://100.200.1.1") ?? "", /tailnet/);
  assert.match(checkServerUrl("https://user:pw@lenovo.tail1234.ts.net") ?? "", /credentials/);
  assert.equal(checkLoopbackEndpoint("http://127.0.0.1:11434"), true);
  assert.equal(checkLoopbackEndpoint("http://192.168.1.20:11434"), false);
  const acl = restrictCommand("C:\\Users\\me\\AppData\\Local\\MissionWorker", "me");
  assert.deepEqual(acl.args.slice(1), ["/inheritance:r", "/grant:r", "me:(OI)(CI)F", "SYSTEM:(OI)(CI)F"]);
});

it("reads nvidia-smi output and treats anything odd as unknown", () => {
  assert.deepEqual(parseNvidiaSmi("14000, 16376, 3\n"), { vramFreeBytes: 14000 * 1048576, vramTotalBytes: 16376 * 1048576, gpuUtil: 3 });
  assert.equal(parseNvidiaSmi(null), null);
  assert.equal(parseNvidiaSmi("[N/A], 16376, 3"), null);
  assert.equal(parseNvidiaSmi("20000, 16376, 3"), null);
});

it("writes a deny-by-default OpenCode configuration for the local model only", () => {
  const c = openCodeConfig("qwen2.5-coder:14b", "http://127.0.0.1:11434", false) as { model: string; permission: Record<string, string>; share: string; provider: { ollama: { options: { baseURL: string } } } };
  assert.equal(c.model, "ollama/qwen2.5-coder:14b");
  assert.deepEqual(c.permission, { edit: "deny", bash: "deny", webfetch: "deny" });
  assert.equal(c.share, "disabled");
  assert.equal(c.provider.ollama.options.baseURL, "http://127.0.0.1:11434/v1");
});

it("kills the whole process tree on abort, including grandchildren", async () => {
  const dir = join(root, "tree");
  mkdirSync(dir, { recursive: true });
  const parent = join(dir, "parent.cjs");
  writeFileSync(parent, `
    const { spawn } = require("node:child_process");
    const fs = require("node:fs");
    const child = spawn(process.execPath, ["-e", "setTimeout(() => process.exit(2), 120000)"], { stdio: "ignore" });
    fs.writeFileSync(${JSON.stringify(join(dir, "grandchild.pid"))}, String(child.pid));
    console.log("ready");
    setTimeout(() => process.exit(2), 120000);
  `);
  const ac = new AbortController();
  const started = runProcess({ command: process.execPath, args: [parent], cwd: dir, env: jobEnv({ tempDir: dir, emptyHooksDir: dir }), timeoutMs: 30_000, signal: ac.signal, onLine: (l) => { if (l === "ready") ac.abort(); } });
  const r = await started;
  assert.equal(r.killed, "aborted");
  const pid = Number((await import("node:fs")).readFileSync(join(dir, "grandchild.pid"), "utf8"));
  let alive = true;
  for (let i = 0; i < 50 && alive; i++) {
    alive = fixtureRunning(pid); if (alive) await new Promise((res) => setTimeout(res, 100));
  }
  assert.equal(alive, false, "the grandchild process must be gone");
});

it("times out a child and caps its output", async () => {
  const env = jobEnv({ tempDir: root, emptyHooksDir: root });
  const slow = await runProcess({ command: process.execPath, args: ["-e", "setTimeout(() => process.exit(2), 120000)"], cwd: root, env, timeoutMs: 300 });
  assert.equal(slow.killed, "timeout");
  const loud = await runProcess({ command: process.execPath, args: ["-e", "setInterval(() => process.stdout.write('x'.repeat(1000)), 5)"], cwd: root, env, timeoutMs: 10_000, maxStdoutChars: 5000 });
  assert.equal(loud.killed, "output_limit");
  assert.equal(loud.stdout.length, 5000);
  assert.ok(!existsSync(join(root, "never")));
});
