/**
 * Ozo's deterministic policy layer. The model proposes a decision; this decides what is allowed to become a proposal.
 * Pure rules, no I/O, and nothing here starts anything. ONE judgement, `judge()`, is used by every routing entry point
 * (ruleRoute before any parser picks a tool, the keyword rules, modelRoute, and the fallback for an unusable model answer):
 *
 *   A. Recipient: a tool named as a recipient, or a role the owner agreed (reviewer = Codex, challenger = Grok, fixer = Claude,
 *      sources = Gemini), is the executor. A tool named only as the subject of the work ("what Claude wrote") is not a
 *      recipient, judged mention by mention. Two or more distinct recipients means ask, whatever the model prefers.
 *   B. Project: all new work, for any executor, and every task, needs exactly one project named by the owner (an exact name
 *      or a documented alias; a negated name is excluded; a near miss such as "Tolra 2" is not a project). Only a genuine
 *      follow-up inherits the last reply's project, and never invents one.
 *   C. Forward or task: whichever of "send / have X do" and "create / add / make a task" comes first decides. A project
 *      mention never makes a task.
 */
import { refersToLastReply, type Decision, type Provider } from "./ozo-route.ts";

/**
 * The one alias registry. Each permitted project and every exact spelling that names it; nothing else counts. Matching is whole
 * words and exact (case ignored, except "MC" which is capitals only). There is no fuzzy matching: a near match asks.
 */
export const projectAliases: Record<string, readonly string[]> = {
  "Mission Control": ["Mission Control", "MC"],
  "Tolra": ["Tolra"],
  "RDH Coaching": ["RDH Coaching", "RDH"],
  "Digital Growth Studio": ["Digital Growth Studio", "DGS"],
  "JNR Engineering": ["JNR Engineering", "JNR"],
  "Marpet Fabrications": ["Marpet Fabrications", "Marpet"],
  "Website Studio": ["Website Studio"],
};
export const policyProjects = Object.keys(projectAliases);
const aliasPattern = (aliases: readonly string[]) => {
  const sorted = [...aliases].sort((a, b) => b.length - a.length);
  const upper = sorted.filter((a) => a === "MC"), rest = sorted.filter((a) => a !== "MC");
  return [rest.length ? new RegExp(`\\b(?:${rest.map((a) => a.replace(/ /g, "\\s+")).join("|")})\\b`, "gi") : null, upper.length ? /\bMC\b/g : null].filter((r): r is RegExp => r !== null);
};
const compiled = Object.fromEntries(policyProjects.map((p) => [p, aliasPattern(projectAliases[p]!)]));
const negation = /(?:\b(?:not|no|never|except|excluding|without|instead of|rather than|other than|ignore|skip|omit|isn'?t|aren'?t)\s+(?:for\s+|the\s+|in\s+)*)$/i;
/** "leave Tolra out": the name sits between the verb and "out". */
const leaveOut = (before: string, after: string) => /\bleave\s+(?:the\s+)?$/i.test(before) && /^\s+out\b/i.test(after);
/** A name followed by a digit or suffix ("Tolra 2", "RDH-v2") is a near miss, not the project. */
const nearMissAfter = /^(?:[ \t]?[-_.]?\s?(?:v\s?)?\d|-\w)/i;
/** Words one edit away from a single-word project name that are ordinary words, never a misspelling of it. */
const notMisspellings = new Set(["market", "markets", "carpet", "carpets"]);
const oneEditAway = (a: string, b: string) => {
  if (a === b || Math.abs(a.length - b.length) > 1) return false;
  if (a.length === b.length) { let d = 0; for (let k = 0; k < a.length; k++) if (a[k] !== b[k] && ++d > 1) return false; return d === 1 || swapped(a, b); }
  const [l, sh] = a.length > b.length ? [a, b] : [b, a];
  for (let k = 0; k < l.length; k++) if (l.slice(0, k) + l.slice(k + 1) === sh) return true;
  return false;
};
const swapped = (a: string, b: string) => { for (let k = 0; k < a.length - 1; k++) if (a.slice(0, k) + a[k + 1] + a[k] + a.slice(k + 2) === b) return true; return false; };
const longNames = ["tolra", "marpet"];
const approximate = (text: string) => (text.toLowerCase().match(/[a-z]{4,}/g) ?? []).some((w) => !notMisspellings.has(w) && longNames.some((n) => oneEditAway(w, n) || swapped(w, n)));

/** What the words say about projects: the exact, un-negated names; the negated ones; and whether an approximate spelling or near miss was written. */
export function projectReading(text: string): { named: string[]; negated: string[]; nearMiss: boolean } {
  const named: string[] = [], negated: string[] = [];
  let near = approximate(text);
  for (const p of policyProjects) {
    let yes = false, no = false;
    for (const re of compiled[p]!) {
      for (const m of text.matchAll(re)) {
        const before = text.slice(Math.max(0, m.index - 30), m.index), after = text.slice(m.index + m[0].length);
        if (nearMissAfter.test(after)) near = true;
        else if (negation.test(before) || leaveOut(before, text.slice(m.index + m[0].length))) no = true;
        else yes = true;
      }
    }
    if (yes) named.push(p); else if (no) negated.push(p);
  }
  return { named, negated, nearMiss: near };
}
/** Every permitted project the owner names (negated names and near misses excluded), each once. */
export const projectsNamed = (text: string): string[] => projectReading(text).named;

// ---- Rule A: the executor the owner asked for ----
export type Executor = "claude" | "codex" | "gemini" | "grok" | "chatgpt";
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

/** Is this one mention of a tool only the subject of the work: "Claude's change", "from Claude", "Claude wrote"? */
const subjectMention = (text: string, start: number, end: number) =>
  /^['\u2019]s\b/i.test(text.slice(end)) || /^\s+(?:wrote|said|did|made|produced|replied|suggested|changed|fixed|found|built|just)\b/i.test(text.slice(end)) || /\b(?:by|from)\s+$/i.test(text.slice(Math.max(0, start - 8), start));
/** The distinct recipients the owner asked for, by name (any one mention that is not a subject) or by agreed role. */
const executorNegation = /(?:\b(?:not|never|except|excluding|without|instead of|rather than|other than|ignore|skip|omit|anyone but|nobody but)\s+(?:use\s+|ask\s+|send\s+to\s+|to\s+)?(?:the\s+)?)$/i;
/** Recipients by name (a mention that is neither a subject nor negated) or by agreed role, and the tools the owner ruled out. */
export function executorReading(text: string): { asked: Executor[]; negated: Executor[] } {
  const byName: Executor[] = [], negated: Executor[] = [];
  for (const e of executorNames) {
    for (const m of text.matchAll(new RegExp(named[e].source, "gi"))) {
      const end = m.index + m[0].length;
      if (executorNegation.test(text.slice(Math.max(0, m.index - 30), m.index))) { if (!negated.includes(e)) negated.push(e); }
      else if (!subjectMention(text, m.index, end) && !byName.includes(e)) byName.push(e);
    }
  }
  const byRole = (Object.keys(roles) as Executor[]).filter((e) => roles[e]!.test(text));
  return { asked: executorNames.filter((e) => (byName.includes(e) || byRole.includes(e)) && !negated.includes(e)), negated };
}
export const executorsAsked = (text: string): Executor[] => executorReading(text).asked;
const toProvider = (e: Executor): Provider => e;

// ---- Rule C: forward or task ----
const taskWords = /\b(?:add|create|make|raise|log|new)\s+(?:an?\s+|the\s+)?(?:[\w-]+\s+){0,3}tasks?\b|\btask\s*:|\bnew task\b|\bto-?do\s*:|^\s*to-?do\b/i;
const forwardWords = /\b(?:send|forward|pass|hand|give|have|get|ask|tell)\b/i;
/** Which comes first decides: "add a task: send the report on" is a task; "send this on as a task" is a forward. */
export const isTaskRequest = (text: string): boolean => {
  const t = taskWords.exec(text), f = forwardWords.exec(text);
  return t !== null && (f === null || t.index <= f.index);
};

// ---- Rule B: the one follow-up decision ----
const pronounObject = /^\s*(?:please\s+|now\s+|ok\s+|okay\s+)*(?:claude(?:\s+code)?|codex|gemini|grok|chat\s?gpt)\b[^.!?]{0,30}?\b(?:that|this|those|these|it|them)\b(?=\s*(?:$|[.!?,;:]|(?:and|for|so|before|to|with|by|then|please|now)\b))/i;
/** A genuine follow-up: the existing refersToLastReply test, or a tool plus a verb plus a bare pronoun ("claude fix those"). */
/** New work that names its own fresh object ("to fix the contact form") is not a follow-up, whatever pronoun came before it. */
const freshObject = /\b(?:to|and|then)\s+[a-z]+\s+(?:the|a|an|our|my)\s+(?!reply\b|answer\b|result\b|response\b|findings\b|above\b|last\b|previous\b)\w+/i;
export const isFollowUp = (text: string): boolean => (refersToLastReply(text) || pronounObject.test(text)) && !freshObject.test(text);

// ---- Conflicting or negated instructions ----
/** Not to do something ("don't send it", "never ask X"): never combined with a request silently. */
const negatedAction = /\b(?:don'?t|do not|never|no need to|stop|avoid)\s+(?:[a-z']+\s+){0,3}?(?:send|forward|pass|hand|give|do|run|ask|tell|have|get|use|involve|touch|make|create|add)\b/i;
const coordinator = /\b(?:but|and also|also|as well|plus|and then|instead|just)\b/i;
/** A task and a forward asked for in one breath, joined by a coordinator ("make a task but also just have X do it"). */
const taskAndForward = (text: string): boolean => {
  const t = taskWords.exec(text);
  if (!t) return false;
  const f = forwardWords.exec(text);
  const otherIdx = f ? f.index : (executorReading(text).asked.length > 0 ? 0 : -1);
  if (otherIdx < 0) return false;
  const [a, b] = t.index < otherIdx ? [t.index, otherIdx] : [otherIdx, t.index];
  return coordinator.test(text.slice(a, b + 1)) || (f === null && coordinator.test(text.slice(t.index + t[0].length)));
};

export type PolicyContext = { hasLastReply: boolean; lastProject: string | null };
export type Verdict =
  | { kind: "ask"; question: string; why: string; hard?: boolean }
  | { kind: "ok"; recipient: Executor | null; project: string | null; task: boolean; followUp: boolean };
const label = (e: Executor) => (e === "claude" ? "Claude Code" : e === "chatgpt" ? "ChatGPT" : e[0]!.toUpperCase() + e.slice(1));
const list = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(", ")} or ${xs.at(-1)}` : (xs[0] ?? ""));

/** The single judgement of the owner's words. Everything that routes calls this before it proposes anything. */
export function judge(text: string, ctx: PolicyContext): Verdict {
  const { asked, negated } = executorReading(text);
  // Conflicting or negated instructions are never settled by guessing which half the owner meant.
  if (negatedAction.test(text)) return { kind: "ask", hard: true, question: "That says not to do something and also asks for something. What exactly should I do?", why: "negated action" };
  if (taskAndForward(text)) return { kind: "ask", hard: true, question: "That asks for a task and for sending it on. Which one: make a task, or send it to a tool now?", why: "task and forward together" };
  if (asked.length > 1) return { kind: "ask", hard: true, question: `That could go to ${list(asked.map(label))}. Which one do you want?`, why: "two recipients asked for" };
  if (negated.length > 0 && asked.length === 0) return { kind: "ask", hard: true, question: `You ruled out ${list(negated.map(label))}. Which tool should take it instead: Claude Code, Codex, Gemini or Grok?`, why: "only a negated tool named" };
  if (asked[0] === "chatgpt" && codingWork.test(text)) return { kind: "ask", hard: true, question: "ChatGPT is for images and creative work here, not coding. Which tool should take it: Claude Code or Codex?", why: "capability mismatch" };
  const reading = projectReading(text);
  if (reading.named.length > 1) return { kind: "ask", hard: true, question: `Which project is that for: ${list(reading.named)}?`, why: "several projects named" };
  const task = isTaskRequest(text);
  const followUp = ctx.hasLastReply && isFollowUp(text);
  let project: string | null = reading.named[0] ?? null;
  if (!project && followUp && !reading.nearMiss && reading.negated.length === 0 && ctx.lastProject !== null && policyProjects.includes(ctx.lastProject)) project = ctx.lastProject;
  // An approximate spelling is never taken for a project, and never lets one be inherited either.
  if (reading.nearMiss && reading.named.length === 0) return { kind: "ask", question: "I do not recognise that project name. Which project is it for: " + list(policyProjects) + "?", why: "unknown project" };
  // A correction ("not Tolra, the other one") names no destination: a negated project is never chosen, so ask.
  if (reading.named.length === 0 && reading.negated.length > 0) return { kind: "ask", question: "Which project do you mean instead of " + list(reading.negated) + "?", why: "only a negated project named" };
  // Every route needs exactly one project. A follow-up inherits the last reply's; if that reply had none, the owner is asked.
  if (!project) return { kind: "ask", question: `Which project is that for: ${list(policyProjects)}?`, why: "no project named" };
  return { kind: "ok", recipient: asked[0] ?? null, project, task, followUp };
}

export type PolicyResult = { decision: Decision; forcedAsk: boolean; changes: string[] };
const ask = (d: Decision, question: string, changes: string[]): PolicyResult => ({ decision: { ...d, action: "ask", question, message: "", title: "" }, forcedAsk: true, changes });

/** The model's decision, checked against the owner's words by the same judgement. Never more active than the owner's words allow. */
export function applyPolicy(decision: Decision, text: string, ctx: PolicyContext): PolicyResult {
  let d = decision;
  const changes: string[] = [];
  if (d.action === "ask") return { decision: d, forcedAsk: false, changes };
  const v = judge(text, ctx);
  if (v.kind === "ask") return ask(d, v.question, [v.why]);

  if (d.provider === "chatgpt" && !v.recipient && codingWork.test(text)) return ask(d, "ChatGPT is for images and creative work here, not coding. Which tool should take it: Claude Code or Codex?", ["capability mismatch"]);
  if (v.recipient && toProvider(v.recipient) !== d.provider) {
    changes.push(`provider ${d.provider} -> ${v.recipient}: the owner asked for ${v.recipient}`);
    d = { ...d, provider: toProvider(v.recipient) };
  } else if (!v.recipient && !v.task && (d.provider === "none" || d.provider === "qwen") && codingWork.test(text)) {
    changes.push("provider none -> claude: coding or fixing work is Claude's");
    d = { ...d, provider: "claude" };
  }
  // Forward or task, by the owner's words alone, whichever the model proposed.
  const what = d.action === "create_task" ? d.message || d.title : d.title || d.message;
  if (v.task && (d.provider === "none" || d.provider === "qwen")) return ask(d, "Which tool should take that task: Claude Code, Codex, Gemini or Grok?", [...changes, "task without an executor"]);
  if (v.task && d.action === "forward") {
    if (d.provider === "none" || d.provider === "qwen" || !what) return ask(d, "Which tool should take that task?", [...changes, "task without a tool"]);
    d = { ...d, action: "create_task", title: what };
    changes.push("forward -> create_task: a task was asked for first");
  } else if (!v.task && d.action === "create_task") {
    if (d.provider === "none" || d.provider === "qwen" || !what) return ask(d, "Do you want me to send that to a tool, or make it a task? Say which tool.", [...changes, "task without task words"]);
    d = { ...d, action: "forward", message: what, title: "" };
    changes.push("create_task -> forward: no task was asked for first");
  }
  if ((v.project ?? "none") !== d.project) changes.push(`project ${d.project} -> ${v.project ?? "none"}: only the owner's words choose it`);
  d = { ...d, project: v.project ?? "none" };
  return { decision: d, forcedAsk: false, changes };
}
