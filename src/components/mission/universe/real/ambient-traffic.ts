import * as T from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { SHIP_STYLES } from "@/lib/mission/universe/art";
import { dockPoint, mayRoam, roamShip, shuttlePose, shuttleRoutes, shuttlesFor, type AmbientBody, type ShuttleRoute } from "@/lib/mission/universe/ambient";
import type { Vec3 } from "@/lib/mission/universe/layout";
import type { SystemMap } from "@/lib/mission/universe/real/system";
import type { ShipView } from "@/lib/mission/universe/ships";

// Ambient traffic: each AI's ship roaming, Sims-style, between its nearest worlds, and small shuttles wandering along the
// links. Idle life only: no trails, no glow, nothing that could read as work, and the only words are "Idle · …" activity
// lines for the AIs' cards. Two instanced draws in all.

/** Smallest on-screen size, in CSS pixels of the view itself, so a roaming AI is easy to spot even in a small panel. */
const SHIP_MIN_PX = 16;
const SHUTTLE_MIN_PX = 2;
/** Used until the view reports its height. */
const REFERENCE_HEIGHT = 900;
const HIDDEN = new T.Matrix4().makeScale(0, 0, 0);
const UP = new T.Vector3(0, 1, 0);
const SIDE = new T.Vector3(1, 0, 0);

/** A small arrow-headed ship, nose along +Z, about one unit long. */
function shipGeometry(big: boolean) {
  const seg = big ? 10 : 8;
  const hull = new T.ConeGeometry(0.2, 1, seg).rotateX(Math.PI / 2);
  const wings = new T.BoxGeometry(0.95, 0.04, 0.32).translate(0, -0.02, -0.18);
  const fin = new T.BoxGeometry(0.04, 0.22, 0.26).translate(0, 0.12, -0.3);
  const engine = new T.CylinderGeometry(0.11, 0.13, 0.18, seg / 2 + 2).rotateX(Math.PI / 2).translate(0, 0, -0.56);
  const merged = mergeGeometries([hull, wings, fin, engine])!;
  for (const g of [hull, wings, fin, engine]) g.dispose();
  return merged;
}

/** A stubby shuttle: a box body with a blunt nose, along +Z. */
function shuttleGeometry() {
  const body = new T.BoxGeometry(0.5, 0.32, 0.8).translate(0, 0, -0.1);
  const nose = new T.ConeGeometry(0.24, 0.3, 6).rotateX(Math.PI / 2).translate(0, 0, 0.45);
  const merged = mergeGeometries([body, nose])!;
  body.dispose();
  nose.dispose();
  return merged;
}

const body = (w: { id: string; radius: number; parent?: string | null }, pos: Vec3): AmbientBody => ({ id: w.id, pos, radius: w.radius, parent: w.parent });

export type Traffic = ReturnType<typeof createTraffic>;

export function createTraffic(opts: { big: boolean }) {
  const group = new T.Group();
  const shipGeo = shipGeometry(opts.big);
  const shuttleGeo = shuttleGeometry();
  const material = new T.MeshLambertMaterial({ color: 0xffffff, flatShading: true });
  // The roaming AIs are the characters here: lit from every side so they read against the dark, never the gold of an Ask.
  const shipMaterial = new T.MeshLambertMaterial({ color: 0xffffff, flatShading: true, emissive: 0x3a4250 });
  let ships: T.InstancedMesh | null = null;
  let shuttles: T.InstancedMesh | null = null;
  let map: SystemMap | null = null;
  let fleet: ShipView[] = [];
  let routes: (ShuttleRoute & { n: number })[] = [];
  let signature = "";

  // Scratch objects, so a frame allocates nothing in three.js.
  const m = new T.Matrix4(), p = new T.Vector3(), eye = new T.Vector3(), scl = new T.Vector3();
  const bx = new T.Vector3(), by = new T.Vector3(), bz = new T.Vector3();

  function clear() {
    for (const mesh of [ships, shuttles]) if (mesh) { group.remove(mesh); mesh.dispose(); }
    ships = shuttles = null;
  }

  function build(value: SystemMap, views: ShipView[]) {
    const sig = JSON.stringify([
      value.worlds.map((w) => [w.id, w.planned, w.radius, w.pos.x, w.pos.y, w.pos.z]),
      value.links.map((l) => [l.from, l.to, l.kind]),
      views.map((v) => [v.ship, v.home, v.status, v.available, v.recordId]),
    ]);
    if (sig === signature) return;
    signature = sig;
    clear();
    map = value;
    const real = new Map(value.worlds.filter((w) => !w.planned).map((w) => [w.id, w]));
    // Planned worlds have nothing docked at them yet, and no shuttle visits them.
    fleet = views.filter((v) => real.has(v.home));
    routes = shuttlesFor(shuttleRoutes(value.links).filter((r) => real.has(r.from) && real.has(r.to)));
    const c = new T.Color();
    if (fleet.length) {
      ships = new T.InstancedMesh(shipGeo, shipMaterial, fleet.length);
      fleet.forEach((v, i) => {
        const s = SHIP_STYLES[v.ship];
        // Muted hull colours, lit like the planets: never the bright, unlit gold of an Ask ship and its trail.
        c.setHex(s?.hull ?? 0x8a93a3).lerp(new T.Color(0xdfe6f0), 0.2);
        // Not running: still roams (idle life), but dimmer, and its card still says it is not connected.
        if (!v.available) c.multiplyScalar(0.75);
        ships!.setColorAt(i, c);
        ships!.setMatrixAt(i, HIDDEN);
      });
      ships.frustumCulled = false;
      group.add(ships);
    }
    if (routes.length) {
      shuttles = new T.InstancedMesh(shuttleGeo, material, routes.length);
      c.setHex(0xc9ced6);
      routes.forEach((_, i) => { shuttles!.setColorAt(i, c); shuttles!.setMatrixAt(i, HIDDEN); });
      shuttles.frustumCulled = false;
      group.add(shuttles);
    }
  }

  /** World-units-per-pixel factor for this camera at unit distance. */
  function pixel(camera: T.Camera, height: number) {
    const fov = camera instanceof T.PerspectiveCamera ? camera.fov : 42;
    return (2 * Math.tan((fov * Math.PI) / 360)) / (height > 0 ? height : REFERENCE_HEIGHT);
  }

  /** Write one pose: position in system units, nose along `heading`, size at least `minPx` on screen. */
  function pose(mesh: T.InstancedMesh, i: number, pos: Vec3, heading: Vec3, base: number, minPx: number, perPx: number, groupScale: number) {
    p.set(pos.x, pos.y, pos.z).applyMatrix4(group.matrixWorld);
    const floor = (p.distanceTo(eye) * perPx * minPx) / groupScale;
    const size = Math.max(base, floor);
    bz.set(heading.x, heading.y, heading.z).normalize();
    if (bz.lengthSq() < 1e-12) bz.set(0, 0, 1);
    // Guard against a heading straight up or down, where world-up gives no side vector.
    bx.crossVectors(Math.abs(bz.y) > 0.999 ? SIDE : UP, bz).normalize();
    by.crossVectors(bz, bx);
    m.makeBasis(bx, by, bz).scale(scl.setScalar(size)).setPosition(pos.x, pos.y, pos.z);
    mesh.setMatrixAt(i, m);
  }

  /** Each roaming AI's idle activity this frame, by its home world: "Idle · visiting Jellyfin" and the like. */
  const activity = new Map<string, string>();

  function frame(t: number, positions: Map<string, Vec3>, camera: T.Camera, still: boolean, height = REFERENCE_HEIGHT): ReadonlyMap<string, string> {
    activity.clear();
    if (!map) return activity;
    const names = new Map(map.worlds.map((w) => [w.id, w.label]));
    const name = (id: string) => names.get(id) ?? id;
    group.updateWorldMatrix(true, false);
    eye.setFromMatrixPosition(camera.matrixWorld);
    const groupScale = Math.max(1e-9, group.matrixWorld.getMaxScaleOnAxis());
    const perPx = pixel(camera, height);
    // Shuttles keep their old reference size: only the AIs' ships are characters.
    const shuttlePerPx = pixel(camera, REFERENCE_HEIGHT);
    const bodies = new Map<string, AmbientBody>();
    for (const w of map.worlds) if (!w.planned) bodies.set(w.id, body(w, positions.get(w.id) ?? w.pos));
    const all = [...bodies.values()];

    if (ships) {
      fleet.forEach((v, i) => {
        const home = bodies.get(v.home)!;
        // A real journey keeps its own visuals elsewhere: the ambient layer leaves it out entirely.
        if (v.status === "in_transit") return ships!.setMatrixAt(i, HIDDEN);
        const base = home.radius * 0.16 * (SHIP_STYLES[v.ship]?.scale ?? 1);
        if (still || !mayRoam(v)) {
          const dock = dockPoint(home, v.ship);
          const out = { x: dock.x - home.pos.x, y: dock.y - home.pos.y, z: dock.z - home.pos.z };
          return pose(ships!, i, dock, out, base, SHIP_MIN_PX, perPx, groupScale);
        }
        const roam = roamShip(v.ship, t, home, all, name);
        activity.set(v.home, roam.label);
        pose(ships!, i, roam.pos, roam.heading, base, SHIP_MIN_PX, perPx, groupScale);
      });
      ships.instanceMatrix.needsUpdate = true;
    }

    if (shuttles) {
      routes.forEach((r, i) => {
        const a = bodies.get(r.from), b = bodies.get(r.to);
        const s = !still && a && b ? shuttlePose(r, a, b, t) : null;
        if (!s || !s.visible) return shuttles!.setMatrixAt(i, HIDDEN);
        pose(shuttles!, i, s.pos, s.heading, Math.min(a!.radius, b!.radius) * 0.06, SHUTTLE_MIN_PX, shuttlePerPx, groupScale);
      });
      shuttles.instanceMatrix.needsUpdate = true;
    }
    return activity;
  }

  return {
    /** Lives inside system-view's `group`, so it is in system units and follows the floating origin. */
    group,
    build,
    frame,
    dispose() {
      clear();
      shipGeo.dispose();
      shuttleGeo.dispose();
      material.dispose();
      shipMaterial.dispose();
      map = null;
      signature = "";
    },
  };
}
