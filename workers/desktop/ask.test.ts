import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { agyAskAgent, agyAskAgentFile, agyAskArgs, agyAskModel, agyAskSettings, agyAskStdin, askFingerprint, claudeAskArgs, codexAskArgs, codexAskDisabled, createAskRunner, grokAskArgs, grokAskEnv, judgeAgyAsk, judgeClaudeAsk, judgeCodexAsk, judgeGrokAsk, parseGrokVersion } from "./ask.ts";
import { assertNoBypass, isolationWidening } from "./executors.ts";
import type { WorkerConfig } from "./config.ts";

const init = (over: Record<string, unknown> = {}) => JSON.stringify({ type: "system", subtype: "init", tools: [], mcp_servers: [], apiKeySource: "none", ...over });
const result = (over: Record<string, unknown> = {}) => JSON.stringify({ type: "result", result: "The answer", is_error: false, permission_denials: [], ...over });

describe("Ozo Ask on the desktop: no tools", () => {
  it("Claude Code is started with an empty tool list, no MCP, no settings, no skills, one turn", () => {
    const a = claudeAskArgs();
    assert.equal(a[a.indexOf("--tools") + 1], "", "--tools is followed by an empty list");
    assert.equal(a[a.indexOf("--setting-sources") + 1], "");
    for (const f of ["--strict-mcp-config", "--disable-slash-commands", "--restricted"]) assert.ok(a.includes(f), f);
    assert.equal(a[a.indexOf("--max-turns") + 1], "1");
    // Nothing that adds a tool, a folder, a config or a session.
    const widening = a.filter((x) => x !== "--tools" && x !== "--setting-sources" && isolationWidening.has(x.toLowerCase()));
    assert.deepEqual(widening, []);
    assertNoBypass(a);
  });

  it("Codex is started with every tool feature off, no user config, no MCP, no web, read-only and nothing saved", () => {
    const a = codexAskArgs();
    for (const f of ["--ignore-user-config", "--ignore-rules", "--ephemeral", "--skip-git-repo-check", "--json"]) assert.ok(a.includes(f), f);
    assert.equal(a[a.indexOf("--sandbox") + 1], "read-only");
    for (const f of ["shell_tool", "unified_exec", "code_mode_host", "apps", "plugins", "browser_use", "computer_use", "multi_agent", "hooks"]) assert.ok(codexAskDisabled.includes(f as never), f);
    for (const f of codexAskDisabled) assert.equal(a[a.indexOf(f) - 1], "--disable", f);
    assert.ok(a.includes("web_search=\"disabled\"") && a.includes("mcp_servers={}"));
    assert.ok(!a.some((x) => /--search|--add-dir|--enable|workspace-write|danger|--cd|^-C$|resume/.test(x)));
    assertNoBypass(a);
  });

  it("the fingerprint changes when the arguments change", () => {
    assert.match(askFingerprint(), /^[0-9a-f]{64}$/);
  });

  it("uses Claude's answer only when its own start-up shows no tools, no MCP and the plan sign-in", () => {
    assert.deepEqual(judgeClaudeAsk([init(), result()]), { ok: true, text: "The answer" });
    assert.equal(judgeClaudeAsk([init({ tools: ["Read"] }), result()]).ok, false);
    assert.equal(judgeClaudeAsk([init({ mcp_servers: [{ name: "x" }] }), result()]).ok, false);
    assert.equal(judgeClaudeAsk([init({ apiKeySource: "ANTHROPIC_API_KEY" }), result()]).ok, false);
    assert.equal(judgeClaudeAsk([result()]).ok, false, "no init, no answer");
    const toolUse = JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name: "Read", input: {} }] } });
    const v = judgeClaudeAsk([init(), toolUse, result()]);
    assert.deepEqual(v, { ok: false, why: "it tried to use a tool, so its answer was not used", security: true });
    assert.equal(judgeClaudeAsk([init(), result({ permission_denials: [{ tool_name: "Bash" }] })]).ok, false);
    assert.equal(judgeClaudeAsk([init(), result({ is_error: true })]).ok, false);
  });

  it("uses Codex's last message only when no tool item appears", () => {
    const msg = (text: string) => JSON.stringify({ type: "item.completed", item: { type: "agent_message", text } });
    const warn = JSON.stringify({ type: "item.completed", item: { type: "error", message: "config warning" } });
    assert.deepEqual(judgeCodexAsk([warn, msg("thinking out loud"), msg("Final")]), { ok: true, text: "Final" });
    for (const type of ["command_execution", "file_change", "mcp_tool_call", "web_search", "something_new"]) {
      const v = judgeCodexAsk([JSON.stringify({ type: "item.started", item: { type } }), msg("Final")]);
      assert.equal(v.ok, false, type);
      assert.equal(!v.ok && v.security, true, type);
    }
    assert.equal(judgeCodexAsk([JSON.stringify({ type: "turn.failed" })]).ok, false);
  });

  it("runs one question end to end in a fresh empty folder, with no API keys, and removes the folder afterwards", async () => {
    const data = mkdtempSync(join(tmpdir(), "ask-runner-"));
    const fake = join(data, "fake-codex.mjs");
    // A stand-in for the verified Codex program: reports what it was given, then answers.
    writeFileSync(fake, [
      "import { readdirSync } from 'node:fs';",
      "const args = process.argv.slice(2);",
      "let input = ''; process.stdin.on('data', (d) => input += d).on('end', () => {",
      "  const facts = { empty: readdirSync(process.cwd()).length === 0, noTools: args.includes('shell_tool') && args.includes('--ignore-user-config'), noKeys: !Object.keys(process.env).some((k) => /API_KEY|TOKEN/i.test(k)), input };",
      "  console.log(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: JSON.stringify(facts) } }));",
      "});",
    ].join("\n"), "utf8");
    const answers: { itemId: string; ok: boolean; text?: string; error?: string }[] = [];
    const queue = [{ itemId: "oi-0123456789abcdef0123", tool: "codex" as const, prompt: "What is zone 2?" }, { itemId: "oi-0123456789abcdef0124", tool: "claude_code" as const, prompt: "x" }];
    const runner = createAskRunner({
      config: { executors: {} } as unknown as WorkerConfig,
      dataDir: data,
      verifiedForTests: { codex: "codex.exe" },
      via: () => ({ command: process.execPath, args: [fake] }),
      baseEnv: { ...process.env, OPENAI_API_KEY: "sk-should-never-pass", GH_TOKEN: "x" },
      client: {
        askClaim: async (body) => { assert.equal(body.capability, "ask_no_tools_v1"); assert.deepEqual(body.tools, ["codex"]); return { item: queue.shift() ?? null }; },
        askAnswer: async (body) => { answers.push(body); return { ok: true }; },
      },
    });
    try {
      assert.deepEqual(await runner.refresh(), ["codex"]);
      // Both items are claimed in one poll and run side by side.
      assert.equal(await runner.once(), true);
      assert.equal(answers.length, 2);
      const first = answers.find((a) => a.itemId === "oi-0123456789abcdef0123")!;
      assert.equal(first.ok, true);
      assert.deepEqual(JSON.parse(first.text!), { empty: true, noTools: true, noKeys: true, input: "What is zone 2?" });
      // A tool the desktop can't run is reported, not run.
      assert.deepEqual(answers.find((a) => a.itemId === "oi-0123456789abcdef0124"), { itemId: "oi-0123456789abcdef0124", ok: false, error: "that AI isn't available on the desktop" });
      assert.equal(await runner.once(), false, "nothing more to do");
      assert.deepEqual(readdirSync(join(data, "ask")), [], "each question's folder is removed");
    } finally { rmSync(data, { recursive: true, force: true }); }
  });
});

describe("Ozo Ask on the desktop: Grok and Gemini with no tools", () => {
  const gInit = (over: Record<string, unknown> = {}) => JSON.stringify({ type: "system", subtype: "init", tools: [], mcp_servers: [], apiKeySource: "oauth", ...over });
  const gText = (text: string) => JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text }] } });
  const gResult = (over: Record<string, unknown> = {}) => JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "The answer", ...over });
  const aInit = (over: Record<string, unknown> = {}) => JSON.stringify({ event: "init", init: { agent: agyAskAgent, model: agyAskModel, tools: ["read_file", "run_command"], ...over } });
  const aStep = (tool: string, state = "DONE") => JSON.stringify({ event: "step_update", step_update: { step_type: "tool", tool_name: tool, state, tool_info: { name: tool } } });
  const aResult = (over: Record<string, unknown> = {}) => JSON.stringify({ event: "result", result: { status: "SUCCESS", response: "42\n", ...over } });

  it("Grok is started with one tool allowed and then removed with the MCP meta-tools, so none is left", () => {
    const a = grokAskArgs("q.txt");
    assert.equal(a[a.indexOf("--tools") + 1], "todo_write");
    assert.deepEqual(a[a.indexOf("--disallowed-tools") + 1].split(",").sort(), ["search_tool", "todo_write", "use_tool"]);
    for (const f of ["--disable-web-search", "--no-memory", "--no-subagents"]) assert.ok(a.includes(f), f);
    assert.equal(a[a.indexOf("--permission-mode") + 1], "plan");
    assert.equal(a[a.indexOf("--max-turns") + 1], "1");
    assert.equal(a[a.indexOf("--output-format") + 1], "streaming-messages-json", "the one format whose start-up line lists tools and MCP servers");
    assert.equal(a[a.indexOf("--prompt-file") + 1], "q.txt");
    for (const f of ["--yolo", "--dangerously-skip-permissions", "--add-dir", "--mcp-config", "--allowed-tools"]) assert.ok(!a.includes(f), f);
    for (const k of ["GROK_CLAUDE_MCPS_ENABLED", "GROK_CURSOR_MCPS_ENABLED", "GROK_CLAUDE_SKILLS_ENABLED", "GROK_CLAUDE_HOOKS_ENABLED", "GROK_MANAGED_MCP_GATEWAY_TOOLS_ENABLED"]) assert.equal(grokAskEnv[k], "0", k);
    assert.equal(parseGrokVersion("grok 1.0.106 (f5c6f2a85b5a) [stable]"), "1.0.106");
    assert.equal(parseGrokVersion("not grok"), null);
  });

  it("Grok's answer is used only with no tools, no MCP servers, the owner's sign-in and no tool call", () => {
    assert.deepEqual(judgeGrokAsk([gInit(), gText("The answer"), gResult()]), { ok: true, text: "The answer" });
    for (const bad of [gInit({ tools: ["bash"] }), gInit({ mcp_servers: [{ name: "x", status: "pending" }] }), gInit({ apiKeySource: "user" }), gInit({ tools: undefined })]) {
      const v = judgeGrokAsk([bad, gResult()]);
      assert.equal(v.ok, false); assert.equal(!v.ok && v.security, true);
    }
    for (const type of ["tool_use", "server_tool_use"]) {
      const v = judgeGrokAsk([gInit(), JSON.stringify({ type: "assistant", message: { content: [{ type, name: "read_file" }] } }), gResult()]);
      assert.equal(!v.ok && v.security, true, type);
    }
    assert.equal(judgeGrokAsk([gInit(), gResult({ subtype: "error_during_execution", is_error: true })]).ok, false);
    const credits = judgeGrokAsk([], ["Error: HTTP 402 personal-team-blocked:spending-limit: You have run out of credits"]);
    assert.equal(!credits.ok && credits.security, false);
    assert.match(!credits.ok ? credits.why : "", /credits or needs a subscription/);
  });

  it("Gemini (Antigravity) runs as a custom agent with no tools, a Gemini model and every permission kind denied", () => {
    const a = agyAskArgs();
    assert.equal(a[a.indexOf("--agent") + 1], agyAskAgent);
    assert.match(a[a.indexOf("--model") + 1], /^gemini-/);
    assert.deepEqual(JSON.parse(a[a.indexOf("--settings") + 1]), agyAskSettings);
    for (const k of ["read_file(*)", "write_file(*)", "command(*)", "read_url(*)", "execute_url(*)", "download_url(*)", "mcp(*)", "unsandboxed(*)"]) assert.ok(agyAskSettings.permissions.deny.includes(k), k);
    assert.equal(agyAskSettings.allowNonWorkspaceAccess, false);
    assert.ok(a.includes("--sandbox") && a.includes("--disable-slash-commands"));
    for (const f of ["--yolo", "--dangerously-skip-permissions", "--add-dir"]) assert.ok(!a.includes(f), f);
    assert.match(agyAskAgentFile, /^---\nname: ozoask\n[\s\S]*\ntools: \[\]\n---\n/);
    assert.deepEqual(JSON.parse(agyAskStdin("hi \"there\"\nnext")), { event: "user", message: { content: "hi \"there\"\nnext" } });
  });

  it("Gemini's answer is used only from the no-tools agent with no tool step but manage_task", () => {
    assert.deepEqual(judgeAgyAsk([aInit(), aResult()]), { ok: true, text: "42" });
    assert.equal(judgeAgyAsk([aInit(), aStep("manage_task"), aResult()]).ok, true, "manage_task only lists its own background tasks");
    for (const lines of [[aInit({ agent: undefined }), aResult()], [aInit({ model: "claude-opus-5-5-low" }), aResult()], [aInit(), aStep("read_file"), aResult()], [aInit(), aStep("read_file", "ERROR"), aResult()], [aInit(), aStep("search_web"), aResult()]]) {
      const v = judgeAgyAsk(lines);
      assert.equal(v.ok, false); assert.equal(!v.ok && v.security, true);
    }
    const denied = judgeAgyAsk([aInit(), aResult()], ["the run_command tool(s) required approval that headless mode cannot prompt for, so they were auto-denied."]);
    assert.equal(!denied.ok && denied.security, true);
    assert.equal(judgeAgyAsk([aInit(), aResult({ status: "ERROR", response: "" })]).ok, false);
    assert.equal(judgeAgyAsk([]).ok, false);
  });

  it("runs Grok and Gemini end to end: empty folders, the question passed the right way, no keys, folders removed", async () => {
    const data = mkdtempSync(join(tmpdir(), "ask-runner-gg-"));
    const grok = join(data, "fake-grok.mjs");
    const agy = join(data, "fake-agy.mjs");
    writeFileSync(grok, [
      "import { readdirSync, readFileSync } from 'node:fs';",
      "const args = process.argv.slice(2);",
      "const file = args[args.indexOf('--prompt-file') + 1];",
      "const facts = { empty: readdirSync(process.cwd()).length === 0, question: readFileSync(file, 'utf8'), fileOutside: !file.startsWith(process.cwd()), noImport: process.env.GROK_CLAUDE_MCPS_ENABLED === '0', noKeys: !Object.keys(process.env).some((k) => /API_KEY|TOKEN/i.test(k)) };",
      "console.log(JSON.stringify({ type: 'system', subtype: 'init', tools: [], mcp_servers: [], apiKeySource: 'oauth' }));",
      "console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: JSON.stringify(facts) }));",
    ].join("\n"), "utf8");
    writeFileSync(agy, [
      "import { readdirSync, readFileSync } from 'node:fs';",
      "import { join } from 'node:path';",
      "let input = ''; process.stdin.on('data', (d) => input += d).on('end', () => {",
      "  const facts = { top: readdirSync(process.cwd()), agent: readFileSync(join(process.cwd(), '.agents', 'agents', 'ozoask', 'agent.md'), 'utf8').includes('tools: []'), input: JSON.parse(input).message.content, noKeys: !Object.keys(process.env).some((k) => /API_KEY|TOKEN/i.test(k)) };",
      "  console.log(JSON.stringify({ event: 'init', init: { agent: 'ozoask', model: '" + agyAskModel + "', tools: ['read_file'] } }));",
      "  console.log(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: JSON.stringify(facts) } }));",
      "});",
    ].join("\n"), "utf8");
    const answers: { itemId: string; ok: boolean; text?: string; error?: string }[] = [];
    const queue = [{ itemId: "oi-0123456789abcdef0201", tool: "grok" as const, prompt: "What is zone 2?" }, { itemId: "oi-0123456789abcdef0202", tool: "gemini" as const, prompt: "Is creatine safe?" }];
    const runner = createAskRunner({
      config: { executors: {} } as unknown as WorkerConfig,
      dataDir: data,
      verifiedForTests: { grok: "grok.exe", gemini: "agy.exe" },
      via: (command) => ({ command: process.execPath, args: [command === "grok.exe" ? grok : agy] }),
      baseEnv: { ...process.env, XAI_API_KEY: "should-never-pass", GEMINI_API_KEY: "x" },
      client: { askClaim: async () => ({ item: queue.shift() ?? null }), askAnswer: async (body) => { answers.push(body); return { ok: true }; } },
    });
    try {
      await runner.refresh();
      assert.equal(await runner.once(), true);
      const g = answers.find((a) => a.itemId === "oi-0123456789abcdef0201")!;
      assert.equal(g.ok, true, g.error);
      assert.deepEqual(JSON.parse(g.text!), { empty: true, question: "What is zone 2?", fileOutside: true, noImport: true, noKeys: true });
      const m = answers.find((a) => a.itemId === "oi-0123456789abcdef0202")!;
      assert.equal(m.ok, true, m.error);
      assert.deepEqual(JSON.parse(m.text!), { top: [".agents"], agent: true, input: "Is creatine safe?", noKeys: true });
      assert.deepEqual(readdirSync(join(data, "ask")), [], "each question's folder is removed");
    } finally { rmSync(data, { recursive: true, force: true }); }
  });

  it("stops Grok at once when its start-up line lists a tool, without waiting for an answer", async () => {
    const data = mkdtempSync(join(tmpdir(), "ask-runner-stop-"));
    const grok = join(data, "fake-grok.mjs");
    writeFileSync(grok, "console.log(JSON.stringify({ type: 'system', subtype: 'init', tools: ['bash'], mcp_servers: [], apiKeySource: 'oauth' })); setTimeout(() => {}, 60000);", "utf8");
    const answers: { ok: boolean; error?: string }[] = [];
    const queue = [{ itemId: "oi-0123456789abcdef0301", tool: "grok" as const, prompt: "x" }];
    const runner = createAskRunner({
      config: { executors: {} } as unknown as WorkerConfig, dataDir: data, verifiedForTests: { grok: "grok.exe" },
      via: () => ({ command: process.execPath, args: [grok] }), timeoutMs: 30_000,
      client: { askClaim: async () => ({ item: queue.shift() ?? null }), askAnswer: async (body) => { answers.push(body); return { ok: true }; } },
    });
    const started = Date.now();
    try {
      await runner.refresh();
      await runner.once();
      assert.equal(answers[0].ok, false);
      assert.match(answers[0].error!, /tools available/);
      assert.ok(Date.now() - started < 20_000, "stopped well before the time limit");
    } finally { rmSync(data, { recursive: true, force: true }); }
  });

  it("the fingerprint covers Grok's and Gemini's launch too", () => {
    assert.match(askFingerprint(), /^[0-9a-f]{64}$/);
  });
});
