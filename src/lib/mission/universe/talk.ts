/**
 * Click to talk in the Universe. Pure, so the rules are unit tested. Tapping a world or a character opens a chat with the
 * AI behind it, if there is one:
 * - Claude, Codex, Gemini and Grok each answer on their own (a chat with that AI alone).
 * - Ozo opens the existing "ask everyone" box.
 * - A character with no answering AI behind it (Sys, Qwen, Meta, ChatGPT) says so plainly and offers no chat.
 */
import type { AskTool } from "../ozo/ask-policy.ts";
import { ASK_WORLDS, OZO_WORLD } from "./ask.ts";

export type TalkTarget =
  | { kind: "ai"; tool: AskTool; name: string; world: string }
  | { kind: "ozo"; name: "Ozo"; world: string }
  | { kind: "none"; name: string; world: string; why: string };

const NAMES: Record<AskTool, string> = { claude_code: "Claude", codex: "Codex", gemini: "Gemini", grok: "Grok" };
/** Each character (by its ship and art name) and the world it lives on. */
const CHARACTERS: Record<string, { name: string; world: string }> = {
  ozo: { name: "Ozo", world: OZO_WORLD },
  claude: { name: "Claude", world: "agent:claude" },
  codex: { name: "Codex", world: "moon:codex" },
  chatgpt: { name: "ChatGPT", world: "agent:chatgpt" },
  gemini: { name: "Gemini", world: "agent:gemini" },
  grok: { name: "Grok", world: "agent:grok" },
  qwen: { name: "Qwen", world: "agent:qwen" },
  meta: { name: "Meta", world: "agent:meta" },
  sys: { name: "Sys", world: "agent:sys" },
};
const NO_CHAT: Record<string, string> = {
  "agent:sys": "Sys keeps an eye on your systems and reports to Ozo. It isn't an AI you can chat with, so there's no chat here.",
  "agent:chatgpt": "ChatGPT isn't one of the AIs Mission Control sends questions to, so there's no chat here. Codex, on ChatGPT's moon, does answer.",
  "agent:qwen": "Qwen isn't set up to answer here: Mission Control has no way yet to run it with no tools, so there's no chat.",
  "agent:meta": "Meta isn't set up to answer here: Mission Control has no way yet to run it with no tools, so there's no chat.",
};

/**
 * Who answers for this world. `drawn` is the set of worlds in the current view: Codex is its own moon when that is drawn,
 * and is ChatGPT's world only when the moon isn't (the same rule the Ask ships use). Null for a world that is not a
 * character's (a system, a service): those are only shown, never talked to.
 */
export function talkTargetForWorld(world: string, drawn: ReadonlySet<string>): TalkTarget | null {
  if (world === OZO_WORLD) return { kind: "ozo", name: "Ozo", world };
  for (const [tool, ids] of Object.entries(ASK_WORLDS) as [AskTool, readonly string[]][]) {
    if (ids.find((id) => drawn.has(id)) === world) return { kind: "ai", tool, name: NAMES[tool], world };
  }
  const character = Object.values(CHARACTERS).find((c) => c.world === world);
  if (!character) return null;
  return { kind: "none", name: character.name, world, why: NO_CHAT[world] ?? `${character.name} isn't an AI you can chat with here.` };
}

/** Who answers for a character tapped in the scene (by its art name: "claude", "sys", ...). */
export function talkTargetForCharacter(character: string, drawn: ReadonlySet<string>): TalkTarget | null {
  const c = CHARACTERS[character];
  if (!c) return null;
  if (character === "codex") return { kind: "ai", tool: "codex", name: "Codex", world: drawn.has("moon:codex") ? "moon:codex" : "agent:chatgpt" };
  if (character === "chatgpt") return { kind: "none", name: "ChatGPT", world: c.world, why: NO_CHAT["agent:chatgpt"]! };
  return talkTargetForWorld(c.world, drawn);
}

/**
 * The hit test for a roaming character: the nearest one to the tap on screen, within a forgiving radius (at least
 * `minPx`, or a little more than the character's own drawn size), so a moving one is easy to catch on a phone.
 */
export function pickCharacter(points: readonly { character: string; x: number; y: number; sizePx: number }[], x: number, y: number, minPx = 36): string | null {
  let best: { character: string; d: number } | null = null;
  for (const p of points) {
    const d = Math.hypot(p.x - x, p.y - y);
    const reach = Math.max(minPx, p.sizePx * 0.75);
    if (d <= reach && (!best || d < best.d)) best = { character: p.character, d };
  }
  return best?.character ?? null;
}
