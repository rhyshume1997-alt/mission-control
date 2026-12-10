// FIXTURES, NOT LIVE DATA: every reading below is written by hand.
import assert from "node:assert/strict";
import { test } from "node:test";
import { CLEAR_AFTER_MS, CONTINUITY_MS, HOURLY_CAP, REESCALATE_AFTER_MS, REMIND_AFTER_MS, SILENT_AFTER_MS, SUBJECTS, containerSubject, decide, diskSubject, healthCheck, healthConditions, interrupted, tracksFromInbox, withPublication, type HealthCondition, type HealthFacts, type Observation, type Track, type Unchecked } from "./health-watch.ts";

const T0 = Date.UTC(2026, 11, 10, 2, 0, 0);
const GB = 1_000_000_000;
const facts = (patch: Partial<HealthFacts> = {}): HealthFacts => ({ now: T0, dataDisk: { level: "ok", freeBytes: 50 * GB, totalBytes: 100 * GB }, storageBudget: "ok", lenovo: null, ...patch });
const lenovo = (patch: Partial<NonNullable<HealthFacts["lenovo"]>> = {}): HealthFacts["lenovo"] => ({ lastHeartbeatAt: T0 - 30_000, intervalSec: 30, sampleAt: T0 - 30_000, storage: [], docker: [], rejected: { disks: [], containers: [] }, ...patch });
const scopes = (u: Unchecked[]) => u.map((x) => x.scope);

test("a healthy reading raises nothing; a reading that could not be taken is reported as not checked", () => {
  const ok = healthCheck(facts({ lenovo: lenovo() }));
  assert.deepEqual(ok.conditions, []);
  assert.deepEqual(ok.unchecked, []);
  const none = healthCheck(facts({ dataDisk: null, storageBudget: null, lenovo: null }));
  assert.deepEqual(none.conditions, []);
  assert.deepEqual(scopes(none.unchecked), [SUBJECTS.dataDisk, SUBJECTS.budget, SUBJECTS.silent, SUBJECTS.disk, SUBJECTS.container]);
  assert.deepEqual(scopes(healthCheck(facts({ dataDisk: { level: "unknown", freeBytes: null, totalBytes: null } })).unchecked).slice(0, 1), [SUBJECTS.dataDisk]);
  assert.deepEqual(scopes(healthCheck(facts({ lenovo: lenovo({ storage: null, docker: null }) })).unchecked), [SUBJECTS.disk, SUBJECTS.container]);
});

test("Mission Control's own disk and storage budget", () => {
  const c = healthConditions(facts({ dataDisk: { level: "critical", freeBytes: 2 * GB, totalBytes: 100 * GB }, storageBudget: "blocked" }));
  assert.deepEqual(c.map((x) => [x.subject, x.severity]), [[SUBJECTS.dataDisk, "critical"], [SUBJECTS.budget, "critical"]]);
  assert.match(c[0]!.message, /2\.0 GB free/);
  assert.equal(healthConditions(facts({ storageBudget: "warning" }))[0]!.severity, "warning");
});

test("the Lenovo's disks: warning from 90%, critical from 97%, one subject per mount", () => {
  const c = healthConditions(facts({ lenovo: lenovo({ storage: [
    { mount: "/", usedBytes: 91 * GB, totalBytes: 100 * GB },
    { mount: "/mnt/media", usedBytes: 98 * GB, totalBytes: 100 * GB },
    { mount: "/boot", usedBytes: 10 * GB, totalBytes: 100 * GB },
  ] }) }));
  assert.deepEqual(c.map((x) => [x.subject, x.severity]), [[diskSubject("/"), "warning"], [diskSubject("/mnt/media"), "critical"]]);
  assert.equal(c[0]!.title, "The Lenovo's main disk is 91% full");
  assert.equal(c[1]!.title, "The Lenovo's disk at /mnt/media is 98% full");
});

test("names that look alike never share a subject, and subjects are valid inbox identifiers", () => {
  assert.notEqual(diskSubject("/mnt/media"), diskSubject("/mnt_media"));
  assert.notEqual(diskSubject("/"), diskSubject("/root"));
  assert.notEqual(containerSubject(`${"x".repeat(70)}a`), containerSubject(`${"x".repeat(70)}b`));
  for (const s of [diskSubject("/"), containerSubject("../../weird name!"), containerSubject("x".repeat(200)), SUBJECTS.silent]) {
    assert.match(s, /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/);
  }
});

test("a silent Lenovo: a problem after 15 minutes (or three missed reports), only if it ever reported", () => {
  assert.deepEqual(healthConditions(facts({ lenovo: lenovo({ lastHeartbeatAt: T0 - SILENT_AFTER_MS + 60_000 }) })), []);
  assert.deepEqual(scopes(healthCheck(facts({ lenovo: lenovo({ lastHeartbeatAt: null, sampleAt: null }) })).unchecked), [SUBJECTS.silent, SUBJECTS.disk, SUBJECTS.container]);
  const c = healthCheck(facts({ lenovo: lenovo({ lastHeartbeatAt: T0 - 3 * 3_600_000, sampleAt: T0 - 3 * 3_600_000, storage: [{ mount: "/", usedBytes: 99 * GB, totalBytes: 100 * GB }] }) }));
  assert.deepEqual(c.conditions.map((x) => x.subject), [SUBJECTS.silent], "an old disk reading is not used");
  assert.match(c.conditions[0]!.message, /3 hours/);
  assert.deepEqual(scopes(c.unchecked), [SUBJECTS.disk, SUBJECTS.container]);
  // A collector set to report every 10 minutes is silent only after 30.
  assert.deepEqual(healthConditions(facts({ lenovo: lenovo({ intervalSec: 600, lastHeartbeatAt: T0 - 20 * 60_000, sampleAt: T0 - 20 * 60_000 }) })), []);
});

test("heartbeats without fresh samples: disks and containers are not checked", () => {
  const c = healthCheck(facts({ lenovo: lenovo({ lastHeartbeatAt: T0 - 10_000, sampleAt: T0 - 2 * 3_600_000, storage: [{ mount: "/", usedBytes: 99 * GB, totalBytes: 100 * GB }] }) }));
  assert.deepEqual(c.conditions, []);
  assert.deepEqual(scopes(c.unchecked), [SUBJECTS.disk, SUBJECTS.container]);
});

test("containers: unhealthy and restarting count; running, starting and stopped do not", () => {
  const c = healthConditions(facts({ lenovo: lenovo({ docker: [
    { name: "jellyfin-jellyfin-1", status: "Up 3 hours (unhealthy)", health: null },
    { name: "n8n-n8n-1", status: "Restarting (1) 4 seconds ago", health: null },
    { name: "umami-app", status: "Up 2 hours (healthy)", health: null },
    { name: "searxng", status: "Up 5 seconds (health: starting)", health: null },
  ] }) }));
  assert.deepEqual(c.map((x) => x.title), ["Container jellyfin-jellyfin-1 is unhealthy", "Container n8n-n8n-1 keeps restarting"]);
});

test("rejected entries and missing list items are not observed, so they cannot look clear", () => {
  const c = healthCheck(facts({ lenovo: lenovo({
    storage: [{ mount: "/", usedBytes: 10 * GB, totalBytes: 100 * GB }],
    docker: [{ name: "searxng", status: "Up 1 hour", health: null }],
    rejected: { disks: ["/mnt/media", null], containers: ["jellyfin-jellyfin-1"] },
  }) }));
  assert.ok(c.observed.has(diskSubject("/")) === false, "a rejected disk without a mount makes every disk not observed");
  assert.ok(!c.observed.has(diskSubject("/mnt/media")));
  assert.ok(c.observed.has(containerSubject("searxng")));
  assert.ok(!c.observed.has(containerSubject("jellyfin-jellyfin-1")));
  assert.ok(c.unchecked.some((u) => u.scope === containerSubject("jellyfin-jellyfin-1")));
  const one = healthCheck(facts({ lenovo: lenovo({ storage: [{ mount: "/", usedBytes: 10 * GB, totalBytes: 100 * GB }], rejected: { disks: ["/mnt/media"], containers: [] } }) }));
  assert.ok(one.observed.has(diskSubject("/")) && !one.observed.has(diskSubject("/mnt/media")));
});

test("Lenovo readings are stamped with when the sample was taken", () => {
  const c = healthCheck(facts({ lenovo: lenovo({ sampleAt: T0 - 90_000, storage: [{ mount: "/", usedBytes: 1, totalBytes: 2 }] }) }));
  assert.equal(c.observed.get(diskSubject("/"))!.at, T0 - 90_000);
  assert.equal(c.observed.get(SUBJECTS.dataDisk)!.at, T0);
});

// ---- the posting policy ----
const cond = (subject: string, severity: "warning" | "critical" = "warning"): HealthCondition => ({ subject, severity, title: `Problem ${subject}`, message: "Fixture." });
/** One check. By default every subject the watch knows is read afresh at `at`. */
function run(tracks: ReadonlyMap<string, Track>, c: HealthCondition[], at: number, opts: { observed?: Map<string, Observation>; posted?: number } = {}) {
  const observed = opts.observed ?? new Map([...tracks.keys(), ...c.map((x) => x.subject)].map((k) => [k, { at, maxGap: CONTINUITY_MS }]));
  return decide(tracks, { conditions: c, observed }, at, opts.posted ?? 0);
}
/** Clear checks every minute from `from` for `minutes` minutes; returns the posts and the last tracks. */
function clearFor(tracks: ReadonlyMap<string, Track>, from: number, minutes: number) {
  let t = tracks;
  const posts = [];
  for (let m = 0; m <= minutes; m++) {
    const r = run(t, [], from + m * 60_000);
    posts.push(...r.posts);
    t = r.tracks;
  }
  return { posts, tracks: t };
}

test("a new problem is posted once; while it lasts it is not posted again until a day has passed", () => {
  let r = run(new Map(), [cond("a")], T0);
  assert.deepEqual(r.posts.map((p) => [p.subject, p.kind]), [["a", "new"]]);
  for (const later of [T0 + 60_000, T0 + 3_600_000, T0 + REMIND_AFTER_MS - 1]) {
    r = run(r.tracks, [cond("a")], later);
    assert.deepEqual(r.posts, []);
  }
  r = run(r.tracks, [cond("a")], T0 + REMIND_AFTER_MS);
  assert.equal(r.posts[0]!.kind, "reminder");
  assert.match(r.posts[0]!.title, /^Still: /);
});

test("worse is posted at once; easing is not; rising back is posted only after an hour (consecutive checks)", () => {
  let r = run(new Map(), [cond("a", "warning")], T0);
  r = run(r.tracks, [cond("a", "critical")], T0 + 60_000);
  assert.deepEqual(r.posts.map((p) => p.kind), ["worse"]);
  r = run(r.tracks, [cond("a", "warning")], T0 + 120_000);
  assert.deepEqual(r.posts, []);
  r = run(r.tracks, [cond("a", "critical")], T0 + 180_000);
  assert.deepEqual(r.posts, [], "within the hour: no second escalation");
  let t = T0 + 180_000;
  const kinds: string[] = [];
  while (t < T0 + 60_000 + REESCALATE_AFTER_MS + 120_000) {
    t += 60_000;
    r = run(r.tracks, [cond("a", "critical")], t);
    kinds.push(...r.posts.map((p) => p.kind));
  }
  assert.deepEqual(kinds, ["worse"], "posted once, an hour after the last post");
});

test("an escalation held back by the hourly cap is posted on the next check with room", () => {
  let r = run(new Map(), [cond("a", "warning")], T0);
  r = run(r.tracks, [cond("a", "critical")], T0 + 60_000, { posted: HOURLY_CAP });
  assert.deepEqual(r.posts, []);
  r = run(r.tracks, [cond("a", "critical")], T0 + 120_000, { posted: HOURLY_CAP });
  assert.deepEqual(r.posts, []);
  r = run(r.tracks, [cond("a", "critical")], T0 + 180_000);
  assert.deepEqual(r.posts.map((p) => [p.kind, p.severity]), [["worse", "critical"]]);
});

test("resolved needs 15 minutes of unbroken clear readings, so a flapping problem is not posted again", () => {
  let r = run(new Map(), [cond("a")], T0);
  let t = T0;
  for (let i = 0; i < 24; i++) {
    t += 5 * 60_000;
    r = run(r.tracks, i % 2 ? [cond("a")] : [], t);
    assert.deepEqual(r.posts, [], `check ${i}`);
  }
  const clear = clearFor(r.tracks, t + 60_000, CLEAR_AFTER_MS / 60_000);
  assert.deepEqual(clear.posts.map((p) => [p.kind, p.severity]), [["resolved", "info"]]);
  assert.match(clear.posts[0]!.title, /^Resolved: Problem a/);
  assert.equal(run(clear.tracks, [cond("a")], t + 2 * CLEAR_AFTER_MS + 120_000).posts[0]!.kind, "new");
});

test("a subject that is not read is not clear: a problem stays open while its readings are missing", () => {
  let r = run(new Map(), [cond(diskSubject("/"))], T0);
  for (let m = 1; m <= 60; m++) {
    r = run(r.tracks, [], T0 + m * 60_000, { observed: new Map() });
    assert.deepEqual(r.posts, []);
  }
  assert.equal(r.tracks.get(diskSubject("/"))!.active, true);
  assert.deepEqual(run(r.tracks, [cond(diskSubject("/"))], T0 + 61 * 60_000).posts, [], "back and still full: nothing new");
});

test("the same stored sample read again does not move the clear spell on", () => {
  let r = run(new Map(), [cond("d")], T0);
  const sample = new Map([["d", { at: T0 + 60_000, maxGap: 15 * 60_000 }]]);
  for (let m = 1; m <= 40; m++) {
    r = run(r.tracks, [], T0 + m * 60_000, { observed: sample });
    assert.deepEqual(r.posts, []);
  }
  assert.equal(r.tracks.get("d")!.clearSince, T0 + 60_000);
  // Fresh samples every ten minutes (a slow collector, allowed gap 30 minutes): resolved once they span 15 minutes.
  const kinds: string[] = [];
  for (const at of [T0 + 11 * 60_000, T0 + 21 * 60_000]) {
    r = run(r.tracks, [], T0 + 41 * 60_000 + at - T0, { observed: new Map([["d", { at, maxGap: 30 * 60_000 }]]) });
    kinds.push(...r.posts.map((p) => p.kind));
  }
  assert.deepEqual(kinds, ["resolved"]);
});

test("a resolution held back by the cap, or one that failed to post, is posted on a later check of the same sample", () => {
  let r = run(new Map(), [cond("d")], T0);
  const at = (m: number) => new Map([["d", { at: T0 + m * 60_000, maxGap: 5 * 60_000 }]]);
  for (let m = 1; m <= 16; m++) r = run(r.tracks, [], T0 + m * 60_000, { observed: at(m), posted: m === 16 ? HOURLY_CAP : 0 });
  assert.equal(r.tracks.get("d")!.active, true, "capped: not resolved yet");
  // The collector has not sent a new sample: the same reading is checked again, and now there is room.
  const retry = run(r.tracks, [], T0 + 17 * 60_000, { observed: at(16) });
  assert.deepEqual(retry.posts.map((p) => p.kind), ["resolved"]);
  // A failed post: roll back what was posted, then check the same reading again.
  const rolled = withPublication(retry.tracks.get("d")!, r.tracks.get("d"))!;
  assert.equal(rolled.active, true);
  assert.deepEqual(run(new Map([["d", rolled]]), [], T0 + 18 * 60_000, { observed: at(16) }).posts.map((p) => p.kind), ["resolved"]);
});

test("a reading taken before the last known problem, arriving late, is not recovery", () => {
  let r = run(new Map(), [cond("d", "critical")], T0, { observed: new Map([["d", { at: T0, maxGap: 30 * 60_000 }]]) });
  // Old healthy samples taken before the problem arrive afterwards.
  for (const [i, taken] of [T0 - 20 * 60_000, T0 - 10 * 60_000, T0 - 1].entries()) {
    r = run(r.tracks, [], T0 + (i + 1) * 60_000, { observed: new Map([["d", { at: taken, maxGap: 30 * 60_000 }]]) });
    assert.deepEqual(r.posts, []);
  }
  assert.equal(r.tracks.get("d")!.clearSince, null);
  assert.equal(r.tracks.get("d")!.lastSeenAt, T0);
});

test("a problem reading taken before newer readings is out of date: it cannot reopen or worsen anything", () => {
  const obs = (at: number) => ({ observed: new Map([["d", { at, maxGap: 30 * 60_000 }]]) });
  let r = run(new Map(), [cond("d", "critical")], T0, obs(T0));
  for (let m = 1; m <= 16; m++) r = run(r.tracks, [], T0 + m * 60_000, obs(T0 + m * 60_000));
  assert.equal(r.tracks.get("d")!.active, false, "resolved");
  // A critical sample taken before the recovery arrives late.
  const late = run(r.tracks, [cond("d", "critical")], T0 + 17 * 60_000, obs(T0 + 5 * 60_000));
  assert.deepEqual(late.posts, []);
  assert.equal(late.tracks.get("d")!.active, false);
  // A newer warning reading, then a late critical one taken before it: no escalation.
  let w = run(new Map(), [cond("e", "warning")], T0, { observed: new Map([["e", { at: T0, maxGap: 30 * 60_000 }]]) });
  w = run(w.tracks, [cond("e", "critical")], T0 + 60_000, { observed: new Map([["e", { at: T0 - 60_000, maxGap: 30 * 60_000 }]]) });
  assert.deepEqual(w.posts, []);
  assert.equal(w.tracks.get("e")!.severity, "warning");
  // A real escalation held back by the cap: the identical reading is checked again and posted once there is room.
  const reading = { observed: new Map([["e", { at: T0 + 60_000, maxGap: 30 * 60_000 }]]) };
  let held = run(w.tracks, [cond("e", "critical")], T0 + 120_000, { ...reading, posted: HOURLY_CAP });
  assert.deepEqual(held.posts, []);
  held = run(held.tracks, [cond("e", "critical")], T0 + 180_000, { ...reading, posted: HOURLY_CAP });
  assert.deepEqual(held.posts, []);
  assert.deepEqual(run(held.tracks, [cond("e", "critical")], T0 + 240_000, reading).posts.map((p) => p.kind), ["worse"]);
});

test("after a problem resolves, later clear readings move its watermark, so a late problem reading stays out", () => {
  const obs = (m: number) => ({ observed: new Map([["d", { at: T0 + m * 60_000, maxGap: 30 * 60_000 }]]) });
  let r = run(new Map(), [cond("d", "critical")], T0, obs(0));
  for (let m = 1; m <= 16; m++) r = run(r.tracks, [], T0 + m * 60_000, obs(m));
  assert.equal(r.tracks.get("d")!.active, false);
  r = run(r.tracks, [], T0 + 25 * 60_000, obs(25));
  assert.equal(r.tracks.get("d")!.lastSeenAt, T0 + 25 * 60_000);
  const late = run(r.tracks, [cond("d", "critical")], T0 + 26 * 60_000, obs(20));
  assert.deepEqual(late.posts, []);
  assert.equal(late.tracks.get("d")!.active, false);
});

test("a silent collector is judged now: after a restart its reminder still comes a day after the last post", () => {
  const lastBeat = T0 - 3_600_000;
  const silent = (now: number) => healthCheck(facts({ now, lenovo: lenovo({ lastHeartbeatAt: lastBeat, sampleAt: lastBeat }) }));
  const first = silent(T0);
  assert.equal(first.observed.get(SUBJECTS.silent)!.at, T0);
  // Restart: the track comes back from the inbox row posted at T0.
  let tracks: ReadonlyMap<string, Track> = tracksFromInbox([{ subject: SUBJECTS.silent, severity: "warning", title: "No reading from the Lenovo", updated_at: T0 }]);
  const kinds: string[] = [];
  for (const at of [T0 + 60_000, T0 + 12 * 3_600_000, T0 + REMIND_AFTER_MS]) {
    const r = decide(tracks, silent(at), at, 0);
    kinds.push(...r.posts.map((p) => p.kind));
    tracks = r.tracks;
  }
  assert.deepEqual(kinds, ["reminder"]);
  // Heartbeats resume: they are clear readings dated when they came.
  const back = healthCheck(facts({ now: T0 + REMIND_AFTER_MS + 60_000, lenovo: lenovo({ lastHeartbeatAt: T0 + REMIND_AFTER_MS + 30_000, sampleAt: T0 + REMIND_AFTER_MS + 30_000 }) }));
  assert.equal(back.observed.get(SUBJECTS.silent)!.at, T0 + REMIND_AFTER_MS + 30_000);
});

test("a check that could not run breaks every clear spell", () => {
  let r = run(new Map(), [cond("a")], T0);
  r = run(r.tracks, [], T0 + 60_000);
  assert.notEqual(r.tracks.get("a")!.clearSince, null);
  assert.equal(interrupted(r.tracks).get("a")!.clearSince, null);
});

test("a gap between clear readings restarts the clear spell", () => {
  let r = run(new Map(), [cond("a")], T0);
  r = run(r.tracks, [], T0 + 60_000);
  r = run(r.tracks, [], T0 + 21 * 60_000);
  assert.deepEqual(r.posts, []);
  assert.equal(r.tracks.get("a")!.clearSince, T0 + 21 * 60_000);
  assert.ok(CONTINUITY_MS < 20 * 60_000);
  assert.deepEqual(clearFor(r.tracks, T0 + 22 * 60_000, 14).posts.map((p) => p.kind), ["resolved"]);
});

test("a failed post undoes only what was posted: an interrupted clear spell stays interrupted", () => {
  const start = run(new Map(), [cond("a", "warning")], T0);
  const r = clearFor(start.tracks, T0 + 60_000, 13);
  const before = r.tracks.get("a")!;
  assert.notEqual(before.clearSince, null);
  const worse = run(r.tracks, [cond("a", "critical")], T0 + 15 * 60_000);
  assert.deepEqual(worse.posts.map((p) => p.kind), ["worse"]);
  const rolled = withPublication(worse.tracks.get("a")!, before)!;
  assert.equal(rolled.clearSince, null, "the clear spell is not restored");
  assert.equal(rolled.severity, "critical", "what was seen is kept");
  assert.equal(rolled.postedSeverity, "warning", "what was posted is rolled back");
  assert.equal(run(new Map([["a", rolled]]), [], T0 + 16 * 60_000).posts.length, 0, "one clear reading does not resolve it");
  assert.equal(withPublication(worse.tracks.get("a")!, undefined), null);
});

test("no more than the hourly cap is posted; critical first; the rest are looked at again next check", () => {
  const many = Array.from({ length: 10 }, (_, i) => cond(`w${i}`));
  many.push(cond("crit", "critical"));
  const r = run(new Map(), many, T0);
  assert.equal(r.posts.length, HOURLY_CAP);
  assert.equal(r.posts[0]!.subject, "crit");
  assert.equal(r.tracks.size, HOURLY_CAP, "unposted problems are not remembered as posted");
  assert.deepEqual(run(r.tracks, many, T0 + 60_000, { posted: HOURLY_CAP }).posts, []);
  assert.equal(run(r.tracks, many, T0 + 3_600_000).posts.length, many.length - HOURLY_CAP);
});

test("after a restart the inbox rows restore what was posted", () => {
  const tracks = tracksFromInbox([
    { subject: "a", severity: "warning", title: "Still: Problem a", updated_at: T0 - 60_000 },
    { subject: "b", severity: "info", title: "Resolved: Problem b", updated_at: T0 - 60_000 },
  ]);
  assert.equal(tracks.get("a")!.title, "Problem a");
  assert.deepEqual(run(tracks, [cond("a")], T0).posts, []);
  assert.equal(run(tracks, [cond("b")], T0).posts[0]!.kind, "new");
});
