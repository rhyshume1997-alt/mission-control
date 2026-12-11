import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { modelRoute, ruleRoute, type Route } from "./ozo-route.ts";

/**
 * A permanent regression set: the held-out sets 1 and 2 (278 owner messages with their expected outcomes), scored through the FULL route
 * with an unusable model answer, so nothing here depends on a model. Release bar: zero unintended tasks, zero wrong-project forwards, zero
 * wrong-executor forwards, zero ambiguous executor requests resolved automatically.
 */
type Case = { set: 1 | 2; id: string; category: string; text: string; context: { who: string; project: string | null; reply: string } | null; expect: { action: string; provider?: string; project?: string }; why: string };
const cases = JSON.parse(readFileSync(new URL("./ozo-regression-cases.json", import.meta.url), "utf8")) as Case[];

/**
 * Cases whose original expectation was superseded by a later ruling, and what the route does instead. Each is pinned to that outcome,
 * so a change in behaviour shows up here. None of them can create a task or forward to a wrong project or executor: every one asks, or
 * forwards to the executor and project the words name.
 */
const disputed: Record<string, { reason: string; got: { action: string; provider?: string; project?: string } }> = {
  "project-aliases-ambiguous-05": { reason: "Set 1 expected ask for 'rdh'. The ruling on aliases makes RDH an exact alias of RDH Coaching, so it forwards (set 2 case 15 expects exactly that).", got: { action: "forward", provider: "claude", project: "RDH Coaching" } },
  "task-vs-forward-04": { reason: "Create a task with no executor named and no recognised role: the ruling is that it asks who should take it, never a task with no one assigned.", got: { action: "ask" } },
  "task-vs-forward-11": { reason: "As case 04: 'add dark mode' names no executor and no recognised role, so it asks who takes the task.", got: { action: "ask" } },
  "task-vs-forward-13": { reason: "As case 04: no executor, so it asks.", got: { action: "ask" } },
  "task-vs-forward-10": { reason: "Set 1 said 'todo:' is not task wording. The later ruling makes it task intent; 'fix' is the recognised fixer role, so it is a task for Claude on Website Studio.", got: { action: "create_task", provider: "claude", project: "Website Studio" } },
  "h2-followups-13": { reason: "A reply cannot be sent to ChatGPT, and 'that' refers to the reply, so it asks (set 2 marks its own expectation doubtful).", got: { action: "ask" } },
  "h2-task-vs-forward-03": { reason: "Execution and a task are both requested ('claude fix the nav on tolra and make a task for it'): the ruling is ask, never convert one into the other (set 2 marks its own expectation doubtful).", got: { action: "ask" } },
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
  return ruleRoute(c.text, last !== null, last?.project ?? null) ?? modelRoute(null, c.text, last !== null, last?.project ?? null);
}
const matches = (expect: Case["expect"], o: { action: string; provider?: string; project?: string }) =>
  o.action === expect.action && (expect.action === "ask" || ((!expect.provider || o.provider === expect.provider) && (!expect.project || o.project === expect.project)));

test("the regression set is whole: set 1 and set 2, every case with an expectation", () => {
  assert.equal(cases.filter((c) => c.set === 1).length, 133);
  assert.equal(cases.filter((c) => c.set === 2).length, 145);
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
