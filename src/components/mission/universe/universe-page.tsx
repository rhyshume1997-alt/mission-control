import { getSessionGeneration } from "@/lib/mission/workspace/session-generation";
import { readingTime } from "./real/real-scene";
import { EDGE_LOOK } from "@/lib/mission/universe/edge-style.ts";
import { dedupeSentences } from "@/lib/mission/universe/text.ts";
import { Link } from "@tanstack/react-router";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { INTEGRATION_STATES, STATE_LABELS } from "@/lib/mission/integrations/status";
import { STATE_HEX } from "@/lib/mission/universe/art";
import { chooseUniverseView, detectEnvironment, lowResource, RENDERER_KEY, storedRenderer, type RendererPreference } from "@/lib/mission/universe/fallback";
import { chooseProfile, isProfileId, PROFILE_IDS, PROFILES, type ProfileId } from "@/lib/mission/universe/real/profiles";
import { buildCloseup } from "@/lib/mission/universe/closeup";
import { planBeacons, planShips } from "@/lib/mission/universe/ships";
import { buildTraffic, sinceText, type TrafficBoard } from "@/lib/mission/universe/traffic";
import { layoutUniverse } from "@/lib/mission/universe/layout";
import { visibleGraph } from "@/lib/mission/universe/access";
import { buildUniverse, isSolidEdge, type UniverseNode } from "@/lib/mission/universe/model";
import { SEARCH_KIND_LABEL, searchUniverse } from "@/lib/mission/universe/search";
import { planTravel } from "@/lib/mission/universe/travel";
import type { SceneStats } from "./universe-scene";
import { Universe2D } from "./universe-2d";
import { useUniverseFacts } from "./use-universe-data";
import { AskAnswer, AskForm, useAsks, type AskState } from "@/components/mission/ozo-ask";
import { askTraffic, RETURN_MS, type AskTraffic } from "@/lib/mission/universe/ask";
import { worldCards, type WorldCard } from "@/lib/mission/universe/cards";
import { talkTargetForCharacter, talkTargetForWorld, type TalkTarget } from "@/lib/mission/universe/talk";
import { TalkSheet } from "./talk-sheet";

const Universe3D = lazy(() => import("./universe-3d"));
/** The realistic renderer is its own chunk: it is only fetched on this page, where it is the default view. */
const Universe3DReal = lazy(() => import("./universe-3d-real"));
const PROFILE_KEY = "mc.universe.profile";

export function UniversePage({ fixture = false, initialRenderer, initialProfile, focus: initialFocus, tablet = false, view: initialView, immersive = false, onOpenPage, behind = null }: { immersive?: boolean; onOpenPage?: (nodeId: string) => void; behind?: null | "side" | "full"; fixture?: boolean; initialRenderer?: "2d" | "3d" | "real"; initialProfile?: ProfileId; focus?: string; tablet?: boolean; view?: "traffic" }) {
  const { facts, loading } = useUniverseFacts(fixture);
  // Read in an effect, never during render, so the server's HTML and the first client render agree.
  const [env, setEnv] = useState<ReturnType<typeof detectEnvironment> | null>(null);
  const [showStats, setShowStats] = useState(false);
  useEffect(() => {
    const refresh = () => setEnv(detectEnvironment());
    refresh();
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    media.addEventListener("change", refresh);
    setShowStats(new URLSearchParams(window.location.search).get("stats") === "1");
    return () => media.removeEventListener("change", refresh);
  }, []);
  const [pref, setPref] = useState<RendererPreference>(initialRenderer ?? "auto");
  const [failed, setFailed] = useState<string | null>(null);
  const [profilePref, setProfilePref] = useState<ProfileId | "auto">(initialProfile ?? "auto");
  useEffect(() => { if (initialRenderer) return; try { const v = storedRenderer(window.localStorage.getItem(RENDERER_KEY)); if (v) setPref(v); } catch { /* storage may be blocked */ } }, [initialRenderer]);
  useEffect(() => { if (initialProfile) return; try { const v = window.localStorage.getItem(PROFILE_KEY); if (isProfileId(v)) setProfilePref(v); } catch { /* storage may be blocked */ } }, [initialProfile]);
  const generation = getSessionGeneration();
  useEffect(() => {
    if (generation === firstSession.current) return;
    firstSession.current = generation;
    setSelected(null);
    setFocus(null);
    setExpanded(new Set());
    setQuery("");
    setCloseupId(null);
  }, [generation]);
  const firstSession = useRef(generation);
  const [selected, setSelected] = useState<string | null>(initialFocus ?? null);
  const [focus, setFocus] = useState<string | null>(initialFocus ?? null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState("");
  // Ozo Ask, through the same client and routes as the Ozo page. Only the operator can ask.
  const operator = facts?.viewer.role === "operator";
  const ask = useAsks(operator);
  // Everything mode: every world at once. A tap shows details without moving the camera; flying in is explicit.
  const [showAll, setShowAll] = useState(false);
  const [flight, setFlight] = useState<{ id: string; n: number } | null>(null);
  const fly = (id: string) => setFlight((old) => ({ id, n: (old?.n ?? 0) + 1 }));
  const [stats, setStats] = useState<SceneStats | null>(null);
  const readStats = useRef<(() => SceneStats) | null>(null);

  const graph = useMemo(() => (facts ? visibleGraph(buildUniverse(facts), facts.viewer.role) : null), [facts]);
  const placements = useMemo(() => (graph ? layoutUniverse(graph) : new Map()), [graph]);
  const plans = useMemo(() => (graph && facts ? planTravel(graph, facts) : []), [graph, facts]);
  const choice = env ? chooseUniverseView(failed ? { ...env, webgl: false } : env, pref) : null;
  const reduced = env?.reducedMotion ?? false;
  const profileChoice = env ? chooseProfile(env, { tablet, lightweight: false }, profilePref === "auto" ? null : profilePref) : null;
  const node = graph?.nodes.find((n) => n.id === selected) ?? null;
  // A finished Ask keeps its ships for RETURN_MS so they can be seen coming home; one tick afterwards clears them.
  const [askNow, setAskNow] = useState(() => Date.now());
  useEffect(() => { setAskNow(Date.now()); }, [ask.asks]);
  const askLines = useMemo(() => (graph && operator ? askTraffic(ask.asks, graph, askNow) : []), [graph, operator, ask.asks, askNow]);
  const cards = useMemo(() => (graph ? worldCards(graph, plans, askLines, facts?.office?.tasks ?? []) : new Map<string, WorldCard>()), [graph, plans, askLines, facts]);
  useEffect(() => {
    if (!askLines.length || ask.asks.some((a) => a.state === "running" || a.state === "preparing")) return;
    const t = setTimeout(() => setAskNow(Date.now()), RETURN_MS + 500);
    return () => clearTimeout(t);
  }, [askLines, ask.asks]);
  const hits = graph ? searchUniverse(graph, query) : [];
  const ships = useMemo(() => (graph && facts ? planShips(graph, facts, plans) : []), [graph, facts, plans]);
  const beacons = useMemo(() => (graph && facts ? planBeacons(graph, facts) : []), [graph, facts]);
  const traffic = useMemo(() => (graph && facts ? buildTraffic(graph, facts, plans) : null), [graph, facts, plans]);
  const [view, setView] = useState<"map" | "traffic">(initialView === "traffic" ? "traffic" : "map");
  const [closeupId, setCloseupId] = useState<string | null>(null);
  const closeup = useMemo(() => (graph && facts && closeupId ? buildCloseup(graph, facts, closeupId) : null), [graph, facts, closeupId]);
  const enterRef = useRef<HTMLButtonElement | null>(null);
  const low = env ? lowResource(env) : false;
  const showView = (v: "map" | "traffic") => {
    setView(v);
    const u = new URL(window.location.href);
    if (v === "traffic") u.searchParams.set("view", "traffic"); else u.searchParams.delete("view");
    window.history.replaceState(null, "", u);
  };
  // Focus returns to the Enter button once the detail panel has re-rendered (for Escape and for Back alike).
  const wasCloseup = useRef(false);
  useEffect(() => {
    if (closeupId) { wasCloseup.current = true; return; }
    if (wasCloseup.current) { wasCloseup.current = false; enterRef.current?.focus(); }
  }, [closeupId]);
  useEffect(() => {
    if (!closeupId) return;
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") setCloseupId(null); };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [closeupId]);

  useEffect(() => {
    if (!showStats) return;
    const t = setInterval(() => {
      const s = readStats.current?.();
      if (s) { setStats(s); (window as unknown as { __universeStats?: SceneStats }).__universeStats = s; }
    }, 1000);
    return () => clearInterval(t);
  }, [showStats]);

  // Click to talk: tapping a character or its world opens a chat with the AI behind it (operator only; never in Universe home).
  const [talk, setTalk] = useState<TalkTarget | null>(null);
  const drawn = useMemo(() => new Set(graph?.nodes.map((n) => n.id) ?? []), [graph]);
  const closeTalk = useCallback(() => setTalk(null), []);
  const talkTo = (t: TalkTarget | null) => { if (t && operator && !immersive) setTalk(t); };
  const choose = (id: string | null) => {
    // In Universe home a click on a world opens its page in the tablet. It only opens a page to read: nothing starts from the scene.
    if (immersive && id) onOpenPage?.(id);
    if (id) talkTo(talkTargetForWorld(id, drawn));
    setSelected(id);
    setFocus(id);
    if (id && graph?.nodes.some((n) => n.parent === id)) setExpanded((old) => new Set(old).add(id));
  };
  const back = () => {
    if (closeupId) { setCloseupId(null); return; }
    if (node?.parent) return choose(node.parent);
    setSelected(null);
    setFocus(null);
  };
  /** A search result focuses the camera (or the 2D map) on the world and opens its panel. */
  const pickHit = (id: string) => {
    const n = graph?.nodes.find((x) => x.id === id);
    if (n?.parent) setExpanded((old) => new Set(old).add(n.parent!));
    setCloseupId(null);
    setView("map");
    choose(id);
    setQuery("");
  };
  const talkSheet = talk && operator && !immersive ? <TalkSheet target={talk} ask={ask} traffic={askLines} onClose={closeTalk} /> : null;
  const crumbs: UniverseNode[] = [];
  for (let n: UniverseNode | undefined | null = node; n; n = n.parent ? graph?.nodes.find((x) => x.id === n!.parent) : null) crumbs.unshift(n);

  // Signed out (or not the operator): the Universe is cut down to Ozo, so say so loudly with one button, never quietly.
  const signIn = facts && !graph?.fixture && !operator;
  const banner = graph?.fixture
    ? { text: "FIXTURE DATA. This is a demonstration set. Nothing here is real.", tone: "border-warn text-warn" }
    : graph?.provenance === "simulated"
      ? { text: "Simulation host. Nothing is read from a real service, so nothing is shown as connected or operational, and any activity is a demonstration.", tone: "border-border text-muted" }
      : graph?.provenance === "unknown"
        ? { text: "Where this data comes from is not known (the services overview could not be read), so nothing is shown as connected or operational.", tone: "border-border text-muted" }
        : null;

  return (
    <div className={immersive ? "fixed inset-0 bg-black text-white" : tablet ? "flex min-h-dvh flex-col gap-3 p-3" : "flex min-w-0 flex-col gap-3"} data-testid="universe-page" data-mode={immersive ? "home" : tablet ? "tablet" : "page"}>
      {immersive && banner && <p role="note" data-testid="home-banner" className="pointer-events-none absolute left-1/2 top-3 z-20 max-w-[90vw] -translate-x-1/2 rounded-full border border-warn bg-black/80 px-4 py-1 text-center text-xs font-semibold text-warn">{banner.text}</p>}
      {immersive && signIn && <Link to="/settings" data-testid="universe-sign-in" className="absolute left-1/2 top-12 z-20 -translate-x-1/2 rounded-full bg-accent px-5 py-2 text-sm font-semibold text-accent-fg shadow-lg">Sign in to see the whole universe</Link>}
      {!immersive && <header className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="min-w-0">
          <h1 className="text-lg font-semibold">Universe <span className="rounded-full border border-border px-2 py-0.5 align-middle text-xs font-normal text-muted">Experimental</span></h1>
          <nav aria-label="Where you are" className="flex flex-wrap items-center gap-1 text-xs text-muted">
            <button type="button" className="underline-offset-2 hover:underline" onClick={() => { setSelected(null); setFocus(null); }}>Universe</button>
            {crumbs.map((c, i) => (<span key={c.id} className="flex items-center gap-1">/ {i === crumbs.length - 1 ? <span className="text-fg">{c.label}</span> : <button type="button" className="underline-offset-2 hover:underline" onClick={() => choose(c.id)}>{c.label}</button>}</span>))}
          </nav>
        </div>
        <div className="relative ml-auto min-w-[12rem] flex-1 sm:max-w-xs">
          <label className="sr-only" htmlFor="universe-search">Search agents, projects, services and businesses</label>
          <input id="universe-search" type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search agents, projects, services, businesses" className="h-10 w-full rounded-2xl border border-border bg-surface px-3 text-sm text-fg" autoComplete="off"
            onKeyDown={(e) => { if (e.key === "Enter" && hits[0]) { e.preventDefault(); pickHit(hits[0].id); } else if (e.key === "Escape") setQuery(""); }} />
          {query && (
            <ul className="absolute z-20 mt-1 max-h-72 w-full overflow-auto rounded-2xl border border-border bg-surface p-1 text-sm shadow-card" role="listbox" aria-label="Search results">
              {hits.length === 0 ? <li className="px-3 py-2 text-muted">Nothing found.</li> : hits.map((h) => (
                <li key={h.id}><button type="button" className="flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-left hover:bg-surface-2" onClick={() => pickHit(h.id)}><span>{h.label}</span><span className="text-xs text-muted">{SEARCH_KIND_LABEL[h.kind]} · {h.why}</span></button></li>
              ))}
            </ul>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <label htmlFor="universe-renderer" className="text-muted">View</label>
          <select id="universe-renderer" value={pref} onChange={(e) => { setFailed(null); const v = storedRenderer(e.target.value) ?? "auto"; setPref(v); try { if (v === "auto") window.localStorage.removeItem(RENDERER_KEY); else window.localStorage.setItem(RENDERER_KEY, v); } catch { /* storage may be blocked */ } }} className="h-10 rounded-2xl border border-border bg-surface px-2 text-fg">
            <option value="auto">Automatic ({env && !env.webgl ? "Simple map" : "Realistic"})</option><option value="3d">3D</option><option value="real">Realistic (beta)</option><option value="2d">Simple map</option>
          </select>
          {choice?.mode === "real" && profileChoice && (<>
            <label htmlFor="universe-quality" className="text-muted">Quality</label>
            <select id="universe-quality" value={profilePref} onChange={(e) => { const v = e.target.value; setProfilePref(isProfileId(v) ? v : "auto"); try { if (isProfileId(v)) window.localStorage.setItem(PROFILE_KEY, v); else window.localStorage.removeItem(PROFILE_KEY); } catch { /* storage may be blocked */ } }} className="h-10 rounded-2xl border border-border bg-surface px-2 text-fg" data-testid="quality-select" aria-describedby="universe-quality-why">
              <option value="auto">Automatic ({profileChoice.profile.label})</option>
              {PROFILE_IDS.map((id) => <option key={id} value={id}>{PROFILES[id].label}</option>)}
            </select>
          </>)}
          <button type="button" className="h-10 rounded-2xl border border-border bg-surface px-3 text-fg" aria-pressed={view === "traffic"} data-testid="traffic-toggle" onClick={() => showView(view === "traffic" ? "map" : "traffic")}>{view === "traffic" ? "Show map" : `Traffic control${traffic?.visible && traffic.journeys.length ? ` (${traffic.journeys.length})` : ""}`}</button>
          <button type="button" className="h-10 rounded-2xl border border-border bg-surface px-3 text-fg" onClick={back}>{selected ? "Back" : "Reset view"}</button>
          {!tablet && <Link to="/universe" search={{ mode: "tablet" }} className="h-10 content-center rounded-2xl border border-border bg-surface px-3 text-fg">Universe mode</Link>}
        </div>
      </header>}

      {!immersive && signIn && <div data-testid="universe-sign-in" className="flex flex-wrap items-center gap-3 rounded-2xl border border-accent bg-surface px-4 py-3">
        <p className="min-w-0 flex-1 text-sm font-semibold text-fg">You're signed out, so only Ozo is showing. Sign in to see every world.</p>
        <Link to="/settings" className="inline-flex h-11 items-center rounded-xl bg-accent px-4 text-sm font-semibold text-accent-fg">Sign in</Link>
      </div>}
      {!immersive && banner && <p role="note" className={`rounded-2xl border px-4 py-2 text-sm ${banner.tone}`}>{banner.text}</p>}
      {!immersive && graph?.notices.map((m) => <p key={m} role="note" className="rounded-2xl border border-border bg-surface-2 px-4 py-2 text-sm text-muted">{m}</p>)}
      {!immersive && choice?.mode === "real" && profileChoice && <p className="text-xs text-muted" id="universe-quality-why" data-testid="profile-reason">Realistic (beta), {profileChoice.profile.label} quality: {profileChoice.reason} Everything at once: every world shows its live card. Tap one for its details here; "Fly in" goes close, and Wide view, Home or Escape comes back out. Drag to orbit, pinch or scroll to zoom.</p>}
      {!immersive && choice?.mode === "2d" && choice.reason && <p className="text-xs text-muted" data-testid="renderer-reason">Simple map: {choice.reason}{failed ? ` ${failed}` : ""}</p>}

      <div className={immersive ? "absolute inset-0" : `grid min-w-0 gap-3 ${tablet ? "flex-1 xl:grid-cols-[1fr_420px]" : "xl:grid-cols-[1fr_360px]"}`}>
        <div className={immersive ? "size-full" : "grid min-w-0 content-start gap-2"}>
        {view === "traffic" && traffic ? <TrafficPanel board={traffic} now={facts?.now ?? Date.now()} onPick={pickHit} /> : (
        <div className={immersive ? "relative size-full overflow-hidden" : `relative overflow-hidden rounded-3xl border border-border ${tablet ? "min-h-[66dvh]" : "h-[58dvh] min-h-[360px]"}`}>
          {loading || !graph || !choice ? <p role="status" className="p-6 text-sm text-muted">Reading the universe…</p> : choice.mode === "real" && profileChoice ? (
            <Suspense fallback={<p role="status" className="p-6 text-sm text-muted">Loading the realistic view…</p>}>
              <Universe3DReal key={generation} cards={cards} flight={flight} onFly={fly} askTraffic={askLines} operator={facts?.viewer.role === "operator"} readAt={facts ? readingTime(facts) : 0} behind={behind} graph={graph} ships={ships} onFail={setFailed} profile={profileChoice.profile} selected={selected} reducedMotion={reduced} onSelect={choose} onTalk={(character) => { const t = talkTargetForCharacter(character, drawn); if (t) { talkTo(t); setSelected(t.world); } }} />
            </Suspense>
          ) : choice.mode === "3d" ? (
            <Suspense fallback={<p role="status" className="p-6 text-sm text-muted">Loading the 3D view…</p>}>
              <Universe3D graph={graph} placements={placements} plans={plans} ships={ships} beacons={beacons} closeup={closeupId} lowResource={low} selected={selected} expanded={expanded} focus={focus} reducedMotion={reduced} onSelect={choose} onFail={setFailed}
                onStats={(read) => { readStats.current = read; }} />
            </Suspense>
          ) : <Universe2D askTraffic={askLines} graph={graph} placements={placements} plans={plans} ships={ships} beacons={beacons} selected={selected} expanded={expanded} focus={focus} onSelect={choose} />}
          {graph?.fixture && <div className="pointer-events-none absolute left-3 top-3 rounded-full border border-warn bg-black/70 px-3 py-1 text-xs font-semibold text-warn">FIXTURE DATA</div>}
          {showStats && stats && choice?.mode === "3d" && <pre data-testid="universe-stats" className="absolute bottom-2 left-2 rounded-lg bg-black/70 p-2 text-[10px] text-white">{`cpu ${stats.cpuMsAvg.toFixed(2)} ms (p95 ${stats.cpuMsP95.toFixed(2)})\nfps ${stats.fps.toFixed(0)}  calls ${stats.drawCalls}  tris ${stats.triangles}\ndpr ${stats.pixelRatio}`}</pre>}
        </div>
        )}
          {!immersive && <Legend kinds={graph ? [...new Set(graph.edges.map((e) => e.kind))] : []} />}
        </div>
        {!immersive && <aside aria-label="Details" className="grid min-w-0 content-start gap-3 rounded-3xl border border-border bg-surface p-4 shadow-card">
          {graph && <div className="flex flex-wrap items-center gap-2">
            <button type="button" data-testid="show-all" aria-pressed={showAll} className="rounded-xl border border-border bg-surface-2 px-3 py-1.5 text-xs font-medium hover:bg-surface" onClick={() => setShowAll(!showAll)}>{showAll ? "Show one world" : "Show all"}</button>
            {node && !showAll && <button type="button" className="rounded-xl border border-border px-3 py-1.5 text-xs hover:bg-surface-2" onClick={() => choose(null)}>Clear selection</button>}
          </div>}
          {showAll && graph && <AllWorlds graph={graph} cards={cards} selected={selected} onPick={(id) => { choose(id); setShowAll(false); }} />}
          {operator && <AskPanel ask={ask} traffic={askLines} />}
          {operator && <TalkButtons drawn={drawn} onTalk={(t) => talkTo(t)} />}
          {showAll && graph ? null
          : closeup && graph ? <CloseupPanel closeup={closeup} graph={graph} plans={plans} ships={ships} onBack={() => setCloseupId(null)} />
          : node && graph ? <Detail talk={operator ? talkTargetForWorld(node.id, drawn) : null} onTalk={talkTo} card={cards.get(node.id) ?? null} fly={choice?.mode === "real" ? () => fly(node.id) : null} node={node} enterRef={enterRef} onEnter={(id) => setCloseupId(id)} canEnter={view === "map"} graph={graph} plans={plans} expanded={expanded} toggle={(id) => setExpanded((old) => { const n = new Set(old); if (n.has(id)) n.delete(id); else n.add(id); return n; })} onPick={choose} /> : (
            <div className="grid gap-3 text-sm text-muted">
              <p className="text-fg font-medium">Pick a world.</p>
              <p>Every world is on the map with its live card. Tap one, choose one below or search to see its records here; "Fly in" takes you close.</p>
              {graph && <Worlds graph={graph} onPick={choose} />}
              <p>{graph ? `${graph.nodes.filter((n) => !n.parent).length} worlds. ${graph.edges.filter((e) => isSolidEdge(e.kind)).length} real links; ${graph.edges.filter((e) => !isSolidEdge(e.kind)).length} others (not verified, interrupted, planned or demonstration).` : ""}</p>
            </div>
          )}
        </aside>}
      </div>
      {talkSheet}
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

/** The Ask box, always in the panel for the operator: the same form and answers as the Ozo page, plus who is answering now. It asks every AI at once. */
function AskPanel({ ask, traffic }: { ask: AskState; traffic: readonly AskTraffic[] }) {
  const latest = ask.asks[0];
  return (
    <section aria-label="Ask the AIs" data-testid="universe-ask" className="grid gap-3 rounded-2xl border border-border bg-surface-2 p-3">
      <AskForm ask={ask} compact />
      {traffic.length > 0 && <ul aria-label="Who is answering" className="grid gap-0.5 text-xs" data-testid="ask-traffic">{traffic.map((t) => <li key={t.world} data-status={t.status}>{t.why}</li>)}</ul>}
      {latest && <AskAnswer a={latest} onStop={ask.stop} />}
      <Link to="/assistant" className="text-xs underline underline-offset-2">Open on the Ozo page</Link>
    </section>
  );
}

/** Keyboard and quick access to the chats: Ozo (everyone) and each AI that answers, wherever its world is drawn. */
function TalkButtons({ drawn, onTalk }: { drawn: ReadonlySet<string>; onTalk: (t: TalkTarget) => void }) {
  const targets = ["ozo", "claude", "codex", "gemini", "grok"].map((c) => talkTargetForCharacter(c, drawn)).filter((t): t is TalkTarget => !!t && t.kind !== "none");
  return (
    <nav aria-label="Talk to an AI" className="flex flex-wrap items-center gap-1.5 text-xs" data-testid="talk-buttons">
      <span className="text-muted">Talk to:</span>
      {targets.map((t) => <button key={t.world} type="button" data-talk={t.kind === "ai" ? t.tool : "ozo"} className="min-h-9 rounded-xl border border-border bg-surface-2 px-2.5 py-1 font-medium hover:bg-surface" onClick={() => onTalk(t)}>{t.kind === "ozo" ? "Everyone (Ozo)" : t.name}</button>)}
    </nav>
  );
}

/** Every world's details together, in one scrollable list. */
function AllWorlds({ graph, cards, selected, onPick }: { graph: NonNullable<ReturnType<typeof buildUniverse>>; cards: Map<string, WorldCard>; selected: string | null; onPick: (id: string) => void }) {
  // On smaller screens the panel sits below the map, so the list can open past the bottom edge: bring it into view once.
  const list = useRef<HTMLElement | null>(null);
  useEffect(() => { list.current?.scrollIntoView({ block: "nearest" }); }, []);
  return (
    <section ref={list} aria-label="All worlds" data-testid="all-worlds" className="grid max-h-[62dvh] gap-2 overflow-y-auto pr-1">
      {graph.nodes.map((n) => {
        const c = cards.get(n.id);
        return (
          <article key={n.id} data-world={n.id} data-tone={c?.tone} aria-current={n.id === selected || undefined} className="grid gap-1 rounded-2xl border border-border p-2.5 text-xs">
            <div className="flex items-center justify-between gap-2">
              <button type="button" className="text-left text-sm font-semibold hover:underline" onClick={() => onPick(n.id)}>{n.label}</button>
              <span className="flex items-center gap-1.5"><span aria-hidden className="size-2 rounded-full" style={{ background: STATE_HEX[n.state] }} />{c?.word ?? n.stateLabel}</span>
            </div>
            {c?.doing && <p className={c.working ? "font-medium text-fg" : "text-muted"}>{c.demo ? `Demo: ${c.doing}` : c.doing}</p>}
            {(n.stateReason || n.summary) && <p className="text-muted">{n.stateReason || n.summary}</p>}
            {n.rows.length > 0 && <dl className="grid grid-cols-2 gap-x-3">{n.rows.slice(0, 4).map((r) => <div key={r.label} className="contents"><dt className="text-muted">{r.label}</dt><dd className="break-words">{r.value}</dd></div>)}</dl>}
          </article>
        );
      })}
    </section>
  );
}

function Detail({ talk, onTalk, card, fly, node, graph, plans, expanded, toggle, onPick, enterRef, onEnter, canEnter }: { talk: TalkTarget | null; onTalk: (t: TalkTarget) => void; card: WorldCard | null; fly: (() => void) | null; enterRef: React.MutableRefObject<HTMLButtonElement | null>; onEnter: (id: string) => void; canEnter: boolean; node: UniverseNode; graph: NonNullable<ReturnType<typeof buildUniverse>>; plans: ReturnType<typeof planTravel>; expanded: Set<string>; toggle: (id: string) => void; onPick: (id: string) => void }) {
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
        {card?.doing && <p className={`mt-0.5 text-xs ${card.working ? "font-medium text-fg" : "text-muted"}`} data-testid="detail-doing">{card.demo ? `Demo: ${card.doing}` : card.doing}</p>}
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
      {talk?.kind === "none" && <p className="rounded-2xl border border-border bg-surface-2 px-3 py-2 text-xs text-muted" data-testid="detail-no-chat">{talk.why}</p>}
      <div className="flex flex-wrap gap-2">
        {talk && talk.kind !== "none" && <button type="button" data-testid="talk-to" className="rounded-xl border border-accent bg-surface-2 px-3 py-1.5 text-xs font-semibold hover:bg-surface" onClick={() => onTalk(talk)}>{talk.kind === "ozo" ? "Ask everyone" : `Talk to ${talk.name}`}</button>}
        {fly && <button type="button" data-testid="fly-in" className="rounded-xl border border-border bg-surface-2 px-3 py-1.5 text-xs font-medium hover:bg-surface" onClick={fly}>Fly in</button>}
        {canEnter && node.backing !== "planned" && <button type="button" ref={enterRef} data-testid="enter-world" className="rounded-xl border border-border bg-surface-2 px-3 py-1.5 text-xs font-medium hover:bg-surface" onClick={() => onEnter(node.id)}>Enter {node.label}</button>}
        {node.links.map((l) => <Link key={l.to + l.label} to={l.to} className="rounded-xl border border-border px-3 py-1.5 text-xs hover:bg-surface-2">{l.label}</Link>)}
      </div>
    </div>
  );
}


function TrafficPanel({ board, now, onPick }: { board: TrafficBoard; now: number; onPick: (id: string) => void }) {
  const note = board.provenance === "real" ? null : "Demonstration or unverified data: these records are not from a verified host, so none of this is real work.";
  return (
    <section aria-label="Space traffic control" className="grid min-w-0 gap-4 rounded-3xl border border-border bg-surface p-4" data-testid="traffic-panel">
      <div>
        <h2 className="text-base font-semibold">Space traffic control</h2>
        <p className="text-xs text-muted">What the host has recorded. A ship travels only while a running task names a project, a worker holds a lease on it, or a review is recorded. Where a ship is drawn says nothing about progress, so none is shown.</p>
        {note && <p role="note" className="mt-2 rounded-xl border border-border bg-surface-2 px-3 py-2 text-xs text-muted">{note}</p>}
      </div>
      {!board.visible ? <p className="text-sm text-muted" data-testid="traffic-hidden">Only the operator sees journeys, reviews and approvals. Sign in as the operator to see them.</p> : (<>
        <section aria-labelledby="stc-journeys">
          <h3 id="stc-journeys" className="text-xs font-semibold uppercase tracking-wide text-muted">Active journeys</h3>
          {board.journeys.length === 0 ? <p className="mt-1 text-sm" data-testid="traffic-empty">{board.emptyText}</p> : (
            <div className="mt-1 overflow-x-auto">
              <table className="w-full text-left text-sm" data-testid="traffic-journeys">
                <thead className="text-xs text-muted"><tr><th scope="col" className="py-1 pr-3">Agent</th><th scope="col" className="pr-3">From</th><th scope="col" className="pr-3">To</th><th scope="col" className="pr-3">Reason record</th><th scope="col" className="pr-3">Since</th><th scope="col">Status</th></tr></thead>
                <tbody>{board.journeys.map((j) => (
                  <tr key={j.id} className="border-t border-border align-top">
                    <th scope="row" className="py-1.5 pr-3 font-medium">{j.agent}</th>
                    <td className="pr-3"><button type="button" className="underline-offset-2 hover:underline" onClick={() => onPick(j.from)}>{j.fromLabel}</button></td>
                    <td className="pr-3"><button type="button" className="underline-offset-2 hover:underline" onClick={() => onPick(j.to)}>{j.toLabel}</button></td>
                    <td className="pr-3 break-words">{j.record}{j.demo ? <span className="block text-xs text-muted">Demonstration, not real work</span> : null}</td>
                    <td className="pr-3">{j.since === null ? "No time recorded" : `${j.sinceKind === "updated" ? "Updated" : "Started"} ${sinceText(j.since, now)}`}</td>
                    <td>{j.label}</td>
                  </tr>))}</tbody>
              </table>
            </div>)}
        </section>
        <section aria-labelledby="stc-avail">
          <h3 id="stc-avail" className="text-xs font-semibold uppercase tracking-wide text-muted">Agent availability</h3>
          <ul className="mt-1 grid gap-1 text-sm sm:grid-cols-2" data-testid="traffic-availability">{board.availability.map((a) => (
            <li key={a.ship} className="rounded-xl border border-border px-3 py-1.5"><span className="font-medium">{a.agent}</span> <span className="text-muted">· {a.presence} · {a.where}</span>{a.pendingApprovals > 0 && <span className="ml-1 rounded-full border border-warn px-1.5 text-xs text-warn">{a.pendingApprovals} approval{a.pendingApprovals === 1 ? "" : "s"} waiting{board.provenance === "real" ? "" : " (demonstration)"}</span>}<span className="block text-xs text-muted">{a.reason}</span></li>))}</ul>
        </section>
        <section aria-labelledby="stc-reviews">
          <h3 id="stc-reviews" className="text-xs font-semibold uppercase tracking-wide text-muted">Recorded handoffs and reviews</h3>
          {board.reviews.length === 0 ? <p className="mt-1 text-sm text-muted">No recorded reviews or handoffs.</p> : <ul className="mt-1 grid gap-1 text-sm" data-testid="traffic-reviews">{board.reviews.map((r) => <li key={r.id} className="break-words">Review {r.id}: {r.author} to {r.reviewer}, {r.state}, revision {r.revisions}, updated {sinceText(r.updatedAt, now)}{r.demo ? " (demonstration)" : ""}</li>)}</ul>}
        </section>
      </>)}
    </section>
  );
}

function CloseupPanel({ closeup, graph, plans, ships, onBack }: { closeup: NonNullable<ReturnType<typeof buildCloseup>>; graph: NonNullable<ReturnType<typeof buildUniverse>>; plans: ReturnType<typeof planTravel>; ships: ReturnType<typeof planShips>; onBack: () => void }) {
  const heading = useRef<HTMLHeadingElement | null>(null);
  useEffect(() => { heading.current?.focus(); }, [closeup.node]);
  const node = graph.nodes.find((n) => n.id === closeup.node);
  const plan = plans.find((p) => p.character === closeup.resident);
  const docked = ships.filter((s) => s.home === closeup.node && s.status === "docked").map((s) => s.label);
  return (
    <div className="grid gap-3 text-sm" data-testid="closeup-panel">
      <div className="flex items-start justify-between gap-2">
        <h2 ref={heading} tabIndex={-1} className="text-base font-semibold outline-none">{closeup.label}: close-up</h2>
        <button type="button" onClick={onBack} data-testid="back-to-system" className="rounded-xl border border-border px-3 py-1.5 text-xs font-medium hover:bg-surface-2">Back to system</button>
      </div>
      {node && <p className="flex items-center gap-1.5 text-xs"><span aria-hidden className="size-2.5 rounded-full" style={{ background: STATE_HEX[node.state] }} /><span className="font-medium">{node.stateLabel}</span><span className="text-muted">· {node.source === "none" ? "no source" : `${node.source} data`}</span></p>}
      <p className="text-xs text-muted">{closeup.note}</p>
      {closeup.resident && <p>Resident: {closeup.resident[0]!.toUpperCase()}{closeup.resident.slice(1)}{plan ? ` (${plan.activity === "decorative-idle" ? "idle, decoration not work" : plan.activity})` : ""}.{docked.length ? ` Docked here: ${docked.join(", ")}.` : ""}</p>}
      <section aria-label="Facilities">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-muted">Facilities (scenery)</h3>
        <ul className="mt-1 flex flex-wrap gap-1.5">{closeup.facilities.map((f) => <li key={f.name} className="rounded-full border border-border px-2.5 py-0.5 text-xs">{f.name}</li>)}</ul>
      </section>
      {closeup.sections.map((l) => (
        <section key={l.title}>
          <h3 className="text-xs font-semibold uppercase tracking-wide text-muted">{l.title}</h3>
          {l.items.length === 0 ? <p className="text-muted">{l.empty ?? "None."}</p> : <ul className="mt-1 grid gap-1">{l.items.map((i, k) => <li key={k} className="break-words">{i.tone && i.tone !== "note" ? <span aria-hidden className="mr-1.5 inline-block size-2 rounded-full" style={{ background: STATE_HEX[i.tone] }} /> : null}{i.text}</li>)}</ul>}
        </section>
      ))}
    </div>
  );
}
