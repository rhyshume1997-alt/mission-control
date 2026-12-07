import { encodeWav, envelopeOf, parseWav, readChunk } from "./wav.ts";

/**
 * A voice engine turns text into speech and speech into text. Real engines run as separate loopback processes
 * (Phonon or Kokoro for speech, Moonshine or whisper.cpp for transcription); this host only speaks HTTP to them.
 */
export type SpeakInput = { text: string; voice: string; speed: number };
export type SpeakOutput = { wav: Buffer; sampleRate: number; durationMs: number; /** 50 Hz, one byte per 20 ms. */ envelope: Uint8Array };
export type EngineKind = "fixture" | "http";
export interface VoiceEngine {
  readonly kind: EngineKind;
  /** Shown to the operator. A fixture always says so. */
  readonly label: string;
  speak(input: SpeakInput, signal?: AbortSignal): Promise<SpeakOutput>;
  /** 16 kHz mono PCM16 WAV in, text out. The engine must not keep the audio. */
  transcribe(wav: Buffer, signal?: AbortSignal): Promise<{ text: string }>;
  health(): Promise<boolean>;
}

export class EngineError extends Error {}

export function finishSpeak(wav: Buffer): SpeakOutput {
  const info = parseWav(wav);
  return { wav, sampleRate: info.sampleRate, durationMs: info.durationMs, envelope: envelopeOf(wav) };
}

const loopback = new Set(["127.0.0.1", "localhost", "[::1]"]);
function loopbackBase(raw: string | undefined, name: string): string | null {
  if (!raw) return null;
  const u = new URL(raw);
  if (u.protocol !== "http:" || !loopback.has(u.hostname)) throw new EngineError(`${name} must be an http loopback address`);
  return u.origin;
}

export type HttpEngineOptions = {
  ttsUrl?: string;
  sttUrl?: string;
  /** "openai" is the Phonon server (POST /v1/audio/speech). */
  ttsDialect?: "openai";
  /** "whisper-server" is whisper.cpp (POST /inference, multipart). */
  sttDialect?: "whisper-server";
  label?: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
};

export function createHttpEngine(o: HttpEngineOptions): VoiceEngine {
  const tts = loopbackBase(o.ttsUrl, "voice TTS url");
  const stt = loopbackBase(o.sttUrl, "voice STT url");
  const doFetch = o.fetch ?? fetch;
  const timeout = o.timeoutMs ?? 20_000;
  const sig = (s?: AbortSignal) => (s ? AbortSignal.any([s, AbortSignal.timeout(timeout)]) : AbortSignal.timeout(timeout));
  return {
    kind: "http",
    label: o.label ?? "Local engine over loopback HTTP",
    async speak(input, signal) {
      if (!tts) throw new EngineError("no_tts");
      const body: Record<string, unknown> = { model: "tts-1", input: input.text, voice: input.voice, response_format: "wav" };
      // The Phonon server only accepts speed 1.0 (it answers 400 otherwise), so a speed is sent only when it differs.
      if (Math.abs(input.speed - 1) > 0.001) body.speed = input.speed;
      const res = await doFetch(tts + "/v1/audio/speech", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: sig(signal) });
      if (!res.ok) throw new EngineError(`tts_${res.status}`);
      const wav = Buffer.from(await res.arrayBuffer());
      if (wav.length > 8_000_000) throw new EngineError("tts_too_large");
      return finishSpeak(wav);
    },
    async transcribe(wav, signal) {
      if (!stt) throw new EngineError("no_stt");
      const form = new FormData();
      form.set("file", new Blob([new Uint8Array(wav)], { type: "audio/wav" }), "clip.wav");
      form.set("response_format", "json");
      form.set("temperature", "0");
      const res = await doFetch(stt + "/inference", { method: "POST", body: form, signal: sig(signal) });
      if (!res.ok) throw new EngineError(`stt_${res.status}`);
      const out = (await res.json()) as { text?: unknown };
      return { text: typeof out.text === "string" ? out.text.trim() : "" };
    },
    async health() {
      try {
        const checks: Promise<Response>[] = [];
        if (tts) checks.push(doFetch(tts + "/health", { signal: AbortSignal.timeout(2000) }));
        if (stt) checks.push(doFetch(stt + "/health", { signal: AbortSignal.timeout(2000) }));
        const rs = await Promise.all(checks);
        return rs.length > 0 && rs.every((r) => r.status < 500);
      } catch { return false; }
    },
  };
}

/**
 * TEST FIXTURE, NOT SPEECH. It makes a short tone per word and embeds the text in a private "mcfx" chunk so a round trip can be
 * checked without a model. It never runs unless a test or an explicit test option supplies it, and it labels itself as a fixture.
 */
export function createFixtureEngine(): VoiceEngine & { calls: { speak: number; transcribe: number } } {
  const calls = { speak: 0, transcribe: 0 };
  return {
    kind: "fixture",
    label: "FIXTURE engine: tones only, no speech",
    calls,
    async speak(input) {
      calls.speak++;
      const rate = 24_000;
      const words = input.text.trim().split(/\s+/).filter(Boolean).length || 1;
      const n = Math.round((words * 0.28 * rate) / Math.max(0.5, input.speed));
      const pcm = new Int16Array(n);
      const wordLen = Math.floor(n / words);
      for (let i = 0; i < n; i++) {
        const inWord = i % wordLen < wordLen * 0.8; // a gap between words so the envelope dips
        pcm[i] = inWord ? Math.round(Math.sin((2 * Math.PI * 180 * i) / rate) * 9000) : 0;
      }
      return finishSpeak(encodeWav(pcm, rate, [{ id: "mcfx", data: new TextEncoder().encode(input.text) }]));
    },
    async transcribe(wav) {
      calls.transcribe++;
      const chunk = readChunk(wav, "mcfx");
      return { text: chunk ? new TextDecoder().decode(chunk) : "[fixture: no embedded text]" };
    },
    async health() { return true; },
  };
}
