import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, parse, resolve, sep } from "node:path";
import { z } from "zod";
import { workerIdSchema, workerModes } from "../../src/lib/mission/workers/protocol.ts";

/**
 * The worker's own configuration: %LOCALAPPDATA%\MissionWorker\worker.json on Windows. The folder is restricted to the
 * signed-in user and SYSTEM, because the file holds the worker secret.
 */
const command = z.strictObject({ command: z.string().min(1).max(400), prefixArgs: z.array(z.string().max(400)).max(8).default([]) });
/** Where the OpenCode desktop app keeps its command line. The npm "opencode" on PATH is an older program and is never used. */
export function defaultChatGptCli(appData: string | undefined = process.env.APPDATA): string {
  return join(appData ?? join(homedir(), "AppData", "Roaming"), "ai.opencode.desktop", "cli", "2.4.5-x64", "opencode-cli.exe");
}
const modelList = z.array(z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/)).max(16);

export const configSchema = z.strictObject({
  server: z.string().url(),
  workerId: workerIdSchema.nullable(),
  secret: z.string().regex(/^[A-Za-z0-9_-]{32,128}$/).nullable(),
  name: z.string().regex(/^[A-Za-z0-9 ._-]{2,40}$/),
  mode: z.enum(workerModes),
  /** Where job folders live. Defaults to the config folder. */
  dataDir: z.string().min(3).max(260).nullable(),
  /** Owner-approved repositories by id. Jobs name an id, never a path. */
  repos: z.record(z.string().regex(/^[a-z][a-z0-9-]{1,31}$/), z.strictObject({ path: z.string().min(3).max(260), projects: z.array(z.string().regex(/^[a-z][a-z0-9-]{1,31}$/)).max(20) })).default({}),
  /**
   * The one folder creative hand-offs from Ozo may work in: the owner's own video project, which already has its CLAUDE.md and
   * its video tools configured for Claude Code. A job never names a path; it only says it is creative work, and the worker uses
   * this folder or refuses. Absent means this worker refuses creative work. `readOnlyDirs` are the media folders Claude Code
   * may read and never edit. `mcpServer` is the name of the video tools server in Claude Code's own configuration.
   */
  creativeWorkspace: z.strictObject({
    path: z.string().min(3).max(260),
    readOnlyDirs: z.array(z.string().min(3).max(260)).max(8).default([]),
    mcpServer: z.string().regex(/^[A-Za-z0-9_-]{1,40}$/).default("davinci"),
    /** Further Claude Code tools for creative jobs (for example a Remotion command). Bash tools are given only when the owner allows renders for that job. */
    allowedTools: z.array(z.string().regex(/^[A-Za-z]+(\([^()\r\n]{1,80}\))?$/)).max(20).default([]),
  }).optional(),
  executors: z.strictObject({
    ollama: z.strictObject({ enabled: z.boolean(), endpoint: z.string().url().default("http://127.0.0.1:11434"), models: modelList }).optional(),
    opencode: command.extend({ enabled: z.boolean(), models: modelList, allowEdits: z.boolean().default(false) }).optional(),
    claude_code: command.extend({ enabled: z.boolean(), allowedTools: z.array(z.string().regex(/^[A-Za-z]+(\([^()\r\n]{1,80}\))?$/)).max(30).optional(), maxTurns: z.number().int().min(1).max(200).default(40) }).optional(),
    codex: command.extend({ enabled: z.boolean() }).optional(),
    // "antigravity" is Google's Antigravity CLI (agy), which signs in with a personal Google account. "gemini-cli" is the
    // older Gemini CLI, which Google no longer lets personal accounts use (found 6 December 2026).
    gemini: command.extend({ enabled: z.boolean(), cli: z.enum(["gemini-cli", "antigravity"]).default("gemini-cli"), maxTurns: z.number().int().min(1).max(200).default(30) }).optional(),
    // ChatGPT through the OpenCode desktop app's own command line (2.4 or newer) and the owner's "Sign in with ChatGPT".
    chatgpt: z.strictObject({ enabled: z.boolean(), command: z.string().min(1).max(400).default(() => defaultChatGptCli()), prefixArgs: z.array(z.string().max(400)).max(8).default([]), model: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/).optional() }).optional(),
    grok: command.extend({ enabled: z.boolean(), maxTurns: z.number().int().min(1).max(200).default(30) }).optional(),
  }).default({}),
});
export type WorkerConfig = z.infer<typeof configSchema>;

export function defaultConfigDir(): string {
  const base = process.env.LOCALAPPDATA ?? join(homedir(), ".local", "share");
  return join(base, "MissionWorker");
}

/** Mission Control must be reached over HTTPS on the tailnet. Plain HTTP is accepted only on this machine, for tests. */
export function checkServerUrl(raw: string): string | null {
  let url: URL;
  try { url = new URL(raw); } catch { return "the server address is not a URL"; }
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const loopback = host === "127.0.0.1" || host === "::1" || host === "localhost";
  if (url.protocol === "http:" && loopback) return null;
  if (url.protocol !== "https:") return "the server address must use https";
  const tailnetIp = /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}$/.test(host);
  if (!host.endsWith(".ts.net") && !tailnetIp) return "the server must be on the tailnet (a .ts.net name or a 100.64.0.0/10 address)";
  if (url.username || url.password || url.search || url.hash) return "the server address must not carry credentials or a query";
  return null;
}

/** The local model runtime must be on this machine. */
export function checkLoopbackEndpoint(raw: string): boolean {
  try {
    const url = new URL(raw);
    return url.protocol === "http:" && ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname);
  } catch {
    return false;
  }
}

export function loadConfig(dir = defaultConfigDir()): WorkerConfig {
  const file = join(dir, "worker.json");
  if (!existsSync(file)) throw new Error(`no worker configuration at ${file}; run the enrol command first`);
  const config = configSchema.parse(JSON.parse(readFileSync(file, "utf8")));
  const urlProblem = checkServerUrl(config.server);
  if (urlProblem) throw new Error(urlProblem);
  const creativeProblem = checkCreativeConfig(config.creativeWorkspace, config.dataDir ?? dir);
  if (creativeProblem) throw new Error(creativeProblem);
  if (config.executors.ollama && !checkLoopbackEndpoint(config.executors.ollama.endpoint)) throw new Error("the Ollama endpoint must be on this machine (127.0.0.1)");
  return config;
}

/** The commands that restrict a folder to the current user and SYSTEM (Windows). Exported so it can be checked without running it. */
export function restrictCommand(dir: string, user = process.env.USERNAME ?? ""): { command: string; args: string[] } {
  const icacls = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "icacls.exe");
  return { command: icacls, args: [dir, "/inheritance:r", "/grant:r", `${user}:(OI)(CI)F`, "SYSTEM:(OI)(CI)F"] };
}

export function restrictDir(dir: string): void {
  if (process.platform === "win32") {
    if (!process.env.USERNAME) throw new Error("USERNAME is not set; cannot restrict the configuration folder");
    const { command, args } = restrictCommand(dir);
    const r = spawnSync(command, args, { stdio: "ignore", windowsHide: true, timeout: 20_000 });
    if (r.status !== 0) throw new Error("could not restrict the configuration folder with icacls");
  } else {
    chmodSync(dir, 0o700);
  }
}

export function saveConfig(config: WorkerConfig, dir = defaultConfigDir()): string {
  configSchema.parse(config);
  mkdirSync(dir, { recursive: true });
  restrictDir(dir);
  const file = join(dir, "worker.json");
  const temp = `${file}.tmp`;
  writeFileSync(temp, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  renameSync(temp, file);
  return file;
}

/** Resolves `child` under `root` and refuses anything that escapes it. */
export function resolveInside(root: string, ...parts: string[]): string {
  const base = resolve(root);
  const full = resolve(base, ...parts);
  if (full !== base && !full.startsWith(base.endsWith(sep) ? base : base + sep)) throw new Error("path escapes the worker folder");
  return full;
}

const same = (a: string, b: string) => (process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b);
/** Is `child` the same as, or inside, `parent`? Plain path arithmetic after resolving both; no filesystem access. */
export function isInsideOrSame(parent: string, child: string): boolean {
  const p = resolve(parent);
  const c = resolve(child);
  if (same(p, c)) return true;
  const base = p.endsWith(sep) ? p : p + sep;
  return process.platform === "win32" ? c.toLowerCase().startsWith(base.toLowerCase()) : c.startsWith(base);
}

/**
 * A problem with the creative workspace setting, or null. The folder must be an absolute path that is not a drive or file
 * system root, must not hold or sit inside the worker's own data folder, and must not overlap a read-only media folder (the
 * project is where Claude Code writes, the media library is where it only reads).
 */
export function checkCreativeConfig(c: WorkerConfig["creativeWorkspace"], dataDir: string): string | null {
  if (!c) return null;
  const folders = [c.path, ...c.readOnlyDirs];
  if (folders.some((f) => !isAbsolute(f))) return "the creative workspace and its read-only folders must be absolute paths";
  if (folders.some((f) => same(parse(resolve(f)).root, resolve(f)))) return "the creative workspace and its read-only folders must not be a drive or root folder";
  if (isInsideOrSame(c.path, dataDir) || isInsideOrSame(dataDir, c.path)) return "the creative workspace must not overlap the worker's own data folder";
  for (const ro of c.readOnlyDirs) if (isInsideOrSame(ro, c.path) || isInsideOrSame(c.path, ro)) return "the creative workspace must not overlap a read-only media folder";
  return null;
}
