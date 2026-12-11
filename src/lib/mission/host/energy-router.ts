import type { HostConfig } from "./config.ts";
import type { SessionUser } from "./auth.ts";
import type { HomeClient } from "./home-client.ts";
import { buildEnergyView, energySummaryForOzo, type EnergyView, type NowReadings } from "../energy/view.ts";
import { demoHistory, demoTariff, DEMO_NOTICE } from "../energy/demo.ts";
import { parseTariff, type Tariff } from "../energy/tariff.ts";

type Context = { request: Request; path: string; url: URL; json: (body: unknown, status?: number, headers?: Headers) => Response; operator: () => SessionUser | null };

/**
 * GET /api/v1/energy: the energy view. Operator only, GET only, read only: nothing here controls a device. Real readings
 * come from the Home Assistant client; "?demo=1" returns the labelled demonstration only on a preview or simulated host.
 */
export function createEnergy(config: HostConfig, deps: { home: HomeClient; clock?: () => number }) {
  const clock = deps.clock ?? Date.now;

  async function real(now: number): Promise<EnergyView> {
    const h = await deps.home.read();
    if (!h.configured || h.provenance !== "real") return buildEnergyView({ now, source: "none", readings: { readAt: null }, tariff: null });
    const value = (groupId: string, id: string): number | null => {
      const r = h.groups.find((g) => g.group.id === groupId)?.readings.find((x) => x.id === id);
      return r && r.ok && typeof r.value === "number" ? r.value : null;
    };
    const readings: NowReadings = { readAt: h.readAt, gridW: value("electricity", "usage-power"), solarW: value("solar-battery", "solar-power"), batteryW: ((v) => (v === null ? null : h.batteryPositiveMeans === "charging" ? -v : v))(value("solar-battery", "battery-power")), batterySocPct: value("solar-battery", "battery-soc") };
    let tariff: Tariff | null = null;
    if (h.tariff) {
      const parsed = parseTariff({ name: "Your tariff", source: "owner", standingChargePencePerDay: h.tariff.standingChargePencePerDay, import: { kind: "flat", pencePerKwh: h.tariff.unitRatePencePerKwh } });
      if (parsed.ok) tariff = parsed.tariff;
    }
    return buildEnergyView({ now, source: "home_assistant", readings, tariff, failure: h.failure });
  }

  return async function handle(c: Context): Promise<Response> {
    if (!c.operator()) return c.json({ error: "not_found" }, 404);
    if (c.request.method !== "GET") return c.json({ error: "method_not_allowed" }, 405, new Headers({ allow: "GET" }));
    const now = clock();
    if (c.url.searchParams.get("demo") === "1") {
      if (config.energyDemo !== true) return c.json({ error: "not_found" }, 404);
      const view = buildEnergyView({ now, source: "demo", readings: { readAt: now - 30_000, gridW: 420, solarW: 1850, evW: 0, workstationW: 135, serverW: 48, cpuW: 38, gpuW: 74, telemetryReadAt: now - 30_000 }, tariff: demoTariff(), history: demoHistory(now), batteryInstalled: false });
      return c.json({ view, ozo: energySummaryForOzo(view), demoNotice: DEMO_NOTICE });
    }
    const view = await real(now);
    return c.json({ view, ozo: energySummaryForOzo(view), demoNotice: null });
  };
}
