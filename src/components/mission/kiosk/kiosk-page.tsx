import { Link } from "@tanstack/react-router";
import { CheckCircle2, Settings, TriangleAlert } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { characterIds, type CharacterId } from "@/lib/mission/characters/manifest";
import { officeState, type CharacterStatus } from "@/lib/mission/characters/office-state";
import { OfficeScene, Roster } from "@/components/mission/characters/office-page";
import { OfficeProfile } from "@/components/mission/characters/office-profile";
import { useCharacterManifest, useReducedMotion } from "@/components/mission/characters/use-manifest";
import { connectionStatus } from "@/lib/mission/kiosk/backoff";
import { feedIsCurrent } from "@/lib/mission/kiosk/feed";
import { dimState, wakeUntil } from "@/lib/mission/kiosk/dimming";
import { choose, startRotation, tick, touched, type RotationState } from "@/lib/mission/kiosk/rotation";
import { useCollector } from "@/components/mission/readings";
import { monitoringHeadline, monitoringUnreachable, pendingApprovals, serviceTiles, type ServiceTone } from "@/lib/mission/kiosk/services";
import { PANEL_LABELS, defaultKioskSettings, loadKioskSettings, saveKioskSettings, sanitiseKioskSettings, type KioskSettings, type PanelId } from "@/lib/mission/kiosk/settings";
import type { SysMonitoringView } from "@/lib/mission/sys/monitoring";
import type { OfficeSnapshot } from "@/lib/mission/characters/office-state";
import "./kiosk-flag";
import { HardwarePanel, SecurityPanel, WorkPanel } from "./kiosk-panels";
import type { KioskSnapshot } from "@/lib/mission/kiosk/panels";
import { KioskSettingsPanel } from "./kiosk-settings-panel";
import { useKioskFeed } from "./use-kiosk-feed";
import { useWakeLock } from "./use-wake-lock";
import "./kiosk.css";

const toneClass: Record<ServiceTone, string> = { ok: "text-ok", warn: "text-warn", bad: "text-bad", muted: "text-muted" };
const card = "rounded-3xl border border-border bg-surface p-4";

function useNow(ms: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const id = setInterval(() => setNow(Date.now()), ms); return () => clearInterval(id); }, [ms]);
  return now;
}

function offlineStatuses(why: string): CharacterStatus[] {
  return characterIds.map((id) => ({ id, presence: "disconnected", state: "sleep", reason: why, place: "rest", taskId: null, partner: null, oneShot: null, counts: { running: 0, waiting: 0, queued: 0 } }));
}

/** The dark layer for night hours. While it is up, a touch, Enter or Space brightens the screen briefly and does nothing else. */
export function NightLayer({ level, seconds, onWake }: { level: string; seconds: number; onWake: () => void }) {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => { ref.current?.focus(); }, []);
  return (
    <>
      <button ref={ref} type="button" className="kiosk-night" data-level={level} aria-label={`Screen dimmed for the night. Touch, or press Enter, to brighten for ${seconds} seconds.`} onClick={onWake} />
      <p className="kiosk-night-note" aria-hidden="true">Touch to wake</p>
    </>
  );
}

/** Loads the screenshot fixture on the dev server only. In every build the guarded import is compiled away. */
export function KioskPage({ useFixture = false }: { useFixture?: boolean }) {
  const [fixture, setFixture] = useState<{ snapshot: OfficeSnapshot; banner: string } | null>(null);
  const wanted = useFixture && typeof __MC_KIOSK_FIXTURE__ !== "undefined" && __MC_KIOSK_FIXTURE__;
  useEffect(() => {
    if (!wanted) return;
    let alive = true;
    if (typeof __MC_KIOSK_FIXTURE__ !== "undefined" && __MC_KIOSK_FIXTURE__) {
      void import("./kiosk-fixture").then((m) => { if (alive) setFixture({ snapshot: m.kioskFixture(), banner: m.FIXTURE_BANNER }); });
    }
    return () => { alive = false; };
  }, [wanted]);
  if (wanted && !fixture) return null;
  // Derived from the current address each render: removing ?fixture=1 remounts on the real feed.
  return <KioskScreen key={wanted ? "fixture" : "live"} fixture={wanted ? (fixture?.snapshot ?? null) : null} banner={wanted ? (fixture?.banner ?? null) : null} />;
}

const panelIds = (id: PanelId) => ({ tab: `kiosk-tab-${id}`, panel: `kiosk-panel-${id}` });

function KioskScreen({ fixture, banner }: { fixture: OfficeSnapshot | null; banner: string | null }) {
  const feed = useKioskFeed(fixture);
  const { manifest, error } = useCharacterManifest();
  const reducedMotion = useReducedMotion();

  const [settings, setSettingsState] = useState<KioskSettings>(defaultKioskSettings);
  const [loaded, setLoaded] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [open, setOpen] = useState<CharacterId | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [rotation, setRotation] = useState<RotationState>(() => startRotation(defaultKioskSettings().panels, Date.now()));

  useEffect(() => {
    const stored = loadKioskSettings(typeof localStorage === "undefined" ? null : localStorage);
    setSettingsState(stored);
    setLoaded(true);
  }, []);
  const set = useCallback((patch: Partial<KioskSettings>) => {
    setSettingsState((was) => {
      const next = sanitiseKioskSettings({ ...was, ...patch });
      saveKioskSettings(localStorage, next);
      return next;
    });
  }, []);

  const mainRef = useRef<HTMLElement>(null);
  useEffect(() => {
    // A panel is never taken away while focus is inside it: each second spent there extends the pause.
    const id = setInterval(() => setRotation((r) => (mainRef.current?.contains(document.activeElement) ? touched(r, Date.now(), settings) : tick(r, Date.now(), settings))), 1000);
    return () => clearInterval(id);
  }, [settings]);
  useEffect(() => {
    const sync = () => setFullscreen(!!document.fullscreenElement);
    document.addEventListener("fullscreenchange", sync);
    return () => document.removeEventListener("fullscreenchange", sync);
  }, []);
  const toggleFullscreen = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void document.documentElement.requestFullscreen?.().catch(() => undefined);
  };

  // Installable as an app: point this page at the kiosk manifest (start at /kiosk, full screen) while it is open, and
  // register the small service worker in a production build. The worker never touches /api/ or caches a page.
  useEffect(() => {
    const link = document.querySelector<HTMLLinkElement>("link[rel=manifest]");
    const was = link?.getAttribute("href") ?? null;
    link?.setAttribute("href", "/kiosk.webmanifest");
    let timer: ReturnType<typeof setInterval> | undefined;
    if (import.meta.env.PROD && "serviceWorker" in navigator && window.isSecureContext) {
      void navigator.serviceWorker.register("/kiosk-sw.js", { scope: "/kiosk" }).then((reg) => { timer = setInterval(() => void reg.update().catch(() => undefined), 3_600_000); }).catch(() => undefined);
    }
    return () => { if (timer) clearInterval(timer); if (link && was) link.setAttribute("href", was); };
  }, []);
  const [wakingUntil, setWakingUntil] = useState(0);
  const { status: wake, retry: retryWake } = useWakeLock(loaded && settings.wakeLock);
  const now = useNow(1000);
  const current = feedIsCurrent(feed, now);
  const conn = connectionStatus({ online: feed.online, signedOut: feed.signedOut, failures: feed.failures, current, lastOkAt: feed.lastOkAt, nextTryAt: feed.nextTryAt, now });

  // Anything not current is dropped from the screen at once: no approvals count, no office activity, no monitoring figures.
  const snapshot = (current ? feed.snapshot : null) as KioskSnapshot | null;
  const statuses = useMemo(
    () => (snapshot ? officeState(snapshot) : offlineStatuses(feed.lastOkAt === null ? "Waiting for Mission Control." : "Lost contact with Mission Control.")),
    [snapshot, feed.lastOkAt],
  );
  const view: SysMonitoringView | null | undefined = current ? snapshot?.monitoring : monitoringUnreachable();
  // The service addresses are shown only after this page has been signed in at least once and is not signed out now.
  const servicesVisible = feed.lastOkAt !== null && !feed.authLost;
  const lenovo = useCollector("lenovo");
  const containers = current && lenovo ? { link: lenovo.link, docker: lenovo.payload?.docker ?? null } : null;
  const tiles = serviceTiles(view, conn.phase, containers);
  const headline = monitoringHeadline(view);
  const approvals = pendingApprovals(snapshot);
  const panel: PanelId = settings.panels.includes(rotation.panel) ? rotation.panel : settings.panels[0]!;
  const names = useMemo(() => Object.fromEntries(characterIds.map((id) => [id, manifest?.characters[id]?.name ?? id])), [manifest]);
  const openStatus = open ? statuses.find((s) => s.id === open) : undefined;
  const dim = loaded ? dimState(new Date(now), settings, wakingUntil) : { dimmed: false };
  const covered = dim.dimmed || showSettings;
  // Night covers everything: Settings is closed, not just hidden, so Shift+Tab cannot reach it.
  useEffect(() => { if (dim.dimmed) setShowSettings(false); }, [dim.dimmed]);
  // Throttled: focus, key and scroll events can arrive in bursts and must not each cause a render.
  const lastPause = useRef(0);
  const pauseRotation = () => {
    const at = Date.now();
    if (at - lastPause.current < 1000) return;
    lastPause.current = at;
    setRotation((r) => touched(r, at, settings));
  };
  const closeProfile = useCallback(() => setOpen(null), []);
  const onTabKey = (e: React.KeyboardEvent, id: PanelId) => {
    const list = settings.panels;
    const at = list.indexOf(id);
    const to = e.key === "ArrowRight" ? list[(at + 1) % list.length] : e.key === "ArrowLeft" ? list[(at - 1 + list.length) % list.length] : e.key === "Home" ? list[0] : e.key === "End" ? list[list.length - 1] : undefined;
    if (!to) return;
    e.preventDefault();
    setRotation((r) => choose(r, to, Date.now(), settings));
    setTimeout(() => document.getElementById(panelIds(to).tab)?.focus(), 0);
  };
  const clock = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" }).format(now);

  return (
    <>
    <div className="kiosk text-fg" inert={covered || undefined} onPointerDownCapture={pauseRotation} onFocusCapture={pauseRotation} onKeyDownCapture={pauseRotation} onScrollCapture={pauseRotation}>
      <header className="shrink-0 border-b border-border px-4 pt-3 pb-2">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <div className="mr-auto">
            <p className="text-xs font-semibold tracking-[0.14em] text-subtle uppercase">Headquarters</p>
            <h1 className="text-xl leading-tight font-medium tracking-tight">Mission Control</h1>
          </div>
          <span className={`inline-flex items-center gap-1.5 text-sm ${toneClass[conn.tone === "bad" ? "bad" : conn.tone]}`} data-testid="kiosk-connection">
            {conn.phase === "live" ? <CheckCircle2 className="size-4" /> : <TriangleAlert className="size-4" />}
            {conn.phase === "live" ? "Connected" : conn.phase === "connecting" ? "Connecting" : conn.phase === "signed-out" ? "Signed out" : conn.phase === "offline" ? "No network" : "Reconnecting"}
          </span>
          <Link to="/approvals" className="inline-flex min-h-11 items-center rounded-xl border border-border px-3 text-sm" data-testid="kiosk-approvals">
            Approvals <strong className={`ml-1.5 text-base ${approvals ? "text-warn" : ""}`}>{approvals === null ? "unknown" : approvals}</strong>
          </Link>
          <Link to="/kiosk" search={{ mode: "command" }} className="inline-flex min-h-11 items-center rounded-xl border border-border px-3 text-sm" data-testid="kiosk-command-centre">Command Centre</Link>
          <span className={`text-sm ${toneClass[headline.tone]}`} data-testid="kiosk-monitoring">{headline.text}</span>
          <span className="text-xl tabular-nums" aria-label="Time">{clock}</span>
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <div role="tablist" aria-label="Kiosk panels" className="grid flex-1 grid-cols-3 gap-2 lg:auto-cols-fr lg:grid-flow-col lg:grid-cols-none">
            {settings.panels.map((id) => (
              <button key={id} id={panelIds(id).tab} type="button" role="tab" aria-selected={panel === id} aria-controls={panel === id ? panelIds(id).panel : undefined} tabIndex={panel === id ? 0 : -1} onKeyDown={(e) => onTabKey(e, id)} className={`min-h-12 min-w-0 rounded-xl px-2 py-1 text-base leading-tight break-words ${panel === id ? "bg-accent-fill text-accent-fg" : "border border-border text-muted"}`} onClick={() => setRotation((r) => choose(r, id, Date.now(), settings))}>{PANEL_LABELS[id]}</button>
            ))}
          </div>
          <button type="button" className="inline-flex h-12 items-center gap-2 rounded-xl border border-border px-4 text-base" onClick={() => setShowSettings(true)}><Settings className="size-5" /> Settings</button>
        </div>
        {banner ? <p role="note" className="mt-2 rounded-xl border border-warn px-3 py-1 text-sm text-warn">{banner}</p> : null}
        {conn.phase !== "live" ? <p role="status" className={`mt-2 rounded-xl border border-border px-3 py-2 text-sm ${toneClass[conn.tone]}`} data-testid="kiosk-banner">{conn.text}</p> : null}
        {conn.phase === "signed-out" ? <Link to="/" className="mt-2 inline-flex h-12 items-center rounded-xl bg-accent-fill px-5 text-base text-accent-fg">Open Mission Control to sign in</Link> : null}
      </header>

      <main ref={mainRef} id={panelIds(panel).panel} role="tabpanel" aria-labelledby={panelIds(panel).tab} className="kiosk-body p-4" aria-live="off">
        {panel === "office" ? (
          <div className="kiosk-office grid gap-3">
            {error ? <p role="alert" className="text-sm text-bad">The character manifest could not be loaded ({error}).</p> : null}
            {manifest ? <OfficeScene manifest={manifest} statuses={statuses} snapshot={snapshot} onOpen={setOpen} label="The digital office" /> : <div className="office-viewport"><div className="office-room" /></div>}
            {manifest ? <Roster manifest={manifest} statuses={statuses} onOpen={setOpen} /> : null}
          </div>
        ) : null}
        {panel === "work" ? <WorkPanel snapshot={snapshot} statuses={statuses} names={names} /> : null}
        {panel === "security" ? <SecurityPanel snapshot={snapshot} /> : null}
        {panel === "monitoring" ? <MonitoringPanel view={view} /> : null}
        {panel === "hardware" ? <HardwarePanel snapshot={snapshot} phase={conn.phase} monitoring={view} /> : null}
        {panel === "services" ? (servicesVisible ? <ServicesPanel tiles={tiles} /> : <p className={`${card} text-lg text-muted`} data-testid="kiosk-services-hidden">Sign in on this tablet to see the services. Their addresses are not shown until you have.</p>) : null}
      </main>

      {manifest && openStatus ? <OfficeProfile manifest={manifest} status={openStatus} snapshot={snapshot} reducedMotion={reducedMotion} onClose={closeProfile} /> : null}
    </div>
      {showSettings && !dim.dimmed ? <KioskSettingsPanel settings={settings} set={set} wake={wake} retryWake={retryWake} fullscreen={fullscreen} toggleFullscreen={toggleFullscreen} onClose={() => setShowSettings(false)} /> : null}
      {dim.dimmed ? <NightLayer level={settings.dimLevel} seconds={settings.wakeTouchSeconds} onWake={() => setWakingUntil(wakeUntil(Date.now(), settings.wakeTouchSeconds))} /> : null}
    </>
  );
}

const when = (t: number | null) => (t === null ? "never" : new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }));
const stateText: Record<string, string> = { online: "Online", offline: "Offline", pending: "Pending", maintenance: "Maintenance", stale: "Stale", unknown: "Unknown", unmonitored: "Paused / not monitored" };
const stateTone: Record<string, ServiceTone> = { online: "ok", offline: "bad", pending: "warn", maintenance: "muted", stale: "warn", unknown: "warn", unmonitored: "muted" };

/** Sys's reading, large enough to read from across the room. Figures show only while the reading is current. */
function MonitoringPanel({ view }: { view: SysMonitoringView | null | undefined }) {
  const headline = monitoringHeadline(view);
  return (
    <div className="grid gap-3" data-testid="kiosk-monitoring-panel">
      <section className={card}>
        <p className="text-sm text-muted">Sys, watching Uptime Kuma</p>
        <p className={`mt-1 text-4xl font-medium ${toneClass[headline.tone]}`}>{headline.text}</p>
        <p className="mt-2 text-sm text-muted">{view ? view.reason : "No verified monitoring source is connected yet, so Sys reports nothing."}</p>
        {view && view.status !== "not_connected" ? <p className="mt-1 text-xs text-muted">Last report {when(view.lastReportAt)}. Last successful reading {when(view.lastSuccessfulAt)}.</p> : null}
      </section>
      {view?.status === "current" ? (
        <ul className={`${card} grid gap-1`} aria-label="Monitors">
          {view.monitors.map((m) => (
            <li key={m.id ?? `missing-${m.name}`} className="flex min-h-12 items-center justify-between gap-3 border-b border-border text-lg last:border-b-0">
              <span className="min-w-0 truncate">{m.name}</span>
              <span className={`shrink-0 ${toneClass[stateTone[m.state] ?? "warn"]}`}>{stateText[m.state] ?? m.state}</span>
            </li>
          ))}
          {view.truncated ? <li className="text-sm text-muted">Not every monitor fits in one report; the rest are unknown.</li> : null}
        </ul>
      ) : null}
    </div>
  );
}

function ServicesPanel({ tiles }: { tiles: ReturnType<typeof serviceTiles> }) {
  return (
    <ul className="grid gap-3 sm:grid-cols-2" aria-label="Services" data-testid="kiosk-services">
      {tiles.map((t) => {
        const body = (
          <>
            <span className="flex items-baseline justify-between gap-2"><span className="text-xl font-medium">{t.name}</span><span className="text-sm text-muted">{t.address}</span></span>
            <span className={`mt-3 block text-2xl ${toneClass[t.tone]}`}>{t.state}</span>
            <span className="mt-1 block text-sm text-muted">{t.detail}</span>
            {t.href ? <span className="mt-2 block text-sm underline">{t.id === "mission-control" ? "Open" : "Open in the browser"}</span> : null}
          </>
        );
        const cls = `${card} block min-h-36`;
        return (
          <li key={t.id}>
            {t.href === null ? <div className={cls}>{body}</div>
              : t.id === "mission-control" ? <Link to="/" className={cls}>{body}</Link>
              : <a href={t.href} target="_blank" rel="noopener noreferrer" className={cls}>{body}</a>}
          </li>
        );
      })}
    </ul>
  );
}
