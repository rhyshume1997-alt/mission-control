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
    at: now, ozo: null, tasks: [], reviews: [], workers: [], capabilities: [], localModels: [], inferenceBusy: false,
    runs: [{ id: "fixture-run-1", taskId: "fixture-task-0", providerId: "fixture", modelId: "fixture", locality: "local", finishedAt: now - 600_000, outcome: "succeeded", tokens: 100, apiUsdMicro: 0 }],
    approvals: [{ id: "fixture-1", taskId: "fixture-task-1", state: "pending", kind: "send_message" }, { id: "fixture-2", taskId: "fixture-task-2", state: "pending", kind: "post_review" }],
    monitoring: { source: "uptime-kuma", status: "current", presence: "available", reason: "Watching 3 services: 2 online, 1 offline.", statusPage: "fixture", lastReportAt: now, lastSuccessfulAt: now, counts, monitors, truncated: false },
    windowsSecurity: {
      source: "windows-security", device: "fixture-desktop", status: "current", presence: "available", reason: "Fixture", lastReportAt: now, lastSuccessfulAt: now, attention: ["Fixture note, never shown on the kiosk"], notRead: [],
      reading: { observedAt: now, intervalSec: 60, windowHours: 24, state: "ok", reason: null, truncated: false, events: [], counts: { counted: 6, partial: 0, disabled: 0, needsAdmin: 0, unavailable: 0, seen: 6 },
        defender: { state: "ok", antivirusEnabled: true, signaturesOutOfDate: false } as never, products: null,
        firewall: { state: "ok", profiles: [{ name: "domain", enabled: true, inbound: "block", outbound: "allow", active: false }, { name: "private", enabled: true, inbound: "block", outbound: "allow", active: true }, { name: "public", enabled: true, inbound: "block", outbound: "allow", active: false }] } },
    },
    kiosk: { conversations: { total: 14, activeLast24h: 3 }, missions: { queued: 1, executing: 1, blocked: 0, failedLast24h: 0, completedLast24h: 2 } },
  } as unknown as OfficeSnapshot;
}
