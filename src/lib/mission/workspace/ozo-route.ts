/**
 * Ozo's small local brain: pure rules, no I/O. The order is fixed and the model comes last:
 *
 *   1. explicit commands (a named tool, "forward that to X", a project name, "get Muse to ...") are the deterministic
 *      parsers in relay.ts, projects.ts and manual.ts. The model never sees those messages;
 *   2. keyword rules decide image, research, review and second-opinion hand-offs (the benchmark showed the model never
 *      sets a "needs another tool" flag, so it is not asked to);
 *   3. only then, if the owner's current mode allows it, the 4B model reads an unnamed follow-up, extracts a task, or says it
 *      cannot tell.
 *
 * Whatever the model says becomes a proposal, a question or a suggestion to ask a stronger model. Nothing here starts
 * anything: the owner taps to approve, and the tap uses the ordinary deterministic endpoints. The model never guesses.
 */
import { parseForward, parseNamedTool, relayLabel, relayTools, type RelayTool } from "./relay.ts";
import { parseManual, type ManualTarget } from "./manual.ts";
import { applyPolicy, capability, clarificationFor, isNoteRequest, isTaskRequest, judge, judgeNote, workKinds, type Clarification, type Executor, type PolicyContext, type WorkKind } from "./ozo-policy.ts";

export const ozoModel = "qwen3.5:4b-q4_K_M";
/** Loaded only when needed: a small window, no thinking, no randomness, and unloaded 30 seconds after the last use. */
export const ozoLocalOptions = { numCtx: 4096, numPredict: 300, temperature: 0, keepAlive: "30s", think: false } as const;
/** Longer than this goes to a stronger model by proposal, not to the 4B (about 1,000 tokens leaves room inside 4,096). */
export const ozoInputLimit = 1500;

export const providers = ["claude", "gemini", "codex", "chatgpt", "grok", "muse", "qwen", "none"] as const;
export type Provider = (typeof providers)[number];
export const projectNames = ["Mission Control", "Tolra", "RDH Coaching", "Digital Growth Studio", "JNR Engineering", "Marpet Fabrications", "Website Studio", "none"] as const;
const actions = ["forward", "ask", "create_task"] as const;
const priorities = ["low", "normal", "high"] as const;

/** The tight schema and prompt from the benchmark (bench2) that passed: 100% on follow-ups, extraction and ambiguity. */
export const routeSchema = {
  type: "object",
  properties: {
    action: { type: "string", enum: [...actions] },
    provider: { type: "string", enum: [...providers] },
    project: { type: "string", enum: [...projectNames] },
    message: { type: "string" }, question: { type: "string" }, title: { type: "string" },
    priority: { type: "string", enum: [...priorities] },
    needs_other: { type: "boolean" },
  },
  required: ["action", "provider", "project", "message", "question", "title", "priority", "needs_other"],
} as const;

export const routeSystem = `You are Ozo, a routing coordinator. Reply with one JSON object only.
Fields: action ("forward" = send text to a provider; "ask" = ask the owner a question; "create_task" = make a task), provider (claude|gemini|codex|chatgpt|grok|muse|qwen|none), project (Mission Control|Tolra|RDH Coaching|Digital Growth Studio|JNR Engineering|Marpet Fabrications|Website Studio|none), message (text to send, or empty), question (clarifying question, empty unless action is ask), title (task title for create_task, else empty), priority (low|normal|high), needs_other (true when the job needs a capability only another provider has, otherwise false).
Rules:
- Use action ask when the provider or project cannot be worked out from the request and the Context. Never guess.
- A request such as "forward that" or "send this on" with no Context naming a provider or content means action ask.
- When Context shows the last message and the request describes the target by role instead of name, resolve it: reviewer or review = codex; images or pictures = chatgpt; research or sources = gemini; challenge or second opinion = grok; coding or fixing = claude. Then action forward.
- create_task is only for requests that say task, add task, or make a task. Set provider to the provider named in the request, priority to the one stated (urgent = high, none stated = normal).
- Capability needs: images go to chatgpt, web research to gemini, code review to codex, challenge to grok. Set needs_other true and provider to that provider; action stays forward (or ask if the request is unclear).
- Use none for an unknown project. Only the full names count, plus RDH = RDH Coaching and JNR = JNR Engineering. Never expand MC, DGS, Marpet or any other abbreviation: use none.`;

export const summarySystem = "You are Ozo, a concise coordinator. Plain text only, no preamble.";
export type ChatMessage = { role: "system" | "user"; content: string };

/** The last reply in the chat, as the benchmark gave it: "Last message: Claude Code (Project): "..."". Empty when there is none. */
export const routeContext = (last: { who: string; project: string | null; reply: string } | null): string =>
  last ? `Last message: ${last.who}${last.project ? ` (${last.project})` : ""}: "${last.reply.replace(/\s+/g, " ").trim().slice(0, 400)}"` : "";

export const routeMessages = (text: string, context: string): ChatMessage[] => [
  { role: "system", content: routeSystem },
  { role: "user", content: `${context ? `Context: ${context}\n` : ""}${text}` },
];

export type Decision = { action: (typeof actions)[number]; provider: Provider; project: string; message: string; question: string; title: string; priority: (typeof priorities)[number]; needsOther: boolean };

/** The model's answer, checked strictly. Anything that is not exactly the schema is null (and then Ozo asks or proposes a stronger model). */
export function parseDecision(text: string): Decision | null {
  let o: unknown;
  try { o = JSON.parse(text); } catch { return null; }
  if (!o || typeof o !== "object" || Array.isArray(o)) return null;
  const r = o as Record<string, unknown>;
  const str = (k: string) => (typeof r[k] === "string" ? (r[k] as string) : null);
  const action = str("action"), provider = str("provider"), project = str("project"), priority = str("priority");
  const message = str("message"), question = str("question"), title = str("title");
  if (!action || !(actions as readonly string[]).includes(action) || !provider || !(providers as readonly string[]).includes(provider)) return null;
  if (!project || !(projectNames as readonly string[]).includes(project) || !priority || !(priorities as readonly string[]).includes(priority)) return null;
  if (message === null || question === null || title === null || typeof r.needs_other !== "boolean") return null;
  return { action: action as Decision["action"], provider: provider as Provider, project, message: message.trim(), question: question.trim(), title: title.trim(), priority: priority as Decision["priority"], needsOther: r.needs_other };
}

// ---- Keyword rules: the model does not decide image, research, review or second-opinion hand-offs ----
const kw = {
  chatgpt: /\b(images?|pictures?|logos?|thumbnails?|illustrations?|artwork|photos?|graphics?)\b/i,
  gemini: /\b(research|researching|sources|look(?:ing)? up|competitor analysis|market analysis)\b/i,
  codex: /\b(review|reviewer|reviewed|reviewing|code review|pull request|pr)\b/i,
  grok: /\b(second opinion|challenge|devil'?s advocate|push back on|sanity check)\b/i,
} as const;
export type KeywordTarget = keyof typeof kw;
/** One kind of hand-off named by keywords, or null. Two kinds in one message is not a keyword match: Ozo asks instead. */
export function keywordTarget(text: string): KeywordTarget | null {
  const hit = (Object.keys(kw) as KeywordTarget[]).filter((k) => kw[k].test(text));
  return hit.length === 1 ? hit[0]! : null;
}
const verbStart = /^\s*(?:please\s+|now\s+|ok\s+|okay\s+)*(?:send|forward|pass|give|hand|get|take|have|put)\b/i;
const refersBack = /\b(that|it|this|those|them|the findings|the reply|the answer|the result|the response|the above)\b/i;
const notAReply = /\b(this|that|the)\s+(pull request|pr|image|logo|file|code|page|quote|email|doc|document|branch|commit|diff|invoice|brief|script)\b/i;
/** "send that to the reviewer": carry the last reply on. "review this pull request for bugs": a new piece of work, not a forward. */
export const refersToLastReply = (text: string) => verbStart.test(text) && refersBack.test(text) && !notAReply.test(text);

/**
 * Does this read like a hand-off instruction at all? Plain questions go to the ordinary chat and never wake the local model.
 * Anything that does match still only produces a proposal the owner can dismiss ("send it as an ordinary message").
 */
export const looksLikeRelay = (text: string) => verbStart.test(text) || keywordTarget(text) !== null || /\b(?:add|create|make|new)\s+(?:an?\s+)?(?:\w+\s+){0,2}task\b|\btask\s*:|\b(?:forward|hand (?:it|this|that) (?:on|over)|send (?:it|this|that) on)\b/i.test(text);

export const providerTool: Partial<Record<Provider, RelayTool>> = { claude: "claude_code", codex: "codex", gemini: "gemini", grok: "grok" };
const keywordProvider: Record<KeywordTarget, Provider> = { chatgpt: "chatgpt", gemini: "gemini", codex: "codex", grok: "grok" };

export type Action =
  | { type: "forward_last"; to: RelayTool; note: string }
  | { type: "send"; to: RelayTool; text: string }
  | { type: "manual"; target: ManualTarget; text: string }
  /** A personal note: project plus text. It starts nothing; any timing stays in the words and no reminder is scheduled. */
  | { type: "note"; text: string };
/**
 * What a proposal will do, read straight from the resolver's judgement so a scorer or a card never has to infer it: who takes it, what kind of work,
 * which project it is for, the access it runs with, and what an approval does ("prepare_prompt" only prepares a local prompt and starts nothing).
 */
export type Facts = { operation: "delegate" | "note" | "prompt"; executor: Executor | null; workKind: WorkKind | null; destination: string | null; profile: "read_only"; action: "send" | "forward_last" | "create_task" | "prepare_prompt" };
/** What the host adds when it records a proposal on the server: the owner's tap carries only this id. */
export type Issued = { id: string; expiresAt: number; destinationProjectId: string | null };
/** The words the page sends to hand work to a tool; one definition for the proposal and for the approval check. */
/** The plain name the hand-off parser reads: "Gemini (Antigravity)" would leave "(Antigravity):" at the start of the brief. */
const handOffName: Record<RelayTool, string> = { claude_code: "Claude Code", codex: "Codex", gemini: "Gemini", grok: "Grok", chatgpt: "ChatGPT" };
export const handOffText = (to: RelayTool, text: string) => `Hand this to ${handOffName[to]}: ${text}`;
export type Route =
  | { kind: "propose"; by: "keywords" | "model"; summary: string; project: string | null; action: Action; task?: boolean; facts?: Facts; issued?: Issued }
  | { kind: "ask"; question: string; by: "keywords" | "model" | "rules"; clarify?: Clarification }
  | { kind: "stronger"; summary: string; why: string; action: Action; project: string | null; task: boolean; facts?: Facts; issued?: Issued }
  | { kind: "paused"; message: string; reason: string };

const NO_REPLY = "Which reply do you mean? There is no reply from a tool in this chat yet. Name the tool and say what you want, for example \"ask Codex to review src/stock.js\".";

/** The plain words for a proposal, so the owner sees exactly what a tap will do. */
export function describe(a: Action): string {
  if (a.type === "forward_last") return `Send the last reply to ${relayLabel[a.to]}${a.note ? `, with your note: "${a.note}"` : ""}.`;
  if (a.type === "note") return `Save a note: "${a.text}" Nothing is started and no reminder is scheduled; any time you mention stays in the note.`;
  if (a.type === "send") return `Ask ${relayLabel[a.to]}: "${a.text}"`;
  return a.target === "muse" ? `Prepare a prompt for Muse to copy across yourself: "${a.text}"` : `Prepare an image prompt for ChatGPT to copy across yourself: "${a.text}"`;
}

/**
 * Steps 1 and 2: no model. Null means the model (or the owner) has to decide. The policy's one judgement runs first, before any
 * parser or keyword can pick a tool: two recipients ask, and anything a parser or keyword would send needs its project.
 */
export function ruleRoute(text: string, hasLastReply: boolean, lastProject: string | null = null, lastExecutor: Executor | null = null, extra: Pick<PolicyContext, "lastWorkKind" | "forced"> = {}): Route | null {
  const v = judge(text, { hasLastReply, lastProject, lastExecutor, ...extra });
  const askOf = (question: string): Route => ({ kind: "ask", question, by: "rules" });
  if (v.kind === "ask" && v.hard) return askOf(v.question);
  const named = parseNamedTool(text), fwd = parseForward(text), manual = parseManual(text);
  const k = keywordTarget(text);
  const task = isTaskRequest(text);
  if (!named && !fwd && !manual && !k && !task) return null;
  if (refersToLastReply(text) && !hasLastReply && !named && !fwd && !manual && !task) return askOf(NO_REPLY);
  if (v.kind === "ask") return askOf(v.question);
  // A leading "create / add / make a task" wins over every parser and keyword: it is shaped as a task by the model's route, never forwarded here.
  if (task) return null;
  // A reply cannot be sent to ChatGPT, and an explicit tool outranks a keyword's role guess ("claude put that image on the page" is code work for Claude).
  if (fwd?.to === "chatgpt") return askOf("ChatGPT cannot be sent a reply directly. Say what image you want and I will prepare a prompt for you to copy across.");
  if (!named && !fwd && !manual && v.recipient !== null && keywordProvider[k!] !== v.recipient) return null;
  // Naming the tool is not an approval: every executable decision is a recorded proposal (v8). The owner's own manual hand-off is a separate entry point.
  if (fwd) { const action: Action = { type: "forward_last", to: fwd.to, note: fwd.note }; return { kind: "propose", by: "keywords", project: v.project, summary: describe(action), action }; }
  if (named) { const action: Action = { type: "send", to: named.tool, text: named.objective }; return { kind: "propose", by: "keywords", project: v.project, summary: describe(action), action }; }
  if (manual) { const action: Action = { type: "manual", target: manual.target, text: manual.task }; return { kind: "propose", by: "keywords", project: v.project, summary: describe(action), action }; }
  const provider = keywordProvider[k!];
  if (refersToLastReply(text)) {
    if (provider === "chatgpt") return askOf("ChatGPT cannot be sent a reply directly. Say what image you want and I will prepare a prompt for you to copy across.");
    const to = providerTool[provider]!;
    return { kind: "propose", by: "keywords", project: v.project, summary: describe({ type: "forward_last", to, note: "" }), action: { type: "forward_last", to, note: "" } };
  }
  const t = text.trim();
  // The image prompt reads "Make an image of ...", so the owner's own request verb is dropped from what follows it.
  const picture = t.replace(/^(?:please\s+)?(?:can you\s+)?(?:make|create|generate|draw|design|produce)\s+(?:me\s+)?(?:an?\s+)?/i, "");
  const action: Action = provider === "chatgpt" ? { type: "manual", target: "chatgpt_image", text: picture || t } : { type: "send", to: providerTool[provider]!, text: t };
  return { kind: "propose", by: "keywords", project: v.project, summary: describe(action), action };
}

/** Step 3: what the model said, turned into a proposal, a question, or a suggestion to ask a stronger model. Never a guess. */
export function modelRoute(proposed: Decision | null, text: string, hasLastReply: boolean, lastProject: string | null = null, lastExecutor: Executor | null = null, extra: Pick<PolicyContext, "lastWorkKind" | "forced"> = {}): Route {
  const stronger = (why: string, to: RelayTool = "claude_code", project: string | null = null, task = false, carry: string | null = null): Route => {
    const action: Action = carry !== null ? { type: "forward_last", to, note: carry } : { type: "send", to, text: text.trim() };
    return { kind: "stronger", why, summary: `${why} Hand it to ${relayLabel[to]} instead? ${describe(action)}`, action, project, task };
  };
  if (!proposed) {
    // No usable model answer is not a way round the policy: the owner's words go through the same three rules first,
    // with Claude Code as the stand-in executor only when the owner named nobody.
    const own = text.trim();
    const stand: Decision = { action: "forward", provider: "none", project: "none", message: own, question: "", title: "", priority: "normal", needsOther: false };
    const checked = applyPolicy(stand, text, { hasLastReply, lastProject, lastExecutor, ...extra });
    if (checked.forcedAsk) return { kind: "ask", by: "rules", question: checked.decision.question };
    const c = checked.decision, project = c.project === "none" ? null : c.project, isTask = c.action === "create_task";
    if (c.provider === "chatgpt") {
      const picture = own.replace(/^(?:please\s+)?(?:can you\s+)?(?:make|create|generate|draw|design|produce)\s+(?:me\s+)?(?:an?\s+)?/i, "");
      const action: Action = { type: "manual", target: "chatgpt_image", text: picture || own };
      return { kind: "propose", by: "keywords", project, summary: describe(action), action, task: isTask };
    }
    const to = providerTool[c.provider];
    if (!to) return { kind: "ask", by: "rules", question: "Which tool should take that: Claude Code, Codex, Gemini or Grok?" };
    // "Give the findings to the builder" carries the last reply on; it is never sent as bare words that point at nothing.
    return stronger(`I read that as ${isTask ? "a task" : "work"} for ${relayLabel[to]}.`, to, project, isTask, !isTask && hasLastReply && refersToLastReply(text) ? (workKinds(text).length === 0 ? "" : text.trim()) : null);
  }
  // The model proposes; the policy layer decides (ozo-policy.ts). Everything below reads the checked decision only.
  const policy = applyPolicy(proposed, text, { hasLastReply, lastProject, lastExecutor, ...extra });
  const d = policy.decision;
  if (policy.forcedAsk) return { kind: "ask", by: "rules", question: d.question };
  if (d.action === "ask") return { kind: "ask", by: "model", question: d.question || "Which tool should I use, and for which project?" };
  const project = d.project === "none" ? null : d.project;
  if (d.provider === "none" || d.provider === "qwen") return { kind: "ask", by: "model", question: d.question || "Which tool should I use for this: Claude Code, Codex, Gemini or Grok?" };
  if (d.action === "forward" && !d.message && !hasLastReply) return { kind: "ask", by: "rules", question: NO_REPLY };
  let action: Action;
  if (d.provider === "muse" || d.provider === "chatgpt") {
    const task = d.message || d.title;
    if (!task) return { kind: "ask", by: "model", question: "What should I put in the prompt?" };
    action = { type: "manual", target: d.provider === "muse" ? "muse" : "chatgpt_image", text: task };
  } else {
    const to = providerTool[d.provider]!;
    if (d.action === "create_task") {
      const task = [d.title, d.message].filter(Boolean).join(": ");
      if (!task) return stronger("That reads as a task, but I could not pick out what it is.");
      action = { type: "send", to, text: `${d.priority === "high" ? "(High priority) " : d.priority === "low" ? "(Low priority) " : ""}${task}` };
    } else if (d.action === "forward" && hasLastReply && refersToLastReply(text)) action = { type: "forward_last", to, note: "" };
    else if (d.message) action = { type: "send", to, text: d.message };
    else if (hasLastReply) action = { type: "forward_last", to, note: "" };
    else return { kind: "ask", by: "rules", question: NO_REPLY };
  }
  return { kind: "propose", by: "model", project, summary: describe(action), action, task: d.action === "create_task" };
}

// ---- Plain words when the small model cannot be used ----
export type Why = { kind: "mode" | "heavy" | "pressure" | "busy" | "offline" | "missing" | "failed"; detail: string };
const fixes = "say which tool to use (for example \"ask Codex to ...\"), or ";
export function pausedMessage(w: Why, modeName: string): string {
  if (w.kind === "mode") return `Local model paused in ${modeName} mode: ${fixes}switch to Normal mode.`;
  if (w.kind === "heavy") return `Local model paused because ${w.detail} is running: ${fixes}close it or switch to Normal mode once it is done.`;
  if (w.kind === "pressure") return `Local model paused because ${w.detail}: ${fixes}try again once memory is free.`;
  if (w.kind === "busy") return `Local model is busy with another job: ${fixes}try again in a moment.`;
  if (w.kind === "missing") return `Local model is not installed on this computer (${w.detail}): ${fixes}ask for it to be pulled with Ollama.`;
  if (w.kind === "failed") return `Local model did not answer in time: ${fixes}try again.`;
  return `Local model is not running (Ollama did not answer): ${fixes}start Ollama.`;
}

// ---- Summaries and progress lines: the model when allowed, otherwise these templates ----
const words = (s: string) => s.trim().split(/\s+/).filter(Boolean);
const sentences = (s: string) => s.replace(/\s+/g, " ").trim().split(/(?<=[.!?])\s+/).filter(Boolean);
const clipTo = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

export const summaryPrompt = (reply: string): ChatMessage[] => [
  { role: "system", content: summarySystem },
  { role: "user", content: `Summarise this agent reply in exactly 2 short lines:\n"${reply.replace(/\s+/g, " ").trim().slice(0, 3000)}"` },
];
/** The first two sentences, each trimmed. Used whenever the model is paused, unreachable, or answers badly. */
export function summaryTemplate(reply: string): string {
  const s = sentences(reply);
  return s.length ? s.slice(0, 2).map((x) => clipTo(x, 140)).join("\n") : "The reply is empty.";
}
/** The model's two lines, or null if it did not follow the format (so the template is used). */
export function checkSummary(text: string): string | null {
  const lines = text.trim().split(/\n+/).map((l) => l.trim()).filter(Boolean);
  return lines.length >= 1 && lines.length <= 2 && words(text).length <= 60 ? lines.join("\n") : null;
}

export type ProgressFacts = { tool: RelayTool; project: string | null; state: "queued" | "running" | "finished" | "needs_you" | "not_finished" };
const stateWords: Record<ProgressFacts["state"], string> = { queued: "is waiting its turn", running: "is working on it", finished: "has finished", needs_you: "needs your decision", not_finished: "did not finish" };
export const progressTemplate = (f: ProgressFacts) => `${relayLabel[f.tool]} ${stateWords[f.state]}${f.project ? ` (${f.project})` : ""}.`;
export const progressPrompt = (f: ProgressFacts): ChatMessage[] => [
  { role: "system", content: summarySystem },
  { role: "user", content: `Write a one-line progress update (under 20 words) for: ${progressTemplate(f)}` },
];
/** One short line that adds no numbers and no tool or state the facts do not carry. Otherwise null and the template is used. */
export function checkProgress(text: string, f: ProgressFacts): string | null {
  const line = text.trim();
  if (!line || line.includes("\n") || words(line).length > 25 || /\d/.test(line)) return null;
  return line.toLowerCase().includes(relayLabel[f.tool].split(" ")[0]!.toLowerCase()) ? line : null;
}

export const isRelayTool = (t: string): t is RelayTool => (relayTools as readonly string[]).includes(t);

// ---- The model-free route: the one entry point production uses, and the one the tests and the bench score ----
export type RouteContext = { hasLastReply: boolean; lastProject: string | null; lastExecutor?: Executor | null; /** The work kind an Ozo-approved execution was verified to be. Nothing is inherited without it. */ lastWorkKind?: WorkKind | null; /** A pick from a recorded clarification (see the host): checked after every refusal has passed on the owner's own words. */ forced?: { executor?: Executor; project?: string } };
const factsOf = (route: Exclude<Route, { kind: "ask" | "paused" }>, v: { executor: Executor | null; workKind: WorkKind | null; destination: string | null }): Facts => {
  const type = route.action.type;
  if (type === "note") return { operation: "note", ...v, profile: "read_only", action: "create_task" };
  if (type === "manual") return { operation: "prompt", ...v, profile: "read_only", action: "prepare_prompt" };
  return { operation: "delegate", ...v, profile: "read_only", action: type === "forward_last" ? "forward_last" : "send" };
};
/** The tools that can take the one kind of work the words identify; with no kind, or several, nothing is offered (the owner says what the work is). */
const compatibleExecutors = (text: string): Executor[] => {
  const kinds = workKinds(text);
  return kinds.length === 1 ? (Object.keys(capability) as Executor[]).filter((e) => capability[e] === kinds[0] && e !== "muse") : [];
};
/**
 * Decide a route with no model at all. The deterministic resolver is the only decider and the result is one of four things: a personal NOTE (never
 * starts anything), DELEGATED work (a proposal the owner approves), a CREATIVE PROMPT (prepared locally) or a CLARIFICATION with fixed options.
 * A pick (`ctx.forced`) is applied only after every refusal has passed on the owner's own words, so a button can never route around a refusal.
 */
export function resolveRoute(text: string, ctx: RouteContext): Route {
  const policyCtx = { hasLastReply: ctx.hasLastReply, lastProject: ctx.lastProject, lastExecutor: ctx.lastExecutor ?? null, lastWorkKind: ctx.lastWorkKind ?? null, ...(ctx.forced ? { forced: ctx.forced } : {}) };
  const clarifyOf = (why: string): { clarify: Clarification } | {} => {
    const c = clarificationFor(text, why);
    if (!c) return {};
    return { clarify: c.missing === "executor" ? { ...c, options: c.options.filter((o) => compatibleExecutors(text).includes(o.value as Executor)).length ? c.options.filter((o) => compatibleExecutors(text).includes(o.value as Executor)) : (workKinds(text).length === 1 ? [] : c.options) } : c };
  };
  // A note: project plus text. No executor, no capability check; the same refusals for claimed authority, destructive and consequential words.
  if (isNoteRequest(text)) {
    const n = judgeNote(text, policyCtx);
    if (n.kind === "ask") return { kind: "ask", by: "rules", question: n.question, ...clarifyOf(n.why) };
    const action: Action = { type: "note", text: n.text };
    const route: Route = { kind: "propose", by: "keywords", project: n.project, summary: describe(action), action, task: true };
    return { ...route, facts: factsOf(route, { executor: n.executor, workKind: n.workKind, destination: n.project }) };
  }
  const lastExecutor = ctx.lastExecutor ?? null;
  const route = ruleRoute(text, ctx.hasLastReply, ctx.lastProject, lastExecutor, policyCtx) ?? modelRoute(null, text, ctx.hasLastReply, ctx.lastProject, lastExecutor, policyCtx);
  const v = judge(text, policyCtx);
  if (route.kind === "ask") return { ...route, ...(v.kind === "ask" ? clarifyOf(v.why) : {}) };
  if (route.kind === "paused") return route;
  if (v.kind !== "ok") return { kind: "ask", by: "rules", question: v.question, ...clarifyOf(v.why) };
  const target = route.action.type === "manual" ? route.action.target : route.action.type === "note" ? null : route.action.to;
  const wanted = target === "claude_code" ? "claude" : target === "chatgpt_image" ? "chatgpt" : target;
  if (wanted !== v.recipient) return { kind: "ask", by: "rules", question: "That proposal does not match your words, so I have not made it. Say which tool, and for which project." };
  return { ...route, facts: factsOf(route, { executor: v.recipient, workKind: v.workKind, destination: v.project }) };
}
