import assert from "node:assert/strict";
import { it } from "node:test";
import { autoTitle, bestPassage, pickSources, sameQuestion, chooseRoute, costMicro, dateGroup, fitHistory, ftsQuery, latestLeaf, looksLikeTask, looksSecret, mayRetrieve, refersToEarlierWork, siblings, spendBlock, threadTo, type ModelOption, type ThreadMessage } from "./core.ts";

const m = (id: string, parentId: string | null, role: "user" | "assistant", at: number): ThreadMessage => ({ id, parentId, role, content: id, status: "complete", createdAt: at });

it("threads follow the chosen head, and branches share a parent", () => {
  const all = [m("u1", null, "user", 1), m("a1", "u1", "assistant", 2), m("u2", "a1", "user", 3), m("a2", "u2", "assistant", 4), m("u2b", "a1", "user", 5), m("a2b", "u2b", "assistant", 6)];
  assert.deepEqual(threadTo(all, "a2").map((x) => x.id), ["u1", "a1", "u2", "a2"]);
  assert.deepEqual(threadTo(all, "a2b").map((x) => x.id), ["u1", "a1", "u2b", "a2b"]);
  assert.equal(latestLeaf(all, "a1"), "a2b");
  assert.deepEqual(siblings(all, all[2]!).map((x) => x.id), ["u2", "u2b"]);
  assert.deepEqual(threadTo(all, null), []);
});

it("titles come from the first sentence and stay short", () => {
  assert.equal(autoTitle("Please explain what a local language model is. Keep it simple."), "Explain what a local language model is");
  assert.ok(autoTitle("x ".repeat(200)).length <= 60);
  assert.equal(autoTitle("   "), "New chat");
});

it("search queries quote every word, so FTS syntax cannot be injected", () => {
  assert.equal(ftsQuery('the "pricing" decisions NEAR(rdh) OR *'), '"pricing" OR "near" OR "rdh"');
  assert.equal(ftsQuery("the and of"), null);
});

it("retrieval stays inside a project unless cross-project is allowed", () => {
  assert.equal(mayRetrieve({ projectId: "a" }, { projectId: "b" }, false), false);
  assert.equal(mayRetrieve({ projectId: "a" }, { projectId: "a" }, false), true);
  assert.equal(mayRetrieve({ projectId: null }, { projectId: "a" }, false), false);
  assert.equal(mayRetrieve({ projectId: null }, { projectId: "a" }, true), true);
});

it("spending: prices are per million tokens, and the first limit hit is named", () => {
  assert.equal(costMicro({ inputPerM: 2, outputPerM: 10 }, 1_000_000, 0), 2_000_000);
  assert.equal(costMicro({ inputPerM: 2, outputPerM: 10 }, 1000, 1000), 12_000);
  const limits = { monthMicro: 90_000_000, chatMicro: 2_000_000, missionMicro: 5_000_000 };
  assert.equal(spendBlock(limits, { monthMicro: 0, chatMicro: 0, missionMicro: 0 }, 100_000, false), null);
  assert.match(spendBlock(limits, { monthMicro: 89_950_000, chatMicro: 0, missionMicro: 0 }, 100_000, false)!, /month/);
  assert.match(spendBlock(limits, { monthMicro: 0, chatMicro: 1_950_000, missionMicro: 0 }, 100_000, false)!, /conversation/);
  assert.match(spendBlock({ ...limits, monthMicro: 0 }, { monthMicro: 0, chatMicro: 0, missionMicro: 0 }, 1, false)!, /No monthly/);
});

it("routing picks the simplest sufficient model and never invents one", () => {
  const sonnet: ModelOption = { adapter: "anthropic", model: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", local: false, price: { inputPerM: 2, outputPerM: 10 } };
  const opus: ModelOption = { adapter: "anthropic", model: "claude-opus-5-5", label: "Claude Opus 5.5", local: false, price: { inputPerM: 4, outputPerM: 20 } };
  const qwen: ModelOption = { adapter: "ollama", model: "qwen2.5-coder:14b", label: "Qwen 2.5 Coder 14B", local: true, price: null };
  const prefs = { everyday: "claude-sonnet-5-5", deep: "claude-opus-5-5", local: "qwen2.5-coder:14b" };
  assert.equal(chooseRoute({ kind: "auto" }, [sonnet, opus, qwen], prefs).option?.model, "claude-sonnet-5-5");
  assert.equal(chooseRoute({ kind: "auto" }, [sonnet, opus, qwen], prefs, { deep: true }).option?.model, "claude-opus-5-5");
  assert.equal(chooseRoute({ kind: "auto" }, [sonnet, qwen], prefs, { sensitive: true }).option?.model, "qwen2.5-coder:14b");
  assert.equal(chooseRoute({ kind: "auto" }, [qwen], prefs).option?.local, true);
  assert.equal(chooseRoute({ kind: "auto" }, [], prefs).option, null);
  assert.equal(chooseRoute({ kind: "model", adapter: "anthropic", model: "claude-opus-5-5" }, [qwen], prefs).option, null);
});

it("history is trimmed from the oldest end and never starts with a reply", () => {
  const turns = [{ role: "user" as const, content: "a".repeat(700) }, { role: "assistant" as const, content: "b".repeat(700) }, { role: "user" as const, content: "c".repeat(70) }];
  const fit = fitHistory(turns, 250, "summary");
  assert.deepEqual(fit.kept.map((t) => t.content[0]), ["c"]);
  assert.equal(fit.summary, "summary");
  assert.equal(fitHistory(turns, 10_000, "s").summary, null);
});

it("plain signals: task-like requests, references to earlier work, secrets, date groups", () => {
  assert.equal(looksLikeTask("Research content opportunities for Build AI Here and produce five YouTube video ideas with supporting evidence").task, true);
  assert.equal(looksLikeTask("Explain what a local language model is.").task, false);
  assert.equal(refersToEarlierWork("Use the research we completed yesterday"), true);
  assert.equal(refersToEarlierWork("Write a caption"), false);
  assert.equal(looksSecret("my key is sk-ant-" + "a".repeat(30)), true);
  const now = new Date(2026, 11, 6, 15).getTime();
  assert.equal(dateGroup(now - 3_600_000, now), "Today");
  assert.equal(dateGroup(now - 86_400_000, now), "Yesterday");
  assert.equal(dateGroup(now - 40 * 86_400_000, now), "Older");
});

it("retrieval takes the passage of a long text that matches the question, not just its start", () => {
  const long = ["Intro about stock helpers.", "x ".repeat(900), "Codex objected that totalValue returns a string and the rounding of 1.005 is wrong.", "y ".repeat(900)].join("\n\n");
  const p = bestPassage(long, "What did Codex object to about totalValue?", 300);
  assert.match(p, /^…Codex objected that totalValue/);
  assert.equal(bestPassage("short text", "anything", 300), "short text");
  assert.equal(bestPassage(long, "?", 50), long.slice(0, 50), "no usable words: the start");
});

it("retrieval skips earlier askings of the same question and their answers, and keeps one passage per chat", () => {
  const asked = "Earlier, Codex reviewed Claude Code's report on the exec-test repository. What did Codex object to about totalValue?";
  assert.ok(sameQuestion(asked, "Earlier Codex reviewed Claude Code's report on the exec-test repository: what did Codex object to about totalValue?"));
  assert.ok(!sameQuestion(asked, "Inspect the exec-test repository and write a report"));
  // Fixture hits in keyword-search order (bm25: more negative is stronger). Shaped like the real ranking seen on 6 December 2026.
  const hits = [
    { id: "echo-question", chatId: "c2", rank: -29, text: asked, question: null },
    { id: "echo-answer", chatId: "c2", rank: -26, text: "FIXTURE: an earlier, wrong answer", question: asked },
    { id: "original", chatId: "c1", rank: -9.6, text: "FIXTURE: the delegated run's findings", question: "Inspect the exec-test repository" },
    { id: "original-request", chatId: "c1", rank: -6.6, text: "Inspect the exec-test repository", question: null },
    { id: "weak", chatId: "c3", rank: -2, text: "FIXTURE: barely related", question: null },
  ];
  assert.deepEqual(pickSources(hits, asked, { limit: 6, relative: 0.5 }).map((h) => h.id), ["original"]);
});
