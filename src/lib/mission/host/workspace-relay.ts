import type { DatabaseSync } from "node:sqlite";
import { createHash, randomUUID } from "node:crypto";
import { writeAudit, type SessionUser } from "./auth.ts";
import { ExecutionRefused, routeFor, type ExecutionRow, type Executions } from "./workspace-executions.ts";
import type { Plans } from "./workspace-plans.ts";
import type { Projects } from "./workspace-projects.ts";
import { reviewLimits } from "../agents/review.ts";
import { newSessionNote, resumeNote, resumeRefusals, type RecentItem } from "../workspace/projects.ts";
import { followUpBrief, forwardBrief, hopFraming, hopLimit, isPlainYes, parseNamedTool, relayLabel, relayLimits, relayTools, type RelayTool } from "../workspace/relay.ts";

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
export const chatGptSignIn = "ChatGPT needs signing in: open the OpenCode desktop app, choose OpenAI, then Sign in with ChatGPT.";
const isTool = (t: string): t is RelayTool => (relayTools as readonly string[]).includes(t);

const NL = String.fromCharCode(10);
type Row = Record<string, unknown>;
export type Hop = { id: string; chatId: string; sourceExecution: string; hopNo: number; to: RelayTool; toLabel: string; brief: string; digest: string; state: "proposed" | "approved" | "declined" | "superseded"; executionId: string | null; limit: number };

/**
 * What the relay asks of companion work (a desktop device's work) when a next step is suggested or approved, on the web or on
 * the device alike: whether an execution is such work, and the reason a next step from it may not be taken (null if it may).
 */
export type CompanionHops = { isWork(executionId: string): boolean; check(sourceExecution: string, to: RelayTool | null, stage: "suggest" | "approve"): string | null };
const noCompanion: CompanionHops = { isWork: () => false, check: () => null };

export function createRelay(db: DatabaseSync, executions: Executions, plans: Plans | null, clock: () => number = Date.now, projects: Projects | null = null, onHopStarted: (sourceExecution: string, child: ExecutionRow) => void = () => {}, companion: CompanionHops = noCompanion) {
  const guard = (user: SessionUser) => {
    // The routes already hide the workspace from everyone but the owner; this keeps the rule in the module as well.
    if (user.role !== "operator" || user.preview) throw new ExecutionRefused("Only the owner can send work to the agents.");
  };
  /** A different installed tool to review the work: the existing chain always has an independent reviewer. */
  const reviewerFor = (author: RelayTool, preferred?: string): RelayTool => {
    const installed = executions.targets().installed.filter((t): t is RelayTool => isTool(t) && t !== author && t !== "chatgpt");
    // ChatGPT never reviews, and Codex is the same provider family as ChatGPT, so it is not asked to check ChatGPT's work.
    const pick = (preferred && installed.find((t) => t === preferred)) || (author === "chatgpt" ? undefined : installed.find((t) => t === "codex")) || installed.find((t) => t === "claude_code") || installed[0];
    if (!pick) throw new ExecutionRefused(`${relayLabel[author]} needs a second tool to check its work, and none is available on an online desktop worker now.`);
    return pick;
  };
  /**
   * A forward or follow-up starts a job through the ordinary path, which would drop the device's credential, its tool
   * clearance and its limits. So a reply from work a device started is passed on only through the next-step approval.
   */
  const notFromDevice = (executionId: string) => {
    if (companion.isWork(executionId)) throw new ExecutionRefused("This reply is from work a desktop device started, so it cannot be forwarded or followed up here. Use the next step the device offers, which keeps the same checks.");
  };
  const mustBeInstalled = (tool: RelayTool) => {
    const t = executions.targets();
    if (t.installed.includes(tool)) return;
    // ChatGPT is set up on the worker but waits for the owner's own sign-in: say exactly how, and send nothing.
    const why = t.unavailable?.[tool];
    if (tool === "chatgpt" && why && /^needs sign-in/.test(why)) throw new ExecutionRefused(chatGptSignIn);
    throw new ExecutionRefused(`${relayLabel[tool]} is not available on an online desktop worker now${why ? `: ${why}` : ""}.`);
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
  /**
   * What a hand-off from this chat carries besides the owner's words: the project's context (see `workspace/projects.ts`)
   * and what the chat will say about the session. Null context for a chat with no project. `withContext` is false for a
   * hop, whose text the owner approved exactly and to which nothing is added.
   */
  const handoffFor = (owner: string, chatId: string, tool: RelayTool, kind: string, withContext: boolean, exclude?: string, access: { profile: Profile; repo: string | null } = { profile: "read_only", repo: null }, memories = true) => {
    if (!projects) return null;
    const recent: RecentItem[] = [];
    // A device gets only the project's own instructions: earlier replies in the chat may carry saved memory or another project's words.
    if (withContext && memories) {
      for (const e of executions.list(owner, chatId)) {
        if (recent.length >= 3) break;
        // A reply from work a device started never goes into ordinary project context.
        if (e.state !== "delivered" || !isTool(e.author) || e.id === exclude || companion.isWork(e.id)) continue;
        try { recent.push({ who: relayLabel[e.author], asked: (e.objective.split(NL + "---")[0] ?? "").trim(), reply: source(owner, e.id).reply }); } catch { /* no reply to summarise */ }
      }
    }
    const ctx = withContext ? projects.context(owner, chatId, recent, { memories }) : null;
    const projectId = ctx?.projectId ?? null;
    // Sessions the worker reported for earlier jobs are kept first, so a follow-up sees the latest one.
    if (projectId && kind === "follow-up") capture(owner, chatId);
    // A session recorded from device work is never continued or mentioned by an ordinary job.
    const recorded = projectId ? projects.sessionFor(projectId, tool) : null;
    const fromDevice = !!recorded && companion.isWork(recorded.executionId);
    const prior = recorded && !fromDevice ? recorded.sessionId : null;
    const summarised = !!ctx?.text || kind === "follow-up";
    // Only a follow-up to the same tool may continue its session. The host decides, from what it stored; a request cannot name one.
    const stable = !!projectId && !access.repo && access.profile !== "develop";
    const resume = projectId && kind === "follow-up" && stable && !fromDevice ? projects.resumable(owner, projectId, tool, access) : null;
    const asked = resume?.ok ? resume : null;
    const contextNote = !withContext ? "Nothing was added to a suggested step, so it was sent exactly as you approved it." : ctx ? ctx.note : "This chat has no project, so no project context went with it.";
    const refusal = resume && !resume.ok ? resumeRefusals[resume.reason] : kind === "follow-up" && projectId && !stable ? resumeRefusals.has_repository : "";
    const sessionNote = asked ? resumeNote(relayLabel[tool], asked.at, null, false) : newSessionNote(relayLabel[tool], prior, summarised, refusal);
    return { projectId, text: ctx?.text ?? null, contextNote, sessionNote, prior, resume: asked, session: stable ? { key: projectId!, resumeId: asked?.sessionId ?? null } : null };
  };
  const start = (user: SessionUser, chatId: string, a: { author: RelayTool; objective: string; repo: string | null; profile: Profile; reviewer?: string }, kind: string, opts: { /** Set only by Ozo's approval, from its own record. */ ozoProposal?: string; context?: boolean; exclude?: string; memories?: boolean; /** The context text the owner saw and approved: sent as it is, never rebuilt. */ contextText?: string | null; /** What an approved part binds (see Executions.approvalFor); sent with the job so every step is checked against it at the worker claim. */ approved?: { agentId: string; project: string; digest: string }; /** An explicit reviewer (or none), decided by the caller. Read-only work with a named reviewer is still reviewed. */ reviewer?: RelayTool | null } = {}) => {
    if (a.objective.length > relayLimits.brief) throw new ExecutionRefused("That brief is too long to send.");
    // ChatGPT through OpenCode is read-only for now: no repository, no edits.
    if (a.author === "chatgpt" && (a.profile === "develop" || a.repo)) throw new ExecutionRefused("ChatGPT is read-only for now: it can read and answer, but it cannot work in a repository or edit files.");
    mustBeInstalled(a.author);
    // Decided here from the access, never from the request: read-only with no repository runs as one step with no second tool;
    // anything else keeps an independent reviewer (and `Executions.start` refuses a missing reviewer for it as well).
    const reviewer = opts.reviewer !== undefined ? opts.reviewer : a.profile === "read_only" && !a.repo ? null : reviewerFor(a.author, a.reviewer);
    // Nothing is swapped for a tool that is not there: a named reviewer that is missing refuses the whole job.
    if (reviewer && opts.reviewer !== undefined) mustBeInstalled(reviewer);
    const hand = handoffFor(user.id, chatId, a.author, kind, opts.context !== false, opts.exclude, { profile: a.profile, repo: a.repo }, opts.memories !== false);
    const text = opts.contextText !== undefined ? opts.contextText : hand?.text ?? null;
    // An approved part never continues a session or moves to another folder: it runs exactly as approved.
    const session = opts.approved || opts.memories === false ? undefined : hand?.session;
    const execution = executions.start(user, chatId, { objective: a.objective, repo: a.repo, profile: a.profile, author: a.author, reviewer, maxRevisions: reviewer ? 1 : 0, context: text, ...(opts.approved ? { approved: opts.approved, contextApproved: true } : {}), ...(session ? { session } : {}), ...(opts.ozoProposal ? { ozoProposal: opts.ozoProposal } : {}) });
    if (hand && projects) projects.record(user.id, { executionId: execution.id, chatId, projectId: hand.projectId, tool: a.author, kind, context: text ?? "", contextNote: hand.contextNote, sessionNote: hand.sessionNote, priorSession: hand.prior, resumeSession: hand.resume?.sessionId ?? null, resumeAt: hand.resume?.at ?? null, sessionFolder: session?.key ?? null });
    writeAudit(db, user.email, `Relay ${kind}`, `${execution.id} ${a.author} ${reviewer ? `reviewed by ${reviewer}` : "no reviewer"}, ${a.profile}${a.repo ? `, ${a.repo}` : ""}`);
    return execution;
  };

  /**
   * Keep the real session ids the desktop worker reported, per project and tool: for each tool, the latest delivered job in
   * this chat, and only from a step that succeeded. They are what a follow-up may continue (see `Projects.resumable`).
   */
  const capture = (owner: string, chatId: string) => {
    if (!projects) return;
    const row = db.prepare("select project_id from ws_chats where id = ? and owner = ?").get(chatId, owner) as Row | undefined;
    const projectId = (row?.project_id as string) ?? null;
    if (!projectId) return;
    const seen = new Set<string>();
    for (const e of executions.list(owner, chatId)) {
      if (e.state !== "delivered" || !isTool(e.author) || seen.has(e.author) || companion.isWork(e.id)) continue;
      seen.add(e.author);
      if (projects.sessionFor(projectId, e.author)?.executionId === e.id) continue;
      const steps = executions.detail(owner, e.id).steps;
      const found = steps.filter((s) => s.tool === e.author && s.state === "succeeded").flatMap((s) => s.sessions).find((x) => x.tool === e.author);
      if (found) projects.noteSession(owner, projectId, e.author, found.id, e.id);
    }
  };

  // ---- Ozo-led hand-offs, one hop at a time ----
  // After a reply, Ozo may propose passing it to another tool. The proposal is stored with the exact brief (Ozo's fixed
  // framing plus the reply, marked untrusted) and a digest of it. Nothing is sent until the owner approves that proposal,
  // and each approval starts exactly one read-only job with no repository. At most `hopLimit` hops follow one message of
  // the owner's; a further one needs a new message from them. No brief is ever filled in while a job runs.
  const hopFrom = (r: Row): Hop => ({
    id: String(r.id), chatId: String(r.chat_id), sourceExecution: String(r.source_execution), hopNo: Number(r.hop_no), to: String(r.to_tool) as RelayTool, toLabel: relayLabel[String(r.to_tool) as RelayTool] ?? String(r.to_tool),
    brief: String(r.brief), digest: String(r.digest), state: String(r.state) as Hop["state"], executionId: (r.execution_id as string) ?? null, limit: hopLimit,
  });
  const hopDigest = (source: string, to: string, brief: string, hopNo: number) => createHash("sha256").update(JSON.stringify([source, to, brief, "read_only", hopNo])).digest("hex").slice(0, 16);
  const immediate = <T>(body: () => T): T => {
    if (db.isTransaction) return body();
    db.exec("begin immediate");
    try { const out = body(); db.exec("commit"); return out; } catch (err) { if (db.isTransaction) db.exec("rollback"); throw err; }
  };
  /** How many hops have been approved on the way to this execution since the owner's own message. */
  const hopsDone = (executionId: string): { origin: string; done: number } => {
    const r = db.prepare("select origin, hop_no from ws_hops where execution_id = ? and state = 'approved'").get(executionId) as Row | undefined;
    return r ? { origin: String(r.origin), done: Number(r.hop_no) } : { origin: executionId, done: 0 };
  };
  const pendingHop = (owner: string, chatId: string): Hop | null => {
    const r = db.prepare("select * from ws_hops where owner = ? and chat_id = ? and state = 'proposed' order by created_at desc, rowid desc limit 1").get(owner, chatId) as Row | undefined;
    return r ? hopFrom(r) : null;
  };
  const hopOf = (owner: string, id: string): Hop => {
    const r = db.prepare("select * from ws_hops where id = ? and owner = ?").get(id, owner) as Row | undefined;
    if (!r) throw new ExecutionRefused("That proposal was not found.");
    return hopFrom(r);
  };
  const proposeHop = (user: SessionUser, chatId: string, sourceId: string, to?: RelayTool, lineageOnly = false): Hop => {
    const { e, reply } = source(user.id, sourceId);
    if (e.chatId !== chatId) throw new ExecutionRefused("That reply belongs to another conversation.");
    const at = hopsDone(e.id);
    if (at.done >= hopLimit) throw new ExecutionRefused(`That was the ${hopLimit}rd step from your message. Write a new message to go further.`);
    const from = e.author as RelayTool;
    // A next step from a device's work is never suggested once its credential is revoked, and only to a tool cleared for device work.
    const credentialWhy = companion.check(e.id, null, "suggest");
    if (credentialWhy) throw new ExecutionRefused(credentialWhy);
    // A tool the restricted-executor clearance refuses (Codex, Gemini, Grok today) is never offered as a next step, however
    // it is installed: the same table `Executions.start` applies, so a suggestion is never something the approval would refuse.
    const installedOthers = executions.targets().installed.filter((t): t is RelayTool => isTool(t) && t !== from);
    const others = installedOthers.filter((t) => companion.check(e.id, t, "suggest") === null && executions.delegationRefusal(t) === null);
    // The owner's choice: ChatGPT checks replies once it is signed in. Until then Codex, then Claude Code.
    const next = to ?? others.find((t) => t === "chatgpt") ?? others.find((t) => t === "codex") ?? others.find((t) => t === "claude_code") ?? others[0];
    if (to && !others.includes(to)) { const why = executions.delegationRefusal(to) ?? companion.check(e.id, to, "suggest"); if (why) throw new ExecutionRefused(why); }
    if (!next || !others.includes(next)) throw new ExecutionRefused(installedOthers.length > 0 && others.length === 0 ? (companion.check(e.id, installedOthers[0]!, "suggest") ?? "No other tool is available on an online desktop worker now to pass this to.") : "No other tool is available on an online desktop worker now to pass this to.");
    const brief = forwardBrief({ from, reply, note: hopFraming });
    const hopNo = at.done + 1;
    const id = randomUUID();
    const t = clock();
    immediate(() => {
      // Among ordinary web steps a new suggestion replaces the one waiting in the chat. When either side is a device's work, it
      // replaces only a waiting step from its own lineage, so neither surface can displace the other's.
      const newIsDevice = lineageOnly || companion.isWork(e.id);
      for (const w of db.prepare("select id, origin, source_execution from ws_hops where owner = ? and chat_id = ? and state = 'proposed'").all(user.id, chatId) as Row[]) {
        if (w.origin === at.origin || (!newIsDevice && !companion.isWork(String(w.source_execution)))) db.prepare("update ws_hops set state = 'superseded', decided_at = ? where id = ? and state = 'proposed'").run(t, w.id as string);
      }
      db.prepare("insert into ws_hops (id, owner, chat_id, source_execution, origin, hop_no, to_tool, brief, digest, state, execution_id, created_at, decided_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, 'proposed', null, ?, null)")
        .run(id, user.id, chatId, e.id, at.origin, hopNo, next, brief, hopDigest(e.id, next, brief, hopNo), t);
    });
    return hopOf(user.id, id);
  };
  const approveHop = (user: SessionUser, id: string, digest: string) => {
    guard(user);
    const hop = hopOf(user.id, id);
    if (hop.state !== "proposed") throw new ExecutionRefused("That proposal is no longer waiting for your approval.");
    if (digest !== hop.digest) throw new ExecutionRefused("The proposal changed since you looked at it. Read it again before approving.");
    return immediate(() => {
      // Before the row is claimed, for the web, the typed yes and a device alike: a revoked device's work, a tool not cleared for
      // device work, or a device that already has work running starts nothing.
      const why = companion.check(hop.sourceExecution, hop.to, "approve");
      if (why) throw new ExecutionRefused(why);
      const claimed = db.prepare("update ws_hops set state = 'approved', decided_at = ? where id = ? and owner = ? and state = 'proposed' and digest = ?").run(clock(), id, user.id, digest);
      if (Number(claimed.changes) !== 1) throw new ExecutionRefused("That proposal is no longer waiting for your approval.");
      // The text is the stored, approved text; the reply is read again only to be sure it still exists, and is not re-inserted.
      source(user.id, hop.sourceExecution);
      const at = hopsDone(hop.sourceExecution);
      if (at.done >= hopLimit || hop.hopNo !== at.done + 1) throw new ExecutionRefused(`At most ${hopLimit} steps can follow one message of yours. Write a new message to go further.`);
      const execution = start(user, hop.chatId, { author: hop.to, objective: hop.brief, repo: null, profile: "read_only" }, "hop", { context: false });
      db.prepare("update ws_hops set execution_id = ? where id = ?").run(execution.id, id);
      onHopStarted(hop.sourceExecution, execution);
      return execution;
    });
  };
  const hops = {
    /** Ozo's proposal for the latest reply in a chat, made once. Returns the one waiting for the owner, if there is one. */
    suggest(user: SessionUser, chatId: string): { hop: Hop | null; why: string | null } {
      guard(user);
      const latest = executions.list(user.id, chatId)[0];
      const waiting = pendingHop(user.id, chatId);
      // Only after a relay job (read-only, no repository, no reviewer): work with a repository or a plan has its own approval.
      if (!latest || latest.state !== "delivered" || !isTool(latest.author) || latest.reviewer !== "none") return { hop: waiting, why: null };
      if (db.prepare("select 1 from ws_hops where source_execution = ?").get(latest.id)) return { hop: waiting, why: null };
      if (hopsDone(latest.id).done >= hopLimit) return { hop: null, why: `That was the ${hopLimit}rd step from your message. Write a new message to go further.` };
      try { return { hop: proposeHop(user, chatId, latest.id), why: null }; } catch (err) { if (err instanceof ExecutionRefused) return { hop: waiting, why: err.message }; throw err; }
    },
    pending(user: SessionUser, chatId: string): Hop | null { guard(user); return pendingHop(user.id, chatId); },
    /** The suggestion for exactly one execution (a device's own), leaving any other lineage's waiting step alone. */
    suggestFor(user: SessionUser, executionId: string): { why: string | null } {
      guard(user);
      const e = executions.detail(user.id, executionId).execution;
      if (e.state !== "delivered" || !isTool(e.author) || e.reviewer !== "none") return { why: null };
      if (db.prepare("select 1 from ws_hops where source_execution = ?").get(e.id)) return { why: null };
      if (hopsDone(e.id).done >= hopLimit) return { why: `That was the ${hopLimit}rd step from your message. Write a new message to go further.` };
      try { proposeHop(user, e.chatId, e.id, undefined, true); return { why: null }; } catch (err) { if (err instanceof ExecutionRefused) return { why: err.message }; throw err; }
    },
    /** The owner picks a different tool: a new proposal with its own brief and digest. It must be approved as shown. */
    change(user: SessionUser, id: string, to: RelayTool): Hop {
      guard(user);
      const old = hopOf(user.id, id);
      if (old.state !== "proposed") throw new ExecutionRefused("That proposal is no longer waiting for your approval.");
      return proposeHop(user, old.chatId, old.sourceExecution, to);
    },
    decline(user: SessionUser, id: string): Hop {
      guard(user);
      const hop = hopOf(user.id, id);
      if (hop.state !== "proposed") throw new ExecutionRefused("That proposal is no longer waiting for your approval.");
      db.prepare("update ws_hops set state = 'declined', decided_at = ? where id = ? and state = 'proposed'").run(clock(), id);
      return hopOf(user.id, id);
    },
    approve: approveHop,
    /**
     * A plain "yes" typed in reply to a proposal. It no longer approves anything: approval is the Approve button on the card
     * and nothing else (hotfix: a typed word used to start the work). Nothing is created or started here.
     */
    yes(user: SessionUser, _chatId: string, input: { text: string; proposalId: string; digest: string }): { approved: boolean; reason: string | null; execution: ExecutionRow | null } {
      guard(user);
      if (!isPlainYes(input.text)) throw new ExecutionRefused("That is not a plain yes, so nothing was approved.");
      return { approved: false, reason: "A typed yes does not approve work. Read the proposal and tap Approve on it.", execution: null };
    },
  };

  return {
    /**
     * Companion work (a desktop device): the reviewer a proposal would use. A named one is kept as it is; otherwise read-only
     * work with no repository has none, and anything else gets the relay's usual independent reviewer.
     */
    chooseReviewer(author: RelayTool, named: RelayTool | null, profile: Profile, repo: string | null): RelayTool | null {
      if (named) return named;
      return profile === "read_only" && !repo ? null : reviewerFor(author);
    },
    /**
     * Companion work: everything a proposal binds, worked out now and changing nothing. Refuses (naming the tool) when the
     * author or the reviewer is not available, and never picks another tool in its place. No saved memory goes with it.
     */
    prepareWork(user: SessionUser, chatId: string, a: { author: RelayTool; reviewer: RelayTool | null; profile: Profile; repo: string | null; objective: string; /** The context text already shown to the owner; the approval is computed over this, not over a rebuild. */ context?: string | null }) {
      guard(user);
      mustBeInstalled(a.author);
      if (a.reviewer) mustBeInstalled(a.reviewer);
      const hand = handoffFor(user.id, chatId, a.author, "sent", true, undefined, { profile: a.profile, repo: a.repo }, false);
      // The reviewer receives the brief and the context as one text of at most reviewLimits.briefChars. If they are longer, it
      // would not see all of what the approval says it sees, so nothing is proposed.
      const sentText = a.context !== undefined ? a.context : hand?.text ?? null;
      if (a.reviewer) {
        const length = sentText ? a.objective.length + 2 + sentText.length : a.objective.length;
        if (length > reviewLimits.briefChars) throw new ExecutionRefused(`The brief and the project context come to ${length} characters, and ${relayLabel[a.reviewer]} reviews at most ${reviewLimits.briefChars}, so it would not see all of it. Shorten the brief, or ask without a reviewer.`);
      }
      const targets = executions.targets();
      const route = routeFor(targets, a.author, a.reviewer ?? a.author);
      const rebuilt = hand?.text ?? null;
      const sent = a.context !== undefined ? a.context : rebuilt;
      // With a reviewer the chain is checked against this at every worker claim; without one there is a single step and no later step to change.
      const approved = a.reviewer ? executions.approvalFor({ objective: a.objective, context: sent, repo: a.repo, profile: a.profile, author: a.author, reviewer: a.reviewer }) : null;
      if (a.reviewer && !approved) throw new ExecutionRefused("What the tools would receive cannot be shown now, so it cannot be approved.");
      return { text: rebuilt, contextNote: hand?.contextNote ?? "This chat has no project, so no project context went with it.", projectId: hand?.projectId ?? null, authorModel: route.authorModel, reviewerModel: a.reviewer ? route.reviewerModel : null, agentId: targets.agentId, repoProject: a.repo ? targets.repos.find((r) => r.id === a.repo)?.project ?? null : null, approved };
    },
    /** Companion work, after the exact approval: the stored brief to the stored author, with the stored reviewer, no saved memory. */
    startWork(user: SessionUser, chatId: string, a: { author: RelayTool; reviewer: RelayTool | null; objective: string; repo: string | null; profile: Profile; context: string | null; approved: { agentId: string; project: string; digest: string } | null }) {
      guard(user);
      return start(user, chatId, { author: a.author, objective: a.objective, repo: a.repo, profile: a.profile }, "sent", { memories: false, reviewer: a.reviewer, contextText: a.context, ...(a.approved ? { approved: a.approved } : {}) });
    },
    /**
     * The owner's own words. A named tool ("hand this to Codex: ...") starts a job at once with exactly those words.
     * With no tool named, Ozo proposes one tool and the exact brief, and nothing runs until the owner approves it.
     */
    send(user: SessionUser, chatId: string, input: { text: string; repo: string | null; profile: Profile }, link?: { ozoProposal: string }) {
      guard(user);
      const named = parseNamedTool(input.text);
      if (named) {
        if (named.objective.trim().length < 2) throw new ExecutionRefused(`Say what you want ${relayLabel[named.tool]} to do, after its name.`);
        return { kind: "started" as const, execution: start(user, chatId, { author: named.tool, objective: named.objective, repo: input.repo, profile: input.profile }, "sent", link) };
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
      notFromDevice(executionId);
      const { e, reply } = source(user.id, executionId);
      return followUpBrief({ tool: e.author as RelayTool, earlierRequest: e.objective, earlierReply: reply, message });
    },
    /** A follow-up to the same tool, as a new job carrying the earlier exchange. */
    followUp(user: SessionUser, executionId: string, input: { message: string }) {
      guard(user);
      notFromDevice(executionId);
      const { e, reply } = source(user.id, executionId);
      if (input.message.trim().length < 3) throw new ExecutionRefused("Write your follow-up first.");
      const objective = followUpBrief({ tool: e.author as RelayTool, earlierRequest: e.objective, earlierReply: reply, message: input.message });
      return start(user, e.chatId, { author: e.author as RelayTool, objective, repo: e.repo, profile: e.profile, ...(e.reviewer === "none" ? {} : { reviewer: e.reviewer }) }, "follow-up", { exclude: e.id });
    },
    hops,
    /** The context a follow-up would carry, shown with its brief. */
    followUpContext(user: SessionUser, executionId: string) {
      guard(user);
      notFromDevice(executionId);
      const { e } = source(user.id, executionId);
      const h = handoffFor(user.id, e.chatId, e.author as RelayTool, "follow-up", true, e.id, { profile: e.profile, repo: e.repo });
      return h && { context: h.text, contextNote: h.contextNote, sessionNote: h.sessionNote };
    },
    forwardContext(user: SessionUser, executionId: string, to: RelayTool) {
      guard(user);
      notFromDevice(executionId);
      const { e } = source(user.id, executionId);
      const h = handoffFor(user.id, e.chatId, to, "forward", true, e.id);
      return h && { context: h.text, contextNote: h.contextNote, sessionNote: h.sessionNote };
    },
    /** The tool's own full reply, as it wrote it. Only for the owner. */
    original(user: SessionUser, executionId: string) {
      guard(user);
      const { e, reply } = source(user.id, executionId);
      return { tool: e.author as RelayTool, label: relayLabel[e.author as RelayTool], reply };
    },
    /**
     * Keep the real session ids the desktop worker reported, per project and tool: for each tool, the latest delivered job
     * in this chat. They are recorded as reported and shown as a record. A new job still starts a new session.
     */
    captureSessions(user: SessionUser, chatId: string) {
      guard(user);
      capture(user.id, chatId);
    },
    /**
     * What went with each hand-off in a chat, with the session note settled by what the worker reported. A follow-up that
     * asked a tool to continue its session says "Continued" only if the worker logged that it did; otherwise it says "New
     * session, with a summary" and why. Nothing is claimed from the request alone.
     */
    handoffsView(user: SessionUser, chatId: string) {
      guard(user);
      capture(user.id, chatId);
      return projects ? projects.handoffs(user.id, chatId).map((h) => {
        if (!h.resumeSession || h.resumeAt === null) return { ...h, resumed: false as boolean | null };
        const e = executions.list(user.id, chatId).find((x) => x.id === h.executionId);
        const report = executions.detail(user.id, h.executionId).steps.find((s) => s.tool === h.tool)?.resume ?? null;
        const finished = e ? e.state !== "running" : true;
        const note = resumeNote(relayLabel[h.tool as RelayTool] ?? h.tool, h.resumeAt, report, finished);
        return { ...h, sessionNote: note, resumed: report?.resumed === true ? true : finished ? false : null };
      }) : [];
    },
    /** A returned manual item (Muse text) sent on to a tool, the same way as any reply: read-only, no repository, one job, marked untrusted. */
    forwardManual(user: SessionUser, chatId: string, input: { label: string; reply: string; to: RelayTool; note: string; preview: boolean }) {
      guard(user);
      const brief = forwardBrief({ from: { label: input.label }, reply: input.reply, note: input.note });
      const h = handoffFor(user.id, chatId, input.to, "forward", true);
      if (input.preview) return { brief, ...(h ? { context: h.text, contextNote: h.contextNote, sessionNote: h.sessionNote } : {}) };
      return { execution: start(user, chatId, { author: input.to, objective: brief, repo: null, profile: "read_only" }, "forward") };
    },
    /** "Forward that to Gemini": the latest delivered reply in this chat from a tool, sent on as an ordinary forward. No model decides anything. */
    forwardLast(user: SessionUser, chatId: string, input: { to: RelayTool; note: string }) {
      guard(user);
      const latest = executions.list(user.id, chatId).find((e) => e.state === "delivered" && isTool(e.author));
      if (!latest) throw new ExecutionRefused("Which reply do you mean? There is no reply from a tool in this chat yet. Open the reply you want and choose \"Send this reply to another tool\".");
      notFromDevice(latest.id);
      const { e, reply } = source(user.id, latest.id);
      if (input.to === e.author) throw new ExecutionRefused("That reply came from this tool. Use a follow-up to write back to it.");
      const objective = forwardBrief({ from: e.author as RelayTool, reply, note: input.note });
      return start(user, e.chatId, { author: input.to, objective, repo: e.repo, profile: "read_only" }, "forward", { exclude: e.id });
    },
    forwardPreview(user: SessionUser, executionId: string, note: string) {
      guard(user);
      notFromDevice(executionId);
      const { e, reply } = source(user.id, executionId);
      return forwardBrief({ from: e.author as RelayTool, reply, note });
    },
    /**
     * One reply sent to a different tool the owner names, as one new job. Access is read only unless the owner asks for
     * more. Each call is one owner action and starts one job: nothing here forwards on its own, so it cannot loop.
     */
    forward(user: SessionUser, executionId: string, input: { to: RelayTool; note: string; profile?: Profile }, link?: { ozoProposal: string }) {
      guard(user);
      notFromDevice(executionId);
      const { e, reply } = source(user.id, executionId);
      if (input.to === e.author) throw new ExecutionRefused("That reply came from this tool. Use a follow-up to write back to it.");
      const objective = forwardBrief({ from: e.author as RelayTool, reply, note: input.note });
      // Work Ozo approved is recorded with no repository. A reply that came from repository work is therefore never forwarded through an approval, rather than inheriting the repository.
      if (link?.ozoProposal && e.repo) throw new ExecutionRefused("That reply came from work in a repository, so it can't be forwarded through an Ozo approval. Start the new work yourself from the repository's chat.");
      return start(user, e.chatId, { author: input.to, objective, repo: link?.ozoProposal ? null : e.repo, profile: input.profile ?? "read_only" }, "forward", { exclude: e.id, ...(link ?? {}) });
    },
  };
}
export type Relay = ReturnType<typeof createRelay>;
