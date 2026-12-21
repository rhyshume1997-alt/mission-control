import * as T from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

// The AIs' own ships (the Blender models the classic 3D view flies, public/universe/ship_<id>.glb), merged at load into
// one geometry so the whole fleet is a single draw. Each vertex carries which ship it belongs to; the shader moves it by
// that ship's matrix, so every ship flies on its own. Hulls keep their painted colours and the engine glow stays lit.

export type Fleet = {
  geometry: T.BufferGeometry;
  /** Slot in the shader's arrays per ship id. */
  index: Map<string, number>;
  /** Height of each ship's deck above its centre, in ship lengths, where its character stands. */
  deck: Map<string, number>;
  count: number;
};

/**
 * One ship's parts, in ship lengths (its longest side is 1), centred on the origin, nose along +Z. Hull colours come from
 * the model's own vertex paint; the glow parts take their material colour and are drawn unlit.
 */
function shipParts(scene: T.Object3D, slot: number, level: 0 | 1): { parts: T.BufferGeometry[]; deck: number } | null {
  scene.updateMatrixWorld(true);
  const raw: { geo: T.BufferGeometry; glow: boolean; color: T.Color }[] = [];
  scene.traverse((o) => {
    if (!(o instanceof T.Mesh) || !new RegExp(`_LOD${level}$`).test(o.name)) return;
    const mat = Array.isArray(o.material) ? o.material[0] : o.material;
    const glow = /glow/i.test(o.name) || /glow/i.test(mat?.name ?? "");
    const geo = (o.geometry as T.BufferGeometry).clone().applyMatrix4(o.matrixWorld);
    raw.push({ geo: geo.index ? geo.toNonIndexed() : geo, glow, color: (mat as T.MeshStandardMaterial | undefined)?.color?.clone() ?? new T.Color(1, 1, 1) });
  });
  if (!raw.length) return null;
  const box = new T.Box3();
  for (const r of raw) { r.geo.computeBoundingBox(); box.union(r.geo.boundingBox!); }
  const size = box.getSize(new T.Vector3());
  const centre = box.getCenter(new T.Vector3());
  const s = 1 / Math.max(size.x, size.z, 1e-6);
  const parts = raw.map(({ geo, glow, color }) => {
    geo.translate(-centre.x, -centre.y, -centre.z).scale(s, s, s);
    const n = geo.getAttribute("position").count;
    const paint = geo.getAttribute("color");
    const tint = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      // Painted hulls keep their paint; anything else takes its material colour.
      const [r, g, b] = paint && !glow ? [paint.getX(i), paint.getY(i), paint.getZ(i)] : [color.r, color.g, color.b];
      tint.set([r, g, b], i * 3);
    }
    const out = new T.BufferGeometry();
    out.setAttribute("position", geo.getAttribute("position"));
    if (!geo.getAttribute("normal")) geo.computeVertexNormals();
    out.setAttribute("normal", geo.getAttribute("normal"));
    out.setAttribute("tint", new T.BufferAttribute(tint, 3));
    out.setAttribute("glow", new T.BufferAttribute(new Float32Array(n).fill(glow ? 1 : 0), 1));
    out.setAttribute("ship", new T.BufferAttribute(new Float32Array(n).fill(slot), 1));
    geo.dispose();
    return out;
  });
  // The deck: a little above the middle of the hull, so a character stands on it rather than inside or above a fin.
  return { parts, deck: size.y * s * 0.2 };
}

/** Load the ships for these ids. Resolves to null when none load, so the view keeps what it had. */
export async function loadFleet(ids: readonly string[], level: 0 | 1): Promise<Fleet | null> {
  if (typeof document === "undefined") return null;
  const loader = new GLTFLoader();
  const scenes = await Promise.all(ids.map((id) => loader.loadAsync(`/universe/ship_${id}.glb`).then((g) => g.scene).catch(() => null)));
  const index = new Map<string, number>(), deck = new Map<string, number>();
  const all: T.BufferGeometry[] = [];
  ids.forEach((id, i) => {
    const scene = scenes[i];
    if (!scene) return;
    const slot = index.size;
    const got = shipParts(scene, slot, level) ?? shipParts(scene, slot, level === 0 ? 1 : 0);
    if (!got) return;
    index.set(id, slot);
    deck.set(id, got.deck);
    all.push(...got.parts);
  });
  if (!all.length) return null;
  const geometry = mergeGeometries(all);
  for (const g of all) g.dispose();
  if (!geometry) return null;
  return { geometry, index, deck, count: index.size };
}

/**
 * The fleet's material: each vertex moved by its ship's matrix (a zero matrix hides a ship), lit by a light from over the
 * viewer's shoulder so the hull colours read against the dark, the engine glow unlit, and a dimmer shade for an AI that is
 * not running.
 */
export function fleetMaterial(count: number) {
  const n = Math.max(1, count);
  return new T.ShaderMaterial({
    side: T.DoubleSide,
    uniforms: {
      ships: { value: Array.from({ length: n }, () => new T.Matrix4().makeScale(0, 0, 0)) },
      shades: { value: new Array<number>(n).fill(1) },
    },
    vertexShader: `
      #define SHIPS ${n}
      uniform mat4 ships[SHIPS];
      uniform float shades[SHIPS];
      attribute vec3 tint;
      attribute float glow;
      attribute float ship;
      varying vec3 vTint;
      varying vec3 vNormal;
      varying float vGlow;
      varying float vShade;
      void main() {
        int k = int(ship + 0.5);
        mat4 s = ships[k];
        vNormal = normalize(mat3(modelViewMatrix * s) * normal);
        vTint = tint;
        vGlow = glow;
        vShade = shades[k];
        gl_Position = projectionMatrix * modelViewMatrix * s * vec4(position, 1.0);
      }`,
    fragmentShader: `
      varying vec3 vTint;
      varying vec3 vNormal;
      varying float vGlow;
      varying float vShade;
      void main() {
        vec3 n = normalize(vNormal) * (gl_FrontFacing ? 1.0 : -1.0);
        float d = max(dot(n, normalize(vec3(0.35, 0.75, 0.55))), 0.0);
        vec3 lit = vTint * (0.42 + 0.85 * d) * vShade;
        gl_FragColor = vec4(mix(lit, vTint * 1.2, vGlow), 1.0);
        #include <colorspace_fragment>
      }`,
  });
}
