/**
 * FIXTURE DATA for the radar and observatory: made-up records, shaped exactly like the host's records and passed through
 * the same functions, so the screen can be checked without real machines. The page labels it FIXTURE and loads it only on
 * the dev server (`/security?view=radar&fixture=1`). Nothing here is a real device, and nothing is ever stored.
 */
import { buildContacts, buildNotes, buildObservatory, countByState, countIncidents, type HostObservation, type ObservatoryRecords, type RadarRecords } from "./radar.ts";
import type { TailnetDevice } from "./sources.ts";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const device = (id: string, name: string, os: TailnetDevice["os"], online: boolean | null, self = false): TailnetDevice => ({ id, name, dnsLabel: name, os, online, self, createdAt: null });

export function fixtureRecords(now: number): RadarRecords {
  return {
    now,
    collectors: [
      { id: "fx-desk", name: "Fixture desktop", platform: "windows", intervalSec: 30, createdAt: now - 20 * DAY, lastSeenAt: now - 20_000 },
      { id: "fx-lab", name: "Fixture lab server", platform: "ubuntu", intervalSec: 30, createdAt: now - 40 * DAY, lastSeenAt: now - 3 * HOUR },
      { id: "fx-new", name: "Fixture new collector", platform: "ubuntu", intervalSec: 60, createdAt: now - 2 * HOUR, lastSeenAt: null },
    ],
    workers: [{ id: "fx-worker", name: "Fixture worker", createdAt: now - 10 * DAY, lastSeen: now - 5_000 }],
    tailnet: [{ collectorId: "fx-desk", collectorName: "Fixture desktop", observedAt: now - 40_000, intervalSec: 60, newerFailure: false, truncated: false, devices: [
      device("fx-self", "fixture-desktop", "windows", true, true), device("fx-laptop", "fixture-laptop", "macOS", true), device("fx-phone", "fixture-phone", "iOS", true),
      device("fx-nas", "fixture-nas", "linux", false), device("fx-stranger", "fixture-stranger", "other", true),
    ] }],
    inventoryGaps: [],
    approvedTailnet: ["fx-laptop", "fx-phone", "fx-nas"],
    incidents: [
      { id: "si-000000000001", ruleId: "defender.signatures_old", severity: "medium", classification: "unusual_activity", title: "Defender signatures are out of date", subject: "desktop:fx-desk", summary: "Fixture: signatures are old.", state: "open", firstSeen: now - 5 * HOUR, lastSeen: now - 10 * MIN },
      { id: "si-000000000002", ruleId: "tailnet.unfamiliar_device", severity: "medium", classification: "unusual_activity", title: "An unfamiliar device is on the tailnet", subject: "device:fx-stranger", summary: "Fixture: a device is not on the approved list.", state: "open", firstSeen: now - 2 * HOUR, lastSeen: now - 10 * MIN },
      { id: "si-000000000003", ruleId: "collector.silent", severity: "low", classification: "monitoring_unavailable", title: "A collector has gone quiet", subject: "collector:fx-lab", summary: "Fixture: no report for three hours.", state: "acknowledged", firstSeen: now - 3 * HOUR, lastSeen: now - 10 * MIN },
    ],
  };
}

export function fixtureObservatory(now: number): ObservatoryRecords {
  const every = (sec: number, from: number, to: number) => { const t: number[] = []; for (let x = to; x >= from; x -= sec * 1000) t.push(x); return t; };
  const all = { cpu_use: true, cpu_temp: true, memory: true, storage: true, network: true, gpu: true, coolant: false, pump: false, fans: true, containers: false };
  const hosts: HostObservation[] = [
    { id: "fx-desk", name: "Fixture desktop", platform: "windows", intervalSec: 30, createdAt: now - 20 * DAY, lastSeenAt: now - 20_000, sampleAt: now - 20_000, coverage: all, recordTimes: every(300, now - DAY, now), failureRecords: 2, retainedFrom: null },
    { id: "fx-lab", name: "Fixture lab server", platform: "ubuntu", intervalSec: 30, createdAt: now - 40 * DAY, lastSeenAt: now - 3 * HOUR, sampleAt: now - 3 * HOUR, coverage: { ...all, gpu: false, fans: false, containers: true }, recordTimes: every(300, now - DAY, now - 3 * HOUR), failureRecords: 0, retainedFrom: null },
    { id: "fx-new", name: "Fixture new collector", platform: "ubuntu", intervalSec: 60, createdAt: now - 2 * HOUR, lastSeenAt: null, sampleAt: null, coverage: null, recordTimes: [], failureRecords: 0, retainedFrom: null },
  ];
  return {
    now, hosts,
    incidentCounts: countIncidents(now, [
      { severity: "medium", firstSeen: now - 5 * HOUR, state: "open" }, { severity: "medium", firstSeen: now - 2 * HOUR, state: "open" }, { severity: "low", firstSeen: now - 3 * HOUR, state: "acknowledged" },
      { severity: "high", firstSeen: now - 3 * DAY, state: "resolved" }, { severity: "info", firstSeen: now - 6 * DAY, state: "resolved" }, { severity: "low", firstSeen: now - 6 * DAY, state: "resolved" },
    ]),
  };
}

export function fixtureViews(now: number) {
  const contacts = buildContacts(fixtureRecords(now));
  return { radar: { provenance: "fixture" as const, at: now, contacts, counts: countByState(contacts), notes: buildNotes(fixtureRecords(now)) }, observatory: { ...buildObservatory(fixtureObservatory(now)), provenance: "fixture" as const } };
}
