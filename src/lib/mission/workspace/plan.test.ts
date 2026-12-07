import assert from "node:assert/strict";
import { it } from "node:test";
import { chooseAgents, planDigest, profileFor, proposePlan, readySteps, splitObjective } from "./plan.ts";

// Every request and count below is a FIXTURE. No tool or model runs here.
const all = ["claude_code", "codex", "gemini", "grok", "opencode"];

it("splits a request only where the owner wrote a list, and keeps 'then' parts after the part before", () => {
  assert.deepEqual(splitObjective("Explain what lowStock does in src/stock.js.").parts.length, 1, "prose stays one step");
  const s = splitObjective("Help with the launch.\n1. Research three UK competitors and their prices\n2. Draft a welcome email for new clients\n3. Then turn the research into a one-page summary");
  assert.equal(s.preamble, "Help with the launch.");
  assert.deepEqual(s.parts.map((p) => p.after), [[], [], [1]]);
  assert.equal(splitObjective("- one short\n- two short").parts.length, 1, "items under ten characters are not parts");
  const five = splitObjective(["a", "b", "c", "d", "e"].map((x) => `- part ${x} of the long request`).join("\n"));
  assert.equal(five.parts.length, 1, "more than four parts is kept as one step");
  assert.match(five.note ?? "", /at most 4/);
});

it("never proposes development access, and asks for research only when the words call for it", () => {
  assert.equal(profileFor("Find the latest UK statistics on small business AI use", null), "research");
  assert.equal(profileFor("Draft a welcome email", null), "read_only");
  assert.equal(profileFor("Fix the rounding bug and change the file", "exec-test"), "read_only");
  assert.equal(profileFor("Check the repo against the latest library docs online", "exec-test"), "research");
});

it("the reviewer is always from a different company, and only tools online now are chosen", () => {
  const pick = chooseAgents({ kind: "code", available: all, measured: { claude_code: 3 }, avoid: [] })!;
  assert.deepEqual([pick.author, pick.reviewer], ["claude_code", "codex"]);
  assert.match(pick.reasons.join(" "), /3 completed runs here/);
  assert.match(pick.reasons.join(" "), /no completed run here yet/, "a tool with no runs says so");
  const noClaude = chooseAgents({ kind: "code", available: ["codex", "gemini"], measured: {}, avoid: [] })!;
  assert.deepEqual([noClaude.author, noClaude.reviewer], ["codex", "gemini"]);
  assert.equal(chooseAgents({ kind: "code", available: ["codex"], measured: {}, avoid: [] }), null, "one tool cannot review itself");
  const research = chooseAgents({ kind: "research", available: all, measured: {}, avoid: ["claude_code"] })!;
  assert.equal(research.author, "grok", "a part running at the same time goes to another tool when one fits");
  assert.notEqual(research.reviewer, research.author);
  const onlyGemini = chooseAgents({ kind: "code", available: ["gemini", "codex"], measured: {}, avoid: ["codex"] })!;
  assert.equal(onlyGemini.author, "gemini");
  assert.match(onlyGemini.reasons.join(" "), /planted in a repository/, "the production injection finding is stated");
});

it("a proposal states its blockers instead of guessing, and its parallel limit follows the agent's setting", () => {
  const offline = proposePlan({ objective: "Review src/stock.js for bugs", repo: "exec-test", available: [], online: false, measured: {}, workerSteps: 2 });
  assert.match(offline.blockers.join(" "), /No desktop worker is online/);
  const one = proposePlan({ objective: "Review src/stock.js for bugs", repo: "exec-test", available: ["claude_code"], online: true, measured: {}, workerSteps: 2 });
  assert.match(one.blockers.join(" "), /two coding tools/);
  const two = "Launch prep:\n1. Research three UK competitors and their prices\n2. Draft a welcome email for new clients";
  const serial = proposePlan({ objective: two, repo: null, available: all, online: true, measured: {}, workerSteps: 1 });
  assert.equal(serial.maxParallel, 1);
  assert.match(serial.notes.join(" "), /one after another/);
  const parallel = proposePlan({ objective: two, repo: null, available: all, online: true, measured: {}, workerSteps: 2 });
  assert.equal(parallel.maxParallel, 2);
  assert.deepEqual(parallel.steps.map((s) => s.profile), ["research", "read_only"]);
  assert.notEqual(parallel.steps[0]!.author, parallel.steps[1]!.author, "parts that run together use different tools when they can");
  assert.match(parallel.steps[1]!.objective, /Overall request:\nLaunch prep:[\s\S]*Your part \(2 of 2\):\nDraft a welcome email/);
  assert.ok(parallel.steps.every((s) => s.author !== s.reviewer && !["opencode"].includes(s.author) && s.profile !== "develop"));
});

it("the digest changes with any tool, part or limit, so an approval cannot carry over to a changed plan", () => {
  const p = proposePlan({ objective: "Review src/stock.js for bugs", repo: "exec-test", available: all, online: true, measured: {}, workerSteps: 1 });
  const d = planDigest(p);
  assert.equal(planDigest(p), d);
  assert.notEqual(planDigest({ ...p, steps: [{ ...p.steps[0]!, reviewer: "gemini" }] }), d);
  assert.notEqual(planDigest({ ...p, maxParallel: 2 }), d);
  assert.notEqual(planDigest({ ...p, steps: [{ ...p.steps[0]!, objective: `${p.steps[0]!.objective}!` }] }), d);
});

it("parts start within the limit, wait for the parts they follow, and are skipped when those were not accepted", () => {
  const w = (idx: number, after: number[] = []) => ({ idx, state: "waiting", after, outcome: "" });
  assert.deepEqual(readySteps([w(0), w(1), w(2)], 2).start, [0, 1], "two at once at most");
  assert.deepEqual(readySteps([{ ...w(0), state: "running" }, w(1), w(2)], 2).start, [1], "one slot left");
  assert.deepEqual(readySteps([{ ...w(0), state: "running" }, w(1, [0])], 2).start, [], "waits while the earlier part runs");
  assert.deepEqual(readySteps([{ ...w(0), state: "done", outcome: "accepted" }, w(1, [0])], 1).start, [1]);
  assert.deepEqual(readySteps([{ ...w(0), state: "done", outcome: "owner_accepted" }, w(1, [0])], 1).start, [1]);
  const skipped = readySteps([{ ...w(0), state: "done", outcome: "awaiting_owner" }, w(1, [0])], 2);
  assert.deepEqual(skipped.start, []);
  assert.match(skipped.skip[0]!.why, /Part 1 did not end accepted/);
  assert.equal(readySteps([{ ...w(0), state: "stopped" }, w(1, [0])], 2).skip.length, 1);
});
