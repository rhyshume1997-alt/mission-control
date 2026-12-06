import { Link } from "@tanstack/react-router";
import { Maximize2, Minimize2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { characterIds, type CharacterId, type CharacterManifest, type CharacterState } from "@/lib/mission/characters/manifest";
import { cast } from "@/lib/mission/characters/cast";
import { officeState, type CharacterStatus, type OfficeSnapshot } from "@/lib/mission/characters/office-state";
import { pieces, positionFor, tileDistance, type Point } from "@/lib/mission/characters/office-layout";
import { CharacterSprite } from "./sprite";
import { useCharacterManifest, useReducedMotion } from "./use-manifest";
import { useOfficeFeed, type OfficeFeed } from "./use-office";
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

function useRoomSize(ref: React.RefObject<HTMLDivElement | null>) {
  const [size, setSize] = useState({ w: 0, h: 0 });
  useEffect(() => {
    if (!ref.current) return;
    const observer = new ResizeObserver(([entry]) => { if (entry) setSize({ w: entry.contentRect.width, h: entry.contentRect.height }); });
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, [ref]);
  return size;
}

function useNight() {
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    const tick = () => setNow(new Date());
    tick();
    const id = window.setInterval(tick, 30_000);
    return () => window.clearInterval(id);
  }, []);
  const hour = now?.getHours() ?? 12;
  return { now, night: hour >= 20 || hour < 7 };
}

/** One character on the floor. It walks only when its real position changes, and reacts once to each real event. */
function OfficeActor({ manifest, status, target, room, size, reducedMotion, onOpen }: {
  manifest: CharacterManifest; status: CharacterStatus; target: Point; room: { w: number; h: number }; size: number; reducedMotion: boolean; onOpen: (id: CharacterId) => void;
}) {
  const member = cast[status.id];
  const from = useRef<Point | null>(null);
  const [walk, setWalk] = useState<{ seconds: number; facing: "left" | "right" } | null>(null);
  const [facing, setFacing] = useState<"left" | "right">(target.x > 50 ? "left" : "right");
  const [reaction, setReaction] = useState<{ state: CharacterState; key: string } | null>(null);

  useEffect(() => {
    const prev = from.current;
    from.current = target;
    if (!prev || reducedMotion || (prev.x === target.x && prev.y === target.y)) return;
    const dir = target.x < prev.x ? "left" : "right";
    setFacing(dir);
    setWalk({ seconds: Math.max(0.4, tileDistance(prev, target) / member.walkSpeed), facing: dir });
  }, [target.x, target.y, reducedMotion, member.walkSpeed]);

  useEffect(() => {
    const shot = status.oneShot;
    if (!shot || seenEvents().has(shot.key)) return;
    markSeen(shot.key);
    setReaction({ state: shot.state, key: shot.key });
    const ms = Math.round(manifest.states[shot.state]!.durationMs * member.pace * 2);
    const timer = setTimeout(() => setReaction(null), ms);
    return () => clearTimeout(timer);
  }, [status.oneShot?.key]);

  const shown: CharacterState = walk ? "walk" : reaction?.state ?? status.state;
  const x = (target.x / 100) * room.w - size / 2;
  const y = (target.y / 100) * room.h - size;
  const name = manifest.characters[status.id]!.name;
  const label = `${name}, ${presenceText[status.presence].toLowerCase()}: ${status.reason.replace(/[.!?]?$/, ".")} Open profile.`;
  return (
    <button
      type="button"
      className="office-actor"
      data-presence={status.presence}
      aria-label={label}
      style={{ transform: `translate3d(${x}px, ${y}px, 0)`, transitionDuration: walk ? `${walk.seconds}s` : "0s", zIndex: Math.round((target.z ?? target.y) * 10) + 5, width: size, height: size, ["--accent" as string]: manifest.characters[status.id]!.colour }}
      onTransitionEnd={(e) => { if (e.target === e.currentTarget && e.propertyName === "transform") setWalk(null); }}
      onClick={() => onOpen(status.id)}
    >
      <span className="office-halo" aria-hidden="true" />
      <CharacterSprite manifest={manifest} id={status.id} state={shown} size={size} facing={walk?.facing ?? facing} pace={member.pace} options={{ reducedMotion }} label="" replay={reaction ? 1 : 0} showSignal={status.presence === "live"} />
      {status.state === "sleep" && !walk && <span className="office-zz" aria-hidden="true">z z</span>}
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

/** The room with its furniture and characters. Used on the home page, the office page and the full-screen view. */
export function OfficeScene({ manifest, statuses, snapshot, onOpen, label = "The digital office" }: { manifest: CharacterManifest; statuses: CharacterStatus[]; snapshot: OfficeSnapshot | null; onOpen: (id: CharacterId) => void; label?: string }) {
  const reducedMotion = useReducedMotion();
  const roomRef = useRef<HTMLDivElement>(null);
  const room = useRoomSize(roomRef);
  const { now, night } = useNight();
  const art = useArtOverrides();
  const actorSize = Math.round(Math.max(48, Math.min(150, room.w / 12.5)));
  return (
    <div className="office-viewport office-scroll" role="group" aria-label={label}>
      <div ref={roomRef} className="office-room" data-night={night ? "" : undefined} data-testid="office-room">
        {art.room ? <img className="office-shell-image" src={art.room.src} alt="" draggable={false} /> : <RoomShell night={night} time={now} />}
        <Pieces manifest={manifest} statuses={statuses} snapshot={snapshot} night={night} art={art} onOpen={onOpen} />
        {room.w > 0 && statuses.map((s) => (
          <OfficeActor key={s.id} manifest={manifest} status={s} target={positionFor(s, statuses)} room={room} size={actorSize} reducedMotion={reducedMotion} onOpen={onOpen} />
        ))}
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

export const officeLegend = "Characters move and work only when a real record says so. Live: working on a recorded task. Available: has a working channel, nothing running. Disconnected: its channel is down. Not connected: no authorised channel yet. Furniture is provisional artwork; walking is a simple step until walk animations are drawn. Simulated previews are only in the Character lab.";

export function OfficePage({ full = false }: { full?: boolean }) {
  const { manifest, error } = useCharacterManifest();
  const reducedMotion = useReducedMotion();
  const { feed, snapshot, statuses } = useOffice();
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
        <p role="status" className={`text-sm ${line.tone === "ok" ? "text-ok" : "text-warn"}`}>{line.text}</p>
        {full ? (
          <Link to="/office" className="inline-flex h-9 items-center gap-2 rounded-lg border border-border bg-surface px-3 text-sm hover:bg-surface-2"><Minimize2 className="size-4" /> Leave full screen</Link>
        ) : (
          <Link to="/office" search={{ view: "full" }} className="inline-flex h-9 items-center gap-2 rounded-lg border border-border bg-surface px-3 text-sm hover:bg-surface-2"><Maximize2 className="size-4" /> Full screen</Link>
        )}
      </div>
    </header>
  );

  return (
    <div className={full ? "office-full" : "space-y-4"}>
      {header}
      {error && <p role="alert" className="text-sm text-bad">The character manifest could not be loaded ({error}).</p>}
      {manifest ? <OfficeScene manifest={manifest} statuses={statuses} snapshot={snapshot} onOpen={setOpen} /> : <div className="office-viewport"><div className="office-room" /></div>}
      {manifest && <Roster manifest={manifest} statuses={statuses} onOpen={setOpen} />}
      {!full && <p className="max-w-4xl text-xs text-muted">{officeLegend} <Link to="/lab" className="underline">Open the Character lab</Link>.</p>}
      {manifest && openStatus && <OfficeProfile manifest={manifest} status={openStatus} snapshot={snapshot} reducedMotion={reducedMotion} onClose={() => setOpen(null)} />}
    </div>
  );
}
