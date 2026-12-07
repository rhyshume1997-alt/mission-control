// Machine-specific settings for Qwen Ops, read from qwen-ops.local.json beside qwen-ops.mjs. That file is not in the
// repository (it names this machine's paths and hosts); qwen-ops.local.example.json shows its shape. It holds no secrets:
// the Mission Control credential is kept separately, encrypted with Windows DPAPI (see lib/credential.mjs).
import { existsSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

const DEFAULTS = {
  /** Mission Control's base URL, for the health probe and the ops worker. */
  missionControlUrl: null,
  /** The desktop worker's log, and a fragment of its command line, for the worker probe. */
  workerLog: null,
  workerCommandMatch: null,
  /** The restricted key and target for the Lenovo's forced-command report. Never the owner's personal key. */
  sshKey: null,
  sshTarget: null,
  /** The Mission Control repository's docs folder, for the config probe. */
  repoDocs: null,
  /** The heavy-step gate script (one heavy step at a time, only with enough free RAM). */
  heavyScript: null,
  /** Owner-listed repositories the npm test operation may run in: { id: absolute path }. */
  repos: {},
  /** OpenCode's command-line program (the desktop app's own copy). */
  opencodeCli: null,
};

export function loadConfig(root = ROOT) {
  const file = join(root, "qwen-ops.local.json");
  let raw = {};
  if (existsSync(file)) {
    try { raw = JSON.parse(readFileSync(file, "utf8")); } catch { throw new Error("qwen-ops.local.json is not valid JSON"); }
  }
  const config = { ...DEFAULTS, root, workspace: join(root, "workspace") };
  for (const key of Object.keys(DEFAULTS)) if (raw[key] !== undefined) config[key] = raw[key];
  const repos = {};
  for (const [id, path] of Object.entries(config.repos ?? {})) {
    if (/^[a-z][a-z0-9-]{1,31}$/.test(id) && typeof path === "string" && isAbsolute(path)) repos[id] = path;
  }
  config.repos = repos;
  return config;
}
