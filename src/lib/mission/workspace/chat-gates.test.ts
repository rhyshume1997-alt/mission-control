import { test } from "node:test";
import assert from "node:assert/strict";
import { canUseChat } from "./chat-gates.ts";

test("only a signed-in operator gets the chat; a viewer or an unknown session does not", () => {
  assert.equal(canUseChat({ authenticated: true, role: "operator" }), true);
  assert.equal(canUseChat({ authenticated: true, role: "viewer" }), false);
  assert.equal(canUseChat({ authenticated: true }), false, "a session with no role is not assumed to be the owner");
  assert.equal(canUseChat({ authenticated: false, role: "operator" }), false);
  assert.equal(canUseChat({ authenticated: false }), false, "while the session is still being checked, nothing is called");
});
