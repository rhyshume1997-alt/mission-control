import { useEffect, useRef, type MutableRefObject } from "react";
import type { TwinComponentId, TwinState } from "@/lib/mission/energy/twin";
import { TwinScene } from "./twin-scene";

export default function Twin3D(p: { state: TwinState; selected: TwinComponentId | null; reducedMotion: boolean; onSelect: (id: TwinComponentId | null) => void; onFail: (why: string) => void; sceneRef: MutableRefObject<TwinScene | null> }) {
  const host = useRef<HTMLDivElement | null>(null);
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const latest = useRef(p);
  latest.current = p;
  useEffect(() => {
    if (!host.current || !canvas.current) return;
    let s: TwinScene;
    try {
      s = new TwinScene(canvas.current, host.current, { reducedMotion: p.reducedMotion, onSelect: (id) => latest.current.onSelect(id), onFail: (why) => latest.current.onFail(why) });
    } catch (e) {
      latest.current.onFail(`3D could not start (${(e as Error).message}).`);
      return;
    }
    p.sceneRef.current = s;
    (window as unknown as { __twinDebug?: () => unknown }).__twinDebug = () => s.debug();
    s.setState(latest.current.state);
    s.setSelected(latest.current.selected);
    return () => { delete (window as unknown as { __twinDebug?: unknown }).__twinDebug; s.dispose(); p.sceneRef.current = null; };
    // Created once per mount; later props are applied by the effects below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => { p.sceneRef.current?.setState(p.state); }, [p.state, p.sceneRef]);
  useEffect(() => { p.sceneRef.current?.setSelected(p.selected); }, [p.selected, p.sceneRef]);
  return (
    <div ref={host} className="relative h-[420px] w-full overflow-hidden" data-testid="twin-3d">
      <canvas ref={canvas} className="block size-full touch-none" aria-label="3D illustrative model of a house with solar panels, a meter, an EV charger, a car, a server, a workstation and a router. Use the parts list to choose a part." />
    </div>
  );
}
