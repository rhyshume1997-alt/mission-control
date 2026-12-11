import type { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import type { SessionUser } from "./auth.ts";
import type { WorkspaceStore } from "./workspace-store.ts";
import { admit } from "../workers/admission.ts";
import { delegationRefusal } from "../workers/delegation-clearance.ts";
import { approvalDigest } from "../workspace/plan.ts";
import { creativeBrief } from "../workspace/creative.ts";
import { executorIds, gpuExecutors, resourcesSchema, type ExecutorId } from "../workers/protocol.ts";

/**
 * Executions: work a conversation hands to real tools on the desktop worker (Claude Code, Codex), with an independent
 * review by the other tool, and the combined findings returned to the conversation that asked.
 *
 * Nothing here runs anything. The agents host creates and gates the tasks; the desktop worker claims and runs them with
 * no shell, an allow-listed tool set and a per-job permission profile. This module only links a chat to that chain,
 * shows its live state, and writes the result back into the chat (where it is indexed, so later chats can find it).
 */
/** How long one delegated chain may run. Part of what a companion approval is bound to. */
export const chainTimeoutMs = 30 * 60_000;
export const executors = ["claude_code", "codex", "gemini", "grok", "chatgpt", "opencode"] as const;
export type ExecutorName = (typeof executors)[number];
export const executorLabel: Record<ExecutorName, string> = { claude_code: "Claude Code", codex: "Codex", gemini: "Gemini (Antigravity)", grok: "Grok Build", chatgpt: "ChatGPT", opencode: "OpenCode (local Qwen)" };

export type ChainStep = { taskId: string; title: string; providerId: string; modelId?: string; state: string; note: string; createdAt: number; startedAt: number | null; finishedAt: number | null; output: string | null; tokens: number | null; costBasis: string | null; reservedTokens?: number | null; reservationBasis?: string | null };
export type ChainView = { review: { id: string; state: string; phase: string; revisions: number; note: string; verdict: unknown; history: { at: number; taskId: string; step: string; detail: string }[] }; steps: ChainStep[] };

/** What the host supplies. Every call goes through the agents host's own gates, budgets and global stop. */
export type ExecutionPort = {
  delegate(user: SessionUser, input: { agentId: string; title: string; objective: string; project: string; repo: string | null; baseBranch: string | null; profile: "read_only" | "research" | "develop"; author: ExecutorName; reviewer: ExecutorName | null; authorModel?: string | null; reviewerModel?: string | null; maxRevisions: number; timeoutMs: number; approval?: string; session?: { key: string; resumeId: string | null }; creative?: { renders: boolean } }): { rootTaskId: string; reviewId: string };
  chain(rootTaskId: string): ChainView | null;
  cancel(user: SessionUser, rootTaskId: string): void;
  /** The owner's note for the chain's next agent step. Throws when no agent step can follow. */
  note(user: SessionUser, rootTaskId: string, text: string): { next: "review" | "revision" };
  logs(taskId: string): { attempt: number; line: string; at: number }[];
  /** True while the global stop is engaged. */
  stopped(): boolean;
  /**
   * The agent that receives delegated work, the approved repositories, which tools an online desktop worker has installed
   * and could run, whether any worker is online, and how many delegated steps the agent may run at once.
   */
  targets(): { /** Why a tool an online worker has set up cannot run now, as that worker reported it (for example ChatGPT before the owner signs in). */ unavailable?: Record<string, string>; agentId: string | null; repos: { id: string; project: string }[]; develop?: boolean; installed: string[]; models?: Partial<Record<string, string[]>>; online?: boolean; parallel?: number; refusal?: (tool: string, model: string | null) => string | null };
  /**
   * The worker holding a running step's lease: whether it is still calling in, and whether the lease itself has run out
   * (a worker can keep calling in while no longer reporting this job). Null when no worker holds it.
   */
  holder?(taskId: string): { online: boolean; stale?: boolean } | null;
  /** Completed real runs per desktop tool on this host (evidence for plan proposals). */
  measured?(): Record<string, number>;
  /** The owner's token limit for the agent's delegated steps (null when none is set, so no step can reserve) and the most one step may reserve. */
  budgetFor?(agentId: string): { tokenLimit: number | null; stepCeiling: number };
  /** The exact text the author and the reviewer would receive for a delegated step. Creates nothing. */
  briefs?(input: { agentId: string; objective: string; /** The task title when it is not the objective's own first words (companion work sends the brief and its context as one objective). */ title?: string; project: string; repo: string | null; profile: "read_only" | "research" | "develop" }): { author: string; reviewer: string; revision: string } | null;
};

/**
 * Why a step is not moving, when the host can explain it: the budget is holding it, no worker is online, the tool is
 * missing or the worker is refusing it for now (memory, GPU, its job limit), or the worker running it has gone quiet.
 * `refusing` is the worker's own admission reason per tool; `holderStale` means the step's lease has run out although the
 * worker may still be calling in.
 */
/**
 * What a delegated step is sent with besides its text: the model for each tool (OpenCode runs the first local model the
 * worker has enabled; the cloud tools use their own default, recorded as null) and the base branch (Mission Control
 * never names one; the worker uses the repository's default). Shared by `start` and by plan approval, so an approved
 * digest binds exactly what is sent.
 */
export function routeFor(targets: Pick<ReturnType<ExecutionPort["targets"]>, "models">, author: ExecutorName, reviewer: ExecutorName): { authorModel: string | null; reviewerModel: string | null; baseBranch: string | null; missingLocalModel: boolean } {
  const localModel = targets.models?.opencode?.[0] ?? null;
  const modelFor = (tool: ExecutorName) => (tool === "opencode" ? localModel : null);
  return { authorModel: modelFor(author), reviewerModel: modelFor(reviewer), baseBranch: null, missingLocalModel: (author === "opencode" || reviewer === "opencode") && !localModel };
}

export type Availability = { online: boolean; installed: string[]; holderOnline: boolean | null; holderStale?: boolean | null; refusal?: (tool: string, model: string | null) => string | null };
export function waitingReason(step: Pick<ChainStep, "state" | "providerId"> & { modelId?: string; note?: string }, a: Availability | null): string | null {
  if (!a) return null;
  const tool = toolOf(step.providerId);
  const name = tool ? executorLabel[tool] : step.providerId;
  if (step.state === "queued") {
    if (!a.online) return "No desktop worker is online, so this step is waiting. It starts by itself when the worker is back; nothing is lost. You can stop it instead.";
    if (tool && !a.installed.includes(tool)) return `${name} is not available on the online desktop worker (not installed, switched off, or it failed its check). The step waits until it is, or you can stop it.`;
    const model = step.modelId && step.modelId !== "default" ? step.modelId : null;
    const refusal = tool ? a.refusal?.(tool, model) ?? null : null;
    if (refusal) return `${name} is installed on the online desktop worker, but going by the worker's last report it is not taking this step on now: ${refusal}. The step starts by itself when that changes, or you can stop it.`;
    // The budget hold is decided when a worker asks for work, so it is only the reason once a worker could take the step.
    if (step.note?.startsWith("Waiting: ")) return `${step.note} It starts by itself when that changes, or you can stop it.`;
    return null;
  }
  if (step.state === "running" && a.holderOnline === false) return "The desktop worker running this step has stopped calling in. If it does not come back before its lease runs out, the step goes back to the queue and is tried again (at most twice in all).";
  if (step.state === "running" && a.holderStale === true) return "The desktop worker is online but has stopped reporting this step, and its lease has run out. The step goes back to the queue and is tried again (at most twice in all).";
  return null;
}

/**
 * Why the online desktop workers would not take this step now, going by each worker's last report: its own admission rule
 * applied to the step's own tool and model, counting only leases that have not run out. Null if any online worker would
 * take it (or none has reported enough to say).
 */
export function workerRefusal(workers: { online: boolean; revokedAt: number | null; resources: unknown; executors: unknown; leases: { executor: string; expiresAt?: number }[] }[], now: number): (tool: string, model: string | null) => string | null {
  return (tool, model) => {
    if (!(executorIds as readonly string[]).includes(tool)) return null;
    let reason: string | null = null;
    for (const w of workers) {
      if (!w.online || w.revokedAt !== null) continue;
      const resources = resourcesSchema.safeParse(w.resources);
      if (!resources.success) continue;
      const x = ((Array.isArray(w.executors) ? w.executors : []) as { id?: unknown; verified?: unknown; models?: unknown }[]).find((e) => e.id === tool && e.verified === true);
      if (!x) continue;
      // A local model the worker does not offer is not this worker's to refuse.
      if (model !== null && gpuExecutors.includes(tool as ExecutorId) && !(Array.isArray(x.models) && x.models.includes(model))) continue;
      const running = w.leases.filter((l) => (executorIds as readonly string[]).includes(l.executor) && (l.expiresAt === undefined || l.expiresAt > now)).map((l) => ({ executor: l.executor as ExecutorId }));
      const v = admit({ executor: tool as ExecutorId, model, ownerInitiated: true, resources: resources.data, running, now });
      if (v.ok) return null;
      reason ??= v.reason;
    }
    return reason;
  };
}

export { executionMigration } from "./workspace-execution-migration.ts";

export type ExecutionRow = { id: string; owner: string; chatId: string; replyId: string | null; rootTaskId: string; objective: string; project: string; repo: string | null; profile: "read_only" | "research" | "develop"; author: ExecutorName; /** "none": a read-only job with no repository that no second tool checks. */ reviewer: ExecutorName | "none"; state: "running" | "delivered" | "stopped"; createdAt: number; updatedAt: number; /** Creative work in the owner's video project (migration 0042). */ creative: boolean };
type Row = Record<string, unknown>;
const rowFrom = (r: Row): ExecutionRow => ({
  id: String(r.id), owner: String(r.owner), chatId: String(r.chat_id), replyId: (r.reply_id as string) ?? null, rootTaskId: String(r.root_task_id), objective: String(r.objective),
  project: String(r.project), repo: (r.repo as string) ?? null, profile: String(r.profile) as ExecutionRow["profile"], author: String(r.author) as ExecutorName, reviewer: String(r.reviewer) as ExecutorName | "none",
  state: String(r.state) as ExecutionRow["state"], createdAt: Number(r.created_at), updatedAt: Number(r.updated_at), creative: Number(r.creative ?? 0) === 1,
});

/** Session ids as the worker logged them when each tool started ("Claude Code session … started"). */
export function sessionsFrom(lines: string[]): { tool: ExecutorName; id: string }[] {
  const out: { tool: ExecutorName; id: string }[] = [];
  for (const line of lines) {
    const m = /^(Claude Code|Codex|Gemini|Grok) session ([A-Za-z0-9-]{8,80}) started/.exec(line);
    const tool: Record<string, ExecutorName> = { "Claude Code": "claude_code", Codex: "codex", Gemini: "gemini", Grok: "grok" };
    if (m && !out.some((s) => s.id === m[2])) out.push({ tool: tool[m[1]!]!, id: m[2]! });
  }
  return out;
}

/**
 * What the worker said about continuing an earlier session ("Resume: continued Claude Code session …", or "Resume: not
 * continued (rejected)"). Null when it said nothing, which is what an older worker or a job that asked for no resume logs.
 */
export function resumeFrom(lines: string[]): { resumed: true; id: string } | { resumed: false; code: string } | null {
  for (const line of lines) {
    const yes = /^Resume: continued (?:Claude Code|Codex|Gemini|Grok) session ([0-9a-f-]{36})$/i.exec(line);
    if (yes) return { resumed: true, id: yes[1]! };
    const no = /^Resume: not continued \(([a-z_]{3,20})\)/.exec(line);
    if (no) return { resumed: false, code: no[1]! };
  }
  return null;
}

/** Shows paths inside a job's own folder relative to it (worktree/src/stock.js), so the activity reads cleanly. */
export function tidyPath(line: string): string {
  return line.replace(/[A-Za-z]:[\\/]\S*?[\\/]jobs[\\/][a-z0-9-]+[\\/]t-[a-z0-9-]+[\\/]((?:worktree|sandbox|out)(?:[\\/]\S*)?)/g, (_m, rest: string) => rest.replace(/\\/g, "/"));
}

const finished = new Set(["accepted", "awaiting_owner", "owner_accepted", "owner_rejected"]);
const toolOf = (providerId: string): ExecutorName | null => { const id = providerId.replace(/^worker-/, ""); return (executors as readonly string[]).includes(id) ? (id as ExecutorName) : null; };

/** The combined findings written back into the conversation. Agent output is quoted as received; it is data, not instructions. */
export function consolidate(e: Pick<ExecutionRow, "objective" | "profile" | "repo" | "id"> & { creative?: boolean }, view: ChainView, sessions: (taskId: string) => { tool: ExecutorName; id: string }[], stopped = false): string {
  // The first step is always the work itself; later steps are named by the review chain ("Review work: …", "Revision 1: …").
  const roleOf = (s: ChainStep) => (s === view.steps[0] ? "work" : /^Revision \d+:/.test(s.title) ? "revision" : /^Review (work|revision \d+):/.test(s.title) ? "independent review" : "step");
  const nameOf = (s: ChainStep) => { const tool = toolOf(s.providerId); return tool ? executorLabel[tool] : s.providerId; };
  const meta = (s: ChainStep) => { const ids = sessions(s.taskId).map((x) => `\`${x.id}\``).join(", "); return `Task \`${s.taskId}\` · ${s.state}${ids ? ` · session ${ids}` : ""}${s.tokens !== null ? ` · ${s.tokens.toLocaleString("en-GB")} tokens` : ""}`; };
  const latestWork = [...view.steps].reverse().find((s) => roleOf(s) !== "independent review" && s.output) ?? null;
  const latestReview = [...view.steps].reverse().find((s) => roleOf(s) === "independent review" && s.output) ?? null;
  const reached = {
    accepted: "The reviewer accepted the work.",
    awaiting_owner: "This needs your decision: the review did not settle it, or a step did not finish.",
    owner_accepted: "You accepted the work.",
    owner_rejected: "You rejected the work.",
    in_progress: "Still in progress.",
  }[view.review.state] ?? view.review.state;
  // One step and the chain waiting for the owner: no second tool was asked to check it, so this is simply the tool's reply.
  const unchecked = view.steps.length === 1 && view.review.state === "awaiting_owner" && view.steps[0]!.state === "succeeded" && view.review.note.startsWith("Ready for the owner");
  const outcome = unchecked ? "The tool has replied. No second tool checked this reply, so read it as the tool's own view." : stopped && view.review.state === "in_progress" ? "You stopped this before it finished. Below is what was done up to then." : reached;
  const tools = [...new Set(view.steps.map(nameOf))].join(" and ");
  // Outcome and the latest review come first: they are what the owner (and a later chat's retrieval) needs most.
  const parts: string[] = [
    `**Delegated work** by ${tools} (${e.creative ? "creative work in your video project folder, on copies in a dated subfolder" : e.profile === "read_only" ? "read-only" : e.profile === "research" ? "research: web and files, no changes" : "development in an isolated branch"}${e.repo ? `, repository \`${e.repo}\`` : ""}) · ${view.steps.length} step${view.steps.length === 1 ? "" : "s"}`,
    "", "### Outcome", `${outcome}${view.review.note && view.review.state !== "accepted" && !unchecked ? ` ${view.review.note}` : ""}`, "",
  ];
  if (latestReview) parts.push(`### Latest independent review: ${nameOf(latestReview)}`, meta(latestReview), "", latestReview.output!.trim(), "");
  if (latestWork) parts.push(`### The work${roleOf(latestWork) === "revision" ? " (final revision)" : ""}: ${nameOf(latestWork)}`, meta(latestWork), "", latestWork.output!.trim(), "");
  const earlier = view.steps.filter((s) => s !== latestReview && s !== latestWork);
  if (earlier.length) {
    parts.push("### Earlier steps");
    for (const s of earlier) parts.push(`- ${nameOf(s)}, ${roleOf(s)}: ${meta(s)}${s.output ? `. ${roleOf(s) === "independent review" ? "Review" : "Draft"} summary: ${s.output.replace(/\s+/g, " ").trim().slice(0, 400)}${s.output.length > 400 ? "…" : ""}` : ` (${s.note || s.state})`}`);
    parts.push("");
  }
  parts.push(`Every session, with its full activity and output, is on the Execution page (execution \`${e.id}\`).`);
  return parts.join("\n");
}

/** Live status while the chain runs: which step, which tool, and its latest activity lines. */
export function progressText(view: ChainView | null, logs: (taskId: string) => string[], waiting?: (step: ChainStep) => string | null): string {
  if (!view) return "Starting…";
  const current = [...view.steps].reverse().find((s) => s.state === "running" || s.state === "queued") ?? view.steps[view.steps.length - 1];
  if (!current) return "Starting…";
  const tool = toolOf(current.providerId);
  const name = tool ? executorLabel[tool] : current.providerId;
  const tail = logs(current.taskId).slice(-6).map((l) => `> ${l.slice(0, 240)}`).join("\n");
  const stalled = waiting?.(current) ?? null;
  const pickUp = current.state === "queued" && !stalled ? " (waiting for the desktop worker to pick it up)" : "";
  // A blocked step needs the owner: say why, in the agents host's own words.
  const why = current.state === "blocked" ? `\n\nReason: ${current.note || "not given."} It waits here until you decide in Agents and tasks, or stop it.` : stalled ? `\n\n${stalled}` : "";
  return `**${name}** is ${current.state === "running" ? "working" : current.state}${pickUp}: ${current.title}${why}\n\n${tail}`;
}

export function createExecutions(db: DatabaseSync, store: WorkspaceStore, port: ExecutionPort, clock: () => number = Date.now, clearance?: Record<string, { ok: boolean }>) {
  const get = (owner: string, id: string): ExecutionRow => {
    const r = db.prepare("select * from ws_executions where id = ? and owner = ?").get(id, owner) as Row | undefined;
    if (!r) throw new ExecutionNotFound();
    return rowFrom(r);
  };
  // The worker store returns each job's log oldest first.
  const logLines = (taskId: string) => port.logs(taskId).map((l) => l.line);
  const sessionsOf = (taskId: string) => sessionsFrom(logLines(taskId));
  /** Whether the desktop side explains a stalled step. Null when the host does not report worker presence. */
  const waitingFor = () => {
    const t = port.targets();
    if (t.online === undefined) return () => null;
    return (step: ChainStep) => {
      const held = step.state === "running" ? port.holder?.(step.taskId) ?? null : null;
      return waitingReason(step, { online: t.online === true, installed: t.installed, holderOnline: held?.online ?? null, holderStale: held?.stale ?? null, refusal: t.refusal });
    };
  };

  /** Moves every running execution on: live progress into its reply while it runs, the combined findings when it ends. */
  function sync(): void {
    const rows = db.prepare("select * from ws_executions where state = 'running'").all() as Row[];
    const waiting = rows.length ? waitingFor() : () => null;
    for (const r of rows) {
      const e = rowFrom(r);
      const view = port.chain(e.rootTaskId);
      if (!e.replyId) continue;
      if (view && finished.has(view.review.state)) {
        store.finish(e.replyId, { status: "complete", content: consolidate(e, view, sessionsOf) });
        db.prepare("update ws_executions set state = 'delivered', updated_at = ? where id = ?").run(clock(), e.id);
        store.event({ chatId: e.chatId, kind: "execution_delivered", detail: { execution: e.id, review: view.review.state } });
        continue;
      }
      store.progress(e.replyId, progressText(view, logLines, waiting));
    }
  }
  const timer = setInterval(() => { try { sync(); } catch { /* the next tick retries */ } }, 3000);
  timer.unref?.();

  const self = {
    sync,
    close() { clearInterval(timer); },
    /**
     * What a delegated part binds at approval, for one that carries its context text as well (companion work): where it goes
     * and the digest of every text its steps receive, built exactly as the plan path builds it. Null when it cannot be shown.
     */
    approvalFor(s: { objective: string; context: string | null; repo: string | null; profile: "read_only" | "research" | "develop"; author: ExecutorName; reviewer: ExecutorName }): { agentId: string; project: string; digest: string } | null {
      const targets = port.targets();
      if (!targets.agentId) return null;
      const project = (s.repo ? targets.repos.find((r) => r.id === s.repo)?.project : null) ?? "general";
      const full = s.context ? `${s.objective}${String.fromCharCode(10, 10)}${s.context}` : s.objective;
      const briefs = port.briefs?.({ agentId: targets.agentId, objective: full, title: s.objective.replace(/\s+/g, " ").slice(0, 100), project, repo: s.repo, profile: s.profile }) ?? null;
      if (!briefs) return null;
      const route = routeFor(targets, s.author, s.reviewer);
      return { agentId: targets.agentId, project, digest: approvalDigest({ agentId: targets.agentId, project, repo: s.repo, baseBranch: route.baseBranch, profile: s.profile, author: s.author, authorModel: route.authorModel, reviewer: s.reviewer, reviewerModel: route.reviewerModel, briefs }) };
    },
    /** The agents host's own state for a chain (null when it is gone), whatever became of the chat that asked for it. */
    chainState(rootTaskId: string): string | null { return port.chain(rootTaskId)?.review.state ?? null; },
    /** Stops a chain by its root task, also when its execution row has gone with a deleted chat. */
    cancelRoot(user: SessionUser, rootTaskId: string): void {
      const r = db.prepare("select id from ws_executions where root_task_id = ? and owner = ?").get(rootTaskId, user.id) as Row | undefined;
      if (r) { self.cancel(user, String(r.id)); return; }
      port.cancel(user, rootTaskId);
    },
    targets: () => port.targets(),
    /** Why a tool may not be given work at all (the restricted-executor clearance, as `start` applies it); null when it may. */
    delegationRefusal: (tool: string): string | null => delegationRefusal(tool, clearance),
    budgetFor: (agentId: string) => port.budgetFor?.(agentId),
    /**
     * `approved` is set for a part of an approved plan: the agent and project the owner approved, and the digest of what
     * they approved. The part is refused if either now resolves differently, and the digest goes with the chain so every
     * later step is checked against it when a worker claims it.
     */
    start(user: SessionUser, chatId: string, input: { objective: string; repo: string | null; profile: "read_only" | "research" | "develop"; author: ExecutorName; reviewer: ExecutorName | null; maxRevisions: number; /** Project context sent after the objective. Shown to the owner separately; the chat keeps only the objective. */ context?: string | null; approved?: { agentId: string; project: string; digest: string }; /** Set only by the relay, from its own lookup: the project's stable folder and the earlier session to continue. Not reachable from a request. */ session?: { key: string; resumeId: string | null }; /** Set by companion work: the context text was shown and is part of the approval, so it is sent with an approved part too. */ contextApproved?: boolean; /** Set only by the creative hand-off (`workspace-creative.ts`), after the owner's approval tap. Claude Code, develop access, no repository: it runs in the worker's own creative workspace. */ creative?: { renders: boolean }; /** Set only by Ozo's approval, from its own record: the approval this work is for. Written with the row and unique, so one approval can only ever have one execution. */ ozoProposal?: string }, presetId?: string): ExecutionRow {
      // No reviewer is allowed only for read-only work with no repository and no plan approval. Decided here from the access
      // asked for, never from anything the caller says about review; the routes cannot pass null at all except through the relay.
      if (input.reviewer === null && (input.profile !== "read_only" || input.repo || input.approved)) throw new ExecutionRefused("Only read-only work with no repository can run without a second tool checking it.");
      // ChatGPT never reviews: it is read-only and cannot see a repository. Refused here, whatever route the request came by.
      if (input.reviewer === "chatgpt") throw new ExecutionRefused("ChatGPT cannot review work. Choose another tool to review it.");
      if (input.author === input.reviewer) throw new ExecutionRefused("The reviewer must be a different tool from the one doing the work.");
      // The shared boundary for every way of starting work (relay, forward, approved hops, plans, device work): a tool that cannot be held to reading only is refused before anything is created.
      for (const tool of [input.author, input.reviewer]) { const why = tool ? delegationRefusal(tool, clearance) : null; if (why) throw new ExecutionRefused(why); }
      if (port.stopped()) throw new ExecutionRefused("The global stop is on, so nothing new can start.");
      const chat = store.chat(user.id, chatId);
      // Claude Code, Codex, Gemini and Grok all send the work to their providers' servers; only OpenCode stays on this computer,
      // and the reviewer must be a different tool, so a private chat can never be handed over.
      if (chat.localOnly) throw new ExecutionRefused("This conversation is private to your computer, and the coding agents send work to their providers. Start a normal chat to hand work over.");
      const targets = port.targets();
      if (!targets.agentId) throw new ExecutionRefused("No agent is set up to receive delegated work.");
      if (input.creative && (input.author !== "claude_code" || input.profile !== "develop" || input.repo || input.approved || input.session)) throw new ExecutionRefused("Creative work runs only on Claude Code, with development access, no repository and no plan.");
      const repo = input.repo ? targets.repos.find((r) => r.id === input.repo) : null;
      if (input.repo && !repo) throw new ExecutionRefused("That repository is not approved for delegated work.");
      if (input.profile === "develop" && !targets.develop) throw new ExecutionRefused("Development access is switched off on this server until it has been shown working. Use read-only or research.");
      if (input.profile === "develop" && !repo && !input.creative) throw new ExecutionRefused("Development needs an approved repository, so it can run in its own branch.");
      const project = repo?.project ?? (input.creative ? "creative" : "general");
      if (input.approved && (input.approved.agentId !== targets.agentId || input.approved.project !== project)) {
        throw new ExecutionRefused("Where this part would go changed after you approved the plan (a different agent or project is set up now), so it was not started. Propose the plan again.");
      }
      // OpenCode runs a local model, so it needs a model the worker has enabled; the cloud tools use their own default.
      const route = routeFor(targets, input.author, input.reviewer ?? input.author);
      if (route.missingLocalModel) throw new ExecutionRefused("OpenCode has no local model enabled on the desktop worker.");
      const exchange = store.addExchange(user.id, chatId, { parentId: chat.headId, content: input.objective });
      store.setAutoTitle(chatId, input.objective);
      let rootTaskId: string;
      try {
        ({ rootTaskId } = port.delegate(user, {
          agentId: targets.agentId, title: input.objective.replace(/\s+/g, " ").slice(0, 100), objective: input.creative ? creativeBrief(input.objective) : input.context && (!input.approved || input.contextApproved) ? `${input.objective}${String.fromCharCode(10, 10)}${input.context}` : input.objective, project, repo: repo?.id ?? null, baseBranch: route.baseBranch,
          profile: input.profile, author: input.author, reviewer: input.reviewer, authorModel: route.authorModel, reviewerModel: route.reviewerModel, maxRevisions: input.maxRevisions, timeoutMs: chainTimeoutMs,
          ...(input.approved ? { approval: input.approved.digest } : {}),
          ...(input.session && !input.approved ? { session: input.session } : {}),
          ...(input.creative ? { creative: input.creative } : {}),
        }));
      } catch (err) {
        // The request is already in the chat: say plainly that it was not handed over, rather than leaving it waiting forever.
        store.finish(exchange.reply.id, { status: "failed", content: `This was not handed to the agents: ${err instanceof Error ? err.message : "the agents host refused it"}` });
        throw err;
      }
      store.route(exchange.reply.id, "execution", input.reviewer ? `${input.author}+${input.reviewer}` : input.author, input.reviewer ? `Delegated to ${executorLabel[input.author]} on the desktop worker, reviewed independently by ${executorLabel[input.reviewer]}.` : `Delegated to ${executorLabel[input.author]} on the desktop worker. No second tool checks this reply.`, []);
      const id = presetId ?? randomUUID();
      const t = clock();
      db.prepare("insert into ws_executions (id, owner, chat_id, reply_id, root_task_id, objective, project, repo, profile, author, reviewer, state, created_at, updated_at, creative, ozo_proposal) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'running', ?, ?, ?, ?)")
        .run(id, user.id, chatId, exchange.reply.id, rootTaskId, input.objective, project, repo?.id ?? null, input.profile, input.author, input.reviewer ?? "none", t, t, input.creative ? 1 : 0, input.ozoProposal ?? null);
      store.progress(exchange.reply.id, "Queued for the desktop worker…");
      store.event({ chatId, kind: "execution_started", detail: { execution: id, rootTaskId, author: input.author, reviewer: input.reviewer, profile: input.profile } });
      return get(user.id, id);
    },
    list(owner: string, chatId?: string | null) {
      const rows = (chatId
        ? db.prepare("select * from ws_executions where owner = ? and chat_id = ? order by created_at desc, rowid desc limit 100").all(owner, chatId)
        : db.prepare("select * from ws_executions where owner = ? order by created_at desc limit 100").all(owner)) as Row[];
      return rows.map(rowFrom).map((e) => {
        const view = port.chain(e.rootTaskId);
        return { ...e, review: view?.review.state ?? null, steps: (view?.steps ?? []).map((s) => ({ taskId: s.taskId, title: s.title, tool: toolOf(s.providerId), state: s.state, startedAt: s.startedAt, finishedAt: s.finishedAt })) };
      });
    },
    /** Everything about one execution: each session, its activity log, output and cost basis. */
    detail(owner: string, id: string) {
      const e = get(owner, id);
      const view = port.chain(e.rootTaskId);
      const waiting = e.state === "running" ? waitingFor() : () => null;
      const steps = (view?.steps ?? []).map((s) => {
        const lines = port.logs(s.taskId).map((l) => ({ ...l, line: tidyPath(l.line) }));
        return { ...s, tool: toolOf(s.providerId), sessions: sessionsFrom(lines.map((l) => l.line)), resume: resumeFrom(lines.map((l) => l.line)), activity: lines.slice(-400), waiting: waiting(s) };
      });
      return { execution: e, review: view?.review ?? null, steps };
    },
    note(user: SessionUser, id: string, text: string) {
      const e = get(user.id, id);
      // Work a device started was approved as shown: a note would change what the providers receive.
      if (db.prepare("select 1 from companion_work_executions where execution_id = ?").get(id)) throw new ExecutionRefused("This work was started from a desktop device and runs exactly as that device approved it. A note would change what the tools receive. Stop it and ask again instead.");
      if (e.state !== "running") throw new ExecutionRefused("This execution has finished, so there is no next step to give a note to.");
      try { return port.note(user, e.rootTaskId, text); } catch (err) {
        const code = err instanceof Error ? err.message : "";
        if (code === "no_agent_step_left") throw new ExecutionRefused("No agent step is left in this chain, so nobody would read the note. Stop it and start again with a new brief instead.");
        if (code === "brief_full") throw new ExecutionRefused("The brief is full. Stop it and start again with a shorter brief.");
        if (code === "chain_not_running") throw new ExecutionRefused("This chain is no longer running.");
        if (code === "approved_plan_part") throw new ExecutionRefused("This is part of a plan you approved, and it runs exactly as approved: a note would change what the tools receive. Stop the plan and propose it again with the change instead.");
        throw err;
      }
    },
    cancel(user: SessionUser, id: string) {
      const e = get(user.id, id);
      if (e.state !== "running") return e;
      port.cancel(user, e.rootTaskId);
      const view = port.chain(e.rootTaskId);
      if (e.replyId) store.finish(e.replyId, { status: "cancelled", content: view ? consolidate(e, view, sessionsOf, true) : "Stopped before it started." });
      db.prepare("update ws_executions set state = 'stopped', updated_at = ? where id = ?").run(clock(), e.id);
      return get(user.id, id);
    },
  };
  return self;
}
export type Executions = ReturnType<typeof createExecutions>;
export class ExecutionNotFound extends Error {}
export class ExecutionRefused extends Error {}
