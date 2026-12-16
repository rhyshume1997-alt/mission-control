import type { CharacterId } from "./manifest.ts";

export type Voice = { id: string; rate: number; pitch: number };
export const voices: Record<CharacterId, Voice> = {
  ozo: { id: "en-gb+m3", rate: 150, pitch: 42 },
  claude: { id: "en-gb+m2", rate: 145, pitch: 30 },
  chatgpt: { id: "en-gb+f3", rate: 175, pitch: 55 },
  gemini: { id: "en-gb+f2", rate: 160, pitch: 60 },
  qwen: { id: "en-gb+m1", rate: 140, pitch: 38 },
  meta: { id: "en-gb+f4", rate: 185, pitch: 64 },
  grok: { id: "en-gb+m4", rate: 190, pitch: 48 },
  sys: { id: "en-gb+m5", rate: 155, pitch: 35 },
};

export type VoiceRequest =
  { action: "check" } | { action: "listen"; pcm: string } | { action: "speak"; character: CharacterId; text: string };
export type VoiceResult = { error: string } | { ready: true } | { heard: string } | { wav: string };
export type VoiceService = (request: VoiceRequest, signal?: AbortSignal) => Promise<VoiceResult>;
export const missing = "Voice not installed";
export const maxSamples = 16000 * 30;
