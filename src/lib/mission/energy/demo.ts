/**
 * A clearly invented week-and-a-bit of half-hourly readings for the demonstration preview and for tests. Nothing here
 * describes a real home or a real tariff. It is deterministic (no randomness) so tests and screenshots repeat.
 */
import type { Slot } from "./intervals.ts";
import { parseTariff, type Tariff } from "./tariff.ts";
import { HALF_HOUR_MS, londonParts } from "./time.ts";

export const DEMO_NOTICE = "DEMONSTRATION: invented readings and an invented tariff. This is not your home.";

export function demoTariff(): Tariff {
  const r = parseTariff({ name: "Demo time-of-use (invented)", source: "supplier_fixture", standingChargePencePerDay: 55, import: { kind: "timeOfUse", bands: [{ from: "00:00", to: "05:00", pencePerKwh: 8 }, { from: "05:00", to: "16:00", pencePerKwh: 28 }, { from: "16:00", to: "19:00", pencePerKwh: 38 }, { from: "19:00", to: "24:00", pencePerKwh: 28 }] }, export: { kind: "flat", pencePerKwh: 12 } });
  if (!r.ok) throw new Error("demo tariff invalid");
  return r.tariff;
}

export type DemoHistory = { import: Slot[]; export: Slot[]; solar: Slot[]; ev: Slot[]; workstation: Slot[] };

/** `days` days of slots ending at the half hour before `now`. */
export function demoHistory(now: number, days = 35): DemoHistory {
  const end = Math.floor(now / HALF_HOUR_MS) * HALF_HOUR_MS;
  const start = end - days * 48 * HALF_HOUR_MS;
  const out: DemoHistory = { import: [], export: [], solar: [], ev: [], workstation: [] };
  for (let t = start; t < end; t += HALF_HOUR_MS) {
    const p = londonParts(t);
    const hour = p.hour + p.minute / 60;
    const dayIndex = Math.floor(t / 86_400_000);
    const sun = hour >= 7 && hour < 18 ? Math.sin(((hour - 7) / 11) * Math.PI) : 0;
    const solar = round3(sun * 0.8 * (0.6 + 0.4 * ((dayIndex % 5) / 4)));
    const evNight = dayIndex % 3 === 0 && hour >= 1 && hour < 4;
    const ev = evNight ? 3.5 : 0;
    const work = p.weekday < 5 && hour >= 9 && hour < 17.5 ? 0.12 : 0.02;
    const base = 0.18 + (hour >= 17 && hour < 21 ? 0.35 : 0) + (hour >= 6 && hour < 9 ? 0.15 : 0);
    const spike = dayIndex % 11 === 4 && hour >= 14 && hour < 15 ? 1.4 : 0;
    const house = base + work + ev + spike;
    const slot = (kwh: number): Slot => ({ start: t, end: t + HALF_HOUR_MS, kwh: round3(kwh), coverage: 1, complete: true });
    out.import.push(slot(Math.max(0, house - solar)));
    out.export.push(slot(Math.max(0, solar - house)));
    out.solar.push(slot(solar));
    out.ev.push(slot(ev));
    out.workstation.push(slot(work));
  }
  return out;
}
const round3 = (n: number) => Math.round(n * 1000) / 1000;
