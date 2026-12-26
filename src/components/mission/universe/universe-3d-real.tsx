import { useEffect, useMemo, useRef, useState } from "react";
import type { UniverseGraph } from "@/lib/mission/universe/model";
import type { ShipView } from "@/lib/mission/universe/ships";
import type { Profile } from "@/lib/mission/universe/real/profiles";
import { lifetime, orbitalSlice } from "./real/real-scene";
import { createOrbit } from "./real/orbital-view";
import "./real/observatory.css";
import { Habitat } from "./real/habitat";
import { activeCrew, crewMotion } from "@/lib/mission/universe/habitat";
import { isSolidEdge } from "@/lib/mission/universe/model";
import { systemMap } from "@/lib/mission/universe/real/system";
import type { WorldCard } from "@/lib/mission/universe/cards";
import type { AskTraffic } from "@/lib/mission/universe/ask";

type Props = {
  operator: boolean;
  readAt: number;
  graph: UniverseGraph;
  selected: string | null;
  profile: Profile;
  reducedMotion: boolean;
  ships: ShipView[];
  /** Ozo Ask in progress, from the Ask records only. */
  askTraffic?: readonly AskTraffic[];
  behind?: null | "side" | "full";
  /** The live card on every world, from real records. */
  cards?: Map<string, WorldCard>;
  /** An explicit "Fly in" request from the details panel; a new object each time. */
  flight?: { id: string; n: number } | null;
  onFly?: (id: string) => void;
  onSelect: (id: string | null) => void;
  /** A character was tapped (its art name, e.g. "claude" or "sys"). */
  onTalk?: (character: string) => void;
  onFail: (why: string) => void;
};

const none: readonly AskTraffic[] = [];

export default function Universe3DReal({
  operator,
  readAt,
  graph,
  selected,
  ships,
  askTraffic = none,
  cards,
  flight = null,
  onFly,
  reducedMotion,
  profile,
  behind,
  onSelect,
  onTalk,
  onFail,
}: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const scene = useRef<ReturnType<typeof createOrbit> | null>(null);
  const pick = useRef(onSelect);
  pick.current = onSelect;
  const talk = useRef(onTalk);
  talk.current = onTalk;
  const [world, setWorld] = useState<string | null>(null);
  const [full, setFull] = useState(false);
  const [failed, setFailed] = useState(false);
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    const changed = () => setFull(document.fullscreenElement === panel.current);
    document.addEventListener("fullscreenchange", changed);
    return () => document.removeEventListener("fullscreenchange", changed);
  }, []);
  // Everything mode: selecting a world shows its details and leaves the camera where it is. Only a flight (the "Fly in"
  // button, the World box or the station button) moves the origin and the camera.
  const [whole, setWhole] = useState(true);
  const pending = useRef(false);
  useEffect(() => {
    if (!flight) return;
    setWorld(flight.id);
    pending.current = true;
  }, [flight]);
  const [inside, enter] = useState<string>();
  const [walking, allow] = useState(false);
  const [paused, pause] = useState(false);
  const [checkedAt, refresh] = useState(0);
  const data = useMemo(
    () => orbitalSlice(graph, ships, Math.max(checkedAt, Date.now()), readAt, world),
    [graph, ships, readAt, checkedAt, world],
  );
  const station = graph.nodes.find((n) => n.id === data.stationId);
  // Every world and link, drawn around the detailed globe. The default shot shows all of them.
  const universe = useMemo(() => systemMap(graph), [graph]);
  const now = Math.max(Date.now(), checkedAt);
  const verified = graph.provenance === "real" && !graph.simulated && !graph.fixture && now >= readAt && now < data.expires;
  const active = verified && !!station?.character && activeCrew(graph).has(station.character);
  const motion = crewMotion(active, walking, paused || !!behind, reducedMotion || !profile.frameCap);
  const visiting = operator && !!station?.character && inside === station.id;
  useEffect(() => {
    if (graph.provenance !== "real") return;
    const timer = setTimeout(
      () => refresh(readAt + lifetime),
      Math.max(0, readAt + lifetime - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [graph, readAt]);
  useEffect(() => {
    try {
      const view = createOrbit(
        canvas.current!,
        profile,
        reducedMotion,
        (id) => pick.current(id),
        onFail,
        setWhole,
        (character) => talk.current?.(character),
      );
      scene.current = view;
      return () => {
        view.dispose();
        scene.current = null;
      };
    } catch {
      onFail("The 3D view is unavailable.");
    }
  }, [profile, reducedMotion, onFail]);
  useEffect(() => {
    scene.current?.worlds(universe, selected);
  }, [universe, selected, profile, reducedMotion]);
  useEffect(() => {
    if (cards) scene.current?.cards(cards);
  }, [cards, universe, profile, reducedMotion]);
  useEffect(() => {
    scene.current?.ask(askTraffic);
  }, [askTraffic, universe, profile, reducedMotion]);
  useEffect(() => {
    scene.current?.ships(ships);
  }, [ships, profile, reducedMotion]);
  useEffect(() => {
    scene.current?.update(data, paused || !!behind || visiting || (!!data.trip && !motion));
  }, [data, paused, behind, profile, reducedMotion, visiting, motion]);
  useEffect(() => {
    if (pending.current && world && world === data.stationId) {
      pending.current = false;
      scene.current?.go(true);
    }
  }, [flight, world, data.stationId, profile, reducedMotion]);
  // Back, Clear selection and Escape: no selection means the whole universe.
  useEffect(() => {
    if (!selected) scene.current?.go(false);
  }, [selected, profile, reducedMotion]);
  const fly = (id: string) => (onFly ? onFly(id) : undefined);
  return (
    <section
      ref={panel}
      className="mc-orbit"
      data-testid="universe-3d-real"
      data-shot={whole ? "whole" : "world"}
      data-ask={askTraffic.map((t) => t.world + "=" + t.status).join(" ")}
      aria-label="Orbital view"
    >
      <canvas
        ref={canvas}
        tabIndex={0}
        aria-label="Orbit with arrow keys, zoom with plus and minus, Enter to fly to the station, Home or Escape for the whole universe"
      />
      <div className="orbit-actions">
        <button
          type="button"
          title="Wide view"
          onClick={() => scene.current?.go(false)}
        >
          <svg className="orbit-action-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
            <circle cx="8" cy="8" r="5.5" />
            <ellipse cx="8" cy="8" rx="5.5" ry="2.2" />
          </svg>
          <span className="orbit-action-label">Wide view</span>
        </button>
        {station && (
          <button
            type="button"
            title={`${station.label} station`}
            aria-pressed={!whole && world === station.id}
            onClick={() => {
              onSelect(station.id);
              if (world === station.id) scene.current?.go(true);
              else fly(station.id);
            }}
          >
            <svg className="orbit-action-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
              <circle cx="8" cy="8" r="2.5" />
              <path d="M8 2v2.5M8 11.5V14M2 8h2.5M11.5 8H14" />
            </svg>
            <span className="orbit-action-label">{station.label} station</span>
          </button>
        )}
        {(data.displayModel || data.trip) && (
          <button
            type="button"
            title={data.displayModel ? "Courier model" : "Follow courier"}
            onClick={() => scene.current?.go(true, true)}
          >
            <svg className="orbit-action-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
              <path d="M2.5 8.5 13.5 3.5 9.5 13.5 8 9.5 2.5 8.5Z" strokeLinejoin="round" />
            </svg>
            <span className="orbit-action-label">{data.displayModel ? "Courier model" : "Follow courier"}</span>
          </button>
        )}
        {operator && station?.character && (
          <button
            type="button"
            title="Enter station"
            onClick={() => {
              scene.current?.go(true);
              enter(station.id);
            }}
          >
            <svg className="orbit-action-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
              <path d="M6.5 3H13v10H6.5M3 8h6.5M7 5.5 9.5 8 7 10.5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            <span className="orbit-action-label">Enter station</span>
          </button>
        )}
        {operator && !reducedMotion && !!profile.frameCap && (
          <button
            type="button"
            title={walking ? "Stop walking" : "Allow walking"}
            aria-pressed={walking}
            onClick={() => allow(!walking)}
          >
            <svg className="orbit-action-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
              <circle cx="8.5" cy="3.2" r="1.3" />
              <path d="M8.5 5.5 7 9.5l-2 4M8.5 6.5l2.5 2.5M7.5 9.5l2.5 4" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            <span className="orbit-action-label">{walking ? "Stop walking" : "Allow walking"}</span>
          </button>
        )}
        {(data.trip || active) && !reducedMotion && !!profile.frameCap && (
          <button
            type="button"
            title={paused ? "Resume" : "Pause"}
            onClick={() => pause(!paused)}
          >
            <svg className="orbit-action-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
              {paused ? <path d="M5.5 3.5 12.5 8l-7 4.5v-9Z" strokeLinejoin="round" /> : <path d="M5.5 3.5v9M10.5 3.5v9" strokeLinecap="round" />}
            </svg>
            <span className="orbit-action-label">{paused ? "Resume" : "Pause"}</span>
          </button>
        )}
        {document.fullscreenEnabled && (
          <button
            type="button"
            title={full ? "Exit fullscreen" : "Fullscreen"}
            onClick={async () => {
              try {
                if (full) await document.exitFullscreen();
                else await panel.current?.requestFullscreen();
                setFailed(false);
              } catch {
                setFailed(true);
              }
            }}
          >
            <svg className="orbit-action-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
              {full
                ? <path d="M6 2.5V6H2.5M10 2.5V6h3.5M6 13.5V10H2.5M10 13.5V10h3.5" strokeLinecap="round" strokeLinejoin="round" />
                : <path d="M2.5 6V2.5H6M13.5 6V2.5H10M2.5 10v3.5H6M13.5 10v3.5H10" strokeLinecap="round" strokeLinejoin="round" />}
            </svg>
            <span className="orbit-action-label">{full ? "Exit fullscreen" : "Fullscreen"}</span>
          </button>
        )}
      </div>
      <div className="orbit-zoom">
        <button type="button" aria-label="Zoom in" onClick={() => scene.current?.zoom(-1)}>
          +
        </button>
        <button type="button" aria-label="Zoom out" onClick={() => scene.current?.zoom(1)}>
          −
        </button>
      </div>
      <div className="orbit-caption">
        {graph.nodes.length > 1 && (
          <select
            aria-label="World"
            value={!whole && world ? world : ""}
            onChange={(e) => {
              const id = e.target.value;
              if (id) {
                onSelect(id);
                fly(id);
              } else {
                onSelect(null);
                scene.current?.go(false);
              }
            }}
          >
            <option value="">Whole universe</option>
            {graph.nodes.map((n) => (
              <option key={n.id} value={n.id}>
                {n.label}
                {n.backing === "planned" ? " (planned)" : ""}
              </option>
            ))}
          </select>
        )}
        {failed && <span role="alert">Fullscreen unavailable</span>}
        {!reducedMotion && !!profile.frameCap && (
          <span className="orbit-ambient" data-testid="ambient-note">
            Ambient: AIs roaming between worlds and shuttles are idle, not work
          </span>
        )}
        {!whole && station && (
          <strong>
            {station.label} · {station.stateLabel}
          </strong>
        )}
        <span role="status">
          {whole
            ? `Whole universe · ${universe.worlds.filter((w) => !w.parent).length} worlds · ${universe.links.filter((l) => isSolidEdge(l.kind)).length} real links · tap a planet for its details`
            : <>{station?.backing === "planned" && "Planned · "}{data.note}</>}
        </span>
        {data.trip && (
          <button type="button" onClick={() => onSelect(data.destination ?? null)}>
            Journey records
          </button>
        )}
      </div>
      {visiting && station && <Habitat key={station.id} world={station} active={active} animate={motion}
        verified={verified} leave={() => { enter(undefined); canvas.current?.focus(); }} />}
    </section>
  );
}
