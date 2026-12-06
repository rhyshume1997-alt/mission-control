/**
 * The AI workspace: the parts of chat, routing, retrieval and spending that need no database, network or browser.
 * Everything here is deterministic so it can be tested without a provider.
 */

export type Role = "user" | "assistant";
export type MessageStatus = "pending" | "streaming" | "complete" | "failed" | "cancelled" | "interrupted";
export type ThreadMessage = { id: string; parentId: string | null; role: Role; content: string; status: MessageStatus; createdAt: number };

/** The conversation as shown: the path from the first message to the chosen head. Branches are siblings that share a parent. */
export function threadTo<T extends ThreadMessage>(messages: T[], headId: string | null): T[] {
  if (!headId) return [];
  const byId = new Map(messages.map((m) => [m.id, m]));
  const path: T[] = [];
  const seen = new Set<string>();
  let at = byId.get(headId);
  while (at && !seen.has(at.id)) {
    seen.add(at.id);
    path.push(at);
    at = at.parentId ? byId.get(at.parentId) : undefined;
  }
  return path.reverse();
}

/** The newest leaf below a message, following the most recent child each time. Used when switching to another branch. */
export function latestLeaf<T extends ThreadMessage>(messages: T[], fromId: string): string {
  let id = fromId;
  for (let guard = 0; guard < 10_000; guard++) {
    const children = messages.filter((m) => m.parentId === id).sort((a, b) => b.createdAt - a.createdAt);
    if (!children[0]) return id;
    id = children[0].id;
  }
  return id;
}

/** Siblings of a message (same parent, same role), oldest first, for "2 of 3" branch controls. */
export function siblings<T extends ThreadMessage>(messages: T[], message: T): T[] {
  return messages.filter((m) => m.parentId === message.parentId && m.role === message.role).sort((a, b) => a.createdAt - b.createdAt);
}

/** A first title from the opening request: the first sentence, trimmed to a readable length. Replaced if the owner renames. */
export function autoTitle(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (!flat) return "New chat";
  const sentence = flat.split(/(?<=[.?!])\s/)[0] ?? flat;
  const words = sentence.replace(/^(please|can you|could you|hey|hi|ok|okay)[,\s]+/i, "").split(" ");
  let out = "";
  for (const w of words) {
    if ((out + " " + w).trim().length > 60) break;
    out = (out + " " + w).trim();
  }
  out = (out || flat.slice(0, 60)).replace(/[.?!,;:]+$/, "");
  return out.charAt(0).toUpperCase() + out.slice(1);
}

/** Rough token estimate (about 3.5 characters a token for English). Used only for budgets and context trimming, never billing. */
export const estimateTokens = (text: string) => Math.ceil(text.length / 3.5);

/** Requests that look like substantial work rather than a quick question. Used to suggest a mission; the owner decides. */
export function looksLikeTask(text: string): { task: boolean; reasons: string[] } {
  const t = text.toLowerCase();
  const reasons: string[] = [];
  if (/\b(research|investigate|analy[sz]e|audit|review)\b/.test(t)) reasons.push("asks for research or review");
  if (/\b(produce|create|write|draft|build|plan)\b.*\b(report|plan|calendar|ideas|scripts?|strategy|document|outline)\b/.test(t)) reasons.push("asks for a deliverable");
  if (/\b(five|ten|\d{1,2})\s+(ideas|videos|posts|options|steps)\b/.test(t)) reasons.push("asks for several items");
  if (/\b(with (supporting )?evidence|sources|citations?)\b/.test(t)) reasons.push("asks for sources");
  if (text.length > 600) reasons.push("long request");
  return { task: reasons.length >= 2, reasons };
}

/** Phrases that point at earlier work, so retrieval should run even when the owner did not ask for memory explicitly. */
export function refersToEarlierWork(text: string): boolean {
  return /\b(previous|earlier|last (week|month|time)|yesterday|we (discussed|decided|agreed|talked)|from (my|our|the) (other|previous|last)|remember|you said|the research we|decisions? (we|i) made)\b/i.test(text);
}

const stopwords = new Set(
  "a an and are as at be but by can could did do does for from had has have how i if in into is it its me my of on or our please so that the their them then there these this to us use was we were what when where which who why will with would you your find show tell give make about get say said came come decide decided decision decisions earlier previous previously last week month yesterday today discussed talked agreed remember recall conversation conversations chat chats which".split(" "),
);

/** An FTS5 MATCH expression from free text: meaningful words only, each quoted so no FTS syntax can leak through, joined with OR. */
export function ftsQuery(text: string, max = 12): string | null {
  const words = [...new Set(text.toLowerCase().normalize("NFKC").match(/[\p{L}\p{N}][\p{L}\p{N}'-]{1,40}/gu) ?? [])]
    .map((w) => w.replace(/'s$/, "").replace(/['-]+$/g, ""))
    .filter((w) => w.length > 2 && !stopwords.has(w));
  if (!words.length) return null;
  return words.slice(0, max).map((w) => `"${w.replace(/"/g, "")}"`).join(" OR ");
}

/**
 * The part of a long text that best matches a question, for retrieval: the window of `size` characters holding the most
 * question words (whole paragraphs where possible). Short texts come back whole. The start is kept as a tie-breaker.
 */
export function bestPassage(text: string, question: string, size: number): string {
  if (text.length <= size) return text;
  const words = (ftsQuery(question, 20) ?? "").split(" OR ").map((w) => w.replace(/"/g, "")).filter(Boolean);
  if (!words.length) return text.slice(0, size);
  const lower = text.toLowerCase();
  const starts = [0, ...[...text.matchAll(/\n\s*\n/g)].map((m) => m.index! + m[0].length)];
  let best = { at: 0, score: -1 };
  for (const at of starts) {
    const window = lower.slice(at, at + size);
    const score = words.reduce((n, w) => n + (window.includes(w) ? 1 : 0), 0);
    if (score > best.score) best = { at, score };
  }
  const passage = text.slice(best.at, best.at + size);
  return best.at > 0 ? `…${passage}` : passage;
}

/** Two questions that are the same request in other words: nearly all of their meaningful words are shared. */
export function sameQuestion(a: string, b: string): boolean {
  const words = (t: string) => new Set((ftsQuery(t, 200) ?? "").split(" OR ").map((w) => w.replace(/"/g, "")).filter(Boolean));
  const x = words(a), y = words(b);
  if (x.size < 3 || y.size < 3) return false;
  const shared = [...x].filter((w) => y.has(w)).length;
  return shared / new Set([...x, ...y]).size >= 0.85;
}

/**
 * Choose which retrieved messages to show the model. An earlier asking of the same question, or the answer given to it,
 * is not a source: keyword search ranks such short echoes above the long original, and an earlier wrong answer would
 * then be repeated. One passage per conversation, strongest first; much weaker matches than the best source are dropped.
 */
export function pickSources<T extends { chatId: string | null; rank: number; text: string; question: string | null }>(hits: T[], asked: string, opts: { limit: number; relative: number }): T[] {
  const out: T[] = [];
  const chats = new Set<string>();
  let best: number | null = null;
  for (const h of hits) {
    if (sameQuestion(h.text, asked) || (h.question !== null && sameQuestion(h.question, asked))) continue;
    if (h.chatId) {
      if (chats.has(h.chatId)) continue;
      chats.add(h.chatId);
    }
    // bm25 is negative; closer to zero is weaker.
    if (best === null) best = h.rank;
    else if (h.rank > best * opts.relative) continue;
    out.push(h);
    if (out.length >= opts.limit) break;
  }
  return out;
}

/** Which other chats a chat may read from. Chats in a project see their project; chats outside projects see other chats outside projects. */
export function mayRetrieve(from: { projectId: string | null }, other: { projectId: string | null }, crossProject: boolean): boolean {
  if (crossProject) return true;
  return from.projectId === other.projectId;
}

// Spending. All money is in micro-dollars (millionths of a US dollar), as integers.
export type Price = { inputPerM: number; outputPerM: number };
export const microFromUsd = (usd: number) => Math.round(usd * 1_000_000);
export function costMicro(price: Price, inputTokens: number, outputTokens: number): number {
  // A price of $P per million tokens is P micro-dollars per token.
  return Math.ceil(inputTokens * price.inputPerM + outputTokens * price.outputPerM);
}
/** The most a request could cost: every input token plus the full output allowance. Used to refuse before sending, never to bill. */
export function worstCaseMicro(price: Price, inputTokens: number, maxOutput: number): number {
  return costMicro(price, inputTokens, maxOutput);
}

export type Limits = { monthMicro: number; chatMicro: number; missionMicro: number };
export type Spend = { monthMicro: number; chatMicro: number; missionMicro: number };
/** Null when the request fits every limit; otherwise the plain reason it does not. */
export function spendBlock(limits: Limits, spent: Spend, request: number, inMission: boolean): string | null {
  // Amounts under a cent keep enough decimals to be readable, so a tiny cap never shows as $0.00.
  const usd = (m: number) => `$${(m / 1_000_000).toFixed(m > 0 && m < 10_000 ? 4 : 2)}`;
  if (limits.monthMicro <= 0) return "No monthly cloud budget is set.";
  if (spent.monthMicro + request > limits.monthMicro) return `This month's cloud budget (${usd(limits.monthMicro)}) would be exceeded: ${usd(spent.monthMicro)} used.`;
  if (spent.chatMicro + request > limits.chatMicro) return `This conversation's budget (${usd(limits.chatMicro)}) would be exceeded: ${usd(spent.chatMicro)} used.`;
  if (inMission && spent.missionMicro + request > limits.missionMicro) return `This mission's budget (${usd(limits.missionMicro)}) would be exceeded: ${usd(spent.missionMicro)} used.`;
  return null;
}

// Routing.
export type ModelOption = { adapter: string; model: string; label: string; local: boolean; price: Price | null };
export type Choice = { kind: "auto" } | { kind: "local" } | { kind: "model"; adapter: string; model: string };
export type Route = { option: ModelOption; reason: string } | { option: null; reason: string };

/**
 * Pick a model for one reply. The simplest sufficient choice: a named model if the owner picked one, local if asked,
 * otherwise the everyday cloud model when it is connected, otherwise the local model. Deep reasoning is used only when asked.
 */
export function chooseRoute(choice: Choice, options: ModelOption[], prefs: { everyday: string | null; deep: string | null; local: string | null }, flags: { deep?: boolean; sensitive?: boolean } = {}): Route {
  const local = options.find((o) => o.local && o.model === prefs.local) ?? options.find((o) => o.local);
  if (choice.kind === "model") {
    const named = options.find((o) => o.adapter === choice.adapter && o.model === choice.model);
    return named ? { option: named, reason: `You chose ${named.label}.` } : { option: null, reason: "The model you chose is not connected right now." };
  }
  if (choice.kind === "local" || flags.sensitive) {
    return local ? { option: local, reason: flags.sensitive ? "Kept on your own machine because local-only is on." : "You asked for local only." } : { option: null, reason: "No local model is available right now." };
  }
  const wanted = flags.deep ? prefs.deep : prefs.everyday;
  const cloud = options.find((o) => !o.local && o.model === wanted);
  if (cloud) return { option: cloud, reason: flags.deep ? `Deep reasoning: ${cloud.label}.` : `Everyday work goes to ${cloud.label}.` };
  if (local) return { option: local, reason: "No cloud model is connected, so your local model answered." };
  return { option: null, reason: "No model is connected. Open Connections to set one up." };
}

/**
 * Fit the conversation into a token allowance: keep the newest turns, drop the oldest, and put the stored summary (if any) first.
 * Never cuts a message in half; a single message too long to fit is refused by the caller.
 */
export function fitHistory<T extends { role: Role; content: string }>(turns: T[], allowance: number, summary: string | null): { kept: T[]; dropped: number; summary: string | null } {
  let used = summary ? estimateTokens(summary) : 0;
  const kept: T[] = [];
  for (let i = turns.length - 1; i >= 0; i--) {
    const cost = estimateTokens(turns[i]!.content) + 4;
    if (used + cost > allowance) break;
    used += cost;
    kept.unshift(turns[i]!);
  }
  while (kept[0] && kept[0].role !== "user") kept.shift();
  return { kept, dropped: turns.length - kept.length, summary: kept.length < turns.length ? summary : null };
}

/** Date groups for the sidebar: Pinned is separate; the rest by last activity. */
export function dateGroup(at: number, now: number): "Today" | "Yesterday" | "Previous 7 days" | "Previous 30 days" | "Older" {
  const day = (t: number) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };
  const diff = Math.round((day(now) - day(at)) / 86_400_000);
  if (diff <= 0) return "Today";
  if (diff === 1) return "Yesterday";
  if (diff < 7) return "Previous 7 days";
  if (diff < 30) return "Previous 30 days";
  return "Older";
}

/** Text that looks like a credential is never stored as a memory and is masked in previews. */
export const looksSecret = (text: string) => /\b(sk-[a-z0-9_-]{16,}|sk-ant-[a-z0-9_-]{16,}|xai-[a-z0-9]{20,}|AIza[0-9A-Za-z_-]{30,}|ghp_[A-Za-z0-9]{30,}|-----BEGIN [A-Z ]*PRIVATE KEY-----)/i.test(text);
