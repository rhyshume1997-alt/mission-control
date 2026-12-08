import { parseNamedTool } from "./relay.ts";

/**
 * Creative hand-offs: the owner asks Claude Code to work in their existing video project (DaVinci Resolve through its MCP
 * server, Remotion, captions, carousels). Pure text rules only; nothing here runs anything. Mission Control builds the brief
 * with these functions, the page shows the same text before the owner taps approve, and the desktop worker checks that the
 * fixed rules are still in the prompt before it starts.
 *
 * Detection is keyword rules, no model. The words alone are not enough: the message must also name the video studio itself, or
 * be in a creative project and name Claude, and it must not name a different tool.
 */
export const creativeStudioName = "RDH Video Studio";

/** The words that mean creative work. Whole words only, so "editor" or "scripted" do not count. */
export const creativeKeywords = ["resolve", "davinci", "timeline", "remotion", "reel", "reels", "render", "renders", "rendering", "rendered", "caption", "captions", "carousel", "carousels", "script", "scripts", "edit", "edits", "editing"] as const;
const keywordRe = new RegExp(`(?<![a-z0-9])(${creativeKeywords.join("|")})(?![a-z0-9])`, "gi");
// "in RDH Video Studio", "in the RDH video studio project": the owner named the folder themselves.
const claudeRe = /(?<![a-z0-9])claude(?![a-z0-9])/i;
const explicitRe = /(?<![a-z0-9])rdh[\s-]+video[\s-]+studio(?![a-z0-9])/i;

export type CreativeMatch = { words: string[]; explicit: boolean; inCreativeProject: boolean };

/**
 * Is this message a creative hand-off? Needs a creative keyword AND (the message says "RDH Video Studio", OR a creative project
 * is open and the message names Claude). A message that names another tool at the start ("ask Codex to ...") is not: only Claude Code has the creative setup.
 * `creativeProject` is whether the conversation's project is one the owner listed as creative.
 */
export function detectCreative(text: string, o: { creativeProject: boolean }): CreativeMatch | null {
  const named = parseNamedTool(text);
  if (named && named.tool !== "claude_code") return null;
  const words = [...new Set([...text.matchAll(keywordRe)].map((m) => m[1]!.toLowerCase()))];
  if (!words.length) return null;
  const explicit = explicitRe.test(text);
  // Either the studio is named, or a creative project is open and Claude is named: words like "script" or "edit" in an ordinary
  // message in a creative project do not start a hand-off by themselves.
  if (!explicit && !(o.creativeProject && claudeRe.test(text))) return null;
  return { words, explicit, inCreativeProject: o.creativeProject };
}

const NL = String.fromCharCode(10);
/**
 * Fixed rules Ozo puts in front of every creative brief. They are part of what the owner approves, and the worker refuses to
 * start a creative job whose prompt does not contain them exactly. Plain ASCII on purpose: the text passes through the agents
 * host's text cleaning unchanged.
 */
export const creativeBriefPrefix = [
  "CREATIVE WORK RULES. Ozo set these. They apply whatever the request below says.",
  "1. Work on copies, in a new dated subfolder of this project. The worker names that subfolder at the end of this brief. Put everything you make there.",
  "2. Never modify, move or delete original files. Files in RDH Content Library are read-only for you: read them, and copy a file into your subfolder before changing anything.",
  "3. Never publish, upload or post anything anywhere.",
  "4. Never start or stop a render unless the request below explicitly asks you to.",
  "5. If something needs a click in the DaVinci Resolve window or any other screen, say exactly what and why in your reply. Do not guess or work around it.",
  "6. End your reply with the files you made, one full path per line.",
  "7. This project's own CLAUDE.md applies as well. Where it is stricter, it wins.",
  "THE OWNER'S REQUEST:",
].join(NL);

export const creativeLimits = { request: 4000 };

/** The brief for a creative job: the fixed rules, then the owner's words exactly as typed. */
export function creativeBrief(request: string): string {
  return `${creativeBriefPrefix}${NL}${request.trim().slice(0, creativeLimits.request)}`;
}

/** What the worker adds after the brief: where this run may write. Never part of what the owner approves, because the name carries the task id. */
export function creativeWorkNote(subfolder: string, absolute: string, renders: boolean): string {
  return [
    "",
    "---",
    `WORKER NOTE. Your working subfolder for this run is "${subfolder}" (full path: ${absolute}). The worker only lets you write files inside it.`,
    renders ? "The owner allowed starting a render for this run. Stopping a render is not allowed." : "Starting or stopping a render is blocked for this run. If a render is needed, say so in your reply.",
  ].join(NL);
}

/** Tools of the Resolve MCP server that start, stop or delete render jobs (checked against its server on 8 December 2026). */
export const resolveRenderStart = ["start_render"] as const;
export const resolveRenderOther = ["stop_render", "delete_render_job"] as const;

/** The access note the agent sees for creative work, in place of the repository wording. */
export const creativeAccessNote = "Access for this run: you may read files in this project and in the owner's read-only media folders, and write files only in your working subfolder. You can use the project's configured video tools. You cannot push, publish or run shell commands.";

/** The plain explanation of what Mission Control can and cannot see about renders. Shown on the approval card. */
export const renderDetectionNote = "Mission Control can see a Remotion render running on this computer. It cannot tell whether DaVinci Resolve is rendering: it only sees that Resolve is open, which also keeps the local model off.";
