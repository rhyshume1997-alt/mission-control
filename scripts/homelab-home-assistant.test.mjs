// Checks Home Assistant's homelab files keep the private-by-default rules, runs its install script against stand-in
// commands (no Docker, no root, nothing installed), and tests the smart meter reader's sums. What was run against the
// real image, and what is still NOT MEASURED, is in deploy/homelab/home-assistant/README.md.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { goodContainer, hasBash, hasPython, makeHarness, repo } from "./homelab-svc-harness.mjs";
import { registerCommon } from "./homelab-svc-common.mjs";

const dir = "deploy/homelab/home-assistant";
const read = (f) => readFileSync(join(repo, dir, f), "utf8").replace(/\r\n/g, "\n");
const uncommented = (t) => t.split("\n").filter((l) => !l.trimStart().startsWith("#")).join("\n");
const text = read("compose.yml");
const body = uncommented(text);
const IMG = text.match(/homeassistant\/home-assistant:[^ ]+@sha256:[0-9a-f]{64}/)[0];

test("home assistant: official image pinned, an unprivileged user, a read-only root and no capability", () => {
  assert.match(body, /image: homeassistant\/home-assistant:\d{4}\.\d+\.\d+@sha256:[0-9a-f]{64}\n/);
  assert.match(body, /user: "10064:10064"\n/);
  assert.match(body, /entrypoint: \["python3", "-m", "homeassistant", "--config", "\/config"\]/, "not the image's own start system, which needs root");
  assert.match(body, /read_only: true\n/);
  assert.match(body, /cap_drop:\n\s+- ALL\n/);
  assert.doesNotMatch(body, /cap_add|privileged|devices:|docker\.sock|network_mode|type: bind|\/run\/dbus/);
});

test("home assistant: one loopback port, its own network, one volume, and /tmp in the form docker inspect lists", () => {
  assert.match(body, /ports:\n      - "127\.0\.0\.1:8123:8123"\n/);
  assert.match(body, /^networks:\n  home-assistant:\n    name: home-assistant_home-assistant\n    enable_ipv6: false\n/m);
  assert.match(body, /^volumes:\n  config:\n    name: home-assistant_config\n/m);
  // The short "tmpfs:" form is not listed under Mounts by a real Docker, only in HostConfig.Tmpfs.
  assert.doesNotMatch(body, /^    tmpfs:/m);
  assert.match(body, /- type: tmpfs\n\s+target: \/tmp\n\s+tmpfs:\n\s+size: 67108864\n/);
  assert.equal([...body.matchAll(/homelab\.installer: home-assistant/g)].length, 2);
});

test("home assistant: the web settings are handed over as already confirmed, and never in configuration.yaml", () => {
  const yaml = uncommented(read("config/configuration.yaml"));
  // Found by running it: this version tries out an http: section for five minutes and then undoes it.
  assert.doesNotMatch(yaml, /^http:/m);
  assert.doesNotMatch(yaml, /^(default_config|cloud|bluetooth|zeroconf|ssdp|usb|dhcp):/m);
  assert.match(yaml, /^energy:/m);
  assert.match(yaml, /currency: GBP/);
  const { data } = JSON.parse(read("config/http.json"));
  assert.equal(data.pending, null);
  assert.equal(data.yaml_migration_done, true);
  assert.equal(data.stable.use_x_forwarded_for, true);
  assert.deepEqual(data.stable.trusted_proxies, ["172.16.0.0/12"]);
  assert.equal(data.stable.ip_ban_enabled, true);
  assert.ok(data.stable.login_attempts_threshold > 0);
});

test("home assistant: nothing here holds a secret, and the meter reader never logs one or sends it anywhere but Bright", () => {
  const files = ["compose.yml", "install.sh", "config/configuration.yaml", "config/http.json"];
  for (const f of files) assert.doesNotMatch(read(f), /^\s*[^#\n]*(password|api_key|token)\s*[:=]\s*\S/im, f);
  const cc = "custom_components/bright_meter";
  const py = ["__init__", "api", "config_flow", "const", "coordinator", "readings", "sensor"].map((n) => [n, read(`${cc}/${n}.py`)]);
  for (const [n, src] of py) {
    assert.doesNotMatch(src, /_LOGGER\.[a-z]+\([^)]*(password|username|token|body|headers)/i, n);
    assert.doesNotMatch(src, /\b(subprocess|eval|exec|open)\(|os\.system/, n);
  }
  const urls = py.flatMap(([, src]) => src.match(/https?:\/\/[^"\s]+/g) ?? []);
  assert.deepEqual(urls, ["https://api.glowmarkt.com/api/v0-1"]);
  assert.match(read(`${cc}/api.py`), /allow_redirects=False/);
  const manifest = JSON.parse(read(`${cc}/manifest.json`));
  assert.deepEqual(manifest.requirements, [], "a read-only container cannot install packages");
});

test("home assistant: the meter reader's sums cope with late, missing, repeated and odd readings", { skip: hasPython ? false : "python3 is needed" }, () => {
  const code = String.raw`
import sys
sys.dont_write_bytecode = True
sys.path.insert(0, sys.argv[1])
from datetime import date, datetime, timezone
from zoneinfo import ZoneInfo
from readings import by_hour, clean, on_day, running_total
H = 3600
# missing readings are left out, pence become pounds, rubbish is ignored
assert clean([[0, None], [1800, 0], [3600, 25]], "pence") == {1800: 0.0, 3600: 0.25}
assert clean([[0, float("nan")], [1, -2], ["x", 1], [2], None, [True, 1], [3, True]], "kWh") == {}
assert clean(None, None) == {} and clean({"a": 1}, "kWh") == {}
assert by_hour({0: 0.25, 1800: 0.25, 3600: 1.0}) == {0: 0.5, 3600: 1.0}
# a first import starts from nothing
first = running_total([], {0: 1.0, 2 * H: 3.0}, 0.0)
assert first == [(0, 1.0, 1.0), (2 * H, 3.0, 4.0)]
# running it again changes nothing
assert running_total(first, {0: 1.0, 2 * H: 3.0}, 99.0) == first
# a late hour lands in its place and every later total moves
late = running_total(first, {0: 1.0, H: 2.0, 2 * H: 3.0}, 99.0)
assert late == [(0, 1.0, 1.0), (H, 2.0, 3.0), (2 * H, 3.0, 6.0)]
# re-checking only the end of the history keeps the total from before it
assert running_total(late[2:], {2 * H: 3.5, 3 * H: 1.0}, 99.0) == [(2 * H, 3.5, 6.5), (3 * H, 1.0, 7.5)]
# nothing stored in the period: carry on from the last total
assert running_total([], {9 * H: 1.0}, 7.5) == [(9 * H, 1.0, 8.5)]
# an hour Bright stops reporting is kept, and a zero never wipes a real reading
assert running_total(late, {H: 0.0}, 0.0) == late
# a real zero is stored when there was nothing before
assert running_total([], {0: 0.0}, 5.0) == [(0, 0.0, 5.0)]
# days follow UK clocks: in summer the day starts at 23:00 UTC
z = ZoneInfo("Europe/London")
t = lambda *a: int(datetime(*a, tzinfo=timezone.utc).timestamp())
r = {t(2026, 6, 30, 22, 30): 1.0, t(2026, 6, 30, 23, 0): 2.0, t(2026, 7, 1, 22, 30): 4.0, t(2026, 7, 1, 23, 0): 8.0}
assert on_day(r, date(2026, 7, 1), z) == 6.0
assert on_day(r, date(2026, 7, 5), z) is None, "no reading is not the same as nothing used"
# the day the clocks go back has 25 hours
long = {t(2026, 10, 24, 23, 0) + i * 1800: 1.0 for i in range(60)}
assert on_day(long, date(2026, 10, 25), z) == 50.0
print("ok")
`;
  const r = spawnSync("python3", ["-c", code, join(repo, dir, "custom_components/bright_meter")], { encoding: "utf8" });
  if (/ZoneInfoNotFoundError|No time zone found/.test(r.stderr)) return; // a Windows Python without the time zone files; CI has them
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /ok/);
});

// ---------------------------------------------------------------------------------------------------------------------
const NET = "home-assistant_home-assistant";
const VOL = "home-assistant_config";
const containers = {
  "home-assistant": goodContainer({ name: "home-assistant", image: IMG, repo: "homeassistant/home-assistant", digest: IMG.split("@")[1], user: "10064:10064", networks: [NET],
    ports: { "8123/tcp": "127.0.0.1:8123" }, mounts: [`volume|/config|/v/${VOL}`, "tmpfs|/tmp"], readonly: true }),
};
const answer = (done) => `{"name":"Home Assistant"} [{"step":"user","done":${done}},{"step":"core_config","done":true}]`;
const h = makeHarness({ script: join(repo, dir, "install.sh"), label: "home-assistant", containers, networks: [{ name: NET, internal: false }], volumes: [VOL], hostPort: 8123,
  health: { code: "200", body: answer(true) } });
const bashOpts = { skip: hasBash && hasPython ? false : "bash and python3 are needed" };

test("home assistant install: a first install prepares the volume as root and then works only as 10064, before anything starts", bashOpts, () => {
  const r = h.run([]);
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(r.running(), ["home-assistant"]);
  assert.deepEqual(r.stateFiles, [], "no secret and no state on the Lenovo");
  assert.equal(r.ts, null, "nothing is published without --serve");
  const runs = r.state.calls.filter((c) => c.startsWith("run "));
  assert.equal(runs.length, 2);
  for (const c of runs) {
    assert.match(c, /--network none/);
    assert.match(c, /--read-only --cap-drop ALL/);
    assert.match(c, /home-assistant_config:\/config:nocopy /, "without nocopy Docker hands an empty volume back to root");
  }
  assert.match(runs[0], /--user 0:0 .*--cap-add CHOWN --cap-add DAC_READ_SEARCH .*--entrypoint chown \S+ -hR 10064:10064 \S.*config$/m);
  assert.match(runs[1], /--user 10064:10064/);
  assert.doesNotMatch(runs[1], /cap-add/);
  assert.match(runs[1], /\[ -e \/config\/configuration\.yaml \] \|\|/, "the owner's settings are never overwritten");
  assert.match(runs[1], /\[ -e \/config\/\.storage\/http \] \|\|/);
  const at = (re) => r.state.calls.findIndex((c) => re.test(c));
  assert.ok(at(/up --no-start/) < at(/^run /) && at(/^run /) < at(/up -d/));
});

test("home assistant --serve: refused until the owner's account exists, or when that cannot be told; the install keeps running", bashOpts, () => {
  for (const [body, re] of [
    [answer(false), /have not made your Home Assistant account yet/],
    ['{"name":"Home Assistant"}', /could not confirm that your Home Assistant account exists/],
  ]) {
    const r = h.run(["--serve"], { body });
    assert.notEqual(r.status, 0);
    assert.match(r.out, re);
    assert.deepEqual(r.running(), ["home-assistant"]);
    assert.ok(!/--bg/.test(r.tsCalls), "nothing was published");
  }
  assert.match(h.run([], { body: answer(false) }).out, /NOT MADE YET/);
});

test("home assistant install: an account on id 10064, or a failed preparation, stops it with the volume kept", bashOpts, () => {
  for (const s of [{ passwd: "10064" }, { group: "10064" }]) {
    const r = h.run([], s);
    assert.notEqual(r.status, 0);
    assert.match(r.out, /is the (account|group) 'taken'/);
    assert.deepEqual(r.names("containers"), []);
  }
  const r = h.run([], { runFails: true });
  assert.notEqual(r.status, 0);
  assert.match(r.out, /could not hand the settings volume/);
  assert.deepEqual(r.names("containers"), []);
  assert.ok(r.names("volumes").includes(VOL));
});

const patch = (p) => ({ "home-assistant": p });
const breaks = [
  [patch({ NetworkSettings: { Ports: { "8123/tcp": [{ HostIp: "0.0.0.0", HostPort: "8123" }] } } }), /beyond loopback/],
  [patch({ HostConfig: { Privileged: true } }), /privileged/],
  [patch({ HostConfig: { CapAdd: ["NET_ADMIN"] } }), /added capabilities/],
  [patch({ HostConfig: { ReadonlyRootfs: false } }), /read-only root/],
  [patch({ Config: { User: "" } }), /configured to run as/],
  [patch({ HostConfig: { Devices: [{ PathOnHost: "/dev/ttyUSB0" }] } }), /devices/],
  [patch({ Mounts: [{ Type: "volume", Destination: "/config", Source: "", RW: true }, { Type: "volume", Destination: "/extra", Source: "", RW: true }] }), /mounts are/],
  [patch({ HostConfig: { Memory: 0 } }), /limit is missing/],
];
registerCommon({ h, svc: "home-assistant", serve: 8123, hostPort: 8123, containers: ["home-assistant"], networkNames: [NET], volumes: [VOL], breaks });
