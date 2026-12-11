import type { SessionUser } from "./auth.ts";
import { ExecutionRefused, type Executions } from "./workspace-executions.ts";
import type { Relay } from "./workspace-relay.ts";
import type { OzoLocal } from "./ozo-local.ts";
import {
  handOffText, type Seal,
  checkProgress, checkSummary, isRelayTool, modelRoute, ozoInputLimit, pausedMessage, parseDecision, progressPrompt, progressTemplate,
  routeContext, routeMessages, routeSchema, ruleRoute, summaryPrompt, summaryTemplate, type ProgressFacts, type Route,
} from "../workspace/ozo-route.ts";
import { relayLabel, type RelayTool } from "../workspace/relay.ts";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { judge, POLICY_VERSION, type Executor, type SealedProposal } from "../workspace/ozo-policy.ts";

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
  // A proposal is signed with a key that exists only in this process: a payload the server did not make, or one it made before a restart, is not accepted.
  const key = randomBytes(32);
  const mac = (f: SealedProposal) => createHmac("sha256", key).update(JSON.stringify([f.version, f.original, f.context.replyId, f.context.project, f.context.tool, f.executor, f.project, f.workKind, f.action, f.task, f.sentText])).digest("hex");
  const ctxOf = (last: ReturnType<typeof lastReply>) => ({ hasLastReply: last !== null, lastProject: last?.project ?? null, lastExecutor: last?.tool ?? null });
  const toolName = (to: string): Executor => (to === "claude_code" ? "claude" : (to as Executor));
  /** Attach the signed record to a proposal. A proposal that does not match the one judgement of the owner's words is replaced by a question, never sent on. */
  const sealed = (route: Route, text: string, last: ReturnType<typeof lastReply>): Route => {
    if (route.kind !== "propose" && route.kind !== "stronger") return route;
    const a = route.action;
    if (a.type === "manual") return route;
    const v = judge(text, ctxOf(last));
    if (v.kind !== "ok" || v.recipient !== toolName(a.to)) return { kind: "ask", by: "rules", question: v.kind === "ask" ? v.question : "That proposal does not match your words, so I have not made it. Say which tool, and for which project." };
    const fields: SealedProposal = {
      version: POLICY_VERSION, original: text, context: { replyId: last?.id ?? null, project: last?.project ?? null, tool: last?.tool ?? null },
      executor: v.recipient, project: v.project ?? "", workKind: v.workKind, action: a.type, task: v.task,
      sentText: a.type === "send" ? handOffText(a.to, a.text) : a.note,
    };
    const seal: Seal = { fields, token: mac(fields) };
    return { ...route, seal };
  };
  const paused = (why: Parameters<typeof pausedMessage>[0]): Route => ({ kind: "paused", reason: why.kind, message: pausedMessage(why, deps.local?.modeName() ?? "Normal") });
  const offline = (): Route => paused({ kind: "offline", detail: "" });

  return {
    /** Which way a message goes. The model sees it only after the rules have had their turn. */
    async route(user: SessionUser, chatId: string, text: string): Promise<Route> {
      guard(user);
      const last = lastReply(user, chatId);
      const byRules = ruleRoute(text, last !== null, last?.project ?? null, last?.tool ?? null);
      if (byRules) return sealed(byRules, text, last);
      if (!deps.local) return offline();
      // Too long for a 4,096 token window: a stronger model by proposal, not by guessing and not by trimming the owner's words.
      if (text.length > ozoInputLimit) return sealed(modelRoute(null, text, last !== null, last?.project ?? null, last?.tool ?? null), text, last);
      const r = await deps.local.run(routeMessages(text, routeContext(last)), { format: routeSchema });
      if (!r.ok) return paused(r.why);
      return sealed(modelRoute(parseDecision(r.text), text, last !== null, last?.project ?? null, last?.tool ?? null), text, last);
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
    /**
     * The approval boundary. The page sends back the signed proposal it was shown, and what it is about to send. Nothing starts unless: the signature
     * is ours (so no field was changed), the policy version is current, the chat is in the same state it was proposed in, the owner's original words
     * still judge to the same executor, project and work kind, and the exact tool, action and text match what was sealed.
     */
    approve(user: SessionUser, chatId: string, proposal: { fields: SealedProposal; token: string }, sent: { action: "send" | "forward_last"; to: string | null; text: string }): { ok: true } | { ok: false; message: string } {
      guard(user);
      const f = proposal.fields;
      const a = Buffer.from(mac(f)), b = Buffer.from(proposal.token);
      if (a.length !== b.length || !timingSafeEqual(a, b)) return { ok: false, message: "That proposal was changed after I made it, so nothing was sent. Ask again." };
      if (f.version !== POLICY_VERSION) return { ok: false, message: "My rules have changed since that proposal. Ask again." };
      const last = lastReply(user, chatId);
      if ((last?.id ?? null) !== f.context.replyId || (last?.project ?? null) !== f.context.project || (last?.tool ?? null) !== f.context.tool) return { ok: false, message: "This chat has moved on since I made that proposal. Ask again and approve the new one." };
      const v = judge(f.original, ctxOf(last));
      if (v.kind === "ask") return { ok: false, message: v.question };
      if (v.recipient !== f.executor || (v.project ?? "") !== f.project || v.workKind !== f.workKind || v.task !== f.task) return { ok: false, message: "Your words no longer give the same proposal. Ask again." };
      if (sent.action !== f.action) return { ok: false, message: "That is a different kind of action from the one I proposed. Nothing was sent." };
      if (sent.to === null || toolName(sent.to) !== f.executor) return { ok: false, message: `That would go to a different tool from the one I proposed. Nothing was sent.` };
      if (sent.text.trim() !== f.sentText.trim()) return { ok: false, message: "The text is not the text I proposed. Nothing was sent." };
      return { ok: true };
    },
    cancel(user: SessionUser) { guard(user); deps.local?.cancel(); },
  };
}
export type OzoRouting = ReturnType<typeof createOzoRouting>;
