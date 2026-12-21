// Shared test harness for the Umami, SearXNG and Stirling PDF install-script tests (not a test file itself).
// It runs the real install.sh under bash against stand-in commands: docker (homelab-fakes/docker.mjs, which keeps real
// container/network/volume state), tailscale (homelab-fakes/tailscale.mjs, which keeps Serve's JSON), and small
// stand-ins for ss, curl, stat, getent, id, flock, chown and sleep. Nothing real is started, installed or changed.
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync as write } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const repo = join(dirname(fileURLToPath(import.meta.url)), "..");
const fakes = join(repo, "scripts", "homelab-fakes").replaceAll("\\", "/");
export const hasBash = spawnSync("bash", ["-c", "exit 0"]).status === 0;
export const hasPython = spawnSync("python3", ["-c", "pass"]).status === 0;
export const D = "$";

export const TS_BEFORE = {
  TCP: { 443: { HTTPS: true }, 3443: { HTTPS: true }, 8920: { HTTPS: true }, 5443: { HTTPS: true } },
  Web: {
    "lenovo.tailnet-test.ts.net:443": { Handlers: { "/": { Proxy: "http://127.0.0.1:8080" } } },
    "lenovo.tailnet-test.ts.net:3443": { Handlers: { "/": { Proxy: "http://127.0.0.1:3001" } } },
    "lenovo.tailnet-test.ts.net:8920": { Handlers: { "/": { Proxy: "http://127.0.0.1:8096" } } },
    "lenovo.tailnet-test.ts.net:5443": { Handlers: { "/": { Proxy: "http://127.0.0.1:5678" } } },
  },
};

// What `docker inspect` says about a container that follows every rule. A test patches one field to break one rule.
// Like the real Docker, folders from compose's short "tmpfs:" key are NOT under Mounts, only in HostConfig.Tmpfs.
export function goodContainer({ name, image, repo: imageRepo, digest, user = "", ports = {}, mounts = [], readonly = true, networks, capAdd = [], env = [] }) {
  return {
    name, networks, imageRepo, imageDigest: digest,
    Config: { Image: image, User: user, Env: ["PATH=/usr/bin", ...env], Labels: {} },
    HostConfig: {
      Privileged: false, CapDrop: ["ALL"], CapAdd: capAdd.length ? capAdd : null, SecurityOpt: ["no-new-privileges:true"], Devices: null,
      PidMode: "", IpcMode: "private", ReadonlyRootfs: readonly, Memory: 536870912, NanoCpus: 1000000000, PidsLimit: 256,
      LogConfig: { Type: "json-file", Config: { "max-size": "10m", "max-file": "3" } }, RestartPolicy: { Name: "unless-stopped" }, NetworkMode: networks[0],
      Tmpfs: Object.fromEntries(mounts.filter((m) => m.startsWith("tmpfs|")).map((m) => [m.split("|")[1], "size=1m"])),
    },
    Mounts: mounts.filter((m) => !m.startsWith("tmpfs|")).map((m) => { const [Type, Destination, Source] = m.split("|"); return { Type, Destination, Source: Source ?? "", RW: Type !== "bind" }; }),
    NetworkSettings: { Ports: Object.fromEntries(Object.entries(ports).map(([k, v]) => [k, [{ HostIp: v.split(":")[0], HostPort: v.split(":")[1] }]])) },
  };
}

export function makeHarness({ script, label, containers, networks, volumes = [], hostPort, secretStat = {}, health = { body: "ok", code: "200" }, envPrefix = "HOMELAB", tailnetKey }) {
  const stubs = {
    id: String.raw`echo "${D}{SC_UID:-0}"`,
    sleep: "true",
    chown: "true",
    flock: String.raw`[ "$SC_LOCK_HELD" != 1 ]`,
    stat: String.raw`f="${D}{@: -1}"; b="$(basename "$f")"; v="$(grep -m1 "^$b	" "$SC_DIR/stat.map" | cut -f2)"; if [ -n "$v" ]; then echo "$v"; else echo "${D}{SC_STAT_DEFAULT:-700 0 0}"; fi`,
    getent: String.raw`case "$1" in passwd) [ -z "$SC_PASSWD" ] && exit 2; case " $SC_PASSWD " in *" $2 "*) echo "taken:x:$2:$2::/:/bin/sh";; *) exit 2;; esac;; group) [ -z "$SC_GROUP" ] && exit 2; case " $SC_GROUP " in *" $2 "*) echo "taken:x:$2:";; *) exit 2;; esac;; esac`,
    ss: String.raw`[ "$SC_SS_FAIL" != 1 ] || exit 1
if [ "$SC_OCCUPIED" = 1 ] || { [ -f "$SC_DIR/state.json" ] && grep -q '"running":true,"image":"[^"]*","labels":{"homelab' "$SC_DIR/state.json"; }; then for l in $SC_LISTEN; do echo "LISTEN 0 4096 $l 0.0.0.0:*"; done; fi`,
    curl: String.raw`o=""; w=0; url=""; args=("$@")
for ((i=0;i<${D}{#args[@]};i++)); do case "${D}{args[i]}" in -o) o="${D}{args[i+1]}";; -w) w=1;; http*) url="${D}{args[i]}";; esac; done
case "$url" in
  *auth/login*) code="${D}{SC_LOGIN:-401}";;
  *) code="${D}{SC_HTTP:-200}"; if [ -n "$o" ] && [ "$o" != /dev/null ]; then printf '%s' "$SC_BODY" > "$o"; fi;;
esac
if [ "$w" = 1 ]; then printf '%s' "$code"; fi`,
    docker: `exec node "${fakes}/docker.mjs" "$@"`,
    tailscale: `exec node "${fakes}/tailscale.mjs" "$@"`,
  };

  function run(args, s = {}) {
    const tmp = mkdtempSync(join(tmpdir(), `${label}-install-`)).replaceAll("\\", "/");
    return runIn(tmp, args, s);
  }
  function runIn(tmp, args, s = {}) {
    const state = `${tmp}/state`;
    mkdirSync(`${tmp}/lock`, { recursive: true });
    if (s.stateDir !== false && (s.stateFiles || s.stateDir)) mkdirSync(state, { recursive: true });
    for (const [f, body] of Object.entries(s.stateFiles ?? {})) write(`${state}/${f}`, body);
    write(`${tmp}/scenario.json`, JSON.stringify({ label, containers, networks, volumes, patch: s.patch, networkPatch: s.networkPatch, recreate: s.recreate }).replaceAll("__STATE__", state));
    const map = { ...secretStat, ...(s.stat ?? {}) };
    write(`${tmp}/stat.map`, Object.entries(map).map(([k, v]) => `${k}\t${v}`).join("\n") + "\n");
    if (s.existing || s.foreign) {
      const st = existsSync(`${tmp}/state.json`) ? JSON.parse(readFileSync(`${tmp}/state.json`, "utf8")) : { containers: {}, networks: {}, volumes: {}, calls: [], seq: 100, dbs: {} };
      if (s.existing) {
        for (const n of networks) st.networks[`net${n.name}`] = { id: `net${n.name}`.slice(0, 12), name: n.name, internal: n.internal, labels: { "homelab.installer": label } };
        for (const [svc, c] of Object.entries(containers)) st.containers[`old${svc}`] = { id: `old${svc}`, service: svc, name: c.name, running: s.existing === "stopped" ? false : true, image: c.Config.Image, labels: { "homelab.installer": label, "com.docker.compose.service": svc } };
        for (const v of volumes) st.volumes[v] = { name: v, labels: {} };
      }
      if (s.foreign) {
        st.containers.foreignc = { id: "foreignc", service: "__foreign__", name: "mission-control", running: true, image: "mc", labels: {} };
        st.networks.foreignn = { id: "foreignn", name: "mission-control_default", internal: false, labels: {} };
        st.volumes["mission-control_data"] = { name: "mission-control_data", labels: {} };
      }
      for (const v of s.volumesPresent ?? []) st.volumes[v] = { name: v, labels: {} };
      write(`${tmp}/state.json`, JSON.stringify(st));
    } else if (s.volumesPresent) {
      const st = { containers: {}, networks: {}, volumes: Object.fromEntries(s.volumesPresent.map((v) => [v, { name: v, labels: {} }])), calls: [], seq: 100, dbs: {} };
      write(`${tmp}/state.json`, JSON.stringify(st));
    }
    for (const [cmd, body] of Object.entries(stubs)) {
      const p = join(tmp, cmd);
      write(p, `#!/usr/bin/env bash\necho "${cmd} $*" >> "$SC_DIR/calls.log"\n${body}\n`);
      chmodSync(p, 0o755);
    }
    const env = {
      ...process.env, PATH: `${tmp}${process.platform === "win32" ? ";" : ":"}${process.env.PATH}`, SC_DIR: tmp,
      SC_UID: String(s.uid ?? 0), SC_OCCUPIED: s.occupied ? "1" : "0", SC_LISTEN: s.listen ?? `127.0.0.1:${hostPort}`,
      SC_SS_FAIL: s.ssFail ? "1" : "0", SC_HTTP: s.http ?? health.code, SC_BODY: s.body ?? health.body, SC_LOGIN: s.login ?? "401",
      SC_ENGINE: s.engine ?? "29.1.3", SC_PS_FAIL: s.psFail ? "1" : "0", SC_INSPECT_FAILS: s.inspectFails ? "1" : "0", SC_NETLS_FAILS: s.netLsFails ? "1" : "0",
      SC_CONFIG_FAILS: s.configFails ? "1" : "0", SC_UP_FAILS: s.upFails ?? "", SC_START_FAILS: s.startFails ? "1" : "0", SC_RM_FAILS: s.rmFails ? "1" : "0",
      SC_STOP_FAILS: s.stopFails ? "1" : "0", SC_IMAGE_MISSING: s.imageMissing ? "1" : "0", SC_PULL_FAILS: s.pullFails ? "1" : "0", SC_RUN_FAILS: s.runFails ? "1" : "0",
      SC_DIGEST: s.digest ?? "", SC_TOP: s.top ?? "", SC_TOP_FAILS: s.topFails ? "1" : "0",
      SC_PASSWD: s.passwd ?? "", SC_GROUP: s.group ?? "", SC_LOCK_HELD: s.lockHeld ? "1" : "0",
      SC_BEFORE: JSON.stringify(s.before ?? TS_BEFORE), SC_STATUS_FAIL: s.statusFail ?? "", SC_STATUS_GARBAGE: s.statusGarbage ? "1" : "0",
      SC_PUBLISH_FAILS: s.publishFails ? "1" : "0", SC_PUBLISH_MUTATES: s.publishMutates ?? "", SC_OFF_FAILS: s.offFails ? "1" : "0",
      SC_DUMP_FAILS: s.dumpFails ? "1" : "0", SC_LIST_FAILS: s.listFails ? "1" : "0", SC_LIST: s.list ?? "", SC_RESTORE_FAILS: s.restoreFails ? "1" : "0",
      SC_DB_EXISTS: s.dbExists ?? "", SC_TABLES: s.tables ?? "5", SC_CREATEDB_FAILS: s.createdbFails ? "1" : "0",
      HOMELAB_STATE_DIR: state, HOMELAB_LOCK_DIR: `${tmp}/lock`, HOMELAB_SERVE_BACKUP_DIR: `${tmp}/serve-backups`, HOMELAB_BACKUP_DIR: `${tmp}/backups`,
      ...(s.env ?? {}),
    };
    if (env.SC_LIST === "") delete env.SC_LIST;
    if (tailnetKey) env[tailnetKey] = s.host === undefined ? "lenovo.tailnet-test.ts.net" : s.host;
    const r = spawnSync("bash", [s.script ?? script, ...args], { encoding: "utf8", env, input: s.input ?? "" });
    const tryRead = (f) => { try { return readFileSync(f, "utf8"); } catch { return null; } };
    const stJson = tryRead(`${tmp}/state.json`);
    const tsJson = tryRead(`${tmp}/ts.json`);
    const list = (d) => { try { return readdirSync(d).sort(); } catch { return []; } };
    return {
      status: r.status, out: (r.stdout ?? "") + (r.stderr ?? ""), tmp,
      state: stJson ? JSON.parse(stJson) : null, ts: tsJson ? JSON.parse(tsJson) : null,
      tsCalls: tryRead(`${tmp}/ts-calls.log`) ?? "", calls: tryRead(`${tmp}/calls.log`) ?? "",
      stateFiles: list(state), serveBackups: list(`${tmp}/serve-backups`), backups: list(`${tmp}/backups`),
      read: (f) => tryRead(`${tmp}/${f}`),
      names: (kind) => Object.values(stJson ? JSON.parse(stJson)[kind] : {}).map((x) => x.name).sort(),
      running: () => Object.values(stJson ? JSON.parse(stJson).containers : {}).filter((c) => c.running).map((c) => c.name).sort(),
      forbidden: () => (stJson ? JSON.parse(stJson).calls : []).filter((c) => /FORBIDDEN|system prune|compose .* down/.test(c)),
    };
  }
  return { run, runIn };
}
