import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { admit, modeIds, modes, ozoLocalPolicy, workloads, type ModeId, type Workload } from "./agents/modes.ts";
import { routeTask, type RouteContext, type RouteTask } from "./agents/model-routing.ts";
import { cloudFixtures, providersFromSnapshots, type Provider } from "./agents/providers.ts";
import { RuntimeError, runtimeSnapshot } from "./ai/contracts.ts";
import { explainLocalAi, memoryEvidence, type AiContext } from "./ai/explain.ts";
import { aiFixture } from "./ai/fixture.ts";
import { ollamaSnapshot, type Transport } from "./ai/ollama.ts";
import { hardwareDemo } from "./hardware-demo.ts";
import { createMissionHost } from "./host/router.ts";
import { createOzoLocal } from "./host/ozo-local.ts";
import type { OzoProvider } from "./host/ozo-provider.ts";
import { admit as admitJob, executorNeeds, modeHeadroomBytes } from "./workers/admission.ts";
import { workerModes, type ExecutorId, type Resources } from "./workers/protocol.ts";
import { ozoModel, pausedMessage } from "./workspace/ozo-route.ts";

const NOW = Date.UTC(2026, 5, 1, 12);
const gib = 1024 ** 3;
const quiet = { vramTotal: 16 * gib, vramUsed: 0, runningLocal: 0, hour: 14, estimatedVram: gib };

it("Gaming and Low resource admit nothing, and the other modes keep their designed limits", () => {
  assert.deepEqual([...modeIds], ["gaming", "editing", "ai_development", "overnight_automation", "balanced", "maintenance", "low_resource"]);
  for (const mode of modeIds) for (const workload of workloads) assert.deepEqual(admit(mode, workload, quiet).actions, [], `${mode} ${workload}`);

  for (const mode of ["gaming", "low_resource"] as const) {
    assert.equal(modes[mode].maxLocalConcurrency, 0, mode);
    assert.equal(modes[mode].vramReserveFraction, 1, mode);
    assert.equal(modes[mode].allowCloudEscalation, false, mode);
    assert.deepEqual([...modes[mode].permitted], [], mode);
    for (const workload of workloads) {
      const verdict = admit(mode, workload, quiet);
      assert.equal(verdict.allowed, false, `${mode} ${workload}`);
      assert.match(verdict.reasons.join(" "), new RegExp(`${modes[mode].label} mode does not permit`));
      assert.match(verdict.reasons.join(" "), /allows 0 concurrent local run/);
    }
  }

  assert.equal(admit("balanced", "interactive_ai", quiet).allowed, true);
  assert.equal(admit("balanced", "interactive_ai", { ...quiet, runningLocal: 1 }).allowed, false);
  assert.match(admit("balanced", "interactive_ai", { ...quiet, runningLocal: 1 }).reasons.join(" "), /allows 1 concurrent/);
  assert.equal(admit("ai_development", "interactive_ai", { ...quiet, runningLocal: 1 }).allowed, true);
  assert.equal(admit("ai_development", "agent_run", { ...quiet, runningLocal: 2 }).allowed, false);
  assert.match(admit("ai_development", "agent_run", { ...quiet, runningLocal: 2 }).reasons.join(" "), /allows 2 concurrent/);

  for (const workload of ["interactive_ai", "agent_run"] as const) assert.equal(admit("editing", workload, quiet).allowed, false, workload);
  assert.match(admit("editing", "interactive_ai", quiet).reasons.join(" "), /does not permit interactive ai/);
  assert.equal(admit("editing", "embedding", quiet).allowed, true);
  assert.equal(admit("editing", "embedding", { ...quiet, runningLocal: 1 }).allowed, false);
  assert.equal(modes.editing.maxLocalConcurrency, 1);
  assert.equal(modes.editing.vramReserveFraction, 0.6);
  assert.equal(modes.editing.allowCloudEscalation, false);

  assert.equal(modes.balanced.allowCloudEscalation, true);
  assert.equal(modes.balanced.vramReserveFraction, 0.35);
  assert.equal(modes.ai_development.allowCloudEscalation, true);
  assert.equal(modes.ai_development.maxLocalConcurrency, 2);
  const tight = admit("balanced", "interactive_ai", { ...quiet, vramUsed: 9 * gib, estimatedVram: 4 * gib });
  assert.equal(tight.allowed, false);
  assert.match(tight.reasons.join(" "), /Keeping 35% of VRAM free/);

  assert.deepEqual(modes.overnight_automation.window, { from: 23, to: 7 });
  assert.equal(admit("overnight_automation", "batch_ai", { ...quiet, hour: 14 }).allowed, false);
  assert.match(admit("overnight_automation", "batch_ai", { ...quiet, hour: 14 }).reasons.join(" "), /between 23:00 and 07:00/);
  for (const hour of [23, 0, 3, 6]) assert.equal(admit("overnight_automation", "batch_ai", { ...quiet, hour }).allowed, true, String(hour));
  assert.equal(admit("overnight_automation", "batch_ai", { ...quiet, hour: 7 }).allowed, false);
  assert.equal(admit("maintenance", "interactive_ai", quiet).allowed, false);
  assert.equal(admit("maintenance", "maintenance_job", quiet).allowed, true);
});

it("the local-model policy allows Qwen only in Normal, and Low resource's background flag is the declared value", () => {
  assert.equal(ozoModel, "qwen3.5:4b-q4_K_M");
  assert.deepEqual(ozoLocalPolicy("balanced"), { allowed: true, background: true, name: "Normal" });
  assert.deepEqual(ozoLocalPolicy("ai_development"), { allowed: true, background: true, name: "Normal" });
  assert.deepEqual(ozoLocalPolicy("editing"), { allowed: false, background: true, name: "Creative" });
  assert.deepEqual(ozoLocalPolicy("gaming"), { allowed: false, background: true, name: "Gaming" });
  assert.deepEqual(ozoLocalPolicy("low_resource"), { allowed: false, background: false, name: "Low resource" });
  for (const id of ["overnight_automation", "maintenance"] as const) {
    assert.equal(ozoLocalPolicy(id).allowed, false, id);
    assert.equal(ozoLocalPolicy(id).name, "Paused", id);
    assert.equal(ozoLocalPolicy(id).background, true, id);
  }
});

it("Qwen is not contacted outside Normal, and an unreachable runtime is not asked to generate", async () => {
  const calls: string[] = [];
  const provider = (models: () => Promise<{ name: string; digest: string }[]>): OzoProvider => ({
    models: async () => { calls.push("models"); return models(); },
    chat: async () => { calls.push("chat"); throw new Error("not used"); },
    unload: async () => { calls.push("unload"); },
    complete: async () => { calls.push("complete"); return "should not run"; },
  });
  const run = (mode: ModeId, models: () => Promise<{ name: string; digest: string }[]>) => {
    calls.length = 0;
    const brain = createOzoLocal({
      provider: () => provider(models),
      mode: () => mode,
      heavyApp: () => null,
      pressure: () => null,
      lease: { acquire: () => true, release: () => undefined },
    });
    return brain.run([{ role: "user", content: "hi" }]).finally(() => brain.close());
  };

  for (const mode of modeIds) {
    if (mode === "balanced" || mode === "ai_development") continue;
    const result = await run(mode, async () => [{ name: ozoModel, digest: "d" }]);
    assert.equal(result.ok, false, mode);
    assert.equal(!result.ok && result.why.kind, "mode", mode);
    assert.equal(!result.ok && result.why.detail, ozoLocalPolicy(mode).name, mode);
    assert.deepEqual([...calls], [], `${mode} does not contact Ollama`);
  }

  const down = await run("balanced", async () => { throw new Error("connect ECONNREFUSED"); });
  assert.equal(down.ok, false);
  assert.equal(!down.ok && down.why.kind, "offline");
  assert.deepEqual([...calls], ["models"], "a dead runtime is not asked to generate");
  assert.match(pausedMessage({ kind: "offline", detail: "" }, "Normal"), /^Local model is not running \(Ollama did not answer\)/);

  const missing = await run("balanced", async () => [{ name: "other:1b", digest: "d" }]);
  assert.equal(missing.ok, false);
  assert.deepEqual(!missing.ok && missing.why, { kind: "missing", detail: ozoModel });
  assert.deepEqual([...calls], ["models"]);
  assert.match(pausedMessage({ kind: "missing", detail: ozoModel }, "Normal"), /not installed on this computer \(qwen3\.5:4b-q4_K_M\)/);
});

const memory = () => {
  const found = memoryEvidence(hardwareDemo(NOW)[0]!, NOW);
  if (!found) throw new Error("fixture hardware has no memory evidence");
  return found;
};
const localProvider = () => providersFromSnapshots([aiFixture(NOW).snapshot], aiFixture(NOW).perf)[0]!;
const task = (over: Partial<RouteTask> = {}): RouteTask => ({
  id: "t1", kind: "coding", complexity: 2, contextTokens: 8192, needs: { toolCalling: false, vision: false }, privacy: "any_approved",
  latency: "interactive", estimatedTokens: { input: 20_000, output: 4_000 }, mode: "balanced", workload: "agent_run", ...over,
});
const ctx = (providers: Provider[]): RouteContext => ({ providers, memory: memory(), loaded: aiFixture(NOW).snapshot.loaded, runningLocal: 0, hour: 14, now: NOW });

it("a recommendation never starts work, and Gaming and Low resource recommend neither local nor cloud", () => {
  const providers = [localProvider(), ...cloudFixtures()];
  const normal = routeTask(task(), ctx(providers));
  assert.equal(normal.startsWork, false);
  assert.equal(normal.recommended?.locality, "local");
  assert.equal(normal.recommended?.modelId, "qwen2.5-coder:7b");
  assert.equal(normal.recommended?.chargeable, false);
  for (const candidate of [normal.recommended, ...normal.alternatives]) {
    if (candidate?.locality === "cloud") assert.equal(candidate.startable, false, candidate.providerId);
  }

  for (const mode of ["gaming", "low_resource"] as const) {
    for (const workload of ["interactive_ai", "agent_run"] as const satisfies readonly Workload[]) {
      const routed = routeTask(task({ mode, workload }), ctx(providers));
      assert.equal(routed.startsWork, false, mode);
      assert.equal(routed.recommended, null, mode);
      assert.equal(routed.alternatives.length, 0, mode);
      assert.ok(routed.rejected.some((row) => new RegExp(`${modes[mode].label} mode does not permit`).test(row.reason)), mode);
      assert.ok(routed.rejected.some((row) => /does not allow cloud escalation/.test(row.reason)), mode);
      assert.equal(routed.rejected.some((row) => row.reason.includes("startable")), false);
    }
  }
});

it("the desktop worker's Gaming keeps 8 GiB free and still refuses a restricted executor", () => {
  assert.deepEqual([...workerModes], ["Dev", "Everyday", "Gaming"]);
  assert.equal((workerModes as readonly string[]).includes("gaming"), false);
  assert.equal((modeIds as readonly string[]).includes("Dev"), false);
  assert.equal(modeHeadroomBytes.Dev, 4 * gib);
  assert.equal(modeHeadroomBytes.Everyday, 6 * gib);
  assert.equal(modeHeadroomBytes.Gaming, 8 * gib);

  const now = 10_000_000;
  const resources = (over: Partial<Resources> = {}): Resources => ({
    ramFreeBytes: 20 * gib, ramTotalBytes: 32 * gib, vramFreeBytes: 14 * gib, vramTotalBytes: 16 * gib, gpuUtil: 3, mode: "Dev", at: now, ...over,
  });
  const need = executorNeeds("ollama", "qwen4:latest").ramBytes;
  const justFitsDev = need + modeHeadroomBytes.Dev;
  assert.equal(admitJob({ executor: "ollama", model: "qwen4:latest", ownerInitiated: false, resources: resources({ ramFreeBytes: justFitsDev }), running: [], now }).ok, true);
  const gaming = admitJob({ executor: "ollama", model: "qwen4:latest", ownerInitiated: false, resources: resources({ ramFreeBytes: justFitsDev, mode: "Gaming" }), running: [], now });
  assert.equal(gaming.ok, false);
  assert.equal(!gaming.ok && gaming.defer, true);
  assert.match(!gaming.ok ? gaming.reason : "", /Gaming mode keeps 8\.0 GB free/);

  for (const mode of workerModes) {
    for (const executor of ["grok", "codex", "gemini"] as const satisfies readonly ExecutorId[]) {
      const refused = admitJob({ executor, model: null, ownerInitiated: true, resources: resources({ mode, ramFreeBytes: 64 * gib }), running: [], now });
      assert.equal(refused.ok, false, `${mode} ${executor}`);
      assert.equal(!refused.ok && refused.defer, false, `${mode} ${executor}`);
      assert.match(!refused.ok ? refused.reason : "", /not cleared to be given work/);
    }
    const unattended = admitJob({ executor: "claude_code", model: null, ownerInitiated: false, resources: resources({ mode, ramFreeBytes: 64 * gib }), running: [], now });
    assert.equal(unattended.ok, false, mode);
    assert.equal(!unattended.ok && unattended.defer, false, mode);
  }
});

it("an unreachable Ollama is reported with no models, and a lying snapshot is refused", async () => {
  const calls: string[] = [];
  const transport = (error: unknown): Transport => ({
    request: async (method, path) => {
      calls.push(`${method} ${path}`);
      throw error;
    },
  });
  calls.length = 0;
  const down = await ollamaSnapshot("workstation", transport(new RuntimeError("unreachable")), NOW);
  assert.equal(down.status, "unreachable");
  assert.deepEqual(down.models, []);
  assert.deepEqual(down.loaded, []);
  assert.deepEqual(down.errors, ["unreachable"]);
  assert.deepEqual(calls, ["GET /api/version"]);

  const timed = await ollamaSnapshot("workstation", transport(new RuntimeError("timeout")), NOW);
  assert.equal(timed.status, "unreachable");
  assert.deepEqual(timed.models, []);
  assert.deepEqual(timed.loaded, []);
  assert.deepEqual(timed.errors, ["timeout"]);

  const other = await ollamaSnapshot("workstation", transport(new Error("socket hang up")), NOW);
  assert.equal(other.status, "unreachable");
  assert.deepEqual(other.models, []);
  assert.deepEqual(other.loaded, []);

  const fixture = aiFixture(NOW).snapshot;
  const lying = runtimeSnapshot.safeParse({ ...fixture, status: "unreachable", errors: ["unreachable"] });
  assert.equal(lying.success, false);
  if (!lying.success) assert.match(lying.error.issues.map((issue) => issue.message).join(" "), /an unreachable runtime reports no models/);
  assert.equal(runtimeSnapshot.safeParse(down).success, true);

  const context: AiContext = {
    runtimes: [{ snapshot: { ...fixture, status: "unreachable", models: [], loaded: [], errors: ["unreachable"] }, enabled: true }],
    hardware: hardwareDemo(NOW)[0]!,
    perf: [],
    now: NOW,
  };
  const explained = explainLocalAi({ kind: "status" }, context);
  assert.match(explained.facts.map((fact) => fact.text).join(" "), /is unreachable/);
  assert.equal(explained.facts.some((fact) => /^Loaded:/.test(fact.text)), false);
  assert.match(explained.missing.join(" "), /no current read/);
  assert.equal(JSON.stringify(explained).includes("llama3.1:8b"), false);
  assert.equal(JSON.stringify(explained).includes("qwen2.5-coder:7b"), false);
});

it("switching mode leaves gates, Global stop, approvals, budgets and tasks as they are", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "resource-modes-"));
  const clock = { t: Date.UTC(2026, 5, 1, 13) };
  const host = createMissionHost({
    dataDir, operatorEmail: "operator@localhost", operatorPassword: "resource-modes-test-pw", previewSession: false, sessionMs: 3_600_000, now: () => clock.t,
  });
  let cookie = "";
  const call = (path: string, method = "GET", body?: object) =>
    host.handle(new Request("http://localhost/api/v1/" + path, { method, headers: { "x-mc-request": "1", cookie }, body: body ? JSON.stringify(body) : undefined }));
  const json = async (res: Response) => (await res.json()) as Record<string, any>;
  type State = {
    gates: { register: boolean; schedule: boolean; execute: boolean };
    control: { globalStop: { engaged: boolean }; mode: string };
    tasks: { id: string; state: string }[];
    budgets: unknown[];
    approvals: { id: string; state: string; taskId: string }[];
    runs: { id: string; taskId: string; outcome: string }[];
  };
  const state = async () => json(await call("agents/state")) as Promise<State>;
  const audits = () => host.db.prepare("select action, detail from audit_log order by id").all()
    .filter((row) => String(row.action).startsWith("Agent"))
    .map((row) => `${row.action} | ${row.detail}`);
  try {
    cookie = (await call("auth/login", "POST", { email: "operator@localhost", password: "resource-modes-test-pw" })).headers.get("set-cookie")!.split(";")[0]!;
    const closed = { register: false, schedule: false, execute: false };
    const open = { register: true, schedule: true, execute: true };
    let seen = await state();
    assert.deepEqual(seen.gates, closed);
    assert.equal(seen.control.globalStop.engaged, false);
    assert.equal(seen.control.mode, "balanced");
    assert.deepEqual(seen.tasks, []);

    for (const mode of modeIds) {
      assert.equal((await call("agents/mode", "PUT", { mode })).status, 200, mode);
      seen = await state();
      assert.equal(seen.control.mode, mode, mode);
      assert.deepEqual(seen.gates, closed, mode);
      assert.equal(seen.control.globalStop.engaged, false, mode);
      assert.equal(seen.tasks.length, 0, mode);
    }
    assert.equal((await call("agents/mode", "PUT", { mode: "turbo" })).status, 400);
    assert.equal((await state()).control.mode, "low_resource");
    assert.equal(audits().some((line) => line.startsWith("Agent gate changed")), false);
    assert.equal(audits().some((line) => line.includes("global stop")), false);
    assert.ok(audits().some((line) => line.startsWith("Agent operating mode changed")));

    assert.equal((await call("agents/gates", "PUT", open)).status, 200);
    assert.equal((await call("agents/agents", "POST", { id: "bd-one", templateId: "website-prospect-researcher", name: "BD one" })).status, 201);
    assert.equal((await call("agents/budgets", "PUT", { id: "main", dimension: "tokens", limit: 10_000 })).status, 200);
    const created = await json(await call("agents/tasks", "POST", { agentId: "bd-one", title: "Qualify leads", input: "Fixture input", budgetId: "main", budget: { tokens: 600 }, route: { providerId: "fixture", modelId: "fixture-model" } }));
    const firstId = String(created.id);
    const approval = await json(await call("agents/approvals", "POST", { taskId: firstId, action: "send_message" }));
    seen = await state();
    assert.equal(seen.tasks.length, 1);
    assert.equal(seen.tasks[0]!.id, firstId);
    assert.equal(seen.tasks[0]!.state, "awaiting_approval");
    assert.equal(seen.approvals.find((row) => row.id === approval.id)?.state, "pending");
    assert.deepEqual(seen.gates, open);
    assert.equal(seen.control.globalStop.engaged, false);
    const budgetsWhileWaiting = seen.budgets;

    for (const mode of modeIds) {
      assert.equal((await call("agents/mode", "PUT", { mode })).status, 200, mode);
      seen = await state();
      assert.equal(seen.control.mode, mode, mode);
      assert.deepEqual(seen.gates, open, mode);
      assert.equal(seen.control.globalStop.engaged, false, mode);
      assert.deepEqual(seen.tasks.map((row) => [row.id, row.state]), [[firstId, "awaiting_approval"]], mode);
      assert.equal(seen.approvals.find((row) => row.id === approval.id)?.state, "pending", mode);
      assert.deepEqual(seen.budgets, budgetsWhileWaiting, mode);
    }
    assert.equal((await call(`agents/approvals/${approval.id}/decide`, "POST", { grant: true })).status, 200);
    seen = await state();
    assert.equal(seen.tasks.find((row) => row.id === firstId)?.state, "queued");
    assert.equal(seen.approvals.find((row) => row.id === approval.id)?.state, "granted");
    assert.equal(seen.tasks.length, 1);

    const stopped = await json(await call("agents/stop", "PUT", { engaged: true, reason: "owner stop" }));
    assert.equal(stopped.engaged, true);
    assert.equal(stopped.cancelled, 1);
    for (const mode of modeIds) {
      assert.equal((await call("agents/mode", "PUT", { mode })).status, 200, mode);
      seen = await state();
      assert.equal(seen.control.globalStop.engaged, true, mode);
      assert.deepEqual(seen.gates, open, mode);
      assert.deepEqual(seen.tasks.map((row) => [row.id, row.state]), [[firstId, "cancelled"]], mode);
      assert.deepEqual(seen.budgets, budgetsWhileWaiting, mode);
    }
    const released = await json(await call("agents/stop", "PUT", { engaged: false, reason: "owner release" }));
    assert.deepEqual(released, { engaged: false, cancelled: 0 });
    seen = await state();
    assert.equal(seen.tasks.find((row) => row.id === firstId)?.state, "cancelled");
    assert.equal(seen.control.globalStop.engaged, false);
    assert.equal(seen.tasks.length, 1);

    const second = await json(await call("agents/tasks", "POST", { agentId: "bd-one", title: "Second lead", input: "Fixture input", budgetId: "main", budget: { tokens: 600 }, route: { providerId: "fixture", modelId: "fixture-model" } }));
    const secondId = String(second.id);
    assert.notEqual(secondId, firstId);
    seen = await state();
    assert.equal(seen.tasks.find((row) => row.id === secondId)?.state, "queued");
    assert.equal(seen.tasks.length, 2);
    const budgetsWhileQueued = seen.budgets;

    for (const mode of ["gaming", "low_resource", "editing"] as const) {
      assert.equal((await call("agents/mode", "PUT", { mode })).status, 200, mode);
      if (mode === "gaming") {
        assert.deepEqual(await json(await call("agents/dispatch", "POST", {})), { ran: [], stoppedBecause: "nothing_runnable" });
      }
      seen = await state();
      assert.equal(seen.tasks.find((row) => row.id === secondId)?.state, "queued", mode);
      assert.equal(seen.tasks.find((row) => row.id === firstId)?.state, "cancelled", mode);
      assert.equal(seen.tasks.length, 2, mode);
      assert.equal(seen.control.globalStop.engaged, false, mode);
      assert.deepEqual(seen.gates, open, mode);
      assert.deepEqual(seen.budgets, budgetsWhileQueued, mode);
    }
    assert.equal((await call("agents/mode", "PUT", { mode: "balanced" })).status, 200);
    const ran = await json(await call("agents/dispatch", "POST", {}));
    assert.deepEqual(ran.ran, [{ id: secondId, outcome: "succeeded" }]);
    seen = await state();
    assert.equal(seen.tasks.length, 2);
    assert.equal(seen.tasks.find((row) => row.id === firstId)?.state, "cancelled");
    assert.equal(seen.tasks.find((row) => row.id === secondId)?.state, "succeeded");
    assert.equal(seen.runs.length, 1);
    assert.equal(seen.runs[0]!.taskId, secondId);
    assert.equal(seen.control.globalStop.engaged, false);
    const again = await json(await call("agents/dispatch", "POST", {}));
    assert.deepEqual(again.ran, []);
    seen = await state();
    assert.equal(seen.tasks.length, 2);
    assert.equal(seen.runs.length, 1);
  } finally {
    host.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
