import { alwaysApproved, forbiddenCapabilities, tools, type ToolId } from "./tools.ts";

/**
 * Deterministic policy enforcement. Deny by default. The engine takes a stored policy and a structured
 * request and returns a decision plus the rule that decided it. It never reads prompts, documents, web
 * pages or model output, so no content can alter a decision. Agents inherit nothing: a tool, action,
 * destination or path is allowed only if this policy names it.
 */
export type Policy = {
  version: number;
  tools: ToolId[];
  /** Actions the agent may take at all. Anything else is denied. */
  actions: string[];
  /** Approved network destinations as exact `http(s)://<private IPv4>:<port>` strings. */
  destinations: string[];
  /** Relative workspace the agent may touch. Everything outside is denied. */
  workspace: string;
  /** Extra actions needing approval, on top of the always-approved list. */
  approvals: string[];
  maxDelegationDepth: number;
  maxChildren: number;
};
export const delegationCeiling = { depth: 2, children: 5 } as const;

export type Request =
  | { kind: "tool"; tool: string }
  | { kind: "action"; action: string }
  | { kind: "destination"; url: string }
  | { kind: "path"; path: string; write: boolean }
  | { kind: "delegate"; depth: number; children: number; chain: string[]; target: string; parentBudgetRemaining: number; childBudget: number };
export type Decision = { decision: "allow" | "deny" | "needs_approval"; rule: string; reason: string };
const deny = (rule: string, reason: string): Decision => ({ decision: "deny", rule, reason });
const allow = (rule: string, reason: string): Decision => ({ decision: "allow", rule, reason });

/** One strict shape, the same as the runtime transport: a private IPv4 literal with a port. */
export function privateDestination(value: string): boolean {
  const m = /^(https?):\/\/((?:0|[1-9][0-9]{0,2})(?:\.(?:0|[1-9][0-9]{0,2})){3}):([1-9][0-9]{0,4})$/.exec(String(value));
  if (!m) return false;
  const o = m[2]!.split(".").map(Number);
  if (o.some((n) => n > 255) || Number(m[3]) > 65535) return false;
  const [a, b] = o as [number, number];
  return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
}

/** A relative path with no traversal, absolute form, drive, encoding trick or control character. */
export function safeRelativePath(value: string): boolean {
  const p = String(value);
  if (!p || p.length > 240 || p.startsWith("/") || /[\\:%~]/.test(p) || [...p].some((c) => c.charCodeAt(0) < 32) || p.includes("//")) return false;
  return p.split("/").every((seg) => seg !== ".." && seg !== "." && seg !== "" && !/^\.{2,}$/.test(seg));
}

export function evaluate(policy: Policy, request: Request): Decision {
  switch (request.kind) {
    case "tool": {
      if ((forbiddenCapabilities as readonly string[]).includes(request.tool)) return deny("tool.forbidden", "This capability can never be granted.");
      if (!(request.tool in tools)) return deny("tool.unknown", "Not in the tool catalogue.");
      if (!policy.tools.includes(request.tool as ToolId)) return deny("tool.not_granted", "The policy does not grant this tool.");
      return allow("tool.granted", `Granted as a ${tools[request.tool as ToolId].effect} tool.`);
    }
    case "action": {
      if (!policy.actions.includes(request.action) && !(alwaysApproved as readonly string[]).includes(request.action) && !policy.approvals.includes(request.action)) return deny("action.not_permitted", "The policy does not permit this action.");
      if ((alwaysApproved as readonly string[]).includes(request.action) || policy.approvals.includes(request.action))
        return { decision: "needs_approval", rule: "action.requires_approval", reason: "This action needs the owner's explicit, single-use approval." };
      return allow("action.permitted", "Permitted action.");
    }
    case "destination": {
      if (!privateDestination(request.url)) return deny("destination.not_private", "Only private IPv4 literal destinations can be approved.");
      return policy.destinations.includes(request.url) ? allow("destination.approved", "Exact approved destination.") : deny("destination.not_approved", "Destination is not on the approved list.");
    }
    case "path": {
      if (!safeRelativePath(request.path)) return deny("path.unsafe", "Path is absolute, traversing or otherwise unsafe.");
      if (!safeRelativePath(policy.workspace)) return deny("path.policy_workspace_invalid", "The policy's workspace is invalid.");
      const inside = request.path === policy.workspace || request.path.startsWith(policy.workspace + "/");
      if (!inside) return deny("path.outside_workspace", "Outside the isolated workspace.");
      return request.write ? { decision: "allow", rule: "path.workspace_write", reason: "Write inside the isolated workspace." } : allow("path.workspace_read", "Read inside the isolated workspace.");
    }
    case "delegate": {
      const depth = Math.min(policy.maxDelegationDepth, delegationCeiling.depth);
      const children = Math.min(policy.maxChildren, delegationCeiling.children);
      if (depth <= 0) return deny("delegate.disabled", "This policy does not allow delegation.");
      if (request.depth + 1 > depth) return deny("delegate.depth", `Delegation depth is limited to ${depth}.`);
      if (request.children >= children) return deny("delegate.children", `At most ${children} child tasks are allowed.`);
      if (request.chain.includes(request.target)) return deny("delegate.cycle", "Delegation would revisit an agent already in the chain.");
      if (!(request.childBudget >= 0) || request.childBudget > request.parentBudgetRemaining) return deny("delegate.budget", "A child cannot exceed the parent's remaining budget.");
      return { decision: "needs_approval", rule: "delegate.requires_approval", reason: "Delegation is bounded and needs approval." };
    }
  }
}

/**
 * Untrusted text (instructions, documents, web pages, outputs) is bounded and stripped of control
 * characters. It is data. Nothing here interprets it.
 */
export function untrustedText(value: unknown, max = 20_000): string {
  return [...String(value ?? "").replace(/\r\n?/g, "\n")].filter((c) => { const code = c.charCodeAt(0); return code === 10 || code === 9 || (code >= 32 && code !== 127); }).join("").slice(0, max);
}

/** A least-privilege default: nothing granted. Owners add exactly what a task needs. */
export const emptyPolicy = (version = 1): Policy => ({ version, tools: [], actions: [], destinations: [], workspace: "workspaces/default", approvals: [], maxDelegationDepth: 0, maxChildren: 0 });
