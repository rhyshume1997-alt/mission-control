// Checks n8n's homelab files keep the private-by-default rules, and runs its install script against stand-in commands.
// The text checks and stand-in runs work everywhere with bash; the rendered check needs `docker compose` (present on
// the Lenovo, not on the Windows desktop) and only renders: nothing is pulled or started.
//
// Stand-ins cannot prove Linux file permissions: on Windows, chmod and sudo do not enforce them, which is how a real
// permission bug slipped past stand-in tests before. So install.sh itself checks the real mode and owner of its
// root-only files on every run (tested here with a stand-in stat), and the tests below also read the script and the
// README to check every root-only path is only ever touched as root.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync as write } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");
const dir = "deploy/homelab/n8n";
const read = (f) => readFileSync(join(repo, f), "utf8").replace(/\r\n/g, "\n"); // a Windows checkout has CRLF
const uncommented = (t) => t.split("\n").filter((l) => !l.trimStart().startsWith("#")).map((l) => l.replace(/\s+#.*$/, "")).join("\n");
const text = read(`${dir}/compose.yml`);
const body = uncommented(text);
const script = read(`${dir}/install.sh`);
const readme = read(`${dir}/README.md`);
const hasCompose = spawnSync("docker", ["compose", "version"], { encoding: "utf8" }).status === 0;
// Secret-shaped values are assembled here at run time, never written into the repository.
const fakeKey = () => Array.from({ length: 64 }, (_, i) => "0123456789abcdef"[(i * 7 + 3) % 16]).join("");
const HOST = ["lenovo", "tailnet-test", "ts", "net"].join(".");

test("n8n: official image pinned by version and digest, never a moving tag", () => {
  assert.match(body, /image: n8nio\/n8n:\d+\.\d+\.\d+@sha256:[0-9a-f]{64}\n/);
  assert.doesNotMatch(body, /:latest|:stable|:next|:beta|image: n8nio\/n8n:\d+(\.\d+)?(@|\s)/, "no floating tag");
});

test("n8n: its own network, one port on loopback only, no Docker socket and nothing from the host", () => {
  assert.doesNotMatch(body, /network_mode/, "not host networking");
  assert.match(body, /networks:\n      - n8n\n/);
  assert.match(body, /^networks:\n  n8n:\n    name: n8n_n8n\n    enable_ipv6: false\n/m);
  assert.match(body, /ports:\n      - "127\.0\.0\.1:5678:5678"\n    [a-z]/, "exactly one published port, on 127.0.0.1");
  assert.doesNotMatch(body, /0\.0\.0\.0:|"5678:5678"|- "?::/);
  assert.doesNotMatch(body, /docker\.sock|privileged|cap_add|devices:/);
  assert.match(body, /volumes:\n      - data:\/home\/node\/\.n8n\n    tmpfs:/, "one named volume, no bind mount");
  // The only "- /" entries are the two in-memory folders (tmpfs), which come from no host path.
  const noTmpfs = body.replace(/\n    tmpfs:\n(      - \/home\/node\/[^\n]+\n)+/, "\n");
  assert.doesNotMatch(noTmpfs, /type: bind|- \/|- \.\//, "nothing from the host is mounted");
});

test("n8n: non-root, least privilege, bounded resources, restart and health check", () => {
  assert.match(body, /user: "\$\{HOMELAB_N8N_UID:-10050\}:\$\{HOMELAB_N8N_UID:-10050\}"\n/, "its own id, not 1000 (the owner's login)");
  assert.match(body, /\n      HOME: \/home\/node\n      N8N_USER_FOLDER: \/home\/node\n/);
  assert.match(body, /cap_drop:\n\s+- ALL\n/);
  assert.match(body, /no-new-privileges:true/);
  for (const key of ["mem_limit", "cpus", "pids_limit", "max-size", "max-file"]) assert.match(body, new RegExp(`${key}:`), key);
  assert.match(body, /restart: unless-stopped\n/);
  assert.match(body, /healthcheck:\n\s+test: \["CMD", "node", "-e", "[^"]*http:\/\/127\.0\.0\.1:5678\/healthz[^"]*"\]/);
  assert.match(body, /^volumes:\n  data:\n    name: \$\{HOMELAB_N8N_DATA_VOLUME:-n8n_n8n-data\}\n/m);
});

test("n8n: no calls home, secure cookie, SQLite, London time; key file required and outside the repository", () => {
  for (const [k, v] of Object.entries({
    N8N_DIAGNOSTICS_ENABLED: "false", N8N_PERSONALIZATION_ENABLED: "false", N8N_VERSION_NOTIFICATIONS_ENABLED: "false",
    N8N_VERSION_NOTIFICATIONS_WHATS_NEW_ENABLED: "false", N8N_DYNAMIC_BANNERS_ENABLED: "false", N8N_TEMPLATES_ENABLED: "false",
    N8N_COMMUNITY_PACKAGES_ENABLED: "false", N8N_SECURE_COOKIE: "true", N8N_ENFORCE_SETTINGS_FILE_PERMISSIONS: "true",
  })) assert.match(body, new RegExp(`\\n      ${k}: "${v}"\\n`), k);
  assert.match(body, /\n      DB_TYPE: sqlite\n/);
  assert.match(body, /\n      GENERIC_TIMEZONE: Europe\/London\n/);
  assert.match(body, /env_file:\n      - path: \$\{HOMELAB_N8N_ENV_FILE:-\/etc\/homelab-n8n\/n8n\.env\}\n        required: true\n/);
  assert.doesNotMatch(body, /N8N_ENCRYPTION_KEY|WEBHOOK_URL|N8N_HOST|N8N_TUNNEL|N8N_PROXY_HOPS/, "per-machine values and the key stay in the root-only file");
  assert.doesNotMatch(text, /N8N_ENCRYPTION_KEY=\S/, "no key in the repository");
});

test("n8n: renders as Docker Compose sees it", { skip: hasCompose ? false : "docker compose is not installed" }, () => {
  const tmp = mkdtempSync(join(tmpdir(), "n8n-render-"));
  try {
    const envFile = join(tmp, "n8n.env");
    write(envFile, `N8N_ENCRYPTION_KEY=${fakeKey()}\nN8N_HOST=${HOST}\n`);
    const r = spawnSync("docker", ["compose", "-f", `${dir}/compose.yml`, "config", "--format", "json"], {
      cwd: repo, encoding: "utf8", env: { ...process.env, HOMELAB_N8N_ENV_FILE: envFile },
    });
    assert.equal(r.status, 0, r.stderr);
    const rendered = JSON.parse(r.stdout);
    const svc = rendered.services.n8n;
    assert.equal(svc.network_mode, undefined);
    assert.deepEqual(Object.keys(svc.networks), ["n8n"]);
    assert.equal(rendered.networks.n8n.name, "n8n_n8n");
    assert.equal(svc.ports.length, 1);
    assert.equal(svc.ports[0].host_ip, "127.0.0.1");
    assert.equal(String(svc.ports[0].published), "5678");
    assert.equal(svc.user, "10050:10050");
    assert.deepEqual(svc.cap_drop, ["ALL"]);
    assert.equal(svc.privileged ?? false, false);
    assert.equal(rendered.volumes.data.name, "n8n_n8n-data");
    assert.deepEqual(svc.volumes.map((v) => `${v.type}:${v.target}`), ["volume:/home/node/.n8n"]);
    assert.equal(svc.environment.N8N_DIAGNOSTICS_ENABLED, "false", "compose.yml's own settings win over the key file");
    const o = "rw,noexec,nosuid,nodev,uid=10050,gid=10050,mode=0700";
    assert.deepEqual(svc.tmpfs, [`/home/node/.cache:${o},size=128m`, `/home/node/.n8n-files:${o},size=64m`]);
    assert.deepEqual(JSON.parse(svc.environment.NODES_EXCLUDE), ["n8n-nodes-base.executeCommand", "n8n-nodes-base.localFileTrigger"]);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

// The install script, run against stand-in commands (no Docker, no root, nothing installed). Each stand-in records its
// call and answers from the scenario (passed as SC_* environment variables), so every branch of the script runs for real.
const hasBash = spawnSync("bash", ["-c", "exit 0"]).status === 0;
const pinned = text.match(/sha256:[0-9a-f]{64}/)[0];
const name = "n8n-n8n-1";
const MC = '{"Web":{"homelab:443":{"Handlers":{"/":{"Proxy":"http://127.0.0.1:8080"}}},"homelab:3443":{"Handlers":{"/":{"Proxy":"http://127.0.0.1:3001"}}},"homelab:8920":{"Handlers":{"/":{"Proxy":"http://127.0.0.1:8096"}}}}}';
const BOTH = MC.replace(/\}\}\}$/, '},"homelab:5443":{"Handlers":{"/":{"Proxy":"http://127.0.0.1:5678"}}}}}');
const NO_JELLYFIN = BOTH.replace(',"homelab:8920":{"Handlers":{"/":{"Proxy":"http://127.0.0.1:8096"}}}', "");
const POSTURE = "privileged=false drop=ALL add= opts=no-new-privileges:true";
const NETS = "n8n_n8n|n8n_n8n ";
const FILES_OK = '[["n8n-nodes-base.executeCommand","n8n-nodes-base.localFileTrigger"],"true","/home/node/.n8n-files"]';
const D = "$";
const stubs = {
  id: String.raw`echo "$SC_UID"`,
  sleep: "true",
  // The real modes and owner of the root-only folder and key file, as Linux would report them.
  stat: String.raw`case "${D}{@: -1}" in *n8n.env) echo "${D}{SC_STAT_FILE:-600 0 0}";; *) echo "${D}{SC_STAT_DIR:-700 0 0}";; esac`,
  // Records each path it is asked to change, then does the change for real.
  chmod: String.raw`exec /usr/bin/chmod "$@"`,
  ss: String.raw`if { [ -f "$SC_DIR/up" ] && [ "$SC_NO_LISTENER" != 1 ]; } || [ "$SC_OCCUPIED" = 1 ]; then for l in $SC_LISTEN; do echo "LISTEN 0 4096 $l 0.0.0.0:*"; done; fi`,
  docker: String.raw`case "$*" in
  "compose version") exit 0;;
  "version --format"*) echo "$SC_ENGINE";;
  *" up -d"*) touch "$SC_DIR/up"; echo "volume=$HOMELAB_N8N_DATA_VOLUME env-file=$HOMELAB_N8N_ENV_FILE uid=$HOMELAB_N8N_UID" >> "$SC_DIR/calls.log";;
  *" down"*) if [ "$SC_DOWN_FAILS" = 1 ]; then exit 1; fi; rm -f "$SC_DIR/up"; touch "$SC_DIR/removed";;
  "stop "*) rm -f "$SC_DIR/up";;
  "volume inspect"*Labels*) echo "${D}{SC_PROJECT:-<no value>}";;
  "volume inspect"*) case " $SC_VOLUMES " in *" $3 "*) exit 0;; *) exit 1;; esac;;
  "run "*"--user 0:0 --cap-drop ALL --cap-add CHOWN"*) [ "$SC_CHOWN_FAILS" != 1 ] || exit 1; echo "${D}{SC_HANDED:-0}";;
  "run "*) [ "$SC_HAS_DATA" != 0 ];;
  "image inspect n8nio/n8n:"*) [ "$SC_IMAGE_MISSING" != 1 ];;
  "pull "*) [ "$SC_PULL_FAILS" != 1 ];;
  *"volume="*) printf '%s\n' ${name} $SC_VOLUME_USERS;;
  "ps -a --filter network="*) printf '%s\n' ${D}{SC_MEMBERS:-${name}};;
  "ps -q"*) if [ -f "$SC_DIR/up" ]; then echo ${name}; fi;;
  *getuid*) echo "${D}{SC_CONTAINER_IDS:-$HOMELAB_N8N_UID:$HOMELAB_N8N_UID}";;
  *proc/self/mounts*) u=$HOMELAB_N8N_UID; printf '%s' "${D}{SC_TMPFS_IN:-/home/node/.cache=tmpfs:$u:$u:700 /home/node/.n8n-files=tmpfs:$u:$u:700}";;
  *NODES_EXCLUDE*) printf '%s' "$SC_FILES_IN";;
  *HostConfig.Tmpfs*) u=$HOMELAB_N8N_UID; o="rw,noexec,nosuid,nodev,uid=$u,gid=$u,mode=0700"; echo "${D}{SC_TMPFS:-/home/node/.cache=$o,size=128m /home/node/.n8n-files=$o,size=64m }";;
  *State.Status*) echo "${D}{SC_STATE:-running 0}";;
  *accessSync*) [ "$SC_WRITABLE" = 1 ];;
  *'"/home/node/.n8n"'*) if [ -f "$SC_DIR/up" ] && [ -n "$SC_UP_VOLUME" ]; then echo "$SC_UP_VOLUME"; elif [ -f "$SC_DIR/up" ] && [ -n "$HOMELAB_N8N_DATA_VOLUME" ]; then echo "$HOMELAB_N8N_DATA_VOLUME"; else echo "${D}{SC_IN_USE:-n8n_n8n-data}"; fi;;
  *" logs"*) echo "(logs)";;
  "ps -a"*) if [ "$SC_PS_FAIL" = 1 ]; then exit 1; fi; if { [ "$SC_EXISTED" = 1 ] && [ ! -f "$SC_DIR/removed" ]; } || [ -f "$SC_DIR/up" ]; then echo ${name}; fi;;
  *RestartPolicy*) echo "$SC_POLICY";;
  *NetworkSettings.Ports*) echo "$SC_BINDINGS";;
  *NetworkSettings.Networks*) echo "$SC_NETS";;
  *HostConfig.Privileged*) echo "$SC_POSTURE";;
  *HostConfig.Devices*) echo "$SC_DEVICES";;
  *"{{.Type}}"*) echo "$SC_MOUNT_SET";;
  *Mounts*) echo "/var/lib/docker/volumes/n8n_n8n-data/_data $SC_EXTRA_MOUNT";;
  "image inspect"*) echo "n8nio/n8n@$SC_DIGEST";;
  *"{{.Image}}"*) echo sha256:0123;;
  *) exit 0;;
esac`,
  curl: String.raw`case "$*" in
  *http_code*) printf '%s' "$SC_HTTP";;
  *rest/settings*) case "$SC_SETUP" in true|false) printf '{"data":{"settingsMode":"public","userManagement":{"authenticationMethod":"email", "showSetupOnFirstLoad": %s,"smtpSetup":false}}}' "$SC_SETUP";; *) printf '<html>n8n is starting up</html>';; esac;;
esac`,
  tailscale: String.raw`case "$*" in
  "serve status --json") if [ -f "$SC_DIR/served" ]; then [ "$SC_STATUS_FAIL" != after ] || exit 1; printf '%s' "$SC_AFTER"; else [ "$SC_STATUS_FAIL" != before ] || exit 1; printf '%s' "$SC_BEFORE"; fi;;
  "serve --bg"*) [ "$SC_PUBLISH_FAILS" != 1 ] || exit 1; touch "$SC_DIR/served";;
  *" off") [ "$SC_OFF_FAILS" != 1 ];;
  *) true;;
esac`,
  getent: String.raw`case "$1" in passwd) [ -n "$SC_PASSWD" ] && echo "$SC_PASSWD" || exit 2;; group) [ -n "$SC_GROUP" ] && echo "$SC_GROUP" || exit 2;; esac`,
  // Records each key file it is asked to move; fails on request, to test an interrupted write.
  mv: String.raw`[ "$SC_MV_FAILS" != 1 ] || exit 1; exec /usr/bin/mv "$@"`,
};

function runInstall(args, s = {}) {
  const tmp = mkdtempSync(join(tmpdir(), "n8n-install-")).replaceAll("\\", "/");
  const state = `${tmp}/state`;
  const key = s.envFile ? (s.key ?? fakeKey()) : null;
  if (s.envFile || s.recorded) mkdirSync(state);
  if (s.envFile) write(`${state}/n8n.env`, `# test\nN8N_ENCRYPTION_KEY=${key}\nN8N_HOST=${s.envHost ?? HOST}\nN8N_PROTOCOL=https\n`);
  if (s.recorded) write(`${state}/data-volume`, `${s.recorded}\n`);
  if (s.recordedUid) { mkdirSync(state, { recursive: true }); write(`${state}/uid`, `${s.recordedUid}\n`); }
  if (s.leftoverNew) { mkdirSync(state, { recursive: true }); write(`${state}/n8n.env.new`, "N8N_ENCRYPTION_KEY=half\n"); }
  for (const [cmd, body] of Object.entries(stubs)) {
    const p = join(tmp, cmd);
    write(p, `#!/usr/bin/env bash\necho "${cmd} $*" >> "$SC_DIR/calls.log"\n${body}\n`);
    chmodSync(p, 0o755);
  }
  const env = {
    ...process.env, PATH: `${tmp}${process.platform === "win32" ? ";" : ":"}${process.env.PATH}`, SC_DIR: tmp,
    SC_UID: String(s.uid ?? 0), SC_OCCUPIED: s.occupied ? "1" : "0", SC_LISTEN: s.listen ?? "127.0.0.1:5678",
    SC_NO_LISTENER: s.noListener ? "1" : "0", SC_EXISTED: s.existed ? "1" : "0", SC_POLICY: s.policy ?? "unless-stopped",
    SC_EXTRA_MOUNT: s.socket ? "/var/run/docker.sock" : "", SC_DIGEST: s.digest ?? pinned,
    SC_CONTAINER_IDS: s.containerIds ?? "", SC_WRITABLE: s.writable === false ? "0" : "1", SC_HTTP: s.http ?? "200",
    SC_SETUP: s.setup ?? "false", SC_BEFORE: s.before ?? MC, SC_AFTER: s.after ?? BOTH,
    SC_BINDINGS: s.bindings ?? "5678/tcp=127.0.0.1:5678 ", SC_POSTURE: s.posture ?? POSTURE, SC_MEMBERS: s.members ?? "",
    SC_NETS: s.nets ?? NETS, SC_MOUNT_SET: s.mountSet ?? "volume:/home/node/.n8n ", SC_DEVICES: s.devices ?? "",
    SC_PS_FAIL: s.psFail ? "1" : "0", SC_DOWN_FAILS: s.downFails ? "1" : "0",
    SC_PROJECT: s.project ?? "", SC_HAS_DATA: s.hasData === false ? "0" : "1", SC_VOLUME_USERS: s.volumeUsers ?? "",
    SC_VOLUMES: s.volumes ?? "", SC_IN_USE: s.inUse ?? "", SC_UP_VOLUME: s.upVolume ?? "",
    SC_ENGINE: s.engine ?? "29.1.3", SC_STATUS_FAIL: s.statusFail ?? "", SC_PUBLISH_FAILS: s.publishFails ? "1" : "0",
    SC_STAT_DIR: s.statDir ?? "", SC_STAT_FILE: s.statFile ?? "",
    SC_PASSWD: s.passwd ?? "", SC_GROUP: s.group ?? "", SC_CHOWN_FAILS: s.chownFails ? "1" : "0", SC_HANDED: s.handed ?? "",
    SC_IMAGE_MISSING: s.imageMissing ? "1" : "0", SC_PULL_FAILS: s.pullFails ? "1" : "0", SC_OFF_FAILS: s.offFails ? "1" : "0",
    SC_MV_FAILS: s.mvFails ? "1" : "0", HOMELAB_N8N_UID: s.uidOverride ?? "",
    SC_TMPFS: s.tmpfs ?? "", SC_TMPFS_IN: s.tmpfsIn ?? "", SC_FILES_IN: s.filesIn ?? FILES_OK, SC_STATE: s.containerState ?? "",
    HOMELAB_N8N_STATE_DIR: state, HOMELAB_N8N_SERVE_BACKUP_DIR: `${tmp}/backups`,
    HOMELAB_N8N_DATA_VOLUME: s.useVolume ?? "",
    HOMELAB_N8N_TAILNET_HOST: s.host === undefined ? (s.envFile ? "" : HOST) : s.host,
  };
  const r = spawnSync("bash", [join(repo, dir, "install.sh"), ...args], { encoding: "utf8", env });
  const tryRead = (f) => { try { return readFileSync(f, "utf8"); } catch { return null; } };
  let saved = [];
  try { saved = readdirSync(`${tmp}/backups`).map((f) => readFileSync(`${tmp}/backups/${f}`, "utf8")); } catch { /* none saved */ }
  const envText = tryRead(`${state}/n8n.env`);
  const result = {
    status: r.status, out: r.stdout + r.stderr, calls: tryRead(`${tmp}/calls.log`) ?? "", saved, tmp, envText,
    key: envText?.match(/^N8N_ENCRYPTION_KEY=(.*)$/m)?.[1] ?? key, state: tryRead(`${state}/data-volume`)?.trim() ?? null,
    uid: tryRead(`${state}/uid`)?.trim() ?? null,
    leftovers: (() => { try { return readdirSync(state); } catch { return []; } })(),
  };
  rmSync(tmp, { recursive: true, force: true });
  return result;
}
const bashOpts = { skip: hasBash ? false : "bash is not available" };
const removed = (r) => /docker compose .* down/.test(r.calls);
const started = (r) => /up -d/.test(r.calls);
// The key must never be shown or handed to a command: not in the output, and not in any stand-in's arguments.
const keyHidden = (r, label = "") => {
  assert.ok(r.key && r.key.length >= 24, `there is a key to look for ${label}`);
  assert.ok(!r.out.includes(r.key), `the key is not in the output ${label}`);
  assert.ok(!r.calls.includes(r.key), `the key is not in any command's arguments ${label}`);
  assert.ok(!r.out.includes(r.key.slice(0, 16)), `no part of the key is shown ${label}`);
};

test("install script: refuses without root, and refuses unknown options, changing nothing", bashOpts, () => {
  const r = runInstall([], { uid: 1000 });
  assert.notEqual(r.status, 0);
  assert.match(r.out, /run it with sudo/);
  assert.doesNotMatch(r.calls, /docker|stat|chmod/, "nothing touched before the root check");
  assert.equal(r.envText, null, "no key file without root");
  for (const args of [["--publish"], ["--serve", "--yes"], ["--owner-account-exists"], ["", "--owner-account-exists"], ["--admin-account-exists"], ["--serve", "--owner-account-exists", "--now"]]) {
    const bad = runInstall(args);
    assert.notEqual(bad.status, 0, args.join(" "));
    assert.doesNotMatch(bad.calls, /docker/, args.join(" "));
    assert.equal(bad.envText, null);
  }
});

test("install script: a first install generates the key, starts the pinned file and verifies everything, publishing nothing", bashOpts, () => {
  const r = runInstall([], { setup: "true" });
  assert.equal(r.status, 0, r.out);
  assert.match(r.calls, /docker compose -f .*n8n\/compose\.yml up -d/);
  assert.match(r.calls, /volume=n8n_n8n-data env-file=.*\/state\/n8n\.env/);
  for (const line of [
    /Encryption key: generated and saved in .*\/state\/n8n\.env \(root only, 0600\)/, /Answering: HTTP 200/, /Listening on: 127\.0\.0\.1:5678/,
    /Private: Docker publishes 127\.0\.0\.1:5678 only, IPv4 and IPv6 listeners checked; own network n8n_n8n, shared with nothing/,
    /Least privilege: not privileged, every capability dropped, none added, no-new-privileges, no devices/, /Image: the pinned digest/,
    /Restarts after a reboot: yes/, /Docker socket: not mounted\. Host folders: none\. User: 10050:10050 \(no account on this machine\)\. Data volume n8n_n8n-data: writable/,
    /Owner account: not created yet/, /create n8n's owner account now/,
  ]) assert.match(r.out, line);
  assert.doesNotMatch(r.calls, /tailscale/, "no tailnet change without --serve");
  assert.equal(r.state, "n8n_n8n-data", "the verified volume is recorded");
  assert.match(r.key, /^[0-9a-f]{64}$/, "256 bits, hex");
  const url = `https://${HOST}:5443/`;
  for (const l of [`N8N_HOST=${HOST}`, "N8N_PROTOCOL=https", `N8N_EDITOR_BASE_URL=${url}`, `N8N_WEBHOOK_URL=${url}`, `WEBHOOK_URL=${url}`]) {
    assert.ok(r.envText.split("\n").includes(l), l);
  }
  assert.deepEqual(r.leftovers.sort(), ["data-volume", "n8n.env", "uid"], "no temporary key file left behind");
  keyHidden(r);
  const other = runInstall([], { setup: "true" });
  assert.notEqual(other.key, r.key, "each install gets its own key");
});

test("install script: running it again keeps the key, the install and the tailnet name", bashOpts, () => {
  const r = runInstall([], { existed: true, envFile: true, recorded: "n8n_n8n-data", volumes: "n8n_n8n-data" });
  assert.equal(r.status, 0, r.out);
  assert.ok(!removed(r));
  assert.match(r.out, /Encryption key: kept from .*n8n\.env/);
  assert.equal(r.key, fakeKey(), "the key is never replaced");
  assert.match(r.envText, /^# test\n/m, "the file is left exactly as it was");
  assert.doesNotMatch(r.calls, /chmod/, "nothing rewritten");
  assert.match(r.out, /Owner account: exists/);
  keyHidden(r);
  const moved = runInstall([], { existed: true, envFile: true, volumes: "n8n_n8n-data", host: "homelab.tailnet-test.ts.net" });
  assert.equal(moved.status, 0, moved.out);
  assert.match(moved.out, /Changing n8n's tailnet address from lenovo\.tailnet-test\.ts\.net to homelab\.tailnet-test\.ts\.net \(the key is kept\)/);
  assert.equal(moved.key, fakeKey(), "a new address keeps the key");
  assert.match(moved.envText, /^N8N_WEBHOOK_URL=https:\/\/homelab\.tailnet-test\.ts\.net:5443\/$/m);
  keyHidden(moved);
});

test("install script: the tailnet name must be given on a first install, and be a tailnet name", bashOpts, () => {
  for (const [host, message] of [["", /say the Lenovo's tailnet name/], ["n8n.example.com", /is not a tailnet name/], ["Lenovo.tailnet-test.ts.net", /is not a tailnet name/], ["a b.ts.net", /is not a tailnet name/], ["x.ts.net\nN8N_HOST=evil", /is not a tailnet name/]]) {
    const r = runInstall([], { host });
    assert.notEqual(r.status, 0, host);
    assert.match(r.out, message, host);
    assert.ok(!started(r));
    assert.equal(r.envText, null, "no key file written");
  }
});

test("install script: a missing key file is never replaced while n8n's data exists", bashOpts, () => {
  for (const s of [{ volumes: "n8n_n8n-data" }, { existed: true, volumes: "n8n_n8n-data" }, { recorded: "n8n_n8n-restored", volumes: "n8n_n8n-restored" }]) {
    const r = runInstall([], s);
    assert.notEqual(r.status, 0, JSON.stringify(s));
    assert.match(r.out, /data volume .* exists but its key file .* is missing/);
    assert.ok(!started(r));
    assert.equal(r.envText, null, "no new key generated");
  }
  const bad = runInstall([], { existed: true, envFile: true, key: "short", volumes: "n8n_n8n-data" });
  assert.notEqual(bad.status, 0);
  assert.match(bad.out, /holds no usable N8N_ENCRYPTION_KEY/);
  assert.ok(!started(bad));
  assert.ok(!bad.out.includes("short"), "even a bad key is not shown");
});

test("install script: root-only files must really be root's alone, or nothing happens", bashOpts, () => {
  const loose = [
    [{ statFile: "644 0 0" }, /n8n\.env must be owned by root with mode 600 \(it is: 644 0 0\)/],
    [{ statFile: "600 1000 1000" }, /n8n\.env must be owned by root with mode 600 \(it is: 600 1000 1000\)/],
    [{ statFile: "640 0 1000" }, /must be owned by root with mode 600/],
    [{ statDir: "755 0 0" }, /state must be owned by root with mode 700 \(it is: 755 0 0\)/],
  ];
  for (const [s, message] of loose) {
    const r = runInstall([], { existed: true, envFile: true, volumes: "n8n_n8n-data", ...s });
    assert.notEqual(r.status, 0, JSON.stringify(s));
    assert.match(r.out, message, JSON.stringify(s));
    assert.match(r.out, /consider the key exposed/);
    assert.ok(!started(r), JSON.stringify(s));
    keyHidden(r, JSON.stringify(s));
  }
  // A first install checks the real result after writing, not just that it asked for 0600.
  const after = runInstall([], { statFile: "644 0 0" });
  assert.notEqual(after.status, 0);
  assert.match(after.out, /must be owned by root with mode 600/);
  assert.ok(!started(after), "n8n is not started with a key file others could read");
  assert.match(after.calls, /^chmod 600 .*\/state\/n8n\.env\.new$/m, "the key file is made 0600 before it gets its name");
  assert.match(after.calls, /^chmod 700 .*\/state$/m);
  assert.match(after.calls, /^stat -c %a %u %g .*\/state\/n8n\.env$/m, "the real file is checked");
});

test("install script: every root-only path is only touched after the root check, and the key only by shell built-ins", () => {
  const lines = script.split("\n");
  const rootCheck = lines.findIndex((l) => l.includes('[ "$(id -u)" -eq 0 ]'));
  assert.ok(rootCheck > 0, "there is a root check");
  const rootOnly = /state_dir|env_file|saved_dir|\/etc\/homelab-n8n|\/var\/backups|data-volume|\$key\b|\$\{key/;
  lines.forEach((l, i) => {
    if (l.trimStart().startsWith("#") || !rootOnly.test(l.replace(/\s#\s.*$/, ""))) return;
    assert.ok(i > rootCheck, `line ${i + 1} touches a root-only path before the root check: ${l.trim()}`);
  });
  const code = uncommented(script).replace(/"(?:[^"\\]|\\.)*"/g, '""'); // messages may advise sudo; code never runs it
  assert.match(uncommented(script), /Fix it with: sudo chown/, "the advice is there, so stripping messages is tested");
  assert.doesNotMatch(code, /^\s*sudo\b|(;|&&|\|\||\||\$\(|then|do)\s+sudo\b/m, "it is already root; it never runs sudo");
  assert.doesNotMatch(code, /chmod (?!600 |700 )/, "no mode other than 600 or 700");
  assert.doesNotMatch(uncommented(script), /set -x|cat "\$env_file"|cat \$env_file|echo "\$key"|say .*\$key/);
  // Every use of the key: a test, or printf (a built-in) into the root-only file. Never an external command's argument.
  const uses = lines.filter((l) => !l.trimStart().startsWith("#") && /\$key\b|\$\{key/.test(l));
  assert.ok(uses.length >= 3);
  for (const l of uses) {
    assert.match(l.trim(), /^(\[\[ \$key =~ |(if )?\[ -[nz] "\$key" \]|printf 'N8N_ENCRYPTION_KEY=%s\\n' "\$key"$)/, `key used only by built-ins: ${l.trim()}`);
  }
  // Every root-only file is written with umask 077 in effect.
  for (const l of lines.filter((x) => /> "\$(tmp|saved|state_dir\/(data-volume|uid))"/.test(x) && !x.trimStart().startsWith("#"))) {
    const at = lines.indexOf(l);
    assert.ok(lines.slice(Math.max(0, at - 15), at + 1).some((x) => x.includes("umask 077")), `written under umask 077: ${l.trim()}`);
  }
});

test("README: every command that touches root-only paths, Docker or the install script starts with sudo", () => {
  const spans = [...readme.matchAll(/`([^`\n]+)`/g)].map((m) => m[1]);
  const marker = /\/etc\/homelab-n8n|\/var\/backups\/homelab-n8n|install\.sh|volume-(backup|restore)\.sh|\bdocker\b|n8n-backups/;
  const commands = spans.filter((s) => s.includes(" ") && marker.test(s) && /^[a-z]/.test(s));
  assert.ok(commands.length >= 10, `found ${commands.length} commands`);
  for (const c of commands) assert.match(c, /^sudo /, c);
  assert.match(readme, /prepared and tested here with stand-in commands, not yet installed/i);
});

test("install script: a port held by another program is left alone", bashOpts, () => {
  const r = runInstall([], { occupied: true });
  assert.notEqual(r.status, 0);
  assert.match(r.out, /something else already listens on port 5678/);
  assert.ok(!started(r));
  assert.equal(r.envText, null, "no key file written for an install that never started");
});

test("install script: Docker Engine older than 28, or Docker not answering, changes nothing", bashOpts, () => {
  for (const engine of ["27.5.1", "", "dev"]) {
    const r = runInstall([], { engine });
    assert.notEqual(r.status, 0, engine);
    assert.match(r.out, engine === "27.5.1" ? /older than 28\.0, so a port bound to 127\.0\.0\.1 is not private/ : /could not tell Docker Engine's version/);
    assert.ok(!started(r) && !removed(r));
    assert.equal(r.envText, null);
  }
  for (const engine of ["28.0.0", "29.1.3"]) assert.equal(runInstall([], { engine }).status, 0, engine);
  const noDocker = runInstall([], { psFail: true, existed: true, envFile: true });
  assert.notEqual(noDocker.status, 0);
  assert.match(noDocker.out, /Docker did not answer \(docker ps failed\); nothing was changed/);
  assert.ok(!started(noDocker) && !removed(noDocker));
});

test("install script: anything published or listening beyond loopback stops it, even if it already existed", bashOpts, () => {
  const exposures = [
    { bindings: "5678/tcp=0.0.0.0:5678 " }, { bindings: "5678/tcp=127.0.0.1:5678 5678/tcp=:::5678 " }, { bindings: "" },
    { bindings: "5678/tcp=127.0.0.1:5678 5679/tcp=0.0.0.0:5679 " },
    { listen: "0.0.0.0:5678" }, { listen: "127.0.0.1:5678 [::]:5678" }, { listen: "*:5678" }, { listen: "100.64.0.5:5678" },
    { nets: "host|host " }, { nets: "n8n_n8n|n8n_n8n mission-control_default " }, { nets: "bridge|bridge " },
  ];
  for (const s of exposures) {
    const r = runInstall([], { ...s, existed: true, envFile: true, volumes: "n8n_n8n-data" });
    assert.notEqual(r.status, 0, JSON.stringify(s));
    assert.match(r.out, /taking n8n down so nothing stays exposed \(the data volume and key file are kept\)/, JSON.stringify(s));
    assert.match(r.out, /Removed n8n's container and network; the data volume and the key file are kept/, JSON.stringify(s));
    assert.ok(removed(r), JSON.stringify(s));
    assert.doesNotMatch(r.calls, /down -v|volume rm/);
    assert.equal(r.key, fakeKey(), "the key file is kept");
    keyHidden(r, JSON.stringify(s));
  }
  assert.equal(runInstall([], { listen: "127.0.0.1:5678 [::1]:5678" }).status, 0, "IPv6 loopback is fine");
  const noProxy = runInstall([], { noListener: true });
  assert.equal(noProxy.status, 0, noProxy.out);
  assert.match(noProxy.out, /no proxy process \(Docker's userland proxy is off\)/);
});

test("install script: a failed first install removes only what it created; a failed re-check leaves the existing one", bashOpts, () => {
  const cases = [
    [{ http: "000" }, /did not answer/], [{ http: "503" }, /last HTTP status 503/],
    [{ digest: "sha256:" + "0".repeat(64) }, /not the pinned digest/], [{ policy: "no" }, /restart policy is 'no'/],
    [{ writable: false }, /cannot write to its data volume/], [{ upVolume: "something-else" }, /data is not on volume n8n_n8n-data/],
  ];
  for (const [c, message] of cases) {
    const first = runInstall([], c);
    assert.notEqual(first.status, 0, JSON.stringify(c));
    assert.match(first.out, message, JSON.stringify(c));
    assert.ok(removed(first), `removed after ${JSON.stringify(c)}`);
    assert.match(first.out, /the data volume and the key file are kept/);
    assert.doesNotMatch(first.calls, /down -v|volume rm/);
    assert.equal(first.state, null, "nothing recorded on a failure");
    assert.ok(first.envText, "the key file stays with the volume n8n may already have written to");
    keyHidden(first, JSON.stringify(c));
    const again = runInstall([], { ...c, existed: true, envFile: true, volumes: "n8n_n8n-data" });
    assert.notEqual(again.status, 0, JSON.stringify(c));
    assert.match(again.out, message, JSON.stringify(c));
    assert.ok(!removed(again), `existing install kept after ${JSON.stringify(c)}`);
  }
  const stuck = runInstall([], { http: "000", downFails: true });
  assert.match(stuck.out, /Could not remove n8n's container, so it was stopped instead/);
  assert.match(stuck.calls, /docker stop n8n-n8n-1/);
});

test("install script: an unsafe container is taken down, even if one existed before (volume and key kept)", bashOpts, () => {
  const cases = [
    [{ socket: true }, /Docker socket is mounted/], [{ containerIds: "0:0" }, /runs as 0:0, not n8n's own user 10050:10050/],
    [{ containerIds: "1000:1000" }, /runs as 1000:1000, not n8n's own user/],
    [{ mountSet: "volume:/home/node/.n8n bind:/home/node/.n8n/files " }, /mounts other than its data volume/],
    [{ mountSet: "bind:/home/node/.n8n " }, /mounts other than its data volume/],
    [{ devices: "/dev/dri/renderD128:/dev/dri/renderD128 " }, /has devices/],
    [{ posture: POSTURE.replace("privileged=false", "privileged=true") }, /runs privileged/],
    [{ posture: POSTURE.replace("drop=ALL", "drop=") }, /not every capability is dropped/],
    [{ posture: POSTURE.replace("add=", "add=NET_ADMIN") }, /capabilities added/],
    [{ posture: POSTURE.replace("opts=no-new-privileges:true", "opts=") }, /no-new-privileges is not set/],
    [{ members: `${name} other-app-1` }, /shared with other containers \(n8n-n8n-1 other-app-1\)/],
  ];
  for (const [c, message] of cases) {
    for (const s of [c, { ...c, existed: true, envFile: true, volumes: "n8n_n8n-data" }]) {
      const r = runInstall([], s);
      assert.notEqual(r.status, 0, JSON.stringify(s));
      assert.match(r.out, message, JSON.stringify(s));
      assert.match(r.out, /taking n8n down so (it does not keep running like that|nothing stays exposed)/, JSON.stringify(s));
      assert.ok(removed(r), `taken down after ${JSON.stringify(s)}`);
      assert.doesNotMatch(r.calls, /down -v|volume rm/);
      assert.equal(r.state, null, "nothing recorded");
    }
  }
});

test("install script: --serve is refused until the owner account exists, and the install stays", bashOpts, () => {
  const r = runInstall(["--serve"], { setup: "true" });
  assert.notEqual(r.status, 0);
  assert.match(r.out, /create n8n's owner account first/);
  assert.doesNotMatch(r.calls, /tailscale serve/);
  assert.ok(!removed(r), "the working install is not removed");
  assert.equal(r.state, "n8n_n8n-data", "the install itself was verified and recorded");
  const forced = runInstall(["--serve", "--owner-account-exists"], { setup: "true" });
  assert.notEqual(forced.status, 0, "the flag never overrides n8n saying setup is still waiting");
  assert.doesNotMatch(forced.calls, /serve --bg/);
  const unsure = runInstall(["--serve"], { setup: "" });
  assert.notEqual(unsure.status, 0);
  assert.match(unsure.out, /could not confirm n8n's owner account exists/);
  assert.doesNotMatch(unsure.calls, /serve --bg/);
  const confirmed = runInstall(["--serve", "--owner-account-exists"], { setup: "" });
  assert.equal(confirmed.status, 0, confirmed.out);
  assert.match(confirmed.calls, /^tailscale serve --bg --https=5443 http:\/\/127\.0\.0\.1:5678$/m, "exactly these arguments");
});

test("install script: --serve publishes to the tailnet only on 5443 and keeps every earlier address", bashOpts, () => {
  const ok = runInstall(["--serve"]);
  assert.equal(ok.status, 0, ok.out);
  assert.match(ok.calls, /^tailscale serve --bg --https=5443 http:\/\/127\.0\.0\.1:5678$/m, "exactly these arguments");
  assert.doesNotMatch(ok.calls, /tailscale funnel|serve reset|--https=443\b|--https=3443|--https=8920/);
  assert.match(ok.out, /existing addresses kept/);
  assert.equal(ok.saved.length, 1, "the setup before publishing is saved");
  assert.equal(ok.saved[0].trim(), MC);
  keyHidden(ok);
  const lost = runInstall(["--serve"], { after: NO_JELLYFIN });
  assert.notEqual(lost.status, 0);
  assert.match(lost.out, /existing Tailscale Serve entry \(("\/":\{"Proxy":"http:\/\/127\.0\.0\.1:8096"|"homelab:8920":\{"Handlers")\) is missing/);
  assert.match(lost.out, /The setup before is saved in .*tailscale-serve-before-.*\.json/);
  const moved = runInstall(["--serve"], { after: BOTH.replace('"homelab:3443"', '"homelab:4443"') });
  assert.notEqual(moved.status, 0);
  assert.match(moved.out, /existing Tailscale Serve entry \("homelab:3443":\{"Handlers"\) is missing/);
  const tcp = '{"TCP":{"443":{"HTTPS":true},"2222":{"TCPForward":"127.0.0.1:22"}},' + MC.slice(1);
  const lostTcp = runInstall(["--serve"], { before: tcp, after: '{"TCP":{"443":{"HTTPS":true}},' + BOTH.slice(1) });
  assert.notEqual(lostTcp.status, 0);
  assert.match(lostTcp.out, /existing Tailscale Serve entry \("2222":\{"TCPForward"\) is missing/);
  const notAdded = runInstall(["--serve"], { after: MC });
  assert.notEqual(notAdded.status, 0);
  assert.match(notAdded.out, /n8n's address on port 5443 is not in Tailscale Serve after publishing/);
});

test("install script: --serve never takes over port 5443 from something else, and changes nothing if already n8n's", bashOpts, () => {
  const taken = runInstall(["--serve"], { before: MC.replace(/\}\}\}$/, '},"homelab:5443":{"Handlers":{"/":{"Proxy":"http://127.0.0.1:9000"}}}}}') });
  assert.notEqual(taken.status, 0);
  assert.match(taken.out, /port 5443 on Tailscale Serve is already used by something else/);
  assert.doesNotMatch(taken.calls, /serve --bg/);
  const tcp = runInstall(["--serve"], { before: '{"TCP":{"5443":{"TCPForward":"127.0.0.1:22"}},' + MC.slice(1) });
  assert.notEqual(tcp.status, 0, "a raw TCP forward on 5443 counts as taken");
  assert.doesNotMatch(tcp.calls, /serve --bg/);
  const again = runInstall(["--serve"], { before: BOTH, existed: true, envFile: true, volumes: "n8n_n8n-data" });
  assert.equal(again.status, 0, again.out);
  assert.match(again.out, /Already published to your tailnet on port 5443; nothing changed/);
  assert.doesNotMatch(again.calls, /serve --bg/);
});

test("install script: --serve withdraws n8n's address if Funnel is on, before or after", bashOpts, () => {
  const funnel = (j) => j.replace('{"Web"', '{"AllowFunnel":{"homelab:443":true},"Web"');
  const fresh = runInstall(["--serve"], { before: funnel(MC) });
  assert.notEqual(fresh.status, 0);
  assert.match(fresh.out, /Funnel is on for this machine, so n8n is not published/);
  assert.doesNotMatch(fresh.calls, /serve --bg|--https=5443 off/);
  const already = runInstall(["--serve"], { before: funnel(BOTH) });
  assert.notEqual(already.status, 0, "already published is not a pass while Funnel is on");
  assert.match(already.calls, /tailscale serve --https=5443 off/);
  const during = runInstall(["--serve"], { after: funnel(BOTH) });
  assert.notEqual(during.status, 0);
  assert.match(during.calls, /tailscale serve --https=5443 off/);
  assert.match(during.out, /Funnel is on/);
});

test("install script: Tailscale not answering never leaves an unchecked address published", bashOpts, () => {
  const before = runInstall(["--serve"], { statusFail: "before" });
  assert.notEqual(before.status, 0);
  assert.match(before.out, /could not read Tailscale Serve's setup \(is Tailscale running\?\)\. Not published/);
  assert.doesNotMatch(before.calls, /serve --bg/);
  assert.ok(!removed(before), "the verified install stays");
  const publish = runInstall(["--serve"], { publishFails: true });
  assert.notEqual(publish.status, 0);
  assert.match(publish.out, /tailscale serve did not publish n8n/);
  const after = runInstall(["--serve"], { statusFail: "after" });
  assert.notEqual(after.status, 0);
  assert.match(after.calls, /tailscale serve --https=5443 off/);
  assert.match(after.out, /could not read Tailscale Serve's setup back after publishing, so n8n's address was withdrawn/);
});

test("install script: --stop keeps the container, data and key, and gives the backup command for the volume in use", bashOpts, () => {
  const r = runInstall(["--stop"], { existed: true, envFile: true });
  assert.equal(r.status, 0, r.out);
  assert.match(r.calls, /docker stop n8n-n8n-1\n/);
  assert.doesNotMatch(r.calls, /down|volume rm|up -d/);
  assert.match(r.out, /container and its data volume \(n8n_n8n-data\) are kept/);
  assert.match(r.out, /sudo MC_DATA_VOLUME=n8n_n8n-data deploy\/volume-backup\.sh \/var\/backups\/homelab-n8n\n/);
  assert.match(r.out, /Back up the key file as well/);
  assert.equal(r.key, fakeKey());
  keyHidden(r);
  for (const recorded of ["n8n_n8n-data", "../etc"]) {
    const any = runInstall(["--stop"], { existed: true, recorded, inUse: "n8n_n8n-restored", engine: "27.0.0", statFile: "644 0 0" });
    assert.equal(any.status, 0, `--stop works whatever the record, engine or key file: ${any.out}`);
    assert.match(any.out, /MC_DATA_VOLUME=n8n_n8n-restored deploy\/volume-backup\.sh/);
  }
  const none = runInstall(["--stop"]);
  assert.equal(none.status, 0);
  assert.match(none.out, /not installed here; nothing to stop/);
  assert.doesNotMatch(none.calls, /docker stop/);
});

test("install script: moves onto a restored copy only when it is n8n's data made with the same key", bashOpts, () => {
  const restored = "n8n_n8n-restored";
  const both = `n8n_n8n-data ${restored}`;
  const base = { existed: true, envFile: true, recorded: "n8n_n8n-data", volumes: both };
  const moved = runInstall([], { ...base, useVolume: restored });
  assert.equal(moved.status, 0, moved.out);
  assert.match(moved.out, /Moving n8n's data from volume n8n_n8n-data to n8n_n8n-restored\. n8n_n8n-data is kept unchanged/);
  assert.match(moved.out, /Data volume n8n_n8n-restored: writable/);
  assert.match(moved.calls, /run --rm --network none --user 0:0 --cap-drop ALL --cap-add DAC_READ_SEARCH --security-opt no-new-privileges:true --env-file .*\/state\/n8n\.env -v n8n_n8n-restored:\/data:ro --entrypoint node n8nio\/n8n:[^ ]+@sha256:[0-9a-f]{64} -e .*encryptionKey===process\.env\.N8N_ENCRYPTION_KEY/);
  assert.doesNotMatch(moved.calls, /down|volume rm/);
  assert.equal(moved.state, restored);
  keyHidden(moved);
  const later = runInstall([], { existed: true, envFile: true, inUse: restored, recorded: restored, volumes: both });
  assert.equal(later.status, 0, later.out);
  assert.match(later.out, /Data volume n8n_n8n-restored: writable/, "a later plain run stays on the restored volume");
  const pruned = runInstall([], { envFile: true, recorded: restored, volumes: both });
  assert.equal(pruned.status, 0, pruned.out);
  assert.match(pruned.out, /Data volume n8n_n8n-restored: writable/, "a pruned container comes back on the recorded volume");
  const conflict = runInstall([], { existed: true, envFile: true, inUse: "n8n_n8n-data", recorded: restored, volumes: both });
  assert.notEqual(conflict.status, 0);
  assert.match(conflict.out, /the container uses volume n8n_n8n-data but n8n_n8n-restored is recorded/);
  const refusals = [
    [{ useVolume: "n8n_n8n-restord" }, /volume n8n_n8n-restord does not exist; nothing was changed/],
    [{ useVolume: "../etc" }, /invalid volume name/],
    [{ useVolume: "jellyfin_jellyfin-config", volumes: "n8n_n8n-data jellyfin_jellyfin-config", project: "jellyfin" }, /belongs to jellyfin, not n8n/],
    [{ useVolume: restored, volumeUsers: "uptime-kuma-uptime-kuma-1" }, /is used by another container \(uptime-kuma-uptime-kuma-1\)/],
    [{ useVolume: restored, hasData: false }, /holds no n8n data made with this key/],
  ];
  for (const [s, message] of refusals) {
    const r = runInstall([], { ...base, ...s });
    assert.notEqual(r.status, 0, JSON.stringify(s));
    assert.match(r.out, message);
    assert.ok(!started(r), JSON.stringify(s));
    assert.equal(r.state, "n8n_n8n-data", "the record is unchanged on a refusal");
    keyHidden(r, JSON.stringify(s));
  }
  const noKey = runInstall([], { useVolume: restored, volumes: restored });
  assert.notEqual(noKey.status, 0);
  assert.match(noKey.out, /there is no key file for volume n8n_n8n-restored/);
  assert.equal(noKey.envText, null, "no key is invented for restored data");
});

// Review fixes (second round).
const hex64 = /[0-9a-f]{64}/;

test("install script (review): n8n runs as its own id, never an account or group on the machine", bashOpts, () => {
  const first = runInstall([]);
  assert.equal(first.status, 0, first.out);
  assert.match(first.calls, /uid=10050$/m, "compose runs it as 10050");
  assert.equal(first.uid, "10050", "the verified id is recorded");
  for (const [s, message] of [
    [{ passwd: "rhys:x:10050:10050::/home/rhys:/bin/bash" }, /user id 10050 is the account 'rhys' on this machine/],
    [{ group: "media:x:10050:rhys" }, /group id 10050 is the group 'media' on this machine/],
    [{ uidOverride: "1000" }, /must be a number from 10000 to 59999 \(got: '1000'\)/],
    [{ uidOverride: "0" }, /must be a number from 10000 to 59999/],
    [{ uidOverride: "10050:0" }, /must be a number from 10000 to 59999/],
    [{ recordedUid: "../etc" }, /must be a number from 10000 to 59999/],
  ]) {
    const r = runInstall([], s);
    assert.notEqual(r.status, 0, JSON.stringify(s));
    assert.match(r.out, message, JSON.stringify(s));
    assert.ok(!started(r), JSON.stringify(s));
  }
  const taken = runInstall([], { passwd: "rhys:x:10050:10050::/home/rhys:/bin/bash" });
  assert.equal(taken.envText, null, "no key file is written for an install that is refused");
  const chosen = runInstall([], { uidOverride: "20001" });
  assert.equal(chosen.status, 0, chosen.out);
  assert.match(chosen.calls, /uid=20001$/m);
  assert.match(chosen.out, /User: 20001:20001 \(no account on this machine\)/);
  assert.equal(chosen.uid, "20001");
  const later = runInstall([], { existed: true, envFile: true, volumes: "n8n_n8n-data", recordedUid: "20001" });
  assert.equal(later.status, 0, later.out);
  assert.match(later.calls, /uid=20001$/m, "a later run keeps the recorded id");
  const change = runInstall([], { existed: true, envFile: true, volumes: "n8n_n8n-data", recordedUid: "20001", uidOverride: "20002" });
  assert.equal(change.status, 0, change.out);
  assert.match(change.out, /Changing n8n's user id from 20001 to 20002/);
  assert.match(change.calls, /-e .* 20002$/m, "the volume is handed to the new id");
});

test("install script (review): the volume is handed to n8n's id before it starts, by a pinned, offline, minimal root container", bashOpts, () => {
  const r = runInstall([], { handed: "3" });
  assert.equal(r.status, 0, r.out);
  const lines = r.calls.split("\n");
  const at = (re) => lines.findIndex((l) => re.test(l));
  const create = at(/^docker compose .* up --no-start$/);
  const chown = at(/^docker run --rm --network none --user 0:0 --cap-drop ALL --cap-add CHOWN --cap-add DAC_READ_SEARCH --security-opt no-new-privileges:true -v n8n_n8n-data:\/data --entrypoint node n8nio\/n8n:3\.4\.5@sha256:[0-9a-f]{64} -e .*lchownSync.* 10050$/);
  const start = at(/^docker compose .* up -d$/);
  assert.ok(create >= 0 && chown > create && start > chown, `created, handed over, then started:\n${r.calls}`);
  assert.doesNotMatch(lines[chown], /[^l]chownSync\(|followSymlinks|chown -R/, "links are never followed (lchown only)");
  assert.match(r.out, /Data volume n8n_n8n-data: 3 entries handed to n8n's user 10050/);
  assert.match(runInstall([]).out, /Data volume n8n_n8n-data: already n8n's user 10050's/);
  const failed = runInstall([], { chownFails: true });
  assert.notEqual(failed.status, 0);
  assert.match(failed.out, /could not hand volume n8n_n8n-data to n8n's user 10050/);
  assert.ok(!started(failed), "never started with the wrong owner");
  assert.ok(removed(failed), "a first install removes the container it created");
  assert.match(failed.out, /the data volume and the key file are kept/);
});

test("install script (review): a port published beyond loopback is taken down before waiting for n8n to answer", bashOpts, () => {
  const r = runInstall([], { bindings: "5678/tcp=0.0.0.0:5678 " });
  assert.notEqual(r.status, 0);
  assert.match(r.out, /Docker publishes it beyond loopback/);
  assert.ok(removed(r));
  assert.doesNotMatch(r.calls, /^curl /m, "taken down before any wait on its health");
});

test("install script (review): an address that cannot be withdrawn is reported, never passed over", bashOpts, () => {
  const funnel = (j) => j.replace('{"Web"', '{"AllowFunnel":{"homelab:443":true},"Web"');
  for (const s of [{ after: funnel(BOTH), offFails: true }, { before: funnel(BOTH), offFails: true }]) {
    const r = runInstall(["--serve"], s);
    assert.notEqual(r.status, 0);
    assert.match(r.out, /n8n's address could not be withdrawn\. Withdraw it now: sudo tailscale serve --https=5443 off/);
  }
  const unread = runInstall(["--serve"], { statusFail: "after", offFails: true });
  assert.notEqual(unread.status, 0);
  assert.match(unread.out, /nor withdraw n8n's address\. Withdraw it now/);
});

test("install script (review): a failed download is reported as one, not as bad data", bashOpts, () => {
  const pulled = runInstall([], { imageMissing: true });
  assert.equal(pulled.status, 0, pulled.out);
  assert.match(pulled.calls, /^docker pull -q n8nio\/n8n:3\.4\.5@sha256:[0-9a-f]{64}$/m);
  assert.doesNotMatch(runInstall([]).calls, /docker pull/, "pulled only if missing");
  const r = runInstall([], { existed: true, envFile: true, recorded: "n8n_n8n-data", volumes: "n8n_n8n-data n8n_n8n-restored", useVolume: "n8n_n8n-restored", imageMissing: true, pullFails: true });
  assert.notEqual(r.status, 0);
  assert.match(r.out, /could not download the pinned image/);
  assert.doesNotMatch(r.out, /holds no n8n data/);
  assert.ok(!started(r));
});

test("install script (review): a half-written key file is cleared, and a failed write leaves none", bashOpts, () => {
  const left = runInstall([], { leftoverNew: true });
  assert.equal(left.status, 0, left.out);
  assert.match(left.out, /Removed a half-written key file left by an earlier run/);
  assert.deepEqual(left.leftovers.sort(), ["data-volume", "n8n.env", "uid"]);
  const again = runInstall([], { existed: true, envFile: true, volumes: "n8n_n8n-data", leftoverNew: true });
  assert.equal(again.status, 0, again.out);
  assert.ok(!again.leftovers.includes("n8n.env.new"));
  assert.equal(again.key, fakeKey(), "the real key file is untouched");
  const failed = runInstall([], { mvFails: true });
  assert.notEqual(failed.status, 0);
  assert.match(failed.out, /could not write .*n8n\.env; nothing else was changed/);
  assert.ok(!failed.leftovers.includes("n8n.env.new"), "the temporary file holding the new key is removed");
  assert.equal(failed.envText, null);
  assert.ok(!started(failed));
  assert.doesNotMatch(failed.out + failed.calls.replace(/sha256:[0-9a-f]{64}/g, ""), hex64, "no key in output or arguments");
});

test("install script (review): a slow first start is asked again, and 'could not tell' still says to create the owner now", bashOpts, () => {
  const r = runInstall([], { setup: "" });
  assert.equal(r.status, 0, r.out);
  assert.equal((r.calls.match(/rest\/settings/g) ?? []).length, 31, "asked again for about a minute");
  assert.match(r.out, /Owner account: could not tell/);
  assert.match(r.out, /did not say whether its owner account exists/);
  assert.match(r.out, /create n8n's owner account now/);
  assert.match(r.out, /run with --serve/);
});

// Second review. n8n 3.4.5 writes its editor's pages to <home>/.cache/n8n/public at every start and stops if it
// cannot; /home/node belongs to the image's user 1000, so n8n's own id needs that folder given to it (tmpfs). Its file
// nodes' one folder, ~/.n8n-files, is given the same way. Both are checked as configured and as n8n sees them.
const tmpfsEntries = [...body.matchAll(/\n      - (\/home\/node\/[^:\n]+):([^\n]+)/g)].map((m) => [m[1], m[2]]);
const TMPFS_OPTS = "rw,noexec,nosuid,nodev,uid=${HOMELAB_N8N_UID:-10050},gid=${HOMELAB_N8N_UID:-10050},mode=0700";

test("n8n (second review): in-memory .cache and .n8n-files, n8n's id's alone and inside the memory limit; file access settings written out", () => {
  assert.deepEqual(tmpfsEntries, [
    ["/home/node/.cache", `${TMPFS_OPTS},size=128m`],
    ["/home/node/.n8n-files", `${TMPFS_OPTS},size=64m`],
  ]);
  const total = tmpfsEntries.reduce((n, [, o]) => n + Number(o.match(/size=(\d+)m$/)[1]), 0);
  assert.match(body, /\n    mem_limit: 1g\n/);
  assert.ok(total <= 256, `in-memory folders at most a quarter of the 1 GB limit (${total} MB)`);
  assert.match(body, /\n      N8N_RESTRICT_FILE_ACCESS_TO: \/home\/node\/\.n8n-files\n/);
  assert.match(body, /\n      N8N_BLOCK_FILE_ACCESS_TO_N8N_FILES: "true"\n/);
  const exclude = body.match(/\n      NODES_EXCLUDE: '([^'\n]*)'\n/);
  assert.ok(exclude, "NODES_EXCLUDE is set");
  // n8n reads a value that is not a JSON list of strings as an empty list, which would load every node: so parse it.
  assert.deepEqual(JSON.parse(exclude[1]), ["n8n-nodes-base.executeCommand", "n8n-nodes-base.localFileTrigger"]);
  assert.ok(tmpfsEntries.some(([p]) => p === "/home/node/.n8n-files"), "the file nodes' folder is one of the in-memory ones");
  assert.ok(!"/home/node/.n8n-files/".startsWith("/home/node/.n8n/"), "and not inside n8n's data, which n8n blocks anyway");
});

test("install script (second review): it expects exactly the in-memory folders compose.yml asks for", bashOpts, () => {
  const def = script.split("\n").filter((l) => /^(tmpfs_opts\(\)|want_tmpfs=)/.test(l));
  assert.equal(def.length, 2);
  const r = spawnSync("bash", ["-c", `run_uid=10050\n${def.join("\n")}\nprintf '%s' "$want_tmpfs"`], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const fromCompose = tmpfsEntries.map(([p, o]) => `${p}=${o.replaceAll("${HOMELAB_N8N_UID:-10050}", "10050")} `).join("");
  assert.equal(r.stdout, fromCompose);
});

test("install script (second review): the in-memory folders and file settings are checked, for the id in use", bashOpts, () => {
  const r = runInstall([], { setup: "true" });
  assert.equal(r.status, 0, r.out);
  assert.match(r.calls, /docker inspect n8n-n8n-1 --format \{\{range \$p, \$o := \.HostConfig\.Tmpfs\}\}/);
  assert.match(r.calls, /docker exec n8n-n8n-1 node -e .*\/proc\/self\/mounts/);
  assert.match(r.calls, /docker exec n8n-n8n-1 node -e .*NODES_EXCLUDE/);
  assert.match(r.out, /In memory \(tmpfs, n8n's user only\): \/home\/node\/\.cache 128 MB, \/home\/node\/\.n8n-files 64 MB/);
  assert.match(r.out, /Execute Command and Local File Trigger not loaded/);
  const other = runInstall([], { setup: "true", uidOverride: "23456" });
  assert.equal(other.status, 0, other.out);
  // The stand-in answers for the id the script exported, so a script still expecting 10050 would fail here.
  const wrongId = runInstall([], { setup: "true", uidOverride: "23456", tmpfsIn: "/home/node/.cache=tmpfs:10050:10050:700 /home/node/.n8n-files=tmpfs:10050:10050:700" });
  assert.notEqual(wrongId.status, 0);
});

test("install script (second review): in-memory folders or file settings not as configured take n8n down", bashOpts, () => {
  const o = "rw,noexec,nosuid,nodev,uid=10050,gid=10050";
  const okIn = "/home/node/.n8n-files=tmpfs:10050:10050:700";
  const cases = [
    [{ tmpfs: "none" }, /in-memory folders are not the ones in compose\.yml/],
    [{ tmpfs: `/home/node/.cache=${o},mode=0700,size=128m ` }, /in-memory folders are not the ones in compose\.yml/],
    [{ tmpfs: `/home/node/.cache=${o},mode=0755,size=128m /home/node/.n8n-files=${o},mode=0700,size=64m ` }, /not the ones in compose\.yml/],
    [{ tmpfs: `/home/node/.cache=${o},mode=0700,size=900m /home/node/.n8n-files=${o},mode=0700,size=64m ` }, /not the ones in compose\.yml/],
    [{ tmpfsIn: `/home/node/.cache=tmpfs:1000:1000:700 ${okIn}` }, /not tmpfs owned by n8n's user alone with mode 0700/],
    [{ tmpfsIn: `/home/node/.cache=overlay:10050:10050:700 ${okIn}` }, /not tmpfs owned by n8n's user alone/],
    [{ tmpfsIn: `/home/node/.cache=tmpfs:10050:10050:755 ${okIn}` }, /not tmpfs owned by n8n's user alone/],
    [{ tmpfsIn: "/home/node/.cache=tmpfs:10050:10050:700" }, /not tmpfs owned by n8n's user alone/],
    [{ filesIn: '[[],"true","/home/node/.n8n-files"]' }, /file access settings are not the ones in compose\.yml/],
    [{ filesIn: '["unreadable","true","/home/node/.n8n-files"]' }, /file access settings are not the ones/],
    [{ filesIn: FILES_OK.replace('"true"', '"false"') }, /file access settings are not the ones/],
    [{ filesIn: FILES_OK.replace('"/home/node/.n8n-files"', '""') }, /file access settings are not the ones/],
    [{ filesIn: "" }, /file access settings are not the ones in compose\.yml \(unreadable\)/],
  ];
  for (const [c, message] of cases) {
    for (const s of [c, { ...c, existed: true, envFile: true, volumes: "n8n_n8n-data" }]) {
      const r = runInstall([], s);
      assert.notEqual(r.status, 0, JSON.stringify(s));
      assert.match(r.out, message, JSON.stringify(s));
      assert.match(r.out, /taking n8n down so it does not keep running like that/, JSON.stringify(s));
      assert.ok(removed(r), `taken down after ${JSON.stringify(s)}`);
      assert.doesNotMatch(r.calls, /down -v|volume rm/);
      assert.equal(r.state, null, "nothing recorded");
    }
  }
});

test("install script (second review): a container that stopped as it started shows its state and logs, not an exposure", bashOpts, () => {
  for (const containerState of ["exited 1", "restarting 137"]) {
    for (const s of [{ containerState }, { containerState, existed: true, envFile: true, volumes: "n8n_n8n-data" }]) {
      const r = runInstall([], { ...s, bindings: "" });
      assert.notEqual(r.status, 0, JSON.stringify(s));
      const [st, code] = containerState.split(" ");
      assert.match(r.out, new RegExp(`n8n is not running \\(state: ${st}, exit code ${code}\\)\\. Its last log lines:\\n\\(logs\\)`));
      assert.match(r.calls, /docker compose -f .*compose\.yml logs --tail 40/);
      assert.match(r.out, /n8n stopped as it started, so nothing is published; the log lines above say why/);
      assert.doesNotMatch(r.out, /no port binding|nothing stays exposed/);
      assert.doesNotMatch(r.calls, /curl .*healthz/, "no waiting on a stopped container");
      assert.equal(removed(r), !s.existed, "a first install cleans up; an existing one is left as it was");
    }
  }
});

test("README (second review): backups go to a root-owned folder outside /home; agents paused while the owner is created", () => {
  assert.doesNotMatch(readme + script, /~\/n8n-backups/, "no backups under the owner's home");
  assert.match(readme, /`sudo install -d -m 700 -o root -g root \/var\/backups\/homelab-n8n`/);
  assert.match(readme, /`sudo install -m 600 -o root -g root \/etc\/homelab-n8n\/n8n\.env \/var\/backups\/homelab-n8n\/n8n-key\.env`/);
  assert.match(readme, /`sudo MC_DATA_VOLUME=n8n_n8n-data deploy\/volume-backup\.sh \/var\/backups\/homelab-n8n`/);
  assert.match(readme, /global stop/i);
  assert.match(readme, /setup\s+screen\s+is\s+already\s+gone/i);
  assert.match(readme, /treat\s+the\s+key\s+as\s+exposed/i);
  assert.match(readme, /\/home\/node\/\.cache/);
  assert.match(readme, /\/home\/node\/\.n8n-files/);
});
