import { useEffect, useState } from "react";
import { Panel } from "@/components/mission/bits";
import { usePlatformSession, moduleVisible } from "@/lib/mission/platform/client";
import { agentRecommendations } from "@/lib/mission/agents/recommendations";
import { agentsApi, type AgentsState } from "./agent-api";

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
      <p className="mt-2 text-xs text-subtle">Advice only. Nothing here starts, approves or changes anything.</p>
    </Panel>
  );
}
