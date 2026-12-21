// Checks Stirling PDF's homelab files keep the private-by-default rules, and runs its install script against stand-in
// commands (no Docker, no root, nothing installed). The stand-ins keep real state (containers, networks, volumes with
// labels; Tailscale Serve's JSON), so these tests check which resources SURVIVE a failure. They cannot prove Linux file
// permissions, the image's start script or a real Stirling; README.md lists what is NOT MEASURED until the owner runs it.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { goodContainer, hasBash, hasPython, makeHarness, repo } from "./homelab-svc-harness.mjs";
import { registerCommon } from "./homelab-svc-common.mjs";

const dir = "deploy/homelab/stirling-pdf";
const read = (f) => readFileSync(join(repo, f), "utf8").replace(/\r\n/g, "\n");
const uncommented = (t) => t.split("\n").filter((l) => !l.trimStart().startsWith("#")).map((l) => l.replace(/\s+#.*$/, "")).join("\n");
const text = read(`${dir}/compose.yml`);
const body = uncommented(text);
const IMG = text.match(/stirlingtools\/stirling-pdf:[^ ]+@sha256:[0-9a-f]{64}/)[0];

test("stirling: official image pinned by version and digest, never a moving tag", () => {
  assert.match(body, /image: stirlingtools\/stirling-pdf:\d+\.\d+\.\d+-ultra-lite@sha256:[0-9a-f]{64}\n/);
  assert.doesNotMatch(body, /:latest|:stable|:alpha|:fat|-fat/);
});

test("stirling: its own network, one loopback port, no Docker socket and nothing from the host", () => {
  assert.doesNotMatch(body, /network_mode|privileged|devices:|docker\.sock|type: bind|- \.\//);
  assert.match(body, /ports:\n      - "127\.0\.0\.1:8081:8080"\n/);
  assert.doesNotMatch(body, /0\.0\.0\.0:|"8081:8080"|- "?::/);
  assert.match(body, /^networks:\n  stirling-pdf:\n    name: stirling-pdf_stirling-pdf\n    enable_ipv6: false\n/m);
  assert.match(body, /volumes:\n      - configs:\/configs\n/);
  assert.match(body, /^volumes:\n  configs:\n    name: stirling-pdf_configs\n/m);
});

test("stirling: runs unprivileged after the start script, with exactly five capabilities given back and no more", () => {
  assert.match(body, /cap_drop:\n\s+- ALL\n/);
  assert.match(body, /cap_add:\n      - CHOWN\n      - FOWNER\n      - DAC_READ_SEARCH\n      - SETUID\n      - SETGID\n    security_opt:/);
  assert.match(body, /no-new-privileges:true/);
  assert.match(body, /PUID: "10063"\n\s+PGID: "10063"\n/);
  assert.doesNotMatch(body, /read_only:/, "the root filesystem is not read-only: the start script writes into /usr/local/bin (README.md explains)");
  for (const key of ["mem_limit", "cpus", "pids_limit", "max-size", "max-file"]) assert.match(body, new RegExp(`${key}:`), key);
  assert.match(body, /restart: unless-stopped\n/);
  assert.equal([...body.matchAll(/homelab\.installer: stirling-pdf/g)].length, 2);
});

test("stirling: analytics and metrics are off, and every folder that holds an upload is a size-bounded memory folder", () => {
  for (const [k, v] of Object.entries({ SYSTEM_ENABLEANALYTICS: "false", METRICS_ENABLED: "false", DISABLE_ADDITIONAL_FEATURES: "true", SECURITY_ENABLELOGIN: "false" })) {
    assert.match(body, new RegExp(`\\n      ${k}: "${v}"\\n`), k);
  }
  for (const p of ["/tmp", "/storage", "/pipeline", "/customFiles", "/logs", "/home/stirlingpdfuser", "/configs/heap_dumps"]) {
    assert.match(body, new RegExp(`      - ${p.replaceAll("/", "\\/")}:size=\\d+m`), `${p} is memory-backed and bounded`);
  }
  assert.doesNotMatch(text.replace(/sha256:[0-9a-f]{64}/g, ""), /[0-9a-f]{64}/);
  assert.doesNotMatch(body, /SECRET|PASSWORD|TOKEN|KEY/i, "it holds no secret at all");
});

// ---------------------------------------------------------------------------------------------------------------------
const NET = "stirling-pdf_stirling-pdf";
const CAPS = ["CHOWN", "DAC_READ_SEARCH", "FOWNER", "SETGID", "SETUID"];
const MOUNTS = ["volume|/configs|/v/stirling-pdf_configs", "tmpfs|/tmp", "tmpfs|/storage", "tmpfs|/pipeline", "tmpfs|/customFiles", "tmpfs|/logs", "tmpfs|/home/stirlingpdfuser", "tmpfs|/configs/heap_dumps"];
const containers = {
  "stirling-pdf": goodContainer({ name: "stirling-pdf", image: IMG, repo: "stirlingtools/stirling-pdf", digest: IMG.split("@")[1], user: "", networks: [NET], ports: { "8080/tcp": "127.0.0.1:8081" },
    mounts: MOUNTS, readonly: false, capAdd: CAPS, env: ["PUID=10063", "PGID=10063"] }),
};
const h = makeHarness({
  script: join(repo, dir, "install.sh"), label: "stirling-pdf", containers, networks: [{ name: NET, internal: false }], volumes: ["stirling-pdf_configs"], hostPort: 8081,
  health: { code: "200", body: '{"status":"UP"}' },
});
const GOOD_TOP = "PID UID COMMAND\n101 0 tini -- /scripts/init-without-ocr.sh\n102 0 bash /scripts/init-without-ocr.sh\n103 10063 java -Dfile.encoding=UTF-8 -Djava.io.tmpdir=/tmp/stirling-pdf -jar /app.jar";
const baseOpts = { top: GOOD_TOP };
const bashOpts = { skip: hasBash && hasPython ? false : "bash and python3 are needed" };
const run = (args, s = {}) => h.run(args, { ...baseOpts, ...s });

test("stirling install: a first install starts, passes every check, proves Java runs as 10063, and keeps no secret anywhere", bashOpts, () => {
  const r = run([]);
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(r.running(), ["stirling-pdf"]);
  assert.deepEqual(r.names("networks"), [NET]);
  assert.ok(r.names("volumes").includes("stirling-pdf_configs"));
  assert.deepEqual(r.stateFiles, [], "no state, no secret, no account");
  assert.match(r.out, /Java process runs as the unprivileged id 10063/);
  assert.match(r.out, /Private: published on 127\.0\.0\.1:8081 only/);
  assert.equal(r.ts, null, "nothing is published without --serve");
  assert.deepEqual(r.forbidden(), []);
  const order = r.state.calls.map((c) => c.replace(/^compose -f \S+ /, "compose "));
  assert.ok(order.indexOf("compose config -q") < order.indexOf("compose up --no-start"));
});

test("stirling install: a Java process running as root, no Java at all, an unreadable process list, or an account on id 10063 is not left running", bashOpts, () => {
  for (const [s, re] of [
    [{ top: "PID UID COMMAND\n103 0 java -jar /app.jar" }, /does not run as the unprivileged id 10063/],
    [{ top: "PID UID COMMAND\n103 10063 java -jar /app.jar\n104 0 java -jar /x.jar" }, /does not run as the unprivileged id 10063/],
    [{ top: "PID UID COMMAND\n102 0 bash /scripts/init-without-ocr.sh" }, /no Java process found/],
    [{ topFails: true }, /could not list the processes/],
  ]) {
    const fresh = run([], { ...s, foreign: true });
    assert.notEqual(fresh.status, 0, JSON.stringify(s));
    assert.match(fresh.out, re);
    assert.deepEqual(fresh.names("containers"), ["mission-control"]);
    assert.ok(fresh.names("volumes").includes("stirling-pdf_configs"), "the settings volume is kept");
    const old = run([], { ...s, existing: true, foreign: true });
    assert.deepEqual(old.names("containers"), ["mission-control", "stirling-pdf"]);
    assert.deepEqual(old.running(), ["mission-control"]);
  }
  for (const s of [{ passwd: "10063" }, { group: "10063" }]) {
    const r = run([], s);
    assert.notEqual(r.status, 0);
    assert.match(r.out, /is the (account|group) 'taken'/);
    assert.deepEqual(r.names("containers"), []);
  }
});

const breaks = [
  [{ "stirling-pdf": { NetworkSettings: { Ports: { "8080/tcp": [{ HostIp: "0.0.0.0", HostPort: "8081" }] } } } }, /beyond loopback/],
  [{ "stirling-pdf": { HostConfig: { Privileged: true } } }, /privileged/],
  [{ "stirling-pdf": { HostConfig: { CapDrop: [] } } }, /every capability/],
  [{ "stirling-pdf": { HostConfig: { CapAdd: [...CAPS, "SYS_ADMIN"] } } }, /added capabilities/],
  [{ "stirling-pdf": { HostConfig: { CapAdd: CAPS.slice(1) } } }, /added capabilities/],
  [{ "stirling-pdf": { HostConfig: { SecurityOpt: [] } } }, /no-new-privileges/],
  [{ "stirling-pdf": { HostConfig: { Devices: [{ PathOnHost: "/dev/sda" }] } } }, /devices/],
  [{ "stirling-pdf": { Mounts: [{ Type: "bind", Destination: "/var/run/docker.sock", Source: "/var/run/docker.sock", RW: false }] } }, /mounts are/],
  [{ "stirling-pdf": { Mounts: [...MOUNTS.filter((m) => !m.startsWith("tmpfs|")).map((m) => ({ Type: m.split("|")[0], Destination: m.split("|")[1], Source: "", RW: true })), { Type: "bind", Destination: "/etc/passwd", Source: "/etc/passwd", RW: false }] } }, /mounts are/],
  [{ "stirling-pdf": { HostConfig: { PidMode: "host" } } }, /host's process/],
  [{ "stirling-pdf": { HostConfig: { Memory: 0 } } }, /limit is missing/],
  [{ "stirling-pdf": { HostConfig: { LogConfig: { Type: "json-file", Config: { "max-size": "" } } } } }, /log size/],
  [{ "stirling-pdf": { HostConfig: { RestartPolicy: { Name: "no" } } } }, /restart policy/],
];
registerCommon({ h, svc: "stirling-pdf", serve: 9443, hostPort: 8081, containers: ["stirling-pdf"], networkNames: [NET], volumes: ["stirling-pdf_configs"], breaks, baseOpts });
