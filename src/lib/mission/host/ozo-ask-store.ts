import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  answerBrief, askLimits, askSteps, askTools, checkBrief, classifyAsk, finalBrief, summaryBrief, askLabel,
  type AskKind, type AskTool, type AskRole,
} from "../ozo/ask-policy.ts";
import { fetchPublicPage, PageError } from "./ozo-ask-page.ts";

/**
 * Ozo Ask on the host: records each question, hands its items to the desktop worker one at a time, and builds the next
 * stage (a check, a finished version or a combined summary) from the answers. Nothing here starts an execution, a plan or
 * an approval, and an item carries only a tool name and the text to send: the worker runs it with no tools at all.
 */
export class OzoAskError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) { super(message); this.status = status; this.code = code; }
}

export type AskItemView = { id: string; stage: number; tool: AskTool; label: string; role: AskRole; state: string; answer: string | null; error: string | null; sent: string | null };
export type AskView = { id: string; question: string; kind: AskKind; url: string | null; state: string; summary: string | null; note: string | null; pageNote: string | null; createdAt: number; finishedAt: number | null; items: AskItemView[] };
export type AskCreated = { ok: true; ask: AskView } | { ok: false; work: true; message: string };
export type AskClaim = { itemId: string; tool: AskTool; prompt: string } | null;

type Row = Record<string, unknown>;
const str = (v: unknown) => (typeof v === "string" ? v : null);
const newId = (prefix: string) => `${prefix}-${randomBytes(10).toString("hex")}`;
const SEEN_MS = 2 * 60_000;

export type OzoAskOptions = { clock?: () => number; fetchPage?: typeof fetchPublicPage };

export function createOzoAskStore(db: DatabaseSync, options: OzoAskOptions = {}) {
  const clock = options.clock ?? Date.now;
  const fetchPage = options.fetchPage ?? fetchPublicPage;
  /** Which Ask tools each worker last said it can run, and when. Memory only: a restart forgets it until the next poll. */
  const seen = new Map<string, { tools: AskTool[]; at: number }>();
  const pending = new Set<Promise<void>>();

  const stopped = (): boolean => {
    try { return db.prepare("select value from agent_control where key='global_stop'").get()?.value === "1"; } catch { return false; }
  };
  const available = (): AskTool[] => {
    const now = clock();
    const recent = [...seen.values()].filter((s) => now - s.at < SEEN_MS).flatMap((s) => s.tools);
    // No worker has polled lately: plan for every tool, and anything nobody picks up says so after ten minutes.
    return recent.length ? askTools.filter((t) => recent.includes(t)) : [...askTools];
  };

  const askRow = (id: string) => db.prepare("select * from ozo_asks where id = ?").get(id) as Row | undefined;
  const itemsOf = (askId: string) => db.prepare("select * from ozo_ask_items where ask_id = ? order by stage, rowid").all(askId) as Row[];
  const view = (a: Row): AskView => ({
    id: String(a.id), question: String(a.question), kind: a.kind as AskKind, url: str(a.url), state: String(a.state), summary: str(a.summary), note: str(a.note), pageNote: str(a.page_note),
    createdAt: Number(a.created_at), finishedAt: a.finished_at === null ? null : Number(a.finished_at),
    items: itemsOf(String(a.id)).map((i) => ({ id: String(i.id), stage: Number(i.stage), tool: i.tool as AskTool, label: askLabel[i.tool as AskTool] ?? String(i.tool), role: i.role as AskRole, state: String(i.state), answer: str(i.answer), error: str(i.error), sent: str(i.prompt) })),
  });

  function finish(askId: string, state: "done" | "failed", summary: string | null, note: string | null) {
    const now = clock();
    db.prepare("update ozo_ask_items set state='stopped', finished_at=? where ask_id=? and state in ('waiting','queued')").run(now, askId);
    db.prepare("update ozo_asks set state=?, summary=?, note=?, finished_at=? where id=? and state in ('preparing','running')").run(state, summary, note, now, askId);
  }

  function queueStage(askId: string, stage: number, build: (item: Row) => string) {
    const now = clock();
    for (const item of itemsOf(askId).filter((i) => Number(i.stage) === stage && i.state === "waiting")) {
      db.prepare("update ozo_ask_items set prompt=?, state='queued', queued_at=? where id=? and state='waiting'").run(build(item), now, item.id as string);
    }
  }

  /** A chat's turns are Asks too (so the worker answers them unchanged); the chat store moves them on itself. */
  let chatHook: ((askId: string) => boolean) | null = null;

  /** Moves an ask on once every item of its current stage has finished. */
  function advance(askId: string) {
    const a = askRow(askId);
    if (!a || a.state !== "running") return;
    if (chatHook?.(askId)) return;
    const items = itemsOf(askId);
    if (items.some((i) => i.state === "queued" || i.state === "claimed")) return;
    const next = items.find((i) => i.state === "waiting");
    const input = { kind: a.kind as AskKind, question: String(a.question), page: a.page_text ? { url: String(a.url), text: String(a.page_text) } : null };
    const done = (role: AskRole) => items.filter((i) => i.role === role && i.state === "done");
    const failedNote = (role: AskRole) => items.filter((i) => i.role === role && i.state === "failed").map((i) => `${askLabel[i.tool as AskTool]}: ${str(i.error) ?? "no answer"}`).join("; ");
    if (!next) {
      const last = [...items].reverse().find((i) => i.state === "done");
      if (!last) return finish(askId, "failed", null, `No AI answered. ${failedNote("answer") || ""}`.trim());
      // The last finished step is the result: the summary, the finished version, or (with one AI) its answer.
      const missing = items.filter((i) => i.state === "failed").map((i) => `${askLabel[i.tool as AskTool]} didn't answer (${str(i.error) ?? "no reply"}).`).join(" ");
      return finish(askId, "done", str(last.answer), missing || null);
    }
    const stage = Number(next.stage);
    if (next.role === "check") {
      const draft = done("answer")[0];
      if (!draft) return finish(askId, "failed", null, `It couldn't be written. ${failedNote("answer")}`.trim());
      return queueStage(askId, stage, () => checkBrief({ ...input, draft: String(draft.answer), from: draft.tool as AskTool }));
    }
    if (next.role === "final") {
      const draft = done("answer")[0]!;
      const checks = done("check");
      if (!checks.length) return finish(askId, "done", String(draft.answer), `The check didn't come back (${failedNote("check") || "no reply"}), so this is ${askLabel[draft.tool as AskTool]}'s first draft.`);
      return queueStage(askId, stage, () => finalBrief({ ...input, draft: String(draft.answer), checks: checks.map((c) => ({ tool: c.tool as AskTool, text: String(c.answer) })) }));
    }
    if (next.role === "summary") {
      const answers = done("answer");
      if (!answers.length) return finish(askId, "failed", null, `No AI answered. ${failedNote("answer")}`.trim());
      if (answers.length === 1) return finish(askId, "done", String(answers[0]!.answer), `Only ${askLabel[answers[0]!.tool as AskTool]} answered (${failedNote("answer") || "the other didn't reply"}).`);
      return queueStage(askId, stage, () => summaryBrief({ ...input, answers: answers.map((x) => ({ tool: x.tool as AskTool, text: String(x.answer) })) }));
    }
  }

  function startStageZero(askId: string) {
    const a = askRow(askId);
    if (!a || a.state !== "running") return;
    const input = { kind: a.kind as AskKind, question: String(a.question), page: a.page_text ? { url: String(a.url), text: String(a.page_text) } : null };
    queueStage(askId, 0, () => answerBrief(input));
  }

  /** Expires work nobody picked up or nobody finished, then moves each affected ask on. */
  function sweep() {
    const now = clock();
    const touched = new Set<string>();
    for (const i of db.prepare("select id, ask_id from ozo_ask_items where state='queued' and queued_at < ?").all(now - askLimits.queuedMs) as Row[]) {
      db.prepare("update ozo_ask_items set state='failed', error=?, finished_at=? where id=? and state='queued'").run("the desktop worker didn't pick it up; is the PC on?", now, i.id as string);
      touched.add(String(i.ask_id));
    }
    for (const i of db.prepare("select id, ask_id from ozo_ask_items where state='claimed' and claimed_at < ?").all(now - askLimits.claimedMs) as Row[]) {
      db.prepare("update ozo_ask_items set state='failed', error=?, finished_at=? where id=? and state='claimed'").run("it didn't answer in time", now, i.id as string);
      touched.add(String(i.ask_id));
    }
    for (const id of touched) advance(id);
  }

  return {
    /** Records the owner's message as an Ask, or says it is work that needs the approve-once path. Starts no execution. */
    create(operator: string, text: string): AskCreated {
      const question = text.trim();
      if (!question) throw new OzoAskError(400, "empty", "Type a question first.");
      if (question.length > askLimits.question) throw new OzoAskError(400, "too_long", `Keep it under ${askLimits.question} characters.`);
      const cls = classifyAsk(question);
      if (cls.kind === "work") return { ok: false, work: true, message: cls.why };
      if (stopped()) throw new OzoAskError(409, "global_stop", "Everything is paused (the global stop is on), so nothing was sent.");
      sweep();
      const now = clock();
      const recent = Number(db.prepare("select count(*) as n from ozo_asks where operator=? and created_at > ?").get(operator, now - 3_600_000)?.n ?? 0);
      if (recent >= askLimits.perHour) throw new OzoAskError(429, "too_many", "That's a lot of questions this hour. Try again a bit later.");
      const open = Number(db.prepare("select count(*) as n from ozo_asks where operator=? and state in ('preparing','running')").get(operator)?.n ?? 0);
      if (open >= askLimits.running) throw new OzoAskError(429, "busy", "Wait for one of your questions to finish first.");
      const steps = askSteps(cls.kind, available());
      const id = newId("oa");
      db.exec("begin immediate");
      try {
        db.prepare("insert into ozo_asks (id, operator, question, kind, url, state, created_at) values (?, ?, ?, ?, ?, ?, ?)").run(id, operator, question, cls.kind, cls.url, cls.kind === "website" ? "preparing" : "running", now);
        for (const s of steps) db.prepare("insert into ozo_ask_items (id, ask_id, stage, tool, role, state) values (?, ?, ?, ?, ?, 'waiting')").run(newId("oi"), id, s.stage, s.tool, s.role);
        db.exec("commit");
      } catch (error) { db.exec("rollback"); throw error; }
      if (cls.kind === "website" && cls.url) {
        const work = fetchPage(cls.url).then((page) => {
          db.prepare("update ozo_asks set url=?, page_text=?, page_note=?, state='running' where id=? and state='preparing'").run(page.url, page.text, `Ozo read ${page.url} (text only).`, id);
          startStageZero(id);
        }, (error: unknown) => {
          const why = error instanceof PageError ? error.message : "The page couldn't be read.";
          db.prepare("update ozo_asks set page_note=?, state='running' where id=? and state='preparing'").run(why, id);
          finish(id, "failed", null, `${why} Nothing was sent to the AIs.`);
        }).finally(() => pending.delete(work));
        pending.add(work);
      } else startStageZero(id);
      return { ok: true, ask: view(askRow(id)!) };
    },
    list(operator: string, limit = 20): AskView[] {
      sweep();
      // A chat's turns are listed with the chat, not here.
      return (db.prepare("select * from ozo_asks where operator=? and id not in (select ask_id from ozo_talk_turns) order by created_at desc, rowid desc limit ?").all(operator, Math.min(50, Math.max(1, limit))) as Row[]).map(view);
    },
    get(operator: string, id: string): AskView | null {
      const a = askRow(id);
      return a && a.operator === operator ? view(a) : null;
    },
    stop(operator: string, id: string): boolean {
      const a = askRow(id);
      if (!a || a.operator !== operator) return false;
      const now = clock();
      db.prepare("update ozo_ask_items set state='stopped', finished_at=? where ask_id=? and state in ('waiting','queued','claimed')").run(now, id);
      db.prepare("update ozo_asks set state='stopped', finished_at=?, note='You stopped this.' where id=? and state in ('preparing','running')").run(now, id);
      return true;
    },
    /** The desktop worker asks for the next item it can answer. Only items of a running ask, for a tool it said it can run. */
    claim(workerId: string, tools: readonly string[]): AskClaim {
      const usable = askTools.filter((t) => tools.includes(t));
      seen.set(workerId, { tools: usable, at: clock() });
      if (stopped() || !usable.length) return null;
      sweep();
      const marks = usable.map(() => "?").join(",");
      const row = db.prepare(`select i.id, i.tool, i.prompt from ozo_ask_items i join ozo_asks a on a.id = i.ask_id where i.state='queued' and a.state='running' and i.tool in (${marks}) order by i.queued_at, i.rowid limit 1`).get(...usable) as Row | undefined;
      if (!row) return null;
      const changed = db.prepare("update ozo_ask_items set state='claimed', worker_id=?, claimed_at=? where id=? and state='queued'").run(workerId, clock(), row.id as string).changes;
      return changed === 1 ? { itemId: String(row.id), tool: row.tool as AskTool, prompt: String(row.prompt) } : null;
    },
    /** The worker's answer for an item it claimed. Any other worker, or an item no longer claimed, is refused. */
    answer(workerId: string, input: { itemId: string; ok: boolean; text?: string; error?: string }): boolean {
      const item = db.prepare("select * from ozo_ask_items where id=?").get(input.itemId) as Row | undefined;
      if (!item || item.state !== "claimed" || item.worker_id !== workerId) return false;
      const text = (input.text ?? "").trim().slice(0, askLimits.answer);
      const ok = input.ok && text.length > 0;
      db.prepare("update ozo_ask_items set state=?, answer=?, error=?, finished_at=? where id=? and state='claimed'").run(ok ? "done" : "failed", ok ? text : null, ok ? null : (input.error ?? "no answer").slice(0, 300), clock(), input.itemId);
      advance(String(item.ask_id));
      return true;
    },
    sweep,
    /** The AIs the desktop said it can run in the last two minutes (all of them when no worker has checked in). */
    available,
    /** Whether a desktop worker has checked in lately, and which AIs it said it can run then. */
    desktop(): { checkedIn: boolean; tools: AskTool[] } {
      const now = clock();
      const recent = [...seen.values()].filter((x) => now - x.at < SEEN_MS);
      return { checkedIn: recent.length > 0, tools: askTools.filter((t) => recent.some((x) => x.tools.includes(t))) };
    },
    stopped,
    finish,
    /** The chat store moves its own turns on. */
    setChatHook(hook: (askId: string) => boolean) { chatHook = hook; },
    /** Tests: wait for page fetches started by `create`. */
    settle: () => Promise.all([...pending]),
  };
}
export type OzoAskStore = ReturnType<typeof createOzoAskStore>;
