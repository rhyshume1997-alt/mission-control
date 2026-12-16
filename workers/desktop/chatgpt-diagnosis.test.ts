import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, it } from "node:test";
import { fakeJob } from "../../src/lib/mission/workers/fake-queue.ts";
import { jobEnv } from "./env.ts";
import { chatGptConfig, chatGptExecutor, chatGptStatus, type ExecContext } from "./executors.ts";
import {
  chatGptCheckLimits, diagnoseChatGpt, diagnosisTimeoutMs, fileProbe, readChatGptConfig, renderDiagnosis,
  type CheckId, type Finding, type Probe,
} from "./chatgpt-diagnosis.ts";

/**
 * Why ChatGPT is reported "not available", played with fixtures. No real OpenCode runs, except the script test, which
 * runs a fake executable in a temporary folder. Nothing signs in, stores a token or calls an API.
 */
const root = mkdtempSync(join(tmpdir(), "mc-chatgpt-diag-"));
const desktop = import.meta.dirname;
const repo = join(desktop, "..", "..");
after(() => rmSync(root, { recursive: true, force: true }));

const statusOf = (findings: Finding[], id: CheckId) => findings.find((f) => f.id === id)?.status;
const firstFail = (findings: Finding[]) => findings.find((f) => f.status === "fail")?.id;

function present(name: string): string {
  const file = join(root, name);
  writeFileSync(file, "");
  return file;
}

const oauth = JSON.stringify([{ id: "openai", connections: [{ method: "oauth" }] }]);
const mixed = JSON.stringify([{ id: "openai", connections: [{ method: "oauth" }, { method: "api" }] }]);

function probing(answer: { version?: string | null; models?: string | null; auth?: string | null } = {}, prefix = "") {
  const calls: string[][] = [];
  const probe: Probe = {
    ...fileProbe,
    isFile: (p) => existsSync(p) && fileProbe.isFile(p),
    envNames: () => [],
    run: async (args) => {
      calls.push(args);
      const joined = args.join(" ");
      if (joined.endsWith("--version")) return answer.version === undefined ? "opencode v2.4.5" : answer.version;
      if (joined.endsWith("models")) return answer.models === undefined ? "openai/fixture-model\nollama/qwen4:latest" : answer.models;
      if (joined.endsWith("auth list --format json")) return answer.auth === undefined ? oauth : answer.auth;
      throw new Error(`unexpected command: ${prefix}${joined}`);
    },
  };
  return { calls, probe };
}

const enabled = { enabled: true };

it("reads only the ChatGPT switch, command and prefix arguments from worker.json", () => {
  const secret = "worker-secret-value-abcdefghij123456";
  const slice = readChatGptConfig(JSON.stringify({
    secret, token: "sk-should-not-appear",
    executors: { chatgpt: { enabled: true, command: "C:\\Apps\\opencode-cli.exe", prefixArgs: ["--flag", 3, "", "ok"], model: "fixture-model" } },
  }));
  assert.deepEqual(slice, { enabled: true, command: "C:\\Apps\\opencode-cli.exe", prefixArgs: ["--flag", "ok"] });
  assert.equal(JSON.stringify(slice).includes(secret), false);
  assert.equal(JSON.stringify(slice).includes("sk-should-not-appear"), false);
  assert.deepEqual(readChatGptConfig("{}"), { enabled: false, prefixArgs: [] });
  assert.deepEqual(readChatGptConfig(JSON.stringify({ executors: { chatgpt: { enabled: "yes" } } })), { enabled: false, prefixArgs: [] });
  assert.throws(() => readChatGptConfig("{"), /not JSON/);
});

it("fails the config check when ChatGPT is switched off, and does not call that 'not available'", async () => {
  const { calls, probe } = probing();
  const findings = await diagnoseChatGpt({ command: present("off.exe"), prefixArgs: [], configured: { enabled: false } }, probe);
  assert.equal(firstFail(findings), "config");
  assert.match(findings.find((f) => f.id === "config")!.line, /not enabled/);
  assert.match(renderDiagnosis(findings, []).join("\n"), /switched off/);
  assert.equal(calls.length, 3, "a switched-off executor is still inspected, read-only, so the owner sees the next fault too");
});

it("fails the binary check when the command is not an absolute path, and runs nothing", async () => {
  const { calls, probe } = probing();
  const findings = await diagnoseChatGpt({ command: "opencode-cli.exe", prefixArgs: [], configured: enabled }, probe);
  assert.equal(firstFail(findings), "binary");
  assert.match(findings.find((f) => f.id === "binary")!.line, /not an absolute path/);
  assert.equal(statusOf(findings, "runs"), "skipped");
  assert.deepEqual(calls, []);
});

it("fails the binary check when the command line is missing", async () => {
  const cli = join(root, "missing-cli");
  mkdirSync(join(cli, "2.4.5-x64"), { recursive: true });
  const findings = await diagnoseChatGpt({ command: join(cli, "2.4.5-x64", "opencode-cli.exe"), prefixArgs: [], configured: enabled }, { ...fileProbe, run: async () => { throw new Error("ran"); }, envNames: () => [] });
  assert.equal(firstFail(findings), "binary");
  assert.match(findings.find((f) => f.id === "binary")!.fix ?? "", /No desktop CLI was found/);
});

it("fails the binary check and names a newer version folder when an update moved the command line", async () => {
  const cli = join(root, "cli");
  mkdirSync(join(cli, "2.4.6-x64"), { recursive: true });
  writeFileSync(join(cli, "2.4.6-x64", "opencode-cli.exe"), "");
  writeFileSync(join(cli, "notes.txt"), "not a version");
  const findings = await diagnoseChatGpt({ command: join(cli, "2.4.5-x64", "opencode-cli.exe"), prefixArgs: [], configured: enabled }, { ...fileProbe, run: async () => { throw new Error("ran"); }, envNames: () => [] });
  assert.equal(firstFail(findings), "binary");
  assert.match(findings.find((f) => f.id === "binary")!.fix ?? "", /2\.4\.6-x64/);
  assert.doesNotMatch(findings.find((f) => f.id === "binary")!.fix ?? "", /notes\.txt/);
});

it("fails the runs check when --version does not answer, and asks nothing else", async () => {
  const { calls, probe } = probing({ version: null });
  const findings = await diagnoseChatGpt({ command: present("silent.exe"), prefixArgs: [], configured: enabled }, probe);
  assert.equal(firstFail(findings), "runs");
  assert.match(findings.find((f) => f.id === "runs")!.line, /did not answer --version/);
  assert.equal(statusOf(findings, "version"), "skipped");
  assert.deepEqual(calls, [["--version"]]);
});

it("fails the version check for the old npm package and for 2.3, and runs nothing else", async () => {
  for (const version of ["1.19.6", "opencode v2.3.9"]) {
    const { calls, probe } = probing({ version });
    const findings = await diagnoseChatGpt({ command: present(`old-${version.replace(/\W/g, "")}.exe`), prefixArgs: [], configured: enabled }, probe);
    assert.equal(firstFail(findings), "version", version);
    assert.match(findings.find((f) => f.id === "version")!.line, /older than 2\.4/);
    assert.deepEqual(calls, [["--version"]]);
  }
});

it("fails the models check when no openai model is listed", async () => {
  const { calls, probe } = probing({ models: "ollama/qwen4:latest\nopencode/big-pickle", auth: "[]" });
  const findings = await diagnoseChatGpt({ command: present("nomodel.exe"), prefixArgs: [], configured: enabled }, probe);
  assert.equal(firstFail(findings), "models");
  assert.equal(statusOf(findings, "sign_in"), "fail");
  assert.match(findings.find((f) => f.id === "models")!.fix ?? "", /Do not enter an API key/);
  assert.deepEqual(calls.map((c) => c.join(" ")), ["--version", "models", "auth list --format json"]);
});

it("fails the sign-in check when OpenAI is not connected, even if a model was listed", async () => {
  const { probe } = probing({ auth: "[]" });
  const findings = await diagnoseChatGpt({ command: present("none.exe"), prefixArgs: [], configured: enabled }, probe);
  assert.equal(statusOf(findings, "models"), "pass");
  assert.equal(statusOf(findings, "billing"), "pass");
  assert.equal(firstFail(findings), "sign_in");
  assert.match(findings.find((f) => f.id === "sign_in")!.line, /not connected/);
});

it("fails the sign-in check when the connection is not recognisably the ChatGPT sign-in", async () => {
  const { probe } = probing({ auth: "OpenAI something odd" });
  const findings = await diagnoseChatGpt({ command: present("odd.exe"), prefixArgs: [], configured: enabled }, probe);
  assert.equal(firstFail(findings), "sign_in");
  assert.match(findings.find((f) => f.id === "sign_in")!.line, /could not confirm/);
  assert.equal(statusOf(findings, "billing"), "fail");
});

it("fails the sign-in check when a ChatGPT sign-in is listed but no model is available", async () => {
  const { probe } = probing({ models: "", auth: oauth });
  const findings = await diagnoseChatGpt({ command: present("expired.exe"), prefixArgs: [], configured: enabled }, probe);
  assert.equal(firstFail(findings), "models");
  assert.equal(statusOf(findings, "sign_in"), "fail");
  assert.match(findings.find((f) => f.id === "sign_in")!.line, /may have expired/);
});

it("fails the billing check when an API key is connected, and never treats it as signed in", async () => {
  const { calls, probe } = probing({ auth: mixed });
  const findings = await diagnoseChatGpt({ command: present("apikey.exe"), prefixArgs: ["--flag"], configured: enabled }, probe);
  assert.equal(firstFail(findings), "billing");
  assert.equal(statusOf(findings, "sign_in"), "fail");
  assert.equal(statusOf(findings, "billing"), "fail");
  assert.match(findings.find((f) => f.id === "billing")!.line, /never falls back/);
  assert.deepEqual(calls, [["--flag", "--version"], ["--flag", "models"], ["--flag", "auth", "list", "--format", "json"]]);
});

it("fails the timing check when the three questions take longer than the worker allows", async () => {
  let t = 5_000;
  const probe: Probe = {
    ...fileProbe, isFile: () => true, envNames: () => [], now: () => t,
    run: async (args) => {
      t += 7_000;
      if (args.includes("--version")) return "opencode v2.4.5";
      if (args.includes("models")) return "openai/fixture-model";
      return oauth;
    },
  };
  const findings = await diagnoseChatGpt({ command: present("slow.exe"), prefixArgs: [], configured: enabled }, probe);
  assert.equal(statusOf(findings, "sign_in"), "pass");
  assert.equal(firstFail(findings), "timing");
  assert.match(findings.find((f) => f.id === "timing")!.line, /gives up after 20/);
});

it("valid JSON OAuth and a listed model still fail containment clearance", async () => {
  const { calls, probe } = probing();
  const findings = await diagnoseChatGpt({ command: present("ready.exe"), prefixArgs: [], configured: enabled }, probe);
  assert.equal(firstFail(findings), "clearance");
  for (const id of ["config", "binary", "runs", "version", "models", "billing", "sign_in", "timing"] as const) assert.equal(statusOf(findings, id), "pass", id);
  assert.equal(statusOf(findings, "clearance"), "fail");
  assert.match(findings.find((f) => f.id === "clearance")!.line, /Containment clearance is unavailable/);
  assert.deepEqual(calls.map((c) => c.join(" ")), ["--version", "models", "auth list --format json"]);
  const text = renderDiagnosis(findings, ["OPENAI_API_KEY"]);
  assert.match(text.join("\n"), /remains switched off/);
  assert.match(text.join("\n"), /OPENAI_API_KEY is set in this shell/);
  assert.doesNotMatch(text.join("\n"), /=|sk-/);
});

it("a file-only check does not confirm ChatGPT, and a missing config file is reported as not read", async () => {
  const { calls, probe } = probing();
  const skipped = await diagnoseChatGpt({ command: present("static.exe"), prefixArgs: [], configured: enabled, staticOnly: true }, probe);
  assert.equal(calls.length, 0);
  assert.equal(statusOf(skipped, "binary"), "pass");
  assert.equal(statusOf(skipped, "sign_in"), "skipped");
  const text = renderDiagnosis(skipped, []).join("\n");
  assert.match(text, /not confirmed/);
  assert.doesNotMatch(text, /Every check passed/);

  const unread = await diagnoseChatGpt({ command: present("noconfig.exe"), prefixArgs: [], configured: null }, probe);
  assert.equal(statusOf(unread, "config"), "info");
  assert.match(unread.find((f) => f.id === "config")!.line, /was not read/);
});

it("keeps the diagnostic timeouts equal to the worker's own ChatGPT check", () => {
  const executors = readFileSync(join(desktop, "executors.ts"), "utf8");
  const section = executors.slice(executors.indexOf("// ---- ChatGPT, through the OpenCode desktop app"), executors.indexOf("export function buildExecutors"));
  const statusFn = section.slice(section.indexOf("export async function chatGptStatus"), section.indexOf("export function chatGptExecutor"));
  const infoFn = section.slice(section.indexOf("async info(env, cwd)"), section.indexOf("async run(ctx)"));
  assert.match(statusFn, /"--version"[\s\S]{0,180}8_000/);
  assert.match(statusFn, /"models"[\s\S]{0,120}15_000/);
  assert.match(statusFn, /"auth", "list", "--format", "json"[\s\S]{0,120}15_000/);
  assert.match(infoFn, /20_000/);
  assert.deepEqual(chatGptCheckLimits, { versionMs: 8_000, listMs: 15_000, overallMs: 20_000 });
  assert.equal(diagnosisTimeoutMs(["--flag", "--version"]), 8_000);
  assert.equal(diagnosisTimeoutMs(["models"]), 15_000);
  assert.equal(diagnosisTimeoutMs(["auth", "list", "--format", "json"]), 15_000);
});

it("no ChatGPT path falls back to an API key", async () => {
  const executors = readFileSync(join(desktop, "executors.ts"), "utf8");
  const section = executors.slice(executors.indexOf("// ---- ChatGPT, through the OpenCode desktop app"), executors.indexOf("export function buildExecutors"));
  const statusFn = section.slice(section.indexOf("export async function chatGptStatus"), section.indexOf("export function chatGptExecutor"));
  const configFn = section.slice(section.indexOf("export function chatGptConfig"), section.indexOf("export function chatGptArgs"));
  const runFn = section.slice(section.indexOf("async run(ctx)"));
  assert.doesNotMatch(section, /OPENAI_API_KEY|\bapiKey\b|source:\s*"api"/);
  assert.doesNotMatch(configFn, /apiKey|OPENAI_API_KEY|baseURL|Authorization/);
  const apiAt = statusFn.indexOf('connection === "api_key"');
  const okTrue = statusFn.indexOf("return { ok: true");
  assert.ok(apiAt >= 0 && okTrue > apiAt);
  assert.match(statusFn.slice(apiAt, okTrue), /ok: false/);
  assert.doesNotMatch(statusFn.slice(apiAt, okTrue), /launch\(|chatGptArgs\(/);
  const guard = runFn.indexOf("if (!status.ok) throw");
  const launchAt = runFn.indexOf("await launch");
  assert.ok(guard >= 0 && launchAt > guard);
  assert.match(runFn, /source: "subscription"/);

  for (const file of [join(desktop, "chatgpt-diagnosis.ts"), join(repo, "scripts", "diagnose-chatgpt.ts")]) {
    const src = readFileSync(file, "utf8");
    assert.doesNotMatch(src, /writeFile|appendFile|createWriteStream|\bfetch\s*\(|http\.request|OPENAI_API_KEY|\bapiKey\b/);
    assert.doesNotMatch(src, /\.secret|\["secret"\]/);
  }
  assert.match(readFileSync(join(repo, "scripts", "diagnose-chatgpt.ts"), "utf8"), /jobEnv\(/);

  const cfg = JSON.stringify(chatGptConfig("fixture-model", true));
  assert.equal(cfg.includes("apiKey"), false);
  assert.equal(cfg.includes("OPENAI_API_KEY"), false);
  assert.equal(cfg.includes("baseURL"), false);

  assert.throws(() => jobEnv({ tempDir: root, emptyHooksDir: root, extra: { OPENAI_API_KEY: "sk-test" } }), /refusing/);
  const scrubbed = jobEnv({ tempDir: root, emptyHooksDir: root, source: { PATH: "C:\\Windows", OPENAI_API_KEY: "sk-test", APPDATA: "C:\\AppData" } });
  assert.equal(scrubbed.OPENAI_API_KEY, undefined);

  const withoutModels = await diagnoseChatGpt(
    { command: present("key-nomodel.exe"), prefixArgs: [], configured: enabled },
    probing({ models: "", auth: "OpenAI api" }).probe,
  );
  assert.notEqual(statusOf(withoutModels, "billing"), "pass");
  assert.notEqual(statusOf(withoutModels, "sign_in"), "pass");

  const fake = join(root, "fake-opencode.cjs");
  const statePath = join(root, "fallback-state.json");
  const argvLog = join(root, "fallback-argv.jsonl");
  writeFileSync(fake, `
const fs = require("node:fs");
const s = JSON.parse(fs.readFileSync(${JSON.stringify(statePath)}, "utf8"));
const a = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(argvLog)}, JSON.stringify({ args: a, key: process.env.OPENAI_API_KEY ?? null }) + "\\n");
if (a[0] === "--version") { console.log(s.version); process.exit(0); }
if (a[0] === "models") { console.log((s.models || []).join("\\n")); process.exit(0); }
if (a[0] === "auth" && a[1] === "list") { console.log(s.auth); process.exit(0); }
if (a[0] === "run") { console.log("should-not-run"); process.exit(0); }
process.exit(1);
`);
  const put = (auth: string) => writeFileSync(statePath, JSON.stringify({ version: "opencode v2.4.5", models: ["openai/fixture-model"], auth }));
  const recorded = () => (existsSync(argvLog) ? readFileSync(argvLog, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as { args: string[]; key: string | null }) : []);
  const cli = { command: process.execPath, prefixArgs: [fake] };
  const env = jobEnv({ tempDir: root, emptyHooksDir: root, source: { PATH: process.env.PATH ?? "", SystemRoot: process.env.SystemRoot, OPENAI_API_KEY: "sk-test", APPDATA: process.env.APPDATA } });
  put(mixed);
  rmSync(argvLog, { force: true });
  const production = await chatGptStatus(cli, env, root);
  assert.match(production.ok ? "" : production.reason, /containment/);
  assert.equal(existsSync(argvLog), false);
  const refused = await chatGptStatus(cli, env, root, { containmentAccepted: true });
  assert.equal(refused.ok, false);
  assert.match(refused.ok ? "" : refused.reason, /API key/);
  const dir = mkdtempSync(join(root, "job-"));
  const dirs = { root: dir, out: join(dir, "out"), tmp: join(dir, "tmp"), sandbox: join(dir, "sandbox"), worktree: join(dir, "worktree") };
  for (const d of [dirs.out, dirs.tmp, dirs.sandbox]) mkdirSync(d, { recursive: true });
  const ctx: ExecContext = {
    job: { ...fakeJob({ executor: "chatgpt" as never, model: null, ownerInitiated: true, prompt: "Explain lowStock", messages: [] }), leaseId: "l", leaseToken: "t", profile: "read_only" } as ExecContext["job"],
    dirs, cwd: dirs.sandbox, env: (extra) => ({ ...env, ...(extra ?? {}) }), signal: new AbortController().signal,
    log: () => undefined, checkpoint: async () => undefined, refused: () => undefined, authorise: async () => Date.now() + 60_000, launched: () => undefined,
  };
  await assert.rejects(chatGptExecutor({ enabled: true, ...cli }).run(ctx), /containment/);
  await assert.rejects(chatGptExecutor({ enabled: true, ...cli }, { containmentAccepted: true }).run(ctx), /API key/);
  const calls = recorded();
  assert.ok(calls.length > 0);
  assert.ok(calls.every((c) => c.key === null));
  assert.ok(calls.every((c) => c.args[0] !== "run" && c.args[0] !== "auth" || (c.args[0] === "auth" && c.args[1] === "list")));
  assert.ok(!calls.some((c) => c.args.includes("login") || c.args.includes("run")));
});

it("the diagnostic script only asks the three read-only questions and never prints or passes a secret", () => {
  const dir = mkdtempSync(join(root, "script-"));
  const log = join(dir, "calls.jsonl");
  const fake = join(dir, "fake.cjs");
  const secret = "worker-secret-value-abcdefghij123456";
  const leaked = "sk-leak-value-99";
  writeFileSync(fake, `
const fs = require("node:fs");
const a = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args: a, key: process.env.OPENAI_API_KEY ?? null, planted: process.env.MC_TEST_SECRET ?? null }) + "\\n");
if (a[0] === "--version") { console.log("opencode v2.4.5"); process.exit(0); }
if (a[0] === "models") { console.log("openai/fixture-model"); process.exit(0); }
if (a[0] === "auth" && a[1] === "list") { console.log(${JSON.stringify(oauth)}); process.exit(0); }
console.error("unexpected " + a.join(" "));
process.exit(2);
`);
  const config = join(dir, "fixture-config.json");
  writeFileSync(config, JSON.stringify({ secret, token: leaked, executors: { chatgpt: { enabled: true, command: process.execPath, prefixArgs: [fake] } } }));
  const script = join(repo, "scripts", "diagnose-chatgpt.ts");
  const run = spawnSync(process.execPath, [script, "--config", config], {
    cwd: repo, encoding: "utf8", timeout: 30_000,
    env: { ...process.env, OPENAI_API_KEY: leaked, MC_TEST_SECRET: secret },
  });
  assert.equal(run.status, 1, `${run.stderr}\n${run.stdout}`);
  const out = `${run.stdout}\n${run.stderr}`;
  assert.equal(out.includes(secret), false);
  assert.equal(out.includes(leaked), false);
  assert.match(out, /PASS  sign_in/);
  assert.match(out, /FAIL  Containment clearance is unavailable/);
  assert.doesNotMatch(out, /should list|verified|Every check passed/);
  const recorded = readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l) as { args: string[]; key: string | null; planted: string | null });
  assert.deepEqual(recorded.map((c) => c.args), [
    ["--version"], ["models"], ["auth", "list", "--format", "json"],
  ]);
  for (const call of recorded) {
    assert.equal(call.key, null);
    assert.equal(call.planted, null);
  }

  const exe = join(dir, "opencode-cli.exe");
  writeFileSync(exe, "");
  writeFileSync(config, JSON.stringify({ secret, executors: { chatgpt: { enabled: true, command: exe } } }));
  const quiet = spawnSync(process.execPath, [script, "--static", "--config", config], { cwd: repo, encoding: "utf8", timeout: 30_000 });
  assert.equal(quiet.status, 1, quiet.stderr || quiet.stdout);
  assert.match(quiet.stdout, /not confirmed/);
  assert.doesNotMatch(quiet.stdout, /Every check passed|the worker's own check/);
  assert.equal(quiet.stdout.includes(secret), false);

  writeFileSync(config, "{");
  const bad = spawnSync(process.execPath, [script, "--config", config, "--static"], { cwd: repo, encoding: "utf8", timeout: 30_000 });
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /could not be read as JSON/);
  assert.equal(`${bad.stdout}${bad.stderr}`.includes(secret), false);
});

it("untrusted listings never confirm sign-in or suggest enabling the executor", async () => {
  for (const auth of ["OpenAI oauth", "{", null, oauth.replace('"oauth"', '"oauth","expired":true'), mixed]) {
    const findings = await diagnoseChatGpt({ command: present("unsafe.exe"), prefixArgs: [], configured: { enabled: false } }, probing({ auth }).probe);
    assert.equal(statusOf(findings, "sign_in"), "fail");
    assert.equal(statusOf(findings, "clearance"), "fail");
    const lines = renderDiagnosis(findings, []).join("\n");
    assert.match(lines, /Containment clearance is unavailable/);
    assert.doesNotMatch(lines, /set executors|enable ChatGPT|should (?:verify|list)|restart the worker/i);
  }
});
