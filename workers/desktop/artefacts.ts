import { createHash } from "node:crypto";
import { createReadStream, lstatSync, readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { mimeFor, safeArtefactPath, workerLimits, type Artefact } from "../../src/lib/mission/workers/protocol.ts";

/**
 * Artefact metadata for the files a job left in its `out` folder, and only there. Links and junctions are skipped (never
 * followed), unsafe names are skipped, and the count and size limits apply. Content stays on the desktop; Mission Control
 * receives the path, size, hash and type.
 */
export async function collectArtefacts(outDir: string): Promise<{ artefacts: Artefact[]; skipped: string[] }> {
  const artefacts: Artefact[] = [];
  const skipped: string[] = [];
  const walk = async (dir: string, depth: number) => {
    if (depth > 6) { skipped.push(`${relative(outDir, dir)} (too deep)`); return; }
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = join(dir, entry.name);
      const rel = relative(outDir, full).split(sep).join("/");
      const stat = lstatSync(full);
      if (stat.isSymbolicLink()) { skipped.push(`${rel} (link)`); continue; }
      if (stat.isDirectory()) { await walk(full, depth + 1); continue; }
      if (!stat.isFile()) { skipped.push(`${rel} (not a file)`); continue; }
      const path = safeArtefactPath(`out/${rel}`);
      if (!path) { skipped.push(`${rel} (unsafe name)`); continue; }
      if (stat.size > workerLimits.artefactBytes) { skipped.push(`${rel} (too large)`); continue; }
      if (artefacts.length >= workerLimits.artefacts) { skipped.push(`${rel} (too many files)`); continue; }
      const hash = createHash("sha256");
      for await (const chunk of createReadStream(full)) hash.update(chunk as Buffer);
      artefacts.push({ path, sha256: hash.digest("hex"), bytes: stat.size, mime: mimeFor(path) });
    }
  };
  await walk(outDir, 0);
  return { artefacts, skipped };
}
