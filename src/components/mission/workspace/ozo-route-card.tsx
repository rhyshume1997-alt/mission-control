import { useCallback, useEffect, useState } from "react";
import { agentsApi } from "../agent-api";
import { ws } from "@/lib/mission/workspace/client";
import { modes } from "@/lib/mission/agents/modes";
import type { Action, Route } from "@/lib/mission/workspace/ozo-route";

/** What a tap on "Approve" does, in plain words, then runs through the ordinary endpoints. */
export function OzoRouteCard({ route, onApprove, onChoose, onPlain, onClose }: { route: Exclude<Route, { kind: "deterministic" }>; onApprove: (a: Action) => void; onChoose: (choose: { executor?: string; project?: string }) => void; onPlain: () => void; onClose: () => void }) {
  const title = route.kind === "propose" ? "Ozo suggests" : route.kind === "stronger" ? "Ozo suggests a stronger model" : route.kind === "ask" ? "Ozo needs to know" : "Local model paused";
  return (
    <section aria-label="Ozo's routing" className="mt-4 rounded-xl border border-border bg-surface-2 px-4 py-3 text-sm">
      <h3 className="font-medium">{title}</h3>
      <p className="mt-1">{route.kind === "ask" ? route.question : route.kind === "paused" ? route.message : route.summary}</p>
      {(route.kind === "propose" || route.kind === "stronger") && <p className="mt-1 text-xs text-muted">Nothing is sent until you approve. {route.kind === "propose" && route.by === "keywords" ? "Chosen by keyword, with no model." : route.kind === "propose" ? "Read by the small local model on this computer." : ""}</p>}
      {route.kind === "ask" && route.clarify && route.clarify.options.length > 0 && (
        <div role="group" aria-label={route.clarify.missing === "executor" ? "Choose a tool" : "Choose a project"} className="mt-3 flex flex-wrap gap-2 text-xs">
          {route.clarify.options.map((o) => <button key={o.value} type="button" onClick={() => onChoose(route.clarify!.missing === "executor" ? { executor: o.value } : { project: o.value })} className="inline-flex h-8 items-center rounded-lg border border-border px-3">{o.label}</button>)}
        </div>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-3 text-xs">
        {(route.kind === "propose" || route.kind === "stronger") && <button type="button" onClick={() => onApprove(route.action)} className="inline-flex h-8 items-center rounded-lg bg-accent-fill px-3 text-accent-fg">Approve</button>}
        <button type="button" onClick={onPlain} className="text-muted underline">Send it as an ordinary message</button>
        <button type="button" onClick={onClose} className="text-muted underline">Dismiss</button>
      </div>
    </section>
  );
}

type Local = { mode: string; modeName: string; allowed: boolean; loaded: boolean; message: string | null };
const choices: [string, string][] = [["balanced", "Normal"], ["editing", "Creative"], ["gaming", "Gaming"], ["low_resource", "Low resource"]];

/** The mode in plain words, with the switch. It is the agents' operating mode, so changing it here changes it everywhere. */
export function OzoModeChip() {
  const [s, setS] = useState<Local | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = useCallback(() => { ws<Local>("GET", "relay/local").then(setS).catch(() => setS(null)); }, []);
  useEffect(() => { load(); }, [load]);
  if (!s) return null;
  const known = choices.some(([id]) => id === s.mode);
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted" aria-label="Ozo local model">
      <label className="flex items-center gap-1.5">Mode
        <select value={s.mode} onChange={(e) => { setErr(null); agentsApi("mode", "PUT", { mode: e.target.value }).then(load, () => setErr("The mode was not changed.")); }} className="h-7 rounded-full border border-border bg-surface px-2">
          {choices.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          {!known && <option value={s.mode}>{modes[s.mode as keyof typeof modes]?.label ?? s.mode}</option>}
        </select>
      </label>
      <span role="status">{s.allowed ? (s.loaded ? "Local model loaded (unloads after 30 seconds idle)." : "Local model ready: it loads only when needed.") : s.message}</span>
      {err && <span role="alert" className="text-bad">{err}</span>}
    </div>
  );
}
