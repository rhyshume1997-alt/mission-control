import { useEffect, useState } from "react";
import { CHARACTER_BASE, parseManifest, type CharacterManifest } from "@/lib/mission/characters/manifest";

/** Fetches and validates the served manifest once per page load. A missing or invalid manifest is reported, not guessed. */
let pending: Promise<CharacterManifest> | null = null;
function load(): Promise<CharacterManifest> {
  pending ??= fetch(`${CHARACTER_BASE}manifest.json`, { credentials: "same-origin", cache: "no-cache" })
    .then((r) => { if (!r.ok) throw new Error(`manifest ${r.status}`); return r.json(); })
    .then(parseManifest)
    .catch((error: unknown) => { pending = null; throw error; });
  return pending;
}

export function useCharacterManifest(): { manifest: CharacterManifest | null; error: string } {
  const [state, setState] = useState<{ manifest: CharacterManifest | null; error: string }>({ manifest: null, error: "" });
  useEffect(() => {
    let alive = true;
    load().then((manifest) => { if (alive) setState({ manifest, error: "" }); }, (e: unknown) => { if (alive) setState({ manifest: null, error: (e as Error).message || "failed" }); });
    return () => { alive = false; };
  }, []);
  return state;
}

export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReduced(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  return reduced;
}
