import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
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
  return createHash("sha256").update(JSON.stringify({ capability: "ask_no_tools_v1", claude: claudeAskArgs(), codex: codexAskArgs() })).digest("hex");
}

export type AskVerdict = { ok: true; text: string } | { ok: false; why: string; security: boolean };
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});
const parse = (line: string): Record<string, unknown> | null => { try { const v = JSON.parse(line) as unknown; return v && typeof v === "object" ? (v as Record<string, unknown>) : null; } catch { return null; } };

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

export const supportedAskCodexVersions = ["0.174.0"] as const;
const same = (a: string, b: string) => (process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b);
const inside = (parent: string, child: string) => { const rel = relative(parent, child); return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel) && !same(parent, child); };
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
  let verified: { claude_code?: string; codex?: string } = {};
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
    verified = next;
    return tools();
  }
  const tools = (): AskTool[] => (Object.keys(verified) as AskTool[]);

  async function run(tool: AskTool, prompt: string): Promise<AskVerdict> {
    const exe = verified[tool];
    if (!exe) return { ok: false, why: "that AI isn't available on the desktop", security: false };
    const dir = mkdtempSync(join(base, "q-"));
    try {
      const lines: string[] = [];
      const t = wrap(exe, tool === "claude_code" ? claudeAskArgs() : codexAskArgs());
      let refusedCalls = 0;
      const r = await runProcess({ command: t.command, args: t.args, cwd: dir, env: env(dir), stdin: prompt, timeoutMs: deps.timeoutMs ?? 4 * 60_000, maxStdoutChars: 4_000_000, onLine: (line, stream) => {
        if (stream === "stdout") lines.push(line);
        else if (codexRefusedCall.test(line)) refusedCalls++;
      } });
      // Codex still declares a few internal functions (see docs/OZO-ASK.md); with its code-mode host off a call to one fails
      // closed in Codex's own router, which logs it on stderr. Nothing ran, so the answer stands, but the attempt is recorded.
      if (refusedCalls) say(`Security: Ask: Codex tried ${refusedCalls} tool call(s) and Codex refused them (its tools are off); nothing ran`);
      if (r.killed === "timeout") return { ok: false, why: "it took too long to answer", security: false };
      const verdict = tool === "claude_code" ? judgeClaudeAsk(lines) : judgeCodexAsk(lines);
      // A tool showing up is refused whatever the exit code; otherwise a failed exit is a failure.
      if (!verdict.ok || r.code === 0) return verdict;
      return { ok: false, why: `${tool === "claude_code" ? "Claude Code" : "Codex"} stopped with an error`, security: false };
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
        const reply = await deps.client.askClaim({ tools: available, capability: "ask_no_tools_v1" });
        if (!reply.item) return false;
        const { itemId, tool, prompt } = reply.item;
        if (!available.includes(tool)) { await deps.client.askAnswer({ itemId, ok: false, error: "that AI isn't available on the desktop" }); return true; }
        say(`Ask ${itemId}: asking ${tool} (no tools)`);
        const verdict = await run(tool, prompt);
        if (!verdict.ok && verdict.security) say(`Security: Ask ${itemId}: ${tool}: ${verdict.why}`);
        await deps.client.askAnswer(verdict.ok ? { itemId, ok: true, text: verdict.text.slice(0, askLimits.answer) } : { itemId, ok: false, error: verdict.why });
        say(`Ask ${itemId}: ${verdict.ok ? "answered" : `not answered (${verdict.why})`}`);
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
