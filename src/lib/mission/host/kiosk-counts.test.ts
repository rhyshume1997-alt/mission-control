// FIXTURES, NOT LIVE DATA: an in-memory database with only the columns kioskCounts reads, filled with hand-written rows.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { kioskCounts } from "./kiosk-counts.ts";

const NOW = Date.UTC(2026, 11, 7, 12, 0, 0);
const DAY = 86_400_000;

test("kiosk counts are numbers only, and ignore archived chats and old finished missions", () => {
  const db = new DatabaseSync(":memory:");
  db.exec("create table ws_chats (id text, title text, archived integer, updated_at integer); create table ws_missions (id text, title text, objective text, state text, updated_at integer, finished_at integer)");
  const secret = ["private", "title", String(NOW)].join("-");
  db.prepare("insert into ws_chats values (?,?,?,?)").run("c1", secret, 0, NOW - 1000);
  db.prepare("insert into ws_chats values (?,?,?,?)").run("c2", "old", 0, NOW - 3 * DAY);
  db.prepare("insert into ws_chats values (?,?,?,?)").run("c3", "archived", 1, NOW - 1000);
  const m = db.prepare("insert into ws_missions values (?,?,?,?,?,?)");
  m.run("m1", secret, secret, "executing", NOW - 10, null);
  m.run("m2", "q", "q", "queued", NOW - 10, null);
  m.run("m3", "d", "d", "completed", NOW - 5, NOW - 1000);
  m.run("m4", "dold", "d", "completed", NOW - 3 * DAY, NOW - 3 * DAY);
  m.run("m5", "f", "f", "failed", NOW - 5, NOW - 2000);
  const counts = kioskCounts(db, NOW);
  assert.deepEqual(counts, { conversations: { total: 2, activeLast24h: 1 }, missions: { queued: 1, executing: 1, blocked: 0, failedLast24h: 1, completedLast24h: 1 } });
  assert.equal(JSON.stringify(counts).includes(secret), false);
  db.close();
});

test("missing workspace tables give null, not made-up zeros", () => {
  const db = new DatabaseSync(":memory:");
  assert.equal(kioskCounts(db, NOW), null);
  db.close();
});
