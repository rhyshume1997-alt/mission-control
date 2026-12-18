/**
 * The 3D Universe, drawn with three.js. Each world is first drawn procedurally (a displaced icosphere with instanced
 * landmarks) and is then swapped for its Blender model (public/universe/*.glb, see docs/UNIVERSE-ASSETS.md) when that
 * loads; if a model is missing the procedural world stays. Built to be cheap: a far and a near level of detail, one shell per
 * atmosphere, no real-time shadows, a capped pixel ratio, an ambient loop that slows when idle and stops when the page
 * is hidden or scrolled away, and an on-demand loop under reduced motion.
 *
 * It only draws. It never fetches, never writes, never starts anything. The scene graph and the travel plans come in.
 */
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { BACKDROP, STATE_COLOURS, styleFor, type LandmarkShape, type WorldStyle } from "@/lib/mission/universe/art";
import { EDGE_LOOK } from "@/lib/mission/universe/edge-style";
import { extent, framingDistance, moonPosition, type Placement, type Vec3 } from "@/lib/mission/universe/layout";
import { surfaceScale, seedOf } from "@/lib/mission/universe/noise";
import type { UniverseEdge, UniverseGraph, UniverseNode } from "@/lib/mission/universe/model";
import { PortraitCache } from "./portrait-cache";
import { homePoint, stepWalker, visitPoint, type TravelPlan, type Walker } from "@/lib/mission/universe/travel";
import { SHIP_STYLES } from "@/lib/mission/universe/art";
import { shipLevel, type Beacon, type ShipView } from "@/lib/mission/universe/ships";
import { facilitiesFor } from "@/lib/mission/universe/closeup";
import { idleShip, mayIdle, shuttlePose, shuttleRoutes, shuttlesFor, type AmbientBody, type ShuttleRoute } from "@/lib/mission/universe/ambient";

export type SceneStats = { cpuMsAvg: number; cpuMsP95: number; frames: number; drawCalls: number; triangles: number; geometries: number; textures: number; pixelRatio: number; fps: number };
export type SceneOptions = { reducedMotion: boolean; /** Ships are drawn as flat icons and their models are never fetched. */ lowResource?: boolean; onSelect: (id: string | null) => void; onHover?: (id: string | null) => void; onContextLost?: () => void };
/** Level 0 is the detailed model with landmarks, 1 the light surface, 2 the lightest (distant worlds). */
type ModelParts = { levels: [THREE.Object3D[], THREE.Object3D[], THREE.Object3D[]]; level: 0 | 1 | 2 };
type Body = { node: UniverseNode; place: Placement; group: THREE.Group; spin: THREE.Object3D | null; pip: THREE.Mesh | null; radius: number; planned: boolean; label: HTMLElement; procedural: THREE.Object3D | null; parts: ModelParts | null; own: { dispose(): void }[] };
/** A ship: its models (detailed and light), a flat icon for far away or low-resource mode, and where it is resting. */
type ShipSprite = { id: string; root: THREE.Group; levels: [THREE.Object3D[], THREE.Object3D[]]; icon: THREE.Sprite; view: ShipView; pos: Vec3; walker: Walker; size: number; loaded: boolean; level: 0 | 1 | 2; /** Following the ambient idle schedule (never a recorded journey). */ idling?: boolean };
type CharacterSprite = { id: string; sprite: THREE.Sprite; walker: Walker; plan: TravelPlan | null; home: Vec3; ready: boolean };

/** Worlds are drawn this much larger than their layout radius, so they read as places rather than dots at system zoom. */
const WORLD_SCALE = 1.35;
/** Planets whose Blender model exists (public/universe/planet_<style>.glb). Anything else stays procedural. */
const MODEL_STYLES = new Set(["claude", "chatgpt", "codex", "gemini", "grok", "qwen", "meta", "machine", "cloud", "network", "energy", "home", "automation", "media", "security", "knowledge", "notifications", "business"]);
/** How big a station model is, in scene units (the model is about 3.4 wide). */
const STATION_SCALE: Record<string, number> = { "agent:ozo": 4.2, "agent:sys": 2.6 };
/** Only the nearest few worlds draw their detailed model, and only when the camera is within this many radii. */
const MAX_NEAR = 4, NEAR_RADII = 16, FAR_RADII = 22;
const AMBIENT_FPS = 30, IDLE_FPS = 8, IDLE_AFTER_MS = 90_000;
/** Most shuttles at once: shuttleRoutes caps at 14 routes, the first 4 carry two. */
const MAX_SHUTTLES = 18;
const v3 = (v: Vec3) => new THREE.Vector3(v.x, v.y, v.z);
const pos3 = (o: THREE.Object3D): Vec3 => ({ x: o.position.x, y: o.position.y, z: o.position.z });

function glowTexture(inner: string, outer: string): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const g = c.getContext("2d")!;
  const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grad.addColorStop(0, inner);
  grad.addColorStop(1, outer);
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

const landmarkCache = new Map<LandmarkShape, THREE.BufferGeometry>();
function landmarkGeometry(shape: LandmarkShape): THREE.BufferGeometry {
  const hit = landmarkCache.get(shape);
  if (hit) return hit;
  const lift = (g: THREE.BufferGeometry, y: number) => g.translate(0, y, 0);
  // Merging needs every part indexed the same way and carrying the same attributes.
  const merge = (parts: THREE.BufferGeometry[]) => mergeGeometries(parts.map((x) => (x.index ? x.toNonIndexed() : x)))!;
  let g: THREE.BufferGeometry;
  switch (shape) {
    case "workshop": g = merge([lift(new THREE.BoxGeometry(1, 0.7, 1), 0.35), lift(new THREE.ConeGeometry(0.8, 0.5, 4).rotateY(Math.PI / 4), 0.95), lift(new THREE.BoxGeometry(0.18, 0.7, 0.18), 1.0).translate(0.3, 0, 0.3)])!; break;
    case "prism": g = lift(new THREE.ConeGeometry(0.5, 1.8, 4), 0.9); break;
    case "tower": g = lift(new THREE.CylinderGeometry(0.16, 0.28, 3, 6), 1.5); break;
    case "spire": g = lift(new THREE.ConeGeometry(0.3, 2.8, 5), 1.4); break;
    case "dome": g = new THREE.SphereGeometry(0.7, 8, 5, 0, Math.PI * 2, 0, Math.PI / 2); break;
    case "pylon": g = merge([lift(new THREE.CylinderGeometry(0.1, 0.14, 2, 5), 1), lift(new THREE.OctahedronGeometry(0.28), 2.1)])!; break;
    case "dish": g = merge([lift(new THREE.CylinderGeometry(0.06, 0.08, 1.1, 5), 0.55), lift(new THREE.ConeGeometry(0.7, 0.3, 9, 1, true), 1.2)])!; break;
    case "crystal": g = lift(new THREE.OctahedronGeometry(0.5).scale(0.7, 1.6, 0.7), 0.8); break;
    default: g = lift(new THREE.BoxGeometry(0.9, 1.1, 0.9), 0.55);
  }
  landmarkCache.set(shape, g);
  return g;
}

export class UniverseScene {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private controls: OrbitControls;
  private bodies = new Map<string, Body>();
  private characters = new Map<string, CharacterSprite>();
  private edgeLines: THREE.LineSegments[] = [];
  private beads: { from: string; to: string; mesh: THREE.Mesh }[] = [];
  private labelLayer: HTMLElement;
  private reticle: THREE.Mesh;
  private graph: UniverseGraph | null = null;
  private placements = new Map<string, Placement>();
  private expanded = new Set<string>();
  private selected: string | null = null;
  private hovered: string | null = null;
  private raf = 0;
  private running = false;
  private visible = true;
  private onScreen = true;
  private dirty = true;
  private lastFrame = 0;
  private lastInteraction = performance.now();
  private tween: { fromPos: THREE.Vector3; toPos: THREE.Vector3; fromTarget: THREE.Vector3; toTarget: THREE.Vector3; start: number; ms: number } | null = null;
  private clockT = 0;
  private cpu: number[] = [];
  private frames = 0;
  private fpsWindow: number[] = [];
  private disposables: { dispose(): void }[] = [];
  /** Textures shared between worlds: freed once, when the scene goes. */
  private shared: { dispose(): void }[] = [];
  /** Set for good by dispose(): late loads and late wake-ups check it and do nothing. */
  private disposed = false;
  private observers: (() => void)[] = [];
  private portraits = new PortraitCache<THREE.Texture>((url, ok, fail) => new THREE.TextureLoader().load(url, ok, undefined, fail), (t) => { t.colorSpace = THREE.SRGBColorSpace; });
  private downAt: { x: number; y: number } | null = null;
  private edgeLabel: HTMLElement;
  private frameDone = false;
  private models = new Map<string, Promise<THREE.Object3D | null>>();
  private glowTextures = new Map<number, THREE.Texture>();
  private ships = new Map<string, ShipSprite>();
  private beacons: { node: string; mesh: THREE.Mesh; demo: boolean }[] = [];
  private shipIcon: THREE.Texture | null = null;
  private beaconMats: { real: THREE.MeshBasicMaterial; demo: THREE.MeshBasicMaterial; geo: THREE.SphereGeometry } | null = null;
  /** The world being visited in a close-up, or null at system view. */
  private closeup: string | null = null;
  private stage: { group: THREE.Group; owner: Body; own: { dispose(): void }[]; labels: { el: HTMLElement; pos: THREE.Vector3 }[] } | null = null;
  /** Stars and nebulae, turned very slowly while ambient motion runs. */
  private sky = new THREE.Group();
  /** Every idle shuttle in one instanced draw. Decoration only: never tied to a task or record. */
  private shuttles!: THREE.InstancedMesh;
  private shuttleList: (ShuttleRoute & { n: number })[] = [];
  private dummy = new THREE.Object3D();

  constructor(private canvas: HTMLCanvasElement, private host: HTMLElement, private opts: SceneOptions) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "low-power", alpha: false });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    this.renderer.shadowMap.enabled = false;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.85;
    this.scene.background = new THREE.Color(BACKDROP.space);
    this.camera = new THREE.PerspectiveCamera(45, 1, 0.5, 2600);
    this.camera.position.set(0, 120, 170);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = !opts.reducedMotion;
    this.controls.dampingFactor = 0.08;
    this.controls.minDistance = 6;
    this.controls.maxDistance = 560;
    this.controls.zoomSpeed = 0.8;
    this.controls.screenSpacePanning = true;
    this.controls.addEventListener("change", () => this.wake());
    this.labelLayer = document.createElement("div");
    this.labelLayer.className = "universe-labels";
    this.labelLayer.style.cssText = "position:absolute;inset:0;overflow:hidden;pointer-events:none";
    host.appendChild(this.labelLayer);
    this.edgeLabel = document.createElement("div");
    this.edgeLabel.className = "universe-edge-label";
    this.edgeLabel.style.cssText = "position:absolute;display:none;pointer-events:none;transform:translate(-50%,-50%)";
    this.labelLayer.appendChild(this.edgeLabel);
    this.buildBackdrop();
    this.buildLights();
    const ringGeo = new THREE.RingGeometry(0.97, 1, 48);
    const ringMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.55, depthTest: false, side: THREE.DoubleSide });
    this.reticle = new THREE.Mesh(ringGeo, ringMat);
    this.reticle.renderOrder = 10;
    this.reticle.visible = false;
    this.scene.add(this.reticle);
    this.disposables.push(ringGeo, ringMat);

    const ro = new ResizeObserver(() => this.resize());
    ro.observe(host);
    this.observers.push(() => ro.disconnect());
    const io = new IntersectionObserver((e) => { this.onScreen = e[0]?.isIntersecting ?? true; this.syncLoop(); }, { threshold: 0.01 });
    io.observe(host);
    this.observers.push(() => io.disconnect());
    const vis = () => { this.visible = !document.hidden; this.syncLoop(); };
    document.addEventListener("visibilitychange", vis);
    this.observers.push(() => document.removeEventListener("visibilitychange", vis));
    const down = (e: PointerEvent) => { this.downAt = { x: e.clientX, y: e.clientY }; this.lastInteraction = performance.now(); };
    const up = (e: PointerEvent) => {
      const d = this.downAt;
      this.downAt = null;
      if (!d || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 5) return;
      this.opts.onSelect(this.pick(e.clientX, e.clientY));
    };
    const move = (e: PointerEvent) => {
      if (e.buttons) return;
      const id = this.pick(e.clientX, e.clientY);
      if (id !== this.hovered) { this.hovered = id; canvas.style.cursor = id ? "pointer" : "grab"; this.opts.onHover?.(id); this.wake(); }
    };
    const lost = (e: Event) => { e.preventDefault(); if (!this.disposed) this.opts.onContextLost?.(); };
    canvas.addEventListener("webglcontextlost", lost);
    this.observers.push(() => canvas.removeEventListener("webglcontextlost", lost));
    canvas.addEventListener("pointerdown", down);
    canvas.addEventListener("pointerup", up);
    canvas.addEventListener("pointermove", move);
    this.observers.push(() => { canvas.removeEventListener("pointerdown", down); canvas.removeEventListener("pointerup", up); canvas.removeEventListener("pointermove", move); });
    this.resize();
  }

  // ---- building ----
  private buildBackdrop() {
    const n = 1800;
    const pos = new Float32Array(n * 3), col = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const u = Math.random() * 2 - 1, a = Math.random() * Math.PI * 2, r = 900 + Math.random() * 300, s = Math.sqrt(1 - u * u);
      pos.set([Math.cos(a) * s * r, u * r, Math.sin(a) * s * r], i * 3);
      const warm = Math.random();
      col.set([0.8 + 0.2 * warm, 0.85, 1 - 0.25 * warm], i * 3);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    g.setAttribute("color", new THREE.BufferAttribute(col, 3));
    const m = new THREE.PointsMaterial({ size: 1.6, sizeAttenuation: false, vertexColors: true, transparent: true, opacity: 0.85, depthWrite: false });
    this.scene.add(this.sky);
    this.sky.add(new THREE.Points(g, m));
    this.disposables.push(g, m);
    const nebula = (colour: number, x: number, y: number, z: number, s: number, o: number) => {
      const hexs = `#${colour.toString(16).padStart(6, "0")}`;
      const tex = glowTexture(`${hexs}aa`, `${hexs}00`);
      const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, opacity: o, depthWrite: false, blending: THREE.AdditiveBlending });
      const sp = new THREE.Sprite(mat);
      sp.position.set(x, y, z);
      sp.scale.set(s, s, 1);
      this.sky.add(sp);
      this.disposables.push(tex, mat);
    };
    nebula(BACKDROP.nebulaA, -500, 120, -700, 1100, 0.55);
    nebula(BACKDROP.nebulaB, 600, -80, -600, 900, 0.5);
    nebula(0x7a2a5a, 100, 260, 700, 800, 0.25);
    // Shuttles: a flat six-sided dart, nose along +Z (12 triangles each), all in one instanced draw.
    const hull = new THREE.ConeGeometry(0.4, 1.4, 6).rotateX(Math.PI / 2).scale(1, 0.45, 1);
    const hullMat = new THREE.MeshLambertMaterial({ color: 0xc9ced6 });
    this.shuttles = new THREE.InstancedMesh(hull, hullMat, MAX_SHUTTLES);
    this.shuttles.frustumCulled = false;
    this.shuttles.count = 0;
    this.shuttles.visible = false;
    this.scene.add(this.shuttles);
    this.disposables.push(hull, hullMat, this.shuttles);
  }

  private buildLights() {
    const key = new THREE.DirectionalLight(BACKDROP.key, 2.1);
    key.position.set(70, 90, 50);
    const rim = new THREE.DirectionalLight(BACKDROP.rim, 1.1);
    rim.position.set(-80, 20, -90);
    const hemi = new THREE.HemisphereLight(0x8a96c8, 0x1c1410, 0.55);
    const core = new THREE.PointLight(0xffd9a0, 900, 0, 1.7);
    this.scene.add(key, rim, hemi, core);
  }

  private planetGeometry(style: WorldStyle, id: string, detail: number, radius: number): THREE.BufferGeometry {
    const g = new THREE.IcosahedronGeometry(radius, detail);
    const pos = g.attributes.position as THREE.BufferAttribute;
    const colours = new Float32Array(pos.count * 3);
    const base = new THREE.Color(style.base), accent = new THREE.Color(style.accent), tmp = new THREE.Color();
    const seed = seedOf(id);
    const v = new THREE.Vector3();
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).normalize();
      const { scale, height } = surfaceScale(v.x, v.y, v.z, seed, style.roughness);
      pos.setXYZ(i, v.x * radius * scale, v.y * radius * scale, v.z * radius * scale);
      tmp.copy(base).lerp(accent, Math.max(0, height - 0.45) * 0.9);
      colours.set([tmp.r, tmp.g, tmp.b], i * 3);
    }
    g.setAttribute("color", new THREE.BufferAttribute(colours, 3));
    g.computeVertexNormals();
    return g;
  }

  private makeAtmosphere(radius: number, glow: number): THREE.Mesh {
    const mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      uniforms: { glow: { value: new THREE.Color(glow) }, power: { value: 2.6 }, strength: { value: 1.15 } },
      vertexShader: "varying vec3 vN; varying vec3 vV; void main(){ vN = normalize(normalMatrix * normal); vec4 mv = modelViewMatrix * vec4(position,1.0); vV = normalize(-mv.xyz); gl_Position = projectionMatrix * mv; }",
      fragmentShader: "uniform vec3 glow; uniform float power; uniform float strength; varying vec3 vN; varying vec3 vV; void main(){ float f = pow(1.0 - clamp(dot(vN, vV), 0.0, 1.0), power); gl_FragColor = vec4(glow * f * strength, f); }",
    });
    const m = new THREE.Mesh(new THREE.SphereGeometry(radius * 1.16, 24, 16), mat);
    this.disposables.push(m.geometry, mat);
    return m;
  }

  private makeLandmarks(style: WorldStyle, radius: number, seed: number, count: number): THREE.Object3D[] {
    if (!count || !style.landmarks.length) return [];
    let a0 = (seed * 2654435761) >>> 0 || 1;
    const rand = () => { a0 = (a0 + 0x6d2b79f5) | 0; let t = Math.imul(a0 ^ (a0 >>> 15), 1 | a0); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    const per = new Map<LandmarkShape, THREE.Matrix4[]>();
    const up = new THREE.Vector3(0, 1, 0), n = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3();
    for (let i = 0; i < count; i++) {
      const shape = style.landmarks[Math.floor(rand() * style.landmarks.length)]!;
      const z = rand() * 2 - 1, a = rand() * Math.PI * 2, r = Math.sqrt(1 - z * z);
      n.set(r * Math.cos(a), z, r * Math.sin(a));
      const { scale } = surfaceScale(n.x, n.y, n.z, seed, style.roughness);
      const size = radius * (0.05 + rand() * 0.04);
      p.copy(n).multiplyScalar(radius * scale * 0.985);
      q.setFromUnitVectors(up, n);
      q.multiply(new THREE.Quaternion().setFromAxisAngle(up, rand() * Math.PI * 2));
      const m = new THREE.Matrix4().compose(p, q, s.set(size, size, size));
      per.set(shape, [...(per.get(shape) ?? []), m]);
    }
    const out: THREE.Object3D[] = [];
    const accent = new THREE.Color(style.accent);
    for (const [shape, mats] of per) {
      const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.6, metalness: 0.1, emissive: new THREE.Color(style.glow), emissiveIntensity: 0.18 });
      const mesh = new THREE.InstancedMesh(landmarkGeometry(shape), mat, mats.length);
      const tint = new THREE.Color();
      mats.forEach((mm, i) => { mesh.setMatrixAt(i, mm); mesh.setColorAt(i, tint.copy(accent).offsetHSL(0, 0, (rand() - 0.5) * 0.16)); });
      mesh.instanceMatrix.needsUpdate = true;
      this.disposables.push(mat);
      out.push(mesh);
    }
    return out;
  }

  private makeRing(radius: number, colour: number): THREE.Object3D {
    const group = new THREE.Group();
    for (const [a, b, o] of [[1.35, 1.58, 0.5], [1.64, 1.8, 0.3]] as const) {
      const g = new THREE.RingGeometry(radius * a, radius * b, 72);
      const m = new THREE.MeshBasicMaterial({ color: colour, transparent: true, opacity: o, side: THREE.DoubleSide, depthWrite: false });
      const mesh = new THREE.Mesh(g, m);
      mesh.rotation.x = Math.PI / 2;
      group.add(mesh);
      this.disposables.push(g, m);
    }
    group.rotation.set(0.3, 0, 0.18);
    return group;
  }

  private makeOzoStation(): THREE.Group {
    const g = new THREE.Group();
    const coreGeo = new THREE.IcosahedronGeometry(2.4, 2);
    const coreMat = new THREE.MeshStandardMaterial({ color: 0x24324f, emissive: 0xffe2a8, emissiveIntensity: 0.9, roughness: 0.4, metalness: 0.5, flatShading: true });
    const ringGeo = new THREE.TorusGeometry(4.3, 0.28, 8, 56);
    const ringMat = new THREE.MeshStandardMaterial({ color: 0x9db0d8, metalness: 0.8, roughness: 0.3, emissive: 0xffd479, emissiveIntensity: 0.25 });
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.rotation.x = Math.PI / 2;
    const spokeGeo = new THREE.CylinderGeometry(0.1, 0.1, 4.3, 5);
    const spokeMat = new THREE.MeshStandardMaterial({ color: 0xbcc8e8, metalness: 0.7, roughness: 0.4 });
    const spokes = new THREE.InstancedMesh(spokeGeo, spokeMat, 8);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), one = new THREE.Vector3(1, 1, 1);
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      q.setFromEuler(new THREE.Euler(0, 0, Math.PI / 2)).premultiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -a));
      p.set(Math.cos(a) * 2.15, 0, Math.sin(a) * 2.15);
      spokes.setMatrixAt(i, m.compose(p, q, one));
    }
    const winGeo = new THREE.BoxGeometry(0.34, 0.2, 0.34);
    const winMat = new THREE.MeshBasicMaterial({ color: 0xffe9b8 });
    const windows = new THREE.InstancedMesh(winGeo, winMat, 32);
    for (let i = 0; i < 32; i++) {
      const a = (i / 32) * Math.PI * 2;
      windows.setMatrixAt(i, m.compose(new THREE.Vector3(Math.cos(a) * 4.3, 0.32, Math.sin(a) * 4.3), new THREE.Quaternion(), one));
    }
    const haloTex = glowTexture("#ffe2a8cc", "#ffe2a800");
    const haloMat = new THREE.SpriteMaterial({ map: haloTex, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, opacity: 0.9 });
    const halo = new THREE.Sprite(haloMat);
    halo.scale.set(34, 34, 1);
    g.add(new THREE.Mesh(coreGeo, coreMat), ring, spokes, windows, halo);
    g.userData.spin = ring;
    this.disposables.push(coreGeo, coreMat, ringGeo, ringMat, spokeGeo, spokeMat, winGeo, winMat, haloTex, haloMat);
    return g;
  }

  private makeSysStation(): THREE.Group {
    const g = new THREE.Group();
    const hullGeo = new THREE.BoxGeometry(3.2, 1.6, 3.2);
    const hullMat = new THREE.MeshStandardMaterial({ color: 0x39424d, metalness: 0.8, roughness: 0.35, flatShading: true });
    const ringGeo = new THREE.TorusGeometry(3.4, 0.16, 6, 6);
    const ring = new THREE.Mesh(ringGeo, new THREE.MeshStandardMaterial({ color: 0x6c7b8a, metalness: 0.8, roughness: 0.4, flatShading: true }));
    ring.rotation.x = Math.PI / 2;
    const turretGeo = new THREE.BoxGeometry(0.7, 0.5, 0.7);
    const turretMat = new THREE.MeshStandardMaterial({ color: 0xff6a4a, emissive: 0xff6a4a, emissiveIntensity: 0.5 });
    const turrets = new THREE.InstancedMesh(turretGeo, turretMat, 6);
    const m = new THREE.Matrix4(), one = new THREE.Vector3(1, 1, 1);
    for (let i = 0; i < 6; i++) { const a = (i / 6) * Math.PI * 2; turrets.setMatrixAt(i, m.compose(new THREE.Vector3(Math.cos(a) * 3.4, 0.3, Math.sin(a) * 3.4), new THREE.Quaternion(), one)); }
    const radar = new THREE.Group();
    const dishGeo = new THREE.ConeGeometry(1.5, 0.5, 14, 1, true);
    const dishMat = new THREE.MeshStandardMaterial({ color: 0xc9ced6, metalness: 0.7, roughness: 0.3, side: THREE.DoubleSide });
    const dish = new THREE.Mesh(dishGeo, dishMat);
    dish.name = "dish";
    dish.position.y = 1.6;
    dish.rotation.x = Math.PI * 0.12;
    radar.add(dish);
    radar.userData.keep = true;
    const sweepGeo = new THREE.CircleGeometry(11, 20, 0, 0.55);
    const sweepMat = new THREE.MeshBasicMaterial({ color: 0xff6a4a, transparent: true, opacity: 0.16, side: THREE.DoubleSide, depthWrite: false });
    const sweep = new THREE.Mesh(sweepGeo, sweepMat);
    sweep.rotation.x = -Math.PI / 2;
    sweep.position.y = 0.2;
    radar.add(sweep);
    g.add(new THREE.Mesh(hullGeo, hullMat), ring, turrets, radar);
    g.userData.spin = radar;
    this.disposables.push(hullGeo, hullMat, ringGeo, turretGeo, turretMat, dishGeo, dishMat, sweepGeo, sweepMat);
    return g;
  }

  private makeBody(node: UniverseNode, place: Placement): Body {
    const mark = this.disposables.length;
    const style = styleFor(node.style);
    const planned = node.backing === "planned";
    const group = new THREE.Group();
    let spin: THREE.Object3D | null = null;
    let procedural: THREE.Object3D | null = null;
    const isStation = node.id === "agent:ozo" || node.id === "agent:sys";
    const radius = isStation ? place.radius : place.radius * WORLD_SCALE;
    if (node.id === "agent:ozo") { const s = this.makeOzoStation(); group.add(s); spin = s.userData.spin as THREE.Object3D; }
    else if (node.id === "agent:sys") { const s = this.makeSysStation(); group.add(s); spin = s.userData.spin as THREE.Object3D; }
    else if (planned) {
      const g = new THREE.IcosahedronGeometry(radius, 1);
      const m = new THREE.MeshBasicMaterial({ color: 0x6b7686, wireframe: true, transparent: true, opacity: 0.4 });
      group.add(new THREE.Mesh(g, m));
      this.disposables.push(g, m);
    } else {
      const detail = node.kind === "moon" ? 1 : node.kind === "service" || node.kind === "project" ? 2 : 3;
      const geo = this.planetGeometry(style, node.id, detail, radius);
      const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.88, metalness: 0.05, emissive: new THREE.Color(style.base), emissiveIntensity: 0.1 });
      const planet = new THREE.Mesh(geo, mat);
      this.disposables.push(geo, mat);
      group.add(planet);
      spin = planet;
      procedural = planet;
      this.makeLandmarks(style, radius, seedOf(node.id), node.kind === "moon" ? Math.min(8, style.landmarkCount) : style.landmarkCount).forEach((o) => planet.add(o));
      if (node.kind !== "moon" && node.kind !== "project" && node.kind !== "service") group.add(this.makeAtmosphere(radius, style.glow));
      if (node.kind !== "project" && node.kind !== "service") group.add(this.makeGlow(radius, style.glow, node.kind === "moon" ? 0.22 : 0.4));
      if (style.ring !== null && node.kind === "agent") group.add(this.makeRing(radius, style.ring));
    }
    // A state pip above the world, so state is visible at a distance. The label says it in words.
    const pipGeo = new THREE.OctahedronGeometry(Math.max(0.35, radius * 0.14));
    const pipMat = new THREE.MeshBasicMaterial({ color: STATE_COLOURS[node.state] });
    const pip = new THREE.Mesh(pipGeo, pipMat);
    pip.position.set(0, radius * 1.45 + 0.8, 0);
    group.add(pip);
    this.disposables.push(pipGeo, pipMat);
    group.position.copy(v3(place.pos));
    this.scene.add(group);
    const label = document.createElement("button");
    label.type = "button";
    label.className = "universe-label";
    label.style.cssText = "position:absolute;left:0;top:0;pointer-events:auto;white-space:nowrap;will-change:transform";
    label.dataset.nodeId = node.id;
    label.dataset.kind = node.kind;
    label.addEventListener("click", (e) => { e.stopPropagation(); this.opts.onSelect(node.id); });
    this.labelLayer.appendChild(label);
    // What this world made for itself (geometry, materials, small textures) is kept with it, so removing it frees exactly that.
    const own = this.disposables.splice(mark);
    const body: Body = { node, place, group, spin, pip, radius, planned, label, procedural, parts: null, own };
    if (isStation) void this.attachModel(body, `/universe/station_${node.id.slice(6)}.glb`, STATION_SCALE[node.id] ?? 3);
    else if (!planned && MODEL_STYLES.has(node.style)) void this.attachModel(body, `/universe/planet_${node.style}.glb`, radius);
    return body;
  }

  /** A soft additive halo: the cheap stand-in for bloom. One shared texture per colour, one sprite per world. */
  private makeGlow(radius: number, colour: number, opacity: number): THREE.Sprite {
    let tex = this.glowTextures.get(colour);
    if (!tex) {
      const hexs = `#${colour.toString(16).padStart(6, "0")}`;
      tex = glowTexture(`${hexs}cc`, `${hexs}00`);
      this.glowTextures.set(colour, tex);
      this.shared.push(tex);
    }
    const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, opacity, depthWrite: false, blending: THREE.AdditiveBlending });
    this.disposables.push(mat);
    const sprite = new THREE.Sprite(mat);
    sprite.scale.set(radius * 5.4, radius * 5.4, 1);
    sprite.userData.keep = true;
    return sprite;
  }

  private modelFor(url: string): Promise<THREE.Object3D | null> {
    let p = this.models.get(url);
    if (!p) {
      p = new GLTFLoader().loadAsync(url).then((g) => g.scene).catch(() => null);
      this.models.set(url, p);
    }
    return p;
  }

  /** Swaps the procedural stand-in for the Blender model once it has loaded. A failed load changes nothing. */
  private async attachModel(body: Body, url: string, scale: number) {
    const template = await this.modelFor(url);
    if (this.disposed || !template || this.bodies.get(body.node.id) !== body) return;
    const root = template.clone(true);
    root.scale.setScalar(scale);
    const levels: ModelParts["levels"] = [[], [], []];
    root.traverse((o) => {
      if (/_LOD2$/.test(o.name)) levels[2].push(o);
      else if (/_LOD1$/.test(o.name)) levels[1].push(o);
      else if (/_LOD0$/.test(o.name) || /^(Landmarks|Glow)_/.test(o.name)) levels[0].push(o);
      else if (/^Ring_/.test(o.name)) o.visible = false;
    });
    if (!levels[0].length) return;
    if (body.procedural) { body.group.remove(body.procedural); body.procedural = null; }
    if (body.node.id === "agent:ozo" || body.node.id === "agent:sys") {
      // Keep the halo and the radar sweep; the model replaces the hull.
      body.group.children[0]?.children.forEach((c) => { if (!c.userData.keep && !(c instanceof THREE.Sprite)) c.visible = false; if (c.userData.keep) c.getObjectByName("dish")?.removeFromParent(); });
    } else {
      body.spin = root;
    }
    body.group.add(root);
    body.parts = { levels, level: 1 };
    this.setDetail(body, 1, true);
    this.wake();
  }

  private setDetail(b: Body, level: 0 | 1 | 2, force = false) {
    if (!b.parts || (!force && b.parts.level === level)) return;
    b.parts.level = level;
    b.parts.levels.forEach((objs, i) => objs.forEach((o) => { o.visible = i === level; }));
  }

  /** The nearest few worlds show their detailed model and landmarks; middling ones the light surface; distant ones the lightest. */
  private updateDetail() {
    const list: { b: Body; d: number }[] = [];
    for (const b of this.bodies.values()) if (b.parts && b.group.visible) list.push({ b, d: this.camera.position.distanceTo(b.group.position) });
    list.sort((x, y) => x.d - y.d);
    list.forEach(({ b, d }, i) => this.setDetail(b, this.closeup ? 0 : i < MAX_NEAR && d < b.radius * NEAR_RADII ? 0 : d > b.radius * FAR_RADII ? 2 : 1));
  }

  /** Removes a world and frees what it made. Cached or shared model resources are never touched here. */
  private freeBody(b: Body) {
    this.scene.remove(b.group);
    b.own.forEach((d) => d.dispose());
    b.own = [];
    b.parts = null;
    b.label.remove();
  }

  private clearEdges() {
    for (const l of this.edgeLines) { this.scene.remove(l); l.geometry.dispose(); (l.material as THREE.Material).dispose(); }
    this.edgeLines = [];
    for (const b of this.beads) { this.scene.remove(b.mesh); b.mesh.geometry.dispose(); (b.mesh.material as THREE.Material).dispose(); }
    this.beads = [];
  }

  private rebuildEdges() {
    this.clearEdges();
    if (!this.graph) return;
    type Bucket = { pts: number[]; cols: number[] };
    const buckets: Record<"solid" | "dashed" | "interrupted" | "dotted", Bucket> = { solid: { pts: [], cols: [] }, dashed: { pts: [], cols: [] }, interrupted: { pts: [], cols: [] }, dotted: { pts: [], cols: [] } };
    for (const e of this.graph.edges) {
      const a = this.bodies.get(e.from), b = this.bodies.get(e.to);
      if (!a || !b || !this.isVisible(a.node) || !this.isVisible(b.node) || this.closeup) continue;
      const look = EDGE_LOOK[e.kind];
      const c = new THREE.Color(look.colour);
      const bk = buckets[look.dash];
      bk.pts.push(a.group.position.x, a.group.position.y, a.group.position.z, b.group.position.x, b.group.position.y, b.group.position.z);
      bk.cols.push(c.r, c.g, c.b, c.r, c.g, c.b);
      // A bead travels only along a real recorded task or handoff.
      if (e.kind === "task" || e.kind === "handoff") {
        const mesh = new THREE.Mesh(new THREE.SphereGeometry(0.55, 8, 6), new THREE.MeshBasicMaterial({ color: look.colour }));
        this.scene.add(mesh);
        this.beads.push({ from: e.from, to: e.to, mesh });
      }
    }
    const make = (bk: Bucket, dash: [number, number] | null, opacity: number) => {
      if (!bk.pts.length) return;
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.Float32BufferAttribute(bk.pts, 3));
      g.setAttribute("color", new THREE.Float32BufferAttribute(bk.cols, 3));
      const m = dash
        ? new THREE.LineDashedMaterial({ vertexColors: true, dashSize: dash[0], gapSize: dash[1], transparent: true, opacity })
        : new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity });
      const l = new THREE.LineSegments(g, m);
      if (dash) l.computeLineDistances();
      this.scene.add(l);
      this.edgeLines.push(l);
    };
    make(buckets.solid, null, 0.9);
    make(buckets.dashed, [1.4, 1.2], 0.8);
    make(buckets.interrupted, [3.2, 1.6], 0.95);
    make(buckets.dotted, [0.25, 1.1], 0.5);
  }

  private isVisible(n: UniverseNode): boolean {
    return !n.parent || this.expanded.has(n.parent);
  }

  // ---- public API ----
  setGraph(graph: UniverseGraph, placements: Map<string, Placement>) {
    if (this.disposed) return;
    this.graph = graph;
    this.placements = placements;
    const keep = new Set(graph.nodes.map((n) => n.id));
    for (const [id, b] of this.bodies) {
      if (!keep.has(id)) { this.freeBody(b); this.bodies.delete(id); }
    }
    for (const n of graph.nodes) {
      const place = placements.get(n.id);
      if (!place) continue;
      const old = this.bodies.get(n.id);
      if (old && old.node.state === n.state && old.node.backing === n.backing && old.node.kind === n.kind) {
        old.node = n;
        continue;
      }
      if (old) this.freeBody(old);
      this.bodies.set(n.id, this.makeBody(n, place));
    }
    this.syncVisibility();
    this.rebuildEdges();
    this.shuttleList = shuttlesFor(shuttleRoutes(graph.edges)).slice(0, MAX_SHUTTLES);
    if (!this.frameDone) { this.frameDone = true; this.frameAll(true); }
    this.wake();
  }

  setExpanded(ids: Set<string>) { this.expanded = ids; this.syncVisibility(); this.rebuildEdges(); this.wake(); }
  private syncVisibility() { for (const b of this.bodies.values()) b.group.visible = this.isVisible(b.node) && (!this.closeup || b.node.id === this.closeup); }
  setSelected(id: string | null) { this.selected = id; this.wake(); }

  setPlans(plans: TravelPlan[]) {
    for (const p of plans) {
      let c = this.characters.get(p.character);
      const homeBody = this.bodies.get(p.home);
      if (!homeBody) continue;
      if (!c) {
        const mat = new THREE.SpriteMaterial({ transparent: true, depthTest: false, opacity: 0 });
        const sprite = new THREE.Sprite(mat);
        sprite.center.set(0.5, 0);
        sprite.renderOrder = 5;
        this.scene.add(sprite);
        const hp = homePoint(homeBody.place);
        c = { id: p.character, sprite, walker: { pos: { ...hp }, phase: "home" }, plan: p, home: hp, ready: false };
        this.characters.set(p.character, c);
        this.loadPortrait(c);
      }
      c.plan = p;
      c.home = homePoint(homeBody.place);
    }
    for (const [id, c] of this.characters) if (!plans.some((p) => p.character === id)) { this.scene.remove(c.sprite); (c.sprite.material as THREE.SpriteMaterial).dispose(); this.characters.delete(id); }
    this.wake();
  }

  private loadPortrait(c: CharacterSprite) {
    const url = c.id === "sys" ? "/characters/v0.1/sys/sys-still.png" : `/characters/v0.1/characters/${c.id}.png`;
    this.portraits.request(url, () => !this.disposed && this.characters.get(c.id) === c, (t) => {
      const mat = c.sprite.material as THREE.SpriteMaterial;
      mat.map = t;
      mat.opacity = 1;
      mat.needsUpdate = true;
      const img = t.image as { width: number; height: number };
      const h = c.id === "ozo" ? 9 : 7.2;
      c.sprite.scale.set(h * (img.width / img.height), h, 1);
      c.ready = true;
      this.wake();
    });
  }


  // ---- ships and beacons ----
  private iconTexture(): THREE.Texture {
    if (this.shipIcon) return this.shipIcon;
    const c = document.createElement("canvas");
    c.width = c.height = 64;
    const g = c.getContext("2d")!;
    g.fillStyle = "#ffffff";
    g.beginPath(); g.moveTo(32, 6); g.lineTo(54, 56); g.lineTo(32, 44); g.lineTo(10, 56); g.closePath(); g.fill();
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    this.shipIcon = t;
    this.shared.push(t);
    return t;
  }

  /** A docked ship rests on a pad beside its home world, opposite the resident character. */
  private dockPoint(home: Body): Vec3 {
    const r = home.radius, p = home.group.position;
    return { x: p.x - r * 1.45, y: p.y + r * 0.35, z: p.z + r * 1.05 };
  }

  setShips(views: ShipView[]) {
    if (this.disposed) return;
    const keep = new Set(views.map((v) => v.ship));
    for (const [id, s] of this.ships) if (!keep.has(id as never)) this.freeShip(s, id);
    for (const v of views) {
      let s = this.ships.get(v.ship);
      const home = this.bodies.get(v.home);
      if (!home) continue;
      if (!s) {
        const style = SHIP_STYLES[v.ship]!;
        const mat = new THREE.SpriteMaterial({ map: this.iconTexture(), color: style.accent, transparent: true, depthTest: false, opacity: 0.95 });
        const icon = new THREE.Sprite(mat);
        icon.renderOrder = 6;
        icon.visible = false;
        const root = new THREE.Group();
        root.visible = false;
        this.scene.add(root, icon);
        const pos = this.dockPoint(home);
        s = { id: v.ship, root, levels: [[], []], icon, view: v, pos, walker: { pos: { ...pos }, phase: "home" }, size: 3.2 * style.scale, loaded: false, level: 2 };
        this.ships.set(v.ship, s);
        if (!this.opts.lowResource) void this.loadShip(s);
      }
      s.view = v;
    }
    this.wake();
  }

  private async loadShip(s: ShipSprite) {
    const template = await this.modelFor(`/universe/ship_${s.id}.glb`);
    if (this.disposed || !template || this.ships.get(s.id) !== s) return;
    const root = template.clone(true);
    root.scale.setScalar(s.size / 2);
    root.traverse((o) => { if (/_LOD0$/.test(o.name)) s.levels[0].push(o); else if (/_LOD1$/.test(o.name)) s.levels[1].push(o); });
    if (!s.levels[0].length) return;
    s.root.add(root);
    s.loaded = true;
    this.wake();
  }

  private freeShip(s: ShipSprite, id: string) {
    this.scene.remove(s.root, s.icon);
    (s.icon.material as THREE.SpriteMaterial).dispose();
    this.ships.delete(id);
  }

  setBeacons(list: Beacon[]) {
    if (this.disposed) return;
    for (const b of this.beacons) this.scene.remove(b.mesh);
    this.beacons = [];
    if (!this.beaconMats) {
      const geo = new THREE.SphereGeometry(0.55, 10, 8);
      this.beaconMats = { geo, real: new THREE.MeshBasicMaterial({ color: 0xffb02e }), demo: new THREE.MeshBasicMaterial({ color: 0x8a7a55, transparent: true, opacity: 0.45 }) };
      this.shared.push(geo, this.beaconMats.real, this.beaconMats.demo);
    }
    for (const b of list) {
      const mesh = new THREE.Mesh(this.beaconMats.geo, b.demo ? this.beaconMats.demo : this.beaconMats.real);
      mesh.userData.node = b.node;
      this.scene.add(mesh);
      this.beacons.push({ node: b.node, mesh, demo: b.demo });
    }
    this.wake();
  }

  /** Ships are posed by what the records say: docked at home, or beside the destination while a journey is recorded. */
  private advanceShips(dt: number, t: number, ambient: boolean) {
    const amb = (b: Body): AmbientBody => ({ id: b.node.id, pos: pos3(b.group), radius: b.radius });
    const near: AmbientBody[] = [];
    if (ambient) for (const b of this.bodies.values()) if (b.group.visible && !b.planned) near.push(amb(b));
    for (const s of this.ships.values()) {
      const home = this.bodies.get(s.view.home);
      const at = this.bodies.get(s.view.at);
      if (!home) continue;
      // Ambient idling: only a ship its records leave docked, available and journey-free, once any recorded return is over.
      s.idling = ambient && mayIdle(s.view) && (!!s.idling || s.walker.phase === "home");
      if (s.idling) {
        const pose = idleShip(s.id, t, amb(home), near.filter((b) => b.id !== home.node.id));
        // Chases the idle pose (it moves far slower than this), so leaving the dock pad is a short glide, not a jump.
        s.walker = stepWalker(s.walker, pose.pos, null, dt, 20);
        const p = s.walker.pos;
        s.root.position.set(p.x, p.y, p.z);
        s.icon.position.copy(s.root.position);
        s.root.lookAt(p.x + pose.heading.x, p.y + pose.heading.y, p.z + pose.heading.z);
      }
      const dock = this.dockPoint(home);
      let goal = dock;
      if (s.view.status === "in_transit" && at && at.group.visible) {
        const v = visitPoint(pos3(home.group), { ...at.place, pos: pos3(at.group) });
        goal = { x: v.x + 1.8, y: v.y + 0.9, z: v.z + 0.6 };
      }
      if (!s.idling) {
        // Reduced motion: no tween. The ship simply is where the record says.
        s.walker = this.opts.reducedMotion ? { pos: { ...goal }, phase: s.view.status === "in_transit" ? "there" : "home" } : stepWalker(s.walker, dock, s.view.status === "in_transit" ? goal : null, dt, 20);
        const bob = ambient && s.walker.phase !== "outbound" ? Math.sin(t * 1.3 + dock.x) * 0.08 : 0;
        s.root.position.set(s.walker.pos.x, s.walker.pos.y + bob, s.walker.pos.z);
        s.icon.position.copy(s.root.position);
        // Nose toward where it is heading; docked ships face outward from their world.
        const target = s.walker.phase === "outbound" ? goal : s.walker.phase === "returning" ? dock : { x: s.walker.pos.x + (s.walker.pos.x - home.group.position.x), y: s.walker.pos.y, z: s.walker.pos.z + (s.walker.pos.z - home.group.position.z) };
        if (!(Math.abs(target.x - s.walker.pos.x) < 1e-3 && Math.abs(target.z - s.walker.pos.z) < 1e-3)) s.root.lookAt(target.x, s.walker.pos.y, target.z);
      }
      const visible = home.group.visible && (!this.closeup || this.closeup === s.view.at);
      const d = this.camera.position.distanceTo(s.root.position);
      const level = !visible ? 2 : shipLevel(d, s.size, { lowResource: this.opts.lowResource || !s.loaded });
      s.level = level;
      s.root.visible = visible && level < 2;
      s.levels[0].forEach((o) => { o.visible = level === 0; });
      s.levels[1].forEach((o) => { o.visible = level === 1; });
      s.icon.visible = visible && level === 2;
      const k = Math.max(2.2, d * 0.028);
      s.icon.scale.set(k, k, 1);
      (s.icon.material as THREE.SpriteMaterial).opacity = s.view.available ? 0.95 : 0.35;
      (s.icon.material as THREE.SpriteMaterial).color.setHex(SHIP_STYLES[s.id]!.accent);
    }
    for (const b of this.beacons) {
      const body = this.bodies.get(b.node);
      b.mesh.visible = !!body && body.group.visible && (!this.closeup || this.closeup === b.node);
      if (!body) continue;
      b.mesh.position.set(body.group.position.x + body.radius * 0.9, body.group.position.y + body.radius * 1.7 + 1, body.group.position.z);
      b.mesh.scale.setScalar(!b.demo && ambient ? 1 + 0.3 * Math.sin(t * 4) : 1);
    }
  }

  /** Idle shuttles wander the drawn links. Hidden under reduced motion, in a close-up, or when either end world is hidden. */
  private advanceShuttles(t: number, ambient: boolean) {
    let n = 0;
    const d = this.dummy;
    if (ambient && !this.closeup) for (const r of this.shuttleList) {
      const a = this.bodies.get(r.from), b = this.bodies.get(r.to);
      if (!a || !b || !a.group.visible || !b.group.visible || a.planned || b.planned) continue;
      const p = shuttlePose(r, { id: r.from, pos: pos3(a.group), radius: a.radius }, { id: r.to, pos: pos3(b.group), radius: b.radius }, t);
      if (!p.visible) continue;
      d.position.set(p.pos.x, p.pos.y, p.pos.z);
      d.lookAt(p.pos.x + p.heading.x, p.pos.y + p.heading.y, p.pos.z + p.heading.z);
      // About an eighth of the smaller world, but never smaller than a few pixels from where the camera is.
      d.scale.setScalar(Math.max(0.12 * Math.min(a.radius, b.radius), this.camera.position.distanceTo(d.position) * 0.008));
      d.updateMatrix();
      this.shuttles.setMatrixAt(n++, d.matrix);
    }
    this.shuttles.count = n;
    this.shuttles.visible = n > 0;
    this.shuttles.instanceMatrix.needsUpdate = true;
  }

  // ---- planet close-up ----
  /** Flies in to a world and shows its facilities as miniature scenery. Everything else is hidden until `exitCloseup`. */
  enterCloseup(id: string) {
    const b = this.bodies.get(id);
    if (!b || this.disposed) return;
    this.exitCloseup(true);
    this.closeup = id;
    const group = new THREE.Group();
    const own: { dispose(): void }[] = [];
    const labels: { el: HTMLElement; pos: THREE.Vector3 }[] = [];
    const style = styleFor(b.node.style);
    const facilities = facilitiesFor(b.node.style);
    const seed = seedOf(id);
    const mat = new THREE.MeshStandardMaterial({ color: style.accent, roughness: 0.6, metalness: 0.15, emissive: new THREE.Color(style.glow), emissiveIntensity: 0.3 });
    own.push(mat);
    const dir = new THREE.Vector3(0.18, 0.42, 0.89).normalize();
    const side = new THREE.Vector3(0, 1, 0).cross(dir).normalize();
    const up = new THREE.Vector3().crossVectors(dir, side).normalize();
    const q = new THREE.Quaternion(), yAxis = new THREE.Vector3(0, 1, 0);
    facilities.forEach((f, i) => {
      const spread = facilities.length > 1 ? i / (facilities.length - 1) - 0.5 : 0;
      const n = dir.clone().addScaledVector(side, spread * 0.95).addScaledVector(up, (i % 2 ? 0.14 : -0.1)).normalize();
      const { scale } = surfaceScale(n.x, n.y, n.z, seed, style.roughness);
      const size = b.radius * 0.14;
      const mesh = new THREE.Mesh(landmarkGeometry(f.shape), mat);
      mesh.position.copy(n).multiplyScalar(b.radius * scale * 0.97);
      q.setFromUnitVectors(yAxis, n);
      mesh.quaternion.copy(q);
      mesh.scale.setScalar(size);
      group.add(mesh);
      const el = document.createElement("span");
      el.className = "universe-label universe-facility";
      el.setAttribute("aria-hidden", "true");
      el.style.cssText = "position:absolute;left:0;top:0;pointer-events:none;white-space:nowrap;display:none";
      el.textContent = f.name;
      this.labelLayer.appendChild(el);
      labels.push({ el, pos: mesh.position.clone().addScaledVector(n, size * 2.2) });
    });
    b.group.add(group);
    this.stage = { group, owner: b, own, labels };
    this.controls.minDistance = b.radius * 1.3;
    this.controls.maxDistance = b.radius * 8;
    this.syncVisibility();
    this.rebuildEdges();
    const target = new THREE.Vector3();
    b.group.getWorldPosition(target);
    this.flyTo(target, b.radius * 4.3, false, 0.3, dir);
  }

  exitCloseup(silent = false) {
    if (this.stage) {
      this.stage.owner.group.remove(this.stage.group);
      this.stage.own.forEach((d) => d.dispose());
      this.stage.labels.forEach((l) => l.el.remove());
      this.stage = null;
    }
    if (!this.closeup) return;
    this.closeup = null;
    this.controls.minDistance = 6;
    this.controls.maxDistance = 560;
    this.syncVisibility();
    this.rebuildEdges();
    if (!silent) this.wake();
  }
  get inCloseup(): string | null { return this.closeup; }

  /** The default view: a gentle tilt from the front-left, so near worlds sit low and large and far ones sit high and small. */
  frameAll(instant = false) {
    this.flyTo(new THREE.Vector3(0, 0, 0), this.fitDistance(), instant, 0.5, new THREE.Vector3(0.3, 0.5, 0.81));
  }

  /** How far back the camera must be for every top-level world (and its ring) to sit inside the view with a margin. */
  private fitDistance(): number {
    const dir = new THREE.Vector3(0.3, 0.5, 0.81).normalize();
    const elev = Math.asin(dir.y);
    let rx = 20, rz = 20;
    for (const b of this.bodies.values()) {
      if (b.node.parent || !b.group.visible) continue;
      rx = Math.max(rx, Math.abs(b.group.position.x) + b.radius * 1.5);
      rz = Math.max(rz, Math.abs(b.group.position.z) + b.radius * 1.5);
    }
    const tanV = Math.tan((this.camera.fov * Math.PI) / 360), tanH = tanV * Math.max(0.3, this.camera.aspect);
    const needX = rx / tanH, needY = (rz * Math.sin(elev) + 14) / tanV;
    return Math.max(60, 1.1 * Math.max(needX, needY) + rz * 0.3);
  }

  focusNode(id: string | null, instant = false) {
    if (!id) return this.frameAll(instant);
    const b = this.bodies.get(id);
    if (!b) return;
    const p = new THREE.Vector3();
    b.group.getWorldPosition(p);
    this.flyTo(p, framingDistance(b.radius), instant, 0.38);
  }

  private flyTo(target: THREE.Vector3, distance: number, instant: boolean, elevation: number, fixedDir?: THREE.Vector3) {
    const dir = fixedDir ? fixedDir.clone() : this.camera.position.clone().sub(this.controls.target);
    if (dir.lengthSq() < 1e-6) dir.set(0, 0.6, 1);
    dir.normalize();
    dir.y = Math.max(dir.y, elevation * 0.8);
    dir.normalize();
    const toPos = target.clone().add(dir.multiplyScalar(distance));
    if (instant || this.opts.reducedMotion) {
      this.camera.position.copy(toPos);
      this.controls.target.copy(target);
      this.controls.update();
    } else {
      this.tween = { fromPos: this.camera.position.clone(), toPos, fromTarget: this.controls.target.clone(), toTarget: target.clone(), start: performance.now(), ms: 900 };
    }
    this.wake();
  }

  getStats(): SceneStats {
    const s = [...this.cpu].sort((a, b) => a - b);
    const avg = s.length ? s.reduce((a, b) => a + b, 0) / s.length : 0;
    const w = this.fpsWindow;
    const span = w.length > 1 ? w[w.length - 1]! - w[0]! : 0;
    const info = this.renderer.info;
    return { cpuMsAvg: avg, cpuMsP95: s.length ? s[Math.floor(s.length * 0.95)]! : 0, frames: this.frames, drawCalls: info.render.calls, triangles: info.render.triangles, geometries: info.memory.geometries, textures: info.memory.textures, pixelRatio: this.renderer.getPixelRatio(), fps: span > 0 ? ((w.length - 1) / span) * 1000 : 0 };
  }

  /** For the measurement script only: where the camera is. */
  cameraDebug() { return { distance: this.camera.position.distanceTo(this.controls.target), tweening: !!this.tween, target: this.controls.target.toArray() }; }
  /** For the measurement script only: renders once and reads the canvas in the same task, so the image is never stale. */
  snapshot(): string { this.updateDetail(); this.updateLabels(); this.renderer.render(this.scene, this.camera); return this.canvas.toDataURL("image/png"); }
  resetStats() { this.cpu = []; this.fpsWindow = []; this.frames = 0; }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.running = false;
    cancelAnimationFrame(this.raf);
    this.observers.forEach((f) => f());
    this.controls.dispose();
    this.exitCloseup(true);
    for (const [id, sh] of [...this.ships]) this.freeShip(sh, id);
    for (const b of this.beacons) this.scene.remove(b.mesh);
    this.beacons = [];
    this.clearEdges();
    this.disposables.forEach((d) => d.dispose());
    for (const p of this.models.values()) void p.then((m) => m?.traverse((o) => { const mesh = o as THREE.Mesh; if (mesh.isMesh) { mesh.geometry.dispose(); (Array.isArray(mesh.material) ? mesh.material : [mesh.material]).forEach((x) => x.dispose()); } }));
    this.portraits.dispose();
    for (const c of this.characters.values()) (c.sprite.material as THREE.SpriteMaterial).dispose();
    for (const b of this.bodies.values()) { b.own.forEach((d) => d.dispose()); b.label.remove(); b.parts = null; }
    this.shared.forEach((d) => d.dispose());
    this.bodies.clear();
    this.characters.clear();
    this.models.clear();
    this.graph = null;
    this.scene.clear();
    this.labelLayer.remove();
    this.renderer.dispose();
  }

  // ---- loop ----
  private resize() {
    const w = Math.max(1, this.host.clientWidth), h = Math.max(1, this.host.clientHeight);
    this.renderer.setSize(w, h, false);
    this.canvas.style.width = "100%";
    this.canvas.style.height = "100%";
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.wake();
  }

  private pick(clientX: number, clientY: number): string | null {
    const rect = this.canvas.getBoundingClientRect();
    const x = clientX - rect.left, y = clientY - rect.top;
    let best: string | null = null, bestD = Infinity;
    const p = new THREE.Vector3();
    for (const b of this.bodies.values()) {
      if (!b.group.visible) continue;
      b.group.getWorldPosition(p);
      const d3 = p.distanceTo(this.camera.position);
      p.project(this.camera);
      if (p.z > 1) continue;
      const sx = (p.x * 0.5 + 0.5) * rect.width, sy = (-p.y * 0.5 + 0.5) * rect.height;
      const px = Math.max(14, ((b.radius * 1.2) / (d3 * Math.tan((this.camera.fov * Math.PI) / 360))) * rect.height * 0.5);
      const d = Math.hypot(sx - x, sy - y);
      if (d <= px && d < bestD) { best = b.node.id; bestD = d; }
    }
    return best;
  }

  private wake() { if (this.disposed) return; this.dirty = true; this.lastInteraction = performance.now(); this.syncLoop(); }

  private syncLoop() {
    if (this.disposed) return;
    const want = this.visible && this.onScreen;
    if (want && !this.running) { this.running = true; this.raf = requestAnimationFrame(this.tick); }
    if (!want && this.running) { this.running = false; cancelAnimationFrame(this.raf); }
  }

  private tick = (now: number) => {
    if (!this.running) return;
    const ambient = !this.opts.reducedMotion;
    if (!ambient && !this.dirty && !this.tween) { this.running = false; return; } // on-demand loop: nothing changed, so stop until woken
    const idle = now - this.lastInteraction > IDLE_AFTER_MS;
    const minGap = this.tween || this.downAt ? 0 : ambient ? 1000 / (idle ? IDLE_FPS : AMBIENT_FPS) : 0;
    this.raf = requestAnimationFrame(this.tick);
    if (now - this.lastFrame < minGap - 2) return;
    const dt = Math.min(0.1, (now - this.lastFrame) / 1000 || 0.016);
    this.lastFrame = now;
    this.advance(dt, now, ambient);
    this.controls.update();
    const t0 = performance.now();
    this.updateDetail();
    this.updateLabels();
    this.renderer.render(this.scene, this.camera);
    this.cpu.push(performance.now() - t0);
    if (this.cpu.length > 240) this.cpu.shift();
    this.fpsWindow.push(now);
    if (this.fpsWindow.length > 90) this.fpsWindow.shift();
    this.frames++;
    this.dirty = false;
  };

  private advance(dt: number, now: number, ambient: boolean) {
    if (this.tween) {
      const k = Math.min(1, (now - this.tween.start) / this.tween.ms);
      const e = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
      this.camera.position.lerpVectors(this.tween.fromPos, this.tween.toPos, e);
      this.controls.target.lerpVectors(this.tween.fromTarget, this.tween.toTarget, e);
      if (k >= 1) this.tween = null;
    }
    if (ambient) this.clockT += dt;
    const t = this.clockT;
    for (const b of this.bodies.values()) {
      if (b.node.parent && b.place.orbit) {
        const parent = this.bodies.get(b.node.parent);
        if (parent) b.group.position.copy(v3(moonPosition(pos3(parent.group), b.place.orbit, t * (0.25 / Math.sqrt(b.place.orbit.radius)))));
      }
      // A modelled world sways instead of turning all the way round, so its landmarks stay on the side facing the camera.
      if (b.spin && ambient) b.spin.rotation.y = b.node.id === "agent:sys" ? t * 1.6 : b.parts ? Math.sin(t * 0.12 + b.place.pos.x) * 0.55 : t * 0.08 + b.place.pos.x;
      if (b.pip) { b.pip.rotation.y = t * 1.5; b.pip.scale.setScalar(b.node.state === "degraded" && ambient ? 1 + 0.25 * Math.sin(t * 5) : 1); }
    }
    for (const c of this.characters.values()) {
      const plan = c.plan;
      const homeBody = this.bodies.get(plan?.home ?? "");
      const dest = plan?.destination ? this.bodies.get(plan.destination) : undefined;
      const home = homeBody ? homePoint({ ...homeBody.place, pos: pos3(homeBody.group) }) : c.home;
      const destPoint = dest && homeBody && dest.group.visible ? visitPoint(pos3(homeBody.group), { ...dest.place, pos: pos3(dest.group) }) : null;
      c.walker = this.opts.reducedMotion ? { pos: { ...(destPoint ?? home) }, phase: destPoint ? "there" : "home" } : stepWalker(c.walker, home, destPoint, dt);
      const bob = ambient && plan?.activity === "decorative-idle" ? Math.sin(t * 1.6 + c.home.x) * 0.12 : 0;
      c.sprite.position.set(c.walker.pos.x, c.walker.pos.y + bob, c.walker.pos.z);
      c.sprite.visible = !this.closeup || plan?.home === this.closeup;
      (c.sprite.material as THREE.SpriteMaterial).opacity = c.ready ? (plan?.activity === "decorative-idle" ? 0.62 : 1) : 0;
    }
    for (const bead of this.beads) {
      const a = this.bodies.get(bead.from), b = this.bodies.get(bead.to);
      if (!a || !b) continue;
      bead.mesh.position.lerpVectors(a.group.position, b.group.position, ambient ? (t * 0.35) % 1 : 0.5);
    }
    this.advanceShips(dt, t, ambient);
    this.advanceShuttles(t, ambient);
    // The sky turns about once an hour while ambient; under reduced motion clockT never moves, so it holds still.
    this.sky.rotation.y = (t / 3600) * Math.PI * 2;
    const sel = this.selected ? this.bodies.get(this.selected) : null;
    this.reticle.visible = !!sel && sel.group.visible && !this.closeup;
    if (sel) {
      this.reticle.position.copy(sel.group.position);
      this.reticle.scale.setScalar(sel.radius * 1.35 + 0.8);
      this.reticle.quaternion.copy(this.camera.quaternion);
    }
  }

  /** How much a label matters when two collide. The selection and agents always win; small things give way first. */
  private labelPriority(b: Body): number {
    const id = b.node.id;
    if (id === this.selected) return 1000;
    if (id === this.hovered) return 900;
    if (b.node.kind === "agent" || b.node.kind === "station") return 800;
    if (b.node.parent && b.node.parent === this.selected) return 700;
    const base: Record<string, number> = { system: 500, business: 450, service: 250, project: 200, moon: 180 };
    return (base[b.node.kind] ?? 300) - (b.planned ? 60 : 0);
  }

  private updateLabels() {
    const W = this.host.clientWidth, H = this.host.clientHeight;
    const p = new THREE.Vector3();
    this.edgeLabel.style.display = "none";
    if (this.stage) {
      // Facility labels: placed left to right, and any that would overlap another is nudged down until it sits clear.
      const spots: { x: number; y: number; el: HTMLElement }[] = [];
      for (const f of this.stage.labels) {
        const w = this.stage.owner.group.localToWorld(f.pos.clone()).project(this.camera);
        if (w.z > 1) { f.el.style.display = "none"; continue; }
        spots.push({ x: (w.x * 0.5 + 0.5) * W, y: (-w.y * 0.5 + 0.5) * H, el: f.el });
      }
      spots.sort((a, b) => a.x - b.x);
      const boxes: { x0: number; x1: number; y0: number; y1: number }[] = [];
      for (const sp of spots) {
        const wd = sp.el.textContent!.length * 6.6 + 22;
        let y = sp.y;
        for (let tries = 0; tries < 12; tries++) {
          const r = { x0: sp.x - wd / 2 - 3, x1: sp.x + wd / 2 + 3, y0: y - 25, y1: y + 3 };
          if (!boxes.some((q) => r.x0 < q.x1 && r.x1 > q.x0 && r.y0 < q.y1 && r.y1 > q.y0)) { boxes.push(r); break; }
          y += 26;
        }
        sp.el.style.display = "";
        sp.el.style.transform = `translate(${sp.x.toFixed(1)}px,${y.toFixed(1)}px) translate(-50%, -100%)`;
      }
      // The world's own label would sit on top of the facilities, and the heading already names it.
      if (this.closeup) { const own = this.bodies.get(this.closeup); if (own) own.label.style.display = "none"; }
    }
    type Cand = { b: Body; x: number; y: number; lift: number; dist: number; prio: number; text: string };
    const cands: Cand[] = [];
    for (const b of this.bodies.values()) {
      const l = b.label;
      l.style.display = "none";
      if (!b.group.visible || this.closeup) continue;
      p.copy(b.group.position).project(this.camera);
      if (p.z > 1) continue;
      const dist = this.camera.position.distanceTo(b.group.position);
      // Small things name themselves only when close or picked, so the whole-system view stays readable.
      const small = b.node.kind === "moon" || b.node.kind === "project" || b.node.kind === "service" || b.node.kind === "business";
      if (small && !(dist < 55 || this.selected === b.node.id || this.hovered === b.node.id || b.node.parent === this.selected)) continue;
      const plan = this.characters.get(b.node.character ?? "")?.plan;
      const note = plan ? (plan.activity === "away" || plan.activity === "working" ? " · working" : plan.activity === "waiting" ? " · waiting" : "") : "";
      const lift = Math.round(Math.min(46, (b.radius * 520) / Math.max(dist, 1) + 14));
      cands.push({ b, x: (p.x * 0.5 + 0.5) * W, y: (-p.y * 0.5 + 0.5) * H, lift, dist, prio: this.labelPriority(b), text: `${b.node.label}${b.planned ? " (planned)" : ""}${note}` });
    }
    // Highest priority first. Each label takes its box unless it overlaps one already placed; a lower-priority label that
    // collides tries a shortened form once, then waits until there is room (closer zoom, or hover).
    cands.sort((u, v) => v.prio - u.prio || u.dist - v.dist);
    const placed: { x0: number; y0: number; x1: number; y1: number }[] = [];
    const box = (c: Cand, text: string) => {
      const w = text.length * 6.6 + 22, h = 22;
      return { x0: c.x - w / 2 - 3, x1: c.x + w / 2 + 3, y0: c.y - c.lift - h - 3, y1: c.y - c.lift + 3 };
    };
    const hits = (r: { x0: number; y0: number; x1: number; y1: number }) => placed.some((q) => r.x0 < q.x1 && r.x1 > q.x0 && r.y0 < q.y1 && r.y1 > q.y0);
    const short = (s: string) => { const w = s.split(" ")[0] ?? s; return w.length > 11 ? `${w.slice(0, 10)}…` : w; };
    for (const c of cands) {
      const always = c.prio >= 800;
      let text = c.text, r = box(c, text);
      if (!always && hits(r)) {
        const abbreviated = short(c.b.node.label);
        const r2 = box(c, abbreviated);
        if (abbreviated === c.text || hits(r2)) continue;
        text = abbreviated;
        r = r2;
      }
      placed.push(r);
      const l = c.b.label;
      l.style.display = "";
      l.style.transform = `translate(${c.x.toFixed(1)}px,${c.y.toFixed(1)}px) translate(-50%, calc(-100% - ${c.lift}px))`;
      l.dataset.active = this.selected === c.b.node.id ? "1" : "0";
      l.dataset.state = c.b.node.state;
      l.dataset.planned = c.b.planned ? "1" : "0";
      if (l.textContent !== text) l.textContent = text;
      const aria = `${c.b.node.label}: ${c.b.node.stateLabel}${c.b.planned ? ", planned, not set up" : ""}`;
      if (l.getAttribute("aria-label") !== aria) l.setAttribute("aria-label", aria);
    }
    if (this.selected && this.graph) {
      const e = this.graph.edges.find((x) => (x.from === this.selected || x.to === this.selected) && this.bodies.get(x.from)?.group.visible && this.bodies.get(x.to)?.group.visible && x.kind !== "operational");
      const a = e && this.bodies.get(e.from), b = e && this.bodies.get(e.to);
      if (e && a && b) {
        p.copy(a.group.position).lerp(b.group.position, 0.5).project(this.camera);
        if (p.z <= 1) {
          this.edgeLabel.textContent = `${e.kind === "planned" ? "Planned: " : ""}${e.label}`;
          this.edgeLabel.dataset.kind = e.kind;
          this.edgeLabel.style.display = "";
          this.edgeLabel.style.left = `${((p.x * 0.5 + 0.5) * W).toFixed(1)}px`;
          this.edgeLabel.style.top = `${((-p.y * 0.5 + 0.5) * H).toFixed(1)}px`;
        }
      }
    }
  }
}
