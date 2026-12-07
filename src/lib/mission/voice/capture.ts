/** Browser-safe helpers for push to talk: no Buffer, no files. */
export const CAPTURE_RATE = 16000;

export function downsample(input: Float32Array, inRate: number, outRate = CAPTURE_RATE): Float32Array {
  if (inRate === outRate) return input;
  if (inRate < outRate) throw new Error("cannot upsample");
  const ratio = inRate / outRate;
  const out = new Float32Array(Math.floor(input.length / ratio));
  for (let i = 0; i < out.length; i++) {
    // Average the source samples that fall in this output sample: a cheap low-pass that avoids harsh aliasing.
    const from = Math.floor(i * ratio);
    const to = Math.min(input.length, Math.floor((i + 1) * ratio));
    let sum = 0;
    for (let j = from; j < to; j++) sum += input[j]!;
    out[i] = sum / Math.max(1, to - from);
  }
  return out;
}

export function toWav16k(chunks: Float32Array[], inRate: number): Uint8Array {
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const all = new Float32Array(total);
  let o = 0;
  for (const c of chunks) { all.set(c, o); o += c.length; }
  const pcm = downsample(all, inRate);
  const out = new Uint8Array(44 + pcm.length * 2);
  const v = new DataView(out.buffer);
  const tag = (at: number, s: string) => { for (let i = 0; i < 4; i++) out[at + i] = s.charCodeAt(i); };
  tag(0, "RIFF"); v.setUint32(4, out.length - 8, true); tag(8, "WAVE"); tag(12, "fmt "); v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, CAPTURE_RATE, true); v.setUint32(28, CAPTURE_RATE * 2, true);
  v.setUint16(32, 2, true); v.setUint16(34, 16, true); tag(36, "data"); v.setUint32(40, pcm.length * 2, true);
  for (let i = 0; i < pcm.length; i++) v.setInt16(44 + i * 2, Math.round(Math.max(-1, Math.min(1, pcm[i]!)) * 32767), true);
  return out;
}

/** The hard stop for one press. The server enforces the same limit. */
export const MAX_PRESS_MS = 30_000;
