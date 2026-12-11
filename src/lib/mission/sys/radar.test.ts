// FIXTURES, NOT LIVE DATA: hand-written records. Nothing here reads or contacts a real device.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { STATE_LABEL, RINGS, angleOf, buildContacts, buildNotes, countIncidents, buildObservatory, countByState, coverageOf, freshWindowMs, hash32, subjectTarget, type IncidentRecord, type RadarRecords } from "./radar.ts";
import { EMPTY_TEXT, RING_RADIUS, place, radarScene } from "./radar-scene.ts";
import { fixtureObservatory, fixtureRecords } from "./radar-fixtures.ts";
import { observatorySchema, radarSchema } from "./radar-schema.ts";

const NOW = 1_800_000_000_000;
const MIN = 60_000;
const HOUR = 60 * MIN;
const base = (over: Partial<RadarRecords> = {}): RadarRecords => ({ now: NOW, collectors: [], workers: [], tailnet: [], approvedTailnet: [], incidents: [], inventoryGaps: [], ...over });
const collector = (over: Partial<RadarRecords["collectors"][number]> = {}) => ({ id: "c1", name: "Desk", platform: "windows" as const, intervalSec: 30, createdAt: NOW - 9 * HOUR, lastSeenAt: NOW - 10_000, ...over });
const dev = (id: string, over: Record<string, unknown> = {}) => ({ id, name: id, dnsLabel: id, os: "linux" as const, online: true, self: false, createdAt: null, ...over });
const tail = (devices: ReturnType<typeof dev>[], over: Partial<RadarRecords["tailnet"][number]> = {}) => [{ collectorId: "c1", collectorName: "Desk", observedAt: NOW - 30_000, intervalSec: 60, devices, newerFailure: false, truncated: false, ...over }];
const incident = (over: Partial<IncidentRecord> = {}): IncidentRecord => ({ id: "si-aaaaaaaaaaaa", ruleId: "firewall.active_profile_off", severity: "high", classification: "unusual_activity", title: "Firewall off", subject: "desktop:c1", summary: "s", state: "open", firstSeen: NOW - HOUR, lastSeen: NOW - MIN, ...over });
const one = (r: RadarRecords, id: string) => buildContacts(r).find((c) => c.id === id)!;

describe("contact states: reporting, stale, offline, unknown and incident stay distinct", () => {
  it("a collector with fresh telemetry is reporting, and one without is stale, never offline", () => {
    assert.equal(one(base({ collectors: [collector()] }), "collector:c1").state, "reporting");
    const quiet = one(base({ collectors: [collector({ lastSeenAt: NOW - 40 * 24 * HOUR })] }), "collector:c1");
    assert.equal(quiet.state, "stale");
    assert.equal(quiet.presence, "stale");
    assert.match(quiet.reason, /does not mean offline/);
    assert.equal(quiet.lastSeen, NOW - 40 * 24 * HOUR, "the last seen time is kept");
  });
  it("a collector that has never reported is stale with no last seen time, not offline", () => {
    const c = one(base({ collectors: [collector({ lastSeenAt: null })] }), "collector:c1");
    assert.deepEqual([c.state, c.lastSeen], ["stale", null]);
    assert.match(c.reason, /does not mean offline/);
  });
  it("the freshness window is three reporting intervals, never under three minutes", () => {
    assert.equal(freshWindowMs(30), 180_000);
    assert.equal(freshWindowMs(300), 900_000);
    assert.equal(one(base({ collectors: [collector({ intervalSec: 300, lastSeenAt: NOW - 800_000 })] }), "collector:c1").state, "reporting");
    assert.equal(one(base({ collectors: [collector({ intervalSec: 300, lastSeenAt: NOW - 1_000_000 })] }), "collector:c1").state, "stale");
  });
  it("workers are reporting or stale by their last contact, and never offline", () => {
    const w = (lastSeen: number | null) => one(base({ workers: [{ id: "w1", name: "W", createdAt: NOW - HOUR, lastSeen }] }), "worker:w1");
    assert.equal(w(NOW - 5_000).state, "reporting");
    assert.equal(w(NOW - 10 * MIN).state, "stale");
    assert.equal(w(null).state, "stale");
  });
  it("a tailnet device is offline only when a current reading says so", () => {
    const r = (devices: ReturnType<typeof dev>[], t = {}) => base({ tailnet: tail(devices, t), approvedTailnet: devices.map((d) => d.id) });
    assert.equal(one(r([dev("d1", { online: false })]), "tailnet_device:d1").state, "offline");
    assert.equal(one(r([dev("d1", { online: true })]), "tailnet_device:d1").state, "reporting");
    assert.equal(one(r([dev("d1", { online: null })]), "tailnet_device:d1").state, "reporting", "an unknown online flag is not offline");
    // The same flag in a reading that is no longer current is old news: stale, not offline.
    const old = one(r([dev("d1", { online: false })], { observedAt: NOW - 3 * HOUR }), "tailnet_device:d1");
    assert.equal(old.state, "stale");
    assert.match(old.reason, /does not mean offline/);
  });
  it("devices from the last successful inventory stay, as stale, when a later reading failed; only a successful empty list removes them", () => {
    const failed = one(base({ approvedTailnet: ["d1"], tailnet: tail([dev("d1")], { newerFailure: true }) }), "tailnet_device:d1");
    assert.equal(failed.state, "stale", "a newer failed reading means nothing current is known");
    assert.match(failed.reason, /later inventory reading failed/);
    assert.equal(failed.lastSeen, NOW - 30_000, "shown from its last observation");
    assert.equal(buildContacts(base({ approvedTailnet: ["d1"], tailnet: tail([]) })).length, 0, "a successful empty list removes them");
  });
  it("a truncated inventory and a missing inventory history are said plainly, never as devices being gone", () => {
    const trunc = base({ approvedTailnet: ["d1"], tailnet: tail([dev("d1")], { truncated: true }) });
    assert.equal(one(trunc, "tailnet_device:d1").state, "reporting", "what was listed is still shown");
    const notes = buildNotes(trunc);
    assert.deepEqual(notes.map((n) => n.kind), ["inventory_truncated"]);
    assert.match(notes[0]!.text, /may still exist/);
    const gap = buildNotes(base({ inventoryGaps: [{ collectorId: "c1", collectorName: "Desk" }] }));
    assert.deepEqual(gap.map((n) => n.kind), ["inventory_history_unavailable"]);
    assert.match(gap[0]!.text, /does not mean they are gone/);
    assert.deepEqual(buildNotes(base()), []);
  });
  it("a device missing from a newer reading is simply absent: silence creates no offline contact", () => {
    assert.equal(buildContacts(base({ tailnet: tail([]), approvedTailnet: ["gone"] })).length, 0);
  });
  it("a device not on the approved list is unknown, even when it is also offline or stale; an approved one is not", () => {
    const r = (approved: string[] | null, d = dev("d1")) => base({ tailnet: tail([d]), approvedTailnet: approved });
    assert.equal(one(r([]), "tailnet_device:d1").state, "unknown");
    assert.equal(one(r(null), "tailnet_device:d1").state, "unknown", "an unreviewed list acknowledges nothing");
    assert.match(one(r(null), "tailnet_device:d1").reason, /not reviewed/);
    const both = one(r([], dev("d1", { online: false })), "tailnet_device:d1");
    assert.deepEqual([both.state, both.presence, both.acknowledged], ["unknown", "offline", false]);
    assert.equal(one(r(["d1"]), "tailnet_device:d1").state, "reporting");
  });
  it("this machine's own tailnet entry is not listed twice, and the newest reading wins when two collectors list one device", () => {
    const c = buildContacts(base({ tailnet: tail([dev("me", { self: true }), dev("d1")]), approvedTailnet: ["d1"] }));
    assert.deepEqual(c.map((x) => x.id), ["tailnet_device:d1"]);
    const two = buildContacts(base({ approvedTailnet: ["d1"], tailnet: [...tail([dev("d1", { online: true })], { observedAt: NOW - 60_000 }), ...tail([dev("d1", { online: false })], { collectorId: "c2", observedAt: NOW - 10_000 })] }));
    assert.equal(two.length, 1);
    assert.equal(two[0]!.state, "offline");
  });
  it("an open incident is its own contact with its severity, and an acknowledged one keeps that fact", () => {
    const i = one(base({ incidents: [incident({ severity: "critical" })] }), "incident:si-aaaaaaaaaaaa");
    assert.deepEqual([i.state, i.severity, i.kind, i.presence, i.acknowledged, i.incidentState], ["incident", "critical", "incident", null, null, "open"]);
    assert.equal(one(base({ incidents: [incident({ state: "acknowledged" })] }), "incident:si-aaaaaaaaaaaa").incidentState, "acknowledged");
  });
  it("an acknowledged incident is labelled unresolved, never just open", () => {
    assert.equal(STATE_LABEL.incident, "Unresolved incident");
    assert.ok(!/^open/i.test(STATE_LABEL.incident));
  });
  it("a device's open incident is listed as related to it and does not change the device's own state", () => {
    const r = base({ collectors: [collector()], incidents: [incident({ subject: "desktop:c1" }), incident({ id: "si-bbbbbbbbbbbb", subject: "collector:other" })] });
    const c = one(r, "collector:c1");
    assert.equal(c.state, "reporting");
    assert.deepEqual(c.related.map((x) => x.id), ["si-aaaaaaaaaaaa"]);
    assert.equal(buildContacts(r).filter((x) => x.state === "incident").length, 2);
  });
  it("subjects map to the collector or tailnet device they name, and to nothing else", () => {
    assert.deepEqual(subjectTarget("desktop:c1"), { kind: "collector", id: "c1" });
    assert.deepEqual(subjectTarget("inventory:c1:tailnet"), { kind: "collector", id: "c1" });
    assert.deepEqual(subjectTarget("device:nABC"), { kind: "tailnet_device", id: "nABC" });
    for (const s of ["mission-control", "backups", "kuma", "task:t-1", "monitor:3"]) assert.equal(subjectTarget(s), null, s);
  });
  it("every contact has a source, a reason and a unique id", () => {
    const contacts = buildContacts(fixtureRecords(NOW));
    assert.ok(contacts.length >= 10);
    assert.equal(new Set(contacts.map((c) => c.id)).size, contacts.length);
    for (const c of contacts) { assert.ok(c.source.length > 5, c.id); assert.ok(c.reason.length > 5, c.id); }
    const counts = countByState(contacts);
    for (const s of ["reporting", "stale", "offline", "unknown", "incident"] as const) assert.ok(counts[s] >= 1, `the fixture exercises ${s}`);
  });
  it("rings follow recorded fields, and are not a claim about what a device is", () => {
    const r = base({
      collectors: [collector(), collector({ id: "c2", platform: "ubuntu" })], workers: [{ id: "w1", name: "W", createdAt: 1, lastSeen: NOW }],
      tailnet: tail([dev("a"), dev("b", { os: "iOS" }), dev("u")]), approvedTailnet: ["a", "b"],
      incidents: [incident({ ruleId: "tailnet.unfamiliar_device", subject: "device:u" }), incident({ id: "si-cccccccccccc", ruleId: "kuma.service_down", subject: "monitor:1" }), incident({ id: "si-dddddddddddd" })],
    });
    const ring = (id: string) => one(r, id).ring;
    assert.deepEqual(
      [ring("collector:c1"), ring("collector:c2"), ring("worker:w1"), ring("tailnet_device:a"), ring("tailnet_device:b"), ring("tailnet_device:u"), ring("incident:si-aaaaaaaaaaaa"), ring("incident:si-cccccccccccc"), ring("incident:si-dddddddddddd")],
      ["mc_host", "home_lab", "mc_host", "network", "iot_other", "unknown", "network", "home_lab", "mc_host"],
    );
  });
});

describe("placement is stable", () => {
  it("hashes ids the same way every time (FNV-1a, 32 bits)", () => {
    assert.equal(hash32("a"), 0xe40c292c);
    assert.equal(hash32(""), 0x811c9dc5);
    assert.equal(angleOf("collector:c1"), angleOf("collector:c1"));
  });
  it("a contact's place depends on its own id and ring only, not on who else is listed or in what order", () => {
    const records = fixtureRecords(NOW);
    const a = radarScene(buildContacts(records)).blips.find((b) => b.id === "collector:fx-desk")!;
    const fewer = radarScene(buildContacts({ ...records, workers: [], incidents: [], tailnet: [] })).blips.find((b) => b.id === "collector:fx-desk")!;
    const shuffled = radarScene([...buildContacts(records)].reverse()).blips.find((b) => b.id === "collector:fx-desk")!;
    assert.deepEqual(fewer, a);
    assert.deepEqual(shuffled, a);
    assert.deepEqual(place("collector:fx-desk", "mc_host"), { x: a.x, y: a.y, angle: a.angle });
  });
  it("angles are within a turn, and the ring sets the distance from the centre", () => {
    for (let i = 0; i < 500; i++) { const a = angleOf(`id-${i}`); assert.ok(a >= 0 && a < 360); }
    const radii = RINGS.map((r) => RING_RADIUS[r]);
    assert.deepEqual([...radii].sort((x, y) => x - y), radii, "rings run outwards in order");
    const p = place("x", "unknown");
    assert.ok(Math.abs(Math.hypot(p.x - 200, p.y - 200) - RING_RADIUS.unknown) < 0.1);
  });
});

describe("empty state and the sweep", () => {
  it("with no records there are no contacts, no blips and the plain empty message", () => {
    assert.deepEqual(buildContacts(base()), []);
    const s = radarScene([]);
    assert.deepEqual([s.empty, s.blips.length, s.emptyText], [true, 0, "No devices recorded yet"]);
    assert.equal(EMPTY_TEXT, "No devices recorded yet");
  });
  it("the sweep creates nothing: blips are exactly the contacts, whatever the sweep is doing", () => {
    const contacts = buildContacts(fixtureRecords(NOW));
    const first = radarScene(contacts);
    assert.deepEqual(first.blips.map((b) => b.id), contacts.map((c) => c.id));
    // radarScene takes the contacts only: there is no time, angle or random input a sweep could feed it.
    assert.equal(radarScene.length, 1);
    assert.deepEqual(radarScene(contacts), first, "drawn again later it is identical");
    assert.deepEqual(Object.keys(first.sweep).sort(), ["decorative", "periodSeconds"]);
    assert.equal(first.sweep.decorative, true);
    assert.ok(!JSON.stringify(first.sweep).includes("collector:"), "the sweep carries no contact");
    assert.equal(radarScene([]).blips.length, 0, "an empty radar stays empty with the sweep present");
  });
  it("the sweep stops under reduced motion, and the page adds no audio", () => {
    const css = readFileSync(new URL("../../../styles.css", import.meta.url), "utf8");
    assert.match(css, /@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.radar-sweep\s*\{\s*animation:\s*none/);
    const page = readFileSync(new URL("../../../components/mission/radar-page.tsx", import.meta.url), "utf8");
    for (const word of ["Audio", "AudioContext", "<audio", "speechSynthesis", "Math.random", "setInterval"]) assert.ok(!page.includes(word), `radar-page must not use ${word}`);
    assert.ok(!/style=\{\{/.test(page), "no inline style");
  });
  it("the page draws one blip per contact and has no other way to add one", () => {
    const page = readFileSync(new URL("../../../components/mission/radar-page.tsx", import.meta.url), "utf8");
    assert.equal(page.match(/data-contact=/g)?.length, 1);
    assert.ok(page.includes("blips.map"));
  });
});

describe("observatory", () => {
  const obs = (over = {}) => ({ ...fixtureObservatory(NOW), ...over });
  it("counts incidents first recorded in the last 24 hours and 7 days by severity, and what is open now", () => {
    const o = buildObservatory(obs());
    assert.deepEqual(o.incidents.map((w) => [w.windowLabel, w.total]), [["Last 24 hours", 3], ["Last 7 days", 6]]);
    assert.deepEqual(o.incidents[0]!.bySeverity, { info: 0, low: 1, medium: 2, high: 0, critical: 0 });
    assert.deepEqual(o.incidents[1]!.bySeverity, { info: 1, low: 2, medium: 2, high: 1, critical: 0 });
    assert.equal(o.openNow.total, 3);
  });
  it("counts incidents from their own list without any row limit", () => {
    const list = Array.from({ length: 5_000 }, (_, i) => ({ severity: "low" as const, firstSeen: NOW - 3 * HOUR, state: i < 3 ? ("open" as const) : ("resolved" as const) }));
    const c = countIncidents(NOW, list);
    assert.deepEqual([c.last24h.low, c.last7d.low, c.unresolved.low], [5_000, 5_000, 3]);
  });
  it("tells a failure from missing telemetry: a gap is not a failure, and a failure is not a gap", () => {
    const o = buildObservatory(obs());
    const desk = o.hosts.find((h) => h.id === "fx-desk")!;
    const lab = o.hosts.find((h) => h.id === "fx-lab")!;
    assert.deepEqual([desk.missingHours, desk.failureRecords], [0, 2], "reporting steadily, two failed readings recorded");
    assert.ok(lab.missingHours >= 2, "three hours of silence is missing telemetry");
    assert.equal(lab.failureRecords, 0, "silence records no failure");
    assert.equal(lab.freshness, "stale");
  });
  it("never counts history that retention removed as missing", () => {
    // Reported every 5 minutes for 24 hours, but only the newest 5 hours of rows are still kept.
    const times: number[] = [];
    for (let t = NOW; t >= NOW - 5 * HOUR; t -= 5 * MIN) times.push(t);
    const host = { ...obs().hosts[0]!, createdAt: NOW - 30 * 24 * HOUR, lastSeenAt: NOW - 20_000, recordTimes: times };
    const kept = buildObservatory({ ...obs(), hosts: [{ ...host, retainedFrom: NOW - 5 * HOUR }] }).hosts[0]!;
    assert.equal(kept.missingHours, 0);
    assert.ok(kept.unretainedHours >= 17, "the older hours are unknown, not missing");
    assert.ok(kept.hourly.slice(0, 15).every((h) => h.state === "unretained"));
    // The same rows with nothing pruned would be a real gap.
    assert.ok(buildObservatory({ ...obs(), hosts: [{ ...host, retainedFrom: null }] }).hosts[0]!.missingHours >= 17);
  });
  it("a host with no record at all is 'never', reports nothing about coverage, and its unregistered hours are not 'missing'", () => {
    const fresh = buildObservatory(obs()).hosts.find((h) => h.id === "fx-new")!;
    assert.deepEqual([fresh.freshness, fresh.lastSeenAt, fresh.coverageAsOf], ["never", null, null]);
    assert.ok(fresh.coverage.every((c) => c.reported === null), "unknown, not 'not reported'");
    assert.ok(fresh.hourly.slice(0, 20).every((h) => h.state === "not_registered"));
    assert.ok(fresh.missingHours <= 2, "only hours it existed for count");
    assert.equal(fresh.unretainedHours, 0);
  });
  it("says 'not reported' for coolant when the sample has no coolant value, and never substitutes another sensor", () => {
    const lab = buildObservatory(obs()).hosts.find((h) => h.id === "fx-lab")!;
    const cov = Object.fromEntries(lab.coverage.map((c) => [c.key, c.reported]));
    assert.equal(cov.coolant, false);
    assert.equal(cov.pump, false);
    assert.equal(cov.cpu_temp, true);
    assert.equal(coverageOf({ cpu: { percent: 5, tempC: 61 }, memory: { usedBytes: 1, totalBytes: 2 }, readings: [] }).coolant, false, "a CPU temperature is never coolant");
    assert.equal(coverageOf({ readings: [{ state: "live", values: { "coolant.temp": 31.5, "fan.cpu": 900 } }] }).coolant, true);
    assert.equal(coverageOf({ readings: [{ state: "unavailable", values: { "coolant.temp": 31.5 } }] }).coolant, false, "an unavailable group reports nothing");
    assert.equal(coverageOf({ readings: [{ state: "live", values: { "coolant.temp": null } }] }).coolant, false);
    assert.equal(coverageOf({ storage: [], docker: [] }).storage, false);
    assert.equal(coverageOf(null).cpu_use, false);
  });
});

describe("the responses parse with their schemas", () => {
  it("the radar and observatory shapes are accepted, and unexpected fields are refused", () => {
    const contacts = buildContacts(fixtureRecords(NOW));
    const radar = { at: NOW, contacts, counts: countByState(contacts), notes: [] };
    const full = { ...radar, provenance: "real" as const };
    assert.ok(radarSchema.safeParse(full).success);
    assert.ok(!radarSchema.safeParse(radar).success, "provenance is required");
    assert.ok(!radarSchema.safeParse({ ...full, extra: 1 }).success);
    assert.ok(!radarSchema.safeParse({ ...full, contacts: [{ ...contacts[0], state: "online" }] }).success, "no 'online' state exists");
    assert.ok(observatorySchema.safeParse({ ...buildObservatory(fixtureObservatory(NOW)), provenance: "real" }).success);
    assert.ok(!observatorySchema.safeParse({ ...buildObservatory(fixtureObservatory(NOW)), provenance: "live" }).success);
  });
});
