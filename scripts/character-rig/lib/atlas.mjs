// Atlas packing in the animation pack's format (docs/art/animation-handover-v0.2/pack/characters/<id>/atlas.json):
// a PixiJS spritesheet whose frames are 256 x 256 cells, eight to a row (sixteen if eight would make it taller than
// 4096 px, the safe texture size), named "<clip>/<nn>", each with the anchor
// (0.5, 244/256), plus `animations` listing each clip's frame names. Identical frames are stored once and named twice
// (a stand-up is the sit reversed; a seated pose is the sit's last frame), which PixiJS allows.
import { createHash } from "node:crypto";
import { createImage } from "./raster.mjs";

export const COLUMNS = 8;
export const frameName = (clip, i) => `${clip}/${String(i).padStart(2, "0")}`;

/**
 * Packs clips into one atlas. `clips` is [[clipName, Rgba[]], ...] in order. Returns { image, json, cells } where
 * `cells` is the number of distinct cells stored.
 */
export function packAtlas(clips, { cell = 256, anchor = [128, 244], app = "Mission Control character rig", version = "0.3.0", maxSide = 4096 } = {}) {
  const slots = new Map(); // pixel hash -> slot index
  const order = []; // slot -> image
  const named = []; // [clip, frame name, slot]
  const animations = {};
  for (const [clip, images] of clips) {
    animations[clip] = [];
    images.forEach((img, i) => {
      if (img.width !== cell || img.height !== cell) throw new Error(`${clip} frame ${i}: not ${cell} x ${cell}`);
      const h = createHash("sha1").update(img.data).digest("hex");
      let slot = slots.get(h);
      if (slot === undefined) { slot = order.length; slots.set(h, slot); order.push(img); }
      const name = frameName(clip, i);
      named.push([name, slot]);
      animations[clip].push(name);
    });
  }
  // Eight columns, as the pack uses, unless that would make the atlas taller than maxSide: then as many columns as needed.
  let columns = COLUMNS;
  while (Math.ceil(order.length / columns) * cell > maxSide) columns *= 2;
  if (columns * cell > maxSide) throw new Error(`${order.length} cells do not fit a ${maxSide} px atlas`);
  const frames = {};
  for (const [name, slot] of named) frames[name] = {
    frame: { x: (slot % columns) * cell, y: Math.floor(slot / columns) * cell, w: cell, h: cell },
    rotated: false, trimmed: false,
    spriteSourceSize: { x: 0, y: 0, w: cell, h: cell },
    sourceSize: { w: cell, h: cell },
    anchor: { x: anchor[0] / cell, y: anchor[1] / cell },
  };
  const rows = Math.max(1, Math.ceil(order.length / columns));
  const image = createImage(columns * cell, rows * cell);
  order.forEach((img, slot) => {
    const ox = (slot % columns) * cell, oy = Math.floor(slot / columns) * cell;
    for (let y = 0; y < cell; y++) image.data.set(img.data.subarray(y * cell * 4, (y + 1) * cell * 4), ((oy + y) * image.width + ox) * 4);
  });
  const json = { frames, animations, meta: { app, version, image: "atlas.png", format: "RGBA8888", size: { w: image.width, h: image.height }, scale: "1" } };
  return { image, json, cells: order.length, columns };
}

/** Reads one frame back out of an atlas (for checks and tests). */
export function frameFromAtlas(atlasImage, json, name) {
  const f = json.frames[name];
  if (!f) throw new Error(`no frame ${name}`);
  const { x, y, w, h } = f.frame;
  const o = createImage(w, h);
  for (let r = 0; r < h; r++) o.data.set(atlasImage.data.subarray(((y + r) * atlasImage.width + x) * 4, ((y + r) * atlasImage.width + x + w) * 4), r * w * 4);
  return o;
}

/**
 * The agreed 2048 x 768 source layout (8 columns x 3 rows of 256 px cells) on a pure magenta backdrop: row 1 eight
 * south-east walk frames, row 2 eight north-east walk frames, row 3 four sit-down frames then four typing frames, both
 * north-east. Frames are composited over the magenta; this is a review and interchange sheet, not a runtime asset.
 */
export function sourceSheet(rows, { cell = 256, backdrop = [255, 0, 255] } = {}) {
  const img = createImage(COLUMNS * cell, 3 * cell);
  for (let i = 0; i < img.data.length; i += 4) { img.data[i] = backdrop[0]; img.data[i + 1] = backdrop[1]; img.data[i + 2] = backdrop[2]; img.data[i + 3] = 255; }
  rows.forEach((frames, r) => {
    if (frames.length !== COLUMNS) throw new Error(`source sheet row ${r + 1} needs ${COLUMNS} frames, got ${frames.length}`);
    frames.forEach((f, c) => {
      for (let y = 0; y < cell; y++) for (let x = 0; x < cell; x++) {
        const i = (y * cell + x) * 4, j = ((r * cell + y) * img.width + c * cell + x) * 4, a = f.data[i + 3] / 255;
        for (let k = 0; k < 3; k++) img.data[j + k] = f.data[i + k] * a + img.data[j + k] * (1 - a);
      }
    });
  });
  return img;
}
