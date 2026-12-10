/**
 * Manual hand-overs to Muse and to ChatGPT image. Mission Control cannot drive either (no official way to give them work,
 * and their terms do not allow automated use), so it prepares a prompt for the owner to copy across and the owner brings the
 * result back. Pure text and byte rules only. Nothing here contacts anything.
 */
export const manualTargets = {
  muse: { label: "Muse (manual)", url: "https://muse.ai/", character: "meta", kind: "text" },
  chatgpt_image: { label: "ChatGPT image (manual)", url: "https://chatgpt.com/", character: "chatgpt", kind: "image" },
} as const;
export type ManualTarget = keyof typeof manualTargets;
export const manualLimits = { task: 4000, text: 20_000, imageBytes: 3 * 1024 * 1024, imageName: 80 };
export const manualNote = "Mission Control did not run this. There was no API call and no cost. You carried it across yourself.";

const WS = "[ \t\r\n]";
const musePattern = new RegExp(`^${WS}*(?:please${WS}+)?(?:get|ask|have)${WS}+muse${WS}+(?:to${WS}+)?([^]+)$`, "i");
const imagePattern = new RegExp(`^${WS}*(?:please${WS}+)?(?:make|create|generate|draw|get me)${WS}+(?:me${WS}+)?(?:an?${WS}+)?(?:image|picture|illustration|photo|logo)${WS}+(?:of${WS}+)?([^]+)$`, "i");

/** "Get Muse to write …" or "Make an image of …". A plain pattern match, no model. */
export function parseManual(text: string): { target: ManualTarget; task: string } | null {
  const m = musePattern.exec(text);
  if (m) return { target: "muse", task: m[1]!.trim() };
  const i = imagePattern.exec(text);
  if (i) return { target: "chatgpt_image", task: i[1]!.trim() };
  return null;
}

/** The prompt to copy. It carries the project's name and instructions, briefly, and nothing else from Mission Control. */
export function manualPrompt(i: { target: ManualTarget; task: string; project: string | null; instructions: string }): string {
  const lines: string[] = [];
  if (i.project) lines.push(`Project: ${i.project}`);
  const ins = i.instructions.replace(/\s+/g, " ").trim();
  if (ins) lines.push(`Project notes: ${ins.length > 600 ? `${ins.slice(0, 599)}…` : ins}`);
  if (lines.length) lines.push("");
  lines.push(manualTargets[i.target].kind === "image" ? `Make an image of ${i.task}` : i.task);
  if (manualTargets[i.target].kind === "text") lines.push("", "Please answer in Markdown and say plainly where you are unsure.");
  return lines.join(String.fromCharCode(10));
}

/** The image type from its first bytes, never from the name or the type the browser claims. Images only. */
export function imageKind(b: Uint8Array): "image/png" | "image/jpeg" | "image/webp" | null {
  const at = (o: number, s: string) => s.split("").every((c, k) => b[o + k] === c.charCodeAt(0));
  if (b.length > 8 && b[0] === 0x89 && at(1, "PNG") && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) return "image/png";
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length > 12 && at(0, "RIFF") && at(8, "WEBP")) return "image/webp";
  return null;
}
export const cleanFileName = (n: string) => n.replace(/[^A-Za-z0-9._ -]+/g, "").replace(/^\.+/, "").trim().slice(0, manualLimits.imageName) || "image";
