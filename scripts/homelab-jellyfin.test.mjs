// Checks Jellyfin's homelab files keep the private-by-default rules, and runs its install script against stand-in
// commands. The text checks and stand-in runs work everywhere with bash; the rendered check needs `docker compose`
// (present on the Lenovo, not on the Windows desktop) and only renders: nothing is pulled or started.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync as write } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");
const dir = "deploy/homelab/jellyfin";
const read = (f) => readFileSync(join(repo, dir, f), "utf8").replace(/\r\n/g, "\n"); // a Windows checkout has CRLF
const uncommented = (t) => t.split("\n").filter((l) => !l.trimStart().startsWith("#")).map((l) => l.replace(/\s+#.*$/, "")).join("\n");
const text = read("compose.yml");
const body = uncommented(text);
const gpuBody = uncommented(read("compose.intel-gpu.yml"));
const hasCompose = spawnSync("docker", ["compose", "version"], { encoding: "utf8" }).status === 0;

test("Jellyfin: official image pinned by version and digest, never a moving tag", () => {
  assert.match(body, /image: jellyfin\/jellyfin:\d+\.\d+\.\d{8}-\d{6}@sha256:[0-9a-f]{64}\n/);
  assert.doesNotMatch(body, /:latest|:unstable|image: jellyfin\/jellyfin:\d+(\.\d+)?(@|\s)/, "no floating tag");
});

test("Jellyfin: its own network, one port on loopback only, and no Docker socket", () => {
  assert.doesNotMatch(body, /network_mode/, "not host networking");
  assert.match(body, /networks:\n      - jellyfin\n/);
  assert.match(body, /^networks:\n  jellyfin:\n    name: jellyfin_jellyfin\n/m);
  assert.match(body, /ports:\n      - "127\.0\.0\.1:8096:8096"\n    [a-z]/, "exactly one published port, on 127.0.0.1");
  assert.doesNotMatch(body, /0\.0\.0\.0|"8096:8096"|- "?::/);
  assert.doesNotMatch(body + gpuBody, /docker\.sock/);
  assert.doesNotMatch(body + gpuBody, /privileged/);
});

test("Jellyfin: non-root, least privilege and bounded resources", () => {
  assert.match(body, /user: "1000:1000"\n/);
  assert.match(body, /cap_drop:\n\s+- ALL\n/);
  assert.match(body, /no-new-privileges:true/);
  for (const key of ["mem_limit", "cpus", "pids_limit", "max-size", "max-file"]) assert.match(body, new RegExp(`${key}:`), key);
  assert.match(body, /restart: unless-stopped\n/);
  assert.doesNotMatch(body + gpuBody, /cap_add/);
});

test("Jellyfin: named volumes for settings and cache, media read-only from the owner's folder", () => {
  assert.match(body, /- config:\/config\n\s+- cache:\/cache\n/);
  assert.match(body, /^volumes:\n  config:\n    name: \$\{JELLYFIN_CONFIG_VOLUME:-jellyfin_jellyfin-config\}\n  cache:\n    name: jellyfin_jellyfin-cache\n/m);
  assert.match(body, /type: bind\n\s+source: \$\{JELLYFIN_MEDIA_DIR:\?[^}]+\}\n\s+target: \/media\n\s+read_only: true\n\s+bind:\n\s+create_host_path: false\n/);
});

test("Jellyfin: the Intel GPU file passes the render device only, with its group, never privileged", () => {
  assert.match(gpuBody, /devices:\n\s+- \/dev\/dri\/renderD128:\/dev\/dri\/renderD128\n\s+group_add:\n\s+- "\$\{JELLYFIN_RENDER_GID:\?[^}]+\}"\n?$/);
  assert.doesNotMatch(gpuBody, /- \/dev\/dri:|card0|volumes|ports|network/);
});

test("Jellyfin: renders as Docker Compose sees it, with and without the Intel GPU", { skip: hasCompose ? false : "docker compose is not installed" }, () => {
  const media = mkdtempSync(join(tmpdir(), "jellyfin-media-"));
  try {
    const env = { ...process.env, JELLYFIN_MEDIA_DIR: media, JELLYFIN_RENDER_GID: "993" };
    const render = (...files) => {
      const r = spawnSync("docker", ["compose", ...files.flatMap((f) => ["-f", `${dir}/${f}`]), "config", "--format", "json"], { cwd: repo, encoding: "utf8", env });
      assert.equal(r.status, 0, r.stderr);
      return JSON.parse(r.stdout);
    };
    const plain = render("compose.yml");
    const svc = plain.services.jellyfin;
    assert.equal(svc.network_mode, undefined);
    assert.deepEqual(Object.keys(svc.networks), ["jellyfin"]);
    assert.equal(plain.networks.jellyfin.name, "jellyfin_jellyfin");
    assert.equal(svc.ports.length, 1);
    assert.equal(svc.ports[0].host_ip, "127.0.0.1");
    assert.equal(String(svc.ports[0].published), "8096");
    assert.equal(svc.user, "1000:1000");
    assert.deepEqual(svc.cap_drop, ["ALL"]);
    assert.equal(svc.privileged ?? false, false);
    assert.equal(svc.devices, undefined, "no device without the GPU file");
    assert.equal(plain.volumes.config.name, "jellyfin_jellyfin-config");
    const m = svc.volumes.find((v) => v.target === "/media");
    assert.equal(m.read_only, true);
    // Older Compose releases (2.33) leave a false value out of the rendered output, so the file itself is checked too.
    assert.ok(m.bind.create_host_path === false || (m.bind.create_host_path === undefined && /create_host_path: false/.test(readFileSync(join(repo, "deploy/homelab/jellyfin/compose.yml"), "utf8"))));
    assert.ok(!svc.volumes.some((v) => String(v.source).includes("docker.sock")));
    const gpu = render("compose.yml", "compose.intel-gpu.yml").services.jellyfin;
    assert.deepEqual(gpu.devices.map((d) => `${d.source}:${d.target}`), ["/dev/dri/renderD128:/dev/dri/renderD128"]);
    assert.deepEqual(gpu.group_add.map(String), ["993"]);
    assert.equal(gpu.privileged ?? false, false);
  } finally {
    rmSync(media, { recursive: true, force: true });
  }
});

// The install script, run against stand-in commands (no Docker, no root, nothing installed). Each stand-in records its
// call and answers from the scenario (passed as SC_* environment variables), so every branch of the script runs for real.
const hasBash = spawnSync("bash", ["-c", "exit 0"]).status === 0;
const pinned = text.match(/sha256:[0-9a-f]{64}/)[0];
const name = "jellyfin-jellyfin-1";
const MC = '{"Web":{"homelab:443":{"Handlers":{"/":{"Proxy":"http://127.0.0.1:8080"}}},"homelab:3443":{"Handlers":{"/":{"Proxy":"http://127.0.0.1:3001"}}}}}';
const BOTH = '{"Web":{"homelab:443":{"Handlers":{"/":{"Proxy":"http://127.0.0.1:8080"}}},"homelab:3443":{"Handlers":{"/":{"Proxy":"http://127.0.0.1:3001"}}},"homelab:8920":{"Handlers":{"/":{"Proxy":"http://127.0.0.1:8096"}}}}}';
const NO_KUMA = '{"Web":{"homelab:443":{"Handlers":{"/":{"Proxy":"http://127.0.0.1:8080"}}},"homelab:8920":{"Handlers":{"/":{"Proxy":"http://127.0.0.1:8096"}}}}}';
const POSTURE = "privileged=false drop=ALL add= opts=no-new-privileges:true";
const NETS = "jellyfin_jellyfin|jellyfin_jellyfin ";
const MOUNT_SET = "volume:/config volume:/cache bind:/media ";
const D = "$";
const stubs = {
  id: String.raw`echo "$SC_UID"`,
  sleep: "true",
  stat: String.raw`if [ -n "$SC_STAT" ]; then echo "$SC_STAT"; else exit 1; fi`,
  ss: String.raw`if { [ -f "$SC_DIR/up" ] && [ "$SC_NO_LISTENER" != 1 ]; } || [ "$SC_OCCUPIED" = 1 ]; then for l in $SC_LISTEN; do echo "LISTEN 0 4096 $l 0.0.0.0:*"; done; fi`,
  docker: String.raw`case "$*" in
  "compose version") exit 0;;
  "version --format"*) echo "$SC_ENGINE";;
  *" up -d"*) touch "$SC_DIR/up"; echo "render-gid=${D}{JELLYFIN_RENDER_GID:-none} media=$JELLYFIN_MEDIA_DIR volume=$JELLYFIN_CONFIG_VOLUME" >> "$SC_DIR/calls.log";;
  *" down"*) if [ "$SC_DOWN_FAILS" = 1 ]; then exit 1; fi; rm -f "$SC_DIR/up"; touch "$SC_DIR/removed";;
  "stop "*) rm -f "$SC_DIR/up";;
  "info"*) echo "${D}{SC_DOCKER_ROOT:-/var/lib/docker}";;
  "volume inspect"*Labels*) echo "${D}{SC_PROJECT:-<no value>}";;
  "volume inspect"*) case " ${D}{SC_VOLUMES:-jellyfin_jellyfin-config} " in *" $3 "*) exit 0;; *) exit 1;; esac;;
  "network ls"*) [ -z "$SC_NET_PROJECT" ] || echo netid;;
  "network inspect"*) echo "${D}{SC_NET_PROJECT:-jellyfin}";;
  *"{{.Id}}"*) echo ${name};;
  *Config.Labels*) echo "${D}{SC_LABELS:-jellyfin/jellyfin}";;
  "run "*) [ "$SC_HAS_DB" != 0 ];;
  *"volume="*) printf '%s\n' ${name} $SC_VOLUME_USERS;;
  "ps -a --filter network="*) printf '%s
' ${D}{SC_MEMBERS:-${name}};;
  "ps -q"*) if [ -f "$SC_DIR/up" ]; then echo ${name}; fi;;
  *'"/config"'*) if [ -f "$SC_DIR/up" ] && [ -n "$SC_UP_VOLUME" ]; then echo "$SC_UP_VOLUME"; elif [ -f "$SC_DIR/up" ] && [ -n "$JELLYFIN_CONFIG_VOLUME" ]; then echo "$JELLYFIN_CONFIG_VOLUME"; else echo "${D}{SC_IN_USE:-jellyfin_jellyfin-config}"; fi;;
  *'"/media"'*) echo "${D}{SC_MEDIA_SRC:-$JELLYFIN_MEDIA_DIR}|${D}{SC_MEDIA_RW:-false}";;
  *" logs"*) echo "(logs)";;
  "ps -a"*) if [ "$SC_PS_FAIL" = 1 ]; then exit 1; fi; if { [ "$SC_EXISTED" = 1 ] && [ ! -f "$SC_DIR/removed" ]; } || [ -f "$SC_DIR/up" ]; then echo ${name}; fi;;
  *RestartPolicy*) echo "$SC_POLICY";;
  *NetworkSettings.Ports*) echo "$SC_BINDINGS";;
  *NetworkSettings.Networks*) echo "$SC_NETS";;
  *HostConfig.Privileged*) echo "$SC_POSTURE";;
  *HostConfig.Devices*) if [ -n "$SC_DEVICES" ]; then echo "$SC_DEVICES"; elif [ -n "$JELLYFIN_RENDER_GID" ]; then echo "/dev/dri/renderD128:/dev/dri/renderD128 "; else echo; fi;;
  *"{{.Type}}"*) echo "$SC_MOUNT_SET";;
  *Mounts*) echo "/var/lib/docker/volumes/jellyfin_jellyfin-config/_data /var/lib/docker/volumes/jellyfin_jellyfin-cache/_data $JELLYFIN_MEDIA_DIR $SC_EXTRA_MOUNT";;
  "image inspect"*) echo "jellyfin/jellyfin@$SC_DIGEST";;
  *"{{.Image}}"*) echo sha256:0123;;
  *"id -u"*) echo "$SC_CONTAINER_UID";;
  *"test -w /config"*) [ "$SC_WRITABLE" = 1 ];;
  *"test ! -w /media"*) [ "$SC_MEDIA_WRITABLE" != 1 ];;
  *"test -r /media"*) [ "$SC_MEDIA_READABLE" = 1 ];;
  *"test -r /dev/dri"*) [ "$SC_GPU_OPEN" = 1 ];;
  *vainfo*) for i in $(seq 1 "$SC_PROFILES"); do echo "      VAProfileH264Main$i : VAEntrypointVLD"; done;;
  *) exit 0;;
esac`,
  curl: String.raw`case "$*" in
  *http_code*) printf '%s' "$SC_HTTP";;
  *System/Info/Public*) case "$SC_WIZARD" in true|false) printf '{"ServerName":"homelab", "Version":"12.4", "StartupWizardCompleted": %s}' "$SC_WIZARD";; *) printf '';; esac;;
esac`,
  tailscale: String.raw`case "$*" in
  "serve status --json") if [ -f "$SC_DIR/served" ]; then [ "$SC_STATUS_FAIL" != after ] || exit 1; printf '%s' "$SC_AFTER"; else [ "$SC_STATUS_FAIL" != before ] || exit 1; printf '%s' "$SC_BEFORE"; fi;;
  "serve --bg"*) [ "$SC_PUBLISH_FAILS" != 1 ] || exit 1; touch "$SC_DIR/served";;
  *) true;;
esac`,
  getent: String.raw`if [ -n "$SC_PASSWD" ]; then printf '%s\n' "$SC_PASSWD"; fi`,
};
const posix = (p) => spawnSync("bash", ["-c", 'cd "$1" && pwd -P', "_", p], { encoding: "utf8" }).stdout.trim();

function runInstall(args, s = {}) {
  const tmp = mkdtempSync(join(tmpdir(), "jellyfin-install-")).replaceAll("\\", "/");
  mkdirSync(join(tmp, "media"));
  const media = posix(join(tmp, "media"));
  mkdirSync(join(tmp, "state"));
  if (s.recorded) write(join(tmp, "state", "config-volume"), `${s.recorded}\n`);
  if (s.recordedMedia) write(join(tmp, "state", "media-dir"), `${s.recordedMedia === true ? media : s.recordedMedia}\n`);
  mkdirSync(join(tmp, "dri"));
  if (s.gpu) write(join(tmp, "dri", "renderD128"), "");
  for (const [cmd, script] of Object.entries(stubs)) {
    const p = join(tmp, cmd);
    write(p, `#!/usr/bin/env bash\necho "${cmd} $*" >> "$SC_DIR/calls.log"\n${script}\n`);
    chmodSync(p, 0o755);
  }
  const env = {
    ...process.env, PATH: `${tmp}${process.platform === "win32" ? ";" : ":"}${process.env.PATH}`, SC_DIR: tmp,
    SC_UID: String(s.uid ?? 0), SC_OCCUPIED: s.occupied ? "1" : "0", SC_LISTEN: s.listen ?? "127.0.0.1:8096",
    SC_NO_LISTENER: s.noListener ? "1" : "0", SC_EXISTED: s.existed ? "1" : "0", SC_POLICY: s.policy ?? "unless-stopped",
    SC_EXTRA_MOUNT: s.socket ? "/var/run/docker.sock" : "", SC_DIGEST: s.digest ?? pinned,
    SC_CONTAINER_UID: String(s.containerUid ?? 1000), SC_WRITABLE: s.writable === false ? "0" : "1", SC_HTTP: s.http ?? "200",
    SC_WIZARD: s.wizard ?? "true", SC_BEFORE: s.before ?? MC, SC_AFTER: s.after ?? BOTH,
    SC_BINDINGS: s.bindings ?? "8096/tcp=127.0.0.1:8096 ", SC_POSTURE: s.posture ?? POSTURE, SC_MEMBERS: s.members ?? "", SC_NETS: s.nets ?? NETS, SC_MOUNT_SET: s.mountSet ?? MOUNT_SET,
    SC_DEVICES: s.devices ?? "", SC_DOCKER_ROOT: s.dockerRoot === "inMedia" ? `${media}/docker` : (s.dockerRoot ?? ""), SC_PS_FAIL: s.psFail ? "1" : "0", SC_LABELS: s.labels ?? "", SC_NET_PROJECT: s.netProject ?? "",
    SC_DOWN_FAILS: s.downFails ? "1" : "0",
    SC_MEDIA_SRC: s.mediaSrc ?? "", SC_MEDIA_RW: s.mediaRw ?? "", SC_MEDIA_WRITABLE: s.mediaWritable ? "1" : "0",
    SC_MEDIA_READABLE: s.mediaReadable === false ? "0" : "1", SC_GPU_OPEN: s.gpuOpen === false ? "0" : "1",
    SC_PROFILES: String(s.profiles ?? 5), SC_STAT: s.gpu ? (s.stat ?? "character special file|993") : "",
    SC_PROJECT: s.project ?? "", SC_HAS_DB: s.hasDb === false ? "0" : "1", SC_VOLUME_USERS: s.volumeUsers ?? "",
    SC_VOLUMES: s.volumes ?? "", SC_IN_USE: s.inUse ?? "", SC_UP_VOLUME: s.upVolume ?? "",
    SC_ENGINE: s.engine ?? "29.1.2", SC_PASSWD: typeof s.passwd === "function" ? s.passwd(media) : (s.passwd ?? ""),
    SC_STATUS_FAIL: s.statusFail ?? "", SC_PUBLISH_FAILS: s.publishFails ? "1" : "0",
    JELLYFIN_STATE_DIR: `${tmp}/state`, JELLYFIN_SERVE_BACKUP_DIR: `${tmp}/backups`, JELLYFIN_DRI_DIR: `${tmp}/dri`,
    JELLYFIN_CONFIG_VOLUME: s.useVolume ?? "",
    JELLYFIN_MEDIA_DIR: s.media === undefined ? (s.recordedMedia || s.existed ? "" : media) : s.media === true ? media : s.media,
  };
  const r = spawnSync("bash", [join(repo, dir, "install.sh"), ...args], { encoding: "utf8", env });
  const tryRead = (f) => { try { return readFileSync(join(tmp, ...f), "utf8"); } catch { return null; } };
  let saved = [];
  try { saved = readdirSync(join(tmp, "backups")).map((f) => readFileSync(join(tmp, "backups", f), "utf8")); } catch { /* none saved */ }
  const result = {
    status: r.status, out: r.stdout + r.stderr, calls: tryRead(["calls.log"]) ?? "", saved, media,
    state: tryRead(["state", "config-volume"])?.trim() ?? null, stateMedia: tryRead(["state", "media-dir"])?.trim() ?? null,
  };
  rmSync(tmp, { recursive: true, force: true });
  return result;
}
const bashOpts = { skip: hasBash ? false : "bash is not available" };
const removed = (r) => /docker compose .* down/.test(r.calls);
const started = (r) => /up -d/.test(r.calls);

test("install script: refuses without root, and refuses unknown options, changing nothing", bashOpts, () => {
  const r = runInstall([], { uid: 1000 });
  assert.notEqual(r.status, 0);
  assert.match(r.out, /run it with sudo/);
  assert.doesNotMatch(r.calls, /docker/);
  for (const args of [["--publish"], ["--serve", "--yes"], ["--admin-account-exists"], ["", "--admin-account-exists"]]) {
    const bad = runInstall(args);
    assert.notEqual(bad.status, 0, args.join(" "));
    assert.doesNotMatch(bad.calls, /docker/, args.join(" "));
  }
});

test("install script: a first install starts the pinned file and verifies everything, publishing nothing", bashOpts, () => {
  const r = runInstall([], { wizard: "false" });
  assert.equal(r.status, 0, r.out);
  assert.match(r.calls, /docker compose -f .*jellyfin\/compose\.yml up -d/);
  assert.doesNotMatch(r.calls, /intel-gpu/, "no GPU file without a render device");
  assert.match(r.calls, /render-gid=none/);
  for (const line of [
    /Intel GPU: no .*renderD128 on this machine/, /Answering: HTTP 200/, /Listening on: 127\.0\.0\.1:8096/,
    /Private: Docker publishes 127\.0\.0\.1:8096 only, IPv4 and IPv6 listeners checked; own network jellyfin_jellyfin/,
    /Least privilege: not privileged, every capability dropped, none added, no-new-privileges/, /Image: the pinned digest/,
    /Restarts after a reboot: yes/, /Docker socket: not mounted\. User: 1000 \(not root\)\. Settings volume jellyfin_jellyfin-config and cache: writable/,
    /Media: .*\/media, mounted read-only and readable by Jellyfin's user/, /Intel GPU: not in use; Jellyfin will transcode in software/,
    /Admin account: the setup wizard is not finished yet/, /finish the setup wizard/,
  ]) assert.match(r.out, line);
  assert.doesNotMatch(r.calls, /tailscale/, "no tailnet change without --serve");
  assert.equal(r.state, "jellyfin_jellyfin-config", "the verified volume is recorded");
  assert.equal(r.stateMedia, r.media, "the verified media folder is recorded");
});

test("install script: running it again changes nothing, keeps the install and remembers the media folder", bashOpts, () => {
  const r = runInstall([], { existed: true, recordedMedia: true, recorded: "jellyfin_jellyfin-config" });
  assert.equal(r.status, 0, r.out);
  assert.ok(!removed(r));
  assert.match(r.out, /Admin account: the setup wizard is finished/);
  assert.match(r.calls, new RegExp(`media=${r.media.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} `));
  const fromContainer = runInstall([], { existed: true, mediaSrc: "" }); // no record: the existing container's folder is kept
  assert.notEqual(fromContainer.status, 0, "an empty mount source with no record is refused");
  assert.match(fromContainer.out, /say where your media is/);
});

test("install script: the media folder must be given, real, and only media", bashOpts, () => {
  const refusals = [
    [{ media: "" }, /say where your media is/],
    [{ media: "media" }, /must be a full path starting with \//],
    [{ media: "/no/such/folder-for-jellyfin" }, /does not exist/],
    [{ media: "/" }, /too broad/],
    [{ media: "/etc" }, /a system folder/],
    [{ media: "/usr" }, /a system folder/],
  ];
  for (const [s, message] of refusals) {
    const r = runInstall([], s);
    assert.notEqual(r.status, 0, JSON.stringify(s));
    assert.match(r.out, message, JSON.stringify(s));
    assert.ok(!started(r), JSON.stringify(s));
    assert.equal(r.state, null);
  }
});

test("install script: changing the media folder says so and records the new one", bashOpts, () => {
  const r = runInstall([], { existed: true, recordedMedia: "/srv/old-media", media: true });
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /Changing the media folder from \/srv\/old-media to .*\/media \(read-only either way\)/);
  assert.equal(r.stateMedia, r.media);
});

test("install script: a port held by another program is left alone", bashOpts, () => {
  const r = runInstall([], { occupied: true });
  assert.notEqual(r.status, 0);
  assert.match(r.out, /something else already listens on port 8096/);
  assert.ok(!started(r));
});

test("install script: anything published or listening beyond loopback stops it, even if it already existed", bashOpts, () => {
  const exposures = [
    { bindings: "8096/tcp=0.0.0.0:8096 " }, { bindings: "8096/tcp=127.0.0.1:8096 8096/tcp=:::8096 " },
    { bindings: "8096/tcp=127.0.0.1:8096 7359/udp=0.0.0.0:7359 " }, { bindings: "" },
    { listen: "0.0.0.0:8096" }, { listen: "127.0.0.1:8096 [::]:8096" }, { listen: "*:8096" }, { listen: "100.64.0.5:8096" },
    { nets: "host|host " }, { nets: "jellyfin_jellyfin|jellyfin_jellyfin mission-control_default " }, { nets: "bridge|bridge " },
  ];
  for (const s of exposures) {
    const r = runInstall([], { ...s, existed: true, recordedMedia: true });
    assert.notEqual(r.status, 0, JSON.stringify(s));
    assert.match(r.out, /taking Jellyfin down so nothing stays exposed \(the volumes are kept\)/, JSON.stringify(s));
    assert.match(r.out, /Removed Jellyfin's container and network; the settings and cache volumes are kept/, JSON.stringify(s));
    assert.ok(removed(r), JSON.stringify(s));
    assert.doesNotMatch(r.calls, /down -v|volume rm/);
    assert.equal(r.state, null);
  }
  assert.equal(runInstall([], { listen: "127.0.0.1:8096 [::1]:8096" }).status, 0, "IPv6 loopback is fine");
  const noProxy = runInstall([], { noListener: true });
  assert.equal(noProxy.status, 0, noProxy.out);
  assert.match(noProxy.out, /no proxy process \(Docker's userland proxy is off\)/);
});

test("install script: a failed first install removes only what it created; a failed re-check leaves the existing one", bashOpts, () => {
  const cases = [
    [{ http: "000" }, /did not answer/], [{ http: "503" }, /last HTTP status 503/],
    [{ digest: "sha256:" + "0".repeat(64) }, /not the pinned digest/], [{ policy: "no" }, /restart policy is 'no'/],
    [{ writable: false }, /cannot write to its settings/], [{ mediaReadable: false }, /cannot read .*chmod o\+rx/],
    [{ upVolume: "something-else" }, /settings are not on volume jellyfin_jellyfin-config/],
  ];
  for (const [c, message] of cases) {
    const first = runInstall([], c);
    assert.notEqual(first.status, 0, JSON.stringify(c));
    assert.match(first.out, message, JSON.stringify(c));
    assert.ok(removed(first), `removed after ${JSON.stringify(c)}`);
    assert.match(first.out, /the settings and cache volumes are kept/);
    assert.doesNotMatch(first.calls, /down -v|volume rm/);
    assert.equal(first.state, null, "nothing recorded on a failure");
    const again = runInstall([], { ...c, existed: true, recordedMedia: true });
    assert.notEqual(again.status, 0, JSON.stringify(c));
    assert.match(again.out, message, JSON.stringify(c));
    assert.ok(!removed(again), `existing install kept after ${JSON.stringify(c)}`);
  }
});

// A re-run recreates the container whenever a compose file changed. If the new one is privileged, root, has the Docker
// socket or writable media, it must not stay running just because an older container existed before this run.
test("install script: an unsafe container is taken down, even if one existed before (volumes kept)", bashOpts, () => {
  const cases = [
    [{ socket: true }, /Docker socket is mounted/], [{ containerUid: 0 }, /runs as root/],
    [{ mediaRw: "true" }, /mounted writable/], [{ mediaWritable: true }, /can write to the media folder/],
    [{ mediaSrc: "/srv/other" }, /media folder mounted is '\/srv\/other'/],
    [{ posture: POSTURE.replace("no-new-privileges:true", "no-new-privileges:false") }, /no-new-privileges is not set/],
    [{ mountSet: MOUNT_SET + "bind:/run " }, /mounts other than its settings, cache and media/],
    [{ devices: "/dev/dri/card0:/dev/dri/card0 " }, /has devices '\/dev\/dri\/card0/],
    [{ posture: POSTURE.replace("privileged=false", "privileged=true") }, /runs privileged/],
    [{ posture: POSTURE.replace("drop=ALL", "drop=") }, /not every capability is dropped/],
    [{ posture: POSTURE.replace("add=", "add=NET_ADMIN") }, /capabilities added/],
    [{ posture: POSTURE.replace("opts=no-new-privileges:true", "opts=") }, /no-new-privileges is not set/],
    [{ members: `${name} other-app-1` }, /shared with other containers \(jellyfin-jellyfin-1 other-app-1\)/],
  ];
  for (const [c, message] of cases) {
    for (const s of [c, { ...c, existed: true, recordedMedia: true }]) {
      const r = runInstall([], s);
      assert.notEqual(r.status, 0, JSON.stringify(s));
      assert.match(r.out, message, JSON.stringify(s));
      assert.match(r.out, /taking Jellyfin down so (it does not keep running like that|nothing stays exposed) \(the volumes are kept\)/, JSON.stringify(s));
      assert.ok(removed(r), `taken down after ${JSON.stringify(s)}`);
      assert.doesNotMatch(r.calls, /down -v|volume rm/);
      assert.equal(r.state, null, "nothing recorded");
    }
  }
});

test("install script: the Intel GPU is passed in when present, with its group, and only reported otherwise", bashOpts, () => {
  const gpu = runInstall([], { gpu: true });
  assert.equal(gpu.status, 0, gpu.out);
  assert.match(gpu.calls, /docker compose -f .*jellyfin\/compose\.yml -f .*jellyfin\/compose\.intel-gpu\.yml up -d/);
  assert.match(gpu.calls, /render-gid=993 /);
  assert.match(gpu.calls, /stat -L -c %F\|%g .*dri\/renderD128/, "a read-only look at the device");
  assert.match(gpu.out, /Intel GPU: .*renderD128 found \(group 993\); passed in as a device, not privileged/);
  assert.match(gpu.out, /Intel GPU: usable by Jellyfin's user; VA-API lists 5 profiles/);
  for (const [s, message] of [
    [{ gpu: true, stat: "character special file|0" }, /owned by group 0, not a render group, so it was not passed in/],
    [{ gpu: true, stat: "regular empty file|993" }, /exists but is not a device/],
  ]) {
    const r = runInstall([], s);
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, message);
    assert.doesNotMatch(r.calls, /intel-gpu/);
    assert.match(r.out, /transcode in software/);
  }
  const closed = runInstall([], { gpu: true, gpuOpen: false });
  assert.equal(closed.status, 0, "not required");
  assert.match(closed.out, /passed in, but Jellyfin's user cannot open it/);
  const silent = runInstall([], { gpu: true, profiles: 0 });
  assert.equal(silent.status, 0, "not required");
  assert.match(silent.out, /VA-API listed no profiles/);
});

test("install script: --serve is refused until the setup wizard is finished, and the install stays", bashOpts, () => {
  const r = runInstall(["--serve"], { wizard: "false" });
  assert.notEqual(r.status, 0);
  assert.match(r.out, /finish the setup wizard first/);
  assert.doesNotMatch(r.calls, /serve --bg/);
  assert.ok(!removed(r), "the working install is not removed");
  assert.equal(r.state, "jellyfin_jellyfin-config", "the install itself was verified and recorded");
  const unsure = runInstall(["--serve"], { wizard: "" });
  assert.notEqual(unsure.status, 0);
  assert.match(unsure.out, /could not confirm the setup wizard is finished/);
  assert.doesNotMatch(unsure.calls, /serve --bg/);
  const confirmed = runInstall(["--serve", "--admin-account-exists"], { wizard: "" });
  assert.equal(confirmed.status, 0, confirmed.out);
  assert.match(confirmed.calls, /^tailscale serve --bg --https=8920 http:\/\/127\.0\.0\.1:8096$/m, "exactly these arguments");
});

test("install script: --serve publishes to the tailnet only on 8920 and keeps Mission Control's and Kuma's addresses", bashOpts, () => {
  const ok = runInstall(["--serve"]);
  assert.equal(ok.status, 0, ok.out);
  assert.match(ok.calls, /^tailscale serve --bg --https=8920 http:\/\/127\.0\.0\.1:8096$/m, "exactly these arguments");
  assert.doesNotMatch(ok.calls, /tailscale funnel|serve reset|--https=443|--https=3443/);
  assert.match(ok.out, /existing addresses kept/);
  const lost = runInstall(["--serve"], { after: NO_KUMA });
  assert.notEqual(lost.status, 0);
  assert.match(lost.out, /existing Tailscale Serve entry \(("\/":\{"Proxy":"http:\/\/127\.0\.0\.1:3001"|"homelab:3443":\{"Handlers")\) is missing/);
  assert.match(lost.out, /The setup before is saved in .*tailscale-serve-before-.*\.json/);
});

test("install script: --serve never takes over port 8920 from something else, and keeps a copy of the setup before", bashOpts, () => {
  const other = MC.replace('}}}}}', '}}},"homelab:8920":{"Handlers":{"/":{"Proxy":"http://127.0.0.1:9000"}}}}}');
  const taken = runInstall(["--serve"], { before: other });
  assert.notEqual(taken.status, 0);
  assert.match(taken.out, /port 8920 on Tailscale Serve is already used by something else/);
  assert.doesNotMatch(taken.calls, /serve --bg/);
  const tcp = runInstall(["--serve"], { before: '{"TCP":{"8920":{"TCPForward":"127.0.0.1:22"}},' + MC.slice(1) });
  assert.notEqual(tcp.status, 0, "a raw TCP forward on 8920 counts as taken");
  assert.doesNotMatch(tcp.calls, /serve --bg/);
  const again = runInstall(["--serve"], { before: BOTH });
  assert.equal(again.status, 0, again.out);
  assert.match(again.out, /Already published to your tailnet on port 8920; nothing changed/);
  assert.doesNotMatch(again.calls, /serve --bg/);
  const ok = runInstall(["--serve"]);
  assert.equal(ok.saved.length, 1, "the setup before publishing is saved");
  assert.equal(ok.saved[0].trim(), MC);
  assert.match(ok.out, /Saved the current Tailscale Serve setup to/);
});

test("install script: --serve withdraws Jellyfin's address if Funnel is on", bashOpts, () => {
  const r = runInstall(["--serve"], { after: BOTH.replace('{"Web"', '{"AllowFunnel":{"homelab:443":true},"Web"') });
  assert.notEqual(r.status, 0);
  assert.match(r.calls, /tailscale serve --https=8920 off/);
  assert.match(r.out, /Funnel is on/);
});

test("install script: --stop keeps the container and the data, and gives the backup command for the volume in use", bashOpts, () => {
  const r = runInstall(["--stop"], { existed: true });
  assert.equal(r.status, 0, r.out);
  assert.match(r.calls, /docker stop jellyfin-jellyfin-1\n/);
  assert.doesNotMatch(r.calls, /down|volume rm|up -d/);
  assert.match(r.out, /container, its settings volume \(jellyfin_jellyfin-config\) and its cache are kept/);
  assert.match(r.out, /sudo MC_DATA_VOLUME=jellyfin_jellyfin-config deploy\/volume-backup\.sh ~\/jellyfin-backups/);
  const after = runInstall(["--stop"], { existed: true, inUse: "jellyfin_jellyfin-restored", recorded: "jellyfin_jellyfin-restored" });
  assert.match(after.out, /MC_DATA_VOLUME=jellyfin_jellyfin-restored deploy\/volume-backup\.sh/, "after a restore, backups follow the live volume");
  const none = runInstall(["--stop"]);
  assert.equal(none.status, 0);
  assert.match(none.out, /not installed here; nothing to stop/);
  assert.doesNotMatch(none.calls, /docker stop/);
});

test("install script: records the verified volume, and moves onto a restored copy only when it is safe", bashOpts, () => {
  const restored = "jellyfin_jellyfin-restored";
  const both = `jellyfin_jellyfin-config ${restored}`;
  const moved = runInstall([], { existed: true, recordedMedia: true, useVolume: restored, volumes: both, recorded: "jellyfin_jellyfin-config" });
  assert.equal(moved.status, 0, moved.out);
  assert.match(moved.out, /Moving Jellyfin's settings from volume jellyfin_jellyfin-config to jellyfin_jellyfin-restored\. jellyfin_jellyfin-config is kept unchanged/);
  assert.match(moved.out, /Settings volume jellyfin_jellyfin-restored and cache: writable/);
  assert.match(moved.calls, /run --rm --network none --user 1000:1000 --cap-drop ALL -v jellyfin_jellyfin-restored:\/data:ro .*test -s \/data\/config\/system\.xml && test -s \/data\/data\/jellyfin\.db/);
  assert.match(moved.calls, /volume=jellyfin_jellyfin-restored/);
  assert.doesNotMatch(moved.calls, /down|volume rm/);
  assert.equal(moved.state, restored);
  const later = runInstall([], { existed: true, recordedMedia: true, inUse: restored, recorded: restored });
  assert.equal(later.status, 0, later.out);
  assert.match(later.out, /Settings volume jellyfin_jellyfin-restored and cache: writable/, "a later plain run stays on the restored volume");
  assert.doesNotMatch(later.out, /Moving/);
  const pruned = runInstall([], { recorded: restored, recordedMedia: true });
  assert.equal(pruned.status, 0, pruned.out);
  assert.match(pruned.out, /Settings volume jellyfin_jellyfin-restored and cache: writable/, "a pruned container comes back on the recorded volume, not the default");
  const conflict = runInstall([], { existed: true, recordedMedia: true, inUse: "jellyfin_jellyfin-config", recorded: restored });
  assert.notEqual(conflict.status, 0);
  assert.match(conflict.out, /the container uses volume jellyfin_jellyfin-config but jellyfin_jellyfin-restored is recorded/);
  assert.ok(!started(conflict));
  const badRecord = runInstall([], { existed: true, recordedMedia: true, recorded: "../etc" });
  assert.notEqual(badRecord.status, 0);
  assert.match(badRecord.out, /does not hold a valid volume name/);
  const refusals = [
    [{ useVolume: "jellyfin_jellyfin-restord" }, /volume jellyfin_jellyfin-restord does not exist; nothing was changed/],
    [{ useVolume: "../etc" }, /invalid volume name/],
    [{ useVolume: "uptime-kuma_kuma-data", volumes: "uptime-kuma_kuma-data", project: "uptime-kuma" }, /belongs to uptime-kuma, not Jellyfin/],
    [{ useVolume: restored, volumes: both, volumeUsers: "n8n-n8n-1" }, /is used by another container \(n8n-n8n-1\)/],
    [{ useVolume: restored, volumes: both, hasDb: false }, /holds no Jellyfin settings \(config\/system\.xml and data\/jellyfin\.db\); nothing was changed/],
  ];
  for (const [s, message] of refusals) {
    const r = runInstall([], { existed: true, recordedMedia: true, ...s });
    assert.notEqual(r.status, 0, JSON.stringify(s));
    assert.match(r.out, message);
    assert.ok(!started(r), JSON.stringify(s));
    assert.equal(r.state, null, "nothing recorded on a refusal");
  }
});

test("install script (review fixes): --admin-account-exists never overrides Jellyfin saying the wizard is open", bashOpts, () => {
  const r = runInstall(["--serve", "--admin-account-exists"], { wizard: "false" });
  assert.notEqual(r.status, 0);
  assert.match(r.out, /finish the setup wizard first/);
  assert.doesNotMatch(r.calls, /serve --bg/);
});

test("install script (review fixes): too many options, or Docker not answering, change nothing", bashOpts, () => {
  const extra = runInstall(["--serve", "--admin-account-exists", "--now"]);
  assert.notEqual(extra.status, 0);
  assert.match(extra.out, /too many options/);
  assert.doesNotMatch(extra.calls, /docker/);
  const noDocker = runInstall([], { psFail: true, existed: true, recordedMedia: true });
  assert.notEqual(noDocker.status, 0);
  assert.match(noDocker.out, /Docker did not answer \(docker ps failed\); nothing was changed/);
  assert.ok(!started(noDocker));
  assert.ok(!removed(noDocker), "an install that may exist is never taken for a new one");
});

test("install script (review fixes): --stop works whatever the record says, and names the volume actually in use", bashOpts, () => {
  for (const recorded of ["jellyfin_jellyfin-config", "../etc", "jellyfin_jellyfin-restored"]) {
    const r = runInstall(["--stop"], { existed: true, recorded, inUse: "jellyfin_jellyfin-moved" });
    assert.equal(r.status, 0, `${recorded}: ${r.out}`);
    assert.match(r.calls, /docker stop jellyfin-jellyfin-1/);
    assert.match(r.out, /MC_DATA_VOLUME=jellyfin_jellyfin-moved deploy\/volume-backup\.sh/);
  }
});

test("install script (review fixes): media folders that are hidden, or hold Docker's data, are refused", bashOpts, () => {
  const exists = (p) => spawnSync("bash", ["-c", '[ -d "$1" ]', "_", p]).status === 0; // Git Bash has no /var/log
  const system = ["/var/log", "/var/tmp", "/snap", "/usr/share"].filter(exists).map((m) => [{ media: m }, /a system folder/]);
  assert.ok(system.length > 0, "at least one system folder to try");
  for (const [s, message] of [...system, [{ dockerRoot: "inMedia" }, /Docker's data or this script's records/]]) {
    const r = runInstall([], s);
    assert.notEqual(r.status, 0, JSON.stringify(s));
    assert.match(r.out, message, JSON.stringify(s));
    assert.ok(!started(r), JSON.stringify(s));
  }
  const tmp = mkdtempSync(join(tmpdir(), "jellyfin-hidden-"));
  try {
    mkdirSync(join(tmp, ".ssh"));
    const r = runInstall([], { media: posix(join(tmp, ".ssh")) });
    assert.notEqual(r.status, 0);
    assert.match(r.out, /a hidden folder/);
    assert.ok(!started(r));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("install script (review fixes): a container that cannot be removed is stopped, and the script says so", bashOpts, () => {
  const r = runInstall([], { http: "000", downFails: true });
  assert.notEqual(r.status, 0);
  assert.match(r.out, /Could not remove Jellyfin's container, so it was stopped instead/);
  assert.doesNotMatch(r.out, /Removed Jellyfin's container/);
  assert.match(r.calls, /docker stop jellyfin-jellyfin-1/);
});

test("install script (review fixes): Funnel already on is refused before publishing, and withdraws an existing address", bashOpts, () => {
  const funnel = (j) => j.replace('{"Web"', '{"AllowFunnel":{"homelab:443":true},"Web"');
  const fresh = runInstall(["--serve"], { before: funnel(MC) });
  assert.notEqual(fresh.status, 0);
  assert.match(fresh.out, /Funnel is on for this machine, so Jellyfin is not published/);
  assert.doesNotMatch(fresh.calls, /serve --bg|--https=8920 off/);
  const already = runInstall(["--serve"], { before: funnel(BOTH) });
  assert.notEqual(already.status, 0, "already published is not a pass while Funnel is on");
  assert.match(already.calls, /tailscale serve --https=8920 off/);
  assert.doesNotMatch(already.out, /Already published/);
});

test("install script (review fixes): a lost raw TCP forward, path or address is caught, not only a lost proxy", bashOpts, () => {
  const tcp = '{"TCP":{"443":{"HTTPS":true},"2222":{"TCPForward":"127.0.0.1:22"}},' + MC.slice(1);
  const tcpAfter = '{"TCP":{"443":{"HTTPS":true}},' + BOTH.slice(1);
  const lostTcp = runInstall(["--serve"], { before: tcp, after: tcpAfter });
  assert.notEqual(lostTcp.status, 0);
  assert.match(lostTcp.out, /existing Tailscale Serve entry \("2222":\{"TCPForward"\) is missing/);
  // Kuma's address gone, though its target is still proxied from a different address: the host:port is missed.
  const moved = BOTH.replace('"homelab:3443"', '"homelab:4443"');
  const lostAddress = runInstall(["--serve"], { after: moved });
  assert.notEqual(lostAddress.status, 0);
  assert.match(lostAddress.out, /existing Tailscale Serve entry \("homelab:3443":\{"Handlers"\) is missing/);
  const notAdded = runInstall(["--serve"], { after: MC });
  assert.notEqual(notAdded.status, 0);
  assert.match(notAdded.out, /Jellyfin's address on port 8920 is not in Tailscale Serve after publishing/);
});

test("install script (second review): Docker Engine older than 28 is refused before anything changes", bashOpts, () => {
  for (const engine of ["27.5.1", "26.1.3", "", "dev"]) {
    for (const existed of [false, true]) {
      const r = runInstall([], { engine, existed, recordedMedia: existed });
      assert.notEqual(r.status, 0, `${engine} ${existed}`);
      assert.match(r.out, engine && engine !== "dev" ? /older than 28\.0, so a port bound to 127\.0\.0\.1 is not private/ : /could not tell Docker Engine's version/);
      assert.ok(!started(r) && !removed(r), `nothing changed on ${engine}`);
      assert.equal(r.state, null);
    }
  }
  for (const engine of ["28.0.0", "28.5.2", "29.1.2"]) assert.equal(runInstall([], { engine }).status, 0, engine);
  const stop = runInstall(["--stop"], { engine: "27.5.1", existed: true });
  assert.equal(stop.status, 0, "--stop still works on an old engine");
  assert.match(stop.calls, /docker stop jellyfin-jellyfin-1/);
});

test("install script (second review): a folder that is or holds a home folder is refused", bashOpts, () => {
  const holds = runInstall([], { passwd: (m) => `owner:x:1000:1000::${m}/owner:/bin/bash` });
  assert.notEqual(holds.status, 0);
  assert.match(holds.out, /it is or holds the home folder .*\/media\/owner/);
  assert.ok(!started(holds));
  const isHome = runInstall([], { passwd: (m) => `owner:x:1000:1000::${m}:/bin/bash` });
  assert.notEqual(isHome.status, 0);
  assert.match(isHome.out, /it is or holds the home folder/);
  const inside = runInstall([], { passwd: (m) => `owner:x:1000:1000::${m.replace(/\/media$/, "")}:/bin/bash` });
  assert.equal(inside.status, 0, `a folder inside a home is fine: ${inside.out}`);
});

test("install script (second review): a link to a system folder is followed, then refused", bashOpts, (t) => {
  const tmp = mkdtempSync(join(tmpdir(), "jellyfin-link-"));
  try {
    const link = `${posix(tmp)}/films`;
    const made = spawnSync("bash", ["-c", 'ln -s /etc "$1" && cd "$1" && pwd -P', "_", link], { encoding: "utf8" });
    if (made.status !== 0 || made.stdout.trim() !== "/etc") { t.skip("this bash cannot make a link that resolves to /etc (Git Bash or Cygwin without native links)"); return; }
    const r = runInstall([], { media: link });
    assert.notEqual(r.status, 0);
    assert.match(r.out, /\/etc is not a media folder Jellyfin should see \(a system folder\)/, "the link is followed first");
    assert.ok(!started(r));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("install script (second review): Tailscale not answering never leaves an unchecked address published", bashOpts, () => {
  const before = runInstall(["--serve"], { statusFail: "before" });
  assert.notEqual(before.status, 0);
  assert.match(before.out, /could not read Tailscale Serve's setup \(is Tailscale running\?\)\. Not published/);
  assert.doesNotMatch(before.calls, /serve --bg/);
  assert.ok(!removed(before), "the verified install stays");
  const publish = runInstall(["--serve"], { publishFails: true });
  assert.notEqual(publish.status, 0);
  assert.match(publish.out, /tailscale serve did not publish Jellyfin/);
  const after = runInstall(["--serve"], { statusFail: "after" });
  assert.notEqual(after.status, 0);
  assert.match(after.calls, /tailscale serve --https=8920 off/);
  assert.match(after.out, /could not read Tailscale Serve's setup back after publishing, so Jellyfin's address was withdrawn/);
});

test("install script: a container or network that only carries Jellyfin's name is never stopped or changed", bashOpts, () => {
  const stop = runInstall(["--stop"], { existed: true, labels: "web/app" });
  assert.notEqual(stop.status, 0);
  assert.match(stop.out, /was not made from this compose\.yml \(Compose labels: web\/app\)/);
  assert.doesNotMatch(stop.calls, /^docker stop/m, "nothing was stopped");
  const install = runInstall([], { existed: true, recordedMedia: true, labels: "other/jellyfin" });
  assert.notEqual(install.status, 0);
  assert.doesNotMatch(install.calls, /docker stop|compose.* up|compose.* down/);
  const net = runInstall([], { netProject: "someone-else", recordedMedia: true });
  assert.notEqual(net.status, 0);
  assert.match(net.out, /network named jellyfin_jellyfin exists but is not this install's \(Compose project: someone-else\)/);
  assert.doesNotMatch(net.calls, /compose.* up|docker stop/);
});
