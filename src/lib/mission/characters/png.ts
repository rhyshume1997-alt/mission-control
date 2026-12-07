import { deflateSync, inflateSync } from "node:zlib";

/**
 * A small PNG reader and writer for the character asset pipeline (`scripts/character-frames.mjs`) and its tests.
 * NODE ONLY (it uses node:zlib); the browser never imports it. No image library is needed.
 *
 * Reads 8- and 16-bit greyscale, grey with alpha, RGB, RGBA and palette images (any filter), non-interlaced. Writes
 * 8-bit RGBA. Images are plain RGBA bytes, row by row, not premultiplied.
 */
export type Rgba = { width: number; height: number; data: Uint8ClampedArray };

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const crcTable = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = crcTable[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export function createImage(width: number, height: number): Rgba {
  return { width, height, data: new Uint8ClampedArray(width * height * 4) };
}

export function decodePng(file: Uint8Array): Rgba {
  const buf = Buffer.from(file.buffer, file.byteOffset, file.byteLength);
  if (buf.length < 8 || !buf.subarray(0, 8).equals(SIGNATURE)) throw new Error("not a PNG file");
  let pos = 8;
  let width = 0, height = 0, depth = 0, colour = 0, interlace = 0;
  let palette: Uint8Array | null = null, transparency: Uint8Array | null = null;
  const idat: Buffer[] = [];
  while (pos + 8 <= buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString("latin1", pos + 4, pos + 8);
    const body = buf.subarray(pos + 8, pos + 8 + len);
    if (body.length !== len) throw new Error("truncated PNG chunk");
    if (crc32(buf.subarray(pos + 4, pos + 8 + len)) !== buf.readUInt32BE(pos + 8 + len)) throw new Error(`PNG chunk ${type} is damaged (bad checksum)`);
    if (type === "IHDR") {
      width = body.readUInt32BE(0); height = body.readUInt32BE(4); depth = body[8]!; colour = body[9]!; interlace = body[12]!;
    } else if (type === "PLTE") palette = new Uint8Array(body);
    else if (type === "tRNS") transparency = new Uint8Array(body);
    else if (type === "IDAT") idat.push(body);
    else if (type === "IEND") break;
    pos += 12 + len;
  }
  if (!width || !height) throw new Error("PNG has no image header");
  if (interlace) throw new Error("interlaced PNGs are not supported: save the sheet again without interlacing");
  const channels = ({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 } as Record<number, number>)[colour];
  if (!channels) throw new Error(`unsupported PNG colour type ${colour}`);
  if (colour === 3 ? ![1, 2, 4, 8].includes(depth) : ![8, 16].includes(depth)) throw new Error(`unsupported PNG bit depth ${depth} for colour type ${colour}`);
  const bitsPerPixel = channels * depth;
  const bpp = Math.max(1, bitsPerPixel >> 3);
  const stride = Math.ceil((width * bitsPerPixel) / 8);
  const raw = inflateSync(Buffer.concat(idat));
  if (raw.length < height * (stride + 1)) throw new Error("PNG image data is too short");
  const rows = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]!;
    const src = y * (stride + 1) + 1;
    const out = y * stride, prev = (y - 1) * stride;
    for (let x = 0; x < stride; x++) {
      const v = raw[src + x]!;
      const a = x >= bpp ? rows[out + x - bpp]! : 0;
      const b = y > 0 ? rows[prev + x]! : 0;
      const c = x >= bpp && y > 0 ? rows[prev + x - bpp]! : 0;
      let r: number;
      switch (filter) {
        case 0: r = v; break;
        case 1: r = v + a; break;
        case 2: r = v + b; break;
        case 3: r = v + ((a + b) >> 1); break;
        case 4: { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); r = v + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c); break; }
        default: throw new Error(`unknown PNG filter ${filter}`);
      }
      rows[out + x] = r & 0xff;
    }
  }
  const img = createImage(width, height);
  const d = img.data;
  const sample = (row: number, i: number) => (depth === 16 ? rows[row + i * 2]! : rows[row + i]!); // 16-bit: keep the high byte
  for (let y = 0; y < height; y++) {
    const row = y * stride;
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      if (colour === 3) {
        const bit = x * depth;
        const idx = (rows[row + (bit >> 3)]! >> (8 - depth - (bit & 7))) & ((1 << depth) - 1);
        d[o] = palette?.[idx * 3] ?? 0; d[o + 1] = palette?.[idx * 3 + 1] ?? 0; d[o + 2] = palette?.[idx * 3 + 2] ?? 0;
        d[o + 3] = transparency && idx < transparency.length ? transparency[idx]! : 255;
        continue;
      }
      const i = x * channels;
      if (colour === 0 || colour === 4) {
        const g = sample(row, i);
        d[o] = d[o + 1] = d[o + 2] = g;
        d[o + 3] = colour === 4 ? sample(row, i + 1) : 255;
      } else {
        d[o] = sample(row, i); d[o + 1] = sample(row, i + 1); d[o + 2] = sample(row, i + 2);
        d[o + 3] = colour === 6 ? sample(row, i + 3) : 255;
      }
    }
  }
  return img;
}

function chunk(type: string, body: Uint8Array): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(body.length, 0);
  head.write(type, 4, "latin1");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), body])), 0);
  return Buffer.concat([head, body, crc]);
}

/** Encodes 8-bit RGBA. Each row uses whichever filter gives the smallest sum (the usual heuristic), so files stay small. */
export function encodePng(img: Rgba): Buffer {
  const { width, height, data } = img;
  const stride = width * 4;
  const out = Buffer.alloc(height * (stride + 1));
  const cand = Array.from({ length: 5 }, () => Buffer.alloc(stride));
  for (let y = 0; y < height; y++) {
    const row = y * stride, prev = (y - 1) * stride;
    let best = 0, bestSum = Infinity;
    for (let f = 0; f < 5; f++) {
      const c = cand[f]!;
      let sum = 0;
      for (let x = 0; x < stride; x++) {
        const v = data[row + x]!;
        const a = x >= 4 ? data[row + x - 4]! : 0;
        const b = y > 0 ? data[prev + x]! : 0;
        const cc = x >= 4 && y > 0 ? data[prev + x - 4]! : 0;
        let r: number;
        if (f === 0) r = v;
        else if (f === 1) r = v - a;
        else if (f === 2) r = v - b;
        else if (f === 3) r = v - ((a + b) >> 1);
        else { const p = a + b - cc, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - cc); r = v - (pa <= pb && pa <= pc ? a : pb <= pc ? b : cc); }
        c[x] = r & 0xff;
        sum += c[x]! < 128 ? c[x]! : 256 - c[x]!;
      }
      if (sum < bestSum) { bestSum = sum; best = f; }
    }
    out[y * (stride + 1)] = best;
    cand[best]!.copy(out, y * (stride + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([SIGNATURE, chunk("IHDR", ihdr), chunk("IDAT", deflateSync(out, { level: 9 })), chunk("IEND", new Uint8Array(0))]);
}

/**
 * Encodes an animated PNG (APNG): every frame the same size, each shown for its own duration, looping forever.
 * Browsers that do not animate PNGs show the first frame. Used only for small previews of converted frames.
 */
export function encodeApng(frames: Rgba[], delaysMs: number[]): Buffer {
  if (!frames.length || frames.length !== delaysMs.length) throw new Error("one delay per frame is needed");
  const { width, height } = frames[0]!;
  if (frames.some((f) => f.width !== width || f.height !== height)) throw new Error("every frame must be the same size");
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 6;
  const actl = Buffer.alloc(8);
  actl.writeUInt32BE(frames.length, 0); actl.writeUInt32BE(0, 4);
  const parts: Buffer[] = [SIGNATURE, chunk("IHDR", ihdr), chunk("acTL", actl)];
  let seq = 0;
  frames.forEach((f, i) => {
    const fctl = Buffer.alloc(26);
    fctl.writeUInt32BE(seq++, 0); fctl.writeUInt32BE(width, 4); fctl.writeUInt32BE(height, 8);
    fctl.writeUInt16BE(Math.max(1, Math.round(delaysMs[i]!)), 20); fctl.writeUInt16BE(1000, 22); // delay in milliseconds
    fctl[24] = 1; fctl[25] = 0; // clear to transparent after each frame; replace, do not blend
    parts.push(chunk("fcTL", fctl));
    // Reuse the still encoder for the filtered, compressed data, then lift its IDAT payload.
    const png = encodePng(f);
    let pos = 8;
    const data: Buffer[] = [];
    while (pos < png.length) {
      const len = png.readUInt32BE(pos), type = png.toString("latin1", pos + 4, pos + 8);
      if (type === "IDAT") data.push(png.subarray(pos + 8, pos + 8 + len));
      pos += 12 + len;
    }
    const body = Buffer.concat(data);
    if (i === 0) parts.push(chunk("IDAT", body));
    else {
      const s = Buffer.alloc(4);
      s.writeUInt32BE(seq++, 0);
      parts.push(chunk("fdAT", Buffer.concat([s, body])));
    }
  });
  parts.push(chunk("IEND", new Uint8Array(0)));
  return Buffer.concat(parts);
}
