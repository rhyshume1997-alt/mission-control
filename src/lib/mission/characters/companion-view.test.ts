import assert from "node:assert/strict";
import { it } from "node:test";
import { companionFeed, companionReason, companionStatus } from "./companion-view.ts";
import { characterIds, stateIds } from "./manifest.ts";
import type { CharacterStatus } from "./office-state.ts";

const base: CharacterStatus = { id: "claude", presence: "live", state: "build", reason: "", place: "station", taskId: null, partner: null, oneShot: null, counts: { running: 0, waiting: 0, queued: 0 } };
const fixed = new Set([
  "Not connected.", "Offline or paused.", "Ready.", "Answering a question.", "Reviewing work.", "Waiting for your approval.",
  "Waiting for an independent review.", "Waiting.", "Working on a research task.", "Working on a coding task.", "Working on a task.",
]);

it("never passes on officeState's own words: a task title, a channel or a monitoring source's text is replaced by a fixed phrase", () => {
  const title = ["Private", "title", "marker"].join("-");
  const out = companionStatus({ ...base, reason: `Working: ${title}`, taskId: "t-abc123", oneShot: { state: "celebrate", key: "run:r-secret", reason: `Finished ${title}` }, counts: { running: 1, waiting: 0, queued: 2 } })!;
  assert.equal(out.reason, "Working on a coding task.");
  assert.equal(out.taskId, null);
  assert.deepEqual(out.oneShot, { state: "celebrate", reason: "Finished a task." });
  assert.equal(JSON.stringify(out).includes(title), false);
  assert.equal(JSON.stringify(out).includes("r-secret"), false, "one-shot keys are dropped");
  assert.equal(JSON.stringify(out).includes("t-abc123"), false, "task ids are dropped");
  const sys = companionStatus({ ...base, id: "sys", presence: "available", state: "idle", reason: "Uptime Kuma: monitor 'home-nas.example' is up." })!;
  assert.equal(sys.reason, "Ready.");
  const ozo = companionStatus({ ...base, id: "ozo", presence: "disconnected", state: "sleep", place: "rest", reason: "Ozo is paused: manual pause." })!;
  assert.equal(ozo.reason, "Offline or paused.");
});

it("every reason for every presence, state and place comes from the fixed list or is a bare queued count", () => {
  for (const presence of ["live", "available", "disconnected", "not_connected"] as const)
    for (const state of stateIds)
      for (const place of ["station", "collab", "approvals", "rest"] as const)
        for (const queued of [0, 1, 3]) {
          const r = companionReason({ presence, state, place, counts: { queued } });
          assert.ok(fixed.has(r) || /^[0-9]{1,4} tasks? queued\.$/.test(r), `${presence}/${state}/${place}: ${r}`);
        }
});

it("checks every field against a closed list and clamps the counts", () => {
  assert.equal(companionStatus({ ...base, id: "someone-else" as never }), null, "an unknown character is dropped");
  const odd = companionStatus({ ...base, presence: "weird" as never, state: "dance" as never, place: "roof" as never, partner: "nobody" as never, oneShot: { state: "wave", key: "k", reason: "x" }, counts: { running: -1, waiting: 2.7, queued: 1e9 } })!;
  assert.equal(odd.presence, "not_connected");
  assert.equal(odd.state, "idle");
  assert.equal(odd.place, "rest");
  assert.equal(odd.partner, null);
  assert.equal(odd.oneShot, null, "only celebrate and frustrated pass");
  assert.deepEqual(odd.counts, { running: 0, waiting: 2, queued: 9999 });
  const review = companionStatus({ ...base, state: "review", place: "collab", partner: "chatgpt" })!;
  assert.equal(review.partner, "chatgpt");
  assert.deepEqual(Object.keys(review).sort(), ["counts", "id", "oneShot", "partner", "place", "presence", "reason", "state", "taskId"]);
});

it("counts only pending approvals and keeps one status per known character", () => {
  const statuses = characterIds.map((id) => ({ ...base, id, presence: "available" as const, state: "idle" as const }));
  const feed = companionFeed(1_765_100_000_000, statuses, [{ state: "pending" }, { state: "granted" }, { state: "pending" }, { state: "denied" }]);
  assert.equal(feed.approvalsPending, 2);
  assert.equal(feed.at, 1_765_100_000_000);
  assert.deepEqual(feed.statuses.map((s) => s.id), [...characterIds]);
  assert.deepEqual(Object.keys(feed).sort(), ["approvalsPending", "at", "statuses", "sys", "work"]);
});
