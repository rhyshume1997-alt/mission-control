import * as T from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { DesignSpec } from "./atlas";

// Reuse the same dies and brushed alloy across visits. Only the visible world's
// fitted assemblies are uploaded. Everything is static, including the dishes.
export function workshop(high: boolean) {
  const steps = high ? 32 : 16;
  const block = new T.BoxGeometry();
  const globe = new T.SphereGeometry(1, steps, steps / 2);
  const drum = new T.CylinderGeometry(1, 1, 1, steps);
  const point = new T.CylinderGeometry(0.06, 1, 1, 6);
  const dish = new T.SphereGeometry(1, steps, steps / 2, 0, Math.PI * 2, 0, 1.14);
  const hoop = new T.TorusGeometry(3.38, 0.07, 6, steps * 3);
  const alloy = new T.MeshStandardMaterial({
    vertexColors: true,
    metalness: 0.48,
    roughness: 0.36,
    side: T.DoubleSide,
  });
  const white = 0xd4dbe4,
    graphite = 0x243347,
    cell = 0x223e78;
  function build(spec: DesignSpec, accent: T.Color) {
    const parts: T.BufferGeometry[] = [];
    const pose = new T.Object3D();
    let spin = 0;
    function part(
      die: T.BufferGeometry,
      colour: T.ColorRepresentation,
      x: number,
      y: number,
      z: number,
      w: number,
      h: number,
      d: number,
      rx = 0,
      rz = 0,
    ) {
      pose.position.set(x, y, z);
      pose.scale.set(w, h, d);
      pose.rotation.set(rx, 0, rz);
      pose.updateMatrix();
      const geo = die.clone().applyMatrix4(pose.matrix).rotateZ(spin);
      const rgb = new T.Color(colour);
      const colours = new Float32Array(geo.getAttribute("position").count * 3);
      for (let i = 0; i < colours.length; i += 3) rgb.toArray(colours, i);
      geo.setAttribute("color", new T.BufferAttribute(colours, 3));
      parts.push(geo);
    }
    if (spec.module === "crown" || spec.module === "vault") {
      for (const z of [-0.18, 0.18]) part(hoop, accent, 0, 0, z, 1, 1, 1);
    }
    for (let i = 0; i < spec.arms; i++) {
      spin = (Math.PI * 2 * i) / spec.arms + 0.18 + spec.angle * 0.14;
      part(block, graphite, 0, 2.65, 0, 0.23, 2, 0.26);
      part(block, white, 0, 2.64, 0.14, 0.13, 1.8, 0.06);
      part(drum, accent, 0, 3.4, 0, 0.35, 0.4, 0.35);
      if (high)
        for (const side of [-1, 1]) {
          part(block, white, side * 0.34, 2.58, 0, 0.054, 1.86, 0.06, 0, side * 0.36);
          for (let j = 0; j < 4; j++)
            part(block, graphite, 0, 3.25 + j * 0.09, 0.34, 0.19, 0.032, 0.04);
        }
      switch (spec.module) {
        case "crown":
          part(drum, white, 0, 3.96, 0, 0.29, 0.7, 0.29);
          part(globe, accent, 0, 4.34, 0, 0.28, 0.26, 0.28);
          for (const x of [-0.14, 0.14]) part(block, white, x, 4.72, 0, 0.04, 0.8, 0.04);
          break;
        case "dome":
          part(drum, white, 0, 3.98, 0, 0.84, 0.32, 0.84, Math.PI / 2);
          part(globe, accent, 0, 3.98, 0.16, 0.76, 0.76, 0.55);
          for (let j = -2; j <= 2; j++)
            part(block, graphite, j * 0.24, 3.98, 0.68 - j * j * 0.03, 0.04, 1.08, 0.052);
          break;
        case "vault":
          for (let j = -2; j <= 2; j++) {
            part(block, white, j * 0.29, 3.73, 0, 0.25, 1.2 - 0.16 * Math.abs(j), 0.62);
            part(block, accent, j * 0.29, 3.8, 0.32, 0.23, 0.37, 0.04);
          }
          break;
        case "sail":
          for (const x of [-0.54, 0.54]) {
            part(block, white, x, 3.8, 0, 1.03, 2.1, 0.09);
            for (let j = 0; j < 7; j++)
              part(block, cell, x, 2.93 + j * 0.29, 0.055, 0.96, 0.26, 0.04);
          }
          break;
        case "forge":
          for (let j = -2; j <= 2; j++) {
            part(block, graphite, j * 0.38, 3.76, 0, 0.32, 1.76, 0.45);
            for (let k = 0; k < (high ? 9 : 5); k++)
              part(
                block,
                k % 4 === 0 ? accent : white,
                j * 0.38,
                3.02 + k * (high ? 0.18 : 0.34),
                0.26,
                0.34,
                0.084,
                0.16,
              );
          }
          break;
        case "spire":
          for (const x of [-0.44, 0, 0.44]) {
            part(point, x ? white : accent, x, 4, 0, 0.33, x ? 1.6 : 2.77, 0.33, 0, -x * 0.38);
          }
          break;
        case "radar":
          part(dish, white, 0, 4, 0.29, 1, 0.52, 1, -2.45);
          part(drum, graphite, 0, 4.18, 0.54, 0.058, 1.3, 0.058, 0.69);
          part(globe, accent, 0, 4.66, 0.96, 0.15, 0.15, 0.15);
          break;
      }
    }
    const mesh = new T.Mesh(mergeGeometries(parts), alloy);
    mesh.castShadow = mesh.receiveShadow = true;
    mesh.rotation.set(-0.21, 0.65, 0.26);
    return mesh;
  }
  return {
    build,
    dispose() {
      for (const die of [block, globe, drum, point, dish, hoop]) die.dispose();
      alloy.dispose();
    },
  };
}
