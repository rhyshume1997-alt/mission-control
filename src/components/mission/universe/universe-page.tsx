import { EDGE_LOOK } from "@/lib/mission/universe/edge-style.ts";
import { dedupeSentences } from "@/lib/mission/universe/text.ts";
import { Link } from "@tanstack/react-router";
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { INTEGRATION_STATES, STATE_LABELS } from "@/lib/mission/integrations/status";
import { STATE_HEX } from "@/lib/mission/universe/art";
import { chooseRenderer, detectEnvironment, type RendererPreference } from "@/lib/mission/universe/fallback";
import { layoutUniverse } from "@/lib/mission/universe/layout";
import { buildUniverse, isSolidEdge, type UniverseNode } from "@/lib/mission/universe/model";
import { searchUniverse } from "@/lib/mission/universe/search";
import { planTravel } from "@/lib/mission/universe/travel";
import type { SceneStats } from "./universe-scene";
import { Universe2D } from "./universe-2d";
import { useUniverseFacts } from "./use-universe-data";

const Universe3D = lazy(() => import("./universe-3d"));

export function UniversePage({ fixture = false, initialRenderer, focus: initialFocus, tablet = false }: { fixture?: boolean; initialRenderer?: "2d" | "3d"; focus?: string; tablet?: boolean }) {
  const { facts, loading } = useUniverseFacts(fixture);
  // Read in an effect, never during render, so the server's HTML and the first client render agree.
  const [env, setEnv] = useState<ReturnType<typeof detectEnvironment> | null>(null);
  const [showStats, setShowStats] = useState(false);
  useEffect(() => { setEnv(detectEnvironment()); setShowStats(new URLSearchParams(window.location.search).get("stats") === "1"); }, []);
  const [pref, setPref] = useState<RendererPreference>(initialRenderer ?? "auto");
  const [failed, setFailed] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(initialFocus ?? null);
  const [focus, setFocus] = useState<string | null>(initialFocus ?? null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState("");
  const [stats, setStats] = useState<SceneStats | null>(null);
  const readStats = useRef<(() => SceneStats) | null>(null);

  const graph = useMemo(() => (facts ? buildUniverse(facts) : null), [facts]);
  const placements = useMemo(() => (graph ? layoutUniverse(graph) : new Map()), [graph]);
  const plans = useMemo(() => (graph && facts ? planTravel(graph, facts) : []), [graph, facts]);
  const choice = env ? chooseRenderer(failed ? { ...env, webgl: false } : env, pref) : null;
  const reduced = env?.reducedMotion ?? false;
  const node = graph?.nodes.find((n) => n.id === selected) ?? null;
  const hits = graph ? searchUniverse(graph, query) : [];

  useEffect(() => {
    if (!showStats) return;
    const t = setInterval(() => {
      const s = readStats.current?.();
      if (s) { setStats(s); (window as unknown as { __universeStats?: SceneStats }).__universeStats = s; }
    }, 1000);
    return () => clearInterval(t);
  }, [showStats]);

  const choose = (id: string | null) => {
    setSelected(id);
    setFocus(id);
    if (id && graph?.nodes.some((n) => n.parent === id)) setExpanded((old) => new Set(old).add(id));
  };
  const back = () => {
    if (node?.parent) return choose(node.parent);
    setSelected(null);
    setFocus(null);
  };
  const crumbs: UniverseNode[] = [];
  for (let n: UniverseNode | undefined | null = node; n; n = n.parent ? graph?.nodes.find((x) => x.id === n!.parent) : null) crumbs.unshift(n);

  const banner = graph?.fixture
    ? { text: "FIXTURE DATA. This is a demonstration set. Nothing here is real.", tone: "border-warn text-warn" }
    : graph?.provenance === "simulated"
      ? { text: "Simulation host. Nothing is read from a real service, so nothing is shown as connected or operational, and any activity is a demonstration.", tone: "border-border text-muted" }
      : graph?.provenance === "unknown"
        ? { text: "Where this data comes from is not known (the services overview could not be read), so nothing is shown as connected or operational.", tone: "border-border text-muted" }
        : null;

  return (
    <div className={tablet ? "flex min-h-dvh flex-col gap-3 p-3" : "flex min-w-0 flex-col gap-3"} data-testid="universe-page" data-mode={tablet ? "tablet" : "page"}>
      <header className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="min-w-0">
          <h1 className="text-lg font-semibold">Universe <span className="rounded-full border border-border px-2 py-0.5 align-middle text-xs font-normal text-muted">Experimental</span></h1>
          <nav aria-label="Where you are" className="flex flex-wrap items-center gap-1 text-xs text-muted">
            <button type="button" className="underline-offset-2 hover:underline" onClick={() => { setSelected(null); setFocus(null); }}>Universe</button>
            {crumbs.map((c, i) => (<span key={c.id} className="flex items-center gap-1">/ {i === crumbs.length - 1 ? <span className="text-fg">{c.label}</span> : <button type="button" className="underline-offset-2 hover:underline" onClick={() => choose(c.id)}>{c.label}</button>}</span>))}
          </nav>
        </div>
        <div className="relative ml-auto min-w-[12rem] flex-1 sm:max-w-xs">
          <label className="sr-only" htmlFor="universe-search">Search services, agents and projects</label>
          <input id="universe-search" type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search services, agents, projects" className="h-10 w-full rounded-2xl border border-border bg-surface px-3 text-sm text-fg" autoComplete="off" />
          {query && (
            <ul className="absolute z-20 mt-1 max-h-72 w-full overflow-auto rounded-2xl border border-border bg-surface p-1 text-sm shadow-card" role="listbox" aria-label="Search results">
              {hits.length === 0 ? <li className="px-3 py-2 text-muted">Nothing found.</li> : hits.map((h) => (
                <li key={h.id}><button type="button" className="flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-left hover:bg-surface-2" onClick={() => {
                  const n = graph?.nodes.find((x) => x.id === h.id);
                  if (n?.parent) setExpanded((old) => new Set(old).add(n.parent!));
                  choose(h.id); setQuery("");
                }}><span>{h.label}</span><span className="text-xs text-muted">{h.kind} · {h.why}</span></button></li>
              ))}
            </ul>
          )}
        </div>
        <div className="flex items-center gap-2 text-xs">
          <label htmlFor="universe-renderer" className="text-muted">View</label>
          <select id="universe-renderer" value={pref} onChange={(e) => { setFailed(null); setPref(e.target.value as RendererPreference); }} className="h-10 rounded-2xl border border-border bg-surface px-2 text-fg">
            <option value="auto">Automatic</option><option value="3d">3D</option><option value="2d">Simple map</option>
          </select>
          <button type="button" className="h-10 rounded-2xl border border-border bg-surface px-3 text-fg" onClick={back}>{selected ? "Back" : "Reset view"}</button>
          {!tablet && <Link to="/universe" search={{ mode: "tablet" }} className="h-10 content-center rounded-2xl border border-border bg-surface px-3 text-fg">Universe mode</Link>}
        </div>
      </header>

      {banner && <p role="note" className={`rounded-2xl border px-4 py-2 text-sm ${banner.tone}`}>{banner.text}</p>}
      {graph?.notices.map((m) => <p key={m} role="note" className="rounded-2xl border border-border bg-surface-2 px-4 py-2 text-sm text-muted">{m}</p>)}
      {choice?.mode === "2d" && choice.reason && <p className="text-xs text-muted" data-testid="renderer-reason">Simple map: {choice.reason}{failed ? ` ${failed}` : ""}</p>}

      <div className={`grid min-w-0 gap-3 ${tablet ? "flex-1 lg:grid-cols-[1fr_420px]" : "lg:grid-cols-[1fr_360px]"}`}>
        <div className="grid min-w-0 content-start gap-2">
        <div className={`relative overflow-hidden rounded-3xl border border-border ${tablet ? "min-h-[60dvh]" : "h-[58dvh] min-h-[360px]"}`}>
          {loading || !graph || !choice ? <p role="status" className="p-6 text-sm text-muted">Reading the universe…</p> : choice.mode === "3d" ? (
            <Suspense fallback={<p role="status" className="p-6 text-sm text-muted">Loading the 3D view…</p>}>
              <Universe3D graph={graph} placements={placements} plans={plans} selected={selected} expanded={expanded} focus={focus} reducedMotion={reduced} onSelect={choose} onFail={setFailed}
                onStats={(read) => { readStats.current = read; }} />
            </Suspense>
          ) : <Universe2D graph={graph} placements={placements} plans={plans} selected={selected} expanded={expanded} focus={focus} onSelect={choose} />}
          {graph?.fixture && <div className="pointer-events-none absolute left-3 top-3 rounded-full border border-warn bg-black/70 px-3 py-1 text-xs font-semibold text-warn">FIXTURE DATA</div>}
          {showStats && stats && <pre data-testid="universe-stats" className="absolute bottom-2 left-2 rounded-lg bg-black/70 p-2 text-[10px] text-white">{`cpu ${stats.cpuMsAvg.toFixed(2)} ms (p95 ${stats.cpuMsP95.toFixed(2)})\nfps ${stats.fps.toFixed(0)}  calls ${stats.drawCalls}  tris ${stats.triangles}\ndpr ${stats.pixelRatio}`}</pre>}
        </div>
          <Legend kinds={graph ? [...new Set(graph.edges.map((e) => e.kind))] : []} />
        </div>
        <aside aria-label="Details" className="min-w-0 rounded-3xl border border-border bg-surface p-4 shadow-card">
          {node && graph ? <Detail node={node} graph={graph} plans={plans} expanded={expanded} toggle={(id) => setExpanded((old) => { const n = new Set(old); if (n.has(id)) n.delete(id); else n.add(id); return n; })} onPick={choose} /> : (
            <div className="grid gap-3 text-sm text-muted">
              <p className="text-fg font-medium">Pick a world.</p>
              <p>Click a world, choose one below, or search. The camera flies to it and this panel shows what Mission Control actually knows.</p>
              {graph && <Worlds graph={graph} onPick={choose} />}
              <p>{graph ? `${graph.nodes.filter((n) => !n.parent).length} worlds. ${graph.edges.filter((e) => isSolidEdge(e.kind)).length} real links; ${graph.edges.filter((e) => !isSolidEdge(e.kind)).length} others (not verified, interrupted, planned or demonstration).` : ""}</p>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}

function Worlds({ graph, onPick }: { graph: NonNullable<ReturnType<typeof buildUniverse>>; onPick: (id: string) => void }) {
  const groups: [string, UniverseNode[]][] = [
    ["Agents", graph.nodes.filter((n) => n.kind === "agent" || n.kind === "station")],
    ["Systems", graph.nodes.filter((n) => n.kind === "system" || (n.kind === "service" && !n.parent))],
    ["Businesses and projects", graph.nodes.filter((n) => n.kind === "business" || n.kind === "project")],
  ];
  return (
    <nav aria-label="Worlds" className="grid gap-2">
      {groups.filter(([, l]) => l.length).map(([title, list]) => (
        <section key={title}>
          <h3 className="text-xs font-semibold uppercase tracking-wide">{title}</h3>
          <ul className="mt-1 flex flex-wrap gap-1.5">{list.map((n) => (
            <li key={n.id}><button type="button" className="inline-flex items-center gap-1.5 rounded-full border border-border px-2.5 py-1 text-xs text-fg hover:bg-surface-2" onClick={() => onPick(n.id)}><span aria-hidden className="size-2 rounded-full" style={{ background: STATE_HEX[n.state] }} />{n.label}{n.backing === "planned" ? " (planned)" : ""}</button></li>
          ))}</ul>
        </section>
      ))}
    </nav>
  );
}

function Legend({ kinds: present }: { kinds: string[] }) {
  const dashClass = { solid: "border-solid", dashed: "border-dashed", interrupted: "border-dashed", dotted: "border-dotted" } as const;
  const kinds = (["operational", "connected", "degraded", "unverified", "planned", "demo", "task", "handoff"] as const).filter((k) => !["task", "handoff"].includes(k) || present.includes(k));
  return (
    <details className="rounded-2xl border border-border bg-surface px-3 py-2 text-xs text-muted" open aria-label="Legend">
      <summary className="cursor-pointer font-medium text-fg">Legend</summary>
      <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
        {INTEGRATION_STATES.map((s) => <li key={s} className="flex items-center gap-1.5"><span aria-hidden className="size-2 rounded-full" style={{ background: STATE_HEX[s] }} />{STATE_LABELS[s]}</li>)}
      </ul>
      <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
        {kinds.map((k) => <li key={k} className="flex items-center gap-1.5"><span aria-hidden className={`inline-block h-0 w-5 border-t-2 ${dashClass[EDGE_LOOK[k].dash]}`} style={{ borderColor: `#${EDGE_LOOK[k].colour.toString(16).padStart(6, "0")}` }} />{EDGE_LOOK[k].legend}</li>)}
      </ul>
    </details>
  );
}

function Detail({ node, graph, plans, expanded, toggle, onPick }: { node: UniverseNode; graph: NonNullable<ReturnType<typeof buildUniverse>>; plans: ReturnType<typeof planTravel>; expanded: Set<string>; toggle: (id: string) => void; onPick: (id: string) => void }) {
  const plan = plans.find((p) => p.character === node.character);
  const moons = graph.nodes.filter((n) => n.parent === node.id);
  const edges = graph.edges.filter((e) => e.from === node.id || e.to === node.id);
  const name = (id: string) => graph.nodes.find((n) => n.id === id)?.label ?? id;
  // The same fact is often worded in the reason, the summary and the activity plan: show each sentence once, plan first.
  const [planReason, reason, summary, ...evidence] = dedupeSentences([plan?.reason, node.stateReason, node.summary, ...edges.map((e) => `${e.label}.`), ...edges.map((e) => e.evidence)]);
  const evidenceFor = (i: number) => evidence[edges.length + i] ?? "";
  return (
    <div className="grid gap-3 text-sm" data-testid="universe-detail">
      <div>
        <h2 className="text-base font-semibold">{node.label}</h2>
        <p className="mt-1 flex items-center gap-1.5 text-xs"><span aria-hidden className="size-2.5 rounded-full" style={{ background: STATE_HEX[node.state] }} /><span className="font-medium">{node.stateLabel}</span>{node.backing === "planned" ? <span className="text-muted">· planned, no backend record</span> : <span className="text-muted">· {node.source === "none" ? "no source" : node.source === "unknown" ? "unknown provenance, not verified" : `${node.source} data`}</span>}</p>
      </div>
      {plan && (
        <p className="rounded-2xl border border-border bg-surface-2 px-3 py-2" data-testid="universe-activity">
          <span className="font-medium">{plan.activity === "decorative-idle" ? "Idle at home (decoration, not work)" : plan.demo ? `Demonstration only: ${plan.activity === "away" ? "away" : plan.activity === "working" ? "working" : "waiting"} (simulated, not real work)` : plan.activity === "away" ? "Away on real work" : plan.activity === "working" ? "Working" : "Waiting"}</span>
          {(planReason || plan.recordId) && <span className="block text-xs text-muted">{planReason}{plan.recordId ? ` Record: ${plan.recordId}.` : ""}</span>}
        </p>
      )}
      {(reason || summary) && (
        <div className="grid gap-1 text-muted">
          {reason && <p>{reason}</p>}
          {summary && <p>{summary}</p>}
        </div>
      )}
      {node.rows.length > 0 && <dl className="grid grid-cols-2 gap-x-3 gap-y-1">{node.rows.map((r) => <div key={r.label} className="contents"><dt className="text-muted">{r.label}</dt><dd className="break-words">{r.value}</dd></div>)}</dl>}
      {node.lists.map((l) => (
        <section key={l.title}>
          <h3 className="text-xs font-semibold uppercase tracking-wide text-muted">{l.title}</h3>
          {l.items.length === 0 ? <p className="text-muted">{l.empty ?? "None."}</p> : <ul className="mt-1 grid gap-1">{l.items.map((i, k) => <li key={k} className="break-words">{i.tone && i.tone !== "note" ? <span aria-hidden className="mr-1.5 inline-block size-2 rounded-full" style={{ background: STATE_HEX[i.tone] }} /> : null}{i.text}</li>)}</ul>}
        </section>
      ))}
      {moons.length > 0 && (
        <section>
          <button type="button" className="rounded-xl border border-border px-3 py-1.5 text-xs" aria-expanded={expanded.has(node.id)} onClick={() => toggle(node.id)}>{expanded.has(node.id) ? "Hide" : "Show"} {moons.length} {moons.length === 1 ? "moon" : "moons"}</button>
          {expanded.has(node.id) && <ul className="mt-2 grid gap-1">{moons.map((m) => <li key={m.id}><button type="button" className="underline-offset-2 hover:underline" onClick={() => onPick(m.id)}>{m.label}</button> <span className="text-xs text-muted">{m.stateLabel}</span></li>)}</ul>}
        </section>
      )}
      {edges.length > 0 && (
        <section>
          <h3 className="text-xs font-semibold uppercase tracking-wide text-muted">Connections</h3>
          <ul className="mt-1 grid gap-1">{edges.map((e, i) => (
            <li key={e.id}><span className={isSolidEdge(e.kind) ? "text-ok" : "text-muted"}>{EDGE_LOOK[e.kind].word}</span> {e.from === node.id ? "to" : "from"} {name(e.from === node.id ? e.to : e.from)}: {e.label}{evidenceFor(i) && <span className="block text-xs text-muted">{evidenceFor(i)}</span>}</li>
          ))}</ul>
        </section>
      )}
      <div className="flex flex-wrap gap-2">
        {node.links.map((l) => <Link key={l.to + l.label} to={l.to} className="rounded-xl border border-border px-3 py-1.5 text-xs hover:bg-surface-2">{l.label}</Link>)}
      </div>
    </div>
  );
}
