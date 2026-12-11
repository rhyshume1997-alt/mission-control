import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { characterIds } from "../characters/manifest.ts";
import type { CharacterStatus } from "../characters/office-state.ts";
import { normalizeTelemetry } from "../host/telemetry.ts";
import { buildOverview, noHome, type OverviewFacts } from "../integrations/overview.ts";
import { noEvidence } from "../integrations/status.ts";
import type { SysMonitoringView } from "../sys/monitoring.ts";
import { sysWindowsSecurity } from "../sys/windows-security.ts";
import { parseThresholds, DEFAULT_THRESHOLDS } from "../telemetry/thresholds.ts";
import { characterActivity } from "./activity.ts";
import { buildTabletFeed, safeText, type CollectorFacts, type TabletFacts } from "./feed.ts";
import { REASON_TEXT } from "./codes.ts";
import { intersects, placeCharacters, violations, type CharacterSlot, type Rect } from "./placement.ts";

const NOW = 1_800_000_000_000;
const MIN = 60_000;
const notConnected: SysMonitoringView = { source: "uptime-kuma", status: "not_connected", presence: "not_connected", reason: "No verified monitoring source is connected yet, so Sys reports nothing.", statusPage: null, lastReportAt: null, lastSuccessfulAt: null, counts: null, monitors: [], truncated: false } as unknown as SysMonitoringView;
const overviewFacts = (patch: Partial<OverviewFacts> = {}): OverviewFacts => ({ now: NOW, simulated: false, monitoring: notConnected, collectors: [], workers: [], recentLeases: [], approvals: { pending: [], demonstrationPending: 0 }, business: { liveFlag: true, live: [], demonstration: [] }, n8n: { configured: false, evidence: noEvidence(5 * MIN), view: null, keyScope: null, readAt: null, failure: null, address: null }, home: noHome(), ...patch });

const sample = (at: number, over: Record<string, unknown> = {}) => ({ at, payload: normalizeTelemetry({ cpu: { percent: 30, tempC: null }, memory: { usedBytes: 8e9, totalBytes: 32e9 }, storage: [{ mount: "C:", usedBytes: 40, totalBytes: 100 }], network: { rxBytesPerSec: 5000, txBytesPerSec: 1000 }, gpu: { name: "RTX", utilPercent: 10, tempC: 44, powerW: 40, vramUsedBytes: 4e9, vramTotalBytes: 16e9, source: "nvidia-smi" }, uptimeSec: 5000, ...over }, at)! });
const collector = (id: string, platform: string, samples: CollectorFacts["samples"], over: Partial<CollectorFacts> = {}): CollectorFacts => ({ inventoryId: id, name: id, platform, intervalSec: 30, lastHeartbeatAt: samples[0]?.at ?? null, revoked: false, samples, ...over });
const facts = (over: Partial<TabletFacts> = {}): TabletFacts => ({
  now: NOW, simulated: false, collectors: [], thresholds: DEFAULT_THRESHOLDS, thresholdProblems: [],
  security: sysWindowsSecurity(null, null, NOW), monitoring: notConnected, overview: buildOverview(overviewFacts()), characters: [], ...over,
});
const status = (id: string, over: Partial<CharacterStatus> = {}): CharacterStatus => ({ id: id as CharacterStatus["id"], presence: "available", state: "idle", reason: "SECRET TASK TITLE", place: "station", taskId: null, partner: null, oneShot: null, counts: { running: 0, waiting: 0, queued: 0 }, ...over });

describe("the tablet feed: honesty", () => {
  it("with no collectors and nothing set up it shows no readings and never claims things are fine", () => {
    const feed = buildTabletFeed(facts());
    assert.equal(feed.workstation.status, "not_connected");
    assert.equal(feed.lenovo.status, "not_connected");
    assert.deepEqual(feed.workstation.readings, []);
    assert.equal(feed.security.current, false);
    assert.equal(feed.energy.state, "not_configured");
    const head = feed.briefing[0]!;
    assert.match(head.text, /cannot/i);
    assert.doesNotMatch(feed.briefing.map((b) => b.text).join(" "), /all (clear|secure|well)|everything.*(fine|secure)/i);
    assert.doesNotMatch(head.text, /within range|past no limit/i);
  });

  it("fresh readings are live, with source, unit and time", () => {
    const feed = buildTabletFeed(facts({ collectors: [collector("workstation", "windows", [sample(NOW - 5_000)])] }));
    const gpu = feed.workstation.readings.find((r) => r.key === "gpu.util")!;
    assert.equal(feed.workstation.status, "current");
    assert.equal(gpu.availability, "live");
    assert.equal(gpu.value, 10);
    assert.equal(gpu.unit, "%");
    assert.equal(gpu.source, "nvidia_smi");
    assert.equal(gpu.measuredAt, NOW - 5_000);
  });

  it("when the collector goes quiet every reading becomes stale with no current value", () => {
    const feed = buildTabletFeed(facts({ collectors: [collector("workstation", "windows", [sample(NOW - 20 * MIN)], { lastHeartbeatAt: NOW - 20 * MIN })] }));
    assert.equal(feed.workstation.status, "offline");
    for (const r of feed.workstation.readings.filter((x) => x.measuredAt !== null)) {
      assert.equal(r.availability, "stale", r.key);
      assert.equal(r.value, null, r.key);
    }
    assert.match(feed.briefing.map((b) => b.text).join(" "), /not showing its readings as current/);
    assert.equal(JSON.stringify(feed).includes("lastValue\":null"), true);
  });

  it("HWiNFO absent: the temperature rows say unavailable with the collector's reason, and nothing is invented", () => {
    const s = sample(NOW - 2_000);
    s.payload.readings = [{ source: "hwinfo", at: NOW - 2_000, state: "unavailable", reason: "HWiNFO shared memory not enabled", values: {}, missing: { "cpu.temp": "unavailable", "pump.rpm": "unavailable", "coolant.temp": "unavailable", "cpu.power": "unavailable" } }];
    const feed = buildTabletFeed(facts({ collectors: [collector("workstation", "windows", [s])] }));
    for (const key of ["cpu.temp", "pump.rpm", "coolant.temp", "cpu.power"]) {
      const r = feed.workstation.readings.find((x) => x.key === key)!;
      assert.equal(r.availability, "unavailable", key);
      assert.equal(r.value, null, key);
      assert.equal(r.reason, "HWiNFO readings unavailable.");
      assert.equal(r.reasonCode, "hwinfo_unavailable");
      assert.equal(r.level, "unknown");
    }
    assert.match(feed.briefing.map((b) => b.text).join(" "), /HWiNFO readings unavailable/);
  });

  it("an older collector that sends no readings block still shows every expected sensor, as unavailable", () => {
    const feed = buildTabletFeed(facts({ collectors: [collector("workstation", "windows", [sample(NOW - 1_000)])] }));
    assert.equal(feed.workstation.readings.find((r) => r.key === "pump.rpm")!.availability, "unavailable");
    assert.equal(feed.workstation.readings.find((r) => r.key === "coolant.temp")!.value, null);
  });

  it("a live temperature with no configured threshold says so and is never 'ok'", () => {
    const s = sample(NOW - 1_000);
    s.payload.readings = [{ source: "hwinfo", at: NOW - 1_000, state: "live", values: { "cpu.temp": 71, "coolant.temp": 33 } }];
    const feed = buildTabletFeed(facts({ collectors: [collector("workstation", "windows", [s])] }));
    const cpu = feed.workstation.readings.find((r) => r.key === "cpu.temp")!;
    const coolant = feed.workstation.readings.find((r) => r.key === "coolant.temp")!;
    assert.equal(cpu.value, 71);
    assert.equal(cpu.level, "no_threshold");
    assert.equal(coolant.value, 33);
    assert.notEqual(coolant.label, cpu.label);
  });

  it("configured thresholds raise the briefing, ranked above plain missing data", () => {
    const s = sample(NOW - 1_000, { gpu: { name: "RTX", utilPercent: 10, tempC: 88, powerW: 40, vramUsedBytes: 4e9, vramTotalBytes: 16e9, source: "nvidia-smi" } });
    const thresholds = parseThresholds({ "gpu.temp": { warnAbove: 80, criticalAbove: 85, reliability: "high" } }).config;
    const feed = buildTabletFeed(facts({ thresholds, collectors: [collector("workstation", "windows", [s])] }));
    const first = feed.briefing[1]!;
    assert.equal(first.severity, "attention");
    assert.match(first.text, /gpu temperature is 88 °C/);
    assert.match(feed.briefing[0]!.text, /needs attention/);
    const order = feed.briefing.slice(1).map((b) => b.severity);
    assert.deepEqual(order, [...order].sort((a, b) => ["attention", "notice", "missing", "info"].indexOf(a) - ["attention", "notice", "missing", "info"].indexOf(b)));
  });

  it("the Lenovo: CPU, memory, disk, uptime and containers come from what it already reports; the rest is unavailable", () => {
    const s = sample(NOW - 3_000, { gpu: null, docker: [{ name: "secret-container-name", status: "Up 3 hours", health: "healthy" }] });
    const feed = buildTabletFeed(facts({ collectors: [collector("lenovo", "ubuntu", [s])] }));
    const by = (k: string) => feed.lenovo.readings.find((r) => r.key === k)!;
    assert.equal(by("cpu.util").value, 30);
    assert.equal(by("docker.running").value, 1);
    assert.equal(by("cpu.temp").availability, "unavailable");
    assert.ok(feed.lenovo.readings.every((r) => r.source !== "nvidia_smi"));
    assert.doesNotMatch(JSON.stringify(feed), /secret-container-name/, "container names do not leave the host");
  });

  it("history: gaps stay gaps, and stale-only data gives no series", () => {
    const samples = [0, 1, 2, 10, 11].map((i) => sample(NOW - i * 10 * MIN * 0.1 - 1000));
    const feed = buildTabletFeed(facts({ collectors: [collector("workstation", "windows", samples)] }));
    const cpu = feed.workstation.history.find((h) => h.key === "cpu.util")!;
    assert.equal(cpu.avg.length, 36);
    assert.ok(cpu.avg.some((v) => v === null));
    assert.ok(cpu.coverage < 1);
    const none = buildTabletFeed(facts({ collectors: [collector("workstation", "windows", [sample(NOW - 5 * 3_600_000)])] }));
    assert.equal(none.workstation.history.length, 0);
  });

  it("services use the five-state model and a degraded one is called out", () => {
    const feed = buildTabletFeed(facts({ overview: buildOverview(overviewFacts({ monitoring: { ...notConnected, status: "current", presence: "available", reason: "Watching.", lastReportAt: NOW - MIN, lastSuccessfulAt: NOW - MIN, counts: { online: 1, offline: 1, pending: 0, maintenance: 0, stale: 0, unknown: 0, unmonitored: 0 }, monitors: [] } as unknown as SysMonitoringView })) }));
    assert.ok(feed.services.summary.degraded >= 1);
    assert.equal(feed.services.items[0]!.state, "degraded");
    assert.match(feed.briefing.map((b) => b.text).join(" "), /degraded or unavailable/);
  });

  it("energy shows Not configured until set up", () => {
    const feed = buildTabletFeed(facts());
    assert.equal(feed.energy.label, "Not configured");
    assert.deepEqual(feed.energy.readings, []);
    assert.match(feed.briefing.map((b) => b.text).join(" "), /Energy is not configured/);
  });

  it("security: VPN is 'not reported', and a not-connected Sys never reads as secure", () => {
    const feed = buildTabletFeed(facts());
    assert.equal(feed.security.vpn.value, "not reported");
    assert.equal(feed.security.state, "not_connected");
    assert.doesNotMatch(feed.security.headline, /nothing flagged|secure/i);
  });

  it("free text from other systems is cut and cleaned, and no task text rides on the activity rows", () => {
    assert.equal(safeText("a<b>\u0007c   d", 10), "a b c d");
    const feed = buildTabletFeed(facts({ characters: [status("claude", { presence: "live", state: "build", counts: { running: 1, waiting: 0, queued: 0 } })] }));
    assert.doesNotMatch(JSON.stringify(feed), /SECRET TASK TITLE/);
  });

  it("threshold problems are a count only; their text stays on the operator pages", () => {
    const feed = buildTabletFeed(facts({ thresholdProblems: Array.from({ length: 20 }, (_, i) => `problem ${i}`) }));
    assert.equal(feed.thresholdProblems, 20);
    assert.doesNotMatch(JSON.stringify(feed), /problem 1/);
  });
});

describe("character activity", () => {
  it("only real work counts: working needs a running task, waiting needs an approval or review", () => {
    const rows = characterActivity([
      status("claude", { presence: "live", state: "build", counts: { running: 2, waiting: 0, queued: 0 } }),
      status("gemini", { presence: "live", state: "wait", place: "approvals", taskId: "t", counts: { running: 0, waiting: 1, queued: 0 } }),
      status("qwen", { presence: "available", state: "wait", counts: { running: 0, waiting: 0, queued: 3 } }),
      status("grok", { presence: "disconnected", state: "sleep" }),
      status("ozo", { presence: "live", state: "think" }),
    ]);
    const get = (id: string) => rows.find((r) => r.id === id)!;
    assert.equal(get("claude").activity, "working");
    assert.equal(get("claude").anchor, "workstation");
    assert.equal(get("gemini").activity, "waiting");
    assert.equal(get("gemini").anchor, "services");
    assert.equal(get("qwen").activity, "idle", "queued work has not started");
    assert.equal(get("grok").activity, "offline");
    assert.equal(get("ozo").activity, "working");
    assert.equal(get("ozo").anchor, "briefing");
    assert.equal(get("meta").activity, "offline", "a character with no status is not shown busy");
    assert.equal(rows.length, characterIds.length);
  });
});

describe("character placement never covers a reading", () => {
  const cards = (w: number, h: number, portrait: boolean): { lane: Rect; reserved: Rect[]; anchors: Record<string, Rect> } => {
    const laneSize = 120;
    if (!portrait) {
      const main = w - laneSize;
      const col = main / 3;
      const reserved = [0, 1, 2].flatMap((c) => [0, 1].map((r): Rect => ({ x: c * col + 4, y: r * (h / 2) + 4, w: col - 8, h: h / 2 - 8 })));
      return { lane: { x: main, y: 0, w: laneSize, h }, reserved, anchors: { workstation: reserved[0]!, services: reserved[3]!, briefing: reserved[5]! } };
    }
    const main = h - laneSize;
    const row = main / 3;
    const reserved = [0, 1, 2].flatMap((r) => [0, 1].map((c): Rect => ({ x: c * (w / 2) + 4, y: r * row + 4, w: w / 2 - 8, h: row - 8 })));
    return { lane: { x: 0, y: main, w, h: laneSize }, reserved, anchors: { workstation: reserved[0]!, services: reserved[3]!, briefing: reserved[5]! } };
  };
  const slots = (n: number): CharacterSlot[] => characterIds.slice(0, n).map((id, i) => ({ id, anchor: i === 0 ? "briefing" : i % 2 ? "workstation" : "services", size: { w: 96, h: 112 } }));

  for (const [w, h, portrait] of [[1340, 800, false], [1440, 900, false], [1024, 768, false], [800, 1340, true], [768, 1024, true]] as const) {
    it(`${w}x${h}: all eight characters at once overlap nothing`, () => {
      const geo = cards(w, h, portrait);
      const input = { ...geo, axis: portrait ? ("x" as const) : ("y" as const), characters: slots(8) };
      const out = placeCharacters(input);
      assert.deepEqual(violations(out, input), []);
      for (const p of out.filter((x) => x.placed)) for (const r of geo.reserved) assert.equal(intersects(p, r), false, p.id);
      assert.ok(out.filter((p) => p.placed).length >= 3, "at least a few fit");
    });
  }

  it("a character that does not fit is left out, never squeezed over a reading", () => {
    const geo = cards(1340, 800, false);
    const input = { ...geo, lane: { ...geo.lane, h: 200 }, axis: "y" as const, characters: slots(8) };
    const out = placeCharacters(input);
    assert.deepEqual(violations(out, input), []);
    assert.ok(out.some((p) => !p.placed));
  });

  it("a character too big for the lane is not placed, and one sits level with its card when there is room", () => {
    const geo = cards(1340, 800, false);
    const big = placeCharacters({ ...geo, axis: "y", characters: [{ id: "ozo", anchor: "briefing", size: { w: 300, h: 100 } }] });
    assert.equal(big[0]!.placed, false);
    const one = placeCharacters({ ...geo, axis: "y", characters: [{ id: "claude", anchor: "workstation", size: { w: 96, h: 112 } }] });
    assert.equal(one[0]!.placed, true);
    assert.equal(one[0]!.displaced, false);
    assert.ok(Math.abs(one[0]!.y + 56 - (geo.anchors.workstation!.y + geo.anchors.workstation!.h / 2)) < 30 || one[0]!.y === 0);
  });

  it("a lane that overlaps a reading is caught: nothing is placed on the overlap", () => {
    const geo = cards(1340, 800, false);
    const bad = { lane: { x: 800, y: 0, w: 400, h: 800 }, reserved: geo.reserved, anchors: geo.anchors, axis: "y" as const, characters: slots(4) };
    const out = placeCharacters(bad);
    assert.deepEqual(violations(out, bad), []);
  });
});

// ---- no upstream free text reaches the tablet ----
const SENT = {
  task: "Pay invoice for Acme Ltd",
  address: "12 Acacia Avenue, Leeds LS1 4AB",
  path: "C:\\Users\\rhysh\\secret\\notes.txt",
  email: "owner.private@example.com",
  token: ["sk", "live", "ZXCVBNM12345qwerty67890"].join("_"),
  container: "postgres-prod-ledger",
};
const ALL = Object.values(SENT);
const leaks = (text: string) => ALL.filter((v) => text.includes(v) || text.toLowerCase().includes(v.toLowerCase())).concat(/acme|acacia|rhysh|private@|sk_live|ledger/i.test(text) ? ["pattern"] : []);

describe("the tablet feed: no free text from other systems", () => {
  const poisoned = (): TabletFacts => {
    const at = NOW - 2_000;
    const payload = normalizeTelemetry({
      cpu: { percent: 30, tempC: null }, memory: { usedBytes: 8e9, totalBytes: 32e9 },
      storage: [{ mount: SENT.path, usedBytes: 90, totalBytes: 100 }, { mount: SENT.address, usedBytes: 10, totalBytes: 100 }],
      network: { rxBytesPerSec: 5000, txBytesPerSec: 1000 }, gpu: null, uptimeSec: 100,
      docker: [{ name: SENT.container, status: `Up ${SENT.task}`, health: "unhealthy" }],
      readings: [
        { source: "hwinfo", at, state: "unavailable", reason: `${SENT.path} ${SENT.email} ${SENT.token}`, values: {}, missing: { "cpu.temp": "unavailable", "pump.rpm": "unavailable" } },
        { source: "nvidia_smi", at, state: "live", reason: SENT.task, values: { "gpu.temp": 70, [`drive.temp.${"ledger_db"}`]: 40, "fan.sentinel": 900 }, labels: { "fan.sentinel": SENT.address, [`drive.temp.${"ledger_db"}`]: SENT.email } },
      ],
    }, at)!;
    const lenovoPayload = normalizeTelemetry({ cpu: { percent: 5, tempC: null }, memory: { usedBytes: 1e9, totalBytes: 8e9 }, storage: [], network: null, gpu: null, uptimeSec: 5, docker: [{ name: SENT.container, status: SENT.task, health: null }] }, at)!;
    const overview = buildOverview(overviewFacts({
      collectors: [{ id: SENT.token, name: SENT.email, platform: SENT.path, lastHeartbeatAt: NOW - 1000, intervalSec: 30 }],
      workers: [{ id: SENT.container, name: SENT.address, online: true, lastSeen: NOW, upgradeNeeded: false, leases: [{ taskId: "t", title: SENT.task, executor: "x", expiresAt: NOW + 1000 }] }],
      approvals: { pending: [{ id: "a", kind: "send_message", taskId: "t", taskTitle: SENT.task, createdAt: NOW - 1000, expiresAt: NOW + 5000 }], demonstrationPending: 0 },
      business: { liveFlag: true, live: [{ adapter: "x", label: SENT.address, workspaces: 1, approved: 1, lastRefreshAt: NOW - 1000, lastStatus: SENT.email }], demonstration: [{ adapter: "y", label: SENT.task }] },
    }));
    const services = [
      ...overview.services.filter((s) => s.id !== "home-assistant").map((s) => ({ ...s, name: `${SENT.container} ${s.name}`, group: SENT.path, reason: SENT.task, label: SENT.email })),
      { id: SENT.token, name: SENT.container, group: SENT.address, state: "degraded", label: SENT.email, stale: false, evidenceAt: NOW, reason: SENT.token },
      { id: "home-assistant", name: SENT.address, group: SENT.path, state: "operational", label: SENT.task, stale: false, evidenceAt: NOW - 1000, reason: SENT.email },
    ];
    const home = { configured: true, readAt: NOW - 1000, estimateTodayPence: 123, evidence: noEvidence(MIN), groups: [{ id: SENT.token, name: SENT.address, configured: true, readings: [
      { id: "usage-power", label: SENT.email, ok: true, value: 450, unit: SENT.path, reason: SENT.task, updatedAt: NOW - 30_000, reportedAt: null, liveAt: NOW - 30_000 },
      { id: "sensor.sentinel_entity", label: SENT.address, ok: true, value: SENT.token, unit: "W", reason: SENT.email, updatedAt: NOW - 30_000, reportedAt: null, liveAt: NOW - 30_000 },
      { id: "battery-soc", label: SENT.container, ok: false, value: null, unit: null, reason: SENT.address, updatedAt: null, reportedAt: null, liveAt: null },
    ] }] };
    const sec = { source: "windows-security", device: SENT.container, status: "current", presence: "available", reason: SENT.task, lastReportAt: NOW - 1000, lastSuccessfulAt: NOW - 1000, attention: [SENT.task, SENT.path], notRead: [SENT.address],
      reading: { observedAt: NOW - 1000, intervalSec: 60, windowHours: 24, state: "ok", reason: SENT.email, defender: { state: "ok", antivirusEnabled: true, signaturesOutOfDate: false }, products: null, firewall: { state: "ok", profiles: [{ name: SENT.container, enabled: true }] }, events: [], counts: { counted: 3 }, threats: null, sysmon: null, truncated: false } } as never;
    const monitoring = { ...notConnected, status: "current", presence: "available", reason: SENT.task, counts: { online: 1, offline: 1, pending: 0, maintenance: 0, stale: 0, unknown: 0, unmonitored: 0 }, monitors: [{ name: SENT.container, status: "offline", reason: SENT.address }] } as unknown as SysMonitoringView;
    return facts({
      collectors: [collector("workstation", "windows", [{ at, payload }], { name: SENT.container }), collector("lenovo", "ubuntu", [{ at, payload: lenovoPayload }], { name: SENT.email })],
      thresholds: { ...DEFAULT_THRESHOLDS, "gpu.temp": { warnAbove: 60, criticalAbove: 80, reliability: "unverified", note: SENT.address } }, thresholdProblems: [SENT.token, `${SENT.path}: ${SENT.email}`],
      security: sec, monitoring, overview: { services, home, approvals: { pending: 1 } } as never,
      characters: [status("claude", { presence: "live", state: "build", reason: SENT.task, counts: { running: 1, waiting: 0, queued: 0 } }), status("ozo", { reason: SENT.address })],
    });
  };

  it("no planted task title, address, path, email, token or container name appears anywhere in the feed or briefing", () => {
    const feed = buildTabletFeed(poisoned());
    assert.deepEqual(leaks(JSON.stringify(feed)), []);
    assert.deepEqual(leaks(feed.briefing.map((b) => b.text).join("\n")), []);
    // The planted facts did take effect, so the test is not passing because nothing was read.
    assert.equal(feed.workstation.readings.find((r) => r.key === "gpu.temp")!.value, 70);
    assert.equal(feed.workstation.readings.find((r) => r.key === "gpu.temp")!.level, "warn");
    assert.ok(feed.services.items.some((i) => i.state === "degraded"));
    assert.equal(feed.energy.readings.find((r) => r.id === "usage-power")!.value, 450);
    assert.equal(feed.thresholdProblems, 2);
  });

  it("family sensors are renumbered, energy keeps only known sensors with fixed labels, services use fixed names", () => {
    const feed = buildTabletFeed(poisoned());
    const keys = feed.workstation.readings.map((r) => r.key);
    assert.ok(keys.includes("disk.used.1") && keys.includes("disk.used.2") && keys.includes("fan.1"));
    assert.ok(!keys.some((k) => /sentinel|ledger|users/i.test(k)));
    assert.deepEqual(feed.energy.readings.map((r) => r.id).sort(), ["battery-soc", "usage-power"]);
    assert.deepEqual(feed.energy.readings.find((r) => r.id === "usage-power"), { id: "usage-power", label: "Power now", value: 450, unit: "W", ok: true, updatedAt: NOW - 30_000, liveAt: NOW - 30_000, reasonCode: null, reason: null });
    for (const s of feed.services.items) assert.ok(["n8n automation", "Home Assistant", "Notifications", "Uptime Kuma", "Device collectors", "Workers", "Business integrations", "Demonstration integrations", "Other services"].includes(s.name), s.name);
    assert.deepEqual(feed.security.facts.map((f) => f.label).filter((l) => /Sentinel|ledger/i.test(l)), []);
  });

  it("every reason on the feed is one of the fixed messages", () => {
    const feed = buildTabletFeed(poisoned());
    const fixed = new Set(Object.values(REASON_TEXT));
    for (const m of [feed.workstation, feed.lenovo]) for (const r of m.readings) if (r.reason !== null) assert.ok(fixed.has(r.reason), r.reason);
  });
});

// ---- inherited keys, energy freshness, aggregate evidence ----
const svc = (over: Record<string, unknown>) => ({ id: "x", name: "N", group: "g", state: "operational", label: "L", stale: false, evidenceAt: NOW - MIN, reason: "r", ...over });
const homeWith = (readings: Record<string, unknown>[], readAt = NOW - 1000) => ({ configured: true, readAt, estimateTodayPence: 50, evidence: noEvidence(MIN), groups: [{ id: "electricity", name: "n", configured: true, readings }] });
const energyFeed = (readings: Record<string, unknown>[], readAt = NOW - 1000) => buildTabletFeed(facts({ overview: { services: [svc({ id: "home-assistant" })], home: homeWith(readings, readAt), approvals: { pending: 0 } } as never })).energy;
const rd = (id: string, over: Record<string, unknown> = {}) => { const o = { id, label: "x", ok: true, value: 100, unit: "W", reason: null, updatedAt: NOW - 30_000, ...over }; return { reportedAt: null, ...o, liveAt: "liveAt" in over ? over.liveAt : o.updatedAt }; };

describe("the tablet feed: inherited object keys are never trusted", () => {
  const ODD = ["constructor", "toString", "__proto__", "hasOwnProperty", "valueOf"];
  it("odd service ids and states are grouped or rejected, and never crash or borrow a fixed label", () => {
    const services = [...ODD.map((id) => svc({ id })), ...ODD.map((state) => svc({ id: `s-${state}`, state })), svc({ id: "n8n", state: "constructor" })];
    const feed = buildTabletFeed(facts({ overview: { services, home: homeWith([]), approvals: { pending: 0 } } as never }));
    assert.deepEqual(feed.services.items.map((i) => i.name), ["Other services"]);
    assert.equal(feed.services.items[0]!.count, 5);
    assert.equal(feed.services.total, 5 + 0);
    for (const k of ODD) assert.doesNotMatch(JSON.stringify(feed.services), new RegExp(`"${k}"`));
  });
  it("odd energy sensor ids are dropped", () => {
    const e = energyFeed([...ODD.map((id) => rd(id)), rd("usage-power")]);
    assert.deepEqual(e.readings.map((r) => r.id), ["usage-power"]);
  });
  it("an odd integration state on home-assistant is not configured, not a crash", () => {
    const feed = buildTabletFeed(facts({ overview: { services: [svc({ id: "home-assistant", state: "__proto__" })], home: homeWith([rd("usage-power")]), approvals: { pending: 0 } } as never }));
    assert.equal(feed.energy.configured, false);
  });
});

describe("the tablet feed: energy is current only by its own sensor's update time", () => {
  it("a fresh sensor is current; an old one is not, with the reason kept apart from 'never said when'", () => {
    const e = energyFeed([rd("usage-power", { updatedAt: NOW - 20 * MIN }), rd("usage-energy", { value: 3, unit: "kWh", updatedAt: NOW - 20 * MIN }), rd("solar-power", { updatedAt: null }), rd("battery-power", { updatedAt: NOW + 10 * MIN }), rd("battery-soc", { updatedAt: NOW - 3 * 3_600_000 }), rd("sunshine-status", { value: true, updatedAt: NOW - 3_600_000 })]);
    const by = (id: string) => e.readings.find((r) => r.id === id)!;
    assert.equal(by("usage-power").ok, false);           // power: 15 minute limit
    assert.equal(by("usage-power").reasonCode, "not_updated");
    assert.equal(by("usage-power").value, null);
    assert.equal(by("usage-energy").ok, true);           // energy counter: 2 hour limit
    assert.equal(by("solar-power").reasonCode, "no_update_time");
    assert.equal(by("battery-power").reasonCode, "clock_ahead");
    assert.equal(by("battery-soc").reasonCode, "not_updated");
    assert.equal(by("sunshine-status").ok, true);        // on/off: 24 hour limit
    assert.equal(e.current, true);
    assert.equal(e.estimateTodayPence, 50);
  });
  it("a recent fetch does not make an old sensor current; nothing current means energy is not current", () => {
    const e = energyFeed([rd("usage-power", { updatedAt: NOW - 3_600_000 }), rd("usage-energy", { updatedAt: null })], NOW - 1000);
    assert.equal(e.current, false);
    assert.equal(e.estimateTodayPence, null);
    assert.ok(e.readings.every((r) => r.value === null));
  });
  it("an old fetch makes every reading not current, however fresh the sensor says it is", () => {
    const e = energyFeed([rd("usage-power")], NOW - 30 * MIN);
    assert.equal(e.readings[0]!.reasonCode, "not_read");
    assert.equal(e.current, false);
  });
});

describe("the tablet feed: grouped services show the worst state and the oldest evidence", () => {
  it("a healthy fresh member does not freshen a stale one, and no evidence anywhere means none shown", () => {
    const feed = buildTabletFeed(facts({ overview: { services: [svc({ id: "collector:a", evidenceAt: NOW - 3_600_000, stale: true, state: "degraded" }), svc({ id: "collector:b", evidenceAt: NOW - 1000 })], home: homeWith([]), approvals: { pending: 0 } } as never }));
    const row = feed.services.items.find((i) => i.name === "Device collectors")!;
    assert.equal(row.state, "degraded");
    assert.equal(row.stale, true);
    assert.equal(row.evidenceAt, NOW - 3_600_000);
    const none = buildTabletFeed(facts({ overview: { services: [svc({ id: "worker:a", evidenceAt: null }), svc({ id: "worker:b", evidenceAt: NOW - 1000 })], home: homeWith([]), approvals: { pending: 0 } } as never }));
    assert.equal(none.services.items.find((i) => i.name === "Workers")!.evidenceAt, null);
  });
});

describe("the tablet feed: the specific freshness reason survives the pipeline", () => {
  it("a reading Home Assistant's client rejected as too old shows as not updated, and one with no time as no update time, never as a source error", () => {
    const e = energyFeed([
      rd("usage-power", { ok: false, value: null, unit: null, reason: "It last changed 90 minutes ago, which is too old to count as current.", updatedAt: NOW - 90 * MIN }),
      rd("solar-power", { ok: false, value: null, unit: null, reason: "Home Assistant has no such entity.", updatedAt: null, liveAt: null }),
      rd("battery-power", { ok: false, value: null, unit: null, reason: "Its update time is in the future, so the clock cannot be trusted.", updatedAt: NOW + 20 * MIN }),
      rd("battery-soc", { ok: false, value: null, unit: null, reason: "Its unit is not %." }),
    ]);
    const code = (id: string) => e.readings.find((r) => r.id === id)!.reasonCode;
    assert.equal(code("usage-power"), "not_updated");
    assert.equal(code("solar-power"), "no_update_time");
    assert.equal(code("battery-power"), "clock_ahead");
    assert.equal(code("battery-soc"), "source_error"); // fresh, but unusable: that one really is a source problem
  });
  it("freshness uses last_reported over last_updated: a steady sensor that keeps reporting stays current", () => {
    const e = energyFeed([rd("usage-power", { updatedAt: NOW - 3 * 3_600_000, reportedAt: NOW - MIN, liveAt: NOW - MIN })]);
    assert.equal(e.readings[0]!.ok, true);
    assert.equal(e.readings[0]!.liveAt, NOW - MIN);
  });
  it("the fetch time never stands in for a missing sensor time", () => {
    const e = energyFeed([rd("usage-power", { updatedAt: null, liveAt: null })], NOW - 1000);
    assert.equal(e.readings[0]!.ok, false);
    assert.equal(e.readings[0]!.reasonCode, "no_update_time");
  });
});
