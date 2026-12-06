import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { ftsQuery } from "../workspace/core.ts";
import { redactSecrets, transcript, type ImportedConversation, type ImportSource } from "../workspace/imports.ts";

export type ImportHit = { id: string; source: ImportSource; title: string; createdAt: number | null; snippet: string; rank: number };
type Row = Record<string, unknown>;

/**
 * The owner's imported Claude and ChatGPT conversations. Stored on this server only, searchable here, and offered to
 * local models only (see gatherContext). Re-importing the same export updates conversations instead of duplicating them.
 */
export function createImportStore(db: DatabaseSync, clock: () => number = Date.now) {
  const removeIndex = (id: string) => db.prepare("delete from ws_imported_fts where ref = ?").run(id);
  return {
    add(owner: string, source: ImportSource, conversations: ImportedConversation[]): { added: number; updated: number } {
      let added = 0;
      let updated = 0;
      db.exec("begin");
      try {
        for (const c of conversations) {
          const text = redactSecrets(transcript(c));
          const title = redactSecrets(c.title);
          const old = db.prepare("select id from ws_imported where owner = ? and source = ? and external_id = ?").get(owner, source, c.externalId) as Row | undefined;
          const id = old ? String(old.id) : randomUUID();
          if (old) {
            db.prepare("update ws_imported set title = ?, created_at = ?, imported_at = ?, message_count = ?, transcript = ? where id = ?").run(title, c.createdAt, clock(), c.messages.length, text, id);
            removeIndex(id);
            updated++;
          } else {
            db.prepare("insert into ws_imported (id, owner, source, external_id, title, created_at, imported_at, message_count, transcript) values (?,?,?,?,?,?,?,?,?)").run(id, owner, source, c.externalId, title, c.createdAt, clock(), c.messages.length, text);
            added++;
          }
          db.prepare("insert into ws_imported_fts (content, ref) values (?, ?)").run(`${title}\n\n${text}`, id);
        }
        db.exec("commit");
      } catch (e) { db.exec("rollback"); throw e; }
      return { added, updated };
    },

    summary(owner: string): { source: ImportSource; conversations: number; messages: number; lastImport: number | null }[] {
      return (db.prepare("select source, count(*) n, sum(message_count) m, max(imported_at) last from ws_imported where owner = ? group by source order by source").all(owner) as Row[])
        .map((r) => ({ source: String(r.source) as ImportSource, conversations: Number(r.n), messages: Number(r.m ?? 0), lastImport: r.last == null ? null : Number(r.last) }));
    },

    search(owner: string, text: string, limit = 20): ImportHit[] {
      const q = ftsQuery(text);
      if (!q) return [];
      const rows = db.prepare(`
        select i.id, i.source, i.title, i.created_at, snippet(ws_imported_fts, 0, '[', ']', ' … ', 24) as snip, bm25(ws_imported_fts) as rank
        from ws_imported_fts f join ws_imported i on i.id = f.ref
        where ws_imported_fts match ? and i.owner = ? order by rank limit ?`).all(q, owner, limit) as Row[];
      return rows.map((r) => ({ id: String(r.id), source: String(r.source) as ImportSource, title: String(r.title), createdAt: r.created_at == null ? null : Number(r.created_at), snippet: String(r.snip), rank: Number(r.rank) }));
    },

    get(owner: string, id: string): { id: string; source: ImportSource; title: string; createdAt: number | null; transcript: string } | null {
      const r = db.prepare("select id, source, title, created_at, transcript from ws_imported where owner = ? and id = ?").get(owner, id) as Row | undefined;
      return r ? { id: String(r.id), source: String(r.source) as ImportSource, title: String(r.title), createdAt: r.created_at == null ? null : Number(r.created_at), transcript: String(r.transcript) } : null;
    },

    /** Deletes everything imported from one source. Returns how many conversations went. */
    removeSource(owner: string, source: ImportSource): number {
      const ids = (db.prepare("select id from ws_imported where owner = ? and source = ?").all(owner, source) as Row[]).map((r) => String(r.id));
      db.exec("begin");
      try {
        for (const id of ids) removeIndex(id);
        db.prepare("delete from ws_imported where owner = ? and source = ?").run(owner, source);
        db.exec("commit");
      } catch (e) { db.exec("rollback"); throw e; }
      return ids.length;
    },
  };
}
export type ImportStore = ReturnType<typeof createImportStore>;
