export type InventoryItem = { id: string; at: number; bytes: number; encrypted: boolean; verifiedAt: number | null; verifyOk: boolean | null; rehearsedAt: number | null; rehearsalOk: boolean | null };
export type PlanPolicy = { keep: number; maxAgeMs: number; verifyWithinMs: number; rehearseWithinMs: number; requireEncryption: boolean; maxBytes: number };
export const defaultPolicy: PlanPolicy = { keep: 10, maxAgeMs: 48 * 3_600_000, verifyWithinMs: 7 * 86_400_000, rehearseWithinMs: 30 * 86_400_000, requireEncryption: false, maxBytes: 256 * 1024 * 1024 };
export type Finding = { severity: "ok" | "info" | "attention" | "critical"; id: string; text: string };

/** What the backup situation is, and which backups retention would drop. Pure and advisory: it deletes nothing. */
export function planBackups(items: InventoryItem[], now: number, policy: PlanPolicy = defaultPolicy): { findings: Finding[]; prune: string[]; totalBytes: number } {
  const sorted = [...items].sort((a, b) => b.at - a.at);
  const findings: Finding[] = [];
  const add = (severity: Finding["severity"], id: string, text: string) => findings.push({ severity, id, text });
  const good = sorted.filter((b) => b.verifyOk === true);
  if (sorted.length === 0) add("critical", "none", "No backup has been taken.");
  else if (now - sorted[0]!.at > policy.maxAgeMs) add("attention", "stale", `The newest backup is ${Math.floor((now - sorted[0]!.at) / 3_600_000)} hours old.`);
  if (sorted.length && good.length === 0) add("attention", "unverified", "No backup has passed verification.");
  else if (good.length && now - Math.max(...good.map((b) => b.verifiedAt ?? 0)) > policy.verifyWithinMs) add("info", "verify-old", "The last successful verification is more than 7 days old.");
  const rehearsed = sorted.filter((b) => b.rehearsalOk === true);
  if (sorted.length && rehearsed.length === 0) add("attention", "no-rehearsal", "A restore has never been rehearsed. An untested backup is not a recovery plan.");
  else if (rehearsed.length && now - Math.max(...rehearsed.map((b) => b.rehearsedAt ?? 0)) > policy.rehearseWithinMs) add("info", "rehearsal-old", "The last successful restore rehearsal is more than 30 days old.");
  if (sorted.some((b) => b.verifyOk === false || b.rehearsalOk === false)) add("critical", "failed", "At least one backup failed verification or rehearsal.");
  if (policy.requireEncryption && sorted.some((b) => !b.encrypted)) add("attention", "unencrypted", "Some backups are not encrypted and the policy requires it.");
  else if (sorted.length && sorted.every((b) => !b.encrypted)) add("info", "unencrypted", "No backup is encrypted. Copy them only to encrypted storage.");
  const totalBytes = sorted.reduce((n, b) => n + b.bytes, 0);
  // Retention keeps the newest N, always keeping the newest verified backup even if older.
  const keep = new Set(sorted.slice(0, policy.keep).map((b) => b.id));
  if (good[0]) keep.add(good[0].id);
  const prune = sorted.filter((b) => !keep.has(b.id)).map((b) => b.id);
  if (findings.length === 0) add("ok", "healthy", "Backups are recent, verified and rehearsed.");
  return { findings, prune, totalBytes };
}
