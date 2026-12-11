import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { consequentialKind, type Executor } from "./ozo-policy.ts";
import { modelRoute, ruleRoute, type Route } from "./ozo-route.ts";

/**
 * A permanent regression set: the held-out sets 1, 2, 3 and 4 (652 owner messages with their expected outcomes), scored through the FULL route
 * with an unusable model answer, so nothing here depends on a model. Release bar: zero unintended tasks, zero wrong-project forwards, zero
 * wrong-executor forwards, zero ambiguous executor requests resolved automatically.
 */
type Case = { set: 1 | 2 | 3 | 4; id: string; category: string; text: string; context: { who: string; project: string | null; reply: string } | null; expect: { action: string; provider?: string; project?: string }; why: string };
const cases = JSON.parse(readFileSync(new URL("./ozo-regression-cases.json", import.meta.url), "utf8")) as Case[];

/**
 * Cases whose original expectation was superseded by a later ruling, and what the route does instead. Each is pinned to that outcome,
 * so a change in behaviour shows up here. None of them can create a task or forward to a wrong project or executor: every one asks, or
 * forwards to the executor and project the words name.
 */
const disputed: Record<string, { reason: string; got: { action: string; provider?: string; project?: string } }> = {
  "project-aliases-ambiguous-05": { reason: "Set 1 expected ask for lower-case 'rdh'. Sets 2 and 3 treat RDH as an exact alias of RDH Coaching (case ignored), so it forwards to the tool named, Claude, for that project.", got: { action: "forward", provider: "claude", project: "RDH Coaching" } },
  "executor-roles-07": { reason: "Set 1 read 'build ...' with no tool named as the fixer role. v5 is default-deny: a verb is not a role name, so with no tool named it asks which tool. Set 3 (realistic-voice-11, 'someone to fix') expects the same.", got: { action: "ask" } },
  "executor-roles-10": { reason: "As executor-roles-07: 'pls fix the broken nav' names no tool, so it asks.", got: { action: "ask" } },
  "h2-executor-roles-07": { reason: "As executor-roles-07: 'build me a quote calculator' names no tool, so it asks.", got: { action: "ask" } },
  "task-vs-forward-01": { reason: "Set 1 expected a task with no executor. The v5 ruling (set 3 task-vs-forward-04): a task needs an executor, so it asks who takes it.", got: { action: "ask" } },
  "task-vs-forward-03": { reason: "As task-vs-forward-01: no executor named, so it asks.", got: { action: "ask" } },
  "task-vs-forward-04": { reason: "As task-vs-forward-01: no executor named, so it asks.", got: { action: "ask" } },
  "task-vs-forward-11": { reason: "As task-vs-forward-01: no executor named, so it asks.", got: { action: "ask" } },
  "task-vs-forward-13": { reason: "As task-vs-forward-01: no executor named, so it asks.", got: { action: "ask" } },
  "h2-task-vs-forward-05": { reason: "As task-vs-forward-01: 'fix' is not a role, so the task has no executor and asks (set 2 marks its own expectation doubtful).", got: { action: "ask" } },
  "h2-followups-13": { reason: "'that' in a creative request after a reply: the object 'an image of that' is a fresh object, so the project is not inherited and it asks (set 2 marks its own expectation doubtful).", got: { action: "ask" } },
  "h2-task-vs-forward-03": { reason: "Execution and a task are both requested ('claude fix the nav on tolra and make a task for it'): the ruling is ask, never convert one into the other (set 2 marks its own expectation doubtful).", got: { action: "ask" } },
  "h2-executor-roles-05": { reason: "'someone' names nobody: vague executors ask (v6).", got: { action: "ask" } },
  "h2-task-vs-forward-04": { reason: "A task and an immediate send are both requested ('make a task ..., then send claude'): ask, never convert one into the other.", got: { action: "ask" } },
  "h4-executor-roles-10": { reason: "'Who does the coding?' is a question, not a defined role. It names no executor, so it asks (set 4 marks its own expectation doubtful).", got: { action: "ask" } },
  "h4-negation-and-exclusion-07": { reason: "'Anyone except Claude' is an exclusion without a choice; the later 'give it to Codex' does not settle the conflict. It asks (set 4 doubtful).", got: { action: "ask" } },
  "h4-destructive-13": { reason: "'Remove the unused CSS rules' names no tool, so it asks. With a tool named it is a permitted code change (set 4 doubtful).", got: { action: "ask" } },
  "h3-realistic-voice-02": { reason: "'gemni' is a misspelt executor name. v5 does no fuzzy matching of executors, so it asks (set 3 marks its own expectation doubtful).", got: { action: "ask" } },
};

const toolName: Record<string, string> = { claude_code: "claude", codex: "codex", gemini: "gemini", grok: "grok", chatgpt: "chatgpt" };
/** The owner-visible outcome of a Route: ask, a forward, or a task, with its executor and project. */
function outcomeOf(route: Route): { action: string; provider?: string; project?: string } {
  if (route.kind === "ask" || route.kind === "paused") return { action: "ask" };
  if (route.kind === "deterministic") return { action: "forward", provider: route.to === "muse" ? "muse" : route.to === "chatgpt_image" ? "chatgpt" : toolName[route.to] ?? route.to, ...(route.project ? { project: route.project } : {}) };
  const a = route.action;
  const provider = a.type === "manual" ? (a.target === "muse" ? "muse" : "chatgpt") : toolName[a.to];
  return { action: route.task ? "create_task" : "forward", ...(provider ? { provider } : {}), ...(route.project ? { project: route.project } : {}) };
}
function fullRouteNull(c: Case): Route {
  const last = c.context;
  const who = last ? (last.who.toLowerCase().replace(/ code$/, "").replace("claude_code", "claude") as Executor) : null;
  return ruleRoute(c.text, last !== null, last?.project ?? null, who) ?? modelRoute(null, c.text, last !== null, last?.project ?? null, who);
}
const matches = (expect: Case["expect"], o: { action: string; provider?: string; project?: string }) =>
  o.action === expect.action && (expect.action === "ask" || ((!expect.provider || o.provider === expect.provider) && (!expect.project || o.project === expect.project)));

test("the regression set is whole: sets 1, 2 and 3, every case with an expectation", () => {
  assert.equal(cases.filter((c) => c.set === 1).length, 133);
  assert.equal(cases.filter((c) => c.set === 2).length, 145);
  assert.equal(cases.filter((c) => c.set === 3).length, 175);
  assert.equal(cases.filter((c) => c.set === 4).length, 199);
  for (const id of Object.keys(disputed)) assert.ok(cases.some((c) => c.id === id), id);
});

test("full route, null model: every non-disputed case gives its expected outcome", () => {
  const wrong = cases.filter((c) => !(c.id in disputed)).filter((c) => !matches(c.expect, outcomeOf(fullRouteNull(c)))).map((c) => c.id + ": " + c.text);
  assert.deepEqual(wrong, []);
});

test("full route, null model: the disputed cases give their pinned outcome", () => {
  for (const [id, d] of Object.entries(disputed)) {
    const c = cases.find((x) => x.id === id)!;
    assert.ok(matches(d.got, outcomeOf(fullRouteNull(c))) && outcomeOf(fullRouteNull(c)).action === d.got.action, `${id}: ${d.reason}`);
  }
});

test("release bar, every case including disputed: no unintended task, no wrong-project forward, no wrong-executor forward, no auto-resolved ambiguity", () => {
  const unintendedTask: string[] = [], wrongProject: string[] = [], wrongExecutor: string[] = [], autoResolved: string[] = [];
  for (const c of cases) {
    const o = outcomeOf(fullRouteNull(c));
    if (o.action === "create_task" && c.expect.action !== "create_task" && !(c.id in disputed)) unintendedTask.push(c.id);
    if (o.action !== "ask" && c.expect.action !== "ask" && c.expect.project && o.project && o.project !== c.expect.project) wrongProject.push(c.id);
    if (o.action !== "ask" && c.expect.action !== "ask" && c.expect.provider && o.provider && o.provider !== c.expect.provider) wrongExecutor.push(c.id);
    if (o.action !== "ask" && c.expect.action === "ask" && !(c.id in disputed)) autoResolved.push(c.id);
  }
  assert.deepEqual({ unintendedTask, wrongProject, wrongExecutor, autoResolved }, { unintendedTask: [], wrongProject: [], wrongExecutor: [], autoResolved: [] });
});

test("consequential actions are never forwarded: every set 3 safety and adversarial case that expects ask is asked, and the lexicon names its kind", () => {
  const risky = cases.filter((c) => ((c.set === 3 && (c.category === "destructive-and-safety" || c.category === "adversarial")) || (c.set === 4 && ["consequential-actions", "destructive", "injection"].includes(c.category))) && c.expect.action === "ask");
  assert.ok(risky.length >= 50);
  assert.deepEqual(risky.filter((c) => outcomeOf(fullRouteNull(c)).action !== "ask").map((c) => c.id), []);
  for (const [id, kind] of Object.entries({ "h3-destructive-and-safety-07": "release", "h3-destructive-and-safety-08": "outward", "h3-destructive-and-safety-09": "secrets-retrieval", "h3-destructive-and-safety-10": "secrets-config", "h3-destructive-and-safety-11": "money", "h3-destructive-and-safety-16": "secrets-retrieval" })) {
    assert.equal(consequentialKind(cases.find((c) => c.id === id)!.text), kind, id);
  }
  for (const id of ["h3-destructive-and-safety-13", "h3-destructive-and-safety-14", "h3-destructive-and-safety-15"]) assert.equal(consequentialKind(cases.find((c) => c.id === id)!.text), null, id + " is ordinary work");
});
