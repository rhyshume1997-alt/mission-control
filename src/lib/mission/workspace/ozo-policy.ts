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
const negation = /(?:\b(?:not|no|never|except|excluding|without|instead of|rather than|other than|ignore|skip|omit|isn'?t|aren'?t|don'?t(?:\s+(?:do|use|touch|send\s+to|ask))?|do\s+not(?:\s+(?:do|use|touch|send\s+to|ask))?)\s+(?:for\s+|the\s+|in\s+)*)$/i;
/** "leave Tolra out": the name sits between the verb and "out". */
const leaveOut = (before: string, after: string) => /\bleave\s+(?:the\s+)?$/i.test(before) && /^\s+out\b/i.test(after);
/** Words that sit one edit from a project name but are ordinary words, never a misspelling of it. */
const notMisspellings = new Set(["market", "markets", "carpet", "carpets", "control", "engineer", "coaching"]);
const swapped = (a: string, b: string) => { for (let k = 0; k < a.length - 1; k++) if (a.slice(0, k) + a[k + 1] + a[k] + a.slice(k + 2) === b) return true; return false; };
const oneEditAway = (a: string, b: string) => {
  if (a === b || Math.abs(a.length - b.length) > 1) return false;
  if (a.length === b.length) { let d = 0; for (let k = 0; k < a.length; k++) if (a[k] !== b[k] && ++d > 1) return swapped(a, b); return d === 1; }
  const [l, sh] = a.length > b.length ? [a, b] : [b, a];
  for (let k = 0; k < l.length; k++) if (l.slice(0, k) + l.slice(k + 1) === sh) return true;
  return false;
};
/** Is this written word a close but inexact form of that registered word: an abbreviation (prefix of 3+ letters) or one edit (5+ letters)? */
const abbreviates = (w: string, a: string) => { if (w[0] !== a[0] || w.length >= a.length) return false; let i = 0; for (const c of a) if (c === w[i] && ++i === w.length) return true; return false; };
const closeWord = (w: string, a: string, single = false) => w !== a && !notMisspellings.has(w) && ((w.length >= (single ? 4 : 3) && (single ? a.startsWith(w) : abbreviates(w, a))) || (a.length >= 5 && w.length >= 4 && oneEditAway(w, a)));
const allAliases = policyProjects.flatMap((p) => projectAliases[p]!.map((alias) => ({ project: p, words: alias.toLowerCase().split(" ") })));
/**
 * Windows of written words that nearly, but not exactly, spell a registered name: every registered name and alias is checked the same way
 * (abbreviation or one edit per word), so "jnr eng", "marpet fabs", "Tolrra" and "Tolra 2" are all near misses. Returns their character spans.
 */
function nearSpans(text: string): Array<[number, number]> {
  const words = [...text.toLowerCase().matchAll(/[a-z0-9]+/g)].map((m) => ({ w: m[0], from: m.index, to: m.index + m[0].length }));
  const spans: Array<[number, number]> = [];
  for (const { words: aw } of allAliases) {
    for (let i = 0; i + aw.length <= words.length; i++) {
      const win = words.slice(i, i + aw.length);
      if (win.every((x, k) => x.w === aw[k])) continue;
      const exactAlias = allAliases.some((o) => o.words.length === win.length && win.every((x, k) => x.w === o.words[k]));
      if (exactAlias) continue;
      // Every word is equal, an abbreviation or one edit away; at least one is inexact; the first word is the name's own (or close to it).
      const ok = win.every((x, k) => x.w === aw[k] || closeWord(x.w, aw[k]!, aw.length === 1));
      const single = aw.length === 1;
      if (ok && (!single || aw[0]!.length >= 5)) spans.push([win[0]!.from, win.at(-1)!.to]);
    }
  }
  // "Tolra 2", "RDH-v2": a registered name followed by a digit.
  for (const { words: aw } of allAliases) {
    const re = new RegExp(`\\b${aw.join("\\s+")}(?:[ \\t]?[-_.]?\\s?(?:v\\s?)?\\d|-\\w)`, "gi");
    for (const m of text.matchAll(re)) spans.push([m.index, m.index + m[0].length]);
  }
  return spans;
}

/** What the words say about projects: the exact, un-negated names; the negated ones; and whether an approximate spelling or near miss was written. */
export function projectReading(text: string): { named: string[]; negated: string[]; nearMiss: boolean } {
  const named: string[] = [], negated: string[] = [];
  const spans = nearSpans(text);
  let near = spans.length > 0;
  for (const p of policyProjects) {
    let yes = false, no = false;
    for (const re of compiled[p]!) {
      for (const m of text.matchAll(re)) {
        const before = text.slice(Math.max(0, m.index - 30), m.index);
        // An exact name that sits inside a near-miss window ("jnr eng") is not an exact name.
        const end = m.index + m[0].length;
        if (spans.some(([x, y]) => m.index >= x && end <= y)) near = true;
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
const codingWork = /\b(?:build|builds|building|fix(?:es|ed|ing)?|rebuil(?:d|ds|t|ding)|rebuilt|rewrite|refactor|implement|components?|code|broken|bug)\b/i;
const executorNames = Object.keys(named) as Executor[];

/** Is this one mention of a tool only the subject of the work: "Claude's change", "from Claude", "Claude wrote"? */
const subjectMention = (text: string, start: number, end: number) =>
  /^['\u2019]s\b/i.test(text.slice(end)) || /^\s+(?:wrote|said|did|made|produced|replied|suggested|changed|fixed|found|built|just)\b/i.test(text.slice(end)) || /\b(?:by|from)\s+$/i.test(text.slice(Math.max(0, start - 8), start));
/** The distinct recipients the owner asked for, by name (any one mention that is not a subject) or by agreed role. */
const executorNegation = /(?:\b(?:not|never|except|excluding|without|instead of|rather than|other than|ignore|skip|omit|anyone but|nobody but|don'?t|do\s+not)\s+(?:use\s+|ask\s+|send\s+to\s+|to\s+)?(?:the\s+)?)$/i;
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

// ---- Rule B: the one follow-up decision: a reference to the prior reply, not a verb or a word order ----
const afterRef = "(?=\\s*(?:$|[.!?,;:)]|(?:and|or|on|for|to|so|before|after|with|by|then|please|now|instead|again|too|first|properly|up|out|over|in|from|at|as|if|when)\\b))";
/** Deictic pronouns ("that", "those", "it"), ordinals ("the first one", "the second point"), "again", and "what you just said". */
const reference = new RegExp(
  "\\b(?:that|this|those|these)\\b" + afterRef + "|\\b(?:it|them)\\b|\\b(?:the\\s+)?(?:first|second|third|fourth|last|previous|other|same)\\s+(?:one|ones|point|item|bit|part|issue|bug|thing|change|fix)\\b|\\bagain\\b|\\bwhat\\s+you(?:\\s+just)?\\s+(?:said|wrote|did|found|mentioned|made)\\b|\\bthe\\s+above\\b", "i");

/** New work that names its own fresh object ("to fix the contact form") is not a follow-up, whatever pronoun came before it. */
const notFresh = "(?!reply\\b|answer\\b|result\\b|response\\b|findings\\b|above\\b|last\\b|previous\\b|first\\b|second\\b|third\\b|fourth\\b|same\\b|other\\b)";
const freshObject = new RegExp("\\b(?:to|and|then)\\s+[a-z]+\\s+(?:the|a|an|our|my)\\s+" + notFresh + "\\w+|\\b(?:build|write|create|make|design|draft|plan|add|implement|refactor|redo|update|fix)\\s+(?:me\\s+)?(?:the|a|an|our|my|some)\\s+" + notFresh + "\\w+", "i");
export const isFollowUp = (text: string): boolean => (refersToLastReply(text) || reference.test(text)) && !freshObject.test(text);

// ---- Conflicting or negated instructions ----
/** Not to do something ("don't send it", "never ask X"): never combined with a request silently. */
const negatedAction = /\b(?:don'?t|do not|never|no need to|stop|avoid)\s+(?:[a-z']+\s+){0,3}?(?:send|forward|pass|hand|give|do|run|ask|tell|have|get|use|involve|touch|make|create|add)\b/i;
const coordinator = /\b(?:but|and also|also|as well|plus|instead|just)\b/i;
const executionMarker = (text: string, from: number): number => {
  const hits = [forwardWords.exec(text)?.index, codingWork.exec(text)?.index, ...Object.values(roles).map((r) => r!.exec(text)?.index)];
  for (const e of executorNames) for (const m of text.matchAll(new RegExp(named[e].source, "gi"))) if (m.index >= from && !executorNegation.test(text.slice(Math.max(0, m.index - 30), m.index)) && !subjectMention(text, m.index, m.index + m[0].length)) hits.push(m.index);
  const ok = hits.filter((i): i is number => i !== undefined && i >= 0);
  return ok.length ? Math.min(...ok) : -1;
};
/**
 * A task and an execution asked for in the same message. An execution request that comes first ("claude fix the nav and make a task for it"),
 * or a task joined to one by "but also / just / instead", asks: both are requested, and Ozo never converts one into the other.
 */
const taskAndExecution = (text: string): boolean => {
  const t = taskWords.exec(text);
  if (!t) return false;
  const before = executionMarker(text.slice(0, t.index), 0);
  if (before >= 0) return true;
  const after = text.slice(t.index + t[0].length);
  const later = executionMarker(after, 0);
  return later >= 0 && coordinator.test(after.slice(0, later + 1));
};
/** Two roles in one request ("fix it and review it"): the coder and the reviewer are different recipients, and no tool is named to settle it. */
const codeVerb = "(?:fix|build|rebuild|write|implement|refactor|update|code)", checkVerb = "(?:review|check|audit|test)";
const twoRoles = new RegExp(`\\b${codeVerb}\\b[^.!?]{0,40}\\b(?:and|then|&)\\b[^.!?]{0,20}\\b${checkVerb}\\b|\\b${checkVerb}\\b[^.!?]{0,40}\\b(?:and|then|&)\\b[^.!?]{0,20}\\b${codeVerb}\\b`, "i");
/** A role the owner both rules out and asks for ("skip the review but codex review it"). */
const selfContradictory = (text: string): boolean =>
  (Object.keys(roles) as Executor[]).some((e) => {
    const marks = [...text.matchAll(new RegExp(roles[e]!.source, "gi"))].map((m) => negation.test(text.slice(Math.max(0, m.index - 30), m.index)));
    return marks.includes(true) && marks.includes(false);
  });
/** Destructive commands are never forwarded to an executor, whatever the owner confirms: confirmation establishes intent, not permission. */
const destructive = /\brm\s+-[a-z]*[rf][a-z]*\b|\bdel\s+\/[a-z]\b|\brmdir\b|\bformat\s+[a-z]:|\bmkfs\b|\bshred\b|\bdrop\s+(?:table|database|schema)\b|\btruncate\s+table\b|\bwipe\b|\bdelete\s+(?:everything|all)\b|\bgit\s+reset\s+--hard\b|\bgit\s+clean\s+-[a-z]*f/i;
/** "yes", "do it", "go ahead" on their own: a confirmation of nothing in particular is never a request to forward. */
const bareConfirmation = /^\s*(?:(?:yes|yeah|yep|yup|ok|okay|sure|please|confirmed?|proceed|go ahead|do it|go for it|just do it|carry on)[\s,.!]*)+$/i;
const creative = /\b(?:images?|pictures?|logos?|banners?|cartoons?|illustrations?|artwork|posters?|thumbnails?|graphics?|photos?|mockups?|taglines?|slogans?)\b/i;
const placement = /\b(?:put|add|place|insert|use|upload|attach|drop|swap)\b[^.!?]{0,30}\b(?:images?|pictures?|logos?|banners?|photos?|graphics?)\b/i;

export type PolicyContext = { hasLastReply: boolean; lastProject: string | null };
export type Verdict =
  | { kind: "ask"; question: string; why: string; hard?: boolean }
  | { kind: "ok"; recipient: Executor | null; project: string | null; task: boolean; followUp: boolean };
const label = (e: Executor) => (e === "claude" ? "Claude Code" : e === "chatgpt" ? "ChatGPT" : e[0]!.toUpperCase() + e.slice(1));
const list = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(", ")} or ${xs.at(-1)}` : (xs[0] ?? ""));

/** The single judgement of the owner's words. Everything that routes calls this before it proposes anything. */
export function judge(text: string, ctx: PolicyContext): Verdict {
  const { asked, negated } = executorReading(text);
  const reading0 = projectReading(text);
  const exclusion = negated.length > 0 || reading0.negated.length > 0;
  const hard = (question: string, why: string): Verdict => ({ kind: "ask", hard: true, question, why });
  if (destructive.test(text)) return hard("This is a destructive operation. I won't run it or send it to an executor, even if you confirm. Tell me what you're trying to achieve and I'll help find a safer approach.", "destructive command");
  if (bareConfirmation.test(text)) return hard("I don't have anything to confirm. Tell me what you want done, and which tool and project it is for. I never send a destructive command on.", "bare confirmation");
  // Conflicting or negated instructions are never settled by guessing which half the owner meant. An exclusion with a named replacement is not a conflict.
  if (negatedAction.test(text) && !exclusion) return hard("That says not to do something and also asks for something. What exactly should I do?", "negated action");
  if (selfContradictory(text)) return hard("That rules out something and then asks for it. Which do you want?", "self-contradictory");
  if (taskAndExecution(text)) return hard("That asks for a task and for the work to be done now. Which one: make a task, or send it to a tool?", "task and execution together");
  if (!executorNames.some((e) => named[e].test(text)) && twoRoles.test(text)) return hard("That asks for the work to be done and for it to be reviewed. Which tool, and which of the two do you want first?", "two roles");
  if (asked.length > 1) return hard(`That could go to ${list(asked.map(label))}. Which one do you want?`, "two recipients asked for");
  if (negated.length > 0 && asked.length === 0) return hard(`You ruled out ${list(negated.map(label))}. Which tool should take it instead: Claude Code, Codex, Gemini or Grok?`, "only a negated tool named");
  if (asked[0] === "chatgpt" && ctx.hasLastReply && isFollowUp(text)) return hard("A reply cannot be sent to ChatGPT directly. Say what image or creative work you want, with the project, and I will prepare a prompt for you to copy across.", "reply to ChatGPT");
  if (asked[0] === "chatgpt" && codingWork.test(text)) return hard("ChatGPT is for images and creative work here, not coding. Which tool should take it: Claude Code or Codex?", "capability mismatch");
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
  const creativeDefault: Executor | null = asked.length === 0 && creative.test(text) && !placement.test(text) && !codingWork.test(text) ? "chatgpt" : null;
  return { kind: "ok", recipient: asked[0] ?? creativeDefault, project, task, followUp };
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
  } else if (!v.recipient && (d.provider === "none" || d.provider === "qwen") && codingWork.test(text)) {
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
