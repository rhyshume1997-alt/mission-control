import { z } from "zod";

export const metrics = {
  cpuUtil: "%",
  cpuClock: "MHz",
  cpuTemp: "°C",
  cpuThrottle: "flag",
  gpuUtil: "%",
  vramUsed: "bytes",
  vramTotal: "bytes",
  gpuShared: "bytes",
  gpuTemp: "°C",
  gpuPower: "W",
  gpuClock: "MHz",
  gpuMemClock: "MHz",
  gpuThermalLimit: "flag",
  gpuPowerLimit: "flag",
  gpuModel: "text",
  gpuDriver: "text",
  ramTotal: "bytes",
  ramUsed: "bytes",
  ramAvailable: "bytes",
  memoryPressure: "%",
  paging: "pages/s",
  diskTotal: "bytes",
  diskFree: "bytes",
  diskRead: "bytes/s",
  diskWrite: "bytes/s",
  diskTemp: "°C",
  diskHealth: "text",
  storageClass: "text",
  uptime: "s",
  power: "text",
  workload: "text",
} as const;
const metric = z.enum(Object.keys(metrics) as [keyof typeof metrics, ...(keyof typeof metrics)[]]);
const state = z.enum(["measured", "unsupported", "permission_denied", "unavailable"]);
const resource = z
  .string()
  .regex(
    /^(system|cpu(-[0-9]{1,3})?|gpu-[0-9a-f]{1,16}|drive-[0-9a-f]{1,16}|volume-[0-9a-f]{1,16})$/,
  );
export const reading = z
  .strictObject({
    metric,
    resource,
    state,
    source: z.enum([
      "windows_cim",
      "windows_counters",
      "nvidia_smi",
      "procfs",
      "sysfs",
      "linux_statvfs",
      "windows_storage",
    ]),
    value: z.union([
      z.number().min(0).max(Number.MAX_SAFE_INTEGER),
      z
        .string()
        .min(1)
        .max(80)
        .regex(/^[a-zA-Z0-9 ._()+-]+$/),
      z.null(),
    ]),
  })
  .superRefine((row, ctx) => {
    const unit = metrics[row.metric];
    const value = row.value;
    const groups: Record<string, string> = {
      cpu: "cpu",
      gpu: "gpu-",
      vram: "gpu-",
      disk: "",
      ram: "system",
    };
    const prefix = Object.keys(groups).find((key) => row.metric.startsWith(key));
    const group = prefix ? groups[prefix] : undefined;
    const invalid =
      (row.metric === "workload" &&
        value !== null &&
        !["ai", "game", "other", "ai and game"].includes(String(value))) ||
      (group && !row.resource.startsWith(group)) ||
      (row.metric.startsWith("disk") && !/^(drive|volume)-/.test(row.resource)) ||
      (row.state !== "measured"
        ? value !== null
        : value === null ||
          (unit === "text" ? typeof value !== "string" : typeof value !== "number") ||
          (typeof value === "number" &&
            ((unit === "%" && value > 100) ||
              (unit === "flag" && value > 1) ||
              (unit === "°C" && value > 200))));
    if (invalid) ctx.addIssue({ code: "custom", message: "inconsistent hardware reading" });
  });
const probe = z.enum([
  "cpu",
  "gpu",
  "memory",
  "storage",
  "network",
  "workload",
  "inventory",
  "sensors",
  "power",
]);
/** What this cycle did not do. Absence of a reading is never silent. */
export const collection = z.strictObject({
  deadlineMs: z.number().int().min(1).max(60_000),
  /** Measured monotonic duration of the whole hardware cycle. Never clamped. */
  elapsedMs: z.number().int().min(0).max(600_000),
  skipped: z
    .array(
      z.strictObject({
        probe,
        reason: z.enum(["budget", "deadline", "overlap", "unsupported", "cached"]),
      }),
    )
    .max(16),
  timeouts: z.array(probe).max(16),
  truncated: z
    .array(z.enum(["readings", "cores", "gpus", "drives", "volumes", "adapters"]))
    .max(8),
});
/**
 * Resource identity continuity. "hardware" means the opaque resource id is derived from a locally
 * salted hash of a hardware identifier. "slot" means only position and static facts were available,
 * so replacement by identical hardware cannot be detected.
 */
const identity = z.strictObject({ resource, basis: z.enum(["hardware", "slot"]) });
export const hardwareReport = z.strictObject({
  version: z.literal(1),
  id: z.uuid(),
  boot: z
    .string()
    .regex(/^[a-f0-9]{16}$/)
    .nullable(),
  /** Opaque collector process epoch. Rate baselines restart when it changes. */
  run: z
    .string()
    .regex(/^[a-f0-9]{16}$/)
    .optional(),
  windowMs: z.number().int().min(0).max(8000),
  cadenceSec: z.number().int().min(30).max(300).optional(),
  collection: collection.optional(),
  identities: z
    .array(identity)
    .max(48)
    .refine((rows) => new Set(rows.map((r) => r.resource)).size === rows.length)
    .optional(),
  readings: z
    .array(reading)
    .min(1)
    .max(180)
    .refine((rows) => new Set(rows.map((r) => r.resource + ":" + r.metric)).size === rows.length),
});
export type Hardware = z.infer<typeof hardwareReport>;
export type Reading = Hardware["readings"][number];
export type Observation = { at: number; received: number; sample: Hardware };

export type HistoryRange = "24h" | "7d" | "90d" | "custom";
/** One bucket of one series. Times are UTC milliseconds at the start of the bucket. */
export type HistoryPoint = {
  t: number;
  n: number;
  mean: number;
  /** Null for rows migrated from the draft schema that never recorded a minimum. */
  min: number | null;
  max: number;
};
export type HistorySeries = {
  resource: string;
  metric: keyof typeof metrics;
  source: string;
  /** Identity epoch. Series with different epochs describe different hardware or capacity. */
  epoch: number;
  boot: string;
  /** Readings that were attempted and unavailable (for counters, a reset or first baseline). */
  missing: number;
  points: HistoryPoint[];
};
export type HistoryGap = { from: number; to: number; kind: "gap" | "silent" };
export type HistoryEvent = {
  at: number;
  kind: "boot" | "run" | "gap" | "identity" | "capacity";
  resource: string;
  until: number;
  epoch: number;
};
export type HistoryView = {
  range: HistoryRange;
  from: number;
  to: number;
  bucketMs: number;
  /** Start of the oldest retained hourly data for this device, or null when none exists. */
  retainedFrom: number | null;
  /** Why older data is absent: retention age or the hourly row cap. */
  retention: { days: number; rowCap: boolean };
  coverage: {
    expectedMs: number;
    coveredMs: number;
    /** Covered divided by expected, from the device's own report intervals. Never interpolated. */
    ratio: number | null;
    reports: number;
    restarts: number;
    bootChanges: number;
    gaps: HistoryGap[];
  };
  seriesTruncated: boolean;
  series: HistorySeries[];
  events: HistoryEvent[];
};
export type HardwareDevice = {
  id: string;
  label: string;
  state: "current" | "stale" | "disabled" | "no_data";
  latest: Observation | null;
  recent: Observation[];
  /** Selected device only: bounded headline series and coverage for the default range. */
  history: HistoryView | null;
};
export const hardwareQuestions = {
  slow: "Why is my computer running slowly?",
  thermal: "Is my GPU overheating?",
  vram: "How much VRAM is available?",
  compare: "Which machine suits this workload?",
  gaming: "Is AI affecting gaming performance?",
  limits: "Am I approaching storage or memory limits?",
  upgrade: "Which upgrade would address the measured bottleneck?",
} as const;
