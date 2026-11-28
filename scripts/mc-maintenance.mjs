#!/usr/bin/env node
import { linkSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync, backup } from "node:sqlite";

if (process.argv[2] !== "backup") {
  console.error("Usage: node scripts/mc-maintenance.mjs backup [destination.sqlite]");
  process.exit(1);
}

process.umask(0o077);
const dataDir = process.env.MC_DATA_DIR || join(process.cwd(), "data");
const destination = process.argv[3] || join(dataDir, "backups", `mission-control-${Date.now()}.sqlite`);
const db = new DatabaseSync(join(dataDir, "mission.sqlite"), { readOnly: true });
let staging;
try {
  mkdirSync(dirname(destination), { recursive: true, mode: 0o700 });
  staging = mkdtempSync(join(dirname(destination), ".backup-"));
  const snapshot = join(staging, "mission.sqlite");
  await backup(db, snapshot);
  const probe = new DatabaseSync(snapshot, { readOnly: true });
  try {
    const rows = probe.prepare("pragma integrity_check").all();
    if (rows.length !== 1 || rows[0]?.integrity_check !== "ok") {
      throw new Error("Backup failed integrity check");
    }
  } finally {
    probe.close();
  }
  linkSync(snapshot, destination);
  console.log(destination);
} finally {
  db.close();
  if (staging) rmSync(staging, { recursive: true, force: true });
}
