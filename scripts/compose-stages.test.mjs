// Validates the Docker deployment for every commissioning stage, end to end up to the application's own config loader, and that
// reverting the environment file to off really turns every live switch back off. No daemon is needed: `docker compose config` only renders.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { envFor } from "../src/lib/mission/commissioning/env.ts";
import { loadConfig } from "../src/lib/mission/host/config.ts";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");
const hasCompose = spawnSync("docker", ["compose", "version"], { encoding: "utf8" }).status === 0;
// These install-host.sh checks need real POSIX file modes (a 600 env file, a 700 credential folder). NTFS under Git Bash reports every file as
// 644 or 755, so they cannot pass there; on Windows they are SKIPPED (not run) with that reason, and they run on Linux and macOS.
const posixOnly = process.platform === "win32" ? { skip: "needs real POSIX file modes; NTFS reports 644/755 (NOT RUN on Windows)" } : null;
const opts = { skip: hasCompose ? false : "docker compose is not installed" };
const ORIGIN = "https://lenovo.example.ts.net";
const DESKTOP = "11111111-1111-4111-8111-111111111111";
const LAPTOP = "22222222-2222-4222-8222-222222222222";
const SWITCHES = ["MC_HARDWARE_LIVE", "MC_AI_RUNTIME_LIVE", "MC_AI_ACTIONS_LIVE", "MC_AGENTS_LIVE", "MC_BUSINESS_LIVE", "MC_NETWORK_LIVE"];

const tmp = mkdtempSync(join(tmpdir(), "mc-stage-"));
const envFile = (name, text) => { const p = join(tmp, name); writeFileSync(p, text, { mode: 0o600 }); chmodSync(p, 0o600); return p; };
// The tests render with a deliberately stripped environment, so no MC_* switch from the developer's shell can leak in. On Windows
// the Docker CLI finds its Compose plugin through the system folders named by these variables (they hold no settings of ours),
// so those few are passed through; without them `docker compose` is "unknown shorthand flag -f" before any file is read.
const SYSTEM_VARS = process.platform === "win32" ? ["SystemRoot", "windir", "ProgramFiles", "ProgramFiles(x86)", "ProgramW6432", "ProgramData", "ALLUSERSPROFILE", "COMSPEC"] : [];
const clean = { PATH: process.env.PATH, HOME: tmp, ...Object.fromEntries(SYSTEM_VARS.filter((k) => process.env[k]).map((k) => [k, process.env[k]])) };
function render(file, extra = [], env = clean) {
  const args = ["compose", ...(file ? ["--env-file", file] : []), "-f", "deploy/docker-compose.yml", ...extra, "config", "--format", "json"];
  const r = spawnSync("docker", args, { cwd: repo, env, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}
const containerEnv = (cfg) => cfg.services["mission-control"].environment;

// Each stage adds one switch to the previous ones, in the order the commissioning sequence enables them.
const stages = [
  ["hardware", { switches: ["hardware"], collectorIds: [DESKTOP], hardwareDevice: DESKTOP }],
  ["runtime inspection", { switches: ["hardware", "ai_inspect"], collectorIds: [DESKTOP], hardwareDevice: DESKTOP }],
  ["ai actions", { switches: ["hardware", "ai_inspect", "ai_actions"], collectorIds: [DESKTOP], hardwareDevice: DESKTOP }],
  ["agents", { switches: ["hardware", "ai_inspect", "ai_actions", "agents"], collectorIds: [DESKTOP], hardwareDevice: DESKTOP }],
  ["business", { switches: ["hardware", "ai_inspect", "ai_actions", "agents", "business"], collectorIds: [DESKTOP], hardwareDevice: DESKTOP }],
  ["network", { switches: ["hardware", "ai_inspect", "ai_actions", "agents", "business", "network"], collectorIds: [DESKTOP, LAPTOP], hardwareDevice: DESKTOP }],
];
const expectOn = { hardware: "MC_HARDWARE_LIVE", ai_inspect: "MC_AI_RUNTIME_LIVE", ai_actions: "MC_AI_ACTIONS_LIVE", agents: "MC_AGENTS_LIVE", business: "MC_BUSINESS_LIVE", network: "MC_NETWORK_LIVE" };

test("with no environment file every live switch is explicitly passed and off, and the application loads them as off", hasCompose ? {} : opts, () => {
  const env = containerEnv(render(null, [], { ...clean, MC_PUBLIC_ORIGIN: ORIGIN }));
  for (const s of SWITCHES) assert.equal(env[s], "0", `${s} must be passed and off`);
  assert.equal(env.MC_HARDWARE_COLLECTORS, "");
  assert.equal(env.MC_INTEGRATION_SECRET_DIR, "/run/integration-secrets");
  assert.equal(env.MC_OZO_INFERENCE, "0");
  const c = loadConfig({ ...env, NODE_ENV: "production" });
  assert.deepEqual([c.aiRuntimeLive, c.aiActionsLive, c.agentsLive, c.businessLive, c.networkLive], [false, false, false, false, false]);
  assert.equal(c.hardwareGrants.size, 0);
  assert.equal(c.integrationSecretDir, "/run/integration-secrets");
});

for (const [name, input] of stages) {
  test(`stage "${name}": the generated environment file reaches the container and the application honours exactly those switches`, hasCompose ? {} : opts, () => {
    const generated = envFor({ ...input, origin: ORIGIN });
    assert.equal(generated.ok, true, generated.ok ? "" : generated.errors.join("; "));
    const env = containerEnv(render(envFile(`stage-${name.replace(/\W/g, "")}.env`, generated.text)));
    const on = new Set(input.switches.map((s) => expectOn[s]));
    for (const s of SWITCHES) assert.equal(env[s], on.has(s) ? "1" : "0", `${s} at stage ${name}`);
    assert.equal(env.MC_PUBLIC_ORIGIN, ORIGIN);
    assert.equal(env.MC_HARDWARE_COLLECTORS, input.collectorIds.join(","));
    assert.equal(env.MC_AI_HARDWARE_DEVICE, input.hardwareDevice);
    const c = loadConfig({ ...env, NODE_ENV: "production" });
    assert.deepEqual([...c.hardwareGrants].sort(), [...input.collectorIds].sort(), "hardware allowlist reaches the collector grants");
    assert.equal(c.aiRuntimeLive, on.has("MC_AI_RUNTIME_LIVE"));
    assert.equal(c.aiActionsLive, on.has("MC_AI_ACTIONS_LIVE"));
    assert.equal(c.agentsLive, on.has("MC_AGENTS_LIVE"));
    assert.equal(c.businessLive, on.has("MC_BUSINESS_LIVE"));
    assert.equal(c.networkLive, on.has("MC_NETWORK_LIVE"));
  });
}

test("hardware collectors named without the hardware switch grant nothing", hasCompose ? {} : opts, () => {
  const env = containerEnv(render(envFile("collectors-only.env", `MC_PUBLIC_ORIGIN=${ORIGIN}\nMC_HARDWARE_COLLECTORS=${DESKTOP}\n`)));
  assert.equal(env.MC_HARDWARE_LIVE, "0");
  assert.equal(loadConfig({ ...env, NODE_ENV: "production" }).hardwareGrants.size, 0);
});

test("reverting the environment file to origin-only turns every switch and allowlist back off", hasCompose ? {} : opts, () => {
  const full = envFor({ ...stages.at(-1)[1], origin: ORIGIN });
  const fullEnv = containerEnv(render(envFile("full.env", full.text)));
  assert.ok(SWITCHES.every((s) => fullEnv[s] === "1"));
  const reverted = containerEnv(render(envFile("reverted.env", `MC_PUBLIC_ORIGIN=${ORIGIN}\n`)));
  for (const s of SWITCHES) assert.equal(reverted[s], "0", `${s} must revert to off`);
  assert.equal(reverted.MC_HARDWARE_COLLECTORS, "");
  assert.equal(reverted.MC_AI_HARDWARE_DEVICE, "");
  const c = loadConfig({ ...reverted, NODE_ENV: "production" });
  assert.deepEqual([c.aiRuntimeLive, c.aiActionsLive, c.agentsLive, c.businessLive, c.networkLive, c.hardwareGrants.size], [false, false, false, false, false, 0]);
});

test("desktop worker and hand-over settings reach the container, off or empty unless the environment file sets them", hasCompose ? {} : opts, () => {
  const off = containerEnv(render(envFile("w0.env", `MC_PUBLIC_ORIGIN=${ORIGIN}
`)));
  assert.deepEqual([off.MC_AGENTS_WORKER_LIVE, off.MC_EXEC_DEVELOP, off.MC_EXEC_AGENT, off.MC_EXEC_REPOS], ["0", "0", "", ""]);
  const on = containerEnv(render(envFile("w1.env", `MC_PUBLIC_ORIGIN=${ORIGIN}
MC_AGENTS_LIVE=1
MC_AGENTS_WORKER_LIVE=1
MC_EXEC_AGENT=repo-reviewer
MC_EXEC_REPOS=site:site
`)));
  const c = loadConfig({ ...on, NODE_ENV: "production" });
  assert.deepEqual([c.agentsWorkerLive, c.execAgent, c.execRepos, c.execDevelop], [true, "repo-reviewer", [{ id: "site", project: "site" }], false]);
});

test("develop access is off unless MC_EXEC_DEVELOP=1, and never in simulation", () => {
  assert.equal(loadConfig({ NODE_ENV: "production", MC_PUBLIC_ORIGIN: ORIGIN }).execDevelop, false);
  assert.equal(loadConfig({ NODE_ENV: "production", MC_PUBLIC_ORIGIN: ORIGIN, MC_EXEC_DEVELOP: "1" }).execDevelop, true);
  assert.equal(loadConfig({ NODE_ENV: "production", MC_PUBLIC_ORIGIN: ORIGIN, MC_EXEC_DEVELOP: "1", MC_PLATFORM_SIMULATION: "1" }).execDevelop, false);
});

test("the data volume is named, fixed by default and selectable only through MC_DATA_VOLUME", hasCompose ? {} : opts, () => {
  assert.equal(render(envFile("v0.env", `MC_PUBLIC_ORIGIN=${ORIGIN}\n`)).volumes["mission-data"].name, "mission-control_mission-data");
  assert.equal(render(envFile("v1.env", `MC_PUBLIC_ORIGIN=${ORIGIN}\nMC_DATA_VOLUME=mission-control_rollback\n`)).volumes["mission-data"].name, "mission-control_rollback");
});

test("the secrets overlay mounts the credential directory read-only and only when asked", hasCompose ? {} : opts, () => {
  const base = render(envFile("s0.env", `MC_PUBLIC_ORIGIN=${ORIGIN}\n`));
  assert.ok(!base.services["mission-control"].volumes.some((v) => v.target === "/run/integration-secrets"));
  const dir = join(tmp, "creds");
  mkdirSync(dir, { recursive: true });
  const withSecrets = render(envFile("s1.env", `MC_PUBLIC_ORIGIN=${ORIGIN}\nMC_SECRETS_HOST_DIR=${dir}\n`), ["-f", "deploy/compose.secrets.yml"]);
  const mount = withSecrets.services["mission-control"].volumes.find((v) => v.target === "/run/integration-secrets");
  assert.ok(mount && mount.read_only === true && mount.source === dir);
  const missing = spawnSync("docker", ["compose", "--env-file", envFile("s2.env", `MC_PUBLIC_ORIGIN=${ORIGIN}\n`), "-f", "deploy/docker-compose.yml", "-f", "deploy/compose.secrets.yml", "config", "--quiet"], { cwd: repo, env: clean, encoding: "utf8" });
  assert.notEqual(missing.status, 0, "the overlay must refuse to run without MC_SECRETS_HOST_DIR");
});

test("the Ozo overlay mounts the certificate directory read-only, passes the transport settings and enables nothing by itself", hasCompose ? {} : opts, () => {
  const base = containerEnv(render(envFile("o0.env", `MC_PUBLIC_ORIGIN=${ORIGIN}
MC_OZO_INFERENCE=1
`)));
  assert.equal(base.MC_OZO_INFERENCE, "0", "without the overlay Ozo inference stays forced off");
  const dir = join(tmp, "ozo-tls");
  mkdirSync(dir, { recursive: true });
  const off = render(envFile("o1.env", `MC_PUBLIC_ORIGIN=${ORIGIN}
MC_OZO_TLS_HOST_DIR=${dir}
`), ["-f", "deploy/compose.ozo.yml"]);
  assert.equal(containerEnv(off).MC_OZO_INFERENCE, "0", "mounting certificates must not turn replies on");
  const mount = off.services["mission-control"].volumes.find((v) => v.target === "/run/ozo-tls");
  assert.ok(mount && mount.read_only === true && mount.source === dir);
  const on = containerEnv(render(envFile("o2.env", `MC_PUBLIC_ORIGIN=${ORIGIN}
MC_OZO_TLS_HOST_DIR=${dir}
MC_OZO_INFERENCE=1
MC_OZO_HOST=ozo.home.internal
MC_OZO_IPV4=100.100.100.100
MC_OZO_OLLAMA_VERSION=0.40.21
`), ["-f", "deploy/compose.ozo.yml"]));
  assert.equal(on.MC_OZO_INFERENCE, "1");
  assert.equal(on.MC_OZO_HOST, "ozo.home.internal");
  assert.equal(on.MC_OZO_OLLAMA_VERSION, "0.40.21");
  assert.equal(on.MC_OZO_CLIENT_KEY_FILE, "/run/ozo-tls/client.key");
  assert.equal(on.MC_OZO_PAUSED, "0");
  const paused = containerEnv(render(envFile("o4.env", `MC_PUBLIC_ORIGIN=${ORIGIN}\nMC_OZO_TLS_HOST_DIR=${dir}\nMC_OZO_INFERENCE=1\nMC_OZO_PAUSED=1\n`), ["-f", "deploy/compose.ozo.yml"]));
  assert.equal(paused.MC_OZO_PAUSED, "1", "the pause switch must reach the container");
  const missing = spawnSync("docker", ["compose", "--env-file", envFile("o3.env", `MC_PUBLIC_ORIGIN=${ORIGIN}
`), "-f", "deploy/docker-compose.yml", "-f", "deploy/compose.ozo.yml", "config", "--quiet"], { cwd: repo, env: clean, encoding: "utf8" });
  assert.notEqual(missing.status, 0, "the overlay must refuse to run without MC_OZO_TLS_HOST_DIR");
});

// ---- install-host.sh: validation only (MC_DRY_RUN=1 never starts anything) ----
const install = (extra, env = {}) => spawnSync("bash", ["deploy/install-host.sh"], { cwd: repo, env: { ...clean, MC_DRY_RUN: "1", ...env, ...extra }, encoding: "utf8" });

test("install-host.sh dry run prints every effective switch and the data volume, and starts nothing", posixOnly ?? (hasCompose ? {} : opts), () => {
  const r = install({ MC_ENV_FILE: envFile("i0.env", `MC_PUBLIC_ORIGIN=${ORIGIN}\n`) });
  assert.equal(r.status, 0, r.stderr);
  for (const s of [...SWITCHES, "MC_HARDWARE_COLLECTORS", "MC_AI_HARDWARE_DEVICE", "MC_OZO_INFERENCE"]) assert.match(r.stdout, new RegExp(`${s}:`));
  assert.match(r.stdout, /Data volume: mission-control_mission-data/);
  assert.match(r.stdout, /Dry run: nothing was started/);
});

test("install-host.sh refuses a group-readable env file, one inside the checkout, a missing origin and a conflicting exported switch", posixOnly ?? (hasCompose ? {} : opts), () => {
  const open = envFile("i1.env", `MC_PUBLIC_ORIGIN=${ORIGIN}\n`);
  chmodSync(open, 0o644);
  assert.match(install({ MC_ENV_FILE: open }).stderr, /must not be readable by group or others/);
  const inside = join(repo, "tmp-stage-test.env");
  writeFileSync(inside, `MC_PUBLIC_ORIGIN=${ORIGIN}\n`, { mode: 0o600 });
  try { assert.match(install({ MC_ENV_FILE: inside }).stderr, /outside this checkout/); } finally { spawnSync("rm", ["-f", inside]); }
  assert.match(install({}).stderr, /MC_PUBLIC_ORIGIN/);
  const file = envFile("i2.env", `MC_PUBLIC_ORIGIN=${ORIGIN}\nMC_AGENTS_LIVE=0\n`);
  const conflict = install({ MC_ENV_FILE: file, MC_AGENTS_LIVE: "1" });
  assert.notEqual(conflict.status, 0);
  assert.match(conflict.stderr, /MC_AGENTS_LIVE is exported/);
});

test("install-host.sh refuses an unsafe credential directory", posixOnly ?? (hasCompose ? {} : opts), () => {
  const file = envFile("i3.env", `MC_PUBLIC_ORIGIN=${ORIGIN}\n`);
  const open = join(tmp, "creds-open");
  mkdirSync(open, { mode: 0o755 });
  chmodSync(open, 0o755);
  assert.match(install({ MC_ENV_FILE: file, MC_SECRETS_HOST_DIR: open }).stderr, /mode 700 and owned by UID 1000/);
  assert.match(install({ MC_ENV_FILE: file, MC_SECRETS_HOST_DIR: "relative/dir" }).stderr, /absolute path/);
});

test("install-host.sh refuses an unsafe Ozo certificate directory", posixOnly ?? (hasCompose ? {} : opts), () => {
  const file = envFile("i4.env", `MC_PUBLIC_ORIGIN=${ORIGIN}
`);
  const open = join(tmp, "ozo-open");
  mkdirSync(open, { mode: 0o755 });
  chmodSync(open, 0o755);
  assert.match(install({ MC_ENV_FILE: file, MC_OZO_TLS_HOST_DIR: open }).stderr, /mode 700 and owned by UID 1000/);
  assert.match(install({ MC_ENV_FILE: file, MC_OZO_TLS_HOST_DIR: "relative/dir" }).stderr, /absolute path/);
  assert.match(install({ MC_ENV_FILE: file, MC_OZO_TLS_HOST_DIR: join(tmp, "ozo-missing") }).stderr, /real directory/);
  // The remaining checks need a directory owned by UID 1000, so they run only as that user (as on the Lenovo).
  if (process.getuid?.() !== 1000) return;
  const certs = join(tmp, "ozo-certs");
  mkdirSync(certs, { mode: 0o700 });
  chmodSync(certs, 0o700);
  for (const f of ["ca.crt", "client.crt", "client.key"]) { writeFileSync(join(certs, f), "x"); chmodSync(join(certs, f), 0o600); }
  assert.equal(install({ MC_ENV_FILE: file, MC_OZO_TLS_HOST_DIR: certs }).status, 0);
  chmodSync(join(certs, "client.key"), 0o644);
  assert.match(install({ MC_ENV_FILE: file, MC_OZO_TLS_HOST_DIR: certs }).stderr, /client\.key must be mode 600/);
  chmodSync(join(certs, "client.key"), 0o600);
  writeFileSync(join(certs, "extra.pem"), "x");
  assert.match(install({ MC_ENV_FILE: file, MC_OZO_TLS_HOST_DIR: certs }).stderr, /exactly ca\.crt, client\.crt and client\.key/);
  const conflict = install({ MC_ENV_FILE: file, MC_OZO_HOST: "other.home.internal" });
  assert.match(conflict.stderr, /MC_OZO_HOST is exported/);
});

// ---- package-release.mjs: version label and clean tree ----
test("the archive builder refuses a missing or malformed version label and a dirty tree", () => {
  const run = (args, cwd = repo) => spawnSync(process.execPath, [join(repo, "scripts/package-release.mjs"), ...args], { cwd, encoding: "utf8" });
  assert.match(run([]).stderr, /explicit version label/);
  assert.match(run(["latest"]).stderr, /explicit version label/);
  assert.match(run(["1.4.2"]).stderr, /explicit version label/);
  const work = mkdtempSync(join(tmpdir(), "mc-pkg-"));
  const git = (...a) => spawnSync("git", ["-C", work, ...a], { encoding: "utf8" });
  git("init", "-q");
  writeFileSync(join(work, "package.json"), "{}\n");
  git("add", ".");
  git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "init");
  writeFileSync(join(work, "package.json"), '{"changed":true}\n');
  assert.match(run(["v1.4.2"], work).stderr, /uncommitted changes/);
});
