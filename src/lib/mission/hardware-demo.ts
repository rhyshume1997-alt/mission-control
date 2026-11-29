import type { HardwareDevice, HistoryView, Reading } from "./hardware.ts";

export function hardwareDemo(now: number): HardwareDevice[] {
  const gib = 1024 ** 3;
  return [true, false].map((desktop) => {
    const source = desktop ? "windows_cim" : "procfs";
    const make = (
      metric: Reading["metric"],
      value: Reading["value"],
      resource = "system",
    ): Reading => ({
      metric,
      resource,
      source,
      value,
      state: value === null ? "unsupported" : "measured",
    });
    const readings = [
      make("cpuUtil", desktop ? 91 : 38, "cpu"),
      make("cpuTemp", null, "cpu"),
      make("ramTotal", (desktop ? 32 : 8) * gib),
      make("ramUsed", (desktop ? 14 : 6) * gib),
      make("ramAvailable", (desktop ? 18 : 2) * gib),
      make("diskTotal", (desktop ? 1900 : 238) * gib, "volume-1"),
      make("diskFree", (desktop ? 612 : 42) * gib, "volume-1"),
      make("diskHealth", null, "drive-1"),
      ...(desktop
        ? [
            make("gpuUtil", 76, "gpu-1"),
            make("gpuTemp", 72, "gpu-1"),
            make("vramTotal", 16 * gib, "gpu-1"),
            make("vramUsed", 9 * gib, "gpu-1"),
          ]
        : [make("gpuUtil", null, "gpu-0")]),
    ];
    const at = now - 20_000;
    const recent = Array.from({ length: 12 }, (_, i) => ({
      at: at - i * 60_000,
      received: at - i * 60_000,
      sample: {
        version: 1 as const,
        id: `demo-${i}`,
        boot: "abcdef0123456789",
        windowMs: 400,
        readings,
      },
    }));
    return {
      id: desktop ? "demo-desktop" : "demo-laptop",
      label: desktop ? "Demo desktop" : "Demo laptop",
      state: "current",
      latest: recent[0]!,
      recent,
      history: demoHistory(at, source),
    };
  });
}

/** Synthetic 7 day history. Always rendered under a demonstration label. */
function demoHistory(at: number, source: string): HistoryView {
  const hour = 3_600_000;
  const to = Math.floor(at / hour) * hour + hour;
  const from = to - 7 * 24 * hour;
  const points = Array.from({ length: 168 }, (_, i) => ({
    t: from + i * hour,
    n: 60,
    mean: 30 + ((i * 13) % 60),
    min: 12 + ((i * 7) % 20),
    max: 75 + ((i * 3) % 23),
  }));
  return {
    range: "7d",
    from,
    to,
    bucketMs: hour,
    retainedFrom: from,
    retention: { days: 90, rowCap: false },
    coverage: { expectedMs: to - from, coveredMs: to - from, ratio: 1, reports: 168 * 60, restarts: 0, bootChanges: 0, gaps: [] },
    seriesTruncated: false,
    series: [
      { resource: "cpu", metric: "cpuUtil", source, epoch: 1, boot: "abcdef0123456789", missing: 0, points },
    ],
    events: [],
  };
}
