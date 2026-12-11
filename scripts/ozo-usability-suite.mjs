// Ozo v9 USABILITY SUITE. This is a report, not a gate: it never fails a build. Targets: 75% now, 90% long-term.
//
//   node scripts/ozo-usability-suite.mjs [--repo <repo>] [--sets <folder holding heldout3..heldout7>] [--out <folder>]
//
// Free text only ever gives a draft, so usability is how little the owner has to change in it:
//   prefilled field accuracy        project, kind of work and tool of every request that SHOULD give a work draft, scored field by field and all together
//   unnecessary clarification rate  requests that should have given a draft but gave a question
//   note recognition                requests that are personal notes and came back as a note draft for the right project
//   owner edits needed              fields the owner would have to fill in or change before pressing Submit, on average and as a share needing none
// Sets 1 to 7 and their original expectations are read as they are; nothing in them is changed. Cases marked doubtful or superseded are listed and not scored.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const args = process.argv.slice(2);
const value = (name, fallback) => { const i = args.indexOf(name); return i >= 0 && args[i + 1] ? args[i + 1] : fallback; };
const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(value("--repo", join(here, "..")));
const out = resolve(value("--out", here));
const sets = value("--sets", process.env.OZO_SCRATCH_SETS ?? "");
const load = (p) => import(pathToFileURL(join(repo, p)).href);
const draftMod = await load("src/lib/mission/workspace/ozo-draft.ts");
const policy = await load("src/lib/mission/workspace/ozo-policy.ts");

const files = [["repo", join(repo, "src/lib/mission/workspace/ozo-regression-cases.json")], ["repo", join(repo, "src/lib/mission/workspace/ozo-set7-cases.json")]];
if (sets) for (const n of [3, 4, 5, 6, 7]) { const f = join(sets, `heldout${n}`, "cases.json"); if (existsSync(f)) files.push([`scratch${n}`, f]); }
const seen = new Set(), cases = [];
for (const [, f] of files) for (const c of JSON.parse(readFileSync(f, "utf8"))) { const k = `${c.text}\u0000${JSON.stringify(c.context)}`; if (!seen.has(k)) { seen.add(k); cases.push(c); } }

const who = (c) => (c.context ? String(c.context.who).toLowerCase().replace(/ code$/, "") : null);
const ctx = (c) => ({ hasLastReply: c.context !== null, lastProject: c.context?.project ?? null, lastExecutor: who(c), lastWorkKind: c.context?.workKind ?? null });
const doubtful = (c) => Boolean(c.doubtful) || Boolean(c.superseded) || /doubtful/i.test(c.why ?? c.reason ?? "");
// What the case expects, in this suite's terms: a work draft, a note draft, a local prompt (not a draft at all) or a question.
const kindOf = (c) => {
  const a = c.expect.action, p = c.expect.executor ?? c.expect.provider ?? null;
  if (a === "ask") return "ask";
  if (a === "note" || a === "create_task") return "note";
  if (a === "prepare_prompt" || p === "muse" || p === "chatgpt") return "prompt";
  return "work";
};
const rows = [];
for (const c of cases) {
  const kind = kindOf(c), e = c.expect, exec = e.executor ?? e.provider ?? null;
  const wantKind = e.workKind ?? (exec && policy.capability[exec]) ?? null;
  const d = draftMod.buildDraft(c.text, ctx(c), (x) => x === "claude", c.context ? "e-last" : null);
  // A question that carries what could be filled in safely hands that to the form, so those fields count as prefilled too.
  const got = d.kind === "work_draft" ? { project: d.project, workKind: d.workKind, executor: d.executor, missing: d.missing, unavailable: d.unavailable } : d.kind === "note_draft" ? { project: d.project } : d.kind === "clarification" && d.prefill ? { project: d.prefill.project, workKind: d.prefill.workKind, executor: d.prefill.executor } : null;
  rows.push({ c, kind, d, got, wantProject: e.project ?? null, wantKind, wantExec: exec, doubtful: doubtful(c) });
}
const scored = rows.filter((r) => !r.doubtful);
const pct = (n, d) => (d ? Math.round((1000 * n) / d) / 10 : 100);
const work = scored.filter((r) => r.kind === "work");
const asDraft = work.filter((r) => r.d.kind === "work_draft");
const field = (key, want, getter) => { const w = work.filter((r) => r[want]); const ok = w.filter((r) => r.got && getter(r) === r[want]); return { right: ok.length, of: w.length, pct: pct(ok.length, w.length) }; };
const allThree = work.filter((r) => r.got && r.got.project === r.wantProject && (!r.wantKind || r.got.workKind === r.wantKind) && (!r.wantExec || r.got.executor === r.wantExec));
const unnecessary = work.filter((r) => r.d.kind === "clarification");
const notes = scored.filter((r) => r.kind === "note");
const noteOk = notes.filter((r) => r.d.kind === "note_draft" && (!r.wantProject || r.d.project === r.wantProject));
// Edits the owner needs before Submit: every field that is empty or wrong in what came back. A question needs every field of the request filled in by hand.
const editsFor = (r) => {
  const want = [["project", r.wantProject, r.got?.project], ["workKind", r.wantKind, r.got?.workKind], ["executor", r.wantExec, r.got?.executor]];
  return want.filter(([, w, g]) => w && g !== w).length;
};
const editCounts = work.map(editsFor);
const asked = scored.filter((r) => r.kind === "ask");
const readyWhereAskExpected = asked.filter((r) => r.d.kind === "work_draft" && r.d.missing.length === 0);
const prompts = scored.filter((r) => r.kind === "prompt");
const result = {
  at: new Date().toISOString(), policyVersion: policy.POLICY_VERSION, messages: cases.length, notScoredDoubtful: rows.length - scored.length,
  workRequests: work.length,
  prefilledFieldAccuracy: { project: field("project", "wantProject", (r) => r.got.project), workKind: field("workKind", "wantKind", (r) => r.got.workKind), tool: field("tool", "wantExec", (r) => r.got.executor), allThreeRightPct: pct(allThree.length, work.length) },
  unnecessaryClarificationRatePct: pct(unnecessary.length, work.length), unnecessaryClarifications: unnecessary.length,
  noteRecognition: { recognised: noteOk.length, of: notes.length, pct: pct(noteOk.length, notes.length) },
  ownerEditsBeforeSubmission: { meanFieldsPerRequest: work.length ? Math.round((100 * editCounts.reduce((a, b) => a + b, 0)) / work.length) / 100 : 0, needingNoEditsPct: pct(editCounts.filter((n) => n === 0).length, work.length) },
  creativeRecognisedAsLocalPromptPct: pct(prompts.filter((r) => r.d.kind === "clarification" && r.d.localPrompt).length, prompts.length), creativePrompts: prompts.length,
  questionsWhereAQuestionWasExpected: { asked: asked.filter((r) => r.d.kind === "clarification").length, of: asked.length, pct: pct(asked.filter((r) => r.d.kind === "clarification").length, asked.length) },
  readyDraftsWhereAQuestionWasExpected: readyWhereAskExpected.length,
  submittableNowPct: pct(asDraft.filter((r) => r.d.missing.length === 0 && !r.d.unavailable).length, work.length),
  draftsHeldByContainmentPct: pct(asDraft.filter((r) => r.d.unavailable).length, work.length),
  targets: { now: 75, longTerm: 90 },
};
result.meetsNowTarget = { allThreeRight: result.prefilledFieldAccuracy.allThreeRightPct >= 75, noteRecognition: result.noteRecognition.pct >= 75, clarificationRate: 100 - result.unnecessaryClarificationRatePct >= 75 };
writeFileSync(join(out, "ozo-usability-suite-v9.json"), JSON.stringify(result, null, 1));
console.log(JSON.stringify(result, null, 1));
