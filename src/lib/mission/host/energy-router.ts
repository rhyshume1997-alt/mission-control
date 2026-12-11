import type { HostConfig } from "./config.ts";
import type { SessionUser } from "./auth.ts";
import type { HomeClient } from "./home-client.ts";
import { buildEnergyView, energySummaryForOzo, type EnergyView, type NowReadings } from "../energy/view.ts";
import { demoHistory, demoTariff, DEMO_NOTICE } from "../energy/demo.ts";
import { parseTariff, type Tariff } from "../energy/tariff.ts";
import { buildNtfyMessage, buildRecommendations } from "../energy/recommendations.ts";
import type { BatterySpec } from "../energy/battery.ts";

type Context = { request: Request; path: string; url: URL; json: (body: unknown, status?: number, headers?: Headers) => Response; operator: () => SessionUser | null };

/**
 * GET /api/v1/energy: the energy view. Operator only, GET only, read only: nothing here controls a device. Real readings
 * come from the Home Assistant client; "?demo=1" returns the labelled demonstration only on a preview or simulated host.
 */
export function createEnergy(config: HostConfig, deps: { home: HomeClient; clock?: () => number }) {
  const clock = deps.clock ?? Date.now;

  const file = config.energyConfig?.ok ? config.energyConfig.config : null;
  const configError = config.energyConfig && !config.energyConfig.ok ? config.energyConfig.error : null;

  /** The battery what-if: the owner's file, optionally overridden by ?batteryKwh=&batteryCostGbp= (a hypothetical, never stored). */
  function scenario(url: URL): BatterySpec | undefined {
    const kwh = Number(url.searchParams.get("batteryKwh")), cost = Number(url.searchParams.get("batteryCostGbp"));
    if (url.searchParams.has("batteryKwh") && Number.isFinite(kwh) && kwh > 0 && kwh <= 100) {
      return { capacityKwh: kwh, usableFraction: file?.battery?.usableFraction ?? 0.9, roundTripEfficiency: file?.battery?.roundTripEfficiency ?? 0.9, maxPowerKw: file?.battery?.maxPowerKw ?? 2.5, ...(Number.isFinite(cost) && cost > 0 && cost <= 100_000 ? { installedCostGbp: cost } : {}) };
    }
    const b = file?.battery;
    return b ? { capacityKwh: b.capacityKwh, usableFraction: b.usableFraction, roundTripEfficiency: b.roundTripEfficiency, maxPowerKw: b.maxPowerKw, installedCostGbp: b.installedCostGbp } : undefined;
  }

  async function real(now: number, url: URL): Promise<EnergyView> {
    const h = await deps.home.read();
    const extra = { devices: file?.devices, ...(scenario(url) ? { batteryScenario: scenario(url)! } : {}) };
    if (!h.configured || h.provenance !== "real") return buildEnergyView({ now, source: "none", readings: { readAt: null }, tariff: file?.tariff ?? null, ...extra });
    // Freshness comes from each sensor's own liveness time in Home Assistant (last_reported, else last_updated), never from when Mission Control fetched it. Each reading is judged on its own.
    const pick = (groupId: string, id: string): { v: number; at: number | null } | null => {
      const r = h.groups.find((g) => g.group.id === groupId)?.readings.find((x) => x.id === id);
      return r && r.ok && typeof r.value === "number" ? { v: r.value, at: r.liveAt } : null;
    };
    const whyNot = (groupId: string, id: string): string | undefined => { const x = h.groups.find((g) => g.group.id === groupId)?.readings.find((y) => y.id === id); return x && !x.ok && x.reason ? `${x.label}: ${x.reason}` : undefined; };
    const grid = pick("electricity", "usage-power"), solar = pick("solar-battery", "solar-power"), bat = pick("solar-battery", "battery-power"), soc = pick("solar-battery", "battery-soc");
    const times = [grid, solar, bat].flatMap((p) => (p && p.at !== null ? [p.at] : []));
    const reasons = h.groups.flatMap((g) => g.readings.filter((x) => !x.ok && x.reason).map((x) => `${x.label}: ${x.reason}`));
    const readings: NowReadings = {
      readAt: times.length ? Math.max(...times) : null,
      batteryConfigured: h.groups.some((g) => g.readings.some((x) => x.id === "battery-power" || x.id === "battery-soc")),
      updatedAt: { gridW: grid?.at ?? null, solarW: solar?.at ?? null, batteryW: bat?.at ?? null },
      gridW: grid?.v ?? null, solarW: solar?.v ?? null,
      batteryW: bat === null ? null : h.batteryPositiveMeans === "charging" ? -bat.v : bat.v,
      batterySocPct: soc?.v ?? null,
      withheld: Object.fromEntries(([["gridW", whyNot("electricity", "usage-power")], ["solarW", whyNot("solar-battery", "solar-power")], ["batteryW", whyNot("solar-battery", "battery-power")]] as const).filter(([, t]) => t !== undefined)),
    };
    let tariff: Tariff | null = file?.tariff ?? null;
    if (!tariff && h.tariff) {
      const parsed = parseTariff({ name: "Your tariff", source: "owner", standingChargePencePerDay: h.tariff.standingChargePencePerDay, import: { kind: "flat", pencePerKwh: h.tariff.unitRatePencePerKwh } });
      if (parsed.ok) tariff = parsed.tariff;
    }
    return buildEnergyView({ now, source: "home_assistant", readings, tariff, ...extra, failure: h.failure ?? (times.length ? null : reasons[0] ?? null) });
  }

  return async function handle(c: Context): Promise<Response> {
    if (!c.operator()) return c.json({ error: "not_found" }, 404);
    if (c.request.method !== "GET") return c.json({ error: "method_not_allowed" }, 405, new Headers({ allow: "GET" }));
    const now = clock();
    if (c.path === "/api/v1/energy/recommendations") {
      // For Ozo and the briefing: plain-text forecasts from the tariff file. It builds a notification preview but never sends one.
      const advice = buildRecommendations(file?.tariff ?? null, now);
      const ntfy = file ? buildNtfyMessage(advice, file.ntfy, now) : { ok: false as const, reason: "No energy file is configured." };
      return c.json({ advice, ntfyPreview: ntfy, configError, sent: false });
    }
    if (c.url.searchParams.get("demo") === "1") {
      if (config.energyDemo !== true) return c.json({ error: "not_found" }, 404);
      const view = buildEnergyView({ now, source: "demo", readings: { readAt: now - 30_000, gridW: 420, solarW: 1850, evW: 0, workstationW: 135, serverW: 48, cpuW: 38, gpuW: 74, telemetryReadAt: now - 30_000 }, tariff: demoTariff(), history: demoHistory(now), batteryInstalled: false, devices: { server: { idleWatts: 40 } }, ...(scenario(c.url) ? { batteryScenario: scenario(c.url)! } : {}) });
      return c.json({ view, ozo: energySummaryForOzo(view), demoNotice: DEMO_NOTICE, configError: null });
    }
    const view = await real(now, c.url);
    return c.json({ view, ozo: energySummaryForOzo(view), demoNotice: null, configError });
  };
}
