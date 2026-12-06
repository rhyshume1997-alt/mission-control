import { test } from "node:test";
import assert from "node:assert/strict";
import { estimateReservation, percentile, reservationLimits, stepRole, type MeasuredRun, type ReservationInput } from "./reservation.ts";

const base: ReservationInput = { tool: "claude_code", role: "author", profile: "read_only", repo: true, promptChars: 0 };

test("the default for a read-only author with a repository is the tool's base figure", () => {
  const r = estimateReservation(base);
  assert.equal(r.tokens, 50_000);
  assert.equal(r.source, "default");
  assert.match(r.basis, /^default for Claude Code author, read-only, with a repository, 0-character prompt$/);
});

test("each tool has its own default", () => {
  const of = (tool: ReservationInput["tool"]) => estimateReservation({ ...base, tool }).tokens;
  assert.deepEqual({ claude_code: of("claude_code"), codex: of("codex"), gemini: of("gemini"), grok: of("grok"), opencode: of("opencode"), ollama: of("ollama") },
    { claude_code: 50_000, codex: 110_000, gemini: 50_000, grok: 40_000, opencode: 10_000, ollama: 8_000 }, "Ollama's 6,000 is raised to the floor");
});

test("the role, the access profile and the repository each change the default", () => {
  assert.equal(estimateReservation({ ...base, role: "reviewer" }).tokens, 50_000);
  assert.equal(estimateReservation({ ...base, role: "revision" }).tokens, 60_000);
  assert.equal(estimateReservation({ ...base, profile: "research" }).tokens, 90_000);
  assert.equal(estimateReservation({ ...base, profile: "develop" }).tokens, 75_000);
  assert.equal(estimateReservation({ ...base, repo: false }).tokens, 40_000);
});

test("a longer prompt reserves more: three characters a token, reread about four times, rounded up to the next thousand", () => {
  assert.equal(estimateReservation({ ...base, promptChars: 600 }).tokens, 51_000); // 50,000 + 200 × 4 = 50,800
  assert.equal(estimateReservation({ ...base, promptChars: 30_000 }).tokens, 90_000); // 50,000 + 10,000 × 4
  assert.match(estimateReservation({ ...base, promptChars: 30_000 }).basis, /30,000-character prompt/);
});

test("worked examples: a research author step and a Codex reviewer step", () => {
  // Claude Code researching with no repository from a 600-character brief: 50,000 × 1.8 × 0.8 + 800.
  const research = estimateReservation({ tool: "claude_code", role: "author", profile: "research", repo: false, promptChars: 600 });
  assert.equal(research.tokens, 73_000);
  assert.match(research.basis, /default for Claude Code author, research, no repository, 600-character prompt/);
  // Codex reviewing read-only in a repository, given a 6,000-character review prompt: 110,000 + 8,000.
  const review = estimateReservation({ tool: "codex", role: "reviewer", profile: "read_only", repo: true, promptChars: 6_000 });
  assert.equal(review.tokens, 118_000);
});

test("the estimate is clamped between the floor and the old fixed ceiling", () => {
  const low = estimateReservation({ ...base, tool: "ollama", promptChars: 10 });
  assert.equal(low.tokens, reservationLimits.floor);
  assert.match(low.basis, /raised to the 8,000 floor/);
  const high = estimateReservation({ tool: "codex", role: "revision", profile: "research", repo: true, promptChars: 40_000 });
  assert.equal(high.tokens, 200_000);
  assert.equal(reservationLimits.ceiling, 200_000, "never above the old fixed reservation");
  assert.match(high.basis, /capped at the 200,000 ceiling/);
  const measuredHigh = estimateReservation({ ...base, history: [190_000, 195_000, 199_000].map((tokens) => ({ tokens, role: "author", profile: "read_only" })) });
  assert.equal(measuredHigh.tokens, 200_000);
  const measuredLow = estimateReservation({ ...base, history: [100, 200, 300].map((tokens) => ({ tokens, role: "author", profile: "read_only" })) });
  assert.equal(measuredLow.tokens, 8_000);
});

test("with enough measured runs, the 90th percentile of the recent ones plus a 25% margin is used", () => {
  const history: MeasuredRun[] = [21_216, 18_000, 25_000, 30_000, 19_500, 22_000, 24_000, 27_000, 20_000, 23_000].map((tokens) => ({ tokens, role: "author", profile: "read_only" }));
  const r = estimateReservation({ ...base, tool: "grok", history });
  // Sorted, the 9th of 10 is 27,000; × 1.25 = 33,750, rounded up to 34,000.
  assert.equal(r.tokens, 34_000);
  assert.equal(r.source, "measured");
  assert.equal(r.basis, "measured: 90th percentile of the last 10 Grok author runs, read-only was 27,000 tokens, plus 25% margin");
});

test("only the most recent runs count, other roles are ignored, and the same access profile is preferred", () => {
  const old = Array.from({ length: 30 }, () => ({ tokens: 150_000, role: "reviewer" as const, profile: "read_only" as const }));
  const recent = Array.from({ length: 20 }, () => ({ tokens: 40_000, role: "reviewer" as const, profile: "read_only" as const }));
  const authors = Array.from({ length: 5 }, () => ({ tokens: 1_000, role: "author" as const, profile: "read_only" as const }));
  const r = estimateReservation({ tool: "codex", role: "reviewer", profile: "read_only", repo: true, promptChars: 0, history: [...authors, ...recent, ...old] });
  assert.equal(r.tokens, 50_000, "the newest 20 reviewer runs only: 40,000 × 1.25");
  assert.match(r.basis, /last 20 Codex reviewer runs, read-only/);

  const research = Array.from({ length: 3 }, () => ({ tokens: 160_000, role: "reviewer" as const, profile: "research" as const }));
  const preferred = estimateReservation({ tool: "codex", role: "reviewer", profile: "research", repo: false, promptChars: 0, history: [...recent, ...research] });
  assert.equal(preferred.tokens, 200_000, "the three research runs, not the read-only ones");
  assert.match(preferred.basis, /3 Codex reviewer runs, research/);

  // Too few runs on the same profile: fall back to the tool and role across any access.
  const mixed = estimateReservation({ tool: "codex", role: "reviewer", profile: "develop", repo: true, promptChars: 0, history: recent.slice(0, 4) });
  assert.equal(mixed.tokens, 50_000);
  assert.match(mixed.basis, /any access/);
});

test("with no or too little history the default is used, and says how many measured runs there were", () => {
  assert.equal(estimateReservation({ ...base, history: [] }).source, "default");
  const two = estimateReservation({ ...base, history: [{ tokens: 5_000, role: "author", profile: "read_only" }, { tokens: 6_000, role: "author", profile: "read_only" }] });
  assert.equal(two.source, "default");
  assert.equal(two.tokens, 50_000);
  assert.match(two.basis, /\(only 2 measured runs so far\)/);
});

test("chain step titles map to roles", () => {
  assert.equal(stepRole("Find two sources"), "author");
  assert.equal(stepRole("Review work: Find two sources"), "reviewer");
  assert.equal(stepRole("Review revision 2: Find two sources"), "reviewer");
  assert.equal(stepRole("Revision 1: Find two sources"), "revision");
});

test("the percentile is nearest-rank", () => {
  assert.equal(percentile([5], 0.9), 5);
  assert.equal(percentile([1, 2, 3], 0.9), 3);
  assert.equal(percentile(Array.from({ length: 100 }, (_, i) => i + 1), 0.9), 90);
  assert.throws(() => percentile([], 0.9));
});

test("wrong usage reports cannot push a reservation outside the floor and ceiling", () => {
  const runs = (tokens: number): MeasuredRun[] => [tokens, tokens, tokens].map((t) => ({ tokens: t, role: "author", profile: "read_only" }));
  // A provider that reports nothing used (0) cannot shrink the next reservation below the floor.
  const low = estimateReservation({ ...base, history: runs(0) });
  assert.equal(low.tokens, reservationLimits.floor);
  assert.equal(low.source, "measured");
  // One that reports an absurd figure cannot raise it above the ceiling; the hard budget cap still decides what runs.
  const high = estimateReservation({ ...base, history: runs(2_000_000_000) });
  assert.equal(high.tokens, reservationLimits.ceiling);
});
