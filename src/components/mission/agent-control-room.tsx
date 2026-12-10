import { useCallback, useEffect, useRef, useState } from "react";
import { Panel } from "@/components/mission/bits";
import { Button } from "@/components/ui/button";
import { usePlatformSession, moduleVisible } from "@/lib/mission/platform/client";
import { agentsApi, errorText, undecidable, when, type AgentsState, type Recommendation } from "./agent-api";
import { ProviderPanel, TemplatePanel, HandoverPanel, UsagePanel, EvaluationPanel } from "./agent-panels";

const field = "block w-full min-w-0 rounded-md border border-border bg-bg px-2 py-2 text-sm";
const tabs = [["control", "Control room"], ["templates", "Templates"], ["providers", "Providers and roles"], ["handover", "Handover"], ["usage", "Usage"], ["evaluation", "Evaluation lab"]] as const;
type Tab = (typeof tabs)[number][0];
function RunActions({ runId, state, act, busy }: { runId: string; state: AgentsState; act: Act; busy: boolean }) {
  const actions = state.actions.filter((a) => a.runId === runId);
  const [prompt, setPrompt] = useState("");
  const [target, setTarget] = useState("chatgpt");
  const [copied, setCopied] = useState(false);
  return (
    <div className="mt-2 grid gap-2">
      {actions.length ? (
        <ul aria-label="Proposed actions" className="grid gap-1">
          {actions.map((a) => (
            <li key={a.id} className="min-w-0 rounded border border-border p-2 text-xs">
              <p className="break-words"><b>{a.priority === 1 ? "Do first" : a.priority === 2 ? "Soon" : "When convenient"}:</b> {a.title} <span className="text-subtle">({a.effort}; {a.state})</span></p>
              <p className="break-words text-muted">{a.detail} Evidence: {a.evidence}</p>
              {a.state === "proposed" || a.state === "accepted" ? (
                <span className="mt-1 flex flex-wrap gap-2">
                  {a.state === "proposed" ? <Button disabled={busy} onClick={() => void act("Action accepted.", `actions/${a.id}`, "PUT", { state: "accepted" })}>Accept</Button> : null}
                  <Button disabled={busy} onClick={() => void act("Action marked done.", `actions/${a.id}`, "PUT", { state: "done" })}>Mark done</Button>
                  <Button disabled={busy} onClick={() => void act("Action dismissed.", `actions/${a.id}`, "PUT", { state: "dismissed" })}>Dismiss</Button>
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      <div className="flex flex-wrap items-end gap-2">
        <label className="grid gap-1 text-xs">Hand over to
          <select className={field} value={target} onChange={(e) => setTarget(e.target.value)} aria-label="Handover target">{["chatgpt", "codex", "claude_code", "gemini"].map((t) => <option key={t} value={t}>{t.replaceAll("_", " ")}</option>)}</select>
        </label>
        <Button disabled={busy} onClick={async () => { const r = await act("Handover prepared. Review it before pasting it anywhere.", `runs/${runId}/handover`, "POST", { target }); setPrompt(typeof r?.prompt === "string" ? r.prompt : ""); setCopied(false); }}>Prepare handover</Button>
      </div>
      {prompt ? (
        <div className="grid gap-1">
          <textarea readOnly className={`${field} font-mono text-xs`} rows={8} value={prompt} aria-label="Copyable handover" />
          <Button onClick={() => { void navigator.clipboard?.writeText(prompt).then(() => setCopied(true)); }}>{copied ? "Copied" : "Copy to clipboard"}</Button>
        </div>
      ) : null}
    </div>
  );
}

function Briefing({ state, act, busy }: { state: AgentsState; act: Act; busy: boolean }) {
  const [ws, setWs] = useState("rdh");
  const [md, setMd] = useState("");
  void state;
  return (
    <Panel title="Daily business briefing">
      <p className="text-sm text-muted">Built from recorded evidence only. A section with no connected source says so instead of reporting all clear.</p>
      <div className="mt-2 flex flex-wrap items-end gap-2">
        <label className="grid gap-1 text-xs">Workspace<input className={field} value={ws} onChange={(e) => setWs(e.target.value)} /></label>
        <Button disabled={busy} onClick={async () => { const r = await act("Briefing generated.", "briefing", "POST", { workspace: ws }); setMd(typeof r?.markdown === "string" ? r.markdown : ""); }}>Generate today's briefing</Button>
      </div>
      {md ? <pre aria-label="Briefing" className="mt-2 max-h-96 overflow-auto whitespace-pre-wrap break-words rounded bg-bg p-2 text-xs">{md}</pre> : null}
    </Panel>
  );
}

export function LiveProgress({ id }: { id: string }) {
  const [p, setP] = useState<{ running: boolean; approxTokens?: number; tail?: string } | null>(null);
  useEffect(() => {
    let on = true;
    const tick = () => agentsApi<{ running: boolean; approxTokens?: number; tail?: string }>(`tasks/${id}/live`).then((r) => on && setP(r)).catch(() => on && setP(null));
    void tick();
    const t = setInterval(tick, 2000);
    return () => { on = false; clearInterval(t); };
  }, [id]);
  if (!p?.approxTokens) return <p className="text-xs text-subtle">Waiting for the model to start generating.</p>;
  return (
    <details className="text-xs text-muted">
      <summary>Generating: about {p.approxTokens} tokens so far (untrusted text, may be incomplete)</summary>
      <pre className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap break-words rounded bg-bg p-2">{p.tail}</pre>
    </details>
  );
}
const stateTone: Record<string, string> = { queued: "text-muted", running: "text-info", succeeded: "text-ok", failed: "text-bad", timed_out: "text-bad", blocked: "text-warn", awaiting_approval: "text-warn", cancelled: "text-subtle" };

export function AgentControlRoom() {
  const session = usePlatformSession();
  const allowed = session.role === "operator" && moduleVisible("agents", session.modules);
  const [state, setState] = useState<AgentsState>();
  const [failed, setFailed] = useState(false);
  const [tab, setTab] = useState<Tab>("control");
  const [message, setMessage] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);

  const load = useCallback(async () => {
    try {
      const next = await agentsApi<AgentsState>("state");
      if (alive.current) { setState(next); setFailed(false); }
    } catch { if (alive.current) setFailed(true); }
  }, []);
  useEffect(() => {
    alive.current = true;
    if (!allowed) return;
    void load();
    const timer = setInterval(() => void load(), 15_000);
    return () => { alive.current = false; clearInterval(timer); };
  }, [allowed, load]);
  if (!allowed) return null;

  /** Run one owner action, show a plain result, and reload. Failures are shown in plain words. */
  const act = async (label: string, path: string, method: string, body?: object) => {
    setBusy(true);
    try {
      const result = await agentsApi<Record<string, unknown>>(path, method, body);
      setMessage({ tone: "ok", text: label });
      await load();
      return result;
    } catch (error) {
      const code = (error as Error).message;
      setMessage({ tone: "bad", text: errorText[code] ?? code });
      return null;
    } finally { setBusy(false); }
  };
  const ctx = { state, act, busy };

  return (
    <div className="grid min-w-0 grid-cols-1 gap-3 [&>*]:min-w-0" data-testid="agent-control-room">
      {failed ? <p role="alert" className="rounded-md border border-border p-3 text-sm text-warn">The control room could not be reached. What is shown may be out of date.</p> : null}
      {!state ? <p className="text-sm text-muted">Loading the control room.</p> : (
        <>
          <Status state={state} act={act} busy={busy} />
          <div role="tablist" aria-label="Agent areas" className="flex flex-wrap gap-2">
            {tabs.map(([id, label]) => (
              <button key={id} role="tab" aria-selected={tab === id} onClick={() => setTab(id)} className={`rounded-md border px-3 py-2 text-sm ${tab === id ? "border-accent bg-surface-2" : "border-border"}`}>{label}</button>
            ))}
          </div>
          {message ? <p role="status" className={`text-sm ${message.tone === "ok" ? "text-ok" : "text-bad"}`}>{message.text}</p> : null}
          {tab === "control" ? <ControlRoom state={state} act={act} busy={busy} /> : null}
          {tab === "templates" ? <TemplatePanel {...ctx} state={state} /> : null}
          {tab === "providers" ? <ProviderPanel {...ctx} state={state} /> : null}
          {tab === "handover" ? <HandoverPanel {...ctx} state={state} /> : null}
          {tab === "usage" ? <UsagePanel state={state} /> : null}
          {tab === "evaluation" ? <EvaluationPanel state={state} /> : null}
        </>
      )}
    </div>
  );
}
export type Act = (label: string, path: string, method: string, body?: object) => Promise<Record<string, unknown> | null>;

function Status({ state, act, busy }: { state: AgentsState; act: Act; busy: boolean }) {
  const stop = state.control.globalStop;
  const gates = [["register", "Register agents"], ["schedule", "Schedule tasks"], ["execute", "Run tasks"]] as const;
  return (
    <Panel title="Agent control" extra={<span className={`text-xs ${stop.engaged ? "text-bad" : "text-ok"}`}>{stop.engaged ? "Global stop engaged" : "Running normally"}</span>}>
      <p className="text-sm text-muted">Nothing here sends messages, spends money or contacts a service. Only an offline fixture adapter can run; every other adapter is a plan only{state.flags.live ? "" : " and the host live switch is off"}.</p>
      <div className="mt-3 grid gap-3 sm:grid-cols-3">
        {gates.map(([gate, label]) => (
          <label key={gate} className="flex min-w-0 items-center gap-2 rounded-md border border-border p-2 text-sm">
            <input type="checkbox" checked={state.gates[gate]} disabled={busy} onChange={(e) => void act(`${label} ${e.target.checked ? "enabled" : "disabled"}.`, "gates", "PUT", { ...state.gates, [gate]: e.target.checked })} />
            <span className="min-w-0">{label}<span className="block text-xs text-subtle">{state.gates[gate] ? "Open" : "Closed (default)"}</span></span>
          </label>
        ))}
      </div>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <label className="grid gap-1 text-sm">Operating mode
          <select className={field} value={state.control.mode} disabled={busy} onChange={(e) => void act(`Mode set to ${state.modes[e.target.value]?.label}.`, "mode", "PUT", { mode: e.target.value })}>
            {Object.entries(state.modes).map(([id, m]) => <option key={id} value={id}>{m.label}</option>)}
          </select>
          <span className="text-xs text-subtle">{state.modes[state.control.mode]?.note} Modes defer work; they never start or stop hardware.</span>
        </label>
        <div className="grid content-start gap-1">
          {stop.engaged
            ? <Button disabled={busy} onClick={() => void act("Global stop released. Nothing was restarted.", "stop", "PUT", { engaged: false })}>Release global stop</Button>
            : <Button disabled={busy} onClick={() => void act("Global stop engaged. Unfinished tasks were cancelled.", "stop", "PUT", { engaged: true, reason: "Stopped by the owner." })}>Global stop</Button>}
          <span className="text-xs text-subtle">{stop.engaged ? `Engaged by ${stop.by} at ${when(stop.at)}. Releasing it restarts nothing.` : "Cancels every unfinished task and blocks new work, and stays in force after a restart."}</span>
        </div>
      </div>
    </Panel>
  );
}

function ControlRoom({ state, act, busy }: { state: AgentsState; act: Act; busy: boolean }) {
  const [agentId, setAgentId] = useState("");
  const [title, setTitle] = useState("");
  const [input, setInput] = useState("");
  const [priority, setPriority] = useState(5);
  const [tokens, setTokens] = useState(2000);
  const [budgetId, setBudgetId] = useState("main");
  const [workspace, setWorkspace] = useState("rdh");
  const [lines, setLines] = useState("");
  const [repository, setRepository] = useState("");
  const [limit, setLimit] = useState(10000);
  const [rec, setRec] = useState<Recommendation | null>(null);
  const agent = state.agents.find((a) => a.id === agentId) ?? state.agents.find((a) => a.status === "active");
  const template = state.templates.find((t) => t.id === agent?.templateId);
  const workflow = template ? state.workflows[template.id] : undefined;
  const workflowParams = (): Record<string, unknown> => {
    if (!workflow) return {};
    if (workflow.id === "repo_monitor") return { workspace };
    if (workflow.id === "doc_review") return { workspace, repository };
    return { workspace, urls: lines.split("\n").map((x) => x.trim()).filter(Boolean) };
  };
  const pending = state.runs.filter((r) => r.review === "pending");
  const running = state.tasks.filter((t) => t.state === "running").length;
  const recommend = async () => {
    if (!template) return;
    const r = await act("Recommendation prepared. It is advice only.", "recommend", "POST", { templateId: template.id });
    setRec(r as unknown as Recommendation | null);
  };
  const chosen = rec?.recommendation.recommended ?? null;
  return (
    <div className="grid min-w-0 grid-cols-1 gap-3 [&>*]:min-w-0">
      <Panel title="New task">
        {state.agents.length === 0 ? <p className="text-sm text-muted">No agent is registered. Register one from the Templates tab.</p> : (
          <form className="grid gap-3" onSubmit={(e) => { e.preventDefault(); if (!agent) return; void act("Task queued.", "tasks", "POST", workflow ? { agentId: agent.id, title, input, priority, budgetId, budget: {}, route: { providerId: "workflow", modelId: "deterministic-workflow" }, params: workflowParams() } : { agentId: agent.id, title, input, priority, budgetId, budget: { tokens }, route: { providerId: chosen?.providerId ?? "fixture", modelId: chosen?.modelId ?? "fixture-model" } }); }}>
            <label className="grid gap-1 text-sm">Agent
              <select className={field} value={agent?.id ?? ""} onChange={(e) => { setAgentId(e.target.value); setRec(null); }}>{state.agents.map((a) => <option key={a.id} value={a.id}>{a.name} ({a.status})</option>)}</select>
            </label>
            <label className="grid gap-1 text-sm">Title<input className={field} value={title} minLength={3} maxLength={120} required onChange={(e) => setTitle(e.target.value)} /></label>
            {workflow ? (
              <div className="grid gap-2 rounded-md border border-border p-3 text-sm" data-testid="workflow-params">
                <p className="font-medium">Evidence-based workflow</p>
                <p className="text-xs text-muted">{workflow.help} It runs without a model, reads only what you approved, and proposes actions; it writes nothing.</p>
                <label className="grid gap-1 text-xs">Workspace<input className={field} value={workspace} pattern="[a-z][a-z0-9-]{1,31}" onChange={(e) => setWorkspace(e.target.value)} /></label>
                {workflow.id === "doc_review" ? <label className="grid gap-1 text-xs">Repository (owner/name)<input className={field} value={repository} onChange={(e) => setRepository(e.target.value)} /></label> : null}
                {["site_audit", "prospect_research", "competitor_research"].includes(workflow.id) ? <label className="grid gap-1 text-xs">Addresses, one per line<textarea className={field} rows={3} value={lines} onChange={(e) => setLines(e.target.value)} placeholder="https://example.com/" /></label> : null}
              </div>
            ) : (
              <label className="grid gap-1 text-sm">What it should do<textarea className={field} rows={3} maxLength={40000} value={input} onChange={(e) => setInput(e.target.value)} /></label>
            )}
            <div className="grid gap-3 sm:grid-cols-3">
              <label className="grid gap-1 text-sm">Priority (0 to 9)<input className={field} type="number" min={0} max={9} value={priority} onChange={(e) => setPriority(Number(e.target.value))} /></label>
              <label className="grid gap-1 text-sm">Token budget id<input className={field} value={budgetId} pattern="[a-z0-9][a-z0-9-]{1,39}" onChange={(e) => setBudgetId(e.target.value)} /></label>
              <label className="grid gap-1 text-sm">Tokens requested<input className={field} type="number" min={0} value={tokens} onChange={(e) => setTokens(Number(e.target.value))} /></label>
            </div>
            {template ? (
              <div className="rounded-md border border-border p-3 text-sm">
                <p className="font-medium">Required tools and permissions</p>
                <p className="mt-1 text-muted">Read or draft only: {template.tools.map((t) => t.replaceAll("_", " ")).join(", ")}.</p>
                <p className="text-muted">Always needs your approval: {template.approvals.map((t) => t.replaceAll("_", " ")).join(", ")}.</p>
                <p className="text-muted">Data class: {template.dataClass.replaceAll("_", " ")}. Models allowed: {template.providerScope === "local" ? "local only" : "approved providers"}.</p>
                <Button type="button" className="mt-2" disabled={busy} onClick={() => void recommend()}>Get a model recommendation</Button>
                {rec ? (
                  <div className="mt-2" data-testid="recommendation">
                    <p>{chosen ? <>Recommended: <b>{chosen.modelId}</b> on {chosen.providerId}. {chosen.startable ? "It could start." : "It cannot start automatically."}</> : "No model qualifies."}</p>
                    {chosen?.blockers.length ? <ul className="list-disc pl-5 text-warn">{chosen.blockers.map((b) => <li key={b}>{b.replaceAll("_", " ")}</li>)}</ul> : null}
                    {rec.recommendation.missing.length ? <ul className="list-disc pl-5 text-subtle">{rec.recommendation.missing.map((m) => <li key={m}>Missing: {m}</li>)}</ul> : null}
                    <p className="text-xs text-subtle">A recommendation is never permission. It is checked again against current evidence when the task is dispatched.</p>
                  </div>
                ) : null}
              </div>
            ) : null}
            <Button type="submit" disabled={busy || !agent}>Queue task</Button>
          </form>
        )}
      </Panel>
      <Panel title="Queue" extra={<Button disabled={busy} onClick={() => void act("Dispatch finished.", "dispatch", "POST", {})}>Run queue ({running} running)</Button>}>
        {state.tasks.length === 0 ? <p className="text-sm text-muted">No tasks yet.</p> : (
          <ul className="grid gap-2">
            {state.tasks.slice(0, 50).map((t) => (
              <li key={t.id} className="min-w-0 rounded-md border border-border p-2 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="min-w-0 break-words font-medium">{t.title}</span>
                  <span className={stateTone[t.state]}>{t.state.replaceAll("_", " ")}</span>
                </div>
                <p className="text-xs text-subtle">Priority {t.priority} · attempt {t.attempt} of {t.maxAttempts} · route {t.route.providerId}/{t.route.modelId}{t.dependsOn.length ? ` · after ${t.dependsOn.length}` : ""}</p>
                {t.note ? <p className="break-words text-xs text-muted">{t.note}</p> : null}
                {t.state === "running" && t.route.providerId !== "fixture" ? <LiveProgress id={t.id} /> : null}
                <div className="mt-1 flex gap-2">
                  {t.state === "blocked" ? <Button disabled={busy} onClick={() => void act("Task returned to the queue.", `tasks/${t.id}/requeue`, "POST", {})}>Return to queue</Button> : null}
                  {["queued", "blocked", "awaiting_approval", "running"].includes(t.state) ? <Button disabled={busy} onClick={() => void act("Task cancelled.", `tasks/${t.id}/cancel`, "POST", {})}>Cancel</Button> : null}
                </div>
              </li>
            ))}
          </ul>
        )}
      </Panel>
      {state.approvals.some((a) => a.state === "pending") ? (
        <Panel title="Approvals waiting for you">
          <ul className="grid gap-2">
            {state.approvals.filter((a) => a.state === "pending").map((a) => (
              <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                <span>{a.action.replaceAll("_", " ")} for {a.taskId} (expires {when(a.expiresAt)})</span>
                {undecidable(a) ? <span className="text-muted">{undecidable(a)}</span> : (
                  <span className="flex gap-2"><Button disabled={busy} onClick={() => void act("Approval granted for one use.", `approvals/${a.id}/decide`, "POST", { grant: true })}>Approve once</Button><Button disabled={busy} onClick={() => void act("Approval denied.", `approvals/${a.id}/decide`, "POST", { grant: false })}>Deny</Button></span>
                )}
              </li>
            ))}
          </ul>
        </Panel>
      ) : null}
      <Briefing state={state} act={act} busy={busy} />
      <Panel title={`Outputs to review (${pending.length})`}>
        {pending.length === 0 ? <p className="text-sm text-muted">Nothing is waiting for review.</p> : (
          <ul className="grid gap-3">
            {pending.map((r) => (
              <li key={r.id} className="min-w-0 rounded-md border border-border p-2 text-sm">
                <p className="text-xs text-subtle">{r.providerId}/{r.modelId} · {when(r.finishedAt)} · output is untrusted text</p>
                <pre className="mt-1 max-h-72 overflow-auto whitespace-pre-wrap break-words rounded bg-bg p-2 text-xs">{r.output}</pre>
                <RunActions runId={r.id} state={state} act={act} busy={busy} />
                <p className="mt-1 text-xs text-muted">{r.costBasis}</p>
                <div className="mt-2 flex gap-2"><Button disabled={busy} onClick={() => void act("Output accepted.", `runs/${r.id}/review`, "POST", { verdict: "accepted" })}>Accept</Button><Button disabled={busy} onClick={() => void act("Output rejected.", `runs/${r.id}/review`, "POST", { verdict: "rejected" })}>Reject</Button></div>
              </li>
            ))}
          </ul>
        )}
      </Panel>
      <Panel title="Budgets">
        <p className="text-xs text-subtle">A budget is a limit on what may start. Each step reserves its expected tokens before it starts, and nothing starts when the reservation does not fit; reserved tokens cannot be spent twice. Usage is settled from each tool's own report after the step ends. Subscription tools (Claude Code, Codex, Gemini, Grok) cannot be stopped at a token count while they run, so a step can use more than it reserved: the overrun is recorded on the step and charged as far as the limit allows, and nothing new starts on that budget until the steps running at the time have settled.</p>
        <ul className="mt-2 grid gap-1 text-sm">
          {state.budgets.length === 0 ? <li className="text-muted">No budget is approved, so no task can start.</li> : state.budgets.map((b) => (
            <li key={`${b.id}-${b.dimension}`} className="flex flex-wrap justify-between gap-2"><span>{b.id} · {b.dimension.replaceAll("_", " ")}</span><span>{b.spent} spent · {b.reserved} reserved · {b.remaining} left of {b.limit}</span></li>
          ))}
        </ul>
        <form className="mt-3 flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); void act("Token budget set.", "budgets", "PUT", { id: budgetId, dimension: "tokens", limit }); }}>
          <label className="grid min-w-0 gap-1 text-sm">Token limit (for reservations) for “{budgetId}”<input className={field} type="number" min={0} value={limit} onChange={(e) => setLimit(Number(e.target.value))} /></label>
          <Button type="submit" disabled={busy}>Approve budget</Button>
        </form>
      </Panel>
    </div>
  );
}
