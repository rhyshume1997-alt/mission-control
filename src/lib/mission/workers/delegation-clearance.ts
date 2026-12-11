import { relayLabel, relayTools, type RelayTool } from "../workspace/relay.ts";

/**
 * The one source of truth for which tools may be handed work. The web relay, approved hops, plans, device work, the
 * execution boundary (`Executions.start`), the host's claim and the desktop worker's admission all read this.
 */
/** `why` is plain English for the owner; `technical` is the code-level reason (kept here and in docs/SECURITY.md, never shown to the owner). `permanent`: not "yet". */
export type ToolClearance = { ok: true; basis: string } | { ok: false; why: string; technical?: string; permanent?: boolean };
/**
 * Which tools may do work started from a device, as author, reviewer or next step. A tool is cleared only when the worker
 * itself stops it running commands and reading files outside its own working folder in the read-only and research modes,
 * shown by a code reference. Everything else is refused, naming the tool and the reason, until that is enforced.
 */
export const deviceTools: Record<RelayTool, ToolClearance> = {
  claude_code: { ok: true, basis: "workers/desktop/executors.ts: a read-only or research job runs with claudeToolPolicy (only Read, Glob and Grep, plus web search and fetch for research) and claudeIsolationArgs (--restricted, --strict-mcp-config, --disable-slash-commands, --tools). Shown live on 10 December 2026 with Claude Code 2.1.337: no read outside the job folders (absolute path, junction, Glob or Grep), no shell, no write, no MCP tool; refused calls appear in permission_denials and are logged as security events" },
  codex: { ok: false, why: "its read-only mode can still run commands on your PC", technical: "its read-only mode still lets it run commands and read files anywhere on the desktop, and the worker has no setting that stops that (executors.ts codexArgs passes only --sandbox read-only)" },
  gemini: { ok: false, why: "it cannot yet be held to reading only on your PC, so it could run commands or read files outside the project", technical: "the worker may run it through the older Gemini CLI, whose plan mode is not shown to block commands or reads outside its folder, and the host cannot tell which command-line tool the worker uses (Antigravity's deny rules in agyArgs would block them, but not every worker uses it)" },
  grok: { ok: false, why: "its default mode can still read files outside the project and run commands on your PC", technical: "its default mode refuses only what needs approval, and the worker has nothing that stops it reading outside its folder or running a command that needs none (executors.ts grokMode)" },
  chatgpt: { ok: false, why: "it is not a tool a device can start work with", permanent: true, technical: "ChatGPT does not do work started from a device" },
};
export type Role = "do the work" | "review the work" | "take the next step";
/** The reason a tool may not be used for device work in this role, naming it; null when it may. */
export const toolRefusalIn = (table: Record<RelayTool, ToolClearance>, tool: string, role: Role): string | null => {
  if (!(relayTools as readonly string[]).includes(tool)) return `${tool} cannot be used for work started from a device.`;
  const c = table[tool as RelayTool];
  if (c.ok) return null;
  const instead = relayTools.filter((t) => t !== tool && table[t].ok).map((t) => (relayLabel[t] === "Claude Code" ? "Claude" : relayLabel[t]));
  return `${relayLabel[tool as RelayTool]} can't ${role} for a device${c.permanent ? "" : " yet"}, because ${c.why}.${instead.length ? ` Ask ${instead.join(" or ")} instead.` : ""}`;
};
export const toolRefusal = (tool: string, role: Role): string | null => toolRefusalIn(deviceTools, tool, role);


type Overrides = Partial<Record<string, { ok: boolean }>>;
/** Tools the worker cannot hold to reading only: they are never started, queued work for them never runs, and a worker never admits them. */
export const restrictedExecutors: readonly string[] = (["codex", "gemini", "grok"] as const).filter((t) => !deviceTools[t].ok);
/**
 * Whether a tool is restricted. `overrides` is the host's existing programmatic test hook (`companionClearance`), which
 * production never sets; with none given this is exactly `restrictedExecutors`, and no setting or environment value changes it.
 */
export const isRestricted = (tool: string, overrides?: Overrides): boolean => restrictedExecutors.includes(tool) && overrides?.[tool]?.ok !== true;
/** Why a tool may not be delegated to at all, in plain English naming the tool; null when it may. Applies to every entry point, not only devices. */
export const delegationRefusal = (tool: string, overrides?: Overrides): string | null =>
  isRestricted(tool, overrides) ? `${relayLabel[tool as RelayTool]} cannot be given work yet, because ${(deviceTools[tool as RelayTool] as { why: string }).why}. Ask Claude instead.` : null;
