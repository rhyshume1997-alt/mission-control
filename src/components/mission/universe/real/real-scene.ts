import type { UniverseGraph } from "../../../../lib/mission/universe/model.ts";
import type { ShipView } from "../../../../lib/mission/universe/ships.ts";
import { applyGapHold, gapCopy, journeyGap, shipJourney } from "../../../../lib/mission/universe/real/slice.ts";
import { initialMotion, makePath, pathPosition, stepMotion } from "../../../../lib/mission/universe/real/ship-motion.ts";

export type Point = { x: number; z: number };
export function recordedJourneys(graph: UniverseGraph, ships: ShipView[]) {
  if (graph.provenance !== "real") return [];
  const visible = new Set(graph.nodes.map(n => n.id));
  return ships.filter(v => !v.demo && shipJourney(v).active && visible.has(v.home) && visible.has(v.at));
}

// A track has no reference to the host or task controls. Position is illustrative.
export class Track {
  private motion = initialMotion();
  private shipView?: ShipView;
  private ship: HTMLElement;
  private path: ReturnType<typeof makePath>;
  private frame = 0;
  private last = 0;
  private visible = false;
  private cap = 0;
  private media = window.matchMedia("(prefers-reduced-motion: reduce)");
  private observer = new IntersectionObserver(([entry]) => {
    this.visible = !!entry?.isIntersecting;
    this.refresh();
  });

  constructor(element: HTMLElement, start: Point, end: Point) {
    this.ship = element;
    this.path = makePath({ ...start, y: 0 }, { ...end, y: 0 }, 0.14, 0);
    this.observer.observe(element);
    document.addEventListener("visibilitychange", this.refresh);
    this.media.addEventListener("change", this.refresh);
  }

  update(v: ShipView | undefined, cap: number) {
    this.cap = cap;
    this.shipView = v;
    const gk = this.gap();
    if (gk) {
      const copy = gapCopy(gk, v?.reason ?? "");
      this.ship.title = copy.title;
    } else if (v) {
      const j = shipJourney(v);
      this.ship.title = v.label + " · " + j.why + (j.demo ? " (demonstration)" : "");
    }
    this.refresh();
  }

  private gap() {
    return journeyGap(this.shipView ?? undefined, this.motion.s, !!this.ship);
  }

  private stepShip(dt: number) {
    const gap = this.gap();
    if (gap) {
      this.motion = applyGapHold(this.motion);
      return; // the ship stays exactly where it was last drawn
    }
    if (!this.shipView || this.shipView.demo || !shipJourney(this.shipView).active) return;
    this.motion = stepMotion(this.motion, this.path, { active: true, allowMotion: this.motionAllowed() }, dt);
    // Keep the marker between the endpoints. Only a record can establish arrival.
    const t = Math.min(0.78, 0.22 + this.motion.s / this.path.length * 0.56);
    const p = pathPosition(this.path, t * this.path.length);
    this.ship.style.left = p.x + "%";
    this.ship.style.top = p.z + "%";
    this.ship.style.filter = "drop-shadow(0 0 " + (4 + 3 * Math.sin(this.motion.s)) + "px #8bdcff)";
  }

  private motionAllowed() { return this.cap > 0 && !this.media.matches; }
  private tick = (now: number) => {
    const elapsed = now - this.last;
    if (elapsed >= 1000 / this.cap) {
      this.last = now;
      this.stepShip(elapsed / 1000);
    }
    if (this.motion.s < this.path.length * 0.99) this.frame = requestAnimationFrame(this.tick);
  };
  private refresh = () => {
    cancelAnimationFrame(this.frame);
    this.stepShip(0);
    if (this.visible && !document.hidden && this.motionAllowed() && this.shipView && !this.shipView.demo && shipJourney(this.shipView).active) {
      this.last = performance.now();
      this.frame = requestAnimationFrame(this.tick);
    }
  };
  dispose() {
    cancelAnimationFrame(this.frame);
    this.observer.disconnect();
    document.removeEventListener("visibilitychange", this.refresh);
    this.media.removeEventListener("change", this.refresh);
  }
}
