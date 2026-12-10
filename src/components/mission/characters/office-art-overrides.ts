import { useEffect, useState } from "react";
import { z } from "zod";

/**
 * Optional finished artwork. /office/art.json maps a piece id (or "room") to an image under /office/. Anything missing,
 * malformed or outside /office/ is ignored and the built-in provisional piece is drawn instead.
 */
const pieceIds = ["room", "ozo", "claude", "chatgpt", "gemini", "qwen", "meta", "grok", "sys", "collab", "approvals", "lounge"] as const;
const entry = z.object({ src: z.string().regex(/^\/office\/[a-z0-9][a-z0-9/_.-]{0,120}\.(png|webp|svg)$/).refine((s) => !s.includes("..")) });
const schema = z.partialRecord(z.enum(pieceIds), entry);
export type ArtOverrides = z.infer<typeof schema>;

export function parseArtOverrides(raw: unknown): ArtOverrides {
  const parsed = schema.safeParse(raw);
  return parsed.success ? parsed.data : {};
}

export function useArtOverrides(): ArtOverrides {
  const [art, setArt] = useState<ArtOverrides>({});
  useEffect(() => {
    let alive = true;
    fetch("/office/art.json", { cache: "no-cache" })
      .then((r) => (r.ok ? r.json() : {}))
      .then((json) => { if (alive) setArt(parseArtOverrides(json)); })
      .catch(() => undefined);
    return () => { alive = false; };
  }, []);
  return art;
}
