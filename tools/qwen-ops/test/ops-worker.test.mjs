import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { extractCalls } from "../ops/toolcall-adapter.mjs";
import { executeTask } from "../ops-worker.mjs";

const ROOT = "C:/tools/qwen-ops";
let n = 0;
const nonce = () => `n-${(++n).toString(16).padStart(16, "0")}`;
const commandIn = (prompt) => prompt.slice(prompt.indexOf("node "));

/** A stand-in for Qwen and OpenCode: `behaviour(command)` decides what tool events the step produces. */
function fakeQwen(behaviour) {
  const prompts = [];
  return {
    prompts,
    runStep: async (prompt, session) => { prompts.push(prompt); return { session: session ?? "ses_x", tools: behaviour(commandIn(prompt)), text: "Done, all good." }; },
  };
}
const evidenceFor = (command, ok = true) => {
  const [, , op, , nonceValue] = command.split(" ");
  return JSON.stringify({ qwenOpsEvidence: 1, op, nonce: nonceValue, ok, result: { fine: true } });
};
const allowAll = { start: async () => true };

describe("the ops worker's task loop", () => {
  it("has Qwen run each step as one exact command and verifies it from the tool events", async () => {
    const q = fakeQwen((cmd) => [{ tool: "bash", status: "completed", input: { command: cmd }, output: evidenceFor(cmd) }]);
    const r = await executeTask({ steps: [{ op: "windows.disk", params: {} }, { op: "windows.event_counts", params: { hours: 2 } }] }, { api: allowAll, runStep: q.runStep, root: ROOT, nonce });
    assert.equal(r.state, "done");
    assert.deepEqual(r.steps.map((s) => s.status), ["verified", "verified"]);
    assert.match(q.prompts[0], /Run this exact shell command and nothing else/);
    assert.match(q.prompts[0], /node C:\/tools\/qwen-ops\/ops\/run-op\.mjs windows\.disk e30 n-[0-9a-f]{16}$/);
    assert.match(r.steps[0].evidence, /"fine":true/);
  });

  it("marks a step unverified when Qwen answers without a tool call, and the task with it", async () => {
    const q = fakeQwen(() => []);
    const r = await executeTask({ steps: [{ op: "windows.disk", params: {} }] }, { api: allowAll, runStep: q.runStep, root: ROOT, nonce });
    assert.equal(r.steps[0].status, "unverified");
    assert.equal(r.state, "unverified");
    assert.doesNotMatch(r.steps[0].evidence, /all good/, "Qwen's own words are never passed on as evidence");
  });

  it("refuses a step outside the allowlist without asking Qwen at all", async () => {
    const q = fakeQwen(() => []);
    const r = await executeTask({ steps: [{ op: "shell.exec", params: { command: "whoami" } }, { op: "windows.event_counts", params: { hours: "lots" } }] }, { api: allowAll, runStep: q.runStep, root: ROOT, nonce });
    assert.deepEqual(r.steps.map((s) => s.status), ["refused", "refused"]);
    assert.equal(q.prompts.length, 0);
    assert.equal(r.state, "failed");
  });

  it("stops before the next step when Mission Control's start check refuses", async () => {
    let calls = 0;
    const api = { start: async () => (++calls === 1 ? true : "cancelled") };
    const q = fakeQwen((cmd) => [{ tool: "bash", status: "completed", input: { command: cmd }, output: evidenceFor(cmd) }]);
    const r = await executeTask({ steps: [{ op: "windows.disk", params: {} }, { op: "windows.memory", params: {} }] }, { api, runStep: q.runStep, root: ROOT, nonce });
    assert.equal(r.stopped, "cancelled");
    assert.equal(q.prompts.length, 1);
  });

  it("keeps the adapter strict: only a pure call to an offered tool with declared arguments becomes a tool call", () => {
    const names = new Set(["bash"]);
    const schemas = new Map([["bash", { properties: { command: {}, description: {} } }]]);
    assert.deepEqual(extractCalls('```json\n{"name":"bash","arguments":{"command":"node x"}}\n```', names, schemas), [{ name: "bash", args: { command: "node x" } }]);
    assert.equal(extractCalls('Sure! {"name":"bash","arguments":{"command":"node x"}}', names, schemas), null);
    assert.equal(extractCalls('{"name":"webfetch","arguments":{"url":"x"}}', names, schemas), null);
    assert.equal(extractCalls('{"name":"bash","arguments":{"command":"x","sudo":true}}', names, schemas), null);
  });
});
