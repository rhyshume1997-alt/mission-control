import { existsSync, readdirSync, statSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { chatGptVersionOk, parseOpenAiModels, openAiConnection } from "./executors.ts";

/**
 * A read-only diagnosis of why the desktop worker reports "chatgpt not available" (worker log) or "chatgpt (not verified)" (Agents page).
 *
 * It does exactly what the worker's own check does and nothing more: it looks for the OpenCode desktop app's command line, runs the
 * same three read-only questions the worker asks it (`--version`, `models`, `auth list`), and reports each answer as a pass or fail line.
 * It never signs in, never stores or prints a token, never calls an API or a network address itself, never changes configuration, and
 * never starts a job. `models` and `auth list` are local listings; if the owner would rather run no program at all, `staticOnly`
 * stops after the file checks. ChatGPT's plan sign-in is the only route: a connection by API key is reported as a failure, never used.
 */
export type CheckId = "config" | "binary" | "runs" | "version" | "models" | "sign_in" | "billing" | "timing" | "clearance";
export type Finding = { id: CheckId; status: "pass" | "fail" | "skipped" | "info"; line: string; fix?: string };

/** What the diagnosis may touch. Production wiring is `fileProbe`; tests give a fake. Nothing here can write. */
export type Probe = {
  isFile(path: string): boolean;
  /** The names in a folder, or [] if it cannot be read. */
  list(path: string): string[];
  /** Runs the CLI with these arguments (the diagnosis only ever passes the three read-only ones) and returns stdout when it exits 0 in time, otherwise null. */
  run(args: string[]): Promise<string | null>;
  /** The names (never values) of environment variables set in this shell. */
  envNames(): string[];
  /** Milliseconds since an epoch. Tests advance this. The real script leaves it unset, which means `Date.now`. */
  now?(): number;
};

export type DiagnosisInput = {
  command: string;
  prefixArgs: string[];
  /** `executors.chatgpt` from worker.json when the owner passed it; null when no config was given. Only `enabled` and `command` are ever read. */
  configured: { enabled: boolean; command?: string } | null | undefined;
  staticOnly?: boolean;
};

export const diagnosisCommands = { version: ["--version"], models: ["models"], authList: ["auth", "list"] } as const;

/**
 * The same limits as `chatGptStatus` and `chatGptExecutor.info` in `executors.ts`: `--version` 8 seconds, each listing
 * 15 seconds, and the worker gives up on the whole check after 20 seconds.
 */
export const chatGptCheckLimits = { versionMs: 8_000, listMs: 15_000, overallMs: 20_000 } as const;

/** Per-command limit for one of the three read-only questions. Anything else still gets the listing limit, never a longer one. */
export function diagnosisTimeoutMs(args: readonly string[]): number {
  return args.includes("--version") ? chatGptCheckLimits.versionMs : chatGptCheckLimits.listMs;
}

/**
 * The only fields the diagnosis may take from worker.json. The worker secret, tokens and any other key are discarded
 * and never returned. `prefixArgs` keeps short strings only (the same cap as the worker config) so a stray value cannot
 * be treated as an argument.
 */
export type ChatGptConfigSlice = { enabled: boolean; command?: string; prefixArgs: string[] };

export function readChatGptConfig(json: string): ChatGptConfigSlice {
  let parsed: unknown;
  try { parsed = JSON.parse(json); } catch { throw new Error("config is not JSON"); }
  const executors = parsed && typeof parsed === "object" ? (parsed as { executors?: unknown }).executors : undefined;
  const chatgpt = executors && typeof executors === "object" ? (executors as { chatgpt?: unknown }).chatgpt : undefined;
  if (!chatgpt || typeof chatgpt !== "object") return { enabled: false, prefixArgs: [] };
  const row = chatgpt as { enabled?: unknown; command?: unknown; prefixArgs?: unknown };
  const prefixArgs = Array.isArray(row.prefixArgs) ? row.prefixArgs.filter((item): item is string => typeof item === "string" && item.length > 0 && item.length <= 400).slice(0, 8) : [];
  return { enabled: row.enabled === true, prefixArgs, ...(typeof row.command === "string" ? { command: row.command } : {}) };
}

/** Sibling versions of the desktop app's CLI, newest name last: the default path names one version folder, so an app update leaves it empty. */
export function siblingCliVersions(command: string, probe: Probe): string[] {
  // <APPDATA>\ai.opencode.desktop\cli\<version>\opencode-cli.exe
  const versionDir = dirname(command);
  const cliDir = dirname(versionDir);
  const exe = command.slice(versionDir.length + 1);
  return probe.list(cliDir).filter((v) => probe.isFile(join(cliDir, v, exe))).sort();
}

export async function diagnoseChatGpt(input: DiagnosisInput, probe: Probe): Promise<Finding[]> {
  const out: Finding[] = [];
  const add = (f: Finding) => { out.push(f); return f; };
  const skipRest = (from: CheckId[]) => { for (const id of [...from, "timing" as CheckId]) add({ id, status: "skipped", line: `${id}: not checked (an earlier check failed)` }); };

  // 1. Is ChatGPT even switched on for this worker? If not, the worker builds no ChatGPT executor and never lists it.
  if (input.configured === null || input.configured === undefined) add({ id: "config", status: "info", line: "config: worker.json was not read (pass --config to check that ChatGPT is enabled)" });
  else if (input.configured.enabled !== true) {
    add({ id: "config", status: "fail", line: "config: executors.chatgpt is not enabled in worker.json, so the worker never checks or lists ChatGPT", fix: "Set executors.chatgpt.enabled to true in worker.json and restart the worker (the owner does this; this tool changes nothing)." });
  } else add({ id: "config", status: "pass", line: "config: executors.chatgpt is enabled in worker.json" });

  // 2. The OpenCode desktop app's own command line.
  if (!isAbsolute(input.command)) add({ id: "binary", status: "fail", line: `binary: the command "${input.command}" is not an absolute path; the worker only uses the desktop app's own command line`, fix: "Set executors.chatgpt.command to the full path of opencode-cli.exe inside the OpenCode desktop app's folder." });
  else if (!probe.isFile(input.command)) {
    const siblings = siblingCliVersions(input.command, probe);
    add({ id: "binary", status: "fail", line: `binary: not found at ${input.command}`, fix: siblings.length ? `The desktop app now has CLI version folder(s) ${siblings.join(", ")}. Set executors.chatgpt.command to that folder's opencode-cli.exe, then restart the worker.` : "Install the OpenCode desktop app (version 2.4 or newer) and sign in with ChatGPT there, then set executors.chatgpt.command to its opencode-cli.exe." });
  } else add({ id: "binary", status: "pass", line: `binary: found ${input.command}` });
  if (out.find((f) => f.id === "binary")!.status === "fail") { skipRest(["runs", "version", "models", "sign_in", "billing"]); add(clearance()); return out; }
  if (input.staticOnly) { skipRest(["runs", "version", "models", "sign_in", "billing"]); add(clearance()); return out; }

  // 3. It starts and answers --version.
  const now = () => probe.now?.() ?? Date.now();
  const startedAt = now();
  const versionText = await probe.run([...input.prefixArgs, ...diagnosisCommands.version]);
  const version = versionText ? (versionText.split(/\r?\n/)[0] ?? "").trim().slice(0, 80) : null;
  if (!version) { add({ id: "runs", status: "fail", line: "runs: the command line did not answer --version (exit non-zero, blocked, or no answer within 8 seconds)", fix: "Run `<command> --version` yourself in a normal terminal. If Windows blocks it, or it is slow to start the first time, run it once by hand, then restart the worker." }); skipRest(["version", "models", "sign_in", "billing"]); add(clearance()); return out; }
  add({ id: "runs", status: "pass", line: `runs: answered --version: ${version}` });

  // 4. Version 2.4 or newer.
  if (!chatGptVersionOk(version)) { add({ id: "version", status: "fail", line: `version: ${version} is older than 2.4; the npm package (1.x) cannot read the desktop app's sign-in`, fix: "Point executors.chatgpt.command at the OpenCode desktop app's CLI (2.4 or newer), not the npm `opencode` on PATH." }); skipRest(["models", "sign_in", "billing"]); add(clearance()); return out; }
  add({ id: "version", status: "pass", line: `version: ${version} is 2.4 or newer` });

  // 5. An openai model is listed, which only happens once OpenAI is connected.
  const models = parseOpenAiModels((await probe.run([...input.prefixArgs, ...diagnosisCommands.models])) ?? "");
  if (!models.length) add({ id: "models", status: "fail", line: "models: no openai/... model is listed, so OpenAI is not connected in this OpenCode (or the listing did not answer in time)", fix: "Open the OpenCode desktop app as the same Windows user the worker runs as and choose Sign in with ChatGPT. Do not enter an API key." });
  else add({ id: "models", status: "pass", line: `models: ${models.length} openai model(s) listed (${models.slice(0, 3).join(", ")}${models.length > 3 ? ", ..." : ""})` });

  // 6 and 7. How OpenAI is connected. Only the ChatGPT sign-in is accepted; an API key is a failure, never a fallback.
  const connection: string = openAiConnection((await probe.run([...input.prefixArgs, ...diagnosisCommands.authList])) ?? "");
  if (connection === "api_key") {
    add({ id: "billing", status: "fail", line: "billing: OpenAI is connected with an API key, which is billed. The worker refuses it and never falls back to it", fix: "In the OpenCode desktop app remove the OpenAI API key and use Sign in with ChatGPT instead." });
    add({ id: "sign_in", status: "fail", line: "sign_in: not the ChatGPT plan sign-in (an API key is connected)" });
  } else {
    add({ id: "billing", status: "pass", line: "billing: no API key is connected for OpenAI" });
    if (connection === "chatgpt_sign_in") add({ id: "sign_in", status: models.length ? "pass" : "fail", line: models.length ? "sign_in: OpenAI is connected through the ChatGPT plan sign-in" : "sign_in: a ChatGPT sign-in is listed but no model is available (it may have expired)", ...(models.length ? {} : { fix: "Open the OpenCode desktop app and sign in with ChatGPT again." }) });
    else if (connection === "none") add({ id: "sign_in", status: "fail", line: "sign_in: OpenAI is not connected in OpenCode", fix: "Open the OpenCode desktop app as the same Windows user the worker runs as and choose Sign in with ChatGPT." });
    else add({ id: "sign_in", status: "fail", line: "sign_in: could not confirm that OpenAI is the ChatGPT sign-in, so the worker does not use it", fix: "Sign in with ChatGPT again in the OpenCode desktop app; if this persists, send this output to the developer." });
  }
  // The worker gives up on the whole ChatGPT check after 20 seconds (executors.ts, chatGptExecutor.info): a slow start is a failure of its own.
  const elapsed = now() - startedAt;
  if (elapsed > chatGptCheckLimits.overallMs) add({ id: "timing", status: "fail", line: `timing: the three questions took ${Math.round(elapsed / 1000)} seconds; the worker gives up after 20 and reports "OpenCode did not answer in time"`, fix: "Start the OpenCode desktop app once so its command line is warm, close other heavy programs, and check again. If it stays slow, tell the developer: the worker's limit is too short for this PC." });
  else add({ id: "timing", status: "pass", line: `timing: the three questions took ${(elapsed / 1000).toFixed(1)} seconds (the worker's limit is 20)` });
  add(clearance());
  return out;

  function clearance(): Finding {
    return { id: "clearance", status: "info", line: "clearance: ChatGPT is read-only and is never used for work started from a device (a permanent rule); it is not part of the Codex, Gemini or Grok containment work, and passing every line above clears nothing new" };
  }
}

/** Plain lines: PASS, FAIL, SKIP or INFO, then the finding; each FAIL is followed by its fix. Also reports whether API-key variables are set in this shell (names only). */
export function renderDiagnosis(findings: Finding[], envNames: string[]): string[] {
  const label = { pass: "PASS", fail: "FAIL", skipped: "SKIP", info: "INFO" } as const;
  const lines: string[] = [];
  for (const f of findings) { lines.push(`${label[f.status]}  ${f.line}`); if (f.status === "fail" && f.fix) lines.push(`      fix: ${f.fix}`); }
  const keys = envNames.filter((n) => /^OPENAI_/i.test(n));
  if (keys.length) lines.push(`INFO  ${keys.join(", ")} ${keys.length > 1 ? "are" : "is"} set in this shell. The worker never passes it to ChatGPT or any job, and this tool did not read it.`);
  const first = findings.find((f) => f.status === "fail");
  const skipped = findings.some((f) => f.status === "skipped");
  if (first?.id === "config") lines.push("RESULT  ChatGPT is switched off in worker.json (check: config), so the worker does not list it. That is a different line from \"not available\".");
  else if (first) lines.push(`RESULT  ChatGPT would be reported "not available". First failing check: ${first.id}.`);
  else if (skipped) lines.push("RESULT  No check failed, but some were not run, so ChatGPT is not confirmed.");
  else lines.push("RESULT  Every check passed: the worker should list ChatGPT as verified (it still only does read-only work, and is never started from a device).");
  return lines;
}

/** The real filesystem, read only. */
export const fileProbe = { isFile: (p: string) => { try { return existsSync(p) && statSync(p).isFile(); } catch { return false; } }, list: (p: string) => { try { return readdirSync(p); } catch { return []; } } };
