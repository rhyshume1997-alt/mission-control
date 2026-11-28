import { useEffect, useState } from "react";
import { Panel } from "@/components/mission/bits";
import { Button } from "@/components/ui/button";
import { usePlatformSession, moduleVisible } from "@/lib/mission/platform/client";
import { useMission } from "@/lib/mission/store";
import { hardwareQuestions, type HardwareDevice, type Reading } from "@/lib/mission/hardware";
import { displayReading, explainHardware, type Workload } from "@/lib/mission/hardware-explain";

type Snapshot = { mode: "actual" | "demo"; devices: HardwareDevice[] };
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
    setSnapshot(undefined);
    fetch(`/api/v1/hardware?${params}`, { credentials: "same-origin", signal: cancel.signal })
      .then((response) => {
        if (!response.ok) throw new Error("Unavailable");
        return response.json() as Promise<Snapshot>;
      })
      .then((value) => {
        if (cancel.signal.aborted) return;
        setSnapshot(value);
        if (!value.devices.some((entry) => entry.id === device)) select(value.devices[0]?.id ?? "");
      })
      .catch(() => {
        if (!cancel.signal.aborted) setError(true);
      });
    return () => cancel.abort();
  }, [allowed, demo, device, revision]);
  if (!allowed) return null;
  const current = snapshot?.devices.find((entry) => entry.id === device);
  const rows = current?.latest?.sample.readings ?? [];
  const matching = rows.filter((row) =>
    categories[group].some((prefix) => row.metric.startsWith(prefix)),
  );
  const epochs =
    current?.recent.filter(
      (sample, i, all) =>
        sample.sample.boot &&
        all[i + 1]?.sample.boot &&
        sample.sample.boot !== all[i + 1]?.sample.boot,
    ) ?? [];
  const answers = current
    ? explainHardware(current, question, requirements, snapshot?.devices)
    : null;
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
            {status(current.state)}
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
              </ul>
            )}
          </Panel>
          <HardwareHistory key={device} history={current.history} />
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

function HardwareHistory({ history }: { history: HardwareDevice["history"] }) {
  const [series, setSeries] = useState("");
  const [hours, setHours] = useState(24);
  const keyFor = (row: HardwareDevice["history"][number]) =>
    [row.resource, row.metric, row.source, row.boot].join(":");
  const choices = [...new Map(history.map((row) => [keyFor(row), row])).values()];
  const selected = choices.find((row) => keyFor(row) === series) ?? choices[0];
  const latest = selected?.hour ?? 0;
  const points = selected
    ? history
        .filter((row) => keyFor(row) === keyFor(selected) && row.hour > latest - hours * 3600000)
        .reverse()
    : [];
  const max = Math.max(1, ...points.map((row) => row.max));
  const width = Math.min(hours, 96);
  const bins: (number | null)[] = Array.from({ length: width }, () => null);
  for (const point of points) {
    const index = width - 1 - Math.floor(((latest - point.hour) * width) / (hours * 3600000));
    if (index >= 0 && index < width) bins[index] = Math.max(bins[index] ?? 0, point.mean);
  }

  return (
    <Panel title="Historical hardware readings">
      {selected ? (
        <>
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="text-sm">
              Series
              <select
                className={input}
                value={keyFor(selected)}
                onChange={(event) => setSeries(event.target.value)}
              >
                {choices.map((row) => (
                  <option key={keyFor(row)} value={keyFor(row)}>
                    {row.resource} · {names[row.metric] ?? row.metric} · {row.source} ·{" "}
                    {row.boot || "unknown boot"}
                  </option>
                ))}
              </select>
            </label>
            <label className="text-sm">
              Window
              <select
                className={input}
                value={hours}
                onChange={(event) => setHours(Number(event.target.value))}
              >
                <option value={24}>24 hours</option>
                <option value={168}>7 days</option>
                <option value={2160}>90 days</option>
              </select>
            </label>
          </div>
          <div
            className="my-3 grid h-20 min-w-0 items-end border-b border-border"
            aria-hidden="true"
            style={{ gridTemplateColumns: `repeat(${width}, minmax(0, 1fr))` }}
          >
            {bins.map((value, index) => (
              <span
                key={index}
                className={value === null ? "bg-transparent" : "border-r border-bg bg-accent"}
                style={{ height: `${value === null ? 0 : Math.max(2, (100 * value) / max)}%` }}
              />
            ))}
          </div>
          <details className="text-sm text-muted">
            <summary>Hourly averages and observed peaks</summary>
            <ul className="max-h-48 overflow-y-auto">
              {[...points].reverse().map((row) => (
                <li key={row.hour}>
                  {new Date(row.hour).toLocaleString()} · mean {row.mean.toFixed(2)} · peak{" "}
                  {row.max.toFixed(2)} · {row.n} samples
                </li>
              ))}
            </ul>
          </details>
        </>
      ) : (
        <p className="text-sm text-muted">No retained hourly measurements.</p>
      )}
    </Panel>
  );
}
