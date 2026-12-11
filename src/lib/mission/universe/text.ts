/**
 * Keeps each sentence once across several pieces of text, in order. The detail panel shows a world's reason, its summary and
 * its activity plan, and the backend often words the same fact in more than one of them. Returns an array the same length as
 * the input, with a dropped piece as an empty string. No HTTP, no browser code.
 */
export function dedupeSentences(texts: readonly (string | null | undefined)[]): string[] {
  const seen = new Set<string>();
  return texts.map((text) => {
    if (!text) return "";
    const kept: string[] = [];
    for (const sentence of text.match(/[^.!?]+[.!?]*\s*/g) ?? [text]) {
      const key = sentence.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      kept.push(sentence.trim());
    }
    return kept.join(" ");
  });
}
