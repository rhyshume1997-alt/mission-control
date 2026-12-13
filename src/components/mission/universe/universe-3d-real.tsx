import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { UniverseGraph, UniverseNode } from "@/lib/mission/universe/model";
import type { ShipView } from "@/lib/mission/universe/ships";
import type { Profile } from "@/lib/mission/universe/real/profiles";
import { recordedJourneys, Track, type Point } from "./real/real-scene";
import "./real/observatory.css";

type Props = {
  graph: UniverseGraph; selected: string | null; focus: string | null; closeup: string | null;
  reducedMotion: boolean; profile: Profile; ships: ShipView[]; behind?: null | "side" | "full";
  onSelect: (id: string | null) => void;
};
const positions = [
  [49, 44, 21], [17, 29, 18], [74, 23, 13], [83, 69, 19], [29, 72, 14],
  [37, 16, 9], [10, 60, 9], [57, 76, 11], [91, 38, 8],
].map(([x, z, size]) => ({ x: x!, z: z!, size: size! }));

function windowLimit(profile: Profile) { return profile.id === "cinematic" || profile.id === "high" ? 60 : 30; }

function sprite(index: number) {
  return { backgroundPosition: (index % 3) * 50 + "% " + Math.floor(index / 3) * 50 + "%" };
}

function Courier({ view, a, b, cap }: { view: ShipView; a: Point; b: Point; cap: number }) {
  const icon = useRef<HTMLSpanElement>(null);
  const track = useRef<Track | null>(null);
  useLayoutEffect(() => {
    const t = new Track(icon.current!, a, b);
    track.current = t;
    return () => { t.update(undefined, 0); t.dispose(); };
  }, [a, b]);
  useLayoutEffect(() => { track.current?.update(view, cap); }, [view, cap, a, b]);
  return <span ref={icon} role="img" aria-label={view.label + " · " + view.reason} className="mc-orbital-sprite mc-courier"
    style={{ ...sprite(8), transform: "translate(-50%, -50%) rotate(" + (Math.atan2(b.z-a.z, b.x-a.x) + Math.PI/5) + "rad)" }} />;
}

export default function Universe3DReal({ graph, ships, selected, focus, closeup, reducedMotion, profile, behind, onSelect }: Props) {
  const active = recordedJourneys(graph, ships);
  const byId = new Map(graph.nodes.map(n => [n.id, n]));
  const groups: UniverseNode[][] = [];
  const seen = new Set<string>();
  // Keep each recorded route together, even when its destination belongs to a different group.
  function add(ids: string[]) {
    let group = groups.at(-1);
    if (!group || group.length + ids.filter(id => !group?.some(n => n.id === id)).length > positions.length) {
      group = [];
      groups.push(group);
    }
    for (const id of ids) {
      const node = byId.get(id);
      if (node && !group.some(n => n.id === id)) { group.push(node); seen.add(id); }
    }
  }
  for (const v of active) add([v.home, v.at]);
  for (const n of graph.nodes) if (!seen.has(n.id)) add([n.id]);

  const [page, setPage] = useState(0);
  const target = groups.findIndex(g => g.some(n => n.id === focus));
  useEffect(() => { if (target >= 0) setPage(target); }, [focus, target]);
  const index = Math.max(0, Math.min(page, groups.length - 1));
  const detail = closeup && byId.get(closeup);
  const nodes = detail ? [detail] : groups[index] ?? [];
  const coords = new Map(nodes.map((n, i) => [n.id, positions[i]!]));
  const routes = active.filter(v => coords.has(v.home) && coords.has(v.at));
  const cap = reducedMotion || behind ? 0 : Math.min(windowLimit(profile), profile.frameCap ?? 0);
  const quiet = graph.provenance === "real" ? "No journeys are recorded at present." :
    graph.provenance === "unknown" ? "Journey records are unavailable." : "Demonstration only. No real journeys are shown.";

  return <div className="mc-observatory" data-testid="universe-3d-real">
    <div className="mc-orbits">
      <svg aria-hidden="true" viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 size-full">
        {routes.map(v => {
          const a = coords.get(v.home)!, b = coords.get(v.at)!;
          const x = (a.x+b.x)/2 - (b.z-a.z)*0.14, y = (a.z+b.z)/2 + (b.x-a.x)*0.14;
          return <path key={v.ship} d={`M${a.x} ${a.z} Q${x} ${y} ${b.x} ${b.z}`} stroke="#9edcff" opacity=".75" strokeWidth="1.4" vectorEffect="non-scaling-stroke" fill="none" />;
        })}
      </svg>
      {nodes.map((n, i) => {
        const p = positions[i]!;
        const art = n.id === "agent:ozo" ? 7 : n.kind === "moon" ? 0 : n.kind === "station" ? 2 : graph.nodes.indexOf(n) % 7;
        return <button type="button" className="mc-world" key={n.id} onClick={() => onSelect(n.id)}
          aria-pressed={selected === n.id} title={n.label + " · " + n.stateLabel}
          style={{ left: p.x+"%", top:p.z+"%", width: (detail ? 52 : p.size * 1.35)+"cqmin" }}>
          <span className="mc-orbital-sprite" style={{ ...sprite(art), filter: n.id === "agent:sys" ? "hue-rotate(165deg)" : undefined, opacity: n.backing === "planned" ? 0.57 : 1 }} />
          <span className="mc-world-label">{n.label}{n.backing === "planned" && <small>Planned</small>}</span>
        </button>;
      })}
      {routes.map(v => <Courier key={[v.ship, v.recordId, v.home, v.at].join("/")} view={v} a={coords.get(v.home)!} b={coords.get(v.at)!} cap={cap} />)}
    </div>
    <div className="mc-sky-footer">
      <p role="status">{active.length ? `${active.length} recorded journey${active.length === 1 ? "" : "s"}. Position does not show progress.` : quiet}</p>
      {!detail && groups.length > 1 && <div>
        <button type="button" aria-label="Previous group of worlds" onClick={() => setPage((index+groups.length-1)%groups.length)}>‹</button>
        {index+1} / {groups.length}
        <button type="button" aria-label="Next group of worlds" onClick={() => setPage((index+1)%groups.length)}>›</button>
      </div>}
    </div>
  </div>;
}
