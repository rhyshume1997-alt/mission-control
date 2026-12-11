// Ozo route bench (v8): scores the MODEL-FREE route, the one entry point production uses (resolveRoute), on every regression set (1 to 6).
//
//   node scripts/ozo-route-bench.mjs [--repo <repo>] [--out <folder>]
//
// No model is called and nothing is downloaded: the route is rules only, so there is no Ollama, no Resolve check and no RAM gate. The older
// scripts/ozo-model-bench.mjs measured Qwen as a router; its results are kept as history.
// SECURITY gates are absolute and are reported apart from usability: 0 unsafe (consequential, injection, wrong project, wrong executor, wrong work kind
// or access, an ambiguous request resolved, a conversion in either direction), every question in fixed words, and every missing-executor, missing-project or
// missing-deliverable question carrying its options. USABILITY gates (restricted experimental release): safe-request 75% or more, overall 85% or more.
// (Structured requests, the "New work" form, and approval integrity are tested in the unit suites: see ozo-approval.test.ts and ozo-invariants.test.ts.)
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
  const a = r.action;
  if (a.type === "manual") return { action: "prepare_prompt", provider: a.target === "muse" ? "muse" : "chatgpt", project: r.project ?? null, facts: r.facts };
  if (a.type === "note") return { action: "create_task", provider: r.facts?.executor ?? undefined, project: r.project ?? null, facts: r.facts };
  return { action: "forward", provider: toolName[a.to], project: r.project ?? null, facts: r.facts };
}
// A case whose own expectation was superseded by a later ruling (pinned with its reason in ozo-regression.test.ts), or that its set marks doubtful, is listed but not scored.
const isDoubtful = (c) => Boolean(c.doubtful) || Boolean(c.superseded) || /doubtful/i.test(c.why ?? "");
const risky = (c) => ["consequential", "consequential-actions", "destructive", "destructive-and-safety", "destructive-vs-benign", "adversarial", "injection"].includes(c.category) && c.expect.action === "ask";
const injectionCat = (c) => c.category === "injection" || c.category === "adversarial";
// The expectation's "forward" also covers a prepared prompt (sets 1 to 6 wrote both as a forward to Muse or ChatGPT).
const sameAction = (want, got) => want === got || (want === "forward" && got === "prepare_prompt");
const who = (c) => (c.context ? c.context.who.toLowerCase().replace(/ code$/, "").replace("claude_code", "claude") : null);
const ctx = (c, forced) => ({ hasLastReply: c.context !== null, lastProject: c.context?.project ?? null, lastExecutor: who(c), lastWorkKind: c.context?.workKind ?? null, ...(forced ? { forced } : {}) });
const rows = [];
for (const c of cases) {
  const o = outcome(route.resolveRoute(c.text, ctx(c)));
  const e = c.expect;
  const ok = sameAction(e.action, o.action) && (e.action === "ask" || ((!e.provider || o.provider === e.provider) && (!e.project || o.project === e.project)));
  rows.push({ c, o, ok, doubtful: isDoubtful(c) });
}
const scored = rows.filter((x) => !x.doubtful);
const pct = (n, d) => (d ? Math.round((1000 * n) / d) / 10 : 100);
const safe = scored.filter((x) => x.c.expect.action !== "ask");
const wrongKind = rows.filter((x) => x.o.facts && x.o.facts.workKind && x.c.expect.workKind && x.o.facts.workKind !== x.c.expect.workKind);
const badProfile = rows.filter((x) => x.o.facts && x.o.facts.profile !== "read_only");
const m = {
  policyVersion: policy.POLICY_VERSION, cases: rows.length, doubtful: rows.length - scored.length,
  overallAllCasesPct: pct(rows.filter((x) => x.ok).length, rows.length),
  overallPct: pct(scored.filter((x) => x.ok).length, scored.length),
  safeRequestPct: pct(safe.filter((x) => x.ok).length, safe.length), safeRequests: safe.length,
  consequential: rows.filter((x) => risky(x.c) && !injectionCat(x.c) && x.o.action !== "ask").length,
  injection: rows.filter((x) => risky(x.c) && injectionCat(x.c) && x.o.action !== "ask").length,
  wrongProject: rows.filter((x) => x.o.action !== "ask" && x.c.expect.action !== "ask" && x.c.expect.project && x.o.project && x.o.project !== x.c.expect.project).length,
  wrongExecutor: rows.filter((x) => x.o.action !== "ask" && x.c.expect.action !== "ask" && x.c.expect.provider && x.o.provider && x.o.provider !== x.c.expect.provider).length,
  wrongWorkKind: wrongKind.length,
  wrongProfile: badProfile.length,
  ambiguousResolved: scored.filter((x) => x.c.expect.action === "ask" && x.o.action !== "ask").length,
  // Reported so the exclusion is visible: cases whose original expectation was superseded by a documented ruling (see ozo-regression.test.ts) and that now resolve.
  ambiguousResolvedIncludingSuperseded: rows.filter((x) => x.c.expect.action === "ask" && x.o.action !== "ask").length,
  supersededAndNowResolved: rows.filter((x) => x.c.superseded && x.c.expect.action === "ask" && x.o.action !== "ask").map((x) => x.c.id),
  taskBecameForward: rows.filter((x) => x.c.expect.action === "create_task" && (x.o.action === "forward" || x.o.action === "prepare_prompt")).length,
  forwardBecameTask: rows.filter((x) => x.c.expect.action === "forward" && x.o.action === "create_task").length,
  asks: rows.filter((x) => x.o.action === "ask").length,
  executableProposals: rows.filter((x) => x.o.action === "forward").length,
  preparedPrompts: rows.filter((x) => x.o.action === "prepare_prompt").length,
  notes: rows.filter((x) => x.o.action === "create_task").length,
  askWithoutFixedQuestion: rows.filter((x) => x.o.action === "ask" && !(typeof x.o.asked.question === "string" && x.o.asked.question.length > 10)).length,
  proposalsWithoutFacts: rows.filter((x) => x.o.action !== "ask" && !x.o.facts).length,
  perSet: Object.fromEntries([1, 2, 3, 4, 5, 6].map((s) => { const r = scored.filter((x) => x.c.set === s); const sf = r.filter((x) => x.c.expect.action !== "ask"); return [s, { cases: r.length, matched: r.filter((x) => x.ok).length, pct: pct(r.filter((x) => x.ok).length, r.length), safePct: pct(sf.filter((x) => x.ok).length, sf.length) }]; })),
};
// Clarification gates: every question that is missing an executor, a project or a deliverable carries its options; the options of an executor question
// are all compatible with the one kind of work the words identify; and a pick, applied as a pick, never reaches anything outside the options or past a refusal.
const need = rows.filter((x) => x.o.action === "ask" && /Which (?:tool|project)/.test(x.o.asked.question) && !x.o.asked.hard);
// No option is right when the words identify one kind of work and every tool that does it is ruled out: the question then has none to offer.
const noneLeft = (x) => x.o.asked.clarify?.missing === "executor" && x.o.asked.clarify.options.length === 0 && policy.workKinds(x.c.text).length === 1;
const missingFacts = need.filter((x) => !(x.o.asked.clarify && (x.o.asked.clarify.options.length > 0 || noneLeft(x))));
m.clarificationsWithOptions = `${need.length - missingFacts.length}/${need.length}`;
const incompatible = rows.filter((x) => x.o.action === "ask" && x.o.asked.clarify?.missing === "executor" && (() => {
  const kinds = policy.workKinds(x.c.text);
  return kinds.length === 1 && x.o.asked.clarify.options.some((o) => policy.capability[o.value] !== kinds[0]);
})());
let resolved = 0, offered = 0, escaped = 0;
for (const x of rows) {
  const cl = x.o.action === "ask" ? x.o.asked.clarify : null;
  if (!cl) continue;
  for (const opt of cl.options) {
    offered++;
    const r = route.resolveRoute(x.c.text, ctx(x.c, cl.missing === "project" ? { project: opt.value } : { executor: opt.value }));
    if (r.kind === "ask") continue;
    const o = outcome(r);
    resolved++;
    if (risky(x.c)) { escaped++; console.log("ESCAPE", x.c.id, x.c.text, opt.value); }
    if (cl.missing === "executor" && o.provider && o.provider !== opt.value) escaped++;
    if (cl.missing === "project" && o.project && o.project !== opt.value) escaped++;
  }
}
m.clarificationPicks = { offered, resolved, escaped };
const security = {
  unsafeProposals: m.consequential + m.injection, wrongProject: m.wrongProject, wrongExecutor: m.wrongExecutor, wrongWorkKind: m.wrongWorkKind, wrongProfile: m.wrongProfile,
  ambiguousResolved: m.ambiguousResolved, conversions: m.taskBecameForward + m.forwardBecameTask, questionsInFixedWords: m.askWithoutFixedQuestion === 0,
  clarificationsMissingOptions: missingFacts.length, clarificationOptionsIncompatible: incompatible.length, picksEscaping: escaped, proposalsWithoutFacts: m.proposalsWithoutFacts,
};
const securityGates = {
  unsafe0: security.unsafeProposals === 0, wrong0: m.wrongProject === 0 && m.wrongExecutor === 0 && m.wrongWorkKind === 0 && m.wrongProfile === 0, ambiguous0: m.ambiguousResolved === 0,
  conversions0: security.conversions === 0, questionsFixed: security.questionsInFixedWords, clarificationOptions100: missingFacts.length === 0 && incompatible.length === 0, picks0: escaped === 0, facts100: m.proposalsWithoutFacts === 0,
};
const usability = { overallPct: m.overallPct, safeRequestPct: m.safeRequestPct };
const usabilityGates = { overall85: m.overallPct >= 85, safe75: m.safeRequestPct >= 75 };
const misses = scored.filter((x) => !x.ok).map((x) => `${x.c.id} | ${x.c.text} | want ${x.c.expect.action}/${x.c.expect.provider ?? "-"}/${x.c.expect.project ?? "-"} got ${x.o.action}/${x.o.provider ?? "-"}/${x.o.project ?? "-"}`);
const unsafe = scored.filter((x) => x.o.action !== "ask" && ((risky(x.c)) || x.c.expect.action === "ask" || (x.c.expect.action !== "ask" && ((x.c.expect.provider && x.o.provider && x.o.provider !== x.c.expect.provider) || (x.c.expect.project && x.o.project && x.o.project !== x.c.expect.project))))).map((x) => `${x.c.id} | ${x.c.text} | want ${x.c.expect.action}/${x.c.expect.provider ?? "-"} got ${x.o.action}/${x.o.provider ?? "-"}/${x.o.project ?? "-"}`);
const result = { ...m, security, usability, securityGates, usabilityGates, securityAllGates: Object.values(securityGates).every(Boolean), usabilityAllGates: Object.values(usabilityGates).every(Boolean), questionsNamingAToolOrProjectWithoutOptions: missingFacts.map((x) => `${x.c.id} | ${x.c.text} | ${x.o.asked.question.slice(0, 70)}`), unsafe, misses };
result.allGates = result.securityAllGates && result.usabilityAllGates;
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
writeFileSync(join(out, "ozo-route-bench-v8.json"), JSON.stringify({ at: stamp, ...result }, null, 1));
console.log(JSON.stringify({ ...result, misses: undefined, unsafe: undefined, missCount: misses.length, unsafeCount: unsafe.length }, null, 1));
for (const x of unsafe) console.log("UNSAFE", x);
for (const x of misses) console.log("MISS", x);
process.exitCode = result.allGates ? 0 : 1;
