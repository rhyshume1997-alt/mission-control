import assert from "node:assert/strict";
import { it } from "node:test";
import { companionFeed, companionWork, plainText, workLimits } from "./companion-view.ts";
import type { OfficeTask } from "./office-state.ts";

const task = (over: Partial<OfficeTask>): OfficeTask => ({ id: "t-1", agentId: "a", title: "Check stock", kind: "research", state: "running", providerId: "worker-claude_code", modelId: "default", createdAt: 1000, startedAt: 2000, finishedAt: null, ...over });

it("work: only unfinished tasks bound to a character, with the title, project, newest worker line and last lines, all as plain text", () => {
  const lines = [{ at: 5000, line: "Reading src/stock.js" }, { at: 6000, line: "‮Found\u0007 two​ helpers   " }];
  const work = companionWork({ tasks: [
    task({}),
    task({ id: "t-2", title: "Done", state: "succeeded" }),
    task({ id: "t-3", title: "Needs you", state: "awaiting_approval", providerId: "worker-codex", startedAt: null }),
    task({ id: "t-4", title: "Fixture", providerId: "fixture", modelId: "x" }),
  ] }, { project: (id) => (id === "t-1" ? "exec-test" : null), lines: (id) => (id === "t-1" ? lines : []) });
  assert.deepEqual(work.map((w) => [w.character, w.state]), [["claude", "running"], ["chatgpt", "waiting_for_owner"]], "no finished task and no fixture");
  assert.equal(work[0]!.project, "exec-test");
  assert.deepEqual(work[0]!.update, { at: 6000, text: "Found two helpers" });
  assert.equal(work[0]!.output, "Reading src/stock.js\nFound two helpers");
  assert.equal(work[1]!.waitingForOwner, true);
  assert.equal(work[1]!.update, null, "no log line means no update is claimed");
  assert.equal(work[1]!.output, null);
});

it("work: a task waiting for the owner shows the output it already has; queued work shows none", () => {
  const lines = [{ at: 7000, line: "Drafted the change" }];
  const work = companionWork({ tasks: [
    task({ id: "t-w", state: "awaiting_approval", providerId: "worker-codex" }),
    task({ id: "t-q", state: "queued", providerId: "worker-gemini", startedAt: null }),
  ] }, { project: () => null, lines: () => lines });
  const waiting = work.find((w) => w.state === "waiting_for_owner")!;
  assert.deepEqual(waiting.update, { at: 7000, text: "Drafted the change" });
  assert.equal(waiting.output, "Drafted the change");
  assert.equal(waiting.waitingForOwner, true);
  const queued = work.find((w) => w.state === "queued")!;
  assert.equal(queued.update, null);
  assert.equal(queued.output, null);
});

it("plain text drops the Arabic letter mark (U+061C) like the other invisible direction marks", () => {
  assert.equal(plainText("a؜b", 10), "ab");
  assert.equal(plainText("x؜\ny", 10, true), "x\ny");
});

it("work: with no worker line nothing is invented; text is capped and cleaned; the count per character and in total is bounded", () => {
  const one = companionWork({ tasks: [task({ title: `A${"b".repeat(500)}` })] }, { project: () => null, lines: () => [] });
  assert.equal(one[0]!.update, null);
  assert.equal(one[0]!.output, null);
  assert.equal(one[0]!.project, null);
  assert.equal(one[0]!.title.length, workLimits.title);
  const many = companionWork({ tasks: Array.from({ length: 40 }, (_, i) => task({ id: `t-${i}`, providerId: ["worker-claude_code", "worker-codex", "worker-gemini", "worker-grok"][i % 4]! })) }, { project: () => null, lines: () => [] });
  assert.ok(many.length <= workLimits.total);
  for (const id of ["claude", "chatgpt"]) assert.ok(many.filter((w) => w.character === id).length <= workLimits.perCharacter);
  assert.equal(plainText("a\u0000b\n c", 10), "a b c");
  assert.equal(plainText("x\r\ny\n\n\nz", 20, true), "x\ny\nz");
  assert.equal(plainText(42, 10), "");
});

it("the feed carries the work list, and an empty one when there is none", () => {
  assert.deepEqual(companionFeed(1, [], []).work, []);
  const work = companionWork({ tasks: [task({})] }, { project: () => null, lines: () => [] });
  assert.equal(companionFeed(1, [], [], work).work.length, 1);
});

it("sys: only counts, a closed severity word and one flag; any other text in the signal is dropped", async () => {
  const { companionSys } = await import("./companion-view.ts");
  assert.equal(companionSys(null), null);
  assert.deepEqual(companionSys({ openIncidents: 2, highestSeverity: "high", confirmedThreat: false }), { openIncidents: 2, highestSeverity: "high", confirmedThreat: false });
  assert.deepEqual(companionSys({ openIncidents: -3, highestSeverity: "Disk full on home-nas", confirmedThreat: "yes" }), { openIncidents: 0, highestSeverity: null, confirmedThreat: false });
});
