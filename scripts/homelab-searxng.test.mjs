// Checks SearXNG's homelab files keep the private-by-default rules, and runs its install script against stand-in
// commands (no Docker, no root, nothing installed). The stand-ins keep real state (containers, networks, volumes with
// labels; Tailscale Serve's JSON), so these tests check which resources SURVIVE a failure. They cannot prove Linux file
// permissions or a real SearXNG; install.sh checks the real modes itself, and README.md lists what is NOT MEASURED.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { goodContainer, hasBash, hasPython, makeHarness, repo } from "./homelab-svc-harness.mjs";
import { registerCommon } from "./homelab-svc-common.mjs";

const dir = "deploy/homelab/searxng";
const read = (f) => readFileSync(join(repo, f), "utf8").replace(/\r\n/g, "\n");
const uncommented = (t) => t.split("\n").filter((l) => !l.trimStart().startsWith("#")).map((l) => l.replace(/\s+#.*$/, "")).join("\n");
const text = read(`${dir}/compose.yml`);
const body = uncommented(text);
const template = read(`${dir}/settings.yml.template`);
const IMG = text.match(/searxng\/searxng:[^ ]+@sha256:[0-9a-f]{64}/)[0];

test("searxng: official image pinned by version and digest, never a moving tag", () => {
  assert.match(body, /image: searxng\/searxng:\d{4}\.\d+\.\d+-[0-9a-f]+@sha256:[0-9a-f]{64}\n/);
  assert.doesNotMatch(body, /:latest|:stable|:next/);
});

test("searxng: its own network, one loopback port, no Docker socket, only the settings file from the host, no cache container", () => {
  assert.doesNotMatch(body, /network_mode|privileged|cap_add|devices:|docker\.sock|type: bind|valkey|redis/i);
  assert.match(body, /ports:\n      - "127\.0\.0\.1:8888:8080"\n/);
  assert.doesNotMatch(body, /0\.0\.0\.0:|"8888:8080"|- "?::/);
  assert.match(body, /^networks:\n  searxng:\n    name: searxng_searxng\n    enable_ipv6: false\n/m);
  assert.equal([...body.matchAll(/^\s+ports:/gm)].length, 1);
  assert.match(body, /secrets:\n\s+- source: settings\n\s+target: \/etc\/searxng\/settings\.yml\n/);
  assert.doesNotMatch(body, /\n    volumes:/, "no volume and no bind mount: nothing to keep");
});

test("searxng: non-root, least privilege, read-only root, bounded resources and logs, labelled", () => {
  assert.match(body, /user: "10062:10062"/);
  assert.match(body, /cap_drop:\n\s+- ALL\n/);
  assert.match(body, /no-new-privileges:true/);
  assert.match(body, /read_only: true/);
  for (const key of ["mem_limit", "cpus", "pids_limit", "max-size", "max-file"]) assert.match(body, new RegExp(`${key}:`), key);
  assert.match(body, /restart: unless-stopped\n/);
  assert.equal([...body.matchAll(/homelab\.installer: searxng/g)].length, 2, "the container and the network carry the label");
  assert.match(body, /tmpfs:\n      - \/tmp:size=\d+m/);
  assert.match(body, /\/var\/cache\/searxng:size=\d+m,uid=10062,gid=10062/);
  assert.match(body, /- \/etc\/searxng:size=1m,uid=10062,gid=10062,mode=0700\n/, "covers the image's own volume, so none is created");
});

test("searxng: the secret key is not in the compose file or any environment line; settings keep the limiter and public features off", () => {
  assert.doesNotMatch(body, /SEARXNG_SECRET|SECRET_KEY|secret_key/i);
  assert.doesNotMatch(text.replace(/sha256:[0-9a-f]{64}/g, ""), /[0-9a-f]{64}/);
  assert.match(template, /^  limiter: false$/m);
  assert.match(template, /^  public_instance: false$/m);
  assert.match(template, /^  image_proxy: true$/m);
  assert.match(template, /^  enable_metrics: false$/m);
  assert.match(template, /^  autocomplete: ""$/m);
  assert.match(template, /formats:\n    - html\n/, "only HTML results; the JSON API is off");
  assert.match(template, /^valkey:\n  url: false$/m);
  assert.match(template, /secret_key: "__SECRET_KEY__"/);
  assert.doesNotMatch(template, /[0-9a-f]{64}/, "no key in the repository");
});

// ---------------------------------------------------------------------------------------------------------------------
const NET = "searxng_searxng";
const containers = {
  searxng: goodContainer({ name: "searxng", image: IMG, repo: "searxng/searxng", digest: IMG.split("@")[1], user: "10062:10062", networks: [NET], ports: { "8080/tcp": "127.0.0.1:8888" },
    mounts: ["bind|/etc/searxng/settings.yml|__STATE__/settings.yml", "tmpfs|/tmp", "tmpfs|/etc/searxng", "tmpfs|/var/cache/searxng"], env: ["TZ=Europe/London"] }),
};
const h = makeHarness({
  script: join(repo, dir, "install.sh"), label: "searxng", containers, networks: [{ name: NET, internal: false }], hostPort: 8888,
  secretStat: { "settings.yml": "400 10062 10062" }, health: { code: "200", body: "OK" }, tailnetKey: "HOMELAB_SEARXNG_TAILNET_HOST",
});
const bashOpts = { skip: hasBash && hasPython ? false : "bash and python3 are needed" };
const HOST = "lenovo.tailnet-test.ts.net";
const KEY = "d".repeat(64);
const existing = { "settings.yml": `use_default_settings: true\nserver:\n  secret_key: "${KEY}"\n  base_url: "https://${HOST}:7443/"\n  limiter: false\n  public_instance: false\n` };

test("searxng install: a first install writes the key into the settings file for its own user, never printing or passing it", bashOpts, () => {
  const r = h.run([]);
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(r.stateFiles, ["settings.yml"]);
  const file = r.read("state/settings.yml");
  const key = file.match(/secret_key: "([0-9a-f]{64})"/)?.[1];
  assert.ok(key, "a 256-bit key was written");
  assert.match(file, new RegExp(`base_url: "https://${HOST.replaceAll(".", "\\.")}:7443/"`));
  assert.doesNotMatch(file, /__SECRET_KEY__|__BASE_URL__/, "no placeholder left");
  assert.match(file, /^  limiter: false$/m);
  assert.ok(!r.out.includes(key) && !r.calls.includes(key), "the key is never printed or passed as an argument");
  assert.match(r.calls, /chown 10062:10062 .*settings\.yml\.new/);
  assert.deepEqual(r.running(), ["searxng"]);
  assert.deepEqual(r.names("networks"), [NET]);
  assert.deepEqual(r.names("volumes"), [], "no volume is created");
  assert.equal(r.ts, null, "nothing is published without --serve");
  assert.deepEqual(r.forbidden(), []);
  const order = r.state.calls.map((c) => c.replace(/^compose -f \S+ /, "compose "));
  assert.ok(order.indexOf("compose config -q") < order.indexOf("compose up --no-start"), "validated before anything is created");
});

test("searxng install: a second run keeps the key; a new tailnet name rewrites the file with the same key; a missing or wrong name is refused", bashOpts, () => {
  const first = h.run([]);
  const key = first.read("state/settings.yml").match(/secret_key: "([0-9a-f]{64})"/)[1];
  const again = h.runIn(first.tmp, [], { host: "" });
  assert.equal(again.status, 0, again.out);
  assert.equal(again.read("state/settings.yml").match(/secret_key: "([0-9a-f]{64})"/)[1], key, "the remembered name and the same key");
  const moved = h.runIn(first.tmp, [], { host: "other.tailnet-test.ts.net" });
  assert.equal(moved.status, 0, moved.out);
  assert.equal(moved.read("state/settings.yml").match(/secret_key: "([0-9a-f]{64})"/)[1], key);
  assert.match(moved.read("state/settings.yml"), /other\.tailnet-test\.ts\.net:7443/);
  for (const [host, re] of [["", /say the Lenovo's tailnet name/], ["example.com", /not a tailnet name/], ["a.b.ts.net:443/x", /not a tailnet name/]]) {
    const bad = h.run([], { host });
    assert.notEqual(bad.status, 0);
    assert.match(bad.out, re);
    assert.deepEqual(bad.stateFiles, []);
    assert.deepEqual(bad.names("containers"), []);
  }
});

test("searxng install: a state folder or settings file with the wrong owner or mode, a bad key, or an account on id 10062 is refused", bashOpts, () => {
  for (const [s, re] of [
    [{ stateFiles: existing, stat: { state: "755 0 0" } }, /must be owned by root with mode 700/],
    [{ stateFiles: existing, stat: { "settings.yml": "644 10062 10062" } }, /must be owned by 10062:10062 with mode 400/],
    [{ stateFiles: existing, stat: { "settings.yml": "400 0 0" } }, /must be owned by 10062:10062 with mode 400/],
    [{ stateFiles: { "settings.yml": 'server:\n  secret_key: "ultrasecretkey"\n' } }, /holds no usable secret key/],
    [{ passwd: "10062" }, /is the account 'taken'/],
    [{ group: "10062" }, /is the group 'taken'/],
  ]) {
    const r = h.run([], s);
    assert.notEqual(r.status, 0, JSON.stringify(s));
    assert.match(r.out, re);
    assert.deepEqual(r.names("containers"), []);
  }
});

const breaks = [
  [{ searxng: { NetworkSettings: { Ports: { "8080/tcp": [{ HostIp: "0.0.0.0", HostPort: "8888" }] } } } }, /beyond loopback/],
  [{ searxng: { HostConfig: { Privileged: true } } }, /privileged/],
  [{ searxng: { HostConfig: { CapDrop: [] } } }, /every capability/],
  [{ searxng: { HostConfig: { CapAdd: ["NET_RAW"] } } }, /added capabilities/],
  [{ searxng: { HostConfig: { SecurityOpt: [] } } }, /no-new-privileges/],
  [{ searxng: { HostConfig: { ReadonlyRootfs: false } } }, /read-only root/],
  [{ searxng: { Config: { User: "0" } } }, /configured to run as/],
  [{ searxng: { Config: { Env: ["PATH=/x", "SEARXNG_SECRET=whatever"] } } }, /SEARXNG_SECRET is set in its environment/],
  [{ searxng: { Mounts: [{ Type: "bind", Destination: "/var/run/docker.sock", Source: "/var/run/docker.sock", RW: false }] } }, /mounts are/],
  [{ searxng: { Mounts: [{ Type: "bind", Destination: "/etc/searxng/settings.yml", Source: "/etc/shadow", RW: false }] } }, /outside/],
  [{ searxng: { Mounts: [{ Type: "bind", Destination: "/etc/searxng/settings.yml", Source: "__STATE__/settings.yml", RW: true }] } }, /mounted writable/],
  // The image declares /etc/searxng as a volume: left uncovered, Docker adds a nameless one there.
  [{ searxng: { Mounts: [{ Type: "bind", Destination: "/etc/searxng/settings.yml", Source: "__STATE__/settings.yml", RW: false }, { Type: "volume", Destination: "/etc/searxng", Source: "/v/nameless", RW: true }] } }, /mounts are \[.*volume:\/etc\/searxng/],
  [{ searxng: { HostConfig: { Tmpfs: { "/extra": "size=1m" } } } }, /mounts are \[.*tmpfs:\/extra/],
  [{ searxng: { HostConfig: { Memory: 0 } } }, /limit is missing/],
  [{ searxng: { HostConfig: { RestartPolicy: { Name: "no" } } } }, /restart policy/],
];
registerCommon({ h, svc: "searxng", serve: 7443, hostPort: 8888, containers: ["searxng"], networkNames: [NET], breaks, existingFiles: existing });
