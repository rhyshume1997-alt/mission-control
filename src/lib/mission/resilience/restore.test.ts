import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, it } from "node:test";
import { encryptBackup } from "./backup-crypto.ts";
import { RestoreError, restoreBackup } from "./restore.ts";

const dir = mkdtempSync(join(tmpdir(), "mc-restore-test-"));
after(() => rmSync(dir, { recursive: true, force: true }));

function fixtureDatabase(): Buffer {
  const file = join(dir, `src-${Math.random().toString(36).slice(2)}.sqlite`);
  const db = new DatabaseSync(file);
  db.exec("create table schema_migrations (name text primary key); insert into schema_migrations values ('0001_init.sql');");
  db.exec("create table users (id text); insert into users values ('u1');");
  db.exec("create table ws_messages (id text); insert into ws_messages values ('m1'), ('m2');");
  db.close();
  return readFileSync(file);
}

// A test passphrase assembled at run time; not a real secret.
const pass = ["restore", "rehearsal", String(Date.now())].join("-");

it("an encrypted backup restores into a new folder, opens, and reports what it holds", () => {
  const file = join(dir, "enc.bak");
  writeFileSync(file, encryptBackup(fixtureDatabase(), pass));
  const r = restoreBackup({ file, target: join(dir, "restored-1"), passphrase: pass });
  assert.equal(r.encrypted, true);
  assert.deepEqual(r.migrations, ["0001_init.sql"]);
  assert.equal(r.counts.users, 1);
  assert.equal(r.counts.ws_messages, 2);
  assert.equal(r.counts.ws_chats, null, "a table the backup does not have is reported as missing, not zero");
});

it("a wrong passphrase writes nothing, and an existing folder is never overwritten", () => {
  const file = join(dir, "enc2.bak");
  writeFileSync(file, encryptBackup(fixtureDatabase(), pass));
  assert.throws(() => restoreBackup({ file, target: join(dir, "restored-2"), passphrase: pass + "x" }), RestoreError);
  assert.throws(() => restoreBackup({ file, target: join(dir, "restored-2") }), /needs its passphrase/);
  assert.throws(() => restoreBackup({ file, target: dir, passphrase: pass }), /already exists/);
  const notDb = join(dir, "plain.bak");
  writeFileSync(notDb, "not a database");
  assert.throws(() => restoreBackup({ file: notDb, target: join(dir, "restored-3") }), /not a Mission Control database/);
});
