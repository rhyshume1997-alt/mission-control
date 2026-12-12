/**
 * Read-only diagnosis of "chatgpt not available" / "chatgpt (not verified)". See docs/CHATGPT-EXECUTOR.md.
 *
 *   node scripts/diagnose-chatgpt.ts [--config <worker.json>] [--command <opencode-cli.exe>] [--prefix-arg <a>]... [--static]
 *
 * It signs in to nothing, stores no token, calls no API, changes no configuration and starts no job. `--config` reads only
 * whether ChatGPT is enabled, its command and its prefix arguments. The worker secret in that file is never read into
 * any output. `--static` runs no program at all and only checks files. Exit code 0 when every check passed, 1 when a
 * check failed or was skipped, 2 when the config file cannot be read.
 */
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { chatGptExecutor } from "../workers/desktop/executors.ts";
import { defaultChatGptCli } from "../workers/desktop/config.ts";
import { jobEnv } from "../workers/desktop/env.ts";
import { runQuick } from "../workers/desktop/process.ts";
import { diagnoseChatGpt, diagnosisTimeoutMs, fileProbe, readChatGptConfig, renderDiagnosis, type ChatGptConfigSlice, type Probe } from "../workers/desktop/chatgpt-diagnosis.ts";

const args = process.argv.slice(2);
const one = (name: string) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
const prefixFromCli = args.flatMap((a, i) => (a === "--prefix-arg" && args[i + 1] ? [args[i + 1]!] : []));
const staticOnly = args.includes("--static");

let configured: ChatGptConfigSlice | null = null;
const configPath = one("config");
if (configPath) {
  let text: string;
  try { text = readFileSync(configPath, "utf8"); } catch { console.error("diagnose-chatgpt: that config file could not be read"); process.exit(2); }
  try { configured = readChatGptConfig(text); } catch { console.error("diagnose-chatgpt: that config file could not be read as JSON"); process.exit(2); }
}
const command = one("command") ?? configured?.command ?? defaultChatGptCli();
const prefixArgs = args.includes("--prefix-arg") ? prefixFromCli : (configured?.prefixArgs ?? []);
// The same scrubbed environment the worker gives the check: no API keys or tokens pass, and no auto-update runs.
const env = { ...jobEnv({ tempDir: tmpdir(), emptyHooksDir: tmpdir() }), OPENCODE_DISABLE_AUTOUPDATE: "1" };
const probe: Probe = {
  ...fileProbe,
  run: (a) => runQuick(command, a, tmpdir(), env, diagnosisTimeoutMs(a)),
  envNames: () => Object.keys(process.env),
};

const findings = await diagnoseChatGpt({ command, prefixArgs, configured, staticOnly }, probe);
const lines = renderDiagnosis(findings, probe.envNames());
// What the worker itself would say, from its own check (including the 20 second give-up), unless no program may run.
if (!staticOnly && !findings.some((f) => f.id === "binary" && f.status === "fail")) {
  const info = await chatGptExecutor({ enabled: true, command, prefixArgs }).info(env, tmpdir());
  lines.splice(lines.length - 1, 0, `INFO  the worker's own check says: ${info.verified ? "verified" : `not verified: ${info.reason ?? "no reason given"}`}`);
}
for (const l of lines) console.log(l);
process.exitCode = findings.some((f) => f.status === "fail" || f.status === "skipped") ? 1 : 0;
