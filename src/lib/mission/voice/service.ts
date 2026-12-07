import { randomBytes } from "node:crypto";
import { characterIds, type CharacterId } from "../characters/manifest.ts";
import { alertPhrases, eventPriority, fixedPhrases, voiceEvents, type AlertSeverity, type VoiceEvent, type VoiceSettings } from "./casting.ts";
import { createPhraseCache, type PhraseCache } from "./cache.ts";
import type { SpeakOutput, VoiceEngine } from "./engine.ts";
import { createVoiceQueue, type VoiceQueue } from "./queue.ts";
import { speakable } from "./speakable.ts";
import { WavError, parseWav } from "./wav.ts";

export class VoiceError extends Error {
  status: number;
  constructor(code: string, status: number) { super(code); this.status = status; }
}

export type Surface = "operator" | "kiosk";
export type VoiceEventRecord = {
  seq: number; at: number; type: "ready" | "subtitle_only" | "failed" | "dropped"; id: string; character: CharacterId; event: VoiceEvent; text: string;
  /** Why there is no audio, when there is none. */
  reason?: string; volume?: number; durationMs?: number; /** base64 of the 50 Hz byte envelope. */ envelope?: string; audioUrl?: string; /** false when this device is not the audio owner: subtitle only. */ audio?: boolean;
};
export type Verified = { ok: boolean; character?: CharacterId; severity?: AlertSeverity };
export const LIMITS = { maxClipBytes: 1_000_000, minClipMs: 300, maxClipMs: 30_000, maxText: 600, maxQueue: 6, keptUtterances: 12, keptBytes: 12 * 1024 * 1024, keptEvents: 100, synthTimeoutMs: 20_000 } as const;

export type VoiceServiceOptions = {
  engine: VoiceEngine | null;
  load: () => VoiceSettings;
  clock?: () => number;
  /** Confirms that an approval or task really exists in the right state. Without it only replies can be spoken. */
  verify?: (event: Exclude<VoiceEvent, "reply">, ref: string) => Verified;
};

/** Cuts text at the last sentence end within `max` characters, or at a word boundary if there is none. */
export function capAtSentence(text: string, max: number): string {
  if (text.length <= max) return text;
  const head = text.slice(0, max);
  const end = Math.max(head.lastIndexOf(". "), head.lastIndexOf("! "), head.lastIndexOf("? "));
  if (end >= max * 0.4) return head.slice(0, end + 1).trim();
  const space = head.lastIndexOf(" ");
  return (space > 0 ? head.slice(0, space) : head).trim() + "...";
}

export function createVoiceService(o: VoiceServiceOptions) {
  const clock = o.clock ?? Date.now;
  const queue: VoiceQueue = createVoiceQueue(LIMITS.maxQueue);
  const cache: PhraseCache = createPhraseCache();
  const events: VoiceEventRecord[] = [];
  const kept = new Map<string, SpeakOutput>();
  let keptBytes = 0;
  let seq = 0;
  let pumping: Promise<void> | null = null;
  let transcribing = false;
  /** The same real event is announced once a minute at most, even after its line has left the queue. */
  const recent = new Map<string, number>();

  const emit = (e: Omit<VoiceEventRecord, "seq" | "at">) => {
    events.push({ seq: ++seq, at: clock(), ...e });
    while (events.length > LIMITS.keptEvents) events.shift();
  };
  const keep = (id: string, out: SpeakOutput) => {
    kept.set(id, out); keptBytes += out.wav.length;
    while (kept.size > LIMITS.keptUtterances || keptBytes > LIMITS.keptBytes) {
      const first = kept.keys().next().value as string;
      keptBytes -= kept.get(first)!.wav.length; kept.delete(first);
    }
  };

  async function synth(character: CharacterId, text: string): Promise<{ out: SpeakOutput; cached: boolean }> {
    const s = o.load().characters[character];
    const engine = o.engine!;
    const key = cache.key(engine.kind + ":" + engine.label, s.voice, s.speed, text);
    const hit = cache.get(key);
    if (hit) return { out: hit, cached: true };
    const out = await engine.speak({ text, voice: s.voice, speed: s.speed }, AbortSignal.timeout(LIMITS.synthTimeoutMs));
    cache.set(key, out);
    return { out, cached: false };
  }

  async function pump() {
    for (let item = queue.next(); item; item = queue.next()) {
      try {
        const { out } = await synth(item.character, item.text);
        const settings = o.load();
        const vol = Math.round(settings.characters[item.character].volume * settings.master * 100) / 100;
        keep(item.id, out);
        emit({ type: "ready", id: item.id, character: item.character, event: item.event, text: item.text, volume: vol, durationMs: out.durationMs, envelope: Buffer.from(out.envelope).toString("base64"), audioUrl: `/api/v1/voice/audio/${item.id}` });
      } catch {
        // The subtitle is still shown; the operator is told plainly that nothing was spoken.
        emit({ type: "failed", id: item.id, character: item.character, event: item.event, text: item.text, reason: "engine_error" });
      }
    }
  }
  const kick = () => { if (!pumping) pumping = pump().finally(() => { pumping = null; if (queue.length) kick(); }); };

  return {
    limits: LIMITS,
    engine: () => o.engine ? { kind: o.engine.kind, label: o.engine.label, fixture: o.engine.kind === "fixture" } : null,
    async health() { return o.engine ? o.engine.health() : false; },
    idle: async () => { while (pumping) await pumping; },
    cacheStats: () => cache.stats(),
    queued: () => queue.length,
    events: (after = 0) => events.filter((e) => e.seq > after),
    audio: (id: string) => kept.get(id) ?? null,
    clear() { for (const i of queue.clear()) emit({ type: "dropped", id: i.id, character: i.character, event: i.event, text: i.text, reason: "cleared" }); },

    speak(req: { character: string; event: string; ref?: string; text?: string; surface: Surface }) {
      if (!(characterIds as readonly string[]).includes(req.character)) throw new VoiceError("unknown_character", 400);
      if (!(voiceEvents as readonly string[]).includes(req.event)) throw new VoiceError("unknown_event", 400);
      const event = req.event as VoiceEvent;
      let character = req.character as CharacterId;
      let text: string;
      let dedupeKey: string | null = null;
      if (event === "reply") {
        if (req.surface === "kiosk") throw new VoiceError("kiosk_fixed_phrases_only", 403);
        const cfg = o.load();
        // A reply that comes from a conversation (it has a ref, the message id) is spoken only if the operator opted in.
        if (req.ref && !cfg.speakReplies) return { id: "", state: "replies_off" as const, text: "" };
        text = capAtSentence(speakable(req.text ?? ""), cfg.replyMaxChars);
        if (text.length < 2) throw new VoiceError("nothing_to_say", 400);
        if (req.ref) {
          if (!/^[A-Za-z0-9_:.-]{1,80}$/.test(req.ref)) throw new VoiceError("ref_required", 400);
          dedupeKey = "reply:" + req.ref; // two open pages announcing the same reply speak it once
          const now = clock();
          for (const [k, at] of recent) if (now - at > 60_000) recent.delete(k);
          if (recent.has(dedupeKey)) return { id: "", state: "duplicate" as const, text };
        }
      } else {
        // Only a real approval or task can be announced, and only in the fixed words for that character.
        const ref = req.ref ?? "";
        if (!/^[A-Za-z0-9_:.-]{1,80}$/.test(ref)) throw new VoiceError("ref_required", 400);
        const v = o.verify?.(event, ref) ?? { ok: false };
        if (!v.ok) throw new VoiceError("event_not_found", 409);
        if (event === "alert") {
          // Always Sys, always the fixed phrase for the severity. Anything else in the incident is never spoken.
          if (!v.severity || !(v.severity in alertPhrases)) throw new VoiceError("event_not_found", 409);
          character = "sys";
          text = alertPhrases[v.severity];
        } else {
          if (v.character) character = v.character;
          text = fixedPhrases[event][character];
        }
        dedupeKey = event + ":" + ref;
        const now = clock();
        for (const [k, at] of recent) if (now - at > 60_000) recent.delete(k);
        if (recent.has(dedupeKey)) return { id: "", state: "duplicate" as const, text };
      }
      const id = "vo-" + randomBytes(6).toString("hex");
      const s = o.load();
      const c = s.characters[character];
      const base = { id, character, event, text } as const;
      if (s.globalMute || c.mute || c.volume * s.master <= 0) {
        emit({ type: "subtitle_only", ...base, reason: s.globalMute ? "global_mute" : "muted" });
        return { id, state: "muted" as const, text };
      }
      if (!o.engine) {
        emit({ type: "subtitle_only", ...base, reason: "no_engine" });
        return { id, state: "no_engine" as const, text };
      }
      const r = queue.enqueue({ id, character, event, text, dedupeKey, at: clock() });
      if (r.ok && dedupeKey) recent.set(dedupeKey, clock());
      if (!r.ok) {
        if (r.reason === "duplicate") return { id, state: "duplicate" as const, text };
        emit({ type: "dropped", ...base, reason: r.reason });
        throw new VoiceError(r.reason, 429);
      }
      if (r.evicted) emit({ type: "dropped", id: r.evicted.id, character: r.evicted.character, event: r.evicted.event, text: r.evicted.text, reason: "pre-empted" });
      kick();
      return { id, state: "queued" as const, text, priority: eventPriority[event] };
    },

    /** Push-to-talk clip: 16 kHz mono 16-bit WAV, 0.3 to 30 seconds. Never stored; the buffer is wiped afterwards. */
    async transcribe(clip: Buffer, surface: Surface): Promise<{ text: string; durationMs: number }> {
      try {
        if (surface === "kiosk") throw new VoiceError("kiosk_has_no_microphone", 403);
        if (!o.engine) throw new VoiceError("no_engine", 503);
        if (clip.length > LIMITS.maxClipBytes) throw new VoiceError("clip_too_large", 413);
        let info;
        try { info = parseWav(clip); } catch (e) { if (e instanceof WavError) throw new VoiceError("bad_audio", 415); throw e; }
        if (info.channels !== 1 || info.sampleRate !== 16000) throw new VoiceError("need_16khz_mono", 415);
        if (info.durationMs < LIMITS.minClipMs) throw new VoiceError("clip_too_short", 422);
        if (info.durationMs > LIMITS.maxClipMs) throw new VoiceError("clip_too_long", 413);
        if (transcribing) throw new VoiceError("busy", 429);
        transcribing = true;
        try {
          const { text } = await o.engine.transcribe(clip, AbortSignal.timeout(LIMITS.synthTimeoutMs));
          return { text: text.slice(0, 2000), durationMs: info.durationMs };
        } catch (e) {
          if (e instanceof VoiceError) throw e;
          throw new VoiceError("engine_error", 502);
        } finally { transcribing = false; }
      } finally { clip.fill(0); }
    },
  };
}
export type VoiceService = ReturnType<typeof createVoiceService>;
