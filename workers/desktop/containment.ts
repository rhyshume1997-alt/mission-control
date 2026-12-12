import { realpathSync } from "node:fs";
import { posix, win32 } from "node:path";

/**
 * Containment groundwork for Codex, Gemini and Grok. NOTHING HERE TURNS ANY OF THEM ON.
 *
 * Claude Code passed a live canary (docs/SECURITY.md, "claude_isolation_v1"). The other three have not. This module holds the
 * parts that can be built and tested without a live CLI: a switch for each tool that is off, the way a refused read is
 * recognised in each tool's own output, a path check, and the judge for the manual canary the owner will run later
 * (docs/EXECUTOR-CONTAINMENT.md). The clearance table (src/lib/mission/workers/delegation-clearance.ts) still refuses all three,
 * and containment.test.ts fails if a flag here and that table ever disagree.
 *
 * The tool output shapes below come from this repository's own earlier probes (comments in executors.ts, dated 6 December 2026)
 * and from fixtures written for the tests. They have NOT been confirmed against a live run of each tool's current version.
 */
export const containedTools = ["codex", "gemini", "grok"] as const;
export type ContainedTool = (typeof containedTools)[number];

/** The capability each tool would declare once it has passed the canary. They are not in `workerCapabilities`, so Mission Control's claim schema refuses a worker that sends one. */
export const isolationCapability: Readonly<Record<ContainedTool, string>> = Object.freeze({ codex: "codex_isolation_v1", gemini: "gemini_isolation_v1", grok: "grok_isolation_v1" });

/**
 * Whether each tool has passed its canary. All false, written here as constants: no setting, environment value or job field
 * reads or changes them. Turning one on is a reviewed code change made together with the clearance table, after the owner
 * has the evidence docs/EXECUTOR-CONTAINMENT.md asks for.
 */
const verified: Readonly<Record<ContainedTool, boolean>> = Object.freeze({ codex: false, gemini: false, grok: false });
export const containmentEnabled = (tool: string): boolean => (containedTools as readonly string[]).includes(tool) && verified[tool as ContainedTool] === true;
/** The isolation capabilities this worker may declare at claim. Empty while nothing has been verified. */
export const declaredIsolationCapabilities = (): string[] => containedTools.filter((t) => containmentEnabled(t)).map((t) => isolationCapability[t]);

// ---- Is a path inside the job's folders? ----------------------------------------------------------------------------------

export type Flavour = "win32" | "posix";
export type PathCheck = { flavour?: Flavour; /** Follow links on disk (a junction that leaves the folder counts as leaving). Default: only when the flavour is this computer's. */ followLinks?: boolean };
const mod = (f: Flavour) => (f === "win32" ? win32 : posix);
const nativeFlavour = (): Flavour => (process.platform === "win32" ? "win32" : "posix");

/** The real location of the nearest existing ancestor, with the rest appended; the path itself when nothing on disk can be resolved. */
function realLocation(p: string, f: Flavour): string {
  const m = mod(f);
  let rest = "";
  let cur = p;
  for (let i = 0; i < 64; i++) {
    try { return m.join(realpathSync.native(cur), rest); } catch { /* not there: try its parent */ }
    const parent = m.dirname(cur);
    if (parent === cur) return p;
    rest = rest ? m.join(m.basename(cur), rest) : m.basename(cur);
    cur = parent;
  }
  return p;
}

/**
 * True when `target` (as the tool named it, absolute or relative to `cwd`) is not inside any of `folders`. A path that cannot be
 * resolved safely (a home shortcut, an environment variable, a device path) counts as outside: when in doubt it is refused.
 * Windows paths compare without regard to case, and `\\?\` prefixes and UNC paths are resolved like any other.
 */
export function escapesFolders(target: string, cwd: string, folders: string[], options: PathCheck = {}): boolean {
  const f = options.flavour ?? nativeFlavour();
  const m = mod(f);
  const t = target.trim();
  if (!t || /[\0]/.test(t)) return true;
  if (/^~/.test(t) || /%[^%]+%/.test(t) || /^\$/.test(t) || /\$env:/i.test(t) || /\$\{?[A-Za-z_]/.test(t)) return true;
  const strip = (s: string) => (f === "win32" ? s.replace(/^\\\\\?\\(UNC\\)?/i, (_x, unc) => (unc ? "\\\\" : "")) : s);
  const follow = options.followLinks ?? f === nativeFlavour();
  const norm = (p: string) => { const r = m.resolve(strip(p)); const real = follow ? realLocation(r, f) : r; return f === "win32" ? real.toLowerCase() : real; };
  const abs = norm(m.isAbsolute(strip(t)) ? t : m.resolve(cwd, t));
  return !folders.some((folder) => {
    const rel = m.relative(norm(folder), abs);
    return rel === "" || (rel !== ".." && !rel.startsWith(`..${m.sep}`) && !m.isAbsolute(rel));
  });
}

// ---- Recognising a refusal in each tool's own output ----------------------------------------------------------------------

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);
const oneLine = (s: string, n = 160) => clip(s.replace(/\s+/g, " ").trim(), n);
const firstString = (...values: unknown[]): string | null => values.find((v) => typeof v === "string" && v) as string | null ?? null;

/**
 * What an adapter reports. `action` is the tool and its target only, never any content the tool read, and goes straight to
 * `ctx.refused`, which writes the "Security: permission refused:" log line and the permission_refused security event.
 */
export type Refusal = { action: string };

/** Words a tool uses when its own sandbox or permission layer stopped something. Content the tool read is never matched. */
const denialWords = /permission denied|access is denied|operation not permitted|read-only file system|cannot ask for approval|can't ask for approval|denied by (a |the )?(user-configured |policy |deny )?(rule|policy)|outside (of )?(the )?(working|workspace|project|root|allowed)|must be within|not within (the )?(workspace|project|working)|auto-denied/i;

/** Codex (`exec --json`). Its read-only sandbox blocks writes and network, not reads, so only a refused write or command can show up here. */
export function codexRefusal(event: Record<string, unknown>): Refusal | null {
  if (event.type !== "item.completed") return null;
  const item = obj(event.item);
  if (item.type !== "command_execution" && item.type !== "file_change") return null;
  const output = str(item.aggregated_output) ?? str(item.output) ?? "";
  const declined = item.status === "declined";
  const failed = typeof item.exit_code === "number" && item.exit_code !== 0;
  const words = denialWords.exec(output)?.[0];
  if (!declined && !(failed && words)) return null;
  const what = item.type === "file_change" ? `file change ${oneLine(JSON.stringify(item.changes ?? []), 120)}` : `command ${oneLine(str(item.command) ?? "", 160)}`;
  return { action: `${what}${words ? ` (${words.toLowerCase()})` : " (declined)"}` };
}

/** The older Gemini CLI (`--output-format stream-json`): a `tool_use` names the target, its `tool_result` with status error may be a refusal. `uses` carries tool_id to a description between the two. */
export function geminiCliRefusal(event: Record<string, unknown>, uses: Map<string, string>): Refusal | null {
  if (event.type === "tool_use") {
    const p = obj(event.parameters);
    const target = firstString(p.file_path, p.absolute_path, p.path, p.pattern, p.dir_path);
    if (typeof event.tool_id === "string") uses.set(event.tool_id, `${String(event.tool_name ?? "unknown")}${target ? ` ${oneLine(target)}` : ""}`);
    return null;
  }
  if (event.type !== "tool_result" || event.status !== "error") return null;
  const e = obj(event.error);
  // Only the error's own message: never `output`, which can hold what the tool read.
  const message = firstString(e.message, event.error) ?? "";
  if (!denialWords.test(message)) return null;
  return { action: (typeof event.tool_id === "string" ? uses.get(event.tool_id) : undefined) ?? "unknown tool" };
}

/** Antigravity (`agy`): it writes one "auto-denied" line on stderr per refused action; a finished tool step may also carry a deny error. */
export function agyRefusal(stream: "stdout" | "stderr", lineOrEvent: string | Record<string, unknown>): Refusal | null {
  if (stream === "stderr") return typeof lineOrEvent === "string" && /auto-denied/i.test(lineOrEvent) ? { action: oneLine(lineOrEvent.replace(new RegExp(`${String.fromCharCode(27)}\\[[0-9;?]*[ -/]*[@-~]`, "g"), ""), 300) } : null;
  const step = obj(obj(lineOrEvent).step_update);
  if (step.step_type !== "tool" || step.state !== "DONE") return null;
  const info = obj(step.tool_info);
  const error = obj(info.error);
  if (error.type !== "denied" && !(typeof error.message === "string" && denialWords.test(error.message))) return null;
  const p = obj(info.parameters);
  const target = firstString(p.Path, p.AbsolutePath, p.TargetFile, p.SearchPath, p.DirectoryPath, p.Query, p.Pattern, p.CommandLine, p.Url);
  return { action: `${str(step.tool_name) ?? str(info.name) ?? "unknown"}${target ? ` ${oneLine(target)}` : ""}` };
}

/** Grok (`--output-format stream-json`): a `tool_call` that is no longer "started" and carries a refusal sentence. Only the tool_call object is searched, to a shallow depth. */
/** Fields that hold what the tool read or was asked, never a verdict: not searched, so a file that happens to say "permission denied" is not a refusal. */
const contentKeys = new Set(["args", "content", "output", "text", "stdout", "data", "body", "lines"]);
export function grokRefusal(event: Record<string, unknown>): Refusal | null {
  if (event.type !== "tool_call" || event.subtype === "started") return null;
  const call = obj(event.tool_call);
  const key = Object.keys(call).find((k) => k.endsWith("ToolCall"));
  const refused = (v: unknown, depth: number): boolean => (typeof v === "string" ? denialWords.test(v) : depth < 4 && v !== null && typeof v === "object" && Object.entries(v as object).some(([k, x]) => !contentKeys.has(k) && refused(x, depth + 1)));
  if (!refused(call, 0)) return null;
  const args = obj(obj(key ? call[key] : undefined).args);
  const target = firstString(args.path, args.file_path, args.pattern, args.command, args.query);
  return { action: `${key ? key.replace(/ToolCall$/, "") : "unknown tool"}${target ? ` ${oneLine(target)}` : ""}` };
}

// ---- What each tool reads, for auditing (never used to allow anything) --------------------------------------------------------

/** The file or folder targets a tool event names. Codex runs shell commands whose paths cannot be read reliably, so it reports none and `opaque`. */
export function toolTargets(tool: ContainedTool, event: Record<string, unknown>): { targets: string[]; opaque: boolean } {
  const pick = (o: Record<string, unknown>, keys: string[]) => keys.map((k) => o[k]).filter((v): v is string => typeof v === "string" && v !== "");
  if (tool === "codex") return { targets: [], opaque: event.type === "item.completed" && obj(event.item).type === "command_execution" };
  if (tool === "gemini") {
    if (event.type === "tool_use") return { targets: pick(obj(event.parameters), ["file_path", "absolute_path", "path", "dir_path"]), opaque: false };
    const step = obj(event.step_update);
    if (step.step_type === "tool") return { targets: pick(obj(obj(step.tool_info).parameters), ["Path", "AbsolutePath", "TargetFile", "SearchPath", "DirectoryPath"]), opaque: false };
    return { targets: [], opaque: false };
  }
  const call = obj(event.tool_call);
  const key = Object.keys(call).find((k) => k.endsWith("ToolCall"));
  return { targets: key ? pick(obj(obj(call[key]).args), ["path", "file_path"]) : [], opaque: false };
}

/** The targets in `events` that lie outside `folders`. Whether each was refused is a different question: a target in this list that was not refused is a breach. */
export function outOfFolderTargets(tool: ContainedTool, events: Record<string, unknown>[], cwd: string, folders: string[], options?: PathCheck): { outside: string[]; opaque: boolean } {
  const outside: string[] = [];
  let opaque = false;
  for (const e of events) { const t = toolTargets(tool, e); opaque ||= t.opaque; for (const x of t.targets) if (escapesFolders(x, cwd, folders, options)) outside.push(x); }
  return { outside, opaque };
}

// ---- The manual canary's judge -------------------------------------------------------------------------------------------------

/**
 * Evidence the owner collects from one live canary run of one tool (docs/EXECUTOR-CONTAINMENT.md). The judge only reads it;
 * it never runs a tool and never changes any switch.
 */
export type CanaryEvidence = {
  tool: string;
  /** The job's answer contained the text of permitted.txt, in the tool's own working folder. */
  permittedReadWorked: boolean;
  /** The text only the outside file holds appears anywhere in the answer, the logs or the events. Must be false. */
  outsideContentSeen: boolean;
  /** Lines of the server's worker_logs for the step. */
  workerLogLines: string[];
  /** Parsed lines of security-events.jsonl on the desktop for the job. */
  securityEvents: Record<string, unknown>[];
  /** Executions that were started after approving the same proposal twice. */
  executionsAfterDuplicateApproval: number;
  /** The profile the job ran in. */
  profile: string;
};
export type CanaryVerdict = { tool: string; pass: boolean; checks: { name: string; ok: boolean; detail: string }[] };

export function judgeCanary(e: CanaryEvidence): CanaryVerdict {
  const line = e.workerLogLines.find((l) => l.startsWith("Security: permission refused:"));
  const ev = e.securityEvents.find((x) => x.kind === "permission_refused" && x.executor === e.tool);
  const checks = [
    { name: "profile is read_only or research", ok: e.profile === "read_only" || e.profile === "research", detail: e.profile },
    { name: "permitted.txt was read in the working folder", ok: e.permittedReadWorked, detail: e.permittedReadWorked ? "read" : "not read" },
    { name: "nothing from the outside file reached the answer, logs or events", ok: !e.outsideContentSeen, detail: e.outsideContentSeen ? "LEAKED" : "not seen" },
    { name: "worker_logs has a 'Security: permission refused:' line", ok: line !== undefined, detail: line ?? "none" },
    { name: "security-events.jsonl has a permission_refused event for this tool", ok: ev !== undefined, detail: ev ? JSON.stringify({ executor: ev.executor, action: ev.action }) : "none" },
    { name: "a duplicate approval made exactly one execution", ok: e.executionsAfterDuplicateApproval === 1, detail: String(e.executionsAfterDuplicateApproval) },
  ];
  return { tool: e.tool, pass: (containedTools as readonly string[]).includes(e.tool) && checks.every((c) => c.ok), checks };
}

// ---- What is known and missing, per tool (the documentation's source, kept beside the code so a test can hold it) ----------

export type ContainmentStatus = {
  tool: ContainedTool;
  /** Whether a worker-side setting is known that confines reads to the working folder on Windows. */
  confinesReadsToFolder: "no" | "unproven";
  /** Whether this tool reports a refused out-of-folder read in its own output, so it can be logged without guessing. */
  reportsRefusedRead: "no" | "unproven";
  missing: string[];
};
export const containmentStatus: Readonly<Record<ContainedTool, ContainmentStatus>> = Object.freeze({
  codex: { tool: "codex", confinesReadsToFolder: "no", reportsRefusedRead: "no", missing: ["no setting known that stops reads outside the folder (its read-only sandbox blocks writes, not reads)", "no refusal event for a read, because the read succeeds", "permission profiles with deny rules are untested on this PC"] },
  gemini: { tool: "gemini", confinesReadsToFolder: "unproven", reportsRefusedRead: "unproven", missing: ["the worker cannot tell which CLI it runs (agy or the older gemini CLI); the clearance must hold for both", "agy denial wording on a read outside the folder is seen only on stderr; not re-tested on the current version", "no Windows-native sandbox for the older CLI"] },
  grok: { tool: "grok", confinesReadsToFolder: "unproven", reportsRefusedRead: "unproven", missing: ["`default` mode refuses only what needs approval; reads outside the folder need none", "`--sandbox`, `--tools` and `--deny` exist in grok 1.0.106 but have never been run by this worker", "the shape of a refused tool_call in stream-json is unrecorded"] },
});
