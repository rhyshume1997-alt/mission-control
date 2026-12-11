/**
 * The energy view the /energy page shows and the summary Ozo is allowed to quote. Pure.
 *
 * It takes what is known (current readings, optional half-hourly history, a tariff) and says what can honestly be said.
 * Missing inputs make a figure unavailable with the reason. A demonstration view is marked as such everywhere and
 * produces no facts about the real home.
 */
import { figure, unavailable, round, type Figure } from "./types.ts";
import type { Slot } from "./intervals.ts";
import { summariseFlows, type FlowSummary } from "./flows.ts";
import { recommend, upcomingCheapest, type Job, type Recommendation } from "./windows.ts";
import { detectUnusual } from "./unusual.ts";
import { estimateMonthlyBill, type DayCost } from "./bill.ts";
import { simulateBattery, type BatteryResult, type BatterySpec } from "./battery.ts";
import type { Tariff } from "./tariff.ts";
import { rateAt, costOf } from "./tariff.ts";
import { addDays, dayInfo, HALF_HOUR_MS, HOUR_MS, londonDate, londonParts, monthBounds } from "./time.ts";

export type EnergySource = "none" | "home_assistant" | "demo";
export type NowReadings = { readAt: number | null; gridW?: number | null; solarW?: number | null; batteryW?: number | null; batterySocPct?: number | null; evW?: number | null; workstationW?: number | null; serverW?: number | null; cpuW?: number | null; gpuW?: number | null };
export type History = { import?: Slot[]; export?: Slot[]; solar?: Slot[]; ev?: Slot[]; workstation?: Slot[]; server?: Slot[] };
export type EnergyInput = { now: number; source: EnergySource; readings: NowReadings; tariff: Tariff | null; history?: History; hasSolar?: boolean; batteryInstalled?: boolean; batteryScenario?: BatterySpec; failure?: string | null };
export const FRESH_MS = 10 * 60_000;

export type NodeId = "solar" | "grid" | "house" | "ev" | "computers" | "battery";
export type Node = { id: NodeId; name: string; watts: Figure; note: string | null; futureBattery?: boolean };
export type Flow = { from: NodeId; to: NodeId; watts: number; label: "measured" | "estimate" };
export type Bucket = { key: string; startMs: number; importKwh: number; exportKwh: number; solarKwh: number; costGbp: number | null; slotsUsed: number; slotsExpected: number };
export type Charts = { hourly: Bucket[]; daily: Bucket[]; weekly: Bucket[]; monthly: Bucket[] } | null;

export type EnergyView = {
  generatedAt: number;
  status: "not_configured" | "demo" | "unavailable" | "stale" | "live";
  statusText: string;
  demo: boolean;
  readAt: number | null;
  nodes: Node[];
  flows: Flow[];
  telemetry: { cpu: Figure; gpu: Figure; note: string };
  today: FlowSummary | null;
  last7: FlowSummary | null;
  charts: Charts;
  historyNote: string | null;
  cheapest: ReturnType<typeof upcomingCheapest>;
  recommendations: Recommendation[];
  unusual: ReturnType<typeof detectUnusual> | null;
  bill: { estimate: Figure; soFar: Figure };
  battery: { installed: boolean; scenarios: BatteryResult[] | null; note: string };
  tariffName: string | null;
  tariffSource: Tariff["source"] | null;
};

const reading = (v: number | null | undefined, label: "measured" | "component_telemetry", what: string, readAt: number | null, fresh: boolean, source: EnergySource): Figure => {
  const method = `${what} as reported by ${source === "demo" ? "the demonstration data" : "your sensor in Home Assistant"}.`;
  if (v === undefined || v === null || !Number.isFinite(v)) return unavailable(label, "No reading is configured or the sensor did not report a number.", method);
  if (!fresh) return unavailable(label, "The last reading is too old to show as current.", method);
  return figure(label, round(v, 0), "W", method, source === "demo" ? ["Invented demonstration value."] : [], readAt);
};

function bucketise(series: { import?: Slot[]; export?: Slot[]; solar?: Slot[] }, tariff: Tariff | null, keyOf: (ms: number) => { key: string; startMs: number }, from: number, to: number): Bucket[] {
  const map = new Map<string, Bucket & { priced: boolean }>();
  const all = new Map<number, { imp?: Slot; exp?: Slot; sol?: Slot }>();
  for (const [k, list] of [["imp", series.import], ["exp", series.export], ["sol", series.solar]] as const) for (const s of list ?? []) if (s.start >= from && s.start < to) all.set(s.start, { ...all.get(s.start), [k]: s });
  for (const [start, v] of [...all.entries()].sort((a, b) => a[0] - b[0])) {
    const { key, startMs } = keyOf(start);
    const b = map.get(key) ?? { key, startMs, importKwh: 0, exportKwh: 0, solarKwh: 0, costGbp: null, slotsUsed: 0, slotsExpected: 0, priced: true };
    b.slotsExpected += 1;
    const ok = (s?: Slot) => (s && s.complete && s.kwh !== null ? s.kwh : null);
    const i = ok(v.imp), e = ok(v.exp), so = ok(v.sol);
    if (i !== null || e !== null || so !== null) b.slotsUsed += 1;
    b.importKwh += i ?? 0; b.exportKwh += e ?? 0; b.solarKwh += so ?? 0;
    if (i !== null && tariff) {
      const c = costOf(tariff.import, start, start + HALF_HOUR_MS, i);
      if (c === null) b.priced = false; else b.costGbp = (b.costGbp ?? 0) + c / 100;
    }
    map.set(key, b);
  }
  return [...map.values()].sort((a, b) => a.startMs - b.startMs).map(({ priced, ...b }) => ({ ...b, importKwh: round(b.importKwh, 3), exportKwh: round(b.exportKwh, 3), solarKwh: round(b.solarKwh, 3), costGbp: priced && b.costGbp !== null ? round(b.costGbp, 2) : null }));
}

const JOBS: Job[] = [
  { id: "ev", name: "EV charging (example: 7 kW, 20 kWh)", powerKw: 7, energyKwh: 20 },
  { id: "ai", name: "AI processing batch (example: 0.5 kW, 2 kWh)", powerKw: 0.5, energyKwh: 2 },
  { id: "render", name: "Rendering (example: 0.6 kW, 1.8 kWh)", powerKw: 0.6, energyKwh: 1.8 },
];

export function buildEnergyView(i: EnergyInput): EnergyView {
  const { now, source, readings, tariff } = i;
  const demo = source === "demo";
  const fresh = readings.readAt !== null && now - readings.readAt <= FRESH_MS && readings.readAt <= now + 5 * 60_000;
  const any = [readings.gridW, readings.solarW, readings.batteryW, readings.evW, readings.workstationW, readings.serverW].some((v) => typeof v === "number" && Number.isFinite(v));
  const status: EnergyView["status"] = source === "none" ? "not_configured" : demo ? "demo" : !any ? "unavailable" : fresh ? "live" : "stale";
  const statusText = status === "not_configured" ? "Not configured. Add Home Assistant energy sensors (see docs/ENERGY.md) and Mission Control will show real readings here."
    : status === "demo" ? "Demonstration preview with invented numbers. It says nothing about your home."
    : status === "unavailable" ? `Home Assistant is configured but gave no usable energy reading${i.failure ? `: ${i.failure}` : "."}`
    : status === "stale" ? "The latest reading is too old to call current." : "Live readings from Home Assistant.";

  const rd = (v: number | null | undefined, what: string) => reading(v, "measured", what, readings.readAt, fresh || demo, source);
  const grid = rd(readings.gridW, "Grid power (positive is importing, negative is exporting)");
  const solar = rd(readings.solarW, "Solar generation");
  const batW = rd(readings.batteryW, "Battery power");
  const ev = rd(readings.evW, "EV charger power");
  const ws = rd(readings.workstationW, "Workstation power at the wall");
  const sv = rd(readings.serverW, "Server power at the wall");
  const num = (f: Figure) => (f.available ? f.value : null);
  const g = num(grid), s = num(solar), b = num(batW);
  const houseKnown = g !== null && (s !== null || i.hasSolar === false);
  const houseW = houseKnown ? Math.max(0, g + (s ?? 0) + (b !== null && b < 0 ? -b : 0) - (b !== null && b > 0 ? b : 0)) : null;
  const house: Figure = houseW === null ? unavailable("estimate", g === null ? "Grid power is not available." : "Solar power is not available (say there is none if that is so).", "Grid power plus solar generation (adjusted for battery power when known).")
    : figure("estimate", round(houseW, 0), "W", "Grid power plus solar generation, adjusted for battery power when known.", ["Assumes grid power is positive when importing", "Includes everything in the home, such as the EV charger and computers"], readings.readAt);
  const computersW = [num(ws), num(sv)].filter((x): x is number => x !== null);
  const computers: Figure = computersW.length ? figure("measured", round(computersW.reduce((a, c) => a + c, 0), 0), "W", "Wall-meter power of the metered computers.", [`${computersW.length} wall meter${computersW.length === 1 ? "" : "s"} configured`], readings.readAt) : unavailable("measured", "No wall meter is configured for the computers. CPU and GPU power below is not a substitute.", "Wall-meter power of the metered computers.");
  const batteryInstalled = i.batteryInstalled === true || b !== null;
  const nodes: Node[] = [
    { id: "solar", name: "Solar", watts: solar, note: i.hasSolar === false ? "No solar configured." : null },
    { id: "grid", name: "Grid", watts: grid, note: g !== null ? (g >= 0 ? "Importing" : "Exporting") : null },
    { id: "house", name: "House", watts: house, note: null },
    { id: "ev", name: "EV charger", watts: ev, note: null },
    { id: "computers", name: "Computers", watts: computers, note: null },
    { id: "battery", name: batteryInstalled ? "Battery" : "Battery (not installed)", watts: batteryInstalled ? batW : unavailable("measured", "No battery is installed or configured.", "Battery power."), note: batteryInstalled ? null : "Shown only as a place for a future battery. See the scenario below.", futureBattery: !batteryInstalled },
  ];
  const flows: Flow[] = [];
  if (s !== null && s > 0) flows.push({ from: "solar", to: "house", watts: Math.min(s, houseW ?? s), label: houseW === null ? "measured" : "estimate" });
  if (g !== null && g > 0) flows.push({ from: "grid", to: "house", watts: g, label: "measured" });
  if (g !== null && g < 0) flows.push({ from: "house", to: "grid", watts: -g, label: "measured" });
  const e = num(ev), c = computersW.length ? computersW.reduce((a, x) => a + x, 0) : null;
  if (e !== null && e > 0) flows.push({ from: "house", to: "ev", watts: e, label: "measured" });
  if (c !== null && c > 0) flows.push({ from: "house", to: "computers", watts: c, label: "measured" });
  if (b !== null && b !== 0) flows.push(b > 0 ? { from: "battery", to: "house", watts: b, label: "measured" } : { from: "house", to: "battery", watts: -b, label: "measured" });

  const telemetry = { cpu: reading(readings.cpuW, "component_telemetry", "CPU package power", readings.readAt, true, source), gpu: reading(readings.gpuW, "component_telemetry", "GPU power", readings.readAt, true, source), note: "CPU and GPU power is the part's own report. It is not what the machine draws from the wall and must not be used as its running cost." };

  const h = i.history;
  const hasHistory = Boolean(h && h.import && h.import.length > 0);
  const today = dayInfo(londonDate(now));
  const sevenFrom = dayInfo(addDays(today.date, -6)).startMs;
  const flowsFor = (from: number, to: number) => summariseFlows({ from, to, tariff, gridImport: h?.import, gridExport: h?.export, solar: h?.solar, ev: h?.ev, workstation: h?.workstation, server: h?.server, hasSolar: i.hasSolar });
  const todayTo = Math.min(today.endMs, Math.floor(now / HALF_HOUR_MS) * HALF_HOUR_MS);
  const todaySum = hasHistory && todayTo - today.startMs >= HALF_HOUR_MS ? flowsFor(today.startMs, Math.min(today.endMs, Math.floor(now / HALF_HOUR_MS) * HALF_HOUR_MS)) : null;
  const last7 = hasHistory ? flowsFor(sevenFrom, Math.min(today.endMs, Math.floor(now / HALF_HOUR_MS) * HALF_HOUR_MS)) : null;
  let charts: Charts = null;
  let unusual: EnergyView["unusual"] = null;
  const dayCosts: DayCost[] = [];
  if (hasHistory && h) {
    const from24 = now - 24 * HOUR_MS;
    const hour = (ms: number) => { const st = Math.floor(ms / HOUR_MS) * HOUR_MS; return { key: String(st), startMs: st }; };
    const day = (ms: number) => { const d = londonDate(ms); return { key: d, startMs: dayInfo(d).startMs }; };
    const week = (ms: number) => { const p = londonParts(ms); const d = addDays(p.date, -p.weekday); return { key: d, startMs: dayInfo(d).startMs }; };
    const month = (ms: number) => { const mb = monthBounds(ms); return { key: mb.date.slice(0, 7), startMs: mb.startMs }; };
    const series = { import: h.import, export: h.export, solar: h.solar };
    charts = { hourly: bucketise(series, tariff, hour, from24, now), daily: bucketise(series, tariff, day, dayInfo(addDays(today.date, -13)).startMs, now), weekly: bucketise(series, tariff, week, dayInfo(addDays(today.date, -55)).startMs, now), monthly: bucketise(series, tariff, month, dayInfo(addDays(today.date, -180)).startMs, now) };
    const hourly = new Map<number, number>();
    for (const s of h.import ?? []) if (s.complete && s.kwh !== null) hourly.set(Math.floor(s.start / HOUR_MS) * HOUR_MS, (hourly.get(Math.floor(s.start / HOUR_MS) * HOUR_MS) ?? 0) + s.kwh);
    const hrs = [...hourly.entries()].map(([startMs, kwh]) => ({ startMs, kwh })).sort((a, b) => a.startMs - b.startMs);
    const split = now - 24 * HOUR_MS;
    unusual = detectUnusual(hrs.filter((x) => x.startMs < split), hrs.filter((x) => x.startMs >= split).concat([]), "hourly grid import from the stored readings");
    const monthStart = monthBounds(now).startMs;
    for (const bkt of bucketise(series, tariff, day, monthStart, today.startMs)) if (bkt.slotsUsed === bkt.slotsExpected && bkt.costGbp !== null) dayCosts.push({ date: bkt.key, importPence: bkt.costGbp * 100, exportPence: bkt.exportKwh * (tariff?.export ? (rateAt(tariff.export, bkt.startMs) ?? 0) : 0) });
  }
  const billed = estimateMonthlyBill(tariff, dayCosts, now);
  const bill = { estimate: billed.bill, soFar: billed.soFar };
  const scenarioSpec: BatterySpec = i.batteryScenario ?? { capacityKwh: 5, usableFraction: 0.9, roundTripEfficiency: 0.9, maxPowerKw: 2.5 };
  const scenarios = h?.import && h.export ? (["solar_only", "solar_and_cheap_grid"] as const).map((m) => simulateBattery(scenarioSpec, m, tariff, h.import!, h.export!)) : null;
  const recs = !tariff ? [] : JOBS.map((j) => recommend(j, tariff, now));

  return {
    generatedAt: now, status, statusText, demo, readAt: readings.readAt, nodes, flows, telemetry, today: todaySum, last7, charts,
    historyNote: hasHistory ? null : "No energy history is stored yet. Home Assistant is read for current values only, so history, costs and the monthly bill appear when half-hourly readings are available.",
    cheapest: upcomingCheapest(tariff, now), recommendations: recs, unusual, bill,
    battery: { installed: batteryInstalled, scenarios, note: batteryInstalled ? "A battery is configured. The scenarios below compare a different size." : "No battery is installed. These are illustrative scenarios built from your own history, not quotes." },
    tariffName: tariff?.name ?? null, tariffSource: tariff?.source ?? null,
  };
}

const f = (x: Figure) => (x.available ? `${x.value} ${x.unit}` : null);

/**
 * What Ozo may say about energy. A demonstration view yields no facts. Every fact carries its label and the time of the
 * reading, and anything unavailable is listed so Ozo says "I don't have that" instead of guessing.
 */
export function energySummaryForOzo(v: EnergyView): { facts: { text: string; label: string; asOf: number | null }[]; unavailable: string[]; freshness: { status: EnergyView["status"]; readAt: number | null; ageSeconds: number | null }; notice: string } {
  const freshness = { status: v.status, readAt: v.readAt, ageSeconds: v.readAt === null ? null : Math.max(0, Math.round((v.generatedAt - v.readAt) / 1000)) };
  if (v.demo) return { facts: [], unavailable: [], freshness, notice: "This is demonstration data with invented numbers. Say that there are no real energy readings; do not quote the demonstration figures as facts." };
  if (v.status === "not_configured") return { facts: [], unavailable: ["all energy data"], freshness, notice: "Energy is not configured, so there are no energy facts to give." };
  const facts: { text: string; label: string; asOf: number | null }[] = [];
  const missing: string[] = [];
  for (const n of v.nodes) {
    if (n.futureBattery) continue;
    if (n.watts.available) facts.push({ text: `${n.name}: ${n.watts.value} W${n.note ? ` (${n.note.toLowerCase()})` : ""}`, label: n.watts.label, asOf: n.watts.asOf });
    else missing.push(`${n.name}: ${n.watts.reason}`);
  }
  for (const [name, x] of [["Import today", v.today?.importKwh], ["Cost today", v.today?.netCost], ["Estimated monthly bill", v.bill.estimate]] as const) {
    if (!x) { missing.push(`${name}: no history`); continue; }
    const t = f(x);
    if (t) facts.push({ text: `${name}: ${x.available && x.unit === "GBP" ? "£" + x.value : t}`, label: x.label, asOf: null }); else missing.push(`${name}: ${(x as { reason: string }).reason}`);
  }
  const best = v.recommendations.find((r) => r.id === "ev" && !("unavailable" in r));
  if (best && !("unavailable" in best) && best.window) facts.push({ text: best.explanation, label: "forecast", asOf: null });
  return { facts, unavailable: missing, freshness, notice: v.status === "stale" ? "The readings are stale; say so and give their age." : "Quote the label (measured, estimate, forecast) with each figure. Do not control devices or advise purchases." };
}
