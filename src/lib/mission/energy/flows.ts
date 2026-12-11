/**
 * Energy flows and costs for a period: consumption, import and export, solar generation and use, export revenue, EV
 * charging cost, and workstation and server running cost. Pure.
 *
 * Only complete half-hour slots are used; incomplete slots are left out and counted, never filled in. Energy read from a
 * meter or sensor is "measured". A cost is "estimate" (it rests on the tariff). A figure derived from other readings under
 * an assumption (house use, solar self-use) is "estimate" and says what it assumed. CPU and GPU power is "component
 * telemetry": it is not what the wall socket supplies and is never presented as running cost of the machine.
 */
import { figure, round, unavailable, type Figure } from "./types.ts";
import type { Slot } from "./intervals.ts";
import { costOf, type Tariff } from "./tariff.ts";
import { dayInfo, londonDate, addDays, HALF_HOUR_MS } from "./time.ts";

export type FlowInput = {
  from: number;
  to: number;
  tariff: Tariff | null;
  gridImport?: Slot[];
  gridExport?: Slot[];
  solar?: Slot[];
  ev?: Slot[];
  workstation?: Slot[];
  server?: Slot[];
  cpu?: Slot[];
  gpu?: Slot[];
  /** Set false only when the owner has no solar. Then generation is zero rather than unknown. */
  hasSolar?: boolean;
};

type Totals = { kwh: number; used: number; expected: number; missing: number };
const inRange = (s: Slot, from: number, to: number) => s.start >= from && s.start + HALF_HOUR_MS <= to;
function total(series: Slot[] | undefined, from: number, to: number): Totals | null {
  if (!series) return null;
  const inside = series.filter((s) => inRange(s, from, to));
  const used = inside.filter((s) => s.complete && s.kwh !== null);
  return { kwh: used.reduce((a, s) => a + (s.kwh as number), 0), used: used.length, expected: Math.max(inside.length, Math.floor((to - from) / HALF_HOUR_MS)), missing: 0 };
}
const completeness = (t: Totals) => `${t.used} of ${t.expected} half-hour slots had complete readings${t.used < t.expected ? "; the rest are left out, not estimated" : ""}`;
const NONE = "No readings are configured for it.";
const EMPTY = "There are no complete readings in this period.";

function measured(series: Slot[] | undefined, from: number, to: number, label: "measured" | "component_telemetry", what: string, method: string, extra: string[] = []): Figure {
  const t = total(series, from, to);
  if (!t) return unavailable(label, NONE, method);
  if (t.used === 0) return unavailable(label, EMPTY, method);
  return figure(label, round(t.kwh, 3), "kWh", method, [completeness(t), ...extra], null);
}

/** The cost in pence of a series' energy at the tariff's import rate, slot by slot. */
function slotCost(series: Slot[] | undefined, from: number, to: number, tariff: Tariff | null, side: "import" | "export"): { pence: number; slots: number; unpriced: number; incomplete: number } | null {
  const schedule = tariff ? (side === "import" ? tariff.import : tariff.export) : undefined;
  if (!series || !schedule) return null;
  let pence = 0, slots = 0, unpriced = 0;
  for (const s of series) {
    if (!inRange(s, from, to) || !s.complete || s.kwh === null) continue;
    const c = costOf(schedule, s.start, s.end, s.kwh);
    if (c === null) { unpriced += 1; continue; }
    pence += c;
    slots += 1;
  }
  const incomplete = Math.max(0, Math.floor((to - from) / HALF_HOUR_MS) - slots - unpriced);
  return { pence, slots, unpriced, incomplete };
}

/** Calendar days (London) touched by the period, for the standing charge. */
export function londonDaysIn(from: number, to: number): number {
  if (!(to > from)) return 0;
  let date = londonDate(from);
  let n = 0;
  while (dayInfo(date).startMs < to) { n += 1; date = addDays(date, 1); if (n > 400) break; }
  return n;
}

export type FlowSummary = {
  from: number; to: number;
  importKwh: Figure; exportKwh: Figure; solarKwh: Figure;
  importCost: Figure; standingCharge: Figure; exportRevenue: Figure; netCost: Figure;
  houseKwh: Figure; solarUsedKwh: Figure; solarSelfUsePct: Figure;
  evKwh: Figure; evCost: Figure; evAverageRate: Figure;
  workstationKwh: Figure; workstationCost: Figure; serverKwh: Figure; serverCost: Figure;
  cpuKwh: Figure; gpuKwh: Figure;
};

export function summariseFlows(i: FlowInput): FlowSummary {
  const { from, to, tariff } = i;
  const solarSeries = i.hasSolar === false ? undefined : i.solar;
  const importKwh = measured(i.gridImport, from, to, "measured", "grid import", "Summed the grid import energy in each complete half-hour slot.");
  const exportKwh = measured(i.gridExport, from, to, "measured", "grid export", "Summed the grid export energy in each complete half-hour slot.");
  const solarKwh: Figure = i.hasSolar === false ? figure("measured", 0, "kWh", "The owner has said there is no solar.", ["No solar generation is configured."]) : measured(i.solar, from, to, "measured", "solar", "Summed the solar generation energy in each complete half-hour slot.");

  const priceNote = (c: { slots: number; unpriced: number; incomplete: number }) => `${c.slots} slots priced${c.unpriced ? `; ${c.unpriced} slots had no known rate and are left out` : ""}${c.incomplete ? `; ${c.incomplete} slots were missing or incomplete and are left out` : ""}`;
  const imp = slotCost(i.gridImport, from, to, tariff, "import");
  const importCost: Figure = !tariff ? unavailable("estimate", "No tariff has been entered.", "Import energy times the rate in force in each half hour.")
    : !imp ? unavailable("estimate", NONE, "Import energy times the rate in force in each half hour.")
    : imp.slots === 0 ? unavailable("estimate", "No half hour had both complete readings and a known rate.", "Import energy times the rate in force in each half hour.")
    : figure("estimate", round(imp.pence / 100, 2), "GBP", "Each half hour's grid import kWh multiplied by the import rate at that time, added up.", [priceNote(imp), "Uses your tariff as entered, including VAT if you entered it that way."]);

  const days = londonDaysIn(from, to);
  const standingCharge: Figure = !tariff ? unavailable("estimate", "No tariff has been entered.", "Standing charge per day times days.")
    : figure("estimate", round((tariff.standingChargePencePerDay * days) / 100, 2), "GBP", "Your standing charge per day multiplied by the London calendar days in the period.", [`${days} day${days === 1 ? "" : "s"} at ${tariff.standingChargePencePerDay}p a day`]);

  const exp = slotCost(i.gridExport, from, to, tariff, "export");
  const exportRevenue: Figure = !tariff?.export ? unavailable("estimate", "No export rate has been entered.", "Export energy times the export rate in each half hour.")
    : !exp ? unavailable("estimate", NONE, "Export energy times the export rate in each half hour.")
    : exp.unpriced > 0 ? unavailable("estimate", `${exp.unpriced} half hours had no known export rate, so the revenue cannot be stated (${exp.slots} slots could be priced, ${exp.incomplete} were missing or incomplete).`, "Export energy times the export rate in each half hour.")
    : exp.slots === 0 ? unavailable("estimate", "No half hour had both complete export readings and a known rate.", "Export energy times the export rate in each half hour.")
    : figure("estimate", round(exp.pence / 100, 2), "GBP", "Each half hour's grid export kWh multiplied by the export rate at that time, added up.", [priceNote(exp), "Assumes your supplier pays this rate for every exported kWh."]);

  const netCost: Figure = importCost.available && standingCharge.available
    ? figure("estimate", round(importCost.value + standingCharge.value - (exportRevenue.available ? exportRevenue.value : 0), 2), "GBP", "Import cost plus standing charge, less export revenue.", [...(exportRevenue.available ? [] : ["No export revenue is included because it is unavailable."]), ...importCost.assumptions])
    : unavailable("estimate", importCost.available ? "The standing charge is unavailable." : (importCost as { reason: string }).reason, "Import cost plus standing charge, less export revenue.");

  // House use needs import, export and solar for the same slots: use = import + solar - export (battery assumed idle).
  const slotsBy = (s?: Slot[]) => new Map((s ?? []).filter((x) => inRange(x, from, to) && x.complete && x.kwh !== null).map((x) => [x.start, x.kwh as number]));
  const mi = slotsBy(i.gridImport), me = slotsBy(i.gridExport), ms = slotsBy(solarSeries);
  const solarKnown = i.hasSolar === false || Boolean(i.solar);
  let houseKwh: Figure;
  let solarUsed: Figure;
  let selfUse: Figure;
  const houseMethod = "Grid import plus solar generation minus grid export, in each half hour where all are complete.";
  if (!i.gridImport || !i.gridExport || !solarKnown) {
    const why = !i.gridImport ? "Grid import is not configured." : !i.gridExport ? "Grid export is not configured." : "Solar generation is not configured (say there is none if that is so).";
    houseKwh = unavailable("estimate", why, houseMethod);
    solarUsed = unavailable("estimate", i.gridExport ? "Solar generation is not configured." : "Grid export is not configured.", "Solar generation minus grid export.");
    selfUse = unavailable("estimate", "Needs solar generation and grid export.", "Solar used in the house divided by solar generated.");
  } else {
    let kwh = 0, n = 0, genKwh = 0, usedKwh = 0;
    for (const [start, imp1] of mi) {
      const e = me.get(start);
      const g = i.hasSolar === false ? 0 : ms.get(start);
      if (e === undefined || g === undefined) continue;
      kwh += imp1 + g - e; usedKwh += Math.max(0, g - e); genKwh += g; n += 1;
    }
    const assumptions = [`${n} half-hour slots had import, export and solar all complete`, "Assumes the home battery (if any) is neither charging nor discharging, and that everything exported came from solar"];
    houseKwh = n === 0 ? unavailable("estimate", EMPTY, houseMethod) : figure("estimate", round(kwh, 3), "kWh", houseMethod, assumptions);
    solarUsed = n === 0 ? unavailable("estimate", EMPTY, "Solar generation minus grid export.") : figure("estimate", round(usedKwh, 3), "kWh", "Solar generation minus grid export, in each half hour, never below zero.", assumptions);
    selfUse = n === 0 || genKwh <= 0 ? unavailable("estimate", genKwh <= 0 && n > 0 ? "There was no solar generation in this period." : EMPTY, "Solar used in the house divided by solar generated.") : figure("estimate", round((usedKwh / genKwh) * 100, 1), "%", "Solar used in the house divided by solar generated.", assumptions);
  }

  const device = (series: Slot[] | undefined, what: string): { kwh: Figure; cost: Figure } => {
    const kwh = measured(series, from, to, "measured", what, `Summed the ${what} energy in each complete half-hour slot.`);
    const c = slotCost(series, from, to, tariff, "import");
    const cost: Figure = !tariff ? unavailable("estimate", "No tariff has been entered.", `The ${what} energy times the import rate in each half hour.`)
      : !c || c.slots === 0 ? unavailable("estimate", !series ? NONE : "No half hour had both complete readings and a known rate.", `The ${what} energy times the import rate in each half hour.`)
      : figure("estimate", round(c.pence / 100, 2), "GBP", `Each half hour's ${what} kWh multiplied by the import rate at that time, added up.`, [priceNote(c), "Uses the import rate; it ignores whether the energy came from solar or the battery."]);
    return { kwh, cost };
  };
  const ev = device(i.ev, "EV charger");
  const evAverageRate: Figure = ev.cost.available && ev.kwh.available && ev.kwh.value > 0 ? figure("estimate", round((ev.cost.value * 100) / ev.kwh.value, 2), "p/kWh", "EV charging cost divided by EV charging energy.", ev.cost.assumptions) : unavailable("estimate", ev.kwh.available && ev.kwh.value <= 0 ? "No charging happened in this period." : "Needs EV energy and a tariff.", "EV charging cost divided by EV charging energy.");
  const ws = device(i.workstation, "workstation (wall meter)");
  const sv = device(i.server, "server (wall meter)");
  const part = (series: Slot[] | undefined, name: string): Figure => measured(series, from, to, "component_telemetry", name, `Summed the ${name} power reports over each complete half hour.`, [`This is the ${name} part's own power report. It is NOT what the wall socket supplies: it leaves out the power supply's losses, the motherboard, drives, fans and anything else in the machine.`]);

  return { from, to, importKwh, exportKwh, solarKwh, importCost, standingCharge, exportRevenue, netCost, houseKwh, solarUsedKwh: solarUsed, solarSelfUsePct: selfUse, evKwh: ev.kwh, evCost: ev.cost, evAverageRate, workstationKwh: ws.kwh, workstationCost: ws.cost, serverKwh: sv.kwh, serverCost: sv.cost, cpuKwh: part(i.cpu, "CPU"), gpuKwh: part(i.gpu, "GPU") };
}
