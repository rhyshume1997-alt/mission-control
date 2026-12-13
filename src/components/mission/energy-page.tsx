import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Panel, PageIntro, formatWhen } from "@/components/mission/bits";
import { Button } from "@/components/ui/button";
import { usePlatformSession } from "@/lib/mission/platform/client";
import type { Bucket, EnergyView, Flow, Node, OzoSummary } from "@/lib/mission/energy/view";
import type { Figure, Label } from "@/lib/mission/energy/types";
import { TwinPanel } from "@/components/mission/energy/twin-panel";
import type { RecLine } from "@/lib/mission/energy/recommendations";

type Payload = { view: EnergyView; ozo: OzoSummary; demoNotice: string | null; configError?: string | null };
const LABEL_TEXT: Record<Label, string> = { measured: "Measured", derived: "Derived", component_telemetry: "Component telemetry", estimate: "Estimate", forecast: "Forecast", scenario: "Illustrative scenario" };
const LABEL_TONE: Record<Label, string> = { measured: "text-ok", derived: "text-ok", component_telemetry: "text-info", estimate: "text-warn", forecast: "text-info", scenario: "text-muted" };

const asPayload = (b: unknown): Payload | null => {
  const v = (b as { view?: { status?: unknown; nodes?: unknown } } | null)?.view;
  return v && typeof v.status === "string" && Array.isArray(v.nodes) ? (b as Payload) : null;
};

const DemoLabels = createContext(false);

function LabelChip({ label }: { label: Label }) {
  const demo = useContext(DemoLabels);
  return <span className={`rounded border border-border px-1.5 py-0.5 text-[11px] ${LABEL_TONE[label]}`}>{demo ? "Demo · " : ""}{LABEL_TEXT[label]}</span>;
}

function money(f: Figure) {
  if (!f.available) return null;
  return f.unit === "GBP" ? `£${f.value.toFixed(2)}` : `${f.value} ${f.unit}`;
}

/** One figure: the value (or why there is none), its label, and how it was worked out. */
function FigureRow({ name, f }: { name: string; f: Figure }) {
  return (
    <li className="py-2">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="text-sm text-muted">{name}</span>
        <span className="flex items-center gap-2">
          {f.available ? <strong className="text-sm">{money(f)}</strong> : <span className="text-sm text-subtle">Unavailable</span>}
          <LabelChip label={f.label} />
        </span>
      </div>
      {!f.available && <p className="text-xs text-subtle">{f.reason}</p>}
      <details className="text-xs text-subtle">
        <summary className="cursor-pointer">How this was worked out</summary>
        <p className="mt-1">{f.method}</p>
        {f.assumptions.length > 0 && <ul className="ml-4 list-disc">{f.assumptions.map((a) => <li key={a}>{a}</li>)}</ul>}
      </details>
    </li>
  );
}

const POS: Record<Node["id"], [number, number]> = { solar: [90, 50], grid: [90, 190], house: [300, 120], ev: [510, 50], computers: [510, 190], battery: [300, 245] };

function FlowDiagram({ nodes, flows, animate }: { nodes: Node[]; flows: Flow[]; animate: boolean }) {
  const demo = useContext(DemoLabels);
  return (
    <svg viewBox="0 0 600 290" role="img" aria-label="Energy flow between solar, grid, house, EV charger, computers and a future battery" className="h-auto w-full max-w-3xl">
      {flows.map((f) => {
        const [x1, y1] = POS[f.from];
        const [x2, y2] = POS[f.to];
        const w = Math.min(6, 1.5 + f.watts / 1200);
        return (
          <line key={`${f.from}-${f.to}`} x1={x1} y1={y1} x2={x2} y2={y2} stroke="currentColor" className="text-info" strokeWidth={w} strokeDasharray="8 8" strokeLinecap="round">
            {animate && <animate attributeName="stroke-dashoffset" from="32" to="0" dur={`${Math.max(0.6, 2.4 - f.watts / 2000)}s`} repeatCount="indefinite" />}
            <title>{`${f.from} to ${f.to}: ${f.watts} W (${demo ? "demo " : ""}${f.label})`}</title>
          </line>
        );
      })}
      {nodes.map((n) => {
        const [x, y] = POS[n.id];
        const has = n.watts.available;
        return (
          <g key={n.id} transform={`translate(${x - 62} ${y - 28})`}>
            <rect width="124" height="56" rx="8" className={`fill-surface-2 ${has ? "stroke-border" : "stroke-subtle"}`} strokeDasharray={has ? undefined : "4 4"} />
            <text x="62" y="21" textAnchor="middle" className="fill-current text-[12px]">{n.name}</text>
            <text x="62" y="42" textAnchor="middle" className={`text-[13px] ${has ? "fill-current font-semibold" : "fill-subtle"}`}>{has ? `${n.watts.value} W` : n.futureBattery ? "none installed" : "no reading"}</text>
          </g>
        );
      })}
    </svg>
  );
}

type Grain = "hourly" | "daily" | "weekly" | "monthly";
function BarChart({ buckets, grain }: { buckets: Bucket[]; grain: Grain }) {
  const max = Math.max(0.001, ...buckets.map((b) => Math.max(b.importKwh, b.solarKwh)));
  const W = 600, H = 150, bw = W / Math.max(1, buckets.length);
  const label = (b: Bucket) => grain === "hourly" ? new Date(b.startMs).toLocaleTimeString("en-GB", { timeZone: "Europe/London", hour: "2-digit", minute: "2-digit" }) : grain === "monthly" ? b.key : b.key.slice(5);
  return (
    <div>
      <svg viewBox={`0 0 ${W} ${H + 18}`} role="img" aria-label={`Grid import and solar generation, ${grain}`} className="h-auto w-full">
        {buckets.map((b, i) => (
          <g key={b.key}>
            <rect x={i * bw + 1} y={H - (b.importKwh / max) * H} width={Math.max(1, bw / 2 - 1)} height={(b.importKwh / max) * H} fill="currentColor" className={b.importSlots < b.slotsExpected ? "text-subtle" : "text-info"}><title>{`${label(b)}: import ${b.importKwh} kWh (${b.importSlots} of ${b.slotsExpected} half hours read)`}</title></rect>
            <rect x={i * bw + bw / 2} y={H - (b.solarKwh / max) * H} width={Math.max(1, bw / 2 - 1)} height={(b.solarKwh / max) * H} fill="currentColor" className={b.solarSlots < b.slotsExpected ? "text-subtle" : "text-warn"}><title>{`${label(b)}: solar ${b.solarKwh} kWh (${b.solarSlots} of ${b.slotsExpected} half hours read)`}</title></rect>
            {(buckets.length <= 14 || i % Math.ceil(buckets.length / 8) === 0) && <text x={i * bw + bw / 2} y={H + 13} textAnchor="middle" className="fill-subtle text-[9px]">{label(b)}</text>}
          </g>
        ))}
      </svg>
      <p className="text-xs text-subtle">Left bar: grid import. Right bar (amber): solar generation. Grey bars have missing readings (counted separately for import and solar) and are lower than the truth. Axis tops out at {max.toFixed(1)} kWh.</p>
    </div>
  );
}

function Body({ p, onDemo, onReal, onScenario, scnError, scnAt }: { p: Payload; onDemo: () => void; onReal: () => void; onScenario: (kwh: string, cost: string) => void; scnError: string | null; scnAt: number | null }) {
  const v = p.view;
  const reduced = useMemo(() => typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches, []);
  const [grain, setGrain] = useState<Grain>("daily");
  const [tab, setTab] = useState<"overview" | "twin">(() => (typeof window !== "undefined" && new URLSearchParams(window.location.search).get("tab") === "twin" ? "twin" : "overview"));
  const [kwh, setKwh] = useState("");
  const [cost, setCost] = useState("");
  const tone = v.status === "live" ? "text-ok" : v.status === "demo" ? "text-warn" : "text-muted";
  return (
    <div className="space-y-4">
      {v.demo && <p role="note" className="rounded border border-warn p-3 text-sm font-medium text-warn">{p.demoNotice ?? "DEMONSTRATION: invented readings."}</p>}
      <Panel title="Status" extra={v.demo ? <Button size="sm" variant="secondary" onClick={onReal}>Back to real data</Button> : null}>
        <p className={`text-sm ${tone}`}>{v.statusText}</p>
        {v.readAt !== null && <p className="text-xs text-subtle">Last reading {formatWhen(v.readAt)}.</p>}
        {v.status === "not_configured" && <div className="mt-2"><Button size="sm" variant="secondary" onClick={onDemo}>Preview the page with demonstration data</Button></div>}
        <p className="mt-2 text-xs text-subtle">Read only. Mission Control never switches anything on or off and never buys anything.</p>
      </Panel>

      {p.configError && <p role="alert" className="rounded border border-bad p-3 text-sm text-bad">Your energy file could not be used: {p.configError} Nothing from it is shown.</p>}
      <div role="tablist" aria-label="Energy views" className="flex gap-2">
        {([["overview", "Overview"], ["twin", "Twin"]] as const).map(([id, name]) => <Button key={id} size="sm" role="tab" id={`tab-${id}`} aria-selected={tab === id} variant={tab === id ? "default" : "secondary"} onClick={() => setTab(id)}>{name}</Button>)}
      </div>
      {tab === "twin" ? <Panel title="Digital twin (illustrative)"><TwinPanel view={v} /></Panel> : <>
      <Panel title={`Advice: cheapest times (a forecast, ${v.advice.source})`} extra={<LabelChip label="forecast" />}>
        {v.advice.lines.length === 0 ? <p className="text-sm text-muted" data-testid="advice-empty">Not configured. {v.advice.unavailable[0]?.reason ?? "Add a tariff file to see the cheapest times."} See docs/ENERGY.md.</p> : (
          <ul className="space-y-1" data-testid="advice-lines">{v.advice.lines.map((l: RecLine) => <li key={l.id} className="text-sm">{l.text}{l.priceText ? <span className="text-xs text-subtle"> {l.priceText}</span> : null}</li>)}</ul>
        )}
        {v.advice.unavailable.length > 0 && v.advice.lines.length > 0 && <ul className="mt-1 text-xs text-subtle">{v.advice.unavailable.map((u) => <li key={u.name}>{u.name}: {u.reason}</li>)}</ul>}
        <p className="mt-1 text-xs text-subtle">{v.advice.notice} Forecasts are kept apart from the {v.demo ? "demonstration" : "measured"} history below.</p>
      </Panel>

      <Panel title="Where the energy is going now">
        <FlowDiagram nodes={v.nodes} flows={v.flows} animate={!reduced && v.flows.length > 0} />
        {v.flows.length === 0 ? <p className="text-sm text-muted">No flows are drawn because there are no current readings. Nothing here is guessed.</p> : (
          <ul className="text-xs text-muted">{v.flows.map((f) => <li key={`${f.from}-${f.to}`}>{f.from} to {f.to}: {f.watts} W <LabelChip label={f.label} /></li>)}</ul>
        )}
        <ul className="mt-2 divide-y divide-border">{v.nodes.map((n) => <FigureRow key={n.id} name={n.name} f={n.watts} />)}</ul>
        <h3 className="mt-3 text-sm font-medium">CPU and GPU power (not wall consumption)</h3>
        <ul className="divide-y divide-border"><FigureRow name="CPU" f={v.telemetry.cpu} /><FigureRow name="GPU" f={v.telemetry.gpu} /></ul>
        <p className="text-xs text-subtle">{v.telemetry.note}</p>
      </Panel>

      <Panel title="History" extra={v.charts ? <LabelChip label="measured" /> : null}>
        {v.charts ? (
          <>
            <div role="tablist" className="mb-2 flex gap-2">
              {(["hourly", "daily", "weekly", "monthly"] as Grain[]).map((g) => <Button key={g} size="sm" variant={g === grain ? "default" : "secondary"} role="tab" aria-selected={g === grain} onClick={() => setGrain(g)}>{g[0]!.toUpperCase() + g.slice(1)}</Button>)}
            </div>
            <BarChart buckets={v.charts[grain]} grain={grain} />
          </>
        ) : <p className="text-sm text-muted">{v.historyNote}</p>}
      </Panel>

      <Panel title="Costs so far (history, not a forecast)">
        {v.last7 ? (
          <div className="grid gap-4 md:grid-cols-2">
            {([["Today so far", v.today], ["Last seven days", v.last7]] as const).flatMap(([title, s]) => (s ? [[title, s] as const] : [])).map(([title, s]) => (
              <div key={title}><h3 className="text-sm font-medium">{title}</h3>
                <ul className="divide-y divide-border">
                  <FigureRow name="Grid import" f={s.importKwh} /><FigureRow name="Export" f={s.exportKwh} /><FigureRow name="Solar generated" f={s.solarKwh} />
                  <FigureRow name="Import cost" f={s.importCost} /><FigureRow name="Standing charge" f={s.standingCharge} /><FigureRow name="Export revenue" f={s.exportRevenue} /><FigureRow name="Net cost" f={s.netCost} />
                  <FigureRow name="EV charging cost" f={s.evCost} /><FigureRow name="Workstation running cost (wall meter)" f={s.workstationCost} /><FigureRow name="Server running cost (wall meter)" f={s.serverCost} />
                </ul></div>
            ))}
          </div>
        ) : <p className="text-sm text-muted">{v.historyNote}</p>}
        <h3 className="mt-3 text-sm font-medium">This month</h3>
        <ul className="divide-y divide-border"><FigureRow name="Estimated monthly bill" f={v.bill.estimate} /><FigureRow name={v.bill.soFar.available && v.bill.soFar.assumptions.some((a) => /Export revenue is not included/.test(a)) ? "Import cost plus standing charge so far (export not included)" : "So far this month (net of export)"} f={v.bill.soFar} /></ul>
        {v.tariffName && <p className="text-xs text-subtle">Tariff: {v.tariffName} ({v.tariffSource === "owner" ? "entered by you" : "supplier fixture"}).</p>}
      </Panel>

      <Panel title="This month: forecast with a range" extra={<LabelChip label="forecast" />}>
        <ul className="divide-y divide-border"><FigureRow name="Most likely" f={v.billForecast.central} /><FigureRow name="Low end of the range" f={v.billForecast.low} /><FigureRow name="High end of the range" f={v.billForecast.high} /></ul>
        <p className="text-xs text-subtle">A forecast is a prediction from this month so far. It is never added to the history above.</p>
      </Panel>

      <Panel title="Running cost of the computers (last seven days)">
        {v.devices ? <ul className="divide-y divide-border">{(["workstation", "server"] as const).map((k) => <li key={k} className="py-2"><h3 className="text-sm font-medium capitalize">{k} <span className="text-xs font-normal text-subtle">({v.devices![k].basis === "measured" ? (v.demo ? "demo wall-meter readings" : "measured at the wall") : v.devices![k].basis === "estimate" ? (v.demo ? "estimated from demo assumptions" : "estimated from your own assumptions") : "no figure"})</span></h3><ul><FigureRow name="Energy" f={v.devices![k].kwh} /><FigureRow name="Cost" f={v.devices![k].cost} /></ul><p className="text-xs text-subtle">{v.demo ? "Uses demonstration readings, assumptions and prices." : v.devices![k].note}</p></li>)}</ul> : <p className="text-sm text-muted">Not configured. Map a wall-meter entity or add power assumptions to your energy file. CPU and GPU power is never used for cost.</p>}
      </Panel>

      <Panel title="Recommended times in detail (advice only)">
        {v.recommendations.length === 0 ? <p className="text-sm text-muted">Enter a tariff to see the cheapest times for charging and heavy jobs.</p> : (
          <ul className="divide-y divide-border">{v.recommendations.map((r) => (
            <li key={r.id} className="py-2"><div className="flex items-baseline justify-between gap-2"><span className="text-sm">{r.name}</span><LabelChip label="forecast" /></div>
              <p className="text-sm text-muted">{"unavailable" in r ? `Unavailable: ${r.reason}` : r.explanation}</p>
              <details className="text-xs text-subtle"><summary className="cursor-pointer">Assumptions</summary><ul className="ml-4 list-disc">{r.assumptions.map((a) => <li key={a}>{a}</li>)}</ul></details></li>
          ))}</ul>
        )}
        {v.cheapest.ok && <p className="mt-2 text-xs text-subtle"><LabelChip label="forecast" /> Cheapest upcoming half hours: {v.cheapest.slots.map((s) => `${new Date(s.startMs).toLocaleTimeString("en-GB", { timeZone: "Europe/London", hour: "2-digit", minute: "2-digit" })} at ${s.pencePerKwh}p`).join(", ")}.</p>}
      </Panel>

      <Panel title="Unusual use" extra={v.unusual ? <LabelChip label="estimate" /> : null}>
        {v.unusual === null ? <p className="text-sm text-muted">Needs stored readings.</p> : !v.unusual.available ? <p className="text-sm text-muted">Unavailable: {v.unusual.reason}</p> : v.unusual.anomalies.length === 0 ? <p className="text-sm text-muted">Nothing unusual in the last day, compared with {v.demo ? "earlier demonstration readings" : "your own earlier readings"}.</p> : <ul className="list-disc pl-5 text-sm">{v.unusual.anomalies.slice(0, 5).map((a) => <li key={a.startMs}>{a.explanation}</li>)}</ul>}
        {v.unusual && <details className="text-xs text-subtle"><summary className="cursor-pointer">How this was worked out</summary><p className="mt-1">{v.unusual.method}</p><ul className="ml-4 list-disc">{v.unusual.assumptions.map((a) => <li key={a}>{a}</li>)}</ul></details>}
      </Panel>

      <Panel title="Home battery: what if?">
        <p className="text-sm text-muted">{v.battery.note}</p>
        <form className="my-2 flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); onScenario(kwh, cost); }} aria-label="Battery what-if">
          <label className="text-xs text-muted">Capacity (kWh)<input inputMode="decimal" value={kwh} onChange={(e) => setKwh(e.target.value)} className="ml-1 w-20 rounded border border-border bg-transparent px-1 py-0.5 text-sm" /></label>
          <label className="text-xs text-muted">Installed cost (£)<input inputMode="decimal" value={cost} onChange={(e) => setCost(e.target.value)} className="ml-1 w-24 rounded border border-border bg-transparent px-1 py-0.5 text-sm" /></label>
          <Button size="sm" variant="secondary" type="submit">Work it out</Button>
          <span className="text-xs text-subtle">Hypothetical: nothing is bought or changed. Your numbers are sent privately and are not saved to your account or configuration.</span>
        </form>
        {scnAt !== null && <p className="text-xs text-subtle" data-testid="scenario-at">Calculated at {new Date(scnAt).toLocaleTimeString("en-GB", { timeZone: "Europe/London", hour: "2-digit", minute: "2-digit" })}. Refreshes of this page do not recalculate it; press the button again to update it.</p>}
        {scnError && <p role="alert" className="text-sm text-bad" data-testid="scenario-error">{scnError}</p>}
        {v.battery.scenarios ? <ul className="divide-y divide-border">{v.battery.scenarios.map((s) => <div key={s.mode}><h3 className="pt-2 text-sm font-medium">{s.mode === "solar_only" ? "Store surplus solar only" : "Store surplus solar and cheap grid power"}</h3><FigureRow name="Saving per year" f={s.savedPerYear} /><FigureRow name="Payback" f={s.paybackYears} /></div>)}</ul> : <p className="text-sm text-subtle">Needs half-hourly import and export history.</p>}
      </Panel>
      </>}
    </div>
  );
}

type Mode = "actual" | "demo";
type Example = { preview?: Payload; battery?: EnergyView["battery"]; at?: number; reason?: string };
function example(input: unknown, signal: AbortSignal): Promise<Example> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const worker = new Worker(new URL("./energy/preview.worker.ts", import.meta.url), { type: "module" });
    const close = () => { worker.terminate(); signal.removeEventListener("abort", fail); };
    const fail = () => { close(); reject(new Error("Demo unavailable")); };
    signal.addEventListener("abort", fail, { once: true });
    worker.onerror = fail;
    worker.onmessageerror = fail;
    worker.onmessage = ({ data }) => { close(); resolve(data); };
    worker.postMessage(input);
  });
}
export function EnergyPage({ mode, change }: { mode: Mode; change: (mode: Mode) => void }): ReactNode {
  const session = usePlatformSession();
  const operator = session.role === "operator";
  const localDemo = mode === "demo" && !session.energyDemo;
  // The what-if result from ONE submitted POST. Background refreshes below are always GET and never re-send the inputs.
  // The result is tied to the data mode it was calculated for and to a request generation, so a late or superseded response can never show.
  const [scn, setScn] = useState<{ battery: EnergyView["battery"]; at: number; mode: Mode } | null>(null);
  const scnGen = useRef(0);
  const scnCtl = useRef<AbortController | null>(null);
  const resetScenario = () => { scnGen.current += 1; scnCtl.current?.abort(); scnCtl.current = null; setScn(null); setScnError(null); };
  const [scnError, setScnError] = useState<string | null>(null);
  const [state, setState] = useState<{ s: "loading" } | { s: "failed"; text: string } | { s: "ready"; p: Payload }>({ s: "loading" });
  useEffect(() => {
    if (!operator) return;
    const abort = new AbortController();
    const url = mode === "demo" ? "/api/v1/energy?demo=1" : "/api/v1/energy";
    const load = async () => {
      try {
        let p: Payload | null;
        if (localDemo) {
          p = (await example(null, abort.signal)).preview ?? null;
        } else {
          const response = await fetch(url, { credentials: "same-origin", headers: { "x-mc-request": "1" }, signal: abort.signal });
          if (!response.ok) throw new Error("The energy view could not be read.");
          p = asPayload(await response.json());
        }
        if (abort.signal.aborted) return;
        if (!p || p.view.demo !== (mode === "demo")) {
          setState({ s: "failed", text: "The readings did not match the selected data mode." });
          return;
        }
        setState({ s: "ready", p });
      } catch {
        if (!abort.signal.aborted) setState((old) => old.s === "ready" ? old : { s: "failed", text: mode === "demo" ? "The demonstration could not be loaded." : "The energy view could not be read." });
      }
    };
    void load();
    if (localDemo) return () => abort.abort();
    const t = setInterval(() => void load(), 30_000);
    return () => { abort.abort(); clearInterval(t); };
  }, [operator, mode, localDemo]);
  // Leaving the mode, or losing operator access, drops any result and cancels any request still on its way.
  useEffect(() => { resetScenario(); return () => { scnGen.current += 1; scnCtl.current?.abort(); }
  }, [mode, operator]);
  // One calculation is one POST. The result is kept here; nothing re-sends it.
  const submitScenario = (k: string, c: string) => {
    resetScenario(); // supersedes anything pending; a late answer to an earlier submission is ignored
    if (k.trim() === "" && c.trim() === "") return;
    const gen = scnGen.current, ctl = new AbortController(), forMode = mode;
    scnCtl.current = ctl;
    const live = () => scnGen.current === gen && !ctl.signal.aborted;
    const body = { batteryKwh: k.trim() === "" ? null : Number(k), ...(c.trim() === "" ? {} : { batteryCostGbp: Number(c) }) };
    if (localDemo) {
      void example(body, ctl.signal).then(({ battery, at, reason }) => {
        if (!live()) return;
        if (battery && at) setScn({ battery, at, mode: forMode });
        else setScnError(reason ?? "The demonstration calculation failed.");
      }).catch(() => { if (live()) setScnError("The demonstration calculation failed."); });
      return;
    }
    void fetch(forMode === "demo" ? "/api/v1/energy?demo=1" : "/api/v1/energy", { credentials: "same-origin", method: "POST", headers: { "x-mc-request": "1", "content-type": "application/json" }, body: JSON.stringify(body), signal: ctl.signal })
      .then(async (r) => {
        if (r.status === 400) { const j = (await r.json().catch(() => null)) as { reason?: string } | null; if (live()) setScnError(j?.reason ?? "Those battery numbers were refused."); return; }
        if (!r.ok) { if (live()) setScnError("The what-if could not be worked out."); return; }
        const p = asPayload(await r.json());
        if (!live()) return;
        if (p && p.view.demo === (forMode === "demo")) setScn({ battery: p.view.battery, at: Date.now(), mode: forMode }); else setScnError("The what-if was not in the expected shape.");
      })
      .catch(() => { if (live()) setScnError("The what-if could not be worked out."); });
  };
  return (
    <div className="space-y-4">
      <PageIntro kicker="Home" title="Energy" lede="What the house, the solar and the computers use and cost, in plain figures. Every number says whether it was measured, estimated or forecast." />
      {!operator ? <Panel title="Energy"><p className="text-sm text-muted">Only the operator can see energy.</p></Panel>
        : state.s === "loading" ? <p role="status" className="text-sm text-muted">{mode === "demo" ? "Preparing invented demonstration readings…" : "Reading energy data…"}</p>
        : state.s === "failed" ? <Panel title="Energy"><p className="text-sm text-bad">{state.text}</p></Panel>
        : <DemoLabels.Provider value={state.p.view.demo}>
            <Body p={scn && scn.mode === mode ? { ...state.p, view: { ...state.p.view, battery: scn.battery } } : state.p} scnAt={scn && scn.mode === mode ? scn.at : null} onDemo={() => change("demo")} onReal={() => change("actual")} scnError={scnError} onScenario={submitScenario} />
          </DemoLabels.Provider>}
    </div>
  );
}
