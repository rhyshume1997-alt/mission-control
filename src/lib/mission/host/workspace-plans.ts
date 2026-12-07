import type { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { writeAudit, type SessionUser } from "./auth.ts";
import type { WorkspaceStore } from "./workspace-store.ts";
import { ExecutionRefused, routeFor, type ExecutionPort, type Executions } from "./workspace-executions.ts";
import { approvalDigest, planDigest, planLimits, planToolLabel, planTools, proposePlan, readySteps, type PlanProfile, type PlanStep, type PlanTool, type StepSelection } from "../workspace/plan.ts";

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
  selection: r.selection ? JSON.parse(String(r.selection)) as StepSelection : null,
});

export class PlanNotFound extends Error {}

/**
 * True when the task belongs to a part of a plan that was stopped (by the owner or the global stop). The worker routes
 * ask this as well as the task's own state, so a step of a stopped plan is never started, renewed or accepted even if
 * its chain was created concurrently with the stop.
 */
export function planStoppedFor(db: DatabaseSync, taskId: string): boolean {
  if (!db.prepare("select 1 from sqlite_master where type='table' and name='ws_plans'").get()) return false;
  return Boolean(db.prepare(`select 1 from ws_plan_steps s join ws_plans p on p.id = s.plan_id join ws_executions e on e.id = s.execution_id
    where p.state = 'cancelled' and (e.root_task_id = ?1 or e.root_task_id in (select root_task_id from agent_reviews where current_task_id = ?1))
    limit 1`).get(taskId));
}

export function createPlans(db: DatabaseSync, store: WorkspaceStore, executions: Executions, port: ExecutionPort, clock: () => number = Date.now) {
  /**
   * One immediate transaction (joining one already open). Every plan transition, every dispatch and every stop runs in
   * one, so they are serialised against each other and against the agents host, on this host or another on the database.
   */
  function immediate<T>(body: () => T): T {
    if (db.isTransaction) return body();
    db.exec("begin immediate");
    try {
      const out = body();
      db.exec("commit");
      return out;
    } catch (err) {
      if (db.isTransaction) db.exec("rollback");
      throw err;
    }
  }
  const get = (owner: string, id: string): PlanRow => {
    const r = db.prepare("select * from ws_plans where id = ? and owner = ?").get(id, owner) as Row | undefined;
    if (!r) throw new PlanNotFound();
    return planFrom(r);
  };
  const stepsOf = (id: string) => (db.prepare("select * from ws_plan_steps where plan_id = ? order by idx").all(id) as Row[]).map(stepFrom);
  const setStep = (planId: string, idx: number, patch: { state: PlanStepRow["state"]; executionId?: string | null; outcome?: string }) =>
    db.prepare("update ws_plan_steps set state = ?, execution_id = coalesce(?, execution_id), outcome = coalesce(?, outcome) where plan_id = ? and idx = ?").run(patch.state, patch.executionId ?? null, patch.outcome ?? null, planId, idx);
  /** A plan moves only from the state the caller saw: a stop's `cancelled` is never overwritten by `finished`. */
  const setPlan = (id: string, from: PlanRow["state"], to: PlanRow["state"]) => Number(db.prepare("update ws_plans set state = ?, updated_at = ? where id = ? and state = ?").run(to, clock(), id, from).changes) === 1;
  const planNow = (id: string): PlanRow | null => { const r = db.prepare("select * from ws_plans where id = ?").get(id) as Row | undefined; return r ? planFrom(r) : null; };
  /** The exact text each tool would receive for a part, as the agents host would build it. */
  const briefsFor = (s: Pick<PlanStep, "objective" | "repo" | "profile">) => {
    const targets = port.targets();
    const project = (s.repo ? targets.repos.find((r) => r.id === s.repo)?.project : null) ?? "general";
    return targets.agentId ? port.briefs?.({ agentId: targets.agentId, objective: s.objective, project, repo: s.repo, profile: s.profile }) ?? null : null;
  };
  /** The digest covers every part's tools, access, order and the full text each tool receives. */
  const digestOf = (steps: PlanStep[], maxParallel: number) => planDigest({ steps, maxParallel }, steps.flatMap((s) => { const b = briefsFor(s); return b ? [b.author, b.reviewer, b.revision] : []; }));
  /** What one part binds at approval: where it goes and the digest of every text its steps receive. Null if it cannot be rendered. */
  const approvedFor = (s: Pick<PlanStep, "objective" | "repo" | "profile" | "author" | "reviewer">): { agentId: string; project: string; digest: string } | null => {
    const targets = port.targets();
    const briefs = briefsFor(s);
    if (!targets.agentId || !briefs) return null;
    const project = (s.repo ? targets.repos.find((r) => r.id === s.repo)?.project : null) ?? "general";
    // The same models and base branch `start` sends, so the digest binds what the tools will really be given.
    const route = routeFor(targets, s.author, s.reviewer);
    return { agentId: targets.agentId, project, digest: approvalDigest({ agentId: targets.agentId, project, repo: s.repo, baseBranch: route.baseBranch, profile: s.profile, author: s.author, authorModel: route.authorModel, reviewer: s.reviewer, reviewerModel: route.reviewerModel, briefs }) };
  };
  const insertProposal = (id: string, owner: string, chatId: string, objective: string, state: "proposed" | "discarded", maxParallel: number, digest: string, notes: string[], steps: PlanStep[], t: number) => {
    db.prepare("insert into ws_plans (id, owner, chat_id, objective, state, max_parallel, digest, notes, approved_by, approved_at, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?, null, null, ?, ?)")
      .run(id, owner, chatId, objective.slice(0, planLimits.objectiveChars), state, maxParallel, digest, JSON.stringify(notes), t, t);
    for (const s of steps) {
      db.prepare("insert into ws_plan_steps (plan_id, idx, objective, author, reviewer, profile, repo, after, reasons, state, execution_id, outcome, selection) values (?, ?, ?, ?, ?, ?, ?, ?, ?, 'waiting', null, '', ?)")
        .run(id, s.idx, s.objective, s.author, s.reviewer, s.profile, s.repo, JSON.stringify(s.after), JSON.stringify(s.reasons), s.selection ? JSON.stringify(s.selection) : null);
    }
  };
  // While a plan waits for approval the owner sees every brief in full, exactly as each tool will receive it.
  const view = (p: PlanRow) => ({ ...p, steps: stepsOf(p.id).map((s) => ({ ...s, authorLabel: planToolLabel(s.author), reviewerLabel: planToolLabel(s.reviewer), ...(p.state === "proposed" ? { briefs: briefsFor(s) } : {}) })) });

  /** The approving owner acts for every later step: the plan named each step's tools, and the owner approved exactly that. */
  const actorFor = (p: PlanRow): SessionUser => ({ id: p.owner, email: p.approvedBy ?? "", role: "operator", sessionId: "", expiresAt: 0, preview: false } as SessionUser);

  /**
   * Starts one part, exactly once, inside the caller's immediate transaction (a savepoint, so a refused part does not undo
   * the others). The part moves from waiting to running with a fresh execution id only if the plan is still running and
   * the part still waiting, and the delegated chain and its execution are created under that id with exactly what the
   * owner approved for it. A crash, a second host or a stop in between leaves either nothing or the whole start.
   */
  function dispatch(p: PlanRow, s: PlanStepRow & { approved: { agentId: string; project: string; digest: string } | null }): void {
    if (!s.approved) throw new ExecutionRefused("This part has no record of what you approved, so it was not started. Propose the plan again.");
    // Recomputed now from the setup as it is: the agent, project, tools, models and the exact text each step would send.
    const now = approvedFor(s);
    if (!now || now.agentId !== s.approved.agentId || now.project !== s.approved.project || now.digest !== s.approved.digest) {
      throw new ExecutionRefused("What this part would send, or where it would go, changed after you approved the plan, so it was not started. Propose the plan again.");
    }
    const executionId = randomUUID();
    db.exec("savepoint plan_dispatch");
    try {
      const claimed = db.prepare("update ws_plan_steps set state = 'running', execution_id = ? where plan_id = ? and idx = ? and state = 'waiting' and exists (select 1 from ws_plans where id = ? and state = 'running')")
        .run(executionId, p.id, s.idx, p.id);
      if (Number(claimed.changes) !== 1) { db.exec("rollback to plan_dispatch"); db.exec("release plan_dispatch"); return; }
      executions.start(actorFor(p), p.chatId, { objective: s.objective, repo: s.repo, profile: s.profile, author: s.author, reviewer: s.reviewer, maxRevisions: 1, approved: s.approved }, executionId);
      db.exec("release plan_dispatch");
    } catch (err) {
      db.exec("rollback to plan_dispatch");
      db.exec("release plan_dispatch");
      throw err;
    }
  }
  const approvedOf = (planId: string, idx: number) => {
    const r = db.prepare("select approved from ws_plan_steps where plan_id = ? and idx = ?").get(planId, idx) as { approved: string | null } | undefined;
    return r?.approved ? JSON.parse(r.approved) as { agentId: string; project: string; digest: string } : null;
  };

  /**
   * Moves a running plan on, in one immediate transaction: records finished parts, skips parts whose earlier part was not
   * accepted, and starts what is ready. Readiness and the parallel limit are computed from the rows as they are under
   * the lock, so two schedulers never fill the same slot, and every transition is guarded on the state it came from.
   */
  function advance(planId: string): void {
    const events: Parameters<WorkspaceStore["event"]>[0][] = [];
    immediate(() => {
      const p = planNow(planId);
      if (!p || p.state !== "running") return;
      if (port.stopped()) {
        // The global stop ends plans in its own transaction; this only covers a stop recorded some other way.
        db.prepare("update ws_plan_steps set state = 'skipped', outcome = 'global_stop' where plan_id = ? and state = 'waiting'").run(p.id);
        db.prepare("update ws_plan_steps set state = 'stopped', outcome = 'global_stop' where plan_id = ? and state = 'running'").run(p.id);
        if (setPlan(p.id, "running", "cancelled")) events.push({ chatId: p.chatId, kind: "plan_stopped", detail: { plan: p.id, why: "global stop" } });
        return;
      }
      for (const s of stepsOf(p.id)) {
        if (s.state !== "running" || !s.executionId) continue;
        const e = executions.list(p.owner, p.chatId).find((x) => x.id === s.executionId);
        const move = (to: PlanStepRow["state"], outcome: string) => db.prepare("update ws_plan_steps set state = ?, outcome = ? where plan_id = ? and idx = ? and state = 'running'").run(to, outcome, p.id, s.idx);
        if (!e) move("stopped", "missing");
        else if (e.state === "delivered") move("done", e.review ?? "unknown");
        else if (e.state === "stopped") move("stopped", "stopped");
      }
      // Skips cascade: a part waiting for a skipped part is skipped on the next pass, so repeat until nothing changes.
      for (let pass = 0; pass < planLimits.steps + 1; pass++) {
        const { start, skip } = readySteps(stepsOf(p.id), p.maxParallel);
        for (const k of skip) db.prepare("update ws_plan_steps set state = 'skipped', outcome = ? where plan_id = ? and idx = ? and state = 'waiting'").run(k.why, p.id, k.idx);
        for (const idx of start) {
          const s = stepsOf(p.id).find((x) => x.idx === idx)!;
          try {
            dispatch(p, { ...s, approved: approvedOf(p.id, idx) });
          } catch (err) {
            // Refused now (a tool went offline, the repository was withdrawn, the setup changed since approval): say so;
            // later parts that wait for it are skipped.
            db.prepare("update ws_plan_steps set state = 'skipped', outcome = ? where plan_id = ? and idx = ? and state = 'waiting'")
              .run(`Not started: ${err instanceof ExecutionRefused ? err.message : err instanceof Error ? `the agents host refused it (${err.message})` : "refused"}`.slice(0, 300), p.id, idx);
          }
        }
        if (!skip.length && !start.length) break;
      }
      if (stepsOf(p.id).every((s) => s.state !== "waiting" && s.state !== "running") && setPlan(p.id, "running", "finished")) {
        events.push({ chatId: p.chatId, kind: "plan_finished", detail: { plan: p.id, steps: stepsOf(p.id).map((s) => ({ idx: s.idx, state: s.state, outcome: s.outcome })) } });
      }
    });
    for (const e of events) store.event(e);
  }

  function sync(): void {
    executions.sync();
    for (const r of db.prepare("select id from ws_plans where state = 'running'").all() as Row[]) advance(String(r.id));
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
      // Ozo's choice per part is scored from evidence the host holds now: what the worker has verified and would accept,
      // completed runs here, and whether the agent's token budget can hold each pair's sized reservations.
      const proposal = proposePlan({
        objective: input.objective, repo: input.repo, available: targets.installed, online: targets.online ?? targets.installed.length > 0, measured: port.measured?.() ?? {}, workerSteps: targets.parallel ?? 1,
        refusal: targets.refusal ? (tool) => targets.refusal!(tool, null) : undefined,
        budgetLeft: port.budgetLeft?.() ?? null,
        estimate: port.estimate ? (tool, role, profile, repo, promptChars) => port.estimate!({ tool, role, profile, repo, promptChars }) : undefined,
      });
      const id = randomUUID();
      const t = clock();
      const digest = digestOf(proposal.steps, proposal.maxParallel);
      // A proposal with blockers is kept for the record but cannot be approved. The plan and its parts go in together, so
      // a failure or a stop in between can never leave half a proposal behind.
      immediate(() => {
        insertProposal(id, user.id, chatId, input.objective, proposal.blockers.length ? "discarded" : "proposed", proposal.maxParallel, digest, [...proposal.blockers.map((b) => `Blocked: ${b}`), ...proposal.notes], proposal.steps, t);
      });
      store.event({ chatId, kind: "plan_proposed", detail: { plan: id, steps: proposal.steps.length, blockers: proposal.blockers.length } });
      return { ...view(get(user.id, id)), blockers: proposal.blockers };
    },
    /**
     * The owner approves the plan they saw (its digest, which covers every part's full brief, tools, access, repository
     * and order). Choosing different tools for a part does not start anything: it saves the changed plan as a new
     * proposal with its own digest, which the owner then approves as shown. Every choice is checked as if the owner had
     * picked it in the message box; development access is never added here.
     */
    approve(user: SessionUser, id: string, input: { digest: string; changes?: { idx: number; author?: PlanTool; reviewer?: PlanTool; reason?: string }[] }) {
      const p = get(user.id, id);
      if (p.state !== "proposed") throw new ExecutionRefused("This plan is no longer waiting for approval.");
      if (input.digest !== p.digest) throw new ExecutionRefused("The plan changed since you looked at it. Open it again before approving.");
      if (port.stopped()) throw new ExecutionRefused("The global stop is on, so nothing new can start.");
      const steps = stepsOf(id);
      const targets = port.targets();
      const changes = input.changes ?? [];
      for (const c of changes) {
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
      const finalDigest = digestOf(steps, p.maxParallel);
      const t = clock();
      if (finalDigest !== p.digest) {
        // Different tools (or a brief that would now read differently) make a different plan. It is saved as a new proposal
        // and nothing starts: the owner approves the changed version, as shown, with its own digest.
        const nextId = randomUUID();
        immediate(() => {
          if (port.stopped()) throw new ExecutionRefused("The global stop is on, so nothing new can start.");
          if (!setPlan(id, "proposed", "discarded")) throw new ExecutionRefused("This plan is no longer waiting for approval.");
          insertProposal(nextId, p.owner, p.chatId, p.objective, "proposed", p.maxParallel, finalDigest,
            [...p.notes, changes.length ? "You changed the tools for this plan. Check it and approve this version to start it." : "What a tool would receive has changed since this plan was proposed. Check it and approve this version to start it."].slice(-12),
            steps.map((s) => {
              const c = changes.find((x) => x.idx === s.idx);
              if (!c) return s;
              // The owner's own choice replaces Ozo's score on the card; the reason is theirs, kept as data.
              const reason = c.reason?.trim() || "No reason given.";
              return { ...s, reasons: [`Tools chosen by you: ${planToolLabel(s.author)} does the work, ${planToolLabel(s.reviewer)} reviews it.`, `Your reason: ${reason}`, ...s.reasons.filter((r) => r.startsWith("Waits for part"))], selection: { by: "owner" as const, reason } };
            }), t);
        });
        writeAudit(db, user.email, "Agent plan changed", `${id} to ${nextId} digest ${finalDigest}: ${steps.map((s) => `${s.idx + 1} ${s.author}/${s.reviewer} ${s.profile}`).join("; ")}`.slice(0, 600));
        store.event({ chatId: p.chatId, kind: "plan_proposed", detail: { plan: nextId, replaces: id, steps: steps.length, blockers: 0 } });
        return view(get(user.id, nextId));
      }
      // Each part records exactly what was approved for it (where it goes and the digest of every text its steps receive),
      // and is dispatched with that and nothing re-resolved.
      const approved = steps.map((s) => ({ idx: s.idx, approved: approvedFor(s) }));
      const missing = approved.find((a) => !a.approved);
      if (missing) throw new ExecutionRefused(`Part ${missing.idx + 1}: what the tools would receive cannot be shown now, so it cannot be approved.`);
      immediate(() => {
        if (port.stopped()) throw new ExecutionRefused("The global stop is on, so nothing new can start.");
        const res = db.prepare("update ws_plans set state = 'running', approved_by = ?, approved_at = ?, updated_at = ? where id = ? and state = 'proposed' and digest = ?").run(user.email, t, t, id, input.digest);
        if (Number(res.changes) !== 1) throw new ExecutionRefused("This plan is no longer waiting for approval.");
        for (const a of approved) db.prepare("update ws_plan_steps set approved = ? where plan_id = ? and idx = ?").run(JSON.stringify(a.approved), id, a.idx);
      });
      writeAudit(db, user.email, "Agent plan approved", `${id} digest ${finalDigest}: ${steps.map((s) => `${s.idx + 1} ${s.author}/${s.reviewer} ${s.profile}`).join("; ")}`.slice(0, 600));
      store.event({ chatId: p.chatId, kind: "plan_approved", detail: { plan: id, digest: finalDigest } });
      advance(id);
      return view(get(user.id, id));
    },
    discard(user: SessionUser, id: string) {
      const p = get(user.id, id);
      if (p.state !== "proposed" || !setPlan(id, "proposed", "discarded")) throw new ExecutionRefused("Only a plan waiting for approval can be discarded.");
      return view(get(user.id, id));
    },
    /**
     * Stops every running part and starts nothing more. In one immediate transaction shared with dispatch: the plan moves
     * from running to cancelled, the parts are read again under the lock, and every chain started so far is cancelled.
     * A part dispatched by another scheduler just before is therefore seen and stopped; one just after finds the plan
     * cancelled and starts nothing. A chain step that completes concurrently is serialised the same way, so no successor
     * outlives the stop.
     */
    cancel(user: SessionUser, id: string) {
      const p = get(user.id, id);
      const stopped = immediate(() => {
        if (!setPlan(id, "running", "cancelled")) return false;
        for (const s of stepsOf(id)) {
          if (s.state === "running" && s.executionId) { executions.cancel(user, s.executionId); setStep(id, s.idx, { state: "stopped", outcome: "stopped" }); }
          else if (s.state === "waiting") setStep(id, s.idx, { state: "skipped", outcome: "You stopped the plan before this part started." });
        }
        return true;
      });
      if (stopped) {
        writeAudit(db, user.email, "Agent plan stopped", id);
        store.event({ chatId: p.chatId, kind: "plan_stopped", detail: { plan: id, why: "owner" } });
      }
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
