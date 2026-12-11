import type { SessionUser } from "./auth.ts";
import { ExecutionRefused, type Executions } from "./workspace-executions.ts";
import type { Relay } from "./workspace-relay.ts";
import type { OzoLocal } from "./ozo-local.ts";
import type { DatabaseSync } from "node:sqlite";
import {
  checkProgress, checkSummary, isRelayTool, pausedMessage, progressPrompt, progressTemplate,
  summaryPrompt, summaryTemplate, type ProgressFacts,
} from "../workspace/ozo-route.ts";
import { relayLabel } from "../workspace/relay.ts";
import type { Executor } from "../workspace/ozo-policy.ts";
import type { Draft } from "../workspace/ozo-draft.ts";
import { createOzoApprovals, type Submission } from "./workspace-ozo-approvals.ts";
import { createOzoLanguage } from "./workspace-ozo-language.ts";

/**
 * Ozo's routing for what the owner types without naming a tool (v9). Two halves that do not share a way to start work:
 *
 *   - the LANGUAGE half (`workspace-ozo-language.ts`) turns free text into a work draft, a note draft or a question. It cannot create anything;
 *   - the APPROVAL half (`workspace-ozo-approvals.ts`) turns an explicit structured submission into a recorded, single-use approval, and the owner's tap into work.
 *
 * No model decides anything. The local model is used for summaries and progress lines only, and no paid API is ever used.
 */
export function createOzoRouting(deps: {
  executions: Executions; relay: Relay; local: OzoLocal | null; projectOf: (owner: string, chatId: string) => string | null;
  db: DatabaseSync; clock: () => number; projectIdsByName: (owner: string, name: string) => string[]; chatProjectId: (owner: string, chatId: string) => string | null; chatKnown: (owner: string, chatId: string) => boolean; chatPrivate: (owner: string, chatId: string) => boolean; projectChat: (owner: string, projectId: string) => string;
  blocked?: (owner: string, chatId: string, text: string) => string | null;
  /** Whether a tool may be given work (the containment clearance table). */
  restricted: (executor: Executor) => string | null;
}) {
  const guard = (user: SessionUser) => { if (user.role !== "operator" || user.preview) throw new ExecutionRefused("Only the owner can use Ozo's routing."); };
  // The kind of work a reply was verified to be comes only from an Ozo-approved execution (see the approvals), never from the tool that wrote it.
  const lastReply = (user: SessionUser, chatId: string) => {
    const e = deps.executions.list(user.id, chatId).find((x) => x.state === "delivered" && isRelayTool(x.author));
    if (!e) return null;
    try { return { id: e.id, tool: (e.author === "claude_code" ? "claude" : e.author) as Executor, workKind: approvalsRef?.verifiedKind(user.id, e.id) ?? null, who: relayLabel[e.author as keyof typeof relayLabel], // The project the reply was made for comes from a persisted record (the approval, or the hand-off saved when the work started), never from where the chat is now. With neither, it is unknown and a forward is refused.
project: approvalsRef?.verifiedProject(user.id, e.id) ?? ((deps.db.prepare("select p.name from ws_handoffs h join ws_projects p on p.id = h.project_id where h.execution_id = ? and h.owner = ?").get(e.id, user.id) as { name?: string } | undefined)?.name ?? null), reply: deps.relay.original(user, e.id).reply }; } catch { return null; }
  };
  let approvalsRef: ReturnType<typeof createOzoApprovals> | null = null;
  const approvals = createOzoApprovals(deps.db, { executions: deps.executions, relay: deps.relay, clock: deps.clock, projectIds: deps.projectIdsByName, chatProject: deps.chatProjectId, chatKnown: deps.chatKnown, chatPrivate: deps.chatPrivate, projectChat: deps.projectChat, restricted: deps.restricted, lastReply: (u, c) => { const l = lastReply(u, c); return l ? { id: l.id, tool: l.tool, project: l.project, reply: l.reply, workKind: l.workKind } : null; }, ...(deps.blocked ? { blocked: deps.blocked } : {}) });
  approvalsRef = approvals;
  // The language half is given read-only functions and plain data, never the executions, the relay or the approvals.
  const language = createOzoLanguage<SessionUser>({
    db: deps.db, clock: deps.clock,
    lastReply: (u, c) => { const l = lastReply(u, c); return l ? { id: l.id, tool: l.tool, project: l.project, workKind: l.workKind, reply: l.reply } : null; },
    chatPrivate: (owner, chatId) => deps.chatPrivate(owner, chatId),
    projectCount: (owner, name) => deps.projectIdsByName(owner, name).length,
    cleared: (e) => deps.restricted(e) === null,
  });

  return {
    /** What some words become: a work draft, a note draft or a question. Calls no model, and creates no approval, no execution and no note. */
    draft(user: SessionUser, chatId: string, text: string): Draft { guard(user); return language.draft(user, chatId, text); },
    /** A pick from a recorded question, applied as a pick (never as words), so every refusal on the original words still applies. */
    chooseDraft(user: SessionUser, clarificationId: string, value: string): Draft { guard(user); return language.choose(user, clarificationId, value); },
    /** Which tools have not passed containment verification, with the sentence to show. The form disables its submit button from this. */
    clearance(user: SessionUser): { restricted: Record<string, string> } {
      guard(user);
      const restricted: Record<string, string> = {};
      for (const e of ["claude", "codex", "gemini", "grok"] as const) { const why = deps.restricted(e); if (why) restricted[e] = why; }
      return { restricted };
    },
    /** The owner's explicit submission of the structured form: validated from its fields alone and recorded as a single-use approval. Starts nothing. */
    submit(user: SessionUser, s: Submission) { guard(user); return approvals.submit(user, s); },
    /** Two short lines about a tool's reply: the model when allowed, otherwise the first two sentences. */
    async summary(user: SessionUser, executionId: string): Promise<{ text: string; by: "model" | "template"; note: string | null }> {
      guard(user);
      const { reply } = deps.relay.original(user, executionId);
      const template = { text: summaryTemplate(reply), by: "template" as const };
      if (!deps.local) return { ...template, note: null };
      const r = await deps.local.run(summaryPrompt(reply));
      if (!r.ok) return { ...template, note: pausedMessage(r.why, deps.local.modeName()) };
      const checked = checkSummary(r.text);
      return checked ? { text: checked, by: "model", note: null } : { ...template, note: null };
    },
    /** One short progress line for a job. Built from facts only; a model line with a number or a missing tool name is not used. */
    async progress(user: SessionUser, facts: ProgressFacts): Promise<{ text: string; by: "model" | "template" }> {
      guard(user);
      const template = { text: progressTemplate(facts), by: "template" as const };
      if (!deps.local) return template;
      const r = await deps.local.run(progressPrompt(facts));
      const checked = r.ok ? checkProgress(r.text, facts) : null;
      return checked ? { text: checked, by: "model" } : template;
    },
    /** What the owner sees beside the composer: the mode in plain words and whether the local model may load. Never loads it. */
    async status(): Promise<{ mode: string; modeName: string; allowed: boolean; loaded: boolean; message: string | null }> {
      if (!deps.local) return { mode: "balanced", modeName: "Normal", allowed: false, loaded: false, message: pausedMessage({ kind: "offline", detail: "" }, "Normal") };
      const g = await deps.local.gate();
      return { mode: deps.local.mode(), modeName: deps.local.modeName(), allowed: g.ok, loaded: deps.local.loaded(), message: g.ok ? null : pausedMessage(g.why, deps.local.modeName()) };
    },
    /** The tap on an Ozo card: the proposal's id and nothing else. See createOzoApprovals. */
    approve: approvals.approve,
    tasks: approvals.tasks,
    proposal: approvals.get,
    notes: approvals.notes,
    forwardPreview: approvals.forwardPreview,
    cancel(user: SessionUser) { guard(user); deps.local?.cancel(); },
  };
}
export type OzoRouting = ReturnType<typeof createOzoRouting>;
