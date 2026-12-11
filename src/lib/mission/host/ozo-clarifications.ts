import type { DatabaseSync } from "node:sqlite";
import { randomBytes, randomUUID } from "node:crypto";
import type { Clarification, Executor } from "../workspace/ozo-policy.ts";

type Row = Record<string, unknown>;
/** A recorded question stays valid this long. */
export const clarificationLifetimeMs = 10 * 60 * 1000;
export type LastReplyRef = { id: string; tool: Executor; project: string | null; workKind: string | null } | null;

/**
 * The server's record of each question Ozo asked, with its valid options, so a pick is checked against the record and not against wording. This file knows
 * nothing about approvals or executions: it reads and writes `ws_ozo_clarifications` only, so the language endpoint can use it without being able to start anything.
 */
export function createClarifications(db: DatabaseSync, clock: () => number) {
  return {
    record(owner: string, chatId: string, original: string, c: Clarification, last: LastReplyRef): string {
      const id = `${randomUUID()}${randomBytes(6).toString("hex")}`, t = clock();
      db.prepare("insert into ws_ozo_clarifications (id, owner, chat_id, original, missing, options, context_reply_id, context_project, context_tool, context_work_kind, issued_at, expires_at, state) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open')")
        .run(id, owner, chatId, original, c.missing, JSON.stringify(c.options), last?.id ?? null, last?.project ?? null, last?.tool ?? null, last?.workKind ?? null, t, t + clarificationLifetimeMs);
      return id;
    },
    /** Valid once, for an option on the record, while the chat is as it was. The result feeds the resolver as a pick, never as words. */
    take(owner: string, id: string, value: string, lastOf: (chatId: string) => LastReplyRef): { ok: true; chatId: string; original: string; forced: { executor?: Executor; project?: string } } | { ok: false; message: string } {
      const r = db.prepare("select * from ws_ozo_clarifications where id = ? and owner = ?").get(id, owner) as Row | undefined;
      if (!r) return { ok: false, message: "I have no record of that question. Ask again." };
      if (String(r.state) !== "open" || clock() >= Number(r.expires_at)) return { ok: false, message: "That question has expired or was already answered. Ask again." };
      const options = JSON.parse(String(r.options)) as Array<{ value: string }>;
      if (!options.some((o) => o.value === value)) return { ok: false, message: "That is not one of the options I offered." };
      const chatId = String(r.chat_id), last = lastOf(chatId);
      if ((last?.id ?? null) !== ((r.context_reply_id as string) ?? null) || (last?.tool ?? null) !== ((r.context_tool as string) ?? null)) return { ok: false, message: "This chat has moved on since I asked. Ask again." };
      const used = db.prepare("update ws_ozo_clarifications set state = 'used' where id = ? and state = 'open'").run(id);
      if (Number(used.changes) !== 1) return { ok: false, message: "That question was already answered." };
      const missing = String(r.missing);
      return { ok: true, chatId, original: String(r.original), forced: missing === "project" ? { project: value } : { executor: value as Executor } };
    },
  };
}
export type Clarifications = ReturnType<typeof createClarifications>;
