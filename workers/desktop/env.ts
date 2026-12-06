import { mkdirSync } from "node:fs";
import { join } from "node:path";

/**
 * The environment a job's child process gets. Nothing is inherited unless it is on this list, so API keys, tokens and
 * cloud credentials in the worker's own environment never reach a job. Each official CLI still finds its own sign-in,
 * because that lives in the user profile (USERPROFILE, HOME, APPDATA), which is on the list.
 */
export const allowedEnv = [
  "SystemRoot", "SYSTEMROOT", "SystemDrive", "SYSTEMDRIVE", "WINDIR", "windir", "ComSpec", "COMSPEC", "PATHEXT", "PATH", "Path",
  "USERPROFILE", "HOMEDRIVE", "HOMEPATH", "HOME", "APPDATA", "LOCALAPPDATA", "USERNAME", "USER", "LOGNAME",
  "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE", "OS", "LANG", "LC_ALL", "TZ", "SHELL",
  // System folder locations, not secrets. nvidia-smi cannot load NVML without ProgramFiles (found 6 December 2026).
  "ProgramFiles", "ProgramW6432",
] as const;

/** Never passed, even if an executor's extra environment asks for it. Their presence would switch a CLI to API billing. */
const forbidden = /(^|_)(API_?KEY|TOKEN|SECRET|PASSWORD|CREDENTIALS?|AUTH)($|_)|^AWS_|^AZURE_|^GOOGLE_|^GH_|^GITHUB_|^NPM_|^ANTHROPIC_|^OPENAI_|^GEMINI_/i;

export type JobEnvOptions = {
  /** The job's private temporary folder. */
  tempDir: string;
  /** An empty folder used as git's hooks path, so no repository hook can run. */
  emptyHooksDir: string;
  /** Executor-specific settings (for example the OpenCode config path). Checked against the forbidden list. */
  extra?: Record<string, string>;
  source?: NodeJS.ProcessEnv;
};

export function jobEnv(options: JobEnvOptions): Record<string, string> {
  const source = options.source ?? process.env;
  const env: Record<string, string> = {};
  for (const name of allowedEnv) {
    const value = source[name];
    if (typeof value === "string" && value.length > 0) env[name] = value;
  }
  env.TEMP = options.tempDir;
  env.TMP = options.tempDir;
  env.TMPDIR = options.tempDir;
  // Git: no hooks, no prompts, no system or global config that could add hooks or credential helpers, and pushes to the
  // usual remote go nowhere. Jobs never push; the owner reviews the branch.
  env.GIT_CONFIG_NOSYSTEM = "1";
  env.GIT_TERMINAL_PROMPT = "0";
  env.GIT_ASKPASS = "";
  env.GCM_INTERACTIVE = "never";
  const gitConfig: [string, string][] = [
    ["core.hooksPath", options.emptyHooksDir],
    ["credential.helper", ""],
    ["remote.origin.pushurl", "invalid://pushing-is-disabled-for-mission-jobs"],
    ["core.fsmonitor", "false"],
  ];
  env.GIT_CONFIG_COUNT = String(gitConfig.length);
  gitConfig.forEach(([key, value], i) => {
    env[`GIT_CONFIG_KEY_${i}`] = key;
    env[`GIT_CONFIG_VALUE_${i}`] = value;
  });
  for (const [name, value] of Object.entries(options.extra ?? {})) {
    if (forbidden.test(name)) throw new Error(`refusing to pass ${name} to a job`);
    env[name] = value;
  }
  return env;
}

/** Creates (if needed) and returns the empty hooks folder under the worker's data folder. */
export function emptyHooksDir(dataDir: string): string {
  const dir = join(dataDir, "empty-hooks");
  mkdirSync(dir, { recursive: true });
  return dir;
}
