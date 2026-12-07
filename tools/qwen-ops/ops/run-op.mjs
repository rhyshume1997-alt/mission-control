// The only way Qwen Ops runs an operation:  node run-op.mjs <operation> <parameters as base64url JSON> <nonce>
//
// The operation must be on the closed allowlist (lib/allowlist.mjs) and its parameters must type-check; anything else is
// refused before anything starts. There is no free-form shell: each operation is a fixed program with fixed arguments.
// The last line printed is an evidence record carrying the operation, the step's nonce and the result, which the runner
// matches against OpenCode's tool events (lib/grading.mjs). Nothing here prints a credential.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { NONCE, OPS, decodeParams, validateOp } from "../lib/allowlist.mjs";
import { loadConfig } from "../lib/config.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const RESULT_CHARS = 16_000;

/** Runs a program with fixed arguments (no shell). Resolves { code, stdout, stderr, timedOut }. */
export function runFile(file, args, { timeoutMs, cwd } = {}) {
  return new Promise((resolve) => {
    execFile(file, args, { cwd, timeout: timeoutMs, windowsHide: true, maxBuffer: 8 * 1024 * 1024, encoding: "utf8" }, (error, stdout, stderr) => {
      resolve({ code: error ? (typeof error.code === "number" ? error.code : 1) : 0, stdout: String(stdout ?? ""), stderr: String(stderr ?? "").slice(0, 2000), timedOut: Boolean(error && error.killed) });
    });
  });
}

const psEncoded = (script, args) => {
  const call = `& {\n${script}\n} ${args}`;
  return Buffer.from(call, "utf16le").toString("base64");
};

function insideWorkspace(workspace, rel) {
  const base = realpathSync(workspace);
  const target = join(base, rel);
  const r = relative(base, target);
  if (r.startsWith("..") || isAbsolute(r)) return null;
  return { base, target };
}

/** Checks that no existing part of the path is a link out of the workspace. */
function realInside(base, target) {
  let p = target;
  while (!existsSync(p)) p = dirname(p);
  const real = realpathSync(p);
  const r = relative(base, real);
  return !(r.startsWith("..") || isAbsolute(r));
}

async function workspaceOp(def, params, config) {
  mkdirSync(config.workspace, { recursive: true });
  const loc = insideWorkspace(config.workspace, params.path ?? ".");
  if (!loc || !realInside(loc.base, loc.target)) return { ok: false, error: "the path is outside the workspace" };
  if (def.action === "list") {
    if (!existsSync(loc.target) || !statSync(loc.target).isDirectory()) return { ok: false, error: "no such folder in the workspace" };
    const entries = readdirSync(loc.target, { withFileTypes: true }).slice(0, 500).map((d) => ({ name: d.name, folder: d.isDirectory() }));
    return { ok: true, result: { entries } };
  }
  if (def.action === "read") {
    if (!existsSync(loc.target) || !statSync(loc.target).isFile()) return { ok: false, error: "no such file in the workspace" };
    const buf = readFileSync(loc.target);
    return { ok: true, result: { bytes: buf.length, text: buf.subarray(0, params.maxBytes).toString("utf8"), truncated: buf.length > params.maxBytes } };
  }
  if (def.action === "write") {
    if (existsSync(loc.target) && lstatSync(loc.target).isSymbolicLink()) return { ok: false, error: "the path is a link" };
    mkdirSync(dirname(loc.target), { recursive: true });
    if (!realInside(loc.base, dirname(loc.target))) return { ok: false, error: "the path is outside the workspace" };
    writeFileSync(loc.target, params.text, "utf8");
    return { ok: true, result: { written: params.path, bytes: Buffer.byteLength(params.text) } };
  }
  return { ok: false, error: "unknown workspace action" };
}

function lastJson(stdout) {
  const t = stdout.trim();
  try { return JSON.parse(t); } catch { /* fall through */ }
  const start = t.indexOf("{");
  if (start >= 0) { try { return JSON.parse(t.slice(start)); } catch { /* not JSON */ } }
  return null;
}

/** Summarises `tailscale status --json` to names, systems and online state. Addresses and keys are dropped. */
export function summariseTailscale(status) {
  if (!status || typeof status !== "object") return null;
  const peer = (p) => ({ name: String(p?.HostName ?? "").slice(0, 63), os: String(p?.OS ?? "").slice(0, 20), online: p?.Online === true, lastSeen: typeof p?.LastSeen === "string" ? p.LastSeen.slice(0, 40) : null });
  const peers = Object.values(status.Peer ?? {}).slice(0, 100).map(peer);
  return { backendState: String(status.BackendState ?? "").slice(0, 20), self: status.Self ? peer(status.Self) : null, peerCount: peers.length, peers };
}

/**
 * Runs one validated operation. `exec` is injectable for tests. Returns { ok, result?, error?, exitCode? }.
 */
export async function execute(opId, params, { config = loadConfig(), exec = runFile } = {}) {
  const def = OPS[opId];
  if (def.kind === "probe") {
    const r = await exec(process.execPath, [join(HERE, "probe.mjs"), def.section], { timeoutMs: def.timeoutMs });
    const parsed = lastJson(r.stdout);
    return r.code === 0 && parsed ? { ok: true, result: parsed.result ?? parsed } : { ok: false, exitCode: r.code, error: r.timedOut ? "timed out" : (parsed?.error ?? "the probe failed") };
  }
  if (def.kind === "powershell") {
    const script = readFileSync(join(HERE, "scripts", def.script), "utf8");
    const args = opId === "windows.event_counts" ? `-Hours ${Number(params.hours)}` : "";
    const r = await exec("powershell", ["-NoProfile", "-NonInteractive", "-EncodedCommand", psEncoded(script, args)], { timeoutMs: def.timeoutMs });
    const parsed = lastJson(r.stdout);
    return r.code === 0 && parsed ? { ok: true, result: parsed } : { ok: false, exitCode: r.code, error: r.timedOut ? "timed out" : "the script failed or printed no result" };
  }
  if (def.kind === "tailscale") {
    const r = await exec("tailscale", ["status", "--json"], { timeoutMs: def.timeoutMs });
    const summary = r.code === 0 ? summariseTailscale(lastJson(r.stdout)) : null;
    return summary ? { ok: true, result: summary } : { ok: false, exitCode: r.code, error: r.timedOut ? "timed out" : "tailscale status could not be read" };
  }
  if (def.kind === "workspace") return workspaceOp(def, params, config);
  if (def.kind === "npm") {
    const repo = config.repos[params.repo];
    if (!repo) return { ok: false, error: "that repository is not on the owner's list" };
    if (!config.heavyScript) return { ok: false, error: "the heavy-step gate is not configured" };
    const r = await exec("bash", [config.heavyScript, `qwen-ops-${params.repo}`, "npm", "run", params.script], { timeoutMs: def.timeoutMs, cwd: repo });
    if (r.code === 75) return { ok: false, exitCode: 75, error: "not run: the heavy-step gate did not get the lock or enough free memory" };
    const tail = r.stdout.split(/\r?\n/).filter(Boolean).slice(-40);
    return { ok: r.code === 0, exitCode: r.code, result: { script: params.script, outputTail: tail }, error: r.code === 0 ? undefined : (r.timedOut ? "timed out" : "the tests failed") };
  }
  return { ok: false, error: "unknown operation kind" };
}

function clipResult(result) {
  if (result === undefined) return undefined;
  const s = JSON.stringify(result);
  return s.length <= RESULT_CHARS ? result : { truncated: true, text: s.slice(0, RESULT_CHARS) };
}

/** Validates and runs, and returns the evidence record. Never throws. */
export async function runOp(opId, encodedParams, nonce, options = {}) {
  const started = Date.now();
  const base = { qwenOpsEvidence: 1, op: String(opId).slice(0, 60), nonce: String(nonce).slice(0, 40), at: new Date(started).toISOString() };
  if (!NONCE.test(String(nonce))) return { ...base, ok: false, refused: true, error: "the step nonce is missing or malformed" };
  const params = decodeParams(encodedParams);
  if (params === null) return { ...base, ok: false, refused: true, error: "the parameters could not be read" };
  const v = validateOp(opId, params);
  if (!v.ok) return { ...base, ok: false, refused: true, error: `refused: ${v.reason}` };
  const paramsSha256 = createHash("sha256").update(JSON.stringify(v.params)).digest("hex");
  try {
    const r = await execute(v.op, v.params, options);
    return { ...base, paramsSha256, ms: Date.now() - started, ok: r.ok, exitCode: r.exitCode, result: clipResult(r.result), error: r.error };
  } catch (e) {
    return { ...base, paramsSha256, ms: Date.now() - started, ok: false, error: `the operation failed: ${String(e?.code ?? "error").slice(0, 40)}` };
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  const [opId, encoded, nonce, ...extra] = process.argv.slice(2);
  const evidence = extra.length ? { qwenOpsEvidence: 1, op: String(opId), nonce: String(nonce), ok: false, refused: true, error: "unexpected extra arguments" } : await runOp(opId, encoded, nonce);
  // Always exit 0: the evidence record says whether the operation succeeded, so OpenCode records the output either way.
  console.log(JSON.stringify(evidence));
}
