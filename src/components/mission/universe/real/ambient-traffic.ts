import * as T from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { SHIP_STYLES } from "@/lib/mission/universe/art";
import { characterPose, RESTING_POSE, type CharacterPose } from "@/lib/mission/universe/character";
import { dockPoint, mayRoam, roamShip, shuttlePose, shuttleRoutes, shuttlesFor, type AmbientBody, type ShuttleRoute } from "@/lib/mission/universe/ambient";
import type { Vec3 } from "@/lib/mission/universe/layout";
import type { SystemMap } from "@/lib/mission/universe/real/system";
import type { ShipView } from "@/lib/mission/universe/ships";

// Ambient traffic: each AI as a little animated character (a pod in its own colour, a head with a visor, two arms and a
// thruster) roaming, Sims-style, between its nearest worlds, and small shuttles wandering along the links. Idle life only:
// no trails, no gold, nothing that could read as work, and the only words are "Idle · …" activity lines for the AIs' cards.
// Four instanced draws in all: bodies (pod and head), arms, flames and shuttles.

/** Smallest on-screen size, in CSS pixels of the view itself, so a roaming AI is easy to spot even in a small panel. */
const SHIP_MIN_PX = 22;
const SHUTTLE_MIN_PX = 2;
/** Used until the view reports its height. */
const REFERENCE_HEIGHT = 900;
const HIDDEN = new T.Matrix4().makeScale(0, 0, 0);
const UP = new T.Vector3(0, 1, 0);
const SIDE = new T.Vector3(1, 0, 0);

/**
 * The character's parts, each in character units (about one unit tall, pod centre at the origin, facing +Z). Each part is one
 * instanced draw shared by every AI; its matrix per frame carries the animation.
 */
function characterParts(big: boolean) {
  const seg = big ? 18 : 12;
  // A rounded pod, a little longer than it is wide, with a head on top (one draw: the head bobs and leans with the pod).
  const pod = new T.SphereGeometry(0.42, seg, Math.round(seg * 0.7)).scale(1, 0.86, 1.12);
  const head = new T.SphereGeometry(0.26, seg, Math.round(seg * 0.7)).translate(0, 0.5, 0.02);
  // Vertex colours, multiplied by the AI's own colour: white everywhere but a dark visor across the front of the head.
  const paint = (g: T.BufferGeometry, visor: (x: number, y: number, z: number) => boolean) => {
    const pos = g.getAttribute("position");
    const col: number[] = [];
    for (let i = 0; i < pos.count; i++) col.push(...(visor(pos.getX(i), pos.getY(i), pos.getZ(i)) ? [0.12, 0.14, 0.2] : [1, 1, 1]));
    g.setAttribute("color", new T.Float32BufferAttribute(col, 3));
    return g;
  };
  paint(pod, () => false);
  paint(head, (_x, y, z) => z > 0.12 && Math.abs(y - 0.52) < 0.1);
  const body = mergeGeometries([pod, head])!;
  pod.dispose();
  head.dispose();
  // An arm hanging from its shoulder (the pivot is the origin).
  const arm = paint(new T.CapsuleGeometry(0.075, 0.28, 3, 6).translate(0, -0.21, 0), () => false);
  // A thruster flame streaming back from the origin along -Z, one unit long at full length.
  const flame = new T.ConeGeometry(0.14, 1, 8, 1, true).rotateX(-Math.PI / 2).translate(0, 0, -0.5);
  return { body, arm, flame };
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
  const parts = characterParts(opts.big);
  const shuttleGeo = shuttleGeometry();
  const material = new T.MeshLambertMaterial({ color: 0xffffff, flatShading: true });
  // The AIs are the characters here: lit from every side so they read against the dark, never the gold of an Ask.
  const bodyMaterial = new T.MeshLambertMaterial({ color: 0xffffff, emissive: 0x3a4250, vertexColors: true });
  // A pale blue thruster: never gold, never a trail.
  const flameMaterial = new T.MeshBasicMaterial({ color: 0x9fd8ff, transparent: true, opacity: 0.7, depthWrite: false, side: T.DoubleSide });
  let pods: T.InstancedMesh | null = null, arms: T.InstancedMesh | null = null, flames: T.InstancedMesh | null = null;
  let shuttles: T.InstancedMesh | null = null;
  let map: SystemMap | null = null;
  let fleet: ShipView[] = [];
  let routes: (ShuttleRoute & { n: number })[] = [];
  let signature = "";

  // Scratch objects, so a frame allocates nothing in three.js.
  const m = new T.Matrix4(), p = new T.Vector3(), eye = new T.Vector3(), scl = new T.Vector3();
  const bx = new T.Vector3(), by = new T.Vector3(), bz = new T.Vector3();
  const base = new T.Matrix4(), local = new T.Matrix4(), part = new T.Matrix4(), rot = new T.Matrix4();

  function clear() {
    for (const mesh of [pods, arms, flames, shuttles]) if (mesh) { group.remove(mesh); mesh.dispose(); }
    pods = arms = flames = shuttles = null;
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
      const n = fleet.length;
      pods = new T.InstancedMesh(parts.body, bodyMaterial, n);
      arms = new T.InstancedMesh(parts.arm, bodyMaterial, n * 2);
      flames = new T.InstancedMesh(parts.flame, flameMaterial, n);
      const light = new T.Color(0xdfe6f0);
      fleet.forEach((v, i) => {
        const s = SHIP_STYLES[v.ship];
        // Not running: still roams (idle life), but dimmer, and its card still says it is not connected.
        const dim = v.available ? 1 : 0.75;
        pods!.setColorAt(i, c.setHex(s?.hull ?? 0x8a93a3).lerp(light, 0.15).multiplyScalar(dim));
        c.setHex(s?.accent ?? 0xc9ced6).lerp(light, 0.1).multiplyScalar(dim);
        arms!.setColorAt(i * 2, c);
        arms!.setColorAt(i * 2 + 1, c);
        for (const [mesh, k] of [[pods, i], [arms, i * 2], [arms, i * 2 + 1], [flames, i]] as const) mesh!.setMatrixAt(k, HIDDEN);
      });
      for (const mesh of [pods, arms, flames]) { mesh.frustumCulled = false; group.add(mesh); }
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

  /**
   * Place one character: upright, facing along `heading` (flattened), at least `minPx` on screen, then each part posed from
   * `cp` (bob, lean into trips, bank into turns, arms, thruster). The head rides on the pod, so `headYaw` is not drawn here.
   */
  function character(i: number, pos: Vec3, heading: Vec3, cp: CharacterPose, baseSize: number, perPx: number, groupScale: number) {
    p.set(pos.x, pos.y, pos.z).applyMatrix4(group.matrixWorld);
    const size = Math.max(baseSize, (p.distanceTo(eye) * perPx * SHIP_MIN_PX) / groupScale);
    bz.set(heading.x, 0, heading.z);
    if (bz.lengthSq() < 1e-9) bz.set(0, 0, 1);
    bz.normalize();
    bx.crossVectors(UP, bz).normalize();
    by.copy(UP);
    base.makeBasis(bx, by, bz).setPosition(pos.x, pos.y + cp.bob * size, pos.z);
    base.multiply(rot.makeRotationZ(cp.bank)).multiply(rot.makeRotationX(cp.lean)).multiply(local.makeScale(size, size, size));
    pods!.setMatrixAt(i, base);
    // Arms: a positive angle raises the arm out to its side; a negative one sweeps it back.
    const arm = (k: number, side: number, angle: number) => {
      part.copy(base).multiply(local.makeTranslation(side * 0.4, 0.12, 0));
      part.multiply(angle >= 0 ? rot.makeRotationZ(side * angle) : rot.makeRotationX(-angle));
      arms!.setMatrixAt(k, part);
    };
    arm(i * 2, -1, cp.armLeft);
    arm(i * 2 + 1, 1, cp.armRight);
    if (cp.flame > 0.01) flames!.setMatrixAt(i, part.copy(base).multiply(local.makeTranslation(0, -0.05, -0.42)).multiply(rot.makeScale(1, 1, 0.2 + 0.55 * cp.flame)));
    else flames!.setMatrixAt(i, HIDDEN);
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

    if (pods && arms && flames) {
      fleet.forEach((v, i) => {
        const home = bodies.get(v.home)!;
        // A real journey keeps its own visuals elsewhere: the ambient layer leaves it out entirely.
        if (v.status === "in_transit") {
          for (const [mesh, k] of [[pods, i], [arms, i * 2], [arms, i * 2 + 1], [flames, i]] as const) mesh!.setMatrixAt(k, HIDDEN);
          return;
        }
        const baseSize = home.radius * 0.22 * (SHIP_STYLES[v.ship]?.scale ?? 1);
        if (still || !mayRoam(v)) {
          const dock = dockPoint(home, v.ship);
          const out = { x: dock.x - home.pos.x, y: dock.y - home.pos.y, z: dock.z - home.pos.z };
          return character(i, dock, out, RESTING_POSE, baseSize, perPx, groupScale);
        }
        const roam = roamShip(v.ship, t, home, all, name);
        // How fast it is turning, for leaning into the turn.
        const next = roamShip(v.ship, t + 0.3, home, all).heading;
        const yaw = (h: Vec3) => Math.atan2(h.x, h.z);
        let turn = yaw(next) - yaw(roam.heading);
        if (turn > Math.PI) turn -= Math.PI * 2;
        if (turn < -Math.PI) turn += Math.PI * 2;
        activity.set(v.home, roam.label);
        character(i, roam.pos, roam.heading, characterPose(v.ship, roam.phase, t, turn / 0.3), baseSize, perPx, groupScale);
      });
      for (const mesh of [pods, arms, flames]) mesh.instanceMatrix.needsUpdate = true;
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
      for (const g of Object.values(parts)) g.dispose();
      shuttleGeo.dispose();
      material.dispose();
      bodyMaterial.dispose();
      flameMaterial.dispose();
      map = null;
      signature = "";
    },
  };
}
