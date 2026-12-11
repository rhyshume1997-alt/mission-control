/**
 * Every energy figure is labelled by where it came from, carries its assumptions and says how it was worked out. A figure
 * whose inputs are missing is "unavailable" with the reason, never a guess.
 *
 *  measured             a reading from a meter or sensor, or a total of such readings
 *  derived              worked out from named measurements by arithmetic alone, with no assumption (for example a total of two meters)
 *  component_telemetry  a part's own power report (CPU, GPU). It is NOT what the wall socket supplies.
 *  estimate             worked out from measured readings and stated assumptions (for example a cost from kWh and a tariff)
 *  forecast             a prediction of something that has not happened (upcoming prices, a recommended window)
 *  scenario             an illustrative what-if (a battery that is not installed). Not a promise.
 */
export const LABELS = ["measured", "derived", "component_telemetry", "estimate", "forecast", "scenario"] as const;
export type Label = (typeof LABELS)[number];

export type Available = { available: true; label: Label; value: number; unit: string; assumptions: string[]; method: string; asOf: number | null };
export type Unavailable = { available: false; label: Label; reason: string; assumptions: string[]; method: string };
export type Figure = Available | Unavailable;

export const figure = (label: Label, value: number, unit: string, method: string, assumptions: string[] = [], asOf: number | null = null): Figure => {
  if (!Number.isFinite(value)) return unavailable(label, "The result was not a finite number.", method, assumptions);
  return { available: true, label, value, unit, assumptions, method, asOf };
};
export const unavailable = (label: Label, reason: string, method: string, assumptions: string[] = []): Unavailable => ({ available: false, label, reason, assumptions, method });
export const round = (n: number, places = 2): number => Math.round(n * 10 ** places) / 10 ** places;

/** One stretch of real time with the energy that flowed in it. */
export type Interval = { start: number; end: number; kwh: number };
