import { Link, useNavigate } from "@tanstack/react-router";
import { CircleStop, ExternalLink, Play, RotateCcw, Wrench } from "lucide-react";
import { useEffect, useState } from "react";
import { cn } from "@/lib/utils";
import { ApiError, portrait, usd, ws } from "@/lib/mission/workspace/client";
import { Markdown } from "./markdown";

type Agent = { role: string; adapter: string; model: string; label: string; local: boolean };
export type Mission = {
  id: string; chatId: string | null; projectId: string | null; title: string; objective: string; state: "queued" | "executing" | "blocked" | "failed" | "cancelled" | "completed";
  plan: { team: { researcher: Agent; writer: Agent; reviewer: Agent; selfReview: boolean; explanation: string[] }; localOnly: boolean };
  budgetMicro: number; spentMicro: number; maxRounds: number; deadlineAt: number; error: string | null; result: string | null; createdAt: number; updatedAt: number; finishedAt: number | null;
};
type Step = { id: string; seq: number; agent: string; adapter: string; model: string; role: string; instruction: string; state: string; output: string; error: string | null; attempts: number; inputTokens: number | null; outputTokens: number | null; costMicro: number; startedAt: number | null; finishedAt: number | null };
type Detail = { mission: Mission; steps: Step[]; events: { at: number; kind: string; detail: Record<string, unknown> }[]; sources: { n: number; url: string; title: string; excerpt: string; retrievedAt: number }[]; toolCalls: { tool: string; input: string; ok: boolean; outcome: string; at: number }[]; live: boolean };

const stateLabel: Record<string, string> = { queued: "Queued", executing: "Working", blocked: "Blocked", failed: "Failed", cancelled: "Cancelled", completed: "Completed", running: "Working", done: "Done", skipped: "Skipped" };
const stateTone = (s: string) => (s === "completed" || s === "done" ? "text-ok" : s === "failed" ? "text-bad" : s === "executing" || s === "running" ? "text-accent" : "text-muted");
const characterOf = (adapter: string) => (adapter === "anthropic" ? "claude" : adapter === "ollama" ? "qwen" : adapter === "tools" ? "ozo" : "ozo");
const stepName: Record<string, string> = { plan: "Plan the searches", gather: "Search public sources", analyse: "Research notes", draft: "Draft", review: "Review", revise: "Revise", deliver: "Deliver" };
const active = (s: string) => s === "queued" || s === "executing" || s === "blocked";

/** Missions: substantial work done in the background by real models and tools, step by step, with everything on record. */
export function MissionsPage({ missionId }: { missionId?: string }) {
  const navigate = useNavigate();
  const [missions, setMissions] = useState<Mission[] | null>(null);
  const [objective, setObjective] = useState("");
  const [localOnly, setLocalOnly] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const load = () => ws<{ missions: Mission[] }>("GET", "missions").then((r) => setMissions(r.missions)).catch((e: unknown) => setError(e instanceof ApiError && e.code === "not_found" ? "The assistant module is switched off. Turn it on in Settings." : "Could not load missions."));
  useEffect(() => {
    void load();
    const t = window.setInterval(() => void load(), 4000);
    return () => window.clearInterval(t);
  }, []);
  const start = async () => {
    setStarting(true);
    setError(null);
    try {
      const r = await ws<{ mission: Mission }>("POST", "missions", { objective: objective.trim(), localOnly });
      setObjective("");
      await load();
      await navigate({ to: "/missions/$missionId", params: { missionId: r.mission.id } });
    } catch (e) { setError(e instanceof ApiError ? e.message : "The mission did not start."); } finally { setStarting(false); }
  };
  const stopAll = async () => {
    if (!window.confirm("Stop every mission that is queued or working? Finished steps are kept; you can retry later.")) return;
    await ws("POST", "missions/cancel-all", {});
    await load();
  };

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-[20rem_1fr] [&>*]:min-w-0">
      <div className="flex flex-col gap-4">
        <div>
          <h1 className="text-2xl font-medium tracking-tight">Missions</h1>
          <p className="text-sm text-muted">Bigger pieces of work that run in the background: research with real sources, a draft, a review and a deliverable. Closing the page does not stop them.</p>
        </div>
        <form onSubmit={(e) => { e.preventDefault(); if (objective.trim().length >= 10) void start(); }} className="rounded-xl border border-border bg-surface p-3">
          <label htmlFor="m-objective" className="text-sm font-medium">What should the mission produce?</label>
          <textarea id="m-objective" value={objective} onChange={(e) => setObjective(e.target.value)} rows={4} maxLength={4000} placeholder="For example: Research content opportunities for my channel and produce five video ideas with supporting evidence and recommended angles" className="mt-2 w-full rounded-lg border border-border bg-bg p-2 text-sm" />
          <label className="mt-2 flex items-center gap-2 text-xs text-muted"><input type="checkbox" checked={localOnly} onChange={(e) => setLocalOnly(e.target.checked)} />Local only (no cloud models; public searches still run)</label>
          <button type="submit" disabled={starting || objective.trim().length < 10} className="mt-3 inline-flex h-9 items-center gap-2 rounded-lg bg-accent-fill px-3 text-sm text-accent-fg disabled:opacity-50"><Play className="size-4" />Start mission</button>
        </form>
        {error && <p role="alert" className="text-sm text-bad">{error}</p>}
        <nav aria-label="Missions" className="flex flex-col gap-1">
          {missions === null && <p className="text-sm text-muted">Loading…</p>}
          {missions?.length === 0 && <p className="text-sm text-muted">No missions yet.</p>}
          {missions?.map((m) => (
            <Link key={m.id} to="/missions/$missionId" params={{ missionId: m.id }} aria-current={m.id === missionId ? "page" : undefined}
              className={cn("rounded-lg px-3 py-2", m.id === missionId ? "bg-nav-active" : "hover:bg-surface-2")}>
              <span className="block truncate text-sm">{m.title}</span>
              <span className={cn("text-[11px]", stateTone(m.state))}>{stateLabel[m.state]}</span>
              <span className="text-[11px] text-subtle"> · {new Date(m.createdAt).toLocaleString()}</span>
            </Link>
          ))}
        </nav>
        {missions?.some((m) => active(m.state)) && <button type="button" onClick={() => void stopAll()} className="inline-flex h-9 items-center gap-2 self-start rounded-lg border border-bad px-3 text-sm text-bad"><CircleStop className="size-4" />Stop all missions</button>}
      </div>
      <div className="min-w-0">{missionId ? <MissionDetail key={missionId} id={missionId} onChanged={() => void load()} /> : <p className="mt-16 text-center text-sm text-muted">Choose a mission, or start one.</p>}</div>
    </div>
  );
}

function MissionDetail({ id, onChanged }: { id: string; onChanged: () => void }) {
  const [d, setD] = useState<Detail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [artefact, setArtefact] = useState<{ id: string; title: string; content: string; version: number } | null>(null);
  const load = () => ws<Detail>("GET", `missions/${id}`).then(setD).catch((e: unknown) => setError(e instanceof ApiError && e.status === 404 ? "This mission does not exist." : "Could not load the mission."));
  useEffect(() => { void load(); }, [id]);
  useEffect(() => {
    if (!d || !active(d.mission.state)) return;
    const t = window.setTimeout(() => void load(), 1500);
    return () => window.clearTimeout(t);
  }, [d]);
  useEffect(() => {
    if (d?.mission.result && d.mission.state === "completed") void ws<{ artefact: { id: string; title: string; content: string; version: number } }>("GET", `artefacts/${d.mission.result}`).then((r) => setArtefact(r.artefact)).catch(() => setArtefact(null));
  }, [d?.mission.result, d?.mission.state]);
  if (error) return <p role="alert" className="text-sm text-bad">{error}</p>;
  if (!d) return <p className="text-sm text-muted">Loading…</p>;
  const m = d.mission;
  const act = async (what: "cancel" | "retry") => { await ws("POST", `missions/${id}/${what}`, {}); await load(); onChanged(); };
  const team = m.plan.team;

  return (
    <div className="flex flex-col gap-5">
      <header className="rounded-xl border border-border bg-surface p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-lg font-medium break-words">{m.title}</h2>
            <p className={cn("text-sm", stateTone(m.state))}>{stateLabel[m.state]}{m.error ? `: ${m.error}` : ""}</p>
          </div>
          <div className="flex gap-2">
            {active(m.state) && <button type="button" onClick={() => void act("cancel")} className="inline-flex h-9 items-center gap-2 rounded-lg border border-border px-3 text-sm hover:bg-surface-2"><CircleStop className="size-4" />Stop</button>}
            {(m.state === "failed" || m.state === "cancelled") && <button type="button" onClick={() => void act("retry")} className="inline-flex h-9 items-center gap-2 rounded-lg border border-border px-3 text-sm hover:bg-surface-2"><RotateCcw className="size-4" />Retry</button>}
          </div>
        </div>
        <p className="mt-2 text-sm break-words text-muted">{m.objective}</p>
        <p className="mt-2 text-xs text-subtle tabular-nums">Spent {m.spentMicro ? usd(m.spentMicro) : "$0.00"} of a {usd(m.budgetMicro)} mission budget · up to {m.maxRounds} drafting round{m.maxRounds === 1 ? "" : "s"} · deadline {new Date(m.deadlineAt).toLocaleTimeString()}</p>
        <div className="mt-3 grid gap-2 sm:grid-cols-3">
          {(["researcher", "writer", "reviewer"] as const).map((r) => (
            <div key={r} className="flex items-center gap-2 rounded-lg bg-surface-2 px-2 py-1.5">
              <img src={portrait(characterOf(team[r].adapter))} alt="" className="size-7 rounded-full object-cover object-top" />
              <div className="min-w-0 text-xs"><p className="font-medium capitalize">{r}</p><p className="truncate text-muted" title={`${team[r].adapter} · ${team[r].model}`}>{team[r].model} · {team[r].local ? "local" : team[r].adapter}</p></div>
            </div>
          ))}
        </div>
        <ul className="mt-2 list-disc pl-5 text-xs text-muted">{team.explanation.map((x, i) => <li key={i}>{x}</li>)}</ul>
        {team.selfReview && <p className="mt-2 rounded-lg bg-warn-soft px-3 py-2 text-xs text-warn">Self review: the same model writes and reviews. Connect a second model (for example Claude) for an independent check.</p>}
      </header>

      <section aria-label="Steps">
        <h3 className="mb-2 text-sm font-semibold">Steps</h3>
        <ol className="flex flex-col gap-2">
          {d.steps.map((s) => (
            <li key={s.id} className="rounded-xl border border-border bg-surface">
              <button type="button" onClick={() => setOpen(open === s.id ? null : s.id)} aria-expanded={open === s.id} className="flex w-full items-center gap-3 px-3 py-2 text-left">
                {s.adapter === "tools" ? <span className="grid size-7 place-items-center rounded-full bg-surface-2"><Wrench className="size-3.5" /></span> : <img src={portrait(characterOf(s.adapter))} alt="" className="size-7 rounded-full object-cover object-top" />}
                <span className="min-w-0 flex-1">
                  <span className="block text-sm">{s.seq}. {stepName[s.role] ?? s.role}</span>
                  <span className="block truncate text-[11px] text-subtle">{s.adapter === "tools" ? "Mission Control tools" : `${s.model} · ${s.adapter === "ollama" ? "local" : s.adapter}`} · {s.instruction}</span>
                </span>
                <span className="text-right text-[11px] tabular-nums">
                  <span className={cn("block", stateTone(s.state))}>{stateLabel[s.state] ?? s.state}{s.attempts > 1 ? ` (try ${s.attempts})` : ""}</span>
                  {s.inputTokens !== null && <span className="block text-subtle">{s.inputTokens} in · {s.outputTokens} out{s.costMicro ? ` · ${usd(s.costMicro)}` : ""}</span>}
                </span>
              </button>
              {s.error && <p className="px-3 pb-2 text-xs text-bad">{s.error}</p>}
              {open === s.id && s.output && <div className="border-t border-border px-3 py-2 text-sm">{s.role === "plan" || s.role === "gather" || s.role === "deliver" ? <pre className="text-xs whitespace-pre-wrap">{s.output}</pre> : <Markdown text={s.output} />}</div>}
            </li>
          ))}
        </ol>
      </section>

      {artefact && (
        <section aria-label="Deliverable" className="rounded-xl border border-accent bg-surface p-4">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">Deliverable · version {artefact.version}</h3>
            <span className="flex gap-2 text-xs">
              <Link to="/artefacts/$artefactId" params={{ artefactId: artefact.id }} className="inline-flex items-center gap-1 underline"><ExternalLink className="size-3" />Open as artefact</Link>
              <a href={`/api/v1/workspace/artefacts/${artefact.id}/download`} className="underline">Download</a>
            </span>
          </div>
          <Markdown text={artefact.content} />
        </section>
      )}

      <section aria-label="Sources">
        <h3 className="mb-2 text-sm font-semibold">Sources ({d.sources.length})</h3>
        {d.sources.length === 0 ? <p className="text-sm text-muted">None yet.</p> : (
          <ol className="flex flex-col gap-1 text-xs">
            {d.sources.map((s) => <li key={s.n}><span className="text-subtle tabular-nums">S{s.n} </span><a href={s.url} target="_blank" rel="noopener noreferrer nofollow" className="underline">{s.title}</a> <span className="text-muted">{s.excerpt}</span></li>)}
          </ol>
        )}
      </section>

      <section aria-label="Tool calls and events">
        <h3 className="mb-2 text-sm font-semibold">Tool calls ({d.toolCalls.length})</h3>
        <ul className="flex flex-col gap-0.5 text-xs text-muted">
          {d.toolCalls.map((t, i) => <li key={i}><span className={t.ok ? "text-ok" : "text-bad"}>{t.ok ? "✓" : "✗"}</span> {new Date(t.at).toLocaleTimeString()} · {t.tool} · “{t.input}” · {t.outcome}</li>)}
        </ul>
        <h3 className="mt-4 mb-2 text-sm font-semibold">Timeline</h3>
        <ul className="flex flex-col gap-0.5 text-xs text-muted">
          {d.events.map((e, i) => <li key={i}>{new Date(e.at).toLocaleTimeString()} · {describe(e)}</li>)}
        </ul>
      </section>
    </div>
  );
}

function describe(e: { kind: string; detail: Record<string, unknown> }): string {
  const d = e.detail;
  if (e.kind === "state") return `Mission ${String(d.state)}${d.error ? `: ${String(d.error)}` : ""}${d.retry ? " (retry)" : ""}`;
  if (e.kind === "step") return `${stepName[String(d.step)] ?? String(d.step)}: ${String(d.state)}${d.model ? ` (${String(d.model)})` : ""}${d.error ? `: ${String(d.error)}` : ""}`;
  if (e.kind === "tool") return `Searched ${String(d.tool)} for “${String(d.input)}”: ${d.ok ? `${String(d.results)} results` : "failed"}`;
  if (e.kind === "waiting") return String(d.reason);
  if (e.kind === "artefact") return `Saved the deliverable “${String(d.title)}”`;
  return e.kind;
}
