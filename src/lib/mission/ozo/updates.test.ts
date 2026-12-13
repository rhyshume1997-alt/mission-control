import assert from "node:assert/strict";
import { test } from "node:test";
import { composeBriefing } from "../agents/briefing.ts";
import {
  briefingDue, briefingText, currentStep, jobOutcome, localParts, nextBriefingLabel, outcomeLine, ozoBriefingInput, ozoHeadline, parseBriefingTime, stillRunningLine, validZone, waitingLine,
  type BriefingRecords, type JobFacts,
} from "./updates.ts";

const facts = (over: Partial<JobFacts> = {}): JobFacts => ({ executionId: "ex-1", chatId: "chat-1", toolLabel: "Codex", project: "Website redesign", state: "delivered", createdAt: 0, updatedAt: 0, review: { state: "accepted", note: "" }, steps: [{ state: "succeeded" }, { state: "succeeded" }], ...over });

test("a delivered job's outcome comes from its recorded steps and review, and nothing else", () => {
  assert.equal(jobOutcome(facts()), "finished");
  assert.equal(jobOutcome(facts({ steps: [{ state: "succeeded" }, { state: "failed" }] })), "failed");
  assert.equal(jobOutcome(facts({ steps: [{ state: "timed_out" }] })), "failed");
  assert.equal(jobOutcome(facts({ review: { state: "awaiting_owner", note: "Ready for the owner: no second tool was asked." }, steps: [{ state: "succeeded" }] })), "finished", "a one-step relay reply");
  assert.equal(jobOutcome(facts({ review: { state: "awaiting_owner", note: "The reviewers disagreed." } })), "needs_decision");
  assert.equal(jobOutcome(facts({ state: "running" })), null);
  assert.equal(jobOutcome(facts({ state: "stopped" })), null, "stopping is the owner's own action");
  assert.equal(jobOutcome(facts({ review: { state: "owner_rejected", note: "" } })), null);
  assert.equal(jobOutcome(facts({ review: null })), null, "no record of the chain, so nothing is said");
});

test("an update names the tool, the project and the outcome, and says nothing it was not given", () => {
  const done = outcomeLine("finished", facts());
  assert.match(done.message, /^Codex finished its job for Website redesign\./);
  const failed = outcomeLine("failed", facts({ steps: [{ state: "failed" }] }));
  assert.match(failed.message, /^Codex did not finish its job for Website redesign: a step failed\./);
  assert.equal(failed.severity, "warning");
  assert.match(outcomeLine("failed", facts({ steps: [{ state: "timed_out" }] })).message, /ran out of time/);
  assert.match(waitingLine({ fromLabel: "Codex", toLabel: "Claude Code", project: "General" }).message, /Ozo suggests passing Codex's reply to Claude Code \(General\)\. Nothing is sent until you approve it\./);
  for (const line of [done, failed, outcomeLine("needs_decision", facts()), stillRunningLine({ toolLabel: "Grok Build", project: "", createdAt: 0 }, "running", 11 * 60_000)]) {
    assert.ok(line.message.length <= 240 && line.title.length <= 100);
    assert.doesNotMatch(line.message, /%|per cent|almost|nearly|about|estimate|will finish/i, "no invented progress or forecasts");
  }
});

test("a still-running line is built from the job's own start time and current step", () => {
  assert.equal(stillRunningLine({ toolLabel: "Codex", project: "Docs", createdAt: 1_000 }, "running", 1_000 + 12 * 60_000 + 5_000).message, "Codex is still running its job for Docs, 12 minutes in. No result yet.");
  assert.match(stillRunningLine({ toolLabel: "Codex", project: "Docs", createdAt: 0 }, "queued", 15 * 60_000).message, /waiting for a desktop worker for 15 minutes/);
  assert.match(stillRunningLine({ toolLabel: "Codex", project: "Docs", createdAt: 0 }, "blocked", 15 * 60_000).message, /blocked after 15 minutes and needs a decision from you/);
  assert.equal(currentStep([{ state: "succeeded" }, { state: "running" }]), "running");
  assert.equal(currentStep([{ state: "succeeded" }]), null);
});

const NOW = Date.UTC(2026, 11, 8, 7, 30);
const none: BriefingRecords = { jobs: null, hops: null, approvals: null, reviews: null, incidents: null, services: null };

test("a source that is not connected is unavailable, and nothing is filled in", () => {
  const b = composeBriefing(ozoBriefingInput(none, NOW), NOW);
  assert.deepEqual(b.sections.map((s) => [s.id, s.state]), [["opportunities", "unavailable"], ["completed", "unavailable"], ["failedAutomations", "unavailable"], ["infrastructure", "unavailable"], ["deadlines", "unavailable"], ["decisions", "unavailable"]]);
  assert.equal(b.sections.flatMap((s) => s.current).length, 0);
  assert.equal(ozoHeadline(b), "No source is connected, so there is nothing to report.");
  const text = briefingText(b, { since: null, zone: "Europe/London" });
  assert.match(text, /Not connected, so not reported: Waiting for you, Jobs that did not finish, Jobs finished, Systems and services, Business opportunities, Project deadlines\./);
  assert.doesNotMatch(text, /fixture/i);
});

test("one source connected and empty is 'nothing recorded', not 'unavailable' and not 'all clear'", () => {
  const b = composeBriefing(ozoBriefingInput({ ...none, jobs: [] }, NOW), NOW);
  const state = (id: string) => b.sections.find((s) => s.id === id)!.state;
  assert.equal(state("completed"), "empty");
  assert.equal(state("failedAutomations"), "empty");
  assert.equal(state("decisions"), "empty", "jobs are connected, so needs-a-decision is readable");
  assert.equal(state("infrastructure"), "unavailable");
  const text = briefingText(b, { since: null, zone: "Europe/London" });
  assert.match(text, /Jobs finished\n- Nothing recorded\./);
  assert.doesNotMatch(text, /all clear|secure|healthy/i);
});

test("the briefing is built only from the records passed in, grouped by project, all as evidence", () => {
  const at = NOW - 3 * 3_600_000;
  const records: BriefingRecords = {
    jobs: [
      { executionId: "a", chatId: "c1", toolLabel: "Codex", project: "Zebra project", outcome: "finished", at },
      { executionId: "b", chatId: "c1", toolLabel: "Grok Build", project: "Zebra project", outcome: "finished", at: at + 60_000 },
      { executionId: "c", chatId: "c2", toolLabel: "Claude Code", project: "Quokka project", outcome: "failed", at },
      { executionId: "d", chatId: "c3", toolLabel: "Gemini (Antigravity)", project: "Quokka project", outcome: "needs_decision", at },
    ],
    hops: [{ id: "h1", chatId: "c1", fromLabel: "Codex", toLabel: "Claude Code", project: "Zebra project", at }],
    approvals: [{ id: "ap-1", action: "push the branch", at }],
    reviews: [{ id: "rv-1", at }],
    incidents: [{ id: "si-1", title: "Unknown listening port", severity: "high", state: "open", classification: "needs_review", lastSeen: at }, { id: "si-2", title: "Old one", severity: "low", state: "resolved", classification: "benign", lastSeen: at }],
    services: { status: "current", reason: "", total: 9, notOnline: [{ name: "Jellyfin", state: "offline" }], allOnline: false, at },
  };
  const b = composeBriefing(ozoBriefingInput(records, NOW), NOW);
  const items = b.sections.flatMap((s) => s.current);
  assert.ok(items.length > 0 && items.every((i) => i.origin === "evidence"), "every item is evidence");
  assert.ok(items.every((i) => !/fixture/i.test(i.source)), "no fixture source");
  const title = (id: string) => b.sections.find((s) => s.id === id)!.current.map((i) => i.title);
  assert.deepEqual(title("completed"), ["Zebra project: 2 jobs finished"]);
  assert.deepEqual(title("failedAutomations"), ["Quokka project: 1 job did not finish"]);
  assert.ok(title("decisions").includes("Approve passing Codex's reply to Claude Code?"));
  assert.ok(title("decisions").includes("An agent is waiting for your approval"));
  assert.ok(title("decisions").includes("A review needs your decision"));
  assert.ok(title("decisions").includes("Quokka project: 1 job needs your decision"));
  assert.deepEqual(title("infrastructure").sort(), ["1 of 9 services not online", "Sys: Unknown listening port"], "a resolved incident is not live");
  const zebra = b.sections.find((s) => s.id === "completed")!.current[0]!;
  assert.match(zebra.detail, /^Codex at \d\d:\d\d; Grok Build at \d\d:\d\d\.$/);
  assert.equal(b.sections.find((s) => s.id === "opportunities")!.state, "unavailable");
  assert.equal(b.sections.find((s) => s.id === "deadlines")!.state, "unavailable", "no home checklist store exists, so that section is left out of the sources");
  // Every word of the output comes from the records: a different record gives different output.
  const other = composeBriefing(ozoBriefingInput({ ...records, jobs: [{ ...records.jobs![0]!, project: "Other name" }] }, NOW), NOW);
  assert.deepEqual(other.sections.find((s) => s.id === "completed")!.current.map((i) => i.title), ["Other name: 1 job finished"]);
});

test("Kuma and Sys gaps are reported as gaps", () => {
  const gap = composeBriefing(ozoBriefingInput({ ...none, incidents: [], services: { status: "unavailable", reason: "Monitoring unavailable: no report from the Lenovo for over 3 minutes.", total: 0, notOnline: [], allOnline: false, at: NOW - 900_000 } }, NOW), NOW);
  assert.match(gap.sections.find((s) => s.id === "infrastructure")!.current[0]!.detail, /no report from the Lenovo/);
  const notConnected = composeBriefing(ozoBriefingInput({ ...none, incidents: [], services: { status: "not_connected", reason: "No verified monitoring source is connected yet, so Sys reports nothing.", total: 0, notOnline: [], allOnline: false, at: null } }, NOW), NOW);
  const infra = notConnected.sections.find((s) => s.id === "infrastructure")!;
  assert.equal(infra.state, "ok", "Sys ran and found nothing, and the briefing says Kuma is not connected rather than staying silent");
  assert.match(infra.current[0]!.detail, /No verified monitoring source is connected/);
  const neither = composeBriefing(ozoBriefingInput({ ...none, services: { status: "not_connected", reason: "x", total: 0, notOnline: [], allOnline: false, at: null } }, NOW), NOW);
  assert.equal(neither.sections.find((s) => s.id === "infrastructure")!.state, "unavailable");
});

test("the briefing time is the owner's chosen local time, across daylight saving", () => {
  assert.equal(parseBriefingTime("07:30"), 450);
  assert.equal(parseBriefingTime("7:30"), null);
  assert.equal(parseBriefingTime("24:00"), null);
  assert.ok(validZone("Europe/London") && !validZone("Not/AZone") && !validZone("x"));
  const zone = "Europe/London";
  // Summer: 07:30 BST is 06:30 UTC.
  assert.equal(briefingDue(Date.UTC(2026, 6, 1, 6, 29), "07:30", zone, null).due, false);
  assert.equal(briefingDue(Date.UTC(2026, 6, 1, 6, 30), "07:30", zone, null).due, true);
  // Winter: 07:30 GMT is 07:30 UTC.
  assert.equal(briefingDue(Date.UTC(2026, 11, 8, 7, 29), "07:30", zone, null).due, false);
  assert.equal(briefingDue(Date.UTC(2026, 11, 8, 7, 30), "07:30", zone, null).due, true);
  // Never twice in one local day, and a late start the same day still catches up.
  assert.equal(briefingDue(Date.UTC(2026, 11, 8, 15, 0), "07:30", zone, "2026-12-08").due, false);
  assert.equal(briefingDue(Date.UTC(2026, 11, 8, 15, 0), "07:30", zone, "2026-12-07").due, true);
  assert.deepEqual(localParts(Date.UTC(2026, 6, 1, 23, 30), zone), { day: "2026-07-02", minutes: 30 }, "23:30 UTC in summer is already the next day in London");
  assert.equal(nextBriefingLabel(Date.UTC(2026, 11, 8, 6, 0), "07:30", zone, "2026-12-07"), "today at 07:30");
  assert.equal(nextBriefingLabel(Date.UTC(2026, 11, 8, 9, 0), "07:30", zone, "2026-12-08"), "tomorrow at 07:30");
});

for (const [scenario, origins, expected] of [
  ["demonstration only", ["fixture"], "0 waiting for you, 0 projects with finished jobs, 0 projects with jobs that did not finish, 0 system or service notes."],
  ["mixed", ["fixture", "evidence"], "1 waiting for you, 1 project with finished jobs, 1 project with jobs that did not finish, 1 system or service note."],
  ["evidence only", ["evidence", "evidence"], "2 waiting for you, 2 projects with finished jobs, 2 projects with jobs that did not finish, 2 system or service notes."],
] as const) {
  test("Ozo headline counts current evidence across all four sections — " + scenario, () => {
    const now = Date.UTC(2026, 5, 1);
    const rows = (section: string) => origins.map((origin, i) => ({
      id: section + i, origin, title: section + i, detail: "Details", source: "Job history", at: now,
    }));
    const briefing = composeBriefing({
      decisions: rows("Decision"), completed: rows("Completed"),
      failedAutomations: rows("Failed"), infrastructure: rows("Service"),
    }, now);
    assert.equal(ozoHeadline(briefing), expected);
    const text = briefingText(briefing, { since: null, zone: "Europe/London" });
    assert.ok(text.includes(expected));
    const labels = text.match(/Demo, not a record: (Decision|Completed|Failed|Service)0/g) ?? [];
    assert.equal(labels.length, scenario === "evidence only" ? 0 : 4);
  });
}
