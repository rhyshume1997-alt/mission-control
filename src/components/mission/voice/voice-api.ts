import type { CharacterId } from "@/lib/mission/characters/manifest";

export type CharacterVoice = { voice: string; speed: number; volume: number; mute: boolean };
export type VoiceSettings = { globalMute: boolean; master: number; characters: Record<CharacterId, CharacterVoice> };
export type VoiceState = {
  settings: VoiceSettings; casting: Record<CharacterId, { voice: string; note: string }>;
  engine: { kind: string; label: string; fixture: boolean } | null; engineHealthy: boolean; queued: number; surface: "operator" | "kiosk";
  limits: { maxClipMs: number; minClipMs: number }; note: string;
};
export type VoiceEventRecord = {
  seq: number; type: "ready" | "subtitle_only" | "failed" | "dropped"; id: string; character: CharacterId; event: string; text: string;
  reason?: string; volume?: number; durationMs?: number; envelope?: string; audioUrl?: string;
};

/** Kiosk pages say so on every request; the server then refuses replies, settings changes and the microphone. */
export const surface = (): "operator" | "kiosk" => (typeof location !== "undefined" && location.pathname.startsWith("/tablet") ? "kiosk" : "operator");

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
  state: () => call<VoiceState>("state"),
  save: (s: VoiceSettings) => call<{ settings: VoiceSettings }>("settings", jsonInit("PUT", s)),
  speak: (character: CharacterId, event: string, extra: { ref?: string; text?: string } = {}) => call<{ id: string; state: string; text: string }>("speak", jsonInit("POST", { character, event, ...extra })),
  events: (after: number) => call<{ events: VoiceEventRecord[] }>(`events?after=${after}`),
  transcribe: (wav: Uint8Array) => call<{ text: string; durationMs: number }>("transcribe", { method: "POST", headers: { "content-type": "audio/wav" }, body: wav as BodyInit }),
  clear: () => call<{ ok: true }>("queue", { method: "DELETE" }),
};
