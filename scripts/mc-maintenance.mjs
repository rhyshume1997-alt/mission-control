#!/usr/bin/env node
/**
 * Offline SQLite maintenance. Does not start the web server.
 * Usage: node scripts/mc-maintenance.mjs backup [destination]
 */
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync, backup } from "node:sqlite";

const dataDir = process.env.MC_DATA_DIR || join(process.cwd(), "data");
const sourcePath = join(dataDir, "mission.sqlite");
const command = process.argv[2];

if (command !== "backup") {
  console.error("Usage: node scripts/mc-maintenance.mjs backup [destination.sqlite]");
  process.exit(1);
}

const destination =
  process.argv[3] || join(dataDir, "backups", `mission-control-${Date.now()}.sqlite`);
mkdirSync(dirname(destination), { recursive: true });
const db = new DatabaseSync(sourcePath, { readOnly: true });
try {
  const row = db.prepare("pragma integrity_check").get();
  if (!row || row.integrity_check !== "ok") {
    console.error("Refusing to back up a database that failed integrity_check.");
    process.exit(1);
  }
  await backup(db, destination);
  console.log(destination);
} finally {
  db.close();
}
