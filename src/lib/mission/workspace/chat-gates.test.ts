import { test } from "node:test";
import assert from "node:assert/strict";
import { authorOptions, cacheKey, canUseChat, chatGptProblem, latestToolExecution, loginIdentity, reviewerOptions, toolLabel, visibleHop } from "./chat-gates.ts";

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

test("the hop suggestion shows only for the latest tool reply in the chat", () => {
  const thread = [
    { id: "u1", adapter: null },
    { id: "r1", adapter: "execution" },
    { id: "u2", adapter: null },
    { id: "r2", adapter: "execution" },
    { id: "u3", adapter: null },
    { id: "r3", adapter: "anthropic" },
  ];
  const executions = [{ id: "e2", replyId: "r2" }, { id: "e1", replyId: "r1" }];
  assert.equal(latestToolExecution(thread, executions), "e2", "a later model reply does not count as a tool reply");
  const hop = (sourceExecution: string) => ({ id: "h", sourceExecution });
  assert.deepEqual(visibleHop(hop("e2"), thread, executions), hop("e2"));
  assert.equal(visibleHop(hop("e1"), thread, executions), null, "an earlier tool reply gets no card");
  assert.equal(visibleHop(hop("e9"), thread, executions), null, "a job not in this thread gets no card");
  assert.equal(visibleHop(hop("e2"), thread.slice(0, 2), executions), null, "on a branch where e2's reply is not shown, e1's is the latest");
  assert.equal(visibleHop(null, thread, executions), null);
  assert.equal(latestToolExecution([{ id: "u1", adapter: null }], executions), null);
  assert.equal(latestToolExecution([{ id: "rx", adapter: "execution" }], executions), null, "a reply with no known job is not a tool reply");
});

test("cached chat lists and search results are keyed to the login: another account, another role or signing out is a different key", () => {
  const owner = loginIdentity({ authenticated: true, email: "owner@example.test", role: "operator" });
  assert.equal(owner, loginIdentity({ authenticated: true, email: "owner@example.test", role: "operator" }), "the same login keeps its cache");
  assert.notEqual(owner, loginIdentity({ authenticated: true, email: "second@example.test", role: "operator" }), "a second operator account");
  assert.notEqual(owner, loginIdentity({ authenticated: true, email: "owner@example.test", role: "viewer" }), "the same account as a viewer");
  assert.equal(loginIdentity({ authenticated: false }), "out");
  assert.equal(loginIdentity({ authenticated: false, email: "owner@example.test", role: "operator" }), "out", "signed out keeps nothing");
});

test("the cache key moves on with the session generation, so the same account signing back in does not reuse the last one's", () => {
  const a = { authenticated: true, email: "a@example.test", role: "operator" };
  assert.equal(cacheKey(a, 3), cacheKey(a, 3));
  assert.notEqual(cacheKey(a, 3), cacheKey(a, 4), "same account, new session");
  assert.notEqual(cacheKey(a, 3), cacheKey({ ...a, email: "b@example.test" }, 3));
  assert.notEqual(cacheKey({ authenticated: false }, 3), cacheKey(a, 3));
});
