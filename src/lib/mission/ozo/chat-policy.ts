/**
 * Ozo chat: the owner talks to one AI on its own, with the earlier messages of that chat as context, and can bring the
 * other AIs in for a fixed, small number of rounds that Ozo then sums up. Pure text rules only; nothing here runs anything.
 * The safety boundary is Ask's: every reply is written by an AI with no tools (workers/desktop/ask.ts), and what one AI
 * wrote reaches another only as untrusted data.
 */
import { askLabel, askPreamble, askTools, untrusted, type AskTool } from "./ask-policy.ts";

export const chatLimits = {
  /** One message from the owner. */
  message: 2000,
  /** The earlier conversation passed with each message: the newest messages that fit, oldest dropped first. */
  historyChars: 12_000,
  historyMessages: 24,
  /** Each earlier AI reply inside the history, and each round reply passed on to the others. */
  replyChars: 3_000,
  /** Rounds when the others are brought in; then Ozo sums up. Always this many at most. */
  rounds: 2,
  /** Chats kept per AI for each owner; older ones are deleted. */
  keptPerTool: 10,
};

export type ChatLine = { author: "owner" | AskTool; text: string };
const NL = "\n";
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)} [shortened]` : s);

/**
 * The earlier conversation, newest kept first until the cap, then put back in order. The owner's own words are quoted as
 * they are; every AI reply is wrapped as untrusted data, so a reply can never pose as an instruction to the next AI.
 */
export function historyBlock(lines: readonly ChatLine[]): { text: string; dropped: number } {
  const kept: string[] = [];
  let used = 0;
  let dropped = 0;
  const recent = lines.slice(-chatLimits.historyMessages);
  dropped += lines.length - recent.length;
  for (let i = recent.length - 1; i >= 0; i--) {
    const l = recent[i]!;
    const block = l.author === "owner" ? `THE OWNER SAID:${NL}${clip(l.text.trim(), chatLimits.message)}` : untrusted(`REPLY FROM ${askLabel[l.author]}`, l.text, chatLimits.replyChars);
    if (used + block.length > chatLimits.historyChars) { dropped += i + 1; break; }
    kept.unshift(block);
    used += block.length;
  }
  const head = dropped ? `(${dropped} earlier message${dropped === 1 ? " was" : "s were"} left out to keep this short.)${NL}` : "";
  return { text: kept.length ? `${head}${kept.join(NL + NL)}` : "", dropped };
}

const chatPreamble = (who: AskTool) => `${askPreamble} This is an ongoing chat between the owner and you (${askLabel[who]}).`;

/** One AI answering the owner's newest message, with the chat so far. */
export function chatBrief(i: { tool: AskTool; history: readonly ChatLine[]; message: string }): string {
  const h = historyBlock(i.history);
  return [chatPreamble(i.tool), ...(h.text ? ["", "THE CHAT SO FAR:", h.text] : []), "", "THE OWNER'S NEW MESSAGE:", clip(i.message.trim(), chatLimits.message), "", "Reply to the new message."].join(NL);
}

/** The AIs brought in. Round 1: each reads the chat and replies. Later rounds: each also reads the others' last replies. */
export function roundBrief(i: { tool: AskTool; round: number; host: AskTool; history: readonly ChatLine[]; earlier: readonly { tool: AskTool; text: string }[] }): string {
  const h = historyBlock(i.history);
  const others = i.earlier.filter((e) => e.tool !== i.tool);
  const ask = i.round === 1
    ? `The owner has been chatting with ${askLabel[i.host]} and has asked the other AIs to join in. Read the chat and add what you can: agree, disagree or fill gaps, briefly. Keep it under 200 words.`
    : `This is round ${i.round} of ${chatLimits.rounds}. The other AIs' replies from the last round are below. Respond to them and to the chat: say where you agree, where you think they are wrong, and anything still missing. Keep it under 200 words.`;
  return [`${askPreamble} You are ${askLabel[i.tool]}, joining a chat with other AIs.`, "", "THE CHAT SO FAR:", h.text || "(empty)", "", ask,
    ...others.flatMap((e) => ["", untrusted(`ROUND ${i.round - 1} REPLY FROM ${askLabel[e.tool]}`, e.text, chatLimits.replyChars)])].join(NL);
}

/** Ozo's summing up after the rounds, written by the lead AI. */
export function chatSummaryBrief(i: { history: readonly ChatLine[]; replies: readonly { tool: AskTool; round: number; text: string }[] }): string {
  const h = historyBlock(i.history);
  return [askPreamble, "", "THE CHAT SO FAR:", h.text || "(empty)", "", `The other AIs then discussed it over ${chatLimits.rounds} rounds. Write Ozo's short summing up for the owner: where they agree, where they differ, and the answer you would give. Under 250 words.`,
    ...i.replies.flatMap((r) => ["", untrusted(`ROUND ${r.round} REPLY FROM ${askLabel[r.tool]}`, r.text, chatLimits.replyChars)])].join(NL);
}

/** Who sums up: Claude when the desktop has it, otherwise the first AI that does. */
export function summaryLead(available: readonly AskTool[]): AskTool | null {
  return available.includes("claude_code") ? "claude_code" : (askTools.find((t) => available.includes(t)) ?? null);
}

/** The AIs brought in: every AI the desktop can run, except the one the chat is with. */
export function othersFor(tool: AskTool, available: readonly AskTool[]): AskTool[] {
  return askTools.filter((t) => t !== tool && available.includes(t));
}
