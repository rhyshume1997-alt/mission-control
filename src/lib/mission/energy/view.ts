/**
 * The energy view the /energy page shows and the summary Ozo is allowed to quote. Pure.
 *
 * It takes what is known (current readings, optional half-hourly history, a tariff) and says what can honestly be said.
 * Missing inputs make a figure unavailable with the reason. A demonstration view is marked as such everywhere and
 * produces no facts about the real home.
 */
import { figure, unavailable, round, type Figure, type Label } from "./types.ts";
import type { Slot } from "./intervals.ts";
import { summariseFlows, type FlowSummary } from "./flows.ts";
import { recommend, upcomingCheapest, type Job, type Recommendation } from "./windows.ts";
import { detectUnusual } from "./unusual.ts";
import { estimateMonthlyBill, forecastMonthlyBill, type DayCost } from "./bill.ts";
import { deviceRunningCost, type DeviceCost } from "./analysis.ts";
import { buildRecommendations, type RecSet } from "./recommendations.ts";
import type { DeviceAssumption } from "./config-file.ts";
import { DEFAULT_BATTERY, simulateBattery, type BatteryResult, type BatterySpec } from "./battery.ts";
import type { Tariff } from "./tariff.ts";
import { FRESH_LIMIT_MS } from "../integrations/home.ts";
import { rateAt, costOf } from "./tariff.ts";
import { addDays, dayInfo, HALF_HOUR_MS, HOUR_MS, londonDate, londonParts, monthBounds } from "./time.ts";

export type EnergySource = "none" | "home_assistant" | "demo";
/** Per-sensor liveness times (Home Assistant's last_reported when present, else last_updated). readAt is the newest of them (each reading is judged on its own time). */
export type SensorTimes = Partial<Record<"gridW" | "solarW" | "batteryW" | "evW" | "workstationW" | "serverW", number | null>>;
export type NowReadings = { readAt: number | null; updatedAt?: SensorTimes; /** Configuration evidence that a battery exists (its power entity is set up), independent of whether it can be read now. */ batteryConfigured?: boolean; /** Why a configured sensor's value was withheld upstream (stale, unavailable, wrong unit), so the answer can say so. */ withheld?: Partial<Record<keyof SensorTimes, string>>; /** When the CPU and GPU figures were taken, if different from readAt. */ telemetryReadAt?: number | null; gridW?: number | null; solarW?: number | null; batteryW?: number | null; batterySocPct?: number | null; evW?: number | null; workstationW?: number | null; serverW?: number | null; cpuW?: number | null; gpuW?: number | null };
export type History = { import?: Slot[]; export?: Slot[]; solar?: Slot[]; ev?: Slot[]; workstation?: Slot[]; server?: Slot[] };
export type EnergyInput = { now: number; source: EnergySource; readings: NowReadings; tariff: Tariff | null; history?: History; hasSolar?: boolean; batteryInstalled?: boolean; batteryScenario?: BatterySpec; devices?: { workstation?: DeviceAssumption; server?: DeviceAssumption }; /** "from your tariff file" or "from your Home Assistant tariff entry": where the prices came from, for the advice text. */ tariffSourceText?: string; failure?: string | null };
/** The same limit Home Assistant readings are held to (power is the strictest kind). Applied to each reading on its own source time. */
export const POWER_FRESH_MS = FRESH_LIMIT_MS.power;

export type NodeId = "solar" | "grid" | "house" | "ev" | "computers" | "battery";
export type Node = { id: NodeId; name: string; watts: Figure; note: string | null; futureBattery?: boolean };
export type Flow = { from: NodeId; to: NodeId; watts: number; label: "measured" | "estimate" };
/** slotsExpected is the number of real half-hour slots elapsed in the bucket's period (so 46 or 50 on a clock-change day), not the number of timestamps present. Each series has its own count of complete slots. */
export type Bucket = { key: string; startMs: number; importKwh: number; exportKwh: number; solarKwh: number; costGbp: number | null; exportRevenueGbp: number | null; importSlots: number; exportSlots: number; solarSlots: number; slotsExpected: number };
export type Charts = { hourly: Bucket[]; daily: Bucket[]; weekly: Bucket[]; monthly: Bucket[] } | null;

export type EnergyView = {
  generatedAt: number;
  /** The end of the latest complete stored half hour: what historical aggregates are as of. Null with no history. */
  dataThrough: number | null;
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
  /** The month as a FORECAST with a range, kept apart from the historical figures above. */
  billForecast: { central: Figure; low: Figure; high: Figure };
  /** Wall-meter power of each computer, when a meter is mapped. */
  wall: { workstation: Figure; server: Figure };
  /** Running cost of each computer over the last seven days: measured at the wall, or an estimate from the owner's assumptions. */
  devices: { workstation: DeviceCost; server: DeviceCost } | null;
  advice: RecSet;
  battery: { installed: boolean; scenarios: BatteryResult[] | null; note: string };
  tariffName: string | null;
  tariffSource: Tariff["source"] | null;
};

/**
 * Is a reading's OWN source time good enough? A measurement can never borrow another measurement's freshness: a missing,
 * null or invalid time means unavailable, not "use the other sensor's time".
 */
export function checkSourceTime(at: unknown, now: number, limitMs: number): { ok: true; at: number } | { ok: false; reason: string } {
  if (at === undefined || at === null) return { ok: false, reason: "No source time was supplied for this reading, so its freshness cannot be judged." };
  if (typeof at !== "number" || !Number.isFinite(at) || at < 0) return { ok: false, reason: "Its source time is not a valid time." };
  if (at > now + 5 * 60_000) return { ok: false, reason: "Its source time is in the future, so the clock cannot be trusted." };
  if (now - at > limitMs) return { ok: false, reason: "The last reading is too old to show as current." };
  return { ok: true, at };
}

const reading = (v: number | null | undefined, label: "measured" | "component_telemetry", what: string, time: ReturnType<typeof checkSourceTime>, source: EnergySource, demoAt: number | null = null, withheld?: string): Figure => {
  const method = `${what} as reported by ${source === "demo" ? "the demonstration data" : "your sensor in Home Assistant"}.`;
  if (v === undefined || v === null || !Number.isFinite(v)) return unavailable(label, withheld ?? "No reading is configured or the sensor did not report a number.", method);
  if (source === "demo") return figure(label, round(v, 0), "W", method, ["Invented demonstration value."], time.ok ? time.at : demoAt);
  if (!time.ok) return unavailable(label, time.reason, method);
  return figure(label, round(v, 0), "W", method, [], time.at);
};

function bucketise(series: { import?: Slot[]; export?: Slot[]; solar?: Slot[] }, tariff: Tariff | null, keyOf: (ms: number) => { key: string; startMs: number }, from: number, to: number): Bucket[] {
  type Acc = Bucket & { impOk: boolean; expOk: boolean; cost: number; rev: number };
  const idx = (l?: Slot[]) => new Map((l ?? []).map((x) => [x.start, x] as const));
  const mi = idx(series.import), me = idx(series.export), ms = idx(series.solar);
  const good = (x?: Slot) => (x && x.complete && x.kwh !== null ? (x.kwh as number) : null);
  const map = new Map<string, Acc>();
  // Walk the real timeline, so a missing slot still counts as expected and a 23- or 25-hour day has 46 or 50.
  for (let t = Math.ceil(from / HALF_HOUR_MS) * HALF_HOUR_MS; t + HALF_HOUR_MS <= to; t += HALF_HOUR_MS) {
    const { key, startMs } = keyOf(t);
    const bk = map.get(key) ?? { key, startMs, importKwh: 0, exportKwh: 0, solarKwh: 0, costGbp: null, exportRevenueGbp: null, importSlots: 0, exportSlots: 0, solarSlots: 0, slotsExpected: 0, impOk: true, expOk: true, cost: 0, rev: 0 };
    bk.slotsExpected += 1;
    const i = good(mi.get(t)), e = good(me.get(t)), so = good(ms.get(t));
    if (i !== null) { bk.importSlots += 1; bk.importKwh += i; if (tariff) { const c = costOf(tariff.import, t, t + HALF_HOUR_MS, i); if (c === null) bk.impOk = false; else bk.cost += c; } }
    if (e !== null) { bk.exportSlots += 1; bk.exportKwh += e; if (tariff?.export) { const c = costOf(tariff.export, t, t + HALF_HOUR_MS, e); if (c === null) bk.expOk = false; else bk.rev += c; } }
    if (so !== null) { bk.solarSlots += 1; bk.solarKwh += so; }
    map.set(key, bk);
  }
  return [...map.values()].filter((x) => x.importSlots + x.exportSlots + x.solarSlots > 0).sort((p, q) => p.startMs - q.startMs).map(({ impOk, expOk, cost, rev, ...x }) => ({
    ...x, importKwh: round(x.importKwh, 3), exportKwh: round(x.exportKwh, 3), solarKwh: round(x.solarKwh, 3),
    costGbp: tariff && impOk && x.importSlots === x.slotsExpected ? round(cost / 100, 4) : null,
    exportRevenueGbp: tariff?.export && expOk && x.exportSlots === x.slotsExpected ? round(rev / 100, 4) : null,
  }));
}

const JOBS: Job[] = [
  { id: "ev", name: "EV charging (example: 7 kW, 20 kWh)", powerKw: 7, energyKwh: 20 },
  { id: "ai", name: "AI processing batch (example: 0.5 kW, 2 kWh)", powerKw: 0.5, energyKwh: 2 },
  { id: "render", name: "Rendering (example: 0.6 kW, 1.8 kWh)", powerKw: 0.6, energyKwh: 1.8 },
];

export function buildEnergyView(i: EnergyInput): EnergyView {
  const { now, source, readings, tariff } = i;
  const demo = source === "demo";
  // Freshness is judged for each reading on its own source time, so one old sensor never blanks the fresh ones.
  const KEYS = ["gridW", "solarW", "batteryW", "evW", "workstationW", "serverW"] as const;
  const timeOf = (key: keyof SensorTimes) => checkSourceTime(readings.updatedAt?.[key], now, POWER_FRESH_MS);
  const freshOf = (key: keyof SensorTimes) => timeOf(key).ok;
  const numeric = (key: (typeof KEYS)[number]) => typeof readings[key] === "number" && Number.isFinite(readings[key] as number);
  const present = KEYS.filter(numeric);
  const usable = present.filter(freshOf);
  const any = present.length > 0;
  const status: EnergyView["status"] = source === "none" ? "not_configured" : demo ? "demo" : !any ? "unavailable" : usable.length > 0 ? "live" : "stale";
  const statusText = status === "not_configured" ? "Not configured. Add Home Assistant energy sensors (see docs/ENERGY.md) and Mission Control will show real readings here."
    : status === "demo" ? "Demonstration preview with invented numbers. It says nothing about your home."
    : status === "unavailable" ? `Home Assistant is configured but gave no usable energy reading${i.failure ? `: ${i.failure}` : "."}`
    : status === "stale" ? "Every reading is too old to call current." : usable.length < present.length ? `Live readings from Home Assistant. ${present.length - usable.length} of ${present.length} readings are too old and are not shown.` : Object.keys(readings.withheld ?? {}).length ? `Live readings from Home Assistant. Some readings are withheld (${Object.values(readings.withheld ?? {}).join("; ")}).` : "Live readings from Home Assistant.";

  const rd = (v: number | null | undefined, what: string, key: keyof SensorTimes) => reading(v, "measured", what, timeOf(key), source, readings.readAt, readings.withheld?.[key]);
  const grid = rd(readings.gridW, "Grid power (positive is importing, negative is exporting)", "gridW");
  const solar = rd(readings.solarW, "Solar generation", "solarW");
  const batW = rd(readings.batteryW, "Battery power (positive is discharging into the house, negative is charging)", "batteryW");
  const ev = rd(readings.evW, "EV charger power", "evW");
  const ws = rd(readings.workstationW, "Workstation power at the wall", "workstationW");
  const sv = rd(readings.serverW, "Server power at the wall", "serverW");
  const num = (f: Figure) => (f.available ? f.value : null);
  const g = num(grid), s = num(solar), b = num(batW);
  // Installed comes from configuration, never from whether a reading is available now.
  const batteryInstalled = i.batteryInstalled === true || readings.batteryConfigured === true;
  const batteryReadable = !batteryInstalled || b !== null;
  const houseKnown = g !== null && (s !== null || i.hasSolar === false) && batteryReadable;
  const houseW = houseKnown ? Math.max(0, g + (s ?? 0) + (b ?? 0)) : null;
  const house: Figure = houseW === null ? unavailable("estimate", g === null ? "Grid power is not available." : !batteryReadable ? `Battery power is not available, so the house load cannot be worked out. ${(batW as { reason: string }).reason}` : "Solar power is not available (say there is none if that is so).", "Grid power plus solar generation (adjusted for battery power when known).")
    : figure("estimate", round(houseW, 0), "W", "Grid power plus solar generation plus battery power (positive is discharging into the house).", ["Assumes grid power is positive when importing", "Battery power is positive when discharging into the house and negative when charging", "Includes everything in the home, such as the EV charger and computers"], readings.readAt);
  const computersW = [num(ws), num(sv)].filter((x): x is number => x !== null);
  const computers: Figure = computersW.length ? figure("measured", round(computersW.reduce((a, c) => a + c, 0), 0), "W", "Wall-meter power of the metered computers.", [`${computersW.length} wall meter${computersW.length === 1 ? "" : "s"} configured`], readings.readAt) : unavailable("measured", "No wall meter is configured for the computers. CPU and GPU power below is not a substitute.", "Wall-meter power of the metered computers.");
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

  // CPU and GPU telemetry has its own source time. Home Assistant's reading time never makes it fresh.
  const tTime = checkSourceTime(readings.telemetryReadAt ?? null, now, POWER_FRESH_MS);
  const telemetry = { cpu: reading(readings.cpuW, "component_telemetry", "CPU package power", tTime, source, readings.readAt), gpu: reading(readings.gpuW, "component_telemetry", "GPU power", tTime, source, readings.readAt), note: "CPU and GPU power is the part's own report. It is not what the machine draws from the wall and must not be used as its running cost." };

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
    const cap = Math.floor(now / HALF_HOUR_MS) * HALF_HOUR_MS;
    const memo = <T,>(f: (d: string) => T) => { const m = new Map<string, T>(); return (ms: number): T => { const d = londonDate(ms); if (!m.has(d)) m.set(d, f(d)); return m.get(d) as T; }; };
    const hour = (ms: number) => { const st = Math.floor(ms / HOUR_MS) * HOUR_MS; return { key: String(st), startMs: st }; };
    const day = memo((d) => ({ key: d, startMs: dayInfo(d).startMs }));
    const week = memo((d) => { const p = londonParts(dayInfo(d).startMs); const w = addDays(d, -p.weekday); return { key: w, startMs: dayInfo(w).startMs }; });
    const month = memo((d) => { const mb = monthBounds(dayInfo(d).startMs); return { key: mb.date.slice(0, 7), startMs: mb.startMs }; });
    const series = { import: h.import, export: h.export, solar: h.solar };
    const w0 = addDays(today.date, -55);
    const weekFrom = dayInfo(addDays(w0, -londonParts(dayInfo(w0).startMs).weekday)).startMs;
    const monthFrom = monthBounds(dayInfo(addDays(today.date, -180)).startMs).startMs;
    charts = {
      hourly: bucketise(series, tariff, hour, Math.floor((now - 24 * HOUR_MS) / HOUR_MS) * HOUR_MS, cap),
      daily: bucketise(series, tariff, day, dayInfo(addDays(today.date, -13)).startMs, cap),
      weekly: bucketise(series, tariff, week, weekFrom, cap),
      monthly: bucketise(series, tariff, month, monthFrom, cap),
    };
    // An hour counts only when both of its half-hour slots are complete.
    const hourly = new Map<number, { kwh: number; n: number }>();
    for (const x of h.import ?? []) if (x.complete && x.kwh !== null) { const k = Math.floor(x.start / HOUR_MS) * HOUR_MS; const e = hourly.get(k) ?? { kwh: 0, n: 0 }; e.kwh += x.kwh; e.n += 1; hourly.set(k, e); }
    const hrs = [...hourly.entries()].filter(([, e]) => e.n === 2).map(([startMs, e]) => ({ startMs, kwh: e.kwh })).sort((p, q) => p.startMs - q.startMs);
    const split = now - 24 * HOUR_MS;
    unusual = detectUnusual(hrs.filter((x) => x.startMs < split), hrs.filter((x) => x.startMs >= split), demo ? "hourly grid import from demonstration readings (hours with both half-hour readings)" : "hourly grid import from the stored readings (hours with both half-hour readings)");
    // Only days with a complete, priced import record enter the projection. Export revenue is used only when it can be stated for the day.
    const useExport = Boolean(tariff?.export && h.export);
    for (const bkt of bucketise(series, tariff, day, monthBounds(now).startMs, Math.min(cap, today.startMs))) {
      if (bkt.importSlots !== bkt.slotsExpected || bkt.costGbp === null) continue;
      if (useExport && bkt.exportRevenueGbp === null) continue;
      dayCosts.push({ date: bkt.key, importPence: bkt.costGbp * 100, exportPence: useExport ? (bkt.exportRevenueGbp as number) * 100 : null });
    }
  }
  const billed = estimateMonthlyBill(tariff, dayCosts, now);
  const bill = { estimate: billed.bill, soFar: billed.soFar };
  const scenarioSpec: BatterySpec = i.batteryScenario ?? DEFAULT_BATTERY;
  const scenarios = h?.import && h.export ? (["solar_only", "solar_and_cheap_grid"] as const).map((m) => simulateBattery(scenarioSpec, m, tariff, h.import!, h.export!)) : null;
  const billForecast = forecastMonthlyBill(tariff, dayCosts, now);
  const advice = buildRecommendations(tariff, now, undefined, undefined, i.tariffSourceText);
  const devices = tariff || i.devices ? { workstation: deviceRunningCost("workstation", sevenFrom, todayTo > sevenFrom ? todayTo : today.endMs, tariff, last7 ? { kwh: last7.workstationKwh, cost: last7.workstationCost } : null, i.devices?.workstation), server: deviceRunningCost("server", sevenFrom, todayTo > sevenFrom ? todayTo : today.endMs, tariff, last7 ? { kwh: last7.serverKwh, cost: last7.serverCost } : null, i.devices?.server) } : null;
  const recs = !tariff ? [] : JOBS.map((j) => recommend(j, tariff, now));

  return {
    generatedAt: now, dataThrough: (h?.import ?? []).reduce<number | null>((m, x) => (x.complete && x.kwh !== null && (m === null || x.end > m) ? x.end : m), null), status, statusText, demo, readAt: readings.readAt, nodes, flows, telemetry, today: todaySum, last7, charts,
    historyNote: hasHistory ? null : "No energy history is stored yet. Home Assistant is read for current values only, so history, costs and the monthly bill appear when half-hourly readings are available.",
    cheapest: upcomingCheapest(tariff, now), recommendations: recs, unusual, bill, billForecast, wall: { workstation: ws, server: sv }, devices, advice,
    battery: { installed: batteryInstalled, scenarios, note: demo ? "These scenarios use invented demonstration history." : batteryInstalled ? "A battery is configured. The scenarios below compare a different size." : "No battery is installed. These are illustrative scenarios built from your own history, not quotes." },
    tariffName: tariff?.name ?? null, tariffSource: tariff?.source ?? null,
  };
}

export type OzoFact = { text: string; label: Label; asOf: number | null; period: string; method: string; assumptions: string[] };
export type OzoSummary = { facts: OzoFact[]; unavailable: { name: string; reason: string }[]; freshness: { status: EnergyView["status"]; readAt: number | null; ageSeconds: number | null }; notice: string };

/**
 * The only thing Ozo may be given about energy. It is a projection: a demonstration view yields no facts, and the view itself
 * (nodes, charts, demo figures) never crosses this boundary. Each fact carries its label, method, assumptions and the period or
 * time it describes; anything unavailable is listed with its reason so Ozo says "I don't have that" instead of guessing.
 */
export function energySummaryForOzo(v: EnergyView): OzoSummary {
  const freshness = { status: v.status, readAt: v.readAt, ageSeconds: v.readAt === null ? null : Math.max(0, Math.round((v.generatedAt - v.readAt) / 1000)) };
  if (v.demo) return { facts: [], unavailable: [], freshness, notice: "This is demonstration data with invented numbers. Say that there are no real energy readings; do not quote the demonstration figures as facts." };
  if (v.status === "not_configured") return { facts: [], unavailable: [{ name: "All energy data", reason: "Energy is not configured." }], freshness, notice: "Energy is not configured, so there are no energy facts to give." };
  const facts: OzoFact[] = [];
  const missing: { name: string; reason: string }[] = [];
  const put = (name: string, x: Figure | null | undefined, period: string, text: (x: Extract<Figure, { available: true }>) => string) => {
    if (!x) { missing.push({ name, reason: "There is no stored history." }); return; }
    if (x.available) facts.push({ text: text(x), label: x.label, asOf: x.asOf ?? (period.startsWith("now") ? v.generatedAt : v.dataThrough), period, method: x.method, assumptions: x.assumptions });
    else missing.push({ name, reason: x.reason });
  };
  for (const n of v.nodes) {
    if (n.futureBattery) continue;
    put(n.name, n.watts, "now (latest reading)", (x) => `${n.name}: ${x.value} W${n.note ? ` (${n.note.toLowerCase()})` : ""}`);
  }
  put("Import today", v.today?.importKwh, "today so far (London day)", (x) => `Import today: ${x.value} kWh`);
  put("Cost today", v.today?.netCost, "today so far (London day)", (x) => `Cost today: £${x.value.toFixed(2)}`);
  put("Estimated monthly bill", v.bill.estimate, "this calendar month (projected)", (x) => `Estimated monthly bill: £${x.value.toFixed(2)}`);
  const headline = v.advice.lines.find((l) => l.id === "cheapest");
  if (headline && headline.startMs !== null) facts.push({ text: headline.text, label: "forecast", asOf: v.generatedAt, period: "the next 24 hours", method: "Cheapest contiguous stretch in your tariff file; advice only.", assumptions: headline.assumptions });
  const best = v.recommendations.find((r) => r.id === "ev");
  if (best && !("unavailable" in best) && best.window) facts.push({ text: best.explanation, label: "forecast", asOf: v.generatedAt, period: "the next 24 hours", method: best.method, assumptions: best.assumptions });
  return { facts, unavailable: missing, freshness, notice: v.status === "stale" ? "The readings are stale; say so and give their age." : "Quote the label (measured, estimate, forecast) with each figure and the period it covers. Do not control devices or advise purchases." };
}
