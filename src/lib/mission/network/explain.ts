import { monitoringKey, type Evidence, type Question, type Snapshot } from "./contracts.ts";

export type EvidenceRef = { id: string; at: number; label: string };
export type Explanation = {
  confidence: "high" | "moderate" | "low";
  observation: string;
  hypothesis: string | null;
  recommendation: string;
  evidence: EvidenceRef[];
};

export const fresh = (entry: Evidence, snapshot: Snapshot) =>
  snapshot.now - entry.at <= snapshot.staleAfter;

export const stopReason = (entry: Parameters<typeof monitoringKey>[0], snapshot: Snapshot) =>
  snapshot.stopped[monitoringKey(entry)];

const currentEvidence = (entry: Evidence, snapshot: Snapshot) =>
  (snapshot.mode === "demo" || snapshot.collection === "enabled") &&
  fresh(entry, snapshot) &&
  !stopReason(entry, snapshot);

export function evidenceStatus(entry: Evidence) {
  if (entry.kind === "tailscale") {
    return entry.status === "ok"
      ? "Reported online by Tailscale (passive)"
      : entry.status === "failed"
        ? "Reported offline by Tailscale (passive)"
        : "Tailscale status unavailable";
  }
  if (entry.kind === "device") {
    const probe = entry.method === "tcp" ? "Remote service TCP connection" : "Active device probe";
    return `${probe} ${entry.status === "ok" ? "succeeded" : entry.status === "failed" ? "failed" : "unavailable"}`;
  }
  return entry.status === "ok" ? "Succeeded" : entry.status === "failed" ? "Failed" : "Unavailable";
}

function finding(entry: Evidence, snapshot: Snapshot): EvidenceRef {
  const details = [
    evidenceStatus(entry),
    stopReason(entry, snapshot)
      ? `historical · monitoring stopped (${stopReason(entry, snapshot)})`
      : !fresh(entry, snapshot)
        ? "historical · stale"
        : null,
    entry.reason?.replaceAll("_", " "),
    entry.rttMs === undefined ? null : `${entry.rttMs} ms`,
    entry.packet
      ? `${entry.packet.sent - entry.packet.received}/${entry.packet.sent} missed`
      : null,
    entry.packet?.jitterMs === undefined
      ? null
      : `RTT variation ${entry.packet.jitterMs} ms (${entry.packet.pairs} pairs)`,
    entry.wifiPercent === undefined ? null : `${entry.wifiPercent}% signal`,
    entry.path,
    entry.downloadBps === undefined ? null : `${(entry.downloadBps / 1e6).toFixed(1)} Mb/s down`,
    entry.uploadBps === undefined ? null : `${(entry.uploadBps / 1e6).toFixed(1)} Mb/s up`,
  ]
    .filter(Boolean)
    .join(" · ");
  return { id: entry.id, at: entry.at, label: `${entry.source} · ${entry.target} · ${details}` };
}

export function broadband(
  snapshot: Snapshot,
): "reachable" | "checks failed" | "mixed" | "unavailable" {
  const observations = snapshot.latest.filter(
    (entry) => entry.kind === "internet" && currentEvidence(entry, snapshot),
  );
  const bySource = new Map<string, Evidence[]>();
  for (const row of observations) {
    const rows = bySource.get(row.source) ?? [];
    rows.push(row);
    bySource.set(row.source, rows);
  }
  const ok = observations.some((row) => row.status === "ok");
  const failures = observations.some((row) => row.status === "failed");
  if (ok) return failures ? "mixed" : "reachable";
  return [...bySource.values()].some(
    (rows) => rows.filter((row) => row.status === "failed").length >= 2,
  )
    ? "checks failed"
    : "unavailable";
}

export function explainNetwork(
  snapshot: Snapshot,
  question: Question,
  subject?: string,
): Explanation {
  const current = snapshot.latest.filter((entry) => currentEvidence(entry, snapshot));
  const scope = subject ? current.filter((entry) => entry.target === subject) : current;
  const result = (
    confidence: Explanation["confidence"],
    observation: string,
    hypothesis: string | null,
    recommendation: string,
    rows: Evidence[] = [],
  ): Explanation => ({
    confidence,
    observation,
    hypothesis,
    recommendation,
    evidence: rows.map((entry) => finding(entry, snapshot)),
  });
  const insufficient = (rows: Evidence[] = [], relevant = snapshot.latest) =>
    result(
      "low",
      (snapshot.mode === "actual" && snapshot.collection === "disabled") ||
        relevant.some(
          (entry) => (!subject || entry.target === subject) && stopReason(entry, snapshot),
        )
        ? "There is not enough current evidence. Monitoring has stopped for some or all relevant sources."
        : "There is not enough current evidence for this question.",
      null,
      "Check whether the approved collector is reporting and compare the same path again.",
      rows,
    );

  if (question === "path") {
    const peers = scope.filter(
      (entry) => entry.kind === "tailscale" && entry.status === "ok" && entry.path !== "unknown",
    );
    if (peers.length && new Set(peers.map((entry) => entry.path)).size === 1) {
      return result(
        "high",
        `The recorded Tailscale path is ${peers[0]!.path} in the passive status shown.`,
        null,
        "Compare the same peer from the same vantage point before drawing a performance conclusion.",
        peers,
      );
    }
    if (peers.length)
      return result(
        "low",
        "The passive Tailscale path observations differ.",
        null,
        "Select a single target and compare records from the same collector.",
        peers,
      );
    return insufficient(
      scope.filter((entry) => entry.kind === "tailscale"),
      snapshot.latest.filter((entry) => entry.kind === "tailscale"),
    );
  }

  if (
    question === "last" ||
    question === "lastOnline" ||
    question === "lastService" ||
    question === "lastPath"
  ) {
    const definitions = {
      last: [
        "Last successful active device response (ICMP)",
        (entry: Evidence) => entry.kind === "device" && entry.method === "icmp",
      ],
      lastOnline: [
        "Last reported Tailscale online status (passive)",
        (entry: Evidence) => entry.kind === "tailscale",
      ],
      lastService: [
        "Last confirmed remote service response (TCP handshake)",
        (entry: Evidence) => entry.kind === "device" && entry.method === "tcp",
      ],
      lastPath: [
        "Last observed direct or relay connection (passive Tailscale status)",
        (entry: Evidence) =>
          entry.kind === "tailscale" && (entry.path === "direct" || entry.path === "relay"),
      ],
    } as const;
    const [label, matches] = definitions[question];
    const last = [...snapshot.recent, ...snapshot.latest]
      .filter(
        (entry) =>
          matches(entry) && entry.status === "ok" && (!subject || entry.target === subject),
      )
      .sort((a, b) => b.at - a.at)[0];
    return last
      ? result(
          "high",
          `${label} in retained history.`,
          null,
          "This timestamp records a past observation. Current reachability requires a fresh active check.",
          [last],
        )
      : result(
          "low",
          `No matching observation in retained history. ${label} is unavailable.`,
          null,
          "Check the selected target and the type of monitoring configured.",
        );
  }

  if (question === "remote") {
    const active = scope.filter(
      (entry) => entry.kind === "device" && entry.status !== "unavailable",
    );
    const passive = scope.filter((entry) => entry.kind === "tailscale");
    const service = active.filter((entry) => entry.method === "tcp");
    const device = active.filter((entry) => entry.method === "icmp");
    const checks = service.length ? service : device;
    const failed = checks.filter((entry) => entry.status === "failed");
    const reachable = checks.filter((entry) => entry.status === "ok");
    const label = service.length ? "remote service TCP" : "active device ICMP";
    if (failed.length && reachable.length)
      return result(
        "low",
        `The ${label} checks disagree across vantage points or targets.`,
        null,
        "Compare the intended target and service from the same vantage point.",
        [...active, ...passive],
      );
    if (failed.length)
      return result(
        "moderate",
        `An approved ${label} check failed.`,
        "The checked path or endpoint could be unreachable from that collector.",
        "Check the desktop locally and verify the intended remote service separately.",
        [...active, ...passive],
      );
    if (reachable.length)
      return result(
        "moderate",
        `At least one approved ${label} check succeeded.`,
        null,
        service.length
          ? "The TCP handshake verifies the configured port from that collector. Check the remote application session separately."
          : "An ICMP reply verifies the device path. Check the intended remote service separately.",
        [...active, ...passive],
      );
    if (passive.length)
      return result(
        "low",
        "Only passive Tailscale status is available. Device and service reachability are unconfirmed.",
        null,
        "Check the configured device path or remote service from an approved vantage point.",
        passive,
      );
    return insufficient(
      [],
      snapshot.latest.filter((entry) => entry.kind === "device" || entry.kind === "tailscale"),
    );
  }

  if (question === "trend") {
    const eligible = snapshot.history.filter(
      (entry) =>
        entry.kind === "internet" &&
        entry.rttMs !== null &&
        entry.latencyCount > 0 &&
        (!subject || entry.target === subject),
    );
    for (const latest of eligible) {
      const group = eligible.filter(
        (row) =>
          row.source === latest.source &&
          row.target === latest.target &&
          row.method === latest.method,
      );
      const recent = group.filter((row) => row.hour >= snapshot.now - 24 * 3600000);
      const baseline = group.filter(
        (row) => row.hour < snapshot.now - 24 * 3600000 && row.hour >= snapshot.now - 8 * 86400000,
      );
      if (recent.length < 3 || baseline.length < 3) continue;
      const weighted = (rows: typeof recent) =>
        rows.reduce((n, row) => n + row.rttMs! * row.latencyCount, 0) /
        rows.reduce((n, row) => n + row.latencyCount, 0);
      const a = weighted(recent),
        b = weighted(baseline);
      return {
        confidence: "moderate",
        observation: `Retrospective comparison of retained history. Mean RTT on a single comparable path was ${a.toFixed(1)} ms in the recent window and ${b.toFixed(1)} ms in its baseline.`,
        hypothesis:
          a - b >= 20 && a > b * 1.3
            ? "This path shows elevated latency relative to its baseline. The cause is unknown."
            : null,
        recommendation: "Compare the same path under similar link and traffic conditions.",
        evidence: [...recent, ...baseline].slice(0, 200).map((row) => ({
          id: `hour:${row.source}:${row.target}:${row.method}:${row.hour}`,
          at: row.hour,
          label: `${row.source} · ${row.target} · ${row.method} · ${row.rttMs!.toFixed(1)} ms · ${row.latencyCount} samples${stopReason(row, snapshot) ? ` · monitoring stopped (${stopReason(row, snapshot)})` : ""}`,
        })),
      };
    }
    return insufficient();
  }

  // A diagnosis never combines gateway, DNS and internet readings from different vantage points.
  for (const source of new Set(current.map((entry) => entry.source))) {
    const rows = current.filter((entry) => entry.source === source);
    const gateway = rows.filter(
      (entry) => entry.kind === "gateway" && entry.status !== "unavailable",
    );
    const internet = rows.filter(
      (entry) => entry.kind === "internet" && entry.status !== "unavailable",
    );
    const dns = rows.filter((entry) => entry.kind === "dns" && entry.status !== "unavailable");
    const wifi = rows.filter((entry) => entry.kind === "wifi" && entry.status === "ok");
    const gatewayUp = gateway.some((entry) => entry.status === "ok");
    const internetUp = internet.some((entry) => entry.status === "ok");
    const gatewayDown = gateway.some((entry) => entry.status === "failed");
    const netFailed = internet.filter((entry) => entry.status === "failed");
    const otherPathWorks = current.some(
      (entry) => entry.kind === "internet" && entry.source !== source && entry.status === "ok",
    );
    if (
      (gatewayDown && (internetUp || gatewayUp)) ||
      (internetUp && netFailed.length) ||
      (otherPathWorks && netFailed.length >= 2)
    ) {
      const comparison = current.filter(
        (entry) => entry.kind === "internet" && entry.source !== source && entry.status === "ok",
      );
      return result(
        "low",
        "The network checks disagree across targets or vantage points.",
        null,
        "Repeat the same measurements and check whether the paths are comparable.",
        [...gateway, ...internet, ...comparison],
      );
    }
    if (
      gatewayUp &&
      internetUp &&
      dns.some((entry) => entry.status === "failed") &&
      !dns.some((entry) => entry.status === "ok")
    ) {
      return result(
        "moderate",
        "Gateway and internet checks succeeded while an approved DNS query failed.",
        "A DNS-path issue is possible from this collector.",
        "Verify the same lookup manually and compare against an approved resolver.",
        [...gateway, ...internet, ...dns],
      );
    }
    if (gatewayDown && netFailed.length)
      return result(
        "moderate",
        "The gateway check and at least one internet check failed.",
        "A local link or gateway issue is possible. The evidence does not identify an ISP fault.",
        "Check the local link and gateway from a second device.",
        [...gateway, ...internet, ...wifi],
      );
    if (gatewayUp && netFailed.length >= 2)
      return result(
        "moderate",
        "The gateway responded and two approved internet checks failed from the same collector.",
        "There may be an upstream path issue. The evidence does not identify Hyperoptic as the cause.",
        "Compare with a wired vantage point and consult the provider’s service status manually.",
        [...gateway, ...internet],
      );
    if (wifi.some((entry) => entry.wifiPercent! < 45) && question === "provider") {
      return result(
        "moderate",
        "The Windows collector reported a low Wi-Fi signal percentage.",
        "Wi-Fi could contribute to the symptom. This observation does not establish the condition of the broadband line.",
        "Repeat the same checks close to the access point and over Ethernet if available.",
        [...wifi, ...internet],
      );
    }
    const degraded = internet.filter(
      (entry) =>
        (entry.rttMs ?? 0) >= 150 || (!!entry.packet && entry.packet.received < entry.packet.sent),
    );
    if (degraded.length)
      return result(
        "moderate",
        "Some internet checks recorded elevated RTT or missed ICMP probes.",
        "The measured path may be slow or intermittent. These results do not locate the cause.",
        "Compare the same target and method with an earlier window or an approved wired path.",
        degraded,
      );
  }
  const speeds = current.filter((entry) => entry.kind === "speed" && entry.status === "ok");
  if (speeds.length)
    return result(
      "moderate",
      "A bounded speed test recorded the throughput shown below.",
      null,
      "Compare tests from the same collector and endpoint. A single transfer does not establish the cause.",
      speeds,
    );
  const relevant = (entry: Evidence) =>
    ["internet", "gateway", "dns", "wifi", "speed"].includes(entry.kind);
  return insufficient(current.filter(relevant), snapshot.latest.filter(relevant));
}
