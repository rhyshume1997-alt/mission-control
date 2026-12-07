// The closed list of operations Qwen Ops may run, with typed parameters. Nothing outside this list runs: there is no
// free-form shell, no administrator operation and nothing that reads a secret. Each operation is run by ops/run-op.mjs,
// which validates its parameters again before anything starts, so a model cannot widen an operation by how it asks.
//
// Plain JavaScript with no dependencies, because it also runs in the installed copy outside the repository.

/** Parameter types. Every parameter is optional unless `required` is set; unknown parameters are refused. */
const int = (min, max, dflt) => ({ type: "int", min, max, default: dflt });
const oneOf = (values, dflt) => ({ type: "enum", values, default: dflt });
const relPath = (required = true) => ({ type: "relpath", required });
const text = (max) => ({ type: "text", max, required: true });

/**
 * kind:
 * - probe: a section of ops/probe.mjs (read-only);
 * - powershell: a named script in ops/scripts (read-only, runs unelevated);
 * - tailscale: `tailscale status --json`, summarised without addresses or keys (read-only);
 * - workspace: a file operation inside the Qwen Ops workspace folder only;
 * - npm: an npm script in an owner-listed repository, through the heavy-step gate.
 * readOnly: true only if the operation cannot change anything. Requests from Sys may run read-only operations on the owner's
 * standing authority; anything else needs the owner's approval in Mission Control.
 */
export const OPS = {
  "probe.health": { kind: "probe", section: "health", readOnly: true, timeoutMs: 20_000, params: {}, summary: "Mission Control's health endpoint" },
  "probe.worker": { kind: "probe", section: "worker", readOnly: true, timeoutMs: 30_000, params: {}, summary: "The desktop worker's process and recent log" },
  "probe.resources": { kind: "probe", section: "resources", readOnly: true, timeoutMs: 30_000, params: {}, summary: "RAM, GPU, disks and loaded models" },
  "probe.homelab": { kind: "probe", section: "homelab", readOnly: true, timeoutMs: 45_000, params: {}, summary: "The Lenovo's read-only report, through its restricted key" },
  "probe.config": { kind: "probe", section: "config", readOnly: true, timeoutMs: 20_000, params: {}, summary: "Owner items and blocked roadmap rows from the repository docs" },

  "windows.defender_status": { kind: "powershell", script: "defender-status.ps1", readOnly: true, timeoutMs: 60_000, params: {}, summary: "Defender's mode, protection switches and signature age" },
  "windows.security_center": { kind: "powershell", script: "security-center.ps1", readOnly: true, timeoutMs: 60_000, params: {}, summary: "Antivirus products registered with Windows Security Center" },
  "windows.firewall_profiles": { kind: "powershell", script: "firewall-profiles.ps1", readOnly: true, timeoutMs: 60_000, params: {}, summary: "Each firewall profile: on or off, default actions" },
  "windows.event_counts": { kind: "powershell", script: "event-counts.ps1", readOnly: true, timeoutMs: 90_000, params: { hours: int(1, 168, 24) }, summary: "Event counts by id in the System, Defender, firewall and Security logs (counts only, no messages)" },
  "windows.services": { kind: "powershell", script: "services.ps1", readOnly: true, timeoutMs: 60_000, params: {}, summary: "State of a fixed list of security-relevant services" },
  "windows.update_status": { kind: "powershell", script: "update-status.ps1", readOnly: true, timeoutMs: 60_000, params: {}, summary: "The latest installed updates and last boot time" },
  "windows.disk": { kind: "powershell", script: "disk.ps1", readOnly: true, timeoutMs: 30_000, params: {}, summary: "Used and free space per drive" },
  "windows.memory": { kind: "powershell", script: "memory.ps1", readOnly: true, timeoutMs: 30_000, params: {}, summary: "Free and total memory" },
  "tailscale.status": { kind: "tailscale", readOnly: true, timeoutMs: 30_000, params: {}, summary: "Tailnet devices by name, system and online state (no addresses or keys)" },

  "workspace.list": { kind: "workspace", action: "list", readOnly: true, timeoutMs: 10_000, params: { path: relPath(false) }, summary: "List a folder in the Qwen Ops workspace" },
  "workspace.read": { kind: "workspace", action: "read", readOnly: true, timeoutMs: 10_000, params: { path: relPath(), maxBytes: int(1, 200_000, 50_000) }, summary: "Read a text file in the Qwen Ops workspace" },
  "workspace.write": { kind: "workspace", action: "write", readOnly: false, timeoutMs: 10_000, params: { path: relPath(), text: text(100_000) }, summary: "Write a text file in the Qwen Ops workspace" },

  "repo.npm_test": {
    kind: "npm", readOnly: false, timeoutMs: 30 * 60_000,
    params: { repo: { type: "id", required: true }, script: oneOf(["test", "test:mission", "test:template", "test:collectors"], "test") },
    summary: "Run an npm test script in an owner-listed repository, one heavy step at a time",
  },
};

export const OP_IDS = Object.keys(OPS);
export const READ_ONLY_OPS = OP_IDS.filter((id) => OPS[id].readOnly);

const ID = /^[a-z][a-z0-9-]{1,31}$/;
const OP_ID = /^[a-z]+\.[a-z_]+$/;
// A path inside the workspace: plain segments only, no drive, no root, no "..", no hidden or reserved names.
const SEGMENT = /^(?!\.)[A-Za-z0-9 _.-]{1,80}$/;
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i;

export function checkRelPath(value) {
  if (typeof value !== "string" || value.length === 0 || value.length > 200) return null;
  const parts = value.replace(/\\/g, "/").split("/");
  if (parts.some((p) => !SEGMENT.test(p) || p.endsWith(".") || p.endsWith(" ") || RESERVED.test(p))) return null;
  return parts.join("/");
}

/**
 * Validates an operation request. Returns `{ ok: true, op, params }` with defaults filled in, or `{ ok: false, reason }`.
 * The reason is a fixed phrase plus the parameter name, never the rejected value.
 */
export function validateOp(opId, params) {
  if (typeof opId !== "string" || !OP_ID.test(opId) || !Object.hasOwn(OPS, opId)) return { ok: false, reason: "not on the allowlist" };
  const def = OPS[opId];
  if (params === undefined || params === null) params = {};
  if (typeof params !== "object" || Array.isArray(params)) return { ok: false, reason: "parameters must be an object" };
  const out = {};
  for (const key of Object.keys(params)) if (!Object.hasOwn(def.params, key)) return { ok: false, reason: `unknown parameter: ${key.slice(0, 40)}` };
  for (const [key, spec] of Object.entries(def.params)) {
    const v = params[key];
    if (v === undefined) {
      if (spec.required) return { ok: false, reason: `missing parameter: ${key}` };
      if (spec.default !== undefined) out[key] = spec.default;
      continue;
    }
    if (spec.type === "int") {
      if (!Number.isSafeInteger(v) || v < spec.min || v > spec.max) return { ok: false, reason: `parameter ${key} must be a whole number from ${spec.min} to ${spec.max}` };
      out[key] = v;
    } else if (spec.type === "enum") {
      if (!spec.values.includes(v)) return { ok: false, reason: `parameter ${key} must be one of ${spec.values.join(", ")}` };
      out[key] = v;
    } else if (spec.type === "id") {
      if (typeof v !== "string" || !ID.test(v)) return { ok: false, reason: `parameter ${key} must be a short lower-case id` };
      out[key] = v;
    } else if (spec.type === "relpath") {
      const p = checkRelPath(v);
      if (p === null) return { ok: false, reason: `parameter ${key} must be a plain path inside the workspace` };
      out[key] = p;
    } else if (spec.type === "text") {
      // eslint-disable-next-line no-control-regex -- refusing control characters is the point
      if (typeof v !== "string" || v.length > spec.max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(v)) return { ok: false, reason: `parameter ${key} must be text of at most ${spec.max} characters` };
      out[key] = v;
    } else {
      return { ok: false, reason: `parameter ${key} has an unknown type` };
    }
  }
  return { ok: true, op: opId, params: out };
}

/** Parameters travel on the command line as base64url JSON, so no shell quoting is involved. */
export const encodeParams = (params) => Buffer.from(JSON.stringify(params ?? {}), "utf8").toString("base64url");
export function decodeParams(arg) {
  if (typeof arg !== "string" || arg.length > 200_000 || !/^[A-Za-z0-9_-]*$/.test(arg)) return null;
  try { return JSON.parse(Buffer.from(arg, "base64url").toString("utf8")); } catch { return null; }
}
export const NONCE = /^n-[a-f0-9]{16}$/;
