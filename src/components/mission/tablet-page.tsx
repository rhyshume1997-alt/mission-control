import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Metric, SourceMark } from "@/components/mission/bits";
import { PayloadFacts, useCollector } from "@/components/mission/readings";
import { getSync, startSync, subscribeSync } from "@/lib/mission/sync-client";
import { useFleet } from "@/lib/mission/fleet";
import { VRAM_TOTAL_GB, demoWorkstation, provisionLabel } from "@/lib/mission/model";
import { useMission } from "@/lib/mission/store";
import { TabletControls } from "@/components/mission/tablet-controls";
import { cn } from "@/lib/utils";

const views = ["Fleet", "Compute", "Work", "Alerts", "Controls"] as const;
/** The Controls view never auto-rotates away, and rotation skips it. */
const rotating = 4;

export function TabletPage() {
  const devices = useMission((state) => state.devices);
  const businesses = useMission((state) => state.businesses);
  const mode = useMission((state) => state.dataMode);
  const tablet = useMission((state) => state.tablet);
  const setTablet = useMission((state) => state.setTablet);
  const [view, setView] = useState(0);
  const [online, setOnline] = useState<boolean | null>(null);
  const [wake, setWake] = useState("Not requested");
  const [tick, setTick] = useState(0);
  const [orient, setOrient] = useState("Not requested");
  const [syncDetail, setSyncDetail] = useState(getSync().detail);
  const link = useFleet((state) => state.link);
  const workstation = useCollector("workstation");
  const lenovo = useCollector("lenovo");
  const demo = mode === "demo";

  useEffect(() => {
    const sync = () => setOnline(navigator.onLine);
    sync();
    window.addEventListener("online", sync);
    window.addEventListener("offline", sync);
    return () => {
      window.removeEventListener("online", sync);
      window.removeEventListener("offline", sync);
    };
  }, []);

  useEffect(() => {
    startSync();
  }, []);

  useEffect(() => subscribeSync(() => setSyncDetail(getSync().detail)), []);

  useEffect(() => {
    const orientation = screen.orientation as ScreenOrientation & { lock?: (type: string) => Promise<void> };
    if (!tablet.preferLandscape || typeof orientation?.lock !== "function") {
      setOrient(tablet.preferLandscape ? "This browser cannot lock orientation" : "Free");
      return;
    }
    let cancelled = false;
    void orientation.lock("landscape").then(
      () => {
        if (!cancelled) setOrient("Landscape lock held");
      },
      () => {
        if (!cancelled) setOrient("Orientation lock refused");
      },
    );
    return () => {
      cancelled = true;
      try {
        orientation.unlock?.();
      } catch {
        // Unlock can throw if the lock was never granted.
      }
    };
  }, [tablet.preferLandscape]);

  useEffect(() => {
    if (!demo) return;
    const id = window.setInterval(() => setTick((value) => value + 1), 4000);
    return () => window.clearInterval(id);
  }, [demo]);

  useEffect(() => {
    if (!tablet.rotate) return;
    const id = window.setInterval(
      () => setView((value) => (value >= rotating ? value : (value + 1) % rotating)),
      tablet.rotateSeconds * 1000,
    );
    return () => window.clearInterval(id);
  }, [tablet.rotate, tablet.rotateSeconds]);

  useEffect(() => {
    let lock: WakeLockSentinel | null = null;
    let cancelled = false;
    if (!("wakeLock" in navigator)) {
      setWake("Unavailable in this browser");
      return;
    }
    void navigator.wakeLock
      .request("screen")
      .then((sentinel) => {
        if (cancelled) {
          void sentinel.release();
          return;
        }
        lock = sentinel;
        setWake("Holding");
      })
      .catch(() => setWake("Refused — use Fully Kiosk keep-awake"));
    return () => {
      cancelled = true;
      void lock?.release();
    };
  }, []);

  const sample = demoWorkstation(tick);
  const showOffline = tablet.previewOffline || online === false;
  const offlineIsPreview = tablet.previewOffline && online !== false;

  return (
    <div className="relative min-h-dvh bg-bg text-fg">
      <div
        className="pointer-events-none fixed inset-0 z-10"
        style={{ background: `rgb(0 0 0 / ${tablet.dim})` }}
        aria-hidden
      />
      <main className="relative z-0 flex min-h-dvh flex-col px-4 py-4">
        <header className="flex flex-wrap items-center gap-3">
          <div>
            <p className="font-mono text-xs text-accent">Tab A8</p>
            <h1 className="text-xl font-medium tracking-tight">Panel</h1>
          </div>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <SourceMark
              origin={demo ? "demonstration" : workstation?.payload ? "collector" : "none"}
              freshness={demo ? "current" : (workstation?.freshness ?? "none")}
            />
            <Link to="/" className="inline-flex h-11 items-center rounded-lg border border-border px-3 text-sm">
              Exit
            </Link>
          </div>
        </header>
        {showOffline ? (
          <p className="mt-3 rounded-2xl border border-border bg-surface px-4 py-3 text-sm">
            {offlineIsPreview
              ? "Preview of the disconnected state. This browser is actually online, and no data was dropped."
              : "This browser is offline. Records already on the device remain. Live checks pause until the link returns."}
          </p>
        ) : null}
        <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4" role="tablist" aria-label="Panel views">
          {views.map((label, index) => (
            <button
              key={label}
              type="button"
              role="tab"
              aria-selected={view === index}
              className={cn(
                "h-12 rounded-xl text-sm",
                view === index ? "bg-accent-fill text-accent-fg" : "border border-border text-muted",
              )}
              onClick={() => setView(index)}
            >
              {label}
            </button>
          ))}
        </div>
        <section className="mt-3 grid flex-1 gap-3 sm:grid-cols-2">
          {view === 0
            ? devices.map((device) => (
                <article key={device.id} className="rounded-3xl border border-border bg-surface p-4">
                  <h2 className="text-lg font-medium">{device.name}</h2>
                  <p className="mt-2 text-sm text-muted">{provisionLabel[device.provision]}</p>
                  <p className="mt-1 text-xs text-subtle">{device.hardware}</p>
                </article>
              ))
            : null}
          {view === 1 ? (
            demo ? (
            <>
              <article className="rounded-3xl border border-border bg-surface p-4">
                <Metric
                  label="CPU"
                  value={String(sample.cpu)}
                  unit="%"
                  detail="Simulated"
                />
              </article>
              <article className="rounded-3xl border border-border bg-surface p-4">
                <Metric
                  label="GPU"
                  value={String(sample.gpu)}
                  unit="%"
                  detail={`${sample.vram.toFixed(1)} / ${VRAM_TOTAL_GB} GB simulated`}
                />
              </article>
              <article className="rounded-3xl border border-border bg-surface p-4 sm:col-span-2">
                <p className="text-sm text-muted">
                  The tablet does not run models. These figures are simulated and do not require the workstation to be on.
                </p>
              </article>
            </>
            ) : (
              <article className="rounded-3xl border border-border bg-surface p-4 sm:col-span-2">
                <PayloadFacts payload={workstation?.payload ?? null} />
                <p className="mt-3 text-sm text-muted">
                  Readings come from the server, so this panel can stay up when the Windows desktop is off. If the
                  server is down, the last profile on this tablet remains and live numbers are not invented.
                </p>
              </article>
            )
          ) : null}
          {view === 2
            ? businesses.map((business) => (
                <article key={business.id} className="rounded-3xl border border-border bg-surface p-4">
                  <h2 className="text-lg font-medium">{business.name}</h2>
                  <p className="mt-2 text-sm text-muted">
                    {business.website ? "URL saved, not checked" : "No website monitored"}
                  </p>
                </article>
              ))
            : null}
          {view === 3 ? (
            <article className="rounded-3xl border border-border bg-surface p-4 sm:col-span-2">
              <h2 className="text-lg font-medium">Alerts</h2>
              <ul className="mt-3 grid gap-2 text-sm text-muted">
                {!workstation ? <li>No reading from the workstation&apos;s collector.</li> : null}
                {!lenovo ? <li>No reading from the Lenovo&apos;s collector.</li> : null}
                <li>Commands remain locked.</li>
                {link === "offline" ? <li>The server is unreachable. This panel is showing its last local copy.</li> : null}
                {workstation?.link === "disconnected" ? <li>The workstation collector looks disconnected. Its last sample is stale.</li> : null}
                {demo ? <li>Any CPU figure on Compute is simulated and is not an alarm from hardware.</li> : null}
              </ul>
            </article>
          ) : null}
          {view === 4 ? <TabletControls /> : null}
        </section>
        <footer className="mt-3 flex flex-wrap items-center gap-2 text-xs text-muted">
          <span>Server {syncDetail}</span>
          <span>Orientation {orient}</span>
          <span>Refresh {tablet.refreshSeconds}s</span>
          <Button variant="secondary" onClick={() => setTablet({ preferLandscape: !tablet.preferLandscape })}>
            {tablet.preferLandscape ? "Unlock orientation" : "Prefer landscape"}
          </Button>
          <span>Wake lock {wake}</span>
          <Button variant="secondary" onClick={() => setTablet({ rotate: !tablet.rotate })}>
            {tablet.rotate ? "Stop rotate" : "Rotate views"}
          </Button>
          <Button
            variant="secondary"
            onClick={() => setTablet({ previewOffline: !tablet.previewOffline })}
          >
            {tablet.previewOffline ? "Hide offline preview" : "Preview offline"}
          </Button>
          <Button
            variant="ghost"
            onClick={() => {
              if (document.fullscreenElement) void document.exitFullscreen();
              else void document.documentElement.requestFullscreen().catch(() => undefined);
            }}
          >
            Fill screen
          </Button>
        </footer>
      </main>
    </div>
  );
}
