import { useEffect, useState } from "react";
import { Panel } from "@/components/mission/bits";
import { Button } from "@/components/ui/button";
import { usePlatformSession, moduleVisible } from "@/lib/mission/platform/client";
import { useMission } from "@/lib/mission/store";
import {
  questions,
  type Evidence,
  type Point,
  type Question,
  type Settings,
  type Snapshot,
} from "@/lib/mission/network/contracts";
import {
  evidenceStatus,
  stopReason,
  type Explanation,
  type broadband,
} from "@/lib/mission/network/explain";

const timestamp = (at: number) => new Date(at).toLocaleString();
const field = "w-full rounded border border-border bg-background px-2 py-1.5 text-sm";
type Report = Snapshot & { broadband: ReturnType<typeof broadband> };
type Answer = Explanation & { mode: Snapshot["mode"] };

async function request<T>(path: string, signal?: AbortSignal, settings?: Settings): Promise<T> {
  const response = await fetch(`/api/v1/network/${path}`, {
    signal,
    credentials: "same-origin",
    ...(settings && {
      method: "PUT",
      headers: { "x-mc-request": "1", "content-type": "application/json" },
      body: JSON.stringify(settings),
    }),
  });
  if (!response.ok) throw new Error("Network data or settings are unavailable.");
  return response.json() as Promise<T>;
}

const labels: Record<Evidence["kind"], string> = {
  internet: "Internet",
  gateway: "Gateway",
  dns: "DNS",
  wifi: "Wi-Fi",
  device: "Device",
  tailscale: "Tailscale",
  speed: "Speed",
};

function reading(row: Evidence) {
  return [
    evidenceStatus(row),
    row.reason?.replaceAll("_", " "),
    row.rttMs === undefined ? null : `${row.rttMs} ms RTT`,
    row.packet && `${row.packet.sent - row.packet.received}/${row.packet.sent} missed`,
    row.packet?.jitterMs === undefined ? null : `${row.packet.jitterMs} ms jitter`,
    row.wifiPercent === undefined ? null : `${row.wifiPercent}% signal`,
    row.path && `Reported path · ${row.path}`,
    row.downloadBps === undefined ? null : `${(row.downloadBps / 1e6).toFixed(1)} Mb/s down`,
    row.uploadBps === undefined ? null : `${(row.uploadBps / 1e6).toFixed(1)} Mb/s up`,
  ]
    .filter(Boolean)
    .join(" · ");
}

function Samples({
  records,
  snapshot,
  empty,
}: {
  records: Evidence[];
  snapshot: Snapshot;
  empty: string;
}) {
  if (!records.length) return <p className="text-sm text-muted">{empty}</p>;
  return (
    <ul className="divide-y divide-border text-sm">
      {records.map((row) => (
        <li key={row.id} className="min-w-0 py-2">
          <div className="break-all font-medium">
            {labels[row.kind]} · {row.target}
          </div>
          <div className="text-muted">
            {stopReason(row, snapshot)
              ? `Monitoring stopped (${stopReason(row, snapshot)}) · Historical · `
              : snapshot.now - row.at > snapshot.staleAfter
                ? "No recent report · Historical · "
                : null}
            {reading(row)}
          </div>
          <time className="text-xs text-muted" dateTime={new Date(row.at).toISOString()}>
            {timestamp(row.at)} · {row.source.slice(0, 8)}
          </time>
        </li>
      ))}
    </ul>
  );
}

function History({ points, now }: { points: Point[]; now: number }) {
  const keyFor = (p: Point) => `${p.source}:${p.target}:${p.method}`;
  const paths = [
    ...new Map(points.filter((p) => p.latencyCount || p.sent).map((p) => [keyFor(p), p])).values(),
  ];
  const [path, setPath] = useState("");
  const selected = paths.find((p) => keyFor(p) === path) ?? paths[0];
  const [hours, setHours] = useState(24);
  const hourMs = 3_600_000;
  const end = Math.floor(now / hourMs) * hourMs;
  const byTime = new Map(
    selected ? points.filter((p) => keyFor(p) === keyFor(selected)).map((p) => [p.hour, p]) : [],
  );
  const data = Array.from({ length: hours }, (_, index) => {
    const at = end - (hours - 1 - index) * hourMs;
    return { at, point: byTime.get(at) };
  });
  return (
    <Panel title="Latency and packet loss history">
      {selected ? (
        <>
          <label className="block text-sm">
            Measurement path
            <select
              className={field}
              value={keyFor(selected)}
              onChange={(event) => setPath(event.target.value)}
            >
              {paths.map((p) => (
                <option key={keyFor(p)} value={keyFor(p)}>
                  {p.target} · {p.method} · {p.source.slice(0, 8)}
                </option>
              ))}
            </select>
          </label>
          <label className="mt-2 block text-sm">
            History window
            <select
              className={field}
              value={hours}
              onChange={(event) => setHours(Number(event.target.value))}
            >
              <option value={24}>Last 24 hours</option>
              <option value={168}>Last 7 days</option>
            </select>
          </label>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            {(
              [
                ["Latency", "ms", (p: Point) => p.rttMs],
                ["RTT jitter", "ms", (p: Point) => p.jitterMs],
                [
                  "Packet loss",
                  "%",
                  (p: Point) => (p.sent ? ((p.sent - p.received) * 100) / p.sent : null),
                ],
              ] as const
            ).map(([name, unit, metric]) => {
              const values = data.map(({ at, point }) => ({
                at,
                value: point ? metric(point) : null,
              }));
              const max = Math.max(unit === "%" ? 100 : 1, ...values.map((p) => p.value ?? 0));
              return (
                <div key={name} className="min-w-0">
                  <h3 className="text-sm font-medium">{name}</h3>
                  <div
                    className="my-2 grid h-16 items-end"
                    style={{ gridTemplateColumns: `repeat(${hours}, minmax(0, 1fr))` }}
                    aria-hidden="true"
                  >
                    {values.map((p) => (
                      <div
                        key={p.at}
                        className={
                          p.value === null ? "bg-muted/20" : "border-r border-background bg-primary"
                        }
                        style={{ height: `${Math.max(3, ((p.value ?? 0) * 100) / max)}%` }}
                      />
                    ))}
                  </div>
                  <details className="text-xs text-muted">
                    <summary>Hourly values</summary>
                    <ul>
                      {values.map((p) => (
                        <li key={p.at}>
                          {timestamp(p.at)} · {p.value?.toFixed(1) ?? "Unavailable"}
                          {p.value !== null && ` ${unit}`}
                        </li>
                      ))}
                    </ul>
                  </details>
                </div>
              );
            })}
          </div>
        </>
      ) : (
        <p className="text-sm text-muted">No comparable hourly measurements are available.</p>
      )}
    </Panel>
  );
}

export function NetworkRecommendations({ demo }: { demo: boolean }) {
  const [question, setQuestion] = useState<Question>("slow");
  const [answer, setAnswer] = useState<Answer>();
  const [error, setError] = useState(false);
  const [target, setTarget] = useState("");
  const [subjects, setSubjects] = useState<string[]>([]);
  useEffect(() => {
    const cancel = new AbortController();
    setTarget("");
    setSubjects([]);
    request<Report>(`snapshot?mode=${demo ? "demo" : "actual"}`, cancel.signal)
      .then((data) =>
        setSubjects(
          [
            ...new Set([...data.latest, ...data.recent, ...data.history].map((row) => row.target)),
          ].sort(),
        ),
      )
      .catch(() => {});
    return () => cancel.abort();
  }, [demo]);
  useEffect(() => {
    const cancel = new AbortController();
    setAnswer(undefined);
    setError(false);
    const params = new URLSearchParams({ question, mode: demo ? "demo" : "actual" });
    if (target) params.set("target", target);
    request<Answer>(`explain?${params}`, cancel.signal)
      .then((data) => {
        if (!cancel.signal.aborted) setAnswer(data);
      })
      .catch(() => {
        if (!cancel.signal.aborted) setError(true);
      });
    return () => cancel.abort();
  }, [question, target, demo]);
  return (
    <Panel title="Ozo recommendations">
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="min-w-0 text-sm">
          Question
          <select
            className={field}
            value={question}
            onChange={(event) => {
              setTarget("");
              setQuestion(event.target.value as Question);
            }}
          >
            {Object.entries(questions).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </label>
        {["last", "lastOnline", "lastService", "lastPath", "remote", "path", "trend"].includes(
          question,
        ) && (
          <label className="min-w-0 text-sm">
            Target
            <select
              className={field}
              value={target}
              onChange={(event) => setTarget(event.target.value)}
            >
              <option value="">All recorded targets</option>
              {subjects.map((id) => (
                <option key={id} value={id}>
                  {id}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      <div className="mt-3 space-y-2 text-sm" aria-live="polite">
        {error ? (
          <p>Network evidence is unavailable.</p>
        ) : !answer ? (
          <p>Checking recorded evidence…</p>
        ) : (
          <>
            {answer.mode === "demo" && (
              <p className="font-medium text-amber-400">Demonstration · synthetic evidence</p>
            )}
            <p className="font-medium">Confidence · {answer.confidence}</p>
            <p>
              <strong>Recorded observation</strong> · {answer.observation}
            </p>
            {answer.hypothesis && (
              <p>
                <strong>Possible cause or interpretation</strong> · {answer.hypothesis}
              </p>
            )}
            <p>
              <strong>Suggested check</strong> · {answer.recommendation}
            </p>
            {answer.evidence.length > 0 && (
              <details open={answer.evidence.length < 8}>
                <summary>Recorded evidence ({answer.evidence.length})</summary>
                <ul className="mt-2 grid gap-1 text-xs text-muted">
                  {answer.evidence.map((row) => (
                    <li key={row.id} className="break-all">
                      <time dateTime={new Date(row.at).toISOString()}>{timestamp(row.at)}</time> ·{" "}
                      {row.label}
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </>
        )}
      </div>
    </Panel>
  );
}

export function NetworkIntelligence() {
  const session = usePlatformSession();
  const demoMode = useMission((state) => state.dataMode === "demo");
  const [demo, setDemo] = useState(true);
  const [report, setReport] = useState<Report>();
  const [error, setError] = useState(false);
  const [revision, setRevision] = useState(0);
  const actualDemo = demo && demoMode && session.platformSimulation === true;
  const allowed = session.role === "operator" && moduleVisible("network", session.modules);
  useEffect(() => {
    if (!allowed) return;
    const abort = new AbortController();
    setReport(undefined);
    setError(false);
    request<Report>(`snapshot?mode=${actualDemo ? "demo" : "actual"}`, abort.signal)
      .then((data) => {
        if (!abort.signal.aborted) setReport(data);
      })
      .catch(() => {
        if (!abort.signal.aborted) setError(true);
      });
    return () => abort.abort();
  }, [allowed, actualDemo, revision]);
  if (!allowed)
    return (
      <Panel title="Network intelligence">
        <p className="text-sm text-muted">Access requires an operator with Network permission.</p>
      </Panel>
    );
  return (
    <div className="mb-3 grid gap-3">
      <Panel
        title="Current network health"
        extra={
          <Button variant="secondary" onClick={() => setRevision((n) => n + 1)}>
            Refresh
          </Button>
        }
      >
        {demoMode && session.platformSimulation && (
          <label className="mb-2 flex gap-2 text-sm">
            <input
              type="checkbox"
              checked={demo}
              onChange={(event) => setDemo(event.target.checked)}
            />
            Show demonstration data
          </label>
        )}
        {report?.mode === "demo" && (
          <p className="mb-2 font-medium text-amber-400">Demonstration · synthetic measurements</p>
        )}
        <p className="text-sm">
          {error
            ? "Network measurements are unavailable."
            : report
              ? `Broadband · ${report.broadband}. Collection · ${report.collection}.`
              : "Loading recorded measurements…"}
        </p>
        {report && (
          <p className="my-2 text-xs text-muted">Snapshot as of {timestamp(report.now)}</p>
        )}
        {report && (
          <Samples
            snapshot={report}
            records={report.latest.filter(
              (r) =>
                ["gateway", "internet", "dns", "wifi"].includes(r.kind) && !stopReason(r, report),
            )}
            empty="No gateway, internet, DNS or Wi-Fi measurements from approved monitoring paths."
          />
        )}
      </Panel>
      {report && (
        <div className="grid min-w-0 gap-3 lg:grid-cols-2">
          <Panel title="Latest measured speeds (recorded history)">
            <Samples
              snapshot={report}
              records={[
                ...new Map(
                  report.recent
                    .filter((r) => r.kind === "speed" && r.status === "ok")
                    .reverse()
                    .map((r) => [`${r.source}:${r.target}`, r]),
                ).values(),
              ]}
              empty="No speed tests are recorded. Speed tests are disabled by default."
            />
          </Panel>
          <Panel title="Active device and remote service checks">
            <Samples
              snapshot={report}
              records={report.latest.filter(
                (row) => row.kind === "device" && !stopReason(row, report),
              )}
              empty="No active device or remote service checks are recorded."
            />
            <p className="text-xs text-muted">
              An ICMP reply confirms device reachability. A TCP handshake confirms the configured
              port from its collector.
            </p>
          </Panel>
          <Panel title="Passive Tailscale status">
            <Samples
              snapshot={report}
              records={report.latest.filter(
                (row) => row.kind === "tailscale" && !stopReason(row, report),
              )}
              empty="No Tailscale status is recorded."
            />
            <p className="text-xs text-muted">
              Control-plane status and reported path leave device and service reachability
              unconfirmed.
            </p>
          </Panel>
          {report.latest.some((row) => stopReason(row, report)) && (
            <Panel title="Stopped monitoring">
              <Samples
                snapshot={report}
                records={report.latest.filter((row) => stopReason(row, report))}
                empty=""
              />
            </Panel>
          )}
          <History points={report.history} now={report.now} />
          <Panel title="Recent outages">
            {!report.outages.length ? (
              <p className="text-sm text-muted">No outages are recorded.</p>
            ) : (
              <ul className="grid gap-2 text-sm">
                {report.outages.map((row) => (
                  <li key={`${row.source}:${row.target}:${row.started}`}>
                    <p className="break-all">
                      {row.kind === "tailscale"
                        ? "Tailscale status history (passive)"
                        : labels[row.kind]}{" "}
                      · {row.target} · {row.source.slice(0, 8)}
                    </p>
                    <p className="text-muted">
                      {timestamp(row.started)} →{" "}
                      {row.ended ? timestamp(row.ended) : "No recovery recorded"}
                      {stopReason(row, report) &&
                        ` · Monitoring stopped (${stopReason(row, report)})`}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
          <Panel title="Network event timeline">
            <Samples
              snapshot={report}
              records={report.recent.slice(0, 12)}
              empty="No network checks are recorded."
            />
          </Panel>
          <NetworkRecommendations key={`${actualDemo}:${revision}`} demo={actualDemo} />
        </div>
      )}
      <NetworkSettings onSaved={() => setRevision((n) => n + 1)} />
    </div>
  );
}

const numbers: [keyof Omit<Settings, "enabled" | "speedEnabled" | "grants">, string][] = [
  ["intervalSec", "Collection interval (seconds)"],
  ["timeoutMs", "Probe timeout (ms)"],
  ["concurrency", "Probe concurrency"],
  ["speedTimeoutSec", "Speed test timeout (seconds)"],
  ["speedBytesPerDirection", "Speed test bytes per direction"],
  ["speedDailyBytes", "Speed test 24-hour bytes"],
  ["detailDays", "Detailed retention (days)"],
  ["summaryDays", "Summary retention (days)"],
];

function NetworkSettings({ onSaved }: { onSaved: () => void }) {
  const [settings, setSettings] = useState<Settings>();
  const [grants, setGrants] = useState("");
  const [notice, setNotice] = useState("");
  const [saving, setSaving] = useState(false);
  return (
    <Panel title="Collection settings">
      {!settings ? (
        <Button
          variant="secondary"
          onClick={() => {
            request<Settings>("settings")
              .then((value) => {
                setSettings(value);
                setGrants(JSON.stringify(value.grants, null, 2));
                setNotice("");
              })
              .catch(() => setNotice("Collection settings are unavailable."));
          }}
        >
          Load settings
        </Button>
      ) : (
        <form
          className="grid gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            setSaving(true);
            Promise.resolve()
              .then(() =>
                request<Settings>("settings", undefined, {
                  ...settings,
                  grants: JSON.parse(grants),
                }),
              )
              .then((value) => {
                setSettings(value);
                setNotice("Collection settings saved.");
                onSaved();
              })
              .catch(() =>
                setNotice(
                  "Settings were refused. Check the limits and approved target identifiers.",
                ),
              )
              .finally(() => setSaving(false));
          }}
        >
          <label className="flex gap-2 text-sm">
            <input
              type="checkbox"
              checked={settings.enabled}
              onChange={(event) => setSettings({ ...settings, enabled: event.target.checked })}
            />{" "}
            Enable collection policy
          </label>
          <label className="flex gap-2 text-sm">
            <input
              type="checkbox"
              checked={settings.speedEnabled}
              onChange={(event) => setSettings({ ...settings, speedEnabled: event.target.checked })}
            />{" "}
            Allow manual speed tests
          </label>
          <div className="grid gap-2 sm:grid-cols-2">
            {numbers.map(([key, label]) => (
              <label key={key} className="text-sm">
                {label}
                <input
                  className={field}
                  type="number"
                  required
                  value={settings[key]}
                  onChange={(event) =>
                    setSettings({ ...settings, [key]: event.target.valueAsNumber })
                  }
                />
              </label>
            ))}
          </div>
          <label className="text-sm">
            Approved collector IDs and opaque targets (JSON)
            <textarea
              className={field}
              rows={4}
              value={grants}
              onChange={(event) => setGrants(event.target.value)}
            />
          </label>
          <Button disabled={saving} type="submit" variant="secondary">
            Save collection settings
          </Button>
        </form>
      )}
      {notice && (
        <p className="mt-2 text-sm" role="status">
          {notice}
        </p>
      )}
    </Panel>
  );
}
