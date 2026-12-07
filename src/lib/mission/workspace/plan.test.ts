import assert from "node:assert/strict";
import { it } from "node:test";
import { chooseAgents, planDigest, profileFor, proposePlan, readySteps, splitObjective } from "./plan.ts";
import { selectPair } from "./selection.ts";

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

it("prose written as a sequence becomes parts in order; a part that names part N waits for it; each says why", () => {
  const s = splitObjective("Research three UK competitors and their prices, then write a one-page summary for the owner");
  assert.deepEqual(s.parts.map((p) => p.text), ["Research three UK competitors and their prices", "Write a one-page summary for the owner"]);
  assert.deepEqual(s.parts.map((p) => p.after), [[], [0]]);
  assert.match(s.parts[1]!.why.join(" "), /Waits for part 1/);
  assert.equal(splitObjective("If the build fails then tell me which test broke and why").parts.length, 1, "a bare 'then' without punctuation does not split");
  assert.equal(splitObjective("Fix it, then test it").parts.length, 1, "pieces under ten characters do not split");
  assert.equal(splitObjective("List the open bugs in the tracker. After that, rank them by how often they occur. And then draft fixes for the top two").parts.length, 3);
  const listed = splitObjective("1. Review src/stock.js and list every bug\n2. Draft release notes for the next version\n3. Check the release notes against the bugs from part 1");
  assert.deepEqual(listed.parts.map((p) => p.after), [[], [], [0]]);
  assert.match(listed.parts[2]!.why.join(" "), /names "part 1"/);
  assert.deepEqual(splitObjective("- Summarise the meeting notes from Monday\n- Using those, draft three follow-up emails").parts[1]!.after, [0]);
});

it("selection scores every pair with named parts, excludes what cannot run or fit, and breaks ties on a fixed order", () => {
  const base = { kind: "code" as const, repo: true, available: ["claude_code", "codex", "gemini", "grok"], measured: {}, busy: [] as string[], budgetLeft: null };
  const a = selectPair(base);
  assert.deepEqual([a.chosen!.author, a.chosen!.reviewer], ["claude_code", "codex"]);
  assert.deepEqual(a.chosen!.parts.map((p) => p.name), ["capability", "evidence", "budget"]);
  assert.equal(a.chosen!.score, 40 + 20);
  assert.ok(a.runnersUp.length > 0 && a.runnersUp.every((r) => r.score <= a.chosen!.score));
  assert.deepEqual(selectPair(base), a, "the same inputs always give the same choice");
  // The worker refuses Claude Code now (its own admission rule), so it is excluded with the worker's reason.
  const refused = selectPair({ ...base, refusal: (t) => (t === "claude_code" ? "not enough free memory" : null) });
  assert.equal(refused.chosen!.author, "codex");
  assert.match(refused.excluded.map((e) => e.why).join(" "), /would refuse it now \(not enough free memory\)/);
  // Budget fit: FIXTURE reservation sizes. Pairs that would not fit are excluded and say how much they need.
  const size: Record<string, number> = { claude_code: 50_000, codex: 110_000, gemini: 50_000, grok: 40_000 };
  const tight = selectPair({ ...base, budgetLeft: 100_000, estimate: (t) => size[t]! });
  assert.ok(tight.chosen!.reservedTokens! <= 100_000);
  assert.ok(!["codex"].includes(tight.chosen!.author) && tight.chosen!.reviewer !== "codex", "Codex needs more than is left");
  assert.match(tight.excluded.map((e) => e.why).join(" "), /would reserve 160,000 tokens; 100,000 are left/);
  const none = selectPair({ ...base, budgetLeft: 10_000, estimate: (t) => size[t]! });
  assert.equal(none.chosen, null);
  assert.equal(none.budget.needed, 90_000, "the cheapest pair it could not fit");
  // Gemini as a repository author carries the caution; evidence refines but never overturns a capability level.
  const gem = selectPair({ ...base, available: ["gemini", "grok"], measured: { gemini: 9 } });
  assert.ok(gem.chosen!.parts.some((p) => p.name === "caution") || gem.chosen!.author !== "gemini");
  const evidence = selectPair({ ...base, measured: { codex: 50 } });
  assert.equal(evidence.chosen!.author, "claude_code");
});

it("a plan's budget fit counts the parts before it, and a plan no pair can fit is blocked with the figures", () => {
  const size = () => 40_000;
  const two = "Launch prep:\n1. Research three UK competitors and their prices\n2. Draft a welcome email for new clients";
  const ok = proposePlan({ objective: two, repo: null, available: all, online: true, measured: {}, workerSteps: 2, budgetLeft: 170_000, estimate: size });
  assert.equal(ok.blockers.length, 0);
  assert.equal(ok.steps[0]!.selection?.by, "ozo");
  assert.deepEqual(ok.steps.map((s) => s.selection && s.selection.by === "ozo" ? s.selection.budgetLeft : null), [170_000, 90_000]);
  assert.match(ok.steps[0]!.reasons.join(" "), /Score \d+/);
  const short = proposePlan({ objective: two, repo: null, available: all, online: true, measured: {}, workerSteps: 2, budgetLeft: 120_000, estimate: size });
  assert.match(short.blockers.join(" "), /Part 2: no pair of tools fits the agent's token budget \(80,000 tokens needed at least, 40,000 left/);
});
