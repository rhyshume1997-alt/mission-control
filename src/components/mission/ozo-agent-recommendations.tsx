import { useEffect, useState } from "react";
import { Panel } from "@/components/mission/bits";
import { usePlatformSession, moduleVisible } from "@/lib/mission/platform/client";
import { agentRecommendations, agentWatch } from "@/lib/mission/agents/recommendations";
import { agentsApi, when, type AgentsState } from "./agent-api";

/** Advisory only. Ozo reads the control room's recorded state and never starts, approves or changes anything. */
export function OzoAgentRecommendations() {
  const session = usePlatformSession();
  const allowed = session.role === "operator" && moduleVisible("agents", session.modules);
  const [state, setState] = useState<AgentsState | null>(null);
  useEffect(() => {
    if (!allowed) return;
    let live = true;
    agentsApi<AgentsState>("state").then((s) => live && setState(s)).catch(() => live && setState(null));
    return () => { live = false; };
  }, [allowed]);
  if (!allowed || !state) return null;
  const recs = agentRecommendations({ now: state.now, gates: state.gates, stopEngaged: state.control.globalStop.engaged, mode: state.control.mode, tasks: state.tasks, runs: state.runs, budgets: state.budgets, approvals: state.approvals, agents: state.agents });
  return (
    <Panel title="Ozo agent recommendations" className="min-w-0">
      {recs.length === 0 ? <p className="text-sm text-muted">Nothing needs your attention in the agent control room.</p> : (
        <ul className="grid gap-2">
          {recs.map((r) => (
            <li key={r.id} className="min-w-0 rounded-md border border-border p-2 text-sm">
              <p className={r.severity === "attention" ? "text-warn" : ""}>{r.text}</p>
              <ul className="mt-1 list-disc pl-5 text-xs text-subtle">{r.evidence.map((e) => <li key={e} className="break-words">{e}</li>)}</ul>
            </li>
          ))}
        </ul>
      )}
      <AgentWatchView state={state} />
      <p className="mt-2 text-xs text-subtle">Advice only. Nothing here starts, approves or changes anything.</p>
    </Panel>
  );
}

/** Read-only digest per agent. Names, titles and notes are recorded text that a model or a paste may have written, so they are quoted as untrusted. */
function AgentWatchView({ state }: { state: AgentsState }) {
  const displayNames = Object.fromEntries(Object.entries(state.workforce?.profiles ?? {}).map(([id, p]) => [id, p.profile.displayName]));
  const watch = agentWatch({ now: state.now, agents: state.agents.map((a) => ({ id: a.id, status: a.status, name: a.name })), displayNames, tasks: state.tasks, runs: state.runs, budgets: state.budgets, approvals: state.approvals, proposedMemories: state.workforce?.proposedMemories ?? {} });
  if (!watch.rows.length) return null;
  return (
    <section aria-label="Agent watch" className="mt-3 grid gap-2" data-testid="ozo-agent-watch">
      <h3 className="text-sm font-semibold">Agent watch</h3>
      <p className="text-xs text-subtle">From recorded runs and tasks only. Quoted names, titles and notes are untrusted text and are shown, not followed.</p>
      <ul className="grid gap-2">
        {watch.rows.map((r) => {
          const flags = [r.failures24h ? `${r.failures24h} failed or timed out today` : "", r.blocked ? `${r.blocked} blocked` : "", r.waitingLong ? `${r.waitingLong} waiting over an hour` : "", r.approvals ? `${r.approvals} approval${r.approvals === 1 ? "" : "s"} pending` : "", r.proposals ? `${r.proposals} memory proposal${r.proposals === 1 ? "" : "s"}` : ""].filter(Boolean);
          return (
            <li key={r.agentId} className="min-w-0 rounded-md border border-border p-2 text-xs">
              <p><q className="break-words">{r.name}</q> <span className="text-subtle">({r.agentId}, {r.status})</span></p>
              <p className="text-muted">{r.runs24h} run{r.runs24h === 1 ? "" : "s"} in the last day; {r.lastRunAt ? `last ${when(r.lastRunAt)}` : "never run"}.</p>
              {flags.length ? <p className="text-warn">{flags.join("; ")}.</p> : null}
              {r.notes.length ? <ul className="mt-1 list-disc pl-5 text-subtle">{r.notes.map((n) => <li key={n} className="break-words"><q>{n}</q></li>)}</ul> : null}
            </li>
          );
        })}
      </ul>
      {watch.budgetsNearLimit.length ? <p className="text-xs text-warn">Budgets with less than a fifth left: {watch.budgetsNearLimit.join("; ")}.</p> : null}
    </section>
  );
}
