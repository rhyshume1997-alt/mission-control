import type { SessionUser } from "./auth.ts";
import { ExecutionRefused, type Executions } from "./workspace-executions.ts";
import type { Relay } from "./workspace-relay.ts";
import type { OzoLocal } from "./ozo-local.ts";
import {
  checkProgress, checkSummary, isRelayTool, modelRoute, ozoInputLimit, pausedMessage, parseDecision, progressPrompt, progressTemplate,
  routeContext, routeMessages, routeSchema, ruleRoute, summaryPrompt, summaryTemplate, type ProgressFacts, type Route,
} from "../workspace/ozo-route.ts";
import { relayLabel, type RelayTool } from "../workspace/relay.ts";
import { judge, type Executor } from "../workspace/ozo-policy.ts";

/**
 * Ozo's routing for what the owner types without naming a tool. Deterministic parsers and keyword rules first, the small
 * local model last and only when the operating mode allows it. The result is a proposal, a question, or a suggestion to ask
 * a stronger model; the owner's tap then uses the ordinary endpoints. Nothing here starts a job, and no paid API is ever used.
 */
export function createOzoRouting(deps: { executions: Executions; relay: Relay; local: OzoLocal | null; projectOf: (owner: string, chatId: string) => string | null }) {
  const guard = (user: SessionUser) => { if (user.role !== "operator" || user.preview) throw new ExecutionRefused("Only the owner can use Ozo's routing."); };
  const lastReply = (user: SessionUser, chatId: string) => {
    const e = deps.executions.list(user.id, chatId).find((x) => x.state === "delivered" && isRelayTool(x.author));
    if (!e) return null;
    try { return { id: e.id, tool: (e.author === "claude_code" ? "claude" : e.author) as Executor, who: relayLabel[e.author as keyof typeof relayLabel], project: deps.projectOf(user.id, chatId), reply: deps.relay.original(user, e.id).reply }; } catch { return null; }
  };
  const paused = (why: Parameters<typeof pausedMessage>[0]): Route => ({ kind: "paused", reason: why.kind, message: pausedMessage(why, deps.local?.modeName() ?? "Normal") });
  const offline = (): Route => paused({ kind: "offline", detail: "" });

  return {
    /** Which way a message goes. The model sees it only after the rules have had their turn. */
    async route(user: SessionUser, chatId: string, text: string): Promise<Route> {
      guard(user);
      const last = lastReply(user, chatId);
      const byRules = ruleRoute(text, last !== null, last?.project ?? null, last?.tool ?? null);
      if (byRules) return byRules;
      if (!deps.local) return offline();
      // Too long for a 4,096 token window: a stronger model by proposal, not by guessing and not by trimming the owner's words.
      if (text.length > ozoInputLimit) return modelRoute(null, text, last !== null, last?.project ?? null, last?.tool ?? null);
      const r = await deps.local.run(routeMessages(text, routeContext(last)), { format: routeSchema });
      if (!r.ok) return paused(r.why);
      return modelRoute(parseDecision(r.text), text, last !== null, last?.project ?? null, last?.tool ?? null);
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
    /**
     * At the owner's tap: the proposal is judged again, by the same policy, against the owner's ORIGINAL words and this chat's last reply,
     * before the ordinary endpoint starts anything. A different tool from the one the words ask for, two recipients, no project for new
     * work, or an unclear task all refuse here. The ordinary endpoints call this whenever the page says the words came from an Ozo proposal.
     */
    recheck(user: SessionUser, chatId: string, original: string, to: RelayTool | null): { ok: true } | { ok: false; message: string } {
      guard(user);
      const last = lastReply(user, chatId);
      const v = judge(original, { hasLastReply: last !== null, lastProject: last?.project ?? null, lastExecutor: last?.tool ?? null });
      if (v.kind === "ask") return { ok: false, message: v.question };
      const wanted = v.recipient === "muse" ? null : v.recipient === "claude" ? "claude_code" : v.recipient;
      if (wanted !== null && to !== null && wanted !== to) return { ok: false, message: `Your words ask for ${relayLabel[wanted]}, not ${relayLabel[to]}. Nothing was sent.` };
      return { ok: true };
    },
    cancel(user: SessionUser) { guard(user); deps.local?.cancel(); },
  };
}
export type OzoRouting = ReturnType<typeof createOzoRouting>;
