import type { DatabaseSync } from "node:sqlite";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { SessionUser } from "./auth.ts";
import { DelegationGateClosed } from "./agents-store.ts";
import { ExecutionRefused, type Executions } from "./workspace-executions.ts";
import type { Relay } from "./workspace-relay.ts";
import { handOffText } from "../workspace/ozo-route.ts";
import { capability, judgeNewWork, label, POLICY_VERSION, screenDescription, type Executor, type WorkKind } from "../workspace/ozo-policy.ts";
import { parseNamedTool, type RelayTool } from "../workspace/relay.ts";
import { ozoRetentionDays, purgeOzoRecords } from "./ozo-retention.ts";

type Row = Record<string, unknown>;
export type ProposalState = "open" | "claimed" | "completed" | "failed" | "uncertain";
export type ProposalRecord = {
  id: string; operatorId: string; chatId: string; projectId: string | null; project: string; repo: string | null; profile: "read_only" | "research" | "develop"; creativeOnly: boolean;
  operation: "delegate" | "note"; source: "route" | "form"; executor: Executor | null; workKind: WorkKind | null; action: "send" | "forward_last" | "create_task"; text: string;
  forwardedExecutionId: string | null; forwardedContent: string | null; original: string; forced: { executor?: Executor; project?: string } | null;
  context: { replyId: string | null; project: string | null; tool: Executor | null; workKind: WorkKind | null }; policyVersion: string; issuedAt: number; expiresAt: number;
  state: ProposalState; result: ApprovalResult | null; executionId: string | null;
};
/**
 * The structured form a submission arrives as (v9). Free text never becomes this by itself: only the owner's own submit of the form, whatever its fields held,
 * is judged here from its fields alone. `access` can only be "read_only"; there is no field for a repository, a profile or an approval.
 */
export type Submission =
  | { operation: "work"; chatId: string; project: string; workKind: Exclude<WorkKind, "creative_asset">; executor: Executor; description: string; access: "read_only"; forwardedExecutionId?: string | null }
  | { operation: "note"; chatId: string; project: string; description: string; access: "read_only" };
/** What the owner sees of a forwarded reply before approving: where it came from, where it goes, and the reply itself (cut to a preview). */
export type ForwardPreview = { sourceExecutor: Executor | null; sourceProject: string | null; destinationProject: string; preview: string; truncated: boolean; /** The whole reply that will be sent, for the expandable view. */ full: string };
export const previewLimit = 1500;
export const previewOf = (reply: string): { preview: string; truncated: boolean; full: string } => ({ preview: reply.length > previewLimit ? reply.slice(0, previewLimit) : reply, truncated: reply.length > previewLimit, full: reply });
export type Submitted = { ok: true; proposal: { forward?: ForwardPreview; id: string; expiresAt: number; project: string; projectId: string; operation: "delegate" | "note"; executor: Executor | null; workKind: WorkKind | null; action: "send" | "forward_last" | "create_task"; text: string; access: "read_only"; summary: string } } | { ok: false; message: string; unavailable?: boolean };
/** The exact words an executor is given for one kind of work. Read-only code work is "prepare suggested changes": nothing is implemented or edited. */
export const workText = (executor: Executor, workKind: WorkKind, description: string): string =>
  handOffText(tool(executor), workKind === "code_change" ? `Prepare suggested changes only, without editing anything: ${description.trim()}` : description.trim());
const SENDABLE: readonly string[] = ["claude", "codex", "gemini", "grok"];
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
  /** Whether this chat exists and belongs to this owner. */
  chatKnown: (owner: string, chatId: string) => boolean;
  /** Whether this chat is private to the owner's computer (local only). Nothing from it is ever handed to a tool or saved into a project. */
  chatPrivate: (owner: string, chatId: string) => boolean;
  /** The project an Ozo-approved execution was made for, as the approval recorded it. Moving a chat later never changes it. */
  retentionDays?: number;
  /** The project a chat belongs to (an id), or null. */
  chatProject: (owner: string, chatId: string) => string | null;
  lastReply: (user: SessionUser, chatId: string) => Last | null;
  blocked?: (owner: string, chatId: string, text: string) => string | null;
  /** Containment clearance (delegation-clearance.ts is the one table): why this tool may not be given work, or null when it may. */
  restricted: (executor: Executor) => string | null;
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
  /** The execution that carries this approval's id, if one was ever written. This is the durable link: it is written in the same statement as the execution row. */
  const linkedExecution = (id: string): { id: string; chatId: string } | null => {
    const r = db.prepare("select id, chat_id from ws_executions where ozo_proposal = ?").get(id) as Row | undefined;
    return r ? { id: String(r.id), chatId: String(r.chat_id) } : null;
  };
  /**
   * An approval that was claimed (or left uncertain) may already have its work. The persisted execution row is the evidence: if it carries this approval's id the approval is
   * completed with that execution, and nothing is started. Otherwise nothing proves the work exists, and the approval stays uncertain. It is never retried either way.
   */
  const reconcile = (rec: ProposalRecord): ApprovalResult | null => {
    if (rec.state !== "claimed" && rec.state !== "uncertain") return null;
    if (rec.action === "create_task") return null;
    const e = linkedExecution(rec.id);
    if (!e) return null;
    const result: ApprovalResult = { action: rec.action, executionId: e.id, taskId: null, chatId: e.chatId };
    db.prepare("update ws_ozo_proposals set state = 'completed', result = ?, execution_id = ?, finished_at = coalesce(finished_at, ?) where id = ? and state in ('claimed', 'uncertain')").run(JSON.stringify(result), e.id, deps.clock(), rec.id);
    return result;
  };
  // A process that stopped between the claim and the saved result left approvals claimed. The persisted execution rows say which of them started work: those are completed
  // with their execution, and the rest are uncertain. Nothing is ever started again.
  for (const r of db.prepare("select * from ws_ozo_proposals where state = 'claimed'").all() as Row[]) {
    const rec = from(r);
    if (!reconcile(rec)) db.prepare("update ws_ozo_proposals set state = 'uncertain', finished_at = ? where id = ? and state = 'claimed'").run(deps.clock(), rec.id);
  }
  for (const r of db.prepare("select * from ws_ozo_proposals where state = 'uncertain' and execution_id is null and action != 'create_task'").all() as Row[]) reconcile(from(r));
  let lastPurge = deps.clock();
  purgeOzoRecords(db, deps.clock(), deps.retentionDays ?? ozoRetentionDays);
  /** Retention also runs once a day while the host stays up (on the next submission), not only at start-up. */
  const purgeDaily = () => { const t = deps.clock(); if (t - lastPurge >= 24 * 3600 * 1000) { lastPurge = t; purgeOzoRecords(db, t, deps.retentionDays ?? ozoRetentionDays); } };

  const insert = (user: SessionUser, chatId: string, p: Omit<ProposalRecord, "id" | "operatorId" | "chatId" | "state" | "result" | "executionId" | "issuedAt" | "expiresAt" | "policyVersion" | "repo" | "profile" | "creativeOnly">): { id: string; expiresAt: number } => {
    const issuedAt = deps.clock(), id = `${randomUUID()}${randomBytes(8).toString("hex")}`;
    const base = { ...p, id, operatorId: user.id, chatId, repo: null, profile: "read_only" as const, creativeOnly: false, policyVersion: POLICY_VERSION, issuedAt, expiresAt: issuedAt + proposalLifetimeMs };
    db.prepare("insert into ws_ozo_proposals (id, owner, chat_id, project_id, project_name, repo, profile, creative_only, operation, source, executor, work_kind, action, text_sent, forwarded_execution_id, forwarded_content, original, forced, context_reply_id, context_project, context_tool, context_work_kind, policy_version, issued_at, expires_at, integrity, state) values (?, ?, ?, ?, ?, null, 'read_only', 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open')")
      .run(id, user.id, chatId, base.projectId, base.project, base.operation, base.source, base.executor, base.workKind, base.action, base.text, base.forwardedExecutionId, base.forwardedContent, base.original, base.forced ? JSON.stringify(base.forced) : null,
        base.context.replyId, base.context.project, base.context.tool, base.context.workKind, POLICY_VERSION, issuedAt, base.expiresAt, integrityOf(base));
    return { id, expiresAt: base.expiresAt };
  };
  const recordedIntegrity = (id: string) => (db.prepare("select integrity from ws_ozo_proposals where id = ?").get(id) as Row | undefined)?.integrity;

  /** Verify every stored field against what the server can still see. Returns the reason, or null when the record is sound. */
  const verify = (user: SessionUser, rec: ProposalRecord, last: Last | null): string | null => {
    if (recordedIntegrity(rec.id) !== integrityOf(rec)) return "That proposal was altered after I made it, so nothing was started. Ask again.";
    if (rec.policyVersion !== POLICY_VERSION) return "My rules have changed since that proposal. Ask again.";
    if (deps.chatPrivate(user.id, rec.chatId)) return "That conversation is private to your computer, so nothing from it can be handed to a tool. Start a normal chat.";
    if (rec.repo !== null) return "That proposal carries a repository, which Ozo never sends work to. Ask again.";
    if (rec.profile !== "read_only") return "That proposal does not have read-only access, so nothing was started. Ask again.";
    if (rec.creativeOnly) return "That proposal is marked creative-only, which is not something I start. Ask again.";
    if (!rec.projectId) return "That proposal has no project. Ask again.";
    const ids = deps.projectIds(user.id, rec.project);
    if (ids.length !== 1 || ids[0] !== rec.projectId) return "I cannot match that project to exactly one project any more, so nothing was started. Ask again.";
    if ((last?.id ?? null) !== rec.context.replyId || (last?.project ?? null) !== rec.context.project || (last?.tool ?? null) !== rec.context.tool || (last?.workKind ?? null) !== rec.context.workKind) return "This chat has moved on since I made that proposal. Ask again and approve the new one.";
    if (rec.operation === "note") {
      if (rec.action !== "create_task") return "That note proposal does not describe a note. Ask again.";
      if (rec.text.trim().length < 3 || rec.text !== rec.original) return "That note no longer matches the form. Ask again.";
      const n = screenDescription(rec.text);
      return n.kind === "ask" ? n.question : null;
    }
    if (rec.action !== "send" && rec.action !== "forward_last") return "That proposal's action is not one I start. Ask again.";
    if (!rec.executor || !SENDABLE.includes(rec.executor) || !rec.workKind || capability[rec.executor] !== rec.workKind) return "That proposal's tool does not do that kind of work. Ask again.";
    // Containment: a tool that has not passed verification is never started, whatever the record says. Never swapped for another tool.
    const held = deps.restricted(rec.executor);
    if (held) return held;
    if (rec.source !== "form") return "That proposal was not made from the form. Ask again.";
    if (rec.action === "send") {
      const n = parseNamedTool(rec.text);
      if (!n || executorOf(n.tool) !== rec.executor) return "That proposal's text does not read back as one tool. Ask again.";
      // The description is untrusted text: the same refusals as free text apply again at the tap.
      const j = judgeNewWork({ project: rec.project, workKind: rec.workKind as Exclude<WorkKind, "creative_asset">, executor: rec.executor, description: rec.original });
      if (j.kind === "ask") return j.question;
      if (rec.text !== workText(rec.executor, rec.workKind, rec.original)) return "That proposal's text no longer matches the form. Ask again.";
      return null;
    }
    if (!last || last.id !== rec.forwardedExecutionId || sha(last.reply) !== sha(rec.forwardedContent ?? "")) return "The reply I was going to send has changed. Ask again.";
    if (deps.chatProject(user.id, rec.chatId) !== rec.projectId) return "The reply I was going to send belongs to a different project from the one proposed, so nothing was sent. Start the work in that project instead.";
    if (rec.text !== rec.original) return "That proposal's note no longer matches the form. Ask again.";
    if (rec.text.trim()) { const n = screenDescription(rec.text); if (n.kind === "ask") return n.question; }
    return null;
  };

  return {
    /**
     * The ONLY way a proposal comes into being: the owner's explicit submission of the structured form. Everything is judged from the fields, never from wording:
     * exactly one project of that name, read-only access, a tool that does that kind of work and has passed containment verification, a description that passes
     * every refusal (it is untrusted text), and for a forwarded reply the reply that is still the latest in this project's chat. The record it writes is
     * immutable (an integrity value covers every field), expires, and can be approved once. A submission starts nothing.
     */
    submit(user: SessionUser, s: Submission): Submitted {
      purgeDaily();
      guard(user);
      const no = (message: string, unavailable = false): Submitted => ({ ok: false, message, ...(unavailable ? { unavailable } : {}) });
      if ((s as { access?: string }).access !== "read_only") return no("Access can only be read only.");
      const ids = deps.projectIds(user.id, s.project);
      if (ids.length !== 1) return no(ids.length === 0 ? `${s.project} is not set up as a project here yet, so I cannot send work to it.` : `There is more than one project called ${s.project}, so I cannot tell which you mean.`);
      const projectId = ids[0]!;
      if (!deps.chatKnown(user.id, s.chatId)) return no("That chat is not available.");
      if (deps.chatPrivate(user.id, s.chatId)) return no("That conversation is private to your computer, so nothing from it can be handed to a tool or saved into a project. Start a normal chat.");
      const last = deps.lastReply(user, s.chatId);
      const context = { replyId: last?.id ?? null, project: last?.project ?? null, tool: last?.tool ?? null, workKind: last?.workKind ?? null };
      const common = { projectId, project: s.project, source: "form" as const, forced: null, context };
      if (s.operation === "note") {
        const text = s.description.trim();
        if (text.length < 3) return no("Say what the note is, in a few words.");
        const n = screenDescription(text);
        if (n.kind === "ask") return no(n.question);
        const rec = insert(user, s.chatId, { ...common, original: text, forwardedExecutionId: null, forwardedContent: null, operation: "note", executor: null, workKind: null, action: "create_task", text });
        return { ok: true, proposal: { id: rec.id, expiresAt: rec.expiresAt, project: s.project, projectId, operation: "note", executor: null, workKind: null, action: "create_task", text, access: "read_only", summary: `Save a note for ${s.project}: "${text}". Nothing is started and no reminder is scheduled.` } };
      }
      if (!SENDABLE.includes(s.executor)) return no("Pick one of Claude Code, Codex, Gemini or Grok.");
      const held = deps.restricted(s.executor);
      if (held) return no(`Submission unavailable: ${held}`, true);
      const description = s.description.trim();
      const j = judgeNewWork({ project: s.project, workKind: s.workKind, executor: s.executor, description });
      if (s.forwardedExecutionId) {
        if (j.kind === "ask" && description.length > 0 && j.why !== "description too short") return no(j.question);
        if (!last || last.id !== s.forwardedExecutionId) return no("The reply you meant is no longer the latest in this chat. Ask again.");
        if (last.project !== s.project || deps.chatProject(user.id, s.chatId) !== projectId) return no("That reply belongs to a different project from the one you named. To send work to another project, say what the work is.");
        if (capability[s.executor] !== s.workKind) return no(`${label(s.executor)} does not do that kind of work here. Pick a tool that does.`);
        if (description) { const n = screenDescription(description); if (n.kind === "ask") return no(n.question); }
        const rec = insert(user, s.chatId, { ...common, original: description, forwardedExecutionId: last.id, forwardedContent: last.reply, operation: "delegate", executor: s.executor, workKind: s.workKind, action: "forward_last", text: description });
        return { ok: true, proposal: { forward: { sourceExecutor: last.tool, sourceProject: last.project, destinationProject: s.project, ...previewOf(last.reply) }, id: rec.id, expiresAt: rec.expiresAt, project: s.project, projectId, operation: "delegate", executor: s.executor, workKind: s.workKind, action: "forward_last", text: description, access: "read_only", summary: `Send the last reply to ${label(s.executor)} (${s.workKind === "code_change" ? "prepare suggested changes" : s.workKind.replace("_", " ")}, read only)${description ? `, with your note: "${description}"` : ""}.` } };
      }
      if (j.kind === "ask") return no(j.question);
      const text = workText(s.executor, s.workKind, description), named = parseNamedTool(text);
      if (!named || executorOf(named.tool) !== s.executor) return no("I could not word that so it goes to one tool exactly as you wrote it. Check the description.");
      const rec = insert(user, s.chatId, { ...common, original: description, forwardedExecutionId: null, forwardedContent: null, operation: "delegate", executor: s.executor, workKind: s.workKind, action: "send", text });
      return { ok: true, proposal: { id: rec.id, expiresAt: rec.expiresAt, project: s.project, projectId, operation: "delegate", executor: s.executor, workKind: s.workKind, action: "send", text, access: "read_only", summary: `Ask ${label(s.executor)} (${s.workKind === "code_change" ? "prepare suggested changes" : s.workKind.replace("_", " ")}, read only) for ${s.project}: "${description}"` } };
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
      if (rec.state === "claimed" || rec.state === "uncertain") { const found = reconcile(rec); if (found) return { ok: true, duplicate: true, result: found }; }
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
          const e = deps.relay.forward(user, rec.forwardedExecutionId!, { to: tool(rec.executor!), note: rec.text, profile: "read_only" }, { ozoProposal: rec.id });
          executionId = e.id;
          result = { action: "forward_last", executionId, taskId: null, chatId: rec.chatId };
        } else {
          const r = deps.relay.send(user, target, { text: rec.text, repo: null, profile: "read_only" }, { ozoProposal: rec.id });
          if (r.kind !== "started") { db.prepare("update ws_ozo_proposals set state = 'failed', finished_at = ? where id = ?").run(deps.clock(), rec.id); return { ok: false, state: "failed", message: "That was not started as one named tool, so nothing ran." }; }
          executionId = r.execution.id;
          result = { action: "send", executionId, taskId: null, chatId: target };
        }
      } catch (e) {
        // Only a known refusal before task creation is a clean failure. An unknown outcome is never retried.
        const gateClosed = e instanceof DelegationGateClosed;
        const state = gateClosed || e instanceof ExecutionRefused ? "failed" : "uncertain";
        const message = gateClosed ? "The agents scheduling gate is closed, so no task was created."
          : e instanceof Error ? e.message : "That could not be done.";
        db.prepare("update ws_ozo_proposals set state = ?, finished_at = ? where id = ?").run(state, deps.clock(), rec.id);
        return { ok: false, state, message };
      }
      deps.fault?.("after_execute");
      db.prepare("update ws_ozo_proposals set state = 'completed', result = ?, execution_id = ?, finished_at = ? where id = ? and state = 'claimed'").run(JSON.stringify(result), executionId, deps.clock(), rec.id);
      return { ok: true, duplicate: false, result };
    },
    /** The notes approved in a chat, newest first. A note has no execution. */
    tasks(user: SessionUser, chatId: string) {
      guard(user);
      return (db.prepare("select id, chat_id, project_id, executor, work_kind, text, state, created_at from ws_ozo_tasks where owner = ? and chat_id = ? order by created_at desc, rowid desc limit 100").all(user.id, chatId) as Row[])
        .map((r) => ({ id: String(r.id), chatId: String(r.chat_id), projectId: (r.project_id as string) ?? null, executor: (r.executor as string) ?? null, workKind: (r.work_kind as string) ?? null, text: String(r.text), state: String(r.state), createdAt: Number(r.created_at) }));
    },
    /** The project an Ozo-approved execution was made for, as recorded when it was approved. A chat moved to another project later does not change it. */
    verifiedProject(owner: string, executionId: string): string | null {
      const r = db.prepare("select project_name from ws_ozo_proposals where owner = ? and execution_id = ? and state = 'completed' and operation = 'delegate'").get(owner, executionId) as Row | undefined;
      return r ? String(r.project_name) : null;
    },
    /** The preview of a forwarded reply on a recorded approval, for the card (the owner's own record, never another owner's). */
    forwardPreview(user: SessionUser, id: string): ForwardPreview | null {
      guard(user);
      const rec = find(user.id, id);
      if (!rec || rec.action !== "forward_last") return null;
      return { sourceExecutor: rec.context.tool, sourceProject: rec.context.project, destinationProject: rec.project, ...previewOf(rec.forwardedContent ?? "") };
    },
    /** The notes saved so far, newest first, with the project each is for. */
    notes(user: SessionUser) {
      guard(user);
      return (db.prepare("select t.id, t.text, t.created_at, t.state, p.name project from ws_ozo_tasks t left join ws_projects p on p.id = t.project_id where t.owner = ? order by t.created_at desc, t.rowid desc limit 100").all(user.id) as Row[])
        .map((r) => ({ id: String(r.id), text: String(r.text), project: (r.project as string) ?? null, state: String(r.state), createdAt: Number(r.created_at) }));
    },
    /** The verified kind of work of an Ozo-approved execution, or null when this execution did not come from an approved delegation. */
    verifiedKind(owner: string, executionId: string): WorkKind | null {
      const r = db.prepare("select work_kind from ws_ozo_proposals where owner = ? and execution_id = ? and state = 'completed' and operation = 'delegate'").get(owner, executionId) as Row | undefined;
      return r?.work_kind ? (String(r.work_kind) as WorkKind) : null;
    },
  };
}
export type OzoApprovals = ReturnType<typeof createOzoApprovals>;
