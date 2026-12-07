import { decodeEnvelope, levelAt, speakingBus } from "@/lib/mission/voice/speaking";
import { deviceId, type VoiceEventRecord } from "./voice-api";

/** One audio context for the page. A browser only lets it start after a tap, so `unlock` is called from a button. */
let ctx: AudioContext | null = null;
export const audioReady = () => ctx !== null && ctx.state === "running";
export async function unlock(): Promise<boolean> {
  try {
    ctx ??= new AudioContext();
    if (ctx.state !== "running") await ctx.resume();
    return ctx.state === "running";
  } catch { return false; }
}

let current: { stop: () => void } | null = null;
export function stopSpeaking() { current?.stop(); current = null; }

/** Plays one ready line at its volume and drives the speaking hook from the amplitude envelope. */
export async function play(e: VoiceEventRecord): Promise<void> {
  if (!ctx || ctx.state !== "running" || !e.audioUrl || e.volume === undefined) return;
  const r = await fetch(`${e.audioUrl}?device=${deviceId()}`, { credentials: "same-origin", headers: { "x-mc-request": "1" } });
  if (!r.ok) return;
  const buffer = await ctx.decodeAudioData(await r.arrayBuffer());
  const source = ctx.createBufferSource();
  const gain = ctx.createGain();
  gain.gain.value = Math.max(0, Math.min(1, e.volume));
  source.buffer = buffer;
  source.connect(gain).connect(ctx.destination);
  const envelope = e.envelope ? decodeEnvelope(e.envelope) : new Uint8Array(0);
  const startedAt = ctx.currentTime;
  let raf = 0;
  const state = (speaking: boolean, level: number) => speakingBus.emit({ character: e.character, speaking, level, utteranceId: e.id });
  await new Promise<void>((done) => {
    const finish = () => { cancelAnimationFrame(raf); state(false, 0); if (current === handle) current = null; done(); };
    const handle = { stop: () => { try { source.stop(); } catch { /* already ended */ } finish(); } };
    current = handle;
    source.onended = finish;
    const tick = () => { state(true, levelAt(envelope, (ctx!.currentTime - startedAt) * 1000)); raf = requestAnimationFrame(tick); };
    source.start();
    tick();
  });
}
