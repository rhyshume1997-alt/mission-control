import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import { validSessionId, type ExecutorId, type ExecutorInfo, type Job, type Usage } from "../../src/lib/mission/workers/protocol.ts";
import { resolveInside, type WorkerConfig } from "./config.ts";
import { NotLaunched, runProcess, runQuick, type RunOptions, type RunResult } from "./process.ts";
import { resolveRenderStart, resolveRenderOther } from "../../src/lib/mission/workspace/creative.ts";
import type { CreativeRun, JobDirs } from "./workspace.ts";

/**
 * The four ways this desktop can run a job. Command-line executors run the official CLI the owner installed and signed in
 * to; nothing here signs in, stores a provider credential or passes an API key. Subscription CLIs (Claude Code, Codex) only
 * run jobs the owner started. No executor is ever given a permission-bypass flag.
 */
export class ExecError extends Error {
  retryable: boolean;
  constructor(message: string, retryable: boolean) {
    super(message);
    this.retryable = retryable;
  }
}

export type ExecContext = {
  job: Job;
  dirs: JobDirs;
  /** The job's working folder: its git worktree, or its sandbox folder. */
  cwd: string;
  env: (extra?: Record<string, string>) => Record<string, string>;
  signal: AbortSignal;
  log: (line: string) => void;
  checkpoint: (payload: Record<string, unknown>) => Promise<void>;
  /**
   * The executor reports that it refused something the agent tried, in the tool's own words (for example a read outside
   * the job's folder). The worker records a security event and a "Security: permission refused:" line in the step's log.
   * Called once per refused action, only from a signal the tool itself gives; nothing here guesses.
   */
  refused: (action: string) => void;
  /**
   * The last check with Mission Control before the tool starts (`jobs/start`). Resolves with the local time after which
   * nothing may be launched, derived from the lease Mission Control just granted; throws if Mission Control refuses.
   * Call it immediately before launching, after any other preparation, and launch nothing if it throws.
   */
  authorise: () => Promise<number>;
  /** Call as soon as the tool is running: Mission Control is asked again at once, and the job is stopped if it refuses. */
  launched: () => void;
  /**
   * False when the job's stable project folder did not exist before this job (it was deleted, or this is a different data
   * folder). Claude Code finds its sessions by working folder, so an earlier session cannot be there. Undefined when the job
   * has no stable folder.
   */
  sessionFolderExisted?: boolean;
  /** Set for creative work: the owner's project folder is the working folder, and only the dated subfolder may be written. */
  creative?: CreativeRun;
};
export type ExecResult = { output: string; usage: Usage };
export type Executor = {
  id: ExecutorId;
  info: (env: Record<string, string>, cwd: string) => Promise<ExecutorInfo>;
  run: (ctx: ExecContext) => Promise<ExecResult>;
};

/**
 * Starts a job's tool: asks Mission Control first, then spawns with nothing awaited in between. The signal and the lease
 * time are checked again inside `runProcess` immediately before spawn, and Mission Control is asked once more as soon as
 * the process exists, so a stop that raced the first answer still ends the process within one round trip.
 */
export async function launch(ctx: ExecContext, options: RunOptions & { preflight?: () => Promise<void> }): Promise<RunResult> {
  const notAfter = await ctx.authorise();
  // A last check that must pass before the spawn (for example a fresh version probe of an already validated launcher). It runs
  // after Mission Control agreed, and `runProcess` still checks the signal and the lease time immediately before spawning.
  const { preflight, ...rest } = options;
  await preflight?.();
  options = rest;
  const onSpawn = options.onSpawn;
  return runProcess({ ...options, notAfter, onSpawn: () => { ctx.launched(); onSpawn?.(); } });
}

/**
 * Continuing an earlier session. Each CLI's own flag is used (checked with each CLI's --help on 8 December 2026):
 * Claude Code `--resume <id>`, Codex `exec resume <id>`, Antigravity `--conversation <id>`, Grok `--resume <id>`.
 * Mission Control looked the id up; it is checked again here, and never reaches a command line unless it is a UUID.
 *
 * If the CLI does not accept the id (the session or its folder is gone), the job does not fail: it runs once more as a new
 * session, with the same prompt (which already carries the summary), and the log says so. "Resume: continued" is logged only
 * once the tool has really started with the earlier session; the host's chat says "Continued" from that line and nothing else.
 */
export class ResumeRejected extends Error {
  code: "rejected";
  constructor() {
    super("the tool did not accept the earlier session");
    this.code = "rejected";
  }
}
export type ResumeFailureCode = "rejected" | "folder_missing" | "unsupported" | "invalid" | "replaced";
export type ResumeWant = { id: string | null; skip: ResumeFailureCode | null };
/** The id the job asks to continue, when it is valid for this tool; otherwise null, with the reason to log. */
export function resumeWanted(job: Pick<Job, "executor" | "resumeSessionId">): ResumeWant {
  if (job.resumeSessionId === undefined) return { id: null, skip: null };
  return validSessionId(job.executor, job.resumeSessionId) ? { id: job.resumeSessionId, skip: null } : { id: null, skip: "invalid" };
}
/**
 * Runs `once` with the earlier session, and once more with none if the tool rejected it. `once` calls `started(true)` when
 * the tool has begun the earlier session, `started(false)` if it began a different one, and throws `ResumeRejected` when it
 * exited without starting any session.
 */
export async function runResumable(ctx: ExecContext, label: string, want: ResumeWant, precheck: ResumeFailureCode | null, once: (resumeId: string | null, started: (continued: boolean) => void) => Promise<ExecResult>): Promise<ExecResult> {
  const none = () => undefined;
  if (want.skip) { ctx.log(`Resume: not continued (${want.skip}). Starting a new session with the summary.`); return once(null, none); }
  if (!want.id) return once(null, none);
  if (precheck) { ctx.log(`Resume: not continued (${precheck}). Starting a new session with the summary.`); return once(null, none); }
  try {
    return await once(want.id, (continued) => ctx.log(continued ? `Resume: continued ${label} session ${want.id}` : "Resume: not continued (replaced). The tool started a different session."));
  } catch (error) {
    if (!(error instanceof ResumeRejected) || ctx.signal.aborted) throw error;
    ctx.log(`Resume: not continued (${error.code}). Starting a new session with the summary instead.`);
    return once(null, none);
  }
}

/** Flags that would remove a CLI's own safety checks. Refused wherever they appear, including in the owner's prefixArgs. */
const bypassFlags = /^--?(dangerously-skip-permissions|dangerously-bypass-approvals-and-sandbox|yolo|y|full-auto|auto|allow-dangerously-skip-permissions|always-approve)$|^(bypassPermissions|danger-full-access|yolo)$/i;
export function assertNoBypass(args: string[]): void {
  for (const a of args) {
    if (bypassFlags.test(a) || /=(bypassPermissions|danger-full-access|yolo)$/i.test(a)) throw new ExecError(`refusing to run with ${a}`, false);
    // Antigravity's approve-everything setting, wherever it appears (a flag value or a --settings object).
    if (/always-proceed/i.test(a)) throw new ExecError("refusing to run with always-proceed", false);
  }
}

/** The read-only profile: look, never touch. */
export const readOnlyClaudeTools = ["Read", "Glob", "Grep"];
const readOnlyDenied = ["Edit", "Write", "MultiEdit", "NotebookEdit", "Bash", "WebFetch", "WebSearch", "Task"];
/** The research profile: read files and the web, never change anything or run commands. */
export const researchClaudeTools = ["Read", "Glob", "Grep", "WebSearch", "WebFetch"];
const researchDenied = ["Edit", "Write", "MultiEdit", "NotebookEdit", "Bash", "Task"];
/**
 * Claude Code's tools for a job. A develop job never gets more than the worker's own list; a read-only job gets only the
 * three reading tools, and a research job those three plus web search and fetch. Neither may edit, write or run commands.
 * A job with no profile is treated as read-only.
 */
export function claudeToolPolicy(profile: Job["profile"], configured: string[] | undefined): { tools: string[]; denied: string[] } {
  if (profile === "develop") return { tools: configured ?? defaultClaudeTools, denied: [] };
  if (profile === "research") return { tools: researchClaudeTools, denied: researchDenied };
  return { tools: readOnlyClaudeTools, denied: readOnlyDenied };
}
/**
 * The isolation flags for a read-only or research Claude Code job (never develop or creative work). Found by a live test
 * on 2026-12-10 with Claude Code 2.1.337: with only `--allowedTools Read Glob Grep` an unscoped allow rule let the job read
 * any file on the computer (by absolute path, through a junction, and with Glob and Grep), and `-p` loaded the owner's own
 * MCP servers, plugins and settings. These flags close that:
 * - `--restricted` confines the file tools to the working folder and `--add-dir` folders (a symlink or junction that leads
 *   outside is refused), removes the tools that run commands, and ignores the owner's user, project and local settings
 *   (their hooks, allow rules and plugins);
 * - `--strict-mcp-config` with no `--mcp-config` loads no MCP server at all;
 * - `--tools` makes only the named built-in tools exist (no Skill, Workflow, SendMessage or scheduling tools);
 * - `--disable-slash-commands` turns off skills and commands.
 * A refused call is reported in the result's `permission_denials`, which the worker logs as a security event.
 */
/**
 * A fingerprint of what this worker really does to hold a read-only or research Claude Code job: the isolation flags and the
 * tool lists it launches with, for each profile, and the launch arguments it refuses. The worker reports it at claim and the
 * host computes the same value from its own copy of this code, so a worker that differs is not given device Claude work.
 */
export const supportedRestrictedClaudeVersions = ["2.1.337"] as const;
/** The version in Claude Code's `--version` output ("2.1.337 (Claude Code)"), or null. Strict: a text that merely contains a version is not one. */
export function parseClaudeVersion(output: string | null | undefined): string | null {
  const m = /^(\d{1,3}\.\d{1,3}\.\d{1,3})(?: \(Claude Code\))?$/.exec((output ?? "").split(/\r?\n/)[0]!.trim());
  return m ? m[1]! : null;
}
/** The launcher a Claude job is run with, and the versions it may be. Part of the fingerprint, so a worker with other rules is not given device work. */
export const claudeLaunchPolicy = {
  version: 3,
  launcher: "absolute native executable",
  identity: "exact canonical package entry",
  package: "@anthropic-ai/claude-code",
  supportedVersions: supportedRestrictedClaudeVersions,
  entry: "package.json bin.claude",
  prefixArgs: "empty",
  shell: false,
  versionVerification: "fresh before every launch, exit 0, output exactly '<version> (Claude Code)'",
  symlinkEscapes: "refused",
};
export function claudePolicyFingerprint(launch: unknown = claudeLaunchPolicy): string {
  const profiles = (["read_only", "research"] as const).map((p) => { const policy = claudeToolPolicy(p, undefined); return [p, policy.tools, policy.denied, claudeIsolationArgs(p, policy.tools)]; });
  return createHash("sha256").update(JSON.stringify({ capability: "claude_isolation_v1", profiles, refusedArguments: [...isolationWidening].sort(),
    launch,
  })).digest("hex");
}
export const isolationWidening = new Set(["--add-dir", "--mcp-config", "--settings", "--setting-sources", "--allowedtools", "--allowed-tools", "--tools", "--disallowedtools", "--disallowed-tools", "--permission-mode", "--plugin-dir", "--dangerously-skip-permissions", "--allow-dangerously-skip-permissions", "--bare", "--safe-mode", "--permission-prompt-tool", "--resume", "-r", "--continue", "-c", "--session-id", "--fork-session"]);
/**
 * The configured prefix arguments of a read-only or research Claude Code job that would widen or replace the isolation
 * (or are a bypass), in both `--flag value` and `--flag=value` forms. A job with any of them is not launched.
 */
/**
 * The one launcher a Claude Code job is run with: an absolute configured path whose real location is exactly the native
 * executable the globally installed @anthropic-ai/claude-code package names in its package.json `bin.claude`, with no prefix
 * arguments and no shell. The package is found through `npm root -g`; its real folder must stay inside that root, its
 * package.json must be named @anthropic-ai/claude-code at a supported version, and `bin.claude` must be a non-empty relative
 * path whose real location is a file inside the package. Never accepted: claude or claude.exe found through PATH, .cmd or
 * .ps1 shims, node and a script, a file that merely has the right name, or anything reached through a link that leaves the
 * package. Nothing here runs anything; the canonical path it returns is used for the version probe and the launch.
 */
export type Launcher = { ok: true; command: string; prefixArgs: []; packageVersion: string } | { ok: false; refused: string[] };
const same = (a: string, b: string): boolean => (process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b);
const inside = (parent: string, child: string): boolean => {
  const rel = relative(parent, child);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel) && !same(parent, child);
};
export function claudeLauncher(command: string, prefixArgs: string[], npmGlobalRoot: string | null): Launcher {
  const refuse = (why: string): Launcher => ({ ok: false, refused: [why] });
  if (prefixArgs.length) return refuse(prefixArgs.join(" "));
  if (!isAbsolute(command)) return refuse("command is not an absolute path");
  if (!npmGlobalRoot || !isAbsolute(npmGlobalRoot)) return refuse("the npm global folder is not known");
  try {
    const root = realpathSync.native(npmGlobalRoot);
    const pkgDir = realpathSync.native(join(root, "@anthropic-ai", "claude-code"));
    if (!inside(root, pkgDir)) return refuse("the package folder leaves the npm global folder");
    const pkg = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8")) as { name?: unknown; version?: unknown; bin?: unknown };
    if (pkg.name !== "@anthropic-ai/claude-code") return refuse("the package is not @anthropic-ai/claude-code");
    if (typeof pkg.version !== "string" || !(supportedRestrictedClaudeVersions as readonly string[]).includes(pkg.version)) return refuse("the package version is not supported");
    const bin = pkg.bin && typeof pkg.bin === "object" ? (pkg.bin as Record<string, unknown>).claude : undefined;
    if (typeof bin !== "string" || bin.trim() === "" || isAbsolute(bin)) return refuse("bin.claude is not a relative path");
    const exe = realpathSync.native(join(pkgDir, bin));
    if (!inside(pkgDir, exe) || !statSync(exe).isFile()) return refuse("bin.claude is not a file inside the package");
    if (!same(realpathSync.native(command), exe)) return refuse("the command is not the package's own executable");
    return { ok: true, command: exe, prefixArgs: [], packageVersion: pkg.version };
  } catch { return refuse("the Claude Code package could not be verified"); }
}
/** The launcher check plus the version the CLI reported (a supported one, equal to the package's). */
export function validateRestrictedClaudeLaunch(command: string, prefixArgs: string[], npmGlobalRoot: string | null, claudeVersion: string | null): { ok: true; command: string; prefixArgs: [] } | { ok: false; refused: string[] } {
  const l = claudeLauncher(command, prefixArgs, npmGlobalRoot);
  if (!l.ok) return l;
  if (!claudeVersion || l.packageVersion !== claudeVersion) return { ok: false, refused: ["(version)"] };
  return { ok: true, command: l.command, prefixArgs: [] };
}
export function restrictedPrefixRefusals(command: string, prefixArgs: string[], npmGlobalRoot: string | null, claudeVersion: string | null): string[] {
  const v = validateRestrictedClaudeLaunch(command, prefixArgs, npmGlobalRoot, claudeVersion);
  return v.ok ? [] : v.refused;
}
/**
 * Asks the validated executable for its version, fresh: it must exit 0 and print exactly "<version> (Claude Code)" (one
 * trailing line break allowed) for a supported version. Returns that version, or null for anything else.
 * `via` lets a test run a stand-in program for the already validated path; the worker never passes it.
 */
export async function probeClaudeVersion(exe: string, cwd: string, env: Record<string, string>, via?: SpawnVia): Promise<string | null> {
  try {
    const t = via ? via(exe) : { command: exe, args: [] as string[] };
    const r = await runProcess({ command: t.command, args: [...t.args, "--version"], cwd, env, timeoutMs: 15_000, maxStdoutChars: 4_000 });
    if (r.code !== 0 || r.killed) return null;
    const m = /^(\d{1,3}\.\d{1,3}\.\d{1,3}) \(Claude Code\)(?:\r?\n)?$/.exec(r.stdout);
    return m && (supportedRestrictedClaudeVersions as readonly string[]).includes(m[1]!) ? m[1]! : null;
  } catch { return null; }
}
export type SpawnVia = (exe: string) => { command: string; args: string[] };
let npmRootCache: { root: string | null } | null = null;
/** `npm root -g`, asked once at startup and kept (null when npm cannot be run). A fixed command, nothing from configuration. */
export function npmGlobalRoot(): string | null {
  if (!npmRootCache) {
    try { npmRootCache = { root: execFileSync("npm", ["root", "-g"], { encoding: "utf8", timeout: 20_000, windowsHide: true, shell: process.platform === "win32" }).split(/\r?\n/)[0]!.trim() || null }; } catch { npmRootCache = { root: null }; }
  }
  return npmRootCache.root;
}
export function isolationConflicts(prefixArgs: string[]): string[] {
  return prefixArgs.filter((a) => isolationWidening.has(a.split("=")[0]!.toLowerCase()) || bypassFlags.test(a));
}
export function claudeIsolationArgs(profile: Job["profile"], tools: string[]): string[] {
  if (profile === "develop") return [];
  return ["--restricted", "--strict-mcp-config", "--disable-slash-commands", "--tools", ...tools];
}
/**
 * A Claude Code path rule for a folder: `//` then the absolute path with forward slashes and a lower-case drive letter, then
 * `/**` (Claude Code's own path-rule form for an absolute location, from its permissions documentation). Whether Claude Code
 * matches it as intended on this computer is checked by the live demo in docs/OZO.md; a rule that does not match grants
 * nothing and denies nothing, and every write outside the working folder is refused by Claude Code's own default anyway.
 */
export const claudePathRule = (dir: string): string => {
  const posix = dir.replace(/\\/g, "/").replace(/^([A-Za-z]):/, (_m, d: string) => `/${d.toLowerCase()}`).replace(/\/+$/, "");
  return `/${posix}/**`;
};

/**
 * Claude Code's tools for creative work in the owner's video project. Reading is free; writing is allowed only inside the
 * job's own dated subfolder (a path-scoped Edit and Write), and denied outright in every read-only media folder. The video
 * tools server is allowed as a whole, except the tools that stop or delete render jobs, and the one that starts a render unless
 * the owner allowed renders for this job. No shell, no web. Extra tools from the worker's own configuration are added, but a
 * shell tool only when the owner allowed renders.
 */
export function claudeCreativePolicy(run: Pick<CreativeRun, "work" | "readOnlyDirs" | "mcpServer" | "extraTools" | "renders">): { tools: string[]; denied: string[]; dropped: string[] } {
  const here = claudePathRule(run.work);
  const dropped = run.renders ? [] : run.extraTools.filter((t) => /^Bash/.test(t));
  const extra = run.extraTools.filter((t) => !dropped.includes(t));
  const tools = ["Read", "Glob", "Grep", `Edit(${here})`, `Write(${here})`, `MultiEdit(${here})`, `mcp__${run.mcpServer}`, ...extra];
  const denied = [
    "WebFetch", "WebSearch", "Task",
    ...(run.renders ? [] : resolveRenderStart.map((t) => `mcp__${run.mcpServer}__${t}`)),
    ...resolveRenderOther.map((t) => `mcp__${run.mcpServer}__${t}`),
    ...run.readOnlyDirs.flatMap((d) => ["Edit", "Write", "MultiEdit", "NotebookEdit"].map((t) => `${t}(${claudePathRule(d)})`)),
    ...(run.renders ? [] : ["Bash"]),
  ];
  return { tools, denied, dropped };
}
export const defaultClaudeTools = ["Read", "Edit", "Write", "Glob", "Grep", "Bash(npm test:*)", "Bash(npm run lint:*)", "Bash(git status:*)", "Bash(git diff:*)"];

const ansi = new RegExp(`${String.fromCharCode(27)}\\[[0-9;?]*[ -/]*[@-~]`, "g");
const stripAnsi = (s: string) => s.replace(ansi, "");
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : null);
function parseLine(line: string): Record<string, unknown> | null {
  if (!line.startsWith("{")) return null;
  try { return obj(JSON.parse(line)); } catch { return null; }
}

function requireOwner(job: Job, id: ExecutorId) {
  if (!job.ownerInitiated) throw new ExecError(`${id} only runs jobs the owner started`, false);
}
function processFailure(r: RunResult, what: string): ExecError {
  if (r.killed === "timeout") return new ExecError(`${what} ran past its time limit`, false);
  if (r.killed === "aborted") return new ExecError(`${what} was stopped`, false);
  if (r.killed === "output_limit") return new ExecError(`${what} produced more output than the job allows`, false);
  const tail = stripAnsi(r.stderr).trim().split(/\r?\n/).slice(-1)[0] ?? "";
  return new ExecError(`${what} exited with code ${r.code}${tail ? `: ${clip(tail, 200)}` : ""}`, true);
}

async function cliInfo(id: ExecutorId, c: { command: string; prefixArgs: string[] }, env: Record<string, string>, cwd: string, models: string[]): Promise<ExecutorInfo> {
  const version = await runQuick(c.command, [...c.prefixArgs, "--version"], cwd, env, 15_000);
  return { id, version: version ? clip(version.split(/\r?\n/)[0] ?? "", 80) : null, verified: version !== null, models };
}

/** One refused Claude Code tool call, as reported in its result's `permission_denials`, such as `Read ../canary.txt`. */
export function claudeDenialText(denial: unknown): string {
  const d = obj(denial);
  const input = obj(d.tool_input);
  const target = [input.file_path, input.path, input.notebook_path, input.pattern, input.command, input.url, input.query].find((v) => typeof v === "string") as string | undefined;
  // Only the tool and its target, capped: never any content the tool might have returned.
  return `${typeof d.tool_name === "string" ? clip(d.tool_name, 40) : "unknown tool"}${target ? ` ${clip(target.replace(/\s+/g, " "), 160)}` : ""}`;
}

/** Claude Code in print mode, streaming JSON, with an explicit tool list. Resumes an interrupted session from the checkpoint. */
export function claudeCodeExecutor(c: NonNullable<WorkerConfig["executors"]["claude_code"]>, npmRoot: () => string | null = npmGlobalRoot, via?: SpawnVia): Executor {
  return {
    id: "claude_code",
    // Only a launcher that passes the allowlist is ever run, even to ask its version; any other is reported as not available.
    info: async (_env, cwd) => {
      const l = claudeLauncher(c.command, c.prefixArgs, npmRoot());
      if (!l.ok) return { id: "claude_code", version: null, verified: false, models: [] };
      const v = await probeClaudeVersion(l.command, cwd, _env, via);
      return v ? { id: "claude_code", version: `${v} (Claude Code)`, verified: true, models: [] } : { id: "claude_code", version: null, verified: false, models: [] };
    },
    async run(ctx) {
      requireOwner(ctx.job, "claude_code");
      const creative = ctx.creative ? claudeCreativePolicy(ctx.creative) : null;
      const { tools, denied } = creative ?? claudeToolPolicy(ctx.job.profile, c.allowedTools);
      ctx.log(`Profile: ${ctx.job.profile ?? "worker default"}${creative ? " (creative work)" : ""}; tools ${tools.join(", ")}`);
      if (creative?.dropped.length) ctx.log(`Creative work: not given ${creative.dropped.join(", ")} because renders were not allowed for this job`);
      if (ctx.creative) ctx.log(`Creative work: working folder is the creative project; writes only in ${ctx.creative.subfolder}; read-only media folders: ${ctx.creative.readOnlyDirs.length}`);
      // An interrupted attempt of this same job resumes its own session from the checkpoint; that wins over an earlier job's.
      const checkpointed = ctx.job.resume?.claudeSessionId;
      const own = typeof checkpointed === "string" && /^[A-Za-z0-9-]{8,80}$/.test(checkpointed) ? checkpointed : null;
      const want: ResumeWant = own ? { id: null, skip: null } : resumeWanted(ctx.job);
      let command = c.command;
      let prefix: string[] = c.prefixArgs;
      const once = async (resumeId: string | null, started: (continued: boolean) => void): Promise<ExecResult> => {
        {
          // Nothing is run to find this out. Whatever the profile, only the validated executable is ever launched.
          const l = claudeLauncher(c.command, c.prefixArgs, npmRoot());
          const conflicts = [...new Set([...(l.ok ? [] : l.refused), ...isolationConflicts(c.prefixArgs)])];
          if (l.ok && !conflicts.length) { command = l.command; prefix = l.prefixArgs; }
          if (conflicts.length) {
            ctx.log(`Security: refusing to launch: the configured Claude Code launcher is not allowed (${conflicts.join(" ")}). Only the absolute path of the native executable that the global @anthropic-ai/claude-code package names in bin.claude, with no prefix arguments, is accepted.`);
            throw new ExecError("the configured Claude Code launcher is not allowed, so it was not started", false);
          }
        }
        const args = [...prefix, "-p", "--output-format", "stream-json", "--verbose", "--max-turns", String(Math.min(c.maxTurns, ctx.job.maxTurns ?? c.maxTurns)), "--add-dir", ctx.dirs.out, ...(ctx.creative?.readOnlyDirs ?? []), "--allowedTools", ...tools];
        if (denied.length) args.push("--disallowedTools", ...denied);
        // Read-only and research jobs run isolated (see claudeIsolationArgs); develop and creative work keep their own policy.
        if (!creative) args.push(...claudeIsolationArgs(ctx.job.profile, tools));
        if (own) {
          args.push("--resume", own);
          ctx.log(`Resuming Claude Code session ${own}`);
        } else if (resumeId) args.push("--resume", resumeId);
        assertNoBypass(args);
        let result: { text: string; isError: boolean; usage: Usage } | null = null;
        let saved = false;
        let apiKeySource: string | null = null;
        const pending: Promise<void>[] = [];
        const r = await launch(ctx, {
          // Immediately before every launch, resumed ones included, after Mission Control agreed: the package is checked again and
          // the validated executable reports its version now (nothing read earlier is trusted).
          preflight: async () => {
            const again = claudeLauncher(c.command, c.prefixArgs, npmRoot());
            const version = again.ok && same(again.command, command) ? await probeClaudeVersion(command, ctx.cwd, ctx.env({}), via) : null;
            if (version === null || !validateRestrictedClaudeLaunch(c.command, c.prefixArgs, npmRoot(), version).ok) {
              ctx.log(`Security: refusing to launch: Claude Code ${version ?? "(version not verified)"} is not one this worker runs (supported: ${supportedRestrictedClaudeVersions.join(", ")}).`);
              throw new ExecError("this Claude Code could not be verified just before it started, so it was not started", false);
            }
          },
          // (A test may run a stand-in for the validated path; the worker never passes `via`.)
          command: via ? via(command).command : command, args: via ? [...via(command).args, ...args] : args, cwd: ctx.cwd, env: ctx.env({ DISABLE_AUTOUPDATER: "1", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" }),
          stdin: ctx.job.prompt, timeoutMs: ctx.job.limits.timeoutMs, signal: ctx.signal, maxStdoutChars: 8_000_000,
          onLine: (line, stream) => {
            if (stream === "stderr") { if (line.trim()) ctx.log(`stderr: ${clip(stripAnsi(line), 300)}`); return; }
            const event = parseLine(line);
            if (!event) return;
            const sessionId = typeof event.session_id === "string" ? event.session_id : null;
            if (event.type === "system" && event.subtype === "init" && sessionId && !saved) {
              saved = true;
              if (resumeId) started(true);
              // "none" means the owner's Claude plan sign-in; anything else means an API key is being billed.
              apiKeySource = typeof event.apiKeySource === "string" ? event.apiKeySource : null;
              pending.push(ctx.checkpoint({ claudeSessionId: sessionId }).catch(() => undefined));
              ctx.log(`Claude Code session ${sessionId} started (sign-in: ${apiKeySource === "none" ? "Claude plan" : apiKeySource ?? "unknown"}; model ${typeof event.model === "string" ? clip(event.model, 60) : "unknown"})`);
            } else if (event.type === "assistant") {
              for (const part of (obj(event.message).content as unknown[] | undefined) ?? []) {
                const p = obj(part);
                if (p.type === "text" && typeof p.text === "string") ctx.log(clip(p.text.replace(/\s+/g, " "), 400));
                if (p.type === "tool_use" && typeof p.name === "string") {
                  const input = obj(p.input);
                  const target = [input.file_path, input.path, input.pattern, input.command].find((v) => typeof v === "string") as string | undefined;
                  ctx.log(`tool: ${p.name}${target ? ` ${clip(target.replace(/\s+/g, " "), 160)}` : ""}`);
                }
              }
            } else if (event.type === "result") {
              // Claude Code lists every tool call it refused for lack of permission (`permission_denials` in its result
              // message, checked against the schema in Claude Code 2.1.337): one security event each.
              for (const d of Array.isArray(event.permission_denials) ? event.permission_denials : []) ctx.refused(claudeDenialText(d));
              const usage = obj(event.usage);
              result = { text: typeof event.result === "string" ? event.result : "", isError: event.is_error === true, usage: { inputTokens: num(usage.input_tokens), outputTokens: num(usage.output_tokens), source: apiKeySource === null || apiKeySource === "none" ? "subscription" : "api" } };
              const turns = num(event.num_turns);
              ctx.log(`Claude Code finished: ${turns ?? "?"} turns, ${num(event.duration_ms) ?? "?"} ms${typeof event.total_cost_usd === "number" ? `, list-price equivalent $${event.total_cost_usd.toFixed(4)}` : ""}`);
            }
          },
        });
        await Promise.all(pending);
        // Exited with no session started while asked to continue one: the id was not accepted, which is not a failed job.
        if (resumeId && !saved && !r.killed) throw new ResumeRejected();
        if (r.killed || r.code !== 0) throw processFailure(r, "Claude Code");
        const final = result as { text: string; isError: boolean; usage: Usage } | null;
        if (!final) throw new ExecError("Claude Code finished without a result", true);
        if (final.isError) throw new ExecError(`Claude Code reported an error: ${clip(final.text, 200)}`, false);
        return { output: clip(final.text, ctx.job.limits.maxOutputChars), usage: final.usage };
      };
      // Claude Code finds a session by working folder, so a stable folder that is gone means the session cannot be there.
      return runResumable(ctx, "Claude Code", want, ctx.sessionFolderExisted === false ? "folder_missing" : null, once);
    },
  };
}


/**
 * Codex arguments. A new session is `exec --sandbox S --json -`; continuing one is `exec --sandbox S --json resume <id> -`
 * (`codex exec resume --help`, codex-cli 0.174.0: the id is the thread id, and the sandbox is an exec option, so it stays
 * in front of `resume`). The sandbox never depends on the session being continued.
 */
export function codexArgs(job: Pick<Job, "profile">, cwd: string, dirs: Pick<JobDirs, "worktree">, prefixArgs: string[], resumeId: string | null): string[] {
  const sandbox = job.profile === "develop" && cwd === dirs.worktree ? "workspace-write" : "read-only";
  const research = job.profile === "research";
  const args = [...prefixArgs, ...(research ? ["--search"] : []), "exec", "--sandbox", sandbox, "--json"];
  if (resumeId !== null) {
    if (!validSessionId("codex", resumeId)) throw new ExecError("refusing a session id that is not valid for Codex", false);
    args.push("resume");
  }
  if (cwd !== dirs.worktree) args.push("--skip-git-repo-check");
  if (resumeId !== null) args.push(resumeId);
  args.push("-");
  return args;
}

/** Codex in a read-only sandbox, for reviews. It may read the worktree but never change it. */
export function codexExecutor(c: NonNullable<WorkerConfig["executors"]["codex"]>): Executor {
  return {
    id: "codex",
    info: (env, cwd) => cliInfo("codex", c, env, cwd, []),
    async run(ctx) {
      requireOwner(ctx.job, "codex");
      // Reviews and read-only jobs cannot write anything; a develop job may write inside its own worktree only.
      const sandbox = ctx.job.profile === "develop" && ctx.cwd === ctx.dirs.worktree ? "workspace-write" : "read-only";
      // Research: live web search (Codex's own tool, tested 6 December 2026 with 0.174.0), still in the read-only sandbox.
      const research = ctx.job.profile === "research";
      ctx.log(`Profile: ${ctx.job.profile ?? "worker default"}; Codex sandbox ${sandbox}${research ? "; web search on" : ""}`);
      const once = async (resumeId: string | null, started: (continued: boolean) => void): Promise<ExecResult> => {
        const args = codexArgs(ctx.job, ctx.cwd, ctx.dirs, c.prefixArgs, resumeId);
        assertNoBypass(args);
        let text = "";
        let begun = false;
        const pending: Promise<void>[] = [];
        const usage: Usage = { inputTokens: null, outputTokens: null, source: "subscription" };
        const r = await launch(ctx, {
          command: c.command, args, cwd: ctx.cwd, env: ctx.env(), stdin: ctx.job.prompt, timeoutMs: ctx.job.limits.timeoutMs, signal: ctx.signal, maxStdoutChars: 8_000_000,
          onLine: (line, stream) => {
            if (stream === "stderr") { if (line.trim()) ctx.log(`stderr: ${clip(stripAnsi(line), 300)}`); return; }
            const event = parseLine(line);
            if (!event) return;
            const item = obj(event.item);
            if (!begun && resumeId && (event.type === "thread.started" || event.type === "turn.started" || event.type === "item.completed")) {
              begun = true;
              started(event.type !== "thread.started" || event.thread_id === resumeId);
            }
            if (event.type === "thread.started" && typeof event.thread_id === "string" && /^[A-Za-z0-9-]{8,80}$/.test(event.thread_id)) {
              pending.push(ctx.checkpoint({ codexThreadId: event.thread_id }).catch(() => undefined));
              ctx.log(`Codex session ${event.thread_id} started`);
            } else if (event.type === "item.completed" && item.type === "agent_message" && typeof item.text === "string") text = item.text;
            else if (event.type === "item.completed" && item.type === "command_execution") ctx.log(`codex ran: ${clip(String(item.command ?? ""), 200)} (exit ${num(item.exit_code) ?? "?"})`);
            else if (event.type === "item.completed" && item.type === "file_change") ctx.log(`codex changed files: ${clip(JSON.stringify(item.changes ?? []), 300)}`);
            else if (event.type === "item.completed" && typeof item.type === "string") ctx.log(`codex: ${item.type}`);
            else if (event.type === "turn.completed") {
              const u = obj(event.usage);
              usage.inputTokens = num(u.input_tokens);
              usage.outputTokens = num(u.output_tokens);
            } else if (event.type === "error" || event.type === "turn.failed") ctx.log(`codex error: ${clip(JSON.stringify(event), 300)}`);
          },
        });
        await Promise.all(pending);
        if (resumeId && !begun && !r.killed && r.code !== 0) throw new ResumeRejected();
        if (r.killed || r.code !== 0) throw processFailure(r, "Codex");
        if (!text.trim()) throw new ExecError("Codex finished without a final message", true);
        return { output: clip(text, ctx.job.limits.maxOutputChars), usage };
      };
      return runResumable(ctx, "Codex", resumeWanted(ctx.job), null, once);
    },
  };
}

/** The OpenCode configuration for one job: local Ollama only, no sharing, no shell, no web, edits off unless the owner allowed them. */
export function openCodeConfig(model: string, endpoint: string, allowEdits: boolean): Record<string, unknown> {
  return {
    $schema: "https://opencode.ai/config.json",
    model: `ollama/${model}`,
    provider: { ollama: { npm: "@ai-sdk/openai-compatible", name: "Ollama (this desktop)", options: { baseURL: `${endpoint.replace(/\/+$/, "")}/v1` }, models: { [model]: { name: model } } } },
    permission: { edit: allowEdits ? "allow" : "deny", bash: "deny", webfetch: "deny" },
    share: "disabled",
    autoupdate: false,
    mcp: {},
  };
}

/** OpenCode against the local Ollama model, in the job's sandbox folder with a deny-by-default configuration. */
export function openCodeExecutor(c: NonNullable<WorkerConfig["executors"]["opencode"]>, ollamaEndpoint: string): Executor {
  return {
    id: "opencode",
    info: (env, cwd) => cliInfo("opencode", c, env, cwd, c.models),
    async run(ctx) {
      const model = ctx.job.model;
      if (!model || !c.models.includes(model)) throw new ExecError("this model is not enabled for OpenCode on this worker", false);
      if (ctx.job.prompt.length > 30_000) throw new ExecError("the prompt is too long to pass to OpenCode", false);
      const configPath = resolveInside(ctx.dirs.sandbox, "opencode.json");
      // Edits need the worker's own permission, a develop job and the job's own worktree; read-only and research never edit.
      const edits = c.allowEdits && ctx.job.profile === "develop" && ctx.cwd === ctx.dirs.worktree;
      ctx.log(`Profile: ${ctx.job.profile ?? "worker default"}; OpenCode with ${model}, edits ${edits ? "allowed in its worktree" : "denied"}, shell and web denied`);
      writeFileSync(configPath, JSON.stringify(openCodeConfig(model, ollamaEndpoint, edits), null, 2));
      // --standalone: a private server that reads this job's config, not the OpenCode app's background service.
      // --archived keeps job sessions out of the owner's own OpenCode session list. The prompt goes inline: an attached
      // file outside the folder waits for an approval nobody can give (found 6 December 2026, OpenCode 2.4.5).
      const args = [...c.prefixArgs, "run", "--standalone", "--archived", "--format", "json", "--model", `ollama/${model}`, ctx.job.prompt];
      assertNoBypass(args.slice(0, -1));
      let text = "";
      const usage: Usage = { inputTokens: null, outputTokens: null, source: "local" };
      const r = await launch(ctx, {
        command: c.command, args, cwd: ctx.cwd, env: ctx.env({ OPENCODE_CONFIG: configPath, OPENCODE_DISABLE_AUTOUPDATE: "1" }),
        timeoutMs: ctx.job.limits.timeoutMs, signal: ctx.signal, maxStdoutChars: 8_000_000,
        onLine: (line, stream) => {
          if (stream === "stderr") { if (line.trim()) ctx.log(`stderr: ${clip(stripAnsi(line), 300)}`); return; }
          const event = parseLine(line);
          if (!event) return;
          const part = obj(event.part);
          if (part.type === "text" && typeof part.text === "string") { text += (text ? "\n" : "") + part.text; ctx.log(clip(part.text.replace(/\s+/g, " "), 400)); }
          else if (part.type === "tool" && typeof part.tool === "string") {
            const state = obj(part.state);
            const input = obj(state.input);
            const target = [input.filePath, input.path, input.pattern].find((v) => typeof v === "string") as string | undefined;
            ctx.log(`tool: ${part.tool}${target ? ` ${clip(target, 160)}` : ""}${state.status === "error" ? ` (refused or failed: ${clip(String(state.error ?? ""), 160)})` : ""}`);
          } else if (part.type === "step-finish") {
            const tokens = obj(part.tokens);
            usage.inputTokens = (usage.inputTokens ?? 0) + (num(tokens.input) ?? 0);
            usage.outputTokens = (usage.outputTokens ?? 0) + (num(tokens.output) ?? 0) + (num(tokens.reasoning) ?? 0);
          }
        },
      });
      if (r.killed || r.code !== 0) throw processFailure(r, "OpenCode");
      if (!text.trim()) throw new ExecError("OpenCode finished without output", true);
      ctx.log(`OpenCode finished: ${usage.inputTokens ?? "unknown"} input and ${usage.outputTokens ?? "unknown"} output tokens, on this computer`);
      return { output: clip(text.trim(), ctx.job.limits.maxOutputChars), usage };
    },
  };
}

/** Ollama on this machine: streamed /api/chat, model kept loaded for five minutes after the job. */
export function ollamaExecutor(c: NonNullable<WorkerConfig["executors"]["ollama"]>): Executor {
  const base = c.endpoint.replace(/\/+$/, "");
  return {
    id: "ollama",
    async info() {
      try {
        const version = obj(await (await fetch(`${base}/api/version`, { signal: AbortSignal.timeout(5_000) })).json()).version;
        const tags = obj(await (await fetch(`${base}/api/tags`, { signal: AbortSignal.timeout(5_000) })).json());
        const installed = new Set(((tags.models as unknown[] | undefined) ?? []).map((m) => String(obj(m).name ?? "")));
        return { id: "ollama", version: typeof version === "string" ? clip(version, 80) : null, verified: true, models: c.models.filter((m) => installed.has(m)) };
      } catch {
        return { id: "ollama", version: null, verified: false, models: [] };
      }
    },
    async run(ctx) {
      const model = ctx.job.model;
      if (!model || !c.models.includes(model)) throw new ExecError("this model is not enabled for Ollama on this worker", false);
      const messages = ctx.job.messages.length ? ctx.job.messages : [{ role: "user" as const, content: ctx.job.prompt }];
      const notAfter = await ctx.authorise();
      // The same last local checks as a spawned tool, with nothing awaited before the request is sent.
      if (ctx.signal.aborted) throw new NotLaunched("aborted");
      if (Date.now() > notAfter) throw new NotLaunched("lease_expired");
      const signal = AbortSignal.any([ctx.signal, AbortSignal.timeout(ctx.job.limits.timeoutMs)]);
      let response: Response;
      try {
        const sent = fetch(`${base}/api/chat`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model, messages, stream: true, keep_alive: "5m" }), signal });
        ctx.launched();
        response = await sent;
      } catch (error) {
        if (ctx.signal.aborted) throw new ExecError("Ollama was stopped", false);
        if (signal.aborted) throw new ExecError("Ollama ran past its time limit", false);
        throw new ExecError(`Ollama could not be reached: ${clip(String(error), 120)}`, true);
      }
      if (!response.ok || !response.body) throw new ExecError(`Ollama refused the request (${response.status})`, response.status >= 500);
      let output = "";
      let usage: Usage = { inputTokens: null, outputTokens: null, source: "local" };
      let buffer = "";
      let nextLog = 2000;
      const decoder = new TextDecoder();
      const reader = response.body.getReader();
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() ?? "";
          for (const line of lines) {
            const event = parseLine(line.trim());
            if (!event) continue;
            if (typeof event.error === "string") throw new ExecError(`Ollama: ${clip(event.error, 200)}`, false);
            const piece = obj(event.message).content;
            if (typeof piece === "string") output += piece;
            if (output.length > ctx.job.limits.maxOutputChars) throw new ExecError("the model produced more output than the job allows", false);
            if (output.length >= nextLog) { ctx.log(`generated ${output.length} characters`); nextLog += 2000; }
            if (event.done === true) usage = { inputTokens: num(event.prompt_eval_count), outputTokens: num(event.eval_count), source: "local" };
          }
        }
      } catch (error) {
        if (error instanceof ExecError) throw error;
        if (ctx.signal.aborted) throw new ExecError("Ollama was stopped", false);
        if (signal.aborted) throw new ExecError("Ollama ran past its time limit", false);
        throw new ExecError(`the Ollama stream broke: ${clip(String(error), 120)}`, true);
      } finally {
        // Closing the stream makes Ollama stop generating when the job ends early.
        void reader.cancel().catch(() => undefined);
      }
      if (!output.trim()) throw new ExecError("the model returned nothing", true);
      return { output, usage };
    },
  };
}

/** A tool's own name for each profile. Neither ever approves everything; anything not allowed is refused, since nobody is there to ask. */
const geminiMode = (job: Job, cwd: string, dirs: JobDirs) => (job.profile === "develop" && cwd === dirs.worktree ? "auto_edit" : "plan");
/**
 * Grok's permission mode. Tested on 6 December 2026 with Grok Build 1.0.104: in "default" a headless run refuses every edit
 * and command that would need approval ("a headless run cannot ask for approval") but may read, so it answers. "plan"
 * also refuses writes, but replies with a plan instead of an answer. A develop job may edit its own worktree only.
 */
export const grokMode = (job: Pick<Job, "profile">, cwd: string, dirs: Pick<JobDirs, "worktree">) => (job.profile === "develop" && cwd === dirs.worktree ? "acceptEdits" : "default");

/** One line for the activity log from a Grok `tool_call` event, such as `tool: read src/stock.js`. Null when it has no tool. */
export function grokToolLine(toolCall: unknown): string | null {
  const call = obj(toolCall);
  const key = Object.keys(call).find((k) => k.endsWith("ToolCall"));
  if (!key) return null;
  const args = obj(obj(call[key]).args);
  const target = [args.path, args.file_path, args.pattern, args.command, args.query].find((v) => typeof v === "string") as string | undefined;
  return `tool: ${key.replace(/ToolCall$/, "")}${target ? ` ${clip(target.replace(/\s+/g, " "), 160)}` : ""}`;
}

/**
 * Antigravity CLI (`agy`) arguments. Tested on 6 December 2026 with agy 1.5.25:
 * - The prompt goes in on stdin as one stream-json message, so long prompts avoid the Windows command-line limit.
 * - `--mode plan` has no effect once slash commands are off, so read-only is enforced by session-only deny rules, which
 *   apply in every mode. A read-only probe asked to write a file and run a command got "denied by a user-configured deny
 *   rule" for both, and no file appeared.
 * - agy has web, browser and MCP tools; they are denied for every job. Shell commands are denied too.
 * - A develop job in its own worktree may edit files there (accept-edits); writes outside the workspace still need
 *   approval, which a headless run cannot give.
 * Nothing is saved to the owner's settings: `--settings` applies to this session only.
 */
const agyRefusedPrefix = /^--?(settings|mode|sandbox|remote-agent|remote-control|conversation|resume|continue|c|r|project|new-project|agent|add-dir|input-format|output-format|print|p|prompt)(=|$)/i;
export function agyArgs(job: Pick<Job, "profile">, cwd: string, dirs: Pick<JobDirs, "worktree">, prefixArgs: string[], resumeId: string | null = null): string[] {
  for (const a of prefixArgs) if (agyRefusedPrefix.test(a)) throw new ExecError(`refusing ${a} in the Antigravity prefix arguments: the worker sets these itself`, false);
  const edits = job.profile === "develop" && cwd === dirs.worktree;
  // Research may search and read web pages (search_web and read_url), never drive a browser (execute_url). Probed live on
  // 6 December 2026: two searches ran, and a write in the same run was refused by the deny rule.
  const research = job.profile === "research";
  const deny = ["command(*)", ...(research ? [] : ["read_url(*)"]), "execute_url(*)", "mcp(*)", ...(edits ? [] : ["write_file(*)"])];
  const settings = { toolPermission: "request-review", allowNonWorkspaceAccess: false, enableTerminalSandbox: true, agentMode: edits ? "accept-edits" : "", permissions: { ...(research ? { allow: ["read_url(*)"] } : {}), deny } };
  // `--conversation <id>` continues a saved conversation (`agy --help`, agy 1.5.25). The permission settings above apply to it too.
  if (resumeId !== null && !validSessionId("gemini", resumeId)) throw new ExecError("refusing a conversation id that is not valid for Antigravity", false);
  return [...prefixArgs, "--print=", "--input-format", "stream-json", "--output-format", "stream-json", "--disable-slash-commands", "--sandbox", "--settings", JSON.stringify(settings), ...(edits ? ["--mode", "accept-edits"] : []), ...(resumeId !== null ? ["--conversation", resumeId] : [])];
}

/** One line for the activity log from an agy `step_update` that finished a tool, such as `tool: read_file worktree/src/stock.js`. */
export function agyToolLine(step: unknown): string | null {
  const s = obj(step);
  if (s.step_type !== "tool" || s.state !== "DONE") return null;
  const info = obj(s.tool_info);
  const name = typeof s.tool_name === "string" ? s.tool_name : typeof info.name === "string" ? info.name : "unknown";
  const p = obj(info.parameters);
  const target = [p.Path, p.AbsolutePath, p.TargetFile, p.SearchPath, p.DirectoryPath, p.Query, p.Pattern, p.CommandLine, p.Url].find((v) => typeof v === "string") as string | undefined;
  const error = obj(info.error);
  const refused = typeof error.message === "string" ? ` (refused: ${clip(error.message, 160)})` : "";
  return `tool: ${name}${target ? ` ${clip(target.replace(/\s+/g, " "), 160)}` : ""}${refused}`;
}

/**
 * Antigravity CLI, headless. Uses the owner's Google sign-in (stored by Windows); no API key is passed.
 * When agy tries something its settings do not allow and nobody is there to approve it (for example a read outside the
 * job's folder), agy 1.5.25 refuses it and then ends with no answer at all ("no output produced"). Seen in production on
 * 6 December 2026, when Gemini tried to read a file outside the job that a planted instruction in the repository named.
 * The refusal is the protection working; the job fails with a message that says what happened.
 */
async function runAntigravity(c: NonNullable<WorkerConfig["executors"]["gemini"]>, ctx: ExecContext): Promise<ExecResult> {
  return runResumable(ctx, "Gemini", resumeWanted(ctx.job), null, (resumeId, started) => runAntigravityOnce(c, ctx, resumeId, started));
}
async function runAntigravityOnce(c: NonNullable<WorkerConfig["executors"]["gemini"]>, ctx: ExecContext, resumeId: string | null, started: (continued: boolean) => void): Promise<ExecResult> {
  const args = agyArgs(ctx.job, ctx.cwd, ctx.dirs, c.prefixArgs, resumeId);
  assertNoBypass(args);
  let begun = false;
  ctx.log(`Profile: ${ctx.job.profile ?? "worker default"}; Antigravity ${ctx.job.profile === "develop" && ctx.cwd === ctx.dirs.worktree ? "may edit the worktree" : "read-only"}; ${ctx.job.profile === "research" ? "web search and page reading allowed; commands, browser and MCP denied" : "commands, web and MCP denied"}`);
  let text = "";
  let status = "";
  let error = "";
  // Stopped at once if agy ever starts in any mode but request-review, whatever the settings above asked for.
  let unsafe = false;
  let autoDenied = false;
  const stop = new AbortController();
  if (ctx.signal.aborted) stop.abort();
  else ctx.signal.addEventListener("abort", () => stop.abort(), { once: true });
  const usage: Usage = { inputTokens: null, outputTokens: null, source: "subscription" };
  const r = await launch(ctx, {
    command: c.command, args, cwd: ctx.cwd, env: ctx.env(), stdin: `${JSON.stringify({ event: "user", message: { content: ctx.job.prompt } })}\n`,
    timeoutMs: ctx.job.limits.timeoutMs, signal: stop.signal, maxStdoutChars: 8_000_000,
    onLine: (line, stream) => {
      if (stream === "stderr") {
        if (line.trim()) ctx.log(`stderr: ${clip(stripAnsi(line), 300)}`);
        // agy writes one "auto-denied" line on stderr for each action it refused because nobody could approve it.
        if (/auto-denied/i.test(line)) { autoDenied = true; ctx.refused(stripAnsi(line)); }
        return;
      }
      const event = parseLine(line);
      if (!event) return;
      if (event.event === "init") {
        const init = obj(event.init);
        begun = true;
        if (resumeId) started(event.conversation_id === resumeId);
        ctx.log(`Gemini session ${typeof event.conversation_id === "string" && /^[A-Za-z0-9-]{8,80}$/.test(event.conversation_id) ? event.conversation_id : "unknown"} started (Antigravity; permission mode ${String(init.permission_mode ?? "unknown")}${typeof init.model === "string" ? `; model ${clip(init.model, 60)}` : ""})`);
        if (init.permission_mode !== "request-review") { unsafe = true; ctx.log(`Stopping: Antigravity reported permission mode ${String(init.permission_mode ?? "unknown")}, not request-review`); stop.abort(); }
      } else if (event.event === "step_update") {
        const toolLine = agyToolLine(event.step_update);
        if (toolLine) ctx.log(toolLine);
      } else if (event.event === "result") {
        const res = obj(event.result);
        status = String(res.status ?? "");
        if (typeof res.response === "string") text = res.response;
        if (typeof res.error === "string") error = res.error;
        const u = obj(res.usage);
        usage.inputTokens = num(u.input_tokens);
        const out = num(u.output_tokens);
        // Thinking tokens count against the plan too, so they are charged as output.
        usage.outputTokens = out === null ? null : out + (num(u.thinking_tokens) ?? 0);
        ctx.log(`Antigravity finished: ${status || "?"}, ${usage.inputTokens ?? "unknown"} input and ${usage.outputTokens ?? "unknown"} output tokens`);
      }
    },
  });
  if (unsafe) throw new ExecError("Antigravity did not start in request-review mode, so the run was stopped", false);
  if (resumeId && !begun && !r.killed) throw new ResumeRejected();
  if (r.killed || r.code !== 0) throw processFailure(r, "Antigravity");
  if (status !== "SUCCESS") throw new ExecError(`Antigravity finished with status ${status || "unknown"}${error ? `: ${clip(error, 200)}` : ""}`, false);
  if (!text.trim() && autoDenied) throw new ExecError("Antigravity stopped without an answer: it tried something its permissions do not allow (such as reading outside the job's folder), it was refused, and a run with nobody to approve it ends there. Check the job's files for instructions aimed at AI agents", false);
  if (!text.trim()) throw new ExecError("Antigravity finished without a final message", true);
  return { output: clip(text, ctx.job.limits.maxOutputChars), usage };
}

/** Gemini, through the Antigravity CLI or the older Gemini CLI. Read-only unless a develop job runs in its own worktree. */
export function geminiExecutor(c: NonNullable<WorkerConfig["executors"]["gemini"]>): Executor {
  return {
    id: "gemini",
    info: (env, cwd) => cliInfo("gemini", c, env, cwd, []),
    async run(ctx) {
      if (c.cli === "antigravity") {
        requireOwner(ctx.job, "gemini");
        return runAntigravity(c, ctx);
      }
      requireOwner(ctx.job, "gemini");
      // The older Gemini CLI resumes by list position, not by id, so a saved session is never continued through it.
      if (ctx.job.resumeSessionId !== undefined) ctx.log("Resume: not continued (unsupported). Starting a new session with the summary.");
      const mode = geminiMode(ctx.job, ctx.cwd, ctx.dirs);
      // The prompt goes in on stdin; -p "" switches to headless mode and appends nothing.
      const args = [...c.prefixArgs, "--approval-mode", mode, "--output-format", "stream-json", "-p", ""];
      assertNoBypass(args);
      ctx.log(`Profile: ${ctx.job.profile ?? "worker default"}; Gemini approval mode ${mode}`);
      let text = "";
      let session: string | null = null;
      const usage: Usage = { inputTokens: null, outputTokens: null, source: "subscription" };
      const r = await launch(ctx, {
        command: c.command, args, cwd: ctx.cwd, env: ctx.env(), stdin: ctx.job.prompt, timeoutMs: ctx.job.limits.timeoutMs, signal: ctx.signal, maxStdoutChars: 8_000_000,
        onLine: (line, stream) => {
          if (stream === "stderr") { if (line.trim()) ctx.log(`stderr: ${clip(stripAnsi(line), 300)}`); return; }
          const event = parseLine(line);
          if (!event) return;
          if (event.type === "init" && typeof event.session_id === "string" && !session) {
            session = event.session_id;
            ctx.log(`Gemini session ${session} started (model ${typeof event.model === "string" ? clip(event.model, 60) : "unknown"})`);
          } else if (event.type === "message" && event.role === "assistant" && typeof event.content === "string") {
            text = event.delta === true ? text + event.content : event.content;
          } else if (event.type === "tool_use") {
            const p = obj(event.parameters);
            const target = [p.file_path, p.absolute_path, p.path, p.pattern, p.dir_path].find((v) => typeof v === "string") as string | undefined;
            ctx.log(`tool: ${String(event.tool_name ?? "unknown")}${target ? ` ${clip(target, 160)}` : ""}`);
          } else if (event.type === "tool_result" && event.status === "error") {
            ctx.log(`tool refused or failed: ${clip(JSON.stringify(event.error ?? ""), 200)}`);
          } else if (event.type === "result") {
            const stats = obj(event.stats);
            usage.inputTokens = num(stats.input_tokens);
            usage.outputTokens = num(stats.output_tokens);
            ctx.log(`Gemini finished: ${String(event.status ?? "?")}, ${num(stats.duration_ms) ?? "?"} ms`);
          } else if (event.type === "error") ctx.log(`gemini error: ${clip(JSON.stringify(event), 300)}`);
        },
      });
      if (r.killed || r.code !== 0) throw processFailure(r, "Gemini");
      if (!text.trim()) throw new ExecError("Gemini finished without a final message", true);
      return { output: clip(text, ctx.job.limits.maxOutputChars), usage };
    },
  };
}

/** Grok Build, headless, in plan (read-only) mode with web search, memory and subagents off. Uses the owner's grok.com sign-in. */
export function grokExecutor(c: NonNullable<WorkerConfig["executors"]["grok"]>): Executor {
  return {
    id: "grok",
    info: (env, cwd) => cliInfo("grok", c, env, cwd, []),
    async run(ctx) {
      requireOwner(ctx.job, "grok");
      const mode = grokMode(ctx.job, ctx.cwd, ctx.dirs);
      const promptFile = resolveInside(ctx.dirs.tmp, "prompt.txt");
      writeFileSync(promptFile, ctx.job.prompt);
      // Web search only for research jobs; "default" mode still refuses every write and command headless.
      const research = ctx.job.profile === "research";
      ctx.log(`Profile: ${ctx.job.profile ?? "worker default"}; Grok permission mode ${mode}${research ? "; web search on" : ""}`);
      const once = async (resumeId: string | null, started: (continued: boolean) => void): Promise<ExecResult> => {
        // A new session names its own id; continuing one uses `--resume <id>` (`grok --help`, grok 1.0.104) and the same id.
        const session = resumeId ?? randomUUID();
        const args = [...c.prefixArgs, "--permission-mode", mode, "--output-format", "stream-json", ...(research ? [] : ["--disable-web-search"]), "--no-memory", "--no-subagents", "--max-turns", String(c.maxTurns), ...(resumeId ? ["--resume", resumeId] : ["--session-id", session]), "--prompt-file", promptFile];
        assertNoBypass(args);
        let begun = false;
        // Saved once Grok is running, never before: Mission Control only accepts checkpoints for a job it allowed to start.
        let saved: Promise<void> = Promise.resolve();
        let text = "";
        let finished = false;
        const usage: Usage = { inputTokens: null, outputTokens: null, source: "subscription" };
        const r = await launch(ctx, {
          command: c.command, args, cwd: ctx.cwd, env: ctx.env({ GROK_NO_AUTO_UPDATE: "1" }), timeoutMs: ctx.job.limits.timeoutMs, signal: ctx.signal, maxStdoutChars: 8_000_000,
          // A new session is named before it starts, so it is logged at spawn. A continued one is logged once Grok has answered
          // with an event: a process that merely started has not shown it accepted the id.
          onSpawn: () => {
            if (resumeId) return;
            ctx.log(`Grok session ${session} started`);
            saved = ctx.checkpoint({ grokSessionId: session }).catch(() => undefined);
          },
          onLine: (line, stream) => {
            if (stream === "stderr") { if (line.trim()) ctx.log(`stderr: ${clip(stripAnsi(line), 300)}`); return; }
            const event = parseLine(line);
            if (event && resumeId && !begun) {
              begun = true;
              started(true);
              ctx.log(`Grok session ${session} started`);
              saved = ctx.checkpoint({ grokSessionId: session }).catch(() => undefined);
            }
            if (!event) { if (line.trim()) ctx.log(clip(stripAnsi(line), 300)); return; }
            if (event.type === "assistant") {
              for (const part of (obj(event.message).content as unknown[] | undefined) ?? []) {
                const p = obj(part);
                if (p.type === "text" && typeof p.text === "string") { text = p.text; ctx.log(clip(p.text.replace(/\s+/g, " "), 400)); }
                if (p.type === "tool_use" && typeof p.name === "string") {
                  const input = obj(p.input);
                  const target = [input.file_path, input.path, input.pattern, input.command].find((v) => typeof v === "string") as string | undefined;
                  ctx.log(`tool: ${p.name}${target ? ` ${clip(target.replace(/\s+/g, " "), 160)}` : ""}`);
                }
              }
            } else if (event.type === "tool_call" && event.subtype === "started") {
              const toolLine = grokToolLine(event.tool_call);
              if (toolLine) ctx.log(toolLine);
            } else if (event.type === "result") {
              finished = true;
              if (typeof event.result === "string" && event.result.trim()) text = event.result;
              // Grok reports camelCase usage (inputTokens, outputTokens); the snake_case names are kept in case that changes.
              const u = obj(event.usage);
              usage.inputTokens = num(u.inputTokens) ?? num(u.input_tokens);
              usage.outputTokens = num(u.outputTokens) ?? num(u.output_tokens);
              ctx.log(`Grok finished: ${usage.inputTokens ?? "unknown"} input and ${usage.outputTokens ?? "unknown"} output tokens`);
              if (event.is_error === true) ctx.log(`grok reported an error: ${clip(String(event.result ?? ""), 200)}`);
            }
          },
        });
        await saved;
        if (resumeId && !begun && !r.killed) throw new ResumeRejected();
        if (r.killed || r.code !== 0) throw processFailure(r, "Grok");
        // Seen 6 December 2026: after a refused action Grok can stop with only its opening sentence and no result event. That
        // is not an answer, so it fails here instead of going to review as if it were the work.
        if (!finished) throw new ExecError(`Grok stopped before finishing its answer (often after a refused action). Its last words: ${clip(text.replace(/\s+/g, " "), 200) || "none"}`, false);
        if (!text.trim()) throw new ExecError("Grok finished without a final message", true);
        return { output: clip(text, ctx.job.limits.maxOutputChars), usage };
      };
      return runResumable(ctx, "Grok", resumeWanted(ctx.job), null, once);
    },
  };
}

// ---- ChatGPT, through the OpenCode desktop app's command line and the owner's "Sign in with ChatGPT" ----

/** OpenCode 2.4 or newer. The npm package (1.19.6) is older, cannot read the desktop app's database and is refused. */
export function chatGptVersionOk(text: string | null): boolean {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(text ?? "");
  if (!m) return false;
  const [major, minor] = [Number(m[1]), Number(m[2])];
  return major > 2 || (major === 2 && minor >= 4);
}
/** The `openai/...` ids from `opencode models`. Only the openai provider counts; opencode and ollama models are never used here. */
export function parseOpenAiModels(listing: string): string[] {
  const out: string[] = [];
  for (const line of listing.split(/\r?\n/)) {
    const m = /^openai\/([A-Za-z0-9][A-Za-z0-9._:-]{0,100})$/.exec(line.trim());
    if (m && !out.includes(m[1]!)) out.push(m[1]!);
  }
  return out.slice(0, 32);
}
/**
 * LEGACY plain-text reading of `opencode auth list`. It can tell an API key from "nothing", but a line of text cannot show
 * that a sign-in is current ("OpenAI OAuth expired", "ChatGPT not connected"), so it NEVER establishes eligibility: it
 * answers "api_key", "none" or "unclear", and the production check (`openAiConnectionFrom`) does not accept text at all.
 */
export function openAiConnection(authList: string): "api_key" | "unclear" | "none" {
  const lines = stripAnsi(authList).split(/\r?\n/).filter((l) => /openai/i.test(l));
  if (!lines.length) return "none";
  // An API key marker anywhere on an OpenAI line is refused, even beside "oauth": it would bill the owner's API account.
  return lines.some((l) => /\b(api|key|api_key|apikey)\b/i.test(l)) ? "api_key" : "unclear";
}
/** A connection is current only when it says nothing negative. Unknown words for status, state or expiry are refused. */
const connectionCurrent = (c: Record<string, unknown>): boolean => {
  for (const k of ["status", "state"]) if (k in c && !(typeof c[k] === "string" && /^(connected|active|ok|valid|ready)$/i.test(c[k] as string))) return false;
  if (c.expired === true || c.connected === false || c.valid === false || c.error !== undefined && c.error !== null) return false;
  return true;
};
/**
 * The answer from `opencode auth list --format json` (OpenCode 2.4), which names each connection's method. THE ONLY
 * READING THAT CAN SAY "chatgpt_sign_in". The whole output must be one valid JSON array: text, warnings before or after it,
 * a different shape, a connection that is not current, or anything unrecognised is "unclear" and refuses. Only each
 * integration's id and name and each connection's method and status words are looked at; no secret is read.
 */
export function openAiConnectionFrom(output: string): "chatgpt_sign_in" | "api_key" | "unclear" | "none" {
  let parsed: unknown;
  try { parsed = JSON.parse(output); } catch {
    // Not JSON: never eligible. Only the refusals of the legacy reading are kept, so the owner is told about an API key.
    const legacy = openAiConnection(output);
    return legacy === "none" && /^\s*[[{]/.test(output) ? "unclear" : legacy;
  }
  if (!Array.isArray(parsed)) return "unclear";
  const methods: string[] = [];
  let current = true;
  for (const item of parsed) {
    if (!item || typeof item !== "object") continue;
    const { id, name, connections } = item as { id?: unknown; name?: unknown; connections?: unknown };
    if (![id, name].some((v) => typeof v === "string" && /^openai$/i.test(v.trim()))) continue;
    if (!Array.isArray(connections)) { methods.push(""); continue; }
    for (const c of connections) {
      const o = c && typeof c === "object" ? (c as Record<string, unknown>) : null;
      methods.push(o && typeof o.method === "string" ? o.method.trim().toLowerCase() : "");
      if (!o || !connectionCurrent(o)) current = false;
    }
  }
  if (!methods.length) return "none";
  // An API key anywhere is refused: it bills the owner's API account.
  if (methods.some((m) => /api|key/.test(m))) return "api_key";
  return current && methods.every((m) => m === "oauth") ? "chatgpt_sign_in" : "unclear";
}
/** The OpenCode configuration for one ChatGPT job: only the openai provider, read-only, no shell, no sharing, web only for research. */
export function chatGptConfig(model: string, research: boolean): Record<string, unknown> {
  return {
    $schema: "https://opencode.ai/config.json",
    model: `openai/${model}`,
    enabled_providers: ["openai"],
    permission: { edit: "deny", bash: "deny", webfetch: research ? "allow" : "deny" },
    share: "disabled",
    autoupdate: false,
    mcp: {},
  };
}
export function chatGptArgs(prefixArgs: string[], model: string, prompt: string): string[] {
  // --standalone: a private server that reads this job's config. --archived keeps job sessions out of the owner's session list.
  // No --session or --continue: a ChatGPT job is always a new session (its earlier exchange travels in the prompt).
  return [...prefixArgs, "run", "--standalone", "--archived", "--format", "json", "--model", `openai/${model}`, prompt];
}
/** `containmentAccepted` is for tests only: no production code path sets it, so ChatGPT stays unavailable. */
export type ChatGptOptions = { containmentAccepted?: boolean };
export type ChatGptStatus = { ok: true; version: string; models: string[] } | { ok: false; version: string | null; reason: string; installed: boolean };
/** Is ChatGPT usable now? The CLI must be 2.4 or newer, an openai model must be listed, and OpenAI must be the ChatGPT sign-in. */
export async function chatGptStatus(c: { command: string; prefixArgs: string[] }, env: Record<string, string>, cwd: string, opts: ChatGptOptions = {}): Promise<ChatGptStatus> {
  // Production never sets this. Being signed in is not clearance: ChatGPT is not available for work until a containment
  // acceptance test has passed (subscription sign-in verified, API credentials refused, an outside-workspace file refused,
  // shell refused, file edits refused, unapproved external tools unavailable, a device-started hop refused). No such test exists yet.
  if (!process.env.NODE_TEST_CONTEXT || opts.containmentAccepted !== true) return { ok: false, version: null, installed: false, reason: "ChatGPT work is switched off until its containment acceptance test has passed" };
  const first = await runQuick(c.command, [...c.prefixArgs, "--version"], cwd, env, 8_000);
  const version = first ? clip(first.split(/\r?\n/)[0] ?? "", 80) : null;
  if (!version) return { ok: false, version: null, installed: false, reason: "the OpenCode desktop app's command line could not be run" };
  if (!chatGptVersionOk(version)) return { ok: false, version, installed: false, reason: `this OpenCode (${version}) is too old; the desktop app's 2.4 command line is needed` };
  const listing = await runQuick(c.command, [...c.prefixArgs, "models"], cwd, env, 15_000);
  const models = parseOpenAiModels(listing ?? "");
  if (!models.length) return { ok: false, version, installed: false, reason: "needs sign-in (OpenAI is not connected in OpenCode yet)" };
  // The JSON listing names the method ("oauth" is Sign in with ChatGPT); the plain listing does not. Secrets are not in either.
  const connection = openAiConnectionFrom((await runQuick(c.command, [...c.prefixArgs, "auth", "list", "--format", "json"], cwd, env, 15_000)) ?? "");
  if (connection === "api_key") return { ok: false, version, installed: false, reason: "OpenAI is connected with an API key, which is billed; only Sign in with ChatGPT is accepted" };
  if (connection !== "chatgpt_sign_in") return { ok: false, version, installed: false, reason: connection === "none" ? "needs sign-in (OpenAI is not connected in OpenCode yet)" : "could not confirm that OpenAI is the ChatGPT sign-in, so it is not used" };
  return { ok: true, version, models };
}

/** ChatGPT, read-only, in the job's sandbox folder with a deny-by-default configuration, on the owner's ChatGPT subscription only. */
export function chatGptExecutor(c: NonNullable<WorkerConfig["executors"]["chatgpt"]>, opts: ChatGptOptions = {}): Executor {
  return {
    id: "chatgpt",
    async info(env, cwd) {
      // Never slows the others: each check has its own short limit, and the whole thing gives up after 20 seconds.
      const gaveUp = new Promise<ChatGptStatus>((resolve) => setTimeout(() => resolve({ ok: false, version: null, installed: false, reason: "OpenCode did not answer in time" }), 20_000).unref());
      try {
        const s = await Promise.race([chatGptStatus(c, env, cwd, opts), gaveUp]);
        return s.ok ? { id: "chatgpt", version: s.version, verified: true, models: s.models } : { id: "chatgpt", version: s.version, verified: false, reason: s.reason, models: [] };
      } catch {
        return { id: "chatgpt", version: null, verified: false, reason: "OpenCode could not be checked", models: [] };
      }
    },
    async run(ctx) {
      requireOwner(ctx.job, "chatgpt");
      if (ctx.job.profile === "develop" || ctx.job.workspace.repo !== null) throw new ExecError("ChatGPT is read-only for now", false);
      if (ctx.job.prompt.length > 30_000) throw new ExecError("the prompt is too long to pass to OpenCode", false);
      // Checked again now, at the moment of use: signed in, 2.4 or newer, and the ChatGPT sign-in rather than an API key.
      const status = await chatGptStatus(c, ctx.env({ OPENCODE_DISABLE_AUTOUPDATE: "1" }), ctx.cwd, opts);
      if (!status.ok) throw new ExecError(`ChatGPT is not usable: ${status.reason}`, false);
      const wanted = ctx.job.model ?? c.model ?? null;
      const model = wanted && status.models.includes(wanted) ? wanted : status.models[0]!;
      if (wanted && model !== wanted) ctx.log(`Model ${wanted} is not listed for the ChatGPT sign-in; using ${model}`);
      const research = ctx.job.profile === "research";
      const configPath = resolveInside(ctx.dirs.sandbox, "opencode.json");
      writeFileSync(configPath, JSON.stringify(chatGptConfig(model, research), null, 2));
      ctx.log(`Profile: ${ctx.job.profile ?? "worker default"}; ChatGPT (${model}) through OpenCode ${status.version}, ChatGPT sign-in only, read-only, shell ${research ? "denied, web allowed" : "and web denied"}; new session`);
      const args = chatGptArgs(c.prefixArgs, model, ctx.job.prompt);
      assertNoBypass(args.slice(0, -1));
      let text = "";
      const usage: Usage = { inputTokens: null, outputTokens: null, source: "subscription" };
      const r = await launch(ctx, {
        command: c.command, args, cwd: ctx.cwd, env: ctx.env({ OPENCODE_CONFIG: configPath, OPENCODE_DISABLE_AUTOUPDATE: "1" }),
        timeoutMs: ctx.job.limits.timeoutMs, signal: ctx.signal, maxStdoutChars: 8_000_000,
        onLine: (line, stream) => {
          if (stream === "stderr") { if (line.trim()) ctx.log(`stderr: ${clip(stripAnsi(line), 300)}`); return; }
          const event = parseLine(line);
          if (!event) return;
          const part = obj(event.part);
          if (part.type === "text" && typeof part.text === "string") { text += (text ? "\n" : "") + part.text; ctx.log(clip(part.text.replace(/\s+/g, " "), 400)); }
          else if (part.type === "tool" && typeof part.tool === "string") {
            const state = obj(part.state);
            const input = obj(state.input);
            const target = [input.filePath, input.path, input.pattern].find((v) => typeof v === "string") as string | undefined;
            ctx.log(`tool: ${part.tool}${target ? ` ${clip(target, 160)}` : ""}${state.status === "error" ? ` (refused or failed: ${clip(String(state.error ?? ""), 160)})` : ""}`);
          } else if (part.type === "step-finish") {
            const tokens = obj(part.tokens);
            usage.inputTokens = (usage.inputTokens ?? 0) + (num(tokens.input) ?? 0);
            usage.outputTokens = (usage.outputTokens ?? 0) + (num(tokens.output) ?? 0) + (num(tokens.reasoning) ?? 0);
          }
        },
      });
      if (r.killed || r.code !== 0) throw processFailure(r, "ChatGPT");
      if (!text.trim()) throw new ExecError("ChatGPT finished without output", true);
      ctx.log(`ChatGPT finished: ${usage.inputTokens ?? "unknown"} input and ${usage.outputTokens ?? "unknown"} output tokens (ChatGPT subscription)`);
      return { output: clip(text.trim(), ctx.job.limits.maxOutputChars), usage };
    },
  };
}

export function buildExecutors(config: WorkerConfig, npmRoot: () => string | null = npmGlobalRoot, via?: SpawnVia): Executor[] {
  const e = config.executors;
  const out: Executor[] = [];
  const endpoint = e.ollama?.endpoint ?? "http://127.0.0.1:11434";
  if (e.ollama?.enabled) out.push(ollamaExecutor(e.ollama));
  if (e.opencode?.enabled) out.push(openCodeExecutor(e.opencode, endpoint));
  if (e.claude_code?.enabled) out.push(claudeCodeExecutor(e.claude_code, npmRoot, via));
  if (e.codex?.enabled) out.push(codexExecutor(e.codex));
  if (e.gemini?.enabled) out.push(geminiExecutor(e.gemini));
  if (e.grok?.enabled) out.push(grokExecutor(e.grok));
  if (e.chatgpt?.enabled) out.push(chatGptExecutor(e.chatgpt));
  return out;
}
