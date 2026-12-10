#!/usr/bin/env node
// Restore a Mission Control backup (.bak from the Backups page, /storage) into a NEW folder and prove it opens.
//
//   node scripts/restore-backup.mjs <backup.bak> <new-folder>
//
// The passphrase of an encrypted backup is typed at a hidden prompt, or read from the file named by
// MC_BACKUP_PASSPHRASE_FILE (which must be readable by its owner only). It is never accepted on the command line
// or as an environment value, so it does not end up in shell history, process lists or logs. Type it on the
// server itself; never paste it into an AI chat.
//
// Nothing existing is changed: the new folder must not exist yet. To use the restored copy, point MC_DATA_DIR
// (or the data volume) at it, as described in docs/BACKUP-AND-RESTORE.md.
import { readFileSync, statSync } from "node:fs";
import { RestoreError, restoreBackup } from "../src/lib/mission/resilience/restore.ts";
import { isEncrypted } from "../src/lib/mission/resilience/backup-crypto.ts";

const [file, target, extra] = process.argv.slice(2);
if (!file || !target || extra) {
  console.error("Usage: node scripts/restore-backup.mjs <backup.bak> <new-folder>");
  process.exit(2);
}
process.umask(0o077);

function passphraseFromFile(path) {
  const st = statSync(path);
  if (process.platform !== "win32" && (st.mode & 0o077) !== 0) {
    throw new RestoreError(`${path} can be read by other users. Run: chmod 600 ${path}`);
  }
  return readFileSync(path, "utf8").replace(/\r?\n$/, "");
}

function hiddenPrompt(question) {
  return new Promise((done, fail) => {
    const input = process.stdin;
    if (!input.isTTY) { fail(new RestoreError("No terminal to type the passphrase into. Use MC_BACKUP_PASSPHRASE_FILE instead.")); return; }
    process.stderr.write(question);
    input.setRawMode(true);
    input.resume();
    input.setEncoding("utf8");
    let typed = "";
    const finish = (value, error) => { input.setRawMode(false); input.pause(); input.removeListener("data", onData); process.stderr.write("\n"); if (error) fail(error); else done(value); };
    const onData = (chunk) => {
      for (const ch of chunk) {
        if (ch === "\r" || ch === "\n") return finish(typed);
        if (ch === "\u0003") return finish("", new RestoreError("Cancelled."));
        if (ch === "\u007f" || ch === "\b") typed = typed.slice(0, -1);
        else typed += ch;
      }
    };
    input.on("data", onData);
  });
}

try {
  let passphrase;
  if (isEncrypted(readFileSync(file))) {
    passphrase = process.env.MC_BACKUP_PASSPHRASE_FILE
      ? passphraseFromFile(process.env.MC_BACKUP_PASSPHRASE_FILE)
      : await hiddenPrompt("Backup passphrase (not shown): ");
  }
  const r = restoreBackup({ file, target, passphrase });
  console.log(`Restored ${r.encrypted ? "encrypted " : ""}backup into ${r.restoredTo}`);
  console.log(`SHA-256 of the backup file: ${r.sha256}`);
  console.log(`Integrity check: ok. Migrations: ${r.migrations.length} (latest ${r.migrations.at(-1) ?? "none"}).`);
  for (const [table, n] of Object.entries(r.counts)) console.log(`  ${table}: ${n === null ? "not in this backup" : n}`);
  console.log("Nothing else was changed.");
} catch (e) {
  console.error(`restore-backup: ${e instanceof RestoreError ? e.message : e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
}
