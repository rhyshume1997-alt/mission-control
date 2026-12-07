/** Minimal RIFF/WAVE helpers: PCM 16-bit mono only. No file is ever written here. */
export type WavInfo = { sampleRate: number; channels: number; bits: number; dataOffset: number; dataBytes: number; durationMs: number };

export class WavError extends Error {}

export function parseWav(buf: Uint8Array): WavInfo {
  const v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const tag = (o: number) => String.fromCharCode(buf[o]!, buf[o + 1]!, buf[o + 2]!, buf[o + 3]!);
  if (buf.byteLength < 44 || tag(0) !== "RIFF" || tag(8) !== "WAVE") throw new WavError("not_wav");
  let o = 12;
  let fmt: { format: number; channels: number; sampleRate: number; bits: number } | null = null;
  while (o + 8 <= buf.byteLength) {
    const id = tag(o);
    const size = v.getUint32(o + 4, true);
    if (id === "fmt " && o + 8 + 16 <= buf.byteLength) {
      fmt = { format: v.getUint16(o + 8, true), channels: v.getUint16(o + 10, true), sampleRate: v.getUint32(o + 12, true), bits: v.getUint16(o + 22, true) };
    } else if (id === "data") {
      if (!fmt) throw new WavError("no_fmt");
      if (fmt.format !== 1 || fmt.bits !== 16) throw new WavError("unsupported_format");
      // Streaming encoders sometimes leave the size at 0 or 0xFFFFFFFF: take what is actually there.
      const avail = buf.byteLength - (o + 8);
      const dataBytes = size === 0 || size > avail ? avail : size;
      const frames = Math.floor(dataBytes / (2 * fmt.channels));
      return { sampleRate: fmt.sampleRate, channels: fmt.channels, bits: 16, dataOffset: o + 8, dataBytes, durationMs: Math.round((frames / fmt.sampleRate) * 1000) };
    }
    o += 8 + size + (size % 2);
  }
  throw new WavError("no_data");
}

export function encodeWav(samples: Int16Array, sampleRate: number, extraChunks: { id: string; data: Uint8Array }[] = []): Buffer {
  const extra = extraChunks.reduce((n, c) => n + 8 + c.data.length + (c.data.length % 2), 0);
  const out = Buffer.alloc(44 + samples.length * 2 + extra);
  out.write("RIFF", 0); out.writeUInt32LE(out.length - 8, 4); out.write("WAVE", 8);
  out.write("fmt ", 12); out.writeUInt32LE(16, 16); out.writeUInt16LE(1, 20); out.writeUInt16LE(1, 22);
  out.writeUInt32LE(sampleRate, 24); out.writeUInt32LE(sampleRate * 2, 28); out.writeUInt16LE(2, 32); out.writeUInt16LE(16, 34);
  let o = 36;
  for (const c of extraChunks) { out.write(c.id, o, "latin1"); out.writeUInt32LE(c.data.length, o + 4); Buffer.from(c.data).copy(out, o + 8); o += 8 + c.data.length + (c.data.length % 2); }
  out.write("data", o); out.writeUInt32LE(samples.length * 2, o + 4);
  Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength).copy(out, o + 8);
  return out;
}

/** Reads one named extra chunk (used only by the labelled fixture engine). */
export function readChunk(buf: Uint8Array, wanted: string): Uint8Array | null {
  const v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let o = 12;
  while (o + 8 <= buf.byteLength) {
    const id = String.fromCharCode(buf[o]!, buf[o + 1]!, buf[o + 2]!, buf[o + 3]!);
    const size = v.getUint32(o + 4, true);
    if (id === wanted) return buf.subarray(o + 8, o + 8 + size);
    if (id === "data" && (size === 0 || size > buf.byteLength)) return null;
    o += 8 + size + (size % 2);
  }
  return null;
}

/** Mouth-movement envelope: one byte (0 to 255) per 20 ms (50 Hz), from the RMS of the first channel. */
export const ENVELOPE_HZ = 50;
export function envelopeOf(buf: Uint8Array): Uint8Array {
  const info = parseWav(buf);
  const v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const step = info.channels * 2;
  const frames = Math.floor(info.dataBytes / step);
  const win = Math.max(1, Math.round(info.sampleRate / ENVELOPE_HZ));
  const out = new Uint8Array(Math.ceil(frames / win));
  for (let w = 0; w < out.length; w++) {
    let sum = 0;
    const from = w * win;
    const to = Math.min(frames, from + win);
    for (let i = from; i < to; i++) { const s = v.getInt16(info.dataOffset + i * step, true) / 32768; sum += s * s; }
    const rms = Math.sqrt(sum / Math.max(1, to - from));
    out[w] = Math.min(255, Math.round(rms * 4 * 255)); // speech RMS is about 0.05 to 0.25, so 4x fills the range
  }
  // Voices differ in loudness (Phonon speaks quietly: the real samples peaked at about 0.27 on this scale), and a quiet voice should still open its
  // mouth as far as a loud one. Volume is applied separately as playback gain, so the envelope is scaled per line: its 95th percentile maps to about 0.85.
  const sorted = Array.from(out).filter((x) => x > 2).sort((a, b) => a - b);
  const p95 = sorted.length ? sorted[Math.floor(sorted.length * 0.95)]! : 0;
  if (p95 >= 6) { const k = 217 / p95; for (let w = 0; w < out.length; w++) out[w] = Math.min(255, Math.round(out[w]! * k)); }
  return out;
}
