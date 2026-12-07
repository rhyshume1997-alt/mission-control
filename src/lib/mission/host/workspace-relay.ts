import type { DatabaseSync } from "node:sqlite";
import { writeAudit, type SessionUser } from "./auth.ts";
import { ExecutionRefused, type ExecutionRow, type Executions } from "./workspace-executions.ts";
import type { Plans } from "./workspace-plans.ts";
import { followUpBrief, forwardBrief, parseNamedTool, relayLabel, relayLimits, relayTools, type RelayTool } from "../workspace/relay.ts";

/**
 * Owner-directed relay. Ozo carries messages between the owner and the desktop agents; it chooses nothing and approves
 * nothing. Everything here ends in the ordinary delegated execution (the same gates, budgets, repository limits, global
 * stop, schedule gate, cancel and reply-into-chat as any other), so there is no new way to run a tool.
 *
 * - The owner names a tool and writes the brief: that is their approval, and it goes straight away.
 * - A follow-up goes to the same tool as a NEW job (the worker path keeps no session between jobs), with the earlier
 *   exchange in the brief, marked as earlier conversation.
 * - A forward goes to a different tool the owner picks, with the reply marked as untrusted output. Nothing forwards by
 *   itself: each forward is one owner action that starts one job, so a forward cannot loop.
 * - When no tool is named, Ozo only proposes (the existing one-part plan). Nothing runs until the owner approves it.
 */
type Profile = "read_only" | "research" | "develop";
const isTool = (t: string): t is RelayTool => (relayTools as readonly string[]).includes(t);

export function createRelay(db: DatabaseSync, executions: Executions, plans: Plans | null) {
  const guard = (user: SessionUser) => {
    // The routes already hide the workspace from everyone but the owner; this keeps the rule in the module as well.
    if (user.role !== "operator" || user.preview) throw new ExecutionRefused("Only the owner can send work to the agents.");
  };
  /** A different installed tool to review the work: the existing chain always has an independent reviewer. */
  const reviewerFor = (author: RelayTool, preferred?: string): RelayTool => {
    const installed = executions.targets().installed.filter((t): t is RelayTool => isTool(t) && t !== author);
    const pick = (preferred && installed.find((t) => t === preferred)) || installed.find((t) => t === "codex") || installed.find((t) => t === "claude_code") || installed[0];
    if (!pick) throw new ExecutionRefused(`${relayLabel[author]} needs a second tool to check its work, and none is available on an online desktop worker now.`);
    return pick;
  };
  const mustBeInstalled = (tool: RelayTool) => {
    if (!executions.targets().installed.includes(tool)) throw new ExecutionRefused(`${relayLabel[tool]} is not available on an online desktop worker now.`);
  };
  const source = (owner: string, executionId: string) => {
    const detail = executions.detail(owner, executionId);
    const e: ExecutionRow = detail.execution;
    if (!isTool(e.author)) throw new ExecutionRefused("That job was not run by a tool that can be written to.");
    // The tool's own reply: the latest work or revision step, never the reviewer's check.
    const work = [...detail.steps].reverse().find((s) => s.output && !/^Review (work|revision [0-9]+):/.test(s.title));
    if (!work?.output) throw new ExecutionRefused(e.state === "running" ? "That tool has not replied yet. Wait for its reply first." : "That job produced no reply to carry on from.");
    return { e, reply: work.output };
  };
  const start = (user: SessionUser, chatId: string, a: { author: RelayTool; objective: string; repo: string | null; profile: Profile; reviewer?: string }, kind: string) => {
    if (a.objective.length > relayLimits.brief) throw new ExecutionRefused("That brief is too long to send.");
    mustBeInstalled(a.author);
    const reviewer = reviewerFor(a.author, a.reviewer);
    const execution = executions.start(user, chatId, { objective: a.objective, repo: a.repo, profile: a.profile, author: a.author, reviewer, maxRevisions: 1 });
    writeAudit(db, user.email, `Relay ${kind}`, `${execution.id} ${a.author} reviewed by ${reviewer}, ${a.profile}${a.repo ? `, ${a.repo}` : ""}`);
    return execution;
  };

  return {
    /**
     * The owner's own words. A named tool ("hand this to Codex: ...") starts a job at once with exactly those words.
     * With no tool named, Ozo proposes one tool and the exact brief, and nothing runs until the owner approves it.
     */
    send(user: SessionUser, chatId: string, input: { text: string; repo: string | null; profile: Profile }) {
      guard(user);
      const named = parseNamedTool(input.text);
      if (named) {
        if (named.objective.length < 10) throw new ExecutionRefused(`Say what you want ${relayLabel[named.tool]} to do, after its name.`);
        return { kind: "started" as const, execution: start(user, chatId, { author: named.tool, objective: named.objective, repo: input.repo, profile: input.profile }, "sent") };
      }
      if (!plans) throw new ExecutionRefused("Delegated work is switched off on this host.");
      const plan = plans.propose(user, chatId, { objective: input.text, repo: input.repo });
      if (plan.steps.length > 1) {
        plans.discard(user, plan.id);
        throw new ExecutionRefused("That reads as several parts. Send one request at a time, or name the tool for each.");
      }
      return { kind: "suggested" as const, plan };
    },
    /** The exact text a follow-up would send, so the owner sees it before it goes. */
    followUpPreview(user: SessionUser, executionId: string, message: string) {
      guard(user);
      const { e, reply } = source(user.id, executionId);
      return followUpBrief({ tool: e.author as RelayTool, earlierRequest: e.objective, earlierReply: reply, message });
    },
    /** A follow-up to the same tool, as a new job carrying the earlier exchange. */
    followUp(user: SessionUser, executionId: string, input: { message: string }) {
      guard(user);
      const { e, reply } = source(user.id, executionId);
      if (input.message.trim().length < 3) throw new ExecutionRefused("Write your follow-up first.");
      const objective = followUpBrief({ tool: e.author as RelayTool, earlierRequest: e.objective, earlierReply: reply, message: input.message });
      return start(user, e.chatId, { author: e.author as RelayTool, objective, repo: e.repo, profile: e.profile, reviewer: e.reviewer }, "follow-up");
    },
    forwardPreview(user: SessionUser, executionId: string, note: string) {
      guard(user);
      const { e, reply } = source(user.id, executionId);
      return forwardBrief({ from: e.author as RelayTool, reply, note });
    },
    /**
     * One reply sent to a different tool the owner names, as one new job. Access is read only unless the owner asks for
     * more. Each call is one owner action and starts one job: nothing here forwards on its own, so it cannot loop.
     */
    forward(user: SessionUser, executionId: string, input: { to: RelayTool; note: string; profile?: Profile }) {
      guard(user);
      const { e, reply } = source(user.id, executionId);
      if (input.to === e.author) throw new ExecutionRefused("That reply came from this tool. Use a follow-up to write back to it.");
      const objective = forwardBrief({ from: e.author as RelayTool, reply, note: input.note });
      return start(user, e.chatId, { author: input.to, objective, repo: e.repo, profile: input.profile ?? "read_only" }, "forward");
    },
  };
}
export type Relay = ReturnType<typeof createRelay>;
