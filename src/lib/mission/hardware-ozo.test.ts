import assert from "node:assert/strict";
import { it } from "node:test";
import { hardwareDemo } from "./hardware-demo.ts";
import { currentObservation, explainHardware, sustainedCpu } from "./hardware-explain.ts";
import { afterRefresh, maxUnverifiedAgeMs, revalidateEveryMs, snapshotNow, withVerifiedCurrency } from "./hardware-clock.ts";
import type { HardwareDevice, Observation, Reading } from "./hardware.ts";

// Ozo review against the v0.5 specification: cadence, coverage, gaps, boot identity, memory semantics,
// stale and withdrawn evidence, and the absence of purchase advice from isolated spikes.

const NOW = Date.UTC(2026, 5, 1, 12);
const minute = 60_000;

function device(spacingMs: number, count: number, options: { cadence?: number; level?: (i: number) => number; bootAt?: number; runAt?: number; hole?: [number, number] } = {}): HardwareDevice {
  const base = hardwareDemo(NOW)[0]!;
  const sample = base.latest!.sample;
  const recent: Observation[] = [];
  for (let i = 0; i < count; i++) {
    if (options.hole && i >= options.hole[0] && i < options.hole[1]) continue;
    const at = NOW - 20_000 - i * spacingMs;
    recent.push({
      at,
      received: at,
      sample: {
        ...sample,
        id: "s" + i,
        cadenceSec: options.cadence ?? 60,
        run: i >= (options.runAt ?? Infinity) ? "2222222222222222" : "1111111111111111",
        boot: i >= (options.bootAt ?? Infinity) ? "fedcba9876543210" : "abcdef0123456789",
        readings: sample.readings.map((row) =>
          row.metric === "cpuUtil" && row.resource === "cpu" ? { ...row, value: (options.level ?? (() => 92))(i) } : row,
        ),
      },
    });
  }
  return { ...base, latest: recent[0]!, recent, history: { ...base.history!, series: [] } };
}
const text = (d: HardwareDevice, q: Parameters<typeof explainHardware>[1], now = NOW) =>
  explainHardware(d, q, undefined, [], now);

it("sustained CPU accounts for the reported cadence rather than a fixed sample count", () => {
  // Four reports five minutes apart cover 15 minutes at the 300 second cadence.
  const slow = device(300_000, 4, { cadence: 300 });
  const episode = sustainedCpu(slow, slow.latest!);
  assert.equal(episode.sustained, true);
  assert.ok(episode.coverage > 0.99);
  // The same four reports at a 60 second cadence leave huge gaps and cannot be sustained.
  const sparse = device(300_000, 4, { cadence: 60 });
  assert.equal(sustainedCpu(sparse, sparse.latest!).sustained, false);
  assert.match(text(sparse, "slow").observation, /reporting gap/);
});

it("sustained CPU requires at least 80% report coverage and at least ten minutes", () => {
  const short = device(minute, 9);
  assert.equal(sustainedCpu(short, short.latest!).sustained, false, "eight minutes is too short");
  const exact = device(minute, 12);
  assert.equal(sustainedCpu(exact, exact.latest!).sustained, true);
  // Every other report missing: 100 percent spacing is 2 intervals, coverage about 50%.
  const thin = device(2 * minute, 12);
  const episode = sustainedCpu(thin, thin.latest!);
  assert.ok(episode.coverage < 0.8);
  assert.equal(episode.sustained, false);
  assert.doesNotMatch(text(thin, "slow").observation, /was sustained/);
});

it("a gap, a reboot or a collector restart resets the sustained window", () => {
  assert.equal(sustainedCpu(device(minute, 30, { hole: [5, 12] }), device(minute, 30, { hole: [5, 12] }).latest!).sustained, false);
  const rebooted = device(minute, 30, { bootAt: 8 });
  const reboot = sustainedCpu(rebooted, rebooted.latest!);
  assert.equal(reboot.sustained, false);
  assert.match(reboot.reason ?? "", /device restarted/);
  const restarted = device(minute, 30, { runAt: 8 });
  assert.match(sustainedCpu(restarted, restarted.latest!).reason ?? "", /collector restarted/);
  const dip = device(minute, 30, { level: (i) => (i === 6 ? 40 : 95) });
  assert.match(sustainedCpu(dip, dip.latest!).reason ?? "", /fell below 85/);
});

it("stale, stopped and revoked evidence never drives a current answer", () => {
  const current = device(minute, 14);
  assert.match(text(current, "slow").observation, /was sustained/);
  // The page stayed open: the newest observation is now ten minutes old.
  assert.equal(currentObservation(current, NOW + 10 * minute), null);
  const aged = text(current, "slow", NOW + 10 * minute);
  assert.match(aged.observation, /No current authorised hardware sample/);
  assert.deepEqual(aged.citations, []);
  for (const state of ["stale", "disabled", "no_data"] as const) {
    const withdrawn = { ...current, state };
    for (const q of ["slow", "thermal", "vram", "limits", "upgrade", "gaming"] as const)
      assert.deepEqual(text(withdrawn, q).citations, [], `${state} ${q}`);
  }
  const [desktop, laptop] = hardwareDemo(NOW);
  const disabled = { ...laptop!, state: "disabled" as const };
  const compared = explainHardware(desktop!, "compare", { os: "ubuntu", ram: 1 }, [desktop!, disabled], NOW);
  assert.match(compared.observation, /No current authorised observations/);
});

it("memory evidence keeps Windows commit charge, physical RAM and Linux pressure distinct", () => {
  const withPressure = (d: HardwareDevice, row: Reading): HardwareDevice => ({
    ...d,
    latest: { ...d.latest!, sample: { ...d.latest!.sample, readings: [...d.latest!.sample.readings, row] } },
  });
  const windows = withPressure(device(minute, 14), { metric: "memoryPressure", resource: "system", source: "windows_counters", state: "measured", value: 83 });
  const linux = withPressure(device(minute, 14), { metric: "memoryPressure", resource: "system", source: "procfs", state: "measured", value: 12.5 });
  const win = text(windows, "slow").observation;
  assert.match(win, /committed memory in use is 83%/);
  assert.match(win, /not physical RAM utilisation/);
  assert.match(win, /physical RAM available is 18\.00 GiB of 32\.00 GiB/);
  const lin = text(linux, "slow").observation;
  assert.match(lin, /memory pressure \(PSI\)/);
  assert.match(lin, /stall time and not RAM utilisation/);
  assert.doesNotMatch(lin, /committed/);
  const limits = text(windows, "limits").observation;
  assert.match(limits, /commit charge/);
});

it("unavailable resources are named as gaps and nothing is invented", () => {
  const observation = text(device(minute, 14), "slow").observation;
  assert.match(observation, /Not measured or unavailable: storage activity/);
  const noCpu = device(minute, 14);
  noCpu.latest!.sample.readings = noCpu.latest!.sample.readings.filter((row) => row.metric !== "cpuUtil");
  const result = text(noCpu, "slow");
  assert.doesNotMatch(result.observation, /was sustained/);
  assert.match(result.observation, /do not establish/);
});

it("an upgrade is never suggested from one episode or an isolated spike", () => {
  const sustained = device(minute, 14);
  const one = text(sustained, "upgrade").observation;
  assert.match(one, /does not show it repeating/);
  assert.match(one, /One episode is not evidence for a purchase/);
  const spike = device(minute, 14, { level: (i) => (i === 0 ? 99 : 20) });
  assert.match(text(spike, "upgrade").observation, /insufficient comparable evidence to recommend a hardware purchase/);
});

it("repeated load only names a candidate class and lists what cannot be rejected or verified", () => {
  const base = device(minute, 14);
  const hour = 3_600_000;
  const points = Array.from({ length: 6 }, (_, i) => ({ t: Math.floor(NOW / hour) * hour - i * 20 * hour, n: 55, mean: 92, min: 80, max: 99 }));
  const repeating: HardwareDevice = {
    ...base,
    history: { ...base.history!, series: [{ resource: "cpu", metric: "cpuUtil", source: "windows_cim", epoch: 1, boot: "abcdef0123456789", missing: 0, points }] },
  };
  const result = text(repeating, "upgrade");
  assert.match(result.observation, /recurred in 6 retained hours across \d+ days/);
  assert.match(result.observation, /candidate resource class only if the same workload is the cause/);
  assert.match(result.observation, /cannot confirm/);
  assert.match(result.observation, /Storage latency .* not collected/);
  assert.match(result.observation, /Compatibility of any replacement/);
  assert.doesNotMatch(result.observation, /\b(you should|buy|purchase a|install)\b/i);
  // Hours that are mostly empty do not count as repeated load.
  const thin: HardwareDevice = { ...repeating, history: { ...repeating.history!, series: [{ ...repeating.history!.series[0]!, points: points.map((p) => ({ ...p, n: 5 })) }] } };
  assert.match(text(thin, "upgrade").observation, /does not show it repeating/);
});

it("VRAM free space is never presented as model compatibility", () => {
  const result = text(device(minute, 14), "vram");
  assert.match(result.observation, /7\.00 GiB free dedicated VRAM/);
  assert.match(result.observation, /does not establish that a model will run/);
  assert.doesNotMatch(result.observation, /\b(fits|compatible with|will run on)\b/i);
});

it("RAM peaks come only from the current boot and identity epoch and state their coverage", () => {
  const base = device(minute, 14);
  const hour = 3_600_000;
  const at = Math.floor(NOW / hour) * hour;
  const series = (epoch: number, boot: string, max: number) => ({
    resource: "system", metric: "ramUsed" as const, source: "windows_cim", epoch, boot, missing: 0,
    points: [{ t: at, n: 60, mean: max / 2, min: 1, max }],
  });
  const gib = 1024 ** 3;
  const withHistory: HardwareDevice = {
    ...base,
    history: { ...base.history!, series: [series(1, "abcdef0123456789", 31 * gib), series(2, "abcdef0123456789", 12 * gib), series(2, "ffffffffffffffff", 30 * gib)] },
  };
  const observation = text(withHistory, "limits").observation;
  assert.match(observation, /peak in retained comparable buckets was 12\.00 GiB/);
  assert.match(observation, /of the 7d window was covered/);
});

// DEF 005: an open page must age, revalidate and fail closed.

it("an open page ages with the host clock instead of treating fetch time as now", () => {
  const asOf = NOW;
  assert.equal(snapshotNow(asOf, 1_000, 1_000), asOf);
  assert.equal(snapshotNow(asOf, 1_000, 1_000 + 10 * minute), asOf + 10 * minute);
  // A browser clock that is hours wrong, or goes backwards, changes nothing: only monotonic time counts.
  assert.equal(snapshotNow(asOf, 5_000, 4_000, 42), asOf);
  assert.equal(snapshotNow(undefined, 0, 0, 7), 7);
  const page = device(minute, 14);
  assert.match(explainHardware(page, "slow", undefined, [], snapshotNow(asOf, 0, 0)).observation, /was sustained/);
  const later = explainHardware(page, "slow", undefined, [], snapshotNow(asOf, 0, 10 * minute));
  assert.match(later.observation, /No current authorised hardware sample/);
  assert.deepEqual(later.citations, []);
  for (const q of ["thermal", "vram", "limits", "upgrade", "gaming"] as const)
    assert.deepEqual(explainHardware(page, q, undefined, [], snapshotNow(asOf, 0, 10 * minute)).citations, [], q);
});

it("a snapshot that has not been revalidated recently cannot drive a current diagnosis", () => {
  assert.ok(revalidateEveryMs < maxUnverifiedAgeMs);
  const devices = [device(minute, 14), { ...device(minute, 14), id: "other", state: "disabled" as const }];
  assert.equal(withVerifiedCurrency(devices, maxUnverifiedAgeMs)[0]!.state, "current");
  const unverified = withVerifiedCurrency(devices, maxUnverifiedAgeMs + 1);
  assert.deepEqual(unverified.map((d) => d.state), ["stale", "disabled"], "disabled stays disabled");
  assert.equal(unverified[0]!.latest, devices[0]!.latest, "retained observations are kept");
  const answer = explainHardware(unverified[0]!, "slow", undefined, [], NOW);
  assert.deepEqual(answer.citations, []);
  assert.match(answer.observation, /No current authorised hardware sample/);
  // Fresh snapshots are not mutated.
  assert.equal(devices[0]!.state, "current");
});

it("a revoked or disabled collector produces no current diagnosis even with fresh samples", () => {
  const fresh = device(minute, 14);
  for (const state of ["disabled", "stale"] as const) {
    const result = explainHardware({ ...fresh, state }, "slow", undefined, [], NOW);
    assert.deepEqual(result.citations, []);
    assert.doesNotMatch(result.observation, /was sustained/);
  }
});

// Slot-based identity must never be presented as verified continuity.
it("answers that rely on slot-based identities say continuity cannot be verified", () => {
  const base = device(minute, 14);
  const withIdentities = (basis: "slot" | "hardware"): HardwareDevice => ({
    ...base,
    latest: {
      ...base.latest!,
      sample: {
        ...base.latest!.sample,
        identities: [{ resource: "gpu-1", basis }, { resource: "volume-1", basis }],
      },
    },
  });
  for (const q of ["vram", "limits"] as const) {
    const slot = text(withIdentities("slot"), q).observation;
    assert.match(slot, /slot-based, so replacement by identical hardware cannot be detected/, q);
    assert.match(slot, /not verified as one device/);
    assert.doesNotMatch(slot, /verified continuity|continuity (is )?verified/i);
    const strong = text(withIdentities("hardware"), q).observation;
    assert.doesNotMatch(strong, /slot-based/, q);
  }
  assert.match(text(withIdentities("slot"), "vram").observation, /gpu-1/);
  assert.match(text(withIdentities("slot"), "limits").observation, /volume-1/);
});

it("a failed refresh drops the previous snapshot instead of keeping a misleading diagnosis", () => {
  const good = { devices: [device(minute, 14)] };
  assert.equal(afterRefresh(good, { ok: true, value: { devices: [] } })?.devices.length, 0);
  assert.equal(afterRefresh(good, { ok: false }), undefined);
  assert.equal(afterRefresh(undefined, { ok: false }), undefined);
});
