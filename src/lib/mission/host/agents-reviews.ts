import type { DatabaseSync } from "node:sqlite";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { writeAudit, type SessionUser } from "./auth.ts";
import { AgentsError } from "./agents-store.ts";
import { independent, nextStep, parseVerdict, reviewLimits, reviewPrompt, revisionPrompt, type Verdict } from "../agents/review.ts";
import { untrustedText } from "../agents/policy.ts";

/** Every verdict and owner decision names the exact work it applies to, so a later change cannot inherit an approval. */
export const workDigest = (work: string) => createHash("sha256").update(work).digest("hex").slice(0, 16);

/**
 * Review chains. A reviewed task runs as: author task → review task by a different provider family → at most two
 * revisions → accepted, or the owner decides. Every step is an ordinary agents task, so it goes through the same gates,
 * budgets, global stop and claim as everything else. The chain only records state and creates the next task.
 */
const routeSchema = z.strictObject({ providerId: z.string().max(60), modelId: z.string().max(120) });
export type ReviewRoute = z.infer<typeof routeSchema>;
/** On a task: who reviews it. "owner" means the owner reviews by hand. */
export const reviewRequest = z.strictObject({
  reviewer: z.union([routeSchema, z.literal("owner")]),
  maxRevisions: z.number().int().min(0).max(reviewLimits.maxRevisions).default(reviewLimits.maxRevisions),
  criteria: z.string().max(2000).default(""),
});
export type ReviewRequest = z.infer<typeof reviewRequest>;

export type ReviewChain = {
  id: string; rootTaskId: string; currentTaskId: string; phase: "author" | "review"; revisions: number; maxRevisions: number;
  authorRoute: ReviewRoute; reviewerRoute: ReviewRoute | null; state: "in_progress" | "accepted" | "awaiting_owner" | "owner_accepted" | "owner_rejected";
  note: string; lastVerdict: Verdict | null; history: { at: number; taskId: string; step: string; detail: string }[]; createdAt: number; updatedAt: number;
};

/**
 * The input a chain step after the first is created with, from the chain's record: a review of the latest work, or a
 * revision answering the reviewer's findings. `revisions` is the chain's count once the step exists. The approval check
 * for a part of an approved plan rebuilds it the same way and compares it with the step's own input.
 */
/** The name a later step of a chain is given (before ": <root title>"); `revisions` as the chain records it for that step. */
export function chainStepTitle(kind: "review" | "revision", revisions: number): string {
  return kind === "review" ? `Review ${revisions ? `revision ${revisions}` : "work"}` : `Revision ${revisions}`;
}

export function chainStepInput(kind: "review" | "revision", c: { brief: string; lastAuthorOutput: string; revisions: number; maxRevisions: number; lastVerdict: Verdict | null }): string | null {
  if (kind === "review") return reviewPrompt({ brief: c.brief, work: c.lastAuthorOutput, round: c.revisions + 1 });
  const step = nextStep(c.lastVerdict, c.revisions - 1, c.maxRevisions);
  return step.next === "revise" ? revisionPrompt({ brief: c.brief, previous: c.lastAuthorOutput, findings: step.findings, round: c.revisions }) : null;
}

/** Creates the next task in a chain. Supplied by the agents router so the task gets the root task's agent, budget and workspace. */
export type Spawn = (chain: { rootTaskId: string; createdBy: string }, next: { title: string; input: string; route: ReviewRoute; kind: "review" | "revision" }) => string;

export function createReviewStore(db: DatabaseSync, clock: () => number = Date.now) {
  const toChain = (r: Record<string, unknown>): ReviewChain => ({
    id: String(r.id), rootTaskId: String(r.root_task_id), currentTaskId: String(r.current_task_id), phase: String(r.phase) as ReviewChain["phase"], revisions: Number(r.revisions),
    maxRevisions: Number(r.max_revisions), authorRoute: JSON.parse(String(r.author_route)), reviewerRoute: r.reviewer_route == null ? null : JSON.parse(String(r.reviewer_route)),
    state: String(r.state) as ReviewChain["state"], note: String(r.state_note), lastVerdict: r.last_verdict == null ? null : JSON.parse(String(r.last_verdict)),
    history: JSON.parse(String(r.history)), createdAt: Number(r.created_at), updatedAt: Number(r.updated_at),
  });
  const row = (sql: string, ...args: (string | number)[]) => db.prepare(sql).get(...args) as Record<string, unknown> | undefined;
  const byTask = (taskId: string) => { const r = row("select * from agent_reviews where current_task_id=? and state='in_progress'", taskId); return r ? { chain: toChain(r), raw: r } : null; };
  function update(id: string, patch: Partial<{ current_task_id: string; phase: string; revisions: number; state: string; state_note: string; last_verdict: string | null; last_author_output: string }>, step: { taskId: string; step: string; detail: string }) {
    const r = row("select history from agent_reviews where id=?", id)!;
    const history = [...JSON.parse(String(r.history)), { at: clock(), ...step }].slice(-20);
    const sets = Object.keys(patch).map((k) => `${k}=?`);
    db.prepare(`update agent_reviews set ${[...sets, "history=?", "updated_at=?"].join(",")} where id=?`).run(...(Object.values(patch) as (string | number | null)[]), JSON.stringify(history), clock(), id);
  }

  return {
    /** Starts a chain for a task that was just created. A reviewer from the author's own provider family is refused. */
    open(rootTaskId: string, author: ReviewRoute, request: ReviewRequest, brief: string, createdBy: string): string {
      if (request.reviewer !== "owner" && !independent(author, request.reviewer)) throw new AgentsError(400, "reviewer_not_independent");
      const id = `rv-${randomUUID().replaceAll("-", "").slice(0, 12)}`;
      const now = clock();
      const fullBrief = request.criteria ? `${brief}\n\nAcceptance criteria:\n${request.criteria}` : brief;
      db.prepare("insert into agent_reviews(id,root_task_id,current_task_id,phase,revisions,max_revisions,author_route,reviewer_route,brief,state,history,created_by,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?)").run(
        id, rootTaskId, rootTaskId, "author", 0, request.maxRevisions, JSON.stringify(author), request.reviewer === "owner" ? null : JSON.stringify(request.reviewer),
        untrustedText(fullBrief).slice(0, reviewLimits.briefChars), "in_progress", JSON.stringify([{ at: now, taskId: rootTaskId, step: "author", detail: "Work started." }]), createdBy, now, now,
      );
      return id;
    },

    /** Called after any task succeeds. Moves the chain on, creating the next task when one is needed. */
    afterComplete(taskId: string, output: string, spawn: Spawn) {
      const found = byTask(taskId);
      if (!found) return;
      const { chain, raw } = found;
      const base = { rootTaskId: chain.rootTaskId, createdBy: String(raw.created_by) };
      const brief = String(raw.brief);
      if (chain.phase === "author") {
        const work = untrustedText(output).slice(0, reviewLimits.workChars);
        const digest = workDigest(work);
        if (!chain.reviewerRoute) {
          update(chain.id, { state: "awaiting_owner", state_note: "Ready for the owner's review.", last_author_output: work }, { taskId, step: "author_done", detail: `Work ${digest}. Waiting for the owner.` });
          return;
        }
        const next = spawn(base, { title: chainStepTitle("review", chain.revisions), input: chainStepInput("review", { brief, lastAuthorOutput: work, revisions: chain.revisions, maxRevisions: chain.maxRevisions, lastVerdict: null })!, route: chain.reviewerRoute, kind: "review" });
        update(chain.id, { phase: "review", current_task_id: next, last_author_output: work }, { taskId, step: "author_done", detail: `Work ${digest}. Sent to ${chain.reviewerRoute.providerId} for review as ${next}.` });
        return;
      }
      const verdict = parseVerdict(output);
      const step = nextStep(verdict, chain.revisions, chain.maxRevisions);
      const verdictJson = verdict ? JSON.stringify(verdict) : null;
      const on = `On work ${workDigest(String(raw.last_author_output ?? ""))}.`;
      if (step.next === "accept") { update(chain.id, { state: "accepted", state_note: step.why, last_verdict: verdictJson }, { taskId, step: "accepted", detail: `${step.why} ${on}` }); return; }
      if (step.next === "owner") { update(chain.id, { state: "awaiting_owner", state_note: step.why, last_verdict: verdictJson }, { taskId, step: "to_owner", detail: `${step.why} ${on}` }); return; }
      const round = chain.revisions + 1;
      const next = spawn(base, { title: chainStepTitle("revision", round), input: chainStepInput("revision", { brief, lastAuthorOutput: String(raw.last_author_output), revisions: round, maxRevisions: chain.maxRevisions, lastVerdict: verdict })!, route: chain.authorRoute, kind: "revision" });
      update(chain.id, { phase: "author", current_task_id: next, revisions: round, last_verdict: verdictJson }, { taskId, step: "revise", detail: `${step.why} On work ${workDigest(String(raw.last_author_output ?? ""))}. Revision task ${next}.` });
    },

    /**
     * The owner steers a chain that is still running. The note joins the brief, so the next agent step (a review, or a
     * revision if the reviewer asks for one) reads it as the owner's instruction. The step running now cannot see it: a
     * headless session takes no input once it has started. Refused when no agent step can follow.
     */
    addNote(rootTaskId: string, text: string, by: string): { next: "review" | "revision" } {
      const r = row("select * from agent_reviews where root_task_id=? and state='in_progress' order by updated_at desc limit 1", rootTaskId);
      if (!r) throw new AgentsError(409, "chain_not_running");
      const chain = toChain(r);
      if (chain.phase === "author" && !chain.reviewerRoute) throw new AgentsError(409, "no_agent_step_left");
      if (chain.phase === "review" && chain.revisions >= chain.maxRevisions) throw new AgentsError(409, "no_agent_step_left");
      const note = untrustedText(text).trim().slice(0, 1000);
      if (!note) throw new AgentsError(400, "note_empty");
      const at = new Date(clock()).toISOString().slice(11, 16);
      const brief = `${String(r.brief)}\n\nOwner's note, added during the run (${at} UTC):\n${note}`;
      if (brief.length > reviewLimits.briefChars) throw new AgentsError(409, "brief_full");
      db.prepare("update agent_reviews set brief=? where id=?").run(brief, chain.id);
      update(chain.id, {}, { taskId: chain.currentTaskId, step: "owner_note", detail: note });
      writeAudit(db, by, "Note added to a running chain", chain.id);
      return { next: chain.phase === "author" ? "review" : "revision" };
    },

    /** A step that ended without success (failed, timed out, cancelled) hands the chain to the owner. */
    reconcile(taskState: (taskId: string) => string | null) {
      for (const r of db.prepare("select * from agent_reviews where state='in_progress'").all()) {
        const chain = toChain(r);
        const s = taskState(chain.currentTaskId);
        if (s === null || s === "failed" || s === "timed_out" || s === "cancelled") {
          update(chain.id, { state: "awaiting_owner", state_note: `The ${chain.phase} step ended ${s ?? "missing"}.` }, { taskId: chain.currentTaskId, step: "to_owner", detail: `Step ended ${s ?? "missing"}.` });
        }
      }
    },

    decide(user: SessionUser, id: string, accept: boolean, note: string) {
      const r = row("select * from agent_reviews where id=?", id);
      if (!r) throw new AgentsError(404, "not_found");
      if (String(r.state) !== "awaiting_owner" && String(r.state) !== "accepted") throw new AgentsError(409, "not_awaiting_owner");
      const state = accept ? "owner_accepted" : "owner_rejected";
      update(id, { state, state_note: untrustedText(note).slice(0, 300) || (accept ? "Accepted by the owner." : "Rejected by the owner.") }, { taskId: String(r.current_task_id), step: state, detail: `By ${user.email}, on work ${workDigest(String(r.last_author_output ?? ""))}.` });
      writeAudit(db, user.email, accept ? "Review accepted" : "Review rejected", id);
    },

    list: (): ReviewChain[] => db.prepare("select * from agent_reviews order by updated_at desc limit 100").all().map(toChain),
    forTask: (taskId: string) => { const r = row("select * from agent_reviews where root_task_id=? or current_task_id=? order by updated_at desc limit 1", taskId, taskId); return r ? toChain(r) : null; },
    /** The chain's working record (the brief later steps read, notes included, and the latest work), for the approval check. */
    record(chainId: string): { brief: string; lastAuthorOutput: string } | null {
      const r = row("select brief, last_author_output from agent_reviews where id=?", chainId);
      return r ? { brief: String(r.brief), lastAuthorOutput: String(r.last_author_output ?? "") } : null;
    },
  };
}
export type ReviewStore = ReturnType<typeof createReviewStore>;
