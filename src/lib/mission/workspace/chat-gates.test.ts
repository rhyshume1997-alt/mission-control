import { test } from "node:test";
import assert from "node:assert/strict";
import { authorOptions, canUseChat, chatGptProblem, reviewerOptions, toolLabel } from "./chat-gates.ts";

test("only a signed-in operator gets the chat; a viewer or an unknown session does not", () => {
  assert.equal(canUseChat({ authenticated: true, role: "operator" }), true);
  assert.equal(canUseChat({ authenticated: true, role: "viewer" }), false);
  assert.equal(canUseChat({ authenticated: true }), false, "a session with no role is not assumed to be the owner");
  assert.equal(canUseChat({ authenticated: false, role: "operator" }), false);
  assert.equal(canUseChat({ authenticated: false }), false, "while the session is still being checked, nothing is called");
});

test("ChatGPT can do the work once signed in, is shown but disabled until then, and is never a reviewer", () => {
  const before = authorOptions(["claude_code", "codex"]);
  assert.deepEqual(before.find((o) => o.value === "chatgpt"), { value: "chatgpt", label: "ChatGPT (needs sign-in)", disabled: true });
  const after = authorOptions(["claude_code", "codex", "chatgpt"]);
  assert.deepEqual(after.find((o) => o.value === "chatgpt"), { value: "chatgpt", label: "ChatGPT", disabled: false });
  assert.equal(after.find((o) => o.value === "gemini")?.disabled, true, "other tools still follow what is installed");
  for (const installed of [[], ["chatgpt"], ["claude_code", "codex", "chatgpt"]]) {
    assert.ok(!reviewerOptions(installed).some((o) => o.value === "chatgpt"), "ChatGPT is never offered as a reviewer");
  }
  assert.equal(toolLabel("chatgpt"), "ChatGPT");
  assert.equal(toolLabel("codex"), "Codex");
});

test("ChatGPT stays read-only, never reviews and is not checked by Codex", () => {
  const ok = { author: "chatgpt", reviewer: "claude_code", repo: null, profile: "read_only" };
  assert.equal(chatGptProblem(ok), null);
  assert.equal(chatGptProblem({ ...ok, profile: "research" }), null);
  assert.match(chatGptProblem({ ...ok, repo: "mission-control" }) ?? "", /read-only/);
  assert.match(chatGptProblem({ ...ok, profile: "develop" }) ?? "", /read-only/);
  assert.match(chatGptProblem({ ...ok, reviewer: "codex" }) ?? "", /same provider family/);
  assert.match(chatGptProblem({ author: "claude_code", reviewer: "chatgpt", repo: null, profile: "read_only" }) ?? "", /cannot review/);
  assert.equal(chatGptProblem({ author: "claude_code", reviewer: "codex", repo: "x", profile: "develop" }), null, "other tools are unaffected");
});
