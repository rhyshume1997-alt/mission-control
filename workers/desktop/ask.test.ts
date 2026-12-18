import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { askFingerprint, claudeAskArgs, codexAskArgs, codexAskDisabled, createAskRunner, judgeClaudeAsk, judgeCodexAsk } from "./ask.ts";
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
      assert.equal(await runner.once(), true);
      const first = answers.shift()!;
      assert.equal(first.ok, true);
      assert.deepEqual(JSON.parse(first.text!), { empty: true, noTools: true, noKeys: true, input: "What is zone 2?" });
      // A tool the desktop can't run is reported, not run.
      assert.equal(await runner.once(), true);
      assert.deepEqual(answers.shift(), { itemId: "oi-0123456789abcdef0124", ok: false, error: "that AI isn't available on the desktop" });
      assert.equal(await runner.once(), false, "nothing more to do");
      assert.deepEqual(readdirSync(join(data, "ask")), [], "each question's folder is removed");
    } finally { rmSync(data, { recursive: true, force: true }); }
  });
});
