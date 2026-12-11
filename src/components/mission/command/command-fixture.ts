import type { CharacterStatus } from "@/lib/mission/characters/office-state";
import { normalizeTelemetry } from "@/lib/mission/host/telemetry";
import { buildOverview, noHome } from "@/lib/mission/integrations/overview";
import { noEvidence } from "@/lib/mission/integrations/status";
import type { SysMonitoringView } from "@/lib/mission/sys/monitoring";
import { sysWindowsSecurity } from "@/lib/mission/sys/windows-security";
import { buildTabletFeed, type TabletFeed } from "@/lib/mission/tablet/feed";
import { DEFAULT_THRESHOLDS } from "@/lib/mission/telemetry/thresholds";

/**
 * Stand-in data for screenshots, on the dev server only (compile-time flag, kiosk-flag.ts). Every number here is made up.
 * The page shows COMMAND_FIXTURE_BANNER while it is in use, and the feed is marked simulated.
 */
export const COMMAND_FIXTURE_BANNER = "FIXTURE DATA: every reading, service and character state on this screen is made up for a screenshot. None of it is measured.";

export function commandFixture(): TabletFeed {
  const now = Date.now();
  const sample = (at: number, wobble: number) => ({
    at,
    payload: normalizeTelemetry({
      cpu: { percent: 22 + wobble, tempC: null }, memory: { usedBytes: 19e9 + wobble * 1e8, totalBytes: 32e9 },
      storage: [{ mount: "C:", usedBytes: 61, totalBytes: 100 }], network: { rxBytesPerSec: 800_000 + wobble * 40_000, txBytesPerSec: 90_000 },
      gpu: { name: "Fixture GPU", utilPercent: 34 + wobble * 2, tempC: 58 + wobble / 2, powerW: 120 + wobble * 3, vramUsedBytes: 7.1e9, vramTotalBytes: 17e9, source: "nvidia-smi" }, uptimeSec: 86_400 * 3,
      readings: [
        { source: "hwinfo", at, state: "live", values: { "cpu.temp": 54 + wobble / 2, "cpu.power": 62, "cpu.clock": 4400, "coolant.temp": 31, "pump.rpm": 2650 }, missing: { "gpu.hotspot": "unsupported" } },
        { source: "windows_processes", at, state: "live", values: { "app.resolve": 1, "app.game": null }, missing: { "app.game": "unavailable" } },
      ],
    }, at)!,
  });
  const lenovo = (at: number, wobble: number) => ({ at, payload: normalizeTelemetry({ cpu: { percent: 6 + wobble, tempC: 47 }, memory: { usedBytes: 3.1e9, totalBytes: 16e9 }, storage: [{ mount: "/", usedBytes: 38, totalBytes: 100 }], network: { rxBytesPerSec: 20_000, txBytesPerSec: 8_000 }, gpu: null, uptimeSec: 86_400 * 41, docker: [{ name: "a", status: "Up 3 days", health: "healthy" }, { name: "b", status: "Up 3 days", health: "healthy" }, { name: "c", status: "Up 3 days", health: null }] }, at)! });
  const ws = Array.from({ length: 40 }, (_, i) => sample(now - 2_000 - i * 60_000 * 4, Math.round(Math.sin(i / 3) * 8 + 8)));
  const lv = Array.from({ length: 40 }, (_, i) => lenovo(now - 3_000 - i * 60_000 * 4, Math.round(Math.sin(i / 4) * 3 + 3)));
  const kuma = { source: "uptime-kuma", status: "current", presence: "available", reason: "Watching.", statusPage: "main", lastReportAt: now - 20_000, lastSuccessfulAt: now - 20_000, counts: { online: 5, offline: 1, pending: 0, maintenance: 0, stale: 0, unknown: 0, unmonitored: 0 }, monitors: [], truncated: false } as unknown as SysMonitoringView;
  const overview = buildOverview({
    now, simulated: true, monitoring: kuma, collectors: [{ id: "c1", name: "Workstation", platform: "windows", lastHeartbeatAt: now - 2000, intervalSec: 30 }], workers: [], recentLeases: [],
    approvals: { pending: [{ id: "a1", kind: "send_message", taskId: "t1", taskTitle: null, createdAt: now - 60_000, expiresAt: now + 3_600_000 }], demonstrationPending: 0 },
    business: { liveFlag: false, live: [], demonstration: [] },
    n8n: { configured: false, evidence: noEvidence(5 * 60_000), view: null, keyScope: null, readAt: null, failure: null, address: null }, home: noHome(),
  });
  const st = (id: string, over: Partial<CharacterStatus>): CharacterStatus => ({ id: id as CharacterStatus["id"], presence: "available", state: "idle", reason: "", place: "station", taskId: null, partner: null, oneShot: null, counts: { running: 0, waiting: 0, queued: 0 }, ...over });
  const feed = buildTabletFeed({
    now, simulated: true,
    collectors: [
      { inventoryId: "workstation", name: "Workstation", platform: "windows", intervalSec: 30, lastHeartbeatAt: now - 2000, revoked: false, samples: ws },
      { inventoryId: "lenovo", name: "Lenovo", platform: "ubuntu", intervalSec: 30, lastHeartbeatAt: now - 3000, revoked: false, samples: lv },
    ],
    thresholds: DEFAULT_THRESHOLDS, thresholdProblems: [],
    security: sysWindowsSecurity(null, null, now), monitoring: kuma, overview,
    characters: [
      st("ozo", { presence: "available" }),
      st("claude", { presence: "live", state: "build", counts: { running: 2, waiting: 0, queued: 0 } }),
      st("gemini", { presence: "live", state: "wait", place: "approvals", taskId: "t", counts: { running: 0, waiting: 1, queued: 0 } }),
      st("chatgpt", { presence: "live", state: "research", counts: { running: 1, waiting: 0, queued: 0 } }),
    ],
  });
  return feed;
}
