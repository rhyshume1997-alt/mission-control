import type { DatabaseSync } from "node:sqlite";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { SessionUser } from "./auth.ts";
import { ExecutionRefused, type Executions } from "./workspace-executions.ts";
import type { Relay } from "./workspace-relay.ts";
import { handOffText, type Facts, type Issued, type Route } from "../workspace/ozo-route.ts";
import { judge, POLICY_VERSION, type Executor, type WorkKind } from "../workspace/ozo-policy.ts";
import { parseNamedTool, type RelayTool } from "../workspace/relay.ts";

type Row = Record<string, unknown>;
export type ProposalRecord = {
  id: string; operatorId: string; chatId: string; projectId: string | null; project: string; repo: string | null; profile: "read_only" | "research" | "develop"; creativeOnly: boolean;
  executor: Executor; workKind: WorkKind; action: "send" | "forward_last" | "create_task"; text: string; forwardedExecutionId: string | null; forwardedContent: string | null;
  original: string; context: { replyId: string | null; project: string | null; tool: Executor | null }; policyVersion: string; issuedAt: number; expiresAt: number;
  state: "open" | "used" | "failed"; result: unknown;
};
/** How long a card can be approved. A card left on screen for longer must be asked for again. */
export const proposalLifetimeMs = 10 * 60 * 1000;
export type Approval = { ok: true; duplicate: boolean; result: ApprovalResult } | { ok: false; message: string };
export type ApprovalResult = { action: "send" | "forward_last" | "create_task"; executionId: string | null; taskId: string | null; chatId: string };
const tool = (e: Executor): RelayTool => (e === "claude" ? "claude_code" : (e as RelayTool));
const executorOf = (t: string): Executor => (t === "claude_code" ? "claude" : (t as Executor));
const digest = (s: string) => createHash("sha256").update(s).digest("hex");

/**
 * The Ozo approval boundary. Ozo's own proposals are recorded here, on the server, when they are made. The owner's tap names a proposal by its id
 * and nothing else: the executor, project, access, text and forwarded content all come from the record, never from the request. The record is used
 * at most once (the claim is one atomic update), it expires, and it is judged again against the chat as it is at the tap. A missing, expired,
 * used, other-operator or other-chat proposal is refused, and there is no fallback to the manual hand-off, which stays the owner's own separate path.
 */
export function createOzoApprovals(db: DatabaseSync, deps: {
  executions: Executions; relay: Relay; clock: () => number;
  projectId: (owner: string, name: string) => string | null;
  /** The Ozo conversation of a project (made the first time), so the work lands where the project's work is kept. */
  projectChat: (owner: string, projectId: string) => string;
  /** The last tool reply in a chat, as the router sees it. */
  lastReply: (user: SessionUser, chatId: string) => { id: string; tool: Executor; project: string | null; reply: string } | null;
  /** Reasons a send must not start from a message (for example creative work in the owner's video project, which has its own approval). */
  blocked?: (owner: string, chatId: string, text: string) => string | null;
}) {
  const guard = (user: SessionUser) => { if (user.role !== "operator" || user.preview) throw new ExecutionRefused("Only the owner can approve what Ozo proposes."); };
  const from = (r: Row): ProposalRecord => ({
    id: String(r.id), operatorId: String(r.owner), chatId: String(r.chat_id), projectId: (r.project_id as string) ?? null, project: String(r.project_name), repo: (r.repo as string) ?? null,
    profile: String(r.profile) as ProposalRecord["profile"], creativeOnly: Number(r.creative_only) === 1, executor: String(r.executor) as Executor, workKind: String(r.work_kind) as WorkKind,
    action: String(r.action) as ProposalRecord["action"], text: String(r.text_sent), forwardedExecutionId: (r.forwarded_execution_id as string) ?? null, forwardedContent: (r.forwarded_content as string) ?? null,
    original: String(r.original), context: { replyId: (r.context_reply_id as string) ?? null, project: (r.context_project as string) ?? null, tool: ((r.context_tool as string) ?? null) as Executor | null },
    policyVersion: String(r.policy_version), issuedAt: Number(r.issued_at), expiresAt: Number(r.expires_at), state: String(r.state) as ProposalRecord["state"], result: r.result ? JSON.parse(String(r.result)) : null,
  });
  const find = (owner: string, id: string): ProposalRecord | null => {
    const r = db.prepare("select * from ws_ozo_proposals where id = ? and owner = ?").get(id, owner) as Row | undefined;
    return r ? from(r) : null;
  };
  return {
    /**
     * Record a proposal and give back what the card needs to approve it. Only a proposal that the resolver's judgement of the owner's words confirms is
     * recorded; anything else comes back as a question. A creative prompt is never recorded: that path only prepares a local prompt (see `prepare_prompt`).
     */
    issue(user: SessionUser, chatId: string, text: string, route: Route): Route {
      guard(user);
      if ((route.kind !== "propose" && route.kind !== "stronger") || !route.facts || route.action.type === "manual") return route;
      const facts: Facts = route.facts;
      const last = deps.lastReply(user, chatId);
      const v = judge(text, { hasLastReply: last !== null, lastProject: last?.project ?? null, lastExecutor: last?.tool ?? null });
      const a = route.action;
      const refuse = (question: string): Route => ({ kind: "ask", by: "rules", question });
      if (v.kind !== "ok" || v.recipient !== executorOf(a.to) || v.workKind !== facts.workKind || v.project === null) return refuse(v.kind === "ask" ? v.question : "That proposal does not match your words, so I have not made it. Say which tool, and for which project.");
      const projectId = deps.projectId(user.id, v.project);
      if (!projectId) return refuse(`${v.project} is not set up as a project here yet, so I cannot send work to it.`);
      const action = facts.action === "prepare_prompt" ? null : facts.action;
      if (!action) return route;
      let forwardedExecutionId: string | null = null, forwardedContent: string | null = null, body: string;
      if (a.type === "forward_last") {
        if (!last) return refuse("Which reply do you mean? There is no reply from a tool in this chat yet.");
        if (action === "create_task") return refuse("A task has to say what the work is. Say it in words, not as a reply to carry on.");
        forwardedExecutionId = last.id; forwardedContent = last.reply; body = a.note;
      } else {
        body = action === "create_task" ? a.text : handOffText(a.to, a.text);
        // What a tap would hand over must read back as exactly this tool and this text, or it is not proposed.
        if (action === "send") { const named = parseNamedTool(body); if (!named || named.tool !== a.to || named.objective.trim() !== a.text.trim()) return refuse("I could not word that so it goes to one tool exactly as you wrote it. Say which tool, and what you want it to do."); }
      }
      const issuedAt = deps.clock(), id = `${randomUUID()}${randomBytes(8).toString("hex")}`;
      db.prepare("insert into ws_ozo_proposals (id, owner, chat_id, project_id, project_name, repo, profile, creative_only, executor, work_kind, action, text_sent, forwarded_execution_id, forwarded_content, original, context_reply_id, context_project, context_tool, policy_version, issued_at, expires_at, state) values (?, ?, ?, ?, ?, null, 'read_only', 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open')")
        .run(id, user.id, chatId, projectId, v.project, v.recipient, v.workKind, action, body, forwardedExecutionId, forwardedContent, text, last?.id ?? null, last?.project ?? null, last?.tool ?? null, POLICY_VERSION, issuedAt, issuedAt + proposalLifetimeMs);
      const issued: Issued = { id, expiresAt: issuedAt + proposalLifetimeMs, destinationProjectId: projectId };
      return { ...route, facts, issued };
    },
    get(user: SessionUser, id: string): ProposalRecord | null { guard(user); return find(user.id, id); },
    /**
     * The tap. The proposal id is the only input (the chat id, if given, can only narrow it: a card shown in another chat is refused). The record is
     * claimed once by a single update; a second tap gets the first result back and starts nothing. The new work is built here, from the record.
     */
    approve(user: SessionUser, proposalId: string, shownInChat?: string): Approval {
      guard(user);
      const rec = find(user.id, proposalId);
      if (!rec) return { ok: false, message: "I have no record of that proposal, so nothing was started. Ask again." };
      if (shownInChat !== undefined && shownInChat !== rec.chatId) return { ok: false, message: "That proposal belongs to a different chat, so nothing was started." };
      if (rec.state === "used") return { ok: true, duplicate: true, result: rec.result as ApprovalResult };
      if (rec.state === "failed") return { ok: false, message: "That proposal was already tried and could not be done. Ask again." };
      if (deps.clock() >= rec.expiresAt) return { ok: false, message: "That proposal has expired. Ask again and approve the new one." };
      if (rec.policyVersion !== POLICY_VERSION) return { ok: false, message: "My rules have changed since that proposal. Ask again." };
      const last = deps.lastReply(user, rec.chatId);
      if ((last?.id ?? null) !== rec.context.replyId || (last?.project ?? null) !== rec.context.project || (last?.tool ?? null) !== rec.context.tool) return { ok: false, message: "This chat has moved on since I made that proposal. Ask again and approve the new one." };
      const v = judge(rec.original, { hasLastReply: last !== null, lastProject: last?.project ?? null, lastExecutor: last?.tool ?? null });
      if (v.kind !== "ok" || v.recipient !== rec.executor || v.project !== rec.project || v.workKind !== rec.workKind || v.task !== (rec.action === "create_task")) return { ok: false, message: v.kind === "ask" ? v.question : "Your words no longer give the same proposal. Ask again." };
      if (rec.action === "forward_last" && (!last || last.id !== rec.forwardedExecutionId || digest(last.reply) !== digest(rec.forwardedContent ?? ""))) return { ok: false, message: "The reply I was going to send has changed. Ask again." };
      const target = rec.projectId ? deps.projectChat(user.id, rec.projectId) : rec.chatId;
      if (rec.action === "send") { const why = deps.blocked?.(user.id, target, rec.text); if (why) return { ok: false, message: why }; }
      // The one atomic claim: only a proposal that is still open and unexpired can be taken, and only once.
      const claimed = db.prepare("update ws_ozo_proposals set state = 'used', used_at = ? where id = ? and owner = ? and state = 'open' and expires_at > ?").run(deps.clock(), rec.id, user.id, deps.clock());
      if (Number(claimed.changes) !== 1) { const again = find(user.id, rec.id); return again?.state === "used" ? { ok: true, duplicate: true, result: again.result as ApprovalResult } : { ok: false, message: "That proposal can no longer be approved. Ask again." }; }
      try {
        let result: ApprovalResult;
        if (rec.action === "create_task") {
          const taskId = randomUUID();
          db.prepare("insert into ws_ozo_tasks (id, owner, chat_id, project_id, executor, work_kind, text, proposal_id, state, created_at) values (?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)").run(taskId, user.id, target, rec.projectId, rec.executor, rec.workKind, rec.text, rec.id, deps.clock());
          result = { action: "create_task", executionId: null, taskId, chatId: target };
        } else if (rec.action === "forward_last") {
          const e = deps.relay.forwardLast(user, rec.chatId, { to: tool(rec.executor), note: rec.text });
          result = { action: "forward_last", executionId: e.id, taskId: null, chatId: rec.chatId };
        } else {
          const r = deps.relay.send(user, target, { text: rec.text, repo: rec.repo, profile: rec.profile });
          if (r.kind !== "started") throw new ExecutionRefused("That was not started as one named tool, so nothing ran.");
          result = { action: "send", executionId: r.execution.id, taskId: null, chatId: target };
        }
        db.prepare("update ws_ozo_proposals set result = ? where id = ?").run(JSON.stringify(result), rec.id);
        return { ok: true, duplicate: false, result };
      } catch (e) {
        db.prepare("update ws_ozo_proposals set state = 'failed' where id = ?").run(rec.id);
        return { ok: false, message: e instanceof Error ? e.message : "That could not be done." };
      }
    },
    /** The tasks approved in a chat, newest first. A task is a note: it has no execution. */
    tasks(user: SessionUser, chatId: string) {
      guard(user);
      return (db.prepare("select id, chat_id, project_id, executor, work_kind, text, state, created_at from ws_ozo_tasks where owner = ? and chat_id = ? order by created_at desc, rowid desc limit 100").all(user.id, chatId) as Row[])
        .map((r) => ({ id: String(r.id), chatId: String(r.chat_id), projectId: (r.project_id as string) ?? null, executor: String(r.executor), workKind: String(r.work_kind), text: String(r.text), state: String(r.state), createdAt: Number(r.created_at) }));
    },
  };
}
export type OzoApprovals = ReturnType<typeof createOzoApprovals>;
