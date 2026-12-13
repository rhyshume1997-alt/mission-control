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
const hull = new T.SphereGeometry(0.5, 24, 12);
const palette = new Map();
const pi = Math.PI;
let model = new T.Group();
function part(shape, colour, x, y, z, w, h, d, rx = 0, ry = 0, rz = 0) {
  if (!palette.has(colour))
    palette.set(
      colour,
      new T.MeshStandardMaterial({
        color: colour,
        metalness: 0.32,
        roughness: 0.46,
      }),
    );
  const mesh = new T.Mesh(shape, palette.get(colour));
  mesh.position.set(x, y, z);
  mesh.rotation.set(rx, ry, rz);
  mesh.scale.set(w, h, d);
  model.add(mesh);
}
async function save(name) {
  const bin = await new GLTFExporter().parseAsync(model, { binary: true });
  if (bin.byteLength >= 500000) throw Error(name);
  await writeFile("public/universe/orbit/" + name + ".glb", new Uint8Array(bin));
  console.log(name, bin.byteLength);
  model = new T.Group();
}
const white = 0xe1e6e5,
  grey = 0x727e8a,
  carbon = 0x1d2837,
  gold = 0xe49a42,
  blue = 0x183e87;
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
await save("station");
part(hull, white, 0, 0, 0, 1.35, 1.12, 4);
part(hull, carbon, 0, 0.32, 0.69, 1.02, 0.74, 1.84);
part(tube, gold, 0, 0, -0.7, 1.34, 0.32, 1.34, pi / 2);
for (const s of [-1, 1]) {
  part(box, white, 0.96 * s, -0.15, -0.5, 1.8, 0.19, 1.3, 0, -s * 0.42);
  part(box, gold, 1.55 * s, -0.15, -0.78, 0.21, 0.24, 1.38, 0, -s * 0.42);
  part(box, grey, 0.61 * s, 0.45, -1.14, 0.15, 1.18, 0.64, 0, 0, -s * 0.4);
  part(tube, grey, 0.78 * s, 0, -0.91, 0.64, 1.81, 0.64, pi / 2);
  part(tube, carbon, 0.78 * s, 0, -1.79, 0.67, 0.45, 0.67, pi / 2);
  part(tube, gold, 0.78 * s, 0, -2, 0.53, 0.12, 0.53, pi / 2);
}
await save("courier");
