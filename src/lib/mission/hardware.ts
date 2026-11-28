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
export const hardwareReport = z.strictObject({
  version: z.literal(1),
  id: z.uuid(),
  boot: z
    .string()
    .regex(/^[a-f0-9]{16}$/)
    .nullable(),
  windowMs: z.number().int().min(0).max(8000),
  cadenceSec: z.number().int().min(30).max(300).optional(),
  readings: z
    .array(reading)
    .min(1)
    .max(180)
    .refine((rows) => new Set(rows.map((r) => r.resource + ":" + r.metric)).size === rows.length),
});
export type Hardware = z.infer<typeof hardwareReport>;
export type Reading = Hardware["readings"][number];
export type Observation = { at: number; received: number; sample: Hardware };
export type HistoryPoint = {
  hour: number;
  resource: string;
  metric: keyof typeof metrics;
  source: string;
  boot: string;
  n: number;
  mean: number;
  max: number;
};
export type HardwareDevice = {
  id: string;
  label: string;
  state: "current" | "stale" | "disabled" | "no_data";
  latest: Observation | null;
  recent: Observation[];
  history: HistoryPoint[];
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
