/**
 * Ozo's deterministic policy layer. The model proposes a decision; this decides what is allowed to become a proposal.
 * Pure rules, no I/O, and nothing here starts anything. Three rules, in this order:
 *
 *   C. Forward or task: "send this to / have X do" is a forward; "create, add or make a task" is a task. A project
 *      mention never makes a task. A task the owner did not ask for becomes a forward (or a question).
 *   A. Explicit executor: a named tool, or a role the owner agreed (reviewer = Codex, challenge = Grok, fixer = Claude,
 *      sources = Gemini), overrides the model's choice. Two different executors asked for at once means ask.
 *   B. Project: exactly one permitted project, taken from the owner's words, before a task or new project work goes
 *      anywhere. None or several means ask. A project is carried over from the last reply only for a follow-up that
 *      refers back to that reply. The model's own guess of a project is never trusted.
 */
import type { Decision, Provider } from "./ozo-route.ts";

/** Canonical project names (without "none") and the words that name each. MC is matched in capitals only. */
const projectWords: Record<string, RegExp> = {
  "Mission Control": /\b(?:[Mm]ission [Cc]ontrol|MC)\b/,
  "Tolra": /\btolra\b/i,
  "RDH Coaching": /\brdh\b/i,
  "Digital Growth Studio": /\bdigital growth studio\b|\bdgs\b/i,
  "JNR Engineering": /\bjnr\b/i,
  "Marpet Fabrications": /\bmarpet\b/i,
  "Website Studio": /\bwebsite studio\b/i,
};
export const policyProjects = Object.keys(projectWords);

/** Every permitted project the words name, each once. */
export function projectsNamed(text: string): string[] {
  return policyProjects.filter((p) => projectWords[p]!.test(text));
}

// ---- Rule A: the executor the owner asked for ----
type Executor = "claude" | "codex" | "gemini" | "grok" | "chatgpt";
const named: Record<Executor, RegExp> = {
  claude: /\bclaude(?:\s+code)?\b/i,
  codex: /\bcodex\b/i,
  gemini: /\bgemini\b/i,
  grok: /\bgrok\b/i,
  chatgpt: /\bchat\s?gpt\b/i,
};
/** The agreed roles. Roles for images are left to the keyword rules, which prepare a prompt instead of sending anything. */
const roles: Partial<Record<Executor, RegExp>> = {
  grok: /\b(?:challenge[sd]?|challenging|challenger|adversarial|stress[- ]?test(?:s|ed|ing)?|second opinions?|devil'?s advocate|push(?:es|ed|ing)? back|argu(?:e|es|ed|ing) against|pick(?:s|ed|ing)? holes|poke[sd]? holes|red[- ]?team(?:s|ed|ing)?|tears? (?:\w+ ){0,3}apart|sanity[- ]check)\b/i,
  codex: /\b(?:review(?:s|ed|er|ers|ing)?|code review|pull request|check(?:s|ed|ing)?\b[^.!?]{0,40}\bfor (?:bugs|errors|mistakes|problems))\b/i,
  gemini: /\b(?:research(?:es|ed|ing)?|sources?|look(?:s|ing)? up|find out whether|competitor analysis|market analysis)\b/i,
  claude: /\b(?:the fixer|a fixer|whoever (?:does|is doing) the (?:coding|code|fixing)|the (?:coder|coding agent|one (?:that|who) (?:does|is doing) the (?:coding|code|fixing)))\b/i,
};
/** Coding or fixing work is Claude's by the agreed mapping. Used only when the owner named nobody and the model chose nobody. */
const codingWork = /\b(?:fix(?:es|ed|ing)?|rebuil(?:d|ds|t|ding)|rebuilt|rewrite|refactor|implement|components?|code|broken|bug)\b/i;
const executorNames = Object.keys(named) as Executor[];

/** The executors the words ask for. A single named tool wins; otherwise the roles. Empty means the owner did not say. */
export function executorsAsked(text: string): Executor[] {
  const byName = executorNames.filter((e) => named[e].test(text));
  if (byName.length === 1) return byName;
  return (Object.keys(roles) as Executor[]).filter((e) => roles[e]!.test(text));
}
const toProvider = (e: Executor): Provider => e;

// ---- Rule C: forward or task ----
const taskWords = /\b(?:add|create|make|raise|log|new)\s+(?:an?\s+|the\s+)?(?:[\w-]+\s+){0,3}tasks?\b|\btask\s*:|\bnew task\b/i;
const forwardWords = /\b(?:send|forward|pass|hand|give|have|get|ask|tell)\b/i;

// ---- Rule B: is this new work that belongs to a project? ----
const projectWork = /\b(?:pages?|sites?|websites?|forms?|checkout|buttons?|dashboard|footer|header|navbar|menu|components?|modules?|landing|gallery|apps?|repos?|repository|layout|pricing|database|api)\b/i;
const refersBack = /\b(?:that|it|this|those|them|the findings|the reply|the answer|the result|the response|the above)\b/i;
const verbStart = /^\s*(?:please\s+|now\s+|ok\s+|okay\s+)*(?:send|forward|pass|give|hand|get|take|have|put)\b/i;
/** The existing follow-up test (see ozo-route.ts refersToLastReply), kept in step here so this module stays free of cycles. */
const followsLastReply = (text: string) =>
  verbStart.test(text) && refersBack.test(text) && !/\b(?:this|that|the)\s+(?:pull request|pr|image|logo|file|code|page|quote|email|doc|document|branch|commit|diff|invoice|brief|script)\b/i.test(text);

export type PolicyContext = { hasLastReply: boolean; lastProject: string | null };
export type PolicyResult = { decision: Decision; forcedAsk: boolean; changes: string[] };

const ask = (d: Decision, question: string, changes: string[]): PolicyResult => ({ decision: { ...d, action: "ask", question, message: "", title: "" }, forcedAsk: true, changes });
const list = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(", ")} or ${xs.at(-1)}` : (xs[0] ?? ""));

/** The model's decision, checked against the owner's words. Never makes a decision more active than the owner's words allow. */
export function applyPolicy(decision: Decision, text: string, ctx: PolicyContext): PolicyResult {
  let d = decision;
  const changes: string[] = [];
  if (d.action === "ask") return { decision: d, forcedAsk: false, changes };

  // A default executor, only where the owner named none and the model chose none (see Rule A).
  const asked = executorsAsked(text);
  if (asked.length === 0 && (d.provider === "none" || d.provider === "qwen") && codingWork.test(text)) {
    changes.push("provider none -> claude: coding or fixing work is Claude's");
    d = { ...d, provider: "claude" };
  }

  // Rule C. A project mention never authorises a task, and a plain request to send is not a task.
  const wantsTask = taskWords.test(text);
  if (d.action === "create_task" && !wantsTask) {
    const what = d.message || d.title;
    if (d.provider === "none" || d.provider === "qwen" || !what) return ask(d, "Do you want me to send that to a tool, or make it a task? Say which tool.", [...changes, "task without task words"]);
    d = { ...d, action: "forward", message: what, title: "" };
    changes.push("create_task -> forward: no task was asked for");
  } else if (d.action === "forward" && wantsTask && !forwardWords.test(text.replace(taskWords, ""))) {
    const what = d.title || d.message;
    if (d.provider === "none" || d.provider === "qwen" || !what) return ask(d, "Which tool should take that task?", [...changes, "task without a tool"]);
    d = { ...d, action: "create_task", title: what };
    changes.push("forward -> create_task: a task was asked for");
  }

  // Rule A. The executor the owner asked for overrides the model.
  if (asked.length > 1 && !asked.some((e) => toProvider(e) === d.provider)) {
    return ask(d, `That could go to ${list(asked.map((e) => (e === "claude" ? "Claude Code" : e[0]!.toUpperCase() + e.slice(1))))}. Which one do you want?`, [...changes, "two executors asked for"]);
  }
  if (asked.length === 1 && toProvider(asked[0]!) !== d.provider) {
    changes.push(`provider ${d.provider} -> ${asked[0]}: the owner asked for ${asked[0]}`);
    d = { ...d, provider: toProvider(asked[0]!) };
  }

  // Rule B. One permitted project, from the owner's words.
  const mentioned = projectsNamed(text);
  if (mentioned.length > 1) return ask(d, `Which project is that for: ${list(mentioned)}?`, [...changes, "several projects named"]);
  let project: string | null = mentioned[0] ?? null;
  const carried = !project && ctx.hasLastReply && ctx.lastProject !== null && followsLastReply(text) && policyProjects.includes(ctx.lastProject);
  if (carried) project = ctx.lastProject;
  const refersToReply = ctx.hasLastReply && refersBack.test(text);
  const needsProject = d.action === "create_task" || (!refersToReply && projectWork.test(text));
  if (!project && needsProject) return ask(d, `Which project is that for: ${list(policyProjects)}?`, [...changes, "no project named"]);
  if ((project ?? "none") !== d.project) changes.push(`project ${d.project} -> ${project ?? "none"}: only the owner's words choose it`);
  d = { ...d, project: project ?? "none" };
  return { decision: d, forcedAsk: false, changes };
}
