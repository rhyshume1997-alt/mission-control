// Checks AdGuard Home's homelab files keep the private-by-default rules, and runs its install script against stand-in
// commands. The text checks, the stand-in runs and the config-patch checks work everywhere with bash and awk; the rendered
// check needs `docker compose` (present on the Lenovo, not on the Windows desktop) and only renders: nothing is pulled or
// started. Nothing here talks to a real Docker, Tailscale or AdGuard: the stand-ins answer from each scenario, and the
// config the patch tests use is a FIXTURE modelled on AdGuard's documented keys, not a file written by a real AdGuard.
//
// Stand-ins cannot prove what a real kernel does: that the DNS port is really bound to the Tailscale address only, that
// the image's binary starts under dropped capabilities, or that a lookup is answered. install.sh checks those itself on
// every run (listeners, Docker's bindings, the user, a self-test lookup); that is where they are first seen.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync as write } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");
const dir = "deploy/homelab/adguard";
const read = (f) => readFileSync(join(repo, f), "utf8").replace(/\r\n/g, "\n"); // a Windows checkout has CRLF
const uncommented = (t) => t.split("\n").filter((l) => !l.trimStart().startsWith("#")).map((l) => l.replace(/\s+#.*$/, "")).join("\n");
const text = read(`${dir}/compose.yml`);
const body = uncommented(text);
const script = read(`${dir}/install.sh`);
const readme = read(`${dir}/README.md`);
const seed = read(`${dir}/dns-seed.yaml`);
const hasCompose = spawnSync("docker", ["compose", "version"], { encoding: "utf8" }).status === 0;
const hasBash = spawnSync("bash", ["-c", "exit 0"]).status === 0;
const hasAwk = hasBash && spawnSync("bash", ["-c", "command -v awk"]).status === 0;
const bashOpts = { skip: hasBash && hasAwk ? false : "bash and awk are not available" };
const TS = "100.100.1.5"; // the Lenovo's Tailscale address in these scenarios
const DEVICE = "100.101.2.9"; // the one test device

test("adguard: official image pinned by version and digest, never a moving tag", () => {
  assert.match(body, /image: adguard\/adguardhome:v\d+\.\d+\.\d+@sha256:[0-9a-f]{64}\n/);
  assert.doesNotMatch(body, /:latest|:edge|:beta|image: adguard\/adguardhome:v\d+(\.\d+)?(@|\s)/, "no floating tag");
});

test("adguard: DNS only on the Tailscale address, the admin page on loopback, nothing else published", () => {
  const ports = body.match(/ports:\n((?:      - .*\n)+)/)[1].trim().split("\n").map((l) => l.replace(/^\s*- /, "").replace(/^"|"$/g, ""));
  assert.equal(ports.length, 3, "exactly three published ports");
  assert.equal(ports[0], "127.0.0.1:3000:3000/tcp");
  assert.match(ports[1], /^\$\{HOMELAB_ADGUARD_TS_IP:\?[^}]+\}:53:53\/tcp$/, "DNS over TCP: only on the address install.sh passes in, and refuses to render without it");
  assert.equal(ports[2], "${HOMELAB_ADGUARD_TS_IP}:53:53/udp");
  assert.doesNotMatch(body, /0\.0\.0\.0|"53:53|"3000:3000|- "?::|\b(67|68|80|443|853|5443|6060):/, "no wildcard, no DHCP, no other service port");
  assert.doesNotMatch(body, /network_mode|docker\.sock| privileged:|devices:|type: bind|- \/|- \.\//, "own network, no socket, nothing from the host");
  assert.match(body, /networks:\n      - adguard\n/);
  assert.match(body, /^networks:\n  adguard:\n    name: adguard_adguard\n    enable_ipv6: false\n/m);
  assert.match(body, /volumes:\n      - data:\/data\n    sysctls:/, "one named volume");
});

test("adguard: not root, least privilege, bounded resources, restart and health check", () => {
  assert.match(body, /user: "\$\{HOMELAB_ADGUARD_UID:-10060\}:\$\{HOMELAB_ADGUARD_UID:-10060\}"\n/, "its own id, never root and never 1000 (the owner's login)");
  assert.match(body, /cap_drop:\n\s+- ALL\n    cap_add:\n\s+- NET_BIND_SERVICE\n    security_opt:/, "every capability dropped but the one the image's binary asks for");
  assert.match(body, /no-new-privileges:true/);
  assert.match(body, /net\.ipv4\.ip_unprivileged_port_start: "0"/);
  for (const key of ["mem_limit", "cpus", "pids_limit", "max-size", "max-file"]) assert.match(body, new RegExp(`${key}:`), key);
  assert.match(body, /restart: unless-stopped\n/);
  assert.match(body, /healthcheck:\n\s+test: \["CMD", "wget", "-q", "-O", "\/dev\/null", "http:\/\/127\.0\.0\.1:3000\/"\]/);
  assert.match(body, /command: \["--no-check-update", "-c", "\/data\/conf\/AdGuardHome\.yaml", "-w", "\/data\/work"\]/);
  assert.match(body, /^volumes:\n  data:\n    name: \$\{HOMELAB_ADGUARD_DATA_VOLUME:-adguard_adguard-data\}\n/m);
  assert.doesNotMatch(body, /^[ ]*[A-Za-z_]*pass[A-Za-z_]*:/im, "no password is set anywhere");
});

test("adguard: renders as Docker Compose sees it, and refuses to render without the Tailscale address", { skip: hasCompose ? false : "docker compose is not installed" }, () => {
  const run = (env) => spawnSync("docker", ["compose", "-f", `${dir}/compose.yml`, "config", "--format", "json"], { cwd: repo, encoding: "utf8", env: { ...process.env, HOMELAB_ADGUARD_TS_IP: "", ...env } });
  assert.notEqual(run({}).status, 0, "no address, no render");
  const r = run({ HOMELAB_ADGUARD_TS_IP: TS });
  assert.equal(r.status, 0, r.stderr);
  const svc = JSON.parse(r.stdout).services.adguard;
  assert.deepEqual(svc.ports.map((p) => `${p.host_ip}:${p.published}->${p.target}/${p.protocol}`).sort(), [`${TS}:53->53/tcp`, `${TS}:53->53/udp`, "127.0.0.1:3000->3000/tcp"].sort());
  assert.equal(svc.user, "10060:10060");
  assert.deepEqual(svc.cap_drop, ["ALL"]);
  assert.deepEqual(svc.cap_add, ["NET_BIND_SERVICE"]);
  assert.equal(svc.network_mode, undefined);
  assert.deepEqual(svc.volumes.map((v) => `${v.type}:${v.target}`), ["volume:/data"]);
});

test("dns-seed.yaml: only encrypted upstreams and plain bootstrap addresses; nothing else a seed could change", () => {
  const lines = uncommented(seed).split("\n").filter(Boolean);
  let key = "";
  for (const l of lines) {
    if (/^[a-z_]+:$/.test(l)) { key = l.slice(0, -1); assert.ok(["upstream_dns", "bootstrap_dns"].includes(key), `only two keys: ${l}`); continue; }
    const v = l.match(/^  - (\S+)$/)?.[1];
    assert.ok(v, `a list item: ${l}`);
    if (key === "upstream_dns") assert.match(v, /^(https|tls|quic):\/\//, `${v} is encrypted`);
    else assert.match(v, /^\d+\.\d+\.\d+\.\d+$/);
  }
  assert.ok(lines.some((l) => l.startsWith("  - https://")), "DNS over HTTPS preconfigured");
  assert.doesNotMatch(body + uncommented(seed), /\b(8\.8\.8\.8|8\.8\.4\.4)\b/, "no plain-DNS upstream");
});

// The config patch (seed-patch.awk), run for real on a fixture.
const FIXTURE = (users = true, dns = "") => `# FIXTURE for the stand-in tests, modelled on AdGuard Home's config keys. Not written by a real AdGuard Home.
http:
  pprof:
    port: 6060
    enabled: false
  address: 0.0.0.0:3000
  session_ttl: 720h
${users ? "users:\n  - name: owner\n    password: placeholder-not-a-real-hash\n" : "users: []\n"}auth_attempts: 5
dns:
  bind_hosts:
    - 0.0.0.0
  port: 53
${dns || "  upstream_dns:\n    - 8.8.8.8\n    - https://old.example/dns-query\n  upstream_dns_file: \"\"\n  bootstrap_dns:\n    - 9.9.9.10\n  allowed_clients: []\n"}  ratelimit: 20
clients:
  persistent:
    - name: laptop
      ids:
        - 192.168.1.5
filtering:
  enabled: true
`;
const FRAG = `upstream_dns:\n  - https://dns.quad9.net/dns-query\n  - tls://one.one.one.one\nbootstrap_dns:\n  - 9.9.9.9\nallowed_clients:\n  - ${DEVICE}\n  - 127.0.0.1\n`;
function patch(conf, frag = FRAG) {
  const tmp = mkdtempSync(join(tmpdir(), "adguard-awk-"));
  try {
    write(join(tmp, "frag"), frag); write(join(tmp, "conf"), conf);
    const r = spawnSync("awk", ["-f", join(repo, dir, "seed-patch.awk"), join(tmp, "frag"), join(tmp, "conf")], { encoding: "utf8" });
    return { status: r.status, out: r.stdout.replace(/\r\n/g, "\n") };
  } finally { rmSync(tmp, { recursive: true, force: true }); }
}
test("seed patch: replaces the three DNS lists in the dns section only, and leaves the rest as it was", bashOpts, () => {
  const r = patch(FIXTURE());
  assert.equal(r.status, 0);
  const want = FIXTURE(true, `  upstream_dns:\n    - https://dns.quad9.net/dns-query\n    - tls://one.one.one.one\n  upstream_dns_file: ""\n  bootstrap_dns:\n    - 9.9.9.9\n  allowed_clients:\n    - ${DEVICE}\n    - 127.0.0.1\n`);
  assert.equal(r.out, want);
  assert.match(r.out, /users:\n  - name: owner\n/, "the admin account is untouched");
  assert.match(r.out, /clients:\n  persistent:\n    - name: laptop\n/, "other sections are untouched");
});
test("seed patch: adds a list the file lacks at the end of the dns section, and copes with lists at the key's own indent", bashOpts, () => {
  const r = patch(FIXTURE(true, "  upstream_dns:\n  - 1.1.1.1\n"));
  assert.equal(r.status, 0);
  const dnsBlock = r.out.split("\nclients:")[0].split("\ndns:\n")[1];
  assert.match(dnsBlock, /upstream_dns:\n    - https:\/\/dns\.quad9\.net\/dns-query\n    - tls:\/\/one\.one\.one\.one\n/);
  assert.doesNotMatch(r.out, /1\.1\.1\.1\n  ratelimit/, "the old list item is gone");
  assert.match(dnsBlock, /ratelimit: 20\n  bootstrap_dns:\n    - 9\.9\.9\.9\n  allowed_clients:\n    - 100\.101\.2\.9\n    - 127\.0\.0\.1$/, "the missing two are added at the end of dns:");
  assert.match(r.out, /\nclients:\n/);
});
test("seed patch: a file with no dns section is refused, never guessed at", bashOpts, () => {
  assert.equal(patch("http:\n  address: 0.0.0.0:3000\n").status, 3);
});

// The install script, run against stand-in commands (no Docker, no root, nothing installed).
const pinned = text.match(/sha256:[0-9a-f]{64}/)[0];
const name = "adguard-adguard-1";
const add = (json, port, target) => json.replace(/\}\}\}$/, `},"homelab:${port}":{"Handlers":{"/":{"Proxy":"${target}"}}}}}`);
const MC = '{"Web":{"homelab:443":{"Handlers":{"/":{"Proxy":"http://127.0.0.1:8080"}}},"homelab:3443":{"Handlers":{"/":{"Proxy":"http://127.0.0.1:3001"}}},"homelab:8920":{"Handlers":{"/":{"Proxy":"http://127.0.0.1:8096"}}}}}';
const BEFORE = add(MC, 5443, "http://127.0.0.1:5678");
const AFTER = add(BEFORE, 4443, "http://127.0.0.1:3000");
const POSTURE = "privileged=false drop=ALL add=NET_BIND_SERVICE opts=no-new-privileges:true";
const NETS = "adguard_adguard|adguard_adguard ";
const BINDINGS = `3000/tcp=127.0.0.1:3000 53/tcp=${TS}:53 53/udp=${TS}:53 `;
const D = "$";
const stubs = {
  id: String.raw`echo "$SC_UID"`,
  sleep: "true",
  ss: String.raw`up=0; if [ -f "$SC_DIR/up" ] && [ "$SC_NO_LISTENER" != 1 ]; then up=1; fi
lines() { for l in $2; do echo "$1 0 4096 $l 0.0.0.0:*"; done; }
case "$*" in
  *-lunH*:53*) lines UNCONN "127.0.0.53%lo:53 127.0.0.54:53"; [ "$up" = 0 ] || lines UNCONN "$SC_LISTEN53U"; lines UNCONN "$SC_OCC53U";;
  *-ltnH*:53*) lines LISTEN "127.0.0.53%lo:53 127.0.0.54:53"; [ "$up" = 0 ] || lines LISTEN "$SC_LISTEN53T"; lines LISTEN "$SC_OCC53T";;
  *-ltnH*:3000*) [ "$up" = 0 ] || lines LISTEN "$SC_LISTEN3000"; lines LISTEN "$SC_OCC3000";;
esac`,
  docker: String.raw`case "$*" in
  "compose version") exit 0;;
  "version --format"*) echo "$SC_ENGINE";;
  *" up -d"*) touch "$SC_DIR/up"; echo "volume=$HOMELAB_ADGUARD_DATA_VOLUME uid=$HOMELAB_ADGUARD_UID ts=$HOMELAB_ADGUARD_TS_IP" >> "$SC_DIR/calls.log";;
  *" up --no-start"*) [ "$SC_CREATE_FAILS" != 1 ] || exit 1;;
  *" down"*) if [ "$SC_DOWN_FAILS" = 1 ]; then exit 1; fi; rm -f "$SC_DIR/up"; touch "$SC_DIR/removed";;
  "stop "*) rm -f "$SC_DIR/up"; touch "$SC_DIR/stopped";;
  "start "*) [ "$SC_START_FAILS" != 1 ] || exit 1; touch "$SC_DIR/up"; touch "$SC_DIR/restarted";;
  "volume inspect"*Labels*) echo "${D}{SC_PROJECT:-<no value>}";;
  "volume inspect"*) case " $SC_VOLUMES " in *" $3 "*) exit 0;; *) exit 1;; esac;;
  "run "*"--cap-add CHOWN"*) [ "$SC_CHOWN_FAILS" != 1 ] || exit 1; echo "${D}{SC_HANDED:-0}";;
  "run "*seed.awk*) [ "$SC_PATCH_FAILS" != 1 ] || exit 1
     frag="$(printf '%s' "$*" | sed -n 's/.* -v \(.*\):\/tmp\/frag:ro.*/\1/p')"
     cp "$frag" "$SC_DIR/frag.seen"; cp "$SC_DIR/config.yaml" "$SC_DIR/config.before-seed"
     awk -f "$SC_AWK" "$frag" "$SC_DIR/config.yaml" > "$SC_DIR/config.new" && cat "$SC_DIR/config.new" > "$SC_DIR/config.yaml";;
  "run "*"test -s"*) [ "$SC_HAS_DATA" != 0 ];;
  "run "*__NO_CONFIG__*) [ "$SC_CONFIG_UNREADABLE" != 1 ] || exit 1; if [ -f "$SC_DIR/config.yaml" ]; then cat "$SC_DIR/config.yaml"; else echo __NO_CONFIG__; fi;;
  "run "*) exit 0;;
  "image inspect adguard/adguardhome:"*) [ "$SC_IMAGE_MISSING" != 1 ];;
  "pull "*) [ "$SC_PULL_FAILS" != 1 ];;
  *"volume="*) printf '%s\n' ${name} $SC_VOLUME_USERS;;
  "ps -a --filter network="*) printf '%s\n' ${D}{SC_MEMBERS:-${name}};;
  "ps -q"*) if [ -f "$SC_DIR/up" ]; then echo ${name}; fi;;
  *" id -u"*) echo "${D}{SC_CONTAINER_UID:-$HOMELAB_ADGUARD_UID}";;
  *" id -g"*) echo "${D}{SC_CONTAINER_GID:-$HOMELAB_ADGUARD_UID}";;
  *"test -w"*) [ "$SC_WRITABLE" = 1 ];;
  *nslookup*) [ "$SC_LOOKUP" != 0 ];;
  *'"/data"'*) if [ -f "$SC_DIR/up" ] && [ -n "$SC_UP_VOLUME" ]; then echo "$SC_UP_VOLUME"; elif [ -f "$SC_DIR/up" ] && [ -n "$HOMELAB_ADGUARD_DATA_VOLUME" ]; then echo "$HOMELAB_ADGUARD_DATA_VOLUME"; else echo "${D}{SC_IN_USE:-adguard_adguard-data}"; fi;;
  *" logs"*) echo "(logs)";;
  "ps -a"*) if [ "$SC_PS_FAIL" = 1 ]; then exit 1; fi; if { [ "$SC_EXISTED" = 1 ] && [ ! -f "$SC_DIR/removed" ]; } || [ -f "$SC_DIR/up" ]; then echo ${name}; fi;;
  *RestartPolicy*) echo "$SC_POLICY";;
  *NetworkSettings.Ports*) echo "$SC_BINDINGS";;
  *NetworkSettings.Networks*) echo "$SC_NETS";;
  *HostConfig.Privileged*) echo "$SC_POSTURE";;
  *HostConfig.Devices*) echo "$SC_DEVICES";;
  *"{{.Type}}"*) echo "$SC_MOUNT_SET";;
  *Mounts*) echo "/var/lib/docker/volumes/adguard_adguard-data/_data $SC_EXTRA_MOUNT";;
  "image inspect"*) echo "adguard/adguardhome@$SC_DIGEST";;
  *"{{.Image}}"*) echo sha256:0123;;
  *) exit 0;;
esac`,
  curl: String.raw`case "$*" in *http_code*) printf '%s' "$SC_HTTP";; esac`,
  tailscale: String.raw`case "$*" in
  "ip -4") [ -n "$SC_TSIP" ] && echo "$SC_TSIP" || exit 1;;
  "serve status --json") if [ -f "$SC_DIR/served" ]; then [ "$SC_STATUS_FAIL" != after ] || exit 1; printf '%s' "$SC_AFTER"; else [ "$SC_STATUS_FAIL" != before ] || exit 1; printf '%s' "$SC_BEFORE"; fi;;
  "serve --bg"*) [ "$SC_PUBLISH_FAILS" != 1 ] || exit 1; touch "$SC_DIR/served";;
  *" off") [ "$SC_OFF_FAILS" != 1 ];;
  *) true;;
esac`,
  getent: String.raw`case "$1" in passwd) [ -n "$SC_PASSWD" ] && echo "$SC_PASSWD" || exit 2;; group) [ -n "$SC_GROUP" ] && echo "$SC_GROUP" || exit 2;; esac`,
};

function runInstall(args, s = {}) {
  const tmp = mkdtempSync(join(tmpdir(), "adguard-install-")).replaceAll("\\", "/");
  const state = `${tmp}/state`;
  const installDir = s.seed === undefined ? join(repo, dir) : `${tmp}/copy`;
  if (s.seed !== undefined) {
    mkdirSync(installDir);
    for (const f of ["install.sh", "compose.yml", "seed-patch.awk"]) copyFileSync(join(repo, dir, f), join(installDir, f));
    write(join(installDir, "dns-seed.yaml"), s.seed);
  }
  if (s.recorded || s.recordedUid || s.recordedDevice) mkdirSync(state, { recursive: true });
  if (s.recorded) write(`${state}/data-volume`, `${s.recorded}\n`);
  if (s.recordedUid) write(`${state}/uid`, `${s.recordedUid}\n`);
  if (s.recordedDevice) write(`${state}/test-device`, `${s.recordedDevice}\n`);
  if (s.config !== undefined) write(`${tmp}/config.yaml`, s.config === "ready" ? FIXTURE() : s.config === "open" ? FIXTURE(false) : s.config);
  if (s.running) write(`${tmp}/up`, "");
  for (const [cmd, b] of Object.entries(stubs)) {
    const p = join(tmp, cmd);
    write(p, `#!/usr/bin/env bash\necho "${cmd} $*" >> "$SC_DIR/calls.log"\n${b}\n`);
    chmodSync(p, 0o755);
  }
  const env = {
    ...process.env, PATH: `${tmp}${process.platform === "win32" ? ";" : ":"}${process.env.PATH}`, SC_DIR: tmp, SC_AWK: join(repo, dir, "seed-patch.awk").replaceAll("\\", "/"),
    SC_UID: String(s.uid ?? 0), SC_TSIP: s.tsip ?? TS, SC_EXISTED: s.existed ? "1" : "0", SC_NO_LISTENER: s.noListener ? "1" : "0",
    SC_LISTEN53T: s.listen53t ?? `${TS}:53`, SC_LISTEN53U: s.listen53u ?? `${TS}:53`, SC_LISTEN3000: s.listen3000 ?? "127.0.0.1:3000",
    SC_OCC53T: s.occ53t ?? "", SC_OCC53U: s.occ53u ?? "", SC_OCC3000: s.occ3000 ?? "",
    SC_POLICY: s.policy ?? "unless-stopped", SC_EXTRA_MOUNT: s.socket ? "/var/run/docker.sock" : "", SC_DIGEST: s.digest ?? pinned,
    SC_WRITABLE: s.writable === false ? "0" : "1", SC_HTTP: s.http ?? "302", SC_LOOKUP: s.lookup === false ? "0" : "1",
    SC_BEFORE: s.before ?? BEFORE, SC_AFTER: s.after ?? AFTER, SC_BINDINGS: s.bindings ?? BINDINGS, SC_POSTURE: s.posture ?? POSTURE,
    SC_MEMBERS: s.members ?? "", SC_NETS: s.nets ?? NETS, SC_MOUNT_SET: s.mountSet ?? "volume:/data ", SC_DEVICES: s.devices ?? "",
    SC_PS_FAIL: s.psFail ? "1" : "0", SC_DOWN_FAILS: s.downFails ? "1" : "0", SC_CREATE_FAILS: s.createFails ? "1" : "0", SC_START_FAILS: s.startFails ? "1" : "0",
    SC_PROJECT: s.project ?? "", SC_HAS_DATA: s.hasData === false ? "0" : "1", SC_VOLUME_USERS: s.volumeUsers ?? "", SC_VOLUMES: s.volumes ?? "",
    SC_IN_USE: s.inUse ?? "", SC_UP_VOLUME: s.upVolume ?? "", SC_ENGINE: s.engine ?? "29.1.3", SC_STATUS_FAIL: s.statusFail ?? "",
    SC_PUBLISH_FAILS: s.publishFails ? "1" : "0", SC_PASSWD: s.passwd ?? "", SC_GROUP: s.group ?? "", SC_CHOWN_FAILS: s.chownFails ? "1" : "0",
    SC_HANDED: s.handed ?? "", SC_IMAGE_MISSING: s.imageMissing ? "1" : "0", SC_PULL_FAILS: s.pullFails ? "1" : "0", SC_OFF_FAILS: s.offFails ? "1" : "0",
    SC_PATCH_FAILS: s.patchFails ? "1" : "0", SC_CONFIG_UNREADABLE: s.configUnreadable ? "1" : "0",
    SC_CONTAINER_UID: s.containerUid ?? "", SC_CONTAINER_GID: s.containerGid ?? "",
    HOMELAB_ADGUARD_UID: s.uidOverride ?? "", HOMELAB_ADGUARD_STATE_DIR: state, HOMELAB_ADGUARD_SERVE_BACKUP_DIR: `${tmp}/backups`,
    HOMELAB_ADGUARD_DATA_VOLUME: s.useVolume ?? "", HOMELAB_ADGUARD_TEST_DEVICE: s.device ?? "",
  };
  const r = spawnSync("bash", [join(installDir, "install.sh"), ...args], { encoding: "utf8", env });
  const tryRead = (f) => { try { return readFileSync(f, "utf8"); } catch { return null; } };
  let saved = [];
  try { saved = readdirSync(`${tmp}/backups`).map((f) => readFileSync(`${tmp}/backups/${f}`, "utf8")); } catch { /* none saved */ }
  const result = {
    status: r.status, out: r.stdout + r.stderr, calls: tryRead(`${tmp}/calls.log`) ?? "", saved,
    config: tryRead(`${tmp}/config.yaml`)?.replace(/\r\n/g, "\n") ?? null, configBefore: tryRead(`${tmp}/config.before-seed`),
    frag: tryRead(`${tmp}/frag.seen`)?.replace(/\r\n/g, "\n") ?? null,
    stopped: tryRead(`${tmp}/stopped`) !== null, restarted: tryRead(`${tmp}/restarted`) !== null, running: tryRead(`${tmp}/up`) !== null,
    state: { volume: tryRead(`${state}/data-volume`)?.trim() ?? null, uid: tryRead(`${state}/uid`)?.trim() ?? null, ts: tryRead(`${state}/ts-ip`)?.trim() ?? null, device: tryRead(`${state}/test-device`)?.trim() ?? null },
  };
  rmSync(tmp, { recursive: true, force: true });
  return result;
}
const removed = (r) => /docker compose .* down/.test(r.calls);
const started = (r) => /up -d/.test(r.calls);
const served = (r) => /tailscale serve --bg/.test(r.calls);

test("install script: refuses without root, and refuses unknown options, changing nothing", bashOpts, () => {
  const r = runInstall([], { uid: 1000 });
  assert.notEqual(r.status, 0);
  assert.match(r.out, /run it with sudo/);
  assert.doesNotMatch(r.calls, /docker|tailscale/, "nothing touched before the root check");
  for (const args of [["--publish"], ["--serve", "--yes"], ["--admin-account-exists"], ["--apply-seed", "--admin-account-exists"], ["--owner-account-exists"], ["--serve", "--admin-account-exists", "--now"]]) {
    const bad = runInstall(args);
    assert.notEqual(bad.status, 0, args.join(" "));
    assert.doesNotMatch(bad.calls, /docker|tailscale/, args.join(" "));
  }
});

test("install script: a first install starts the pinned file, verifies listeners and posture, and publishes nothing", bashOpts, () => {
  const r = runInstall([]);
  assert.equal(r.status, 0, r.out);
  assert.match(r.calls, /docker compose -f .*adguard\/compose\.yml up -d/);
  assert.match(r.calls, new RegExp(`volume=adguard_adguard-data uid=10060 ts=${TS.replaceAll(".", "\\.")}`));
  for (const line of [
    /Answering: HTTP 302/, new RegExp(`DNS port 53 listens on: ${TS.replaceAll(".", "\\.")}:53 \\(and systemd-resolved's own loopback stub, untouched\\)`), /Admin page listens on: 127\.0\.0\.1:3000/,
    new RegExp(`Private: Docker publishes 127\\.0\\.0\\.1:3000 and ${TS.replaceAll(".", "\\.")}:53 \\(TCP and UDP\\) only, IPv4 and IPv6 listeners checked; own network adguard_adguard, shared with nothing`),
    /Least privilege: not privileged, every capability dropped but NET_BIND_SERVICE, no-new-privileges, no devices/, /Image: the pinned digest/, /Restarts after Docker restarts: yes/,
    /Docker socket: not mounted\. Host folders: none\. User: 10060:10060 \(no account on this machine\)\. Data volume adguard_adguard-data: writable/,
    /Admin account: not created yet/, /make the admin account/,
  ]) assert.match(r.out, line);
  assert.doesNotMatch(r.calls, /tailscale serve/, "nothing published to the tailnet's web without --serve");
  assert.doesNotMatch(r.out, /WARNING/, "nothing to warn about on a clean first install");
  assert.deepEqual(r.state, { volume: "adguard_adguard-data", uid: "10060", ts: TS, device: null });
  assert.match(r.calls, /--user 0:0 --cap-drop ALL --cap-add CHOWN --cap-add DAC_READ_SEARCH --cap-add DAC_OVERRIDE --security-opt no-new-privileges:true --read-only/, "the volume is handed over by a minimal one-off container");
  assert.match(r.calls, /--network none/);
});

test("install script: never sets or asks for a password, and never touches DNS, the router, the firewall or Tailscale's own settings", () => {
  const live = uncommented(script);
  assert.doesNotMatch(live, /systemctl|resolvectl|resolv\.conf|iptables|nft |ufw|nmcli|netplan|dhcp|--accept-dns|--advertise-exit-node|tailscale (set|up|down|login|logout)|funnel (on|--)/i);
  assert.doesNotMatch(live, /bcrypt|htpasswd|password:|--password/i, "no admin account is made by the script");
  assert.match(live, /tailscale ip -4/, "the Tailscale address is read, never guessed");
});

test("install script: running it again re-checks and keeps everything; a changed Tailscale address is reported", bashOpts, () => {
  const first = runInstall([], { config: "ready", existed: true, running: true, recorded: "adguard_adguard-data", recordedUid: "10060", inUse: "adguard_adguard-data" });
  assert.equal(first.status, 0, first.out);
  assert.match(first.out, /Admin account: exists/);
  assert.match(first.out, /Upstream DNS: none set yet|WARNING: an upstream resolver is not encrypted/);
  const moved = runInstall([], { config: "ready", existed: true, running: true, recorded: "adguard_adguard-data", inUse: "adguard_adguard-data", tsip: "100.100.9.9", bindings: BINDINGS.replaceAll(TS, "100.100.9.9"), listen53t: "100.100.9.9:53", listen53u: "100.100.9.9:53" });
  assert.equal(moved.status, 0, moved.out);
  assert.equal(moved.state.ts, "100.100.9.9");
});

test("install script: only a Tailscale address is ever used for DNS", bashOpts, () => {
  for (const tsip of ["", "192.168.1.20", "0.0.0.0", "127.0.0.1", "100.128.0.1", "100.63.255.255", "fd7a:115c:a1e0::1", "100.100.300.5"]) {
    const r = runInstall([], { tsip });
    assert.notEqual(r.status, 0, `'${tsip}'`);
    assert.match(r.out, /could not find the Lenovo's Tailscale address/, tsip);
    assert.doesNotMatch(r.calls, /up -d|up --no-start|docker run/, `nothing started for '${tsip}'`);
  }
});

test("install script: DNS listening beyond the Tailscale address stops it and takes it down, even if it existed (loopback stub excepted)", bashOpts, () => {
  const cases = {
    "all IPv4 (TCP)": { listen53t: "0.0.0.0:53" }, "all IPv4 (UDP)": { listen53u: "0.0.0.0:53" }, "all IPv6 (TCP)": { listen53t: "[::]:53" },
    "all IPv6 (UDP)": { listen53u: "[::]:53" }, "wildcard": { listen53u: "*:53" }, "the LAN address (TCP)": { listen53t: "192.168.1.10:53" },
    "the LAN address (UDP)": { listen53u: "192.168.1.10:53" }, "loopback (TCP)": { listen53t: "127.0.0.1:53" }, "an IPv6 tailnet address": { listen53t: "[fd7a:115c:a1e0::1]:53" },
  };
  for (const [label, s] of Object.entries(cases)) for (const existed of [false, true]) {
    const r = runInstall([], { ...s, existed });
    assert.notEqual(r.status, 0, `${label}, existed=${existed}`);
    assert.match(r.out, /port 53 is listened on beyond the Tailscale address/, label);
    assert.match(r.out, /taking AdGuard down so nothing stays exposed/);
    assert.ok(removed(r), `taken down: ${label}`);
  }
  const web = runInstall([], { listen3000: "0.0.0.0:3000" });
  assert.notEqual(web.status, 0);
  assert.match(web.out, /the admin page listened beyond loopback/);
  assert.ok(removed(web));
  const web6 = runInstall([], { listen3000: "127.0.0.1:3000 [::]:3000" });
  assert.notEqual(web6.status, 0);
  assert.ok(removed(web6));
});

test("install script: Docker publishing anything beyond the two allowed bindings, or missing one, takes it down", bashOpts, () => {
  const bad = [
    `3000/tcp=0.0.0.0:3000 53/tcp=${TS}:53 53/udp=${TS}:53 `, `3000/tcp=127.0.0.1:3000 53/tcp=0.0.0.0:53 53/udp=${TS}:53 `,
    `3000/tcp=127.0.0.1:3000 53/tcp=${TS}:53 53/udp=:::53 `, `3000/tcp=127.0.0.1:3000 53/tcp=${TS}:53 53/udp=192.168.1.10:53 `,
    `${BINDINGS}853/tcp=0.0.0.0:853 `, `${BINDINGS}67/udp=0.0.0.0:67 `, `3000/tcp=127.0.0.1:3000 53/tcp=${TS}:53 `, "",
  ];
  for (const bindings of bad) {
    const r = runInstall([], { bindings });
    assert.notEqual(r.status, 0, bindings);
    assert.ok(removed(r), `taken down: ${bindings}`);
  }
});

test("install script: something else already on port 53 (beyond systemd-resolved's stub) or 3000 is left alone", bashOpts, () => {
  for (const s of [{ occ53t: "0.0.0.0:53" }, { occ53u: "192.168.1.2:53" }, { occ53t: "[::]:53" }, { occ53u: "127.0.0.1:53" }, { occ3000: "0.0.0.0:3000" }]) {
    const r = runInstall([], s);
    assert.notEqual(r.status, 0, JSON.stringify(s));
    assert.match(r.out, /already listens on port (53|3000)/);
    assert.doesNotMatch(r.calls, /compose -f|up -d/);
    assert.equal(removed(r), false, "nothing of AdGuard's to remove");
  }
  const ok = runInstall([], {}); // the resolved stubs (127.0.0.53 and .54) are always present in the stand-in
  assert.equal(ok.status, 0, ok.out);
});

test("install script: Docker Engine older than 28, or Docker not answering, changes nothing", bashOpts, () => {
  for (const s of [{ engine: "27.5.1" }, { engine: "" }, { psFail: true }]) {
    const r = runInstall([], s);
    assert.notEqual(r.status, 0, JSON.stringify(s));
    assert.doesNotMatch(r.calls, /up -d|up --no-start/);
  }
});

test("install script: a failed first install removes only what it created; a failed re-check leaves the existing one", bashOpts, () => {
  const bad = runInstall([], { http: "000" });
  assert.notEqual(bad.status, 0);
  assert.match(bad.out, /it did not answer/);
  assert.ok(removed(bad));
  assert.match(bad.out, /Removed AdGuard's container and network; the data volume is kept/);
  assert.doesNotMatch(bad.calls, /volume rm|rm -f|system prune|network rm/, "the volume is never deleted");
  const kept = runInstall([], { http: "000", existed: true, config: "ready", running: true, inUse: "adguard_adguard-data" });
  assert.notEqual(kept.status, 0);
  assert.equal(removed(kept), false, "an install that existed before is left");
  const stuck = runInstall([], { http: "000", downFails: true });
  assert.match(stuck.out, /Could not remove AdGuard's container, so it was stopped instead/);
  const create = runInstall([], { createFails: true });
  assert.notEqual(create.status, 0);
  assert.equal(started(create), false);
  assert.equal(runInstall([], { chownFails: true }).status === 0, false);
  const pull = runInstall([], { imageMissing: true, pullFails: true });
  assert.match(pull.out, /could not download the pinned image/);
  assert.doesNotMatch(pull.out, /could not hand volume/);
});

test("install script: an unsafe container is taken down, even if one existed before (volume kept)", bashOpts, () => {
  const cases = [
    { posture: "privileged=true drop=ALL add=NET_BIND_SERVICE opts=no-new-privileges:true" }, { posture: "privileged=false drop= add=NET_BIND_SERVICE opts=no-new-privileges:true" },
    { posture: "privileged=false drop=ALL add= opts=no-new-privileges:true" }, { posture: "privileged=false drop=ALL add=NET_BIND_SERVICE,NET_ADMIN opts=no-new-privileges:true" },
    { posture: "privileged=false drop=ALL add=NET_ADMIN opts=no-new-privileges:true" }, { posture: "privileged=false drop=ALL add=NET_BIND_SERVICE opts=" },
    { devices: "/dev/net/tun:/dev/net/tun " }, { socket: true }, { mountSet: "volume:/data bind:/etc " }, { mountSet: "bind:/data " },
    { containerUid: "0", containerGid: "0" }, { containerUid: "1000", containerGid: "1000" }, { containerGid: "0" },
    { nets: "bridge|bridge " }, { nets: "host|host " }, { members: "adguard-adguard-1 other-1" },
  ];
  for (const s of cases) for (const existed of [false, true]) {
    const r = runInstall([], { ...s, existed });
    assert.notEqual(r.status, 0, JSON.stringify(s));
    assert.ok(removed(r), `taken down: ${JSON.stringify(s)} existed=${existed}`);
  }
  const ok = runInstall([], { posture: "privileged=false drop=ALL add=CAP_NET_BIND_SERVICE opts=no-new-privileges" });
  assert.equal(ok.status, 0, ok.out);
  for (const s of [{ policy: "no" }, { digest: "sha256:" + "a".repeat(64) }, { writable: false }]) assert.notEqual(runInstall([], s).status, 0, JSON.stringify(s));
});

test("install script: AdGuard's user is its own id, never an account or group on the machine", bashOpts, () => {
  for (const s of [{ passwd: "rhys:x:10060:10060::/home/rhys:/bin/bash" }, { group: "somegroup:x:10060:" }]) {
    const r = runInstall([], s);
    assert.notEqual(r.status, 0);
    assert.match(r.out, /is the (account|group) '/);
    assert.doesNotMatch(r.calls, /up -d|up --no-start/);
  }
  for (const id of ["1000", "0", "70000", "abc", "9999"]) {
    const r = runInstall([], { uidOverride: id });
    assert.notEqual(r.status, 0, id);
    assert.match(r.out, /must be a number from 10000 to 59999/);
  }
  const own = runInstall([], { uidOverride: "20123" });
  assert.equal(own.status, 0, own.out);
  assert.match(own.calls, /uid=20123/);
  assert.equal(own.state.uid, "20123");
  const again = runInstall([], { recordedUid: "20123" });
  assert.match(again.calls, /uid=20123/, "a recorded id is reused");
});

test("install script: an admin page with no login is never left running", bashOpts, () => {
  const r = runInstall([], { config: "open" });
  assert.notEqual(r.status, 0);
  assert.match(r.out, /no user, so its admin page has no login; it was stopped/);
  assert.ok(r.stopped);
  const unreadable = runInstall([], { configUnreadable: true });
  assert.equal(unreadable.status, 0, unreadable.out);
  assert.match(unreadable.out, /Admin account: could not tell/);
});

test("install script: --serve is refused until the admin account exists; the install stays", bashOpts, () => {
  const needed = runInstall(["--serve"], {});
  assert.notEqual(needed.status, 0);
  assert.match(needed.out, /make AdGuard's admin account first/);
  assert.equal(served(needed), false);
  assert.ok(started(needed), "the install stays");
  assert.equal(removed(needed), false);
  const unknown = runInstall(["--serve"], { configUnreadable: true });
  assert.match(unknown.out, /could not confirm AdGuard's admin account exists/);
  assert.equal(served(unknown), false);
  const confirmed = runInstall(["--serve", "--admin-account-exists"], { configUnreadable: true });
  assert.equal(confirmed.status, 0, confirmed.out);
  assert.ok(served(confirmed));
  const override = runInstall(["--serve", "--admin-account-exists"], {});
  assert.notEqual(override.status, 0, "the flag never stands in when the wizard is plainly still waiting");
  assert.equal(served(override), false);
});

test("install script: --serve publishes the admin page to the tailnet only on 4443 and keeps every earlier address", bashOpts, () => {
  const r = runInstall(["--serve"], { config: "ready" });
  assert.equal(r.status, 0, r.out);
  assert.match(r.calls, /tailscale serve --bg --https=4443 http:\/\/127\.0\.0\.1:3000/);
  assert.doesNotMatch(r.calls, /funnel|--https=(443|3443|8920|5443) |serve reset|serve --https=443|serve off/i);
  assert.equal(r.saved.length, 1);
  assert.equal(r.saved[0].trim(), BEFORE, "the setup before is saved");
  assert.match(r.out, /Published to your tailnet only \(existing addresses kept\)/);
  for (const lost of ["homelab:443", "homelab:3443", "homelab:8920", "homelab:5443"]) {
    const bad = runInstall(["--serve"], { config: "ready", after: AFTER.replace(new RegExp(`"${lost}":\\{"Handlers":\\{"/":\\{"Proxy":"[^"]*"\\}\\}\\},?`), "") });
    assert.notEqual(bad.status, 0, lost);
    assert.match(bad.out, /an existing Tailscale Serve entry/);
  }
  assert.notEqual(runInstall(["--serve"], { config: "ready", after: BEFORE }).status, 0, "its own address must appear");
});

test("install script: --serve never takes over port 4443 from something else, and changes nothing if already AdGuard's", bashOpts, () => {
  const taken = runInstall(["--serve"], { config: "ready", before: add(BEFORE, 4443, "http://127.0.0.1:9999") });
  assert.notEqual(taken.status, 0);
  assert.match(taken.out, /port 4443 on Tailscale Serve is already used by something else/);
  assert.equal(served(taken), false);
  const raw = runInstall(["--serve"], { config: "ready", before: BEFORE.replace('"Web"', '"TCP":{"4443":{"TCPForward":"127.0.0.1:1"}},"Web"') });
  assert.notEqual(raw.status, 0);
  assert.equal(served(raw), false);
  const ours = runInstall(["--serve"], { config: "ready", before: AFTER });
  assert.equal(ours.status, 0, ours.out);
  assert.match(ours.out, /Already published to your tailnet on port 4443; nothing changed/);
  assert.equal(served(ours), false);
});

test("install script: --serve withdraws AdGuard's address if Funnel is on, before or after, and never publishes while it is", bashOpts, () => {
  const funnel = '"AllowFunnel":{"homelab:443":true}';
  const before = runInstall(["--serve"], { config: "ready", before: BEFORE.replace(/\}$/, `,${funnel}}`) });
  assert.notEqual(before.status, 0);
  assert.match(before.out, /Funnel is on/);
  assert.equal(served(before), false);
  const onPort = runInstall(["--serve"], { config: "ready", before: AFTER.replace(/\}$/, `,${funnel}}`) });
  assert.notEqual(onPort.status, 0);
  assert.match(onPort.calls, /tailscale serve --https=4443 off/, "its own address is withdrawn");
  const after = runInstall(["--serve"], { config: "ready", after: AFTER.replace(/\}$/, `,${funnel}}`) });
  assert.notEqual(after.status, 0);
  assert.match(after.calls, /tailscale serve --https=4443 off/);
  const stuck = runInstall(["--serve"], { config: "ready", after: AFTER.replace(/\}$/, `,${funnel}}`), offFails: true });
  assert.match(stuck.out, /Withdraw it now: sudo tailscale serve --https=4443 off/);
});

test("install script: Tailscale Serve not answering never leaves an unchecked address published", bashOpts, () => {
  const none = runInstall(["--serve"], { config: "ready", statusFail: "before" });
  assert.notEqual(none.status, 0);
  assert.equal(served(none), false);
  const readback = runInstall(["--serve"], { config: "ready", statusFail: "after" });
  assert.notEqual(readback.status, 0);
  assert.match(readback.calls, /tailscale serve --https=4443 off/);
  const publish = runInstall(["--serve"], { config: "ready", publishFails: true });
  assert.notEqual(publish.status, 0);
  assert.match(publish.out, /did not publish the admin page/);
});

test("install script: --stop keeps the container and data, says the device must be put back first, and needs no Tailscale", bashOpts, () => {
  const none = runInstall(["--stop"], { tsip: "" });
  assert.equal(none.status, 0);
  assert.match(none.out, /not installed here; nothing to stop/);
  const r = runInstall(["--stop"], { existed: true, running: true, tsip: "", inUse: "adguard_adguard-data" });
  assert.equal(r.status, 0, r.out);
  assert.ok(r.stopped);
  assert.equal(removed(r), false);
  assert.doesNotMatch(r.calls, /rm |down|volume rm|tailscale/);
  assert.match(r.out, /kept; nothing was deleted/);
  assert.match(r.out, /A device still pointed at it has NO working DNS now/);
  assert.match(r.out, /sudo MC_DATA_VOLUME=adguard_adguard-data deploy\/volume-backup\.sh ~\/adguard-backups/);
});

const ready = (extra = {}) => ({ config: "ready", existed: true, running: true, inUse: "adguard_adguard-data", device: DEVICE, ...extra });
test("install script: --apply-seed needs ONE tailnet device, the admin account, and writes only the reviewed encrypted settings", bashOpts, () => {
  for (const device of ["", "192.168.1.50", "0.0.0.0", "100.100.1.0/24", TS, "100.200.1.1", "ten"]) {
    const r = runInstall(["--apply-seed"], ready({ device }));
    assert.notEqual(r.status, 0, `'${device}'`);
    assert.equal(r.stopped, false, "AdGuard is not stopped for a refused seed");
    assert.doesNotMatch(r.calls, /seed\.awk/);
  }
  const needed = runInstall(["--apply-seed"], { device: DEVICE });
  assert.notEqual(needed.status, 0);
  assert.match(needed.out, /make the admin account first/);
  const open = runInstall(["--apply-seed"], ready({ config: "open" }));
  assert.notEqual(open.status, 0);
  assert.match(open.out, /has no user, so its admin page has no login/);
  assert.equal(open.stopped, false);
  assert.equal(runInstall(["--apply-seed"], ready({ configUnreadable: true })).status === 0, false);
  const r = runInstall(["--apply-seed"], ready());
  assert.equal(r.status, 0, r.out);
  assert.ok(r.stopped, "stopped while its settings are edited");
  assert.ok(r.running, "and running again afterwards");
  assert.equal(r.frag, `upstream_dns:\n  - https://dns.quad9.net/dns-query\n  - tls://one.one.one.one\nbootstrap_dns:\n  - 9.9.9.9\n  - 1.1.1.1\nallowed_clients:\n  - ${DEVICE}\n  - 127.0.0.1\n  - ::1\n`);
  assert.match(r.config, /upstream_dns:\n    - https:\/\/dns\.quad9\.net\/dns-query\n    - tls:\/\/one\.one\.one\.one\n/);
  assert.match(r.config, new RegExp(`allowed_clients:\\n    - ${DEVICE.replaceAll(".", "\\.")}\\n    - 127\\.0\\.0\\.1\\n    - ::1\\n`));
  assert.doesNotMatch(r.config, /8\.8\.8\.8|old\.example|9\.9\.9\.10/, "the old upstreams are gone");
  assert.match(r.config, /users:\n  - name: owner\n/, "the admin account is untouched");
  assert.equal(r.configBefore, FIXTURE(), "the old settings are kept (in the volume)");
  assert.match(r.calls, /--network none --user 10060:10060 --cap-drop ALL --security-opt no-new-privileges:true --read-only/, "edited by a no-network, no-capability container as AdGuard's own user");
  assert.match(r.out, /DNS seed written: encrypted upstream resolvers \(dns-seed\.yaml\), and AdGuard answers only 100\.101\.2\.9/);
  assert.match(r.out, /Upstream DNS: encrypted only/);
  assert.match(r.out, /Who it answers: 100\.101\.2\.9 127\.0\.0\.1 ::1 only/);
  assert.match(r.out, /Self-test lookup \(example\.com, from inside\): answered/);
  assert.equal(r.state.device, DEVICE);
  assert.doesNotMatch(r.calls, /tailscale serve/);
  const later = runInstall([], ready({ device: "", recordedDevice: DEVICE }));
  assert.equal(later.status, 0, later.out);
});

test("install script: a failed seed leaves the old settings and starts AdGuard again", bashOpts, () => {
  const r = runInstall(["--apply-seed"], ready({ patchFails: true }));
  assert.notEqual(r.status, 0);
  assert.match(r.out, /could not write the DNS seed into AdGuard's settings; they are unchanged/);
  assert.match(r.out, /Started AdGuard again with the settings it had before/);
  assert.ok(r.restarted && r.running);
  assert.equal(r.config, FIXTURE());
  assert.equal(r.state.device, null, "no device is recorded");
  const dead = runInstall(["--apply-seed"], ready({ patchFails: true, startFails: true }));
  assert.match(dead.out, /AdGuard is stopped and could not be started\. Start it by hand: sudo docker start/);
});

test("install script: a seed that is not exactly encrypted upstreams and plain bootstrap addresses is refused before anything stops", bashOpts, () => {
  const bad = {
    "plain upstream": "upstream_dns:\n  - 8.8.8.8\n", "plain scheme": "upstream_dns:\n  - udp://1.1.1.1\n", "http": "upstream_dns:\n  - http://dns.example/dns-query\n",
    "no upstream": "bootstrap_dns:\n  - 9.9.9.9\n", "other key": "upstream_dns:\n  - tls://one.one.one.one\nusers:\n  - x\n", "name as bootstrap": "upstream_dns:\n  - tls://one.one.one.one\nbootstrap_dns:\n  - dns.example\n",
    "a shell trick": "upstream_dns:\n  - https://a.example/$(id)\n", "item before key": "  - tls://one.one.one.one\n", "allowed clients": "upstream_dns:\n  - tls://one.one.one.one\nallowed_clients:\n  - 0.0.0.0/0\n",
  };
  for (const [label, seed] of Object.entries(bad)) {
    const r = runInstall(["--apply-seed"], ready({ seed }));
    assert.notEqual(r.status, 0, label);
    assert.match(r.out, /dns-seed\.yaml/, label);
    assert.equal(r.stopped, false, `${label}: AdGuard keeps running`);
    assert.doesNotMatch(r.calls, /seed\.awk/);
  }
  const good = runInstall(["--apply-seed"], ready({ seed: "# only this\nupstream_dns:\n  - quic://dns.example.net:853  # comment\n" }));
  assert.equal(good.status, 0, good.out);
});

test("install script: an upstream that is not encrypted is reported on every run", bashOpts, () => {
  const r = runInstall([], ready());
  assert.match(r.out, /WARNING: an upstream resolver is not encrypted \(8\.8\.8\.8 \)/);
  assert.match(r.out, /Who it answers: every tailnet device/);
  const wrongPorts = runInstall([], ready({ config: FIXTURE().replace("0.0.0.0:3000", "0.0.0.0:8080").replace("port: 53", "port: 5353") }));
  assert.match(wrongPorts.out, /WARNING: AdGuard's own settings say 'web 0\.0\.0\.0:8080 dns 5353 '/);
  const noLookup = runInstall([], ready({ lookup: false }));
  assert.match(noLookup.out, /WARNING: the self-test lookup did not answer/);
  assert.equal(noLookup.status, 0, "an upstream outage is reported, not treated as a broken install");
});

test("install script: moves onto a restored copy only when it is AdGuard's data", bashOpts, () => {
  const mv = (s) => runInstall([], { existed: true, running: true, inUse: "adguard_adguard-data", recorded: "adguard_adguard-data", useVolume: "adguard_adguard-restored", ...s });
  for (const [label, s] of Object.entries({ "no such volume": {}, "other project": { volumes: "adguard_adguard-restored", project: "uptime-kuma" }, "used elsewhere": { volumes: "adguard_adguard-restored", volumeUsers: "other-1" }, "no settings": { volumes: "adguard_adguard-restored", hasData: false } })) {
    const r = mv(s);
    assert.notEqual(r.status, 0, label);
    assert.doesNotMatch(r.calls, /up -d/, label);
    assert.equal(r.state.volume, "adguard_adguard-data", `${label}: the record is unchanged`);
  }
  const bad = runInstall([], { useVolume: "../x", volumes: "../x" });
  assert.match(bad.out, /invalid volume name/);
  const ok = mv({ volumes: "adguard_adguard-restored", config: "ready" });
  assert.equal(ok.status, 0, ok.out);
  assert.match(ok.calls, /volume=adguard_adguard-restored/);
  assert.equal(ok.state.volume, "adguard_adguard-restored");
  assert.match(ok.out, /adguard_adguard-data is kept unchanged/);
  const disagree = runInstall([], { existed: true, running: true, inUse: "adguard_adguard-data", recorded: "adguard_adguard-other" });
  assert.notEqual(disagree.status, 0);
  assert.match(disagree.out, /name the one to use with HOMELAB_ADGUARD_DATA_VOLUME/);
});

test("README: covers what it changes and never changes, the one-device test, rollback, router risks, and the exit-node note", () => {
  for (const re of [
    /## What it changes/i, /never changes/i, /router/i, /DHCP/i, /single point of failure/i, /separate approval/i, /exit node/i,
    /## Put the test device back/i, /## Back up/i, /## Restore/i, /If a Serve address goes missing/i, /Known limits/i, /4443/, /100\.x/,
    /iPhone|iOS|Android/, /Windows|Linux|macOS/, /nslookup|dig /, /Quad9/, /first-run wizard/i, /never Funnel|no Funnel/i,
  ]) assert.match(readme, re, String(re));
  assert.match(readme, /EXIT-NODE\.md/);
  const exitNote = read(`${dir}/EXIT-NODE.md`);
  assert.match(exitNote, /exit node/i);
  assert.match(exitNote, /no script/i);
});

test("README: every command that touches Docker, Tailscale or the install script starts with sudo (Tailscale reads excepted)", () => {
  const commands = readme.split("\n").flatMap((l) => [...l.matchAll(/`([^`]*(?:install\.sh|volume-backup\.sh|volume-restore\.sh|docker )[^`]*)`/g)].map((m) => m[1]));
  assert.ok(commands.length >= 8);
  for (const c of commands) if (/^(deploy\/|docker |HOMELAB_)/.test(c)) assert.fail(`needs sudo: ${c}`);
});
