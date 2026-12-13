import { useEffect, useMemo, useRef, useState } from "react";
import type { UniverseGraph } from "@/lib/mission/universe/model";
import type { ShipView } from "@/lib/mission/universe/ships";
import type { Profile } from "@/lib/mission/universe/real/profiles";
import { lifetime, orbitalSlice } from "./real/real-scene";
import { createOrbit } from "./real/orbital-view";
import "./real/observatory.css";

type Props = {
  readAt: number;
  graph: UniverseGraph;
  selected: string | null;
  profile: Profile;
  reducedMotion: boolean;
  ships: ShipView[];
  behind?: null | "side" | "full";
  onSelect: (id: string | null) => void;
  onFail: (why: string) => void;
};

export default function Universe3DReal({
  readAt,
  graph,
  selected,
  ships,
  reducedMotion,
  profile,
  behind,
  onSelect,
  onFail,
}: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const scene = useRef<ReturnType<typeof createOrbit> | null>(null);
  const pick = useRef(onSelect);
  pick.current = onSelect;
  const [paused, pause] = useState(false);
  const [revision, refresh] = useState(0);
  const data = useMemo(
    () => orbitalSlice(graph, ships, Date.now(), readAt),
    [graph, ships, readAt, revision],
  );
  const station = graph.nodes.find((n) => n.id === data.stationId);
  useEffect(() => {
    if (graph.provenance !== "real") return;
    const timer = setTimeout(
      () => refresh((x) => x + 1),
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
    scene.current?.update(data, paused || !!behind);
  }, [data, paused, behind, profile, reducedMotion]);
  useEffect(() => {
    if (selected === data.stationId && selected) scene.current?.go(true);
    else if (!selected) scene.current?.go(false);
  }, [selected, data.stationId, profile, reducedMotion]);
  return (
    <section className="mc-orbit" data-testid="universe-3d-real" aria-label="Orbital view">
      <canvas
        ref={canvas}
        tabIndex={0}
        aria-label="Orbit with arrow keys, zoom with plus and minus, Enter for the station, Home for the wide view"
      />
      <div className="orbit-actions">
        <button
          type="button"
          onClick={() => {
            onSelect(null);
            scene.current?.go(false);
          }}
        >
          Wide view
        </button>
        {station && (
          <button
            type="button"
            aria-pressed={selected === station.id}
            onClick={() => {
              onSelect(station.id);
              scene.current?.go(true);
            }}
          >
            {station.label} station
          </button>
        )}
        {(data.displayModel || data.trip) && (
          <button type="button" onClick={() => scene.current?.go(true, true)}>
            {data.displayModel ? "Courier model" : "Follow courier"}
          </button>
        )}
        {data.trip && !reducedMotion && !!profile.frameCap && (
          <button type="button" onClick={() => pause(!paused)}>
            {paused ? "Resume" : "Pause"}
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
        {selected && selected === station?.id && (
          <strong>
            {station.label} · {station.stateLabel}
          </strong>
        )}
        <span role="status">{data.note}</span>
        {data.trip && (
          <button type="button" onClick={() => onSelect(data.destination ?? null)}>
            Journey records
          </button>
        )}
      </div>
    </section>
  );
}
