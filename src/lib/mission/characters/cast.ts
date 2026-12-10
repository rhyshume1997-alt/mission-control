import type { CharacterId } from "./manifest.ts";

/**
 * Personality and office data for each character. Visual identity lives in the manifest; this file holds behaviour
 * tuning. A personality is presentation only: it never grants a permission, a role or authority, and it says nothing
 * about how reliable a provider is.
 */
export type CastMember = {
  id: CharacterId;
  temperament: string;
  /** Office walking speed, in floor tiles per second. */
  walkSpeed: number;
  /** Multiplier on procedural motion durations: above 1 is slower and heavier, below 1 is quicker. */
  pace: number;
  /** The workstation this character returns to. */
  station: string;
  /** Plain description of how this character can become live here. */
  channel: string;
};

export const cast: Record<CharacterId, CastMember> = {
  ozo: { id: "ozo", temperament: "Quiet and watchful. Keeps an eye on everyone and touches nothing.", walkSpeed: 1.6, pace: 1, station: "ops", channel: "Ozo on the Lenovo, through the private relay to local Qwen. Read-only." },
  claude: { id: "claude", temperament: "Gruff, meticulous craftsman. Grumbles, then builds it properly.", walkSpeed: 1.1, pace: 1.18, station: "workshop", channel: "Claude Code on the desktop worker (your subscription, tasks you start), or the Anthropic API once costs are approved." },
  chatgpt: { id: "chatgpt", temperament: "Upbeat strategist. Talks it through and checks the other side.", walkSpeed: 1.5, pace: 1, station: "strategy", channel: "Codex on the desktop worker (your subscription, tasks you start), or the OpenAI API once costs are approved." },
  gemini: { id: "gemini", temperament: "Curious and bookish. Happiest with a stack of sources.", walkSpeed: 1.3, pace: 1.05, station: "library", channel: "The Gemini API once Cloud Billing and costs are verified. Otherwise by hand in the Gemini app." },
  qwen: { id: "qwen", temperament: "Steady and unflashy. Always home, never phones out.", walkSpeed: 1.2, pace: 1.12, station: "compute", channel: "Local Qwen through Ollama on the desktop. No API charge." },
  meta: { id: "meta", temperament: "Experimental and playful. Tries the odd idea first.", walkSpeed: 1.9, pace: 0.83, station: "studio", channel: "The Meta Model API once its endpoint and UK availability are confirmed, or a local Llama model." },
  grok: { id: "grok", temperament: "Fast, terse investigator. Proposed design, not final.", walkSpeed: 2.3, pace: 0.68, station: "hangar", channel: "No authorised integration. Consulted by hand in the browser." },
  sys: { id: "sys", temperament: "Methodical security officer. Checks the logs before he believes anything.", walkSpeed: 1.4, pace: 1.1, station: "security", channel: "Uptime Kuma on the Lenovo, read by the Lenovo's own collector from one fixed loopback address; and the desktop's Defender, firewall and a fixed set of event counts, read by its collector without administrator rights. Read-only: no Kuma account, and no model counts the figures." },
};
