// One OpenCode step in a task's session, run with Qwen Ops' own OpenCode settings and data folder. Returns the tool calls
// and text exactly as OpenCode's event stream reported them; grading (lib/grading.mjs) works from these, not from the text.
import { spawn } from "node:child_process";
import { join } from "node:path";

export const STEP_TIMEOUT_MS = 6 * 60_000;
export const clip = (s, n) => (typeof s === "string" && s.length > n ? s.slice(0, n) + `… [${s.length - n} more characters]` : s);

/** Parses OpenCode's JSON event lines into tool events, text and token counts. Exported for tests. */
export function collectEvents(lines, sessionId = null) {
  let session = sessionId, tokensIn = 0, tokensOut = 0;
  const tools = [], texts = [];
  for (const line of lines) {
    let e; try { e = JSON.parse(line); } catch { continue; }
    session ??= e.sessionID ?? null;
    const p = e.part ?? {};
    if (p.type === "tool" && p.state && (p.state.status === "completed" || p.state.status === "error")) {
      tools.push({ tool: p.tool, status: p.state.status, input: p.state.input, output: clip(p.state.output ?? p.state.error ?? "", 20_000) });
    } else if (p.type === "text" && p.text) texts.push(p.text);
    else if (p.type === "step-finish") { tokensIn += p.tokens?.input ?? 0; tokensOut += p.tokens?.output ?? 0; }
  }
  return { session, tools, text: texts.join("\n").trim(), tokensIn, tokensOut };
}

export function runStep({ cli, root, workspace }, sessionTitle, sessionId, prompt) {
  return new Promise((resolve) => {
    const cliArgs = ["run", "--standalone", "--archived", "--format", "json", "--agent", "ops", "--title", sessionTitle];
    if (sessionId) cliArgs.push("--session", sessionId);
    cliArgs.push(prompt);
    const child = spawn(cli, cliArgs, {
      cwd: workspace, windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, OPENCODE_CONFIG: join(root, "opencode.json"), XDG_DATA_HOME: join(root, "data"), OPENCODE_DISABLE_AUTOUPDATE: "1", OPENCODE_DISABLE_CLAUDE_CODE: "1" },
    });
    let buf = "";
    const lines = [];
    const timer = setTimeout(() => child.kill(), STEP_TIMEOUT_MS);
    child.stdout.on("data", (d) => {
      buf += d.toString("utf8");
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) { lines.push(buf.slice(0, nl)); buf = buf.slice(nl + 1); }
    });
    let stderr = "";
    child.stderr.on("data", (d) => { stderr = clip(stderr + d.toString("utf8"), 4000); });
    child.on("error", () => { /* reported through close */ });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      if (buf) lines.push(buf);
      const r = collectEvents(lines, sessionId ?? null);
      resolve({ ...r, code, timedOut: signal !== null, stderr: code === 0 ? undefined : stderr });
    });
  });
}

export const STEP_PREFIX = "Do this step now using your tools. Make the tool call first; do not describe a result you have not received.\n\nStep: ";
/** The prompt for an allowlisted operation: one exact command, nothing to interpret. */
export const opPrompt = (command) => `${STEP_PREFIX}Run this exact shell command and nothing else, then stop: ${command}`;
