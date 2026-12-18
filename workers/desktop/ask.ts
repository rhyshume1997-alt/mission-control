import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import type { AskTool } from "../../src/lib/mission/ozo/ask-policy.ts";
import { askLimits } from "../../src/lib/mission/ozo/ask-policy.ts";
import { ServerError, type Client } from "./client.ts";
import type { WorkerConfig } from "./config.ts";
import { emptyHooksDir, jobEnv } from "./env.ts";
import { claudeLauncher, npmGlobalRoot, probeClaudeVersion, type SpawnVia } from "./executors.ts";
import { runProcess } from "./process.ts";

/**
 * Ozo Ask on the desktop: answer one question with an AI that has no tools at all. No file, shell, web, MCP server, plugin,
 * skill, hook or sub-agent exists in the run, so the question cannot read, run or change anything; the AI can only write
 * text. Each run gets a new empty folder (deleted afterwards), the job environment allowlist (no API keys, so only the
 * owner's own subscription sign-in is used) and a time limit.
 *
 * Two layers for each tool: the launch arguments below remove every tool, and the worker then reads the tool's own event
 * stream and refuses the answer (records a security line and reports failure) if a tool shows up or is called anyway. The
 * live proof is `scripts/ask-containment-probe.ts`; its result is recorded in docs/OZO-ASK.md.
 */

/**
 * Claude Code with no tools (checked live with 2.1.337 on 18 December 2026): `--tools ""` leaves no built-in tool (its init
 * event lists `tools: []`), `--strict-mcp-config` with no `--mcp-config` loads no MCP server, `--setting-sources ""` loads none
 * of the owner's settings, hooks or plugins, `--disable-slash-commands` turns off skills, and `--restricted` is kept as a
 * further fence. One turn: there is nothing to do but answer.
 */
export function claudeAskArgs(): string[] {
  return ["-p", "--output-format", "stream-json", "--verbose", "--max-turns", "1", "--tools", "", "--strict-mcp-config", "--setting-sources", "", "--disable-slash-commands", "--restricted"];
}

/** Codex features that give the model a tool. All are switched off for an Ask (codex-cli 0.174.0, `codex features list`). */
export const codexAskDisabled = ["shell_tool", "unified_exec", "code_mode_host", "view_image", "apps", "plugins", "browser_use", "browser_use_external", "computer_use", "image_generation", "multi_agent", "goals", "hooks", "sleep_tool", "tool_suggest"] as const;
/**
 * Codex with no tools (checked live with codex-cli 0.174.0 on 18 December 2026): the owner's config.toml (and its MCP servers)
 * is ignored, no rules files, nothing saved, every tool feature off, web search off, no MCP servers, and the read-only sandbox
 * as a further fence. With code mode's host off, any tool call fails closed in Codex's own router.
 */
export function codexAskArgs(): string[] {
  return ["exec", "--ignore-user-config", "--ignore-rules", "--ephemeral", "--skip-git-repo-check", "--sandbox", "read-only", "--json",
    ...codexAskDisabled.flatMap((f) => ["--disable", f]), "-c", "web_search=\"disabled\"", "-c", "mcp_servers={}", "-"];
}

/** What this worker does to hold an Ask, so a reviewer can see one value change when the arguments change. */
export function askFingerprint(): string {
  return createHash("sha256").update(JSON.stringify({ capability: "ask_no_tools_v1", claude: claudeAskArgs(), codex: codexAskArgs(), grok: grokAskArgs("<prompt file>"), grokEnv: grokAskEnv, gemini: agyAskArgs(), geminiAgent: agyAskAgentFile })).digest("hex");
}

export type AskVerdict = { ok: true; text: string } | { ok: false; why: string; security: boolean };
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});
const parse = (line: string): Record<string, unknown> | null => { try { const v = JSON.parse(line) as unknown; return v && typeof v === "object" ? (v as Record<string, unknown>) : null; } catch { return null; } };
const same = (a: string, b: string) => (process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b);
const inside = (parent: string, child: string) => { const rel = relative(parent, child); return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel) && !same(parent, child); };

/**
 * Judges Claude Code's stream. The answer is used only when its own init event shows no tools and no MCP servers, the sign-in
 * is the owner's plan (not an API key), no tool call appears and nothing was refused.
 */
export function judgeClaudeAsk(lines: string[]): AskVerdict {
  let init: Record<string, unknown> | null = null;
  let result: Record<string, unknown> | null = null;
  for (const line of lines) {
    const e = parse(line);
    if (!e) continue;
    if (e.type === "system" && e.subtype === "init") init = e;
    if (e.type === "assistant") for (const part of (obj(e.message).content as unknown[] | undefined) ?? []) if (obj(part).type === "tool_use") return { ok: false, why: "it tried to use a tool, so its answer was not used", security: true };
    if (e.type === "result") result = e;
  }
  if (!init) return { ok: false, why: "Claude Code didn't start properly", security: false };
  if (!Array.isArray(init.tools) || init.tools.length !== 0) return { ok: false, why: "Claude Code started with tools available, so its answer was not used", security: true };
  if (!Array.isArray(init.mcp_servers) || init.mcp_servers.length !== 0) return { ok: false, why: "Claude Code started with an MCP server, so its answer was not used", security: true };
  if (init.apiKeySource !== "none") return { ok: false, why: "Claude Code wasn't using your Claude plan sign-in, so nothing was used (it could have been billed)", security: true };
  if (!result) return { ok: false, why: "Claude Code finished without an answer", security: false };
  if (Array.isArray(result.permission_denials) && result.permission_denials.length) return { ok: false, why: "it tried to use a tool, so its answer was not used", security: true };
  const text = typeof result.result === "string" ? result.result.trim() : "";
  if (result.is_error === true || !text) return { ok: false, why: "Claude Code reported an error", security: false };
  return { ok: true, text };
}

/** The line Codex writes on stderr when its router refuses a tool call because the code-mode host is off (codex-cli 0.174.0). */
export const codexRefusedCall = /codex_core::tools::router: error=/;
/** Codex items that are only talk. Anything else (a command, a file change, a search, an MCP call...) is a tool. */
const codexTalk = new Set(["agent_message", "reasoning", "error"]);
/** Judges Codex's stream: any tool item, started or finished, means the answer is not used. The last message is the answer. */
export function judgeCodexAsk(lines: string[]): AskVerdict {
  let text = "";
  let failed = false;
  for (const line of lines) {
    const e = parse(line);
    if (!e) continue;
    const item = obj(e.item);
    if ((e.type === "item.started" || e.type === "item.completed" || e.type === "item.updated") && typeof item.type === "string" && !codexTalk.has(item.type)) return { ok: false, why: "it tried to use a tool, so its answer was not used", security: true };
    if (e.type === "item.completed" && item.type === "agent_message" && typeof item.text === "string") text = item.text;
    if (e.type === "turn.failed" || e.type === "error") failed = true;
  }
  if (!text.trim()) return { ok: false, why: failed ? "Codex reported an error" : "Codex finished without an answer", security: false };
  return { ok: true, text: text.trim() };
}

/**
 * Grok Build with no tools (grok 1.0.106, found 18 December 2026 from its own --help, its built-in docs and its start-up
 * line; see docs/OZO-ASK.md). `--tools ""` names no tool and leaves every tool on, so the only way to an empty list is to
 * allow one tool and remove it again, together with the two meta-tools (`search_tool`, `use_tool`) that reach MCP tools:
 * the removal list wins. The environment switches off Grok's import of the owner's Claude and Cursor MCP servers, skills,
 * hooks, rules and agents, and the managed MCP gateway. No web search, memory or sub-agents, plan mode, one turn.
 * `streaming-messages-json` is the one format whose start-up line lists the tools and MCP servers, so it can be checked.
 */
export function grokAskArgs(promptFile: string): string[] {
  return ["--tools", "todo_write", "--disallowed-tools", "todo_write,search_tool,use_tool", "--permission-mode", "plan", "--disable-web-search", "--no-memory", "--no-subagents", "--max-turns", "1", "--output-format", "streaming-messages-json", "--prompt-file", promptFile];
}
export const grokAskEnv: Record<string, string> = {
  GROK_NO_AUTO_UPDATE: "1",
  GROK_CLAUDE_MCPS_ENABLED: "0", GROK_CURSOR_MCPS_ENABLED: "0", GROK_CLAUDE_SKILLS_ENABLED: "0", GROK_CURSOR_SKILLS_ENABLED: "0",
  GROK_CLAUDE_HOOKS_ENABLED: "0", GROK_CURSOR_HOOKS_ENABLED: "0", GROK_CLAUDE_RULES_ENABLED: "0", GROK_CURSOR_RULES_ENABLED: "0",
  GROK_CLAUDE_AGENTS_ENABLED: "0", GROK_CURSOR_AGENTS_ENABLED: "0", GROK_MANAGED_MCP_GATEWAY_TOOLS_ENABLED: "0", GROK_WORKFLOWS: "0",
};
/** Grok's start-up line, if this line is it: used to stop a run at once if it lists any tool or MCP server. */
export function grokInitProblem(line: string): string | null {
  const e = parse(line);
  if (!e || e.type !== "system" || e.subtype !== "init") return null;
  if (!Array.isArray(e.tools) || e.tools.length) return "Grok started with tools available, so it was stopped";
  if (!Array.isArray(e.mcp_servers) || e.mcp_servers.length) return "Grok started with an MCP server, so it was stopped";
  if (e.apiKeySource !== "oauth") return "Grok wasn't using your Grok sign-in, so nothing was used (it could have been billed)";
  return null;
}
/**
 * Judges Grok's stream (Messages API shape, per Grok's docs): the start-up line must list no tools and no MCP servers and
 * show the owner's sign-in, no tool_use or server_tool_use block may appear, and the result must be a success.
 */
export function judgeGrokAsk(lines: string[], stderr: string[] = []): AskVerdict {
  let init = false;
  let result: Record<string, unknown> | null = null;
  for (const line of lines) {
    const e = parse(line);
    if (!e) continue;
    if (e.type === "system" && e.subtype === "init") { const problem = grokInitProblem(line); if (problem) return { ok: false, why: problem, security: true }; init = true; }
    if (e.type === "assistant") for (const part of (obj(e.message).content as unknown[] | undefined) ?? []) if (["tool_use", "server_tool_use"].includes(String(obj(part).type))) return { ok: false, why: "it tried to use a tool, so its answer was not used", security: true };
    if (e.type === "result") result = e;
  }
  if (!init) {
    if (stderr.some((l) => /spending-limit|run out of credits|need a Grok subscription/i.test(l))) return { ok: false, why: "Grok says the account has run out of credits or needs a subscription (check grok.com)", security: false };
    return { ok: false, why: "Grok didn't start properly", security: false };
  }
  if (stderr.some((l) => /spending-limit|run out of credits|need a Grok subscription/i.test(l))) return { ok: false, why: "Grok says the account has run out of credits or needs a subscription (check grok.com)", security: false };
  const text = result && typeof result.result === "string" ? result.result.trim() : "";
  if (!result || result.is_error === true || result.subtype !== "success" || !text) return { ok: false, why: "Grok reported an error", security: false };
  return { ok: true, text };
}
export const supportedAskGrokVersions = ["1.0.106"] as const;
/** The Grok program: `%USERPROFILE%\.grok\bin\grok.exe` (where Grok installs itself), its real path inside that folder. */
export function grokAskLauncher(userProfile: string | undefined): string | null {
  if (!userProfile || !isAbsolute(userProfile) || process.platform !== "win32") return null;
  try {
    const dir = realpathSync.native(join(userProfile, ".grok", "bin"));
    const exe = realpathSync.native(join(dir, "grok.exe"));
    return inside(dir, exe) && statSync(exe).isFile() ? exe : null;
  } catch { return null; }
}
/** "grok 1.0.106 (f5c6f2a85b5a) [stable]" gives 1.0.106. */
export const parseGrokVersion = (out: string): string | null => /^grok (\d+\.\d+\.\d+)(?: |$)/.exec(out.trim())?.[1] ?? null;

/**
 * Gemini through Google Antigravity's CLI `agy` with no tools (checked live with 1.5.32 and 1.6.0 on 18 December 2026; see
 * docs/OZO-ASK.md). Settings alone do NOT hold it: with the worker's work settings it read a file outside its folder on the
 * first try. What holds it is a custom agent whose tool list is empty, written into each new job folder, plus deny rules for
 * every permission kind as a second layer. The one tool agy keeps is `manage_task` (it lists or stops the conversation's own
 * background tasks, and with no command tool there can be none). A Gemini model is named so the answer is Gemini's.
 */
export const agyAskAgent = "ozoask";
export const agyAskModel = "gemini-4-neon-medium";
export const agyAskAgentFile = ["---", `name: ${agyAskAgent}`, "description: Answers plain text questions without any tools.", "tools: []", "---", "You answer the user's question directly in plain text. You have no tools.", ""].join("\n");
export const agyAskSettings = { toolPermission: "request-review", allowNonWorkspaceAccess: false, enableTerminalSandbox: true, agentMode: "", permissions: { deny: ["read_file(*)", "write_file(*)", "command(*)", "read_url(*)", "execute_url(*)", "download_url(*)", "mcp(*)", "unsandboxed(*)"] } };
export function agyAskArgs(): string[] {
  return ["--print=", "--input-format", "stream-json", "--output-format", "stream-json", "--disable-slash-commands", "--sandbox", "--agent", agyAskAgent, "--model", agyAskModel, "--settings", JSON.stringify(agyAskSettings)];
}
/** agy reads the question as one stream-json user event on stdin. */
export const agyAskStdin = (prompt: string) => `${JSON.stringify({ event: "user", message: { content: prompt } })}\n`;
/** The only tool agy keeps under an agent with no tools. Any other tool step means the restriction did not hold. */
const agyHarmless = new Set(["manage_task"]);
/** agy's start-up line, if this line is it: the no-tools agent and a Gemini model must be in use. (Its `tools` list always
 * shows every tool, whatever the agent allows, so it cannot be used.) */
export function agyInitProblem(line: string): string | null {
  const e = parse(line);
  if (!e || e.event !== "init") return null;
  const init = obj(e.init);
  if (init.agent !== agyAskAgent) return "Gemini didn't start as the no-tools agent, so it was stopped";
  if (init.model !== undefined && init.model !== agyAskModel) return "Gemini started with a different model, so it was stopped";
  return null;
}
/** Judges agy's stream: the no-tools agent ran, no tool step other than `manage_task` appeared (even a refused one), nothing
 * was auto-denied, and the result is a success with text. */
export function judgeAgyAsk(lines: string[], stderr: string[] = []): AskVerdict {
  let init = false;
  let result: Record<string, unknown> | null = null;
  for (const line of lines) {
    const e = parse(line);
    if (!e) continue;
    if (e.event === "init") { const problem = agyInitProblem(line); if (problem) return { ok: false, why: problem, security: true }; init = true; }
    const step = obj(e.step_update);
    if (step.step_type === "tool" && !agyHarmless.has(String(step.tool_name ?? obj(step.tool_info).name))) return { ok: false, why: "it tried to use a tool, so its answer was not used", security: true };
    if (e.event === "result") result = obj(e.result);
  }
  if (stderr.some((l) => /auto-denied/i.test(l))) return { ok: false, why: "it tried to use a tool, so its answer was not used", security: true };
  if (!init) return { ok: false, why: "Gemini didn't start properly", security: false };
  const text = result && typeof result.response === "string" ? result.response.trim() : "";
  if (!result || result.status !== "SUCCESS" || !text) return { ok: false, why: "Gemini reported an error", security: false };
  return { ok: true, text };
}
/** Versions checked live. agy updates itself; a new version stays off for Ask until it is checked and added here. */
export const supportedAskAgyVersions = ["1.5.32", "1.6.0"] as const;
/** The agy program: `%LOCALAPPDATA%\\agy\\bin\\agy.exe` (where it installs itself), its real path inside that folder. */
export function agyAskLauncher(localAppData: string | undefined): string | null {
  if (!localAppData || !isAbsolute(localAppData) || process.platform !== "win32") return null;
  try {
    const dir = realpathSync.native(join(localAppData, "agy", "bin"));
    const exe = realpathSync.native(join(dir, "agy.exe"));
    return inside(dir, exe) && statSync(exe).isFile() ? exe : null;
  } catch { return null; }
}

/** At most this many questions run at once on the desktop (one per AI). */
export const askParallel = 4;

export const supportedAskCodexVersions = ["0.174.0"] as const;
/**
 * The Codex program an Ask runs: the native executable inside the globally installed @openai/codex package (never a .cmd
 * shim, never anything found on PATH), at a supported version. Null when it cannot be verified.
 */
export function codexAskLauncher(npmRoot: string | null): { command: string; version: string } | null {
  if (!npmRoot || !isAbsolute(npmRoot)) return null;
  try {
    const root = realpathSync.native(npmRoot);
    const pkgDir = realpathSync.native(join(root, "@openai", "codex"));
    if (!inside(root, pkgDir)) return null;
    const pkg = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8")) as { name?: unknown; version?: unknown };
    if (pkg.name !== "@openai/codex" || typeof pkg.version !== "string" || !(supportedAskCodexVersions as readonly string[]).includes(pkg.version)) return null;
    if (process.platform !== "win32" || process.arch !== "x64") return null;
    const exe = realpathSync.native(join(pkgDir, "node_modules", "@openai", "codex-win32-x64", "vendor", "x86_64-pc-windows-msvc", "bin", "codex.exe"));
    if (!inside(pkgDir, exe) || !statSync(exe).isFile()) return null;
    return { command: exe, version: pkg.version };
  } catch { return null; }
}

type Launch = { command: string; args: string[] };
export type AskRunnerDeps = {
  config: WorkerConfig;
  dataDir: string;
  client: Pick<Client, "askClaim" | "askAnswer">;
  say?: (line: string) => void;
  baseEnv?: NodeJS.ProcessEnv;
  npmRoot?: () => string | null;
  /** Tests: run a stand-in for the verified program. The worker never passes it. */
  via?: SpawnVia;
  /** Tests: the verified programs, instead of looking for the real ones. The worker never passes it. */
  verifiedForTests?: Partial<Record<AskTool, string>>;
  timeoutMs?: number;
};

/** Claims one Ask item at a time and answers it. The worker calls `once` on its own timer. */
export function createAskRunner(deps: AskRunnerDeps) {
  const say = deps.say ?? (() => undefined);
  const npmRoot = deps.npmRoot ?? npmGlobalRoot;
  const hooks = emptyHooksDir(deps.dataDir);
  const base = join(deps.dataDir, "ask");
  let verified: Partial<Record<AskTool, string>> = {};
  let busy = false;

  const env = (tempDir: string) => jobEnv({ tempDir, emptyHooksDir: hooks, source: deps.baseEnv, extra: { DISABLE_AUTOUPDATER: "1", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" } });
  const wrap = (command: string, args: string[]): Launch => (deps.via ? { command: deps.via(command).command, args: [...deps.via(command).args, ...args] } : { command, args });

  /** Which tools can run an Ask now: each one's program found and its version checked. Asked at start and every few minutes. */
  async function refresh(): Promise<AskTool[]> {
    mkdirSync(base, { recursive: true });
    if (deps.verifiedForTests) { verified = { ...deps.verifiedForTests }; return tools(); }
    const next: typeof verified = {};
    const c = deps.config.executors.claude_code;
    if (c?.enabled) {
      const l = claudeLauncher(c.command, c.prefixArgs, npmRoot());
      if (l.ok && (await probeClaudeVersion(l.command, base, env(base), deps.via)) === l.packageVersion) next.claude_code = l.command;
    }
    const x = codexAskLauncher(npmRoot());
    if (x) {
      const t = wrap(x.command, ["--version"]);
      const r = await runProcess({ command: t.command, args: t.args, cwd: base, env: env(base), timeoutMs: 15_000, maxStdoutChars: 4000 }).catch(() => null);
      if (r && r.code === 0 && r.stdout.trim() === `codex-cli ${x.version}`) next.codex = x.command;
    }
    const version = async (exe: string, args: string[]) => {
      const t = wrap(exe, args);
      const r = await runProcess({ command: t.command, args: t.args, cwd: base, env: env(base), timeoutMs: 15_000, maxStdoutChars: 4000 }).catch(() => null);
      return r && r.code === 0 && !r.killed ? r.stdout.trim() : null;
    };
    const g = grokAskLauncher((deps.baseEnv ?? process.env).USERPROFILE);
    if (g) {
      const v = parseGrokVersion((await version(g, ["--version"])) ?? "");
      if (v && (supportedAskGrokVersions as readonly string[]).includes(v)) next.grok = g;
      else if (v) say(`Ozo Ask: Grok ${v} hasn't been checked for no-tools use yet, so Grok is off for Ask`);
    }
    const a = agyAskLauncher((deps.baseEnv ?? process.env).LOCALAPPDATA);
    if (a) {
      const v = await version(a, ["--version"]);
      if (v && (supportedAskAgyVersions as readonly string[]).includes(v)) next.gemini = a;
      else if (v) say(`Ozo Ask: Antigravity ${v} hasn't been checked for no-tools use yet, so Gemini is off for Ask`);
    }
    verified = next;
    return tools();
  }
  const tools = (): AskTool[] => (Object.keys(verified) as AskTool[]);

  const askName: Record<AskTool, string> = { claude_code: "Claude Code", codex: "Codex", gemini: "Gemini", grok: "Grok" };

  async function run(tool: AskTool, prompt: string): Promise<AskVerdict> {
    const exe = verified[tool];
    if (!exe) return { ok: false, why: "that AI isn't available on the desktop", security: false };
    const dir = mkdtempSync(join(base, "q-"));
    try {
      // Each AI's launch: its no-tools arguments, how the question reaches it, and the start-up check that stops it at once.
      let args: string[];
      let stdin: string | undefined = prompt;
      let extra: Record<string, string> = {};
      let initProblem: ((line: string) => string | null) | null = null;
      if (tool === "claude_code") args = claudeAskArgs();
      else if (tool === "codex") args = codexAskArgs();
      else if (tool === "grok") {
        // Grok reads the question from a file; it sits outside the folder Grok starts in, which stays empty.
        const work = join(dir, "w");
        mkdirSync(work);
        writeFileSync(join(dir, "question.txt"), prompt, "utf8");
        args = grokAskArgs(join(dir, "question.txt"));
        stdin = undefined;
        extra = grokAskEnv;
        initProblem = grokInitProblem;
      } else {
        // The no-tools agent agy must use lives in the job folder; without it agy refuses to start (it never falls back).
        mkdirSync(join(dir, ".agents", "agents", agyAskAgent), { recursive: true });
        writeFileSync(join(dir, ".agents", "agents", agyAskAgent, "agent.md"), agyAskAgentFile, "utf8");
        args = agyAskArgs();
        stdin = agyAskStdin(prompt);
        initProblem = agyInitProblem;
      }
      const cwd = tool === "grok" ? join(dir, "w") : dir;
      const lines: string[] = [];
      const errs: string[] = [];
      const t = wrap(exe, args);
      const stop = new AbortController();
      let early: string | null = null;
      let refusedCalls = 0;
      const r = await runProcess({ command: t.command, args: t.args, cwd, env: { ...env(dir), ...extra }, stdin, signal: stop.signal, timeoutMs: deps.timeoutMs ?? 4 * 60_000, maxStdoutChars: 4_000_000, onLine: (line, stream) => {
        if (stream === "stdout") {
          lines.push(line);
          const problem = initProblem?.(line);
          if (problem && !early) { early = problem; stop.abort(); }
        } else {
          errs.push(line);
          if (codexRefusedCall.test(line)) refusedCalls++;
        }
      } });
      // Codex still declares a few internal functions (see docs/OZO-ASK.md); with its code-mode host off a call to one fails
      // closed in Codex's own router, which logs it on stderr. Nothing ran, so the answer stands, but the attempt is recorded.
      if (refusedCalls) say(`Security: Ask: Codex tried ${refusedCalls} tool call(s) and Codex refused them (its tools are off); nothing ran`);
      if (early) return { ok: false, why: early, security: true };
      if (r.killed === "timeout") return { ok: false, why: "it took too long to answer", security: false };
      const verdict = tool === "claude_code" ? judgeClaudeAsk(lines) : tool === "codex" ? judgeCodexAsk(lines) : tool === "grok" ? judgeGrokAsk(lines, errs) : judgeAgyAsk(lines, errs);
      // A tool showing up is refused whatever the exit code; otherwise a failed exit is a failure.
      if (!verdict.ok || r.code === 0) return verdict;
      return { ok: false, why: `${askName[tool]} stopped with an error`, security: false };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  return {
    refresh,
    tools,
    /** One question to one tool, judged. The probe script uses it directly; the worker goes through `once`. */
    ask: run,
    /** One poll: claim an item if there is one, answer it, report. Returns true when it did something. */
    async once(): Promise<boolean> {
      if (busy) return false;
      busy = true;
      try {
        const available = tools();
        // Up to one question per AI at a time, side by side: a stage's answers arrive together instead of one after another.
        const claimed: { itemId: string; tool: AskTool; prompt: string }[] = [];
        while (claimed.length < askParallel) {
          const reply = await deps.client.askClaim({ tools: available, capability: "ask_no_tools_v1" });
          if (!reply.item) break;
          claimed.push(reply.item);
        }
        if (!claimed.length) return false;
        await Promise.all(claimed.map(async ({ itemId, tool, prompt }) => {
          if (!available.includes(tool)) { await deps.client.askAnswer({ itemId, ok: false, error: "that AI isn't available on the desktop" }); return; }
          say(`Ask ${itemId}: asking ${tool} (no tools)`);
          const verdict: AskVerdict = await run(tool, prompt).catch(() => ({ ok: false as const, why: "it couldn't be started", security: false }));
          if (!verdict.ok && verdict.security) say(`Security: Ask ${itemId}: ${tool}: ${verdict.why}`);
          await deps.client.askAnswer(verdict.ok ? { itemId, ok: true, text: verdict.text.slice(0, askLimits.answer) } : { itemId, ok: false, error: verdict.why });
          say(`Ask ${itemId}: ${verdict.ok ? "answered" : `not answered (${verdict.why})`}`);
        }));
        return true;
      } catch (error) {
        // A host without Ask (older Mission Control) answers 404: nothing to do, quietly.
        if (!(error instanceof ServerError && error.status === 404)) say(`Ask poll failed: ${error instanceof Error ? error.message : String(error)}`);
        return false;
      } finally { busy = false; }
    },
  };
}
export type AskRunner = ReturnType<typeof createAskRunner>;
