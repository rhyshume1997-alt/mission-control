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
      assert.equal(r.reason, "HWiNFO shared memory not enabled");
      assert.equal(r.level, "unknown");
    }
    assert.match(feed.briefing.map((b) => b.text).join(" "), /HWiNFO shared memory not enabled/);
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

  it("the thresholds problems are shown, bounded", () => {
    const feed = buildTabletFeed(facts({ thresholdProblems: Array.from({ length: 20 }, (_, i) => `problem ${i}`) }));
    assert.equal(feed.thresholdProblems.length, 5);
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
