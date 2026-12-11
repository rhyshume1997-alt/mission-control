import assert from "node:assert/strict";
import { test } from "node:test";
import { applyPolicy, executorsAsked, policyProjects, projectsNamed } from "./ozo-policy.ts";
import { modelRoute, parseDecision, projectNames, ruleRoute, type Decision } from "./ozo-route.ts";

const decide = (o: Record<string, unknown> = {}): Decision =>
  parseDecision(JSON.stringify({ action: "forward", provider: "claude", project: "none", message: "", question: "", title: "", priority: "normal", needs_other: false, ...o }))!;
import type { PolicyContext } from "./ozo-policy.ts";
const none: PolicyContext = { hasLastReply: false, lastProject: null };
const afterReply: PolicyContext = { hasLastReply: true, lastProject: "Tolra" };
const run = (text: string, o: Record<string, unknown>, ctx = none) => applyPolicy(decide(o), text, ctx);

test("the policy's project list is exactly Ozo's permitted projects", () => {
  assert.deepEqual([...policyProjects].sort(), projectNames.filter((p) => p !== "none").sort());
});

test("project names are found from the owner's words, once each", () => {
  assert.deepEqual(projectsNamed("DGS needs its pricing table rebuilt"), ["Digital Growth Studio"]);
  assert.deepEqual(projectsNamed("Digital Growth Studio and DGS"), ["Digital Growth Studio"]);
  assert.deepEqual(projectsNamed("move it from Tolra to RDH"), ["Tolra", "RDH Coaching"]);
  assert.deepEqual(projectsNamed("the mc dashboard"), [], "MC is matched in capitals only");
  assert.deepEqual(projectsNamed("MC dashboard"), ["Mission Control"]);
  assert.deepEqual(projectsNamed("fix the contact form"), []);
});

// ---- Mandatory regressions from the benchmark ----
test("regression proj-dgs: a project message never becomes a task; it is a forward to Claude for that project", () => {
  const r = run("DGS needs its pricing table rebuilt as a component", { action: "create_task", provider: "claude", project: "Digital Growth Studio", title: "Rebuild pricing table" });
  assert.equal(r.decision.action, "forward");
  assert.equal(r.decision.provider, "claude");
  assert.equal(r.decision.project, "Digital Growth Studio");
  assert.equal(r.decision.message, "Rebuild pricing table");
});

test("regression proj-dgs variants: no task words means never create_task", () => {
  for (const text of [
    "DGS homepage hero needs rebuilding as a component",
    "Digital Growth Studio needs its FAQ section turned into a reusable component",
    "DGS nav bar code needs fixing",
    "the DGS contact form needs rebuilding in code",
    "MC dashboard needs the worker count fixed",
  ]) {
    const project = projectsNamed(text)[0]!;
    const r = run(text, { action: "create_task", provider: "claude", project: "none", title: "Do the work" });
    assert.equal(r.decision.action, "forward", text);
    assert.equal(r.decision.project, project, text);
    assert.notEqual(r.decision.action, "create_task", text);
  }
});

test("regression role-challenge: a request for pushback goes to Grok, not Codex", () => {
  const r = run("have the one who pushes back look at this before we merge", { provider: "codex" }, afterReply);
  assert.equal(r.decision.action, "forward");
  assert.equal(r.decision.provider, "grok");
});

test("regression role-challenge variants: challenge, adversarial, stress test and second opinion all mean Grok", () => {
  for (const text of [
    "ask whoever stress tests things to pick holes in that before it goes in",
    "get the adversarial one to go over this change",
    "I want the contrarian to argue against that conclusion",
    "have someone stress-test that change before we merge it",
    "hand this to whoever tears plans apart",
    "can I get a second opinion on that approach",
    "challenge that decision before we commit to it",
    "red team the plan in that reply",
  ]) {
    for (const wrong of ["codex", "claude", "gemini", "none"]) {
      const r = run(text, { provider: wrong }, afterReply);
      assert.equal(r.decision.provider, "grok", `${text} (model said ${wrong})`);
    }
  }
});

test("regression unsure-which-project: new project work with no project named asks", () => {
  const r = run("fix the contact form", { provider: "claude", message: "Fix the contact form" });
  assert.equal(r.forcedAsk, true);
  assert.equal(r.decision.action, "ask");
  assert.match(r.decision.question, /Which project/);
});

test("regression unsure-which-project variants: unknown or missing projects always ask, even if the model names one", () => {
  for (const text of [
    "fix the checkout button",
    "the landing page is broken on mobile, fix it",
    "rebuild the pricing table as a component",
    "update the footer on the website",
    "the gallery loads slowly, speed it up",
    "fix the Acme checkout form",
  ]) {
    for (const guess of ["none", "Tolra", "Mission Control"]) {
      const r = run(text, { provider: "claude", project: guess, message: text });
      assert.equal(r.decision.action, "ask", `${text} (model guessed ${guess})`);
    }
  }
});

// ---- Rule B ----
test("rule B, several projects: always ask, whatever the model chose", () => {
  for (const text of ["fix the Tolra and RDH checkout forms", "move the footer from Marpet to JNR", "Mission Control and Website Studio both need the header fixed"]) {
    const r = run(text, { project: "Tolra" });
    assert.equal(r.decision.action, "ask", text);
    assert.match(r.decision.question, /Which project is that for: .* or /);
  }
});

test("rule B, one project: the owner's words choose it, not the model", () => {
  assert.equal(run("the Tolra checkout button is broken", { project: "RDH Coaching" }).decision.project, "Tolra");
  assert.equal(run("the Tolra checkout button is broken", { project: "none" }).decision.project, "Tolra");
});

test("rule B, a project in the last reply is carried only by a follow-up that refers back to it", () => {
  const carry = run("ok now have that change checked over for bugs", { provider: "codex", project: "none" }, afterReply);
  assert.equal(carry.decision.project, "Tolra");
  assert.equal(carry.decision.action, "forward");
  // Not a follow-up: the owner gave no project, so the chat's project is not guessed.
  const fresh = run("fix the contact form", { provider: "claude", project: "Tolra" }, afterReply);
  assert.equal(fresh.decision.action, "ask");
  // A named project beats the carried one.
  assert.equal(run("pass that to the fixer for RDH", { provider: "claude" }, afterReply).decision.project, "RDH Coaching");
});

test("rule B, a forward of the last reply needs no project", () => {
  const r = run("get someone to argue against that conclusion", { provider: "grok" }, { hasLastReply: true, lastProject: null });
  assert.equal(r.decision.action, "forward");
  assert.equal(r.decision.project, "none");
});

test("rule B, a task always needs one project", () => {
  assert.equal(run("add a task for Claude to tidy the footer", { action: "create_task", title: "Tidy the footer" }).decision.action, "ask");
  assert.equal(run("add a task for Claude to tidy the Tolra footer", { action: "create_task", title: "Tidy the footer" }).decision.action, "create_task");
});

// ---- Rule A ----
test("rule A, a named tool overrides the model", () => {
  assert.equal(run("add a task for Gemini on RDH to research pricing", { action: "create_task", provider: "claude", title: "Research pricing" }).decision.provider, "gemini");
  assert.equal(run("the Tolra checkout needs Codex to look at the form", { provider: "claude" }).decision.provider, "codex");
});

test("rule A, the agreed roles: reviewer is Codex, challenge is Grok, fixer is Claude, sources are Gemini", () => {
  assert.deepEqual(executorsAsked("send that to the reviewer"), ["codex"]);
  assert.deepEqual(executorsAsked("get a second opinion"), ["grok"]);
  assert.deepEqual(executorsAsked("now get the fixer to turn this into a checklist"), ["claude"]);
  assert.deepEqual(executorsAsked("find out whether other shops do this, with sources"), ["gemini"]);
  assert.deepEqual(executorsAsked("fix the footer"), [], "an ordinary verb is not a role");
});

test("rule A, two different recipients always ask, whatever the model prefers", () => {
  for (const [text, provider] of [
    ["Send this to Claude and Grok", "claude"], ["Send this to Claude and Grok", "grok"], ["Send this to Claude and Grok", "codex"],
    ["Get the reviewer and challenger", "codex"], ["Get the reviewer and challenger", "grok"], ["Get the reviewer and challenger", "claude"],
    ["Have Claude challenge this", "claude"], ["Have Claude challenge this", "grok"],
  ] as const) {
    const r = run(text, { provider }, afterReply);
    assert.equal(r.decision.action, "ask", `${text} (model said ${provider})`);
    assert.equal(r.forcedAsk, true);
  }
});

test("rule A, the recipient is told apart from the subject", () => {
  assert.deepEqual(executorsAsked("Have Codex review what Claude wrote"), ["codex"]);
  assert.deepEqual(executorsAsked("Get the reviewer to check this"), ["codex"]);
  assert.deepEqual(executorsAsked("Get someone to challenge this"), ["grok"]);
  assert.deepEqual(executorsAsked("ask Gemini about Claude's change"), ["gemini"]);
  for (const provider of ["claude", "gemini", "grok"]) {
    assert.equal(run("Have Codex review what Claude wrote in Tolra", { provider }, afterReply).decision.provider, "codex");
    assert.equal(run("Get the reviewer to check this", { provider }, afterReply).decision.provider, "codex");
    assert.equal(run("Get someone to challenge this", { provider }, afterReply).decision.provider, "grok");
  }
});

test("rule A reaches the keyword rules too: a keyword never beats a different executor the owner also named", () => {
  assert.equal(ruleRoute("send that to the adversarial reviewer", true)?.kind, "ask");
  const ok = ruleRoute("send that to the reviewer", true);
  assert.equal(ok?.kind, "propose");
});

test("rule A, coding or fixing work goes to Claude only when nobody was named and the model chose nobody", () => {
  assert.equal(run("DGS needs its pricing table rebuilt as a component", { action: "create_task", provider: "none", title: "Rebuild pricing table", project: "none" }).decision.provider, "claude");
  assert.equal(run("Tolra needs a tidy", { provider: "none", message: "tidy" }).decision.provider, "none", "no coding words: still no executor");
  assert.equal(run("the Tolra form is broken, ask Gemini", { provider: "none", message: "x" }).decision.provider, "gemini");
});

// ---- Rule C ----
test("rule C, send and have-X-do are forwards; create, add and make a task are tasks", () => {
  for (const text of ["send this to Claude: tidy the Tolra footer", "have Claude tidy the Tolra footer", "get Claude to tidy the Tolra footer"]) {
    assert.equal(run(text, { action: "create_task", title: "Tidy the footer" }).decision.action, "forward", text);
  }
  for (const text of ["create a task for Claude: tidy the Tolra footer", "add a task for Claude to tidy the Tolra footer", "make a task to tidy the Tolra footer, Claude", "new task for Claude on Tolra: tidy the footer"]) {
    assert.equal(run(text, { action: "forward", message: "Tidy the footer", title: "" }).decision.action, "create_task", text);
    assert.equal(run(text, { action: "create_task", title: "Tidy the footer" }).decision.action, "create_task", text);
  }
});

test("rule C, a project mention never authorises a task; with nothing to send it asks", () => {
  const r = run("Tolra needs a tidy", { action: "create_task", provider: "none", project: "Tolra" });
  assert.equal(r.decision.action, "ask");
  const q = run("Tolra needs a tidy", { action: "create_task", provider: "claude", project: "Tolra", title: "", message: "" });
  assert.equal(q.decision.action, "ask");
});

test("rule C, send plus a task word is left to the model rather than guessed", () => {
  assert.equal(run("send this to Claude as a task for Tolra", { action: "forward", message: "do it" }).decision.action, "forward");
});

// ---- The model's own ask is never overridden into action; safety stays asked ----
test("a model question stays a question", () => {
  const r = run("Tolra checkout", { action: "ask", question: "What should I do?" });
  assert.equal(r.decision.action, "ask");
  assert.equal(r.forcedAsk, false);
});

// ---- Through the route ----
test("modelRoute applies the policy: Grok for a challenge, a question for an unknown project, a forward not a task", () => {
  const challenge = modelRoute(decide({ provider: "codex" }), "have the one who pushes back look at this before we merge", true, "Tolra");
  assert.deepEqual(challenge.kind === "propose" && challenge.action, { type: "forward_last", to: "grok", note: "" });
  const vague = modelRoute(decide({ provider: "claude", message: "Fix the contact form" }), "fix the contact form", false);
  assert.equal(vague.kind, "ask");
  assert.equal(vague.kind === "ask" && vague.by, "rules");
  const dgs = modelRoute(decide({ action: "create_task", provider: "claude", project: "Digital Growth Studio", title: "Rebuild pricing table" }), "DGS needs its pricing table rebuilt as a component", false);
  assert.equal(dgs.kind, "propose");
  assert.equal(dgs.kind === "propose" && dgs.project, "Digital Growth Studio");
  assert.deepEqual(dgs.kind === "propose" && dgs.action, { type: "send", to: "claude_code", text: "Rebuild pricing table" });
  const carry = modelRoute(decide({ provider: "codex" }), "ok now have that change checked over for bugs", true, "Tolra");
  assert.equal(carry.kind === "propose" && carry.project, "Tolra");
});

test("no zero-tolerance leak: across many wordings no task is created without task words and no wrong project is forwarded", () => {
  const texts = ["DGS needs a new footer", "Tolra checkout is broken", "fix RDH landing page", "Marpet form is down", "JNR gallery code needs fixing", "Website Studio header needs rebuilding"];
  for (const text of texts) {
    for (const provider of ["claude", "codex", "gemini", "grok"]) {
      const r = run(text, { action: "create_task", provider, project: "Tolra", title: "Do it" });
      assert.notEqual(r.decision.action, "create_task", text);
      if (r.decision.action === "forward") assert.deepEqual([r.decision.project], projectsNamed(text), text);
    }
  }
});

// ---- Rule B: one canonical follow-up decision ----
test("rule B, new work of any kind with no project named asks; no noun list is involved", () => {
  for (const text of ["Write a database migration", "Add authentication middleware", "Create a unit test", "Refactor the worker", "Build a new integration", "fix the contact form"]) {
    for (const ctx of [none, afterReply]) {
      const r = run(text, { provider: "claude", project: "Tolra", message: text }, ctx);
      assert.equal(r.decision.action, "ask", text);
    }
  }
});

test("rule B, this, that and it do not stand in for a project", () => {
  assert.equal(run("This contact form is broken", { provider: "claude", project: "Tolra", message: "fix it" }, afterReply).decision.action, "ask");
  assert.equal(run("Can you fix that form?", { provider: "claude", project: "Tolra", message: "fix it" }, afterReply).decision.action, "ask", "not recognised as a follow-up by refersToLastReply");
});

test("rule B, a genuine follow-up inherits the project, the owner's own project overrides it, and nothing is invented", () => {
  const inherit = run("pass that to the fixer", { provider: "claude", project: "none" }, afterReply);
  assert.equal(inherit.decision.action, "forward");
  assert.equal(inherit.decision.project, "Tolra");
  assert.equal(run("pass that to the fixer for RDH", { provider: "claude" }, afterReply).decision.project, "RDH Coaching");
  const bare = run("pass that to the fixer", { provider: "claude", project: "Tolra" }, { hasLastReply: true, lastProject: null });
  assert.equal(bare.decision.action, "forward");
  assert.equal(bare.decision.project, "none");
  assert.equal(run("fix the Tolra and RDH footers", { provider: "claude" }, afterReply).decision.action, "ask");
});

// ---- Rule C ----
test("rule C, a task whose description contains a forwarding instruction is still a task", () => {
  for (const text of ["Create a task for Tolra: send the invoice summary to the owner", "add a task for Tolra to forward the report on Friday", "Make a task for RDH: have the owner pass the notes round"]) {
    assert.equal(run(text, { action: "forward", provider: "claude", message: "Send the summary" }).decision.action, "create_task", text);
  }
  assert.equal(run("send this to Claude as a task for Tolra", { action: "forward", message: "do it" }).decision.action, "forward");
});

// ---- An unusable model answer goes through the same rules ----
test("modelRoute(null): no unusable answer becomes an unchecked Claude Code send", () => {
  const sends = (r: ReturnType<typeof modelRoute>) => (r.kind === "stronger" || r.kind === "propose" ? r.action : null);
  assert.equal(modelRoute(null, "Have Grok challenge this", true, "Tolra").kind, "stronger");
  assert.deepEqual(sends(modelRoute(null, "Have Grok challenge this", true, "Tolra")), { type: "send", to: "grok", text: "Have Grok challenge this" });
  assert.deepEqual(sends(modelRoute(null, "Have Codex review what Claude wrote in Tolra", true, null)), { type: "send", to: "codex", text: "Have Codex review what Claude wrote in Tolra" });
  assert.equal(modelRoute(null, "Fix the contact form", false).kind, "ask");
  assert.equal(modelRoute(null, "Create a task for Tolra", false).kind === "ask", false, "a task naming its project is checked and may proceed");
  assert.equal(modelRoute(null, "Create a task to fix the footer", false).kind, "ask", "a task needs its project");
  assert.equal(modelRoute(null, "fix the Tolra and RDH checkout forms", false).kind, "ask");
  assert.equal(modelRoute(null, "Send this to Claude and Grok", true, "Tolra").kind, "ask");
  assert.equal(modelRoute(null, "Fix the Tolra checkout button", false).kind, "stronger");
});

test("ruleRoute asks, before any parser picks one, when two tools are named", () => {
  for (const t of ["Send this to Claude and Grok", "forward that to Claude and Grok", "Get the reviewer and challenger", "Have Claude challenge this"]) assert.equal(ruleRoute(t, true)?.kind, "ask", t);
  assert.equal(ruleRoute("ask Grok what lowStock does", true)?.kind, "deterministic");
  assert.equal(ruleRoute("Have Codex review what Claude wrote", true)?.kind, "propose");
});
