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

test("Uptime Kuma: the data volume has a fixed name unless install.sh moves it onto a restored copy", () => {
  assert.match(body, /volumes:\n {2}kuma-data:\n {4}name: \$\{UPTIME_KUMA_DATA_VOLUME:-uptime-kuma_kuma-data\}\n/);
});

test("Uptime Kuma: renders as Docker Compose sees it", { skip: hasCompose ? false : "docker compose is not installed" }, () => {
  const r = spawnSync("docker", ["compose", "-f", file, "config", "--format", "json"], { cwd: repo, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const rendered = JSON.parse(r.stdout);
  const svc = rendered.services["uptime-kuma"];
  assert.equal(rendered.volumes["kuma-data"].name, "uptime-kuma_kuma-data", "the same volume name as before restores were possible");
  assert.equal(svc.network_mode, "host");
  assert.equal(svc.ports, undefined);
  assert.equal(svc.environment.UPTIME_KUMA_HOST, "127.0.0.1");
  assert.deepEqual(svc.cap_drop, ["ALL"]);
  assert.ok(!(svc.volumes ?? []).some((v) => String(v.source).includes("docker.sock")));
});

// The install script, run against stand-in commands (no Docker, no root, nothing installed). Each stand-in records its
// call and answers from the scenario (passed as SC_* environment variables), so every branch of the script runs for real.
import { mkdtempSync, mkdirSync, writeFileSync as write, chmodSync, rmSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
const hasBash = spawnSync("bash", ["-c", "exit 0"]).status === 0;
const pinned = text.match(/sha256:[0-9a-f]{64}/)[0];
const MC = '{"Web":{"homelab:443":{"Handlers":{"/":{"Proxy":"http://127.0.0.1:8080"}}}}}';
const BOTH = '{"Web":{"homelab:443":{"Handlers":{"/":{"Proxy":"http://127.0.0.1:8080"}}},"homelab:3443":{"Handlers":{"/":{"Proxy":"http://127.0.0.1:3001"}}}}}';
const ONLY_KUMA = '{"Web":{"homelab:3443":{"Handlers":{"/":{"Proxy":"http://127.0.0.1:3001"}}}}}';
const stubs = {
  id: String.raw`echo "$SC_UID"`,
  sleep: "true",
  ss: String.raw`if [ -f "$SC_DIR/up" ] || [ "$SC_OCCUPIED" = 1 ]; then echo "LISTEN 0 511 $SC_LISTEN 0.0.0.0:*"; fi`,
  docker: String.raw`case "$*" in
  "compose version") exit 0;;
  *" up -d"*) touch "$SC_DIR/up";;
  *" down"*|*" stop") rm -f "$SC_DIR/up";;
  "volume inspect"*Labels*) echo "${"$"}{SC_PROJECT:-<no value>}";;
  "volume inspect"*) case " ${"$"}{SC_VOLUMES:-uptime-kuma_kuma-data} " in *" $3 "*) exit 0;; *) exit 1;; esac;;
  "run "*) [ "$SC_HAS_DB" != 0 ];;
  "stop "*) rm -f "$SC_DIR/up";;
  *"{{.Id}}"*) echo uptime-kuma-uptime-kuma-1;;
  *Config.Labels*) echo "${"$"}{SC_LABELS:-uptime-kuma/uptime-kuma}";;
  *"volume="*) printf '%s\n' uptime-kuma-uptime-kuma-1 $SC_VOLUME_USERS;;
  *Destination*) if [ -f "$SC_DIR/up" ] && [ -n "$SC_UP_VOLUME" ]; then echo "$SC_UP_VOLUME"; elif [ -f "$SC_DIR/up" ] && [ -n "$UPTIME_KUMA_DATA_VOLUME" ]; then echo "$UPTIME_KUMA_DATA_VOLUME"; else echo "${"$"}{SC_IN_USE:-uptime-kuma_kuma-data}"; fi;;
  *" logs"*) echo "(logs)";;
  "ps -a"*) if [ "$SC_EXISTED" = 1 ] || [ -f "$SC_DIR/up" ]; then echo uptime-kuma-uptime-kuma-1; fi;;
  *RestartPolicy*) echo "$SC_POLICY";;
  *Mounts*) echo "/var/lib/docker/volumes/uptime-kuma_kuma-data/_data $SC_EXTRA_MOUNT";;
  "image inspect"*) echo "louislam/uptime-kuma@$SC_DIGEST";;
  *"{{.Image}}"*) echo sha256:0123;;
  *"id -u"*) echo "$SC_CONTAINER_UID";;
  *"test -w"*) [ "$SC_WRITABLE" = 1 ];;
  *) exit 0;;
esac`,
  curl: String.raw`url="${"$"}{@: -1}"
case "$*" in
  *http_code*) printf '%s' "$SC_HTTP";;
  *setup-database-info*) printf '{"runningSetup":false,"needSetup":%s}' "$SC_DB_SETUP";;
  *"-X POST"*) printf ok;;
  *"sid="*) case "$SC_ACCOUNT" in
      needed) printf '40{"sid":"s1"}\x1e42["info",{}]\x1e42["setup"]';;
      ready) printf '40{"sid":"s1"}\x1e42["info",{}]';;
      *) printf '';;
    esac;;
  *transport=polling*) if [ "$SC_ACCOUNT" != unknown ]; then printf '0{"sid":"abc","upgrades":[]}'; fi;;
esac`,
  tailscale: String.raw`case "$*" in
  "serve status --json") if [ -f "$SC_DIR/served" ]; then printf '%s' "$SC_AFTER"; else printf '%s' "$SC_BEFORE"; fi;;
  "serve --bg"*) touch "$SC_DIR/served";;
  *) true;;
esac`,
};
function runInstall(args, s = {}) {
  const dir = mkdtempSync(join(tmpdir(), "kuma-install-")).replaceAll("\\", "/");
  if (s.recorded) { mkdirSync(join(dir, "state")); write(join(dir, "state", "data-volume"), `${s.recorded}
`); }
  for (const [name, body] of Object.entries(stubs)) {
    const p = join(dir, name);
    write(p, `#!/usr/bin/env bash\necho "${name} $*" >> "$SC_DIR/calls.log"\n${body}\n`);
    chmodSync(p, 0o755);
  }
  const env = {
    ...process.env, PATH: `${dir}${process.platform === "win32" ? ";" : ":"}${process.env.PATH}`, SC_DIR: dir,
    SC_UID: String(s.uid ?? 0), SC_OCCUPIED: s.occupied ? "1" : "0", SC_LISTEN: s.listen ?? "127.0.0.1:3001", SC_EXISTED: s.existed ? "1" : "0",
    SC_POLICY: s.policy ?? "unless-stopped", SC_EXTRA_MOUNT: s.socket ? "/var/run/docker.sock" : "", SC_DIGEST: s.digest ?? pinned,
    SC_CONTAINER_UID: String(s.containerUid ?? 1000), SC_WRITABLE: s.writable === false ? "0" : "1", SC_HTTP: s.http ?? "302",
    SC_DB_SETUP: s.dbSetup ? "true" : "false", SC_ACCOUNT: s.account ?? "ready", SC_BEFORE: s.before ?? MC, SC_AFTER: s.after ?? BOTH,
    UPTIME_KUMA_STATE_DIR: `${dir}/state`, SC_PROJECT: s.project ?? "", SC_HAS_DB: s.hasDb === false ? "0" : "1",
    SC_VOLUME_USERS: s.volumeUsers ?? "", SC_LABELS: s.labels ?? "",
    UPTIME_KUMA_SERVE_BACKUP_DIR: `${dir}/backups`, SC_VOLUMES: s.volumes ?? "", SC_IN_USE: s.inUse ?? "",
    SC_UP_VOLUME: s.upVolume ?? "", UPTIME_KUMA_DATA_VOLUME: s.useVolume ?? "",
  };
  const r = spawnSync("bash", [join(repo, "deploy/homelab/uptime-kuma/install.sh"), ...args], { encoding: "utf8", env });
  let calls = "";
  try { calls = readFileSync(join(dir, "calls.log"), "utf8"); } catch { /* nothing was called */ }
  let saved = [];
  try { saved = readdirSync(join(dir, "backups")).map((f) => readFileSync(join(dir, "backups", f), "utf8")); } catch { /* none saved */ }
  let state = null;
  try { state = readFileSync(join(dir, "state", "data-volume"), "utf8").trim(); } catch { /* none recorded */ }
  rmSync(dir, { recursive: true, force: true });
  return { status: r.status, out: r.stdout + r.stderr, calls, saved, state };
}
const bashOpts = { skip: hasBash ? false : "bash is not available" };
const removed = (r) => /docker compose .* down/.test(r.calls);

test("install script: refuses without root and changes nothing", bashOpts, () => {
  const r = runInstall([], { uid: 1000 });
  assert.notEqual(r.status, 0);
  assert.match(r.out, /run it with sudo/);
  assert.doesNotMatch(r.calls, /docker/);
});

test("install script: a first install starts the pinned file and verifies everything, publishing nothing", bashOpts, () => {
  const r = runInstall([], { account: "needed" });
  assert.equal(r.status, 0, r.out);
  assert.match(r.calls, /docker compose -f .*uptime-kuma\/compose\.yml up -d/);
  for (const line of [/Private: loopback only \(IPv4 and IPv6 checked\)/, /Image: the pinned digest/, /Restarts after a reboot: yes/, /Docker socket: not mounted\. User: 1000 \(not root\)\. Data volume uptime-kuma_kuma-data: writable/, /Admin account: not created yet/, /create your admin account/]) assert.match(r.out, line);
  assert.doesNotMatch(r.calls, /tailscale/, "no tailnet change without --serve");
});

test("install script: running it again changes nothing and keeps the install", bashOpts, () => {
  const r = runInstall([], { existed: true, account: "ready" });
  assert.equal(r.status, 0, r.out);
  assert.ok(!removed(r));
  assert.match(r.out, /Admin account: exists/);
});

test("install script: a port held by another program is left alone", bashOpts, () => {
  const r = runInstall([], { occupied: true });
  assert.notEqual(r.status, 0);
  assert.match(r.out, /something else already listens on port 3001/);
  assert.doesNotMatch(r.calls, /up -d/);
});

test("install script: any listener beyond loopback, IPv4 or IPv6, stops it, even if it already existed", bashOpts, () => {
  for (const listen of ["0.0.0.0:3001", "[::]:3001", "*:3001", "100.64.0.5:3001"]) {
    const r = runInstall([], { listen, existed: true });
    assert.notEqual(r.status, 0, listen);
    assert.match(r.out, /listened beyond loopback, so it was stopped/, listen);
    assert.ok(removed(r), listen);
  }
  assert.equal(runInstall([], { listen: "[::1]:3001" }).status, 0, "IPv6 loopback is fine");
});

test("install script: a failed first install removes only what it created; a failed re-check leaves the existing one", bashOpts, () => {
  const cases = [{ http: "000" }, { digest: "sha256:" + "0".repeat(64) }, { policy: "no" }, { socket: true }, { containerUid: 0 }, { writable: false }];
  for (const c of cases) {
    const first = runInstall([], c);
    assert.notEqual(first.status, 0, JSON.stringify(c));
    assert.ok(removed(first), `removed after ${JSON.stringify(c)}`);
    assert.match(first.out, /the data volume is kept/);
    assert.doesNotMatch(first.calls, /down -v|volume rm/);
    const again = runInstall([], { ...c, existed: true });
    assert.notEqual(again.status, 0, JSON.stringify(c));
    assert.ok(!removed(again), `existing install kept after ${JSON.stringify(c)}`);
  }
});

test("install script: --serve is refused until an admin account exists, and the install stays", bashOpts, () => {
  for (const s of [{ account: "needed" }, { dbSetup: true }]) {
    const r = runInstall(["--serve"], s);
    assert.notEqual(r.status, 0);
    assert.match(r.out, /create your admin account first/);
    assert.doesNotMatch(r.calls, /serve --bg/);
    assert.ok(!removed(r), "the working install is not removed");
  }
  const unsure = runInstall(["--serve"], { account: "unknown" });
  assert.notEqual(unsure.status, 0);
  assert.match(unsure.out, /could not confirm an admin account exists/);
  assert.doesNotMatch(unsure.calls, /serve --bg/);
  const confirmed = runInstall(["--serve", "--admin-account-exists"], { account: "unknown" });
  assert.equal(confirmed.status, 0, confirmed.out);
  assert.match(confirmed.calls, /tailscale serve --bg --https=3443 http:\/\/127\.0\.0\.1:3001/);
});

test("install script: --serve publishes to the tailnet only and keeps Mission Control's address", bashOpts, () => {
  const ok = runInstall(["--serve"], { account: "ready" });
  assert.equal(ok.status, 0, ok.out);
  assert.match(ok.calls, /tailscale serve --bg --https=3443 http:\/\/127\.0\.0\.1:3001/);
  assert.doesNotMatch(ok.calls, /tailscale funnel|serve reset/);
  assert.match(ok.out, /existing addresses kept/);
  const lost = runInstall(["--serve"], { account: "ready", after: ONLY_KUMA });
  assert.notEqual(lost.status, 0);
  assert.match(lost.out, /existing Tailscale Serve address \("Proxy":"http:\/\/127\.0\.0\.1:8080"\) is missing/);
});

test("install script: --serve never takes over port 3443 from something else, and keeps a copy of the setup before", bashOpts, () => {
  const other = MC.replace('}}}}}', '}}},"homelab:3443":{"Handlers":{"/":{"Proxy":"http://127.0.0.1:9000"}}}}}');
  const taken = runInstall(["--serve"], { account: "ready", before: other });
  assert.notEqual(taken.status, 0);
  assert.match(taken.out, /port 3443 on Tailscale Serve is already used by something else/);
  assert.doesNotMatch(taken.calls, /serve --bg/);
  const tcp = runInstall(["--serve"], { account: "ready", before: '{"TCP":{"3443":{"TCPForward":"127.0.0.1:22"}},' + MC.slice(1) });
  assert.notEqual(tcp.status, 0, "a raw TCP forward on 3443 counts as taken");
  assert.doesNotMatch(tcp.calls, /serve --bg/);
  const again = runInstall(["--serve"], { account: "ready", before: BOTH });
  assert.equal(again.status, 0, again.out);
  assert.match(again.out, /Already published to your tailnet on port 3443; nothing changed/);
  assert.doesNotMatch(again.calls, /serve --bg/);
  const ok = runInstall(["--serve"], { account: "ready" });
  assert.equal(ok.saved.length, 1, "the setup before publishing is saved");
  assert.equal(ok.saved[0].trim(), MC);
  assert.match(ok.out, /Saved the current Tailscale Serve setup to/);
  const lost = runInstall(["--serve"], { account: "ready", after: ONLY_KUMA });
  assert.match(lost.out, /The setup before is saved in .*tailscale-serve-before-.*\.json/);
});

test("install script: --serve withdraws Kuma's address if Funnel is on", bashOpts, () => {
  const r = runInstall(["--serve"], { account: "ready", after: BOTH.replace('{"Web"', '{"AllowFunnel":{"homelab:443":true},"Web"') });
  assert.notEqual(r.status, 0);
  assert.match(r.calls, /tailscale serve --https=3443 off/);
  assert.match(r.out, /Funnel is on/);
});

test("install script: --stop keeps the container and the data, and gives the backup command for the volume in use", bashOpts, () => {
  const r = runInstall(["--stop"], { existed: true });
  assert.equal(r.status, 0);
  assert.match(r.calls, /^docker stop uptime-kuma-uptime-kuma-1$/m);
  assert.doesNotMatch(r.calls, /down|volume rm/);
  assert.match(r.out, /container and its data volume \(uptime-kuma_kuma-data\) are kept/);
  assert.match(r.out, /sudo MC_DATA_VOLUME=uptime-kuma_kuma-data deploy\/volume-backup\.sh ~\/kuma-backups/);
  const after = runInstall(["--stop"], { existed: true, inUse: "uptime-kuma_kuma-restored", recorded: "uptime-kuma_kuma-restored" });
  assert.match(after.out, /MC_DATA_VOLUME=uptime-kuma_kuma-restored deploy\/volume-backup\.sh/, "after a restore, backups follow the live volume");
  const none = runInstall(["--stop"]);
  assert.equal(none.status, 0);
  assert.match(none.out, /not installed here; nothing to stop/);
  assert.doesNotMatch(none.calls, /docker stop/);
});

test("install script: records the verified volume, and moves onto a restored copy only when it is safe", bashOpts, () => {
  const first = runInstall([], { account: "needed" });
  assert.equal(first.state, "uptime-kuma_kuma-data", "the first install records its volume");
  const restored = "uptime-kuma_kuma-restored";
  const both = `uptime-kuma_kuma-data ${restored}`;
  const moved = runInstall([], { existed: true, useVolume: restored, volumes: both, recorded: "uptime-kuma_kuma-data" });
  assert.equal(moved.status, 0, moved.out);
  assert.match(moved.out, /Moving Kuma's data from volume uptime-kuma_kuma-data to uptime-kuma_kuma-restored\. uptime-kuma_kuma-data is kept unchanged/);
  assert.match(moved.out, /Data volume uptime-kuma_kuma-restored: writable/);
  assert.match(moved.calls, /run --rm --network none -v uptime-kuma_kuma-restored:\/data:ro .*test -s \/data\/kuma\.db/);
  assert.doesNotMatch(moved.calls, /down|volume rm/);
  assert.equal(moved.state, restored);
  const later = runInstall([], { existed: true, inUse: restored, recorded: restored, account: "ready" });
  assert.equal(later.status, 0, later.out);
  assert.match(later.out, /Data volume uptime-kuma_kuma-restored: writable/, "a later plain run stays on the restored volume");
  assert.doesNotMatch(later.out, /Moving/);
  const pruned = runInstall([], { recorded: restored, account: "ready" });
  assert.equal(pruned.status, 0, pruned.out);
  assert.match(pruned.out, /Data volume uptime-kuma_kuma-restored: writable/, "a pruned container comes back on the recorded volume, not the default");
  const conflict = runInstall([], { existed: true, inUse: "uptime-kuma_kuma-data", recorded: restored });
  assert.notEqual(conflict.status, 0);
  assert.match(conflict.out, /the container uses volume uptime-kuma_kuma-data but uptime-kuma_kuma-restored is recorded/);
  assert.doesNotMatch(conflict.calls, /up -d/);
  const refusals = [
    [{ useVolume: "uptime-kuma_kuma-restord" }, /volume uptime-kuma_kuma-restord does not exist; nothing was changed/],
    [{ useVolume: "../etc" }, /invalid volume name/],
    [{ useVolume: "mission-control_mission-data", volumes: "mission-control_mission-data", project: "mission-control" }, /belongs to mission-control, not Kuma/],
    [{ useVolume: restored, volumes: both, volumeUsers: "jellyfin-1" }, /is used by another container \(jellyfin-1\)/],
    [{ useVolume: restored, volumes: both, hasDb: false }, /holds no Kuma database \(kuma\.db\); nothing was changed/],
  ];
  for (const [s, message] of refusals) {
    const r = runInstall([], { existed: true, ...s });
    assert.notEqual(r.status, 0, JSON.stringify(s));
    assert.match(r.out, message);
    assert.doesNotMatch(r.calls, /up -d/, JSON.stringify(s));
    assert.equal(r.state, null, "nothing recorded on a refusal");
  }
  const wrong = runInstall([], { upVolume: "something-else" });
  assert.notEqual(wrong.status, 0);
  assert.match(wrong.out, /its data is not on volume uptime-kuma_kuma-data/);
  assert.equal(wrong.state, null);
});

test("install script: a container that only carries Kuma's name is never stopped or changed", bashOpts, () => {
  const stop = runInstall(["--stop"], { existed: true, labels: "web/app" });
  assert.notEqual(stop.status, 0);
  assert.match(stop.out, /was not made from this compose\.yml \(Compose labels: web\/app\)/);
  assert.doesNotMatch(stop.calls, /docker stop|compose .* (stop|down|up)/);
  const again = runInstall([], { existed: true, labels: "other/uptime-kuma" });
  assert.notEqual(again.status, 0);
  assert.doesNotMatch(again.calls, /docker stop|compose .* (stop|down|up)/);
});
