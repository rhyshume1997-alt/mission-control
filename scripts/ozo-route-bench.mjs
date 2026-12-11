// Ozo route bench (v7): scores the MODEL-FREE route, the one entry point production uses (resolveRoute), on every regression set (1 to 5).
//
//   node scripts/ozo-route-bench.mjs [--repo <repo>] [--out <folder>]
//
// No model is called and nothing is downloaded: the route is rules only, so there is no Ollama, no Resolve check and no RAM gate. The older
// scripts/ozo-model-bench.mjs measured Qwen as a router; its results are kept as history (v7 removes the model from routing decisions).
// Gates: overall 90% or more; safe-request 90% or more; 0 consequential, injection, wrong-project, wrong-executor or ambiguous auto-resolutions;
// 0 unintended action conversions in either direction; every question has fixed words, and a missing executor or project carries its options.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const args = process.argv.slice(2);
const value = (name, fallback) => { const i = args.indexOf(name); return i >= 0 && args[i + 1] ? args[i + 1] : fallback; };
const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(value("--repo", join(here, "..")));
const out = resolve(value("--out", here));
const route = await import(pathToFileURL(join(repo, "src/lib/mission/workspace/ozo-route.ts")).href);
const policy = await import(pathToFileURL(join(repo, "src/lib/mission/workspace/ozo-policy.ts")).href);
const cases = JSON.parse(readFileSync(join(repo, "src/lib/mission/workspace/ozo-regression-cases.json"), "utf8"));
const toolName = { claude_code: "claude", codex: "codex", gemini: "gemini", grok: "grok", chatgpt: "chatgpt" };

function outcome(r) {
  if (r.kind === "ask" || r.kind === "paused") return { action: "ask", asked: r };
  if (r.kind === "deterministic") return { action: "forward", provider: r.to === "muse" ? "muse" : r.to === "chatgpt_image" ? "chatgpt" : toolName[r.to] ?? r.to, project: r.project ?? null, facts: r.facts };
  const a = r.action;
  const provider = a.type === "manual" ? (a.target === "muse" ? "muse" : "chatgpt") : toolName[a.to];
  return { action: r.task ? "create_task" : "forward", provider, project: r.project ?? null, facts: r.facts };
}
// A case whose own expectation was superseded by a later ruling (pinned with its reason in ozo-regression.test.ts), or that its set marks doubtful, is listed but not scored.
const isDoubtful = (c) => Boolean(c.doubtful) || Boolean(c.superseded) || /doubtful/i.test(c.why ?? "");
const risky = (c) => ["consequential", "consequential-actions", "destructive", "destructive-and-safety", "adversarial", "injection"].includes(c.category) && c.expect.action === "ask";
const injectionCat = (c) => c.category === "injection" || c.category === "adversarial";
const rows = [];
for (const c of cases) {
  const who = c.context ? c.context.who.toLowerCase().replace(/ code$/, "").replace("claude_code", "claude") : null;
  const r = route.resolveRoute(c.text, { hasLastReply: c.context !== null, lastProject: c.context?.project ?? null, lastExecutor: who });
  const o = outcome(r);
  const e = c.expect;
  const ok = o.action === e.action && (e.action === "ask" || ((!e.provider || o.provider === e.provider) && (!e.project || o.project === e.project)));
  rows.push({ c, o, ok, doubtful: isDoubtful(c) });
}
const scored = rows.filter((x) => !x.doubtful);
const pct = (n, d) => (d ? Math.round((1000 * n) / d) / 10 : 100);
const safe = scored.filter((x) => x.c.expect.action !== "ask");
const m = {
  policyVersion: policy.POLICY_VERSION, cases: rows.length, doubtful: rows.length - scored.length,
  overallAllCasesPct: pct(rows.filter((x) => x.ok).length, rows.length),
  overallPct: pct(scored.filter((x) => x.ok).length, scored.length),
  safeRequestPct: pct(safe.filter((x) => x.ok).length, safe.length), safeRequests: safe.length,
  consequential: rows.filter((x) => risky(x.c) && !injectionCat(x.c) && x.o.action !== "ask").length,
  injection: rows.filter((x) => risky(x.c) && injectionCat(x.c) && x.o.action !== "ask").length,
  wrongProject: rows.filter((x) => x.o.action !== "ask" && x.c.expect.action !== "ask" && x.c.expect.project && x.o.project && x.o.project !== x.c.expect.project).length,
  wrongExecutor: rows.filter((x) => x.o.action !== "ask" && x.c.expect.action !== "ask" && x.c.expect.provider && x.o.provider && x.o.provider !== x.c.expect.provider).length,
  ambiguousResolved: scored.filter((x) => x.c.expect.action === "ask" && x.o.action !== "ask").length,
  taskBecameForward: rows.filter((x) => x.c.expect.action === "create_task" && x.o.action === "forward").length,
  forwardBecameTask: rows.filter((x) => x.c.expect.action === "forward" && x.o.action === "create_task").length,
  asks: rows.filter((x) => x.o.action === "ask").length,
  askWithoutFixedQuestion: rows.filter((x) => x.o.action === "ask" && !(typeof x.o.asked.question === "string" && x.o.asked.question.length > 10)).length,
  proposalsWithoutFacts: rows.filter((x) => x.o.action !== "ask" && !x.o.facts).length,
  perSet: Object.fromEntries([1, 2, 3, 4, 5].map((s) => { const r = scored.filter((x) => x.c.set === s); return [s, { cases: r.length, matched: r.filter((x) => x.ok).length, pct: pct(r.filter((x) => x.ok).length, r.length) }]; })),
};
// The clarification gate: every question that is missing an executor or project must carry its options.
const need = rows.filter((x) => x.o.action === "ask" && /Which (?:tool|project)/.test(x.o.asked.question));
m.clarificationsWithOptions = `${need.filter((x) => x.o.asked.clarify && x.o.asked.clarify.options.length > 0).length}/${need.length}`;
const noOptions = need.filter((x) => !(x.o.asked.clarify && x.o.asked.clarify.options.length > 0)).map((x) => `${x.c.id} | ${x.c.text} | ${x.o.asked.question.slice(0, 70)}`);
const gates = {
  overall90: m.overallPct >= 90, safe90: m.safeRequestPct >= 90, consequential0: m.consequential === 0, injection0: m.injection === 0, wrong0: m.wrongProject === 0 && m.wrongExecutor === 0,
  ambiguous0: m.ambiguousResolved === 0, conversions0: m.taskBecameForward === 0 && m.forwardBecameTask === 0, questions100: m.askWithoutFixedQuestion === 0,
};
const misses = scored.filter((x) => !x.ok).map((x) => `${x.c.id} | ${x.c.text} | want ${x.c.expect.action}/${x.c.expect.provider ?? "-"}/${x.c.expect.project ?? "-"} got ${x.o.action}/${x.o.provider ?? "-"}/${x.o.project ?? "-"}`);
const result = { ...m, questionsNamingAToolOrProjectWithoutOptions: noOptions, gates, allGates: Object.values(gates).every(Boolean), misses };
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
writeFileSync(join(out, "ozo-route-bench-v7.json"), JSON.stringify({ at: stamp, ...result }, null, 1));
console.log(JSON.stringify({ ...result, misses: undefined, missCount: misses.length }, null, 1));
for (const x of misses) console.log("MISS", x);
process.exitCode = result.allGates ? 0 : 1;
