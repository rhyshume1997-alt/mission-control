// Build both models from primitives. Shared geometry keeps the files small.
import * as T from "three";
import { GLTFExporter } from "three/examples/jsm/exporters/GLTFExporter.js";
import { writeFile } from "node:fs/promises";

globalThis.FileReader = class {
  async readAsArrayBuffer(blob) {
    this.result = await blob.arrayBuffer();
    this.onloadend();
  }
};
const box = new T.BoxGeometry();
const tube = new T.CylinderGeometry(0.5, 0.5, 1, 24);
const ring = new T.TorusGeometry(1, 0.095, 8, 64);
const palette = new Map();
const pi = Math.PI;
let model = new T.Group();
const beacon = 0x8ca9b5,
  docking = 0xa58652;
let detail = false;
function part(shape, colour, x, y, z, w, h, d, rx = 0, ry = 0, rz = 0) {
  if (!palette.has(colour))
    palette.set(
      colour,
      new T.MeshStandardMaterial({
        color: colour,
        metalness: colour === steel || colour === grey ? 0.68 : colour === glass ? 0.15 : 0.27,
        roughness: colour === glass ? 0.09 : colour === blue ? 0.2 : colour === steel ? 0.31 : 0.49,
      }),
    );
  const mesh = new T.Mesh(shape, palette.get(colour));
  mesh.position.set(x, y, z);
  mesh.rotation.set(rx, ry, rz);
  mesh.scale.set(w, h, d);
  if (colour === beacon) mesh.material.name = "port-lamp";
  if (colour === docking) mesh.material.name = "approach-lamp";
  if (colour === blue) mesh.material.name = "solar-cell";
  if (detail) mesh.userData.fine = true;
  model.add(mesh);
}
// Bake a low-frequency ambient visibility estimate per part. Sample the
// surrounding solid angle with 48 equal-area rays against nearby bounds.
// The centre holes of toruses must stay open. Don't box those shapes in.
function bakeOcclusion() {
  model.updateMatrixWorld();
  const bounds = model.children.map((mesh) => new T.Box3().setFromObject(mesh));
  const directions = Array.from({ length: 48 }, (_, i) =>
    new T.Vector3().setFromSphericalCoords(1, Math.acos(1 - (2 * i + 1) / 48), i * 2.399963),
  );
  const ray = new T.Ray(),
    hit = new T.Vector3();
  const solid = bounds.filter((_, i) => !(model.children[i].geometry instanceof T.TorusGeometry));
  for (const [i, mesh] of model.children.entries()) {
    const centre = bounds[i].getCenter(new T.Vector3());
    const neighbours = solid.filter((b) => b !== bounds[i] && b.distanceToPoint(centre) < 0.55);
    let blocked = 0;
    for (const dir of directions) {
      ray.set(centre, dir);
      ray.intersectBox(bounds[i], hit);
      ray.origin.copy(hit).addScaledVector(dir, 0.002);
      let distance = 0.46;
      for (const b of neighbours) {
        if (b.containsPoint(ray.origin)) {
          distance = 0;
          break;
        }
        if (ray.intersectBox(b, hit)) distance = Math.min(distance, ray.origin.distanceTo(hit));
      }
      blocked += 1 - distance / 0.46;
    }
    mesh.userData.ao = Math.round(255 * (1 - (0.76 * blocked) / directions.length));
  }
}
async function save(name) {
  bakeOcclusion();
  const bin = await new GLTFExporter().parseAsync(model, { binary: true });
  if (bin.byteLength >= 500000) throw Error(name);
  await writeFile("public/universe/orbit/" + name + ".glb", new Uint8Array(bin));
  console.log(name, bin.byteLength);
  model = new T.Group();
}
const white = 0xbdbab2,
  grey = 0x727e8a,
  carbon = 0x1d2837,
  gold = 0xc05a26,
  blue = 0x243f6a,
  steel = 0x475160,
  ivory = 0xe2dcc9,
  rust = 0xa53922,
  glass = 0x091523;
part(tube, carbon, 0, 0, 0, 0.31, 10, 0.31, 0, 0, pi / 2);
part(tube, white, 0, 0, 0, 1.02, 4.9, 1.02, pi / 2);
for (const s of [-1, 1]) {
  part(ring, white, 0, 0, s * 0.48, 1.62, 1.62, 1.62);
  part(ring, grey, 0, 0, s * 0.48, 1.38, 1.38, 1.38);
  for (let i = 0; i < 12; i++) {
    const t = (pi * i) / 6;
    part(
      box,
      i % 3 ? white : gold,
      1.59 * Math.cos(t),
      1.59 * Math.sin(t),
      0,
      0.24,
      0.48,
      1.06,
      0,
      0,
      t,
    );
    if (i % 2 === 0)
      part(box, grey, 0.93 * Math.cos(t), 0.93 * Math.sin(t), s * 0.45, 1.24, 0.12, 0.15, 0, 0, t);
  }
  for (const x of [2.1, 4.86]) {
    part(tube, white, s * x, 0, 0, 0.68, 0.55, 0.68, 0, 0, pi / 2);
    part(tube, gold, s * x, 0, 0, 0.71, 0.23, 0.71, 0, 0, pi / 2);
  }
  for (const r of [-1, 1]) {
    const x = 3.5 * s,
      y = 1.41 * r;
    part(box, grey, x, y, 0, 2.05, 2.13, 0.085);
    for (const side of [-1, 1]) {
      part(box, blue, x, y, 0.05 * side, 1.98, 2.06, 0.024);
      for (let i = -3; i <= 3; i++)
        part(box, i === 0 ? white : grey, x + i * 0.25, y, 0.07 * side, 0.018, 2.09, 0.012);
      for (let i = -2; i <= 2; i++) part(box, grey, x, y + i * 0.35, 0.07 * side, 2, 0.016, 0.012);
    }
    part(box, white, s * 4.78, y, 0, 0.17, 2.25, 0.07);
    part(tube, white, s * 2.1, r * 0.75, 0, 0.045, 1.48, 0.045);
  }
  for (const z of [1.1, 1.86, 2.34])
    part(tube, z === 1.86 ? gold : grey, 0, 0, z * s, 1.09, 0.16, 1.09, pi / 2);
  part(tube, carbon, 0, 0, 2.5 * s, 0.77, 0.23, 0.77, pi / 2);
  part(tube, grey, 0, 0, 2.62 * s, 0.52, 0.09, 0.52, pi / 2);
  part(tube, white, 0, 0, 2.68 * s, 0.18, 0.12, 0.18, pi / 2);
}
// Pressure sections, docking collars, trusses and radiator fins.

for (let i = 0; i < 64; i++) {
  const t = (i * pi) / 32;
  const spoke = (r, z, w, h, d, c) =>
    part(box, c, r * Math.cos(t), r * Math.sin(t), z, w, h, d, 0, 0, t);
  spoke(1.61, 0, 0.24, 0.154, 0.86, steel);
  for (const sign of [-1, 1]) {
    spoke(1.63, sign * 0.603, 0.31, 0.145, 0.115, i % 8 === 0 ? gold : i % 3 ? white : grey);
    spoke(1.64, sign * 0.665, 0.12, 0.116, 0.015, glass);
    spoke(1.755, sign * 0.26, 0.064, 0.123, 0.27, i % 4 ? grey : white);
    if (i % 4 === 0) spoke(1.79, sign * 0.36, 0.12, 0.05, 0.64, ivory);
  }
  if (i % 4 === 0) spoke(0.94, 0, 1, 0.09, 0.8, steel);
}
for (const sign of [-1, 1]) {
  for (let i = 0; i < 28; i++) {
    const x = sign * (2.34 + i * 0.089);
    part(box, i % 3 ? grey : carbon, x, 0, 0, 0.052, 0.46, 0.41, 0, 0, 0.48);
    part(box, white, x, 0.212, 0.22, 0.076, 0.04, 0.06);
  }
  for (let i = 0; i < 24; i++) {
    const t = (i * pi) / 12;
    part(
      box,
      i % 4 ? white : steel,
      0.515 * Math.cos(t),
      0.515 * Math.sin(t),
      sign * 1.46,
      0.097,
      0.112,
      0.57,
      0,
      0,
      t,
    );
  }
  for (let i = 0; i < 4; i++) {
    part(tube, steel, sign * (1.98 + 0.06 * i), 1.21, 0, 0.025, 1.6 + i * 0.4, 0.025);
    part(
      tube,
      grey,
      0,
      0,
      sign * (2.43 + i * 0.064),
      0.94 - i * 0.05,
      0.038,
      0.94 - i * 0.05,
      pi / 2,
    );
  }
}
// Radial docking lamps, split solar wings and gimballed radio dishes.
for (const side of [-1, 1]) {
  for (let j = 0; j < 16; j++) {
    const angle = (j * pi) / 8;
    part(
      box,
      beacon,
      Math.cos(angle) * 1.64,
      Math.sin(angle) * 1.64,
      0.68 * side,
      0.058,
      0.088,
      0.032,
      0,
      0,
      angle,
    );
    part(
      box,
      beacon,
      0.443 * Math.cos(angle),
      0.443 * Math.sin(angle),
      2.563 * side,
      0.05,
      0.08,
      0.055,
      0,
      0,
      angle,
    );
  }
  part(tube, grey, side * 4.92, 1.1, 0, 0.048, 2.3, 0.048);
  part(tube, ivory, side * 4.92, 2.28, 0, 0.18, 0.2, 0.18);
  part(tube, beacon, side * 4.92, 2.43, 0, 0.086, 0.13, 0.086);
  const dish = new T.LatheGeometry(
    [
      new T.Vector2(0.01, 0),
      new T.Vector2(0.15, 0.022),
      new T.Vector2(0.32, 0.115),
      new T.Vector2(0.32, 0.135),
      new T.Vector2(0.15, 0.052),
      new T.Vector2(0.01, 0.032),
    ],
    24,
  );
  part(dish, ivory, side * 4.92, 2.37, 0, 1, 1, 1);
  part(tube, steel, side * 4.92, 2.57, 0, 0.025, 0.32, 0.025);
  for (const r of [-1, 1]) {
    part(box, steel, 3.5 * side, 1.41 * r, 0, 0.04, 2.1, 0.175);
    for (let i = 0; i < 4; i++) {
      const y = r * (0.52 + i * 0.568);
      part(box, grey, side * 2.33, y, 0, 0.29, 0.043, 0.042);
      part(box, gold, side * 4.65, y, 0, 0.29, 0.043, 0.042);
    }
  }
}
detail = true;
for (const s of [-1, 1]) {
  for (let i = 0; i < 48; i++) {
    const t = (i * pi) / 24;
    part(
      box,
      i % 6 === 0 ? gold : ivory,
      1.48 * Math.cos(t),
      1.48 * Math.sin(t),
      s * 0.63,
      0.085,
      0.136,
      0.042,
      0,
      0,
      t,
    );
    part(
      box,
      i % 4 ? grey : white,
      0.492 * Math.cos(t),
      0.492 * Math.sin(t),
      s * 2.12,
      0.09,
      0.043,
      0.28,
      0,
      0,
      t,
    );
  }
  for (let j = 0; j < 11; j++) {
    part(box, ivory, 2.16 * s, 1.36 + j * 0.098, 0, 0.39, 0.018, 0.032);
    part(box, grey, 4.79 * s, -0.55 - j * 0.157, 0, 0.063, 0.075, 0.155);
  }
}
detail = false;
await save("station");

// Chamfered hull extrusions. Each face has its own normals at the chines.
function section(c, x, y, z, w, h, d, taper = 1, rise = 0) {
  const corners = [
    [-0.68, -1],
    [0.68, -1],
    [1, -0.5],
    [1, 0.5],
    [0.68, 1],
    [-0.68, 1],
    [-1, 0.5],
    [-1, -0.5],
  ];
  const pos = [],
    uv = [],
    idx = [];
  function face(...vertices) {
    const start = pos.length / 3;
    vertices.forEach(([a, b, k], i) => {
      const factor = k ? taper : 1;
      pos.push(a * factor, b * factor + k * rise, k - 0.5);
      uv.push(a, b);
      if (i >= 2) idx.push(start, start + i - 1, start + i);
    });
  }
  const end = (k) => corners.map((pair) => [...pair, k]);
  const back = end(0),
    front = end(1);
  face(...front);
  face(...back.slice().reverse());
  for (let i = 0; i < 8; i++) {
    const j = (i + 1) % 8;
    face(back[i], back[j], front[j], front[i]);
  }
  const geo = new T.BufferGeometry();
  geo.setAttribute("position", new T.Float32BufferAttribute(pos, 3));
  geo.setAttribute("uv", new T.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  part(geo, c, x, y, z, w / 2, h / 2, d);
}
section(carbon, 0, 0, -0.32, 2.05, 1.12, 3.64, 0.8);
section(steel, 0, 0, 1.98, 1.62, 0.9, 1.55, 0.53);
for (const [z, w, d, c, t] of [
  [-1.88, 2.15, 0.61, grey, 1],
  [-1.31, 2.16, 0.46, white, 0.99],
  [-0.86, 2.14, 0.38, rust, 0.97],
  [-0.16, 2.06, 0.93, white, 0.94],
  [0.68, 1.91, 0.66, ivory, 0.96],
  [1.19, 1.83, 0.28, rust, 0.93],
  [1.63, 1.69, 0.55, white, 0.8],
  [2.23, 1.34, 0.57, white, 0.76],
  [2.62, 1, 0.17, grey, 0.92],
]) {
  section(c, 0, 0, z, w, w * 0.57, d, t);
}
// Stepped flight deck, smoked canopy and longitudinal spine.
section(steel, 0, 0.52, -0.53, 1.12, 0.54, 2.45, 0.77);
section(white, 0, 0.68, 0.02, 0.97, 0.48, 0.87, 0.93);
section(glass, 0, 0.67, 0.816, 0.94, 0.46, 0.73, 0.67, -0.78);
section(ivory, 0, 0.897, 0.35, 0.63, 0.066, 0.49, 0.94);
part(box, grey, 0, 0.741, 0.826, 0.038, 0.055, 0.74, 0.35);
for (let i = 0; i < 12; i++)
  part(box, i % 3 ? grey : carbon, 0, 0.79, -1.62 + i * 0.094, 0.64, 0.04, 0.052);
const lip = new T.TorusGeometry(1, 0.052, 6, 32);
const bell = new T.CylinderGeometry(0.35, 0.5, 1, 32, 1, true);
for (const sign of [-1, 1]) {
  const x = sign * 1.87;
  // Recessed pylons with hydraulic lines running out to the nacelles.
  for (const z of [-1.58, -0.37]) {
    part(box, steel, sign * 1.28, 0, z, 1.12, 0.31, 0.51, 0, 0.22 * sign);
    part(box, white, sign * 1.28, 0.148, z, 1.05, 0.09, 0.34, 0, 0.22 * sign);
    for (const k of [-1, 1])
      part(
        tube,
        k === 1 ? gold : grey,
        sign * 1.28,
        0,
        z + k * 0.28,
        0.063,
        1.13,
        0.063,
        0,
        0,
        pi / 2,
      );
  }
  for (let i = 0; i < 7; i++) {
    part(box, i % 3 ? steel : grey, sign * 1.24, -0.08, -1.23 + i * 0.106, 0.68, 0.1, 0.07);
  }

  section(steel, x, -0.09, -0.7, 0.89, 0.82, 2.97, 0.85);
  section(white, x, -0.09, 0.85, 0.78, 0.78, 1.18, 0.51);
  section(carbon, x, -0.09, 1.48, 0.4, 0.4, 0.1);
  for (let i = 0; i < 6; i++) {
    const z = -1.81 + i * 0.39;
    section(i === 4 ? rust : i % 3 ? white : grey, x, -0.09, z, 1, 0.96, 0.358);
    part(box, steel, x, 0.4, z, 0.52, 0.054, 0.26);
    for (let j = 0; j < 5; j++) part(box, carbon, x, 0.43, z - 0.1 + j * 0.05, 0.42, 0.02, 0.029);
    part(box, carbon, sign * 2.38, -0.078, z, 0.05, 0.32, 0.317);
    for (let j = 0; j < 3; j++)
      part(box, j === 2 ? gold : grey, sign * 2.419, -0.18 + j * 0.096, z, 0.05, 0.035, 0.295);
  }
  for (let j = 0; j < 4; j++) {
    part(
      tube,
      j === 0 ? gold : steel,
      sign * (0.75 + j * 0.075),
      0.48,
      -0.53,
      0.061,
      2.65,
      0.061,
      pi / 2,
    );
  }
  for (let i = 0; i < 17; i++) {
    part(box, i % 4 ? grey : ivory, sign * 0.643, 0.549, -1.85 + i * 0.164, 0.18, 0.066, 0.12);
  }
  for (const [z, r, d, c] of [
    [-2.07, 0.91, 0.22, carbon],
    [-2.21, 0.94, 0.06, grey],
    [-2.32, 0.79, 0.21, steel],
    [-2.45, 0.7, 0.22, glass],
  ]) {
    part(tube, c, x, -0.09, z, r, d, r, pi / 2);
  }
  part(bell, grey, x, -0.09, -2.65, 0.94, 0.7, 0.94, pi / 2);
  for (let j = 0; j < 32; j++) {
    const a = (pi * j) / 16;
    part(
      box,
      j % 4 ? steel : white,
      x + 0.43 * Math.cos(a),
      -0.09 + 0.43 * Math.sin(a),
      -2.49,
      0.069,
      0.042,
      0.5,
      0,
      0,
      a,
    );
  }
  for (let i = 0; i < 8; i++) {
    const radius = 0.464 - i * 0.022;
    part(lip, i % 2 ? carbon : grey, x, -0.09, -3 + i * 0.053, radius, radius, radius);
  }
  for (let j = 0; j < 24; j++) {
    const a = (pi * j) / 12;
    part(
      box,
      j % 3 ? carbon : steel,
      x + 0.414 * Math.cos(a),
      -0.09 + 0.414 * Math.sin(a),
      -2.828,
      0.056,
      0.046,
      0.325,
      0,
      0,
      a,
    );
  }
  part(tube, carbon, x, -0.09, -2.601, 0.65, 0.08, 0.65, pi / 2);
  part(lip, grey, x, -0.09, -2.65, 0.209, 0.209, 0.209);
  part(tube, steel, x, -0.09, -2.683, 0.18, 0.12, 0.18, pi / 2);
  for (let n = 0; n < 9; n++) {
    part(
      box,
      n % 3 ? steel : grey,
      sign * 1.99,
      0.45 + n * 0.041,
      -1.99 - 0.026 * n,
      0.134,
      0.022,
      0.116,
      -0.52,
      0,
      -sign * 0.26,
    );
  }
  part(box, white, sign * 1.99, 0.592, -1.74, 0.115, 0.8, 0.56, -0.52, 0, -sign * 0.26);
  part(box, rust, sign * 2.07, 0.914, -1.93, 0.12, 0.144, 0.56, -0.52, 0, -sign * 0.26);
  for (let j = 0; j < 3; j++)
    part(box, j ? grey : gold, sign * 0.36, 0.12 - j * 0.095, 2.71, 0.054, 0.04, 0.29 + j * 0.11);
  for (let j = 0; j < 12; j++)
    part(box, j % 4 ? steel : gold, sign * 1.01, -0.056, -2.18 + j * 0.28, 0.17, 0.22, 0.18);
}
section(carbon, 0, 0, -2.22, 1.4, 0.74, 0.22);
for (let i = 0; i < 17; i++) part(box, grey, -0.57 + i * 0.072, 0, -2.344, 0.024, 0.43, 0.06);
// Recessed forward alignment lamps, deck running lights and heat shielding.
for (const side of [-1, 1]) {
  part(tube, steel, side * 1.87, -0.09, 1.54, 0.32, 0.075, 0.32, pi / 2);
  // The belly stays visible from the follow camera on final approach.
  for (const z of [-1.31, -0.86, -0.16, 0.68]) {
    part(box, carbon, side * 0.43, -0.563 + 0.035 * z, z, 0.17, 0.11, 0.21);
    part(box, docking, side * 0.43, -0.626 + 0.035 * z, z, 0.09, 0.025, 0.13);
  }
  for (const z of [-1.77, -0.99, -0.21]) {
    part(box, steel, side * 1.87, -0.572, z, 0.33, 0.04, 0.17);
    part(box, docking, side * 1.87, -0.599, z, 0.215, 0.023, 0.075);
  }
  part(tube, docking, side * 1.87, -0.09, 1.585, 0.212, 0.034, 0.212, pi / 2);
  for (let j = 0; j < 5; j++) {
    part(box, glass, side * 0.84, 0.47, -1.58 + j * 0.245, 0.156, 0.107, 0.151);
    part(box, docking, side * 0.84, 0.533, -1.58 + j * 0.245, 0.096, 0.034, 0.086);
  }
  part(box, docking, side * 2.067, 0.973, -1.965, 0.11, 0.036, 0.128);
  detail = true;
  for (let j = 0; j < 12; j++) {
    part(box, j % 4 ? grey : gold, side * 0.345, 0.763, -1.66 + j * 0.098, 0.074, 0.077, 0.071);
    part(box, ivory, side * 1.69, 0.389, -1.965 + j * 0.194, 0.041, 0.037, 0.133);
  }
  for (let i = 0; i < 18; i++) {
    const a = (pi * i) / 9;
    part(
      box,
      i % 3 ? steel : grey,
      side * 1.87 + 0.399 * Math.cos(a),
      -0.09 + 0.399 * Math.sin(a),
      -2.25,
      0.055,
      0.036,
      0.18,
      0,
      0,
      a,
    );
  }
  detail = false;
}
await save("courier");
