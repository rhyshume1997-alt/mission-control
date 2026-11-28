import { z } from "zod";

export const kinds = [
  "gateway",
  "internet",
  "dns",
  "device",
  "wifi",
  "tailscale",
  "speed",
] as const;
export const targetId = z.string().regex(/^[a-z][a-z0-9-]{0,31}$/);
export const kind = z.enum(kinds);
export type Kind = z.infer<typeof kind>;
export const target = z.strictObject({ id: targetId, kind });
export const settingsSchema = z
  .strictObject({
    enabled: z.boolean(),
    speedEnabled: z.boolean(),
    intervalSec: z.number().int().min(60).max(3600),
    timeoutMs: z.number().int().min(250).max(5000),
    concurrency: z.number().int().min(1).max(4),
    speedTimeoutSec: z.number().int().min(5).max(120),
    speedBytesPerDirection: z
      .number()
      .int()
      .min(1024)
      .max(64 * 1024 * 1024),
    speedDailyBytes: z
      .number()
      .int()
      .min(2048)
      .max(256 * 1024 * 1024),
    detailDays: z.number().int().min(1).max(7),
    summaryDays: z.number().int().min(1).max(90),
    grants: z
      .array(
        z.strictObject({
          collector: z.uuid(),
          targets: z
            .array(target)
            .max(8)
            .refine((items) => new Set(items.map((item) => item.id)).size === items.length),
        }),
      )
      .max(16)
      .refine((items) => new Set(items.map((item) => item.collector)).size === items.length),
  })
  .refine((settings) => settings.speedBytesPerDirection * 2 <= settings.speedDailyBytes);
export type Settings = z.infer<typeof settingsSchema>;
export const defaults: Settings = {
  enabled: false,
  speedEnabled: false,
  intervalSec: 300,
  timeoutMs: 1500,
  concurrency: 2,
  speedTimeoutSec: 30,
  speedBytesPerDirection: 8 * 1024 * 1024,
  speedDailyBytes: 32 * 1024 * 1024,
  detailDays: 7,
  summaryDays: 90,
  grants: [],
};

const finite = (max: number) => z.number().min(0).max(max);
const packet = z
  .strictObject({
    sent: z.number().int().min(1).max(5),
    received: z.number().int().min(0).max(5),
    jitterMs: finite(30000).optional(),
    pairs: z.number().int().min(0).max(4),
  })
  .refine(
    (value) =>
      value.received <= value.sent &&
      value.pairs < Math.max(value.received, 1) &&
      value.pairs > 0 === (value.jitterMs !== undefined),
  );
const common = { target: targetId, status: z.enum(["ok", "failed", "unavailable"]) };
const finding = z.enum([
  "timeout",
  "connection_failed",
  "permission",
  "unsupported",
  "no_observation",
  "dns_servfail",
  "dns_nxdomain",
  "dns_error",
  "peer_offline",
  "skipped",
  "collector_error",
]);
const datum = z
  .strictObject({
    ...common,
    kind,
    reason: finding.optional(),
    method: z
      .enum(["icmp", "tcp", "dns", "windows_wifi", "tailscale_status", "https_transfer"])
      .optional(),
    rttMs: finite(30000).optional(),
    packet: packet.optional(),
    wifiPercent: finite(100).optional(),
    path: z.enum(["direct", "relay", "unknown"]).optional(),
    downloadBps: finite(100_000_000_000).optional(),
    uploadBps: finite(100_000_000_000).optional(),
    transferredBytes: z
      .number()
      .int()
      .min(0)
      .max(128 * 1024 * 1024)
      .optional(),
  })
  .superRefine((value, ctx) => {
    const {
      kind: k,
      status,
      method,
      reason,
      rttMs,
      packet: counts,
      wifiPercent,
      path,
      downloadBps,
      uploadBps,
      transferredBytes,
    } = value;
    const isReachability = k === "internet" || k === "gateway" || k === "device";
    const invalid =
      (status === "ok" ? !!reason || !method : !reason) ||
      (status === "unavailable" &&
        (rttMs !== undefined ||
          !!counts ||
          wifiPercent !== undefined ||
          !!path ||
          downloadBps !== undefined ||
          uploadBps !== undefined)) ||
      (status === "failed" &&
        (wifiPercent !== undefined ||
          !!path ||
          downloadBps !== undefined ||
          uploadBps !== undefined)) ||
      (status === "failed" &&
        ![
          "timeout",
          "connection_failed",
          "dns_servfail",
          "dns_nxdomain",
          "dns_error",
          "peer_offline",
        ].includes(reason ?? "")) ||
      (!!method &&
        (isReachability
          ? !["icmp", "tcp"].includes(method)
          : (
              {
                dns: "dns",
                wifi: "windows_wifi",
                tailscale: "tailscale_status",
                speed: "https_transfer",
              } as Record<string, string>
            )[k] !== method)) ||
      (rttMs !== undefined && !isReachability && k !== "dns") ||
      (!!counts &&
        (method !== "icmp" || !isReachability || (status === "ok") !== counts.received > 0)) ||
      (wifiPercent !== undefined && k !== "wifi") ||
      (!!path && k !== "tailscale") ||
      ((downloadBps !== undefined || uploadBps !== undefined || transferredBytes !== undefined) &&
        k !== "speed") ||
      (status === "ok" &&
        (((isReachability || k === "dns") && rttMs === undefined) ||
          (k === "wifi" && wifiPercent === undefined) ||
          (k === "tailscale" && !path) ||
          (k === "speed" &&
            (downloadBps === undefined || uploadBps === undefined || !transferredBytes))));
    if (invalid) ctx.addIssue({ code: "custom", message: "inconsistent_sample" });
  });
export type Datum = z.infer<typeof datum>;

export const speedRequest = z.strictObject({
  id: z.uuid(),
  target: targetId,
  directionBytes: z
    .number()
    .int()
    .min(1024)
    .max(64 * 1024 * 1024),
  timeoutSec: z.number().int().min(5).max(120),
});

export const reportSchema = z.strictObject({
  id: z.uuid(),
  version: z.literal(1),
  observedAt: z.number().int().positive(),
  samples: z
    .array(datum)
    .min(1)
    .max(8)
    .refine((items) => new Set(items.map((item) => item.target)).size === items.length),
});

export type Evidence = Datum & {
  id: string;
  source: string;
  at: number;
  receivedAt: number;
};
export type Outage = {
  source: string;
  target: string;
  kind: Kind;
  started: number;
  ended: number | null;
};
export type Point = {
  source: string;
  target: string;
  kind: Kind;
  method: string;
  hour: number;
  samples: number;
  failures: number;
  unavailable: number;
  sent: number;
  received: number;
  rttMs: number | null;
  latencyCount: number;
  jitterMs: number | null;
  jitterPairs: number;
};
export type MonitoringStop =
  "collection disabled" | "collector revoked" | "grant removed" | "speed tests disabled";
export const monitoringKey = (row: { source: string; target: string; kind: Kind }) =>
  `${row.source}:${row.target}:${row.kind}`;
export type Snapshot = {
  now: number;
  staleAfter: number;
  mode: "actual" | "demo";
  collection: "disabled" | "enabled";
  stopped: Record<string, MonitoringStop>;
  latest: Evidence[];
  recent: Evidence[];
  history: Point[];
  outages: Outage[];
};
export const questions = {
  slow: "Why is my internet slow?",
  provider: "Is the issue with Hyperoptic or my WiFi?",
  remote: "Why can’t I connect to my desktop remotely?",
  trend: "How did network latency change in retained history?",
  path: "Is Tailscale using a direct or relayed connection?",
  last: "When did a device last respond to ICMP?",
  lastOnline: "When was Tailscale last reported online?",
  lastService: "When did the remote service last accept a TCP connection?",
  lastPath: "When was a direct or relay connection last observed?",
} as const;
export type Question = keyof typeof questions;
