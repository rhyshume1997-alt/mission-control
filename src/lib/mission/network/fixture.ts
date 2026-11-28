import type { Datum, Evidence, Snapshot } from "./contracts.ts";

export function networkFixture(now = Date.now()): Snapshot {
  const age = 90_000;
  const source = "demo-lenovo";
  const rows: Datum[] = [
    { target: "gateway", kind: "gateway", status: "ok", method: "tcp", rttMs: 2 },
    {
      target: "internet-a",
      kind: "internet",
      status: "ok",
      method: "icmp",
      rttMs: 163,
      packet: { sent: 5, received: 4, pairs: 2, jitterMs: 12 },
    },
    { target: "internet-b", kind: "internet", status: "ok", method: "tcp", rttMs: 86 },
    {
      target: "resolver",
      kind: "dns",
      status: "failed",
      method: "dns",
      reason: "dns_servfail",
      rttMs: 190,
    },
    {
      target: "workstation-wifi",
      kind: "wifi",
      status: "ok",
      method: "windows_wifi",
      wifiPercent: 42,
    },
    {
      target: "desktop-vpn",
      kind: "tailscale",
      status: "ok",
      method: "tailscale_status",
      path: "relay",
    },
    { target: "desktop", kind: "device", status: "failed", method: "tcp", reason: "timeout" },
    {
      target: "speed-endpoint",
      kind: "speed",
      status: "ok",
      method: "https_transfer",
      downloadBps: 172_200_000,
      uploadBps: 51_800_000,
      transferredBytes: 16 * 1024 * 1024,
    },
  ];
  const latest: Evidence[] = rows.map((row, i) => ({
    ...row,
    id: `fixture-${i}`,
    source: row.kind === "wifi" ? "demo-windows" : source,
    at: now - age - i * 1000,
    receivedAt: now - age,
  }));
  const history = Array.from({ length: 40 }, (_, i) => ({
    source,
    target: "internet-a",
    kind: "internet" as const,
    method: "icmp",
    hour: Math.floor(now / 3600000) * 3600000 - i * 3600000,
    samples: 12,
    failures: 0,
    unavailable: 0,
    sent: 60,
    received: i < 7 ? 54 + (i % 5) : 60,
    rttMs: i < 7 ? 135 + (i % 5) * 8 : 32 + (i % 6) * 3,
    latencyCount: 12,
    jitterMs: i < 7 ? 12 : 4,
    jitterPairs: 36,
  }));
  return {
    now,
    staleAfter: 900_000,
    mode: "demo",
    collection: "disabled",
    stopped: {},
    latest,
    history,
    recent: [
      ...latest,
      {
        id: "fixture-previous-device",
        source,
        target: "desktop",
        kind: "device",
        status: "ok",
        method: "icmp",
        rttMs: 19,
        at: now - 12 * 60_000,
        receivedAt: now - 12 * 60_000,
      },
    ],
    outages: [
      { source, target: "resolver", kind: "dns", started: now - 10 * 60_000, ended: null },
      {
        source,
        target: "internet-a",
        kind: "internet",
        started: now - 34 * 3600000,
        ended: now - 33 * 3600000,
      },
    ],
  };
}
