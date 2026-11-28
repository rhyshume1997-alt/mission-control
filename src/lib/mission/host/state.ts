import type { DatabaseSync } from "node:sqlite";
import { defaultDocument, sanitizeDocument, type MissionDocument } from "../snapshot.ts";

type StateRow = { revision: number; document: string; updated_at: number };

export function readState(db: DatabaseSync): { revision: number; document: MissionDocument; updatedAt: number } {
  const row = db.prepare("select revision, document, updated_at from app_state where id = 1").get() as
    | StateRow
    | undefined;
  if (!row) return { revision: 0, document: defaultDocument(), updatedAt: 0 };
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(row.document);
  } catch {
    parsed = null;
  }
  return { revision: row.revision, document: sanitizeDocument(parsed), updatedAt: row.updated_at };
}

export function writeState(
  db: DatabaseSync,
  baseRevision: number,
  document: MissionDocument,
): { ok: true; revision: number } | { ok: false; conflict: true; revision: number; document: MissionDocument } {
  const current = readState(db);
  if (current.revision !== baseRevision) {
    return { ok: false, conflict: true, revision: current.revision, document: current.document };
  }
  const next = current.revision + 1;
  const payload = JSON.stringify(document);
  const now = Date.now();
  if (current.revision === 0 && current.updatedAt === 0) {
    db.prepare("insert into app_state (id, revision, document, updated_at) values (1, ?, ?, ?)").run(
      next,
      payload,
      now,
    );
  } else {
    db.prepare("update app_state set revision = ?, document = ?, updated_at = ? where id = 1").run(
      next,
      payload,
      now,
    );
  }
  return { ok: true, revision: next };
}
