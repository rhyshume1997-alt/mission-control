import * as T from "three";
import { twinDrives } from "./exhaust";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import {
  planTransition,
  poseToPosition,
  positionToPose,
  sampleTransition,
  type TransitionPlan,
} from "@/lib/mission/universe/real/camera";
import {
  adaptScale,
  effectivePixelRatio,
  shouldRun,
  type Profile,
} from "@/lib/mission/universe/real/profiles";
import { planetShadowFactor } from "@/lib/mission/universe/real/slice";
import { berth, cloudDrift, Flight, type OrbitData } from "./real-scene";
import { styleFor } from "@/lib/mission/universe/art";
import { designFor } from "./atlas";
import { workshop } from "./architecture";
import { dustRing, sky, plating, atmosphere, clouds, surface, vertexShader } from "./shaders";
import { createSystem } from "./system-view";
import type { AskTraffic } from "@/lib/mission/universe/ask";
import type { WorldCard } from "@/lib/mission/universe/cards";
import { createTraffic } from "./ambient-traffic";
import { pickCharacter } from "@/lib/mission/universe/talk";
import {
  AmbientClock,
  ambientAllowed,
  ambientInterval,
  DRIFT_SHARE,
  spinAngle,
  worldPositions,
} from "@/lib/mission/universe/ambient";
import type { ShipView } from "@/lib/mission/universe/ships";
import type { Vec3 } from "@/lib/mission/universe/layout";
import {
  CLEARANCE,
  FOV,
  frameFor,
  reframe,
  toScene,
  wholeShot,
  type Frame,
  type SystemMap,
} from "@/lib/mission/universe/real/system";

const base = "/universe/orbit/";
// A session handover can remount the view during loading. Share only the two
// immutable, public GLB byte arrays. Each mounted scene owns its GPU resources.
const models = new Map<string, Promise<ArrayBuffer>>();
function modelBytes(name: string) {
  let bytes = models.get(name);
  if (!bytes) {
    bytes = new T.FileLoader()
      .setResponseType("arraybuffer")
      .loadAsync(base + name + ".glb") as Promise<ArrayBuffer>;
    models.set(name, bytes);
    void bytes.catch(() => models.delete(name));
  }
  return bytes;
}
const origin = new T.Vector3();
const sun = new T.Vector3(-0.85, 0.51, 0.45).normalize();

// Batch the procedural parts by material. Release the loader meshes immediately.
function batch(root: T.Group, detailed: boolean, lamps: T.MeshStandardMaterial[]) {
  root.updateMatrixWorld();
  const parts = new Map<T.Material, T.BufferGeometry[]>();
  root.traverse((o) => {
    if (!(o instanceof T.Mesh)) return;
    if (!detailed && o.userData.fine) {
      o.geometry.dispose();
      return;
    }
    const list = parts.get(o.material) ?? [];
    const piece = o.geometry.clone().applyMatrix4(o.matrixWorld);
    const ao = new Uint8Array(piece.getAttribute("position").count).fill(o.userData.ao ?? 255);
    piece.setAttribute("occlusion", new T.BufferAttribute(ao, 1, true));
    list.push(piece);
    parts.set(o.material, list);
    o.geometry.dispose();
  });
  const group = new T.Group();
  for (const [material, pieces] of parts) {
    if (material instanceof T.MeshStandardMaterial && material.name.endsWith("-lamp")) {
      material.emissive.set(material.name === "port-lamp" ? 0x8ae4ff : 0xffb05b);
      material.emissiveIntensity = 0;
      lamps.push(material);
    }
    material.onBeforeCompile = (shader) => {
      if (material.name === "solar-cell") shader.defines = { ...shader.defines, SOLAR: 1 };
      const varying = "varying float ambientVisibility; varying vec3 localHull;\n";
      shader.vertexShader =
        "attribute float occlusion;\n" +
        varying +
        shader.vertexShader.replace(
          "#include <begin_vertex>",
          "#include <begin_vertex>\nlocalHull=position; ambientVisibility=occlusion;",
        );
      shader.fragmentShader =
        varying +
        shader.fragmentShader
          .replace("#include <color_fragment>", plating)
          .replace(
            "#include <aomap_fragment>",
            "#include <aomap_fragment>\nreflectedLight.indirectDiffuse *= ambientVisibility;",
          );
    };
    material.customProgramCacheKey = () => (material.name === "solar-cell" ? "solar" : "hull");
    const mesh = new T.Mesh(mergeGeometries(pieces), material);
    mesh.castShadow = mesh.receiveShadow = true;
    group.add(mesh);
    pieces.forEach((p) => p.dispose());
  }
  return group;
}

function release(root: T.Object3D) {
  root.traverse((o) => {
    if (o instanceof T.Mesh || o instanceof T.Points) {
      o.geometry.dispose();
      o.material.dispose();
    }
  });
}

function starfield() {
  const points = [],
    colours = [];
  let seed = 3421;
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < 19000; i++) {
    const dir = new T.Vector3().setFromSphericalCoords(
      3000,
      Math.acos(2 * rand() - 1),
      rand() * Math.PI * 2,
    );
    points.push(...dir.toArray());
    const v = 0.025 + 0.93 * rand() ** 6;
    colours.push(v * 0.8, v * 0.87, v);
  }
  const buffer = new T.BufferGeometry();
  buffer.setAttribute("position", new T.Float32BufferAttribute(points, 3));
  buffer.setAttribute("color", new T.Float32BufferAttribute(colours, 3));
  return new T.Points(
    buffer,
    new T.PointsMaterial({ size: 1.25, vertexColors: true, sizeAttenuation: false }),
  );
}

export function createOrbit(
  canvas: HTMLCanvasElement,
  profile: Profile,
  reduced: boolean,
  select: (id: string | null) => void,
  fail: (why: string) => void,
  /** Told whether the camera is heading for the whole-universe shot (true) or a close-up (false). */
  shot: (whole: boolean) => void = () => undefined,
  /** Told which AI's character was tapped ("claude", "sys", ...): the page opens a chat with it, or says it has none. */
  talk: (character: string) => void = () => undefined,
) {
  const renderer = new T.WebGLRenderer({
    canvas,
    antialias: profile.antialias,
    powerPreference: "high-performance",
  });
  renderer.setClearColor(0x030813);
  const scene = new T.Scene();
  const camera = new T.PerspectiveCamera(FOV, 1, 0.3, 5000);
  const controls = new OrbitControls(camera, canvas);
  controls.enablePan = false;
  controls.touches.TWO = T.TOUCH.DOLLY_ROTATE;
  controls.maxDistance = 700;
  controls.zoomSpeed = 0.85;
  controls.rotateSpeed = 0.55;
  const still = reduced || !profile.frameCap;
  // Ambient life (turning, drifting worlds, idle ships, shuttles, sky drift). Decoration only, never work; off when still.
  const ambient = ambientAllowed({ reducedMotion: reduced, frameCap: profile.frameCap }) && !still;
  const clock = new AmbientClock();
  let lastInput = 0;
  let live = new Map<string, Vec3>();
  let spinBase = 0.22;
  let shipList: ShipView[] = [];
  const frameTime = 1000 / (profile.frameCap || 60);
  const big = profile.textureSize === 2048;
  const segments = big ? 128 : profile.id === "balanced" ? 88 : 56;
  const station = new T.Group(),
    courier = new T.Group(),
    orbit = new T.Group();
  const stars = starfield();
  const galaxy = new T.Mesh(
    new T.SphereGeometry(4100, 40, 24),
    new T.ShaderMaterial({
      vertexShader,
      fragmentShader: sky,
      defines: { LAYERS: big ? 6 : 4 },
      side: T.BackSide,
      depthWrite: false,
    }),
  );
  galaxy.renderOrder = -2;
  stars.renderOrder = -1;
  stars.material.depthWrite = false;
  scene.add(galaxy);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = T.PCFShadowMap;
  station.position.copy(berth);
  station.rotation.set(0.52, -0.54, -0.32);
  station.scale.setScalar(6.3);

  orbit.add(station, courier);
  const drive = twinDrives(courier, big);
  const key = new T.DirectionalLight(0xfff2db, 3.6);
  const shadowSize = big ? 1024 : 512;
  key.shadow.mapSize.set(shadowSize, shadowSize);
  Object.assign(key.shadow.camera, {
    left: -43,
    right: 43,
    bottom: -43,
    top: 43,
    near: 1,
    far: 180,
  });
  key.shadow.camera.updateProjectionMatrix();
  key.shadow.normalBias = 0.049;
  key.shadow.bias = -0.00016;
  key.castShadow = true;
  scene.add(key.target);
  const rim = new T.DirectionalLight(0xa2cfff, 3.15);
  rim.position.set(1, 0, -1);
  scene.add(stars, orbit, key, rim, new T.HemisphereLight(0xcbe1ff, 0x7288ac, 0.69));
  const axis = new T.Vector3(-berth.z, 0, berth.x).normalize();
  const flight = new Flight();
  const life = { documentHidden: document.hidden, onScreen: true, lost: false, disposed: false };
  let data: OrbitData | undefined;
  let raf = 0,
    last = 0,
    next = 0,
    paused = false,
    inspecting = false,
    following = false,
    ready = false;
  let plan: TransitionPlan | null = null,
    elapsed = 0;
  let adapt = { scale: 1, over: 0, under: 0 };
  const lamps: T.MeshStandardMaterial[] = [];
  const maps: T.Texture[] = [];
  const uniforms = {
    minerals: { value: new T.Color() },
    shallows: { value: new T.Color() },
    air: { value: new T.Color() },
    ringNormal: { value: new T.Vector3() },
    haze: { value: 1 },
    ocean: { value: -1 },
    belts: { value: 0 },
    relief: { value: null as T.Texture | null },
    drift: { value: 0 },
    terrain: { value: null as T.Texture | null },
    weather: { value: null as T.Texture | null },
    sun: { value: sun },
    activity: { value: 0 },
  };
  const planet = new T.Group();
  planet.rotation.y = 0.22;
  const shell = (radius: number, fragmentShader: string, side: T.Side = T.FrontSide) => {
    const material = new T.ShaderMaterial({
      vertexShader,
      fragmentShader,
      side,
      uniforms,
      defines: { STEPS: big ? 10 : 5 },
      transparent: radius > 100,
      depthWrite: radius === 100,
      depthTest: radius !== 107,
      blending: radius === 107 ? T.AdditiveBlending : T.NormalBlending,
    });
    const mesh = new T.Mesh(new T.SphereGeometry(radius, segments, segments / 2), material);
    mesh.renderOrder = radius;
    planet.add(mesh);
    return mesh;
  };
  const ground = shell(100, surface);
  shell(100.85, clouds);
  shell(107, atmosphere, T.BackSide);
  scene.add(planet);
  const kit = workshop(big);
  let fitted: T.Mesh | undefined;
  const ring = new T.Mesh(
    new T.RingGeometry(114, 156, segments),
    new T.ShaderMaterial({
      uniforms: { sun: { value: sun }, tint: { value: new T.Color() } },
      vertexShader,
      fragmentShader: dustRing,
      side: T.DoubleSide,
      transparent: true,
      depthWrite: false,
    }),
  );
  ring.renderOrder = 105;
  ring.visible = false;
  let ringWanted = false;
  scene.add(ring);
  // Every other world, its links and its name, around the detailed globe at the origin.
  const system = createSystem({
    segments: big ? 32 : profile.id === "balanced" ? 24 : 20,
    shared: { terrain: uniforms.terrain, weather: uniforms.weather, relief: uniforms.relief, sun: uniforms.sun },
    host: canvas.parentElement ?? canvas,
    select: (id) => choose(id),
    keys: (e) => {
      if (e.key === "Escape" || e.key === "Home") {
        e.preventDefault();
        select(null);
        go(false);
      }
    },
  });
  scene.add(system.group);
  const traffic = createTraffic({ big });
  system.group.add(traffic.group);
  // Null until the worlds and the station are both known. Until then the detailed globe is the only world.
  let frame: Frame | null = null;
  let near = true;
  function fit(value: OrbitData) {
    const spec = designFor(value.stationId ?? "", value.style ?? "");
    const art = styleFor(value.style ?? "");
    if (fitted) {
      station.remove(fitted);
      fitted.geometry.dispose();
      fitted = undefined;
    }
    orbit.rotation.set(0, 0, 0);
    spinBase = spec?.angle ?? 0.22;
    planet.rotation.y = spinBase + (value.stationId ? spinAngle(value.stationId, clock.t) : 0);
    uniforms.drift.value = 0;
    uniforms.air.value.setRGB(0.16, 0.48, 1);
    uniforms.haze.value = spec?.haze ?? 1;
    uniforms.ocean.value = spec?.ocean ?? -1;
    uniforms.belts.value = spec?.belts ?? 0;
    ringWanted = !!spec?.tilt;
    ring.visible = ringWanted && near;
    uniforms.ringNormal.value.set(0, 0, 0);
    if (!spec) return;
    const accent = new T.Color(art.accent).offsetHSL(spec.hue, 0, 0);
    uniforms.minerals.value.setHex(spec.land).offsetHSL(spec.hue, 0, 0);
    uniforms.shallows.value.setHex(spec.water).offsetHSL(spec.hue, 0, 0);
    uniforms.air.value.lerp(new T.Color(art.glow).offsetHSL(spec.hue, 0, 0), 0.74);
    ring.rotation.set(1.21, 0, spec.tilt, "ZXY");
    if (ring.visible) uniforms.ringNormal.value.set(0, 0, 1).applyQuaternion(ring.quaternion);
    ring.material.uniforms.tint!.value.copy(accent);
    fitted = kit.build(spec, accent);
    station.add(fitted);
  }
  renderer.debug.onShaderError = () => failure();
  const events = new AbortController();
  function failure() {
    if (life.disposed || life.lost) return;
    life.lost = true;
    cancelAnimationFrame(raf);
    fail("The orbital view could not be drawn. Showing the accessible map.");
  }
  function resize() {
    const w = canvas.clientWidth,
      h = canvas.clientHeight;
    if (!w || !h) return;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setDrawingBufferSize(
      w,
      h,
      effectivePixelRatio(window.devicePixelRatio, profile, adapt.scale),
    );
    if (!following && !plan && !last && !ready) place(frame ? whole() : wide());
    request();
  }
  function request() {
    if (ready && !raf && shouldRun(life)) raf = requestAnimationFrame(draw);
  }
  function visibility() {
    life.documentHidden = document.hidden;
    cancelAnimationFrame(raf);
    last = next = raf = 0;
    request();
  }
  const observer = new IntersectionObserver(([entry]) => {
    life.onScreen = !!entry?.isIntersecting;
    visibility();
  });
  observer.observe(canvas);
  const size = new ResizeObserver(resize);
  size.observe(canvas);
  document.addEventListener("visibilitychange", visibility, { signal: events.signal });
  canvas.addEventListener("webglcontextlost", failure, { signal: events.signal });
  const position = () => (inspecting ? courier : station).getWorldPosition(new T.Vector3());
  function wide() {
    return {
      target: { x: 16, y: 0, z: 0 },
      azimuth: 0,
      elevation: 0.035,
      distance: Math.max(358, 395 / camera.aspect),
    };
  }
  /** The whole universe in the current frame: every world in view. */
  function whole() {
    if (!system.map || !frame) return wide();
    const shot = wholeShot(system.map, camera.aspect);
    return { ...shot, target: toScene(frame, shot.target), distance: shot.distance * frame.scale };
  }
  /**
   * Put a world at the origin, where the detailed globe is. The camera moves with the frame, so nothing on screen jumps.
   * The first frame needs no move: until then the camera has only ever looked at the detailed globe.
   */
  function settle(id: string | null | undefined, rebuilt = false) {
    if (!system.map) return;
    const next = livingFrame(id);
    const old = frame;
    if (old && !rebuilt && next.id === old.id) return;
    if (old) {
      camera.position.copy(reframe(old, next, camera.position));
      controls.target.copy(reframe(old, next, controls.target));
      if (!rebuilt) plan = null;
      controls.update();
    }
    frame = next;
    system.setFrame(frame);
    system.swap(near ? frame.id : null);
    controls.maxDistance = Math.max(700, whole().distance * 1.6);
    if (!old && !last && !plan && !following) place(whole());
  }
  /** The frame for a world where it is now: ambient drift moves worlds a little from their resting places. */
  function livingFrame(id: string | null | undefined): Frame {
    const f = frameFor(system.map!, id);
    const at = f.id ? live.get(f.id) : undefined;
    return at ? { ...f, offset: at } : f;
  }
  /**
   * One step of ambient life. Far away the camera moves with the frame, so the universe stays put on screen while each world
   * drifts; close up the camera stays with the globe at the origin and the rest drifts past.
   */
  function living(dtMs: number) {
    const t = clock.step(dtMs, { allowed: ambient, hidden: document.hidden });
    const map = system.map;
    if (map) {
      live = worldPositions(map.worlds, t, CLEARANCE * DRIFT_SHARE);
      system.animate(live, t);
      if (frame?.id) {
        const at = live.get(frame.id);
        if (at && (at.x !== frame.offset.x || at.y !== frame.offset.y || at.z !== frame.offset.z)) {
          const moved = { ...frame, offset: at };
          if (!near && !plan) {
            camera.position.copy(reframe(frame, moved, camera.position));
            controls.target.copy(reframe(frame, moved, controls.target));
          }
          frame = moved;
          system.setFrame(frame);
        }
        planet.rotation.y = spinBase + spinAngle(frame.id ?? "", t);
      }
      system.setIdle(traffic.frame(t, live, camera, !ambient, canvas.clientHeight));
      if (crewDebug) (window as unknown as { __universeCrew?: unknown }).__universeCrew = crewPoints({ width: canvas.clientWidth, height: canvas.clientHeight });
    }
    if (ambient) {
      // A slow turn of the sky (about one turn an hour) and of the station about its own axis.
      stars.rotation.y = (t / 3600) * Math.PI * 2;
      galaxy.rotation.y = (t / 5400) * Math.PI * 2;
      station.rotation.y = -0.54 + (t / 200) * Math.PI * 2;
    }
  }
  /** A world chosen from the scene. Flying there waits for the page to move the origin, unless it is already here. */
  function choose(id: string) {
    select(id);
    // Everything mode: a tap shows details only. Flying in is the explicit "Fly in", or a second tap once close.
    if (id === data?.stationId && near) go(true);
  }
  function place(pose: ReturnType<typeof wide>) {
    controls.target.copy(pose.target);
    camera.position.copy(poseToPosition(pose));
    controls.minDistance = following || plan ? 47 : 110;
    controls.update();
  }
  function go(close: boolean, model = false) {
    shot(!close && !model);
    const fromModel = inspecting;
    inspecting = model && !!(data?.displayModel || data?.trip);
    following = close;
    const dest = inspecting
      ? {
          target: position(),
          azimuth: data?.trip ? 1.38 : -0.19,
          elevation: data?.trip ? 0.62 : 0.34,
          distance: data?.trip
            ? Math.max(50, 54 / camera.aspect)
            : Math.max(88, 94 / camera.aspect),
        }
      : close
        ? {
            target: position(),
            azimuth: Math.atan2(position().x, position().z) - 0.58,
            elevation: 0.24,
            distance: Math.max(112, 110 / camera.aspect),
          }
        : whole();
    const from = positionToPose(camera.position, controls.target);
    if (
      camera.position.distanceTo(new T.Vector3().copy(poseToPosition(dest))) < 0.01 &&
      controls.target.distanceTo(new T.Vector3().copy(dest.target)) < 0.01
    ) {
      plan = null;
      return;
    }
    plan = planTransition(from, dest, { reducedMotion: still });
    // The foreground inspection model is already between the camera and the
    // planet. A full orbital pull-back would shrink it during the approach.
    if (fromModel || inspecting) {
      plan.swing = 0;
      plan.durationMs = Math.min(plan.durationMs, 1400);
    }
    elapsed = 0;
    if (still) {
      place(dest);
      plan = null;
    }
    request();
  }
  function interrupt() {
    if (plan) {
      plan = null;
      following = false;
      controls.minDistance = 47;
    }
    request();
  }
  function zoom(dir: number) {
    interrupt();
    const delta = camera.position.clone().sub(controls.target);
    delta.setLength(
      T.MathUtils.clamp(
        delta.length() * Math.exp(dir * 0.24),
        controls.minDistance,
        controls.maxDistance,
      ),
    );
    camera.position.copy(controls.target).add(delta);
    controls.update();
    request();
  }
  function keydown(e: KeyboardEvent) {
    if (e.key === "Escape") {
      e.preventDefault();
      select(null);
      go(false);
      return;
    }
    if (
      !["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "Enter", "+", "=", "-"].includes(
        e.key,
      )
    )
      return;
    e.preventDefault();
    if (e.key === "Home") {
      select(null);
      go(false);
      return;
    }
    if (e.key === "Enter" && data?.stationId) {
      select(data.stationId);
      go(true);
      return;
    }
    if (!e.key.startsWith("Arrow")) {
      zoom(e.key === "-" ? 1 : -1);
      return;
    }
    interrupt();
    const pose = positionToPose(camera.position, controls.target);
    pose.azimuth += e.key === "ArrowLeft" ? -0.12 : e.key === "ArrowRight" ? 0.12 : 0;
    pose.elevation = T.MathUtils.clamp(
      pose.elevation + (e.key === "ArrowUp" ? 0.1 : e.key === "ArrowDown" ? -0.1 : 0),
      -1.48,
      1.48,
    );
    place(pose);
  }
  /** Where each AI's character is on screen now (CSS pixels from the canvas corner) and how tall it is drawn. */
  function crewPoints(r: { width: number; height: number }) {
    const at = new T.Vector3(), up = new T.Vector3();
    return traffic.spots().map((s) => {
      at.set(s.pos.x, s.pos.y, s.pos.z);
      traffic.group.localToWorld(at);
      up.set(s.pos.x, s.pos.y + s.size, s.pos.z);
      traffic.group.localToWorld(up);
      const a = at.project(camera), b = up.project(camera);
      const x = ((a.x + 1) / 2) * r.width, y = ((1 - a.y) / 2) * r.height;
      return a.z < 1 && x >= 0 && y >= 0 && x <= r.width && y <= r.height ? { character: s.character, x, y, sizePx: Math.abs(((1 - b.y) / 2) * r.height - y) } : null;
    }).filter((p): p is NonNullable<typeof p> => !!p);
  }
  // Browser checks only (?stats=1, as for the scene stats): where the characters are, so a test can tap a moving one.
  const crewDebug = typeof location !== "undefined" && new URLSearchParams(location.search).get("stats") === "1";
  let down: T.Vector2 | null = null;
  const point = (e: PointerEvent) => new T.Vector2(e.clientX, e.clientY);
  canvas.addEventListener(
    "pointerdown",
    (e) => {
      down = e.isPrimary ? point(e) : null;
      interrupt();
    },
    { signal: events.signal },
  );
  canvas.addEventListener(
    "pointermove",
    (e) => {
      if (down && down.distanceTo(point(e)) > 5) down = null;
    },
    { signal: events.signal },
  );
  canvas.addEventListener(
    "pointerup",
    (e) => {
      if (!down || down.distanceTo(point(e)) > 5 || !data || !ready) return;
      down = null;
      const r = canvas.getBoundingClientRect();
      const ray = new T.Raycaster();
      ray.setFromCamera(
        new T.Vector2(
          ((e.clientX - r.left) * 2) / r.width - 1,
          1 - ((e.clientY - r.top) * 2) / r.height,
        ),
        camera,
      );
      // Hidden objects still intersect, so test the detailed globe only while it is drawn.
      const hits = near
        ? ray.intersectObjects(courier.visible ? [ground, station, courier] : [ground, station])
        : [];
      // A roaming character is small and moving: it is caught on screen within a forgiving radius, before the worlds.
      const points = crewPoints(r);
      const tapped = pickCharacter(points, e.clientX - r.left, e.clientY - r.top);
      if (tapped) {
        talk(tapped);
        return;
      }
      const far = system.pick(ray);
      if (far && (!hits[0] || far.distance < hits[0].distance)) {
        choose(far.id);
        return;
      }
      const obj = hits[0]?.object;
      if (obj === ground) {
        if (data.destination) select(data.destination);
        else if (data.stationId) choose(data.stationId);
      } else if (obj?.parent?.parent === courier) {
        if (data.displayModel) go(true, true);
        else if (data.destination) select(data.destination);
      } else if (obj && data.stationId) {
        select(data.stationId);
        go(true);
      }
    },
    { signal: events.signal },
  );
  canvas.addEventListener("keydown", keydown, { signal: events.signal });
  controls.addEventListener("start", interrupt);
  controls.addEventListener("change", () => {
    // Interaction draws at the profile's own rate, not the slower ambient rate.
    lastInput = performance.now();
    next = 0;
    request();
  });

  function draw(time: number) {
    raf = 0;
    if (!shouldRun(life)) return;
    if (time < next - 1) {
      request();
      return;
    }
    const delta = last ? time - last : 0;
    const dt = Math.min(60, delta);
    last = time;
    next = Math.max(time - frameTime * 0.4, next) + frameTime;
    // Ambient-only frames are throttled on purpose, so they say nothing about whether the device keeps up.
    const throttled = ambient && !plan && !data?.trip && time - lastInput > 1000;
    if (delta > 0 && !throttled && (plan || data?.trip || delta < 100)) {
      const old = adapt.scale;
      adapt = adaptScale(adapt, delta, profile);
      if (old !== adapt.scale) resize();
    }
    // Expiry also applies on the first frame after a suspended tab resumes.
    const current = !!data?.trip && Date.now() < data.expires;
    if (!current && data?.trip) flight.update(undefined, true);
    // Losing a courier is not a navigation request. Leave the camera where
    // it was, including when the record expires part-way through a fly-to.
    if (inspecting && !current && !data?.displayModel) {
      plan = null;
      inspecting = following = false;
    }
    uniforms.activity.value = current ? 1 : 0;
    const moving = current && !still && !paused;
    const pose = flight.sample(moving ? dt / 1000 : 0);
    courier.visible = !!pose || !!data?.displayModel;
    if (data?.displayModel) {
      // Static scale model in the labelled development preview. No route or work signal.
      courier.position.set(65, -24, 190);
      courier.rotation.set(0.22, -2.34, -0.39, "YXZ");
    }
    if (pose) {
      courier.position.copy(pose.pos);
      const forward = new T.Vector3().copy(pose.heading);
      const up = new T.Vector3().copy(pose.up);
      courier.quaternion.setFromRotationMatrix(
        new T.Matrix4().makeBasis(up.clone().cross(forward), up, forward),
      );
    }
    uniforms.drift.value = cloudDrift(uniforms.drift.value, moving, dt);
    living(delta);
    for (const lamp of lamps) {
      const port = lamp.name === "port-lamp";
      lamp.emissiveIntensity = current && (port || pose?.docking) ? (port ? 1.65 : 2.6) : 0;
    }
    drive(moving && !!pose?.thrusting, dt / 1000);
    if (moving) orbit.rotateOnAxis(axis, dt * 0.000065);
    if (plan) {
      elapsed += dt;
      if (following) plan.to.target = position();
      const sample = sampleTransition(plan, elapsed);
      place(sample.pose);
      if (sample.done) {
        plan = null;
        controls.minDistance = following ? 47 : 110;
      }
    } else if (following && moving) {
      const dest = position();
      camera.position.add(dest.clone().sub(controls.target));
      controls.target.copy(dest);
    }
    if (camera.position.length() < 109) camera.position.setLength(109);
    camera.lookAt(controls.target);
    detail(camera.position.length() < 1400);
    const sailing = system.stepShips(dt, still);
    // Keep depth precise both at the globe's surface and across the whole universe.
    const reach = camera.position.distanceTo(controls.target);
    const span = (system.map?.extent ?? 0) * (frame?.scale ?? 1);
    const far = Math.max(5000, reach + span * 2.5);
    const nearPlane = T.MathUtils.clamp(camera.position.length() * 0.0015, 0.3, 40);
    if (Math.abs(far - camera.far) > camera.far * 0.02 || Math.abs(nearPlane - camera.near) > camera.near * 0.05) {
      camera.far = far;
      camera.near = nearPlane;
      camera.updateProjectionMatrix();
    }
    stars.position.copy(camera.position);
    galaxy.position.copy(camera.position);
    const focus = data?.displayModel && (!following || inspecting) ? courier : station;
    focus.getWorldPosition(key.target.position);
    key.position.copy(key.target.position).addScaledVector(sun, 90);
    key.intensity =
      4.3 * (1 - planetShadowFactor(key.target.position, sun, [{ pos: origin, radius: 100 }]));
    try {
      renderer.render(scene, camera);
    } catch {
      failure();
      return;
    }
    system.labelFrame(camera, canvas.clientWidth, canvas.clientHeight, !near && !!frame, selectedId);
    if (moving || plan || sailing) request();
    else if (ambient) {
      // Ambient life only: a slow, throttled loop (24 fps, 10 after a quiet spell). Stops with the tab or the view.
      next = Math.max(next, time + ambientInterval(profile.frameCap, performance.now() - lastInput));
      request();
    }
  }
  /** Near: the detailed globe, station and courier. Far: the same world as one of the instanced planets. */
  function detail(value: boolean) {
    if (value === near) return;
    near = value;
    planet.visible = orbit.visible = near;
    ring.visible = ringWanted && near;
    system.swap(near ? (frame?.id ?? null) : null);
  }
  resize();
  place(wide());
  const loader = new GLTFLoader();
  async function model(name: string, group: T.Group) {
    const bytes = await modelBytes(name);
    if (life.disposed) return;
    const asset = await loader.parseAsync(bytes, base);
    if (life.disposed) {
      release(asset.scene);
      return;
    }
    group.add(batch(asset.scene, big, lamps));
  }
  async function texture(name: "terrain" | "weather" | "relief") {
    const map = await new T.TextureLoader().loadAsync(
      base + name + "-" + profile.textureSize + ".webp",
    );
    if (life.disposed) {
      map.dispose();
      return;
    }
    map.wrapS = T.RepeatWrapping;
    if (name === "terrain") map.colorSpace = T.SRGBColorSpace;
    maps.push(map);
    uniforms[name].value = map;
  }
  Promise.all([
    texture("terrain"),
    texture("relief"),
    texture("weather"),
    model("station", station),
  ])
    .then(() => {
      if (life.disposed) return;
      ready = true;
      canvas.dataset.ready = "true";
      request();
    })
    .catch(failure);
  let loadingCourier = false;
  let selectedId: string | null = null;
  let built = "";
  return {
    go,
    zoom,
    /** The live card on every world (see worldCards). */
    cards(next: Map<string, WorldCard>) {
      system.setCards(next);
      request();
    },
    /** Ask ships, from the Ask records only (see askTraffic). */
    ask(traffic: readonly AskTraffic[]) {
      system.setTraffic(traffic);
      request();
    },
    /** Every world and link to draw. The origin follows `update`. */
    worlds(map: SystemMap, selected: string | null) {
      selectedId = selected;
      // Readings refresh every few seconds. Rebuild only when a world, state or link changed, so a focused name keeps focus.
      const signature = JSON.stringify(map);
      if (signature !== built) {
        built = signature;
        system.build(map);
        traffic.build(map, shipList);
        // A new reading can move worlds a little. Keep the same world at the origin.
        if (data) settle(frame?.id ?? data.stationId, true);
      }
      request();
    },
    /** Ships for the ambient layer. Docked ships with no journey roam, running or not; a ship on a real journey is not drawn there. */
    ships(list: ShipView[]) {
      shipList = list;
      if (system.map) traffic.build(system.map, list);
      request();
    },
    update(value: OrbitData, pause: boolean) {
      if (!data || data.stationId !== value.stationId) {
        data = value;
        settle(value.stationId);
        fit(value);
      }
      if (!loadingCourier && (value.displayModel || value.trip)) {
        loadingCourier = true;
        model("courier", courier).then(request).catch(failure);
      }
      data = value;
      courier.scale.setScalar(value.displayModel ? 9 : 3.2);
      paused = pause;
      station.visible = !!value.stationId;
      flight.update(value.trip, still);
      uniforms.activity.value = value.trip ? 1 : 0;
      request();
    },
    dispose() {
      life.disposed = true;
      events.abort();
      observer.disconnect();
      size.disconnect();
      cancelAnimationFrame(raf);
      controls.dispose();
      key.shadow.dispose();
      kit.dispose();
      traffic.dispose();
      system.dispose();
      release(scene);
      maps.forEach((t) => t.dispose());
      renderer.dispose();
      delete canvas.dataset.ready;
    },
  };
}
