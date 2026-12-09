// FIXTURES, NOT LIVE DATA: every reading below is written by hand.
import assert from "node:assert/strict";
import { test } from "node:test";
import { CLEAR_AFTER_MS, HOURLY_CAP, REMIND_AFTER_MS, SILENT_AFTER_MS, decide, healthConditions, subjectOf, tracksFromInbox, type HealthCondition, type HealthFacts, type Track } from "./health-watch.ts";

const T0 = Date.UTC(2026, 11, 10, 2, 0, 0);
const GB = 1_000_000_000;
const facts = (patch: Partial<HealthFacts> = {}): HealthFacts => ({ now: T0, dataDisk: { level: "ok", freeBytes: 50 * GB, totalBytes: 100 * GB }, storageBudget: "ok", lenovo: null, ...patch });
const lenovo = (patch: Partial<NonNullable<HealthFacts["lenovo"]>> = {}): HealthFacts["lenovo"] => ({ lastHeartbeatAt: T0 - 30_000, online: true, storage: [], docker: [], ...patch });

test("a healthy reading, or one that could not be read, raises nothing", () => {
  assert.deepEqual(healthConditions(facts()), []);
  assert.deepEqual(healthConditions(facts({ dataDisk: null, storageBudget: null, lenovo: null })), []);
  assert.deepEqual(healthConditions(facts({ dataDisk: { level: "unknown", freeBytes: null, totalBytes: null } })), []);
  assert.deepEqual(healthConditions(facts({ lenovo: lenovo({ storage: null, docker: null }) })), []);
});

test("Mission Control's own disk and storage budget", () => {
  const c = healthConditions(facts({ dataDisk: { level: "critical", freeBytes: 2 * GB, totalBytes: 100 * GB }, storageBudget: "blocked" }));
  assert.deepEqual(c.map((x) => [x.subject, x.severity]), [["health.data-disk", "critical"], ["health.storage-budget", "critical"]]);
  assert.match(c[0]!.message, /2\.0 GB free/);
  assert.equal(healthConditions(facts({ storageBudget: "warning" }))[0]!.severity, "warning");
});

test("the Lenovo's disks: warning from 90%, critical from 97%, one subject per mount", () => {
  const c = healthConditions(facts({ lenovo: lenovo({ storage: [
    { mount: "/", usedBytes: 91 * GB, totalBytes: 100 * GB },
    { mount: "/mnt/media", usedBytes: 98 * GB, totalBytes: 100 * GB },
    { mount: "/boot", usedBytes: 10 * GB, totalBytes: 100 * GB },
    { mount: "/odd", usedBytes: null, totalBytes: 100 * GB },
  ] }) }));
  assert.deepEqual(c.map((x) => [x.subject, x.severity]), [["health.lenovo-disk.root", "warning"], ["health.lenovo-disk.mnt_media", "critical"]]);
  assert.equal(c[0]!.title, "The Lenovo's main disk is 91% full");
  assert.equal(c[1]!.title, "The Lenovo's disk at /mnt/media is 98% full");
});

test("a silent Lenovo is a problem only after 15 minutes, and only if it ever reported", () => {
  assert.deepEqual(healthConditions(facts({ lenovo: lenovo({ online: false, lastHeartbeatAt: T0 - SILENT_AFTER_MS + 60_000 }) })), []);
  assert.deepEqual(healthConditions(facts({ lenovo: lenovo({ online: false, lastHeartbeatAt: null }) })), []);
  const c = healthConditions(facts({ lenovo: lenovo({ online: false, lastHeartbeatAt: T0 - 3 * 3_600_000, storage: [{ mount: "/", usedBytes: 99 * GB, totalBytes: 100 * GB }] }) }));
  assert.deepEqual(c.map((x) => x.subject), ["health.lenovo-silent"], "an old disk reading is not trusted while the Lenovo is silent");
  assert.match(c[0]!.message, /3 hours/);
});

test("containers: unhealthy and restarting count; running, starting and stopped do not", () => {
  const c = healthConditions(facts({ lenovo: lenovo({ docker: [
    { name: "jellyfin", status: "Up 3 hours (unhealthy)", health: null },
    { name: "n8n", status: "Restarting (1) 4 seconds ago", health: null },
    { name: "umami", status: "Up 2 hours (healthy)", health: null },
    { name: "searxng", status: "Up 5 seconds (health: starting)", health: null },
  ] }) }));
  assert.deepEqual(c.map((x) => [x.subject, x.title]), [["health.container.jellyfin", "Container jellyfin is unhealthy"], ["health.container.n8n", "Container n8n keeps restarting"]]);
});

test("subjects are always valid inbox identifiers", () => {
  for (const s of [subjectOf("lenovo-disk", "/"), subjectOf("container", "../../weird name!"), subjectOf("container", "x".repeat(200))]) {
    assert.match(s, /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/);
  }
});

// ---- the posting policy ----
const cond = (subject: string, severity: "warning" | "critical" = "warning"): HealthCondition => ({ subject, severity, title: `Problem ${subject}`, message: "Fixture." });

test("a new problem is posted once; while it lasts it is not posted again until a day has passed", () => {
  let r = decide(new Map(), [cond("a")], T0, 0);
  assert.deepEqual(r.posts.map((p) => [p.subject, p.kind]), [["a", "new"]]);
  for (const later of [T0 + 60_000, T0 + 3_600_000, T0 + REMIND_AFTER_MS - 1]) {
    assert.deepEqual(decide(r.tracks, [cond("a")], later, 0).posts, []);
  }
  r = decide(r.tracks, [cond("a")], T0 + REMIND_AFTER_MS, 0);
  assert.equal(r.posts[0]!.kind, "reminder");
  assert.match(r.posts[0]!.title, /^Still: /);
});

test("getting worse is posted at once; getting better is not", () => {
  let r = decide(new Map(), [cond("a", "warning")], T0, 0);
  r = decide(r.tracks, [cond("a", "critical")], T0 + 60_000, 0);
  assert.deepEqual(r.posts.map((p) => p.kind), ["worse"]);
  assert.deepEqual(decide(r.tracks, [cond("a", "warning")], T0 + 120_000, 0).posts, []);
});

test("resolved is posted only after 15 clear minutes, so a flapping problem is never posted twice", () => {
  let r = decide(new Map(), [cond("a")], T0, 0);
  let t = T0;
  // Flaps every 5 minutes for two hours: nothing more is posted.
  for (let i = 0; i < 24; i++) {
    t += 5 * 60_000;
    r = decide(r.tracks, i % 2 ? [cond("a")] : [], t, 0);
    assert.deepEqual(r.posts, [], `tick ${i}`);
  }
  r = decide(r.tracks, [], t + 60_000, 0);
  assert.deepEqual(r.posts, []);
  r = decide(r.tracks, [], t + 60_000 + CLEAR_AFTER_MS, 0);
  assert.deepEqual(r.posts.map((p) => [p.kind, p.severity]), [["resolved", "info"]]);
  assert.match(r.posts[0]!.title, /^Resolved: Problem a/);
  // Once resolved, a return is a new problem again.
  assert.equal(decide(r.tracks, [cond("a")], t + 2 * CLEAR_AFTER_MS, 0).posts[0]!.kind, "new");
});

test("no more than the hourly cap is posted; critical first; the rest wait for a later tick", () => {
  const many = Array.from({ length: 10 }, (_, i) => cond(`w${i}`));
  many.push(cond("crit", "critical"));
  const r = decide(new Map(), many, T0, 0);
  assert.equal(r.posts.length, HOURLY_CAP);
  assert.equal(r.posts[0]!.subject, "crit");
  assert.equal(r.tracks.size, HOURLY_CAP, "unposted problems are not remembered as posted");
  assert.deepEqual(decide(r.tracks, many, T0 + 60_000, HOURLY_CAP).posts, []);
  assert.equal(decide(r.tracks, many, T0 + 3_600_000, 0).posts.length, many.length - HOURLY_CAP);
});

test("after a restart the inbox rows restore what was posted, so nothing is posted again", () => {
  const tracks = tracksFromInbox([
    { subject: "a", severity: "warning", title: "Still: Problem a", updated_at: T0 - 60_000 },
    { subject: "b", severity: "info", title: "Resolved: Problem b", updated_at: T0 - 60_000 },
  ]);
  assert.equal((tracks.get("a") as Track).title, "Problem a");
  const r = decide(tracks, [cond("a")], T0, 0);
  assert.deepEqual(r.posts, []);
  assert.equal(decide(tracks, [cond("b")], T0, 0).posts[0]!.kind, "new");
});
