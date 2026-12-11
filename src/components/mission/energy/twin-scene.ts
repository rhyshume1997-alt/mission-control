/**
 * The 3D digital twin, drawn with three.js. It draws the Blender model (public/twin/house.glb) and the flow lines described
 * by `TwinState` (src/lib/mission/energy/twin.ts). It decides nothing: which links exist, which are grey and which animate
 * all come from the state. It only draws, never fetches data and never controls anything.
 *
 * Reuses the Universe's choices: low-power renderer, capped pixel ratio, no shadows, a loop that stops when the page is
 * hidden or scrolled away, and an on-demand loop (no moving beads) under reduced motion.
 */
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import type { TwinComponentId, TwinLink, TwinState } from "@/lib/mission/energy/twin";

/** Which exported mesh stands for which component. The grid pole belongs to the meter and grid connection. */
export const MESH_TO_COMPONENT: Record<string, TwinComponentId> = {
  solar_panels: "solar", meter: "meter", grid_pole: "meter", house: "house", ev_charger: "ev_charger", ev: "ev", server: "server", workstation: "workstation", router: "router", battery_slot: "battery",
};
const COLOURS = { measured: 0x3aa7ff, derived: 0x7ad7c1, estimated: 0xf2b84b, grey: 0x8b919c, idle: 0xcfd6e0 };

export type TwinSceneOptions = { reducedMotion: boolean; onSelect: (id: TwinComponentId | null) => void; onFail: (why: string) => void; url?: string };
type Bead = { mesh: THREE.Mesh; curve: THREE.Curve<THREE.Vector3>; t: number; speed: number };

export class TwinScene {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(40, 1, 0.1, 200);
  private controls: OrbitControls;
  private labelLayer: HTMLElement;
  private anchors = new Map<TwinComponentId, THREE.Vector3>();
  private meshes: { mesh: THREE.Mesh; id: TwinComponentId }[] = [];
  private linkGroup = new THREE.Group();
  private labels: { el: HTMLElement; at: THREE.Vector3 }[] = [];
  private beads: Bead[] = [];
  private state: TwinState | null = null;
  private selected: TwinComponentId | null = null;
  private disposed = false;
  private raf = 0;
  private onScreen = true;
  private visible = true;
  private cleanup: (() => void)[] = [];
  private dispose_: { dispose(): void }[] = [];
  private ray = new THREE.Raycaster();
  private down: { x: number; y: number } | null = null;

  constructor(private canvas: HTMLCanvasElement, private host: HTMLElement, private opts: TwinSceneOptions) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "low-power", alpha: false });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.95;
    this.scene.background = new THREE.Color(0x0e1420);
    this.scene.add(new THREE.HemisphereLight(0xdce8ff, 0x445066, 1.5));
    const sun = new THREE.DirectionalLight(0xfff1d6, 2.2);
    sun.position.set(-6, 10, 8);
    this.scene.add(sun);
    this.scene.add(this.linkGroup);
    this.camera.position.set(-2.5, 5.2, 10.8);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.target.set(0.5, 1.2, 0.3);
    this.controls.enableDamping = !opts.reducedMotion;
    this.controls.minDistance = 5;
    this.controls.maxDistance = 30;
    this.controls.maxPolarAngle = Math.PI * 0.49;
    this.controls.addEventListener("change", () => this.wake());
    this.labelLayer = document.createElement("div");
    this.labelLayer.setAttribute("data-twin-labels", "");
    this.labelLayer.style.cssText = "position:absolute;inset:0;overflow:hidden;pointer-events:none";
    host.appendChild(this.labelLayer);

    const ro = new ResizeObserver(() => this.resize());
    ro.observe(host);
    this.cleanup.push(() => ro.disconnect());
    const io = new IntersectionObserver((e) => { this.onScreen = e[0]?.isIntersecting ?? true; this.sync(); }, { threshold: 0.01 });
    io.observe(host);
    this.cleanup.push(() => io.disconnect());
    const vis = () => { this.visible = !document.hidden; this.sync(); };
    document.addEventListener("visibilitychange", vis);
    this.cleanup.push(() => document.removeEventListener("visibilitychange", vis));
    const lost = (e: Event) => { e.preventDefault(); if (!this.disposed) this.opts.onFail("The 3D view lost its graphics context, so the flat diagram is shown."); };
    canvas.addEventListener("webglcontextlost", lost);
    this.cleanup.push(() => canvas.removeEventListener("webglcontextlost", lost));
    const pd = (e: PointerEvent) => { this.down = { x: e.clientX, y: e.clientY }; };
    const pu = (e: PointerEvent) => { if (this.down && Math.hypot(e.clientX - this.down.x, e.clientY - this.down.y) < 5) this.pick(e); this.down = null; };
    canvas.addEventListener("pointerdown", pd);
    canvas.addEventListener("pointerup", pu);
    this.cleanup.push(() => { canvas.removeEventListener("pointerdown", pd); canvas.removeEventListener("pointerup", pu); });
    this.resize();
    void this.load(opts.url ?? "/twin/house.glb");
  }

  private async load(url: string) {
    try {
      const g = await new GLTFLoader().loadAsync(url);
      if (this.disposed) return;
      g.scene.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh) return;
        const id = MESH_TO_COMPONENT[m.name.replace(/\.\d+$/, "")] ?? MESH_TO_COMPONENT[m.parent?.name ?? ""];
        if (id) this.meshes.push({ mesh: m, id });
        // Own the materials so a highlight never leaks into a shared one.
        m.material = Array.isArray(m.material) ? m.material.map((x) => x.clone()) : m.material.clone();
        this.dispose_.push(m.geometry);
      });
      this.scene.add(g.scene);
      const boxes = new Map<TwinComponentId, THREE.Box3>();
      for (const { mesh, id } of this.meshes) { const b = (boxes.get(id) ?? new THREE.Box3()).union(new THREE.Box3().setFromObject(mesh)); boxes.set(id, b); }
      for (const [id, b] of boxes) this.anchors.set(id, b.getCenter(new THREE.Vector3()));
      // Links attach to the front of the house so the lines are not hidden inside it.
      const house = this.anchors.get("house");
      if (house) this.anchors.set("house", house.clone().add(new THREE.Vector3(0, -0.3, 1.2)));
      this.rebuild();
      this.applySelected();
      this.wake();
    } catch (e) {
      if (!this.disposed) this.opts.onFail(`The 3D model could not load (${(e as Error).message}).`);
    }
  }

  setState(s: TwinState) { this.state = s; this.rebuild(); this.wake(); }
  setSelected(id: TwinComponentId | null) { this.selected = id; this.applySelected(); this.wake(); }

  private applySelected() {
    for (const { mesh, id } of this.meshes) {
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const m of mats as THREE.MeshStandardMaterial[]) {
        if (!("emissive" in m)) continue;
        // Highlight by lifting the emissive colour; the real emissive parts (LEDs) keep their own look otherwise.
        const base = (m.userData.baseEmissive ??= m.emissive.clone()) as THREE.Color;
        if (id === this.selected) m.emissive.setRGB(0.22, 0.3, 0.45); else m.emissive.copy(base);
      }
    }
  }

  private clearLinks() {
    for (const c of [...this.linkGroup.children]) {
      this.linkGroup.remove(c);
      const m = c as THREE.Mesh;
      m.geometry?.dispose();
      (m.material as THREE.Material | undefined)?.dispose();
    }
    this.beads = [];
    this.labels.forEach((l) => l.el.remove());
    this.labels = [];
  }

  private rebuild() {
    this.clearLinks();
    if (!this.state) return;
    for (const l of this.state.links) this.drawLink(l);
  }

  private drawLink(l: TwinLink) {
    // A source that is not connected has no link at all.
    if (l.state === "disconnected") return;
    const a = this.anchors.get(l.from), b = this.anchors.get(l.to);
    if (!a || !b) return;
    const mid = a.clone().lerp(b, 0.5);
    mid.y += 1.4 + a.distanceTo(b) * 0.2;
    const curve = new THREE.QuadraticBezierCurve3(a, mid, b);
    const pts = curve.getPoints(40);
    const colour = l.state === "not_measured" ? COLOURS.grey : l.state === "idle" ? COLOURS.idle : COLOURS[l.category === "measured" ? "measured" : l.category === "derived" ? "derived" : "estimated"];
    const geo = new THREE.BufferGeometry().setFromPoints(pts);
    const dashed = l.state === "not_measured";
    const mat = dashed ? new THREE.LineDashedMaterial({ color: colour, dashSize: 0.25, gapSize: 0.2, transparent: true, opacity: 0.8 }) : new THREE.LineBasicMaterial({ color: colour });
    // Drawn links are thin tubes so they read at a distance; a grey Not measured link stays a dashed line.
    let line: THREE.Object3D;
    if (dashed) { const ln = new THREE.Line(geo, mat); ln.computeLineDistances(); line = ln; }
    else { geo.dispose(); line = new THREE.Mesh(new THREE.TubeGeometry(curve, 40, l.state === "idle" ? 0.025 : 0.05, 6, false), new THREE.MeshBasicMaterial({ color: colour })); }
    this.linkGroup.add(line);
    // Moving beads only for a measured, non-zero flow, and only when motion is allowed.
    if (l.animate && !this.opts.reducedMotion) {
      const speed = Math.min(0.5, 0.12 + (l.watts ?? 0) / 20000);
      for (let i = 0; i < 4; i++) {
        const bg = new THREE.SphereGeometry(0.14, 10, 8);
        const bm = new THREE.MeshBasicMaterial({ color: colour });
        const mesh = new THREE.Mesh(bg, bm);
        this.linkGroup.add(mesh);
        this.beads.push({ mesh, curve, t: i / 4, speed });
      }
    }
    const el = document.createElement("div");
    el.textContent = l.caption;
    el.setAttribute("data-link", l.id);
    el.style.cssText = `position:absolute;transform:translate(-50%,-50%);padding:1px 6px;border-radius:4px;font:11px system-ui,sans-serif;white-space:nowrap;background:rgba(14,20,32,.82);color:${l.state === "not_measured" ? "#aeb4bf" : "#e8f0ff"};border:1px solid ${l.state === "not_measured" ? "#5c636f" : "#3a4a66"}`;
    this.labelLayer.appendChild(el);
    this.labels.push({ el, at: curve.getPoint(0.3 + 0.4 * ((this.labels.length * 0.37) % 1)) });
  }

  private pick(e: PointerEvent) {
    const r = this.canvas.getBoundingClientRect();
    this.ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), this.camera);
    const hit = this.ray.intersectObjects(this.meshes.map((m) => m.mesh), false)[0];
    const id = hit ? this.meshes.find((m) => m.mesh === hit.object)?.id ?? null : null;
    this.opts.onSelect(id);
  }

  private resize() {
    const w = Math.max(1, this.host.clientWidth), h = Math.max(1, this.host.clientHeight);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.wake();
  }

  private moving() { return this.beads.length > 0 && !this.opts.reducedMotion; }
  private sync() { if (this.disposed) return; if (this.onScreen && this.visible && this.moving()) { if (!this.raf) this.raf = requestAnimationFrame(this.frame); } else this.wake(); }
  private wake() { if (this.disposed) return; if (!this.raf && this.onScreen && this.visible) this.raf = requestAnimationFrame(this.frame); }
  private last = 0;
  private frame = (now: number) => {
    this.raf = 0;
    if (this.disposed) return;
    const dt = Math.min(0.1, (now - this.last) / 1000 || 0.016);
    this.last = now;
    for (const b of this.beads) { b.t = (b.t + b.speed * dt) % 1; b.mesh.position.copy(b.curve.getPoint(b.t)); }
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
    const w = this.host.clientWidth, h = this.host.clientHeight;
    // Place each label at its link, then nudge any that would overlap another downwards so every caption stays readable.
    const placed: { x: number; y: number; w: number; h: number }[] = [];
    const order = this.labels.map((l) => { const p = l.at.clone().project(this.camera); return { l, x: ((p.x + 1) / 2) * w, y: ((1 - p.y) / 2) * h, behind: p.z > 1 }; }).sort((p, q) => p.y - q.y);
    for (const o of order) {
      o.l.el.style.display = o.behind ? "none" : "block";
      if (o.behind) continue;
      const bw = o.l.el.offsetWidth || 120, bh = o.l.el.offsetHeight || 18;
      let y = o.y;
      for (let guard = 0; guard < 12; guard++) {
        const hit = placed.find((q) => Math.abs(q.x - o.x) < (q.w + bw) / 2 && Math.abs(q.y - y) < (q.h + bh) / 2);
        if (!hit) break;
        y = hit.y + (hit.h + bh) / 2 + 2;
      }
      placed.push({ x: o.x, y, w: bw, h: bh });
      o.l.el.style.left = `${o.x}px`;
      o.l.el.style.top = `${y}px`;
    }
    if (this.moving() && this.onScreen && this.visible) this.raf = requestAnimationFrame(this.frame);
  };

  /** For the test harness: how many beads are moving (zero when nothing measured flows, or motion is reduced). */
  debug() { return { beads: this.beads.length, labels: this.labels.map((l) => l.el.textContent), meshes: this.meshes.length, links: this.linkGroup.children.filter((c) => (c as THREE.Line).isLine || (c as THREE.Mesh).geometry?.type === "TubeGeometry").length }; }

  dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.cleanup.forEach((f) => f());
    this.clearLinks();
    this.labelLayer.remove();
    this.dispose_.forEach((d) => d.dispose());
    for (const { mesh } of this.meshes) { for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) m.dispose(); }
    this.controls.dispose();
    this.renderer.dispose();
  }
}
