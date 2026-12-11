import type { SessionUser } from "./auth.ts";
import { ExecutionRefused, type Executions } from "./workspace-executions.ts";
import type { Relay } from "./workspace-relay.ts";
import type { OzoLocal } from "./ozo-local.ts";
import type { DatabaseSync } from "node:sqlite";
import {
  applyChoice, checkProgress, checkSummary, isRelayTool, pausedMessage, progressPrompt, progressTemplate,
  resolveRoute, summaryPrompt, summaryTemplate, type ProgressFacts, type Route,
} from "../workspace/ozo-route.ts";
import { relayLabel } from "../workspace/relay.ts";
import type { Executor } from "../workspace/ozo-policy.ts";
import { createOzoApprovals } from "./workspace-ozo-approvals.ts";

/**
 * Ozo's routing for what the owner types without naming a tool. No model decides anything here: the deterministic resolver is the only decider,
 * so an unambiguous request gives a proposal and anything uncertain gives a fixed question with options. The proposal is recorded on the server,
 * and the owner's tap (`approve`) carries only its id. The local model is used for summaries and progress lines only, and no paid API is ever used.
 */
export function createOzoRouting(deps: {
  executions: Executions; relay: Relay; local: OzoLocal | null; projectOf: (owner: string, chatId: string) => string | null;
  db: DatabaseSync; clock: () => number; projectIdByName: (owner: string, name: string) => string | null; projectChat: (owner: string, projectId: string) => string;
  blocked?: (owner: string, chatId: string, text: string) => string | null;
}) {
  const guard = (user: SessionUser) => { if (user.role !== "operator" || user.preview) throw new ExecutionRefused("Only the owner can use Ozo's routing."); };
  const lastReply = (user: SessionUser, chatId: string) => {
    const e = deps.executions.list(user.id, chatId).find((x) => x.state === "delivered" && isRelayTool(x.author));
    if (!e) return null;
    try { return { id: e.id, tool: (e.author === "claude_code" ? "claude" : e.author) as Executor, who: relayLabel[e.author as keyof typeof relayLabel], project: deps.projectOf(user.id, chatId), reply: deps.relay.original(user, e.id).reply }; } catch { return null; }
  };
  const ctxOf = (last: ReturnType<typeof lastReply>) => ({ hasLastReply: last !== null, lastProject: last?.project ?? null, lastExecutor: last?.tool ?? null });
  const approvals = createOzoApprovals(deps.db, { executions: deps.executions, relay: deps.relay, clock: deps.clock, projectId: deps.projectIdByName, projectChat: deps.projectChat, lastReply: (u, c) => { const l = lastReply(u, c); return l ? { id: l.id, tool: l.tool, project: l.project, reply: l.reply } : null; }, ...(deps.blocked ? { blocked: deps.blocked } : {}) });

  return {
    /**
     * Which way a message goes, decided by rules alone (no model is called). `choose` adds one structured choice the owner made from the options of an
     * earlier question (the missing executor or project); the result is judged afresh like any other message. A proposal is recorded on the server.
     */
    async route(user: SessionUser, chatId: string, text: string, choose?: { executor?: Executor; project?: string }): Promise<Route> {
      guard(user);
      const last = lastReply(user, chatId);
      const words = choose ? applyChoice(text, choose) : text;
      return approvals.issue(user, chatId, words, resolveRoute(words, ctxOf(last)));
    },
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
    cancel(user: SessionUser) { guard(user); deps.local?.cancel(); },
  };
}
export type OzoRouting = ReturnType<typeof createOzoRouting>;
