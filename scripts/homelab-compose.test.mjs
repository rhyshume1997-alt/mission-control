// Checks the homelab service files keep the private-by-default rules. The text checks run everywhere; the rendered
// check needs `docker compose` (present on the Lenovo, not on the Windows desktop) and only renders: nothing is pulled.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");
const file = "deploy/homelab/uptime-kuma/compose.yml";
const text = readFileSync(join(repo, file), "utf8").replace(/\r\n/g, "\n"); // a Windows checkout has CRLF
const body = text.split("\n").filter((l) => !l.trimStart().startsWith("#")).join("\n");
const hasCompose = spawnSync("docker", ["compose", "version"], { encoding: "utf8" }).status === 0;

test("Uptime Kuma: official image pinned by version and digest, never a moving tag", () => {
  assert.match(body, /image: louislam\/uptime-kuma:\d+\.\d+\.\d+-slim-rootless@sha256:[0-9a-f]{64}\n/);
  assert.doesNotMatch(body, /:latest|:\d+(-[a-z-]+)?\s*\n/, "no floating tag");
});

test("Uptime Kuma: listens on loopback only, publishes no port, and cannot see the Docker socket", () => {
  assert.match(body, /UPTIME_KUMA_HOST: 127\.0\.0\.1\n/);
  assert.doesNotMatch(body, /^\s*ports:/m, "host networking: no published ports");
  assert.doesNotMatch(body, /docker\.sock/);
  assert.doesNotMatch(body, /privileged:\s*true/);
  assert.doesNotMatch(body, /0\.0\.0\.0/);
});

test("Uptime Kuma: least privilege and bounded resources", () => {
  assert.match(body, /cap_drop:\n\s+- ALL\n/);
  assert.match(body, /no-new-privileges:true/);
  for (const key of ["mem_limit", "cpus", "pids_limit", "max-size", "max-file"]) assert.match(body, new RegExp(`${key}:`), key);
  assert.doesNotMatch(body, /cap_add/);
});

test("Uptime Kuma: renders as Docker Compose sees it", { skip: hasCompose ? false : "docker compose is not installed" }, () => {
  const r = spawnSync("docker", ["compose", "-f", file, "config", "--format", "json"], { cwd: repo, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const svc = JSON.parse(r.stdout).services["uptime-kuma"];
  assert.equal(svc.network_mode, "host");
  assert.equal(svc.ports, undefined);
  assert.equal(svc.environment.UPTIME_KUMA_HOST, "127.0.0.1");
  assert.deepEqual(svc.cap_drop, ["ALL"]);
  assert.ok(!(svc.volumes ?? []).some((v) => String(v.source).includes("docker.sock")));
});

// The install script, run against stand-in commands (no Docker, no root, nothing installed): each stand-in records
// its call and answers as a scenario says, so every branch of the script is exercised for real.
import { mkdtempSync, writeFileSync as write, chmodSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
const hasBash = spawnSync("bash", ["-c", "exit 0"]).status === 0;
function runInstall(args, scenario) {
  const dir = mkdtempSync(join(tmpdir(), "kuma-install-"));
  const log = join(dir, "calls.log");
  const stub = (name, body) => { const p = join(dir, name); write(p, `#!/usr/bin/env bash\necho "${name} $*" >> "${log.replaceAll("\\", "/")}"\n${body}\n`); chmodSync(p, 0o755); };
  stub("id", `echo ${scenario.uid ?? 0}`);
  const up = join(dir, "up").replaceAll("\\", "/");
  stub("docker", `case "$*" in *"up -d"*) touch "${up}";; *"compose version"*) exit 0;; *"ps --format"*) ${scenario.running ? "echo uptime-kuma-uptime-kuma-1" : "true"};; *"inspect"*) echo "/var/lib/docker/volumes/uptime-kuma_kuma-data/_data";; *"exec"*) echo 1000;; *) exit 0;; esac`);
  // Nothing listens until Kuma is started, unless the scenario says another program already holds the port.
  stub("ss", `if [ -f "${up}" ] || [ ${scenario.occupied ? 1 : 0} = 1 ]; then echo "LISTEN 0 511 ${scenario.listen ?? "127.0.0.1:3001"} 0.0.0.0:*"; fi`);
  stub("curl", `printf ${scenario.http ?? "302"}`);
  stub("sleep", "true");
  stub("tailscale", `case "$*" in *"--json"*) echo '${scenario.funnel ? '{"AllowFunnel": {"homelab:3443": true}}' : "{}"}';; *) true;; esac`);
  const r = spawnSync("bash", [join(repo, "deploy/homelab/uptime-kuma/install.sh"), ...args], { encoding: "utf8", env: { ...process.env, PATH: `${dir}${process.platform === "win32" ? ";" : ":"}${process.env.PATH}` } });
  let calls = "";
  try { calls = readFileSync(log, "utf8"); } catch { /* no calls */ }
  rmSync(dir, { recursive: true, force: true });
  return { status: r.status, out: r.stdout + r.stderr, calls };
}
const bashOpts = { skip: hasBash ? false : "bash is not available" };

test("install script: refuses without root and changes nothing", bashOpts, () => {
  const r = runInstall([], { uid: 1000 });
  assert.notEqual(r.status, 0);
  assert.match(r.out, /run it with sudo/);
  assert.doesNotMatch(r.calls, /compose .* up/);
});

test("install script: starts the pinned file, waits for an answer, and proves loopback only", bashOpts, () => {
  const r = runInstall([], {});
  assert.equal(r.status, 0, r.out);
  assert.match(r.calls, /docker compose -f .*uptime-kuma\/compose\.yml up -d/);
  assert.match(r.out, /Private: loopback only\./);
  assert.match(r.out, /Docker socket mounted: 0/);
  assert.doesNotMatch(r.calls, /tailscale/, "no tailnet change without --serve");
});

test("install script: stops the service again if it listens beyond loopback", bashOpts, () => {
  const r = runInstall([], { listen: "0.0.0.0:3001", running: true });
  assert.notEqual(r.status, 0);
  assert.match(r.out, /listened beyond loopback, so it was stopped again/);
  assert.match(r.calls, /compose .* down/);
});

test("install script: does not touch a port someone else already uses", bashOpts, () => {
  const r = runInstall([], { occupied: true, running: false });
  assert.notEqual(r.status, 0);
  assert.match(r.out, /something else already listens on port 3001/);
  assert.doesNotMatch(r.calls, /compose .* up/);
});

test("install script: --serve publishes to the tailnet only, and withdraws it if Funnel is on", bashOpts, () => {
  const ok = runInstall(["--serve"], { running: true });
  assert.equal(ok.status, 0, ok.out);
  assert.match(ok.calls, /tailscale serve --bg --https=3443 http:\/\/127\.0\.0\.1:3001/);
  assert.doesNotMatch(ok.calls, /funnel --bg|funnel on/);
  const funnel = runInstall(["--serve"], { running: true, funnel: true });
  assert.notEqual(funnel.status, 0);
  assert.match(funnel.calls, /tailscale serve --https=3443 off/);
});

test("install script: --stop keeps the data", bashOpts, () => {
  const r = runInstall(["--stop"], {});
  assert.equal(r.status, 0);
  assert.match(r.calls, /compose .* down\n/);
  assert.doesNotMatch(r.calls, /down -v|volume rm/);
  assert.match(r.out, /data volume .* is kept/);
});
