import { DEFAULT_BATTERY, type BatterySpec } from "./battery.ts";
import { demoHistory, demoTariff, DEMO_NOTICE } from "./demo.ts";
import { buildEnergyView, energySummaryForOzo } from "./view.ts";

type Override = { kwh: number; cost: number | null };
/** Validates a POSTed what-if. Nothing is repaired or defaulted: a bad value is refused with the reason. */
export function parseOverride(
  body: unknown,
): { ok: true; value: Override } | { ok: false; reason: string } {
  const b = body as { batteryKwh?: unknown; batteryCostGbp?: unknown } | null;
  if (!b || typeof b !== "object")
    return {
      ok: false,
      reason: "Send a JSON body with batteryKwh and, optionally, batteryCostGbp.",
    };
  const kwh = b.batteryKwh;
  if (typeof kwh !== "number" || !Number.isFinite(kwh) || kwh <= 0 || kwh > 100)
    return {
      ok: false,
      reason: "The battery capacity must be a number above 0 and at most 100 kWh.",
    };
  const cost = b.batteryCostGbp;
  if (
    cost !== undefined &&
    cost !== null &&
    (typeof cost !== "number" || !Number.isFinite(cost) || cost <= 0 || cost > 100_000)
  )
    return {
      ok: false,
      reason: "The installed cost must be a number above 0 and at most 100000 pounds, or left out.",
    };
  return { ok: true, value: { kwh, cost: typeof cost === "number" ? cost : null } };
}

// A self-contained example. There is no host configuration or real history in this input.
export function energyPreview(now: number, override: Override | null = null) {
  const demoScenario: BatterySpec | undefined = override
    ? {
        capacityKwh: override.kwh,
        usableFraction: DEFAULT_BATTERY.usableFraction,
        roundTripEfficiency: DEFAULT_BATTERY.roundTripEfficiency,
        maxPowerKw: DEFAULT_BATTERY.maxPowerKw,
        assumed: ["usableFraction", "roundTripEfficiency", "maxPowerKw"],
        ...(override.cost !== null ? { installedCostGbp: override.cost } : {}),
      }
    : undefined;
  const view = buildEnergyView({
    now,
    source: "demo",
    readings: {
      readAt: now - 30_000,
      gridW: 420,
      solarW: 1850,
      evW: 0,
      workstationW: 135,
      serverW: 48,
      cpuW: 38,
      gpuW: 74,
      telemetryReadAt: now - 30_000,
    },
    tariff: demoTariff(),
    tariffSourceText: "from the invented demonstration tariff",
    history: demoHistory(now),
    batteryInstalled: false,
    devices: { server: { idleWatts: 40 } },
    ...(demoScenario ? { batteryScenario: demoScenario } : {}),
  });
  return { view, ozo: energySummaryForOzo(view), demoNotice: DEMO_NOTICE, configError: null };
}
