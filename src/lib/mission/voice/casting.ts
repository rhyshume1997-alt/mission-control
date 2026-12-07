import { characterIds, type CharacterId } from "../characters/manifest.ts";

export type VoiceEvent = "approval_needed" | "task_finished" | "task_failed" | "alert" | "reply";
export const voiceEvents: readonly VoiceEvent[] = ["approval_needed", "task_finished", "task_failed", "alert", "reply"];

export type CharacterVoice = { voice: string; speed: number; volume: number; mute: boolean };
export type VoiceSettings = {
  globalMute: boolean; master: number; characters: Record<CharacterId, CharacterVoice>;
  /** Opt-in: speak the replies of the character the operator is talking to. Off by default. */
  speakReplies: boolean;
  /** A spoken reply is cut at a sentence end at or before this many characters; the full reply stays on screen. */
  replyMaxChars: number;
};
export const REPLY_CHARS = { min: 40, max: 600, default: 280 } as const;

/**
 * Casting against the owner's direction (7 December 2026), Phonon 31M English voice names, all from the Apache-2.0 voice catalogue.
 * Provisional until the owner has auditioned them: nobody has listened to these voices yet, the notes come from the catalogue's own descriptions.
 * There is no Scottish voice in the catalogue, so Sys has the closest British voice and does NOT fake an accent; its grumpiness is in the words.
 * Speed stays 1.0: the Phonon server cannot change pace per request, so personality comes from the voice and from the fixed phrases below.
 */
export const castingDefaults: Record<CharacterId, { voice: string; note: string }> = {
  ozo: { voice: "Micah", note: "American, buoyant and high in energy, with a playful lift" },
  claude: { voice: "Spencer", note: "British, middle-aged, slow and patient: the engineer who explains the long way round" },
  chatgpt: { voice: "Trevor", note: "American, middle-aged, relaxed with a resonant low-mid core" },
  gemini: { voice: "Bryony", note: "British, full and softly relaxed: reserved and thoughtful" },
  qwen: { voice: "Hadley", note: "American, settled and even-toned: calm and dependable" },
  meta: { voice: "Lottie", note: "British, sparky, with range to play with" },
  grok: { voice: "Preston", note: "American, trim and focused with a steady low core: direct" },
  sys: { voice: "Edwin", note: "British, efficient and firm. Closest to the brief: the catalogue has no Scottish voice, so no accent is faked" },
};

export function defaultSettings(): VoiceSettings {
  return {
    globalMute: false,
    master: 0.8,
    speakReplies: false,
    replyMaxChars: REPLY_CHARS.default,
    characters: Object.fromEntries(characterIds.map((id) => [id, { voice: castingDefaults[id].voice, speed: 1, volume: 0.8, mute: false }])) as Record<CharacterId, CharacterVoice>,
  };
}

/**
 * The only words spoken for an event. They carry no task titles, names or content, so they are safe in kiosk mode.
 * A reply is the one event that carries text, and only for the operator's own surfaces.
 */
export const fixedPhrases: Record<Exclude<VoiceEvent, "reply" | "alert">, Record<CharacterId, string>> = {
  approval_needed: {
    ozo: "Ooh, good news! I need your approval, and I am very excited about it.",
    claude: "Before I continue, and I do have thoughts about the process, I need your approval.",
    chatgpt: "Quick one when you have a second: I need your approval.",
    gemini: "There is an approval waiting for you.",
    qwen: "An approval is waiting. Whenever you are ready.",
    meta: "Oh, can you approve something for me? It will be fun, I promise.",
    grok: "Approval needed. Yes, again.",
    sys: "Security approval waiting. Don't leave it sitting there.",
  },
  task_finished: {
    ozo: "A task has finished, and I did not even trip over anything!",
    claude: "That job is finished. Simpler than it should have been, frankly.",
    chatgpt: "Nice, that task is done.",
    gemini: "The task is complete.",
    qwen: "Task complete.",
    meta: "All done! Come and have a look.",
    grok: "Done. Try not to look so surprised.",
    sys: "The check has finished. Nothing for you to fuss about.",
  },
  task_failed: {
    ozo: "Oh dear. A task did not finish. That was not the plan.",
    claude: "That job failed. I did warn about the complexity. Have a look when you can.",
    chatgpt: "That task ran into a problem. Worth a look.",
    gemini: "The task did not complete. I would take a look.",
    qwen: "Task failed. Details are ready for you.",
    meta: "That one did not work out. Let us try something different.",
    grok: "Failed. Shocking, I know.",
    sys: "A check failed. I told you to watch that.",
  },
};

/**
 * Security alerts are announced by Sys in one fixed phrase per severity. Nothing from the incident (title, host, detail) is ever spoken:
 * the words below are the whole announcement, and the subtitle shows the same words.
 */
export const alertSeverities = ["low", "medium", "high", "critical"] as const;
export type AlertSeverity = (typeof alertSeverities)[number];
export const alertPhrases: Record<AlertSeverity, string> = {
  low: "Security notice. Have a look when you get a minute.",
  medium: "Security alert. Open Sys and have a look.",
  high: "High severity security alert. Open Sys now.",
  critical: "Critical security alert. Drop what you are doing and open Sys.",
};

/** 3 is spoken first. */
export const eventPriority: Record<VoiceEvent, number> = { alert: 3, approval_needed: 2, reply: 2, task_failed: 1, task_finished: 1 };
