// The office's own atlas: only the clips the isometric office plays (src/lib/mission/characters/office-clips.ts), each
// frame cut down to the pixels that are not transparent and packed tightly. The frames keep their 256 x 256 frame size,
// ground anchor and anchor (128, 244) through the PixiJS atlas format's `trimmed`, `spriteSourceSize` and `sourceSize`,
// so a character is drawn exactly where and as large as from the full atlas; only the empty margins are not kept in
// memory. The full atlas stays for the Character lab. Deterministic: the same input always gives the same bytes.
import { createHash } from "node:crypto";
import { createImage } from "./raster.mjs";

const PAD = 2; // transparent texels between packed frames, so linear filtering never reads a neighbour

/** The box of a frame's non-transparent pixels, or null if it is empty. */
export function opaqueBox(img) {
  let x0 = img.width, y0 = img.height, x1 = -1, y1 = -1;
  for (let y = 0; y < img.height; y++) for (let x = 0; x < img.width; x++) {
    if (img.data[(y * img.width + x) * 4 + 3] === 0) continue;
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

/** Shelf-packs boxes into the given width; returns positions and the height used. */
function shelves(items, width) {
  let x = 0, y = 0, rowH = 0;
  const at = new Map();
  for (const it of items) {
    const w = it.w + PAD, h = it.h + PAD;
    if (w > width) return null;
    if (x + w > width) { y += rowH; x = 0; rowH = 0; }
    at.set(it.slot, { x, y });
    x += w; rowH = Math.max(rowH, h);
  }
  return { at, height: y + rowH };
}

/**
 * `clips`: [[clipName, Rgba[]], ...] of 256 x 256 frames. Returns { image, json, cells, trimmedFrom } like packAtlas
 * (atlas.mjs), with `animations` listing each clip's frame names.
 */
export function packOfficeAtlas(clips, { cell = 256, anchor = [128, 244], maxSide = 4096, app = "Mission Control character rig (office atlas)", version = "0.3.0" } = {}) {
  const slots = new Map(), order = [], named = [], animations = {};
  for (const [clip, images] of clips) {
    animations[clip] = [];
    images.forEach((img, i) => {
      if (img.width !== cell || img.height !== cell) throw new Error(`${clip} frame ${i}: not ${cell} x ${cell}`);
      const h = createHash("sha1").update(img.data).digest("hex");
      let slot = slots.get(h);
      if (slot === undefined) {
        slot = order.length; slots.set(h, slot);
        const box = opaqueBox(img) ?? { x: 0, y: 0, w: 1, h: 1 };
        order.push({ slot, img, ...box });
      }
      const name = `${clip}/${String(i).padStart(2, "0")}`;
      named.push([name, slot]);
      animations[clip].push(name);
    });
  }
  const sorted = [...order].sort((a, b) => b.h - a.h || b.w - a.w || a.slot - b.slot);
  // The narrowest width (a multiple of 64) that gives the smallest area.
  let best = null;
  for (let width = 256; width <= Math.min(maxSide, 2048); width += 64) {
    const r = shelves(sorted, width);
    if (!r) continue;
    const area = width * r.height;
    if (r.height <= maxSide && (!best || area < best.area)) best = { width, area, ...r };
  }
  if (!best) throw new Error("the office frames do not fit one atlas");
  const image = createImage(best.width, Math.max(1, best.height));
  for (const it of order) {
    const p = best.at.get(it.slot);
    for (let y = 0; y < it.h; y++) {
      const src = ((it.y + y) * cell + it.x) * 4;
      image.data.set(it.img.data.subarray(src, src + it.w * 4), ((p.y + y) * image.width + p.x) * 4);
    }
  }
  const frames = {};
  for (const [name, slot] of named) {
    const it = order[slot], p = best.at.get(slot);
    frames[name] = {
      frame: { x: p.x, y: p.y, w: it.w, h: it.h },
      rotated: false, trimmed: true,
      spriteSourceSize: { x: it.x, y: it.y, w: it.w, h: it.h },
      sourceSize: { w: cell, h: cell },
      anchor: { x: anchor[0] / cell, y: anchor[1] / cell },
    };
  }
  const json = { frames, animations, meta: { app, version, image: "atlas-office.png", format: "RGBA8888", size: { w: image.width, h: image.height }, scale: "1" } };
  return { image, json, cells: order.length };
}
