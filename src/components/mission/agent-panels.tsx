import { useState } from "react";
import { Panel } from "@/components/mission/bits";
import { Button } from "@/components/ui/button";
import { roles } from "@/lib/mission/agents/roles";
import { summariseUsage, type TaskRecord } from "@/lib/mission/agents/usage";
import { planEvaluation, summariseRuns, minRunsForRouting, type EvalRun } from "@/lib/mission/agents/evaluation";
import { handoverTargets } from "@/lib/mission/agents/handover-targets";
import type { CapabilityKind } from "@/lib/mission/agents/template-contract";
import type { AgentsState } from "./agent-api";
import { usd } from "./agent-api";
import type { Act } from "./agent-control-room";

const field = "block w-full min-w-0 rounded-md border border-border bg-bg px-2 py-2 text-sm";
type Props = { state: AgentsState; act: Act; busy: boolean };

export function TemplatePanel({ state, act, busy }: Props) {
  const [category, setCategory] = useState("all");
  const categories = [...new Set(state.templates.map((t) => t.category))];
  const list = state.templates.filter((t) => category === "all" || t.category === category);
  return (
    <Panel title={`Agent template library (${state.templates.length})`}>
      <p className="text-sm text-muted">Every template starts inactive. Registering one creates an agent that can only use the read and draft tools the template names, and every sensitive action still needs your approval.</p>
      <label className="mt-3 grid max-w-xs gap-1 text-sm">Group
        <select className={field} value={category} onChange={(e) => setCategory(e.target.value)}>
          <option value="all">All groups</option>{categories.map((c) => <option key={c} value={c}>{c.replaceAll("_", " ")}</option>)}
        </select>
      </label>
      <ul className="mt-3 grid gap-2 lg:grid-cols-2">
        {list.map((t) => {
          const registered = state.agents.find((a) => a.templateId === t.id);
          return (
            <li key={t.id} className="min-w-0 rounded-md border border-border p-3 text-sm">
              <p className="break-words font-medium">{t.name}</p>
              <p className="text-xs text-subtle">{t.category.replaceAll("_", " ")} · {t.dataClass.replaceAll("_", " ")} · {t.providerScope === "local" ? "local models only" : "approved providers"} · schedule {t.schedule.kind}{t.schedule.at ? ` ${t.schedule.at}` : ""}</p>
              <p className="mt-1 text-muted">{t.objective}</p>
              <p className="mt-1 text-xs text-subtle">Tools: {t.tools.map((x) => x.replaceAll("_", " ")).join(", ")}. Budget: {t.budget.maxTokens} tokens, {t.budget.maxWallSeconds} s, no charge.</p>
              <Button className="mt-2" disabled={busy || !!registered || !state.gates.register} onClick={() => void act(`${t.name} registered.`, "agents", "POST", { id: t.id.slice(0, 40).replace(/-+$/, ""), templateId: t.id, name: t.name.slice(0, 60) })}>
                {registered ? "Registered" : state.gates.register ? "Register agent" : "Registering is switched off"}
              </Button>
            </li>
          );
        })}
      </ul>
    </Panel>
  );
}

const presets = [
  { id: "chatgpt-app", label: "ChatGPT", vendor: "OpenAI", note: "Used by copying a handover into the app. A subscription does not give API access." },
  { id: "claude-app", label: "Claude", vendor: "Anthropic", note: "Used by copying a handover into the app, or through an official CLI you have installed." },
  { id: "gemini-app", label: "Gemini", vendor: "Google", note: "Used by copying a handover into the app. A subscription does not give API access." },
  { id: "qwen-local", label: "Qwen (local)", vendor: "Alibaba", note: "A local model you have installed yourself. It appears automatically when a runtime reports it." },
] as const;

export function ProviderPanel({ state, act, busy }: Props) {
  const [monthly, setMonthly] = useState<Record<string, string>>({});
  const [modelFor, setModelFor] = useState<Record<string, string>>({});
  const addPreset = (p: (typeof presets)[number]) => {
    const local = p.id === "qwen-local";
    if (local) return;
    const model = (modelFor[p.id] || "manual-model").trim();
    void act(`${p.label} added as a manual-handover provider.`, `providers/${p.id}`, "PUT", {
      id: p.id, label: p.label, locality: "cloud", vendor: p.vendor, auth: "subscription_login", integration: "manual_handover",
      billing: { kind: "subscription_app", subscriptionCoversApi: false, monthlyUsdManual: monthly[p.id] ? Number(monthly[p.id]) : null, approvedBudgetUsd: 0 },
      status: "configured", verifiedAt: null, privacy: "third_party_unreviewed", usage: { source: "manual", note: "Entered by the owner." },
      models: [{ id: model, label: model, contextTokens: null, capabilities: { coding: null, reasoning: null, summarisation: null, research: null, documents: null, automation: null }, toolCalling: null, vision: null, price: null, arch: null, measuredTokensPerSecond: null }],
    });
  };
  const options = state.providers.filter((p) => p.id !== "fixture").flatMap((p) => p.models.map((m) => ({ key: `${p.id}|${m.id}`, label: `${p.label} · ${m.label}` })));
  return (
    <div className="grid min-w-0 grid-cols-1 gap-3 [&>*]:min-w-0">
      <Panel title="Providers">
        <p className="text-sm text-muted">Nothing is connected or contacted from here. A provider you add is a record of what you have. Subscriptions are reached only by copying a handover or through an official CLI, never assumed to have API access.</p>
        <ul className="mt-3 grid gap-2 lg:grid-cols-2">
          {state.providers.map((p) => (
            <li key={p.id} className="min-w-0 rounded-md border border-border p-3 text-sm">
              <p className="break-words font-medium">{p.label}</p>
              <p className="text-xs text-subtle">{p.locality} · {p.billing.kind.replaceAll("_", " ")} · {p.status} · {p.verifiedAt ? `verified ${new Date(p.verifiedAt).toLocaleString()}` : "availability not verified"}</p>
              <p className="text-xs text-muted">{p.models.length} model{p.models.length === 1 ? "" : "s"}{p.billing.kind === "subscription_app" ? " · subscription: no API access assumed" : ""}{p.billing.monthlyUsdManual !== null ? ` · $${p.billing.monthlyUsdManual}/month (entered by you)` : ""}</p>
            </li>
          ))}
        </ul>
        <div className="mt-3 grid gap-2 sm:grid-cols-2">
          {presets.map((p) => (
            <div key={p.id} className="min-w-0 rounded-md border border-border p-3 text-sm">
              <p className="font-medium">{p.label}</p>
              <p className="text-xs text-subtle">{p.note}</p>
              {p.id === "qwen-local" ? null : (
                <div className="mt-2 grid gap-2">
                  <label className="grid gap-1 text-xs">Model name you use<input className={field} value={modelFor[p.id] ?? ""} placeholder="manual-model" onChange={(e) => setModelFor({ ...modelFor, [p.id]: e.target.value })} /></label>
                  <label className="grid gap-1 text-xs">Monthly subscription cost (optional, entered by you)<input className={field} inputMode="decimal" value={monthly[p.id] ?? ""} onChange={(e) => setMonthly({ ...monthly, [p.id]: e.target.value })} /></label>
                  <Button disabled={busy || state.providers.some((x) => x.id === p.id)} onClick={() => addPreset(p)}>{state.providers.some((x) => x.id === p.id) ? "Added" : `Add ${p.label}`}</Button>
                </div>
              )}
            </div>
          ))}
        </div>
      </Panel>
      <Panel title="Preferred roles">
        <p className="text-sm text-muted">Choose which model you prefer for each role. A preference is only a preference: the router still checks privacy, evidence and budget before anything could start.</p>
        <ul className="mt-3 grid gap-2 lg:grid-cols-2">
          {roles.map((r) => {
            const current = state.roles[r.id]?.primary;
            return (
              <li key={r.id} className="min-w-0 rounded-md border border-border p-3 text-sm">
                <label className="grid gap-1">{r.name}
                  <select className={field} aria-label={`Preferred model for ${r.name}`} disabled={busy} value={current ? `${current.providerId}|${current.modelId}` : ""}
                    onChange={(e) => { const [providerId, modelId] = e.target.value.split("|"); void act(`${r.name} preference saved.`, `roles/${r.id}`, "PUT", { primary: e.target.value ? { providerId, modelId } : null, alternatives: [] }); }}>
                    <option value="">Let the router choose</option>
                    {options.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
                  </select>
                </label>
                <p className="mt-1 text-xs text-subtle">{r.responsibility}{r.privacy === "local_only" ? " Local models only." : ""}</p>
              </li>
            );
          })}
        </ul>
      </Panel>
    </div>
  );
}

export function HandoverPanel({ state, act, busy }: Props) {
  const [target, setTarget] = useState<(typeof handoverTargets)[number]>("chatgpt");
  const [f, setF] = useState({ objective: "", projectContext: "", repo: "", branch: "main", commit: "", outstanding: "", criteria: "", boundaries: "No pushing, merging or spending without approval.", next: "" });
  const [prompt, setPrompt] = useState("");
  const [copied, setCopied] = useState(false);
  const lines = (s: string) => s.split("\n").map((x) => x.trim()).filter(Boolean);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const generate = async () => {
    const result = await act("Handover generated. Review it before pasting it anywhere.", "handover", "POST", {
      target, objective: f.objective, projectContext: f.projectContext, repository: { name: f.repo, branch: f.branch, commit: f.commit }, relevantFiles: [], previousDecisions: [], completedWork: [],
      outstandingWork: lines(f.outstanding), acceptanceCriteria: lines(f.criteria), securityBoundaries: lines(f.boundaries), nextAction: f.next,
    });
    setPrompt(typeof result?.prompt === "string" ? result.prompt : "");
    setCopied(false);
  };
  return (
    <Panel title="Cross-provider handover">
      <p className="text-sm text-muted">Prepare a self-contained brief you copy into another AI session yourself. Credentials are refused, and anything the other session sends back is stored as untrusted evidence, never as an instruction.</p>
      <form className="mt-3 grid gap-3" onSubmit={(e) => { e.preventDefault(); void generate(); }}>
        <label className="grid gap-1 text-sm">Send to
          <select className={field} value={target} onChange={(e) => setTarget(e.target.value as typeof target)}>{handoverTargets.map((t) => <option key={t} value={t}>{t.replaceAll("_", " ")}</option>)}</select>
        </label>
        <label className="grid gap-1 text-sm">Objective<textarea className={field} rows={2} required value={f.objective} onChange={set("objective")} /></label>
        <label className="grid gap-1 text-sm">Project context<textarea className={field} rows={2} required value={f.projectContext} onChange={set("projectContext")} /></label>
        <div className="grid gap-3 sm:grid-cols-3">
          <label className="grid gap-1 text-sm">Repository (owner/name)<input className={field} required value={f.repo} onChange={set("repo")} /></label>
          <label className="grid gap-1 text-sm">Branch<input className={field} required value={f.branch} onChange={set("branch")} /></label>
          <label className="grid gap-1 text-sm">Commit<input className={field} required value={f.commit} placeholder="abc1234" onChange={set("commit")} /></label>
        </div>
        <label className="grid gap-1 text-sm">Outstanding work (one per line)<textarea className={field} rows={2} required value={f.outstanding} onChange={set("outstanding")} /></label>
        <label className="grid gap-1 text-sm">Acceptance criteria (one per line)<textarea className={field} rows={2} required value={f.criteria} onChange={set("criteria")} /></label>
        <label className="grid gap-1 text-sm">Security boundaries (one per line)<textarea className={field} rows={2} required value={f.boundaries} onChange={set("boundaries")} /></label>
        <label className="grid gap-1 text-sm">Exact next action<textarea className={field} rows={2} required value={f.next} onChange={set("next")} /></label>
        <Button type="submit" disabled={busy}>Generate handover</Button>
      </form>
      {prompt ? (
        <div className="mt-3 grid gap-2">
          <label className="grid gap-1 text-sm">Copyable handover<textarea readOnly className={`${field} font-mono text-xs`} rows={12} value={prompt} /></label>
          <Button onClick={() => { void navigator.clipboard?.writeText(prompt).then(() => setCopied(true)); }}>{copied ? "Copied" : "Copy to clipboard"}</Button>
        </div>
      ) : null}
      <p className="mt-3 text-xs text-subtle">{state.handovers.length} handover{state.handovers.length === 1 ? "" : "s"} recorded; {state.handovers.filter((h) => h.reportAttached).length} with a returned report attached.</p>
    </Panel>
  );
}

const toRecord = (state: AgentsState): TaskRecord[] => state.runs.map((r) => {
  const provider = state.providers.find((p) => p.id === r.providerId);
  const task = state.tasks.find((t) => t.id === r.taskId);
  return {
    id: r.id, providerId: r.providerId, modelId: r.modelId, locality: provider?.locality ?? "local", success: r.review === "accepted" || (r.review === "pending" && task?.state === "succeeded"),
    localInferenceSeconds: r.localSeconds, tokens: r.tokens, apiCostUsd: r.apiUsdMicro === null ? null : r.apiUsdMicro / 1_000_000, humanCorrections: r.humanCorrections, minutesSavedManual: null,
  };
});

export function UsagePanel({ state }: { state: AgentsState }) {
  const [hourly, setHourly] = useState("");
  const subs = state.providers.filter((p) => p.billing.monthlyUsdManual !== null).map((p) => ({ providerId: p.id, monthlyUsd: p.billing.monthlyUsdManual! }));
  const s = summariseUsage(toRecord(state), { subscriptions: subs, hourlyValueUsd: hourly ? Number(hourly) : null });
  const sum = (pick: (r: AgentsState["runs"][number]) => number | null) => state.runs.reduce<number | null>((n, r) => (pick(r) === null ? n : (n ?? 0) + pick(r)!), null);
  const energy = sum((r) => r.energyWhMilli);
  return (
    <Panel title="Usage and value">
      <p className="text-sm text-muted">Figures are labelled by where they come from. An unknown cost is shown as unknown, never as zero.</p>
      <div className="mt-3 grid gap-3 lg:grid-cols-3">
        <section aria-label="Measured" className="min-w-0 rounded-md border border-border p-3 text-sm">
          <h3 className="font-medium">Measured</h3>
          <p>{s.measured.tasks} runs · {s.measured.succeeded} succeeded · {s.measured.failed} not accepted</p>
          <p>Tokens recorded: {s.measured.tokens}{s.measured.tasksWithoutTokens ? ` (${s.measured.tasksWithoutTokens} runs have none)` : ""}</p>
          <p>API charges: {usd(sum((r) => r.apiUsdMicro))}</p>
          <p>Local electricity (measured power × your rate): {usd(sum((r) => r.electricityUsdMicro))}</p>
          <p>Local hardware use (your estimate): {usd(sum((r) => r.hardwareUsdMicro))}</p>
          <p>Energy: {energy === null ? "unknown" : `${(energy / 1000).toFixed(3)} Wh`}</p>
          <p className="text-xs text-subtle">Local inference has no cloud charge, but electricity and hardware wear are not free. They are kept separate.</p>
        </section>
        <section aria-label="Entered by you" className="min-w-0 rounded-md border border-border p-3 text-sm">
          <h3 className="font-medium">Entered by you</h3>
          <p>Subscriptions: {s.manual.subscriptionsEntered} · ${s.manual.subscriptionMonthlyUsd}/month</p>
          <label className="mt-2 grid gap-1 text-xs">Value of an hour of your time (optional)<input className={field} inputMode="decimal" value={hourly} onChange={(e) => setHourly(e.target.value)} /></label>
        </section>
        <section aria-label="Estimated" className="min-w-0 rounded-md border border-border p-3 text-sm">
          <h3 className="font-medium">Estimated</h3>
          <p>{s.estimated.valueUsd === null ? "No value is shown until you enter both an hourly value and time-saved estimates." : `$${s.estimated.valueUsd.toFixed(2)}`}</p>
          <p className="text-xs text-subtle">{s.estimated.basis}</p>
        </section>
      </div>
      {s.notes.length ? <ul className="mt-3 list-disc pl-5 text-xs text-muted">{s.notes.map((n) => <li key={n}>{n}</li>)}</ul> : null}
    </Panel>
  );
}

export function EvaluationPanel({ state }: { state: AgentsState }) {
  const evalRuns: EvalRun[] = state.runs.filter((r) => r.review !== "pending").map((r) => ({
    taskId: state.tasks.find((t) => t.id === r.taskId)?.title ?? r.taskId, kind: (state.tasks.find((t) => t.id === r.taskId)?.kind ?? "automation") as CapabilityKind,
    providerId: r.providerId, modelId: r.modelId, correctness: r.review === "accepted" ? 1 : 0, testsPassed: null, testsTotal: null, wallMs: Math.max(0, r.finishedAt - r.startedAt),
    tokens: r.tokens, peakMemoryBytes: null, toolCalls: null, toolCallFailures: null, humanCorrections: r.humanCorrections, costUsd: r.apiUsdMicro === null ? null : r.apiUsdMicro / 1_000_000,
  }));
  const rows = summariseRuns(evalRuns);
  const plan = planEvaluation(state.providers.filter((p) => p.id !== "fixture").flatMap((p) => p.models.map((m) => ({ id: `${p.id}/${m.id}`, chargeable: p.billing.kind === "metered_api" }))), 3, false);
  return (
    <Panel title="Evaluation laboratory" className="min-w-0">
      <p className="text-sm text-muted">Compares models using runs you reviewed. A model is only compared once it has at least {minRunsForRouting} reviewed runs of the same kind, and quality outweighs speed and cost. Fixture runs prove the workflow, not model quality.</p>
      {rows.length === 0 ? <p className="mt-3 text-sm text-muted">No reviewed runs yet. Accept or reject outputs in the Control room to build a record.</p> : (
        <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[32rem] text-left text-sm">
            <thead><tr className="text-xs text-subtle"><th className="py-1 pr-3">Model</th><th className="pr-3">Kind</th><th className="pr-3">Runs</th><th className="pr-3">Accepted</th><th className="pr-3">Median time</th><th className="pr-3">Score</th><th>Evidence</th></tr></thead>
            <tbody>{rows.map((r) => (
              <tr key={`${r.modelKey}-${r.kind}`} className="border-t border-border">
                <td className="py-1 pr-3 break-all">{r.modelKey}</td><td className="pr-3">{r.kind}</td><td className="pr-3">{r.runs}</td><td className="pr-3">{Math.round(r.correctness * 100)}%</td><td className="pr-3">{(r.medianWallMs / 1000).toFixed(1)} s</td><td className="pr-3">{r.score}</td>
                <td>{r.runs >= minRunsForRouting ? "enough to compare" : `needs ${minRunsForRouting - r.runs} more`}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
      <div className="mt-4 rounded-md border border-border p-3 text-sm">
        <p className="font-medium">Planned evaluation (nothing is started)</p>
        <p className="text-muted">{plan.models.length} model{plan.models.length === 1 ? "" : "s"} across {plan.tasks} common tasks.{plan.needsApproval.length ? ` Needs approval first: ${plan.needsApproval.join(", ").replaceAll("_", " ")}.` : " Running it would still need your approval."}</p>
      </div>
    </Panel>
  );
}
