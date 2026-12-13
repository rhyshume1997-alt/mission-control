import type { UniverseFacts, UniverseGraph } from "../../../../lib/mission/universe/model.ts";
import type { ShipView } from "../../../../lib/mission/universe/ships.ts";
import {
  applyGapHold,
  gapCopy,
  journeyGap,
  shipJourney,
} from "../../../../lib/mission/universe/real/slice.ts";
import {
  initialMotion,
  makePath,
  poseAt,
  stepMotion,
} from "../../../../lib/mission/universe/real/ship-motion.ts";

export function recordedJourneys(graph: UniverseGraph, ships: ShipView[]) {
  if (graph.fixture || graph.simulated || graph.provenance !== "real") return [];
  const visible = new Set(graph.nodes.map((n) => n.id));
  return ships.filter(
    (v) =>
      !v.demo &&
      shipJourney(v).active &&
      visible.has(v.home) &&
      visible.has(v.at) &&
      graph.statuses.some(
        (s) => s.id === v.ship && s.presence === "live" && s.taskId === v.recordId,
      ),
  );
}

export const lifetime = 25_000;
export function readingTime(facts: UniverseFacts) {
  return Math.min(facts.now, facts.office?.at ?? 0, facts.overview?.at ?? 0);
}

export function orbitalSlice(
  graph: UniverseGraph,
  ships: ShipView[],
  now: number,
  at = graph.at,
  focus?: string | null,
) {
  const stale =
    graph.provenance === "real" && (now < at || !Number.isFinite(at) || now - at >= lifetime);
  const trips = stale ? [] : recordedJourneys(graph, ships);
  const world = graph.nodes.find((n) => n.id === focus);
  const trip = trips.find((v) => v.ship === "claude" && (!world || world.id === v.home));
  const station =
    world ??
    graph.nodes.find((n) => n.id === (trip?.home ?? "agent:claude")) ??
    graph.nodes.find((n) => n.id === "agent:ozo");
  const destination = trip && graph.nodes.find((n) => n.id === trip.at);
  // Only public labels and the selected, verified journey cross the GPU boundary.
  const displayModel = graph.fixture && station?.id === "agent:claude";
  const note = stale
    ? "Reading expired · waiting for an update"
    : displayModel
      ? "Courier model · demonstration only, no live traffic"
      : graph.fixture || (graph.simulated && graph.provenance !== "unknown")
        ? "Demonstration · no live traffic"
        : graph.provenance !== "real" || !graph.statuses.length
          ? "No verified journey data"
          : trip
            ? station?.label + " → " + destination?.label + " · position does not show progress"
            : "Quiet orbit · no verified journey here";
  return {
    trip,
    displayModel,
    stationId: station?.id,
    style: station?.style,
    expires: at + lifetime,
    label: station?.label,
    destination: destination?.id,
    note,
  };
}
export type OrbitData = ReturnType<typeof orbitalSlice>;

// Model units are 1/100 of a globe radius. The entire path stays above the surface.
export const berth = { x: 109, y: 38, z: 73 };
export const path = makePath(berth, { x: -12, y: -29, z: 106 }, -0.38, 0.07);
export class Flight {
  private motion = initialMotion();
  private shipView?: ShipView;
  private ship = false;
  private still = false;
  title = "";
  update(v: ShipView | undefined, still: boolean) {
    this.still = still;
    if (
      v?.recordId !== this.shipView?.recordId ||
      v?.at !== this.shipView?.at ||
      v?.ship !== this.shipView?.ship
    ) {
      if (v) this.motion = initialMotion();
    }
    this.shipView = v;
    const gk = this.gap();
    if (gk) {
      const copy = gapCopy(gk, v?.reason ?? "");
      this.title = copy.title;
    } else if (v) {
      const j = shipJourney(v);
      this.title = v.label + " · " + j.why + (j.demo ? " (demonstration)" : "");
    }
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
    this.ship = true;
    this.motion = stepMotion(
      this.motion,
      path,
      { active: true, allowMotion: this.motionAllowed() },
      dt,
    );
  }
  private motionAllowed() {
    return !this.still;
  }
  sample(dt: number) {
    this.stepShip(dt);
    if (!this.shipView || this.shipView.demo || !shipJourney(this.shipView).active) return null;
    return {
      // Leave clearance for the station trusses and the full length of the exhaust.
      ...poseAt(path, { ...this.motion, s: 0.34 * path.length + 0.54 * this.motion.s }),
      docking: this.motion.phase === "docking",
      thrusting: dt > 0 && !this.still && this.motion.thrusting,
    };
  }
}

// Only a filtered journey can advance the cloud clock, even on camera frames.
export function cloudDrift(previous: number, moving: boolean, dtMs: number) {
  return moving ? (previous + dtMs * 0.00000048) % 1 : previous;
}
