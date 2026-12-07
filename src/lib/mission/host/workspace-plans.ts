import type { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { writeAudit, type SessionUser } from "./auth.ts";
import type { WorkspaceStore } from "./workspace-store.ts";
import { ExecutionRefused, type ExecutionPort, type Executions } from "./workspace-executions.ts";
import { planDigest, planLimits, planToolLabel, planTools, proposePlan, readySteps, type PlanProfile, type PlanStep, type PlanTool } from "../workspace/plan.ts";

/**
 * Agent plans in a chat. Ozo proposes which agents take each part of a request (rule-based, from what the desktop worker
 * reports and what has run here); the owner approves the exact plan; then each part runs as an ordinary delegated
 * execution. Independent parts run at the same time up to the plan's limit (at most two), and a part that waits for
 * another starts only once that one was accepted.
 *
 * Ozo stays read-only: proposing writes nothing but the proposal. Approval is the owner's, bound to the plan's digest, and
 * every step still goes through the agents host's gates, budgets, repository limits and global stop. After a global stop
 * nothing further starts, and a plan never restarts by itself.
 */
type Row = Record<string, unknown>;
export type PlanRow = { id: string; owner: string; chatId: string; objective: string; state: "proposed" | "running" | "finished" | "cancelled" | "discarded"; maxParallel: number; digest: string; notes: string[]; approvedBy: string | null; approvedAt: number | null; createdAt: number; updatedAt: number };
export type PlanStepRow = PlanStep & { state: "waiting" | "running" | "done" | "skipped" | "stopped"; executionId: string | null; outcome: string };

const planFrom = (r: Row): PlanRow => ({
  id: String(r.id), owner: String(r.owner), chatId: String(r.chat_id), objective: String(r.objective), state: String(r.state) as PlanRow["state"], maxParallel: Number(r.max_parallel),
  digest: String(r.digest), notes: JSON.parse(String(r.notes)) as string[], approvedBy: (r.approved_by as string) ?? null, approvedAt: r.approved_at == null ? null : Number(r.approved_at), createdAt: Number(r.created_at), updatedAt: Number(r.updated_at),
});
const stepFrom = (r: Row): PlanStepRow => ({
  idx: Number(r.idx), objective: String(r.objective), author: String(r.author) as PlanTool, reviewer: String(r.reviewer) as PlanTool, profile: String(r.profile) as PlanProfile, repo: (r.repo as string) ?? null,
  after: JSON.parse(String(r.after)) as number[], reasons: JSON.parse(String(r.reasons)) as string[], state: String(r.state) as PlanStepRow["state"], executionId: (r.execution_id as string) ?? null, outcome: String(r.outcome),
});

export class PlanNotFound extends Error {}

export function createPlans(db: DatabaseSync, store: WorkspaceStore, executions: Executions, port: ExecutionPort, clock: () => number = Date.now) {
  const get = (owner: string, id: string): PlanRow => {
    const r = db.prepare("select * from ws_plans where id = ? and owner = ?").get(id, owner) as Row | undefined;
    if (!r) throw new PlanNotFound();
    return planFrom(r);
  };
  const stepsOf = (id: string) => (db.prepare("select * from ws_plan_steps where plan_id = ? order by idx").all(id) as Row[]).map(stepFrom);
  const setStep = (planId: string, idx: number, patch: { state: PlanStepRow["state"]; executionId?: string | null; outcome?: string }) =>
    db.prepare("update ws_plan_steps set state = ?, execution_id = coalesce(?, execution_id), outcome = coalesce(?, outcome) where plan_id = ? and idx = ?").run(patch.state, patch.executionId ?? null, patch.outcome ?? null, planId, idx);
  const setPlan = (id: string, state: PlanRow["state"]) => db.prepare("update ws_plans set state = ?, updated_at = ? where id = ?").run(state, clock(), id);
  const view = (p: PlanRow) => ({ ...p, steps: stepsOf(p.id).map((s) => ({ ...s, authorLabel: planToolLabel(s.author), reviewerLabel: planToolLabel(s.reviewer) })) });

  /** The approving owner acts for every later step: the plan named each step's tools, and the owner approved exactly that. */
  const actorFor = (p: PlanRow): SessionUser => ({ id: p.owner, email: p.approvedBy ?? "", role: "operator", sessionId: "", expiresAt: 0, preview: false } as SessionUser);

  /** Moves running plans on: records finished parts, skips parts whose earlier part was not accepted, starts what is ready. */
  function advance(p: PlanRow): void {
    if (p.state !== "running") return;
    if (port.stopped()) {
      // The global stop cancels the running steps itself. Nothing waiting starts, now or after a release.
      for (const s of stepsOf(p.id)) if (s.state === "waiting") setStep(p.id, s.idx, { state: "skipped", outcome: "global_stop" });
      for (const s of stepsOf(p.id)) if (s.state === "running") setStep(p.id, s.idx, { state: "stopped", outcome: "global_stop" });
      setPlan(p.id, "cancelled");
      store.event({ chatId: p.chatId, kind: "plan_stopped", detail: { plan: p.id, why: "global stop" } });
      return;
    }
    for (const s of stepsOf(p.id)) {
      if (s.state !== "running" || !s.executionId) continue;
      const e = executions.list(p.owner, p.chatId).find((x) => x.id === s.executionId);
      if (!e) { setStep(p.id, s.idx, { state: "stopped", outcome: "missing" }); continue; }
      if (e.state === "delivered") setStep(p.id, s.idx, { state: "done", outcome: e.review ?? "unknown" });
      else if (e.state === "stopped") setStep(p.id, s.idx, { state: "stopped", outcome: "stopped" });
    }
    // Skips cascade: a part waiting for a skipped part is skipped on the next pass, so repeat until nothing changes.
    for (let pass = 0; pass < planLimits.steps + 1; pass++) {
      const { start, skip } = readySteps(stepsOf(p.id), p.maxParallel);
      for (const k of skip) setStep(p.id, k.idx, { state: "skipped", outcome: k.why });
      for (const idx of start) {
        const s = stepsOf(p.id).find((x) => x.idx === idx)!;
        try {
          const e = executions.start(actorFor(p), p.chatId, { objective: s.objective, repo: s.repo, profile: s.profile, author: s.author, reviewer: s.reviewer, maxRevisions: 1 });
          setStep(p.id, idx, { state: "running", executionId: e.id });
        } catch (err) {
          // Refused now (a tool went offline, the repository was withdrawn, the stop is on): say so; later parts that wait for it are skipped.
          setStep(p.id, idx, { state: "skipped", outcome: `Not started: ${err instanceof ExecutionRefused ? err.message : err instanceof Error ? `the agents host refused it (${err.message})` : "refused"}`.slice(0, 300) });
        }
      }
      if (!skip.length && !start.length) break;
    }
    if (stepsOf(p.id).every((s) => s.state !== "waiting" && s.state !== "running")) {
      setPlan(p.id, "finished");
      store.event({ chatId: p.chatId, kind: "plan_finished", detail: { plan: p.id, steps: stepsOf(p.id).map((s) => ({ idx: s.idx, state: s.state, outcome: s.outcome })) } });
    }
  }

  function sync(): void {
    executions.sync();
    for (const r of db.prepare("select * from ws_plans where state = 'running'").all() as Row[]) advance(planFrom(r));
  }
  const timer = setInterval(() => { try { sync(); } catch { /* the next tick retries */ } }, 3000);
  timer.unref?.();

  return {
    sync,
    close() { clearInterval(timer); },
    /** Ozo's proposal for a request in this chat. Nothing runs and nothing is sent anywhere: it is stored for the owner to decide. */
    propose(user: SessionUser, chatId: string, input: { objective: string; repo: string | null }) {
      const chat = store.chat(user.id, chatId);
      if (chat.localOnly) throw new ExecutionRefused("This conversation is private to your computer, and the coding agents send work to their providers. Start a normal chat to hand work over.");
      const targets = port.targets();
      if (!targets.agentId) throw new ExecutionRefused("No agent is set up to receive delegated work.");
      if (input.repo && !targets.repos.some((r) => r.id === input.repo)) throw new ExecutionRefused("That repository is not approved for delegated work.");
      const proposal = proposePlan({ objective: input.objective, repo: input.repo, available: targets.installed, online: targets.online ?? targets.installed.length > 0, measured: port.measured?.() ?? {}, workerSteps: targets.parallel ?? 1 });
      const id = randomUUID();
      const t = clock();
      const digest = planDigest(proposal);
      // A proposal with blockers is kept for the record but cannot be approved.
      db.prepare("insert into ws_plans (id, owner, chat_id, objective, state, max_parallel, digest, notes, approved_by, approved_at, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?, null, null, ?, ?)")
        .run(id, user.id, chatId, input.objective.slice(0, planLimits.objectiveChars), proposal.blockers.length ? "discarded" : "proposed", proposal.maxParallel, digest, JSON.stringify([...proposal.blockers.map((b) => `Blocked: ${b}`), ...proposal.notes]), t, t);
      for (const s of proposal.steps) {
        db.prepare("insert into ws_plan_steps (plan_id, idx, objective, author, reviewer, profile, repo, after, reasons, state, execution_id, outcome) values (?, ?, ?, ?, ?, ?, ?, ?, ?, 'waiting', null, '')")
          .run(id, s.idx, s.objective, s.author, s.reviewer, s.profile, s.repo, JSON.stringify(s.after), JSON.stringify(s.reasons));
      }
      store.event({ chatId, kind: "plan_proposed", detail: { plan: id, steps: proposal.steps.length, blockers: proposal.blockers.length } });
      return { ...view(get(user.id, id)), blockers: proposal.blockers };
    },
    /**
     * The owner approves the plan they saw (its digest), optionally choosing different tools for a part. Every choice is
     * checked as if the owner had picked it in the message box; development access is never added here.
     */
    approve(user: SessionUser, id: string, input: { digest: string; changes?: { idx: number; author?: PlanTool; reviewer?: PlanTool }[] }) {
      const p = get(user.id, id);
      if (p.state !== "proposed") throw new ExecutionRefused("This plan is no longer waiting for approval.");
      if (input.digest !== p.digest) throw new ExecutionRefused("The plan changed since you looked at it. Open it again before approving.");
      if (port.stopped()) throw new ExecutionRefused("The global stop is on, so nothing new can start.");
      const steps = stepsOf(id);
      const targets = port.targets();
      for (const c of input.changes ?? []) {
        const s = steps.find((x) => x.idx === c.idx);
        if (!s) throw new ExecutionRefused("That part is not in the plan.");
        if (c.author) s.author = c.author;
        if (c.reviewer) s.reviewer = c.reviewer;
      }
      for (const s of steps) {
        if (!(planTools as readonly string[]).includes(s.author) || !(planTools as readonly string[]).includes(s.reviewer)) throw new ExecutionRefused("Only Claude Code, Codex, Gemini and Grok can take part in a plan.");
        if (s.author === s.reviewer) throw new ExecutionRefused(`Part ${s.idx + 1}: the reviewer must be a different tool from the one doing the work.`);
        if (!targets.installed.includes(s.author) || !targets.installed.includes(s.reviewer)) throw new ExecutionRefused(`Part ${s.idx + 1}: ${planToolLabel(targets.installed.includes(s.author) ? s.reviewer : s.author)} is not available on an online desktop worker now.`);
      }
      const finalDigest = planDigest({ steps, maxParallel: p.maxParallel });
      const t = clock();
      db.exec("begin immediate");
      try {
        const res = db.prepare("update ws_plans set state = 'running', digest = ?, approved_by = ?, approved_at = ?, updated_at = ? where id = ? and state = 'proposed'").run(finalDigest, user.email, t, t, id);
        if (Number(res.changes) !== 1) throw new ExecutionRefused("This plan is no longer waiting for approval.");
        for (const s of steps) db.prepare("update ws_plan_steps set author = ?, reviewer = ? where plan_id = ? and idx = ?").run(s.author, s.reviewer, id, s.idx);
        db.exec("commit");
      } catch (err) {
        try { db.exec("rollback"); } catch { /* already rolled back */ }
        throw err;
      }
      writeAudit(db, user.email, "Agent plan approved", `${id} digest ${finalDigest}${finalDigest !== p.digest ? ` (proposed ${p.digest}, tools changed by the owner)` : ""}: ${steps.map((s) => `${s.idx + 1} ${s.author}/${s.reviewer} ${s.profile}`).join("; ")}`.slice(0, 600));
      store.event({ chatId: p.chatId, kind: "plan_approved", detail: { plan: id, digest: finalDigest } });
      advance(get(user.id, id));
      return view(get(user.id, id));
    },
    discard(user: SessionUser, id: string) {
      const p = get(user.id, id);
      if (p.state !== "proposed") throw new ExecutionRefused("Only a plan waiting for approval can be discarded.");
      setPlan(id, "discarded");
      return view(get(user.id, id));
    },
    /** Stops every running part and starts nothing more. */
    cancel(user: SessionUser, id: string) {
      const p = get(user.id, id);
      if (p.state !== "running") return view(p);
      for (const s of stepsOf(id)) {
        if (s.state === "running" && s.executionId) { executions.cancel(user, s.executionId); setStep(id, s.idx, { state: "stopped", outcome: "stopped" }); }
        else if (s.state === "waiting") setStep(id, s.idx, { state: "skipped", outcome: "You stopped the plan before this part started." });
      }
      setPlan(id, "cancelled");
      writeAudit(db, user.email, "Agent plan stopped", id);
      store.event({ chatId: p.chatId, kind: "plan_stopped", detail: { plan: id, why: "owner" } });
      return view(get(user.id, id));
    },
    list(owner: string, chatId?: string | null) {
      const rows = (chatId
        ? db.prepare("select * from ws_plans where owner = ? and chat_id = ? order by created_at desc limit 50").all(owner, chatId)
        : db.prepare("select * from ws_plans where owner = ? order by created_at desc limit 50").all(owner)) as Row[];
      return rows.map(planFrom).map(view);
    },
    get: (owner: string, id: string) => view(get(owner, id)),
  };
}
export type Plans = ReturnType<typeof createPlans>;
