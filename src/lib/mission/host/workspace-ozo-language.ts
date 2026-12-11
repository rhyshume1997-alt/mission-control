import type { DatabaseSync } from "node:sqlite";
/** The part of the signed-in user this file reads. Declared here so the language path imports no session or configuration code. */
type Operator = { id: string; role: string; preview?: boolean };
import { createClarifications, type LastReplyRef } from "./ozo-clarifications.ts";
import { buildDraft, type Clearance, type Draft, type WorkDraft } from "../workspace/ozo-draft.ts";
import type { RouteContext } from "../workspace/ozo-route.ts";
import type { Executor } from "../workspace/ozo-policy.ts";

/**
 * Ozo's LANGUAGE endpoint (v9). Free text goes in; one of three things comes out: a work draft, a note draft, or a clarification. This file is the whole of
 * what the natural-language path can do, and it deliberately cannot do more: it imports no execution, relay or approval code (a test reads the import graph and fails
 * if that changes), it is given only read-only functions, and it writes only recorded questions. It cannot create an execution record, an approval, or a note.
 */
export type LanguageDeps<S extends Operator> = {
  db: DatabaseSync; clock: () => number;
  /** Read-only: the latest delivered reply in the chat, as plain data. */
  lastReply: (user: S, chatId: string) => (NonNullable<LastReplyRef> & { reply?: string }) | null;
  /** Read-only: whether this chat is private to the owner's computer. */
  chatPrivate: (owner: string, chatId: string) => boolean;
  /** Read-only: how many of this owner's projects have exactly this name. */
  projectCount: (owner: string, name: string) => number;
  /** Read-only: whether a tool has passed containment verification. */
  cleared: Clearance;
};
export function createOzoLanguage<S extends Operator>(deps: LanguageDeps<S>) {
  const guard = (user: S) => { if (user.role !== "operator" || user.preview) throw new Error("Only the owner can use Ozo's routing."); };
  const clarifications = createClarifications(deps.db, deps.clock);
  const ctxOf = (last: ReturnType<LanguageDeps<S>["lastReply"]>, forced?: { executor?: Executor; project?: string }): RouteContext =>
    ({ hasLastReply: last !== null, lastProject: last?.project ?? null, lastExecutor: last?.tool ?? null, lastWorkKind: (last?.workKind ?? null) as RouteContext["lastWorkKind"], ...(forced ? { forced } : {}) });
  const finish = (user: S, chatId: string, text: string, last: ReturnType<LanguageDeps<S>["lastReply"]>, forced?: { executor?: Executor; project?: string }): Draft => {
    if (deps.chatPrivate(user.id, chatId)) return { kind: "clarification", question: "This conversation is private to your computer, so nothing from it can be handed to a tool or saved into a project. Start a normal chat to do that.", prefill: null, localPrompt: false };
    const d = buildDraft(text, ctxOf(last, forced), deps.cleared, last?.id ?? null, last ? { executor: last.tool, project: last.project, reply: last.reply ?? "" } : null);
    if (d.kind === "clarification" && d.clarify && d.clarify.options.length) return { ...d, clarify: { ...d.clarify, id: clarifications.record(user.id, chatId, text, d.clarify, last) } };
    // Say early when a project is not exactly one project here. The submission checks this again, and nothing is recorded now.
    if (d.kind === "work_draft" && d.project && deps.projectCount(user.id, d.project) !== 1) return { ...d, unavailable: d.unavailable ?? `${d.project} is not set up as exactly one project here, so this cannot be submitted.` } as WorkDraft;
    return d;
  };
  return {
    /** Which draft some words become. Calls no model, and records nothing except a question's options. */
    draft(user: S, chatId: string, text: string): Draft { guard(user); return finish(user, chatId, text, deps.lastReply(user, chatId)); },
    /** A pick from a recorded question, applied as a pick (never as words), so every refusal on the original words still applies. */
    choose(user: S, clarificationId: string, value: string): Draft {
      guard(user);
      const t = clarifications.take(user.id, clarificationId, value, (c) => deps.lastReply(user, c));
      if (!t.ok) return { kind: "clarification", question: t.message, prefill: null, localPrompt: false };
      return finish(user, t.chatId, t.original, deps.lastReply(user, t.chatId), t.forced);
    },
  };
}
export type OzoLanguage<S extends Operator> = ReturnType<typeof createOzoLanguage<S>>;
