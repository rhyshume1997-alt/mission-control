import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createImportStore } from "./workspace-imports.ts";
import { importMigration } from "./workspace-import-migration.ts";

function setup() {
  const db = new DatabaseSync(":memory:");
  db.exec("create table users (id text primary key)");
  db.exec("insert into users values ('owner-a'), ('owner-b')");
  db.exec(importMigration.sql);
  return { db, imports: createImportStore(db, () => 1_000) };
}
// FIXTURE conversation; invented text.
const conv = (id: string, text: string) => ({ externalId: id, title: `FIXTURE ${id}`, createdAt: 5, messages: [{ role: "user" as const, text, at: null }, { role: "assistant" as const, text: "Noted.", at: null }] });

test("imports are searchable, updated in place on re-import, and private to their owner", () => {
  const { imports } = setup();
  assert.deepEqual(imports.add("owner-a", "claude", [conv("c1", "the quokka pricing experiment"), conv("c2", "something else")]), { added: 2, updated: 0 });
  assert.deepEqual(imports.add("owner-a", "claude", [conv("c1", "the quokka pricing experiment, revised")]), { added: 0, updated: 1 });
  const hits = imports.search("owner-a", "quokka pricing");
  assert.equal(hits.length, 1, "re-import does not duplicate the conversation or its index entry");
  assert.match(imports.get("owner-a", hits[0]!.id)!.transcript, /You: the quokka pricing experiment, revised/);
  assert.deepEqual(imports.search("owner-b", "quokka"), [], "another account sees nothing");
  assert.equal(imports.get("owner-b", hits[0]!.id), null);
  assert.deepEqual(imports.summary("owner-a"), [{ source: "claude", conversations: 2, messages: 4, lastImport: 1000 }]);
});

test("deleting a source removes its conversations and their index", () => {
  const { db, imports } = setup();
  imports.add("owner-a", "chatgpt", [conv("g1", "the quokka plan")]);
  imports.add("owner-a", "claude", [conv("c1", "the quokka plan")]);
  assert.equal(imports.removeSource("owner-a", "chatgpt"), 1);
  assert.deepEqual(imports.search("owner-a", "quokka").map((h) => h.source), ["claude"]);
  assert.equal((db.prepare("select count(*) n from ws_imported_fts").get() as { n: number }).n, 1);
});

test("key-shaped text never reaches the database", () => {
  const { db, imports } = setup();
  const key = ["sk", "proj", "FIXTUREFIXTUREFIXTURE99"].join("-");
  imports.add("owner-a", "chatgpt", [conv("g1", `use ${key} for this`)]);
  const stored = (db.prepare("select transcript from ws_imported").get() as { transcript: string }).transcript;
  assert.doesNotMatch(stored, /FIXTUREFIXTURE/);
  assert.match(stored, /\[removed: looked like a key\]/);
});
