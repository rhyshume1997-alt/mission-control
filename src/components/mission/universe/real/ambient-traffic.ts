import * as T from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { SHIP_STYLES } from "@/lib/mission/universe/art";
import { aboard, characterPose, crewClip, crewFrame, RESTING_POSE, type CharacterPose } from "@/lib/mission/universe/character";
import { dockPoint, mayRoam, roamShip, shuttlePose, shuttleRoutes, shuttlesFor, type AmbientBody, type ShuttleRoute } from "@/lib/mission/universe/ambient";
import type { Vec3 } from "@/lib/mission/universe/layout";
import type { SystemMap } from "@/lib/mission/universe/real/system";
import type { ShipView } from "@/lib/mission/universe/ships";
import { loadCrewSheet, type CrewSheet, type SheetClip } from "./crew-sheet";
import { fleetMaterial, loadFleet, type Fleet } from "./ship-fleet";

// Ambient traffic: each AI as its own animated character, the same art as the office and the desktop companion, riding its
// own ship (the classic view's models) Sims-style between its nearest worlds: standing on deck as it flies, celebrating
// aboard when it visits, idling on deck at home, and hopping off to potter round home while the ship waits at its dock.
// Small shuttles wander along the links. Idle life only: no trails, no gold, no working clip, and the only words are
// "Idle · …" activity lines for the AIs' cards. All the characters are one instanced draw (a camera-facing card each,
// reading its frame from one shared sheet) and all the ships one more; an AI with neither art loaded is a plain pod.

/** Smallest on-screen height of a character, in CSS pixels of the view, so a roaming AI is easy to spot. */
const CREW_MIN_PX = 48;
/** A ship's length against its character's height. */
const SHIP_LENGTH = 1.5;
/** How far above its feet a character's card is centred, in character heights (the frames leave a little room below). */
const FEET = 0.42;
/** The plain pod's smallest size (a fallback only). */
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
function podGeometry(big: boolean) {
  const seg = big ? 18 : 12;
  // A rounded pod, a little longer than it is wide, with a head on top.
  const pod = new T.SphereGeometry(0.42, seg, Math.round(seg * 0.7)).scale(1, 0.86, 1.12);
  const head = new T.SphereGeometry(0.26, seg, Math.round(seg * 0.7)).translate(0, 0.5, 0.02);
  const body = mergeGeometries([pod, head])!;
  pod.dispose();
  head.dispose();
  return body;
}

/**
 * A camera-facing card per character, one instanced draw. Each instance carries its frame's rectangle in the shared sheet
 * (a negative width mirrors it) and a shade (dimmer when the AI is not running). Pixels below half opacity are dropped, so
 * the cards sort by depth like solid things and never show a box.
 */
function crewMaterial(texture: T.Texture) {
  return new T.ShaderMaterial({
    uniforms: { map: { value: texture } },
    vertexShader: `
      attribute vec4 cell;
      attribute float shade;
      varying vec2 vUv;
      varying float vShade;
      void main() {
        vec4 centre = modelViewMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
        float size = length((modelViewMatrix * instanceMatrix * vec4(1.0, 0.0, 0.0, 0.0)).xyz);
        centre.xy += position.xy * size;
        gl_Position = projectionMatrix * centre;
        vUv = cell.xy + uv * cell.zw;
        vShade = shade;
      }`,
    fragmentShader: `
      uniform sampler2D map;
      varying vec2 vUv;
      varying float vShade;
      void main() {
        vec4 c = texture2D(map, vUv);
        if (c.a < 0.5) discard;
        gl_FragColor = vec4(c.rgb * vShade, 1.0);
        #include <colorspace_fragment>
      }`,
  });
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
  const podGeo = podGeometry(opts.big);
  const shuttleGeo = shuttleGeometry();
  const material = new T.MeshLambertMaterial({ color: 0xffffff, flatShading: true });
  // The plain pods: lit from every side so they read against the dark, never the gold of an Ask.
  const bodyMaterial = new T.MeshLambertMaterial({ color: 0xffffff, emissive: 0x3a4250 });
  let pods: T.InstancedMesh | null = null, crew: T.InstancedMesh | null = null;
  let crewMat: T.ShaderMaterial | null = null;
  let sheet: CrewSheet | null = null;
  let disposed = false;
  /** Per fleet index: its slot in the character draw, or in the pod draw (-1 where it is in the other). */
  let crewSlot: number[] = [], podSlot: number[] = [];
  let last: [SystemMap, ShipView[]] | null = null;
  let fleetArt: Fleet | null = null;
  let ships: T.Mesh | null = null;
  let shipMat: T.ShaderMaterial | null = null;
  // The ships load once too; when they arrive the fleet is rebuilt with each AI aboard its own.
  void loadFleet(Object.keys(SHIP_STYLES), opts.big ? 0 : 1).then((f) => {
    if (disposed) { f?.geometry.dispose(); return; }
    fleetArt = f;
    if (f && last) { signature = ""; build(...last); }
  });
  // The art loads once; when it arrives the fleet is rebuilt with characters in place of pods.
  void loadCrewSheet(Object.keys(SHIP_STYLES)).then((s) => {
    if (disposed) { s?.texture.dispose(); return; }
    sheet = s;
    if (s && last) { signature = ""; build(...last); }
  });
  let shuttles: T.InstancedMesh | null = null;
  let map: SystemMap | null = null;
  let fleet: ShipView[] = [];
  let routes: (ShuttleRoute & { n: number })[] = [];
  let signature = "";

  // Scratch objects, so a frame allocates nothing in three.js.
  const m = new T.Matrix4(), p = new T.Vector3(), eye = new T.Vector3(), scl = new T.Vector3();
  const bx = new T.Vector3(), by = new T.Vector3(), bz = new T.Vector3();
  const base = new T.Matrix4(), local = new T.Matrix4(), rot = new T.Matrix4();
  const ndcA = new T.Vector3(), ndcB = new T.Vector3();

  function clear() {
    for (const mesh of [pods, crew, shuttles]) if (mesh) { group.remove(mesh); mesh.dispose(); }
    crew?.geometry.dispose();
    crewMat?.dispose();
    if (ships) group.remove(ships);
    shipMat?.dispose();
    pods = crew = shuttles = null;
    crewMat = null;
    ships = null;
    shipMat = null;
  }

  function build(value: SystemMap, views: ShipView[]) {
    const sig = JSON.stringify([
      value.worlds.map((w) => [w.id, w.planned, w.radius, w.pos.x, w.pos.y, w.pos.z]),
      value.links.map((l) => [l.from, l.to, l.kind]),
      views.map((v) => [v.ship, v.home, v.status, v.available, v.recordId]),
    ]);
    last = [value, views];
    if (sig === signature) return;
    signature = sig;
    clear();
    map = value;
    const real = new Map(value.worlds.filter((w) => !w.planned).map((w) => [w.id, w]));
    // Planned worlds have nothing docked at them yet, and no shuttle visits them.
    fleet = views.filter((v) => real.has(v.home));
    routes = shuttlesFor(shuttleRoutes(value.links).filter((r) => real.has(r.from) && real.has(r.to)));
    const c = new T.Color();
    // Characters for the AIs with art, plain pods for any without (and for everyone until the art has loaded).
    let nCrew = 0, nPod = 0;
    crewSlot = fleet.map((v) => (sheet?.clips.get(v.ship)?.walk ? nCrew++ : -1));
    // A pod only for an AI with neither a character nor a ship (Codex has a ship but no character: it flies its ship empty).
    podSlot = fleet.map((v, i) => (crewSlot[i]! < 0 && !fleetArt?.index.has(v.ship) ? nPod++ : -1));
    if (fleetArt && fleet.some((v) => fleetArt!.index.has(v.ship))) {
      shipMat = fleetMaterial(fleetArt.count);
      const shades = shipMat.uniforms.shades!.value as number[];
      for (const v of fleet) { const k = fleetArt.index.get(v.ship); if (k !== undefined) shades[k] = v.available ? 1 : 0.7; }
      ships = new T.Mesh(fleetArt.geometry, shipMat);
      ships.frustumCulled = false;
      group.add(ships);
    }
    if (nCrew && sheet) {
      const plane = new T.PlaneGeometry(1, 1);
      plane.setAttribute("cell", new T.InstancedBufferAttribute(new Float32Array(nCrew * 4), 4));
      plane.setAttribute("shade", new T.InstancedBufferAttribute(new Float32Array(nCrew).fill(1), 1));
      crewMat = crewMaterial(sheet.texture);
      crew = new T.InstancedMesh(plane, crewMat, nCrew);
      const shade = plane.getAttribute("shade") as T.InstancedBufferAttribute;
      // Not running: still roams (idle life), but dimmer, and its card still says it is not connected.
      fleet.forEach((v, i) => { if (crewSlot[i]! >= 0) { shade.setX(crewSlot[i]!, v.available ? 1 : 0.7); crew!.setMatrixAt(crewSlot[i]!, HIDDEN); } });
      crew.frustumCulled = false;
      group.add(crew);
    }
    if (nPod) {
      pods = new T.InstancedMesh(podGeo, bodyMaterial, nPod);
      const light = new T.Color(0xdfe6f0);
      fleet.forEach((v, i) => {
        const k = podSlot[i]!;
        if (k < 0) return;
        pods!.setColorAt(k, c.setHex(SHIP_STYLES[v.ship]?.hull ?? 0x8a93a3).lerp(light, 0.15).multiplyScalar(v.available ? 1 : 0.75));
        pods!.setMatrixAt(k, HIDDEN);
      });
      pods.frustumCulled = false;
      group.add(pods);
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

  /** Place one plain pod: upright, facing along `heading` (flattened), bobbing, leaning and banking from `cp`. */
  function pod(k: number, pos: Vec3, heading: Vec3, cp: CharacterPose, baseSize: number, perPx: number, groupScale: number) {
    p.set(pos.x, pos.y, pos.z).applyMatrix4(group.matrixWorld);
    const size = Math.max(baseSize, (p.distanceTo(eye) * perPx * SHIP_MIN_PX) / groupScale);
    bz.set(heading.x, 0, heading.z);
    if (bz.lengthSq() < 1e-9) bz.set(0, 0, 1);
    bz.normalize();
    bx.crossVectors(UP, bz).normalize();
    by.copy(UP);
    base.makeBasis(bx, by, bz).setPosition(pos.x, pos.y + cp.bob * size, pos.z);
    base.multiply(rot.makeRotationZ(cp.bank)).multiply(rot.makeRotationX(cp.lean)).multiply(local.makeScale(size, size, size));
    pods!.setMatrixAt(k, base);
  }

  /**
   * Place one character card: centred on `pos` (bobbing), at least CREW_MIN_PX tall on screen, showing frame `frame` of
   * `clip`, mirrored when `mirror`.
   */
  /** A character's height at `pos`: `baseSize`, or CREW_MIN_PX on screen when that is bigger. */
  function crewSize(pos: Vec3, baseSize: number, perPx: number, groupScale: number) {
    p.set(pos.x, pos.y, pos.z).applyMatrix4(group.matrixWorld);
    return Math.max(baseSize, (p.distanceTo(eye) * perPx * CREW_MIN_PX) / groupScale);
  }

  function card(k: number, pos: Vec3, lift: number, clip: SheetClip, frame: number, mirror: boolean, size: number) {
    m.makeScale(size, size, size).setPosition(pos.x, pos.y + lift, pos.z);
    crew!.setMatrixAt(k, m);
    const [u, v, w, h] = clip.cells[frame] ?? clip.cells[0]!;
    (crew!.geometry.getAttribute("cell") as T.InstancedBufferAttribute).setXYZW(k, mirror ? u + w : u, v, mirror ? -w : w, h);
  }

  /** Place ship `slot`: `length` long at `pos`, level, nose along `heading` flattened, banking by `bank`. */
  function ship(slot: number, pos: Vec3, heading: Vec3, length: number, bank: number) {
    bz.set(heading.x, 0, heading.z);
    if (bz.lengthSq() < 1e-9) bz.set(0, 0, 1);
    bz.normalize();
    bx.crossVectors(UP, bz).normalize();
    base.makeBasis(bx, UP, bz).setPosition(pos.x, pos.y, pos.z);
    base.multiply(rot.makeRotationZ(bank)).multiply(local.makeScale(length, length, length));
    (shipMat!.uniforms.ships!.value as T.Matrix4[])[slot]!.copy(base);
  }

  /** True when moving from `pos` along `heading` goes right across the screen. */
  function rightward(pos: Vec3, heading: Vec3, camera: T.Camera): boolean {
    ndcA.set(pos.x, pos.y, pos.z).applyMatrix4(group.matrixWorld).project(camera);
    ndcB.set(pos.x + heading.x, pos.y + heading.y, pos.z + heading.z).applyMatrix4(group.matrixWorld).project(camera);
    return ndcB.x >= ndcA.x;
  }

  /** Each roaming AI's idle activity this frame, by its home world: "Idle · visiting Jellyfin" and the like. */
  const activity = new Map<string, string>();
  /** Where each AI's character (or pod) was drawn last frame, in system units, for tapping a roaming one. */
  const spots: { character: string; pos: Vec3; size: number }[] = [];

  function frame(t: number, positions: Map<string, Vec3>, camera: T.Camera, still: boolean, height = REFERENCE_HEIGHT): ReadonlyMap<string, string> {
    activity.clear();
    spots.length = 0;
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

    const shipMats = shipMat ? (shipMat.uniforms.ships!.value as T.Matrix4[]) : [];
    for (const sm of shipMats) sm.copy(HIDDEN);
    if (pods || crew || ships) {
      fleet.forEach((v, i) => {
        const home = bodies.get(v.home)!;
        const ck = crewSlot[i]!, pk = podSlot[i]!;
        const clips = ck >= 0 ? sheet?.clips.get(v.ship) : undefined;
        const slot = ships ? fleetArt?.index.get(v.ship) : undefined;
        // A real journey keeps its own visuals elsewhere: the ambient layer leaves it out entirely (its ship stays hidden).
        if (v.status === "in_transit") {
          if (ck >= 0) crew!.setMatrixAt(ck, HIDDEN);
          if (pk >= 0) pods!.setMatrixAt(pk, HIDDEN);
          return;
        }
        const scale = SHIP_STYLES[v.ship]?.scale ?? 1;
        const roaming = !still && mayRoam(v);
        const roam = roaming ? roamShip(v.ship, t, home, all, name) : null;
        if (roam) activity.set(v.home, roam.label);
        const dock = dockPoint(home, v.ship);
        const pos = roam?.pos ?? dock;
        const outward = { x: dock.x - home.pos.x, y: 0, z: dock.z - home.pos.z };
        const heading = roam?.heading ?? outward;
        const phase = roam?.phase ?? null;
        const size = crewSize(pos, home.radius * 0.6 * scale, perPx, groupScale);
        const bob = roam ? characterPose(v.ship, roam.phase, t).bob * size : 0;
        spots.push({ character: v.ship, pos: { x: pos.x, y: pos.y + bob + size * 0.5, z: pos.z }, size });
        // Aboard: the ship is where the AI is. Pottering round home on foot, the ship waits at its dock facing out.
        const onShip = slot !== undefined && aboard(phase);
        if (slot !== undefined) {
          const shipAt = onShip ? pos : dock;
          const shipSize = onShip ? size : crewSize(dock, home.radius * 0.6 * scale, perPx, groupScale);
          const bank = roam && onShip ? characterPose(v.ship, roam.phase, t).bank * 0.5 : 0;
          ship(slot, { x: shipAt.x, y: shipAt.y + (onShip ? bob : 0), z: shipAt.z }, onShip ? heading : outward, shipSize * SHIP_LENGTH, bank);
        }
        if (clips && ck >= 0) {
          // The character's own clip for what it is doing: standing on deck facing the way it flies, walking when it
          // potters, celebrating on a visit, idling at home. Still (reduced motion, Static) shows the first resting frame.
          // With no ship loaded it walks through the air as before.
          let kind = crewClip(phase);
          if (kind === "ride" && !onShip) kind = "walk";
          const right = rightward(pos, heading, camera);
          const left = kind === "walk" ? clips.walkLeft : kind === "ride" ? clips.rideLeft : undefined;
          const forward = kind === "walk" || kind === "ride";
          const clip = forward ? (right ? clips[kind] : left ?? clips[kind]) ?? clips.walk : clips[kind] ?? clips.rest ?? clips.walk;
          const mirror = forward && !right && !left;
          const frame = crewFrame(t, clip!.cells.length, clip!.fps, !roaming);
          // On deck, the character's feet sit on the ship; on foot, it is centred where it is.
          const lift = bob + (onShip ? fleetArt!.deck.get(v.ship)! * size * SHIP_LENGTH + size * FEET : 0);
          return card(ck, pos, lift, clip!, frame, mirror, size);
        }
        if (pk < 0) return;
        if (!roam) return pod(pk, dock, heading, RESTING_POSE, home.radius * 0.22 * scale, perPx, groupScale);
        // How fast it is turning, for leaning into the turn.
        const next = roamShip(v.ship, t + 0.3, home, all).heading;
        const yaw = (h: Vec3) => Math.atan2(h.x, h.z);
        let turn = yaw(next) - yaw(roam.heading);
        if (turn > Math.PI) turn -= Math.PI * 2;
        if (turn < -Math.PI) turn += Math.PI * 2;
        pod(pk, roam.pos, roam.heading, characterPose(v.ship, roam.phase, t, turn / 0.3), home.radius * 0.22 * scale, perPx, groupScale);
      });
      if (pods) pods.instanceMatrix.needsUpdate = true;
      if (crew) {
        crew.instanceMatrix.needsUpdate = true;
        (crew.geometry.getAttribute("cell") as T.InstancedBufferAttribute).needsUpdate = true;
      }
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
    /** The characters drawn last frame (system units), for the tap test. */
    spots: (): readonly { character: string; pos: Vec3; size: number }[] => spots,
    dispose() {
      clear();
      disposed = true;
      podGeo.dispose();
      fleetArt?.geometry.dispose();
      fleetArt = null;
      sheet?.texture.dispose();
      sheet = null;
      last = null;
      shuttleGeo.dispose();
      material.dispose();
      bodyMaterial.dispose();
      map = null;
      signature = "";
    },
  };
}
