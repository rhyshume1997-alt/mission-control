import type { DatabaseSync } from "node:sqlite";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { SessionUser } from "./auth.ts";
import { ExecutionRefused, type Executions } from "./workspace-executions.ts";
import type { Relay } from "./workspace-relay.ts";
import { handOffText, resolveRoute, type Facts, type Issued, type Route, type RouteContext } from "../workspace/ozo-route.ts";
import { capability, judgeNewWork, POLICY_VERSION, type Clarification, type Executor, type NewWork, type WorkKind } from "../workspace/ozo-policy.ts";
import { parseNamedTool, type RelayTool } from "../workspace/relay.ts";

type Row = Record<string, unknown>;
export type ProposalState = "open" | "claimed" | "completed" | "failed" | "uncertain";
export type ProposalRecord = {
  id: string; operatorId: string; chatId: string; projectId: string | null; project: string; repo: string | null; profile: "read_only" | "research" | "develop"; creativeOnly: boolean;
  operation: "delegate" | "note"; source: "route" | "form"; executor: Executor | null; workKind: WorkKind | null; action: "send" | "forward_last" | "create_task"; text: string;
  forwardedExecutionId: string | null; forwardedContent: string | null; original: string; forced: { executor?: Executor; project?: string } | null;
  context: { replyId: string | null; project: string | null; tool: Executor | null; workKind: WorkKind | null }; policyVersion: string; issuedAt: number; expiresAt: number;
  state: ProposalState; result: ApprovalResult | null; executionId: string | null;
};
/** How long a card can be approved. A card left on screen for longer must be asked for again. */
export const proposalLifetimeMs = 10 * 60 * 1000;
export type ApprovalResult = { action: "send" | "forward_last" | "create_task"; executionId: string | null; taskId: string | null; chatId: string };
export type Approval = { ok: true; duplicate: boolean; result: ApprovalResult } | { ok: false; message: string; state?: ProposalState };
export type Fault = "after_claim" | "after_execute";
type Last = { id: string; tool: Executor; project: string | null; reply: string; workKind: WorkKind | null };
const tool = (e: Executor): RelayTool => (e === "claude" ? "claude_code" : (e as RelayTool));
const executorOf = (t: string): Executor => (t === "claude_code" ? "claude" : (t as Executor));
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
/** Over every bound field, so a record edited in one column no longer reads back as the proposal that was made. */
const integrityOf = (r: Omit<ProposalRecord, "state" | "result" | "executionId">): string =>
  sha(JSON.stringify([r.id, r.operatorId, r.chatId, r.projectId, r.project, r.repo, r.profile, r.creativeOnly, r.operation, r.source, r.executor, r.workKind, r.action, r.text, r.forwardedExecutionId, r.forwardedContent, r.original, r.forced, r.context, r.policyVersion, r.issuedAt, r.expiresAt]));

/**
 * The Ozo approval boundary. Ozo's own proposals are recorded here, on the server, when they are made. The owner's tap names a proposal by its id
 * and nothing else: the executor, project, access, text and forwarded content all come from the record, never from the request. The record is
 * claimed at most once (one atomic update), and then moves open, claimed, completed, failed or uncertain. An approval that was interrupted is
 * NEVER repeated: if the work may exist the proposal is uncertain and the owner is told to look. Every stored field is verified at the tap, and the owner's
 * words are resolved again against the chat as it is now. There is no fallback to the manual hand-off, which stays the owner's own separate path.
 */
export function createOzoApprovals(db: DatabaseSync, deps: {
  executions: Executions; relay: Relay; clock: () => number;
  /** Every project of this owner with exactly this name. More or fewer than one is refused: a name is never resolved by taking the first. */
  projectIds: (owner: string, name: string) => string[];
  /** The Ozo conversation of a project (made the first time), so the work lands where the project's work is kept. */
  projectChat: (owner: string, projectId: string) => string;
  /** The project a chat belongs to (an id), or null. */
  chatProject: (owner: string, chatId: string) => string | null;
  lastReply: (user: SessionUser, chatId: string) => Last | null;
  blocked?: (owner: string, chatId: string, text: string) => string | null;
  /** Test hook: throws at one of the two interruption points, as a crash would. */
  fault?: (point: Fault) => void;
}) {
  const guard = (user: SessionUser) => { if (user.role !== "operator" || user.preview) throw new ExecutionRefused("Only the owner can approve what Ozo proposes."); };
  const from = (r: Row): ProposalRecord => ({
    id: String(r.id), operatorId: String(r.owner), chatId: String(r.chat_id), projectId: (r.project_id as string) ?? null, project: String(r.project_name), repo: (r.repo as string) ?? null,
    profile: String(r.profile) as ProposalRecord["profile"], creativeOnly: Number(r.creative_only) === 1, operation: String(r.operation) as ProposalRecord["operation"], source: String(r.source) as ProposalRecord["source"],
    executor: ((r.executor as string) ?? null) as Executor | null, workKind: ((r.work_kind as string) ?? null) as WorkKind | null, action: String(r.action) as ProposalRecord["action"], text: String(r.text_sent),
    forwardedExecutionId: (r.forwarded_execution_id as string) ?? null, forwardedContent: (r.forwarded_content as string) ?? null, original: String(r.original), forced: r.forced ? JSON.parse(String(r.forced)) : null,
    context: { replyId: (r.context_reply_id as string) ?? null, project: (r.context_project as string) ?? null, tool: ((r.context_tool as string) ?? null) as Executor | null, workKind: ((r.context_work_kind as string) ?? null) as WorkKind | null },
    policyVersion: String(r.policy_version), issuedAt: Number(r.issued_at), expiresAt: Number(r.expires_at), state: String(r.state) as ProposalState, result: r.result ? JSON.parse(String(r.result)) : null, executionId: (r.execution_id as string) ?? null,
  });
  const find = (owner: string, id: string): ProposalRecord | null => {
    const r = db.prepare("select * from ws_ozo_proposals where id = ? and owner = ?").get(id, owner) as Row | undefined;
    return r ? from(r) : null;
  };
  const ctxOf = (last: Last | null, forced?: ProposalRecord["forced"]): RouteContext => ({ hasLastReply: last !== null, lastProject: last?.project ?? null, lastExecutor: last?.tool ?? null, lastWorkKind: last?.workKind ?? null, ...(forced ? { forced } : {}) });
  // A process that stopped between the claim and the saved result left proposals claimed. Whether their work exists is not known, so they are uncertain and never repeated.
  db.prepare("update ws_ozo_proposals set state = 'uncertain', finished_at = ? where state = 'claimed'").run(deps.clock());

  const insert = (user: SessionUser, chatId: string, p: Omit<ProposalRecord, "id" | "operatorId" | "chatId" | "state" | "result" | "executionId" | "issuedAt" | "expiresAt" | "policyVersion" | "repo" | "profile" | "creativeOnly">): Issued => {
    const issuedAt = deps.clock(), id = `${randomUUID()}${randomBytes(8).toString("hex")}`;
    const base = { ...p, id, operatorId: user.id, chatId, repo: null, profile: "read_only" as const, creativeOnly: false, policyVersion: POLICY_VERSION, issuedAt, expiresAt: issuedAt + proposalLifetimeMs };
    db.prepare("insert into ws_ozo_proposals (id, owner, chat_id, project_id, project_name, repo, profile, creative_only, operation, source, executor, work_kind, action, text_sent, forwarded_execution_id, forwarded_content, original, forced, context_reply_id, context_project, context_tool, context_work_kind, policy_version, issued_at, expires_at, integrity, state) values (?, ?, ?, ?, ?, null, 'read_only', 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open')")
      .run(id, user.id, chatId, base.projectId, base.project, base.operation, base.source, base.executor, base.workKind, base.action, base.text, base.forwardedExecutionId, base.forwardedContent, base.original, base.forced ? JSON.stringify(base.forced) : null,
        base.context.replyId, base.context.project, base.context.tool, base.context.workKind, POLICY_VERSION, issuedAt, base.expiresAt, integrityOf(base));
    return { id, expiresAt: base.expiresAt, destinationProjectId: base.projectId };
  };
  const refuse = (question: string): Route => ({ kind: "ask", by: "rules", question });
  const recordedIntegrity = (id: string) => (db.prepare("select integrity from ws_ozo_proposals where id = ?").get(id) as Row | undefined)?.integrity;

  /** Verify every stored field against what the server can still see. Returns the reason, or null when the record is sound. */
  const verify = (user: SessionUser, rec: ProposalRecord, last: Last | null): string | null => {
    if (recordedIntegrity(rec.id) !== integrityOf(rec)) return "That proposal was altered after I made it, so nothing was started. Ask again.";
    if (rec.policyVersion !== POLICY_VERSION) return "My rules have changed since that proposal. Ask again.";
    if (rec.repo !== null) return "That proposal carries a repository, which Ozo never sends work to. Ask again.";
    if (rec.profile !== "read_only") return "That proposal does not have read-only access, so nothing was started. Ask again.";
    if (rec.creativeOnly) return "That proposal is marked creative-only, which is not something I start. Ask again.";
    if (!rec.projectId) return "That proposal has no project. Ask again.";
    const ids = deps.projectIds(user.id, rec.project);
    if (ids.length !== 1 || ids[0] !== rec.projectId) return "I cannot match that project to exactly one project any more, so nothing was started. Ask again.";
    if ((last?.id ?? null) !== rec.context.replyId || (last?.project ?? null) !== rec.context.project || (last?.tool ?? null) !== rec.context.tool || (last?.workKind ?? null) !== rec.context.workKind) return "This chat has moved on since I made that proposal. Ask again and approve the new one.";
    if (rec.operation === "note") {
      if (rec.action !== "create_task") return "That note proposal does not describe a note. Ask again.";
    } else {
      if (rec.action !== "send" && rec.action !== "forward_last") return "That proposal's action is not one I start. Ask again.";
      if (!rec.executor || !rec.workKind || capability[rec.executor] !== rec.workKind) return "That proposal's tool does not do that kind of work. Ask again.";
      if (rec.action === "send") { const n = parseNamedTool(rec.text); if (!n || executorOf(n.tool) !== rec.executor) return "That proposal's text does not read back as one tool. Ask again."; }
      if (rec.action === "forward_last") {
        if (!last || last.id !== rec.forwardedExecutionId || sha(last.reply) !== sha(rec.forwardedContent ?? "")) return "The reply I was going to send has changed. Ask again.";
        if (deps.chatProject(user.id, rec.chatId) !== rec.projectId) return "The reply I was going to send belongs to a different project from the one proposed, so nothing was sent. Start the work in that project instead.";
      }
    }
    // The owner's words, resolved again against the chat as it is now, must give the same proposal.
    if (rec.source === "form") {
      const j = judgeNewWork({ project: rec.project, workKind: rec.workKind as NewWork["workKind"], executor: rec.executor as Executor, description: rec.original });
      if (j.kind === "ask") return j.question;
      if (rec.text !== handOffText(tool(rec.executor!), rec.original.trim())) return "That proposal's text no longer matches the form. Ask again.";
      return null;
    }
    const r = resolveRoute(rec.original, ctxOf(last, rec.forced));
    if (r.kind === "ask") return r.question;
    if (r.kind === "paused" || !r.facts) return "Your words no longer give the same proposal. Ask again.";
    const f = r.facts, a = r.action;
    const text = a.type === "note" ? a.text : a.type === "send" ? handOffText(a.to, a.text) : a.type === "forward_last" ? a.note : null;
    if (f.operation !== rec.operation || f.executor !== rec.executor || f.workKind !== rec.workKind || f.destination !== rec.project || (f.action === "create_task" ? "create_task" : f.action) !== rec.action || text !== rec.text) return "Your words no longer give the same proposal. Ask again.";
    return null;
  };

  return {
    /**
     * Record a proposal and give back what the card needs to approve it. Only a proposal the resolver confirms is recorded, and only against exactly one
     * project of that name. A creative prompt is never recorded: that path only prepares a local prompt (\`prepare_prompt\`).
     */
    issue(user: SessionUser, chatId: string, text: string, route: Route, forced?: ProposalRecord["forced"]): Route {
      guard(user);
      if ((route.kind !== "propose" && route.kind !== "stronger") || !route.facts || route.action.type === "manual") return route;
      const f: Facts = route.facts, a = route.action;
      const last = deps.lastReply(user, chatId);
      if (!f.destination) return refuse("Which project is that for?");
      const ids = deps.projectIds(user.id, f.destination);
      if (ids.length !== 1) return refuse(ids.length === 0 ? `${f.destination} is not set up as a project here yet, so I cannot send work to it.` : `There is more than one project called ${f.destination}, so I cannot tell which you mean.`);
      const context = { replyId: last?.id ?? null, project: last?.project ?? null, tool: last?.tool ?? null, workKind: last?.workKind ?? null };
      const common = { projectId: ids[0]!, project: f.destination, source: "route" as const, original: text, forced: forced ?? null, context, forwardedExecutionId: null, forwardedContent: null };
      let issued: Issued;
      if (a.type === "note") issued = insert(user, chatId, { ...common, operation: "note", executor: f.executor, workKind: f.workKind, action: "create_task", text: a.text });
      else if (a.type === "forward_last") {
        if (!last) return refuse("Which reply do you mean? There is no reply from a tool in this chat yet.");
        if (last.project !== f.destination || deps.chatProject(user.id, chatId) !== ids[0]) return refuse("That reply belongs to a different project from the one you named. To send work to another project, say what the work is.");
        issued = insert(user, chatId, { ...common, operation: "delegate", executor: f.executor, workKind: f.workKind, action: "forward_last", text: a.note, forwardedExecutionId: last.id, forwardedContent: last.reply });
      } else {
        const body = handOffText(a.to, a.text), named = parseNamedTool(body);
        if (!named || named.tool !== a.to || named.objective.trim() !== a.text.trim()) return refuse("I could not word that so it goes to one tool exactly as you wrote it. Say which tool, and what you want it to do.");
        issued = insert(user, chatId, { ...common, operation: "delegate", executor: f.executor, workKind: f.workKind, action: "send", text: body });
      }
      return { ...route, issued };
    },
    /** The "New work" form: a project, a kind of work, a compatible tool and a description, validated on the server and recorded like any other proposal. */
    newWork(user: SessionUser, chatId: string, w: NewWork): Route {
      guard(user);
      const j = judgeNewWork(w);
      if (j.kind === "ask") return refuse(j.question);
      const ids = deps.projectIds(user.id, w.project);
      if (ids.length !== 1) return refuse(`${w.project} is not set up as exactly one project here, so I cannot send work to it.`);
      const last = deps.lastReply(user, chatId);
      const description = w.description.trim();
      const issued = insert(user, chatId, { projectId: ids[0]!, project: w.project, source: "form", original: description, forced: null, forwardedExecutionId: null, forwardedContent: null, operation: "delegate", executor: w.executor, workKind: w.workKind, action: "send", text: handOffText(tool(w.executor), description), context: { replyId: last?.id ?? null, project: last?.project ?? null, tool: last?.tool ?? null, workKind: last?.workKind ?? null } });
      const action = { type: "send" as const, to: tool(w.executor), text: description };
      return { kind: "propose", by: "keywords", project: w.project, summary: `Ask ${w.executor}: "${description}"`, action, facts: { operation: "delegate", executor: w.executor, workKind: w.workKind, destination: w.project, profile: "read_only", action: "send" }, issued };
    },
    get(user: SessionUser, id: string): ProposalRecord | null { guard(user); return find(user.id, id); },
    /**
     * The tap. The proposal id is the only input (the chat id, if given, can only narrow it). The record is claimed once by a single update. Work is created
     * from the record, and the result is saved with it; a note is created and recorded in one transaction. An unfinished earlier approval is never repeated.
     */
    approve(user: SessionUser, proposalId: string, shownInChat?: string): Approval {
      guard(user);
      const rec = find(user.id, proposalId);
      if (!rec) return { ok: false, message: "I have no record of that proposal, so nothing was started. Ask again." };
      if (shownInChat !== undefined && shownInChat !== rec.chatId) return { ok: false, message: "That proposal belongs to a different chat, so nothing was started." };
      if (rec.state === "completed") return rec.result ? { ok: true, duplicate: true, result: rec.result } : { ok: false, state: "uncertain", message: "That proposal is marked done but I have no result for it, so I will not repeat it. Check the conversation." };
      if (rec.state === "claimed") { db.prepare("update ws_ozo_proposals set state = 'uncertain', finished_at = ? where id = ? and state = 'claimed'").run(deps.clock(), rec.id); return { ok: false, state: "uncertain", message: "An earlier approval of that proposal did not finish. It may already have started, so I will not repeat it. Check the conversation." }; }
      if (rec.state === "uncertain") return { ok: false, state: "uncertain", message: "An earlier approval of that proposal did not finish. It may already have started, so I will not repeat it. Check the conversation." };
      if (rec.state === "failed") return { ok: false, state: "failed", message: "That proposal was already tried and could not be done. Ask again." };
      if (deps.clock() >= rec.expiresAt) return { ok: false, message: "That proposal has expired. Ask again and approve the new one." };
      const last = deps.lastReply(user, rec.chatId);
      const why = verify(user, rec, last);
      if (why) return { ok: false, message: why };
      const target = deps.projectChat(user.id, rec.projectId!);
      if (rec.action === "send") { const b = deps.blocked?.(user.id, target, rec.text); if (b) return { ok: false, message: b }; }
      // The one atomic claim: only a proposal that is still open and unexpired can be taken, and only once.
      const claimed = db.prepare("update ws_ozo_proposals set state = 'claimed', claimed_at = ? where id = ? and owner = ? and state = 'open' and expires_at > ?").run(deps.clock(), rec.id, user.id, deps.clock());
      if (Number(claimed.changes) !== 1) { const again = find(user.id, rec.id); return again?.state === "completed" && again.result ? { ok: true, duplicate: true, result: again.result } : { ok: false, message: "That proposal can no longer be approved. Ask again." }; }
      deps.fault?.("after_claim");
      let result: ApprovalResult;
      if (rec.action === "create_task") {
        // A note is a row: it is created and the proposal completed in one transaction, so there is no state in between.
        db.exec("begin immediate");
        try {
          const taskId = randomUUID();
          result = { action: "create_task", executionId: null, taskId, chatId: target };
          db.prepare("insert into ws_ozo_tasks (id, owner, chat_id, project_id, executor, work_kind, text, proposal_id, state, created_at) values (?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)").run(taskId, user.id, target, rec.projectId, rec.executor, rec.workKind, rec.text, rec.id, deps.clock());
          db.prepare("update ws_ozo_proposals set state = 'completed', result = ?, finished_at = ? where id = ? and state = 'claimed'").run(JSON.stringify(result), deps.clock(), rec.id);
          db.exec("commit");
        } catch (e) { db.exec("rollback"); db.prepare("update ws_ozo_proposals set state = 'failed', finished_at = ? where id = ?").run(deps.clock(), rec.id); return { ok: false, state: "failed", message: e instanceof Error ? e.message : "That note was not saved." }; }
        return { ok: true, duplicate: false, result };
      }
      let executionId: string;
      try {
        if (rec.action === "forward_last") {
          const e = deps.relay.forward(user, rec.forwardedExecutionId!, { to: tool(rec.executor!), note: rec.text, profile: "read_only" });
          executionId = e.id;
          result = { action: "forward_last", executionId, taskId: null, chatId: rec.chatId };
        } else {
          const r = deps.relay.send(user, target, { text: rec.text, repo: null, profile: "read_only" });
          if (r.kind !== "started") { db.prepare("update ws_ozo_proposals set state = 'failed', finished_at = ? where id = ?").run(deps.clock(), rec.id); return { ok: false, state: "failed", message: "That was not started as one named tool, so nothing ran." }; }
          executionId = r.execution.id;
          result = { action: "send", executionId, taskId: null, chatId: target };
        }
      } catch (e) {
        // A refusal from the relay happens before anything is created: failed. Anything else leaves it unknown: uncertain, never retried.
        const known = e instanceof ExecutionRefused;
        db.prepare("update ws_ozo_proposals set state = ?, finished_at = ? where id = ?").run(known ? "failed" : "uncertain", deps.clock(), rec.id);
        return { ok: false, state: known ? "failed" : "uncertain", message: e instanceof Error ? e.message : "That could not be done." };
      }
      deps.fault?.("after_execute");
      db.prepare("update ws_ozo_proposals set state = 'completed', result = ?, execution_id = ?, finished_at = ? where id = ? and state = 'claimed'").run(JSON.stringify(result), executionId, deps.clock(), rec.id);
      return { ok: true, duplicate: false, result };
    },
    /** Record a question and its valid options, so the pick is checked against the record. */
    recordClarification(user: SessionUser, chatId: string, original: string, c: Clarification): string {
      guard(user);
      const last = deps.lastReply(user, chatId), id = `${randomUUID()}${randomBytes(6).toString("hex")}`, t = deps.clock();
      db.prepare("insert into ws_ozo_clarifications (id, owner, chat_id, original, missing, options, context_reply_id, context_project, context_tool, context_work_kind, issued_at, expires_at, state) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open')")
        .run(id, user.id, chatId, original, c.missing, JSON.stringify(c.options), last?.id ?? null, last?.project ?? null, last?.tool ?? null, last?.workKind ?? null, t, t + proposalLifetimeMs);
      return id;
    },
    /** A pick from a recorded question: valid only once, only for an option on the record, only while the chat is as it was. The result feeds the resolver as a pick, never as words. */
    takeClarification(user: SessionUser, id: string, value: string): { ok: true; chatId: string; original: string; forced: { executor?: Executor; project?: string } } | { ok: false; message: string } {
      guard(user);
      const r = db.prepare("select * from ws_ozo_clarifications where id = ? and owner = ?").get(id, user.id) as Row | undefined;
      if (!r) return { ok: false, message: "I have no record of that question. Ask again." };
      if (String(r.state) !== "open" || deps.clock() >= Number(r.expires_at)) return { ok: false, message: "That question has expired or was already answered. Ask again." };
      const options = JSON.parse(String(r.options)) as Array<{ value: string }>;
      if (!options.some((o) => o.value === value)) return { ok: false, message: "That is not one of the options I offered." };
      const chatId = String(r.chat_id), last = deps.lastReply(user, chatId);
      if ((last?.id ?? null) !== ((r.context_reply_id as string) ?? null) || (last?.tool ?? null) !== ((r.context_tool as string) ?? null)) return { ok: false, message: "This chat has moved on since I asked. Ask again." };
      const used = db.prepare("update ws_ozo_clarifications set state = 'used' where id = ? and state = 'open'").run(id);
      if (Number(used.changes) !== 1) return { ok: false, message: "That question was already answered." };
      const missing = String(r.missing);
      return { ok: true, chatId, original: String(r.original), forced: missing === "project" ? { project: value } : { executor: value as Executor } };
    },
    /** The notes approved in a chat, newest first. A note has no execution. */
    tasks(user: SessionUser, chatId: string) {
      guard(user);
      return (db.prepare("select id, chat_id, project_id, executor, work_kind, text, state, created_at from ws_ozo_tasks where owner = ? and chat_id = ? order by created_at desc, rowid desc limit 100").all(user.id, chatId) as Row[])
        .map((r) => ({ id: String(r.id), chatId: String(r.chat_id), projectId: (r.project_id as string) ?? null, executor: (r.executor as string) ?? null, workKind: (r.work_kind as string) ?? null, text: String(r.text), state: String(r.state), createdAt: Number(r.created_at) }));
    },
    /** The verified kind of work of an Ozo-approved execution, or null when this execution did not come from an approved delegation. */
    verifiedKind(owner: string, executionId: string): WorkKind | null {
      const r = db.prepare("select work_kind from ws_ozo_proposals where owner = ? and execution_id = ? and state = 'completed' and operation = 'delegate'").get(owner, executionId) as Row | undefined;
      return r?.work_kind ? (String(r.work_kind) as WorkKind) : null;
    },
  };
}
export type OzoApprovals = ReturnType<typeof createOzoApprovals>;
