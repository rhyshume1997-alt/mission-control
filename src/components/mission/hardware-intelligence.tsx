import { useEffect, useRef, useState } from "react";
import { Panel } from "@/components/mission/bits";
import { Button } from "@/components/ui/button";
import { usePlatformSession, moduleVisible } from "@/lib/mission/platform/client";
import { useMission } from "@/lib/mission/store";
import {
  hardwareQuestions,
  type HardwareDevice,
  type HistoryRange,
  type HistorySeries,
  type HistoryView,
  type Reading,
} from "@/lib/mission/hardware";
import { currentObservation, displayReading, explainHardware, type Workload } from "@/lib/mission/hardware-explain";
import { afterRefresh, revalidateEveryMs, snapshotNow, withVerifiedCurrency } from "@/lib/mission/hardware-clock";

type Snapshot = { mode: "actual" | "demo"; asOf?: number; devices: HardwareDevice[] };
const input = "block w-full min-w-0 rounded-md border border-border bg-bg px-2 py-2 text-sm";
const gib = 1024 ** 3;
const categories = {
  CPU: ["cpu"],
  GPU: ["gpu", "vram"],
  Memory: ["ram", "paging", "memory"],
  Storage: ["disk", "storage"],
  Device: ["uptime", "power", "workload"],
};

const names: Partial<Record<Reading["metric"], string>> = {
  cpuUtil: "Processor utilisation",
  cpuClock: "Reported processor clock",
  cpuTemp: "Processor temperature",
  cpuThrottle: "Thermal throttling",
  gpuUtil: "GPU utilisation",
  gpuModel: "GPU model",
  gpuDriver: "Driver",
  gpuShared: "Shared memory",
  vramTotal: "Dedicated VRAM capacity",
  vramUsed: "Dedicated VRAM in use",
  gpuTemp: "GPU temperature",
  gpuPower: "Power draw",
  gpuClock: "Graphics clock",
  gpuMemClock: "Memory clock",
  gpuThermalLimit: "Thermal limit",
  gpuPowerLimit: "Power limit",
  ramTotal: "Physical capacity",
  ramUsed: "Physical RAM in use",
  ramAvailable: "Available physical memory",
  memoryPressure: "Memory pressure indicator (source-specific)",
  paging: "Paging rate (source-specific)",
  diskTotal: "Capacity",
  diskFree: "Volume free space",
  diskRead: "Read activity",
  diskWrite: "Write activity",
  diskHealth: "Reported SMART health",
  diskTemp: "Drive temperature",
  storageClass: "Storage class",
  uptime: "OS uptime",
  power: "Power source",
};
function status(state: HardwareDevice["state"]) {
  return {
    current: "Current",
    stale: "Stale",
    disabled: "Monitoring disabled",
    no_data: "No hardware reports",
  }[state];
}

export function HardwareIntelligence({ assistant = false }: { assistant?: boolean }) {
  const session = usePlatformSession();
  const allowed = session.role === "operator" && moduleVisible("fleet", session.modules);
  const mode = useMission((state) => state.dataMode);
  const demo = mode === "demo" && session.platformSimulation === true;
  const [revision, refresh] = useState(0);
  // Background revalidation keeps the page's data until the new answer arrives, but a failure clears it.
  const silent = useRef(false);
  const fetchedAt = useRef(0);
  const [tick, setTick] = useState(0);
  const [device, select] = useState("");
  const [group, setGroup] = useState<keyof typeof categories>("CPU");
  const [stored, setSnapshot] = useState<Snapshot>();
  const snapshot = stored?.mode === (demo ? "demo" : "actual") ? stored : undefined;
  const [error, setError] = useState(false);
  const [question, ask] = useState<keyof typeof hardwareQuestions>("slow");
  const [requirements, setRequirements] = useState<Workload>();
  useEffect(() => {
    if (!allowed) return;
    const cancel = new AbortController();
    const params = new URLSearchParams({ mode: demo ? "demo" : "actual", device });
    setError(false);
    if (!silent.current) setSnapshot(undefined);
    silent.current = false;
    fetch(`/api/v1/hardware?${params}`, { credentials: "same-origin", signal: cancel.signal })
      .then((response) => {
        if (!response.ok) throw new Error("Unavailable");
        return response.json() as Promise<Snapshot>;
      })
      .then((value) => {
        if (cancel.signal.aborted) return;
        fetchedAt.current = performance.now();
        setSnapshot((previous) => afterRefresh(previous, { ok: true, value }));
        if (!value.devices.some((entry) => entry.id === device)) select(value.devices[0]?.id ?? "");
      })
      .catch(() => {
        // A failed refresh must not leave the previous diagnosis on screen as if it were current.
        if (!cancel.signal.aborted) {
          setSnapshot((previous) => afterRefresh(previous, { ok: false }));
          setError(true);
        }
      });
    return () => cancel.abort();
  }, [allowed, demo, device, revision]);
  useEffect(() => {
    if (!allowed || demo) return;
    const timer = setInterval(() => {
      silent.current = true;
      refresh((n) => n + 1);
    }, revalidateEveryMs);
    const clock = setInterval(() => setTick((n) => n + 1), 15_000);
    return () => {
      clearInterval(timer);
      clearInterval(clock);
    };
  }, [allowed, demo]);
  if (!allowed) return null;
  const current = snapshot?.devices.find((entry) => entry.id === device);
  const rows = current?.latest?.sample.readings ?? [];
  const matching = rows.filter((row) =>
    categories[group].some((prefix) => row.metric.startsWith(prefix)),
  );
  // Restart rows come from the retained event log (up to 90 days), not only the 48 hour detail.
  const epochs = (current?.history?.events ?? []).filter((event) => event.kind === "boot");
  void tick;
  const mono = performance.now();
  const evidenceNow = snapshotNow(snapshot?.asOf, fetchedAt.current, mono);
  const verified = demo || !snapshot ? snapshot?.devices : withVerifiedCurrency(snapshot.devices, mono - fetchedAt.current);
  const judged = verified?.find((entry) => entry.id === device);
  // The label follows the same judgement as Ozo: age at question time and last successful verification.
  const shownState: HardwareDevice["state"] | undefined = judged
    ? judged.state === "current" && !currentObservation(judged, evidenceNow)
      ? "stale"
      : judged.state
    : current?.state;
  const answers = judged ? explainHardware(judged, question, requirements, verified, evidenceNow) : null;
  return (
    <div className="mb-3 min-w-0 space-y-3">
      <Panel
        title={assistant ? "Ozo hardware evidence" : "Hardware intelligence"}
        extra={
          <Button variant="secondary" onClick={() => refresh((n) => n + 1)}>
            Refresh hardware
          </Button>
        }
      >
        {snapshot?.mode === "demo" && (
          <p className="mb-2 text-sm font-medium text-amber-400">
            Demonstration · synthetic hardware
          </p>
        )}
        {error ? (
          <p>Hardware observations are unavailable.</p>
        ) : !snapshot ? (
          <p>Loading hardware observations…</p>
        ) : !snapshot.devices.length ? (
          <p>No enrolled collectors have hardware observations.</p>
        ) : (
          <label className="block text-sm">
            Hardware device
            <select
              className={input}
              value={device}
              onChange={(event) => {
                select(event.target.value);
                setRequirements(undefined);
              }}
            >
              {snapshot.devices.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.label} · {status(entry.state)}
                </option>
              ))}
            </select>
          </label>
        )}
        {current && (
          <p className="mt-2 text-sm text-muted">
            {status(shownState ?? current.state)}
            {current.latest && (
              <>
                {" "}
                · Last observation{" "}
                <time dateTime={new Date(current.latest.at).toISOString()}>
                  {new Date(current.latest.at).toLocaleString()}
                </time>
              </>
            )}
          </p>
        )}
      </Panel>
      {!assistant && current && (
        <>
          <Panel title="Resource overview">
            <dl className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              {(["cpuUtil", "ramAvailable", "vramUsed", "uptime"] as const).map((metric) => {
                const row = rows.find(
                  (entry) =>
                    entry.metric === metric && (metric !== "cpuUtil" || entry.resource === "cpu"),
                );
                return (
                  <div key={metric}>
                    <dt className="text-xs text-muted">{names[metric]}</dt>
                    <dd className="text-sm">{row ? displayReading(row) : "Unavailable"}</dd>
                  </div>
                );
              })}
            </dl>
          </Panel>
          <Panel title="Hardware details">
            <div className="mb-3 flex flex-wrap gap-2">
              {Object.keys(categories).map((key) => (
                <Button
                  key={key}
                  variant="secondary"
                  aria-pressed={key === group}
                  onClick={() => setGroup(key as keyof typeof categories)}
                >
                  {key}
                </Button>
              ))}
            </div>
            {group === "Storage" && (
              <p className="mb-2 text-xs text-muted">
                Drive inventory and volume capacity are reported separately. Totals are per
                resource.
              </p>
            )}
            {group === "GPU" && (
              <p className="mb-2 text-xs text-muted">
                Dedicated VRAM and shared memory are separate. Activity alone cannot identify a
                workload.
              </p>
            )}
            {matching.length ? (
              <ul className="grid gap-2 sm:grid-cols-2">
                {matching.map((row) => (
                  <li
                    key={row.resource + row.metric}
                    className="min-w-0 rounded border border-border p-2 text-sm"
                  >
                    <strong>{names[row.metric] ?? row.metric}</strong> · {displayReading(row)}
                    <p className="break-words text-xs text-muted">
                      {row.resource} · {row.source.replaceAll("_", " ")}
                    </p>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-muted">No readings for this resource category.</p>
            )}
            {group === "Device" && (
              <ul className="mt-3 text-sm">
                {epochs.map((entry) => (
                  <li key={entry.at}>
                    Kernel boot change first observed {new Date(entry.at).toLocaleString()}
                  </li>
                ))}
                {!epochs.length && (
                  <li className="text-muted">No kernel boot change in the retained 7 day view.</li>
                )}
              </ul>
            )}
          </Panel>
          <HardwareHistory key={device} device={device} initial={current.history} demo={snapshot?.mode === "demo"} />
        </>
      )}
      {current && answers && (
        <Panel title="Hardware recommendations">
          <label className="block text-sm">
            Hardware question
            <select
              className={input}
              value={question}
              onChange={(event) => ask(event.target.value as keyof typeof hardwareQuestions)}
            >
              {Object.entries(hardwareQuestions).map(([key, value]) => (
                <option key={key} value={key}>
                  {value}
                </option>
              ))}
            </select>
          </label>
          {question === "compare" && (
            <form
              className="my-3 grid gap-2 sm:grid-cols-2"
              onSubmit={(event) => {
                event.preventDefault();
                const form = new FormData(event.currentTarget);
                const bytes = (name: string) =>
                  form.get(name) ? Number(form.get(name)) * gib : undefined;
                setRequirements({
                  os: form.get("os") === "windows" ? "windows" : "ubuntu",
                  ram: bytes("ram") ?? 0,
                  vram: bytes("vram"),
                  weights: bytes("weights"),
                  runtime: bytes("runtime"),
                  context: bytes("context"),
                });
              }}
            >
              <label className="text-sm">
                Required operating system
                <select className={input} name="os">
                  <option value="windows">Windows</option>
                  <option value="ubuntu">Ubuntu</option>
                </select>
              </label>
              {(
                [
                  ["ram", "Required RAM"],
                  ["vram", "Required dedicated VRAM"],
                  ["weights", "Model weights"],
                  ["runtime", "Runtime overhead"],
                  ["context", "Context memory"],
                ] as const
              ).map(([name, label]) => (
                <label className="text-sm" key={name}>
                  {label} (GiB)
                  <input
                    className={input}
                    type="number"
                    min={name === "ram" ? 0.01 : 0}
                    max={1048576}
                    step="any"
                    required={name === "ram"}
                    name={name}
                  />
                </label>
              ))}
              <Button type="submit" variant="secondary">
                Compare observed headroom
              </Button>
            </form>
          )}
          <p className="mt-2 text-sm">Confidence · {answers.confidence}</p>
          <p className="mt-1 text-sm" aria-live="polite">
            {answers.observation}
          </p>
          {answers.hypothesis && (
            <p className="text-sm">
              <strong>Possible cause</strong> · {answers.hypothesis}
            </p>
          )}
          {answers.citations.length > 0 && (
            <details className="mt-2 text-xs text-muted">
              <summary>Recorded evidence ({answers.citations.length})</summary>
              <ul>
                {answers.citations.map((cite, i) => (
                  <li key={i}>
                    <time dateTime={new Date(cite.at).toISOString()}>
                      {new Date(cite.at).toLocaleString()}
                    </time>{" "}
                    · {cite.label}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </Panel>
      )}
    </div>
  );
}

const chartMetrics = [
  "cpuUtil",
  "cpuClock",
  "cpuTemp",
  "ramUsed",
  "ramAvailable",
  "memoryPressure",
  "paging",
  "gpuUtil",
  "gpuTemp",
  "gpuPower",
  "gpuClock",
  "gpuMemClock",
  "vramUsed",
  "gpuThermalLimit",
  "gpuPowerLimit",
  "diskFree",
  "diskRead",
  "diskWrite",
  "diskTemp",
] as const;
const ranges: { value: Exclude<HistoryRange, "custom">; label: string }[] = [
  { value: "24h", label: "24 hours" },
  { value: "7d", label: "7 days" },
  { value: "90d", label: "90 days" },
];
const seriesKey = (row: HistorySeries) => [row.resource, row.source, row.epoch, row.boot].join(":");
const when = (value: number) => new Date(value).toLocaleString();
const span = (ms: number) =>
  ms >= 86_400_000 ? `${(ms / 86_400_000).toFixed(1)} days` : `${Math.round(ms / 60_000)} minutes`;

function HardwareHistory({
  device,
  initial,
  demo,
}: {
  device: string;
  initial: HistoryView | null;
  demo: boolean;
}) {
  const [metric, setMetric] = useState<(typeof chartMetrics)[number]>("cpuUtil");
  const [range, setRange] = useState<Exclude<HistoryRange, "custom">>("7d");
  const [series, setSeries] = useState("");
  const [view, setView] = useState<HistoryView | null>(demo ? initial : null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (demo) return;
    const cancel = new AbortController();
    setFailed(false);
    setView(null);
    const params = new URLSearchParams({ device, range, metric });
    fetch(`/api/v1/hardware/history?${params}`, { credentials: "same-origin", signal: cancel.signal })
      .then((response) => {
        if (!response.ok) throw new Error("Unavailable");
        return response.json() as Promise<{ history: HistoryView }>;
      })
      .then((value) => !cancel.signal.aborted && setView(value.history))
      .catch(() => !cancel.signal.aborted && setFailed(true));
    return () => cancel.abort();
  }, [device, range, metric, demo]);
  const choices = view?.series.filter((row) => row.metric === metric) ?? [];
  const selected = choices.find((row) => seriesKey(row) === series) ?? choices[0];
  const buckets = view ? Math.max(1, Math.round((view.to - view.from) / view.bucketMs)) : 0;
  const bins: (number | null)[] = Array.from({ length: buckets }, () => null);
  if (view && selected)
    for (const point of selected.points) {
      const index = Math.floor((point.t - view.from) / view.bucketMs);
      if (index >= 0 && index < buckets) bins[index] = point.mean;
    }
  const max = Math.max(1, ...(selected?.points.map((point) => point.max) ?? [1]));
  const resourceEpochs = new Set(choices.filter((row) => selected && row.resource === selected.resource).map((row) => row.epoch));
  return (
    <Panel title="Historical hardware readings">
      <div className="grid gap-2 sm:grid-cols-3">
        <label className="text-sm">
          Metric
          <select
            className={input}
            value={metric}
            onChange={(event) => {
              setMetric(event.target.value as typeof metric);
              setSeries("");
            }}
          >
            {chartMetrics.map((name) => (
              <option key={name} value={name}>
                {names[name] ?? name}
              </option>
            ))}
          </select>
        </label>
        <label className="text-sm">
          Window
          <select
            className={input}
            value={range}
            onChange={(event) => setRange(event.target.value as typeof range)}
          >
            {ranges.map((entry) => (
              <option key={entry.value} value={entry.value}>
                {entry.label}
              </option>
            ))}
          </select>
        </label>
        <label className="text-sm">
          Series
          <select
            className={input}
            value={selected ? seriesKey(selected) : ""}
            disabled={!choices.length}
            onChange={(event) => setSeries(event.target.value)}
          >
            {choices.map((row) => (
              <option key={seriesKey(row)} value={seriesKey(row)}>
                {row.resource} · {row.source.replaceAll("_", " ")} · identity epoch {row.epoch} ·{" "}
                {row.boot ? `boot ${row.boot.slice(0, 6)}` : "unknown boot"}
              </option>
            ))}
          </select>
        </label>
      </div>
      {failed ? (
        <p className="mt-2 text-sm">Historical readings are unavailable.</p>
      ) : !view ? (
        <p className="mt-2 text-sm text-muted">Loading retained readings…</p>
      ) : (
        <>
          <p className="mt-2 text-xs text-muted" aria-live="polite">
            {view.retainedFrom === null
              ? "No hourly measurements are retained for this device."
              : `Retained data begins ${when(view.retainedFrom)}. `}
            {view.coverage.ratio !== null &&
              `Coverage of this window: ${(view.coverage.ratio * 100).toFixed(1)}% (${view.coverage.reports.toLocaleString()} reports over ${span(view.coverage.expectedMs)}).`}
            {view.retention.rowCap &&
              ` Older data was removed to respect the ${view.retention.days} day hourly row cap.`}
          </p>
          {(view.coverage.gaps.length > 0 || view.coverage.restarts > 0 || view.coverage.bootChanges > 0) && (
            <details className="mt-1 text-xs text-muted" open={view.coverage.gaps.length > 0}>
              <summary>
                {view.coverage.gaps.length} reporting gap(s) · {view.coverage.bootChanges} boot change(s) ·{" "}
                {view.coverage.restarts} collector restart(s)
              </summary>
              <ul>
                {view.coverage.gaps.map((gap) => (
                  <li key={gap.from}>
                    {gap.kind === "silent" ? "No reports since" : "No reports from"} {when(gap.from)}
                    {gap.kind === "gap" ? ` to ${when(gap.to)}` : ""} · {span(gap.to - gap.from)}. Gaps are not
                    interpolated.
                  </li>
                ))}
              </ul>
            </details>
          )}
          {view.seriesTruncated && (
            <p className="mt-1 text-xs text-muted">
              More series exist than are shown. Narrow the request by resource to see the rest.
            </p>
          )}
          {resourceEpochs.size > 1 && (
            <p className="mt-1 text-xs text-muted">
              This resource changed identity or capacity. Each identity epoch is a separate series and
              earlier epochs are never combined with later ones.
            </p>
          )}
          {selected ? (
            <>
              <div
                className="my-3 grid h-20 min-w-0 items-end border-b border-border"
                aria-hidden="true"
                style={{ gridTemplateColumns: `repeat(${buckets}, minmax(0, 1fr))` }}
              >
                {bins.map((value, index) => (
                  <span
                    key={index}
                    className={value === null ? "bg-transparent" : "border-r border-bg bg-accent"}
                    style={{ height: `${value === null ? 0 : Math.max(2, (100 * value) / max)}%` }}
                  />
                ))}
              </div>
              <p className="text-xs text-muted">
                {selected.points.length} of {buckets} {view.bucketMs >= 86_400_000 ? "daily" : "hourly"} buckets
                have data. Empty positions mean no report, not zero.
                {selected.missing > 0 && ` ${selected.missing} reading(s) were unavailable (counter reset or first baseline).`}
              </p>
              <details className="text-sm text-muted">
                <summary>{view.bucketMs >= 86_400_000 ? "Daily" : "Hourly"} averages and observed peaks</summary>
                <ul className="max-h-48 overflow-y-auto">
                  {[...selected.points].reverse().map((row) => (
                    <li key={row.t}>
                      {when(row.t)} · mean {row.mean.toFixed(2)} · min {row.min === null ? "not recorded" : row.min.toFixed(2)}{" "}
                      · peak {row.max.toFixed(2)} · {row.n} samples
                    </li>
                  ))}
                </ul>
              </details>
            </>
          ) : (
            <p className="mt-2 text-sm text-muted">No retained measurements for this metric in the window.</p>
          )}
        </>
      )}
    </Panel>
  );
}
