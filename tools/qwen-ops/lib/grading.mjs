// Grading Qwen's steps from the tool events OpenCode recorded, never from what Qwen says it did.
//
// Qwen has been seen describing a result it never fetched, and claiming a refusal it never met. So a step is only
// "verified" when OpenCode's event stream holds the matching tool call with real output. For an allowlisted operation the
// match is strict: the exact command the runner asked for, completed, and printing an evidence record from ops/run-op.mjs
// with the same operation and the step's one-time nonce (so output from an earlier step cannot be passed off as this one).

/** Grades a free-text step (the file queue). Kept identical to the runner's original wording. */
export function gradePromptStep(tools) {
  const list = Array.isArray(tools) ? tools : [];
  const ok = list.filter((t) => t && t.status === "completed").length;
  if (ok > 0) return "verified: tool output recorded";
  if (list.length) return "refused or failed: see tools";
  return "unverified: Qwen made no tool call in this step";
}

const squash = (s) => String(s ?? "").trim().replace(/\s+/g, " ");

/** The single command line the runner asks Qwen to run for an operation. Paths use forward slashes. */
export function opCommand(root, opId, encodedParams, nonce) {
  const runOp = `${String(root).replace(/\\/g, "/").replace(/\/+$/, "")}/ops/run-op.mjs`;
  return `node ${runOp} ${opId} ${encodedParams || "e30"} ${nonce}`;
}

/** The evidence record run-op.mjs prints as its last line, or null. */
export function parseEvidence(output) {
  if (typeof output !== "string") return null;
  const lines = output.trim().split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0 && i >= lines.length - 3; i--) {
    try {
      const e = JSON.parse(lines[i]);
      if (e && e.qwenOpsEvidence === 1 && typeof e.op === "string" && typeof e.nonce === "string" && typeof e.ok === "boolean") return e;
    } catch { /* not this line */ }
  }
  return null;
}

const isShell = (t) => t && (t.tool === "bash" || t.tool === "shell");
const commandOf = (t) => (t && t.input && typeof t.input === "object" ? t.input.command : undefined);

/**
 * Grades one operation step against the tool events of that step.
 * Returns { status: "verified" | "failed" | "refused" | "unverified", evidence, reason }.
 * - verified: the exact command completed and printed this step's evidence with ok = true;
 * - failed: the exact command ran and its evidence says the operation failed (or it timed out);
 * - refused: the exact command was attempted and OpenCode refused or errored before it printed evidence;
 * - unverified: no tool event matches, whatever Qwen's text says.
 */
export function gradeOpStep({ command, op, nonce }, tools) {
  const want = squash(command);
  const matching = (Array.isArray(tools) ? tools : []).filter((t) => isShell(t) && squash(commandOf(t)) === want);
  for (const t of matching) {
    if (t.status !== "completed") continue;
    const e = parseEvidence(t.output);
    if (!e || e.op !== op || e.nonce !== nonce) continue;
    return e.ok
      ? { status: "verified", evidence: e, reason: "the operation ran and its output was recorded" }
      : { status: "failed", evidence: e, reason: "the operation ran and reported a failure" };
  }
  if (matching.some((t) => t.status === "error")) return { status: "refused", evidence: null, reason: "the command was attempted and refused or failed before it reported" };
  if (matching.length) return { status: "unverified", evidence: null, reason: "the command ran but printed no evidence for this step" };
  return { status: "unverified", evidence: null, reason: "no matching tool call was recorded in this step" };
}

/** A task's state from its graded steps: failed if any failed, done only if every step is verified, else unverified. */
export function taskState(statuses) {
  if (!statuses.length) return "unverified";
  if (statuses.some((s) => s === "failed" || s === "refused")) return "failed";
  return statuses.every((s) => s === "verified") ? "done" : "unverified";
}
