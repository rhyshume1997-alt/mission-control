import { Link, useNavigate } from "@tanstack/react-router";
import { Moon, Sun } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { CharacterId } from "@/lib/mission/characters/manifest";
import { connectionStatus } from "@/lib/mission/kiosk/backoff";
import { feedIsCurrent } from "@/lib/mission/kiosk/feed";
import { dimState, wakeUntil } from "@/lib/mission/kiosk/dimming";
import { defaultKioskSettings, loadKioskSettings, type KioskSettings } from "@/lib/mission/kiosk/settings";
import type { MachineView, TabletFeed } from "@/lib/mission/tablet/feed";
import { show } from "@/lib/mission/tablet/format";
import { DISPLAY_MODES, MODE_LABELS, MODE_STORAGE_KEY, UNIVERSE_SLOT, parseMode, pixelShift, type DisplayMode } from "@/lib/mission/tablet/modes";
import { usePlatformSession } from "@/lib/mission/platform/client";
import { logout } from "@/lib/mission/sync-client";
import { useMission } from "@/lib/mission/store";
import { useReducedMotion } from "@/components/mission/characters/use-manifest";
import { NightLayer } from "@/components/mission/kiosk/kiosk-page";
import { usePolledFeed } from "@/components/mission/kiosk/use-kiosk-feed";
import { useWakeLock } from "@/components/mission/kiosk/use-wake-lock";
import "@/components/mission/kiosk/kiosk-flag";
import { BriefingCard, EnergyCard, LenovoCard, MachineDetail, OzoDialog, SecurityCard, ServicesCard, StatusDetail, WorkstationCard } from "./command-cards";
import { CharacterLane, Sprite, characterName, usePack, usePageVisible } from "./command-sprites";
import { Glance } from "./glance";
import { TabletSignIn } from "./tablet-sign-in";
import "./command.css";

const FEED_URL = "/api/v1/tablet/feed";
const POLL_MS = 10_000;

function useNow(ms: number, active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(id);
  }, [ms, active]);
  return now;
}

function useMedia(query: string): boolean {
  const [matches, setMatches] = useState(() => typeof window !== "undefined" && window.matchMedia(query).matches);
  useEffect(() => {
    const m = window.matchMedia(query);
    const on = () => setMatches(m.matches);
    on();
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, [query]);
  return matches;
}

/** The mode in the address wins, then the one this tablet last used, then the Command Centre. */
function useMode(fromUrl: DisplayMode): [DisplayMode, (m: DisplayMode) => void] {
  const navigate = useNavigate();
  const set = useCallback((m: DisplayMode) => {
    try { localStorage.setItem(MODE_STORAGE_KEY, m); } catch { /* not saved */ }
    void navigate({ to: "/kiosk", search: { mode: m } as never, replace: true });
  }, [navigate]);
  useEffect(() => { try { localStorage.setItem(MODE_STORAGE_KEY, fromUrl); } catch { /* not saved */ } }, [fromUrl]);
  return [fromUrl, set];
}

/** Loads the labelled stand-in feed on the dev server only (compile-time flag; every build removes it). */
export function CommandPage({ mode, useFixture = false }: { mode: DisplayMode; useFixture?: boolean }) {
  const [fixture, setFixture] = useState<{ feed: TabletFeed; banner: string } | null>(null);
  const wanted = useFixture && typeof __MC_KIOSK_FIXTURE__ !== "undefined" && __MC_KIOSK_FIXTURE__;
  useEffect(() => {
    if (!wanted) return;
    let alive = true;
    if (typeof __MC_KIOSK_FIXTURE__ !== "undefined" && __MC_KIOSK_FIXTURE__) void import("./command-fixture").then((m) => { if (alive) setFixture({ feed: m.commandFixture(), banner: m.COMMAND_FIXTURE_BANNER }); });
    return () => { alive = false; };
  }, [wanted]);
  if (wanted && !fixture) return null;
  return <CommandScreen key={wanted ? "fixture" : "live"} mode={mode} fixture={wanted ? (fixture?.feed ?? null) : null} banner={wanted ? (fixture?.banner ?? null) : null} />;
}

type Detail = null | "workstation" | "lenovo" | "security" | "services" | "energy" | "ozo";

function CommandScreen({ mode: urlMode, fixture, banner }: { mode: DisplayMode; fixture: TabletFeed | null; banner: string | null }) {
  const visible = usePageVisible();
  const feed = usePolledFeed<TabletFeed>(FEED_URL, fixture, (f) => ({ ...f, at: Date.now() }), POLL_MS);
  const now = useNow(1000, visible);
  const reduced = useReducedMotion();
  const portrait = useMedia("(orientation: portrait)");
  const theme = useMission((s) => s.theme);
  const setTheme = useMission((s) => s.setTheme);
  const tablet = usePlatformSession().tablet === true;
  const [mode, setMode] = useMode(urlMode);
  const [detail, setDetail] = useState<Detail>(null);
  const [settings, setSettings] = useState<KioskSettings>(defaultKioskSettings);
  const [waking, setWaking] = useState(0);
  useEffect(() => { setSettings(loadKioskSettings(window.localStorage)); }, []);
  useWakeLock(settings.wakeLock && visible);

  const current = feedIsCurrent(feed, now);
  const snap = current ? feed.snapshot : null;
  const status = connectionStatus({ online: feed.online, signedOut: feed.signedOut, failures: feed.failures, current, lastOkAt: feed.lastOkAt, nextTryAt: feed.nextTryAt, now });
  const night = dimState(new Date(now), settings, waking);
  const animate = visible && !reduced;
  const simulated = snap?.simulated === true;
  const open = (m: MachineView | null) => m;
  void open;

  const detailMachine = detail === "workstation" ? snap?.workstation ?? null : detail === "lenovo" ? snap?.lenovo ?? null : null;
  const onCharacter = (id: CharacterId) => { if (id === "ozo") setDetail("ozo"); else setDetail(null); };

  return (
    <div className="cc" data-mode={mode} data-orientation={portrait ? "portrait" : "landscape"}>
      <header className="cc-top">
        <div className="cc-brand">
          <h1>Mission Control</h1>
          <p className={status.tone === "ok" ? "text-ok" : status.tone === "warn" ? "text-warn" : "text-bad"} role="status">{status.phase === "live" ? "Connected" : status.phase === "signed-out" ? "Signed out" : status.phase === "offline" ? "No network" : "Reconnecting"}</p>
        </div>
        <nav className="cc-modes" aria-label="Display mode">
          {DISPLAY_MODES.filter((m) => !(tablet && m === "universe")).map((m) => (<button key={m} type="button" className="cc-mode" aria-pressed={mode === m} onClick={() => setMode(m)}>{MODE_LABELS[m]}</button>))}
        </nav>
        <div className="cc-tools">
          <p className="cc-clock" aria-label="Time">{new Date(now).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</p>
          <button type="button" className="cc-icon" onClick={() => setTheme(theme === "dark" ? "light" : "dark")} aria-label={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}>{theme === "dark" ? <Sun className="size-5" /> : <Moon className="size-5" />}</button>
          {tablet
            ? <button type="button" className="cc-mode cc-office" onClick={() => { if (window.confirm("Sign this tablet out?")) void logout().then(() => window.location.reload()); }}>Sign out</button>
            : <Link to="/kiosk" className="cc-mode cc-office" search={{}}>Office panels</Link>}
        </div>
      </header>

      {banner || simulated ? <p className="cc-banner" role="note">{banner ?? "Simulated host: nothing here is a real measurement."}</p> : null}
      {!current ? <p className="cc-banner cc-banner-warn" role="alert">{feed.signedOut ? "This tablet is not signed in." : status.text} No reading below is current.</p> : null}
      {!current && feed.signedOut ? <TabletSignIn /> : null}

      {mode === "command" ? (
        <div className="cc-stage">
          <div className="cc-grid">
            <WorkstationCard m={snap?.workstation ?? null} onOpen={() => setDetail("workstation")} />
            <LenovoCard m={snap?.lenovo ?? null} onOpen={() => setDetail("lenovo")} />
            <BriefingCard items={snap?.briefing ?? []} onOpen={() => setDetail("ozo")} />
            <SecurityCard s={snap?.security ?? null} onOpen={() => setDetail("security")} />
            <ServicesCard f={snap?.services ?? null} onOpen={() => setDetail("services")} />
            <EnergyCard e={snap?.energy ?? null} onOpen={() => setDetail("energy")} />
          </div>
          <div className="cc-lane" data-cc-lane aria-hidden="true" />
          <CharacterLane rows={snap?.activity ?? []} onOpen={onCharacter} animate={animate} portrait={portrait} />
        </div>
      ) : null}
      {mode === "glance" ? <Glance feed={snap} now={now} /> : null}
      {mode === "ambient" ? <Ambient feed={snap} now={now} animate={animate} reduced={reduced} /> : null}
      {mode === "universe" ? <UniverseSlot /> : null}

      <MachineDetail m={detailMachine} onClose={() => setDetail(null)} />
      <OzoDialog items={snap?.briefing ?? []} open={detail === "ozo"} onClose={() => setDetail(null)} />
      <StatusDetail title="Security and network" open={detail === "security"} onClose={() => setDetail(null)}>
        <ul className="cc-rows">{(snap?.security.state === "current" ? snap.security.facts : []).map((f) => (<li key={f.label}><span>{f.label}</span><b>{f.value}</b></li>))}<li><span>VPN</span><b>not reported</b></li></ul>
        <p className="mt-3 text-sm text-muted">{snap?.security.headline ?? "No reading."} Counts and states only. Sys keeps the detail; nothing here says the desktop is secure unless a current reading does.</p>
      </StatusDetail>
      <StatusDetail title="Services" open={detail === "services"} onClose={() => setDetail(null)}>
        <ul className="cc-rows">{(snap?.services.items ?? []).map((i) => (<li key={i.id}><span>{i.name}</span><b>{i.label}{i.stale ? " (stale evidence)" : ""}</b></li>))}</ul>
        <p className="mt-3 text-sm text-muted">Five states: Not configured, Configured but unverified, Connected, Operational, Degraded or unavailable. Ageing evidence only moves a service down.</p>
      </StatusDetail>
      <StatusDetail title="Energy" open={detail === "energy"} onClose={() => setDetail(null)}>
        <p>{snap?.energy.reason ?? "No feed."}</p>
        <p className="mt-2 text-sm text-muted">{snap?.energy.configured ? `Read ${snap.energy.readAt ? new Date(snap.energy.readAt).toLocaleTimeString() : "never"}.` : "Shows Not configured until a home or energy source is set up on Mission Control."}</p>
      </StatusDetail>
      {night.dimmed ? <NightLayer level={settings.dimLevel} seconds={settings.wakeTouchSeconds} onWake={() => setWaking(wakeUntil(Date.now(), settings.wakeTouchSeconds))} /> : null}
    </div>
  );
}

function Ambient({ feed, now, animate, reduced }: { feed: TabletFeed | null; now: number; animate: boolean; reduced: boolean }) {
  const pack = usePack();
  const shift = useMemo(() => pixelShift(now), [now]);
  const head = feed?.briefing[0];
  const w = feed?.workstation ?? null;
  const l = feed?.lenovo ?? null;
  const pick = (m: MachineView | null, key: string) => show(m?.readings.find((r) => r.key === key));
  const rows: { label: string; shown: ReturnType<typeof pick> }[] = [
    { label: "Workstation CPU", shown: pick(w, "cpu.util") }, { label: "Workstation GPU", shown: pick(w, "gpu.util") },
    { label: "GPU temperature", shown: pick(w, "gpu.temp") }, { label: "Lenovo CPU", shown: pick(l, "cpu.util") },
  ];
  return (
    <main className="cc-ambient" style={{ transform: `translate(${shift.x}px, ${shift.y}px)` }} data-still={reduced ? "yes" : "no"}>
      <p className="cc-amb-clock">{new Date(now).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</p>
      <p className="cc-amb-date">{new Date(now).toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" })}</p>
      <p className="cc-amb-brief">{head?.text ?? "No current readings."}</p>
      <ul className="cc-amb-stats">
        {rows.map((r) => (<li key={r.label}><span>{r.label}</span><b>{r.shown.text}<small>{r.shown.unit}</small></b>{!r.shown.current ? <em>{r.shown.note}</em> : null}</li>))}
      </ul>
      <div className="cc-amb-ozo" aria-label={`${characterName("ozo")}, standing by`}><Sprite atlasUrl={pack?.ozo?.officeAtlasUrl ?? null} activity="idle" id="ozo" size={96} animate={false} /></div>
    </main>
  );
}

function UniverseSlot() {
  return (
    <main className="cc-universe">
      <h2>Universe</h2>
      {UNIVERSE_SLOT.ready ? (
        <a className="cc-link" href={UNIVERSE_SLOT.path}>Open the Universe</a>
      ) : (
        <>
          <p>The Universe view is being built separately and is not part of this build, so there is nothing to open yet.</p>
          <p className="text-sm text-muted">When it is added it will open from this switch; the Command Centre and Ambient views carry on as they are.</p>
        </>
      )}
    </main>
  );
}

export { parseMode };
