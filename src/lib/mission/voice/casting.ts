import { characterIds, type CharacterId } from "../characters/manifest.ts";

export type VoiceEvent = "approval_needed" | "task_finished" | "task_failed" | "alert" | "reply";
export const voiceEvents: readonly VoiceEvent[] = ["approval_needed", "task_finished", "task_failed", "alert", "reply"];

export type CharacterVoice = { voice: string; speed: number; volume: number; mute: boolean };
export type VoiceSettings = { globalMute: boolean; master: number; characters: Record<CharacterId, CharacterVoice> };

/**
 * First-choice casting from the voice plan (Phonon 31M English voice names; Kokoro alternates are listed in the plan).
 * Provisional until the owner has auditioned the samples. Speed stays 1.0 because the Phonon server only accepts 1.0.
 */
export const castingDefaults: Record<CharacterId, { voice: string; note: string }> = {
  ozo: { voice: "Hugh", note: "British, calm and attentive" },
  claude: { voice: "Edwin", note: "British, firm and tidy" },
  chatgpt: { voice: "Harper", note: "American, bright and friendly" },
  gemini: { voice: "Bryony", note: "British, rich and relaxed" },
  qwen: { voice: "Preston", note: "American, steady and low" },
  meta: { voice: "Lottie", note: "British, sparky and quick" },
  grok: { voice: "Easton", note: "American, punchy and terse" },
  sys: { voice: "Delia", note: "American, grounded and clear" },
};

export function defaultSettings(): VoiceSettings {
  return {
    globalMute: false,
    master: 0.8,
    characters: Object.fromEntries(characterIds.map((id) => [id, { voice: castingDefaults[id].voice, speed: 1, volume: 0.8, mute: false }])) as Record<CharacterId, CharacterVoice>,
  };
}

/**
 * The only words spoken for an event. They carry no task titles, names or content, so they are safe in kiosk mode.
 * A reply is the one event that carries text, and only for the operator's own surfaces.
 */
export const fixedPhrases: Record<Exclude<VoiceEvent, "reply">, Record<CharacterId, string>> = {
  approval_needed: {
    ozo: "Something needs your approval.", claude: "I need your approval before I carry on.", chatgpt: "I need a quick approval from you.",
    gemini: "There is an approval waiting for you.", qwen: "An approval is waiting.", meta: "Can you approve something for me?",
    grok: "Approval needed.", sys: "A security approval is waiting for you.",
  },
  task_finished: {
    ozo: "A task has finished.", claude: "That job is finished.", chatgpt: "That task is done.",
    gemini: "The task is complete.", qwen: "Task complete.", meta: "All done, have a look.",
    grok: "Done.", sys: "The check has finished.",
  },
  task_failed: {
    ozo: "A task did not finish.", claude: "That job failed. Have a look when you can.", chatgpt: "That task ran into a problem.",
    gemini: "The task failed.", qwen: "Task failed.", meta: "That one did not work.",
    grok: "Failed.", sys: "A check failed.",
  },
  alert: {
    ozo: "There is an alert for you.", claude: "There is an alert.", chatgpt: "There is an alert.",
    gemini: "There is an alert.", qwen: "Alert.", meta: "There is an alert.",
    grok: "Alert.", sys: "Security alert. Please open Sys.",
  },
};

/**
 * Security alerts are announced by Sys in one fixed phrase per severity. Nothing from the incident (title, host, detail) is ever spoken:
 * the words below are the whole announcement, and the subtitle shows the same words.
 */
export const alertSeverities = ["low", "medium", "high", "critical"] as const;
export type AlertSeverity = (typeof alertSeverities)[number];
export const alertPhrases: Record<AlertSeverity, string> = {
  low: "Security notice. Please open Sys when convenient.",
  medium: "Security alert. Please open Sys.",
  high: "High severity security alert. Please open Sys now.",
  critical: "Critical security alert. Please open Sys now.",
};

/** 3 is spoken first. */
export const eventPriority: Record<VoiceEvent, number> = { alert: 3, approval_needed: 2, reply: 2, task_failed: 1, task_finished: 1 };
