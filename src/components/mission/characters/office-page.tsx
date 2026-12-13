import { Link } from "@tanstack/react-router";
import { Maximize2, Minimize2 } from "lucide-react";
import { Component, lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { characterIds, type CharacterId, type CharacterManifest, type CharacterState } from "@/lib/mission/characters/manifest";
import { cast } from "@/lib/mission/characters/cast";
import { officeState, type CharacterStatus, type OfficeSnapshot } from "@/lib/mission/characters/office-state";
import { pieces } from "@/lib/mission/characters/office-layout";
import { CharacterSprite } from "./sprite";
import { useCharacterManifest, useReducedMotion } from "./use-manifest";
import { useOfficeFeed, type OfficeFeed } from "./use-office";
import { useLivingOffice, type ActorVisual } from "./use-living-office";
import { CanvasCharacters, PixiCharacters } from "./office-layers";
import { useNight, useRoomSize } from "./use-room";
import { readingStamps, sysIncident, type ReadingStamps } from "@/lib/mission/characters/office-behaviour";
import { DEFAULT_OFFICE_VIEW, rendererFor, type OfficeView } from "@/lib/mission/characters/office-view";

/**
 * How the office is drawn. The office uses DOM sprites by default. "canvas" and "pixi" are the earlier character-layer
 * comparison; "iso" is the isometric PixiJS prototype, loaded only when asked for, so the default office never
 * downloads it.
 */
export type OfficeRenderer = "dom" | "canvas" | "pixi" | "iso";
const IsoOffice = lazy(() => import("./office-iso"));
import { OfficeProfile, presenceClass, presenceText } from "./office-profile";
import { RoomShell, officeArt } from "./office-art";
import { useArtOverrides, type ArtOverrides } from "./office-art-overrides";
import "./office.css";

const SEEN_KEY = "mc-office-seen-events";
function seenEvents(): Set<string> {
  try { return new Set(JSON.parse(sessionStorage.getItem(SEEN_KEY) ?? "[]") as string[]); } catch { return new Set(); }
}
function markSeen(key: string) {
  const seen = seenEvents();
  seen.add(key);
  try { sessionStorage.setItem(SEEN_KEY, JSON.stringify([...seen].slice(-200))); } catch { /* private mode: replays are harmless */ }
}

/** With no trustworthy feed, nobody is shown working: everyone rests, marked disconnected. */
function offlineStatuses(why: string): CharacterStatus[] {
  return characterIds.map((id) => ({ id, presence: "disconnected", state: "sleep", reason: why, place: "rest", taskId: null, partner: null, oneShot: null, counts: { running: 0, waiting: 0, queued: 0 } }));
}

/** The office's characters and snapshot from the live feed, shared by the home page and the office page. */
export function useOffice() {
  const feed = useOfficeFeed();
  const snapshot = feed.kind === "live" ? feed.snapshot : null;
  const statuses = useMemo(() => {
    if (feed.kind === "live") return officeState(feed.snapshot);
    if (feed.kind === "loading") return offlineStatuses("Waiting for Mission Control.");
    return offlineStatuses(feed.why);
  }, [feed]);
  return { feed, snapshot, statuses };
}

export function feedLine(feed: OfficeFeed, statuses: CharacterStatus[]): { text: string; tone: "ok" | "warn" } {
  if (feed.kind === "live") {
    const live = statuses.filter((s) => s.presence === "live").length;
    return { tone: "ok", text: `Live · ${live === 0 ? "nobody working" : `${live} working`} · updated ${new Date(feed.receivedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}` };
  }
  if (feed.kind === "loading") return { tone: "warn", text: "Connecting…" };
  if (feed.kind === "stale") return { tone: "warn", text: "Lost contact: showing nobody working until it returns." };
  return { tone: "warn", text: feed.why };
}

/**
 * One character on the floor. Where it stands and walks comes from the office simulation, which moves this element
 * directly; this component only decides what the character shows, and reacts once to each real event.
 */
function OfficeActor({ manifest, status, visual, size, reducedMotion, register, onOpen, drawSprite = true }: {
  manifest: CharacterManifest; status: CharacterStatus; visual: ActorVisual | undefined; size: number; reducedMotion: boolean;
  register: (id: CharacterId, el: HTMLElement | null) => void; onOpen: (id: CharacterId) => void;
  /** False when a canvas layer draws the characters: the button stays for clicks, labels and keyboard use. */
  drawSprite?: boolean;
}) {
  const member = cast[status.id];
  const [reaction, setReaction] = useState<{ state: CharacterState; key: string } | null>(null);
  const ref = useCallback((el: HTMLButtonElement | null) => register(status.id, el), [register, status.id]);

  useEffect(() => {
    const shot = status.oneShot;
    if (!shot || seenEvents().has(shot.key)) return;
    markSeen(shot.key);
    setReaction({ state: shot.state, key: shot.key });
    const ms = Math.round(manifest.states[shot.state]!.durationMs * member.pace * 2);
    const timer = setTimeout(() => setReaction(null), ms);
    return () => clearTimeout(timer);
  }, [status.oneShot?.key]);

  const walking = visual?.activity === "walking";
  const shown: CharacterState = walking ? "walk" : reaction?.state ?? visual?.state ?? status.state;
  const name = manifest.characters[status.id]!.name;
  const label = `${name}, ${presenceText[status.presence].toLowerCase()}: ${status.reason.replace(/[.!?]?$/, ".")} Open profile.`;
  return (
    <button
      ref={ref}
      type="button"
      className="office-actor"
      data-presence={status.presence}
      data-activity={visual?.activity}
      data-testid={`office-actor-${status.id}`}
      aria-label={label}
      style={{ width: size, height: size, ["--accent" as string]: manifest.characters[status.id]!.colour }}
      onClick={() => onOpen(status.id)}
    >
      <span className="office-halo" aria-hidden="true" />
      {drawSprite && <CharacterSprite manifest={manifest} id={status.id} state={shown} size={size} facing={visual?.facing ?? "right"} pace={member.pace} options={{ reducedMotion }} label="" replay={reaction ? 1 : 0} showSignal={status.presence === "live" && !walking} dimmed={visual?.dimmed} />}
      {shown === "sleep" && <span className="office-zz" aria-hidden="true">z z</span>}
      <span className="office-tag" aria-hidden="true"><span className="office-dot" />{name}</span>
    </button>
  );
}

function Pieces({ manifest, statuses, snapshot, night, art, onOpen }: { manifest: CharacterManifest; statuses: CharacterStatus[]; snapshot: OfficeSnapshot | null; night: boolean; art: ArtOverrides; onOpen: (id: CharacterId) => void }) {
  const byId = Object.fromEntries(statuses.map((s) => [s.id, s]));
  const pending = snapshot?.approvals.filter((a) => a.state === "pending").length ?? 0;
  const collabActive = statuses.some((s) => s.place === "collab");
  return (
    <>
      {pieces.map((piece) => {
        const owner = piece.owner ? byId[piece.owner] : undefined;
        const on = owner ? owner.presence === "live" && owner.place === "station" : piece.id === "collab" ? collabActive : false;
        const busy = piece.id === "qwen" && !!snapshot?.inferenceBusy;
        const style = { left: `${piece.at.x}%`, top: `${piece.at.y}%`, width: `${piece.width}%`, zIndex: Math.round(piece.at.y * 10), ["--accent" as string]: piece.owner ? manifest.characters[piece.owner]!.colour : "#c88870" } as React.CSSProperties;
        const override = art[piece.id];
        const drawing = override ? <img className="office-piece-image" src={override.src} alt="" draggable={false} /> : officeArt[piece.id]({ on, busy, count: pending, night });
        if (piece.owner) {
          return (
            <button key={piece.id} type="button" className="office-piece" style={style} onClick={() => onOpen(piece.owner!)} aria-label={`${piece.label}. Open ${manifest.characters[piece.owner]!.name}'s profile.`}>
              {drawing}
              <span className="office-plaque" aria-hidden="true">{piece.label}</span>
            </button>
          );
        }
        return (
          <div key={piece.id} className="office-piece" style={style} aria-hidden={piece.id !== "approvals" || pending === 0 ? "true" : undefined} role={piece.id === "approvals" && pending > 0 ? "img" : undefined} aria-label={piece.id === "approvals" && pending > 0 ? `${pending} approval${pending === 1 ? "" : "s"} waiting` : undefined}>
            {drawing}
            <span className="office-plaque" aria-hidden="true">{piece.label}</span>
          </div>
        );
      })}
    </>
  );
}

/** Whether this browser can give a WebGL context (checked once; false outside a browser). */
let webglCache: boolean | null = null;
function hasWebGL(): boolean {
  if (webglCache !== null) return webglCache;
  if (typeof document === "undefined") return false;
  try {
    const c = document.createElement("canvas");
    webglCache = !!(c.getContext("webgl2") ?? c.getContext("webgl"));
  } catch { webglCache = false; }
  return webglCache;
}

/** Catches the isometric office failing to load or render, so the page can fall back. */
class IsoBoundary extends Component<{ onFail: (why: string) => void; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(e: unknown) { this.props.onFail(e instanceof Error ? e.message : String(e)); }
  render() { return this.state.failed ? null : this.props.children; }
}

/** The room with its furniture and characters. Used on the home page, the office page and the full-screen view. */
export function OfficeScene(props: { manifest: CharacterManifest; statuses: CharacterStatus[]; snapshot: OfficeSnapshot | null; onOpen: (id: CharacterId) => void; label?: string; walkingEnabled?: boolean; timeScale?: number; renderer?: OfficeRenderer; readings?: ReadingStamps | null; incident?: string | null; pendingApprovals?: number; isoNote?: ReactNode }) {
  const [isoFailed, setIsoFailed] = useState<string | null>(null);
  const [webgl, setWebgl] = useState(true);
  useEffect(() => { setWebgl(hasWebGL()); }, []);
  const chosen = rendererFor(props.renderer ?? "dom", { webgl, isoFailed });
  const note = chosen.fallback ? <p role="status" className="mb-2 text-sm text-muted" data-testid="office-fallback">{chosen.fallback}</p> : null;
  if (chosen.renderer === "iso") {
    const { isoNote, ...rest } = props;
    const { snapshot } = rest;
    return (
      <IsoBoundary onFail={setIsoFailed}>
        {isoNote}
        <Suspense fallback={<div className="office-viewport" role="group" aria-label={props.label ?? "The digital office"}><div className="office-room" /></div>}>
          <IsoOffice
            {...rest} label={props.label ?? "The digital office"} timeScale={props.timeScale ?? 1}
            readings={props.readings !== undefined ? props.readings : readingStamps(snapshot)}
            incident={props.incident !== undefined ? props.incident : sysIncident(snapshot)?.key ?? null}
            pendingApprovals={props.pendingApprovals ?? snapshot?.approvals.filter((a) => a.state === "pending").length ?? 0}
            onFail={setIsoFailed}
          />
        </Suspense>
      </IsoBoundary>
    );
  }
  const { isoNote: _shownOnlyForIso, ...flat } = props;
  return <>{note}<FlatOfficeScene {...flat} renderer={chosen.renderer} /></>;
}

function FlatOfficeScene({ manifest, statuses, snapshot, onOpen, walkingEnabled, label = "The digital office", timeScale = 1, renderer = "dom" }: { manifest: CharacterManifest; statuses: CharacterStatus[]; snapshot: OfficeSnapshot | null; onOpen: (id: CharacterId) => void; label?: string; walkingEnabled?: boolean; timeScale?: number; renderer?: OfficeRenderer }) {
  const reducedMotion = useReducedMotion();
  const roomRef = useRef<HTMLDivElement>(null);
  const room = useRoomSize(roomRef);
  const { now, night } = useNight();
  const art = useArtOverrides();
  const actorSize = Math.round(Math.max(48, Math.min(150, room.w / 12.5)));
  const { visuals, register, world, statuses: liveStatuses } = useLivingOffice(statuses, { room, size: actorSize }, reducedMotion, timeScale, walkingEnabled);
  return (
    <div className="office-viewport office-scroll" role="group" aria-label={label}>
      <div ref={roomRef} className="office-room" data-night={night ? "" : undefined} data-testid="office-room">
        {art.room ? <img className="office-shell-image" src={art.room.src} alt="" draggable={false} /> : <RoomShell night={night} time={now} />}
        <Pieces manifest={manifest} statuses={statuses} snapshot={snapshot} night={night} art={art} onOpen={onOpen} />
        {room.w > 0 && statuses.map((s) => (
          <OfficeActor key={s.id} manifest={manifest} status={s} visual={visuals[s.id]} size={actorSize} reducedMotion={reducedMotion} register={register} onOpen={onOpen} drawSprite={renderer === "dom" || reducedMotion} />
        ))}
        {room.w > 0 && !reducedMotion && renderer === "canvas" && <CanvasCharacters manifest={manifest} world={world} statuses={liveStatuses} room={room} size={actorSize} />}
        {room.w > 0 && !reducedMotion && renderer === "pixi" && <PixiCharacters manifest={manifest} world={world} statuses={liveStatuses} room={room} size={actorSize} />}
        <div className="office-light" aria-hidden="true" />
      </div>
    </div>
  );
}

export function Roster({ manifest, statuses, onOpen }: { manifest: CharacterManifest; statuses: CharacterStatus[]; onOpen: (id: CharacterId) => void }) {
  return (
    <ul className="flex gap-2 overflow-x-auto pb-1 text-sm" aria-label="Who is doing what">
      {statuses.map((s) => (
        <li key={s.id} className="shrink-0">
          <button type="button" className="flex items-center gap-2 rounded-full border border-border bg-surface px-3 py-1.5 text-left shadow-card hover:border-border-strong" onClick={() => onOpen(s.id)}>
            <span className="size-2.5 rounded-full" style={{ background: manifest.characters[s.id]!.colour }} aria-hidden="true" />
            <span className="font-medium">{manifest.characters[s.id]!.name}</span>
            <span className={presenceClass[s.presence]}>{presenceText[s.presence]}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

export const officeLegend = "Characters move and work only when a real record says so. Live: working on a recorded task. Available: has a working channel, nothing running. Disconnected: its channel is down. Not connected: no authorised channel yet. Walking is off by default. Select Allow walking to let idle characters stroll around the furniture. Simulated previews are only in the Character lab.";

export function OfficePage({ full = false, renderer = DEFAULT_OFFICE_VIEW }: { full?: boolean; renderer?: OfficeView }) {
  const { manifest, error } = useCharacterManifest();
  const reducedMotion = useReducedMotion();
  const { feed, snapshot, statuses } = useOffice();
  const [walking, setWalking] = useState(false);
  const [open, setOpen] = useState<CharacterId | null>(null);
  const openStatus = open ? statuses.find((s) => s.id === open) : undefined;
  const line = feedLine(feed, statuses);

  const header = (
    <header className="flex flex-wrap items-end justify-between gap-3">
      <div>
        <p className="text-xs font-semibold tracking-[0.14em] text-subtle uppercase">Digital office</p>
        <h1 className="text-2xl font-semibold tracking-tight">The team at work</h1>
      </div>
      <div className="flex items-center gap-3">
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={walking && !reducedMotion} disabled={reducedMotion} onChange={e => setWalking(e.target.checked)} />
          Allow walking
        </label>
        <p role="status" className={`text-sm ${line.tone === "ok" ? "text-ok" : "text-warn"}`}>{line.text}</p>
        {full ? (
          <Link to="/office" search={renderer === "iso" ? { renderer: "iso" } : {}} className="inline-flex h-9 shrink-0 items-center gap-2 rounded-lg border border-border bg-surface px-3 text-sm whitespace-nowrap hover:bg-surface-2"><Minimize2 className="size-4" /> Leave full screen</Link>
        ) : (
          <Link to="/office" search={renderer === "iso" ? { view: "full", renderer: "iso" } : { view: "full" }} className="inline-flex h-9 shrink-0 items-center gap-2 rounded-lg border border-border bg-surface px-3 text-sm whitespace-nowrap hover:bg-surface-2"><Maximize2 className="size-4" /> Full screen</Link>
        )}
      </div>
    </header>
  );

  // Shown only while the isometric office is actually drawn, not when it has fallen back to the standard office.
  const isoNote = (
    <p role="note" className="mb-2 rounded-lg border border-warn px-3 py-2 text-sm text-warn" data-testid="office-iso-note">
      Isometric prototype, not the standard office: furniture is provisional placeholder art drawn in code. Characters with frames in the animation pack use them; the others keep their existing pictures until theirs are made. Everyone works only from real records, as in the standard office; tags such as “Idle (on the sofa)” are simulated idle life, not work. <Link to="/office" className="underline">Back to the standard office</Link>.
    </p>
  );
  return (
    <div className={full ? "office-full" : "space-y-4"}>
      {header}
      {error && <p role="alert" className="text-sm text-bad">The character manifest could not be loaded ({error}).</p>}
      {manifest ? <OfficeScene walkingEnabled={walking} manifest={manifest} statuses={statuses} snapshot={snapshot} onOpen={setOpen} renderer={renderer === "iso" ? "iso" : "dom"} isoNote={isoNote} /> : <div className="office-viewport"><div className="office-room" /></div>}
      {manifest && <Roster manifest={manifest} statuses={statuses} onOpen={setOpen} />}
      {!full && <p className="max-w-4xl text-xs text-muted">{officeLegend} <Link to="/lab" className="underline">Open the Character lab</Link>.</p>}
      {manifest && openStatus && <OfficeProfile manifest={manifest} status={openStatus} snapshot={snapshot} reducedMotion={reducedMotion} onClose={() => setOpen(null)} />}
    </div>
  );
}
