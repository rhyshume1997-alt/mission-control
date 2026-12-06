import { Link } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { characterIds, type CharacterId, type CharacterManifest, type CharacterState } from "@/lib/mission/characters/manifest";
import { cast } from "@/lib/mission/characters/cast";
import { officeState, type CharacterStatus, type OfficeSnapshot } from "@/lib/mission/characters/office-state";
import { plans, positionFor, tileDistance, type Orientation, type Point } from "@/lib/mission/characters/office-layout";
import { CharacterSprite } from "./sprite";
import { useCharacterManifest, useReducedMotion } from "./use-manifest";
import { useOfficeFeed } from "./use-office";
import { OfficeProfile, presenceClass, presenceText } from "./office-profile";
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

/** One character on the floor. It walks only when its real position changes, and reacts once to each real event. */
function OfficeActor({ manifest, status, target, orientation, room, size, reducedMotion, onOpen }: {
  manifest: CharacterManifest; status: CharacterStatus; target: Point; orientation: Orientation; room: { w: number; h: number }; size: number; reducedMotion: boolean; onOpen: (id: CharacterId) => void;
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
    setWalk({ seconds: Math.max(0.4, tileDistance(prev, target, orientation) / member.walkSpeed), facing: dir });
  }, [target.x, target.y, orientation, reducedMotion, member.walkSpeed]);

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
  const label = `${manifest.characters[status.id]!.name}, ${presenceText[status.presence].toLowerCase()}: ${status.reason.replace(/[.!?]?$/, ".")} Open profile.`;
  return (
    <button
      type="button"
      className="office-actor"
      data-presence={status.presence}
      aria-label={label}
      style={{ transform: `translate3d(${x}px, ${y}px, 0)`, transitionDuration: walk ? `${walk.seconds}s` : "0s", zIndex: Math.round(target.y * 10) + 5, width: size, height: size, ["--accent" as string]: manifest.characters[status.id]!.colour }}
      onTransitionEnd={(e) => { if (e.target === e.currentTarget && e.propertyName === "transform") setWalk(null); }}
      onClick={() => onOpen(status.id)}
    >
      <span className="office-halo" aria-hidden="true" />
      <span className="office-tag" aria-hidden="true">{manifest.characters[status.id]!.name}</span>
      <CharacterSprite manifest={manifest} id={status.id} state={shown} size={size} facing={walk?.facing ?? facing} pace={member.pace} options={{ reducedMotion }} label="" replay={reaction ? 1 : 0} dimmed={status.presence === "not_connected"} />
    </button>
  );
}

function Furniture({ plan, manifest, statuses, snapshot }: { plan: (typeof plans)["wide"]; manifest: CharacterManifest; statuses: CharacterStatus[]; snapshot: OfficeSnapshot | null }) {
  const byId = Object.fromEntries(statuses.map((s) => [s.id, s]));
  const pendingApprovals = snapshot?.approvals.filter((a) => a.state === "pending").length ?? 0;
  const collabActive = statuses.some((s) => s.place === "collab");
  return (
    <>
      {plan.furniture.map((f) => {
        const z = Math.round(f.at.y * 10);
        const style = { left: `${f.at.x}%`, top: `${f.at.y}%`, zIndex: z, ["--accent" as string]: f.owner ? manifest.characters[f.owner]!.colour : "#7dd3fc" } as React.CSSProperties;
        if (f.kind === "desk" || f.kind === "rack") {
          const owner = byId[f.owner!]!;
          const on = owner.presence === "live" && owner.place === "station";
          return (
            <div key={f.id} className={`office-item ${f.kind === "rack" ? "office-rack" : "office-desk"}`} style={style} data-busy={f.kind === "rack" && snapshot?.inferenceBusy ? "" : undefined} aria-hidden="true">
              {f.kind === "rack" ? [12, 30, 48, 66].map((top) => <span key={top} className="office-led" style={{ top: `${top}%` }} />) : <span className="office-monitor" data-on={on ? "" : undefined} />}
              <span className="office-plaque">{manifest.characters[f.owner!]!.name}</span>
            </div>
          );
        }
        if (f.kind === "table") return <div key={f.id} className="office-item office-table" style={style} data-active={collabActive ? "" : undefined} aria-hidden="true"><span className="office-label">{f.label}</span></div>;
        if (f.kind === "approvals") return <div key={f.id} className="office-item office-approvals" style={style} aria-hidden="true">{pendingApprovals > 0 && <span className="office-badge">{pendingApprovals}</span>}<span className="office-label">{f.label}</span></div>;
        return <div key={f.id} className="office-item office-sofa" style={style} aria-hidden="true"><span className="office-label">{f.label}</span></div>;
      })}
    </>
  );
}

export function OfficePage() {
  const { manifest, error } = useCharacterManifest();
  const reducedMotion = useReducedMotion();
  const feed = useOfficeFeed();
  const roomRef = useRef<HTMLDivElement>(null);
  const room = useRoomSize(roomRef);
  const [orientation, setOrientation] = useState<Orientation>("wide");
  const [open, setOpen] = useState<CharacterId | null>(null);
  const [night, setNight] = useState(false);

  useEffect(() => {
    const media = window.matchMedia("(max-width: 640px) and (orientation: portrait)");
    const update = () => setOrientation(media.matches ? "tall" : "wide");
    update();
    media.addEventListener("change", update);
    const hour = new Date().getHours();
    setNight(hour >= 20 || hour < 7);
    return () => media.removeEventListener("change", update);
  }, []);

  const snapshot = feed.kind === "live" ? feed.snapshot : null;
  const statuses = useMemo(() => {
    if (feed.kind === "live") return officeState(feed.snapshot);
    if (feed.kind === "loading") return offlineStatuses("Waiting for Mission Control.");
    return offlineStatuses(feed.why);
  }, [feed]);
  const plan = plans[orientation];
  const actorSize = Math.round(Math.max(48, Math.min(120, room.w / (orientation === "wide" ? 11 : 5.2))));
  const openStatus = open ? statuses.find((s) => s.id === open) : undefined;
  const live = statuses.filter((s) => s.presence === "live").length;

  return (
    <div className="space-y-3">
      <header className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <p className="text-xs uppercase tracking-[0.2em] text-muted">Digital office</p>
          <h1 className="text-2xl font-medium tracking-tight">The team at work</h1>
        </div>
        <p role="status" className={`text-sm ${feed.kind === "live" ? "text-ok" : "text-warn"}`}>
          {feed.kind === "live" ? `Live from this host's records · ${live} working · updated ${new Date(feed.receivedAt).toLocaleTimeString()}`
            : feed.kind === "loading" ? "Connecting…" : feed.kind === "stale" ? "Disconnected: showing no activity until contact returns." : feed.why}
        </p>
      </header>
      {error && <p role="alert" className="text-sm text-bad">The character manifest could not be loaded ({error}).</p>}

      <div ref={roomRef} className="office-room" data-orientation={orientation} data-night={night ? "" : undefined} data-testid="office-room">
        <div className="office-window" style={{ left: "6%" }} aria-hidden="true" />
        <div className="office-window" style={{ right: "6%" }} aria-hidden="true" />
        <div className="office-sign" aria-hidden="true">MC-01 · DIGITAL OFFICE</div>
        <div className="office-wall-trim" aria-hidden="true" />
        {manifest && <Furniture plan={plan} manifest={manifest} statuses={statuses} snapshot={snapshot} />}
        {manifest && room.w > 0 && statuses.map((s) => (
          <OfficeActor key={s.id} manifest={manifest} status={s} target={positionFor(s, statuses, orientation)} orientation={orientation} room={room} size={actorSize} reducedMotion={reducedMotion} onOpen={setOpen} />
        ))}
      </div>

      <ul className="flex gap-2 overflow-x-auto pb-1 text-sm" aria-label="Who is doing what">
        {manifest && statuses.map((s) => (
          <li key={s.id} className="shrink-0">
            <button type="button" className="rounded-full border border-border px-3 py-1.5 text-left" onClick={() => setOpen(s.id)}>
              <span className="font-medium">{manifest.characters[s.id]!.name}</span> <span className={presenceClass[s.presence]}>{presenceText[s.presence]}</span>
            </button>
          </li>
        ))}
      </ul>
      <p className="text-xs text-muted">
        Characters move and work only when a real record says so. Live: working on a recorded task. Available: has an authorised channel, nothing running. Disconnected: its channel is down.
        Not connected: no authorised channel. Animations are procedural stand-ins where frame animations do not exist yet. Simulated previews are only in the <Link to="/lab" className="underline">Character lab</Link>.
      </p>

      {manifest && openStatus && <OfficeProfile manifest={manifest} status={openStatus} snapshot={snapshot} reducedMotion={reducedMotion} onClose={() => setOpen(null)} />}
    </div>
  );
}
