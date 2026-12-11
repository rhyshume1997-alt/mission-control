import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, it } from "node:test";
import { fakeJob } from "../../src/lib/mission/workers/fake-queue.ts";
import { configSchema, defaultChatGptCli } from "./config.ts";
import { assertNoBypass, chatGptArgs, chatGptConfig, chatGptExecutor, chatGptStatus, chatGptVersionOk, openAiConnection, openAiConnectionFrom, parseOpenAiModels, type ExecContext } from "./executors.ts";

/**
 * ChatGPT through the OpenCode desktop app's command line, played by a fake executable. No real OpenCode runs and no
 * ChatGPT job is started: the fake answers `--version`, `models`, `auth list` and `run` from a small state file.
 */
const root = mkdtempSync(join(tmpdir(), "mc-chatgpt-"));
after(() => rmSync(root, { recursive: true, force: true }));
const fakeScript = join(root, "fake-opencode.cjs");
const statePath = join(root, "state.json");
const argvLog = join(root, "argv.jsonl");
writeFileSync(fakeScript, `
const fs = require("node:fs");
const s = JSON.parse(fs.readFileSync(${JSON.stringify(statePath)}, "utf8"));
const a = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(argvLog)}, JSON.stringify({ args: a, config: process.env.OPENCODE_CONFIG ? JSON.parse(fs.readFileSync(process.env.OPENCODE_CONFIG, "utf8")) : null, openaiKey: process.env.OPENAI_API_KEY ?? null }) + "\\n");
if (a[0] === "--version") { console.log(s.version); process.exit(0); }
if (a[0] === "models") { console.log((s.models || []).join("\\n")); process.exit(0); }
if (a[0] === "auth" && a[1] === "list") { console.log(s.auth || "No authenticated integrations"); process.exit(0); }
if (a[0] === "run") {
  console.log(JSON.stringify({ part: { type: "text", text: "FIXTURE reply from ChatGPT" } }));
  console.log(JSON.stringify({ part: { type: "step-finish", tokens: { input: 11, output: 7, reasoning: 2 } } }));
  process.exit(0);
}
process.exit(1);
`);
const state = (over: Record<string, unknown>) => writeFileSync(statePath, JSON.stringify({ version: "opencode v2.4.5", models: ["ollama/qwen4:latest", "opencode/big-pickle"], auth: "No authenticated integrations", ...over }));
const listing = (...connections: Record<string, unknown>[]) => JSON.stringify([
  { id: "opencode", name: "OpenCode", connections: [{ type: "credential", id: "x", label: "FIXTURE", method: "api" }] },
  { id: "openai", name: "OpenAI", connections },
]);
const conn = (method: string, extra: Record<string, unknown> = {}) => ({ type: "credential", id: "y", label: "FIXTURE", method, ...extra });
const signedIn = { models: ["ollama/qwen4:latest", "openai/fixture-model", "openai/fixture-mini"], auth: listing(conn("oauth")) };
/** Containment is accepted only inside these tests; production never passes it. */
const accepted = { containmentAccepted: true };
const cli = { command: process.execPath, prefixArgs: [fakeScript] };
const env = { PATH: process.env.PATH ?? "" };
const calls = () => (existsSync(argvLog) ? readFileSync(argvLog, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as { args: string[]; config: Record<string, any> | null; openaiKey: string | null }) : []);

it("builds the ChatGPT arguments: openai model only, a new session, no bypass flag", () => {
  const args = chatGptArgs([], "fixture-model", "Say hi");
  assert.deepEqual(args, ["run", "--standalone", "--archived", "--format", "json", "--model", "openai/fixture-model", "Say hi"]);
  for (const flag of ["--session", "-s", "--continue", "-c", "--fork", "--auto"]) assert.ok(!args.includes(flag), flag);
  assert.doesNotThrow(() => assertNoBypass(args.slice(0, -1)));
  assert.throws(() => assertNoBypass(["run", "--auto"]), /refusing/);
});

it("the ChatGPT configuration denies everything by default: openai only, no edits, no shell, no sharing, web only for research", () => {
  const read = chatGptConfig("fixture-model", false) as any;
  assert.equal(read.model, "openai/fixture-model");
  assert.deepEqual(read.enabled_providers, ["openai"]);
  assert.deepEqual(read.permission, { edit: "deny", bash: "deny", webfetch: "deny" });
  assert.equal(read.share, "disabled");
  assert.equal(read.autoupdate, false);
  assert.deepEqual(read.mcp, {});
  assert.equal(read.provider, undefined, "no provider block, so no key or endpoint is configured by the worker");
  const research = chatGptConfig("fixture-model", true) as any;
  assert.deepEqual(research.permission, { edit: "deny", bash: "deny", webfetch: "allow" });
});

it("reads versions, the openai model listing and the OpenAI connection from the CLI's own plain output", () => {
  assert.ok(chatGptVersionOk("opencode v2.4.5"));
  assert.ok(chatGptVersionOk("2.5.0"));
  assert.ok(!chatGptVersionOk("1.19.6"), "the npm opencode is refused");
  assert.ok(!chatGptVersionOk("opencode v2.3.9"));
  assert.ok(!chatGptVersionOk(null));
  assert.ok(!chatGptVersionOk("not a version"));
  assert.deepEqual(parseOpenAiModels("ollama/qwen4:latest\nopencode/big-pickle\nopenai/fixture-model\nopenai/fixture-model\nopenai/fixture-mini\nmyopenai/nope\n"), ["fixture-model", "fixture-mini"]);
  assert.deepEqual(parseOpenAiModels("ollama/qwen4:latest\nopencode/big-pickle"), []);
  assert.equal(openAiConnection("No authenticated integrations"), "none");
  assert.equal(openAiConnection("opencode api\nOpenAI oauth"), "unclear", "plain text never establishes a sign-in");
  assert.equal(openAiConnection("OpenAI api"), "api_key");
  assert.equal(openAiConnection("OpenAI oauth\nOpenAI api key"), "api_key", "an API key anywhere is refused");
  assert.equal(openAiConnection("OpenAI something"), "unclear");
  assert.equal(openAiConnection("OpenAI API key oauth"), "api_key", "an API key marker beside oauth on one line is refused");
  assert.equal(openAiConnection("OpenAI apikey (oauth fallback)"), "api_key");
});

it("reads the sign-in method from OpenCode 2.4's JSON listing: oauth is accepted, an API key or anything unclear is not", () => {
  const l = (...methods: string[]) => listing(...methods.map((m) => conn(m)));
  assert.equal(openAiConnectionFrom(l("oauth")), "chatgpt_sign_in", "another provider's API key does not matter");
  assert.equal(openAiConnectionFrom(l("api")), "api_key");
  assert.equal(openAiConnectionFrom(l("oauth", "api")), "api_key", "an API key anywhere is refused");
  assert.equal(openAiConnectionFrom(l("something")), "unclear");
  assert.equal(openAiConnectionFrom(l()), "none", "an OpenAI entry with no connection is not signed in");
  assert.equal(openAiConnectionFrom("[]"), "none");
  assert.equal(openAiConnectionFrom(JSON.stringify({ openai: "oauth" })), "unclear");
  assert.equal(openAiConnectionFrom('[{"id":"openai","connections":[{"method":"oauth"}'), "unclear", "broken JSON is refused, not read as plain text");
  assert.equal(openAiConnectionFrom('  {"openai": "oauth" '), "unclear");
  assert.equal(openAiConnectionFrom("No authenticated integrations"), "none");
});

it("sign-in is never established from text, a warning, a negative status or anything unexpected (fail closed)", () => {
  for (const text of ["OpenAI oauth", "OpenAI OAuth expired", "OpenAI ChatGPT not connected", "ChatGPT subscription: OpenAI sign-in required", "OpenAI chatgpt\nOpenAI oauth"]) {
    assert.notEqual(openAiConnectionFrom(text), "chatgpt_sign_in", text);
  }
  const good = listing(conn("oauth"));
  assert.equal(openAiConnectionFrom(good), "chatgpt_sign_in");
  // A warning around otherwise valid JSON is not recognised output.
  assert.notEqual(openAiConnectionFrom(`warning: update available\n${good}`), "chatgpt_sign_in");
  assert.notEqual(openAiConnectionFrom(`${good}\nwarning: token will expire`), "chatgpt_sign_in");
  // A negative or unknown status on the connection.
  for (const extra of [{ status: "expired" }, { status: "not connected" }, { state: "revoked" }, { expired: true }, { connected: false }, { valid: false }, { error: "token refresh failed" }, { status: 3 }]) {
    assert.equal(openAiConnectionFrom(listing(conn("oauth", extra))), "unclear", JSON.stringify(extra));
  }
  assert.equal(openAiConnectionFrom(listing(conn("oauth", { status: "connected" }))), "chatgpt_sign_in");
  // Mixed: one good sign-in beside one bad or unknown connection is refused; an API key beside it is refused as a key.
  assert.equal(openAiConnectionFrom(listing(conn("oauth"), conn("oauth", { status: "expired" }))), "unclear");
  assert.equal(openAiConnectionFrom(listing(conn("oauth"), conn(""))), "unclear");
  assert.equal(openAiConnectionFrom(listing(conn("oauth"), conn("api"))), "api_key");
  assert.equal(openAiConnectionFrom(listing(conn("oauth"), null as any)), "unclear");
  // Unexpected shapes and empty output.
  for (const text of ["", "null", "42", '"openai"', "{}", '[{"id":"openai"}]', "OpenAI"]) assert.notEqual(openAiConnectionFrom(text), "chatgpt_sign_in", text);
});

it("ChatGPT stays unavailable in production, even signed in, until a containment acceptance test has passed", async () => {
  state(signedIn);
  rmSync(argvLog, { force: true });
  const s = await chatGptStatus(cli, env, root);
  assert.equal(s.ok, false);
  assert.match((s as any).reason, /containment acceptance test/);
  assert.equal(calls().length, 0, "nothing was run");
  const info = await chatGptExecutor({ enabled: true, ...cli }).info(env, root);
  assert.equal(info.verified, false);
  await assert.rejects(chatGptExecutor({ enabled: true, ...cli }).run(context().ctx), /containment acceptance test/);
  assert.ok(!calls().some((c) => c.args[0] === "run"));
});

it("the default command is the desktop app's 2.4.5 command line, and the config accepts ChatGPT with it", () => {
  assert.equal(defaultChatGptCli("C:\\Users\\x\\AppData\\Roaming"), join("C:\\Users\\x\\AppData\\Roaming", "ai.opencode.desktop", "cli", "2.4.5-x64", "opencode-cli.exe"));
  const parsed = configSchema.parse({ server: "https://example.test", workerId: null, secret: null, name: "Desktop", mode: "Dev", dataDir: null, executors: { chatgpt: { enabled: true } } });
  assert.ok(parsed.executors.chatgpt!.command.endsWith("opencode-cli.exe"));
  assert.ok(!/npm|nodejs/i.test(parsed.executors.chatgpt!.command));
});

it("says 'needs sign-in' while OpenAI is not connected, and is not installed", async () => {
  state({});
  const s = await chatGptStatus(cli, env, root, accepted);
  assert.equal(s.ok, false);
  assert.match((s as any).reason, /^needs sign-in/);
  const info = await chatGptExecutor({ enabled: true, ...cli }, accepted).info(env, root);
  assert.equal(info.verified, false);
  assert.match(info.reason ?? "", /^needs sign-in/);
  assert.deepEqual(info.models, []);
});

it("refuses the old npm OpenCode (1.19.6) and never lists models with it", async () => {
  state({ version: "1.19.6", ...signedIn });
  rmSync(argvLog, { force: true });
  const s = await chatGptStatus(cli, env, root, accepted);
  assert.equal(s.ok, false);
  assert.match((s as any).reason, /too old/);
  assert.deepEqual(calls().map((c) => c.args[0]), ["--version"], "nothing else was run with the old program");
});

it("refuses an OpenAI API key: only the ChatGPT sign-in is accepted", async () => {
  state({ models: ["openai/fixture-model"], auth: "OpenAI api" });
  const s = await chatGptStatus(cli, env, root, accepted);
  assert.equal(s.ok, false);
  assert.match((s as any).reason, /API key.*billed/);
  state({ models: ["openai/fixture-model"], auth: "OpenAI something odd" });
  assert.match(((await chatGptStatus(cli, env, root, accepted)) as any).reason, /could not confirm/);
});

it("is installed only when the CLI works and an openai model is listed through the ChatGPT sign-in", async () => {
  state(signedIn);
  const info = await chatGptExecutor({ enabled: true, ...cli }, accepted).info(env, root);
  assert.equal(info.verified, true);
  assert.equal(info.version, "opencode v2.4.5");
  assert.deepEqual(info.models, ["fixture-model", "fixture-mini"]);
  assert.equal(info.reason, undefined);
  // A missing program is "not available", never a crash.
  const gone = await chatGptExecutor({ enabled: true, command: join(root, "does-not-exist.exe"), prefixArgs: [] }).info(env, root);
  assert.equal(gone.verified, false);
});

function context(over: Partial<ExecContext["job"]> = {}) {
  const dir = mkdtempSync(join(root, "job-"));
  const dirs = { root: dir, out: join(dir, "out"), tmp: join(dir, "tmp"), sandbox: join(dir, "sandbox"), worktree: join(dir, "worktree") };
  for (const d of [dirs.out, dirs.tmp, dirs.sandbox]) mkdirSync(d, { recursive: true });
  const logs: string[] = [];
  const ctx: ExecContext = {
    job: { ...fakeJob({ executor: "chatgpt" as any, model: null, ownerInitiated: true, prompt: "Explain lowStock", messages: [] }), leaseId: "l", leaseToken: "t", profile: "read_only", ...over } as any,
    dirs, cwd: dirs.sandbox, env: (extra) => ({ ...env, ...(extra ?? {}) }), signal: new AbortController().signal,
    log: (l) => logs.push(l), checkpoint: async () => undefined, refused: () => undefined, authorise: async () => Date.now() + 60_000, launched: () => undefined,
  };
  return { ctx, logs, dirs };
}

it("runs a read-only ChatGPT job in the sandbox with the per-job config and reports subscription usage", async () => {
  state(signedIn);
  rmSync(argvLog, { force: true });
  const { ctx, logs, dirs } = context();
  const result = await chatGptExecutor({ enabled: true, ...cli }, accepted).run(ctx);
  assert.equal(result.output, "FIXTURE reply from ChatGPT");
  assert.deepEqual(result.usage, { inputTokens: 11, outputTokens: 9, source: "subscription" });
  const run = calls().find((c) => c.args[0] === "run")!;
  assert.deepEqual(run.args.slice(0, 7), ["run", "--standalone", "--archived", "--format", "json", "--model", "openai/fixture-model"]);
  assert.equal(run.args.at(-1), "Explain lowStock");
  assert.deepEqual(run.config?.permission, { edit: "deny", bash: "deny", webfetch: "deny" });
  assert.deepEqual(run.config?.enabled_providers, ["openai"]);
  assert.equal(run.openaiKey, null, "no API key reaches OpenCode");
  assert.ok(existsSync(join(dirs.sandbox, "opencode.json")));
  assert.ok(logs.some((l) => /ChatGPT sign-in only, read-only/.test(l)));
});

it("a research job may fetch web pages; a develop job or a repository is refused; an unattended job is refused", async () => {
  state(signedIn);
  rmSync(argvLog, { force: true });
  await chatGptExecutor({ enabled: true, ...cli }, accepted).run(context({ profile: "research" } as any).ctx);
  assert.equal(calls().find((c) => c.args[0] === "run")!.config?.permission.webfetch, "allow");
  rmSync(argvLog, { force: true });
  await assert.rejects(chatGptExecutor({ enabled: true, ...cli }, accepted).run(context({ profile: "develop" } as any).ctx), /read-only for now/);
  await assert.rejects(chatGptExecutor({ enabled: true, ...cli }, accepted).run(context({ workspace: { project: "p", repo: "site", baseBranch: "main" } } as any).ctx), /read-only for now/);
  await assert.rejects(chatGptExecutor({ enabled: true, ...cli }, accepted).run(context({ ownerInitiated: false } as any).ctx), /only runs jobs the owner started/);
  assert.ok(!calls().some((c) => c.args[0] === "run"), "none of them started OpenCode");
});

it("a job started before the owner signed in (or after they connected an API key) does not run", async () => {
  state({});
  rmSync(argvLog, { force: true });
  await assert.rejects(chatGptExecutor({ enabled: true, ...cli }, accepted).run(context().ctx), /needs sign-in/);
  state({ models: ["openai/fixture-model"], auth: "OpenAI api" });
  await assert.rejects(chatGptExecutor({ enabled: true, ...cli }, accepted).run(context().ctx), /API key/);
  assert.ok(!calls().some((c) => c.args[0] === "run"));
});
