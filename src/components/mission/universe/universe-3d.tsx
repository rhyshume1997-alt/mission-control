import { useEffect, useRef } from "react";
import type { Placement } from "@/lib/mission/universe/layout";
import type { UniverseGraph } from "@/lib/mission/universe/model";
import type { TravelPlan } from "@/lib/mission/universe/travel";
import type { Beacon, ShipView } from "@/lib/mission/universe/ships";
import { UniverseScene, type SceneStats } from "./universe-scene";

export type Universe3DProps = {
  graph: UniverseGraph; placements: Map<string, Placement>; plans: TravelPlan[]; selected: string | null; expanded: Set<string>; focus: string | null; reducedMotion: boolean; lowResource?: boolean; ships: ShipView[]; beacons: Beacon[]; closeup: string | null;
  onSelect: (id: string | null) => void; onStats?: (read: (() => SceneStats) | null) => void; onFail: (why: string) => void;
};

/** Hosts the three.js scene. Default export so it can be loaded lazily: three.js is not in the rest of Mission Control's bundle. */
export default function Universe3D(p: Universe3DProps) {
  const host = useRef<HTMLDivElement | null>(null);
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const scene = useRef<UniverseScene | null>(null);
  const latest = useRef(p);
  latest.current = p;
  useEffect(() => {
    if (!host.current || !canvas.current) return;
    let s: UniverseScene;
    try {
      s = new UniverseScene(canvas.current, host.current, { reducedMotion: p.reducedMotion, lowResource: p.lowResource, onSelect: (id) => latest.current.onSelect(id), onContextLost: () => latest.current.onFail("The 3D view lost its graphics context, so the simple map is shown.") });
    } catch (e) {
      latest.current.onFail(`3D could not start (${(e as Error).message}).`);
      return;
    }
    scene.current = s;
    latest.current.onStats?.(() => s.getStats());
    if (new URLSearchParams(window.location.search).get("stats") === "1") { const w = window as unknown as { __universeCamera?: () => unknown; __universeSnapshot?: () => string }; w.__universeCamera = () => s.cameraDebug(); w.__universeSnapshot = () => s.snapshot(); }
    s.setGraph(latest.current.graph, latest.current.placements);
    s.setExpanded(latest.current.expanded);
    s.setPlans(latest.current.plans);
    s.setShips(latest.current.ships);
    s.setBeacons(latest.current.beacons);
    if (latest.current.closeup) s.enterCloseup(latest.current.closeup);
    return () => {
      // Drop every reference the page holds to this scene, so nothing keeps it alive after unmount.
      const w = window as unknown as { __universeCamera?: unknown; __universeSnapshot?: unknown; __universeStats?: unknown };
      delete w.__universeCamera; delete w.__universeSnapshot; delete w.__universeStats;
      latest.current.onStats?.(null);
      s.dispose();
      scene.current = null;
    };
    // The scene is created once per mount; later props are applied by the effects below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => { scene.current?.setGraph(p.graph, p.placements); scene.current?.setPlans(p.plans); }, [p.graph, p.placements, p.plans]);
  useEffect(() => { scene.current?.setShips(p.ships); scene.current?.setBeacons(p.beacons); }, [p.ships, p.beacons, p.graph]);
  useEffect(() => { if (p.closeup) scene.current?.enterCloseup(p.closeup); else scene.current?.exitCloseup(); }, [p.closeup]);
  useEffect(() => { scene.current?.setExpanded(p.expanded); }, [p.expanded]);
  useEffect(() => { scene.current?.setSelected(p.selected); }, [p.selected]);
  useEffect(() => { if (!p.closeup) scene.current?.focusNode(p.focus); }, [p.focus, p.closeup]);
  return (
    <div ref={host} className="relative size-full min-h-[320px] overflow-hidden bg-[#05070f]" data-testid="universe-3d">
      <canvas ref={canvas} className="block size-full touch-none" aria-label="3D view of your systems. Use the list, search or the labels to choose a world." />
    </div>
  );
}
