import { useEffect, useState, type ReactNode } from "react";
import {
  Area,
  AreaChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { Button } from "@/components/ui/button";
import { Bar, Metric, Panel, SourceMark, TruthBanner } from "@/components/mission/bits";
import { PayloadFacts, useCollector } from "@/components/mission/readings";
import {
  STALE_AFTER_MS,
  VRAM_TOTAL_GB,
  classifyFreshness,
  cpuAlert,
  demoAutomations,
  demoHealth,
  demoModelTps,
  demoWorkstation,
  provisionLabel,
  widgetLabels,
  type LayoutPreset,
  type WidgetId,
} from "@/lib/mission/model";
import { useMission } from "@/lib/mission/store";

function useClock(active: boolean) {
  const [now, setNow] = useState(0);
  const [tick, setTick] = useState(0);
  const [online, setOnline] = useState(true);
  useEffect(() => {
    const sync = () => {
      setNow(Date.now());
      setOnline(navigator.onLine);
    };
    sync();
    const id = window.setInterval(() => {
      sync();
      if (active) setTick((value) => value + 1);
    }, 3000);
    window.addEventListener("online", sync);
    window.addEventListener("offline", sync);
    return () => {
      window.clearInterval(id);
      window.removeEventListener("online", sync);
      window.removeEventListener("offline", sync);
    };
  }, [active]);
  return { now, tick, online };
}

export function OverviewPage() {
  const mode = useMission((state) => state.dataMode);
  const layout = useMission((state) => state.layout);
  const devices = useMission((state) => state.devices);
  const businesses = useMission((state) => state.businesses);
  const threshold = useMission((state) => state.alertCpuPct);
  const moveWidget = useMission((state) => state.moveWidget);
  const toggleWidget = useMission((state) => state.toggleWidget);
  const cycleWidgetSpan = useMission((state) => state.cycleWidgetSpan);
  const setPreset = useMission((state) => state.setPreset);
  const [arrange, setArrange] = useState(false);
  const [chartOn, setChartOn] = useState(false);
  const demo = mode === "demo";
  const { now, tick, online } = useClock(demo);
  const sample = demoWorkstation(tick);
  const staleAt = now > 0 ? now - STALE_AFTER_MS - 60_000 : null;
  const workstation = useCollector("workstation");
  const lenovo = useCollector("lenovo");
  const liveCpu = workstation?.payload?.cpu.percent ?? null;

  useEffect(() => setChartOn(true), []);

  const blocks: Record<WidgetId, () => ReactNode> = {
    fleet: () => (
      <div className="overflow-x-auto">
        <table className="w-full min-w-[36rem] text-left text-sm">
          <thead className="text-xs text-subtle">
            <tr>
              <th className="py-2 font-medium">Device</th>
              <th className="py-2 font-medium">Record</th>
              <th className="py-2 font-medium">Signal</th>
            </tr>
          </thead>
          <tbody>
            {devices.map((device) => (
              <tr key={device.id} className="border-t border-border">
                <td className="py-3 pr-3">
                  <div className="font-medium">{device.name}</div>
                  <div className="text-xs text-muted">{device.hardware}</div>
                </td>
                <td className="py-3 pr-3 text-muted">{provisionLabel[device.provision]}</td>
                <td className="py-3">
                  {demo ? (
                    <SourceMark origin="none" freshness="none" />
                  ) : (
                    <CollectorLink inventoryId={device.id} />
                  )}
                </td>
              </tr>
            ))}
            <tr className="border-t border-border">
              <td className="py-3 pr-3">
                <div className="font-medium">This browser</div>
                <div className="text-xs text-muted">The screen you are using</div>
              </td>
              <td className="py-3 pr-3 text-muted">{online ? "Online" : "Offline"}</td>
              <td className="py-3">
                {now > 0 ? (
                  <SourceMark origin="browser" freshness="current" />
                ) : (
                  <SourceMark origin="none" freshness="none" />
                )}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    ),
    compute: () =>
      demo ? (
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <Metric label="Workstation CPU" value={String(sample.cpu)} unit="%" detail={`${sample.cpuTemp}°C illustrative`} />
            <Bar value={sample.cpu} />
          </div>
          <div>
            <Metric label="RTX 5080" value={String(sample.gpu)} unit="%" detail={`${sample.gpuTemp}°C illustrative`} />
            <Bar value={sample.gpu} />
          </div>
        </div>
      ) : workstation?.payload || lenovo?.payload ? (
        <div className="grid gap-4">
          {workstation?.payload ? <PayloadFacts payload={workstation.payload} /> : <p className="text-sm text-muted">Workstation collector has not posted a sample.</p>}
          {lenovo?.payload ? (
            <div>
              <p className="mb-2 text-xs text-subtle">Lenovo</p>
              <PayloadFacts payload={lenovo.payload} />
            </div>
          ) : (
            <p className="text-sm text-muted">Lenovo collector has not posted a sample. Install the Ubuntu collector there to see its readings.</p>
          )}
        </div>
      ) : (
        <p className="text-sm text-muted">CPU and GPU stay blank until a collector reports them. Nothing is estimated.</p>
      ),
    memory: () =>
      demo ? (
        <div className="grid gap-4">
          <div>
            <Metric
              label="VRAM"
              value={`${sample.vram.toFixed(1)} / ${VRAM_TOTAL_GB}`}
              unit="GB"
              detail="Illustrative allocation on a 16GB card"
            />
            <Bar value={(sample.vram / VRAM_TOTAL_GB) * 100} />
          </div>
          <div>
            <Metric label="System RAM" value={String(sample.ram)} unit="%" detail="Capacity was not recorded, so this is only a percentage sketch" />
            <Bar value={sample.ram} />
          </div>
        </div>
      ) : (
        <p className="text-sm text-muted">
          Memory stays blank until a collector reports bytes. The 16GB VRAM figure is a hardware specification, not a reading.
        </p>
      ),
    network: () =>
      demo ? (
        <div className="grid grid-cols-2 gap-4">
          <Metric label="Sample in" value={sample.netIn.toFixed(1)} unit="Mb/s" />
          <Metric label="Sample out" value={sample.netOut.toFixed(1)} unit="Mb/s" />
        </div>
      ) : (
        <p className="text-sm text-muted">
          Throughput stays blank until a collector reports byte counters. Browser link status is separate and is on the fleet row.
        </p>
      ),
    storage: () => (
      <div className="grid gap-3 text-sm">
        <p className="text-muted">Workstation capacity is not recorded.</p>
        <p>Lenovo specification: 256GB SSD. Used space appears here only after the Ubuntu collector posts it.</p>
        {demo ? (
          <div>
            <Metric label="Sample volume" value="1.2 / 2.0" unit="TB" detail="Fictional disk, not detected" />
            <Bar value={60} />
          </div>
        ) : null}
      </div>
    ),
    models: () =>
      demo ? (
        <ul className="grid gap-2 text-sm">
          <li className="flex items-center justify-between gap-3">
            <span>sample:qwen2.5-7b</span>
            <span className="font-mono text-xs text-muted">{demoModelTps(tick)} tok/s</span>
          </li>
          <li className="text-xs text-muted">Example load only. No model process is running.</li>
        </ul>
      ) : (
        <p className="text-sm text-muted">No model runtime reported an inventory.</p>
      ),
    automations: () =>
      demo ? (
        <ul className="grid gap-2 text-sm">
          {demoAutomations(tick).map((row) => (
            <li key={row.id} className="flex items-center justify-between gap-3">
              <span>{row.name}</span>
              <span className="font-mono text-xs text-muted">{row.state}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted">n8n is not connected. Execution stays disabled.</p>
      ),
    sites: () => (
      <ul className="grid gap-2 text-sm">
        {businesses.map((business) => (
          <li key={business.id} className="flex items-center justify-between gap-3">
            <span>{business.name}</span>
            <span className="text-xs text-muted">{business.website ? "URL saved, not checked" : "No URL"}</span>
          </li>
        ))}
        {demo ? <li className="text-xs text-muted">Sample probe example.invalid is not your site.</li> : null}
      </ul>
    ),
    github: () =>
      demo ? (
        <p className="text-sm text-muted">
          sample/not-a-real-repo · illustrative commit. Your GitHub account is not connected.
        </p>
      ) : (
        <p className="text-sm text-muted">GitHub activity is unavailable. No token is stored.</p>
      ),
    deploys: () =>
      demo ? (
        <p className="text-sm text-muted">sample/preview · example.invalid · not a Vercel account.</p>
      ) : (
        <p className="text-sm text-muted">Deployments are unavailable.</p>
      ),
    alerts: () => {
      const alert = demo
        ? cpuAlert(sample.cpu, threshold, "demonstration")
        : cpuAlert(liveCpu, threshold, liveCpu == null ? "none" : "collector");
      return (
        <ul className="grid gap-2 text-sm">
          <li>{alert.message}</li>
          {demo && now > 0 ? (
            <li className="flex items-center justify-between gap-3">
              <span>Sample package temperature 71°C</span>
              <SourceMark origin="demonstration" freshness={classifyFreshness(staleAt, now)} />
            </li>
          ) : null}
          <li className="text-muted">A disconnected collector keeps its last sample and marks it stale. It is not replaced with a guess.</li>
        </ul>
      );
    },
    health: () =>
      demo && chartOn ? (
        <div className="h-32 min-w-0">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={demoHealth(tick)}>
              <XAxis dataKey="index" hide />
              <YAxis hide domain={[60, 100]} />
              <Tooltip
                contentStyle={{
                  background: "var(--mc-surface)",
                  border: "1px solid var(--mc-border)",
                  borderRadius: 8,
                  fontSize: 12,
                }}
                formatter={(value) => [`${value}`, "Sample score"]}
              />
              <Area
                type="monotone"
                dataKey="score"
                stroke="var(--mc-accent)"
                fill="var(--mc-accent)"
                fillOpacity={0.15}
                strokeWidth={1.5}
                isAnimationActive={false}
              />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      ) : (
        <p className="text-sm text-muted">
          {demo
            ? "Chart prepares on this device."
            : workstation && workstation.cpuHistory.length > 1
              ? "Recent workstation CPU samples from the collector. Gaps are missing reports, not zeros."
              : "No health history. A collector has not posted enough CPU samples."}
        </p>
      ),
  };

  const marks: Partial<Record<WidgetId, ReactNode>> = {
    fleet: <SourceMark origin={now > 0 ? "browser" : "none"} freshness={now > 0 ? "current" : "none"} />,
    compute: (
      <SourceMark
        origin={demo ? "demonstration" : workstation?.payload ? "collector" : "none"}
        freshness={demo ? (now ? "current" : "none") : (workstation?.freshness ?? "none")}
      />
    ),
    memory: <SourceMark origin={demo ? "demonstration" : "none"} freshness={demo && now ? "current" : "none"} />,
    network: <SourceMark origin={demo ? "demonstration" : "none"} freshness={demo && now ? "current" : "none"} />,
    storage: <SourceMark origin={demo ? "demonstration" : "record"} freshness="current" />,
    models: <SourceMark origin={demo ? "demonstration" : "none"} freshness={demo && now ? "current" : "none"} />,
    automations: <SourceMark origin={demo ? "demonstration" : "none"} freshness={demo && now ? "current" : "none"} />,
    sites: <SourceMark origin="record" freshness="current" />,
    github: <SourceMark origin={demo ? "demonstration" : "none"} freshness={demo && now ? "current" : "none"} />,
    deploys: <SourceMark origin={demo ? "demonstration" : "none"} freshness={demo && now ? "current" : "none"} />,
    alerts: <SourceMark origin={demo ? "demonstration" : "none"} freshness={demo && staleAt ? classifyFreshness(staleAt, now) : "none"} />,
    health: <SourceMark origin={demo ? "demonstration" : "none"} freshness={demo && now ? "current" : "none"} />,
  };

  return (
    <div>
      <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="font-mono text-xs tracking-wide text-subtle uppercase">Overview</p>
          <h1 className="mt-1 text-2xl font-medium tracking-tight">Command picture</h1>
          <p className="mt-2 max-w-2xl text-sm text-muted">
            Fleet truth on top. Widgets underneath can be hidden, reordered, and widened. Compact mode hides the navigation.
          </p>
        </div>
        <Button variant="secondary" onClick={() => setArrange((value) => !value)}>
          {arrange ? "Done arranging" : "Arrange widgets"}
        </Button>
      </div>
      <TruthBanner mode={mode} />
      {arrange ? (
        <div className="mb-4 flex flex-wrap gap-2">
          {(
            [
              ["command", "Command"],
              ["telemetry", "Telemetry"],
              ["business", "Business"],
              ["compact", "Compact"],
            ] as const
          ).map(([id, label]) => (
            <Button key={id} variant="secondary" onClick={() => setPreset(id as LayoutPreset)}>
              {label}
            </Button>
          ))}
        </div>
      ) : null}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-4">
        {layout
          .filter((item) => item.visible)
          .map((item) => (
            <Panel
              key={item.id}
              title={widgetLabels[item.id]}
              extra={marks[item.id]}
              className={item.span === 2 ? "md:col-span-2" : undefined}
            >
              {arrange ? (
                <div className="mb-3 flex flex-wrap gap-2">
                  <Button variant="ghost" size="sm" onClick={() => moveWidget(item.id, -1)}>
                    Earlier
                  </Button>
                  <Button variant="ghost" size="sm" onClick={() => moveWidget(item.id, 1)}>
                    Later
                  </Button>
                  <Button variant="ghost" size="sm" onClick={() => cycleWidgetSpan(item.id)}>
                    Width
                  </Button>
                  <Button variant="ghost" size="sm" onClick={() => toggleWidget(item.id)}>
                    Hide
                  </Button>
                </div>
              ) : null}
              {blocks[item.id]()}
            </Panel>
          ))}
      </div>
      {layout.some((item) => !item.visible) && arrange ? (
        <div className="mt-4 flex flex-wrap gap-2">
          {layout
            .filter((item) => !item.visible)
            .map((item) => (
              <Button key={item.id} variant="secondary" onClick={() => toggleWidget(item.id)}>
                Show {widgetLabels[item.id]}
              </Button>
            ))}
        </div>
      ) : null}
    </div>
  );
}

function CollectorLink({ inventoryId }: { inventoryId: string }) {
  const row = useCollector(inventoryId);
  if (!row) return <SourceMark origin="none" freshness="none" />;
  const freshness = row.link === "disconnected" ? "stale" : row.freshness;
  return (
    <span className="inline-flex items-center gap-2">
      <SourceMark origin={row.payload ? "collector" : "none"} freshness={row.payload ? freshness : "none"} />
      <span className="text-xs text-muted">{row.link}</span>
    </span>
  );
}
