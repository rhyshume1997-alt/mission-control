import type { CharacterId } from "@/lib/mission/characters/manifest";

export type CharacterVoice = { voice: string; speed: number; volume: number; mute: boolean };
export type VoiceSettings = { globalMute: boolean; master: number; characters: Record<CharacterId, CharacterVoice>; speakReplies: boolean; replyMaxChars: number };
export type VoiceState = {
  settings: VoiceSettings; casting: Record<CharacterId, { voice: string; note: string }>;
  engine: { kind: string; label: string; fixture: boolean } | null; engineHealthy: boolean; queued: number; surface: "operator" | "kiosk";
  limits: { maxClipMs: number; minClipMs: number }; note: string; audioOwner: boolean;
};
export type VoiceEventRecord = {
  seq: number; type: "ready" | "subtitle_only" | "failed" | "dropped"; id: string; character: CharacterId; event: string; text: string;
  reason?: string; volume?: number; durationMs?: number; envelope?: string; audioUrl?: string; audio?: boolean;
};

/** Kiosk pages say so on every request; the server then refuses replies, settings changes and the microphone. */
export const surface = (): "operator" | "kiosk" => (typeof location !== "undefined" && location.pathname.startsWith("/tablet") ? "kiosk" : "operator");

/** A random id for this browser, so the host can tell devices apart for the audio-owner lease. It holds nothing about the person. */
export function deviceId(): string {
  const key = "mc-voice-device";
  try {
    const kept = localStorage.getItem(key);
    if (kept && /^[A-Za-z0-9_-]{8,64}$/.test(kept)) return kept;
    const made = Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, "0")).join("");
    localStorage.setItem(key, made);
    return made;
  } catch { return "session" + Math.random().toString(16).slice(2, 12); }
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const r = await fetch(`/api/v1/voice/${path}`, {
    ...init, credentials: "same-origin",
    headers: { "x-mc-request": "1", "x-mc-surface": surface(), ...(init.headers as Record<string, string> | undefined) },
  });
  const body = (await r.json().catch(() => ({}))) as { error?: string };
  if (!r.ok) throw new Error(body.error ?? `http_${r.status}`);
  return body as T;
}
const jsonInit = (method: string, body: unknown): RequestInit => ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

export const voiceApi = {
  state: () => call<VoiceState>(`state?device=${deviceId()}`),
  /** This device interacted, so it owns audio now. */
  claim: () => call<{ audioOwner: boolean }>("lease", jsonInit("POST", { device: deviceId() })),
  save: (s: VoiceSettings) => call<{ settings: VoiceSettings }>("settings", jsonInit("PUT", s)),
  speak: (character: CharacterId, event: string, extra: { ref?: string; text?: string } = {}) => call<{ id: string; state: string; text: string }>("speak", jsonInit("POST", { character, event, ...extra })),
  events: (after: number) => call<{ events: VoiceEventRecord[]; audioOwner: boolean }>(`events?after=${after}&device=${deviceId()}&visible=${typeof document !== "undefined" && document.visibilityState === "visible" ? 1 : 0}`),
  transcribe: (wav: Uint8Array) => call<{ text: string; durationMs: number }>("transcribe", { method: "POST", headers: { "content-type": "audio/wav" }, body: wav as BodyInit }),
  clear: () => call<{ ok: true }>("queue", { method: "DELETE" }),
};

const characterIdsKnown = new Set<string>(["ozo", "claude", "chatgpt", "gemini", "qwen", "meta", "grok", "sys"]);
/**
 * Offers one finished conversation reply to the voice service. The host decides: it speaks only if the operator opted in under Settings,
 * Voices, cuts the text to the chosen length, and never sends it to a kiosk. `messageId` makes two open pages speak it once.
 * Failures are silent on purpose: the reply is already on screen.
 */
export function maybeSpeakReply(character: string, messageId: string, text: string): void {
  if (surface() === "kiosk" || !characterIdsKnown.has(character) || !text.trim()) return;
  void call("speak", jsonInit("POST", { character, event: "reply", ref: messageId, text: text.slice(0, 4000) })).catch(() => {});
}
