import type { DatabaseSync } from "node:sqlite";
import { ZodError, z } from "zod";
import type { MemoryEvidence } from "../ai/estimator.ts";
import { modes, inWindow, type ModeId } from "../agents/modes.ts";
import { providersFromSnapshots, type Provider } from "../agents/providers.ts";
import { revalidateRoute, routeTask, type RouteContext, type RouteTask } from "../agents/model-routing.ts";
import { evaluate } from "../agents/policy.ts";
import { templateById, templates } from "../agents/templates.ts";
import { HandoverError, attachReport, buildHandover, handoverTargets, renderPrompt, type HandoverInput } from "../agents/handover.ts";
import { writeAudit, type SessionUser } from "./auth.ts";
import { createAiStore } from "./ai-store.ts";
import { adapterFor, adapters } from "./agents-adapters.ts";
import { AgentsError, createAgentsStore, dimensions, gatesSchema, registerInput, type TaskRow } from "./agents-store.ts";

export type AgentsOptions = {
  /** Host flag for non-fixture adapters. Defaults to false and is forced false in preview and simulation. */
  live: boolean;
  clock?: () => number;
  /** Current, authorised memory evidence. Absent evidence fails closed for local models. */
  memory?: () => MemoryEvidence | null;
};
type Context = {
  request: Request;
  path: string;
  json: (body: unknown, status?: number) => Response;
  read: () => Promise<Record<string, unknown>>;
  operator: () => SessionUser | null;
  moduleEnabled: () => boolean;
};

const fixtureProvider = (now: number): Provider => ({
  id: "fixture", label: "Fixture (offline, no model)", locality: "local", vendor: "fixture", auth: "none", integration: "runtime_adapter",
  billing: { kind: "local", subscriptionCoversApi: false, monthlyUsdManual: null, approvedBudgetUsd: 0 }, status: "connected", verifiedAt: now, privacy: "private_local", usage: null,
  models: [{ id: "fixture-model", label: "Fixture model", contextTokens: 8192, capabilities: { coding: 1, reasoning: 1, summarisation: 1, research: 1, documents: 1, automation: 1 }, toolCalling: false, vision: false, price: null, arch: null, measuredTokensPerSecond: null }],
});

export function createAgents(db: DatabaseSync, options: AgentsOptions) {
  const clock = options.clock ?? Date.now;
  const store = createAgentsStore(db, clock);
  const ai = createAiStore(db, clock);

  /** Everything the router knows about providers right now: owner-saved, discovered local, and the fixture. */
  function providersNow(): Provider[] {
    const snapshots = ai.runtimes().filter((r) => r.enabled).map((r) => ai.latest(r.id)).filter((s): s is NonNullable<typeof s> => s !== null);
    const discovered = providersFromSnapshots(snapshots, ai.perf());
    const saved = store.providers().filter((p) => !discovered.some((d) => d.id === p.id));
    return [fixtureProvider(clock()), ...discovered, ...saved];
  }
  const localHour = () => new Date(clock()).getHours();
  const routeContext = (): RouteContext => ({ providers: providersNow(), memory: options.memory?.() ?? null, loaded: [], runningLocal: store.tasks(["running"]).filter((t) => t.route.providerId !== "fixture").length, hour: localHour(), now: clock() });
  const routeTaskFor = (t: TaskRow, mode: ModeId): RouteTask => ({
    id: t.id, kind: t.kind as RouteTask["kind"], complexity: 1, contextTokens: Math.max(256, t.budgetRequest.tokens ?? 1000), needs: { toolCalling: false, vision: false },
    privacy: "local_only", latency: "batch", estimatedTokens: { input: Math.min(t.input.length, 4000), output: 500 }, mode, workload: "agent_run",
  });

  /**
   * The dispatch-time decision. A stored recommendation is evidence only. This reruns policy, the operating mode, the
   * adapter and, for any real adapter, the full route against current evidence. Anything missing fails closed.
   */
  function checkDispatch(t: TaskRow): { ok: boolean; reason: string; defer?: boolean } {
    const agent = store.agents().find((a) => a.id === t.agentId);
    if (!agent || agent.status !== "active") return { ok: false, reason: "agent is not active" };
    const template = templateById.get(agent.templateId);
    if (!template) return { ok: false, reason: "template is missing" };
    for (const tool of template.tools) {
      const d = evaluate(agent.policy, { kind: "tool", tool });
      if (d.decision !== "allow") return { ok: false, reason: `policy: ${d.rule}` };
    }
    const mode = store.controlState().mode;
    if (!modes[mode].permitted.includes("agent_run")) return { ok: false, reason: `${modes[mode].label} mode does not permit agent runs`, defer: true };
    if (!inWindow(localHour(), modes[mode].window)) return { ok: false, reason: `${modes[mode].label} mode only starts work in its window`, defer: true };
    const adapter = adapterFor(t.route.providerId);
    if (!adapter) return { ok: false, reason: "no adapter exists for this provider" };
    if (!adapter.executable) return { ok: false, reason: "this adapter is not enabled in this release" };
    if (adapter.kind !== "fixture") {
      if (!options.live) return { ok: false, reason: "host live flag is off" };
      const verdict = revalidateRoute(routeTaskFor(t, mode), t.route, routeContext());
      if (!verdict.authorised) return { ok: false, reason: `route no longer authorised: ${verdict.reasons.join("; ") || "unknown"}` };
    }
    return { ok: true, reason: "" };
  }

  async function runClaimed(t: TaskRow): Promise<string> {
    const adapter = adapterFor(t.route.providerId)!;
    const agent = store.agents().find((a) => a.id === t.agentId)!;
    const fields = [...(templateById.get(agent.templateId)?.output.fields ?? [])];
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), t.timeoutMs);
    try {
      const result = await adapter.execute(t, controller.signal, { fields });
      if (controller.signal.aborted) throw new Error("timeout");
      if (store.task(t.id)?.state !== "running") return "cancelled";
      store.complete(t.id, { providerId: t.route.providerId, modelId: t.route.modelId, locality: "fixture", tokens: result.tokens, apiUsdMicro: result.apiUsdMicro, electricityUsdMicro: null, hardwareUsdMicro: null, energyWhMilli: null, localSeconds: null, costBasis: result.costBasis, output: result.output });
      return "succeeded";
    } catch (error) {
      if (store.task(t.id)?.state !== "running") return "cancelled";
      store.fail(t.id, controller.signal.aborted ? "timed_out" : "failed", controller.signal.aborted ? "timeout" : String((error as Error).message));
      return "failed";
    } finally {
      clearTimeout(timer);
    }
  }

  /** Run what is runnable now, up to a small bound. Returns what happened. */
  async function dispatch(limit = 3): Promise<{ ran: { id: string; outcome: string }[]; stoppedBecause: string }> {
    const ran: { id: string; outcome: string }[] = [];
    store.expire();
    let why = "nothing_runnable";
    for (let i = 0; i < limit; i++) {
      const claimed = store.claim(checkDispatch);
      if (!("task" in claimed)) { why = claimed.refused; break; }
      ran.push({ id: claimed.task.id, outcome: await runClaimed(claimed.task) });
    }
    return { ran, stoppedBecause: why };
  }

  /** Create a task for each agent whose template schedule is due and which has no task for this slot. Needs the schedule gate. */
  function scheduleDue(user: SessionUser | null): string[] {
    const now = new Date(clock());
    const created: string[] = [];
    for (const agent of store.agents()) {
      if (agent.status !== "active") continue;
      const template = templateById.get(agent.templateId);
      const s = template?.schedule;
      if (!template || !s || (s.kind !== "daily" && s.kind !== "weekly") || !s.at) continue;
      if (s.kind === "weekly" && s.weekday !== now.getDay()) continue;
      const [h, m] = s.at.split(":").map(Number) as [number, number];
      const slot = new Date(now.getFullYear(), now.getMonth(), now.getDate(), h, m).getTime();
      if (clock() < slot) continue;
      const already = db.prepare("select 1 from agent_tasks where agent_id=? and created_by='scheduler' and created_at>=?").get(agent.id, slot);
      if (already) continue;
      const actor = user ?? ({ email: "scheduler" } as SessionUser);
      const task = store.createTask({ ...actor, email: "scheduler" }, {
        agentId: agent.id, title: `${template.name} (scheduled)`, input: "Scheduled run.", budgetId: `agent-${agent.id}`,
        budget: { tokens: template.budget.maxTokens }, route: { providerId: "fixture", modelId: "fixture-model" }, priority: 3,
      });
      created.push(task.id);
    }
    return created;
  }

  const stateView = () => {
    const now = clock();
    return {
      now,
      moduleEnabled: true,
      flags: { live: options.live },
      gates: store.gates(),
      control: store.controlState(),
      modes: Object.fromEntries(Object.entries(modes).map(([id, m]) => [id, { label: m.label, note: m.note, window: m.window, permitted: m.permitted }])),
      adapters: Object.values(adapters).map((a) => ({ kind: a.kind, label: a.label, executable: a.executable })),
      agents: store.agents(),
      tasks: store.tasks(),
      budgets: store.budgets(),
      approvals: store.approvals(),
      runs: store.runs(),
      events: store.events(),
      providers: providersNow(),
      roles: store.roles(),
      handovers: store.handovers(),
      templates: templates.map((t) => ({ id: t.id, name: t.name, category: t.category, objective: t.objective, tools: t.tools, approvals: t.approvals, dataClass: t.dataClass, providerScope: t.providerScope, schedule: t.schedule, budget: t.budget, output: t.output, inputs: t.inputs, model: t.model })),
    };
  };

  return async function handle(ctx: Context): Promise<Response> {
    const { request, json } = ctx;
    const route = ctx.path.slice("/api/v1/agents/".length);
    const user = ctx.operator();
    if (!user) return json({ error: "not_found" }, 404);
    try {
      if (route === "state" && request.method === "GET") return json({ ...stateView(), moduleEnabled: ctx.moduleEnabled() });
      // Every change needs the module on. Retained records above stay readable.
      if (!ctx.moduleEnabled()) return json({ error: "module_disabled" }, 409);
      const body = await ctx.read();
      if (ctx.operator()?.sessionId !== user.sessionId) return json({ error: "unauthorized" }, 401);
      const gated = (gate: "register" | "schedule" | "execute", what: string) => {
        if (store.gates()[gate]) return null;
        writeAudit(db, user.email, "Agent action refused (gate closed)", `${what} ${gate}`);
        return json({ error: "gate_closed", gate }, 403);
      };
      const m = request.method;
      if (route === "gates" && m === "PUT") { store.setGates(user, gatesSchema.parse(body)); return json(store.gates()); }
      if (route === "stop" && m === "PUT") {
        const parsed = z.strictObject({ engaged: z.boolean(), reason: z.string().max(200).default("") }).parse(body);
        return json(store.setStop(user, parsed.engaged, parsed.reason));
      }
      if (route === "mode" && m === "PUT") { store.setMode(user, String(body.mode)); return json(store.controlState()); }
      if (route === "agents" && m === "POST") {
        const closed = gated("register", "register"); if (closed) return closed;
        return json(store.register(user, registerInput.parse(body)), 201);
      }
      const status = /^agents\/([a-z0-9-]{3,40})\/status$/.exec(route);
      if (status && m === "PUT") { store.setAgentStatus(user, status[1]!, z.enum(["active", "paused", "retired"]).parse(body.status)); return json({ ok: true }); }
      if (route === "budgets" && m === "PUT") {
        const parsed = z.strictObject({ id: z.string().regex(/^[a-z0-9][a-z0-9-]{1,39}$/), dimension: z.enum(dimensions), limit: z.number().int().min(0) }).parse(body);
        store.setBudget(user, parsed.id, parsed.dimension, parsed.limit);
        return json({ ok: true });
      }
      const provider = /^providers\/([a-z][a-z0-9-]{1,47})$/.exec(route);
      if (provider && m === "PUT") {
        if (body.id !== provider[1] || provider[1] === "fixture") return json({ error: "invalid" }, 400);
        return json(store.saveProvider(user, body));
      }
      const role = /^roles\/([a-z][a-z0-9-]{2,47})$/.exec(route);
      if (role && m === "PUT") { store.saveRole(user, role[1]!, body); return json({ ok: true }); }
      if (route === "tasks" && m === "POST") {
        const closed = gated("schedule", "create task"); if (closed) return closed;
        return json(store.createTask(user, body), 201);
      }
      const cancel = /^tasks\/(t-[a-z0-9-]{1,40})\/cancel$/.exec(route);
      if (cancel && m === "POST") { store.cancel(user, cancel[1]!); return json({ ok: true }); }
      const requeue = /^tasks\/(t-[a-z0-9-]{1,40})\/requeue$/.exec(route);
      if (requeue && m === "POST") { store.requeue(user, requeue[1]!); return json({ ok: true }); }
      if (route === "dispatch" && m === "POST") {
        writeAudit(db, user.email, "Agent dispatch requested", "operator");
        return json(await dispatch());
      }
      if (route === "schedule/tick" && m === "POST") {
        const closed = gated("schedule", "scheduler tick"); if (closed) return closed;
        return json({ created: scheduleDue(user) });
      }
      if (route === "approvals" && m === "POST") {
        const parsed = z.strictObject({ taskId: z.string().max(60), action: z.string().regex(/^[a-z_]{3,40}$/) }).parse(body);
        return json({ id: store.requestApproval(parsed.taskId, parsed.action) }, 201);
      }
      const decide = /^approvals\/(ap-[a-z0-9-]{1,40})\/decide$/.exec(route);
      if (decide && m === "POST") { store.decide(user, decide[1]!, z.strictObject({ grant: z.boolean() }).parse(body).grant); return json({ ok: true }); }
      const review = /^runs\/(r-[a-z0-9-]{1,40})\/review$/.exec(route);
      if (review && m === "POST") {
        const parsed = z.strictObject({ verdict: z.enum(["accepted", "rejected"]), note: z.string().max(300).default(""), corrections: z.number().int().min(0).max(99).default(0) }).parse(body);
        store.review(user, review[1]!, parsed.verdict, parsed.note, parsed.corrections);
        return json({ ok: true });
      }
      if (route === "recommend" && m === "POST") {
        const parsed = z.strictObject({ templateId: z.string().max(60), mode: z.string().optional() }).parse(body);
        const template = templateById.get(parsed.templateId) ?? null;
        if (!template) return json({ error: "unknown_template" }, 404);
        const mode = (parsed.mode ?? store.controlState().mode) as ModeId;
        if (!(mode in modes)) return json({ error: "invalid" }, 400);
        const task: RouteTask = {
          id: "recommendation", kind: template.model.capability, complexity: template.model.minLevel as 1 | 2 | 3, contextTokens: template.budget.maxTokens,
          needs: { toolCalling: template.model.toolCalling, vision: template.model.vision }, privacy: template.providerScope === "local" ? "local_only" : "any_approved",
          latency: "batch", estimatedTokens: { input: Math.round(template.budget.maxTokens * 0.6), output: Math.round(template.budget.maxTokens * 0.4) }, mode, workload: "agent_run",
        };
        // A recommendation is advice. Nothing is started or reserved here.
        return json({ recommendation: routeTask(task, routeContext()), authorisation: "none" });
      }
      if (route === "handover" && m === "POST") {
        const parsed = z.looseObject({ target: z.enum(handoverTargets), taskId: z.string().max(60).default("") }).parse(body);
        const h = buildHandover(body as unknown as HandoverInput);
        const prompt = renderPrompt(h, parsed.target);
        store.recordHandover(user, { id: h.id, taskId: parsed.taskId, target: parsed.target, digest: h.id });
        return json({ id: h.id, prompt, characters: prompt.length });
      }
      const report = /^handover\/([0-9a-f]{16})\/report$/.exec(route);
      if (report && m === "POST") {
        const parsed = z.strictObject({ from: z.enum(handoverTargets), report: z.string().max(40_000), handover: z.record(z.string(), z.unknown()) }).parse(body);
        const h = buildHandover(parsed.handover as unknown as HandoverInput);
        if (h.id !== report[1]) return json({ error: "handover_mismatch" }, 400);
        const attached = attachReport(h, parsed.from, parsed.report);
        store.attachReport(user, h.id, attached.digest, attached.text);
        return json({ digest: attached.digest, status: attached.status, characters: attached.characters });
      }
      return json({ error: "not_found" }, 404);
    } catch (error) {
      if (error instanceof AgentsError) return json({ error: error.message }, error.status);
      if (error instanceof HandoverError) return json({ error: "handover_invalid", problems: error.codes }, 400);
      if (error instanceof ZodError) return json({ error: "invalid" }, 400);
      return json({ error: "internal" }, 500);
    }
  };
}
export type AgentsHandler = ReturnType<typeof createAgents>;
