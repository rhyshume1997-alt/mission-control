import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { askLabel, askLimits, askTools, classifyAsk, type AskTool } from "../ozo/ask-policy.ts";
import { chatBrief, chatLimits, chatSummaryBrief, othersFor, roundBrief, summaryLead, type ChatLine } from "../ozo/chat-policy.ts";
import { OzoAskError, type OzoAskStore } from "./ozo-ask-store.ts";

/**
 * Ozo chat on the host. The owner talks to one AI; each AI turn is recorded as an Ozo Ask with one item per reply, so the
 * desktop worker claims and answers it through the same no-tools path it already runs (no worker change). "Bring in the
 * others" is one Ask with a fixed plan: round 1 (each other AI), round 2 (each replies to the others), then Ozo's summing
 * up written by the lead AI. Nothing here starts an execution, a plan or an approval.
 */
type Row = Record<string, unknown>;
const str = (v: unknown) => (typeof v === "string" ? v : null);
const newId = (prefix: string) => `${prefix}-${randomBytes(10).toString("hex")}`;

export type ChatEntryState = "waiting" | "answering" | "done" | "failed" | "stopped";
export type ChatEntry = {
  id: string;
  kind: "owner" | "reply" | "round" | "summary" | "note";
  author: "owner" | "ozo" | AskTool;
  /** The name shown over the entry: "You", the AI's name, or "Ozo's summing up (written by Claude)". */
  label: string;
  round: number | null;
  state: ChatEntryState;
  text: string | null;
  error: string | null;
  at: number;
};
export type ChatView = { id: string; tool: AskTool; label: string; createdAt: number; updatedAt: number; busy: boolean; entries: ChatEntry[] };
export type ChatSent = { ok: true; chat: ChatView } | { ok: false; work: true; message: string };
export type Availability = { ok: boolean; why: string | null };

export function createOzoChatStore(db: DatabaseSync, ask: OzoAskStore, options: { clock?: () => number } = {}) {
  const clock = options.clock ?? Date.now;

  const chatRow = (id: string) => db.prepare("select * from ozo_talks where id=?").get(id) as Row | undefined;
  const turnsOf = (chatId: string) => db.prepare("select t.*, a.state as ask_state, a.note as ask_note from ozo_talk_turns t join ozo_asks a on a.id=t.ask_id where t.chat_id=? order by t.created_at, t.rowid").all(chatId) as Row[];
  const itemsOf = (askId: string) => db.prepare("select * from ozo_ask_items where ask_id=? order by stage, rowid").all(askId) as Row[];
  const busy = (chatId: string) => turnsOf(chatId).some((t) => t.ask_state === "running" || t.ask_state === "preparing");

  function entries(chatId: string): ChatEntry[] {
    // In the order things happened: each turn in turn, the owner's message (if the turn answers one) just before its replies.
    const out: ChatEntry[] = [];
    for (const t of turnsOf(chatId)) {
      const at = Number(t.created_at);
      const m = t.message_id ? (db.prepare("select * from ozo_talk_messages where id=?").get(String(t.message_id)) as Row | undefined) : undefined;
      if (m) out.push({ id: String(m.id), kind: "owner", author: "owner", label: "You", round: null, state: "done", text: String(m.text), error: null, at: Number(m.created_at) });
      for (const i of itemsOf(String(t.ask_id))) {
        // A step that was never handed to the desktop (a later round that didn't happen) is not shown.
        if (i.queued_at === null) continue;
        const tool = i.tool as AskTool;
        const summary = i.role === "summary";
        const round = t.mode === "others" && !summary ? Number(i.stage) + 1 : null;
        const state: ChatEntryState = i.state === "claimed" ? "answering" : i.state === "queued" || i.state === "waiting" ? "waiting" : (i.state as ChatEntryState);
        out.push({
          id: String(i.id), kind: summary ? "summary" : round ? "round" : "reply", author: summary ? "ozo" : tool,
          label: summary ? `Ozo's summing up (written by ${askLabel[tool]})` : round ? `${askLabel[tool]}, round ${round}` : askLabel[tool],
          round, state, text: str(i.answer), error: str(i.error), at: Number(i.finished_at ?? i.queued_at ?? at),
        });
      }
      const note = str(t.ask_note);
      if (note) out.push({ id: `${String(t.ask_id)}-note`, kind: "note", author: "ozo", label: "Ozo", round: null, state: "done", text: note, error: null, at });
    }
    return out;
  }

  /** What the AIs are given as the chat so far: the owner's messages and every finished reply, in order. */
  const history = (chatId: string, leaveOut: ReadonlySet<string> = new Set()): ChatLine[] =>
    entries(chatId).filter((e) => e.state === "done" && e.text && e.kind !== "note" && !leaveOut.has(e.id)).map((e) => ({ author: e.kind === "owner" ? "owner" : e.kind === "summary" ? (itemTool(e.id) ?? "claude_code") : (e.author as AskTool), text: e.text! }));
  const itemTool = (id: string) => (db.prepare("select tool from ozo_ask_items where id=?").get(id)?.tool as AskTool | undefined);

  const view = (c: Row): ChatView => ({ id: String(c.id), tool: c.tool as AskTool, label: askLabel[c.tool as AskTool], createdAt: Number(c.created_at), updatedAt: Number(c.updated_at), busy: busy(String(c.id)), entries: entries(String(c.id)) });

  function owned(operator: string, id: string): Row {
    const c = chatRow(id);
    if (!c || c.operator !== operator) throw new OzoAskError(404, "not_found", "That chat wasn't found.");
    return c;
  }

  /** Whether the desktop can answer for this AI now, and if not, the real reason. */
  function availability(tool: AskTool): Availability {
    if (ask.stopped()) return { ok: false, why: "Everything is paused (the global stop is on), so nothing can be sent." };
    const d = ask.desktop();
    if (!d.checkedIn) return { ok: true, why: "The PC worker hasn't checked in during the last two minutes, so a reply may not come. Is the PC on with the worker running?" };
    if (!d.tools.includes(tool)) return { ok: false, why: `The PC worker says it can't run ${askLabel[tool]} right now (it may not be installed or signed in, or it updated itself to a version not yet checked for use with no tools). The worker's log says which.` };
    return { ok: true, why: null };
  }

  /** The limits every Ask has: the global stop, a turn at a time per chat, and the owner's hourly and running caps. */
  function guard(operator: string, chatId: string) {
    if (ask.stopped()) throw new OzoAskError(409, "global_stop", "Everything is paused (the global stop is on), so nothing was sent.");
    ask.sweep();
    if (busy(chatId)) throw new OzoAskError(409, "busy", "Wait for the reply, or press Stop, before sending more.");
    const now = clock();
    const recent = Number(db.prepare("select count(*) as n from ozo_asks where operator=? and created_at > ?").get(operator, now - 3_600_000)?.n ?? 0);
    if (recent >= askLimits.perHour) throw new OzoAskError(429, "too_many", "That's a lot of messages this hour. Try again a bit later.");
    const open = Number(db.prepare("select count(*) as n from ozo_asks where operator=? and state in ('preparing','running')").get(operator)?.n ?? 0);
    if (open >= askLimits.running) throw new OzoAskError(429, "busy", "Wait for one of your other questions to finish first.");
  }

  function queue(itemId: string, prompt: string) {
    db.prepare("update ozo_ask_items set prompt=?, state='queued', queued_at=? where id=? and state='waiting'").run(prompt, clock(), itemId);
  }

  /** The Ask store calls this for every Ask; true when it is a chat turn, which is moved on here. */
  function advance(askId: string): boolean {
    const t = db.prepare("select * from ozo_talk_turns where ask_id=?").get(askId) as Row | undefined;
    if (!t) return false;
    const items = itemsOf(askId);
    if (items.some((i) => i.state === "queued" || i.state === "claimed")) return true;
    const chatId = String(t.chat_id);
    const done = (stage: number) => items.filter((i) => Number(i.stage) === stage && i.state === "done");
    if (t.mode === "reply") {
      const reply = done(0)[0];
      ask.finish(askId, reply ? "done" : "failed", str(reply?.answer), null);
      return true;
    }
    const next = items.find((i) => i.state === "waiting");
    if (!next) {
      const summary = items.find((i) => i.role === "summary" && i.state === "done");
      const any = items.some((i) => i.state === "done");
      const note = summary || !any ? (any ? null : "None of the other AIs answered, so there was nothing to sum up.") : items.some((i) => i.role === "summary") ? "Ozo's summing up didn't come back; the replies are above." : null;
      ask.finish(askId, any ? "done" : "failed", str(summary?.answer), note);
      return true;
    }
    const stage = Number(next.stage);
    const hist = historyBefore(chatId, askId);
    const host = chatRow(chatId)!.tool as AskTool;
    if (stage === 1) {
      const r1 = done(0).map((i) => ({ tool: i.tool as AskTool, text: String(i.answer) }));
      if (r1.length < 2) {
        // One reply (or none) has nothing to answer back to: no second round and no summing up.
        const note = r1.length ? `Only ${askLabel[r1[0]!.tool]} joined in, so there was no discussion to sum up.` : "None of the other AIs answered, so there was nothing to discuss.";
        ask.finish(askId, r1.length ? "done" : "failed", null, note);
        return true;
      }
      const answered = new Set(r1.map((r) => r.tool));
      for (const i of items.filter((x) => Number(x.stage) === 1 && x.state === "waiting")) {
        if (answered.has(i.tool as AskTool)) queue(String(i.id), roundBrief({ tool: i.tool as AskTool, round: 2, host, history: hist, earlier: r1 }));
        else db.prepare("update ozo_ask_items set state='stopped', finished_at=? where id=? and state='waiting'").run(clock(), String(i.id));
      }
      return true;
    }
    // The summing up: every reply from both rounds, as data.
    const replies = items.filter((i) => i.role !== "summary" && i.state === "done").map((i) => ({ tool: i.tool as AskTool, round: Number(i.stage) + 1, text: String(i.answer) }));
    queue(String(next.id), chatSummaryBrief({ history: hist, replies }));
    return true;
  }
  /** The chat as it was when this turn started: earlier turns only, so a turn never reads its own replies as history. */
  const historyBefore = (chatId: string, askId: string) => history(chatId, new Set(itemsOf(askId).map((i) => String(i.id))));
  ask.setChatHook(advance);

  function newAsk(operator: string, chatId: string, messageId: string | null, mode: "reply" | "others", question: string, steps: { stage: number; tool: AskTool; role: "answer" | "check" | "summary" }[]) {
    const now = clock();
    const id = newId("oa");
    const ids: string[] = [];
    db.exec("begin immediate");
    try {
      db.prepare("insert into ozo_asks (id, operator, question, kind, state, created_at) values (?, ?, ?, 'research', 'running', ?)").run(id, operator, question.slice(0, askLimits.question), now);
      for (const s of steps) { const iid = newId("oi"); ids.push(iid); db.prepare("insert into ozo_ask_items (id, ask_id, stage, tool, role, state) values (?, ?, ?, ?, ?, 'waiting')").run(iid, id, s.stage, s.tool, s.role); }
      db.prepare("insert into ozo_talk_turns (ask_id, chat_id, message_id, mode, created_at) values (?, ?, ?, ?, ?)").run(id, chatId, messageId, mode, now);
      db.prepare("update ozo_talks set updated_at=? where id=?").run(now, chatId);
      db.exec("commit");
    } catch (error) { db.exec("rollback"); throw error; }
    return { askId: id, itemIds: ids };
  }

  return {
    availability,
    /** The newest chat with this AI, if any. */
    latest(operator: string, tool: AskTool): ChatView | null {
      ask.sweep();
      const c = db.prepare("select * from ozo_talks where operator=? and tool=? order by updated_at desc, rowid desc limit 1").get(operator, tool) as Row | undefined;
      return c ? view(c) : null;
    },
    get(operator: string, id: string): ChatView {
      ask.sweep();
      return view(owned(operator, id));
    },
    /** A new, empty chat with one AI. Only the newest few per AI are kept. */
    start(operator: string, tool: AskTool): ChatView {
      if (!askTools.includes(tool)) throw new OzoAskError(400, "unknown_ai", "That AI can't chat here.");
      const now = clock();
      const id = newId("oc");
      db.prepare("insert into ozo_talks (id, operator, tool, created_at, updated_at) values (?, ?, ?, ?, ?)").run(id, operator, tool, now, now);
      const old = db.prepare("select id from ozo_talks where operator=? and tool=? order by updated_at desc, rowid desc limit -1 offset ?").all(operator, tool, chatLimits.keptPerTool) as Row[];
      for (const o of old) {
        db.prepare("delete from ozo_asks where id in (select ask_id from ozo_talk_turns where chat_id=?)").run(String(o.id));
        db.prepare("delete from ozo_talks where id=?").run(String(o.id));
      }
      return view(chatRow(id)!);
    },
    /** The owner's next message, answered by this chat's AI with the chat so far. Code changes are refused, as in Ask. */
    send(operator: string, chatId: string, text: string): ChatSent {
      const c = owned(operator, chatId);
      const message = text.trim();
      if (!message) throw new OzoAskError(400, "empty", "Type a message first.");
      if (message.length > chatLimits.message) throw new OzoAskError(400, "too_long", `Keep it under ${chatLimits.message} characters.`);
      const cls = classifyAsk(message);
      if (cls.kind === "work") return { ok: false, work: true, message: cls.why };
      guard(operator, chatId);
      const tool = c.tool as AskTool;
      const a = availability(tool);
      if (!a.ok) throw new OzoAskError(409, "unavailable", a.why ?? `${askLabel[tool]} can't answer right now.`);
      const hist = history(chatId);
      const now = clock();
      const mid = newId("om");
      db.prepare("insert into ozo_talk_messages (id, chat_id, text, created_at) values (?, ?, ?, ?)").run(mid, chatId, message, now);
      const t = newAsk(operator, chatId, mid, "reply", message, [{ stage: 0, tool, role: "answer" }]);
      queue(t.itemIds[0]!, chatBrief({ tool, history: hist, message }));
      return { ok: true, chat: view(chatRow(chatId)!) };
    },
    /** Bring the other AIs in: two rounds at most, then Ozo sums up. Always bounded; Stop ends it at once. */
    others(operator: string, chatId: string): ChatView {
      const c = owned(operator, chatId);
      if (!db.prepare("select 1 from ozo_talk_messages where chat_id=? limit 1").get(chatId)) throw new OzoAskError(400, "empty", "Say something first, then bring the others in.");
      guard(operator, chatId);
      const tool = c.tool as AskTool;
      const available = ask.desktop().checkedIn ? ask.desktop().tools : ask.available();
      const others = othersFor(tool, available);
      if (!others.length) throw new OzoAskError(409, "unavailable", "No other AI is available on the PC right now, so there's no one to bring in.");
      const lead = summaryLead(available) ?? others[0]!;
      const steps = [
        ...others.map((t) => ({ stage: 0, tool: t, role: "answer" as const })),
        ...(others.length >= 2 ? [...others.map((t) => ({ stage: 1, tool: t, role: "check" as const })), { stage: 2, tool: lead, role: "summary" as const }] : []),
      ];
      const hist = history(chatId);
      const t = newAsk(operator, chatId, null, "others", `Bring in the others (chat with ${askLabel[tool]})`, steps);
      steps.forEach((s, k) => { if (s.stage === 0) queue(t.itemIds[k]!, roundBrief({ tool: s.tool, round: 1, host: tool, history: hist, earlier: [] })); });
      return view(chatRow(chatId)!);
    },
    /** Stops whatever this chat is waiting for. */
    stop(operator: string, chatId: string): ChatView {
      owned(operator, chatId);
      for (const t of turnsOf(chatId)) if (t.ask_state === "running" || t.ask_state === "preparing") ask.stop(operator, String(t.ask_id));
      return view(chatRow(chatId)!);
    },
  };
}
export type OzoChatStore = ReturnType<typeof createOzoChatStore>;
