/** Small deterministic 3D value noise for planet surfaces. Pure; no three.js. The same input always gives the same height. */
function lattice(ix: number, iy: number, iz: number, seed: number): number {
  let n = (Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(iz, 2147483647) + Math.imul(seed, 1274126177)) >>> 0;
  n = Math.imul(n ^ (n >>> 13), 1274126177) >>> 0;
  return (((n ^ (n >>> 16)) & 0xffff) / 32767.5) - 1;
}
export function valueNoise(x: number, y: number, z: number, seed: number): number {
  const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
  const fx = x - ix, fy = y - iy, fz = z - iz;
  const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy), sz = fz * fz * (3 - 2 * fz);
  let out = 0;
  for (let dx = 0; dx < 2; dx++) for (let dy = 0; dy < 2; dy++) for (let dz = 0; dz < 2; dz++) {
    const w = (dx ? sx : 1 - sx) * (dy ? sy : 1 - sy) * (dz ? sz : 1 - sz);
    out += w * lattice(ix + dx, iy + dy, iz + dz, seed);
  }
  return out;
}
export function fbm(x: number, y: number, z: number, seed: number, octaves = 4): number {
  let total = 0, amp = 0.5, freq = 1;
  for (let i = 0; i < octaves; i++) { total += amp * valueNoise(x * freq, y * freq, z * freq, seed + i); amp *= 0.5; freq *= 2; }
  return total;
}
export function seedOf(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0) % 10007;
}
/** How far out a point on the unit sphere sits: 1 is the smooth sphere. `roughness` is 0 to 1. */
export function surfaceScale(nx: number, ny: number, nz: number, seed: number, roughness: number): { scale: number; height: number } {
  const amp = 0.05 + 0.15 * roughness;
  const h = fbm(nx * 2.2, ny * 2.2, nz * 2.2, seed);
  const ridge = Math.abs(fbm(nx * 4.5, ny * 4.5, nz * 4.5, seed + 77));
  const height = h + 0.35 * ridge;
  return { scale: 1 + amp * height, height: Math.max(0, Math.min(1, height / 1.4 * 0.5 + 0.5)) };
}
