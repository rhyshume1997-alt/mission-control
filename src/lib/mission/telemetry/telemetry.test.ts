import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeTelemetry } from "../host/telemetry.ts";
import { diskSuffix, legacyGroups } from "./legacy.ts";
import { describeAge, isCurrent, judge, normalizeGroups, readingsFrom, type ReadingGroup } from "./reading.ts";
import { sensorDef } from "./registry.ts";
import { summarise } from "./history.ts";
import { assessReading, DEFAULT_THRESHOLDS, parseThresholds } from "./thresholds.ts";

const NOW = 1_800_000_000_000;
const STALE = 90_000;
const group = (over: Partial<ReadingGroup> = {}): ReadingGroup => ({ source: "nvidia_smi", at: NOW - 5_000, state: "live", values: { "gpu.util": 12, "gpu.temp": 46 }, ...over });

test("a recent reading is live and carries its source, unit and time", () => {
  const r = judge(group(), "gpu.temp", NOW, STALE)!;
  assert.equal(r.availability, "live");
  assert.equal(r.value, 46);
  assert.equal(r.unit, "°C");
  assert.equal(r.source, "nvidia_smi");
  assert.equal(r.measuredAt, NOW - 5_000);
  assert.equal(r.ageMs, 5_000);
  assert.equal(isCurrent(r), true);
});

test("a stale reading is never current: its value is null and the old number is only 'last seen'", () => {
  const r = judge(group({ at: NOW - 10 * 60_000 }), "gpu.temp", NOW, STALE)!;
  assert.equal(r.availability, "stale");
  assert.equal(r.value, null);
  assert.equal(r.lastValue, 46);
  assert.equal(isCurrent(r), false);
  assert.match(r.reason!, /10 minutes ago/);
});

test("a reading exactly at the stale limit is still live, one millisecond past it is stale", () => {
  assert.equal(judge(group({ at: NOW - STALE }), "gpu.util", NOW, STALE)!.availability, "live");
  assert.equal(judge(group({ at: NOW - STALE - 1 }), "gpu.util", NOW, STALE)!.availability, "stale");
});

test("a source clock ahead of ours is not believed", () => {
  const r = judge(group({ at: NOW + 10 * 60_000 }), "gpu.util", NOW, STALE)!;
  assert.equal(r.availability, "stale");
  assert.equal(r.value, null);
});

test("an unavailable source gives no value, with the reason it gave", () => {
  const g: ReadingGroup = { source: "hwinfo", at: NOW, state: "unavailable", reason: "HWiNFO shared memory not enabled", values: {}, missing: { "cpu.temp": "unavailable", "pump.rpm": "unavailable" } };
  const rs = readingsFrom([g], NOW, STALE);
  assert.deepEqual(rs.map((r) => r.key).sort(), ["cpu.temp", "pump.rpm"]);
  for (const r of rs) { assert.equal(r.availability, "unavailable"); assert.equal(r.value, null); assert.equal(r.reason, "HWiNFO shared memory not enabled"); }
});

test("one sensor can be unsupported while the source is live", () => {
  const g = group({ values: { "gpu.util": 3, "gpu.hotspot": null }, missing: { "gpu.hotspot": "unsupported" } });
  assert.equal(judge(g, "gpu.hotspot", NOW, STALE)!.availability, "unsupported");
  assert.equal(judge(g, "gpu.util", NOW, STALE)!.availability, "live");
});

test("a null value is never turned into zero", () => {
  const r = judge(group({ values: { "gpu.util": null } }), "gpu.util", NOW, STALE)!;
  assert.equal(r.value, null);
  assert.notEqual(r.availability, "live");
});

test("a later group wins for the same key, so a failed richer source overrides a stale legacy number", () => {
  const legacy = group({ values: { "gpu.util": 50 } });
  const richer = group({ state: "unavailable", reason: "nvidia-smi did not answer", values: {}, missing: { "gpu.util": "unavailable" } });
  const r = readingsFrom([legacy, richer], NOW, STALE).find((x) => x.key === "gpu.util")!;
  assert.equal(r.availability, "unavailable");
  assert.equal(r.value, null);
});

test("unknown keys and sources are dropped, and a coolant temperature cannot become a CPU temperature", () => {
  const out = normalizeGroups([
    { source: "made_up", at: NOW, state: "live", values: { "cpu.temp": 99 } },
    { source: "hwinfo", at: NOW, state: "live", values: { "coolant.temp": 31, "cpu.temp": 55, "evil.key": 1, "cpu temp": 2, "gpu.util": Number.NaN } },
  ], NOW)!;
  assert.equal(out.length, 1);
  assert.deepEqual(Object.keys(out[0]!.values).sort(), ["coolant.temp", "cpu.temp"]);
  assert.equal(sensorDef("coolant.temp")!.label, "Coolant temperature");
  assert.notEqual(sensorDef("coolant.temp")!.label, sensorDef("cpu.temp")!.label);
});

test("a measured time after the receive time is capped, and the group count and value count are bounded", () => {
  const values: Record<string, number> = {};
  for (let i = 0; i < 100; i += 1) values[`fan.f${i}`] = i;
  const out = normalizeGroups([{ source: "hwinfo", at: NOW + 99_999, state: "live", values }, ...Array.from({ length: 9 }, () => ({ source: "hwinfo", at: NOW, state: "live", values: {} }))], NOW)!;
  assert.ok(out.length <= 4);
  assert.equal(out[0]!.at, NOW);
  assert.ok(Object.keys(out[0]!.values).length <= 48);
});

test("family keys are named from the collector's label, sanitised, and bad suffixes are refused", () => {
  assert.equal(sensorDef("drive.temp.d0", { "drive.temp.d0": "Samsung 990 <script>" })!.label, "Drive temperature (Samsung 990 script)");
  assert.equal(sensorDef("fan.../x"), null);
  assert.equal(sensorDef("drive.temp."), null);
});

test("legacy fields become readings with honest availability", () => {
  const p = normalizeTelemetry({ hostname: "x", cpu: { percent: 20, tempC: null }, memory: { usedBytes: 8e9, totalBytes: 32e9 }, storage: [{ mount: "C:", usedBytes: 50, totalBytes: 100 }], network: { rxBytesPerSec: 1000, txBytesPerSec: null }, gpu: { name: "g", utilPercent: 7, tempC: 40, powerW: null, vramUsedBytes: 1e9, vramTotalBytes: 16e9, source: "nvidia-smi" }, uptimeSec: 100, docker: null }, NOW)!;
  const rs = readingsFrom(legacyGroups(p, NOW - 1000, "windows"), NOW, STALE);
  const by = (k: string) => rs.find((r) => r.key === k)!;
  assert.equal(by("cpu.util").value, 20);
  assert.equal(by("mem.util").value, 25);
  assert.equal(by("disk.used.c").value, 50);
  assert.equal(by("net.tx").availability, "unavailable");
  assert.equal(by("gpu.power").availability, "unavailable");
  assert.equal(by("gpu.vram_util").value, 6.25);
  assert.equal(by("cpu.temp"), undefined, "Windows never claims a CPU temperature from the legacy fields");
  assert.equal(by("cpu.util").source, "windows_cim");
  const linux = readingsFrom(legacyGroups({ ...p, cpu: { percent: 5, tempC: 51 }, docker: [{ name: "a", status: "Up 2 hours", health: "healthy" }, { name: "b", status: "Exited", health: null }, { name: "c", status: "Up 1 hour", health: "unhealthy" }] }, NOW, "ubuntu"), NOW, STALE);
  assert.equal(linux.find((r) => r.key === "cpu.temp")!.value, 51);
  assert.equal(linux.find((r) => r.key === "docker.running")!.value, 2);
  assert.equal(linux.find((r) => r.key === "docker.unhealthy")!.value, 1);
  assert.equal(linux.find((r) => r.key === "cpu.util")!.source, "linux_proc");
});

test("a Linux host that reports no containers says unavailable, not zero", () => {
  const p = normalizeTelemetry({ cpu: { percent: 1 }, memory: {}, network: {}, docker: null }, NOW)!;
  const r = readingsFrom(legacyGroups(p, NOW, "ubuntu"), NOW, STALE).find((x) => x.key === "docker.running")!;
  assert.equal(r.availability, "unavailable");
  assert.equal(r.value, null);
});

test("disk suffixes are stable and safe", () => {
  assert.equal(diskSuffix("C:"), "c");
  assert.equal(diskSuffix("/"), "root");
  assert.equal(diskSuffix("/mnt/Data Drive"), "mnt_data_drive");
});

test("thresholds: no temperature rule ships, so a live temperature is 'no threshold', never ok", () => {
  for (const k of ["cpu.temp", "gpu.temp", "coolant.temp", "drive.temp.*", "gpu.hotspot"]) assert.equal(DEFAULT_THRESHOLDS[k], undefined);
  const t = judge(group(), "gpu.temp", NOW, STALE)!;
  assert.equal(assessReading(t, DEFAULT_THRESHOLDS).level, "no_threshold");
});

test("thresholds: a missing or stale reading is 'unknown' even when a rule exists", () => {
  const cfg = parseThresholds({ "gpu.temp": { warnAbove: 80, criticalAbove: 90, reliability: "high" } }).config;
  assert.equal(assessReading(judge(group({ at: NOW - 3_600_000, values: { "gpu.temp": 95 } }), "gpu.temp", NOW, STALE), cfg).level, "unknown");
  assert.equal(assessReading(judge(group({ values: { "gpu.temp": null } }), "gpu.temp", NOW, STALE), cfg).level, "unknown");
  assert.equal(assessReading(undefined, cfg).level, "unknown");
});

test("thresholds: configured rules apply, and an unreliable sensor can only warn", () => {
  const cfg = parseThresholds({ "gpu.temp": { warnAbove: 80, criticalAbove: 90, reliability: "high" }, "cpu.temp": { warnAbove: 80, criticalAbove: 90, reliability: "unverified" } }).config;
  const at = (v: number, key = "gpu.temp") => judge(group({ source: "hwinfo", values: { [key]: v } }), key, NOW, STALE);
  assert.equal(assessReading(at(70), cfg).level, "ok");
  assert.equal(assessReading(at(85), cfg).level, "warn");
  assert.equal(assessReading(at(95), cfg).level, "critical");
  const unreliable = assessReading(at(95, "cpu.temp"), cfg);
  assert.equal(unreliable.level, "warn");
  assert.match(unreliable.reason, /unverified/);
});

test("thresholds: the default percentage rules and family rules apply", () => {
  const mem = judge({ source: "windows_cim", at: NOW, state: "live", values: { "mem.util": 96, "disk.used.c": 50 } }, "mem.util", NOW, STALE);
  assert.equal(assessReading(mem, DEFAULT_THRESHOLDS).level, "critical");
  const disk = judge({ source: "windows_cim", at: NOW, state: "live", values: { "disk.used.c": 90 } }, "disk.used.c", NOW, STALE);
  assert.equal(assessReading(disk, DEFAULT_THRESHOLDS).level, "warn");
});

test("thresholds: a bad file is reported and the defaults survive", () => {
  const bad = parseThresholds({ "gpu.temp": { warnAbove: "hot", reliability: "high" }, "cpu.temp": { warnAbove: 90, criticalAbove: 80, reliability: "high" }, "no good": {} });
  assert.ok(bad.errors.length >= 3);
  assert.equal(bad.config["gpu.temp"]?.warnAbove, undefined);
  assert.ok(bad.config["mem.util"]);
  assert.ok(parseThresholds([]).errors.length === 1);
});

test("history: buckets average live samples, leave gaps as null and never interpolate", () => {
  const min = 60_000;
  const samples: { at: number; values: Record<string, number> }[] = [10, 20, 30].map((v, i) => ({ at: NOW - (50 - i * 10) * min, values: { "cpu.util": v } }));
  samples.push({ at: NOW - 55 * min, values: { "cpu.util": 99, "gpu.util": 1 } });
  const s = summarise("cpu.util", samples, NOW, 60 * min, 6);
  assert.equal(s.buckets.length, 6);
  assert.equal(s.samples, 4);
  assert.ok(s.buckets.some((b) => b === null));
  assert.equal(s.buckets[0]!.max, 99);
  assert.ok(s.coverage < 1);
  assert.equal(summarise("cpu.util", [], NOW, 60 * min, 6).coverage, 0);
  assert.equal(summarise("cpu.util", [{ at: NOW + 5, values: { "cpu.util": 1 } }], NOW, 60 * min, 6).samples, 0, "a future sample is ignored");
});

test("describeAge is plain", () => {
  assert.equal(describeAge(30_000), "30 seconds");
  assert.equal(describeAge(10 * 60_000), "10 minutes");
  assert.equal(describeAge(5 * 3_600_000), "5 hours");
});
