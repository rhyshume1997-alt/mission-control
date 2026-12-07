// FIXTURE, NOT LIVE DATA. Loaded by a dynamic import that exists only in the dev server (kiosk-flag.ts), when the
// address has ?fixture=1, for screenshots. It is not part of any production build, and the page prints a banner while it is in use.
export const FIXTURE_BANNER = "FIXTURE DATA for screenshots. None of this is real.";
import type { OfficeSnapshot } from "@/lib/mission/characters/office-state";
import { MONITOR_STATES, type Monitor } from "@/lib/mission/sys/monitoring";

export function kioskFixture(now: number = Date.now()): OfficeSnapshot {
  const monitor = (id: number, name: string, state: Monitor["state"]): Monitor => ({ id, name, state, lastBeatAt: now - 20_000, lastOnlineAt: state === "online" ? now - 20_000 : now - 3_600_000, uptime24: state === "online" ? 0.999 : 0.82 });
  const monitors = [monitor(1, "Mission Control (fixture)", "online"), monitor(2, "Uptime Kuma (fixture)", "online"), monitor(3, "Ollama (fixture)", "offline")];
  const counts = Object.fromEntries(MONITOR_STATES.map((s) => [s, monitors.filter((m) => m.state === s).length])) as Record<(typeof MONITOR_STATES)[number], number>;
  return {
    at: now, ozo: null, tasks: [], runs: [], reviews: [], workers: [], capabilities: [], localModels: [], inferenceBusy: false,
    approvals: [{ id: "fixture-1", taskId: "fixture-task-1", state: "pending" }, { id: "fixture-2", taskId: "fixture-task-2", state: "pending" }],
    monitoring: { source: "uptime-kuma", status: "current", presence: "available", reason: "Watching 3 services: 2 online, 1 offline.", statusPage: "fixture", lastReportAt: now, lastSuccessfulAt: now, counts, monitors, truncated: false },
    windowsSecurity: null,
  };
}
