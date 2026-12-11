import { useCallback, useEffect, useState } from "react";
import { agentsApi } from "../agent-api";
import { ws } from "@/lib/mission/workspace/client";
import { modes } from "@/lib/mission/agents/modes";
import type { Action, Route } from "@/lib/mission/workspace/ozo-route";
import { capability, policyProjects, type Executor } from "@/lib/mission/workspace/ozo-policy";

/** What a tap on "Approve" does, in plain words, then runs through the ordinary endpoints. */
export function OzoRouteCard({ route, onApprove, onChoose, onPlain, onClose }: { route: Route; onApprove: (a: Action) => void; onChoose: (pick: { clarificationId: string; value: string }) => void; onPlain: () => void; onClose: () => void }) {
  const title = route.kind === "propose" ? "Ozo suggests" : route.kind === "stronger" ? "Ozo suggests a stronger model" : route.kind === "ask" ? "Ozo needs to know" : "Local model paused";
  return (
    <section aria-label="Ozo's routing" className="mt-4 rounded-xl border border-border bg-surface-2 px-4 py-3 text-sm">
      <h3 className="font-medium">{title}</h3>
      <p className="mt-1">{route.kind === "ask" ? route.question : route.kind === "paused" ? route.message : route.summary}</p>
      {(route.kind === "propose" || route.kind === "stronger") && <p className="mt-1 text-xs text-muted">Nothing is sent until you approve. {route.kind === "propose" ? (route.action.type === "note" ? "A note starts nothing and schedules no reminder." : "Chosen by fixed rules, with no model.") : ""}</p>}
      {route.kind === "ask" && route.clarify && route.clarify.options.length > 0 && (
        <div role="group" aria-label={route.clarify.missing === "executor" ? "Choose a tool" : "Choose a project"} className="mt-3 flex flex-wrap gap-2 text-xs">
          {route.clarify.id && route.clarify.options.map((o) => <button key={o.value} type="button" onClick={() => onChoose({ clarificationId: route.clarify!.id!, value: o.value })} className="inline-flex h-8 items-center rounded-lg border border-border px-3">{o.label}</button>)}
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

const kinds = [["code_change", "Change code"], ["code_review", "Review code"], ["research", "Research"], ["critique", "Critique"]] as const;
const toolNames: Record<string, string> = { claude: "Claude Code", codex: "Codex", gemini: "Gemini", grok: "Grok" };
/**
 * The permanent "New work" form: a project, a kind of work, a tool that does that kind of work, a description, and read-only access. Nothing is typed as
 * routing words. The server checks every field again and answers with the same approval card as any other proposal.
 */
export function NewWorkForm({ chatId, onRoute }: { chatId: string; onRoute: (description: string, route: Route) => void }) {
  const [project, setProject] = useState(policyProjects[0] ?? "");
  const [workKind, setWorkKind] = useState<(typeof kinds)[number][0]>("code_change");
  const compatible = (Object.keys(toolNames) as Executor[]).filter((e) => capability[e] === workKind);
  const [executor, setExecutor] = useState<string>("claude");
  const [description, setDescription] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const chosen = compatible.includes(executor as Executor) ? executor : compatible[0] ?? "";
  const submit = () => {
    setErr(null);
    ws<Route>("POST", "relay/new-work", { chatId, project, workKind, executor: chosen, description, access: "read_only" })
      .then((r) => { onRoute(description, r); if (r.kind !== "ask") setDescription(""); }, () => setErr("That was not accepted. Check each choice and try again."));
  };
  return (
    <details className="mt-3 rounded-xl border border-border px-4 py-3 text-sm">
      <summary className="cursor-pointer font-medium">New work</summary>
      <form className="mt-3 grid gap-3" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <label className="grid gap-1 text-xs">Project
          <select value={project} onChange={(e) => setProject(e.target.value)} className="h-9 rounded-lg border border-border bg-surface px-2 text-sm">{policyProjects.map((p) => <option key={p} value={p}>{p}</option>)}</select>
        </label>
        <label className="grid gap-1 text-xs">Kind of work
          <select value={workKind} onChange={(e) => setWorkKind(e.target.value as typeof workKind)} className="h-9 rounded-lg border border-border bg-surface px-2 text-sm">{kinds.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
        </label>
        <label className="grid gap-1 text-xs">Tool
          <select value={chosen} onChange={(e) => setExecutor(e.target.value)} className="h-9 rounded-lg border border-border bg-surface px-2 text-sm">{compatible.map((e) => <option key={e} value={e}>{toolNames[e]}</option>)}</select>
        </label>
        <label className="grid gap-1 text-xs">What do you want done?
          <textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={3} maxLength={4000} className="rounded-lg border border-border bg-surface px-2 py-1.5 text-sm" />
        </label>
        <p className="text-xs text-muted">Access: read only. Nothing starts until you approve the card that comes back.</p>
        <div className="flex items-center gap-3"><button type="submit" disabled={description.trim().length < 10} className="inline-flex h-8 items-center rounded-lg bg-accent-fill px-3 text-xs text-accent-fg disabled:opacity-50">Prepare the request</button>{err && <span role="alert" className="text-xs text-bad">{err}</span>}</div>
      </form>
    </details>
  );
}
