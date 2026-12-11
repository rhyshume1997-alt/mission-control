import { useEffect, useRef } from "react";
import type { Placement } from "@/lib/mission/universe/layout";
import type { UniverseGraph } from "@/lib/mission/universe/model";
import type { TravelPlan } from "@/lib/mission/universe/travel";
import type { Beacon, ShipView } from "@/lib/mission/universe/ships";
import type { Profile } from "@/lib/mission/universe/real/profiles";
import type { SceneStats } from "./universe-scene";
import { RealScene } from "./real/real-scene";

export type Universe3DRealProps = {
  graph: UniverseGraph; placements: Map<string, Placement>; plans: TravelPlan[]; selected: string | null; expanded: Set<string>; focus: string | null; reducedMotion: boolean; profile: Profile; ships: ShipView[]; beacons: Beacon[]; closeup: string | null; showStats: boolean; behind?: null | "side" | "full";
  onSelect: (id: string | null) => void; onStats?: (read: (() => SceneStats) | null) => void; onFail: (why: string) => void; onNote?: (note: string | null) => void; onContextLost?: () => void;
};
type DebugWindow = { __universeCamera?: () => unknown; __universeSnapshot?: () => string; __universeReal?: unknown };

/** Hosts the realistic (beta) scene. Default export so it is loaded lazily: none of this is in the rest of Mission Control's bundle. */
export default function Universe3DReal(p: Universe3DRealProps) {
  const host = useRef<HTMLDivElement | null>(null);
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const scene = useRef<RealScene | null>(null);
  const latest = useRef(p);
  latest.current = p;
  useEffect(() => {
    if (!host.current || !canvas.current) return;
    let s: RealScene;
    try {
      s = new RealScene(canvas.current, host.current, { profile: p.profile, reducedMotion: p.reducedMotion, stats: p.showStats, onSelect: (id) => latest.current.onSelect(id), onNote: (n) => latest.current.onNote?.(n), onContextLost: () => latest.current.onContextLost?.() });
    } catch (e) {
      latest.current.onFail(`The realistic view could not start (${(e as Error).message}).`);
      return;
    }
    scene.current = s;
    latest.current.onStats?.(() => s.getStats());
    const w = window as unknown as DebugWindow;
    if (p.showStats) {
      w.__universeCamera = () => s.cameraDebug(); w.__universeSnapshot = () => s.snapshot();
      w.__universeReal = { state: () => s.debugState(), stats: () => s.getStats(), resetStats: () => s.resetStats(), focus: (id: string | null, instant?: boolean) => s.focusNode(id, instant), skip: () => s.skip(), inspectShip: () => s.inspectShip(), fly: () => s.flyAroundStation(), context: (a: "lose" | "restore") => s.debugContext(a), shipRecord: (m: "restore" | "removed" | "stale" | "interrupted") => s.debugShipRecord(m), hidden: () => s.debugRunning(), lockScale: (v: number) => s.debugLockScale(v), journeyGap: (m: "return" | "hold") => s.debugJourneyGap(m) };
    }
    s.setBehind(latest.current.behind ?? null);
    s.setGraph(latest.current.graph, latest.current.placements);
    s.setShips(latest.current.ships);
    s.setPlans(latest.current.plans);
    return () => {
      delete w.__universeCamera; delete w.__universeSnapshot; delete w.__universeReal;
      (window as unknown as { __universeStats?: unknown }).__universeStats = undefined;
      latest.current.onStats?.(null);
      s.dispose();
      scene.current = null;
    };
    // The scene is created once per mount (the page remounts it, by key, when the rendering profile changes).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => { scene.current?.setGraph(p.graph, p.placements); scene.current?.setPlans(p.plans); }, [p.graph, p.placements, p.plans]);
  useEffect(() => { scene.current?.setShips(p.ships); }, [p.ships, p.graph]);
  useEffect(() => { if (p.closeup) scene.current?.enterCloseup(p.closeup); else scene.current?.exitCloseup(); }, [p.closeup]);
  useEffect(() => { scene.current?.setSelected(p.selected); }, [p.selected]);
  useEffect(() => { scene.current?.setBehind(p.behind ?? null); }, [p.behind]);
  useEffect(() => { if (!p.closeup) scene.current?.focusNode(p.focus); }, [p.focus, p.closeup]);
  return (
    <div ref={host} className="relative size-full min-h-[320px] overflow-hidden bg-[#02030a]" data-testid="universe-3d-real">
      <canvas ref={canvas} className="block size-full touch-none" />
    </div>
  );
}
