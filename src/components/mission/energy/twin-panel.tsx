import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { formatWhen } from "@/components/mission/bits";
import { chooseRenderer, detectEnvironment, type RendererPreference } from "@/lib/mission/universe/fallback";
import { CATEGORY_TEXT, TWIN_TITLE, twinFromView, type TwinCategory, type TwinComponent, type TwinComponentId, type TwinLink, type TwinState } from "@/lib/mission/energy/twin";
import type { EnergyView } from "@/lib/mission/energy/view";
import type { TwinScene } from "./twin-scene";

const Twin3D = lazy(() => import("./twin-3d"));

const TONE: Record<TwinCategory, string> = { measured: "text-info", derived: "text-ok", estimated: "text-warn", unmeasured: "text-subtle", illustrative: "text-muted" };
const DEF: Record<TwinCategory, string> = {
  measured: "A sensor reading, with the time it was observed.",
  derived: "Arithmetic on named measurements, with no assumption.",
  estimated: "Needs stated assumptions and a method.",
  unmeasured: "Unknown. Drawn grey; nothing is guessed.",
  illustrative: "A labelled simulation, not a reading.",
};

function Chip({ c, demo }: { c: TwinCategory; demo: boolean }) {
  return <span className={`rounded border border-border px-1.5 py-0.5 text-[11px] ${TONE[c]}`}>{demo ? "Demo · " : ""}{CATEGORY_TEXT[c]}</span>;
}

const POS: Record<TwinComponentId, [number, number]> = { solar: [100, 50], battery: [350, 45], ev_charger: [600, 50], meter: [100, 170], house: [350, 170], ev: [600, 170], router: [100, 290], workstation: [350, 290], server: [600, 290] };

/** The flat diagram. It follows exactly the same state as the 3D view: same links, same grey, same animation rule. */
export function Twin2D({ state, selected, onSelect, animate }: { state: TwinState; selected: TwinComponentId | null; onSelect: (id: TwinComponentId) => void; animate: boolean }) {
  return (
    <svg viewBox="0 0 700 340" role="img" aria-label={`${TWIN_TITLE}. Flat diagram of solar, battery slot, EV charger, meter, house, car, router, workstation and server.`} className="h-auto w-full max-w-3xl" data-testid="twin-2d">
      {state.links.filter((l) => l.state !== "disconnected").map((l) => {
        const [x1, y1] = POS[l.from], [x2, y2] = POS[l.to];
        const grey = l.state === "not_measured";
        const stroke = grey ? "text-subtle" : l.state === "idle" ? "text-muted" : l.category === "measured" ? "text-info" : l.category === "derived" ? "text-ok" : "text-warn";
        return (
          <g key={l.id} data-link={l.id} data-state={l.state} data-animate={l.animate ? "1" : "0"}>
            <line x1={x1} y1={y1} x2={x2} y2={y2} stroke="currentColor" className={stroke} strokeWidth={grey ? 2 : l.state === "idle" ? 1.5 : Math.min(6, 2 + (l.watts ?? 0) / 1500)} strokeDasharray={grey || l.state === "flowing" ? "8 8" : undefined} strokeLinecap="round">
              {l.animate && animate && <animate attributeName="stroke-dashoffset" from="32" to="0" dur={`${Math.max(0.6, 2.4 - (l.watts ?? 0) / 2000)}s`} repeatCount="indefinite" />}
              <title>{l.caption}</title>
            </line>
            <text x={(x1 + x2) / 2} y={(y1 + y2) / 2 - 6} textAnchor="middle" className={`text-[10px] ${grey ? "fill-subtle" : "fill-current"}`}>{l.caption}</text>
          </g>
        );
      })}
      {state.components.map((c) => {
        const [x, y] = POS[c.id];
        const dashed = c.category === "unmeasured" || c.category === "illustrative";
        return (
          <g key={c.id} transform={`translate(${x - 70} ${y - 28})`} role="button" tabIndex={0} aria-label={`${c.name}: ${state.fixture ? "Demo · " : ""}${CATEGORY_TEXT[c.category]}${c.watts !== null ? `, ${c.watts} W` : ""}`} aria-pressed={selected === c.id} onClick={() => onSelect(c.id)} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelect(c.id); } }} className="cursor-pointer" data-component={c.id} data-category={c.category}>
            <rect width="140" height="56" rx="8" className={`fill-surface-2 ${selected === c.id ? "stroke-info" : "stroke-border"}`} strokeWidth={selected === c.id ? 3 : 1.5} strokeDasharray={dashed ? "4 4" : undefined} />
            <text x="70" y="21" textAnchor="middle" className="fill-current text-[11px]">{c.name}</text>
            <text x="70" y="42" textAnchor="middle" className={`text-[12px] ${c.watts !== null ? "fill-current font-semibold" : "fill-subtle"}`}>{c.watts !== null ? `${c.watts} W` : CATEGORY_TEXT[c.category]}</text>
          </g>
        );
      })}
    </svg>
  );
}

function Detail({ c, links, demo }: { c: TwinComponent; links: TwinLink[]; demo: boolean }) {
  const mine = links.filter((l) => l.from === c.id || l.to === c.id);
  return (
    <div className="rounded border border-border p-3" data-testid="twin-detail">
      <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="text-sm font-medium">{c.name}</h3><Chip c={c.category} demo={demo} /></div>
      <p className="mt-1 text-sm">{c.watts !== null ? <strong>{c.watts} W</strong> : <span className="text-subtle">No value</span>}{c.observedAt !== null && <span className="text-xs text-subtle"> · observed {formatWhen(c.observedAt)}</span>}</p>
      <p className="text-xs text-muted">{c.detail}</p>
      {mine.length > 0 && <ul className="mt-1 text-xs text-muted">{mine.map((l) => <li key={l.id}>{l.caption}</li>)}</ul>}
      {(c.method || c.assumptions.length > 0) && <details className="text-xs text-subtle"><summary className="cursor-pointer">How this was worked out</summary>{c.method && <p className="mt-1">{c.method}</p>}{c.assumptions.length > 0 && <ul className="ml-4 list-disc">{c.assumptions.map((a) => <li key={a}>{a}</li>)}</ul>}</details>}
    </div>
  );
}

export function TwinPanel({ view }: { view: EnergyView }) {
  const state = useMemo(() => twinFromView(view), [view]);
  const [env, setEnv] = useState<ReturnType<typeof detectEnvironment> | null>(null);
  useEffect(() => { setEnv(detectEnvironment()); }, []);
  const [pref, setPref] = useState<RendererPreference>(() => { const q = typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("twin") : null; return q === "2d" ? "2d" : q === "3d" ? "3d" : "auto"; });
  const [failed, setFailed] = useState<string | null>(null);
  const [selected, setSelected] = useState<TwinComponentId | null>(null);
  const choice = env ? chooseRenderer(failed ? { ...env, webgl: false } : env, pref) : null;
  const reduced = env?.reducedMotion ?? false;
  const picked = state.components.find((c) => c.id === selected) ?? null;
  const sceneRef = useRef<TwinScene | null>(null);
  return (
    <div className="space-y-3" data-testid="twin-panel" data-renderer={choice?.mode ?? "pending"}>
      {state.fixture && <p role="note" className="rounded border border-warn p-2 text-sm font-medium text-warn" data-testid="twin-fixture">FIXTURE: invented demonstration readings. Nothing here describes your home.</p>}
      <p className="rounded border border-border p-2 text-sm font-medium" data-testid="twin-title">{TWIN_TITLE}</p>
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
        <span>{choice ? choice.reason : "Choosing a view…"}{failed ? ` ${failed}` : ""}</span>
        {(["auto", "3d", "2d"] as RendererPreference[]).map((p) => <Button key={p} size="sm" variant={p === pref ? "default" : "secondary"} aria-pressed={p === pref} onClick={() => { setFailed(null); setPref(p); }}>{p === "auto" ? "Automatic" : p === "3d" ? "3D" : "Flat diagram"}</Button>)}
      </div>
      <div className="overflow-hidden rounded border border-border bg-surface-2">
        {!choice ? <div className="h-80" /> : choice.mode === "3d" ? (
          <Suspense fallback={<div className="h-80" role="status">Loading the 3D model…</div>}>
            <Twin3D state={state} selected={selected} reducedMotion={reduced} onSelect={setSelected} onFail={setFailed} sceneRef={sceneRef} />
          </Suspense>
        ) : <div className="p-2"><Twin2D state={state} selected={selected} onSelect={setSelected} animate={!reduced} /></div>}
      </div>
      <div className="grid gap-3 md:grid-cols-2">
        <div>
          <h3 className="text-sm font-medium">Parts (choose one to see its reading)</h3>
          <ul className="mt-1 grid grid-cols-1 gap-1 sm:grid-cols-2">{state.components.map((c) => (
            <li key={c.id}><button type="button" aria-pressed={selected === c.id} onClick={() => setSelected(selected === c.id ? null : c.id)} className={`flex w-full items-center justify-between gap-2 rounded border px-2 py-1 text-left text-xs ${selected === c.id ? "border-info" : "border-border"}`} data-testid={`part-${c.id}`}><span>{c.name}</span><Chip c={c.category} demo={state.fixture} /></button></li>
          ))}</ul>
        </div>
        <div>{picked ? <Detail c={picked} links={state.links} demo={state.fixture} /> : <p className="text-sm text-muted">Choose a part in the picture or the list to see what is known about it.</p>}</div>
      </div>
      <div>
        <h3 className="text-sm font-medium">Flows</h3>
        <ul className="text-xs text-muted" data-testid="twin-links">{state.links.map((l) => <li key={l.id} data-link={l.id} data-state={l.state} data-animate={l.animate ? "1" : "0"}>{l.caption}{l.state === "not_measured" ? " (grey, not animated)" : l.animate ? (state.fixture ? " (animated: demo reading)" : " (animated: measured)") : ""}</li>)}</ul>
        <p className="mt-1 text-xs text-subtle">Lines move only for measured flows. A grey line says Not measured. A source that is not connected has no line. Derived and estimated flows are drawn still.</p>
      </div>
      <dl className="grid gap-1 text-xs sm:grid-cols-2" aria-label="What the five kinds of figure mean">{(Object.keys(CATEGORY_TEXT) as TwinCategory[]).map((c) => <div key={c} className="flex gap-2"><dt><Chip c={c} demo={state.fixture} /></dt><dd className="text-muted">{DEF[c]}</dd></div>)}</dl>
    </div>
  );
}
