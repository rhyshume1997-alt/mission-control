import * as T from "three";
import { EDGE_LOOK } from "@/lib/mission/universe/edge-style";
import { styleFor } from "@/lib/mission/universe/art";
import type { Frame, SystemMap, SystemWorld } from "@/lib/mission/universe/real/system";
import { OZO_WORLD, type AskTraffic } from "@/lib/mission/universe/ask";
import type { WorldCard } from "@/lib/mission/universe/cards";
import { designFor } from "./atlas";
import { spinAngle } from "@/lib/mission/universe/ambient";
import type { Vec3 } from "@/lib/mission/universe/layout";

// Far level of detail: every world in one instanced draw, lit like the close-up globe from the same shared maps,
// so the swap to the detailed globe is hard to see. Planned worlds are a faint wire outline, as in the 3D view.
const vertex = `
attribute vec3 land, water, air;
attribute vec4 look;
varying vec3 n, p, vLand, vWater, vAir;
varying vec4 vLook;
varying vec2 tex;
void main(){
  tex=uv;
  mat4 m=modelMatrix*instanceMatrix;
  n=normalize(mat3(m)*normal);
  vec4 world=m*vec4(position,1.);
  p=world.xyz;
  vLand=land; vWater=water; vAir=air; vLook=look;
  gl_Position=projectionMatrix*viewMatrix*world;
}`;
const fragment = `
varying vec3 n, p, vLand, vWater, vAir;
varying vec4 vLook;
varying vec2 tex;
uniform vec3 sun;
uniform sampler2D terrain, weather, relief;
void main(){
  vec3 N=normalize(n), V=normalize(cameraPosition-p);
  float mu=dot(N,sun);
  vec3 map=texture2D(terrain,tex).rgb;
  vec3 mask=texture2D(weather,tex).rgb;
  float ocean=vLook.y;
  if(ocean>=0.){
    float rock=texture2D(relief,tex).b;
    float height=dot(map,vec3(.24,.66,.1));
    vec3 stone=vLand*(.16+.65*rock+height*1.4);
    vec3 sea=vWater*(.12+.55*rock+.25*mask.r);
    map=mix(stone,sea,mask.b*ocean);
    float strata=.5+.5*sin(N.y*91.+rock*8.);
    map=mix(map,mix(vLand,vWater,strata)*(.3+.4*rock),vLook.z);
  }
  float cloud=mask.r*vLook.x;
  float direct=max(mu,0.)*smoothstep(-.065,.11,mu);
  vec3 col=map*(.036+1.64*pow(direct,.69))*(1.-.5*cloud);
  col=mix(col,vec3(.87,.86,.84)*smoothstep(-.14,.58,mu),clamp(cloud*.85,0.,.9));
  float fresnel=pow(1.-clamp(dot(N,V),0.,1.),3.);
  col+=vAir*.55*fresnel*(.06+1.2*smoothstep(-.2,.4,mu));
  gl_FragColor=vec4(col*vLook.w,1.);
  #include <colorspace_fragment>
}`;

const DASH = {
  solid: { dash: 1e6, gap: 0 },
  dashed: { dash: 34, gap: 22 },
  interrupted: { dash: 90, gap: 30 },
  dotted: { dash: 5, gap: 20 },
} as const;

type Shared = { terrain: T.IUniform; weather: T.IUniform; relief: T.IUniform; sun: T.IUniform };

export type SystemLayer = ReturnType<typeof createSystem>;

/**
 * The whole universe around the detailed globe: instanced far planets, links and names. `group` carries the frame
 * transform, so a change of frame moves everything here in one assignment.
 */
export function createSystem(opts: {
  segments: number;
  shared: Shared;
  host: HTMLElement;
  select: (id: string) => void;
  keys: (e: KeyboardEvent) => void;
}) {
  const group = new T.Group();
  const sphere = new T.SphereGeometry(1, opts.segments, opts.segments / 2);
  const outline = new T.SphereGeometry(1, 18, 9);
  const material = new T.ShaderMaterial({ vertexShader: vertex, fragmentShader: fragment, uniforms: { ...opts.shared } });
  const wireMaterial = new T.MeshBasicMaterial({ color: 0x6b7686, wireframe: true, transparent: true, opacity: 0.4, depthWrite: false });
  const layer = document.createElement("div");
  layer.className = "orbit-labels";
  layer.addEventListener("keydown", opts.keys);
  opts.host.appendChild(layer);
  let solid: T.InstancedMesh | null = null;
  let wire: T.InstancedMesh | null = null;
  let lines: T.LineSegments[] = [];
  let map: SystemMap | null = null;
  let hidden: string | null = null;
  const where = new Map<string, { mesh: T.InstancedMesh; index: number; matrix: T.Matrix4; angle: number; radius: number }>();
  // Where each world is now. Ambient motion moves them a little; at rest this is the layout.
  let current = new Map<string, Vec3>();
  const labels = new Map<string, HTMLButtonElement>();
  const widths = new Map<string, number>();
  // Ask ships: out from Ozo to an AI that is answering, held there, and home when its answer is recorded.
  const shipGeometry = new T.ConeGeometry(1, 2.8, 12).rotateX(Math.PI / 2);
  const shipMaterial = new T.MeshBasicMaterial({ color: 0xffd479 });
  const trailMaterial = new T.LineDashedMaterial({ color: 0xffd479, dashSize: 18, gapSize: 12, transparent: true, opacity: 0.85, depthWrite: false });
  type Ship = { mesh: T.Mesh; trail: T.Line; phase: "out" | "hold" | "back"; t: number };
  const ships = new Map<string, Ship>();
  const suffix = new Map<string, string>();
  // Everything mode: every world carries a live card (name, state word and, for AIs, what the records say it is doing).
  let cards = new Map<string, WorldCard>();
  /** Idle activity from the roaming layer, by world: shown only where the records say the AI is plain "Idle". */
  let idle: ReadonlyMap<string, string> = new Map();
  const idleLine = (id: string) => {
    const c = cards.get(id);
    return c && !c.working && c.doing === "Idle" ? idle.get(id) ?? null : null;
  };
  const fallbackWord: Record<string, string> = { operational: "Operational", connected: "Connected", unverified: "Unverified", degraded: "Degraded", not_configured: "Not connected" };
  function fill(w: SystemWorld, el: HTMLButtonElement) {
    const c = cards.get(w.id);
    const word = c?.word ?? (w.planned ? "Planned" : fallbackWord[w.state] ?? w.stateLabel);
    const line = idleLine(w.id) ?? c?.doing;
    const doing = line ? (c?.demo ? `Demo: ${line}` : line) : null;
    const name = document.createElement("span");
    name.className = "card-name";
    name.textContent = w.label;
    const state = document.createElement("span");
    state.className = "card-word";
    state.textContent = word;
    el.replaceChildren(name, state);
    if (doing) {
      const d = document.createElement("span");
      d.className = "card-doing";
      d.textContent = doing;
      el.appendChild(d);
    }
    el.dataset.tone = c?.tone ?? (w.planned ? "planned" : w.state === "not_configured" ? "not_connected" : w.state);
    el.dataset.working = c?.working ? "1" : "0";
    el.dataset.demo = c?.demo ? "1" : "0";
    el.setAttribute("aria-label", `${w.label}: ${word}${doing ? `. ${doing}` : ""}. Show its details.`);
    sizes.delete(w.id);
  }
  const sizes = new Map<string, { w: number; h: number }>();
  let reserve: { w: number; h: number; boxes: { x0: number; x1: number; y0: number; y1: number }[] } = { w: 0, h: 0, boxes: [] };
  let frames = 0;
  const leaders = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  leaders.setAttribute("class", "orbit-leaders");
  leaders.setAttribute("aria-hidden", "true");

  function clear() {
    for (const mesh of [solid, wire]) if (mesh) { group.remove(mesh); mesh.dispose(); }
    solid?.geometry.dispose();
    for (const l of lines) { group.remove(l); l.geometry.dispose(); (l.material as T.Material).dispose(); }
    solid = wire = null;
    lines = [];
    where.clear();
    current = new Map();
    for (const el of labels.values()) el.remove();
    labels.clear();
    widths.clear();
    sizes.clear();
  }

  function build(value: SystemMap) {
    clear();
    map = value;
    hidden = null;
    const real = value.worlds.filter((w) => !w.planned);
    const planned = value.worlds.filter((w) => w.planned);
    if (real.length) {
      solid = new T.InstancedMesh(sphere.clone(), material, real.length);
      const land = new Float32Array(real.length * 3), water = new Float32Array(real.length * 3), air = new Float32Array(real.length * 3);
      const look = new Float32Array(real.length * 4);
      const c = new T.Color();
      real.forEach((w, i) => {
        const spec = designFor(w.id, w.style);
        const art = styleFor(w.style);
        // A world without a design is a generic rocky globe on the shared maps, like the close-up's fallback.
        c.setHex(spec?.land ?? 0x8a8f99).offsetHSL(spec?.hue ?? 0, 0, 0).toArray(land, i * 3);
        c.setHex(spec?.water ?? 0x3d5a80).offsetHSL(spec?.hue ?? 0, 0, 0).toArray(water, i * 3);
        c.setRGB(0.16, 0.48, 1).lerp(new T.Color(art.glow).offsetHSL(spec?.hue ?? 0, 0, 0), spec ? 0.74 : 0.3).toArray(air, i * 3);
        look.set([spec?.haze ?? 0.4, spec?.ocean ?? 0.5, spec?.belts ?? 0, 1], i * 4);
        place(solid!, i, w, spec?.angle ?? 0.22);
      });
      const g = solid.geometry;
      g.setAttribute("land", new T.InstancedBufferAttribute(land, 3));
      g.setAttribute("water", new T.InstancedBufferAttribute(water, 3));
      g.setAttribute("air", new T.InstancedBufferAttribute(air, 3));
      g.setAttribute("look", new T.InstancedBufferAttribute(look, 4));
      solid.frustumCulled = false;
      group.add(solid);
    }
    if (planned.length) {
      wire = new T.InstancedMesh(outline, wireMaterial, planned.length);
      planned.forEach((w, i) => place(wire!, i, w, 0));
      wire.frustumCulled = false;
      group.add(wire);
    }
    // Links run surface to surface, grouped by how their kind is drawn: one draw per line style.
    const byDash = new Map<keyof typeof DASH, { pos: number[]; col: number[]; opacity: number; segs: [SystemWorld, SystemWorld][] }>();
    const at = new Map(value.worlds.map((w) => [w.id, w]));
    for (const link of value.links) {
      const a = at.get(link.from)!, b = at.get(link.to)!;
      const look = EDGE_LOOK[link.kind];
      const d = new T.Vector3(b.pos.x - a.pos.x, b.pos.y - a.pos.y, b.pos.z - a.pos.z);
      const span = d.length();
      if (span <= a.radius + b.radius + 1) continue;
      d.normalize();
      const start = new T.Vector3(a.pos.x, a.pos.y, a.pos.z).addScaledVector(d, a.radius * 1.08);
      const end = new T.Vector3(b.pos.x, b.pos.y, b.pos.z).addScaledVector(d, -b.radius * 1.08);
      const entry = byDash.get(look.dash) ?? { pos: [], col: [], opacity: 0, segs: [] };
      entry.pos.push(...start.toArray(), ...end.toArray());
      entry.segs.push([a, b]);
      const c = new T.Color(look.colour);
      entry.col.push(c.r, c.g, c.b, c.r, c.g, c.b);
      entry.opacity = Math.max(entry.opacity, look.opacity);
      byDash.set(look.dash, entry);
    }
    for (const [dash, entry] of byDash) {
      const geometry = new T.BufferGeometry();
      geometry.setAttribute("position", new T.Float32BufferAttribute(entry.pos, 3));
      geometry.setAttribute("color", new T.Float32BufferAttribute(entry.col, 3));
      const line = new T.LineSegments(
        geometry,
        new T.LineDashedMaterial({
          vertexColors: true, transparent: true, opacity: entry.opacity, depthWrite: false,
          dashSize: DASH[dash].dash, gapSize: DASH[dash].gap,
        }),
      );
      line.computeLineDistances();
      line.frustumCulled = false;
      line.userData.dash = dash;
      line.userData.segs = entry.segs;
      group.add(line);
      lines.push(line);
    }
    for (const w of value.worlds) {
      const el = document.createElement("button");
      el.type = "button";
      el.className = "universe-label";
      el.dataset.world = w.id;
      el.dataset.state = w.state;
      el.dataset.planned = w.planned ? "1" : "0";
      el.dataset.kind = w.kind;
      fill(w, el);
      el.style.visibility = "hidden";
      el.addEventListener("click", (e) => {
        e.stopPropagation();
        opts.select(w.id);
      });
      layer.appendChild(el);
      labels.set(w.id, el);
    }
  }

  function place(mesh: T.InstancedMesh, index: number, w: SystemWorld, angle: number) {
    const matrix = new T.Matrix4().compose(
      new T.Vector3(w.pos.x, w.pos.y, w.pos.z),
      new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 1, 0), angle),
      new T.Vector3(w.radius, w.radius, w.radius),
    );
    mesh.setMatrixAt(index, matrix);
    where.set(w.id, { mesh, index, matrix, angle, radius: w.radius });
    current.set(w.id, w.pos);
  }

  /**
   * Ambient motion: each world at its current place (`positions`) and turned by its own slow spin at time `t`; the links
   * follow their ends. Decoration only: no state, link kind or name changes.
   */
  const q = new T.Quaternion(), up = new T.Vector3(0, 1, 0), s3 = new T.Vector3(), p3 = new T.Vector3();
  function animate(positions: Map<string, Vec3>, t: number) {
    if (!map) return;
    const touched = new Set<T.InstancedMesh>();
    for (const w of map.worlds) {
      const spot = where.get(w.id);
      const pos = positions.get(w.id) ?? w.pos;
      current.set(w.id, pos);
      if (!spot) continue;
      q.setFromAxisAngle(up, spot.angle + (w.planned ? 0 : spinAngle(w.id, t)));
      spot.matrix.compose(p3.set(pos.x, pos.y, pos.z), q, s3.setScalar(spot.radius));
      if (w.id !== hidden) spot.mesh.setMatrixAt(spot.index, spot.matrix);
      touched.add(spot.mesh);
    }
    for (const mesh of touched) mesh.instanceMatrix.needsUpdate = true;
    for (const line of lines) {
      const segs = line.userData.segs as [SystemWorld, SystemWorld][];
      const attr = line.geometry.getAttribute("position") as T.BufferAttribute;
      segs.forEach(([a, b], i) => {
        const pa = current.get(a.id) ?? a.pos, pb = current.get(b.id) ?? b.pos;
        const d = new T.Vector3(pb.x - pa.x, pb.y - pa.y, pb.z - pa.z).normalize();
        const start = new T.Vector3(pa.x, pa.y, pa.z).addScaledVector(d, a.radius * 1.08);
        const end = new T.Vector3(pb.x, pb.y, pb.z).addScaledVector(d, -b.radius * 1.08);
        attr.setXYZ(i * 2, start.x, start.y, start.z);
        attr.setXYZ(i * 2 + 1, end.x, end.y, end.z);
      });
      attr.needsUpdate = true;
      line.computeLineDistances();
    }
  }

  /** Hide the far planet of the world the detailed globe now stands in for, or show them all. */
  function swap(id: string | null) {
    if (id === hidden) return;
    for (const key of [hidden, id]) {
      const spot = key ? where.get(key) : undefined;
      if (!spot) continue;
      spot.mesh.setMatrixAt(spot.index, key === id ? new T.Matrix4().makeScale(0, 0, 0) : spot.matrix);
      spot.mesh.instanceMatrix.needsUpdate = true;
    }
    hidden = id;
  }

  function setFrame(f: Frame) {
    group.scale.setScalar(f.scale);
    group.position.set(-f.offset.x * f.scale, -f.offset.y * f.scale, -f.offset.z * f.scale);
    group.updateMatrixWorld(true);
  }

  /** Which world a pointer ray hits first, if any. */
  function pick(ray: T.Raycaster): { id: string; distance: number } | null {
    if (!map) return null;
    const ids = new Map<T.Object3D, string[]>();
    if (solid) ids.set(solid, map.worlds.filter((w) => !w.planned).map((w) => w.id));
    if (wire) ids.set(wire, map.worlds.filter((w) => w.planned).map((w) => w.id));
    const hit = ray.intersectObjects([...ids.keys()], false).find((h) => h.instanceId !== undefined && ids.get(h.object)?.[h.instanceId] !== hidden);
    return hit ? { id: ids.get(hit.object)![hit.instanceId!]!, distance: hit.distance } : null;
  }

  /**
   * Place the names. Agents and the selection always show; anything else that would overlap a name already placed waits
   * until there is room. Hidden names are also out of the tab order.
   */
  function labelFrame(camera: T.PerspectiveCamera, width: number, height: number, show: boolean, selected: string | null) {
    layer.style.display = show ? "" : "none";
    if (!show || !map) return;
    if (leaders.parentNode !== layer) layer.prepend(leaders);
    const compactVal = width < 750 ? "1" : "0";
    if (layer.dataset.compact !== compactVal) {
      layer.dataset.compact = compactVal;
      sizes.clear();
    }
    // The view's own buttons and caption, measured now and then (they wrap on narrow screens): cards keep clear of them.
    if (frames++ % 30 === 0 || reserve.w !== width || reserve.h !== height) {
      const box = layer.getBoundingClientRect();
      const els = layer.parentElement?.querySelectorAll(".orbit-actions > *, .orbit-caption, .orbit-zoom > *") ?? [];
      reserve = { w: width, h: height, boxes: [...els].map((el) => el.getBoundingClientRect()).filter((r) => r.width && r.height)
        .map((r) => ({ x0: r.left - box.left - 3, x1: r.right - box.left + 3, y0: r.top - box.top - 3, y1: r.bottom - box.top + 3 })) };
    }
    const v = new T.Vector3();
    const tan = Math.tan((camera.fov * Math.PI) / 360);
    type Spot = { w: SystemWorld; el: HTMLButtonElement; x: number; y: number; lift: number; prio: number; dist: number };
    const spots: Spot[] = [];
    for (const w of map.worlds) {
      const el = labels.get(w.id)!;
      const at = current.get(w.id) ?? w.pos;
      v.set(at.x, at.y, at.z).applyMatrix4(group.matrixWorld);
      const dist = camera.position.distanceTo(v);
      v.project(camera);
      if (v.z > 1 || Math.abs(v.x) > 1.05 || Math.abs(v.y) > 1.05) {
        el.style.visibility = "hidden";
        continue;
      }
      const r = (w.radius * group.scale.x) / Math.max(1, dist) / tan * (height / 2);
      const prio = w.id === selected ? 1000 : w.kind === "agent" || w.kind === "station" ? 800 : w.kind === "system" ? 500 : w.kind === "business" ? 450 : w.kind === "moon" ? 180 : 250;
      spots.push({ w, el, x: (v.x * 0.5 + 0.5) * width, y: (-v.y * 0.5 + 0.5) * height, lift: Math.min(60, r + 4), prio: prio - (w.planned ? 60 : 0), dist });
    }
    spots.sort((a, b) => b.prio - a.prio || a.dist - b.dist);
    // Every card shows. Each tries spots around its planet (above, below, the sides, then further out); one that has to
    // move away from its planet gets a leader line back to it. Far worlds' cards are drawn smaller.
    type Box = { x0: number; x1: number; y0: number; y1: number };
    const placed: Box[] = [];
    const area = (b: Box, q: Box) => Math.max(0, Math.min(b.x1, q.x1) - Math.max(b.x0, q.x0)) * Math.max(0, Math.min(b.y1, q.y1) - Math.max(b.y0, q.y0));
    // Never cover a view button or caption when any free space exists.
    const overlap = (b: Box) => {
      let cost = 0;
      for (const q of reserve.boxes) {
        const a = area(b, q);
        if (a > 0) cost += 1e6 + a * 100;
      }
      for (const q of placed) cost += area(b, q);
      return cost;
    };
    const nearest = spots.length ? Math.min(...spots.map((x) => x.dist)) : 1;
    const narrow = width < 520 ? 0.88 : 1;
    const lines: string[] = [];
    for (const s of spots) {
      let size = sizes.get(s.w.id);
      if (!size) {
        size = { w: s.el.offsetWidth, h: s.el.offsetHeight };
        if (size.w) sizes.set(s.w.id, size);
        else size = { w: (s.el.textContent?.length ?? 10) * 6.2 + 18, h: s.el.querySelector(".card-doing") ? 34 : 20 };
      }
      // Agents and the selection at full size; far worlds smaller; moons and services smaller still.
      const small = s.w.kind === "moon" || s.w.kind === "service" ? 0.84 : 1;
      const k = s.prio >= 800 || s.w.id === selected
        ? narrow
        : Math.max(0.65, Math.min(small * narrow, (nearest / s.dist) ** 0.5 * small * narrow));
      const bw = size.w * k + 4, bh = size.h * k + 2;
      const at = (dx: number, dy: number): Box => {
        const cx = Math.min(width - bw / 2 - 2, Math.max(bw / 2 + 2, s.x + dx));
        const cy = Math.min(height - bh / 2 - 2, Math.max(bh / 2 + 2, s.y + dy));
        return { x0: cx - bw / 2, x1: cx + bw / 2, y0: cy - bh / 2, y1: cy + bh / 2 };
      };
      const lift = s.lift + bh / 2;
      const tries: [number, number][] = [[0, -lift], [0, lift], [s.lift + bw / 2, 0], [-s.lift - bw / 2, 0]];
      for (let ring = 1; ring <= 10; ring++) {
        const r = lift + ring * 20;
        for (let a = 0; a < 16; a++) { const t = (a / 16) * Math.PI * 2 - Math.PI / 2; tries.push([Math.cos(t) * (r + bw * 0.35), Math.sin(t) * r]); }
      }
      let best: Box | null = null, bestCost = Infinity;
      for (const [dx, dy] of tries) {
        const b = at(dx, dy);
        const cost = overlap(b);
        if (cost === 0) { best = b; bestCost = 0; break; }
        if (cost < bestCost) { best = b; bestCost = cost; }
      }
      if (bestCost > 0) {
        // Fallback: scan across the map ordered by distance from the planet so cards still avoid buttons and piles.
        const grid: { dx: number; dy: number; d: number }[] = [];
        for (let gy = 0; gy < 8; gy++) {
          const y = ((gy + 0.5) / 8) * height;
          for (let gx = 0; gx < 8; gx++) {
            const x = ((gx + 0.5) / 8) * width;
            grid.push({ dx: x - s.x, dy: y - s.y, d: Math.hypot(x - s.x, y - s.y) });
          }
        }
        grid.sort((a, b) => a.d - b.d);
        for (const g of grid) {
          const b = at(g.dx, g.dy);
          const cost = overlap(b);
          if (cost === 0) { best = b; bestCost = 0; break; }
          if (cost < bestCost) { best = b; bestCost = cost; }
        }
      }
      const box = best!;
      placed.push(box);
      s.el.style.visibility = "visible";
      s.el.dataset.active = s.w.id === selected ? "1" : "0";
      s.el.dataset.far = k < 0.95 ? "1" : "0";
      s.el.style.transform = `translate(${((box.x0 + box.x1) / 2).toFixed(1)}px,${((box.y0 + box.y1) / 2).toFixed(1)}px) translate(-50%,-50%) scale(${k.toFixed(2)})`;
      // A leader line when the card sits clear of its planet's usual spot.
      const cx = (box.x0 + box.x1) / 2, cy = (box.y0 + box.y1) / 2;
      if (Math.hypot(cx - s.x, cy - s.y) > lift + 14) {
        const ex = Math.max(box.x0, Math.min(box.x1, s.x)), ey = Math.max(box.y0, Math.min(box.y1, s.y));
        lines.push(`M${s.x.toFixed(1)} ${s.y.toFixed(1)}L${ex.toFixed(1)} ${ey.toFixed(1)}`);
      }
    }
    leaders.setAttribute("viewBox", `0 0 ${width} ${height}`);
    leaders.innerHTML = lines.length ? `<path d="${lines.join("")}"/>` : "";
    layer.dataset.leaders = String(lines.length);
  }

  /** The live cards, from `worldCards`: only real records change what an AI's card says it is doing. */
  function setCards(next: Map<string, WorldCard>) {
    cards = next;
    for (const w of map?.worlds ?? []) { const el = labels.get(w.id); if (el) fill(w, el); }
  }

  /** The roaming layer's activity lines. Only cards whose line changed are redrawn. */
  function setIdle(next: ReadonlyMap<string, string>) {
    const before = new Map([...idle.keys()].map((id) => [id, idleLine(id)]));
    idle = new Map(next);
    for (const id of new Set([...before.keys(), ...next.keys()])) {
      if (before.get(id) === idleLine(id)) continue;
      const w = map?.worlds.find((x) => x.id === id);
      const el = labels.get(id);
      if (w && el) fill(w, el);
    }
  }

  function ends(world: string) {
    const ozo = map?.worlds.find((w) => w.id === OZO_WORLD), to = map?.worlds.find((w) => w.id === world);
    if (!ozo || !to) return null;
    // Where the two worlds are now: ambient drift moves them a little from their resting places.
    const pa = current.get(ozo.id) ?? ozo.pos, pb = current.get(to.id) ?? to.pos;
    const a = new T.Vector3(pa.x, pa.y, pa.z), b = new T.Vector3(pb.x, pb.y, pb.z);
    const dir = b.clone().sub(a).normalize();
    return { from: a.addScaledVector(dir, ozo.radius * 1.12), to: b.addScaledVector(dir, -to.radius * 1.3), dir };
  }
  function dropShip(world: string) {
    const ship = ships.get(world);
    if (!ship) return;
    group.remove(ship.mesh, ship.trail);
    ship.trail.geometry.dispose();
    ships.delete(world);
    count();
  }
  // Which ships are out, for the browser checks: world=phase.
  const count = () => { layer.dataset.ships = [...ships].map(([w, s]) => `${w}=${s.phase}`).join(" "); };
  /** What the Ask records say now. A ship is launched only for an AI seen answering; one never seen leaving never returns. */
  function setTraffic(list: readonly AskTraffic[]) {
    const now = new Map(list.map((t) => [t.world, t]));
    for (const world of [...ships.keys()]) if (!now.has(world)) dropShip(world);
    for (const t of list) {
      const ship = ships.get(t.world);
      if (t.status === "answering" && (!ship || ship.phase === "back")) {
        if (ship) dropShip(t.world);
        const mesh = new T.Mesh(shipGeometry, shipMaterial);
        mesh.scale.setScalar(26);
        mesh.userData.askShip = t.world;
        const trail = new T.Line(new T.BufferGeometry(), trailMaterial);
        trail.frustumCulled = false;
        group.add(mesh, trail);
        ships.set(t.world, { mesh, trail, phase: "out", t: 0 });
      } else if (t.status === "answered" && ship && ship.phase !== "back") {
        ship.t = ship.phase === "out" ? 1 - ship.t : 0;
        ship.phase = "back";
      } else if (t.status !== "answered" && t.status !== "answering" && ship) dropShip(t.world);
    }
    count();
    for (const id of new Set([...suffix.keys(), ...list.map((t) => t.world)])) {
      const t = now.get(id);
      const next = !t ? "" : t.status === "answering" ? " · answering" : t.status === "unavailable" ? " · unavailable" : t.status === "waiting" ? " · waiting" : "";
      if ((suffix.get(id) ?? "") === next) continue;
      if (next) suffix.set(id, next); else suffix.delete(id);
      const w = map?.worlds.find((x) => x.id === id), el = labels.get(id);
      if (w && el) { el.dataset.ask = t?.status ?? ""; widths.delete(id); }
    }
  }
  /** Move the ships. Returns whether any is still travelling, so the caller keeps drawing. */
  function stepShips(dt: number, still: boolean) {
    let moving = false;
    for (const [world, ship] of ships) {
      const e = ends(world);
      if (!e) { dropShip(world); continue; }
      if (ship.phase !== "hold") ship.t = still ? 1 : Math.min(1, ship.t + dt / 2600);
      const k = ship.t < 0.5 ? 2 * ship.t * ship.t : 1 - (-2 * ship.t + 2) ** 2 / 2;
      const [a, b] = ship.phase === "back" ? [e.to, e.from] : [e.from, e.to];
      ship.mesh.position.copy(a).lerp(b, ship.phase === "hold" ? 1 : k);
      ship.mesh.lookAt(ship.mesh.position.clone().add(ship.phase === "back" ? e.dir.clone().negate() : e.dir));
      ship.trail.visible = ship.phase !== "back";
      if (ship.trail.visible) {
        ship.trail.geometry.setFromPoints([e.from, ship.mesh.position.clone()]);
        ship.trail.computeLineDistances();
      }
      if (ship.t >= 1 && ship.phase === "out") { ship.phase = "hold"; count(); }
      else if (ship.t >= 1 && ship.phase === "back") dropShip(world);
      else if (ship.phase !== "hold") moving = true;
    }
    return moving;
  }

  return {
    group,
    setTraffic,
    setCards,
    setIdle,
    stepShips,
    shipCount: () => ships.size,
    build,
    setFrame,
    swap,
    pick,
    labelFrame,
    animate,
    get map() {
      return map;
    },
    dispose() {
      for (const world of [...ships.keys()]) dropShip(world);
      shipGeometry.dispose();
      shipMaterial.dispose();
      trailMaterial.dispose();
      clear();
      sphere.dispose();
      outline.dispose();
      material.dispose();
      wireMaterial.dispose();
      layer.remove();
    },
  };
}
