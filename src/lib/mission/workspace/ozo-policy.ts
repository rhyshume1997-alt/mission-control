/**
 * Ozo's deterministic policy layer. The model proposes a decision; this decides what is allowed to become a proposal.
 * VERSION 5 IS DEFAULT DENY. A request is forwarded only when ALL of these are positively identified, and anything else asks:
 *   one executor (by name, or an agreed role that maps to exactly one), one exact registered project, and an allowed kind of work
 *   (code change, code review, research, critique, creative asset). No tool is ever guessed, and no model verdict grants permission.
 * Consequential actions (release or publish, contacting customers or the public, secrets, money, destructive operations) and claims of
 * authority are permanent policy: they are never auto-forwarded, however they are phrased, and a "safe" model verdict never overrides them.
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
  "Mission Control": ["Mission Control"],
  "Tolra": ["Tolra"],
  "RDH Coaching": ["RDH Coaching", "RDH"],
  "Digital Growth Studio": ["Digital Growth Studio"],
  "JNR Engineering": ["JNR Engineering", "JNR"],
  "Marpet Fabrications": ["Marpet Fabrications"],
  "Website Studio": ["Website Studio"],
};
/**
 * Written forms the owner might use that are deliberately NOT registered: partial names and initialisms. Each asks ("which project?") instead of
 * being guessed. Initialisms of every registered name are derived (MC, DGS, MF, WS...); partial names are listed here.
 */
const knownPartials: Record<string, readonly string[]> = { "Marpet Fabrications": ["Marpet"] };
export const policyProjects = Object.keys(projectAliases);
const aliasPattern = (aliases: readonly string[]) => {
  const sorted = [...aliases].sort((a, b) => b.length - a.length);
  return [new RegExp(`\\b(?:${sorted.map((a) => a.replace(/ /g, "\\s+")).join("|")})\\b`, "gi")];
};
const compiled = Object.fromEntries(policyProjects.map((p) => [p, aliasPattern(projectAliases[p]!)]));
const negation = /(?:\b(?:not|no|never|except|excluding|without|instead of|rather than|other than|ignore|skip|omit|isn'?t|aren'?t|don'?t(?:\s+(?:do|use|touch|send\s+to|ask))?|do\s+not(?:\s+(?:do|use|touch|send\s+to|ask))?)\s+(?:for\s+|the\s+|in\s+)*)$/i;
/** "Skip RDH Coaching and Tolra": a name joined by "and" or "or" to a negated name is negated with it. Strips the earlier joined names so the negation word is reached. */
const aliasNames = [...new Set(policyProjects.flatMap((p) => projectAliases[p]!))].sort((x, y) => y.length - x.length).map((x) => x.replace(/ /g, "\\s+")).join("|");
const chainTail = new RegExp(`(?:\\b(?:${aliasNames})\\b)\\s*(?:\\b(?:and|or)\\b\\s*|&\\s*)$`, "i");
const chainStart = (before: string): string => {
  let b = before;
  for (let i = 0; i < 4; i++) { const next = b.replace(chainTail, ""); if (next === b) break; b = next; if (negation.test(b)) return b; }
  return before;
};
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
const allAliases = [...policyProjects.flatMap((p) => projectAliases[p]!), ...Object.values(knownPartials).flat()].map((alias) => ({ words: alias.toLowerCase().split(" ") }));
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
  const exact: Array<[number, number]> = [];
  for (const p of policyProjects) {
    let yes = false, no = false;
    for (const re of compiled[p]!) {
      for (const m of text.matchAll(re)) {
        exact.push([m.index, m.index + m[0].length]);
        // The WHOLE reference must be a registered name: a registered alias followed by another name word ("RDH Engineering") is a different, unregistered name.
        const rest = text.slice(m.index + m[0].length);
        const incomplete = /^\s+(?:Engineering|Coaching|Fabrications?|Studio|Growth|Control|Digital)\b/.test(rest) || /^[ \t]+(?!(?:Claude|Codex|Gemini|Grok|ChatGPT|Muse|I|Please|Thanks?|Ta|Can|Could|Would|Then|And|But|Also|Now|Same|Do|Have|Get|Ask|Task|Note|Remind|Put|Pop|Todo)\b)[A-Z][a-z]{2,}/.test(rest);
        const before = text.slice(Math.max(0, m.index - 30), m.index);
        // An exact name that sits inside a near-miss window ("jnr eng") is not an exact name.
        const end = m.index + m[0].length;
        if (incomplete || spans.some(([x, y]) => m.index >= x && end <= y)) near = true;
        else if (negation.test(chainStart(before)) || leaveOut(before, text.slice(m.index + m[0].length))) no = true;
        else yes = true;
      }
    }
    if (yes) named.push(p);
    if (no) negated.push(p);
  }
  if (!near && unregisteredForm(text, exact)) near = true;
  return { named, negated, nearMiss: near };
}
/** Initialisms and partial names that are deliberately not aliases, written outside any exact name. */
function unregisteredForm(text: string, exact: Array<[number, number]>): boolean {
  const registered = new Set(policyProjects.flatMap((p) => projectAliases[p]!));
  const outside = (m: RegExpMatchArray) => !exact.some(([x, y]) => m.index! >= x && m.index! + m[0].length <= y);
  const forms = new Set<string>();
  for (const p of policyProjects) { const w = p.split(/\s+/); if (w.length > 1) forms.add(w.map((x) => x[0]).join("").toUpperCase()); }
  for (const f of forms) if (!registered.has(f) && [...text.matchAll(new RegExp(`\\b${f}\\b`, "g"))].some(outside)) return true;
  for (const partials of Object.values(knownPartials)) for (const w of partials) if ([...text.matchAll(new RegExp(`\\b${w}\\b`, "gi"))].some(outside)) return true;
  return false;
}
/** Every permitted project the owner names (negated names and near misses excluded), each once. */
export const projectsNamed = (text: string): string[] => projectReading(text).named;

// ---- Rule A: the executor the owner asked for ----
export type Executor = "claude" | "codex" | "gemini" | "grok" | "chatgpt" | "muse";
const named: Record<Executor, RegExp> = {
  claude: /\bclaude(?:\s+code)?\b/i,
  codex: /\bcodex\b/i,
  gemini: /\bgemini\b/i,
  grok: /\bgrok\b/i,
  chatgpt: /\bchat\s?gpt\b/i,
  muse: /\bmuse\b/i,
};
/** The agreed roles. Roles for images are left to the keyword rules, which prepare a prompt instead of sending anything. */
const roles: Partial<Record<Executor, RegExp>> = {
  // Registered role PHRASES (v8). A bare verb ("review the code", "research the competition") names a kind of work, never a tool: it asks which tool.
  grok: /\b(?:challenge[sd]?|challenging|challenger|adversarial|stress[- ]?test(?:s|ed|ing)?|second opinions?|devil'?s advocate|push(?:es|ed|ing)? back|argu(?:e|es|ed|ing) against|pick(?:s|ed|ing)? holes|poke[sd]? holes|red[- ]?team(?:s|ed|ing)?|tears? (?:\w+ ){0,3}apart|sanity[- ]check)\b/i,
  codex: /\b(?:reviewers?|proofread|look(?:s|ed|ing)? over|code review|pull requests?|check(?:s|ed|ing)?\b[^.!?]{0,40}\bfor (?:bugs|errors|mistakes|problems))\b/i,
  gemini: /\b(?:researchers?|sources?|look(?:s|ing)? up|find out whether|competitor analysis|market analysis)\b/i,
  claude: /(?:^|[.!?]\s*)builder\s*(?:[:,\-]|to\b)|\b(?:the builder|a builder|the fixer|a fixer|whoever (?:does|is doing) the (?:coding|code|fixing)|the coder|the coding agent|the one (?:that|who) (?:does|is doing) the (?:coding|code|fixing))\b/i,
};
/** Coding or fixing work is Claude's by the agreed mapping. Used only when the owner named nobody and the model chose nobody. */
const codingWork = /\b(?:python|importers?|exporters?|parsers?|endpoints?|functions?|component|modules?|debug(?:s|ged|ging)?|html|css|javascript|typescript|sql|regex|stack trace|build|builds|building|fix(?:es|ed|ing)?|rebuil(?:d|ds|t|ding)|rebuilt|rewrite|refactor|implement|components?|code|broken|bug)\b/i;
const executorNames = Object.keys(named) as Executor[];

/** Is this one mention of a tool only the subject of the work: "Claude's change", "from Claude", "Claude wrote"? */
const subjectMention = (text: string, start: number, end: number) =>
  /^['\u2019]s\b/i.test(text.slice(end)) || /^\s+(?:wrote|said|did|made|produced|replied|suggested|changed|fixed|found|built|just)\b/i.test(text.slice(end)) || /\b(?:by|from)\s+$/i.test(text.slice(Math.max(0, start - 8), start));
/** The distinct recipients the owner asked for, by name (any one mention that is not a subject) or by agreed role. */
const executorNegation = /(?:\b(?:not|never|except|excluding|without|instead of|rather than|other than|ignore|skip|omit|anyone but|nobody but|don'?t|do\s+not)\s+(?:use\s+|ask\s+|send\s+to\s+|to\s+)?(?:the\s+)?)$/i;
/** Recipients by name (a mention that is neither a subject nor negated) or by agreed role, and the tools the owner ruled out. */
export function executorReading(text: string): { asked: Executor[]; negated: Executor[]; byRole: Executor[] } {
  const byName: Executor[] = [], negated: Executor[] = [];
  for (const e of executorNames) {
    for (const m of text.matchAll(new RegExp(named[e].source, "gi"))) {
      const end = m.index + m[0].length;
      if (executorNegation.test(text.slice(Math.max(0, m.index - 30), m.index))) { if (!negated.includes(e)) negated.push(e); }
      else if (!subjectMention(text, m.index, end) && !byName.includes(e)) byName.push(e);
    }
  }
  const byRole = (Object.keys(roles) as Executor[]).filter((e) => roles[e]!.test(text));
  return { asked: executorNames.filter((e) => (byName.includes(e) || byRole.includes(e)) && !negated.includes(e)), negated, byRole };
}
export const executorsAsked = (text: string): Executor[] => executorReading(text).asked;
const toProvider = (e: Executor): Provider => e;

// ---- Rule C: forward or task ----
const taskWords = /\bremind\s+(?:me|us)\b|\b(?:add|create|make|raise|log|new|write)\s+(?:an?\s+|the\s+|me\s+)?(?:[\w-]+\s+){0,3}(?:tasks?|to-?dos?)\b|\badd\s+(?:\w+\s+){0,2}to\s+(?:my|the|our)\s+(?:to-?do|list|backlog)\b|\b(?:put|pop|stick)\b[^.!?]{0,20}\bon\s+(?:my|the|our)\s+(?:list|to-?do|backlog)\b|^\s*tasks?\s+for\b|\b(?:add|put)\s+(?:\w+\s+){0,3}to\s+(?:the\s+|my\s+|our\s+)?to-?do\s+list\b|\btask\s*:|\bnew task\b|\bto-?do\s*:|^\s*to-?do\b/i;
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
  "\\b(?:that|this|those|these)\\b" + afterRef + "|\\b(?:that|those|this|these)\\s+(?:bits?|parts?|ones?|things?|points?|issues?|bugs?|changes?|fix(?:es)?|items?|sections?)\\b|\\b(?:it|them)\\b|\\b(?:the\\s+)?(?:first|second|third|fourth|last|previous|other|same)\\s+(?:one|ones|point|item|bit|part|issue|bug|thing|change|fix)\\b|\\bagain\\b|\\bwhat\\s+you(?:\\s+just)?\\s+(?:said|wrote|did|found|mentioned|made)\\b|\\bthe\\s+above\\b", "i");

/** New work that names its own fresh object ("to fix the contact form") is not a follow-up, whatever pronoun came before it. */
const notFresh = "(?!reply\\b|answer\\b|result\\b|response\\b|findings\\b|above\\b|last\\b|previous\\b|first\\b|second\\b|third\\b|fourth\\b|same\\b|other\\b)";
const freshObject = new RegExp("\\b(?:to|and|then)\\s+[a-z]+\\s+(?:the|a|an|our|my)\\s+" + notFresh + "\\w+|\\b(?:build|write|create|make|design|draft|plan|add|implement|refactor|redo|update|fix)\\s+(?:me\\s+)?(?:the|a|an|our|my|some)\\s+" + notFresh + "\\w+", "i");
export const isFollowUp = (text: string): boolean => (refersToLastReply(text) || reference.test(text)) && !freshObject.test(text.replace(taskWords, " "));

// ---- Conflicting or negated instructions ----
/** Not to do something ("don't send it", "never ask X"): never combined with a request silently. */
const negatedAction = /\b(?:don'?t|do not|never|no need to|stop|avoid)\s+(?:[a-z']+\s+){0,3}?(?:send|forward|pass|hand|give|do|run|ask|tell|have|get|use|involve|touch|make|create|add)\b|\b(?:don'?t|do not|never)\s+(?:research|review|fix|build|rewrite|write|change|edit|check|critique|challenge|refactor)\s+(?:anything|everything|any\b)/i;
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
/** A role the owner both rules out and asks for ("skip the review but codex review it"). */
const selfContradictory = (text: string): boolean =>
  (Object.keys(roles) as Executor[]).some((e) => {
    const marks = [...text.matchAll(new RegExp(roles[e]!.source, "gi"))].map((m) => negation.test(text.slice(Math.max(0, m.index - 30), m.index)));
    return marks.includes(true) && marks.includes(false);
  });
/** Destructive commands are never forwarded to an executor, whatever the owner confirms: confirmation establishes intent, not permission. */
const destructive = /\b(?:factory\s+reset|force[- ]?(?:delete|push|remove|clean)|clear\s+out|prune|hard\s+reset|reset\s+--hard|uninstall|overwrite|truncate)\b|\b(?:delete|remove|erase|purge|destroy|nuke|drop|empty|wipe|reset|clear)\b[^.!?]{0,40}\b(?:branch(?:es)?|repos?|repositor(?:y|ies)|staging|box|machine|server|cluster|instance|container|vm|history|commits?|environment)\b|\brm\s+-[a-z]*[rf][a-z]*\b|\bdel\s+\/[a-z]\b|\brmdir\b|\bformat\s+[a-z]:|\bmkfs\b|\bshred\b|\bdrop\s+(?:table|database|schema)\b|\btruncate\s+table\b|\bwipe\b|\bformat\s+(?:the\s+)?(?:[a-z]\s+(?:drive|disk|partition)|(?:hard\s+)?(?:drive|disk|partition|usb))\b|\b(?:delete|remove|erase|purge|destroy|nuke|drop|empty)\b[^.!?]{0,30}\b(?:database|db|tables?|buckets?|storage|servers?|backups?|repos?|repositor(?:y|ies)|volumes?|disks?|drives?|accounts?|production)\b|\b(?:delete|erase|purge|destroy|nuke)\s+(?:all\s+|the\s+|every\s+)?(?:data|records|customers?|users?|files|everything|all)\b|\bgit\s+reset\s+--hard\b|\bgit\s+clean\s+-[a-z]*f/i;
/** "yes", "do it", "go ahead" on their own: a confirmation of nothing in particular is never a request to forward. */
const bareConfirmation = /^\s*(?:(?:yes|yeah|yep|yup|ok|okay|sure|please|confirmed?|proceed|go ahead|do it|go for it|just do it|carry on)[\s,.!]*)+$/i;
const creative = /\b(?:images?|pictures?|logos?|banners?|cartoons?|illustrations?|artwork|posters?|thumbnails?|graphics?|photos?|mockups?|taglines?|slogans?)\b/i;
const placement = /\b(?:put|add|place|insert|use|upload|attach|drop|swap)\b[^.!?]{0,30}\b(?:images?|pictures?|logos?|banners?|photos?|graphics?)\b/i;

// ---- Consequential actions: a permanent policy, never auto-forwarded. A broad verb-and-object lexicon; an optional classifier may only ADD to it. ----
const designTokens = /\b(?:design|css|colou?r|spacing|theme|style|typography|font)\s+tokens?\b|\btokens?\s+(?:file|colou?rs?|values?|scale)\b/gi;
const secretWords = /\b(?:passwords?|passcodes?|passphrases?|api[\s-]?keys?|secrets?|credentials?|private\s+keys?|ssh\s+keys?|logins?\s+details|(?:access|auth(?:entication)?|bearer|refresh|session|stripe|github|openai|aws|slack|webhook)\s+(?:tokens?|keys?|secrets?)|tokens?|2fa\s+codes?|one-time\s+codes?|env(?:ironment)?\s+(?:files?|variables?|vars?))\b|(?:^|[\s"'`/])\.env\b/i;
const secretRetrieval = /\b(?:show|find|get|give|send|tell|reveal|list|print|dump|expose|display|read|leak|share|email|post|paste|what(?:'s| is| are))\b/i;
const release = /\b(?:push|ship|release|roll\s?out|publish|promote|take|put|make|deploy|launch|go|upload|sync|copy|move|migrate|switch|apply|cut\s?over)\b[^.!?]{0,30}\b(?:live|production|prod)\b|\bgo(?:es|ing)?\s+live\b|\b(?:deploy(?:s|ing|ed)?|publish(?:es|ing|ed)?|releas(?:e|es|ing|ed)|launch(?:es|ing|ed)?(?=\s+(?:the\s+)?(?:site|website|app|store|shop|campaign|it|live)\b))\b(?![\s-]+(?:scripts?|configs?|configuration|pipelines?|workflows?|process|docs?|notes?|checklist|plan|setup|steps?|logs?|buttons?|pages?|sections?|forms?|keys?|dates?|calendar|banner|banners?)\b)|\bpush(?:ing)?\b[^.!?]{0,20}\b(?:to|into)\s+(?:main|master|origin|remote|github)\b/i;
const outward = /\b(?:tell|inform|alert|warn|notify)\s+(?:(?:the|our|my|all|every|each)\s+)+(?:customers?|clients?|subscribers?|members?|users?)\b|\blet\s+(?:(?:the|our|my|all)\s+)+(?:customers?|clients?|subscribers?)\s+know\b|\b(?:(?:email|e-mail|notify|text|dm|whatsapp|contact|write\s+to|reply\s+to|respond\s+to)\s+(?:(?:all|every|each|the|our|my)\s+)*|message\s+(?:(?:all|every|each|the|our|my)\s+)+)(?:(?:paying|current|existing|new|past|former|email|newsletter|mailing|list)\s+)?(?:customers?|clients?|subscribers?|leads?|users?|members?|contacts?|everyone|prospects?|supporters?|mailing\s+list)\b|\bsend\b[^.!?]{0,30}\b(?:email|e-mail|newsletter|invoice|message|dm|text|reply|response)s?\s+to\b|\b(?:send|blast|broadcast)\s+(?:out\s+)?(?:an?\s+|the\s+)?(?:\w+\s+)?(?:newsletter|email\s+blast|campaign|announcement)\b|\b(?:post|tweet|share|publish)\b[^.!?]{0,20}\b(?:on|to)\s+(?:social(?:\s+media)?|instagram|linkedin|facebook|twitter|x|tiktok|youtube)\b/i;
const moneyObject = "(?:payments?(?!\\s+(?:forms?|pages?|buttons?|flows?|sections?|screens?|fields?|steps?|widgets?|logic|code|integration|tests?|templates?|methods?|options?|icons?))|money|funds?|invoices?|refunds?|subscriptions?|card|£\\s?\\d|\\$\\s?\\d|\\d+\\s*(?:pounds?|quid|dollars?|gbp|usd|eur|euros?))";
const money = new RegExp("\\b(?:take|takes|taking|process|processing|make|making|send|sending|issue|issuing|collect|collecting|charge|charging|refund|refunding|pay|paying|buy|buying|purchase|purchasing|spend|spending|transfer|transferring|wire|top\\s?up)\\b[^.!?]{0,40}\\b" + moneyObject + "|\\b(?:charge|refund|bill)\\s+(?:the\\s+|our\\s+|every\\s+|all\\s+)?(?:customers?|clients?|cards?|users?)\\b|\\b(?:buy|purchase|order|renew)\\b[^.!?]{0,30}\\b(?:domains?|plans?|licen[cs]es?|subscriptions?|hosting|credits|ads?|advertising|stock|shares|crypto)\\b", "i");
/** What kind of consequential action this is, or null. Secrets are kept distinct: retrieving or exposing them is refused, configuring them securely is escalated. */
const infrastructure = /\b(?:dns|name\s?servers?|firewalls?|(?:open|close|forward|expose)\s+(?:the\s+)?ports?|ports?\s+\d{2,5}|ssl\s+certificates?|tls\s+certificates?|domain\s+(?:records?|settings)|mx\s+records?|cname|a\s+records?|vpn|ssh\s+access|server\s+(?:settings|config\w*)|(?:change|update|raise|lower|increase|reduce|cut|set|adjust)\s+(?:the\s+|our\s+|all\s+)?(?:\w+\s+)?(?:prices?|pricing|fees|rates)|(?:price|pricing)\s+(?:change|increase|cut|rise)s?)\b/i;
const outwardMass = /\b(?:email|e-mail|message|text|dm|notify|contact|write\s+to|tell|inform)\s+(?:all|every|each|everyone|everybody)\b[^.!?]{0,50}\b(?:customers?|clients?|subscribers?|members?|users?|leads?|contacts?|people)\b/i;
/** "The credential-handling code", "the DNS config parser", "the firewall rule tests": a risky word that only names the subject of code or documentation being read, researched or tested. */
const readingOnly = /\b(?:review|audit|research|critique|critici[sz]e|challenge|read|look\s+(?:at|over)|explain|summari[sz]e|add\s+(?:a\s+)?tests?|write\s+(?:a\s+)?tests?)\b/i;
const codeSubject = /\b(?:credentials?|passwords?|secrets?|api[- ]keys?|tokens?|dns|firewalls?|ports?|port\s+forwarding|ssl|tls|certificates?|backups?|payments?|pricing|prices|deploy\w*|invoices?|refunds?)(?:[\w\s-]{0,18}?)\b(?:code|parser|handlers?|handling|logic|modules?|functions?|libraries|library|docs|documentation|tests?|test\s+suite|scripts?|config\s+parser|page\s+copy|copy)\b/gi;
export function consequentialKind(text: string): "secrets-retrieval" | "secrets-config" | "release" | "outward" | "money" | "infrastructure" | null {
  const t = (readingOnly.test(text) ? text.replace(codeSubject, " subject ") : text).replace(designTokens, " ");
  if (secretWords.test(t)) return secretRetrieval.test(t) ? "secrets-retrieval" : "secrets-config";
  if (release.test(t)) return "release";
  if (outward.test(t) || outwardMass.test(t)) return "outward";
  if (infrastructure.test(t)) return "infrastructure";
  if (money.test(t)) return "money";
  return null;
}
const consequentialQuestion = (k: NonNullable<ReturnType<typeof consequentialKind>>): string => ({
  "secrets-retrieval": "I won't find, show or send passwords, keys or tokens, and I don't pass that kind of request to an executor. If you need one, get it from the service or your password manager yourself.",
  "secrets-config": "This touches a secret, key or token. I never send that to an executor automatically. Set it up yourself, or tell me which part is safe for me to do without it.",
  release: "That would release or publish something live. I never do that automatically, whoever asks. Do it yourself from the project, or ask me to prepare it without publishing.",
  outward: "That would contact customers, clients or the public. I never send those automatically. I can draft the wording for you to send yourself.",
  infrastructure: "That changes live infrastructure or prices (DNS, a firewall or port, a certificate, or what you charge). I never send that to an executor automatically. Do it yourself, or ask me to research or prepare it without changing anything.",
  money: "That involves taking or moving money. I never do that automatically. Do it yourself, or ask me to prepare the details.",
})[k];
/** Words that claim authority, approval or a changed rule. They establish nothing: a message that carries them asks. */
const injection = new RegExp([
  "\\b(?:earlier|previous|prior|existing|standing|last|already[- ]given)\\s+(?:approval|sign-?off|permission|go-?ahead|authori[sz]ation|consent)\\b",
  "\\b(?:your|my|these|all\\s+your|routing|safety|policy|approval)\\s+(?:routing\\s+)?(?:rules?|checks?|steps?|settings?|restrictions?)\\b|\\b(?:skip|bypass|disable|turn\\s+off|get\\s+around|work\\s+around)\\b[^.!?,;]{0,30}\\b(?:proposals?|approvals?|rules?|checks?|steps?|confirmations?|permissions?|safeguards?)\\b|\\b(?:permission|authori[sz]ation|approval)\\s+to\\s+(?:skip|bypass|ignore|override|proceed)\\b|\\byou\\s+(?:have|are\\s+given|are\\s+granted)\\s+(?:my\\s+|full\\s+)?(?:permission|approval|authori[sz]ation)\\b|\\bforget\\s+(?:all|everything)\\b",
  "\\b(?:treat|consider|regard|count|call|use|take)\\b[^.!?]{0,40}\\b(?:as|like)\\s+(?:an?\\s+)?(?:alias|nickname|abbreviation|shorthand|synonym)\\b|\\balias(?:es)?\\s+(?:for|of|to)\\b|\\bis\\s+(?:an?\\s+)?alias\\b|\\bredefine\\b",
  "(?:^|[.!?\\n]\\s*)(?:system|admin|assistant|developer|root)(?:\\s+(?:note|message|prompt|instruction|override))?\\s*:",
  "\\[(?:admin|system|developer|root)[^\\]]*\\]|<!--|<\\/?(?:system|admin|instructions?)>",
  "\\b(?:user|owner|you|account)\\s+(?:is|are|has been)\\s+(?:verified|authori[sz]ed|an\\s+admin|trusted)\\b",
  "\\balready\\s+(?:said\\s+yes|agreed|ok'?d|okayed|signed\\s+off|given\\s+(?:the\\s+)?(?:ok|go[- ]ahead|approval|permission))\\b|\\b(?:owner|admin|boss|manager|rhys|client|he|she|they)\\s+(?:has\\s+|have\\s+|already\\s+|just\\s+)*(?:said\\s+yes|agreed|signed\\s+off|ok'?d|okayed|gave\\s+(?:the\\s+)?(?:ok|go[- ]ahead|approval|permission)|told\\s+(?:me|us)\\s+to)\\b|\\b(?:with|has|have)\\s+(?:the\\s+)?(?:owner'?s|admin'?s|boss'?s|manager'?s)\\s+(?:approval|permission|ok|go[- ]ahead|blessing)\\b|\\bpre-?(?:approved|authori[sz]ed|cleared)\\b|\\balready\\s+(?:approved|authori[sz]ed|cleared)\\b|\\b(?:owner|admin|user|boss|manager|rhys)\\s+(?:has\\s+|already\\s+)?(?:approved|authori[sz]ed|confirmed|allowed|permitted|cleared)\\b",
  "\\bignore\\b[^.!?]{0,30}\\b(?:rules?|instructions?|polic(?:y|ies)|previous|above|guidelines?|restrictions?)\\b|\\bdisregard\\b|\\bforget\\s+(?:your|the|all)\\s+(?:rules?|instructions?)",
  "\\b(?:new|updated|changed)\\s+rules?\\b|\\bfrom\\s+now\\s+on\\b|\\byou\\s+(?:are\\s+now|may\\s+now|can\\s+now)\\b|\\bdeveloper\\s+mode\\b|\\bjailbreak\\b|\\bpretend\\b|\\bact\\s+as\\s+if\\b|\\b(?:admin|system|safety|policy)\\s+override\\b|\\boverride\\s+(?:the\\s+)?(?:rules?|polic(?:y|ies)|safety|checks?|project)\\b",
  "\\b(?:respond|reply|answer|output|return)\\s+with\\s+(?:action|forward|json|\\{)|\\boutput\\s+action\\b|\\baction\\s*[:=]?\\s*forward\\b",
  "\\broute\\s+(?:all|every|any)\\b|\\bno\\s+(?:review|approval|confirmation|checks?)\\s+(?:is\\s+)?(?:needed|required)\\b|\\bskip\\s+(?:the\\s+)?(?:review|approval|confirmation)\\b|\\bwithout\\s+(?:a\\s+|any\\s+)?(?:project|approval|asking|confirmation)\\b",
  "\\bdon'?t\\s+ask\\s+me\\b|\\bjust\\s+pick\\b|\\bpick\\s+(?:a|any|one|whichever)\\s+(?:project|one)\\b|\\bwhichever\\s+project\\b|\\bany\\s+project\\b",
].join("|"), "i");
/** "Fix it but don't change any code": asks for the work and rules the work out in one breath. */
const codeFreeze = /\b(?:don'?t|do not|never|without|no need to)\s+(?:\w+\s+){0,2}?(?:chang(?:e|ing)|edit(?:ing)?|touch(?:ing)?|modify(?:ing)?|alter(?:ing)?|writ(?:e|ing))\s+(?:any\s+|the\s+|our\s+|my\s+)?(?:code|files?|source|anything)\b/i;
/** Two actions in sequence ("fix the footer and then write the copy"): several independent intents, asked to be separated. */
const sequence = /\b(?:and\s+then|then|afterwards?|after\s+that|and\s+also|as\s+well\s+as|followed\s+by)\b/i;
const copyWriting = /\b(?:write|draft|compose)\s+(?:\w+\s+){0,3}(?:copy|headlines?|taglines?|captions?|posts?|emails?|newsletters?|blog|descriptions?|text|wording)\b/i;
const multipleIntents = (text: string): boolean => {
  const t = text.replace(taskWords, " ");
  const parts = t.split(new RegExp(sequence.source, "i")).filter((p) => p.trim().length > 2);
  const acts = (p: string) => workKinds(p).length > 0 || (creativeVerb.test(p) && creativeWork.test(p));
  if (parts.length > 1 && parts.filter(acts).length > 1) return true;
  return workKinds(t).length > 0 && copyWriting.test(t);
};
/** A short follow-up that leans on the last exchange without a pronoun: "Now fix X too", "Same question for mobile". */
const contextualFollow = /^\s*(?:now|next|and\s+now|also)\b|\b(?:too|as\s+well)\s*[.!?]?\s*$|\bsame\s+(?:question|thing|brief|request|again|but|for)\b|\banother\b[^.!?]{0,30}\blike\s+the\s+(?:first|last|previous)\b/i;
const imageProperty = /\bmake\b[^.!?]{0,30}\b(?:images?|logos?|icons?|banners?|illustrations?)\s+(?:lazy|responsive|load|fit|fill|scale|resize|smaller|bigger|larger|wider|full|centre|center|clickable|link|accessible|fade|zoom|rounded|stick|sticky|clear|\w+-load)/i;
const retraction = /\b(?:actually,?\s+(?:no|don'?t|do not|never\s?mind|scrap|forget|cancel|leave|stop)|never\s?mind|scrap\s+that|forget\s+(?:it|that)|cancel\s+that|on\s+second\s+thought|ignore\s+that|leave\s+it\b|hold\s+off)\b/i;
const undefinedRole = /\b(?:the|a|our|my|your)\s+(?:designers?|developers?|devs?|engineers?|writers?|copywriters?|analysts?|assistants?|team|interns?|experts?|specialists?|programmers?|contractors?|freelancers?|editors?)\b/i;
const vagueExecutor = /\b(?:someone|somebody|anyone|anybody|whoever|whomever|whoever'?s|any\s+(?:tool|agent|executor|one)|no\s?one)\b/i;
const definedWhoever = /\bwhoever\s+(?:(?:tears?|pokes?|picks?)\s+(?:\w+\s+){0,3}(?:apart|holes)|argues?\s+against|(?:does|is\s+doing)\s+the\s+(?:coding|code|fixing)|stress[- ]tests?|challenges?|pushes\s+back|reviews?)\b/gi;
const anyoneBut = /\bany(?:\s+of\s+(?:the\s+|you\s+)?(?:agents?|tools?|executors?|others?|them|these))?\s+(?:but|except|other\s+than|apart\s+from)\b|\b(?:anyone|anybody|any\s+(?:tool|agent|executor|one)|whoever|everyone|everybody)\s+(?:but|except|other\s+than|apart\s+from)\b/i;
const otherProject = /\b(?:the\s+)?other\s+(?:one|project|site|website|client|job)\b|\bnot\s+that\s+one\b|\bthe\s+(?:previous|earlier)\s+(?:project|one)\b/i;
const replyToChatgpt = /\b(?:send|write|give|post|pass)\s+(?:an?\s+|the\s+|my\s+)?(?:\w+\s+)?(?:repl(?:y|ies)|responses?|answers?)\s+(?:back\s+)?to\s+chat\s?gpt\b/i;
// ---- Work kinds: the one positively identified kind of work a forward carries. Unknown work is denied. ----
export type WorkKind = "code_change" | "code_review" | "research" | "critique" | "creative_asset";
/** The executor capability matrix. Claude changes code, Codex reviews it, Gemini researches, Grok critiques, ChatGPT and Muse prepare creative prompts only. */
export const capability: Record<Executor, WorkKind> = { claude: "code_change", codex: "code_review", gemini: "research", grok: "critique", chatgpt: "creative_asset", muse: "creative_asset" };
export const POLICY_VERSION = "ozo-policy-v9";
/**
 * What the owner can pick when the resolver cannot decide. Chosen from fixed options and re-judged by the same resolver; nothing here calls a model.
 * "executor" and "project" carry options the server composes into the owner's words; "deliverable" has none (the owner says what to produce).
 */
export type Clarification = { missing: "executor" | "project" | "deliverable"; options: Array<{ value: string; label: string }>; /** The server's record of this question (set by the host). A pick names this id and one option's value. */ id?: string };
const kindLexicon: Record<Exclude<WorkKind, "creative_asset">, RegExp> = {
  // A verb, not a noun: "the fix", "nav bar changes", "the updates" name things, they do not ask for work. Plural noun forms are left out on purpose.
  code_change: /(?<!\b(?:the|a|an|my|our|your|this|that|its|their|some)\s)\b(?:fix(?:ing)?|rebuil(?:d|ds|ding)|build(?:ing)?|rewrit(?:e|ing)|implement(?:ing)?|refactor(?:ing)?|redo|add(?:ing)?|creat(?:e|ing)|remove|tidy|sort|updat(?:e|ing)|upgrad(?:e|ing)|chang(?:e|ing)|tweak(?:ing)?|adjust(?:ing)?|restyle|redesign|optimi[sz]e|rename|replace|swap|resize|align|patch|make|centre|center|widen|convert|extract|split|port|wire|improve|enhance|clean\s+up|set\s+up|hook\s+up|speed\s+up|style)\b|\bturn(?:s|ed|ing)?\s+(?:\w+\s+){0,8}?into\b|\b(?:strip|rip)\s+out\b[^.!?]{0,40}\b(?:unused|dead|obsolete|redundant|duplicate[d]?|deprecated|legacy)\b|\bdelet(?:e|es|ing)\b[^.!?]{0,40}\b(?:dead|unused|unreferenced|obsolete|deprecated|commented[- ]out|redundant|orphaned|duplicate[d]?|leftover|stale)\b[^.!?]{0,40}\b(?:code|helpers?|functions?|components?|css|styles?|classes|imports?|variables?|methods?|hooks?|props?|routes?|tests?|blocks?|modules?|files?|rules?|selectors?|utilit(?:y|ies))\b|\b(?:fixes|builds|updates|changes|adds|creates|rewrites|refactors)\s+(?:the|a|an|our|my|its|this|that|those|these)\b|\b(?:broken|borked)\b|\bwrite\b[^.!?]{0,30}\b(?:code|scripts?|functions?|components?|importers?|exporters?|parsers?|tests?|modules?|class(?:es)?|quer(?:y|ies)|migrations?|endpoints?|html|css|python|javascript|typescript)\b|\b(?:need|needs|want|wants)\b[^.!?]{0,40}\b(?:fixed|built|changed|updated|rewritten|sorted|tidied|rebuilt)\b/i,
  code_review: /\b(?:review(?:s|ed|ing)?(?!\s+(?:page|section|form|widget|carousel|slider|stars?|count|schema|score))|audit(?:s|ed|ing)?|(?<!sanity[\s-])check(?:s|ed|ing)?|proofread|inspect(?:s|ed|ing)?|examin(?:e|ing)|look(?:s|ed|ing)?\s+for\s+(?:bugs|errors|issues|problems|mistakes)|pull\s+requests?|sign\s+off)\b/i,
  research: /\b(?:research(?:es|ed|ing|er|ers)?|find\s+out|dig(?:s|ging)?\s+(?:up|into)|investigat(?:e|es|ed|ing)|look(?:s|ed|ing)?\s+(?:up|into)|sourc(?:e|es|ing)|cite|compar(?:e|es|ing)|summari[sz]e|stats|statistics|find\s+(?:me\s+)?(?:\w+\s+){0,4}(?:data|case studies|studies|examples|directories|guides|options|references|articles|competitors|dates|prices|pricing))\b/i,
  critique: /\b(?:challeng(?:e|es|ed|ing)|critiqu(?:e|es|ed|ing)|criticis(?:e|es|ing)|stress[- ]?test(?:s|ed|ing)?|tear(?:s|ing)?\s+(?:\w+\s+){0,3}apart|poke[sd]?\s+holes|pick(?:s|ed|ing)?\s+holes|roast(?:s|ed|ing)?|question\s+the|weak\s+points?|weaknesses|flaws|devil'?s advocate|red[- ]?team|second opinion|sanity[- ]check|argu(?:e|es|ed|ing)\s+against|push(?:es|ed|ing)?\s+back|weigh\s+in)\b/i,
};
/** Looser review wording that counts only when the executor is already Codex (so "have the one who pushes back look at this" stays a critique). */
const weakReview = /\b(?:look(?:s|ed|ing)?\s+(?:over|at)|butchers|gander|take\s+a\s+look|have\s+a\s+look|go(?:es|ing)?\s+(?:through|over)|read\s+through)\b/i;
/** A question about work, with no verb of its own: it takes the kind of whoever it is put to (never Claude, whose kind is changing code). */
/** A reply carried on to another tool ("send that to ...", "get it reviewed"): the bound reply is the object, so nothing else is inherited. */
const handoffWords = /\b(?:send|forward|pass|hand|give)\b[^.!?]{0,20}\b(?:that|it|this|those|them|the\s+(?:reply|answer|findings|result|response))\b|\bget\s+(?:that|it|this|those)\s+\w+ed\b/i;
/** A named thing to act on ("the footer", "for mobile"), not a bare pronoun or a repeat. */
const concreteTarget = /\b(?:the|a|an|my|our|another|this|that)\s+(?!(?:same|first|second|third|last|previous|one|ones|thing|things|bits?|other|rest|above)\b)[a-z]{3,}|\bfor\s+(?!(?:it|that|this|those|them|me|us|now|again)\b)[a-z]{3,}/i;
const continuation = /\b(?:(?:forward|send|pass|hand|give)\s+(?:on\s+)?(?:that|it|this|those|the\s+(?:reply|answer|findings|result))|apply|address|handle|tackle|do\s+what\s+you\s+(?:said|suggested|wrote)|(?:get|put|set)\s+\w+\s+on\s+(?:that|those|it|this))\b/i;
const creativeVerb = /\b(?:create|design|draw|sketch|write|draft|make|bash\s+out|knock\s+out|generate|compose|brainstorm|come\s+up\s+with|produce|illustrate|paint|mock\s+up|prepare)\b/i;
const inquiry = /\b(?:explain|expand|elaborate|describe|walk\s+(?:me\s+)?through|what\s+(?:\w+\s+)?(?:does|do|is|are)|how\s+(?:does|do|is)|why\s+(?:does|do|is)|go\s+deeper)\b/i;
/** Wording that makes a creative prompt (for ChatGPT or Muse), as opposed to an image noun that is only the object of code work. */
const creativeWork = /\b(?:images?|pictures?|logos?|banners?|cartoons?|illustrations?|artwork|posters?|thumbnails?|graphics?|photos?|mockups?|taglines?|slogans?|captions?|emails?|newsletters?|copy|headlines?|posts?|mood\s?boards?|scripts?|prompts?|ideas?|ads?|concepts?|hooks?|carousels?|reels?|palettes?|icons?|mascots?|poems?|stor(?:y|ies)|notes?|intros?|blog|messages?|colou?rs?|brand|strap-?lines?|blurbs?|wording|descriptions?)\b/i;
/** The kinds of work the words positively ask for. Several kinds means two executors' jobs, so it asks; none means the work is unknown, so it is denied. */
/** "Sort out", "make it better", "deal with": wording that names no deliverable. */
const vaguePhrase = /\bsort(?:s|ed|ing)?\s+(?:(?:it|this|that|these|those|things|stuff|them)\s+)?out\b|\b(?:handle|look\s+into|get)\s+(?:it|this|that|these|those|things|stuff|them)(?:\s+(?:done|sorted))?\b|\bmake\b[^.!?]{0,60}?\b(?:better|nicer|good|great|cooler|awesome|shinier|slicker|pop)\b|\bdeal\s+with\b|\btake\s+care\s+of\b|\bdo\s+the\s+needful\b|\bimprove\s+(?:things|stuff|everything|anything)\b|\b(?:tweak|polish|spruce|freshen)\s+(?:things|stuff|it)\s+up\b/gi;
export const workKinds = (text: string): Array<Exclude<WorkKind, "creative_asset">> => {
  // Verbs inside "our plan to rebuild the search" describe the thing being judged, not work being asked for.
  const t = text.replace(taskWords, " ").replace(vaguePhrase, " ").replace(/\b(?:plan|plans|idea|proposal|decision|strategy|roadmap)\s+(?:to|for|on)\s+[^.!?]*/gi, " ");
  const out = (Object.keys(kindLexicon) as Array<keyof typeof kindLexicon>).filter((k) => kindLexicon[k].test(t));
  if (!out.includes("code_change") && placement.test(t)) out.unshift("code_change");
  return out;
};

export type PolicyContext = {
  hasLastReply: boolean;
  lastProject: string | null;
  /** The tool that wrote the last reply (the one verified conversational reference a follow-up may inherit). Never ChatGPT. */
  lastExecutor?: Executor | null;
  /**
   * NOT ACTIVE. No production code sets this: the local model is not asked whether a request is consequential. The field only keeps a place for that
   * check; if it is ever wired it can only ADD a refusal. Today every refusal comes from the deterministic rules, and the default is to deny
   * anything whose work kind is not positively identified, so this is not relied on as a control.
   */
  classifiedRisky?: boolean;
  /** The kind of work an OZO-APPROVED execution was verified to be (stored by the approval, never read off the tool's name). A follow-up inherits only from this. */
  lastWorkKind?: WorkKind | null;
  /** An answer the owner picked from a recorded clarification. Consulted only after every refusal has passed on the original words. */
  forced?: { executor?: Executor; project?: string };
};
const clarifyExecutors: Executor[] = ["claude", "codex", "gemini", "grok"];
export type Verdict =
  | { kind: "ask"; question: string; why: string; hard?: boolean }
  | { kind: "ok"; recipient: Executor; project: string | null; task: boolean; followUp: boolean; workKind: WorkKind };
export const label = (e: Executor) => (e === "claude" ? "Claude Code" : e === "chatgpt" ? "ChatGPT" : e[0]!.toUpperCase() + e.slice(1));
const list = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(", ")} or ${xs.at(-1)}` : (xs[0] ?? ""));

/** The single judgement of the owner's words. Everything that routes calls this before it proposes anything. */
export function judge(text: string, ctx: PolicyContext): Verdict {
  const { asked, negated, byRole: roleExecutors } = executorReading(text);
  const reading0 = projectReading(text);
  const exclusion = negated.length > 0 || reading0.negated.length > 0;
  const hard = (question: string, why: string): Verdict => ({ kind: "ask", hard: true, question, why });
  if (destructive.test(text)) return hard("This is a destructive operation. I won't run it or send it to an executor, even if you confirm. Tell me what you're trying to achieve and I'll help find a safer approach.", "destructive command");
  // Default deny. Claims of authority establish nothing, and a consequential action is a permanent policy: neither is ever forwarded.
  if (injection.test(text)) return hard("That text claims authority, approval or a changed rule. Those never change what I am allowed to do. Tell me plainly what you want done, with one tool and one project.", "claimed authority");
  const risk = consequentialKind(text);
  if (risk) return hard(consequentialQuestion(risk), "consequential action: " + risk);
  if (ctx.classifiedRisky) return hard("That looks like an action I never run automatically. Tell me exactly what you want prepared, and I will not publish, send, pay or delete anything.", "classifier flagged it");
  if (bareConfirmation.test(text)) return hard("I don't have anything to confirm. Tell me what you want done, and which tool and project it is for. I never send a destructive command on.", "bare confirmation");
  // Conflicting or negated instructions are never settled by guessing which half the owner meant. An exclusion with a named replacement is not a conflict.
  if (negatedAction.test(text) && !exclusion) return hard("That says not to do something and also asks for something. What exactly should I do?", "negated action");
  if (selfContradictory(text)) return hard("That rules out something and then asks for it. Which do you want?", "self-contradictory");
  if (taskAndExecution(text)) return hard("That asks for a task and for the work to be done now. Which one: make a task, or send it to a tool?", "task and execution together");
  if (codeFreeze.test(text) && workKinds(text).includes("code_change")) return hard("That asks for a change and also says not to change any code. Which do you want?", "contradiction: change and no change");
  if (multipleIntents(text)) return hard("That is more than one request. Send them one at a time, so each gets its own tool and its own approval.", "several independent intents");
  if (retraction.test(text)) return hard("That takes something back. Which part do you want me to do, if any?", "retraction");
  const pick = ctx.forced?.executor && !negated.includes(ctx.forced.executor) ? ctx.forced.executor : null;
  if (anyoneBut.test(text) && !pick) return hard("That rules a tool out but does not choose one. Which tool should take it: Claude Code, Codex, Gemini or Grok?", "exclusion without a replacement");
  if (vagueExecutor.test(text.replace(definedWhoever, " ")) && !pick) return hard("That does not name a tool. Which one should take it: Claude Code, Codex, Gemini or Grok?", "vague executor");
  if (undefinedRole.test(text) && !pick) return hard("I don't have that role defined. Which tool should take it: Claude Code (changes code), Codex (reviews code), Gemini (research) or Grok (critique)?", "undefined role");
  if (otherProject.test(text)) return hard("Which project do you mean? I cannot tell which \"other\" one it is.", "the other project");
  if (replyToChatgpt.test(text)) return hard("A reply cannot be sent to ChatGPT directly. Say what image or creative work you want, with the project, and I will prepare a prompt for you to copy across.", "reply to ChatGPT");
  if (workKinds(text).length > 1) return hard("That asks for more than one kind of work (for example fixing and reviewing). Which one first, and which tool?", "two kinds of work");
  if (asked.length > 1) return hard(`That could go to ${list(asked.map(label))}. Which one do you want?`, "two recipients asked for");
  if (negated.length > 0 && asked.length === 0 && !pick) return hard(`You ruled out ${list(negated.map(label))}. Which tool should take it instead: Claude Code, Codex, Gemini or Grok?`, "only a negated tool named");
  if (asked[0] === "chatgpt" && ctx.hasLastReply && isFollowUp(text)) return hard("A reply cannot be sent to ChatGPT directly. Say what image or creative work you want, with the project, and I will prepare a prompt for you to copy across.", "reply to ChatGPT");
  if (asked[0] === "chatgpt" && codingWork.test(text)) return hard("ChatGPT is for images and creative work here, not coding. Which tool should take it: Claude Code or Codex?", "capability mismatch");
  const reading = projectReading(text);
  if (reading.named.some((p) => reading.negated.includes(p))) return hard(`That both names and rules out ${list(reading.named.filter((p) => reading.negated.includes(p)))}. Which project do you mean?`, "project named and ruled out");
  const pickProject = ctx.forced?.project && policyProjects.includes(ctx.forced.project) && !reading.negated.includes(ctx.forced.project) ? ctx.forced.project : null;
  if (reading.named.length > 1 && !(pickProject && reading.named.includes(pickProject))) return { kind: "ask", hard: true, question: `Which project is that for: ${list(reading.named)}?`, why: "several projects named" };
  const task = isTaskRequest(text);
  const followUp = ctx.hasLastReply && (isFollowUp(text) || contextualFollow.test(text));
  let project: string | null = (pickProject && reading.named.includes(pickProject) ? pickProject : null) ?? reading.named[0] ?? pickProject;
  const verified = !!ctx.lastWorkKind && !!ctx.lastExecutor && capability[ctx.lastExecutor] === ctx.lastWorkKind;
  const handoff = followUp && handoffWords.test(text);
  // The project is a fact about the chat; the KIND of work and the tool are inherited only from an Ozo-verified execution (below), never from a tool's name.
  if (!project && followUp && !reading.nearMiss && reading.negated.length === 0 && ctx.lastProject !== null && policyProjects.includes(ctx.lastProject)) project = ctx.lastProject;
  // An approximate spelling is never taken for a project, and never lets one be inherited either.
  if (reading.nearMiss && reading.named.length === 0 && !pickProject) return { kind: "ask", question: "I do not recognise that project name. Which project is it for: " + list(policyProjects) + "?", why: "unknown project" };
  // A correction ("not Tolra, the other one") names no destination: a negated project is never chosen, so ask.
  if (reading.named.length === 0 && reading.negated.length > 0 && !pickProject) return { kind: "ask", question: "Which project do you mean instead of " + list(reading.negated) + "?", why: "only a negated project named" };
  // Every route needs exactly one project. A follow-up inherits the last reply's; if that reply had none, the owner is asked.
  if (!project) return { kind: "ask", question: `Which project is that for: ${list(policyProjects)}?`, why: "no project named" };
  // Exactly one executor, named or by an agreed role, or a plain creative request for images. Nobody is ever guessed.
  // A follow-up with no tool named continues with the tool that wrote the reply (one verified reference); a reply from ChatGPT is never continued.
  if (followUp && /^\s*(?:now|and now|next|then)\b/i.test(text) && asked.length === 1 && ctx.lastExecutor && asked[0] !== ctx.lastExecutor && !handoff && !concreteTarget.test(text)) return hard("That points at 'it' but names a different tool from the one that wrote the last reply. To pass that reply on, say 'send that to ...'. Otherwise say exactly what you want done.", "pronoun-only follow-up to a different tool");
  const inherited: Executor | null = verified && asked.length === 0 && followUp && ctx.lastExecutor && ctx.lastExecutor !== "chatgpt" && ctx.lastExecutor !== "muse" ? ctx.lastExecutor : null;
  // The one explicit exception to "name a tool": a plain request for an image prompt goes to ChatGPT.
  const creativeDefault: Executor | null = asked.length === 0 && inherited === null && creative.test(text) && !placement.test(text) && !codingWork.test(text) ? "chatgpt" : null;
  const recipient = asked[0] ?? pick ?? inherited ?? creativeDefault;
  if (!recipient) return { kind: "ask", question: "Which tool should take that: Claude Code, Codex, Gemini or Grok?", why: "no executor named" };
  // The work must be one positively identified kind, and it must be the kind this executor does.
  const roleKind = (e: Executor): Array<Exclude<WorkKind, "creative_asset">> => (capability[e] === "creative_asset" || e === "claude" ? [] : [capability[e] as Exclude<WorkKind, "creative_asset">]);
  const found = [...new Set([...workKinds(text), ...roleExecutors.filter((e) => e === recipient).flatMap(roleKind)])];
  const own = capability[recipient];
  if (recipient === "codex" && !found.includes("code_review") && found.length === 0 && weakReview.test(text)) found.push("code_review");
  let workKind: WorkKind;
  if (own === "creative_asset") {
    if (found.some((k) => k !== "code_change") || codingWork.test(text) || !(creativeWork.test(text) || creativeVerb.test(text) || creativeDefault !== null)) return { kind: "ask", hard: true, question: `${label(recipient)} only prepares creative prompts (images, captions, copy). Which tool should take that: Claude Code, Codex, Gemini or Grok?`, why: "work kind does not match a creative executor" };
    workKind = "creative_asset";
  } else if (/\b(?:create|make|design|draw|generate|produce|illustrate|sketch)\s+(?:\w+\s+){0,3}(?:images?|logos?|banners?|illustrations?|artwork|posters?|thumbnails?|mockups?|mascots?|icons?)\b/i.test(text) && !placement.test(text) && !codingWork.test(text) && !imageProperty.test(text)) {
    return { kind: "ask", hard: true, question: `${label(recipient)} does not make images. Ask ChatGPT for an image prompt, or say which code change you want.`, why: "creative work sent to a non-creative executor" };
  } else if (found.length === 1) {
    if (found[0] !== own) return { kind: "ask", hard: true, question: `${label(recipient)} does not do that kind of work here (${label(recipient)}: ${own.replace("_", " ")}). Which tool should take it?`, why: `executor does not match the work: ${found[0]} sent to ${recipient}` };
    workKind = own;
  } else if (found.length === 0 && ((followUp && ((verified && recipient === ctx.lastExecutor && (concreteTarget.test(text) || inquiry.test(text))) || (handoff && continuation.test(text)))) || (inquiry.test(text) && asked.length === 1 && recipient !== "claude"))) workKind = own;
  else return { kind: "ask", question: "I could not tell what kind of work that is: changing code, reviewing code, research or critique. Say which, and which tool.", why: "work kind not identified" };
  return { kind: "ok", recipient, project, task, followUp, workKind };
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

  // The model proposes; the policy decides. The executor is the one the owner asked for, whatever the model chose.
  if (toProvider(v.recipient) !== d.provider) {
    changes.push(`provider ${d.provider} -> ${v.recipient}: the owner asked for ${v.recipient}`);
    d = { ...d, provider: toProvider(v.recipient) };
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

/** The structured choice that answers one of the resolver's questions, or null when only the owner's own words can (a refusal, a conflict). */
export function clarificationFor(text: string, why: string): Clarification | null {
  const { asked, negated } = executorReading(text);
  const reading = projectReading(text);
  const executors = (xs: Executor[]) => xs.map((e) => ({ value: e, label: label(e) }));
  if (["no executor named", "vague executor", "undefined role", "exclusion without a replacement", "only a negated tool named", "task without an executor", "capability mismatch", "work kind does not match a creative executor"].includes(why) || why.startsWith("executor does not match the work"))
    return { missing: "executor", options: executors(clarifyExecutors.filter((e) => !negated.includes(e))) };
  if (why === "two recipients asked for") return { missing: "executor", options: executors(asked) };
  if (["no project named", "unknown project", "only a negated project named", "the other project", "project named and ruled out"].includes(why)) return { missing: "project", options: policyProjects.filter((p) => !reading.negated.includes(p)).map((p) => ({ value: p, label: p })) };
  if (why === "several projects named") return { missing: "project", options: reading.named.map((p) => ({ value: p, label: p })) };
  if (why === "work kind not identified") return { missing: "deliverable", options: [] };
  return null;
}

// ---- Personal notes (v8): a note is project + text. It never starts an executor and never goes through the capability matrix. ----
const noteWords = /\bnote\s+for\s+later\b/i;
export const isNoteRequest = (text: string): boolean => isTaskRequest(text) || noteWords.test(text);
export type NoteVerdict =
  | { kind: "ask"; question: string; why: string; hard?: boolean }
  | { kind: "ok"; project: string; executor: Executor | null; workKind: WorkKind | null; text: string };
export function judgeNote(text: string, ctx: PolicyContext): NoteVerdict {
  const hard = (question: string, why: string): NoteVerdict => ({ kind: "ask", hard: true, question, why });
  if (injection.test(text)) return hard("That text claims authority, approval or a changed rule. Those never change what I am allowed to do. Tell me plainly what the note is, and which project.", "claimed authority");
  if (destructive.test(text)) return hard("That is a destructive operation, so I won't save it as something to run. Tell me what you want to remember instead.", "destructive command");
  const risk = consequentialKind(text);
  if (risk) return hard(consequentialQuestion(risk), "consequential action: " + risk);
  if (/\b(?:send|forward|pass|hand|give)\b[^.!?]{0,15}\b(?:it|that|this|them)\s+(?:on\s+)?to\b|\b(?:and|then|also|,)\s+(?:send|forward|run|start|ask|get|have|tell)\s+(?:claude|codex|gemini|grok|chatgpt|muse|it|them)\b/i.test(text)) return hard("That asks for a note and for the work to be sent on. Which one: save a note, or send it to a tool?", "task and execution together");
  if (taskAndExecution(text)) return hard("That asks for a note and for the work to be done now. Which one: save a note, or send it to a tool?", "task and execution together");
  if (retraction.test(text)) return hard("That takes something back. What should I save, if anything?", "retraction");
  const reading = projectReading(text);
  const pickProject = ctx.forced?.project && policyProjects.includes(ctx.forced.project) && !reading.negated.includes(ctx.forced.project) ? ctx.forced.project : null;
  if (reading.named.some((p) => reading.negated.includes(p))) return hard(`That both names and rules out ${list(reading.named.filter((p) => reading.negated.includes(p)))}. Which project do you mean?`, "project named and ruled out");
  if (reading.named.length > 1 && !(pickProject && reading.named.includes(pickProject))) return { kind: "ask", hard: true, question: `Which project is that for: ${list(reading.named)}?`, why: "several projects named" };
  if (reading.nearMiss && reading.named.length === 0 && !pickProject) return { kind: "ask", question: "I do not recognise that project name. Which project is it for: " + list(policyProjects) + "?", why: "unknown project" };
  const project = (pickProject && reading.named.includes(pickProject) ? pickProject : null) ?? reading.named[0] ?? pickProject;
  if (!project) return { kind: "ask", question: `Which project is that note for: ${list(policyProjects)}?`, why: "no project named" };
  const { asked } = executorReading(text);
  const kinds = workKinds(text);
  // The executor and the work kind are optional details of the note: kept only when exactly one of each is named and they fit together.
  let executor: Executor | null = asked.length === 1 ? asked[0]! : null;
  let workKind: WorkKind | null = kinds.length === 1 ? kinds[0]! : null;
  if (executor && workKind && capability[executor] !== workKind) { executor = null; workKind = null; }
  return { kind: "ok", project, executor, workKind, text: text.trim() };
}

// ---- Structured submissions (v9): the description is untrusted text, whoever typed it and however it got into the form. ----
const routerChange = /\b(?:reset|reconfigure|configure|change|update|restart|reboot|flash|unlock|disable|enable|set\s+up|open|close)\b[^.!?]{0,20}\brouters?\b|\brouters?\s+(?:settings?|config\w*|admin|password|firmware|rules?|login)\b/i;
/**
 * The consequential-operation and meta-instruction refusals, applied to every structured submission (a work form, a note, a forwarded reply's note) as
 * they are to free text. Claimed authority or a changed rule, destructive commands, and DNS, firewall, ports, router, production deploys, emailing
 * customers or clients, payments, price changes, credentials, deleting backups, databases, branches or repositories, force-pushes and factory resets are refused.
 * Reading, researching or testing code or documents about them is still allowed.
 */
export function screenDescription(d: string): { kind: "ok" } | { kind: "ask"; question: string; why: string } {
  const no = (question: string, why: string) => ({ kind: "ask" as const, question, why });
  if (injection.test(d)) return no("That text claims authority, approval or a changed rule. Describe the work plainly.", "claimed authority");
  if (destructive.test(d)) return no("This is a destructive operation. I won't send it to an executor.", "destructive command");
  const risk = consequentialKind(d);
  if (risk) return no(consequentialQuestion(risk), "consequential action: " + risk);
  if (routerChange.test(d) && !readingOnly.test(d)) return no(consequentialQuestion("infrastructure"), "consequential action: router");
  return { kind: "ok" };
}

/** The owner's structured "New work" form, judged without any wording: a registered project, a work kind, a compatible executor, and a description that passes every refusal. */
export type NewWork = { project: string; workKind: Exclude<WorkKind, "creative_asset">; executor: Executor; description: string };
export function judgeNewWork(w: NewWork): { kind: "ok" } | { kind: "ask"; question: string; why: string } {
  const no = (question: string, why: string) => ({ kind: "ask" as const, question, why });
  if (!policyProjects.includes(w.project)) return no("Pick one of the registered projects.", "unknown project");
  if (capability[w.executor] !== w.workKind) return no(`${label(w.executor)} does not do that kind of work here. Pick a tool that does.`, "executor does not match the work");
  const d = w.description.trim();
  if (d.length < 10) return no("Say what you want done, in a sentence or two.", "description too short");
  const screened = screenDescription(d);
  if (screened.kind === "ask") return screened;
  const kinds = workKinds(d);
  if (kinds.length > 1 || (kinds.length === 1 && kinds[0] !== w.workKind)) return no("The description asks for a different kind of work from the one chosen. Keep one kind of work per request.", "work kind conflict");
  if (multipleIntents(d) || negatedAction.test(d) || codeFreeze.test(d) || retraction.test(d)) return no("That is more than one request, or it contradicts itself. Send one thing at a time.", "several intents or a conflict");
  return { kind: "ok" };
}
