/** Makes a reply fit to read aloud: no code, links, long tokens or markdown. Secret-shaped strings are never spoken. */
export const MAX_SPOKEN = 600;

export function speakable(input: string): string {
  let t = input.normalize("NFC");
  t = t.replace(/```[\s\S]*?```/g, " ").replace(/`[^`]*`/g, " ");
  t = t.replace(/\bhttps?:\/\/\S+/gi, " link ");
  t = t.replace(/\b[A-Za-z0-9+/_=-]{24,}\b/g, " "); // keys, hashes, tokens, base64
  t = t.replace(/[*_#>|~]+/g, " ").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1");
  t = Array.from(t, (ch) => (ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127 ? " " : ch)).join("").replace(/\s+/g, " ").trim();
  if (t.length > MAX_SPOKEN) {
    const cut = t.slice(0, MAX_SPOKEN);
    const stop = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("? "), cut.lastIndexOf("! "));
    t = stop > 200 ? cut.slice(0, stop + 1) : cut.replace(/\s+\S*$/, "") + "…";
  }
  return t;
}
