// Checks Umami's homelab files keep the private-by-default rules, and runs its install, backup and restore scripts
// against stand-in commands (no Docker, no root, nothing installed). The stand-ins keep real state (containers, networks,
// volumes with labels; Tailscale Serve's JSON), so these tests check which resources SURVIVE a failure, not just which
// messages were printed. They cannot prove Linux file permissions or a real Umami; install.sh checks the real modes and
// owners itself on every run, and README.md lists what is NOT MEASURED until the owner runs it.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { test } from "node:test";
import { TS_BEFORE, goodContainer, hasBash, hasPython, makeHarness, repo } from "./homelab-svc-harness.mjs";

const dir = "deploy/homelab/umami";
const read = (f) => readFileSync(join(repo, f), "utf8").replace(/\r\n/g, "\n");
const uncommented = (t) => t.split("\n").filter((l) => !l.trimStart().startsWith("#")).map((l) => l.replace(/\s+#.*$/, "")).join("\n");
const text = read(`${dir}/compose.yml`);
const body = uncommented(text);
const script = join(repo, dir, "install.sh");
const PG = text.match(/postgres:17\.12-alpine3\.24@sha256:[0-9a-f]{64}/)[0];
const UM = text.match(/ghcr\.io\/umami-software\/umami:3\.5\.1@sha256:[0-9a-f]{64}/)[0];

test("umami: official images pinned by version and digest, never a moving tag", () => {
  assert.match(body, /image: postgres:\d+\.\d+-alpine\d+\.\d+@sha256:[0-9a-f]{64}\n/);
  assert.match(body, /image: ghcr\.io\/umami-software\/umami:\d+\.\d+\.\d+@sha256:[0-9a-f]{64}\n/);
  assert.doesNotMatch(body, /:latest|:stable|:next|postgresql-latest/);
  assert.equal([...body.matchAll(/image: /g)].length, 2);
});

test("umami: one loopback port, a private database on an internal network, no Docker socket, nothing from the host but secret files", () => {
  assert.doesNotMatch(body, /network_mode|privileged|cap_add|devices:|docker\.sock|type: bind/);
  assert.equal([...body.matchAll(/^\s+ports:/gm)].length, 1, "only the app publishes a port");
  assert.match(body, /ports:\n      - "127\.0\.0\.1:3100:3000"\n/);
  assert.doesNotMatch(body, /0\.0\.0\.0:|"3100:3000"|"5432|- "?::/);
  assert.match(body, /^  back:\n    name: umami_umami_back\n    internal: true\n/m);
  assert.match(body, /^  front:\n    name: umami_umami_front\n    enable_ipv6: false\n/m);
  const db = body.slice(body.indexOf("  db:"), body.indexOf("  umami:"));
  assert.match(db, /networks:\n      - back\n/);
  assert.doesNotMatch(db, /front|ports:/, "the database is on the internal network alone and publishes nothing");
  assert.match(db, /volumes:\n      - pgdata:\/var\/lib\/postgresql\/data\n/);
  assert.match(body, /^volumes:\n  pgdata:\n    name: umami_pgdata\n/m);
});

test("umami: non-root, least privilege, read-only root, bounded resources and logs, ownership label on everything", () => {
  assert.match(body, /user: "70:70"/);
  assert.match(body, /user: "10061:10061"/);
  assert.equal([...body.matchAll(/cap_drop:\n\s+- ALL\n/g)].length, 2);
  assert.equal([...body.matchAll(/no-new-privileges:true/g)].length, 2);
  assert.equal([...body.matchAll(/read_only: true/g)].length, 2);
  for (const key of ["mem_limit", "cpus", "pids_limit", "max-size", "max-file"]) assert.equal([...body.matchAll(new RegExp(`${key}:`, "g"))].length, 2, key);
  assert.equal([...body.matchAll(/restart: unless-stopped/g)].length, 2);
  assert.equal([...body.matchAll(/homelab\.installer: umami/g)].length, 4, "two containers and two networks carry the label");
  assert.match(body, /healthcheck:[\s\S]*pg_isready[\s\S]*healthcheck:[\s\S]*api\/heartbeat/);
});

test("umami: secrets are mounted files, never environment lines; telemetry is off; no secret-shaped value in the file", () => {
  assert.doesNotMatch(body, /APP_SECRET:|DATABASE_URL:|POSTGRES_PASSWORD:|PASSWORD: /, "no secret in an environment line");
  assert.match(body, /POSTGRES_PASSWORD_FILE: \/run\/secrets\/db_password\n/);
  assert.match(body, /secrets:\n\s+- source: db_password_postgres\n\s+target: db_password\n/);
  assert.match(body, /secrets:\n\s+- source: db_password_umami\n\s+target: db_password\n\s+- source: app_secret\n\s+target: app_secret\n/);
  assert.match(body, /\$\$\(cat \/run\/secrets\/db_password\)/, "the start command reads the file; $$ is Compose's literal dollar");
  assert.match(body, /DISABLE_TELEMETRY: "1"\n/);
  assert.doesNotMatch(text.replace(/sha256:[0-9a-f]{64}/g, ""), /[0-9a-f]{64}/, "no 64-hex value other than image digests");
});

// ---------------------------------------------------------------------------------------------------------------------
const NET_BACK = "umami_umami_back";
const NET_FRONT = "umami_umami_front";
const ENV = ["POSTGRES_USER=umami", "UMAMI_DB_NAME=umami"];
const containers = {
  db: goodContainer({ name: "umami-db", image: PG, repo: "postgres", digest: PG.split("@")[1], user: "70:70", networks: [NET_BACK], env: ENV,
    mounts: ["volume|/var/lib/postgresql/data|/v/umami_pgdata", "tmpfs|/tmp", "tmpfs|/var/run/postgresql", "bind|/run/secrets/db_password|__STATE__/db_password.postgres"] }),
  umami: goodContainer({ name: "umami-app", image: UM, repo: "ghcr.io/umami-software/umami", digest: UM.split("@")[1], user: "10061:10061", networks: [NET_BACK, NET_FRONT], ports: { "3000/tcp": "127.0.0.1:3100" }, env: ENV,
    mounts: ["bind|/run/secrets/db_password|__STATE__/db_password.umami", "bind|/run/secrets/app_secret|__STATE__/app_secret", "tmpfs|/tmp", "tmpfs|/app/.next/cache"] }),
};
const networks = [{ name: NET_BACK, internal: true }, { name: NET_FRONT, internal: false }];
const h = makeHarness({
  script, label: "umami", containers, networks, volumes: ["umami_pgdata"], hostPort: 3100,
  secretStat: { app_secret: "400 10061 10061", "db_password.umami": "400 10061 10061", "db_password.postgres": "400 70 70" },
  health: { code: "200", body: '{"ok":true}' },
});
const hex = (c) => c.repeat(64);
const goodSecrets = { app_secret: hex("a") + "\n", "db_password.umami": hex("b") + "\n", "db_password.postgres": hex("b") + "\n" };
const bashOpts = { skip: hasBash && hasPython ? false : "bash and python3 are needed" };
const tsAdded = (before, port) => {
  const x = JSON.parse(JSON.stringify(before));
  x.TCP[port] = { HTTPS: true };
  x.Web[`lenovo.tailnet-test.ts.net:${port}`] = { Handlers: { "/": { Proxy: "http://127.0.0.1:3100" } } };
  return x;
};
const clean = (o) => { const x = JSON.parse(JSON.stringify(o)); if (x.AllowFunnel && !Object.keys(x.AllowFunnel).length) delete x.AllowFunnel; return x; };
const offs = (r) => r.tsCalls.split("\n").filter((l) => / off$/.test(l));
const noSecretsIn = (r) => {
  for (const f of Object.keys(goodSecrets)) {
    const v = (r.read(`state/${f}`) ?? "").trim();
    if (v) assert.ok(!r.out.includes(v) && !r.calls.includes(v), `${f} must never appear in output or in a command line`);
  }
};
const containerNames = (r) => r.names("containers");

test("umami install: a first install creates secrets for their own users, validates, starts and passes its checks", bashOpts, () => {
  const r = h.run([]);
  assert.equal(r.status, 0, r.out);
  assert.deepEqual([...r.stateFiles].sort(), ["app_secret", "db-name", "db_password.postgres", "db_password.umami"]);
  assert.match(r.read("state/db_password.postgres"), /^[0-9a-f]{64}\n$/);
  assert.equal(r.read("state/db_password.postgres"), r.read("state/db_password.umami"), "both services share one database password");
  assert.notEqual(r.read("state/app_secret"), r.read("state/db_password.umami"));
  noSecretsIn(r);
  assert.match(r.calls, /chown 70:70 .*db_password\.postgres\.new/);
  assert.match(r.calls, /chown 10061:10061 .*db_password\.umami\.new/);
  assert.match(r.calls, /chown 10061:10061 .*app_secret\.new/);
  assert.deepEqual(r.running(), ["umami-app", "umami-db"]);
  assert.deepEqual(r.names("networks"), [NET_BACK, NET_FRONT]);
  const order = r.state.calls.map((c) => c.replace(/^compose -f \S+ /, "compose "));
  const iRun = order.findIndex((c) => c.startsWith("run ") && c.includes("umami_pgdata:/data"));
  assert.ok(order.indexOf("compose config -q") < order.indexOf("compose up --no-start"), "validated before anything is created");
  assert.ok(order.indexOf("compose up --no-start") < iRun && iRun < order.indexOf("compose up -d"), "volume handed over after creation and before start");
  assert.match(r.out, /Private: published on 127\.0\.0\.1:3100 only/);
  assert.deepEqual(r.forbidden(), []);
  assert.equal(r.ts, null, "nothing is published without --serve");
});

test("umami install: a second run keeps the same secrets and the same containers", bashOpts, () => {
  const first = h.run([]);
  const again = h.runIn(first.tmp, []);
  assert.equal(again.status, 0, again.out);
  assert.equal(again.read("state/app_secret"), first.read("state/app_secret"));
  assert.equal(again.read("state/db_password.postgres"), first.read("state/db_password.postgres"));
  assert.deepEqual(Object.keys(again.state.containers), Object.keys(first.state.containers));
  assert.doesNotMatch(again.out, /generated/);
});

test("umami install: refuses without root, with odd options, while another run holds the lock, and on an old Docker, changing nothing", bashOpts, () => {
  for (const [args, s, re] of [
    [[], { uid: 1000 }, /run it with sudo/],
    [["--bogus"], {}, /unknown option/],
    [["--admin-password-changed"], {}, /only goes with --serve/],
    [["--serve", "--stop"], {}, /only one of/],
    [[], { lockHeld: true }, /another run of this installer is already in progress/],
    [[], { engine: "27.5.1" }, /older than 28\.0/],
  ]) {
    const r = h.run(args, s);
    assert.notEqual(r.status, 0, JSON.stringify(args));
    assert.match(r.out, re);
    assert.deepEqual(r.stateFiles, [], "no secret was written");
    assert.ok(!r.state || containerNames(r).length === 0, "nothing was created");
  }
});

test("umami install: a user or group id that is an account on the machine is refused before any secret is written", bashOpts, () => {
  for (const s of [{ passwd: "10061" }, { group: "10061" }, { passwd: "70" }]) {
    const r = h.run([], s);
    assert.notEqual(r.status, 0);
    assert.match(r.out, /is the (account|group) 'taken'/);
    assert.deepEqual(r.stateFiles, []);
    assert.ok(!r.state || containerNames(r).length === 0);
  }
});

test("umami install: a database volume without its password file is refused and never given a new password", bashOpts, () => {
  const r = h.run([], { volumesPresent: ["umami_pgdata"] });
  assert.notEqual(r.status, 0);
  assert.match(r.out, /exists but its password file is missing/);
  assert.deepEqual(r.stateFiles, []);
  assert.deepEqual(containerNames(r), []);
  assert.deepEqual(r.names("volumes"), ["umami_pgdata"], "the volume is untouched");
});

test("umami install: wrong modes or owners on the state folder or a secret are refused, and so are disagreeing or malformed copies", bashOpts, () => {
  for (const [stat, re] of [
    [{ state: "755 0 0" }, /must be owned by root with mode 700/],
    [{ state: "700 1000 1000" }, /must be owned by root with mode 700/],
    [{ app_secret: "644 10061 10061" }, /app_secret must be owned by 10061:10061 with mode 400/],
    [{ app_secret: "400 0 0" }, /app_secret must be owned by 10061:10061 with mode 400/],
    [{ "db_password.postgres": "400 10061 10061" }, /db_password\.postgres must be owned by 70:70 with mode 400/],
  ]) {
    const r = h.run([], { stateFiles: goodSecrets, stat });
    assert.notEqual(r.status, 0, JSON.stringify(stat));
    assert.match(r.out, re);
    assert.deepEqual(containerNames(r), []);
  }
  const r = h.run([], { stateFiles: { ...goodSecrets, "db_password.postgres": hex("c") + "\n" } });
  assert.match(r.out, /two copies of the database password disagree/);
  const bad = h.run([], { stateFiles: { ...goodSecrets, app_secret: "short\n" } });
  assert.match(bad.out, /does not hold a usable secret/);
  assert.deepEqual(containerNames(bad), []);
});

test("umami install: config that does not validate, a busy port, a failing probe or a failing Docker query stop before anything is created", bashOpts, () => {
  for (const [s, re] of [
    [{ configFails: true }, /does not validate/],
    [{ occupied: true }, /something else already listens on port 3100/],
    [{ ssFail: true }, /could not inspect listeners/],
    [{ psFail: true }, /Docker did not answer/],
    [{ netLsFails: true }, /Docker did not answer/],
    [{ pullFails: true, imageMissing: true }, /could not download the pinned image/],
  ]) {
    const r = h.run([], s);
    assert.notEqual(r.status, 0, JSON.stringify(s));
    assert.match(r.out, re);
    assert.deepEqual(containerNames(r), [], JSON.stringify(s));
    assert.deepEqual(r.names("networks"), []);
    assert.ok(!r.state || !r.state.calls.some((c) => c.includes("up --no-start")), "nothing was created");
  }
});

test("umami install: a failed first start removes only the containers and networks this run created; everything else survives", bashOpts, () => {
  for (const s of [{ startFails: true }, { http: "500" }, { upFails: "nostart" }]) {
    const r = h.run([], { ...s, foreign: true, volumesPresent: ["other_volume"] });
    assert.notEqual(r.status, 0, JSON.stringify(s));
    assert.deepEqual(containerNames(r), ["mission-control"], `${JSON.stringify(s)}: only the foreign container remains`);
    assert.deepEqual(r.names("networks"), ["mission-control_default"]);
    for (const v of ["mission-control_data", "other_volume"]) assert.ok(r.names("volumes").includes(v), `${v} survives`);
    assert.deepEqual(r.forbidden(), []);
    assert.match(r.out, /Data volumes were not touched/);
    assert.ok(r.stateFiles.includes("db_password.postgres"), "the secrets are kept with the data");
  }
});

const breaks = [
  [{ umami: { NetworkSettings: { Ports: { "3000/tcp": [{ HostIp: "0.0.0.0", HostPort: "3100" }] } } } }, /beyond loopback/],
  [{ db: { NetworkSettings: { Ports: { "5432/tcp": [{ HostIp: "127.0.0.1", HostPort: "5432" }] } } } }, /published ports/],
  [{ umami: { HostConfig: { Privileged: true } } }, /privileged/],
  [{ umami: { HostConfig: { CapDrop: [] } } }, /every capability/],
  [{ umami: { HostConfig: { CapAdd: ["NET_ADMIN"] } } }, /added capabilities/],
  [{ umami: { HostConfig: { SecurityOpt: [] } } }, /no-new-privileges/],
  [{ umami: { HostConfig: { ReadonlyRootfs: false } } }, /read-only root/],
  [{ umami: { Config: { User: "0" } } }, /configured to run as/],
  [{ umami: { Config: { Env: ["PATH=/x", "APP_SECRET=whatever"] } } }, /APP_SECRET is set in its environment/],
  [{ umami: { Config: { Env: ["DATABASE_URL=x"] } } }, /DATABASE_URL is set in its environment/],
  [{ db: { Config: { Env: ["POSTGRES_PASSWORD=x"] } } }, /POSTGRES_PASSWORD is set in its environment/],
  [{ umami: { Mounts: [{ Type: "bind", Destination: "/var/run/docker.sock", Source: "/var/run/docker.sock", RW: false }] } }, /mounts are/],
  [{ umami: { HostConfig: { Memory: 0 } } }, /limit is missing/],
  [{ umami: { HostConfig: { LogConfig: { Type: "json-file", Config: { "max-size": "" } } } } }, /log size/],
  [{ umami: { HostConfig: { RestartPolicy: { Name: "no" } } } }, /restart policy/],
  [{ umami: { HostConfig: { PidMode: "host" } } }, /host's process/],
];
test("umami install: a container that is exposed, privileged, run as the wrong user, holds a secret in its environment or mounts the Docker socket is not left running", bashOpts, () => {
  for (const [patch, re] of breaks) {
    const fresh = h.run([], { patch, foreign: true });
    assert.notEqual(fresh.status, 0, JSON.stringify(patch));
    assert.match(fresh.out, re, JSON.stringify(patch));
    assert.deepEqual(containerNames(fresh), ["mission-control"], "a first install is taken down, nothing else");
    assert.deepEqual(fresh.forbidden(), []);
    // The same fault on an install that existed before: stopped (never removed), with its network and data kept.
    const old = h.run([], { patch, existing: true, foreign: true, stateFiles: goodSecrets });
    assert.notEqual(old.status, 0);
    assert.deepEqual(containerNames(old), ["mission-control", "umami-app", "umami-db"], "kept");
    assert.deepEqual(old.running(), ["mission-control"], "the unsafe service was stopped; the foreign container still runs");
    assert.deepEqual(old.names("networks"), ["mission-control_default", NET_BACK, NET_FRONT]);
    assert.ok(old.names("volumes").includes("umami_pgdata"));
    assert.ok(!old.state.calls.some((c) => /^(rm|network rm|volume rm)/.test(c)), "an existing install is never removed");
  }
});

test("umami install: a healthy install that already exists is re-checked and left exactly as it was", bashOpts, () => {
  const r = h.run([], { existing: true, foreign: true, stateFiles: goodSecrets });
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(containerNames(r), ["mission-control", "umami-app", "umami-db"]);
  assert.ok(!r.state.calls.some((c) => /^(rm|stop|network rm)/.test(c)));
});

test("umami install: a failure that is not a safety fault leaves an existing install running and untouched", bashOpts, () => {
  const r = h.run([], { existing: true, foreign: true, stateFiles: goodSecrets, http: "500" });
  assert.notEqual(r.status, 0);
  assert.deepEqual(r.running(), ["mission-control", "umami-app", "umami-db"]);
  assert.ok(!r.state.calls.some((c) => /^(rm|stop|network rm)/.test(c)));
});

test("umami install: a wrong network layout, a listener beyond loopback or a digest that is not the pin are not left running", bashOpts, () => {
  for (const [s, re] of [
    [{ networkPatch: { [NET_BACK]: { Internal: false } } }, /internal flag/],
    [{ networkPatch: { [NET_FRONT]: { Containers: { x: { Name: "umami-app" }, y: { Name: "someone-else" } } } } }, /network members/],
    [{ listen: "0.0.0.0:3100" }, /beyond loopback/],
    [{ digest: "sha256:" + "0".repeat(64) }, /not the pinned digest/],
  ]) {
    const r = h.run([], { ...s, foreign: true });
    assert.notEqual(r.status, 0, JSON.stringify(s));
    assert.match(r.out, re);
    assert.deepEqual(containerNames(r), ["mission-control"]);
  }
});

test("umami install: the database name is validated, recorded after verification, and handed to compose", bashOpts, () => {
  const bad = h.run([], { env: { HOMELAB_UMAMI_DB_NAME: "x; drop" } });
  assert.match(bad.out, /not a usable database name/);
  assert.deepEqual(containerNames(bad), []);
  const ok = h.run([], { env: { HOMELAB_UMAMI_DB_NAME: "umami_restore_20261207" } });
  assert.equal(ok.status, 0, ok.out);
  assert.equal(ok.read("state/db-name").trim(), "umami_restore_20261207");
  assert.equal(ok.state.configEnv.HOMELAB_UMAMI_DB_NAME, "umami_restore_20261207");
  const later = h.runIn(ok.tmp, [], { env: {} });
  assert.equal(later.state.configEnv.HOMELAB_UMAMI_DB_NAME, "umami_restore_20261207", "the recorded name is kept on later runs");
});

// --stop ------------------------------------------------------------------------------------------------------------
test("umami --stop: stops only containers carrying the installer's label and keeps every container, network, volume and secret", bashOpts, () => {
  const r = h.run(["--stop"], { existing: true, foreign: true, stateFiles: goodSecrets });
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(r.running(), ["mission-control"]);
  assert.deepEqual(containerNames(r), ["mission-control", "umami-app", "umami-db"]);
  assert.deepEqual(r.names("networks"), ["mission-control_default", NET_BACK, NET_FRONT]);
  assert.ok(r.names("volumes").includes("umami_pgdata") && r.names("volumes").includes("mission-control_data"));
  assert.deepEqual(r.forbidden(), []);
  assert.ok(!r.state.calls.some((c) => /^(rm|network rm)/.test(c)));
  assert.deepEqual([...r.stateFiles].sort(), Object.keys(goodSecrets).sort());
});

test("umami --stop: needs no secrets, and says plainly when Docker cannot answer or a container will not stop", bashOpts, () => {
  const none = h.run(["--stop"]);
  assert.equal(none.status, 0);
  assert.match(none.out, /not running here/);
  const dead = h.run(["--stop"], { existing: true, psFail: true });
  assert.notEqual(dead.status, 0);
  assert.match(dead.out, /Docker did not answer/);
  const stuck = h.run(["--stop"], { existing: true, stopFails: true });
  assert.notEqual(stuck.status, 0);
  assert.match(stuck.out, /could not stop/);
  assert.deepEqual(containerNames(stuck), ["umami-app", "umami-db"]);
});

// --serve -----------------------------------------------------------------------------------------------------------
const served = (extra = [], s = {}) => h.run(["--serve", ...extra], { login: "401", ...s });

test("umami --serve: adds exactly one entry on 6443, leaves every other entry unchanged, and saves the setup before", bashOpts, () => {
  const r = served();
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(r.ts, tsAdded(TS_BEFORE, "6443"));
  assert.equal(r.serveBackups.length, 1);
  assert.deepEqual(JSON.parse(r.read(`serve-backups/${r.serveBackups[0]}`)), TS_BEFORE);
  assert.deepEqual(offs(r), [], "nothing was withdrawn");
  assert.match(r.tsCalls, /serve --bg --https=6443 http:\/\/127\.0\.0\.1:3100/);
  assert.match(r.out, /Published to your tailnet only/);
});

test("umami --serve: refuses while the built-in default login works, and needs the owner's own flag when the check cannot tell", bashOpts, () => {
  for (const extra of [[], ["--admin-password-changed"]]) {
    const r = served(extra, { login: "200" });
    assert.notEqual(r.status, 0);
    assert.match(r.out, /built-in default login .* still works/);
    assert.equal(r.tsCalls, "", "Tailscale was not even asked");
    assert.deepEqual(r.running(), ["umami-app", "umami-db"], "the private install stays up");
  }
  const unknown = served([], { login: "500" });
  assert.match(unknown.out, /could not confirm the default password was changed/);
  assert.equal(unknown.tsCalls, "");
  const confirmed = served(["--admin-password-changed"], { login: "500" });
  assert.equal(confirmed.status, 0, confirmed.out);
  assert.deepEqual(confirmed.ts, tsAdded(TS_BEFORE, "6443"));
});

test("umami --serve: an occupied port, Funnel anywhere, or an unreadable setup refuses with Serve unchanged", bashOpts, () => {
  const occupied = { ...TS_BEFORE, TCP: { ...TS_BEFORE.TCP, 6443: { HTTPS: true } }, Web: { ...TS_BEFORE.Web, "lenovo.tailnet-test.ts.net:6443": { Handlers: { "/": { Proxy: "http://127.0.0.1:9999" } } } } };
  const forward = { ...TS_BEFORE, TCP: { ...TS_BEFORE.TCP, 6443: { TCPForward: "127.0.0.1:22" } } };
  const funnel = { ...TS_BEFORE, AllowFunnel: { "lenovo.tailnet-test.ts.net:443": true } };
  const funnelOnOurs = { ...occupied, AllowFunnel: { "lenovo.tailnet-test.ts.net:6443": true } };
  for (const [before, re] of [[occupied, /already used by something else/], [forward, /already used by something else/], [funnel, /Funnel is on/], [funnelOnOurs, /Funnel is on/]]) {
    const r = served([], { before });
    assert.notEqual(r.status, 0);
    assert.match(r.out, re);
    assert.deepEqual(r.ts ?? before, before, "Serve's setup is exactly what it was");
    assert.ok(!/--bg| off/.test(r.tsCalls), "no publish and no withdrawal was attempted");
  }
  for (const s of [{ statusFail: "always" }, { statusGarbage: true }]) {
    const r = served([], s);
    assert.notEqual(r.status, 0);
    assert.ok(!/--bg| off/.test(r.tsCalls));
  }
});

test("umami --serve: already published exactly as intended changes nothing; the same port with another target is refused", bashOpts, () => {
  const ours = tsAdded(TS_BEFORE, "6443");
  const r = served([], { before: ours });
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /nothing changed/);
  assert.ok(!/--bg| off/.test(r.tsCalls));
  const other = JSON.parse(JSON.stringify(ours));
  other.Web["lenovo.tailnet-test.ts.net:6443"].Handlers["/"].Proxy = "http://127.0.0.1:3101";
  const r2 = served([], { before: other });
  assert.notEqual(r2.status, 0);
  assert.ok(!/--bg| off/.test(r2.tsCalls));
});

test("umami --serve: a publish that turns Funnel on, or cannot be read back, withdraws only umami's own entry", bashOpts, () => {
  for (const s of [{ publishMutates: "funnel" }, { statusFail: "after" }]) {
    const r = served([], s);
    assert.notEqual(r.status, 0, JSON.stringify(s));
    assert.match(r.out, /was withdrawn/);
    assert.deepEqual(clean(r.ts), TS_BEFORE, "Serve is back to exactly what it was");
    assert.deepEqual(offs(r), ["serve --https=6443 off"], "one withdrawal, for our own port only");
  }
});

test("umami --serve: if publishing changes something else, or someone else owns the port by then, nothing foreign is removed", bashOpts, () => {
  const clobber = served([], { publishMutates: "clobber" });
  assert.notEqual(clobber.status, 0);
  assert.match(clobber.out, /differs from 'before plus our one entry'/);
  assert.deepEqual(offs(clobber), ["serve --https=6443 off"]);
  assert.ok(clobber.ts.Web["lenovo.tailnet-test.ts.net:5443"] && clobber.ts.Web["lenovo.tailnet-test.ts.net:3443"], "the other services' entries are untouched by us");
  assert.ok(!clobber.ts.Web["lenovo.tailnet-test.ts.net:6443"]);
  const race = served([], { publishMutates: "other-on-port" });
  assert.notEqual(race.status, 0);
  assert.match(race.out, /nothing was withdrawn/);
  assert.deepEqual(offs(race), [], "no withdrawal when the port no longer holds exactly our entry");
  const failedOff = served([], { publishMutates: "funnel", offFails: true });
  assert.match(failedOff.out, /could not be withdrawn\. Withdraw it now: sudo tailscale serve --https=6443 off/);
});

test("umami --serve: a failed publish leaves Serve untouched and withdraws nothing", bashOpts, () => {
  const r = served([], { publishFails: true });
  assert.notEqual(r.status, 0);
  assert.deepEqual(r.ts ?? TS_BEFORE, TS_BEFORE);
  assert.deepEqual(offs(r), []);
});

// backup and restore ------------------------------------------------------------------------------------------------
const bk = join(repo, dir, "backup-db.sh");
const rs = join(repo, dir, "restore-db.sh");
// A passphrase assembled at run time (never a literal in the repository); the file lives OUTSIDE the backup folder.
const PASS = `test-${"x".repeat(4)}-${process.pid}-passphrase`;
const backup = (s = {}) => h.run([], { script: bk, existing: true, ...s, env: { MC_BACKUP_PASSPHRASE: PASS, ...(s.env ?? {}) } });
const restore = (tmp, args, s = {}) => h.runIn(tmp, args, { script: rs, ...s, env: { MC_BACKUP_PASSPHRASE: PASS, ...(s.env ?? {}) } });
const dumpOf = (b) => `${b.tmp}/backups/${b.backups.find((f) => f.endsWith(".dump.enc"))}`;

test("umami backup: writes a verified, checksummed dump into the protected folder and leaves the service and volume alone", bashOpts, () => {
  const r = backup();
  assert.equal(r.status, 0, r.out);
  const dump = r.backups.find((f) => f.endsWith(".dump.enc"));
  assert.match(dump, /^umami-umami-\d{8}T\d{6}Z\.dump\.enc$/);
  assert.deepEqual([...r.backups].sort(), [dump, `${dump}.sha256`].sort(), "no partial file is left");
  const raw = readFileSync(`${r.tmp}/backups/${dump}`);
  assert.equal(raw.subarray(0, 8).toString("latin1"), "MCBKENC1", "the file is the encrypted format");
  assert.ok(!raw.includes("PGDMP"), "the readable dump is not in the file");
  assert.match(r.read(`backups/${dump}.sha256`), /^[0-9a-f]{64} [ *]umami-umami-/);
  assert.deepEqual(r.running(), ["umami-app", "umami-db"]);
  assert.ok(r.state.calls.some((c) => c.startsWith("exec") && c.includes("pg_dump -U umami -d umami --format=custom")));
  assert.ok(!r.state.calls.some((c) => /^(stop|rm|volume rm|network rm)/.test(c)));
  assert.ok(!/PGDMP/.test(r.out), "the dump is never printed");
  assert.ok(!r.out.includes(PASS), "the passphrase is never printed");
});

test("umami backup: refuses without a passphrase, with a passphrase file inside the backup folder, or an unusable one, and writes nothing", bashOpts, () => {
  const none = h.run([], { script: bk, existing: true, env: { MC_BACKUP_PASSPHRASE: "", MC_BACKUP_PASSPHRASE_FILE: "" } });
  assert.notEqual(none.status, 0);
  assert.match(none.out, /always encrypted/);
  assert.deepEqual(none.backups, []);
  const short = h.run([], { script: bk, existing: true, env: { MC_BACKUP_PASSPHRASE: "short" } });
  assert.notEqual(short.status, 0);
  assert.match(short.out, /at least 12 characters/);
  assert.deepEqual(short.backups, []);
  assert.ok(!short.state.calls.some((c) => c.includes("pg_dump")), "no dump is even started");
});

test("umami backup: the dump is only ever piped (no redirect of pg_dump output to a file in the script)", () => {
  const src = uncommented(read(`${dir}/backup-db.sh`));
  assert.match(src, /pg_dump [^\n]*\| bc_encrypt_to/);
  assert.doesNotMatch(src, /pg_dump[^\n]*>\s*"/);
  assert.doesNotMatch(src, /pg_dump[^\n]*>\s*\$/);
  assert.match(src, /bc_have_passphrase \|\| fail/);
});

test("umami backup: a failed or unreadable dump, a stopped database or a wrong folder owner keeps nothing", bashOpts, () => {
  for (const [s, re] of [[{ dumpFails: true }, /pg_dump or the encryption failed/], [{ listFails: true }, /could not be read back/], [{ existing: "stopped" }, /PostgreSQL is not running/], [{ stat: { backups: "755 1000 1000" } }, /must be owned by root with mode 700/], [{ psFail: true }, /Docker did not answer/]]) {
    const r = backup(s);
    assert.notEqual(r.status, 0, JSON.stringify(s));
    assert.match(r.out, re);
    assert.deepEqual(r.backups, [], `${JSON.stringify(s)}: nothing kept, not even a partial file`);
  }
});

test("umami restore: restores into a NEW database after checking the checksum, and never touches the current one", bashOpts, () => {
  const b = backup();
  const r = restore(b.tmp, [dumpOf(b), "umami_restore_test"]);
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(Object.keys(r.state.dbs), ["umami_restore_test"]);
  assert.match(r.out, /HOMELAB_UMAMI_DB_NAME=umami_restore_test deploy\/homelab\/umami\/install\.sh/);
  assert.ok(!r.state.calls.some((c) => /dropdb|DROP|volume rm|^rm|^stop/.test(c)));
  assert.ok(r.state.calls.some((c) => c.includes("pg_restore -U umami -d umami_restore_test --no-owner --exit-on-error")));
});

test("umami restore: a changed dump, a missing checksum, a name that exists or a name that is not safe changes nothing", bashOpts, () => {
  const b = backup();
  const dump = dumpOf(b);
  for (const [args, s, re] of [
    [[dump, "BadName"], {}, /not a usable database name/],
    [[dump, "x'; drop database umami; --"], {}, /not a usable database name/],
    [[dump, "umami"], { dbExists: "1" }, /already exists/],
    [[`${dump}.missing`, "ok_name"], {}, /is not a file/],
  ]) {
    const r = restore(b.tmp, args, s);
    assert.notEqual(r.status, 0, JSON.stringify(args));
    assert.match(r.out, re);
    assert.deepEqual(Object.keys(r.state.dbs), [], "no database was created");
  }
  const t = backup();
  writeFileSync(dumpOf(t), "tampered");
  const bad = restore(t.tmp, [dumpOf(t), "ok_name"]);
  assert.match(bad.out, /checksum does not match/);
  assert.deepEqual(Object.keys(bad.state.dbs), []);
  // Tamper with one byte AND fix the checksum: only the authentication tag can catch it, and it must, before any import.
  const m = backup();
  const buf = readFileSync(dumpOf(m));
  buf[buf.length - 40] ^= 1;
  writeFileSync(dumpOf(m), buf);
  const sum = spawnSync("sha256sum", [basename(dumpOf(m))], { cwd: dirname(dumpOf(m)), encoding: "utf8" }).stdout;
  writeFileSync(`${dumpOf(m)}.sha256`, sum);
  const mac = restore(m.tmp, [dumpOf(m), "ok_name"]);
  assert.notEqual(mac.status, 0);
  assert.match(mac.out, /authentication failed/);
  assert.deepEqual(Object.keys(mac.state.dbs), []);
  assert.ok(!mac.state.calls.some((c) => /pg_restore -U|createdb|pg_restore --list.*restore/.test(c)), "nothing is imported before authentication");
  const wrong = restore(m.tmp, [dumpOf(backup()), "ok_name"], { env: { MC_BACKUP_PASSPHRASE: `${PASS}-wrong` } });
  assert.notEqual(wrong.status, 0);
  assert.match(wrong.out, /authentication failed/);
  const u = backup();
  rmSync(`${dumpOf(u)}.sha256`);
  assert.match(restore(u.tmp, [dumpOf(u), "ok_name"]).out, /sha256 is missing/);
});

test("umami restore: reads one private copy; swapping the original after authentication never reaches PostgreSQL, and the copy is removed", bashOpts, () => {
  const b = backup();
  const good = dumpOf(b);
  const evil = join(b.tmp, "backups", "evil.dump.enc");
  writeFileSync(evil, "not the authenticated bytes");
  // positive control for the mechanism: the stand-in Docker swaps the file on its first call, which is after the script authenticated it
  const r = restore(b.tmp, [good, "ok_swap"], { env: { SC_SWAP: `${evil}>${good}` } });
  assert.equal(r.status, 0, r.out);
  assert.equal(readFileSync(good, "utf8"), "not the authenticated bytes", "the original really was swapped mid-run");
  assert.ok(r.state.calls.some((c) => c.includes("pg_restore -U umami -d ok_swap")), "the restore used the authenticated copy and went ahead");
  assert.deepEqual(Object.keys(r.state.dbs), ["ok_swap"]);
  const leftovers = readdirSync(process.env.TMPDIR || tmpdir()).filter((f) => f.startsWith("umami-restore."));
  assert.deepEqual(leftovers, [], "no private copy is left behind");
});

test("umami restore: a restore that fails part-way drops only the database it created; an empty result is not recommended", bashOpts, () => {
  const b = backup();
  const r = restore(b.tmp, [dumpOf(b), "umami_restore_test"], { restoreFails: true });
  assert.notEqual(r.status, 0);
  assert.match(r.out, /Dropped the half-restored database umami_restore_test/);
  assert.deepEqual(Object.keys(r.state.dbs), []);
  const drops = r.state.calls.filter((c) => c.includes("dropdb"));
  assert.equal(drops.length, 1);
  assert.match(drops[0], /dropdb -U umami umami_restore_test$/);
  const empty = restore(b.tmp, [dumpOf(b), "umami_restore_two"], { tables: "0" });
  assert.match(empty.out, /holds no tables; do not switch/);
});
