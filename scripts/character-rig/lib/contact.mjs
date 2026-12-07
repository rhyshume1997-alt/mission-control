// Contact sheets for review: every clip of a character as one labelled row of frames on a flat floor colour, with the
// ground line drawn, so the lead can check gait, scale and anchoring at a glance without running the app.
import { createImage } from "./raster.mjs";

// A 3 x 5 pixel font for the row labels (capitals, digits, underscore), drawn at 2x.
const G = {
  A: "010101111101101", B: "110101110101110", C: "011100100100011", D: "110101101101110", E: "111100110100111", F: "111100110100100",
  G: "011100101101011", H: "101101111101101", I: "111010010010111", J: "001001001101010", K: "101101110101101", L: "100100100100111",
  M: "101111111101101", N: "110101101101101", O: "010101101101010", P: "110101110100100", Q: "010101101110011", R: "110101110101101",
  S: "011100010001110", T: "111010010010010", U: "101101101101111", V: "101101101101010", W: "101101111111101", X: "101101010101101",
  Y: "101101010010010", Z: "111001010100111", 0: "111101101101111", 1: "010110010010111", 2: "111001111100111", 3: "111001111001111",
  4: "101101111001001", 5: "111100111001111", 6: "111100111101111", 7: "111001001001001", 8: "111101111101111", 9: "111101111001111",
  _: "000000000000111", " ": "000000000000000",
};
export function text(img, str, x, y, colour = [20, 20, 20], k = 2) {
  for (const ch of String(str).toUpperCase()) {
    const g = G[ch] ?? G[" "];
    for (let i = 0; i < 15; i++) if (g[i] === "1") for (let dy = 0; dy < k; dy++) for (let dx = 0; dx < k; dx++) {
      const X = x + (i % 3) * k + dx, Y = y + Math.floor(i / 3) * k + dy;
      if (X < 0 || Y < 0 || X >= img.width || Y >= img.height) continue;
      const j = (Y * img.width + X) * 4; img.data[j] = colour[0]; img.data[j + 1] = colour[1]; img.data[j + 2] = colour[2]; img.data[j + 3] = 255;
    }
    x += 4 * k;
  }
}

/** `rows` is [[label, Rgba[] (256 x 256 frames)], ...]. Frames are shown at half size, up to `perRow` across. */
export function contactSheet(rows, { perRow = 12, floor = [217, 214, 196], title = "" } = {}) {
  const S = 128, L = 150, T = title ? 24 : 0;
  const img = createImage(L + perRow * S, T + rows.length * S);
  for (let i = 0; i < img.data.length; i += 4) { img.data[i] = floor[0]; img.data[i + 1] = floor[1]; img.data[i + 2] = floor[2]; img.data[i + 3] = 255; }
  if (title) text(img, title, 6, 6, [20, 20, 20], 3);
  rows.forEach(([label, frames], r) => {
    const oy = T + r * S;
    text(img, label, 6, oy + 56);
    for (let x = 0; x < img.width; x++) { const j = (oy * img.width + x) * 4; img.data[j] = 170; img.data[j + 1] = 166; img.data[j + 2] = 150; }
    frames.slice(0, perRow).forEach((f, c) => {
      const ox = L + c * S;
      // Box-filter the 256 px frame down to 128 px, over the floor colour.
      for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
        let a = 0, rr = 0, gg = 0, bb = 0;
        for (let k = 0; k < 4; k++) { const i = ((2 * y + (k >> 1)) * 256 + 2 * x + (k & 1)) * 4, al = f.data[i + 3] / 255; a += al / 4; rr += f.data[i] * al / 4; gg += f.data[i + 1] * al / 4; bb += f.data[i + 2] * al / 4; }
        const j = ((oy + y) * img.width + ox + x) * 4;
        img.data[j] = rr + img.data[j] * (1 - a); img.data[j + 1] = gg + img.data[j + 1] * (1 - a); img.data[j + 2] = bb + img.data[j + 2] * (1 - a);
      }
      // Ground line (row 243 of the full frame) and the anchor column, in red ticks.
      const gy = oy + Math.floor(243 / 2) + 1;
      for (let x = ox + 40; x < ox + 88; x++) { const j = (gy * img.width + x) * 4; img.data[j] = 220; img.data[j + 1] = 40; img.data[j + 2] = 40; }
      for (let y = gy - 3; y <= gy + 2; y++) { const j = (y * img.width + ox + 64) * 4; img.data[j] = 220; img.data[j + 1] = 40; img.data[j + 2] = 40; }
    });
  });
  return img;
}
