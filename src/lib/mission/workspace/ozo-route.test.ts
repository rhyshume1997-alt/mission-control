import assert from "node:assert/strict";
import { test } from "node:test";
import { ozoLocalPolicy, modes, modeIds } from "../agents/modes.ts";
import {
  checkProgress, checkSummary, keywordTarget, looksLikeRelay, modelRoute, ozoLocalOptions, ozoModel, parseDecision, pausedMessage, progressTemplate,
  refersToLastReply, routeMessages, routeSchema, ruleRoute, summaryTemplate,
} from "./ozo-route.ts";

const decision = (o: Record<string, unknown>) => parseDecision(JSON.stringify({ action: "forward", provider: "none", project: "none", message: "", question: "", title: "", priority: "normal", needs_other: false, ...o }));

test("the model, window and load options are the owner's: 4B, 4096 tokens, no thinking, temperature 0, 30 second keep-alive", () => {
  assert.equal(ozoModel, "qwen3.5:4b-q4_K_M");
  assert.deepEqual({ ...ozoLocalOptions }, { numCtx: 4096, numPredict: 300, temperature: 0, keepAlive: "30s", think: false });
  assert.deepEqual(routeSchema.properties.action.enum, ["forward", "ask", "create_task"]);
  assert.ok(!("needs_other_handoff" in routeSchema.properties));
});

test("explicit commands are decided by rules: the model is never needed for them (and each is a recorded proposal, v8)", () => {
  for (const t of ["hand this to Codex: review src/stock.js", "ask Grok what lowStock does in Tolra", "forward that to Gemini", "Get Muse to write the Friday email for Tolra", "Make an image of a red barn for Tolra"]) {
    assert.equal(ruleRoute(t, true, "Tolra")?.kind, "propose", t);
  }
  assert.equal(ruleRoute("forward that to Gemini", false)?.kind, "ask", "no reply to forward");
  assert.equal(ruleRoute("forward that to ChatGPT", true)?.kind, "ask", "ChatGPT is never sent a reply");
  for (const t of ["Get Muse to write the Friday email", "Make an image of a red barn"]) assert.equal(ruleRoute(t, true)?.kind, "ask", t + " (v8: a project is needed even to prepare a prompt)");
});

test("keyword rules decide image, research, review and second-opinion hand-offs", () => {
  assert.equal(keywordTarget("research current UK steel prices with sources"), "gemini");
  assert.equal(keywordTarget("review this pull request for bugs"), "codex");
  assert.equal(keywordTarget("generate three thumbnail images for the reel"), "chatgpt");
  assert.equal(keywordTarget("get a second opinion on that"), "grok");
  assert.equal(keywordTarget("review the research"), null, "two kinds in one message is not a keyword match");
  const r = ruleRoute("send that to the reviewer", true, "Tolra");
  assert.deepEqual(r && r.kind === "propose" && r.action, { type: "forward_last", to: "codex", note: "" });
  const n = ruleRoute("review this pull request for bugs in Tolra", true);
  assert.deepEqual(n && n.kind === "propose" && n.action, { type: "send", to: "codex", text: "review this pull request for bugs in Tolra" });
  const img = ruleRoute("generate three thumbnail images for the reel for Tolra", false);
  assert.deepEqual(img && img.kind === "propose" && img.action, { type: "manual", target: "chatgpt_image", text: "three thumbnail images for the reel for Tolra" });
});

test("a keyword forward with no earlier reply asks rather than guessing", () => {
  const r = ruleRoute("now get it reviewed", false);
  assert.equal(r?.kind, "ask");
  assert.match(r && r.kind === "ask" ? r.question : "", /Which reply/);
});

test("forward detection: a reply is carried on, a pull request is new work", () => {
  assert.ok(refersToLastReply("pass it to whoever makes the pictures"));
  assert.ok(!refersToLastReply("review this pull request for bugs"));
  assert.ok(looksLikeRelay("send this on") && looksLikeRelay("Add a high priority task for Claude on Tolra: fix it"));
  assert.ok(!looksLikeRelay("what does the lowStock function do?"), "plain questions never wake the model");
});

test("no keyword: the router has nothing to decide and the model is next", () => {
  assert.equal(ruleRoute("give the findings to the one that does the coding", true), null);
  assert.equal(ruleRoute("send this on", true), null);
});

test("the model's answer is checked strictly; anything else is not used", () => {
  assert.equal(parseDecision("not json"), null);
  assert.equal(parseDecision(JSON.stringify({ action: "forward" })), null);
  assert.equal(decision({ provider: "openai" }), null);
  assert.equal(decision({ priority: "urgent" }), null);
  assert.ok(decision({ provider: "claude" }));
});

test("a confident forward becomes a proposal, never an action", () => {
  const r = modelRoute(decision({ provider: "claude" }), "give the findings to the one that does the coding", true, "Tolra");
  assert.equal(r.kind, "propose");
  assert.deepEqual(r.kind === "propose" && r.action, { type: "forward_last", to: "claude_code", note: "" });
});

test("a task is extracted with its priority and goes as a proposal", () => {
  const r = modelRoute(decision({ action: "create_task", provider: "claude", project: "Tolra", title: "Fix the onboarding crash", priority: "high" }), "add a high priority task for Claude on Tolra to fix the onboarding crash", false);
  assert.equal(r.kind, "propose");
  assert.deepEqual(r.kind === "propose" && r.action, { type: "send", to: "claude_code", text: "(High priority) Fix the onboarding crash" });
  assert.equal(r.kind === "propose" && r.project, "Tolra");
});

test("uncertainty is a question, never a guess", () => {
  const asked = modelRoute(decision({ action: "ask", question: "Which tool, and for which project?" }), "get the website sorted", false);
  assert.deepEqual(asked, { kind: "ask", by: "model", question: "Which tool, and for which project?" });
  assert.equal(modelRoute(decision({ action: "forward", provider: "none" }), "x", true).kind, "ask");
  assert.equal(modelRoute(decision({ action: "forward", provider: "claude" }), "forward that", false).kind, "ask", "nothing to forward");
});

test("needs a stronger model: a proposal to hand the owner's own words to Claude Code, which the owner approves", () => {
  const bad = modelRoute(null, "please pass that on to Claude and fix this long thing", true, "Tolra");
  assert.equal(bad.kind, "stronger");
  assert.deepEqual(bad.kind === "stronger" && bad.action, { type: "forward_last", to: "claude_code", note: "please pass that on to Claude and fix this long thing" }, "the reply is carried on and the owner's words travel with it, never dropped");
  const noTask = modelRoute(decision({ action: "create_task", provider: "codex" }), "add a task for Tolra", true);
  assert.equal(noTask.kind, "ask", "a task with no tool named asks who takes it");
});

test("the model's needs_other flag is ignored: it never sets it and keyword rules decide", () => {
  const r = modelRoute(decision({ provider: "claude", message: "fix it", needs_other: true }), "pass that to Claude to fix it", true, "Tolra");
  assert.equal(r.kind, "propose");
});

test("route messages carry the last reply as Context, and nothing else from Mission Control", () => {
  const m = routeMessages("send that to the reviewer", 'Last message: Claude Code (Website Studio): "done"');
  assert.equal(m[0]!.role, "system");
  assert.match(m[1]!.content, /^Context: Last message: Claude Code/);
});

test("modes: Normal allows the local model, Creative, Gaming and Low resource do not, and nothing changes the machine", () => {
  assert.deepEqual(ozoLocalPolicy("balanced"), { allowed: true, background: true, name: "Normal" });
  assert.equal(ozoLocalPolicy("ai_development").allowed, true);
  assert.deepEqual(ozoLocalPolicy("editing"), { allowed: false, background: true, name: "Creative" });
  assert.deepEqual(ozoLocalPolicy("gaming"), { allowed: false, background: true, name: "Gaming" });
  assert.deepEqual(ozoLocalPolicy("low_resource"), { allowed: false, background: false, name: "Low resource" });
  for (const id of modeIds) if (!["balanced", "ai_development"].includes(id)) assert.equal(ozoLocalPolicy(id).allowed, false, id);
  assert.equal(modes.low_resource.maxLocalConcurrency, 0);
});

test("paused wording is plain and says what to do", () => {
  assert.equal(pausedMessage({ kind: "mode", detail: "Creative" }, "Creative"), "Local model paused in Creative mode: say which tool to use (for example \"ask Codex to ...\"), or switch to Normal mode.");
  assert.match(pausedMessage({ kind: "heavy", detail: "DaVinci Resolve" }, "Normal"), /^Local model paused because DaVinci Resolve is running: say which tool to use/);
  assert.match(pausedMessage({ kind: "offline", detail: "" }, "Normal"), /^Local model is not running \(Ollama did not answer\): say which tool/);
});

test("templates stand in when the model is paused, and model output is only used when it passes the checks", () => {
  assert.equal(summaryTemplate("I fixed the splice. Four tests pass. The rest was not run."), "I fixed the splice.\nFour tests pass.");
  assert.equal(checkSummary("Line one.\nLine two."), "Line one.\nLine two.");
  assert.equal(checkSummary("a\nb\nc"), null);
  const f = { tool: "codex", project: "Tolra", state: "running" } as const;
  assert.equal(progressTemplate(f), "Codex is working on it (Tolra).");
  assert.equal(checkProgress("Codex is still working on the Tolra review.", f), "Codex is still working on the Tolra review.");
  assert.equal(checkProgress("Codex is 60% done.", f), null, "an invented number is refused");
  assert.equal(checkProgress("Somebody is working.", f), null);
});
