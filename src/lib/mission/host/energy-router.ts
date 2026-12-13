import type { HostConfig } from "./config.ts";
import type { SessionUser } from "./auth.ts";
import type { HomeClient } from "./home-client.ts";
import { buildEnergyView, energySummaryForOzo, type EnergyView, type NowReadings } from "../energy/view.ts";
import { demoHistory, demoTariff, DEMO_NOTICE } from "../energy/demo.ts";
import { parseTariff, type Tariff } from "../energy/tariff.ts";
import { buildNtfyMessage, buildRecommendations } from "../energy/recommendations.ts";
import { DEFAULT_BATTERY, type BatterySpec } from "../energy/battery.ts";

type Context = { request: Request; path: string; url: URL; json: (body: unknown, status?: number, headers?: Headers) => Response; operator: () => SessionUser | null };

/**
 * GET /api/v1/energy: the energy view. Operator only, GET only, read only: nothing here controls a device. Real readings
 * come from the Home Assistant client; "?demo=1" returns the labelled demonstration only on a preview or simulated host.
 */
export function createEnergy(config: HostConfig, deps: { home: HomeClient; clock?: () => number }) {
  const clock = deps.clock ?? Date.now;

  const file = config.energyConfig?.ok ? config.energyConfig.config : null;
  const configError = config.energyConfig && !config.energyConfig.ok ? config.energyConfig.error : null;

  type Override = { kwh: number; cost: number | null };
  /**
   * The battery what-if: the owner's file, or a hypothetical sent by POST (never stored). Fields the owner did not supply are
   * marked `assumed` so the result states them as assumptions.
   */
  function scenario(o: Override | null): BatterySpec | undefined {
    const b = file?.battery;
    if (o) return { capacityKwh: o.kwh, usableFraction: b?.usableFraction ?? DEFAULT_BATTERY.usableFraction, roundTripEfficiency: b?.roundTripEfficiency ?? DEFAULT_BATTERY.roundTripEfficiency, maxPowerKw: b?.maxPowerKw ?? DEFAULT_BATTERY.maxPowerKw, assumed: b ? [...b.assumed] : ["usableFraction", "roundTripEfficiency", "maxPowerKw"], ...(o.cost !== null ? { installedCostGbp: o.cost } : {}) };
    return b ? { capacityKwh: b.capacityKwh, usableFraction: b.usableFraction, roundTripEfficiency: b.roundTripEfficiency, maxPowerKw: b.maxPowerKw, installedCostGbp: b.installedCostGbp, assumed: [...b.assumed] } : undefined;
  }

  /** The one place the tariff is chosen, for the page, Ozo's summary and the recommendations: the owner's file first, else the Home Assistant tariff entry. */
  function resolveTariff(h: Awaited<ReturnType<HomeClient["read"]>>): { tariff: Tariff | null; sourceText: string } {
    if (file) return { tariff: file.tariff, sourceText: "from your tariff file" };
    if (h.configured && h.provenance === "real" && h.tariff) {
      const parsed = parseTariff({ name: "Your tariff", source: "owner", standingChargePencePerDay: h.tariff.standingChargePencePerDay, import: { kind: "flat", pencePerKwh: h.tariff.unitRatePencePerKwh } });
      if (parsed.ok) return { tariff: parsed.tariff, sourceText: "from your Home Assistant tariff entry" };
    }
    return { tariff: null, sourceText: "from your tariff file" };
  }

  /** Validates a POSTed what-if. Nothing is repaired or defaulted: a bad value is refused with the reason. */
  function parseOverride(body: unknown): { ok: true; value: Override } | { ok: false; reason: string } {
    const b = body as { batteryKwh?: unknown; batteryCostGbp?: unknown } | null;
    if (!b || typeof b !== "object") return { ok: false, reason: "Send a JSON body with batteryKwh and, optionally, batteryCostGbp." };
    const kwh = b.batteryKwh;
    if (typeof kwh !== "number" || !Number.isFinite(kwh) || kwh <= 0 || kwh > 100) return { ok: false, reason: "The battery capacity must be a number above 0 and at most 100 kWh." };
    const cost = b.batteryCostGbp;
    if (cost !== undefined && cost !== null && (typeof cost !== "number" || !Number.isFinite(cost) || cost <= 0 || cost > 100_000)) return { ok: false, reason: "The installed cost must be a number above 0 and at most 100000 pounds, or left out." };
    return { ok: true, value: { kwh, cost: typeof cost === "number" ? cost : null } };
  }

  async function real(now: number, override: Override | null): Promise<EnergyView> {
    const h = await deps.home.read();
    const { tariff, sourceText } = resolveTariff(h);
    const sc = scenario(override);
    const extra = { devices: file?.devices, tariffSourceText: sourceText, ...(sc ? { batteryScenario: sc } : {}) };
    const hasEnergySensors = h.groups.some(({ group }) => group.configured && (group.id === "electricity" || group.id === "solar-battery"));
    if (!h.configured || h.provenance !== "real" || !hasEnergySensors) return buildEnergyView({ now, source: "none", readings: { readAt: null }, tariff, ...extra });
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
    return buildEnergyView({ now, source: "home_assistant", readings, tariff, ...extra, failure: h.failure ?? (times.length ? null : reasons[0] ?? null) });
  }

  return async function handle(c: Context): Promise<Response> {
    if (!c.operator()) return c.json({ error: "not_found" }, 404);
    const method = c.request.method;
    const isRecs = c.path === "/api/v1/energy/recommendations";
    if (method !== "GET" && !(method === "POST" && !isRecs)) return c.json({ error: "method_not_allowed" }, 405, new Headers({ allow: isRecs ? "GET" : "GET, POST" }));
    const now = clock();
    if (isRecs) {
      // For Ozo and the briefing: plain-text forecasts from the same tariff the page uses. A notification preview is built but never sent.
      // The demonstration is never used here: this endpoint only ever describes the real configuration.
      const { tariff, sourceText } = resolveTariff(await deps.home.read());
      const advice = buildRecommendations(tariff, now, undefined, undefined, sourceText);
      const ntfy = file ? buildNtfyMessage(advice, file.ntfy, now) : { ok: false as const, reason: "No energy file is configured, so notifications are off." };
      return c.json({ advice, ntfyPreview: ntfy, configError, sent: false });
    }
    // A what-if arrives by POST so the owner's numbers are not in a URL. Nothing is saved to the account or configuration.
    let override: Override | null = null;
    if (method === "POST") {
      if (c.request.headers.get("x-mc-request") !== "1") return c.json({ error: "csrf" }, 403);
      let body: unknown = null;
      try { body = await c.request.json(); } catch { body = null; }
      const parsed = parseOverride(body);
      if (!parsed.ok) return c.json({ error: "invalid_battery_input", reason: parsed.reason }, 400);
      override = parsed.value;
    }
    if (c.url.searchParams.get("demo") === "1") {
      if (config.energyDemo !== true) return c.json({ error: "not_found" }, 404);
      const demoScenario: BatterySpec | undefined = override ? { capacityKwh: override.kwh, usableFraction: DEFAULT_BATTERY.usableFraction, roundTripEfficiency: DEFAULT_BATTERY.roundTripEfficiency, maxPowerKw: DEFAULT_BATTERY.maxPowerKw, assumed: ["usableFraction", "roundTripEfficiency", "maxPowerKw"], ...(override.cost !== null ? { installedCostGbp: override.cost } : {}) } : undefined;
      const view = buildEnergyView({ now, source: "demo", readings: { readAt: now - 30_000, gridW: 420, solarW: 1850, evW: 0, workstationW: 135, serverW: 48, cpuW: 38, gpuW: 74, telemetryReadAt: now - 30_000 }, tariff: demoTariff(), tariffSourceText: "from the invented demonstration tariff", history: demoHistory(now), batteryInstalled: false, devices: { server: { idleWatts: 40 } }, ...(demoScenario ? { batteryScenario: demoScenario } : {}) });
      return c.json({ view, ozo: energySummaryForOzo(view), demoNotice: DEMO_NOTICE, configError: null });
    }
    const view = await real(now, override);
    return c.json({ view, ozo: energySummaryForOzo(view), demoNotice: null, configError });
  };
}
