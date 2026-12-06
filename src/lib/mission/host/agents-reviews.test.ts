import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createReviewStore, type Spawn } from "./agents-reviews.ts";
import { reviewMigration } from "./review-migration.ts";

function setup(maxRevisions: number) {
  const db = new DatabaseSync(":memory:");
  db.exec("create table audit_log (id integer primary key, at integer not null, actor text not null, action text not null, detail text not null)");
  db.exec(reviewMigration.sql);
  const reviews = createReviewStore(db, () => Date.UTC(2026, 11, 6, 18, 45));
  const spawned: { input: string; kind: string }[] = [];
  const spawn: Spawn = (_chain, next) => { spawned.push({ input: next.input, kind: next.kind }); return `t-next-${spawned.length}`; };
  const id = reviews.open("t-root", { providerId: "worker-grok", modelId: "default" }, { reviewer: { providerId: "worker-codex", modelId: "default" }, maxRevisions, criteria: "" }, "Find two sources.", "owner@example.test");
  return { db, reviews, spawned, spawn, id };
}

test("an owner's note during the run reaches the next step's brief", () => {
  const { db, reviews, spawned, spawn } = setup(1);
  assert.deepEqual(reviews.addNote("t-root", "Only use sources from 2026.", "owner@example.test"), { next: "review" });
  reviews.afterComplete("t-root", "FIXTURE: the work.", spawn);
  assert.equal(spawned.length, 1);
  assert.match(spawned[0]!.input, /Owner's note, added during the run \(18:45 UTC\):\nOnly use sources from 2026\./);
  const chain = reviews.forTask("t-root")!;
  assert.equal(chain.history.find((h) => h.step === "owner_note")?.detail, "Only use sources from 2026.");
  assert.equal((db.prepare("select count(*) n from audit_log where action = 'Note added to a running chain'").get() as { n: number }).n, 1);
});

test("a note is refused when no agent step would read it", () => {
  const { reviews, spawn } = setup(0);
  reviews.afterComplete("t-root", "FIXTURE: the work.", spawn);
  // In review with no revisions left: the reviewer's verdict ends the chain, so nobody would read a note.
  assert.throws(() => reviews.addNote("t-root", "Too late for this.", "owner@example.test"), /no_agent_step_left/);
});

test("a note on a finished chain is refused", () => {
  const { reviews, spawn } = setup(1);
  reviews.afterComplete("t-root", "FIXTURE: the work.", spawn);
  reviews.afterComplete("t-next-1", 'FIXTURE review.\n```json\n{"verdict":"approve","findings":[]}\n```', spawn);
  assert.throws(() => reviews.addNote("t-root", "After the end.", "owner@example.test"), /chain_not_running/);
});
