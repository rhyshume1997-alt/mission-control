/**
 * The realistic (beta) Universe renderer: a vertical slice. It draws Ozo's command station, Claude's world, one project world and
 * Claude's engineering ship from Blender-made models (public/universe/real/*.glb), with custom planet shaders, a sun, a star
 * field and nebula, selective bloom on emissives, adaptive resolution and six rendering profiles.
 *
 * It lives beside the existing scene (universe-scene.ts) and replaces nothing. It only draws:
 *  - it builds only from the graph it is given (the page passes `visibleGraph` output, so a viewer sees the station alone);
 *  - a ship moves only while a journey record backs it (`shipJourney`); the camera, rotation, clouds and engine glow are decoration;
 *  - there is no progress figure and no ETA; if a record goes away the ship flies home, it never finishes a journey the record no longer backs;
 *  - a world's night lights dim for a degraded or missing real state (`facilityGlow`);
 *  - Skip, Escape and reduced motion take precedence over every animation.
 */
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { GLTFLoader, type GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { ShaderPass } from "three/examples/jsm/postprocessing/ShaderPass.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import type { UniverseGraph, UniverseNode } from "@/lib/mission/universe/model";
import type { Placement } from "@/lib/mission/universe/layout";
import type { TravelPlan } from "@/lib/mission/universe/travel";
import type { Beacon, ShipView } from "@/lib/mission/universe/ships";
import { type OrbitPose, planTransition, poseToPosition, positionToPose, sampleTransition, type TransitionPlan } from "@/lib/mission/universe/real/camera";
import { adaptScale, effectivePixelRatio, shouldRun, type AdaptState, type Profile } from "@/lib/mission/universe/real/profiles";
import { initialMotion, makePath, poseAt, stepMotion, type MotionState, type ShipPath } from "@/lib/mission/universe/real/ship-motion";
import { facilityGlow, pickSlice, planetLod, planetShadowFactor, realShipLod, realStationLod, shipJourney, type Slice } from "@/lib/mission/universe/real/slice";
import type { SceneStats } from "../universe-scene";
import { ATMO_FRAG, BLOOM_MIX_FRAG, BLOOM_MIX_VERT, CLOUD_FRAG, EXHAUST_FRAG, EXHAUST_VERT, PLANET_FRAG, PLANET_VERT } from "./shaders";

export type RealStats = SceneStats & {
  profile: string; renderScale: number; gpuMsAvg: number | null; gpuMsP95: number | null; gpuTimer: "available" | "unavailable";
  /** CALCULATED from the loaded textures (width x height x 4 bytes, plus a third for mipmaps), not read from the GPU. */
  textureMemoryMB: number; heapMB: number | null; frameMsP95: number; contexts: number; loaded: { station: boolean; claude: boolean; project: boolean; ship: boolean };
};
export type RealOptions = { profile: Profile; reducedMotion: boolean; onSelect: (id: string | null) => void; onContextLost?: () => void; onNote?: (note: string | null) => void; stats?: boolean };

const BASE = "/universe/real/";
const SUN_DIR = new THREE.Vector3(0.75, 0.35, 0.25).normalize();
const STATION_SCALE = 0.25, SHIP_SCALE = 0.14, SHIP_LENGTH = 12.4 * SHIP_SCALE;
const PLANET_R = { claude: 6, project: 4 };
/** Per-world atmosphere: Rayleigh and Mie coefficients (per planet radius) and a tint for the cheap surface haze. Claude's air is dusty and butterscotch. */
const ATMO = {
  claude: { day: new THREE.Color(0xffb27a), term: new THREE.Color(0xff6a3a), intensity: 1.0, betaR: new THREE.Vector3(2.2, 4.6, 9.5), betaM: new THREE.Vector3(5.5, 5.5, 5.5), ocean: 0, cloudLo: 0.58, cloudHi: 0.74, cloudOpacity: 0.85 },
  project: { day: new THREE.Color(0x6aa8ff), term: new THREE.Color(0xff9a5a), intensity: 1.0, betaR: new THREE.Vector3(5.8, 13.5, 33.1).multiplyScalar(0.55), betaM: new THREE.Vector3(2.5, 2.5, 2.5), ocean: 1, cloudLo: 0.55, cloudHi: 0.72, cloudOpacity: 0.95 },
};
const EMISSIVE_NAMES = new Set(["Window_Glow", "Nav_Red", "Nav_Green", "Nav_Strobe", "Engine_Glow", "Dock_Lights", "Work_Lights", "Platform_Lights"]);
const EXHAUST_POS: [number, number, number][] = [[0, 0.55, -8.2], [0.95, -0.5, -8.2], [-0.95, -0.5, -8.2]];

type Planet = {
  id: string; node: UniverseNode; radius: number; group: THREE.Group; lod0: THREE.Mesh; lod1: THREE.Mesh; clouds: THREE.Mesh; atmo: THREE.Mesh | null; platforms: THREE.Object3D | null;
  mat: THREE.ShaderMaterial; cloudMat: THREE.ShaderMaterial; atmoMat: THREE.ShaderMaterial | null; spin: number; sizeLoaded: 1024 | 2048; glow: number;
};
type BloomItem = { obj: THREE.Object3D; swap: THREE.Material | null; original: THREE.Material | THREE.Material[] | null; wasVisible: boolean };
type View = { kind: "overview" | "node" | "ship" | "station-fly"; id?: string };

const disposeMaterial = (m: THREE.Material, textures?: Set<THREE.Texture>) => {
  for (const v of Object.values(m)) if (v && (v as THREE.Texture).isTexture) { (v as THREE.Texture).dispose(); textures?.delete(v as THREE.Texture); }
  if ((m as THREE.ShaderMaterial).uniforms) for (const u of Object.values((m as THREE.ShaderMaterial).uniforms)) if (u.value && (u.value as THREE.Texture).isTexture) { (u.value as THREE.Texture).dispose(); textures?.delete(u.value as THREE.Texture); }
  m.dispose();
};

function glowTexture(): THREE.CanvasTexture {
  const c = document.createElement("canvas"); c.width = c.height = 256;
  const g = c.getContext("2d")!;
  const grd = g.createRadialGradient(128, 128, 0, 128, 128, 128);
  grd.addColorStop(0, "rgba(255,250,235,1)"); grd.addColorStop(0.08, "rgba(255,240,210,0.85)"); grd.addColorStop(0.3, "rgba(255,200,140,0.22)"); grd.addColorStop(1, "rgba(255,170,100,0)");
  g.fillStyle = grd; g.fillRect(0, 0, 256, 256);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}

export class RealScene {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private controls: OrbitControls;
  private profile: Profile;
  private disposed = false;
  private lost = false;
  private docHidden = false;
  private onScreen = true;
  private raf = 0;
  private running = false;
  private dirty = true;
  private lastFrame = 0;
  private nextAt = 0;
  private clockT = 0;
  private cpu: number[] = [];
  private frameDeltas: number[] = [];
  private gpu: number[] = [];
  private frames = 0;
  private fpsWindow: number[] = [];
  private observers: (() => void)[] = [];
  private textures = new Set<THREE.Texture>();
  private owned: { dispose(): void }[] = [];
  private labelLayer: HTMLElement;
  private controlsBar: HTMLElement;
  private caption: HTMLElement;
  private infoBtn!: HTMLButtonElement;
  private fadeTimer = 0;
  private liveRegion: HTMLElement;
  private skipBtn: HTMLButtonElement;
  private labels = new Map<string, { el: HTMLButtonElement; pos: () => THREE.Vector3 }>();
  private graph: UniverseGraph | null = null;
  private placements = new Map<string, Placement>();
  private slice: Slice = { station: null, claude: null, project: null };
  private planets = new Map<string, Planet>();
  private station: { group: THREE.Group; lods: THREE.Object3D[]; radius: number; light: THREE.PointLight } | null = null;
  private ship: { group: THREE.Group; lods: THREE.Object3D[]; mixer: THREE.AnimationMixer | null; exhaust: THREE.Mesh[]; mats: Map<string, THREE.MeshStandardMaterial[]> } | null = null;
  private exhaustMat: THREE.ShaderMaterial | null = null;
  private shipView: ShipView | null = null;
  private motion: MotionState = initialMotion();
  private path: ShipPath | null = null;
  private pathKey = "";
  private pathHome = "";
  /**
   * When the evidence for a journey goes away the ship NEVER flies home, docks or arrives: an absent record implies no completion,
   * return or arrival. It holds where it was last drawn, dims, and says why: "stale" (a record exists but is unusable), "interrupted"
   * (the agent is unavailable; the recorded reason is shown) or "unavailable" (the record is gone: held briefly, then faded out).
   * Reduced motion: instant (no fade tween); the status stays in the label, caption and live region.
   */
  private gapT = 0;
  /** Which gap the ship is in, from the evidence now (null when a journey record backs it or the ship is at home). */
  private gapKind(): null | "stale" | "interrupted" | "unavailable" {
    const j = shipJourney(this.shipView ?? undefined); const v = this.shipView;
    if (j.active || this.motion.s <= 0.5 || !this.ship) return null;
    if (v && v.status === "in_transit") return v.available ? "stale" : "interrupted";
    return "unavailable";
  }
  private setShipFade(f: number) {
    const sh = this.ship; if (!sh) return;
    sh.group.traverse((o) => { const m = (o as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined; if (!m) return; for (const x of Array.isArray(m) ? m : [m]) { const mm = x as THREE.MeshStandardMaterial; if (f < 1 && !mm.userData.fadeBase) mm.userData.fadeBase = { t: mm.transparent, o: mm.opacity }; const b = mm.userData.fadeBase as { t: boolean; o: number } | undefined; if (!b) continue; mm.transparent = f < 1 ? true : b.t; mm.opacity = b.o * f; if (f >= 1) delete mm.userData.fadeBase; } });
    sh.group.visible = f > 0.01;
  }
  private thrustLevel = 0;
  private shipQuat = new THREE.Quaternion();
  private shipHasPose = false;
  private loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  private loading = new Set<string>();
  private sun: THREE.DirectionalLight;
  private sunSprite: THREE.Sprite;
  private starLayers: THREE.Points[] = [];
  private envTarget: THREE.WebGLRenderTarget | null = null;
  private view: View = { kind: "overview" };
  private transition: { plan: TransitionPlan; start: number } | null = null;
  private selected: string | null = null;
  private downAt: { x: number; y: number } | null = null;
  private adapt: AdaptState = { scale: 1, over: 0, under: 0 };
  private smoothMs = 16;
  private lastScaleApplied = 1;
  private composerBloom: EffectComposer | null = null;
  private composerFinal: EffectComposer | null = null;
  private bloomPass: UnrealBloomPass | null = null;
  private bloomItems: BloomItem[] = [];
  private blackMat = new THREE.MeshBasicMaterial({ color: 0x000000 });
  private gpuExt: { ext: { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number }; pending: WebGLQuery[] } | null = null;
  private gl2: WebGL2RenderingContext | null = null;
  private contexts = 1;
  private loseExt: WEBGL_lose_context | null = null;
  private recoverTimer = 0;
  private raycaster = new THREE.Raycaster();
  private firstPaint = false;
  private loadedFlags = { station: false, claude: false, project: false, ship: false };
  private flyAzimuth = 0;

  constructor(private canvas: HTMLCanvasElement, private host: HTMLElement, private opts: RealOptions) {
    this.profile = opts.profile;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: this.profile.antialias, powerPreference: "high-performance", alpha: false, stencil: false });
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.95;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.info.autoReset = false; // several passes draw per frame; the stats sum them, reset once per frame
    this.renderer.shadowMap.enabled = this.profile.shadows !== "off";
    this.renderer.shadowMap.type = this.profile.shadows === "soft-2048" ? THREE.PCFSoftShadowMap : THREE.PCFShadowMap;
    this.renderer.setClearColor(0x000000, 1);
    this.gl2 = this.renderer.getContext() as WebGL2RenderingContext;
    this.camera = new THREE.PerspectiveCamera(42, 1, 0.05, 12000);
    this.camera.position.set(95, 80, 130);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = !opts.reducedMotion;
    this.controls.dampingFactor = 0.09;
    this.controls.minDistance = 1.2;
    this.controls.maxDistance = 520;
    this.controls.zoomSpeed = 0.8;
    this.controls.addEventListener("change", () => this.wake());
    this.controls.addEventListener("start", () => { if (this.view.kind === "station-fly") this.view = { kind: "overview" }; this.cancelTransition(); this.wake(); });
    canvas.tabIndex = 0;
    canvas.setAttribute("role", "application");
    canvas.setAttribute("aria-label", "Realistic 3D view of Ozo's station and two worlds. Keys: arrow keys orbit, plus and minus zoom, 1 station, 2 Claude, 3 project, S ship, F station fly-around, Home overview, Escape skips.");

    this.labelLayer = document.createElement("div");
    this.labelLayer.className = "universe-labels";
    this.labelLayer.style.cssText = "position:absolute;inset:0;overflow:hidden;pointer-events:none";
    host.appendChild(this.labelLayer);
    this.controlsBar = document.createElement("div");
    this.controlsBar.style.cssText = "position:absolute;left:8px;top:40px;display:flex;flex-wrap:wrap;gap:6px;pointer-events:auto";
    host.appendChild(this.controlsBar);
    this.caption = document.createElement("p");
    this.caption.style.cssText = "position:absolute;right:8px;bottom:44px;max-width:32ch;margin:0;padding:6px 9px;border-radius:10px;background:rgba(0,0,0,0.72);color:#d3dae6;font:11px/1.4 system-ui,sans-serif;pointer-events:none;display:none";
    this.caption.textContent = "Realistic (beta). Camera, spin, clouds and engine glow are decoration. A ship moves only while a journey record backs it.";
    host.appendChild(this.caption);
    this.infoBtn = document.createElement("button");
    this.infoBtn.type = "button"; this.infoBtn.textContent = "i"; this.infoBtn.setAttribute("aria-label", "About this view"); this.infoBtn.setAttribute("aria-expanded", "false"); this.infoBtn.dataset.testid = "real-info";
    this.infoBtn.style.cssText = "position:absolute;right:8px;bottom:8px;width:26px;height:26px;border-radius:13px;border:1px solid rgba(255,255,255,0.3);background:rgba(8,12,24,0.7);color:#eef2fa;font:600 13px system-ui,sans-serif;cursor:pointer;transition:opacity .4s";
    this.infoBtn.addEventListener("click", () => { const open = this.caption.style.display === "none"; this.caption.style.display = open ? "block" : "none"; this.infoBtn.setAttribute("aria-expanded", String(open)); });
    host.appendChild(this.infoBtn);
    // Controls are quiet when nothing is happening and come back on any pointer, key or focus activity.
    const awake = () => { this.controlsBar.style.opacity = "1"; this.infoBtn.style.opacity = "1"; window.clearTimeout(this.fadeTimer); this.fadeTimer = window.setTimeout(() => { if (!host.contains(document.activeElement) || document.activeElement === this.canvas) { this.controlsBar.style.opacity = "0.18"; this.infoBtn.style.opacity = "0.3"; } }, 3800); };
    for (const ev of ["pointermove", "pointerdown", "keydown", "focusin"]) host.addEventListener(ev, awake);
    this.observers.push(() => { for (const ev of ["pointermove", "pointerdown", "keydown", "focusin"]) host.removeEventListener(ev, awake); window.clearTimeout(this.fadeTimer); });
    this.controlsBar.style.transition = "opacity .4s";
    awake();
    this.liveRegion = document.createElement("div");
    this.liveRegion.setAttribute("role", "status");
    this.liveRegion.style.cssText = "position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)";
    host.appendChild(this.liveRegion);
    const mkBtn = (text: string, label: string, onClick: () => void, test: string) => {
      const b = document.createElement("button");
      b.type = "button"; b.textContent = text; b.setAttribute("aria-label", label); b.dataset.testid = test;
      b.style.cssText = "pointer-events:auto;padding:5px 10px;border-radius:12px;border:1px solid rgba(255,255,255,0.28);background:rgba(8,12,24,0.72);color:#eef2fa;font:12px system-ui,sans-serif;cursor:pointer";
      b.addEventListener("click", onClick);
      this.controlsBar.appendChild(b);
      return b;
    };
    mkBtn("Overview", "Back to the system overview", () => this.focusNode(null), "real-overview");
    mkBtn("Inspect ship", "Take a close look at Claude's ship", () => this.inspectShip(), "real-ship");
    mkBtn("Station fly-around", "Fly around Ozo's station", () => this.flyAroundStation(), "real-fly");
    this.skipBtn = mkBtn("Skip", "Skip the camera move", () => this.skip(), "real-skip");
    this.skipBtn.style.display = "none";

    this.buildBackdrop();
    this.sun = new THREE.DirectionalLight(0xfff0d8, 4.2);
    this.sun.position.copy(SUN_DIR).multiplyScalar(300);
    this.scene.add(this.sun, this.sun.target);
    this.scene.add(new THREE.HemisphereLight(0x141c30, 0x020203, 0.07));
    this.configureShadow();
    const glow = glowTexture();
    this.textures.add(glow);
    this.sunSprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: glow, color: 0xfff1d6, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
    this.sunSprite.scale.set(1800, 1800, 1);
    this.sunSprite.visible = false; // no lens flare: the sun is light and shadow, not a glow
    this.scene.add(this.sunSprite);
    this.buildEnvironment();
    this.setupBloom();

    const ro = new ResizeObserver(() => this.resize());
    ro.observe(host);
    this.observers.push(() => ro.disconnect());
    const io = new IntersectionObserver((e) => { this.onScreen = e[0]?.isIntersecting ?? true; this.sync(); }, { threshold: 0.01 });
    io.observe(host);
    this.observers.push(() => io.disconnect());
    const vis = () => { this.docHidden = document.hidden; this.sync(); };
    document.addEventListener("visibilitychange", vis);
    this.observers.push(() => document.removeEventListener("visibilitychange", vis));
    const down = (e: PointerEvent) => { this.downAt = { x: e.clientX, y: e.clientY }; };
    const up = (e: PointerEvent) => {
      const d = this.downAt; this.downAt = null;
      if (!d || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 5) return;
      const hit = this.pick(e.clientX, e.clientY);
      if (hit === "ship:claude") { this.opts.onSelect("agent:claude"); this.inspectShip(); } else this.opts.onSelect(hit);
    };
    canvas.addEventListener("pointerdown", down);
    canvas.addEventListener("pointerup", up);
    const key = (e: KeyboardEvent) => this.onKey(e);
    canvas.addEventListener("keydown", key);
    window.addEventListener("keydown", this.onWindowKey);
    const lostH = (e: Event) => this.onContextLost(e);
    const restoredH = () => this.onContextRestored();
    canvas.addEventListener("webglcontextlost", lostH);
    canvas.addEventListener("webglcontextrestored", restoredH);
    this.observers.push(() => {
      canvas.removeEventListener("pointerdown", down); canvas.removeEventListener("pointerup", up); canvas.removeEventListener("keydown", key);
      window.removeEventListener("keydown", this.onWindowKey);
      canvas.removeEventListener("webglcontextlost", lostH); canvas.removeEventListener("webglcontextrestored", restoredH);
    });
    if (opts.stats) this.initGpuTimer();
    this.resize();
    this.frameAll(true);
  }

  // ---------------------------------------------------------------------------------------------------- building
  /** Deep black with a star field of varied size, brightness and subtle colour (three layers). No nebula. */
  private buildBackdrop() {
    let seed = 12345;
    const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    const layers = [{ n: this.profile.nebula === "detailed" ? 3400 : 1800, size: 1.1, dim: 0.35 }, { n: 700, size: 1.8, dim: 0.65 }, { n: 90, size: 2.7, dim: 1.0 }];
    const tints = [[1, 0.86, 0.72], [0.82, 0.9, 1], [1, 1, 1], [1, 0.94, 0.88]];
    for (const L of layers) {
      const pos = new Float32Array(L.n * 3), col = new Float32Array(L.n * 3);
      for (let i = 0; i < L.n; i++) {
        const u = rnd() * 2 - 1, a = rnd() * Math.PI * 2, sq = Math.sqrt(1 - u * u), r = 8000;
        pos.set([Math.cos(a) * sq * r, u * r, Math.sin(a) * sq * r], i * 3);
        const t = tints[Math.floor(rnd() * tints.length)]!, br = L.dim * (0.35 + 0.65 * Math.pow(rnd(), 2.2));
        col.set([t[0]! * br, t[1]! * br, t[2]! * br], i * 3);
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(pos, 3)); g.setAttribute("color", new THREE.BufferAttribute(col, 3));
      const m = new THREE.PointsMaterial({ size: L.size, sizeAttenuation: false, vertexColors: true, transparent: true, opacity: 1, depthWrite: false, fog: false });
      const pts = new THREE.Points(g, m); pts.frustumCulled = false; pts.renderOrder = -9;
      this.scene.add(pts); this.owned.push(g, m); this.starLayers.push(pts);
    }
  }

  /** A small procedural space environment for reflections on metal: a dark sky gradient with one bright sun panel. */
  private buildEnvironment() {
    const envScene = new THREE.Scene();
    const sky = new THREE.Mesh(new THREE.SphereGeometry(50, 24, 12), new THREE.ShaderMaterial({
      side: THREE.BackSide, depthWrite: false,
      vertexShader: "varying vec3 vP; void main(){ vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }",
      fragmentShader: "varying vec3 vP; void main(){ float h = normalize(vP).y * 0.5 + 0.5; gl_FragColor = vec4(mix(vec3(0.012,0.016,0.03), vec3(0.06,0.09,0.16), h), 1.0); }",
    }));
    const panel = new THREE.Mesh(new THREE.PlaneGeometry(40, 40), new THREE.MeshBasicMaterial({ color: new THREE.Color(14, 12, 10), side: THREE.DoubleSide }));
    panel.position.copy(SUN_DIR).multiplyScalar(40);
    panel.lookAt(0, 0, 0);
    envScene.add(sky, panel);
    const pm = new THREE.PMREMGenerator(this.renderer);
    this.envTarget = pm.fromScene(envScene, 0, 0.1, 100);
    this.scene.environment = this.envTarget.texture;
    this.scene.environmentIntensity = 0.32;
    pm.dispose();
    sky.geometry.dispose(); (sky.material as THREE.Material).dispose(); panel.geometry.dispose(); (panel.material as THREE.Material).dispose();
  }

  private configureShadow() {
    const s = this.profile.shadows;
    this.sun.castShadow = s !== "off";
    if (s === "off") return;
    const size = s === "soft-2048" ? 2048 : 1024;
    this.sun.shadow.mapSize.set(size, size);
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.02;
    this.fitShadow(new THREE.Vector3(), 9);
  }
  private fitShadow(centre: THREE.Vector3, radius: number) {
    if (!this.sun.castShadow) return;
    const c = this.sun.shadow.camera;
    c.left = -radius; c.right = radius; c.top = radius; c.bottom = -radius; c.near = 1; c.far = radius * 4 + 300;
    c.updateProjectionMatrix();
    this.sun.target.position.copy(centre);
    this.sun.position.copy(centre).addScaledVector(SUN_DIR, radius * 2 + 150);
    this.sun.target.updateMatrixWorld();
  }

  private setupBloom() {
    if (this.profile.bloom === "off") return;
    const rtOpts = { type: THREE.HalfFloatType, samples: 0 } as const;
    this.composerBloom = new EffectComposer(this.renderer, new THREE.WebGLRenderTarget(4, 4, rtOpts));
    this.composerBloom.renderToScreen = false;
    this.composerBloom.addPass(new RenderPass(this.scene, this.camera));
    this.bloomPass = new UnrealBloomPass(new THREE.Vector2(256, 256), this.profile.bloom === "half" ? 0.95 : 0.8, 0.55, 0.0);
    this.composerBloom.addPass(this.bloomPass);
    this.composerFinal = new EffectComposer(this.renderer, new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples: this.profile.antialias ? 4 : 0 }));
    this.composerFinal.addPass(new RenderPass(this.scene, this.camera));
    const mix = new ShaderPass(new THREE.ShaderMaterial({ uniforms: { baseTexture: { value: null }, bloomTexture: { value: this.composerBloom.renderTarget2.texture } }, vertexShader: BLOOM_MIX_VERT, fragmentShader: BLOOM_MIX_FRAG }), "baseTexture");
    this.composerFinal.addPass(mix);
    this.composerFinal.addPass(new OutputPass());
  }

  private trackTexture(t: THREE.Texture | null | undefined) { if (t) this.textures.add(t); }
  private floatGeometry(mesh: THREE.Mesh): THREE.BufferGeometry {
    mesh.updateWorldMatrix(true, false);
    const src = mesh.geometry;
    const g = new THREE.BufferGeometry();
    for (const name of ["position", "normal", "uv"] as const) {
      const a = src.getAttribute(name);
      if (!a) continue;
      const arr = new Float32Array(a.count * a.itemSize);
      for (let i = 0; i < a.count; i++) { arr[i * a.itemSize] = a.getX(i); arr[i * a.itemSize + 1] = a.getY(i); if (a.itemSize > 2) arr[i * a.itemSize + 2] = a.getZ(i); }
      g.setAttribute(name, new THREE.BufferAttribute(arr, a.itemSize));
    }
    if (src.index) g.setIndex(new THREE.BufferAttribute(new Uint32Array(Array.from(src.index.array as ArrayLike<number>)), 1));
    g.applyMatrix4(mesh.matrixWorld);
    src.dispose();
    return g;
  }

  private load(file: string): Promise<GLTF | null> {
    return new Promise((resolve) => this.loader.load(`${BASE}${file}`, (g) => resolve(this.disposed ? null : g), undefined, () => resolve(null)));
  }

  private async buildPlanet(node: UniverseNode, kind: "claude" | "project", pos: THREE.Vector3) {
    const id = node.id;
    if (this.planets.has(id) || this.loading.has(id)) return;
    this.loading.add(id);
    const first = await this.load(`planet_${kind}_1k.glb`);
    this.loading.delete(id);
    if (!first || this.disposed || this.planets.has(id)) { if (!first && !this.disposed) this.opts.onNote?.("A realistic world model could not be loaded; the view continues without it."); return; }
    const sceneRoot = first.scene;
    const surface = sceneRoot.getObjectByName("Planet_LOD0") as THREE.Mesh | undefined;
    const surface1 = sceneRoot.getObjectByName("Planet_LOD1") as THREE.Mesh | undefined;
    const clouds = sceneRoot.getObjectByName("Clouds") as THREE.Mesh | undefined;
    if (!surface || !surface1 || !clouds) return;
    const sm = surface.material as THREE.MeshStandardMaterial;
    for (const t of [sm.map, sm.normalMap, sm.metalnessMap, sm.emissiveMap]) { this.trackTexture(t); if (t) t.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy()); }
    const atmo = ATMO[kind];
    const radius = PLANET_R[kind];
    const detailed = this.profile.clouds === "layer-shadow";
    const uniforms = {
      uAlbedo: { value: sm.map }, uNormal: { value: sm.normalMap }, uOrm: { value: sm.metalnessMap ?? sm.roughnessMap }, uLights: { value: sm.emissiveMap },
      uSunDir: { value: SUN_DIR }, uSunColor: { value: new THREE.Color(1.0, 0.96, 0.9).multiplyScalar(3.4) }, uAtmo: { value: atmo.day }, uAtmoTerm: { value: atmo.term },
      uCenter: { value: pos.clone() }, uBetaR: { value: atmo.betaR }, uOcean: { value: atmo.ocean },
      uCityGlow: { value: facilityGlow(node.state, node.backing) }, uCloudAngle: { value: 0 }, uDetail: { value: detailed ? 1 : 0.6 },
      uCloudShadow: { value: detailed ? 1 : 0 }, uCloudOn: { value: this.profile.clouds === "off" ? 0 : 1 },
      uHaze: { value: this.profile.atmosphere === "off" ? 0 : 1 }, uEmissiveOnly: { value: 0 }, uNormalStrength: { value: 1.0 },
    };
    const cloudDefs = { CLOUD_LO: atmo.cloudLo.toFixed(3), CLOUD_HI: atmo.cloudHi.toFixed(3), CLOUD_OCT: detailed ? "5" : "4" };
    const mat = new THREE.ShaderMaterial({ vertexShader: PLANET_VERT, fragmentShader: PLANET_FRAG, uniforms, defines: { ...cloudDefs, ...(this.profile.textureSize === 2048 || detailed ? { TERRAIN_DETAIL: "" } : {}) } });
    const cloudMat = new THREE.ShaderMaterial({
      vertexShader: PLANET_VERT, fragmentShader: CLOUD_FRAG, transparent: true, depthWrite: false, defines: cloudDefs,
      uniforms: { uSunDir: uniforms.uSunDir, uSunColor: { value: new THREE.Color(1, 0.97, 0.92).multiplyScalar(3.0) }, uAtmoTerm: { value: atmo.term }, uCenter: uniforms.uCenter, uBetaR: uniforms.uBetaR, uCloudAngle: uniforms.uCloudAngle, uOpacity: { value: atmo.cloudOpacity }, uEmissiveOnly: uniforms.uEmissiveOnly },
    });
    const group = new THREE.Group();
    group.name = id;
    group.position.copy(pos);
    group.scale.setScalar(radius);
    const g0 = this.floatGeometry(surface), g1 = this.floatGeometry(surface1);
    const lod0 = new THREE.Mesh(g0, mat), lod1 = new THREE.Mesh(g1, mat);
    lod0.frustumCulled = lod1.frustumCulled = true;
    // An independent cloud shell (its own geometry, rotating on its own) above the surface; the density is computed, not painted.
    clouds.geometry.dispose();
    const cloudGeo = new THREE.SphereGeometry(1.018, 96, 48), cloudMesh = new THREE.Mesh(cloudGeo, cloudMat);
    cloudMesh.renderOrder = 2;
    group.add(lod0, lod1);
    if (this.profile.clouds !== "off") group.add(cloudMesh);
    let atmoMesh: THREE.Mesh | null = null, atmoMat: THREE.ShaderMaterial | null = null;
    if (this.profile.atmosphere === "shell") {
      atmoMat = new THREE.ShaderMaterial({
        vertexShader: PLANET_VERT, fragmentShader: ATMO_FRAG, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.FrontSide,
        uniforms: { uSunDir: uniforms.uSunDir, uCenter: uniforms.uCenter, uBetaR: uniforms.uBetaR, uBetaM: { value: atmo.betaM }, uSunColor: { value: new THREE.Color(1, 0.97, 0.92) }, uRadius: { value: radius }, uAtmoHeight: { value: 0.07 }, uIntensity: { value: 1.7 * atmo.intensity }, uEmissiveOnly: uniforms.uEmissiveOnly },
      });
      atmoMesh = new THREE.Mesh(new THREE.SphereGeometry(1.07, 96, 48), atmoMat);
      atmoMesh.renderOrder = 3;
      group.add(atmoMesh);
    }
    let platforms: THREE.Object3D | null = null;
    const pf = sceneRoot.getObjectByName("Platforms");
    if (pf && kind === "claude") { pf.removeFromParent(); platforms = pf; group.add(pf); pf.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) { const mm = m.material as THREE.MeshStandardMaterial; this.trackTexture(mm.map); this.trackTexture(mm.normalMap); this.trackTexture(mm.metalnessMap); } }); }
    this.scene.add(group);
    const planet: Planet = { id, node, radius, group, lod0, lod1, clouds: cloudMesh, atmo: atmoMesh, platforms, mat, cloudMat, atmoMat, spin: kind === "claude" ? 0.018 : 0.026, sizeLoaded: 1024, glow: uniforms.uCityGlow.value };
    this.planets.set(id, planet);
    this.owned.push(g0, g1, cloudGeo);
    if (atmoMesh) this.owned.push(atmoMesh.geometry);
    this.registerBloom(group);
    this.loadedFlags[kind] = true;
    this.pathKey = ""; this.updateShip();
    this.addLabel(id, node.label, () => group.position.clone().add(new THREE.Vector3(0, radius * 1.25, 0)), node.label);
    this.dirty = true;
    this.wake();
    // Stream the 2k set after first paint, only for profiles that use it.
    if (this.profile.textureSize === 2048) window.setTimeout(() => void this.upgradePlanet(planet, kind), 900);
  }

  private async upgradePlanet(p: Planet, kind: "claude" | "project") {
    if (this.disposed || p.sizeLoaded === 2048) return;
    const full = await this.load(`planet_${kind}.glb`);
    if (!full || this.disposed) return;
    const surface = full.scene.getObjectByName("Planet_LOD0") as THREE.Mesh | undefined;
    const clouds = full.scene.getObjectByName("Clouds") as THREE.Mesh | undefined;
    if (!surface || !clouds) return;
    const sm = surface.material as THREE.MeshStandardMaterial;
    const u = p.mat.uniforms;
    const old = [u.uAlbedo!.value, u.uNormal!.value, u.uOrm!.value, u.uLights!.value] as THREE.Texture[];
    u.uAlbedo!.value = sm.map; u.uNormal!.value = sm.normalMap; u.uOrm!.value = sm.metalnessMap ?? sm.roughnessMap; u.uLights!.value = sm.emissiveMap;
    for (const t of [sm.map, sm.normalMap, sm.metalnessMap, sm.emissiveMap]) { this.trackTexture(t); if (t) t.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy()); }
    for (const t of new Set(old)) { t?.dispose(); if (t) this.textures.delete(t); }
    surface.geometry.dispose(); clouds.geometry.dispose();
    p.sizeLoaded = 2048;
    this.dirty = true; this.wake();
  }

  private async buildStation(node: UniverseNode) {
    if (this.station || this.loading.has("station")) return;
    this.loading.add("station");
    const g = await this.load("station_ozo.glb");
    this.loading.delete("station");
    if (!g || this.disposed || this.station) return;
    const root = g.scene;
    const lods = ["LOD0", "LOD1", "LOD2"].map((n) => root.getObjectByName(n)).filter((o): o is THREE.Object3D => !!o);
    const group = new THREE.Group();
    group.name = "station";
    group.scale.setScalar(STATION_SCALE);
    group.add(root);
    root.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) { m.castShadow = true; m.receiveShadow = true; const mm = m.material as THREE.MeshStandardMaterial; this.trackTexture(mm.map); this.trackTexture(mm.normalMap); this.trackTexture(mm.metalnessMap); this.trackTexture(mm.emissiveMap); } });
    // Station lamps: a warm point light with physical inverse-square falloff, so docked ships are lit by the station's windows.
    const light = new THREE.PointLight(0xffe2a8, 160, 0, 2);
    light.position.set(0, 0, 0);
    group.add(light);
    this.scene.add(group);
    this.station = { group, lods, radius: 5.2, light };
    this.loadedFlags.station = true;
    this.registerBloom(group);
    this.addLabel(node.id, node.label, () => new THREE.Vector3(0, 7.4, 0), node.label);
    this.dirty = true; this.wake();
  }

  private async buildShip() {
    if (this.ship || this.loading.has("ship")) return;
    this.loading.add("ship");
    const g = await this.load("ship_claude.glb");
    this.loading.delete("ship");
    if (!g || this.disposed || this.ship) return;
    const root = g.scene;
    const lods = ["LOD0", "LOD1", "LOD2"].map((n) => root.getObjectByName(n)).filter((o): o is THREE.Object3D => !!o);
    const group = new THREE.Group();
    group.name = "ship:claude";
    group.scale.setScalar(SHIP_SCALE);
    group.add(root);
    const mats = new Map<string, THREE.MeshStandardMaterial[]>();
    root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      m.castShadow = true; m.receiveShadow = true;
      const mm = m.material as THREE.MeshStandardMaterial;
      this.trackTexture(mm.map); this.trackTexture(mm.normalMap); this.trackTexture(mm.metalnessMap); this.trackTexture(mm.emissiveMap);
      if (EMISSIVE_NAMES.has(mm.name)) { const l = mats.get(mm.name) ?? []; if (!l.includes(mm)) l.push(mm); mats.set(mm.name, l); }
    });
    this.exhaustMat = new THREE.ShaderMaterial({ vertexShader: EXHAUST_VERT, fragmentShader: EXHAUST_FRAG, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: { uThrust: { value: 0 }, uTime: { value: 0 } } });
    const coneGeo = new THREE.ConeGeometry(0.42, 1, 14, 1, true);
    coneGeo.rotateX(-Math.PI / 2); // tip towards -Z, base at the nozzle
    coneGeo.translate(0, 0, -0.5);
    const exhaust = EXHAUST_POS.map(([x, y, z]) => { const m = new THREE.Mesh(coneGeo, this.exhaustMat!); m.position.set(x, y, z); m.visible = false; m.frustumCulled = false; group.add(m); return m; });
    this.owned.push(coneGeo, this.exhaustMat);
    const mixer = g.animations.length ? new THREE.AnimationMixer(root) : null;
    for (const clip of g.animations) mixer?.clipAction(clip).play();
    this.scene.add(group);
    this.ship = { group, lods, mixer, exhaust, mats };
    this.loadedFlags.ship = true;
    this.pathKey = "";
    this.registerBloom(group);
    this.addLabel("ship:claude", "Claude ship", () => group.position.clone().add(new THREE.Vector3(0, 1.6, 0)), "Claude's ship");
    this.updateShip();
    this.dirty = true; this.wake();
  }

  private registerBloom(root: THREE.Object3D) {
    if (!this.composerBloom) return;
    root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!(m.isMesh || (o as THREE.Points).isPoints || (o as THREE.Sprite).isSprite)) return;
      const mat = m.material as THREE.Material | THREE.Material[];
      const single = Array.isArray(mat) ? mat[0]! : mat;
      const keep = EMISSIVE_NAMES.has(single.name) || (single as THREE.ShaderMaterial).isShaderMaterial;
      this.bloomItems.push({ obj: o, swap: keep ? null : this.blackMat, original: null, wasVisible: true });
    });
  }

  // ------------------------------------------------------------------------------------------------------ inputs
  setGraph(graph: UniverseGraph, placements: Map<string, Placement>) {
    this.graph = graph;
    this.placements = placements;
    this.slice = pickSlice(graph, this.shipView ? [this.shipView] : []);
    this.syncWorlds();
  }
  setPlans(_plans: TravelPlan[]) { /* The slice reads journeys from ships, which already carry the record. */ }
  setBeacons(_b: Beacon[]) { /* Amber approval beacons are not drawn in the vertical slice. */ }
  setExpanded(_e: Set<string>) { /* Moons are not drawn in the vertical slice. */ }
  /** For the evidence scripts only: changes how the ship's record looks, to check the visual follows the evidence. */
  debugShipRecord(mode: "restore" | "removed" | "stale" | "interrupted") {
    const v = this.hostShipView; if (!v) return false;
    const patch: Record<string, Partial<ShipView>> = { restore: {}, removed: { status: "docked", at: v.home, recordId: null, kind: null }, stale: { recordId: null }, interrupted: { available: false } };
    this.shipView = { ...v, ...patch[mode] };
    if (this.graph) { this.slice = pickSlice(this.graph, [this.shipView]); }
    this.updateShip(); return true;
  }
  private hostShipView: ShipView | null = null;
  setShips(views: ShipView[]) {
    this.hostShipView = views.find((v) => v.ship === "claude") ?? null;
    this.shipView = this.hostShipView;
    if (this.graph) { this.slice = pickSlice(this.graph, this.shipView ? [this.shipView] : []); this.syncWorlds(); }
    this.updateShip();
  }
  setSelected(id: string | null) { this.selected = id; for (const [k, l] of this.labels) l.el.style.outline = k === id ? "2px solid #fff" : "none"; this.dirty = true; this.wake(); }
  enterCloseup(id: string) { this.focusNode(id, false, 2.2); }
  exitCloseup() { this.focusNode(this.selected); }

  private syncWorlds() {
    const s = this.slice;
    const p = (id: string | undefined, fallback: [number, number, number]) => { const pl = id ? this.placements.get(id) : null; return pl ? new THREE.Vector3(pl.pos.x, pl.pos.y, pl.pos.z) : new THREE.Vector3(...fallback); };
    if (s.station) void this.buildStation(s.station);
    if (s.claude) void this.buildPlanet(s.claude, "claude", p(s.claude.id, [32, 0, 0]));
    if (s.project) void this.buildPlanet(s.project, "project", p(s.project.id, [60, 0, 60]));
    // A world the graph no longer shows (for example access narrowed) is removed, so nothing stale stays on screen.
    for (const [id, pl] of [...this.planets]) if (id !== s.claude?.id && id !== s.project?.id) this.removePlanet(id, pl);
    if (!s.claude && this.ship) this.removeShip();
    if (!s.station && this.station) this.removeStation();
    for (const [, pl] of this.planets) { pl.glow = facilityGlow(pl.node.state, pl.node.backing); pl.mat.uniforms.uCityGlow!.value = pl.glow; }
    if (s.claude && !this.ship && !this.loading.has("ship")) void this.buildShip();
    this.pathKey = "";
    this.updateShip();
    this.dirty = true; this.wake();
  }

  private removeLabel(id: string) { const l = this.labels.get(id); if (l) { l.el.remove(); this.labels.delete(id); } }
  private disposeObject(root: THREE.Object3D) {
    root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh || (o as THREE.Points).isPoints) {
        if (!(m.geometry.userData?.owned)) m.geometry.dispose();
        const mats = Array.isArray(m.material) ? m.material : [m.material];
        for (const mm of mats) disposeMaterial(mm, this.textures);
      }
    });
    root.removeFromParent();
    this.bloomItems = this.bloomItems.filter((b) => { let p: THREE.Object3D | null = b.obj; while (p) { if (p === root) return false; p = p.parent; } return true; });
  }
  private removePlanet(id: string, pl: Planet) { this.disposeObject(pl.group); this.planets.delete(id); this.removeLabel(id); }
  private removeShip() { if (!this.ship) return; this.ship.mixer?.stopAllAction(); this.disposeObject(this.ship.group); this.ship = null; this.removeLabel("ship:claude"); }
  private removeStation() { if (!this.station) return; this.disposeObject(this.station.group); this.station = null; for (const k of [...this.labels.keys()]) if (k.startsWith("agent:ozo")) this.removeLabel(k); }

  private addLabel(id: string, text: string, pos: () => THREE.Vector3, aria: string) {
    this.removeLabel(id);
    const b = document.createElement("button");
    b.type = "button"; b.textContent = text; b.setAttribute("aria-label", `Focus ${aria}`); b.dataset.testid = `real-label-${id}`;
    b.style.cssText = "position:absolute;left:0;top:0;pointer-events:auto;padding:1px 7px;border-radius:999px;border:1px solid rgba(255,255,255,0.22);background:rgba(6,9,20,0.5);color:#e9eef8;font:10.5px system-ui,sans-serif;white-space:nowrap;cursor:pointer;transform:translate(-50%,-100%)";
    b.addEventListener("click", () => { if (id === "ship:claude") { this.opts.onSelect("agent:claude"); this.inspectShip(); } else this.opts.onSelect(id); });
    this.labelLayer.appendChild(b);
    this.labels.set(id, { el: b, pos });
  }

  // --------------------------------------------------------------------------------------------------- ship logic
  private updateShipLabel() {
    const l = this.labels.get("ship:claude");
    if (!l) return;
    const v = this.shipView;
    const j = shipJourney(v ?? undefined);
    const dest = j.destination ? this.graph?.nodes.find((n) => n.id === j.destination)?.label ?? "an undrawn world" : null;
    const full = !v ? "Claude ship" : j.active ? `Claude ship: ${this.motion.dockedAt === "destination" ? "docked at" : "in transit to"} ${dest}${j.demo ? " (demonstration)" : ""}` : `Claude ship: docked${v.available ? "" : " (not connected)"}`;
    const gk = this.gapKind();
    if (gk) {
      const why = gk === "stale" ? "stale: the journey record is no longer current" : gk === "interrupted" ? `interrupted: ${v?.reason ?? "the agent is unavailable"}` : "unavailable: the journey record is gone";
      l.el.textContent = `Claude ship: ${gk}`;
      l.el.title = `Claude ship ${why}. The ship is held where it was last shown and is not moving.`;
      this.caption.textContent = `${l.el.title} Realistic (beta): an absent record never means the ship returned or arrived.`;
      this.caption.dataset.ship = l.el.title;
      if (this.liveRegion.textContent !== l.el.title) this.liveRegion.textContent = l.el.title;
      return;
    }
    l.el.textContent = j.active && j.demo ? "Claude ship (demo)" : "Claude ship";
    l.el.title = full;
    this.caption.textContent = `${full}. Realistic (beta): camera, spin, clouds and engine glow are decoration; a ship moves only while a journey record backs it.`;
    if (this.liveRegion.textContent !== full) this.liveRegion.textContent = full;
    this.caption.dataset.ship = full;
  }

  private shipEndpoints(destId: string | null): { home: THREE.Vector3; dest: THREE.Vector3 | null } | null {
    const c = this.planets.get(this.slice.claude?.id ?? "");
    if (!c) return null;
    const station = new THREE.Vector3();
    const toStation = station.clone().sub(c.group.position).setY(0).normalize();
    const home = c.group.position.clone().addScaledVector(toStation, c.radius * 1.9).add(new THREE.Vector3(0, c.radius * 0.45, 0));
    let dest: THREE.Vector3 | null = null;
    if (destId) {
      const d = this.planets.get(destId);
      if (d) {
        const toHome = c.group.position.clone().sub(d.group.position).setY(0).normalize();
        dest = d.group.position.clone().addScaledVector(toHome, d.radius * 2.0).add(new THREE.Vector3(0, d.radius * 0.3, 0));
      }
    }
    return { home, dest };
  }

  private updateShip() {
    const j = shipJourney(this.shipView ?? undefined);
    const eps = this.shipEndpoints(j.active ? j.destination : null);
    if (!eps) return;
    const destKnown = !!(j.active && eps.dest);
    // When the record goes away the existing path is kept and the ship holds on it (it is never sent home or shown arriving).
    if (!destKnown && this.path && this.motion.s > 0.5) { this.updateShipLabel(); this.dirty = true; this.wake(); return; }
    this.pathHome = eps.home.toArray().join(",");
    const key = `${destKnown ? j.destination : "-"}|${eps.home.toArray().join(",")}|${eps.dest?.toArray().join(",") ?? ""}`;
    if (key !== this.pathKey) {
      const resting = this.motion.s === 0 || !this.path;
      this.pathKey = key;
      const away = eps.dest ?? eps.home.clone().add(new THREE.Vector3(0, 0, -30));
      this.path = makePath({ x: eps.home.x, y: eps.home.y, z: eps.home.z }, { x: away.x, y: away.y, z: away.z });
      // A changed destination restarts from the home dock: a ship is never shown part-way along a journey nobody recorded.
      if (!resting) this.motion = initialMotion();
      this.shipHasPose = false;
    }
    this.updateShipLabel();
    this.dirty = true; this.wake();
  }

  private dimShipLights(k: number) {
    const sh = this.ship; if (!sh) return;
    for (const n of ["Engine_Glow", "Dock_Lights", "Nav_Strobe", "Nav_Red", "Nav_Green", "Work_Lights", "Window_Glow"]) for (const m of sh.mats.get(n) ?? []) m.emissiveIntensity = k;
    sh.exhaust.forEach((m) => { m.visible = false; });
  }

  private stepShip(dt: number) {
    const sh = this.ship;
    if (!sh || !this.path) return;
    const j = shipJourney(this.shipView ?? undefined);
    const active = !!(j.active && this.planets.has(j.destination ?? ""));
    const before = this.motion.phase;
    const gap = !active ? this.gapKind() : null;
    if (gap) {
      // No record backs this journey: hold position. Nothing is drawn moving, returning or arriving. Dim; a removed record then fades out.
      const first = this.gapT === 0;
      this.gapT += dt;
      this.motion = { ...this.motion, v: 0, bank: 0, thrusting: false, docking: false, phase: "holding" };
      const dim = 0.55;
      const fade = gap === "unavailable" ? (this.opts.reducedMotion ? 0 : Math.max(0, 1 - Math.max(0, this.gapT - 2.5) / 2.5)) : 1;
      this.setShipFade(dim * fade);
      this.thrustLevel = 0;
      this.dimShipLights(0.2);
      if (first) this.updateShipLabel();
      this.dirty = true;
      return; // the ship stays exactly where it was last drawn
    }
    if (this.gapT > 0) { this.gapT = 0; this.setShipFade(1); this.updateShipLabel(); }
    this.motion = stepMotion(this.motion, this.path, { active, allowMotion: this.motionAllowed() }, dt);
    const pose = poseAt(this.path, this.motion);
    sh.group.position.set(pose.pos.x, pose.pos.y, pose.pos.z);
    const z = new THREE.Vector3(pose.heading.x, pose.heading.y, pose.heading.z);
    const y = new THREE.Vector3(pose.up.x, pose.up.y, pose.up.z);
    const x = new THREE.Vector3().crossVectors(y, z).normalize();
    const target = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, new THREE.Vector3().crossVectors(z, x).normalize(), z));
    if (!this.shipHasPose || this.opts.reducedMotion) { this.shipQuat.copy(target); this.shipHasPose = true; } else this.shipQuat.slerp(target, 1 - Math.exp(-3.2 * dt));
    sh.group.quaternion.copy(this.shipQuat);
    // Engine glow and exhaust: only while thrusting. Lights: docking lights on the final approach; the strobe is decoration.
    this.thrustLevel += ((this.motion.thrusting ? 1 : 0) - this.thrustLevel) * Math.min(1, dt * 6);
    if (this.exhaustMat) { this.exhaustMat.uniforms.uThrust!.value = this.thrustLevel * 0.55; this.exhaustMat.uniforms.uTime!.value = this.clockT; }
    const len = 0.8 + 4.2 * this.thrustLevel;
    sh.exhaust.forEach((m, i) => { m.visible = this.thrustLevel > 0.03; m.scale.set(i === 0 ? 1 : 0.85, i === 0 ? 1 : 0.85, len); });
    for (const m of sh.mats.get("Engine_Glow") ?? []) m.emissiveIntensity = 0.08 + 2.6 * this.thrustLevel;
    const dockOn = this.motion.docking ? 2.6 + 0.8 * Math.sin(this.clockT * 5) : 0.35;
    for (const m of sh.mats.get("Dock_Lights") ?? []) m.emissiveIntensity = dockOn;
    const strobe = (this.clockT % 1.4) < 0.1 ? 4 : 0.05;
    for (const m of sh.mats.get("Nav_Strobe") ?? []) m.emissiveIntensity = this.opts.reducedMotion ? 1 : strobe;
    for (const n of ["Nav_Red", "Nav_Green", "Work_Lights"]) for (const m of sh.mats.get(n) ?? []) m.emissiveIntensity = 1.4;
    for (const m of sh.mats.get("Window_Glow") ?? []) m.emissiveIntensity = 0.45;
    // The crane arms idle only while the ship is stationary (decoration).
    if (sh.mixer && !this.opts.reducedMotion && Math.abs(this.motion.v) < 0.05) sh.mixer.update(dt);
    // Level of detail by distance to the camera.
    const d = this.camera.position.distanceTo(sh.group.position);
    const lvl = realShipLod(d, SHIP_LENGTH);
    sh.lods.forEach((o, i) => { o.visible = i === Math.min(lvl, sh.lods.length - 1); });
    if (before !== this.motion.phase) this.updateShipLabel();
    const stationShadow = planetShadowFactor({ x: sh.group.position.x, y: sh.group.position.y, z: sh.group.position.z }, SUN_DIR, [...this.planets.values()].map((p) => ({ pos: { x: p.group.position.x, y: p.group.position.y, z: p.group.position.z }, radius: p.radius })));
    this.sun.intensity = 4.2 * (1 - 0.94 * stationShadow);
  }

  /** Reduced motion and Static hold everything still: nothing may force frames there. */
  private motionAllowed() { return !this.opts.reducedMotion && this.profile.frameCap !== null; }
  private shipMoving() { return this.motionAllowed() && !!this.ship && ((this.gapT > 0 && this.gapT < 5.5) || Math.abs(this.motion.v) > 0.01 || this.motion.phase === "departing" || this.motion.phase === "returning"); }

  // ----------------------------------------------------------------------------------------------------- camera
  private currentPose(): OrbitPose { return positionToPose({ x: this.camera.position.x, y: this.camera.position.y, z: this.camera.position.z }, { x: this.controls.target.x, y: this.controls.target.y, z: this.controls.target.z }); }
  private applyPose(p: OrbitPose) {
    const pos = poseToPosition(p);
    this.camera.position.set(pos.x, pos.y, pos.z);
    this.controls.target.set(p.target.x, p.target.y, p.target.z);
    this.camera.lookAt(this.controls.target);
  }
  private nodePosition(id: string): { pos: THREE.Vector3; radius: number } | null {
    if (this.slice.station?.id === id && this.station) return { pos: new THREE.Vector3(), radius: this.station.radius };
    const p = this.planets.get(id);
    return p ? { pos: p.group.position.clone(), radius: p.radius } : null;
  }
  private overviewPose(): OrbitPose {
    const pts = [new THREE.Vector3(), ...[...this.planets.values()].map((p) => p.group.position)];
    const c = new THREE.Vector3(); pts.forEach((v) => c.add(v)); c.divideScalar(pts.length);
    const r = Math.max(30, ...pts.map((v) => v.distanceTo(c))) + 8;
    return { target: { x: c.x, y: c.y, z: c.z }, azimuth: 0.62, elevation: 0.5, distance: r * 2.3 };
  }
  private startTransition(to: OrbitPose, instant = false) {
    const plan = planTransition(this.currentPose(), to, { reducedMotion: this.opts.reducedMotion || instant });
    if (plan.durationMs <= 0) { this.transition = null; this.applyPose(to); this.skipBtn.style.display = "none"; this.afterMove(); }
    else { this.transition = { plan, start: performance.now() }; this.controls.enabled = false; this.skipBtn.style.display = ""; }
    this.dirty = true; this.wake();
  }
  private afterMove() { this.controls.enabled = true; this.controls.update(); this.dirty = true; }
  private cancelTransition() { if (this.transition) { this.transition = null; this.skipBtn.style.display = "none"; this.controls.enabled = true; } }
  /** Snaps the current camera move to its end at once (the Skip button and Escape). */
  skip() {
    if (!this.transition) return;
    const end = sampleTransition(this.transition.plan, Number.POSITIVE_INFINITY).pose;
    this.transition = null;
    this.skipBtn.style.display = "none";
    this.applyPose(end);
    this.afterMove(); this.wake();
  }
  frameAll(instant = false) { this.view = { kind: "overview" }; this.startTransition(this.overviewPose(), instant); this.fitShadow(new THREE.Vector3(), 9); }
  focusNode(id: string | null, instant = false, closeness = 4.4) {
    if (!id) { this.frameAll(instant); return; }
    const n = this.nodePosition(id);
    if (!n) return;
    this.view = { kind: "node", id };
    const sunAz = Math.atan2(SUN_DIR.x, SUN_DIR.z);
    const toStation = Math.atan2(-n.pos.x, -n.pos.z);
    const az = id === this.slice.station?.id ? 0.9 : sunAz + (Math.sin(toStation - sunAz) > 0 ? 0.75 : -0.75);
    void toStation;
    this.startTransition({ target: { x: n.pos.x, y: n.pos.y, z: n.pos.z }, azimuth: az, elevation: 0.28, distance: Math.max(8, n.radius * closeness) }, instant);
    this.fitShadow(n.pos, Math.max(9, n.radius * 1.6));
  }
  inspectShip() {
    if (!this.ship) return;
    this.view = { kind: "ship" };
    const p = this.ship.group.position;
    const pose = this.currentPose();
    this.startTransition({ target: { x: p.x, y: p.y, z: p.z }, azimuth: pose.azimuth + 0.7, elevation: 0.3, distance: SHIP_LENGTH * 2.1 });
    this.fitShadow(p, 6);
  }
  flyAroundStation() {
    if (!this.station) return;
    this.view = { kind: "station-fly" };
    this.flyAzimuth = this.currentPose().azimuth;
    this.startTransition({ target: { x: 0, y: 0, z: 0 }, azimuth: this.flyAzimuth, elevation: 0.38, distance: 26 });
    this.fitShadow(new THREE.Vector3(), 12);
  }
  private onWindowKey = (e: KeyboardEvent) => {
    if (e.key === "Escape" && (this.transition || this.view.kind === "station-fly")) { this.skip(); if (this.view.kind === "station-fly") this.view = { kind: "overview" }; }
  };
  private onKey(e: KeyboardEvent) {
    const step = 0.12;
    const pose = this.currentPose();
    const go = (p: Partial<OrbitPose>) => { this.cancelTransition(); this.applyPose({ ...pose, ...p }); this.dirty = true; this.wake(); e.preventDefault(); };
    switch (e.key) {
      case "ArrowLeft": return go({ azimuth: pose.azimuth - step });
      case "ArrowRight": return go({ azimuth: pose.azimuth + step });
      case "ArrowUp": return go({ elevation: Math.min(1.45, pose.elevation + step) });
      case "ArrowDown": return go({ elevation: Math.max(-1.45, pose.elevation - step) });
      case "+": case "=": return go({ distance: Math.max(this.controls.minDistance, pose.distance * 0.88) });
      case "-": return go({ distance: Math.min(this.controls.maxDistance, pose.distance * 1.14) });
      case "Home": e.preventDefault(); return this.focusNode(null);
      case "1": e.preventDefault(); return this.slice.station && this.focusNode(this.slice.station.id);
      case "2": e.preventDefault(); return this.slice.claude && this.focusNode(this.slice.claude.id);
      case "3": e.preventDefault(); return this.slice.project && this.focusNode(this.slice.project.id);
      case "s": case "S": e.preventDefault(); return this.inspectShip();
      case "f": case "F": e.preventDefault(); return this.flyAroundStation();
      default:
    }
  }

  private pick(cx: number, cy: number): string | null {
    const r = this.canvas.getBoundingClientRect();
    this.raycaster.setFromCamera(new THREE.Vector2(((cx - r.left) / r.width) * 2 - 1, -((cy - r.top) / r.height) * 2 + 1), this.camera);
    let best: { id: string; d: number } | null = null;
    const test = (id: string, centre: THREE.Vector3, radius: number) => {
      const s = new THREE.Sphere(centre, radius);
      const hit = this.raycaster.ray.intersectSphere(s, new THREE.Vector3());
      if (hit) { const d = hit.distanceTo(this.raycaster.ray.origin); if (!best || d < best.d) best = { id, d }; }
    };
    if (this.station && this.slice.station) test(this.slice.station.id, new THREE.Vector3(), this.station.radius * 1.4);
    for (const p of this.planets.values()) test(p.id, p.group.position, p.radius * 1.05);
    if (this.ship) test("ship:claude", this.ship.group.position, SHIP_LENGTH * 0.7);
    return (best as { id: string } | null)?.id ?? null;
  }

  // ------------------------------------------------------------------------------------------------ frame loop
  private wake() { this.dirty = true; this.sync(); }
  private sync() {
    const run = shouldRun({ documentHidden: this.docHidden, onScreen: this.onScreen, lost: this.lost, disposed: this.disposed });
    if (run && !this.running) { this.running = true; this.lastFrame = 0; this.nextAt = 0; this.raf = requestAnimationFrame(this.loop); }
    else if (!run && this.running) { this.running = false; cancelAnimationFrame(this.raf); }
  }
  private animating() { return !!this.transition || (this.view.kind === "station-fly" && this.motionAllowed()) || this.shipMoving() || this.controlsDamping(); }
  private controlsDamping() { return this.controls.enableDamping && this.controls.enabled && performance.now() - this.lastInput < 1200; }
  private lastInput = 0;

  private loop = (now: number) => {
    this.raf = 0;
    if (!this.running) return;
    const cap = this.behind === "full" ? 12 : this.behind === "side" && this.profile.frameCap ? Math.min(30, this.profile.frameCap) : this.profile.frameCap;
    const onChangeOnly = cap === null || this.opts.reducedMotion;
    const busy = this.animating();
    if (onChangeOnly && !this.dirty && !busy) { this.running = false; return; } // idle: no scheduled frames until something changes
    const interval = cap ? 1000 / cap : 1000 / 30;
    // Pacing by a running schedule, not "time since the last frame": on a display whose refresh does not divide the cap evenly
    // (for example 77 or 144 Hz against 60), the second rule skips every other refresh and undershoots the cap badly.
    if (this.nextAt && now < this.nextAt - 1) { this.raf = requestAnimationFrame(this.loop); return; }
    this.nextAt = Math.max((this.nextAt || now) + interval, now - interval);
    const dtMs = this.lastFrame ? now - this.lastFrame : 16;
    this.lastFrame = now;
    const t0 = performance.now();
    this.frame(Math.min(dtMs, 100) / 1000, now);
    const cpu = performance.now() - t0;
    this.cpu.push(cpu); if (this.cpu.length > 300) this.cpu.shift();
    this.frameDeltas.push(dtMs); if (this.frameDeltas.length > 300) this.frameDeltas.shift();
    this.fpsWindow.push(now); if (this.fpsWindow.length > 60) this.fpsWindow.shift();
    this.frames++;
    this.dirty = false;
    // Adaptive resolution from the smoothed frame time, only while frames run continuously.
    const warm = !this.adaptLocked && this.frames > 150 && this.loadedFlags.ship && this.loadedFlags.claude;
    if (!onChangeOnly && warm) {
      this.smoothMs += (dtMs - this.smoothMs) * 0.1;
      this.adapt = adaptScale(this.adapt, this.smoothMs, this.profile);
      if (Math.abs(this.adapt.scale - this.lastScaleApplied) > 0.03) { this.lastScaleApplied = this.adapt.scale; this.resize(); }
    }
    if (this.running) this.raf = requestAnimationFrame(this.loop);
  };

  private frame(dt: number, now: number) {
    const reduced = this.opts.reducedMotion;
    const staticMode = this.profile.frameCap === null;
    if (!reduced && !staticMode) this.clockT += dt; else if (this.animating()) this.clockT += dt;
    if (this.transition) {
      const s = sampleTransition(this.transition.plan, now - this.transition.start);
      this.applyPose(s.pose);
      if (s.done) { this.transition = null; this.skipBtn.style.display = "none"; this.afterMove(); }
    } else if (this.view.kind === "station-fly" && this.motionAllowed()) {
      this.flyAzimuth += dt * 0.22;
      const p = this.currentPose();
      this.applyPose({ ...p, azimuth: this.flyAzimuth });
    } else {
      if (this.view.kind === "ship" && this.ship) {
        const d = this.ship.group.position.clone().sub(this.controls.target);
        this.camera.position.add(d); this.controls.target.add(d);
      }
      if (this.controls.update()) this.lastInput = performance.now();
    }
    // Decoration: slow spin and cloud drift, off under reduced motion and in Static (nothing may force frames there).
    if (!reduced && !staticMode) {
      for (const p of this.planets.values()) {
        p.group.children.forEach((c) => { if (c === p.lod0 || c === p.lod1) c.rotation.y += p.spin * dt * 0.5; });
        if (p.platforms) p.platforms.rotation.y += 0.01 * dt;
        p.mat.uniforms.uCloudAngle!.value += dt * 0.006;
      }
      if (this.station) this.station.group.rotation.y += dt * 0.025;
    }
    this.stepShip(dt);
    // Level of detail for worlds and the station.
    for (const p of this.planets.values()) {
      const d = this.camera.position.distanceTo(p.group.position);
      const lod = planetLod(d, p.radius);
      p.lod0.visible = lod === 0; p.lod1.visible = lod === 1;
    }
    if (this.station) {
      const lvl = realStationLod(this.camera.position.length(), this.station.radius);
      this.station.lods.forEach((o, i) => { o.visible = i === Math.min(lvl, this.station!.lods.length - 1); });
    }
    this.sunSprite.position.copy(this.camera.position).addScaledVector(SUN_DIR, 5000);
    this.updateLabels();
    this.render();
    if (!this.firstPaint) { this.firstPaint = true; }
  }

  private render() {
    this.renderer.info.reset();
    const t = this.gpuBegin();
    if (this.composerBloom && this.composerFinal && !this.behind) {
      for (const b of this.bloomItems) {
        const m = b.obj as THREE.Mesh;
        b.wasVisible = b.obj.visible;
        if (b.swap) { b.original = m.material; m.material = b.swap; } else { const u = (m.material as THREE.ShaderMaterial)?.uniforms?.uEmissiveOnly; if (u) u.value = 1; }
        if ((b.obj as THREE.Sprite).isSprite && b.obj !== this.sunSprite) b.obj.visible = false;
      }
      for (const st of this.starLayers) st.visible = false;
      this.composerBloom.render();
      for (const b of this.bloomItems) {
        const m = b.obj as THREE.Mesh;
        if (b.swap && b.original) m.material = b.original; else { const u = (m.material as THREE.ShaderMaterial)?.uniforms?.uEmissiveOnly; if (u) u.value = 0; }
        b.obj.visible = b.wasVisible; b.original = null;
      }
      for (const st of this.starLayers) st.visible = true;
      this.composerFinal.render();
    } else {
      this.renderer.render(this.scene, this.camera);
    }
    this.gpuEnd(t);
  }

  /** Labels are quiet: a world's own label is hidden while the camera is close to it (the side panel already names it), the ship's only shows when it is not tiny or when selected. */
  private updateLabels() {
    const r = this.canvas.getBoundingClientRect();
    const v = new THREE.Vector3();
    const focusId = this.view.kind === "node" ? this.view.id : null;
    for (const [id, l] of this.labels) {
      const p = l.pos();
      v.copy(p).project(this.camera);
      let show = v.z > -1 && v.z < 1;
      if (show) {
        const dist = this.camera.position.distanceTo(p);
        if (id === "ship:claude") show = this.view.kind === "ship" ? false : dist > 4 || id === this.selected;
        else if (id === focusId || this.view.kind === "station-fly" && id === this.slice.station?.id) show = false;
        else if (this.view.kind === "ship") show = false;
      }
      l.el.style.display = show ? "" : "none";
      if (show) l.el.style.transform = `translate(${((v.x * 0.5 + 0.5) * r.width).toFixed(1)}px,${((-v.y * 0.5 + 0.5) * r.height).toFixed(1)}px) translate(-50%,-100%)`;
    }
  }

  // ---------------------------------------------------------------------------------------------- housekeeping
  private resize() {
    const w = Math.max(1, this.host.clientWidth), h = Math.max(1, this.host.clientHeight);
    const pr = effectivePixelRatio(window.devicePixelRatio || 1, this.profile, this.adapt.scale) * (this.behind ? 0.7 : 1);
    this.renderer.setPixelRatio(pr);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    if (this.composerBloom && this.composerFinal && this.bloomPass) {
      const frac = this.profile.bloom === "half" ? 0.5 : 0.25;
      this.composerFinal.setPixelRatio(pr); this.composerFinal.setSize(w, h);
      this.composerBloom.setPixelRatio(pr * frac); this.composerBloom.setSize(w, h);
      this.bloomPass.setSize(w * pr * frac, h * pr * frac);
    }
    this.dirty = true; this.wake();
  }

  private initGpuTimer() {
    try {
      const ext = this.gl2?.getExtension("EXT_disjoint_timer_query_webgl2") as { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number } | null | undefined;
      if (ext) this.gpuExt = { ext, pending: [] };
    } catch { this.gpuExt = null; }
  }
  private gpuBegin(): WebGLQuery | null {
    const g = this.gpuExt, gl = this.gl2;
    if (!g || !gl) return null;
    // Collect finished queries from earlier frames first.
    const disjoint = gl.getParameter(g.ext.GPU_DISJOINT_EXT);
    for (const q of [...g.pending]) {
      if (gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) {
        if (!disjoint) { this.gpu.push(Number(gl.getQueryParameter(q, gl.QUERY_RESULT)) / 1e6); if (this.gpu.length > 300) this.gpu.shift(); }
        gl.deleteQuery(q); g.pending.splice(g.pending.indexOf(q), 1);
      }
    }
    if (g.pending.length > 4) return null;
    const q = gl.createQuery();
    gl.beginQuery(g.ext.TIME_ELAPSED_EXT, q);
    return q;
  }
  private gpuEnd(q: WebGLQuery | null) { const g = this.gpuExt, gl = this.gl2; if (q && g && gl) { gl.endQuery(g.ext.TIME_ELAPSED_EXT); g.pending.push(q); } }

  private onContextLost(e: Event) {
    e.preventDefault();
    if (this.disposed) return;
    this.lost = true;
    this.sync();
    this.opts.onNote?.("Graphics paused: the browser reported the graphics context lost. Trying to recover.");
    // If it does not come back, hand over to the simpler views.
    this.recoverTimer = window.setTimeout(() => { if (this.lost && !this.disposed) this.opts.onContextLost?.(); }, 4000);
  }
  private onContextRestored() {
    if (this.disposed) return;
    window.clearTimeout(this.recoverTimer);
    this.lost = false;
    this.contexts++;
    this.gl2 = this.renderer.getContext() as WebGL2RenderingContext;
    if (this.opts.stats) { this.gpuExt = null; this.initGpuTimer(); }
    this.opts.onNote?.(null);
    this.resize();
    this.dirty = true; this.wake();
  }
  /** For the evidence script only: asks the browser to lose and restore the context. */
  debugContext(action: "lose" | "restore") {
    // The extension object is fetched once: asking a lost context for it again returns null.
    this.loseExt ??= this.gl2?.getExtension("WEBGL_lose_context") ?? null;
    const ext = this.loseExt;
    if (!ext) return false;
    if (action === "lose") ext.loseContext(); else ext.restoreContext();
    return true;
  }

  /** Evidence only: pins the render scale (turns adaptive resolution off) so native and adapted output can be compared. */
  debugLockScale(v: number) { this.adaptLocked = true; this.adapt = { scale: v, over: 0, under: 0 }; this.lastScaleApplied = v; this.resize(); }
  private adaptLocked = false;
  /** While the tablet panel is open over the scene it is held back: a lighter frame cap, no bloom, a smaller render scale (a full-width dock is the lightest). */
  setBehind(mode: null | "side" | "full") {
    if (mode === this.behind) return;
    this.behind = mode; this.resize(); this.wake();
  }
  private behind: null | "side" | "full" = null;
  debugRunning() { return { running: this.running, frames: this.frames, raf: this.raf !== 0 }; }

  getStats(): RealStats {
    const s = [...this.cpu].sort((a, b) => a - b);
    const avg = s.length ? s.reduce((a, b) => a + b, 0) / s.length : 0;
    const fd = [...this.frameDeltas].sort((a, b) => a - b);
    const w = this.fpsWindow;
    const span = w.length > 1 ? w[w.length - 1]! - w[0]! : 0;
    const info = this.renderer.info;
    let bytes = 0;
    for (const t of this.textures) { const im = t.image as { width?: number; height?: number } | undefined; if (im?.width && im?.height) bytes += im.width * im.height * 4 * (t.generateMipmaps || t.minFilter !== THREE.LinearFilter ? 1.333 : 1); }
    const g = [...this.gpu].sort((a, b) => a - b);
    const mem = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
    return {
      cpuMsAvg: avg, cpuMsP95: s.length ? s[Math.floor(s.length * 0.95)]! : 0, frames: this.frames, drawCalls: info.render.calls, triangles: info.render.triangles,
      geometries: info.memory.geometries, textures: info.memory.textures, pixelRatio: this.renderer.getPixelRatio(), fps: span > 0 ? ((w.length - 1) / span) * 1000 : 0,
      profile: this.profile.id, renderScale: this.adapt.scale, gpuMsAvg: g.length ? g.reduce((a, b) => a + b, 0) / g.length : null, gpuMsP95: g.length ? g[Math.floor(g.length * 0.95)]! : null,
      gpuTimer: this.gpuExt ? "available" : "unavailable", textureMemoryMB: bytes / 1048576, heapMB: mem ? mem.usedJSHeapSize / 1048576 : null,
      frameMsP95: fd.length ? fd[Math.floor(fd.length * 0.95)]! : 0, contexts: this.contexts, loaded: { ...this.loadedFlags },
    };
  }
  resetStats() { this.cpu = []; this.frameDeltas = []; this.gpu = []; this.fpsWindow = []; this.frames = 0; }
  /** For the evidence scripts: camera state, the ship's motion state (no progress figure) and what is loaded. */
  cameraDebug() { return { distance: this.camera.position.distanceTo(this.controls.target), tweening: !!this.transition, target: this.controls.target.toArray(), view: this.view.kind }; }
  debugState() { return { shipVisible: this.ship?.group.visible ?? null, gap: this.gapKind(), motion: { ...this.motion }, journey: shipJourney(this.shipView ?? undefined), loaded: { ...this.loadedFlags }, planets: [...this.planets.keys()], labels: [...this.labels.keys()], lost: this.lost, running: this.running, frames: this.frames }; }
  snapshot(): string { this.frame(0, performance.now()); return this.canvas.toDataURL("image/png"); }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.running = false;
    cancelAnimationFrame(this.raf);
    window.clearTimeout(this.recoverTimer);
    this.observers.forEach((f) => f());
    this.controls.dispose();
    for (const [id, pl] of [...this.planets]) this.removePlanet(id, pl);
    this.removeShip(); this.removeStation();
    this.composerBloom?.dispose(); this.composerFinal?.dispose(); this.bloomPass?.dispose();
    this.composerBloom?.renderTarget1.dispose(); this.composerBloom?.renderTarget2.dispose();
    this.composerFinal?.renderTarget1.dispose(); this.composerFinal?.renderTarget2.dispose();
    for (const o of this.owned) o.dispose();
    this.owned = [];
    this.sunSprite.material.dispose();
    this.blackMat.dispose();
    this.envTarget?.dispose();
    for (const t of this.textures) t.dispose();
    this.textures.clear();
    if (this.gpuExt && this.gl2) for (const q of this.gpuExt.pending) this.gl2.deleteQuery(q);
    this.scene.clear();
    this.labelLayer.remove(); this.controlsBar.remove(); this.caption.remove(); this.infoBtn.remove(); this.liveRegion.remove();
    this.renderer.dispose();
  }
}
