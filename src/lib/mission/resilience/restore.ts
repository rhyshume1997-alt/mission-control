import { closeSync, existsSync, mkdirSync, openSync, readFileSync, writeSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { CryptoError, decryptBackup, isEncrypted, sha256Hex } from "./backup-crypto.ts";

export type RestoreReport = {
  file: string;
  sha256: string;
  encrypted: boolean;
  restoredTo: string;
  migrations: string[];
  counts: Record<string, number | null>;
};

export class RestoreError extends Error {}

/** Tables counted after a restore so the owner can compare them with the live server. Missing tables count as null. */
const counted = ["users", "ws_chats", "ws_messages", "ws_memories", "ws_imported", "ws_executions", "agent_tasks"];

/**
 * Restores a Mission Control backup into a NEW directory and proves the copy opens. It never writes anywhere else:
 * the target must not exist yet, so a live data directory can never be overwritten. The passphrase is passed in by
 * the caller (read from a prompt or an owner-only file), never taken from the command line.
 */
export function restoreBackup(input: { file: string; target: string; passphrase?: string }): RestoreReport {
  const file = resolve(input.file);
  const target = resolve(input.target);
  if (!existsSync(file)) throw new RestoreError("The backup file does not exist.");
  if (existsSync(target)) throw new RestoreError("The target folder already exists. Choose a new folder; nothing is ever overwritten.");
  const blob = readFileSync(file);
  const encrypted = isEncrypted(blob);
  let plain: Buffer;
  if (encrypted) {
    if (!input.passphrase) throw new RestoreError("This backup is encrypted and needs its passphrase.");
    try { plain = decryptBackup(blob, input.passphrase); } catch (e) {
      throw new RestoreError(e instanceof CryptoError ? "Wrong passphrase, or the file is damaged. Nothing was written." : "The backup could not be read.");
    }
  } else plain = blob;
  if (plain.subarray(0, 16).toString() !== "SQLite format 3\0") throw new RestoreError("The backup is not a Mission Control database. Nothing was written.");

  mkdirSync(target, { recursive: true, mode: 0o700 });
  const dbFile = join(target, "mission.sqlite");
  const fd = openSync(dbFile, "wx", 0o600);
  try { writeSync(fd, plain); } finally { closeSync(fd); }

  const copy = new DatabaseSync(dbFile, { readOnly: true });
  try {
    const check = copy.prepare("pragma integrity_check").all().map((r) => String(r.integrity_check));
    if (check.length !== 1 || check[0] !== "ok") throw new RestoreError(`The restored copy failed its integrity check: ${check[0]?.slice(0, 80)}`);
    const migrations = copy.prepare("select name from schema_migrations order by name").all().map((r) => String(r.name));
    const tables = new Set(copy.prepare("select name from sqlite_master where type='table'").all().map((r) => String(r.name)));
    const counts: Record<string, number | null> = {};
    for (const t of counted) counts[t] = tables.has(t) ? Number(copy.prepare(`select count(*) as n from ${t}`).get()?.n) : null;
    return { file, sha256: sha256Hex(blob), encrypted, restoredTo: dbFile, migrations, counts };
  } finally { copy.close(); }
}
