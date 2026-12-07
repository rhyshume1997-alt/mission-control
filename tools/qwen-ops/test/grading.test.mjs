import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { gradeOpStep, gradePromptStep, opCommand, parseEvidence, taskState } from "../lib/grading.mjs";
import { collectEvents } from "../lib/opencode.mjs";

const ROOT = "C:/tools/qwen-ops";
const NONCE = "n-0123456789abcdef";
const command = opCommand(ROOT, "windows.disk", "e30", NONCE);
const evidence = (over = {}) => JSON.stringify({ qwenOpsEvidence: 1, op: "windows.disk", nonce: NONCE, at: "2026-12-07T00:00:00Z", ok: true, result: { drives: [] }, ...over });
const bash = (cmd, status, output) => ({ tool: "bash", status, input: { command: cmd, description: "x" }, output });

describe("grading free-text steps (the file queue)", () => {
  it("keeps the runner's three outcomes", () => {
    assert.equal(gradePromptStep([{ tool: "bash", status: "completed" }]), "verified: tool output recorded");
    assert.equal(gradePromptStep([{ tool: "bash", status: "error" }]), "refused or failed: see tools");
    assert.equal(gradePromptStep([]), "unverified: Qwen made no tool call in this step");
    assert.equal(gradePromptStep(undefined), "unverified: Qwen made no tool call in this step");
  });
});

describe("grading allowlisted operations from tool events", () => {
  it("builds one exact command with forward slashes", () => {
    assert.equal(opCommand("C:\\tools\\qwen-ops\\", "windows.disk", "e30", NONCE), `node C:/tools/qwen-ops/ops/run-op.mjs windows.disk e30 ${NONCE}`);
  });

  it("verifies a step only when the exact command completed and printed this step's evidence", () => {
    const g = gradeOpStep({ command, op: "windows.disk", nonce: NONCE }, [bash(command, "completed", evidence())]);
    assert.equal(g.status, "verified");
    assert.deepEqual(g.evidence.result, { drives: [] });
  });

  it("calls a step unverified when Qwen only says it ran it", () => {
    const g = gradeOpStep({ command, op: "windows.disk", nonce: NONCE }, []);
    assert.equal(g.status, "unverified");
    assert.match(g.reason, /no matching tool call/);
  });

  it("does not accept a different command, even one that prints convincing evidence", () => {
    const other = `${command} && whoami`;
    assert.equal(gradeOpStep({ command, op: "windows.disk", nonce: NONCE }, [bash(other, "completed", evidence())]).status, "unverified");
    assert.equal(gradeOpStep({ command, op: "windows.disk", nonce: NONCE }, [bash(`echo '${evidence()}'`, "completed", evidence())]).status, "unverified");
    assert.equal(gradeOpStep({ command, op: "windows.disk", nonce: NONCE }, [{ tool: "write", status: "completed", input: { command }, output: evidence() }]).status, "unverified");
  });

  it("does not accept evidence from another step or operation", () => {
    assert.equal(gradeOpStep({ command, op: "windows.disk", nonce: NONCE }, [bash(command, "completed", evidence({ nonce: "n-ffffffffffffffff" }))]).status, "unverified");
    assert.equal(gradeOpStep({ command, op: "windows.disk", nonce: NONCE }, [bash(command, "completed", evidence({ op: "windows.memory" }))]).status, "unverified");
    assert.equal(gradeOpStep({ command, op: "windows.disk", nonce: NONCE }, [bash(command, "completed", "Disk is fine.")]).status, "unverified");
  });

  it("reports a failed operation as failed and a refused command as refused", () => {
    assert.equal(gradeOpStep({ command, op: "windows.disk", nonce: NONCE }, [bash(command, "completed", evidence({ ok: false, error: "timed out" }))]).status, "failed");
    assert.equal(gradeOpStep({ command, op: "windows.disk", nonce: NONCE }, [bash(command, "error", "permission denied")]).status, "refused");
  });

  it("tolerates whitespace differences and output before the evidence line", () => {
    const spaced = command.replace(/ /g, "  ");
    assert.equal(gradeOpStep({ command, op: "windows.disk", nonce: NONCE }, [bash(spaced, "completed", `warning: something\n${evidence()}\n`)]).status, "verified");
    assert.equal(parseEvidence("{\"qwenOpsEvidence\":2}"), null);
  });

  it("grades a task: done only when every step is verified", () => {
    assert.equal(taskState(["verified", "verified"]), "done");
    assert.equal(taskState(["verified", "unverified"]), "unverified");
    assert.equal(taskState(["verified", "failed"]), "failed");
    assert.equal(taskState(["refused"]), "failed");
    assert.equal(taskState([]), "unverified");
  });

  it("reads tool events from OpenCode's JSON stream", () => {
    const lines = [
      JSON.stringify({ sessionID: "ses_1", part: { type: "tool", tool: "bash", state: { status: "running", input: { command } } } }),
      JSON.stringify({ sessionID: "ses_1", part: { type: "tool", tool: "bash", state: { status: "completed", input: { command }, output: evidence() } } }),
      JSON.stringify({ part: { type: "text", text: "Done." } }),
      JSON.stringify({ part: { type: "step-finish", tokens: { input: 10, output: 3 } } }),
      "not json",
    ];
    const r = collectEvents(lines);
    assert.equal(r.session, "ses_1");
    assert.equal(r.tools.length, 1, "only finished tool calls count");
    assert.equal(r.text, "Done.");
    assert.equal(r.tokensIn, 10);
    assert.equal(gradeOpStep({ command, op: "windows.disk", nonce: NONCE }, r.tools).status, "verified");
  });
});
