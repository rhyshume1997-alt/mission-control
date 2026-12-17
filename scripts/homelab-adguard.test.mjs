// Checks AdGuard Home's homelab files keep the private-by-default rules, and runs its install script and boot script
// against stand-in commands. The text checks, the awk and python checks and the stand-in runs work everywhere with bash,
// awk and python3; the rendered check needs `docker compose` (on the Lenovo, not on the Windows desktop) and only renders.
// NOTHING here talks to a real Docker, Tailscale or AdGuard: the stand-ins answer from each scenario, and the config
// the patch tests use is a FIXTURE modelled on AdGuard's documented keys, not a file written by a real AdGuard.
//
// Stand-ins cannot prove what a real kernel does: that the host's port 53 is bound to the stated address only, that the
// image's binary starts with every capability dropped, that the owner's Tailscale grant blocks other devices, that AdGuard sees the
// device's real address, or that a lookup is answered. INTEGRATION-CHECKLIST.md is where those are first seen (NOT RUN).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync as write } from "node:fs";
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
const dnsText = read(`${dir}/compose.dns.yml`);
const dnsBody = uncommented(dnsText);
const script = read(`${dir}/install.sh`);
const readme = read(`${dir}/README.md`);
const checklist = read(`${dir}/INTEGRATION-CHECKLIST.md`);
const rollout = read(`${dir}/HOUSEHOLD-ROLLOUT.md`);
const seed = read(`${dir}/dns-seed.yaml`);
const hasCompose = spawnSync("docker", ["compose", "version"], { encoding: "utf8" }).status === 0;
const probe = (c) => spawnSync("bash", ["-c", c]).status === 0;
const hasBash = probe("exit 0");
const hasPy = hasBash && probe("command -v python3");
const bashOpts = { skip: hasBash && probe("command -v awk") && hasPy ? false : "bash, awk and python3 are not available" };
const TS = "100.100.1.5"; // the Lenovo's Tailscale address in these scenarios
const DEVICE = "100.101.2.9"; // the one test device
const OWNER = "mission-control-homelab-adguard";
const re = (s) => s.replaceAll(".", "\\.");

test("adguard: official image pinned by version and digest, never a moving tag", () => {
  assert.match(body, /image: adguard\/adguardhome:v\d+\.\d+\.\d+@sha256:[0-9a-f]{64}\n/);
  assert.doesNotMatch(body, /:latest|:edge|:beta|image: adguard\/adguardhome:v\d+(\.\d+)?(@|\s)/, "no floating tag");
});

test("adguard: admin page on loopback only in compose.yml; DNS only through compose.dns.yml, host 53 onto container 5353, one required bind address", () => {
  const ports = body.match(/ports:\n((?:      - .*\n)+)/)[1].trim().split("\n").map((l) => l.replace(/^\s*- /, "").replace(/^"|"$/g, ""));
  assert.deepEqual(ports, ["127.0.0.1:${HOMELAB_ADGUARD_WEB_PORT:-3000}:3000/tcp"], "compose.yml publishes only the admin page, on loopback");
  const dp = dnsBody.match(/ports:\n((?:      - .*\n)+)/)[1].trim().split("\n").map((l) => l.replace(/^\s*- /, "").replace(/^"|"$/g, ""));
  assert.equal(dp.length, 2);
  assert.match(dp[0], /^\$\{HOMELAB_ADGUARD_DNS_BIND:\?[^}]+\}:53:5353\/tcp$/, "refuses to render without a bind address");
  assert.equal(dp[1], "${HOMELAB_ADGUARD_DNS_BIND}:53:5353/udp");
  assert.doesNotMatch(body + dnsBody, /0\.0\.0\.0|"53:53|"3000:3000|- "?::|\b(67|68|80|443|853|5443|6060):/, "no wildcard, no DHCP, no other service port");
  assert.doesNotMatch(body + dnsBody, /network_mode|docker\.sock| privileged:|devices:|type: bind|- \/|- \.\//, "own network, no socket, nothing from the host");
  assert.match(body, /^networks:\n  adguard:\n    name: adguard_adguard\n    enable_ipv6: false\n/m);
  assert.match(body, /volumes:\n      - data:\/data\n/, "one named volume");
  assert.doesNotMatch(body + dnsBody, /^\s+dns:/m, "the container's own resolver is not pointed at itself");
});

test("adguard: not root, every capability dropped and none added, no sysctl, restart policy no (the boot unit starts it), bounded", () => {
  assert.match(body, /user: "\$\{HOMELAB_ADGUARD_UID:-10060\}:\$\{HOMELAB_ADGUARD_UID:-10060\}"\n/, "its own id, never root and never 1000");
  assert.match(body, /cap_drop:\n\s+- ALL\n    security_opt:/);
  assert.doesNotMatch(body, /cap_add|sysctls|NET_BIND_SERVICE/);
  assert.match(body, /no-new-privileges:true/);
  for (const key of ["mem_limit", "cpus", "pids_limit", "max-size", "max-file"]) assert.match(body, new RegExp(`${key}:`), key);
  assert.match(body, /restart: "no"\n/);
  assert.match(body, /healthcheck:\n\s+test: \["CMD", "wget", "-q", "-O", "\/dev\/null", "http:\/\/127\.0\.0\.1:3000\/"\]/);
  assert.match(body, /command: \["--no-check-update", "-c", "\/data\/conf\/AdGuardHome\.yaml", "-w", "\/data\/work"\]/);
  assert.match(body, /labels:\n      homelab\.owner: mission-control-homelab-adguard\n/);
  assert.match(body, /^volumes:\n  data:\n    name: \$\{HOMELAB_ADGUARD_DATA_VOLUME:-adguard_adguard-data\}\n/m);
  assert.doesNotMatch(body, /^[ ]*[A-Za-z_]*pass[A-Za-z_]*:/im, "no password is set anywhere");
});

test("adguard: renders as Docker Compose sees it, and refuses to render DNS without a bind address", { skip: hasCompose ? false : "docker compose is not installed" }, () => {
  const run = (env) => spawnSync("docker", ["compose", "-f", `${dir}/compose.yml`, "-f", `${dir}/compose.dns.yml`, "config", "--format", "json"], { cwd: repo, encoding: "utf8", env: { ...process.env, HOMELAB_ADGUARD_DNS_BIND: "", ...env } });
  assert.notEqual(run({}).status, 0, "no address, no render");
  const r = run({ HOMELAB_ADGUARD_DNS_BIND: "127.0.0.1" });
  assert.equal(r.status, 0, r.stderr);
  const svc = JSON.parse(r.stdout).services.adguard;
  assert.deepEqual(svc.ports.map((p) => `${p.host_ip}:${p.published}->${p.target}/${p.protocol}`).sort(), ["127.0.0.1:3000->3000/tcp", "127.0.0.1:53->5353/tcp", "127.0.0.1:53->5353/udp"]);
  const custom = run({ HOMELAB_ADGUARD_DNS_BIND: TS, HOMELAB_ADGUARD_WEB_PORT: "3010" });
  assert.equal(custom.status, 0, custom.stderr);
  const configured = JSON.parse(custom.stdout).services.adguard;
  assert.deepEqual(configured.ports.map(p => [p.host_ip, String(p.published), p.target, p.protocol]).sort(),
    [["127.0.0.1", "3010", 3000, "tcp"], [TS, "53", 5353, "tcp"], [TS, "53", 5353, "udp"]].sort());
  assert.deepEqual(configured.healthcheck, svc.healthcheck);
  assert.deepEqual(svc.cap_drop, ["ALL"]);
  assert.equal(svc.cap_add, undefined);
  assert.equal(svc.restart, "no");
});

test("fallback image and boot files: same pinned digest, no package installs; the unit waits for Tailscale and Docker; the grants example is narrow", () => {
  const df = read(`${dir}/image/Dockerfile`);
  const digests = df.match(/sha256:[0-9a-f]{64}/g);
  assert.ok(digests.length >= 1 && digests.every((d) => d === text.match(/sha256:[0-9a-f]{64}/)[0]), "the derived image is built from the digest compose.yml pins");
  assert.doesNotMatch(uncommented(df), /apk |apt|curl|wget|setcap|ADD http/, "no package or network input");
  assert.doesNotMatch(uncommented(df), /COPY/, "a COPY keeps the file capability (found by running it); the binary is rewritten instead");
  assert.match(uncommented(df), /RUN cat \/opt\/adguardhome\/AdGuardHome > \/opt\/adguardhome\/AdGuardHome\.new && chmod 0755 \S+ && mv -f \S+ \/opt\/adguardhome\/AdGuardHome\s*$/m);
  assert.match(read(`${dir}/compose.nocap.yml`), /image: homelab-adguard:v1\.0\.1-nocap/);
  const unit = uncommented(read(`${dir}/homelab-adguard.service`));
  assert.match(unit, /After=network-online\.target docker\.service tailscaled\.service/);
  assert.match(unit, /ExecStop=\/bin\/bash \S+\/boot\.sh --stop/);
  assert.doesNotMatch(unit, /Environment(File)?=|HOMELAB_ADGUARD_WEB_PORT/, "unit delegates port selection to the shared gate");
  assert.match(unit, /Requires=docker\.service/);
  assert.match(unit, /ExecStart=\/bin\/bash \S+\/boot\.sh/);
  assert.doesNotMatch(unit, /Restart=|--restart|docker\.service\.d/, "no restart loop and no change to Docker's own start-up");
  const grants = read(`${dir}/tailnet-grants.example.hujson`);
  assert.match(grants, /"ip":\s+\["tcp:53", "udp:53"\]/);
  assert.doesNotMatch(uncommented(grants.replace(/\/\/.*$/gm, "")), /"\*"|autogroup|0\.0\.0\.0|100\.64\.0\.0\/10/, "one device to one machine, DNS only, no wildcard");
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

// ---- The config tools (seed-patch.awk, seed-list.awk), run for real on a fixture. ----
const DNSBLOCK = (o = {}) => o.dns ?? `  upstream_dns:\n    - 8.8.8.8\n    - https://old.example/dns-query\n  upstream_dns_file: ""\n  bootstrap_dns:\n    - 9.9.9.10\n  fallback_dns:\n    - 8.8.4.4\n  allowed_clients: []\n`;
const FIXTURE = (users = true, dns = undefined, port = 5353) => `# FIXTURE for the stand-in tests, modelled on AdGuard Home's config keys. Not written by a real AdGuard Home.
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
  port: ${port}
${DNSBLOCK({ dns })}  ratelimit: 20
clients:
  persistent:
    - name: laptop
      ids:
        - 192.168.1.5
filtering:
  enabled: true
`;
const SEEDED = (o = {}) => `  upstream_dns:\n${(o.up ?? ["https://dns.quad9.net/dns-query", "tls://one.one.one.one"]).map((u) => `    - ${u}\n`).join("")}  upstream_dns_file: ${o.file ?? '""'}\n  bootstrap_dns:\n    - 9.9.9.9\n    - 1.1.1.1\n  fallback_dns:${o.fb ? `\n${o.fb.map((u) => `    - ${u}\n`).join("").trimEnd()}` : " []"}\n  allowed_clients:\n${(o.allowed ?? [DEVICE, "127.0.0.1", "::1"]).map((u) => `    - ${u}\n`).join("")}`;
const FRAG = `upstream_dns:\n  - https://dns.quad9.net/dns-query\n  - tls://one.one.one.one\nbootstrap_dns:\n  - 9.9.9.9\n  - 1.1.1.1\nupstream_dns_file: ""\nfallback_dns:\nallowed_clients:\n  - ${DEVICE}\n  - 127.0.0.1\n  - ::1\n`;
function awkRun(awkFile, args, inputs) {
  const tmp = mkdtempSync(join(tmpdir(), "adguard-awk-"));
  try {
    const files = inputs.map(([n, c]) => { write(join(tmp, n), c); return join(tmp, n); });
    const r = spawnSync("awk", [...args, "-f", join(repo, dir, awkFile), ...files], { encoding: "utf8" });
    return { status: r.status, out: r.stdout.replace(/\r\n/g, "\n") };
  } finally { rmSync(tmp, { recursive: true, force: true }); }
}
const patch = (conf, frag = FRAG) => awkRun("seed-patch.awk", [], [["frag", frag], ["conf", conf]]);
const list = (conf, k) => awkRun("seed-list.awk", ["-v", `k=${k}`], [["conf", conf]]);

test("seed patch: replaces the reviewed keys in the dns section only (lists, empty list, cleared scalar), the rest untouched", bashOpts, () => {
  const r = patch(FIXTURE());
  assert.equal(r.status, 0);
  assert.equal(r.out, FIXTURE(true, SEEDED()));
  assert.match(r.out, /users:\n  - name: owner\n/, "the admin account is untouched");
  assert.match(r.out, /clients:\n  persistent:\n    - name: laptop\n/, "other sections are untouched");
  assert.match(r.out, /  fallback_dns: \[\]\n/, "fallbacks are cleared");
});
test("seed patch: adds keys the file lacks at the end of dns, copes with lists at the key's own indent", bashOpts, () => {
  const r = patch(FIXTURE(true, "  upstream_dns:\n  - 1.1.1.1\n"));
  assert.equal(r.status, 0);
  const dnsBlock = r.out.split("\nclients:")[0].split("\ndns:\n")[1];
  assert.match(dnsBlock, /upstream_dns:\n    - https:\/\/dns\.quad9\.net\/dns-query\n    - tls:\/\/one\.one\.one\.one\n/);
  assert.doesNotMatch(r.out, /1\.1\.1\.1\n  ratelimit/, "the old list item is gone");
  assert.match(dnsBlock, /ratelimit: 20\n  bootstrap_dns:\n    - 9\.9\.9\.9\n    - 1\.1\.1\.1\n  upstream_dns_file: ""\n  fallback_dns: \[\]\n  allowed_clients:\n    - 100\.101\.2\.9\n    - 127\.0\.0\.1\n    - ::1$/, "the missing keys are added at the end of dns:");
});
test("seed patch: refuses, with distinct exit codes, anything it cannot patch safely (no dns, dns: {}, duplicates, inline list)", bashOpts, () => {
  assert.equal(patch("http:\n  address: 0.0.0.0:3000\n").status, 3, "no dns section");
  assert.equal(patch("dns: {}\nclients: {}\n").status, 4, "dns: is not a block");
  assert.equal(patch(FIXTURE(true, "  upstream_dns:\n    - 1.1.1.1\n  upstream_dns:\n    - 1.0.0.1\n")).status, 5, "a key twice in the dns section");
  assert.equal(patch(FIXTURE(), `${FRAG}bootstrap_dns:\n  - 1.1.1.1\n`).status, 5, "a key twice in the fragment");
  assert.equal(patch(FIXTURE(true, "  upstream_dns: [1.1.1.1, 9.9.9.9]\n")).status, 6, "an inline list");
});
test("seed list: reads the items or scalar of a dns key, and only inside dns", bashOpts, () => {
  const c = FIXTURE(true, SEEDED({ file: "/etc/up.txt" })) + "other:\n  upstream_dns:\n    - 6.6.6.6\n";
  assert.equal(list(c, "upstream_dns").out, "https://dns.quad9.net/dns-query\ntls://one.one.one.one\n");
  assert.equal(list(c, "upstream_dns_file").out, "/etc/up.txt\n");
  assert.equal(list(c, "fallback_dns").out, "", "an empty list is nothing");
  assert.equal(list(c, "allowed_clients").out, `${DEVICE}\n127.0.0.1\n::1\n`);
});

// ---- serve-json.py, run for real on Tailscale-shaped JSON. ----
const HOST = "homelab.tail-test.ts.net";
const serveJson = (ports) => JSON.stringify({ TCP: Object.fromEntries(Object.keys(ports).map((p) => [p, { HTTPS: true }])), Web: Object.fromEntries(Object.entries(ports).map(([p, t]) => [`${HOST}:${p}`, { Handlers: { "/": { Proxy: t } } }])) });
const MCPORTS = { 443: "http://127.0.0.1:8080", 3443: "http://127.0.0.1:3001", 8920: "http://127.0.0.1:8096" };
const BEFORE = serveJson({ ...MCPORTS, 5443: "http://127.0.0.1:5678" });
const AFTER = serveJson({ ...MCPORTS, 5443: "http://127.0.0.1:5678", 4443: "http://127.0.0.1:3000" });
const py = (args, stdin, files = {}) => {
  const tmp = mkdtempSync(join(tmpdir(), "adguard-py-"));
  try {
    for (const [n, c] of Object.entries(files)) write(join(tmp, n), c);
    const r = spawnSync("python3", ["-I", join(repo, dir, "serve-json.py"), ...args.map((a) => a.replace("@", tmp + "/"))], { input: stdin, encoding: "utf8" });
    return { status: r.status, out: r.stdout.trim() };
  } finally { rmSync(tmp, { recursive: true, force: true }); }
};
test("serve-json.py: slot, funnel, proxies and delta read Tailscale's JSON exactly", { skip: hasPy ? false : "python3 is not available" }, () => {
  const P = "http://127.0.0.1:3000";
  assert.equal(py(["slot", `${HOST}:4443`, "4443", P], BEFORE).out, "free");
  assert.equal(py(["slot", `${HOST}:4443`, "4443", P], AFTER).out, "ours");
  assert.equal(py(["slot", `${HOST}:4443`, "4443", P], serveJson({ 4443: "http://127.0.0.1:9" })).out, "taken", "another target on our address");
  assert.equal(py(["slot", `${HOST}:4443`, "4443", P], JSON.stringify({ TCP: { 4443: { TCPForward: "127.0.0.1:22" } } })).out, "taken", "the port used by a TCP forward");
  assert.equal(py(["slot", `${HOST}:4443`, "4443", P], "not json").status, 2, "unreadable is never 'free'");
  assert.equal(py(["slot", `${HOST}:4443`, "4443", P], JSON.stringify({ TCP: {}, Web: JSON.parse(AFTER).Web })).out, "taken", "the address without its TCP entry is not ours");
  for (const bad of ["null", "[1]", "5", '{"Web":{"a":{"Handlers":5}}}']) {
    assert.equal(py(["proxies", "http://127.0.0.1:3000"], bad).status, 2, `a surprise is 'could not read' (exit 2), never 'nothing proxied': ${bad}`);
  }
  assert.equal(py(["funnel"], JSON.stringify({ AllowFunnel: { [`${HOST}:443`]: true } })).status, 0);
  assert.equal(py(["funnel"], BEFORE).status, 1);
  assert.equal(py(["proxies", "http://127.0.0.1:3000", "http://localhost:3000"], AFTER).status, 0);
  assert.equal(py(["proxies", "http://127.0.0.1:3000"], BEFORE).status, 1);
  const custom = "http://127.0.0.1:3010";
  const other = JSON.stringify({ TCP: { 8443: { TCPForward: "127.0.0.1:3010" } } });
  assert.equal(py(["proxies", custom], other).status, 0);
  assert.equal(py(["proxies", P], other).status, 1);
  assert.equal(py(["slot", `${HOST}:4443`, "4443", custom], other).out, "taken");
  assert.equal(py(["slot", `${HOST}:4443`, "4443", custom], AFTER.replace(":3000", ":3010")).out, "ours");
  assert.equal(py(["host"], '{"Self":{"DNSName":"homelab.tail-test.ts.net."}}').out, HOST);
  const files = { before: BEFORE };
  assert.equal(py(["delta", "@before", `${HOST}:4443`, "4443", P], AFTER, files).status, 0, "before plus exactly ours");
  const dropped = serveJson({ 443: MCPORTS[443], 3443: MCPORTS[3443], 5443: "http://127.0.0.1:5678", 4443: P });
  assert.equal(py(["delta", "@before", `${HOST}:4443`, "4443", P], dropped, files).status, 1, "another address went missing");
  assert.equal(py(["delta", "@before", `${HOST}:4443`, "4443", P], BEFORE, files).status, 1, "ours is not there");
});

// ---- config-check.py, run for real on fixtures (strict reader, fails closed). ----
const cfgpy = (args, stdin = "") => {
  const r = spawnSync("python3", ["-I", join(repo, dir, "config-check.py"), ...args], { input: stdin, encoding: "utf8" });
  return { status: r.status, out: r.stdout.trim(), err: r.stderr.trim() };
};
const CHECK = (cfg, dev = DEVICE) => cfgpy(["check", "--device", dev, "--ts", TS], cfg);
const NONCE = "0123456789ab";
const qline = (ip, nonce = NONCE, host = `${nonce}.adguard-check.invalid`) => `${JSON.stringify({ IP: ip, T: "2026-12-07T10:00:00Z", QH: host })}\n`;
const nowS = () => Math.floor(Date.now() / 1000);
const CID = "a".repeat(64);
const EVID = (o = {}, checked = nowS()) => JSON.stringify({ container: CID, volume: "adguard_adguard-data", name: "phone", device: DEVICE, ts: TS, nonce: NONCE, checked, expires: checked + 7 * 86400, ...o });

test("config-check.py: account and ports read the real keys; a duplicate key, flow style, an anchor or a tab is 'unknown', never a pass", bashOpts, () => {
  assert.equal(cfgpy(["account"], FIXTURE()).out, "ready");
  assert.equal(cfgpy(["account"], FIXTURE(false)).out, "open");
  assert.equal(cfgpy(["account"], FIXTURE().replace("users:\n  - name: owner", 'users:\n  - name: ""')).out, "open", "a blank name is no user");
  for (const [label, c] of [
    ["duplicate key", FIXTURE().replace("auth_attempts: 5\n", "auth_attempts: 5\nauth_attempts: 6\n")],
    ["duplicate section", `${FIXTURE()}dns:\n  port: 5353\n`],
    ["flow mapping", FIXTURE().replace("  address: 0.0.0.0:3000", "  address: {a: b}")],
    ["anchor", FIXTURE().replace("session_ttl: 720h", "session_ttl: &ttl 720h")],
    ["tab", FIXTURE().replace("  address", "\taddress")],
    ["block scalar", FIXTURE().replace("session_ttl: 720h", "session_ttl: |")],
    ["document marker", `---\n${FIXTURE()}`],
    ["empty", ""],
  ]) assert.equal(cfgpy(["account"], c).out, "unknown", label);
  assert.equal(cfgpy(["ports"], FIXTURE()).status, 0);
  assert.match(cfgpy(["ports"], FIXTURE()).out, /web 0\.0\.0\.0:3000 dns 5353/);
  assert.equal(cfgpy(["ports"], FIXTURE().replace("0.0.0.0:3000", "0.0.0.0:80")).status, 1);
  assert.equal(cfgpy(["ports"], FIXTURE(true, undefined, 53)).status, 1);
  assert.equal(cfgpy(["ports"], FIXTURE().replace("session_ttl: 720h", "session_ttl: &x 1")).status, 1, "unreadable is not 'ok'");
});

test("config-check.py check: the reviewed config passes (quoted keys, quoted and empty values included); every way round the allowlist or the upstreams fails", bashOpts, () => {
  const ok = CHECK(FIXTURE(true, SEEDED()));
  assert.equal(ok.status, 0, ok.out);
  assert.equal(ok.out, `OK ${DEVICE}`);
  assert.notEqual(CHECK(FIXTURE(true, SEEDED()), "").status, 0, "never infer the list from AdGuard");
  const S = SEEDED();
  for (const [label, dns] of [
    ["quoted keys", S.replace("  upstream_dns:\n", '  "upstream_dns":\n').replace("  allowed_clients:\n", "  'allowed_clients':\n")],
    ["quoted items", S.replace("    - https://dns.quad9.net/dns-query", '    - "https://dns.quad9.net/dns-query"').replace(`    - ${DEVICE}`, `    - '${DEVICE}'`)],
    ["empty string fallback", S.replace("fallback_dns: []", 'fallback_dns: ""')],
    ["single-quoted empty file", S.replace('upstream_dns_file: ""', "upstream_dns_file: ''")],
    ["key with no value", S.replace("fallback_dns: []", "fallback_dns:")],
  ]) assert.equal(CHECK(FIXTURE(true, dns)).status, 0, label);
  for (const [label, dns] of [
    ["empty allowlist", SEEDED({ allowed: ["127.0.0.1"] })],
    ["two devices", SEEDED({ allowed: [DEVICE, "100.101.7.7"] })],
    ["a CIDR", SEEDED({ allowed: ["100.64.0.0/10"] })],
    ["a LAN address", SEEDED({ allowed: ["192.168.1.5"] })],
    ["the Lenovo itself", SEEDED({ allowed: [TS] })],
    ["a repeated entry", SEEDED({ allowed: [DEVICE, DEVICE, "127.0.0.1"] })],
    ["another device than named", SEEDED({ allowed: ["100.101.7.7", "127.0.0.1", "::1"] })],
    ["a plain upstream", SEEDED({ up: ["https://dns.quad9.net/dns-query", "8.8.8.8"] })],
    ["a plain upstream with a port", SEEDED({ up: ["1.1.1.1:53"] })],
    ["an upstream file", SEEDED({ file: "/etc/up.txt" })],
    ["a quoted upstream file", SEEDED({ file: '"/etc/up.txt"' })],
    ["fallback resolvers", SEEDED({ fb: ["8.8.4.4"] })],
    ["quoted fallback resolvers", SEEDED({ fb: ['"8.8.4.4"'] })],
    ["quoted-key fallback resolvers", S.replace("fallback_dns: []", "'fallback_dns':\n    - '8.8.4.4'")],
    ["no upstream at all", S.replace(/  upstream_dns:\n(    - .*\n)+/, "  upstream_dns: []\n")],
    ["a bootstrap that is a name", S.replace("    - 9.9.9.9", "    - dns.example")],
  ]) {
    const r = CHECK(FIXTURE(true, dns));
    assert.equal(r.status, 1, `${label}: ${r.out}`);
    assert.match(r.out, /^FAIL: /, label);
  }
});

test("config-check.py check: a per-client upstream override, a duplicate key, flow style or an alias fails closed", bashOpts, () => {
  const withClients = (c) => FIXTURE(true, SEEDED()).replace(/clients:\n  persistent:\n(.*\n)+?filtering:/, `${c}filtering:`);
  const base = "clients:\n  persistent:\n    - name: laptop\n      ids:\n        - 192.168.1.5\n";
  assert.equal(CHECK(withClients(base)).status, 0, "a client with no override is fine");
  const block = CHECK(withClients(`${base}      upstreams:\n        - 8.8.8.8\n`));
  assert.equal(block.status, 1);
  assert.match(block.out, /its own upstreams/);
  const quoted = CHECK(withClients(`${base}      "upstreams":\n        - "8.8.8.8"\n`));
  assert.equal(quoted.status, 1);
  assert.match(quoted.out, /its own upstreams/);
  const flow = CHECK(withClients(`${base}      upstreams: ["8.8.8.8"]\n`));
  assert.equal(flow.status, 1);
  assert.match(flow.out, /could not be read safely/);
  const second = CHECK(withClients(`${base}    - name: phone\n      ids:\n        - 192.168.1.6\n      upstreams:\n        - 9.9.9.9\n`));
  assert.equal(second.status, 1, "any client, not just the first");
  for (const [label, c] of [
    ["a duplicate upstream_dns", FIXTURE(true, `${SEEDED()}  upstream_dns:\n    - 1.1.1.1\n`)],
    ["a duplicate allowed_clients", FIXTURE(true, `${SEEDED()}  allowed_clients: []\n`)],
    ["a duplicate fallback_dns", FIXTURE(true, `${SEEDED()}  fallback_dns:\n    - 1.1.1.1\n`)],
    ["a flow list", FIXTURE(true, SEEDED().replace("  allowed_clients:\n", "  allowed_clients: [100.101.2.9]\n").replace(/    - (100\.101\.2\.9|127\.0\.0\.1|::1)\n/g, ""))],
    ["an alias", FIXTURE(true, SEEDED().replace("fallback_dns: []", "fallback_dns: *a"))],
  ]) {
    const r = CHECK(c);
    assert.equal(r.status, 1, label);
    assert.match(r.out, /^FAIL: /, label);
  }
});

test("config-check.py probe: only a COMPLETE record for this run's name counts, and only if the device's own address is the only source", bashOpts, () => {
  const probeOf = (log) => cfgpy(["probe", "--nonce", NONCE, "--device", DEVICE], log);
  const ok = probeOf(qline(DEVICE) + qline(DEVICE));
  assert.equal(ok.status, 0);
  assert.equal(ok.out, DEVICE);
  assert.equal(probeOf(qline("172.18.0.1")).status, 1, "the bridge gateway alone");
  assert.equal(probeOf(qline(DEVICE) + qline("172.18.0.1")).status, 1, "any other source for the same name");
  assert.equal(probeOf(qline("100.101.7.7")).status, 1, "another tailnet device");
  assert.equal(probeOf(qline(DEVICE, NONCE, `${NONCE.toUpperCase()}.Adguard-Check.Invalid.`)).status, 0, "case and a trailing dot do not matter");
  assert.equal(probeOf("").status, 2, "an empty log");
  assert.equal(probeOf("__NO_LOG__\n").status, 3, "no log file");
  assert.equal(probeOf(qline(DEVICE, "aaaaaaaaaaaa")).status, 2, "another run's name (stale) is not this one");
  assert.equal(probeOf(qline(DEVICE, NONCE, "example.com")).status, 2, "other lookups are not it");
  assert.equal(probeOf(qline(DEVICE, NONCE, `x${NONCE}.adguard-check.invalid`)).status, 2, "the nonce must start the name");
  assert.equal(probeOf(qline(DEVICE, NONCE, `${NONCE}x.adguard-check.invalid`)).status, 2, "and be the whole first label");
  const partial = qline(DEVICE).trimEnd().slice(0, -12);
  assert.equal(probeOf(partial).status, 3, "a half-written last line is not evidence");
  assert.equal(probeOf(`${partial}\n${qline("172.18.0.1", "bbbbbbbbbbbb")}`).status, 3);
  assert.equal(probeOf(`{"IP":"${DEVICE}"}\n{"QH":"${NONCE}.adguard-check.invalid"}\n[1,2]\n"x"\n`).status, 3, "records missing a field or of another shape");
});

test("config-check.py evidence: only unexpired evidence for exactly this container, volume, device and address", bashOpts, () => {
  const check = (content, over = {}) => {
    const tmp = mkdtempSync(join(tmpdir(), "adguard-ev-"));
    try {
      const f = join(tmp, "client-source-phone.json").replaceAll("\\", "/");
      if (content !== null) write(f, content);
      const a = { container: CID, volume: "adguard_adguard-data", name: "phone", device: DEVICE, ts: TS, ...over };
      return cfgpy(["evidence", "--file", f, ...Object.entries(a).flatMap(([k, v]) => [`--${k}`, v])]).status;
    } finally { rmSync(tmp, { recursive: true, force: true }); }
  };
  assert.equal(check(EVID()), 0);
  assert.equal(check(EVID({ expires: nowS() - 1 })), 1, "expired");
  assert.equal(check(EVID({ expires: "soon" })), 1);
  assert.equal(check(EVID(), { container: "c-id-2" }), 1, "another container (a recreated one)");
  assert.equal(check(EVID(), { volume: "adguard_adguard-restored" }), 1, "another volume");
  assert.equal(check(EVID(), { device: "100.101.7.7" }), 1, "another device");
  assert.equal(check(EVID(), { ts: "100.100.9.9" }), 1, "another Tailscale address");
  assert.equal(check(EVID({ nonce: "" })), 1, "no nonce");
  assert.equal(check("not json"), 1);
  assert.equal(check(null), 1, "no file");
});

// ---- The install script and boot.sh, run against stand-in commands (no Docker, no root, nothing installed). ----
const pinned = text.match(/sha256:[0-9a-f]{64}/)[0];
const name = "adguard-adguard-1";
const D = "$";
const NETS = "adguard_adguard|adguard_adguard ";
const stubs = {
  od: String.raw`if [ -f "$SC_DIR/first-token" ]; then echo abcdef123456; else touch "$SC_DIR/first-token"; echo 0123456789ab; fi`,
  id: String.raw`echo "$SC_UID"`,
  sleep: "true",
  flock: String.raw`[ "$SC_LOCK_BUSY" != 1 ]`,
  ps: String.raw`[ "$SC_PS_BROKEN" != 1 ] || exit 1
echo "/usr/sbin/sshd -D"
[ "$SC_NO_DOCKERD" = 1 ] || echo "/usr/bin/dockerd -H fd:// $SC_DOCKERD_ARGS"`,
  ss: String.raw`up=0; if [ -f "$SC_DIR/up" ] && [ "$SC_NO_LISTENER" != 1 ]; then up=1; fi
bind=127.0.0.1; [ ! -f "$SC_DIR/bind" ] || bind="$(cat "$SC_DIR/bind")"
lines() { for l in $2; do echo "$1 0 4096 $l 0.0.0.0:*"; done; }
mine() { if [ "$up" = 1 ]; then if [ -n "$SC_LISTEN53" ]; then [ "$SC_LISTEN53" = none ] || lines "$1" "$SC_LISTEN53"; else lines "$1" "$bind:53"; fi; fi; }
case "$*" in
  *-lunH*:53*) [ "$SC_SS_FAIL" != udp53 ] || exit 1; lines UNCONN "127.0.0.53%lo:53 127.0.0.54:53"; mine UNCONN; lines UNCONN "$SC_OCC53U";;
  *-ltnH*:53*) [ "$SC_SS_FAIL" != tcp53 ] || exit 1; lines LISTEN "127.0.0.53%lo:53 127.0.0.54:53"; mine LISTEN; lines LISTEN "$SC_OCC53T";;
  *-ltnH*:3010) [ "$SC_SS_FAIL" != web ] || exit 1; [ "$up" = 0 ] || lines LISTEN "127.0.0.1:3010"; lines LISTEN "$SC_OCC3010";;
  *-ltnH*:3000*) [ "$SC_SS_FAIL" != web ] || exit 1; [ "$up" = 0 ] || lines LISTEN "$SC_LISTEN3000"; lines LISTEN "$SC_OCC3000";;
esac`,
  docker: String.raw`cid=${CID}; nid=n-id-1
exists() { [ -f "$SC_DIR/created" ] || [ -f "$SC_DIR/up" ] || { [ "$SC_EXISTED" = 1 ] && [ ! -f "$SC_DIR/removed" ]; }; }
netexists() { [ -f "$SC_DIR/netcreated" ] || { [ "$SC_NETEXISTS" = 1 ] && [ ! -f "$SC_DIR/netremoved" ]; }; }
bind=127.0.0.1; [ ! -f "$SC_DIR/bind" ] || bind="$(cat "$SC_DIR/bind")"
case "$*" in
  info) [ "$SC_DOCKER_DOWN" != 1 ];;
  "compose version") exit 0;;
  "image inspect "*"homelab.base-digest"*) if [ "$SC_NEED_BUILD" = 1 ] && [ ! -f "$SC_DIR/built" ]; then echo ""; else echo "${D}{SC_BASE_LABEL:-$SC_DIGEST}"; fi;;
  "build "*) touch "$SC_DIR/built";;
  "run -d "*) touch "$SC_DIR/wizard"; rm -f "$SC_DIR/wizard.removed"; [ "$SC_WIZARD_RUN_FAILS" != 1 ] || exit 1; if [ -n "$SC_WIZARD_CONFIG" ]; then mkdir -p "$SC_DIR/dataconf"; printf '%s' "$SC_WIZARD_CONFIG" > "$SC_DIR/dataconf/AdGuardHome.yaml"; fi;;
  "ps -a -q --no-trunc --filter name=^adguard-setup-oneoff"*) if [ -f "$SC_DIR/wizard" ] && [ ! -f "$SC_DIR/wizard.removed" ]; then echo w-id-1; fi;;
  "ps -a -q --no-trunc --filter id=w-id-1"*) if [ -f "$SC_DIR/wizard" ] && [ ! -f "$SC_DIR/wizard.removed" ]; then echo w-id-1; fi;;
  "inspect adguard-setup-oneoff "*"NetworkSettings.Ports"*) echo "3000/tcp=127.0.0.1:$SC_WIZARD_PORT ";;
  "inspect w-id-1"*) echo "$SC_WIZARD_OWNER";;
  "stop w-id-1"*) touch "$SC_DIR/wizard.stopped";;
  "rm -f w-id-1"*) touch "$SC_DIR/wizard.removed";;
  "version --format"*) echo "$SC_ENGINE";;
  *" up --no-start"*) if [ "$SC_CREATE_FAILS" = 1 ]; then netexists || touch "$SC_DIR/netcreated"; exit 1; fi; touch "$SC_DIR/created" "$SC_DIR/netcreated";;
  *" up -d"*) [ "$SC_UP_FAILS" != 1 ] || exit 1; touch "$SC_DIR/up"; echo "$HOMELAB_ADGUARD_DNS_BIND" > "$SC_DIR/bind"; echo "volume=$HOMELAB_ADGUARD_DATA_VOLUME uid=$HOMELAB_ADGUARD_UID bind=$HOMELAB_ADGUARD_DNS_BIND web=$HOMELAB_ADGUARD_WEB_PORT" >> "$SC_DIR/calls.log"; [ "$SC_SIGNAL" != 1 ] || kill -TERM "$PPID";;
  *" down"*) echo "COMPOSE DOWN" >> "$SC_DIR/calls.log";;
  *" logs"*) echo "(logs)";;
  "stop "*) [ "$SC_STOP_FAILS" = 1 ] || rm -f "$SC_DIR/up"; touch "$SC_DIR/stopped";;
  "start "*) [ "$SC_START_FAILS" != 1 ] || exit 1; touch "$SC_DIR/up"; touch "$SC_DIR/restarted";;
  "rm -f "*) [ "$SC_RM_FAILS" = 1 ] || { touch "$SC_DIR/removed"; rm -f "$SC_DIR/created" "$SC_DIR/up"; };;
  "network rm "*) touch "$SC_DIR/netremoved"; rm -f "$SC_DIR/netcreated";;
  "network ls -q --filter"*) [ "$SC_DR_NETLS_FAIL" != 1 ] || exit 1; if netexists; then echo $nid; fi;;
  "network ls"*) if netexists; then echo $nid; fi;;
  "network inspect"*"json .Options"*) [ "$SC_DR_NETINSPECT_FAIL" != 1 ] || exit 1; if [ -n "$SC_NETOPTS" ]; then echo "$SC_NETOPTS"; else echo '{}'; fi;;
  "network inspect"*Labels*) echo "$SC_NLABEL";;
  "volume inspect"*Labels*) echo "${D}{SC_PROJECT:-<no value>}";;
  "volume inspect"*) if [ -f "$SC_DIR/dataconf/AdGuardHome.yaml" ] && [ "$3" = adguard_adguard-data ]; then exit 0; fi; case " $SC_VOLUMES " in *" $3 "*) exit 0;; *) exit 1;; esac;;
  "image inspect adguard/adguardhome:"*) [ "$SC_IMAGE_MISSING" != 1 ];;
  "pull "*) [ "$SC_PULL_FAILS" != 1 ];;
  "run "*seed.awk*)
     if [ -n "$SC_DRIFT" ]; then echo "$SC_DRIFT" > "$SC_DIR/state/web-port"; fi
     [ "$SC_PATCH_FAILS" != 1 ] || exit 1
     script=""; prev=""; frag=""; sa=""; la=""
     for a in "$@"; do
       [ "$prev" != "-c" ] || script="$a"
       case "$a" in *:/tmp/frag:ro) frag="${D}{a%:/tmp/frag:ro}";; *:/tmp/seed.awk:ro) sa="${D}{a%:/tmp/seed.awk:ro}";; *:/tmp/list.awk:ro) la="${D}{a%:/tmp/list.awk:ro}";; esac
       prev="$a"
     done
     cp "$frag" "$SC_DIR/frag.seen"; cp "$SC_DIR/dataconf/AdGuardHome.yaml" "$SC_DIR/config.before-seed"
     script="$(printf '%s' "$script" | sed -e "s#/data/conf#$SC_DIR/dataconf#g" -e "s#/tmp/seed.awk#$sa#g" -e "s#/tmp/list.awk#$la#g" -e "s#/tmp/frag#$frag#g")"
     bash -c "$script" sh "${D}{@: -1}" || exit 1
     [ -z "$SC_POST_SEED_SED" ] || sed -i "$SC_POST_SEED_SED" "$SC_DIR/dataconf/AdGuardHome.yaml";;
  "run "*"cp -p"*before-seed*) cp "$SC_DIR/config.before-seed" "$SC_DIR/dataconf/AdGuardHome.yaml"; touch "$SC_DIR/seedrestored";;
  "run "*querylog.json*)
    if [ -f "$SC_DIR/stopped" ]; then
      if [ -f "$SC_DIR/buffer" ]; then cat "$SC_DIR/buffer" >> "$SC_DIR/querylog.json"; fi
    elif [ "$SC_LOG_AFTER_STOP" = 1 ]; then exit 0; fi
    reader="${D}{!#}"
    bash -c "${D}{reader//\/data\/work\/data/$SC_DIR}" || exit 1
    if [ -f "$SC_DIR/stopped" ] && [ "$SC_FINAL_READ_FAIL" = 1 ]; then exit 1; fi;;
  "run "*"--cap-add CHOWN"*) [ "$SC_CHOWN_FAILS" != 1 ] || exit 1; echo "${D}{SC_HANDED:-0}";;
  "run "*"test -s"*) [ "$SC_HAS_DATA" != 0 ];;
  "run "*__NO_CONFIG__*) [ "$SC_CONFIG_UNREADABLE" != 1 ] || exit 1; if [ -f "$SC_DIR/dataconf/AdGuardHome.yaml" ]; then cat "$SC_DIR/dataconf/AdGuardHome.yaml"; else echo __NO_CONFIG__; fi;;
  "run "*) exit 0;;
  "ps -a --filter network="*) if [ -n "$SC_MEMBERS" ]; then printf '%s\n' $SC_MEMBERS; else echo ${name}; fi;;
  "ps -a --filter volume="*) printf '%s\n' ${name} $SC_VOLUME_USERS;;
  "ps -a -q --no-trunc --filter id="*) if [ -f "$SC_DIR/removed" ] && [ "$SC_RM_FAILS" != 1 ]; then :; elif exists; then echo $cid; fi;;
  "ps -a -q"*)
    [ "$SC_PS_FAIL" != 1 ] || exit 1
    if [ "$SC_ID_LOOKUP" = cleanup ] && [ -f "$SC_DIR/created" ] && [ -f "$SC_DIR/up" ] && [ -f "$SC_DIR/bind" ]; then exit 1; fi
    if [ -f "$SC_DIR/stopped" ]; then
      case "$SC_ID_LOOKUP" in
        fail) exit 1;;
        malformed) echo unknown; exit 0;;
        multiple) echo "$cid"; echo "$cid"; exit 0;;
      esac
    fi
    if exists; then echo $cid; fi;;
  "inspect "*"State.Status"*)
    if [ "$SC_INSPECT" = fail ]; then exit 1
    elif [ -n "$SC_INSPECT" ]; then echo "$SC_INSPECT"
    elif [ -f "$SC_DIR/up" ]; then echo "running 0"
    else echo "exited 0"; fi;;
  "ps -q"*) if [ -f "$SC_DIR/up" ]; then echo $cid; fi;;
  *"Config.Labels"*) echo "$SC_CLABELS";;
  *" id -u"*) echo "${D}{SC_CONTAINER_UID:-$HOMELAB_ADGUARD_UID}";;
  *" id -g"*) echo "${D}{SC_CONTAINER_GID:-$HOMELAB_ADGUARD_UID}";;
  *"test -w"*) [ "$SC_WRITABLE" = 1 ];;
  *nslookup*) [ "$SC_LOOKUP" != 0 ];;
  *'"/data"'*) if [ -f "$SC_DIR/up" ] && [ -n "$SC_UP_VOLUME" ]; then echo "$SC_UP_VOLUME"; elif [ -f "$SC_DIR/up" ] && [ -n "$HOMELAB_ADGUARD_DATA_VOLUME" ]; then echo "$HOMELAB_ADGUARD_DATA_VOLUME"; else echo "${D}{SC_IN_USE:-adguard_adguard-data}"; fi;;
  *RestartPolicy*) echo "$SC_POLICY";;
  *PortBindings*) if [ -n "$SC_SAVED" ]; then echo "$SC_SAVED"; else echo "3000/tcp=127.0.0.1:$SC_DOCKER_WEB 5353/tcp=$bind:53 5353/udp=$bind:53 "; fi;;
  *NetworkSettings.Ports*) if [ -n "$SC_BINDINGS" ]; then echo "$SC_BINDINGS"; else echo "3000/tcp=127.0.0.1:$SC_DOCKER_WEB 5353/tcp=$bind:53 5353/udp=$bind:53 "; fi;;
  *NetworkSettings.Networks*) echo "$SC_NETS";;
  *HostConfig.Privileged*) echo "$SC_POSTURE";;
  *Sysctls*) echo "$SC_SYSCTLS";;
  *HostConfig.Devices*) echo "$SC_DEVICES";;
  *"{{.Type}}"*) echo "$SC_MOUNT_SET";;
  *Mounts*) echo "/var/lib/docker/volumes/adguard_adguard-data/_data $SC_EXTRA_MOUNT";;
  "image inspect"*) if [ "$SC_DERIVED" = 1 ]; then echo "homelab-adguard@sha256:0000000000000000000000000000000000000000000000000000000000000000"; else echo "adguard/adguardhome@$SC_DIGEST"; fi;;
  *"{{.Image}}"*) echo sha256:0123;;
  *) exit 0;;
esac`,
  curl: String.raw`case "$*" in *http_code*) printf '%s' "$SC_HTTP";; esac`,
  tailscale: String.raw`case "$*" in
  "ip -4") [ -n "$SC_TSIP" ] && echo "$SC_TSIP" || exit 1;;
  "status --json") echo '{"Self":{"DNSName":"homelab.tail-test.ts.net."}}';;
  "serve status --json") if [ -f "$SC_DIR/served" ]; then [ "$SC_STATUS_FAIL" != after ] || exit 1; printf '%s' "$SC_AFTER"; else [ "$SC_STATUS_FAIL" != before ] || exit 1; printf '%s' "$SC_BEFORE"; fi;;
  "serve status") echo "(status)";;
  "serve --bg"*) [ "$SC_PUBLISH_FAILS" != 1 ] || exit 1; touch "$SC_DIR/served";;
  *" off") [ "$SC_OFF_FAILS" != 1 ] || exit 1; rm -f "$SC_DIR/served";;
  *) true;;
esac`,
  getent: String.raw`case "$1" in passwd) [ -n "$SC_PASSWD" ] && echo "$SC_PASSWD" || exit 2;; group) [ -n "$SC_GROUP" ] && echo "$SC_GROUP" || exit 2;; esac`,
};
const COPIES = ["install.sh", "validate.sh", "config-check.py", "boot.sh", "compose.yml", "compose.nocap.yml", "compose.dns.yml", "seed-patch.awk", "seed-list.awk", "serve-json.py", "dns-seed.yaml"];
const STATE_FILES = ["web-port", "data-volume", "uid", "ts-ip", "devices.list", "grant-confirmed", "client-source-phone.json"];

function stubDir(tmp) {
  for (const [cmd, b] of Object.entries(stubs)) {
    const p = join(tmp, cmd);
    write(p, `#!/usr/bin/env bash\necho "${cmd} $*" >> "$SC_DIR/calls.log"\n${b}\n`);
    chmodSync(p, 0o755);
  }
  return `${tmp}${process.platform === "win32" ? ";" : ":"}${process.env.PATH}`;
}
// One scenario: the stand-in world around either script. Everything the scripts can see is set here.
function setup(s) {
  const tmp = mkdtempSync(join(tmpdir(), "adguard-install-")).replaceAll("\\", "/");
  const state = `${tmp}/state`;
  const installDir = s.seed === undefined ? join(repo, dir) : `${tmp}/deploy/homelab/adguard`; // the same depth as the real folder, so ../../restore-guard.sh resolves
  if (s.seed !== undefined) {
    mkdirSync(installDir, { recursive: true });
    copyFileSync(join(repo, "deploy/restore-guard.sh"), `${tmp}/deploy/restore-guard.sh`);
    for (const f of COPIES) copyFileSync(join(repo, dir, f), join(installDir, f));
    write(join(installDir, "dns-seed.yaml"), s.seed);
  }
  mkdirSync(state, { recursive: true });
  if (s.webRecord !== undefined) write(`${state}/web-port`, s.webRecord + "\n");
  const evidence = s.evidence === true ? EVID() : s.evidence ? (typeof s.evidence === "string" ? s.evidence : EVID(s.evidence)) : undefined;
  for (const [f, v] of Object.entries({ "data-volume": s.recorded, uid: s.recordedUid, "devices.list": s.list ?? (s.device ? `phone ${s.device}` : undefined), "ts-ip": s.recordedTs, "grant-confirmed": s.grant ? `${s.confirmed ?? `phone=${DEVICE}`} ${TS} 2026-12-07T10:00:00Z` : undefined, "client-source-phone.json": evidence })) if (v) write(`${state}/${f}`, `${v}\n`);
  if (s.config !== undefined) { mkdirSync(`${tmp}/dataconf`); write(`${tmp}/dataconf/AdGuardHome.yaml`, s.config === "ready" ? FIXTURE() : s.config === "seeded" ? FIXTURE(true, SEEDED()) : s.config === "open" ? FIXTURE(false) : s.config); }
  if (s.running) write(`${tmp}/up`, "");
  if (s.wizardLeftover) write(`${tmp}/wizard`, "");
  if (s.bound) write(`${tmp}/bind`, s.bound);
  if (s.querylog !== undefined) write(`${tmp}/querylog.json`, s.querylog);
  if (s.buffer) write(`${tmp}/buffer`, s.buffer);
  if (s.daemonJson) write(`${tmp}/daemon.json`, s.daemonJson);
  if (s.altJson) write(`${tmp}/alt.json`, s.altJson);
  const env = {
    ...process.env, PATH: stubDir(tmp), SC_DIR: tmp, SC_UID: String(s.uid ?? 0), SC_TSIP: s.tsip ?? TS, SC_EXISTED: s.existed ? "1" : "0", SC_NETEXISTS: s.existed || s.netExists ? "1" : "0",
    SC_NO_LISTENER: s.noListener ? "1" : "0", SC_LISTEN53: s.listen53 ?? "", SC_LISTEN3000: s.listen3000 ?? "127.0.0.1:3000", SC_OCC53T: s.occ53t ?? "", SC_OCC53U: s.occ53u ?? "", SC_OCC3000: s.occ3000 ?? "",
    SC_POLICY: s.policy ?? "no", SC_EXTRA_MOUNT: s.socket ? "/var/run/docker.sock" : "", SC_DIGEST: s.digest ?? pinned, SC_WRITABLE: s.writable === false ? "0" : "1", SC_HTTP: s.http ?? "302", SC_LOOKUP: s.lookup === false ? "0" : "1",
    SC_BEFORE: s.before ?? BEFORE, SC_AFTER: s.after ?? AFTER, SC_BINDINGS: s.bindings ?? "", SC_SAVED: s.saved ?? "", SC_POSTURE: s.posture ?? "privileged=false drop=ALL add= opts=no-new-privileges:true", SC_SYSCTLS: s.sysctls ?? "0",
    SC_MEMBERS: s.members ?? "", SC_NETS: s.nets ?? NETS, SC_MOUNT_SET: s.mountSet ?? "volume:/data ", SC_DEVICES: s.devices ?? "", SC_CLABELS: s.clabels ?? `adguard|${OWNER}`, SC_NLABEL: s.nlabel ?? OWNER, SC_NETOPTS: s.netopts ?? "",
    SC_ID_LOOKUP: s.idLookup ?? "", SC_INSPECT: s.inspectState ?? "", SC_FINAL_READ_FAIL: s.finalReadFail ? "1" : "0",
    SC_PS_FAIL: s.psFail ? "1" : "0", SC_CREATE_FAILS: s.createFails ? "1" : "0", SC_UP_FAILS: s.upFails ? "1" : "0", SC_START_FAILS: s.startFails ? "1" : "0", SC_STOP_FAILS: s.stopFails ? "1" : "0", SC_RM_FAILS: s.rmFails ? "1" : "0",
    SC_PROJECT: s.project ?? "", SC_HAS_DATA: s.hasData === false ? "0" : "1", SC_VOLUME_USERS: s.volumeUsers ?? "", SC_VOLUMES: s.volumes ?? "", SC_IN_USE: s.inUse ?? "", SC_UP_VOLUME: s.upVolume ?? "", SC_ENGINE: s.engine ?? "29.1.3",
    SC_STATUS_FAIL: s.statusFail ?? "", SC_PUBLISH_FAILS: s.publishFails ? "1" : "0", SC_PASSWD: s.passwd ?? "", SC_GROUP: s.group ?? "", SC_CHOWN_FAILS: s.chownFails ? "1" : "0", SC_HANDED: s.handed ?? "",
    SC_IMAGE_MISSING: s.imageMissing ? "1" : "0", SC_PULL_FAILS: s.pullFails ? "1" : "0", SC_OFF_FAILS: s.offFails ? "1" : "0", SC_PATCH_FAILS: s.patchFails ? "1" : "0", SC_CONFIG_UNREADABLE: s.configUnreadable ? "1" : "0",
    SC_CONTAINER_UID: s.containerUid ?? "", SC_CONTAINER_GID: s.containerGid ?? "", SC_LOCK_BUSY: s.lockBusy ? "1" : "0", SC_SS_FAIL: s.ssFail ?? "", SC_DOCKERD_ARGS: (s.dockerdArgs ?? "").replaceAll("@TMP@", tmp),
    SC_NO_DOCKERD: s.noDockerd ? "1" : "0", SC_PS_BROKEN: s.psBroken ? "1" : "0", SC_DR_NETLS_FAIL: s.drNetlsFail ? "1" : "0", SC_DR_NETINSPECT_FAIL: s.drNetinspectFail ? "1" : "0", SC_DOCKER_DOWN: s.dockerDown ? "1" : "0",
    SC_SIGNAL: s.signal ? "1" : "0", SC_LOG_AFTER_STOP: s.logAfterStop ? "1" : "0", SC_POST_SEED_SED: s.postSeedSed ?? "",
    HOMELAB_ADGUARD_WIZARD: s.wizard ? "" : "skip", HOMELAB_ADGUARD_WIZARD_WAIT: String(s.wizardWait ?? 60), SC_WIZARD_CONFIG: s.wizardConfig ?? "", SC_WIZARD_OWNER: s.wizardOwner ?? OWNER, SC_WIZARD_RUN_FAILS: s.wizardRunFails ? "1" : "0", SC_WIZARD_LEFTOVER: s.wizardLeftover ? "1" : "0", SC_DERIVED: s.derived ? "1" : "0", SC_NEED_BUILD: s.needBuild ? "1" : "0", SC_BASE_LABEL: s.baseLabel ?? "",
    HOMELAB_ADGUARD_UID: s.uidOverride ?? "", HOMELAB_ADGUARD_STATE_DIR: state, HOMELAB_ADGUARD_SERVE_BACKUP_DIR: `${tmp}/backups`, HOMELAB_ADGUARD_DOCKER_DAEMON_JSON: `${tmp}/daemon.json`,
    HOMELAB_ADGUARD_DATA_VOLUME: s.useVolume ?? "", HOMELAB_ADGUARD_PROBE_WAIT: String(s.probeWait ?? 0),
    HOMELAB_ADGUARD_BOOT_TRIES: "3", HOMELAB_ADGUARD_BOOT_PAUSE: "0", HOMELAB_ADGUARD_LOCK_WAIT: "1",
  };
  if (s.webPort === undefined) delete env.HOMELAB_ADGUARD_WEB_PORT;
  else env.HOMELAB_ADGUARD_WEB_PORT = s.webPort;
  env.SC_DOCKER_WEB = s.dockerWeb ?? s.webRecord ?? s.webPort ?? "3000";
  env.SC_WIZARD_PORT = s.wizardPort ?? env.SC_DOCKER_WEB;
  env.SC_OCC3010 = s.occ3010 ?? "";
  env.SC_DRIFT = s.portDrift ?? "";
  for (const [name, proof] of Object.entries(s.proofs ?? {})) write(`${state}/client-source-${name}.json`, proof);
  return { tmp, state, installDir, env };
}
function collect(r, tmp, state) {
  const tryRead = (f) => { try { return readFileSync(f, "utf8").replace(/\r\n/g, "\n"); } catch { return null; } };
  let saved = [];
  try { saved = readdirSync(`${tmp}/backups`).map((f) => readFileSync(`${tmp}/backups/${f}`, "utf8")); } catch { /* none saved */ }
  const result = {
    status: r.status, out: r.stdout + r.stderr, calls: tryRead(`${tmp}/calls.log`) ?? "", saved, config: tryRead(`${tmp}/dataconf/AdGuardHome.yaml`), configBefore: tryRead(`${tmp}/config.before-seed`), frag: tryRead(`${tmp}/frag.seen`),
    wizardRan: existsSync(`${tmp}/wizard`), wizardRemoved: existsSync(`${tmp}/wizard.removed`), stopped: existsSync(`${tmp}/stopped`), restarted: existsSync(`${tmp}/restarted`), running: existsSync(`${tmp}/up`), removedContainer: existsSync(`${tmp}/removed`), netRemoved: existsSync(`${tmp}/netremoved`), seedRestored: existsSync(`${tmp}/seedrestored`),
    bind: tryRead(`${tmp}/bind`)?.trim() ?? null, state: Object.fromEntries(STATE_FILES.map((f) => [f, tryRead(`${state}/${f}`)?.trim() ?? null])),
  };
  rmSync(tmp, { recursive: true, force: true });
  return result;
}
function runInstall(args, s = {}) {
  const { tmp, state, installDir, env } = setup(s);
  return collect(spawnSync("bash", [join(installDir, "install.sh"), ...args], { encoding: "utf8", env }), tmp, state);
}
function runBoot(args, s = {}) {
  const { tmp, state, env } = setup(s);
  return collect(spawnSync("bash", [join(repo, dir, "boot.sh"), ...args], { encoding: "utf8", env }), tmp, state);
}
const noDown = (r) => assert.doesNotMatch(r.calls, /COMPOSE DOWN|volume rm/, "never a project-wide down, never a volume removal");
const nothingStarted = (r, label = "") => assert.doesNotMatch(r.calls, /up -d|up --no-start|docker start/, `${label}: nothing was started or created`);
const READY = { config: "ready", existed: true, running: true, recorded: "adguard_adguard-data", recordedUid: "10060", inUse: "adguard_adguard-data" };
const PRE = { ...READY, config: "seeded", device: DEVICE }; // the reviewed config, DNS on loopback
const ON = { ...PRE, bound: TS, grant: true, evidence: true }; // published on the Tailscale address, with the owner's grant and current evidence
const BOOT = { ...PRE, running: false, recordedTs: TS };
const BOOT_ON = { ...BOOT, bound: TS, grant: true, evidence: true };

test("install: refuses without root and refuses unknown, extra or removed options, touching nothing", bashOpts, () => {
  const r = runInstall([], { uid: 1000 });
  assert.notEqual(r.status, 0);
  assert.match(r.out, /run it with sudo/);
  assert.doesNotMatch(r.calls, /docker|tailscale/, "nothing touched before the root check");
  for (const args of [["--publish"], ["--serve", "--yes"], ["--admin-account-exists"], ["--print-ingress"], ["--check-ingress"]]) {
    const bad = runInstall(args);
    assert.notEqual(bad.status, 0, args.join(" "));
    assert.doesNotMatch(bad.calls, /docker|tailscale/, args.join(" "));
  }
});

test("install: a first run starts a one-off root setup container (one capability, 127.0.0.1 only), waits for the wizard, removes it, then starts the hardened container", bashOpts, () => {
  const r = runInstall([], { wizard: true, wizardConfig: FIXTURE(), derived: true, needBuild: true });
  assert.equal(r.status, 0, r.out);
  const run = r.calls.split("\n").find((l) => l.startsWith("docker run -d "));
  assert.ok(run, "the setup container was started detached");
  assert.match(run, /--name adguard-setup-oneoff /);
  assert.match(run, / -p 127\.0\.0\.1:3000:3000 /, "the wizard's port on loopback only");
  assert.doesNotMatch(run, /0\.0\.0\.0|:53|5353|--privileged|docker\.sock|--network host/, "no wildcard address, no DNS port, nothing privileged");
  assert.match(run, /--user 0:0 --cap-drop ALL --cap-add DAC_OVERRIDE --security-opt no-new-privileges:true/, "root, but with one capability only");
  assert.equal((run.match(/--cap-add /g) || []).length, 1, "exactly one capability added");
  assert.match(run, /--label homelab\.owner=mission-control-homelab-adguard/);
  assert.match(run, /homelab-adguard:v1\.0\.1-nocap --no-check-update -c \/data\/conf\/AdGuardHome\.yaml -w \/data\/work/);
  assert.match(r.calls, /docker build -q -t homelab-adguard:v1\.0\.1-nocap /, "the no-capability image is built first");
  assert.match(r.calls, /--cap-drop ALL --security-opt no-new-privileges:true --read-only --entrypoint \/opt\/adguardhome\/AdGuardHome homelab-adguard:v1\.0\.1-nocap --version/, "and proven to start with nothing");
  assert.ok(r.wizardRan && r.wizardRemoved, "the setup container is gone");
  assert.ok(r.calls.indexOf("docker run -d") < r.calls.indexOf("up -d"), "the hardened container starts only after the wizard");
  assert.match(r.calls, /stop w-id-1/);
  assert.match(r.out, /open http:\/\/localhost:3000/);
  assert.match(r.out, /The wizard is finished/);
  assert.match(r.out, /Admin account: exists/);
  assert.match(r.out, /Image: homelab-adguard:v1\.0\.1-nocap, the pinned digest/);
  assert.doesNotMatch(r.out, /WARNING/);
  noDown(r);
});

test("install: the running no-capability image must carry the pinned base digest in its label, or it is stopped", bashOpts, () => {
  const bad = runInstall([], { wizard: true, wizardConfig: FIXTURE(), derived: true, baseLabel: "sha256:" + "1".repeat(64) });
  assert.notEqual(bad.status, 0);
  assert.match(bad.out, /is not the pinned digest/);
});

test("install: when AdGuardHome.yaml already exists the setup container is never started (a second run skips the wizard)", bashOpts, () => {
  const r = runInstall([], { wizard: true, config: "ready", wizardConfig: FIXTURE() });
  assert.equal(r.status, 0, r.out);
  assert.doesNotMatch(r.calls, /docker run -d/);
  assert.equal(r.wizardRan, false);
  assert.match(r.out, /Admin account: exists/);
});

test("install: the setup container is removed, and nothing else started, when the wizard is not finished in time, saves the wrong ports, or cannot start", bashOpts, () => {
  const late = runInstall([], { wizard: true, wizardWait: 3 });
  assert.notEqual(late.status, 0);
  assert.match(late.out, /the wizard was not finished within 0 minutes; the setup container was removed and the data volume kept/);
  assert.ok(late.wizardRan && late.wizardRemoved);
  assert.doesNotMatch(late.calls, /up -d|docker start/);
  noDown(late);
  const wrongPorts = runInstall([], { wizard: true, wizardConfig: FIXTURE(true, undefined, 53) });
  assert.notEqual(wrongPorts.status, 0);
  assert.match(wrongPorts.out, /the wizard saved ports/);
  assert.ok(wrongPorts.wizardRemoved);
  assert.doesNotMatch(wrongPorts.calls, /up -d|docker start/);
  const noStart = runInstall([], { wizard: true, wizardRunFails: true });
  assert.notEqual(noStart.status, 0);
  assert.match(noStart.out, /could not start the setup container/);
  assert.doesNotMatch(noStart.calls, /up -d|docker start/);
  const open = runInstall([], { wizard: true, wizardConfig: FIXTURE(false) });
  assert.notEqual(open.status, 0, "a wizard that left no login is refused");
  assert.ok(open.wizardRemoved);
});

test("install: a setup container with the right name that this script did not make is never touched", bashOpts, () => {
  const r = runInstall([], { wizard: true, wizardLeftover: true, wizardOwner: "someone-else", wizardConfig: FIXTURE() });
  assert.notEqual(r.status, 0);
  assert.match(r.out, /a container named adguard-setup-oneoff exists that this script did not make; it was not touched/);
  assert.equal(r.wizardRemoved, false);
  assert.doesNotMatch(r.calls, /docker run -d/);
});

test("fallback image: install.sh builds it, the no-capability copy is what compose runs, and the wizard never gets a bind capability or a wildcard address", () => {
  const ins = read(`${dir}/install.sh`);
  assert.match(uncommented(ins), /-f "\$here\/compose\.yml" -f "\$here\/compose\.nocap\.yml" -f "\$here\/compose\.dns\.yml"/);
  assert.match(read(`${dir}/compose.nocap.yml`), /image: homelab-adguard:v1\.0\.1-nocap/);
  assert.match(read(`${dir}/image/Dockerfile`), /LABEL homelab\.base-digest="sha256:[0-9a-f]{64}"/);
  const wizard = ins.slice(ins.indexOf("run_wizard() {"), ins.indexOf("ensure_run_image\nsay"));
  assert.doesNotMatch(wizard, /NET_BIND_SERVICE|0\.0\.0\.0|--privileged|SYS_ADMIN|--network host/, "the one-off container has no bind capability, no wildcard address");
  assert.match(wizard, /-p "127\.0\.0\.1:\$web_port:3000"/);
});

test("install: a first install is loopback-only for the admin page AND DNS (53 onto 5353), nothing added, no sysctl, restart no, nothing on Serve", bashOpts, () => {
  const r = runInstall([]);
  assert.equal(r.status, 0, r.out);
  assert.match(r.calls, /volume=adguard_adguard-data uid=10060 bind=127\.0\.0\.1/);
  assert.match(r.calls, /docker compose -f \S+\/compose\.yml -f \S+\/compose\.nocap\.yml -f \S+\/compose\.dns\.yml up -d/);
  for (const line of [/Starting AdGuard Home \(admin page on loopback; DNS on 127\.0\.0\.1, loopback only\)/, /Answering: HTTP 302/, /DNS: host port 53 \(TCP and UDP\) on 127\.0\.0\.1 only, onto AdGuard's port 5353; listening: 127\.0\.0\.1:53/,
    /DNS is NOT on the Tailscale address yet\. Why: the admin account does not exist yet/, /Admin page listens on: 127\.0\.0\.1:3000/, /Private: Docker publishes 127\.0\.0\.1:3000 and 127\.0\.0\.1:53 \(TCP and UDP\) only/,
    /every capability dropped and none added, no sysctls, no-new-privileges, no devices/, /Image: the pinned digest/, /Restart policy: no/, /User: 10060:10060 \(no account on this machine\)/, /Admin account: not created yet/, /DNS port 5353/]) assert.match(r.out, line);
  assert.doesNotMatch(r.calls, /serve --bg|serve --https/);
  assert.doesNotMatch(r.out, /WARNING/);
  assert.equal(r.state["data-volume"], "adguard_adguard-data");
  assert.equal(r.state["ts-ip"], TS);
  assert.equal(r.bind, "127.0.0.1");
  assert.match(r.calls, /--user 0:0 --cap-drop ALL --cap-add CHOWN --cap-add DAC_READ_SEARCH --cap-add DAC_OVERRIDE --security-opt no-new-privileges:true --read-only/);
  noDown(r);
});

test("install and validator: no password, no firewall, DNS setting, systemd, Docker daemon or Tailscale setting is touched; no custom ingress filter or waiver is left; validate.sh only reads", () => {
  const validator = read(`${dir}/validate.sh`);
  const live = uncommented(script) + uncommented(validator) + uncommented(read(`${dir}/boot.sh`));
  assert.doesNotMatch(live, /(?:^|[;&|()]|then)\s*sudo\b|firewall-cmd|\bsed\s/m);
  assert.doesNotMatch(live, /systemctl|resolvectl|resolv\.conf|iptables|\bnft\b|ufw|nmcli|netplan|dhcp|--accept-dns|--advertise-exit-node|tailscale (set|up|down|login|logout)|funnel (on|--)/i);
  assert.doesNotMatch(live, /ingress|INGRESS|waiver|client-source-bad|client-source-ok/, "the nft gate, its printer, its checker and its waiver are gone");
  assert.doesNotMatch(live, /bcrypt|htpasswd|password:|--password/i);
  assert.match(live, /tailscale ip -4/);
  assert.doesNotMatch(live, /docker compose[^\n]* down|volume rm|rm -rf/, "no project-wide down, no volume removal, no recursive delete");
  assert.doesNotMatch(uncommented(validator), /docker (stop|start|rm|compose|network (create|rm|connect)|volume (create|rm))|tailscale serve|> *"?\$state_dir/, "the validator reads and decides; it starts, stops, creates and writes nothing");
  assert.equal(existsSync(join(repo, dir, "ingress.nft.in")), false, "the nft rules file is deleted");
  for (const f of ["install.sh", "boot.sh"]) assert.match(read(`${dir}/${f}`), /source "\$here\/validate\.sh"/, `${f} uses the one validator`);
  assert.match(script, /--validate/);
  assert.match(uncommented(script), /trap 'exit 130' INT HUP TERM/, "an interrupt runs the same cleanup");
});

test("install: DNS stays on the Tailscale address only with the owner's grant AND current client-source evidence for this very container, volume, device and address", bashOpts, () => {
  const on = runInstall([], ON);
  assert.equal(on.status, 0, on.out);
  assert.equal(on.bind, TS);
  assert.match(on.out, new RegExp(`Private: Docker publishes 127\\.0\\.0\\.1:3000 and ${re(TS)}:53`));
  assert.match(on.out, new RegExp(`DNS is on ${re(TS)}`));
  assert.match(on.out, /with valid client-source evidence/);
  assert.match(on.out, /Upstream DNS: the reviewed encrypted set only/);
  assert.match(on.out, new RegExp(`Who it answers: only ${re(DEVICE)} and loopback`));
  const demoted = [
    ["no grant", { ...ON, grant: false }, /Tailscale grant is not confirmed/],
    ["no evidence", { ...ON, evidence: false }, /evidence is missing, expired or for another container/],
    ["expired evidence", { ...ON, evidence: { expires: nowS() - 60 } }, /evidence is missing, expired or for another container/],
    ["evidence for another container", { ...ON, evidence: { container: "c-id-9" } }, /evidence is missing, expired or for another container/],
    ["evidence for another volume", { ...ON, evidence: { volume: "adguard_adguard-restored" } }, /evidence is missing, expired or for another container/],
    ["evidence for another device", { ...ON, evidence: { device: "100.101.7.7" } }, /evidence is missing, expired or for another container/],
    ["evidence for another Tailscale address", { ...ON, evidence: { ts: "100.100.9.9" } }, /evidence is missing, expired or for another container/],
    ["unreadable evidence", { ...ON, evidence: "not json" }, /evidence is missing, expired or for another container/],
    ["a grant for another device", { ...ON, device: "100.101.7.7" }, /not the reviewed one|Tailscale grant is not confirmed/],
    ["never confirmed or checked (loopback-bound)", { ...PRE, grant: true, evidence: true }, /DNS is not on the Tailscale address yet/],
  ];
  for (const [label, s, why] of demoted) {
    const r = runInstall([], s);
    assert.equal(r.status, 0, `${label}: ${r.out}`);
    assert.equal(r.bind, "127.0.0.1", `${label}: DNS is put back on loopback`);
    assert.match(r.out, why, label);
    assert.match(r.out, /DNS is NOT on the Tailscale address yet/, label);
    assert.ok(r.running, label);
  }
});

test("install: a config that is not the reviewed one (open allowlist, two devices, a CIDR, plain upstream, upstream file, fallbacks, a per-client override) never keeps DNS on the tailnet", bashOpts, () => {
  const override = FIXTURE(true, SEEDED()).replace("      ids:\n        - 192.168.1.5\n", "      ids:\n        - 192.168.1.5\n      upstreams:\n        - 8.8.8.8\n");
  const cases = {
    "empty allowlist": FIXTURE(true, SEEDED({ allowed: ["127.0.0.1"] })),
    "two devices": FIXTURE(true, SEEDED({ allowed: [DEVICE, "100.101.7.7"] })),
    "a CIDR": FIXTURE(true, SEEDED({ allowed: ["100.64.0.0/10"] })),
    "a LAN address": FIXTURE(true, SEEDED({ allowed: ["192.168.1.5"] })),
    "a plain upstream": FIXTURE(true, SEEDED({ up: ["https://dns.quad9.net/dns-query", "8.8.8.8"] })),
    "an upstream file": FIXTURE(true, SEEDED({ file: "/etc/up.txt" })),
    "fallback resolvers": FIXTURE(true, SEEDED({ fb: ["8.8.4.4"] })),
    "a quoted fallback": FIXTURE(true, SEEDED({ fb: ['"8.8.4.4"'] })),
    "a per-client upstream override": override,
  };
  for (const [label, config] of Object.entries(cases)) {
    for (const base of [ON, PRE]) {
      const r = runInstall([], { ...base, config });
      assert.equal(r.status, 0, `${label}: ${r.out}`);
      assert.equal(r.bind, "127.0.0.1", label);
      assert.match(r.out, /NOT the reviewed DNS config|the config is not the reviewed one/, label);
    }
  }
});

test("install: Docker's direct routing is refused fail-closed (daemon.json, a dockerd flag, --config-file, an unreadable file, no dockerd process, a failed listing, network options) with no bypass", bashOpts, () => {
  const refused = [
    ["daemon.json", { daemonJson: '{ "allow-direct-routing": true }' }, /allow-direct-routing/],
    ["dockerd flag", { dockerdArgs: "--allow-direct-routing" }, /--allow-direct-routing/],
    ["network options", { netopts: '{"com.docker.network.bridge.gateway_mode_ipv4":"routed"}' }, /direct-routing options/],
    ["--config-file to a file that enables it (the default file is clean)", { daemonJson: "{}", dockerdArgs: "--config-file @TMP@/alt.json", altJson: '{ "allow-direct-routing": true }' }, /alt\.json\) sets allow-direct-routing/],
    ["--config-file=PATH form", { daemonJson: "{}", dockerdArgs: "--config-file=@TMP@/alt.json", altJson: '{ "allow-direct-routing": true }' }, /alt\.json\) sets allow-direct-routing/],
    ["--config-file to a file that is missing", { dockerdArgs: "--config-file @TMP@/nothing.json" }, /--config-file .*nothing\.json, which cannot be read/],
    ["--config-file to a file that is not JSON", { dockerdArgs: "--config-file @TMP@/alt.json", altJson: "{ not json" }, /could not be read as JSON/],
    ["daemon.json that is not JSON", { daemonJson: "allow-direct-routing: true" }, /could not be read as JSON/],
    ["no dockerd process", { noDockerd: true }, /no dockerd process was found/],
    ["the process list failing", { psBroken: true }, /process list could not be read/],
    ["the network listing failing", { drNetlsFail: true }, /Docker's networks could not be listed/],
    ["the network inspection failing", { drNetinspectFail: true }, /could not be inspected/],
  ];
  for (const [label, s, why] of refused) {
    const needsNet = /network (options|inspection)/.test(label); // a network that does not exist yet has no options to inspect
    for (const base of needsNet ? [ON] : [{}, ON]) {
      const r = runInstall([], { ...base, ...s });
      assert.notEqual(r.status, 0, label);
      assert.match(r.out, why, label);
      nothingStarted(r, label);
      if (base === ON) assert.ok(r.stopped && !r.running, `${label}: a running container is taken down and checked`);
    }
  }
  const decoy = runInstall([], { ...ON, daemonJson: '{ "allow-direct-routing": true }', dockerdArgs: "--config-file @TMP@/alt.json", altJson: "{}" });
  assert.equal(decoy.status, 0, "the daemon's real --config-file is the one that counts (the default file is not read)\n" + decoy.out);
});

test("install --validate: the one validator, read-only; loopback and tailnet bindings, restart policy, config, direct routing, grant and evidence, each positive and negative", bashOpts, () => {
  const v = (s) => runInstall(["--validate"], s);
  const ok = v(PRE);
  assert.equal(ok.status, 0, ok.out);
  assert.match(ok.out, /OK: adguard-adguard-1 may start as it is \(loopback bindings/);
  const onv = v(ON);
  assert.equal(onv.status, 0, onv.out);
  assert.match(onv.out, /\(tailnet bindings.*grant, client-source evidence\)/);
  for (const r of [ok, onv]) assert.doesNotMatch(r.calls, /up -d|up --no-start|docker (start|stop|rm)|serve --bg/, "nothing is changed");
  const bad = [
    ["restart policy", { ...PRE, policy: "unless-stopped" }, /restart policy is 'unless-stopped', expected no/],
    ["wide bindings", { ...PRE, saved: "3000/tcp=127.0.0.1:3000 5353/tcp=0.0.0.0:53 5353/udp=0.0.0.0:53 " }, /not exactly loopback, nor exactly the current Tailscale address/],
    ["the home-network address", { ...PRE, saved: "3000/tcp=127.0.0.1:3000 5353/tcp=192.168.1.9:53 5353/udp=192.168.1.9:53 " }, /not exactly loopback/],
    ["a binding for another Tailscale address", { ...ON, saved: "3000/tcp=127.0.0.1:3000 5353/tcp=100.100.9.9:53 5353/udp=100.100.9.9:53 " }, /not exactly loopback, nor exactly the current Tailscale address/],
    ["a half-open binding (TCP wide, UDP loopback)", { ...PRE, saved: "3000/tcp=127.0.0.1:3000 5353/tcp=0.0.0.0:53 5353/udp=127.0.0.1:53 " }, /not exactly loopback/],
    ["an admin page beyond loopback", { ...PRE, saved: "3000/tcp=0.0.0.0:3000 5353/tcp=127.0.0.1:53 5353/udp=127.0.0.1:53 " }, /not exactly loopback/],
    ["no bindings at all", { ...PRE, saved: "unreadable-nothing" }, /not exactly loopback/],
    ["no admin account", { ...PRE, config: "open" }, /config is 'open'/],
    ["a config that cannot be read", { ...PRE, configUnreadable: true }, /config is 'unknown'/],
    ["the wrong ports", { ...PRE, config: FIXTURE(true, SEEDED()).replace("0.0.0.0:3000", "0.0.0.0:80") }, /not web 3000 and DNS 5353/],
    ["direct routing", { ...PRE, dockerdArgs: "--allow-direct-routing" }, /--allow-direct-routing/],
    ["a container that is not ours", { ...PRE, clabels: "other|" }, /did not make|does not carry/],
    ["no container", { ...PRE, existed: false, running: false }, /there is no adguard-adguard-1 container/],
    ["tailnet binding, config not reviewed", { ...ON, config: FIXTURE(true, SEEDED({ fb: ["8.8.4.4"] })) }, /config is not the reviewed one/],
    ["tailnet binding, no grant", { ...ON, grant: false }, /grant has not been confirmed/],
    ["tailnet binding, no evidence", { ...ON, evidence: false }, /no valid, unexpired client-source evidence/],
    ["tailnet binding, expired evidence", { ...ON, evidence: { expires: nowS() - 5 } }, /no valid, unexpired client-source evidence/],
    ["tailnet binding, evidence of another container", { ...ON, evidence: { container: "c-id-2" } }, /no valid, unexpired client-source evidence/],
    ["tailnet binding, evidence of another device", { ...ON, evidence: { device: "100.101.7.7" } }, /no valid, unexpired client-source evidence/],
    ["tailnet binding, evidence of another volume", { ...ON, evidence: { volume: "adguard_adguard-restored" } }, /no valid, unexpired client-source evidence/],
  ];
  for (const [label, s, why] of bad) {
    const r = v(s);
    assert.equal(r.status, 1, `${label}: ${r.out}`);
    assert.match(r.out, why, label);
    assert.doesNotMatch(r.out, /^OK:/m, label);
    assert.doesNotMatch(r.calls, /up -d|up --no-start|docker (start|stop|rm)/, `${label}: read-only`);
  }
});

test("install --confirm-grant: records the owner's statement for this device and address, needs the device, changes nothing else", bashOpts, () => {
  const r = runInstall(["--confirm-grant"], { ...PRE });
  assert.equal(r.status, 0, r.out);
  assert.match(r.state["grant-confirmed"], new RegExp(`^phone=${re(DEVICE)} ${re(TS)} \\d{4}-\\d\\d-\\d\\dT`));
  assert.match(r.out, /confirmed that the Tailscale access rules let ONLY 100\.101\.2\.9 reach 100\.100\.1\.5 on port 53/);
  assert.match(r.out, /timed out rather than being refused/);
  assert.match(r.out, /your statement, not something this script can see/);
  assert.doesNotMatch(r.calls, /up -d|up --no-start|docker (start|stop|rm)|serve --bg|compose -f/, "records and changes nothing else");
  const needs = runInstall(["--confirm-grant"], { ...READY });
  assert.notEqual(needs.status, 0);
  assert.match(needs.out, /provide devices.list/);
  assert.equal(needs.state["grant-confirmed"], null);
  for (const device of [TS, "192.168.1.5", "100.128.0.1"]) {
    const bad = runInstall(["--confirm-grant"], { ...READY, device });
    assert.notEqual(bad.status, 0, device);
    assert.equal(bad.state["grant-confirmed"], null, device);
  }
});

test("install --check-clients: the device's own address for this run's random name publishes it and stores evidence; every other outcome puts DNS back on loopback and stores none", bashOpts, () => {
  const CC = { ...PRE, grant: true };
  const ok = runInstall(["--check-clients", "phone"], { ...CC, querylog: qline(DEVICE) + qline(DEVICE) });
  assert.equal(ok.status, 0, ok.out);
  assert.match(ok.out, new RegExp(`look up this name:   nslookup ${NONCE}\\.adguard-check\\.invalid ${re(TS)}`));
  assert.match(ok.out, /OK: the query for 0123456789ab\.adguard-check\.invalid came from 100\.101\.2\.9 itself, and from no other address/);
  assert.equal(ok.bind, TS, "published on the Tailscale address");
  assert.ok(ok.running);
  const ev = JSON.parse(ok.state["client-source-phone.json"]);
  assert.deepEqual({ ...ev, checked: undefined, expires: undefined }, { container: CID, volume: "adguard_adguard-data", name: "phone", device: DEVICE, ts: TS, nonce: NONCE, checked: undefined, expires: undefined });
  assert.ok(ev.expires > nowS() + 6 * 86400 && ev.expires < nowS() + 8 * 86400, "valid for about 7 days");
  assert.equal(ok.state["devices.list"], `phone ${DEVICE}`);
  const failures = [
    ["a bridge address", qline(DEVICE, "aaaaaaaaaaaa") + qline("172.18.0.1"), 1, /NOT OK: .*172\.18\.0\.1/],
    ["the gateway alone", qline("172.18.0.1"), 1, /NOT OK: .*172\.18\.0\.1/],
    ["the device and the gateway for the same name", qline(DEVICE) + qline("172.18.0.1"), 1, /NOT OK/],
    ["another tailnet device", qline("100.101.7.7"), 1, /NOT OK/],
    ["no such query yet", "", 1, /NOT YET: that query was not found/],
    ["an earlier run's name only (stale)", qline(DEVICE, "aaaaaaaaaaaa"), 1, /NOT YET/],
    ["a half-written record", qline(DEVICE).trimEnd().slice(0, -10), 1, /incomplete or unreadable/],
    ["no query log at all", undefined, 1, /incomplete or unreadable/],
  ];
  for (const [label, querylog, status, why] of failures) {
    const r = runInstall(["--check-clients", "phone"], { ...CC, querylog });
    assert.equal(r.status, status, `${label}: ${r.out}`);
    assert.match(r.out, why, label);
    assert.match(r.out, /DNS is back on loopback only \(127\.0\.0\.1:53\)\. No evidence is stored/, label);
    assert.equal(r.bind, "127.0.0.1", `${label}: DNS is back on loopback`);
    assert.equal(r.state["client-source-phone.json"], null, `${label}: no evidence`);
    assert.ok(r.running, `${label}: AdGuard is running, privately`);
  }
  const stale = runInstall(["--check-clients", "phone"], { ...CC, evidence: true, querylog: qline("172.18.0.1") });
  assert.equal(stale.state["client-source-phone.json"], null, "a failed check also removes older evidence");
});

test("install --check-clients: a query that reaches the disk only when AdGuard is stopped is found after the flush, evidence is stored and it starts again only through the validator", bashOpts, () => {
  const r = runInstall(["--check-clients", "phone"], { ...PRE, grant: true, querylog: qline(DEVICE), logAfterStop: true });
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /stopping AdGuard for a moment so it writes its log to disk/);
  assert.ok(r.stopped && r.restarted && r.running);
  assert.equal(r.bind, TS);
  assert.ok(r.state["client-source-phone.json"]);
});

test("install --check-clients: refused before anything starts without the grant, the device, an account or the reviewed config", bashOpts, () => {
  for (const [label, s, why] of [
    ["no grant", { ...PRE }, /you have not confirmed the Tailscale grant/],
    ["no device", { ...READY, grant: true }, /provide devices.list/],
    ["the config is not the reviewed one", { ...READY, device: DEVICE, grant: true }, /not the reviewed one/],
    ["no admin account yet", { device: DEVICE, grant: true }, /make AdGuard's admin account first/],
  ]) {
    const r = runInstall(["--check-clients", "phone"], { querylog: qline(DEVICE), ...s });
    assert.notEqual(r.status, 0, label);
    assert.match(r.out, why, label);
    nothingStarted(r, label);
    assert.equal(r.state["client-source-phone.json"], null, label);
  }
});

test("install: a config that is open, unreadable, unparsable or on the wrong ports is refused BEFORE starting, and a running container is stopped and checked", bashOpts, () => {
  for (const [label, s, re1] of [
    ["no admin user", { ...READY, config: "open" }, /no admin user/],
    ["unreadable", { ...READY, configUnreadable: true }, /could not be read/],
    ["a duplicate key", { ...READY, config: FIXTURE().replace("auth_attempts: 5\n", "auth_attempts: 5\nauth_attempts: 6\n") }, /could not be read or understood safely/],
    ["flow style it cannot read", { ...READY, config: FIXTURE().replace("  address: 0.0.0.0:3000", "  address: {a: b}") }, /could not be read or understood safely/],
    ["wrong web port", { ...READY, config: FIXTURE().replace("0.0.0.0:3000", "0.0.0.0:80") }, /port 3000 and DNS on port 5353/],
    ["wrong dns port", { ...READY, config: FIXTURE(true, undefined, 53) }, /port 3000 and DNS on port 5353/],
  ]) {
    const r = runInstall([], s);
    assert.notEqual(r.status, 0, label);
    assert.match(r.out, re1, label);
    assert.match(r.out, /AdGuard is stopped \(checked\)/, label);
    assert.ok(r.stopped && !r.running, label);
    nothingStarted(r, label);
    noDown(r);
  }
  const stuck = runInstall([], { ...READY, config: "open", stopFails: true });
  assert.match(stuck.out, /STILL RUNNING and could not be stopped\. Stop it now by hand: sudo docker stop adguard-adguard-1/);
});

test("install: a fresh wizard is refused unless Tailscale Serve's setup was read AND parsed and shows nothing proxying to 127.0.0.1:3000", bashOpts, () => {
  const proxied = runInstall([], { before: serveJson({ 4443: "http://127.0.0.1:3000" }) });
  assert.notEqual(proxied.status, 0);
  assert.match(proxied.out, /already proxies to 127\.0\.0\.1:3000/);
  const unreadable = runInstall([], { statusFail: "before" });
  assert.notEqual(unreadable.status, 0);
  assert.match(unreadable.out, /could not be read, so it cannot be confirmed/);
  for (const before of ["not json", "", "[1,2", "null"]) {
    const bad = runInstall([], { before });
    assert.notEqual(bad.status, 0, `a parse error is a refusal (${JSON.stringify(before)})`);
    assert.match(bad.out, /could not be parsed|could not be read/, before);
    nothingStarted(bad, before);
  }
  for (const r of [proxied, unreadable]) nothingStarted(r);
  const clean = runInstall([], {});
  assert.equal(clean.status, 0, clean.out);
  assert.match(clean.calls, /serve status --json/, "it did look");
  const none = runInstall([], { before: "{}" });
  assert.equal(none.status, 0, "an explicit empty setup shows nothing proxying");
});

test("install: --apply-seed writes only the reviewed keys (read back before the swap), keeps a copy, and leaves DNS on loopback until --confirm-grant and --check-clients", bashOpts, () => {
  const s = { ...READY, device: DEVICE, seed: read(`${dir}/dns-seed.yaml`) };
  const r = runInstall(["--apply-seed"], s);
  assert.equal(r.status, 0, r.out);
  assert.equal(r.frag, FRAG);
  assert.equal(r.config, FIXTURE(true, SEEDED()), "the whole config is the original with only the dns keys replaced");
  assert.equal(r.configBefore, FIXTURE(), "the replaced settings are kept");
  assert.match(r.out, /DNS seed written and read back/);
  assert.match(r.out, new RegExp(`Who it answers: only ${re(DEVICE)} and loopback`));
  assert.equal(r.bind, "127.0.0.1");
  assert.match(r.out, /DNS is NOT on the Tailscale address yet\. Why: DNS is not on the Tailscale address yet: --confirm-grant, then --check-clients/);
  assert.equal(r.state["devices.list"], `phone ${DEVICE}`);
  assert.ok(r.stopped, "stopped while the file was changed");
  assert.ok(r.running, "and started again");
  const needs = runInstall(["--apply-seed"], { ...READY, seed: s.seed });
  assert.notEqual(needs.status, 0);
  assert.match(needs.out, /provide devices.list/);
  const fresh = runInstall(["--apply-seed"], { device: DEVICE });
  assert.notEqual(fresh.status, 0);
  assert.match(fresh.out, /make the admin account first/);
  const demoted = runInstall(["--apply-seed"], { ...s, bound: TS, grant: true });
  assert.equal(demoted.status, 0, demoted.out);
  assert.equal(demoted.bind, "127.0.0.1", "a Tailscale-bound container without current evidence goes back to loopback");
});

test("install: --apply-seed rolls back by the shared validator: a seed that fails the typed check puts the old settings back and restarts ONLY if the validator passes", bashOpts, () => {
  const s = { ...READY, device: DEVICE, seed: read(`${dir}/dns-seed.yaml`), postSeedSed: "s#tls://one.one.one.one#8.8.8.8#" };
  const r = runInstall(["--apply-seed"], s);
  assert.notEqual(r.status, 0);
  assert.match(r.out, /after the seed the config is still not the reviewed one/);
  assert.ok(r.seedRestored, "the copy of the old file was put back");
  assert.equal(r.config, FIXTURE(), "the old settings are the ones left");
  assert.match(r.out, /Started AdGuard again with the settings it had before/);
  assert.ok(r.restarted && r.running);
  const gated = runInstall(["--apply-seed"], { ...s, policy: "unless-stopped" });
  assert.notEqual(gated.status, 0);
  assert.ok(gated.seedRestored);
  assert.match(gated.out, /left STOPPED: the shared validator refused to start it as it is/);
  assert.match(gated.out, /restart policy is 'unless-stopped', expected no/);
  assert.ok(!gated.restarted && !gated.running, "not started by name or any other way");
  assert.doesNotMatch(gated.calls, /docker start/);
  const direct = runInstall(["--apply-seed"], { ...s, saved: "3000/tcp=127.0.0.1:3000 5353/tcp=0.0.0.0:53 5353/udp=0.0.0.0:53 " });
  assert.notEqual(direct.status, 0);
  assert.ok(!direct.restarted, "wide bindings: stays stopped");
});

test("install: a seed with a plain upstream, a second key, a duplicate or a stray line is refused before anything stops; a failed write starts the old settings again through the validator", bashOpts, () => {
  const base = read(`${dir}/dns-seed.yaml`);
  for (const seed of [`${base}\nupstream_dns:\n  - 8.8.8.8\n`, `${base}\nallowed_clients:\n  - 0.0.0.0/0\n`, "bootstrap_dns:\n  - 9.9.9.9\n", "upstream_dns:\n  - 8.8.8.8\n"]) {
    const r = runInstall(["--apply-seed"], { ...READY, device: DEVICE, seed });
    assert.notEqual(r.status, 0, seed);
    assert.ok(!r.stopped, "nothing was stopped");
    assert.equal(r.config, FIXTURE(), "the config is unchanged");
  }
  const fail = runInstall(["--apply-seed"], { ...READY, device: DEVICE, seed: base, patchFails: true });
  assert.notEqual(fail.status, 0);
  assert.match(fail.out, /they are unchanged/);
  assert.match(fail.out, /Started AdGuard again with the settings it had before/);
  assert.ok(fail.restarted && fail.running);
  assert.equal(fail.config, FIXTURE());
  const dup = runInstall(["--apply-seed"], { ...READY, device: DEVICE, seed: base, config: FIXTURE(true, "  upstream_dns:\n    - 1.1.1.1\n  upstream_dns:\n    - 1.0.0.1\n") });
  assert.notEqual(dup.status, 0, "a duplicate key in the config is refused by the strict reader before the seed");
  assert.match(dup.out, /could not be read or understood safely/);
  assert.ok(!dup.running, "and a running container with such a config is taken down");
});

test("install: --serve needs the shared validator to pass and publishes one exact address, checked as JSON; it never rolls back by port", bashOpts, () => {
  const ok = runInstall(["--serve"], ON);
  assert.equal(ok.status, 0, ok.out);
  assert.match(ok.out, /Published to your tailnet only \(existing addresses kept, checked as JSON\): homelab\.tail-test\.ts\.net:4443/);
  assert.equal(ok.saved.length, 1, "the earlier setup is saved first");
  assert.equal(JSON.stringify(JSON.parse(ok.saved[0])), BEFORE);
  const taken = runInstall(["--serve"], { ...ON, before: serveJson({ ...MCPORTS, 4443: "http://127.0.0.1:9999" }) });
  assert.notEqual(taken.status, 0);
  assert.match(taken.out, /already used by something else/);
  assert.doesNotMatch(taken.calls, /serve --bg|serve --https/);
  const ours = runInstall(["--serve"], { ...ON, before: AFTER });
  assert.equal(ours.status, 0);
  assert.match(ours.out, /Already published/);
  assert.doesNotMatch(ours.calls, /serve --bg/);
  const half = runInstall(["--serve"], { ...ON, before: JSON.stringify({ ...JSON.parse(AFTER), TCP: JSON.parse(BEFORE).TCP }) });
  assert.notEqual(half.status, 0, "an address with no TCP entry is not ours");
  const funnel = runInstall(["--serve"], { ...ON, before: JSON.stringify({ ...JSON.parse(BEFORE), AllowFunnel: { [`${HOST}:443`]: true } }) });
  assert.notEqual(funnel.status, 0);
  assert.match(funnel.out, /Funnel is on/);
  assert.doesNotMatch(funnel.calls, /serve --bg/);
  const dropped = runInstall(["--serve"], { ...ON, after: serveJson({ 443: MCPORTS[443], 3443: MCPORTS[3443], 5443: "http://127.0.0.1:5678", 4443: "http://127.0.0.1:3000" }) });
  assert.notEqual(dropped.status, 0, "another address went missing");
  assert.match(dropped.out, /left in place and nothing was rolled back/);
  assert.match(dropped.calls, /serve --bg/);
  assert.doesNotMatch(dropped.calls, /--https=\d+ off|serve reset/, "no mutation by port, no reset");
  const afterFunnel = runInstall(["--serve"], { ...ON, after: JSON.stringify({ ...JSON.parse(AFTER), AllowFunnel: { [`${HOST}:4443`]: true } }) });
  assert.notEqual(afterFunnel.status, 0);
  assert.match(afterFunnel.out, /Funnel is on.*NOT rolled back/);
  assert.doesNotMatch(afterFunnel.calls, /--https=\d+ off/);
  const published = runInstall(["--serve"], { ...ON, publishFails: true });
  assert.notEqual(published.status, 0);
  assert.match(published.out, /Nothing was rolled back/);
  const readBack = runInstall(["--serve"], { ...ON, statusFail: "after" });
  assert.notEqual(readBack.status, 0);
  assert.match(readBack.out, /Nothing was rolled back/);
  assert.doesNotMatch(readBack.calls, /--https=\d+ off/);
  for (const [label, s] of [["no account", {}], ["a config that is not the reviewed one", { ...READY, device: DEVICE }], ["direct routing on", { ...ON, dockerdArgs: "--allow-direct-routing" }], ["a config that cannot be read", { ...ON, configUnreadable: true }]]) {
    const r = runInstall(["--serve"], s);
    assert.notEqual(r.status, 0, label);
    assert.doesNotMatch(r.calls, /serve --bg/, `${label}: not published`);
  }
  assert.match(uncommented(script), /gate_out="\$\(v_start_gate\)" \|\| fail/, "--serve runs the shared gate");
});

test("install: one run at a time, and a container or network that is not its own is never touched or stopped", bashOpts, () => {
  const busy = runInstall([], { lockBusy: true });
  assert.notEqual(busy.status, 0);
  assert.match(busy.out, /another run of this script is in progress/);
  assert.doesNotMatch(busy.calls, /docker (ps|run|compose -f)/);
  const foreignC = runInstall([], { ...READY, clabels: "other|" });
  assert.notEqual(foreignC.status, 0);
  assert.match(foreignC.out, /no homelab\.owner label\); it was not touched/);
  assert.doesNotMatch(foreignC.calls, /docker stop|rm -f|up -d/);
  const foreignStop = runInstall(["--stop"], { ...READY, clabels: "other|" });
  assert.notEqual(foreignStop.status, 0, "--stop verifies the ownership label first");
  assert.ok(!foreignStop.stopped && foreignStop.running, "a container that is not ours is left running");
  const foreignN = runInstall([], { netExists: true, nlabel: "" });
  assert.notEqual(foreignN.status, 0);
  assert.match(foreignN.out, /network named adguard_adguard exists that this script did not make/);
  assert.doesNotMatch(foreignN.calls, /network rm|up -d/);
  const stopsById = runInstall(["--stop"], READY);
  assert.match(stopsById.calls, /docker stop a{64}/, "stopped by id, not by name");
  assert.doesNotMatch(stopsById.calls, /docker stop adguard-adguard-1/);
});

test("install: a failure removes only the container and network THIS run created, by id, and never the volume; an older one is stopped by id but kept", bashOpts, () => {
  const wide = "3000/tcp=127.0.0.1:3000 5353/tcp=0.0.0.0:53 5353/udp=0.0.0.0:53 ";
  const first = runInstall([], { bindings: wide });
  assert.notEqual(first.status, 0);
  assert.match(first.out, /Docker publishes it somewhere it must not/);
  assert.match(first.calls, /docker rm -f a{64}/);
  assert.match(first.calls, /docker network rm n-id-1/);
  assert.ok(first.removedContainer && first.netRemoved);
  assert.match(first.out, /Removed the container this run created \(a{64}\)/);
  assert.match(first.out, /The data volume is kept/);
  noDown(first);
  const partial = runInstall([], { createFails: true });
  assert.notEqual(partial.status, 0);
  assert.match(partial.calls, /docker network rm n-id-1/, "the network it made before failing");
  assert.doesNotMatch(partial.calls, /docker rm -f/, "no container was made");
  const older = runInstall([], { ...READY, bindings: wide });
  assert.notEqual(older.status, 0);
  assert.doesNotMatch(older.calls, /docker rm -f|docker network rm/, "it existed before: kept");
  assert.match(older.calls, /docker stop a{64}/, "stopped by id");
  assert.match(older.out, /AdGuard is stopped \(checked\)/);
  assert.match(older.out, /The container and its network are kept, with the data volume/);
  noDown(older);
  const failedStart = runInstall([], { upFails: true });
  assert.notEqual(failedStart.status, 0);
  assert.match(failedStart.calls, /docker rm -f a{64}/, "a start that fails removes what it created");
  const stuckRm = runInstall([], { bindings: wide, rmFails: true });
  assert.match(stuckRm.out, /WARNING: could not remove the container this run created \(a{64}\)/);
  const foreignAfter = runInstall([], { bindings: wide, clabels: "other|" });
  assert.doesNotMatch(foreignAfter.calls, /docker rm -f/, "never a container that does not carry the owner label");
});

test("install: an interrupt (SIGTERM) after a container was started stops it, checked, and leaves the data volume", bashOpts, () => {
  const r = runInstall([], { ...READY, signal: true });
  assert.equal(r.status, 130, r.out);
  assert.ok(r.stopped && !r.running, "the run's start is undone: stopped by id");
  assert.match(r.out, /AdGuard is stopped \(checked\)/);
  assert.match(r.calls, /docker stop a{64}/);
  noDown(r);
  const fresh = runInstall([], { signal: true });
  assert.equal(fresh.status, 130, fresh.out);
  assert.match(fresh.calls, /docker rm -f a{64}/, "a fresh install interrupted is removed by id");
  assert.match(fresh.out, /The data volume is kept/);
});

test("install: each port probe is checked on its own; a failed probe is never read as 'nothing listening'", bashOpts, () => {
  for (const ssFail of ["tcp53", "udp53", "web"]) {
    const r = runInstall([], { ssFail });
    assert.notEqual(r.status, 0, ssFail);
    assert.match(r.out, /ss failed/, ssFail);
    assert.doesNotMatch(r.calls, /up -d/, ssFail);
  }
  const occupied = runInstall([], { occ53t: "127.0.0.1:53" });
  assert.notEqual(occupied.status, 0, "something else already on 127.0.0.1:53 is not AdGuard's");
  assert.match(occupied.out, /something already listens on port 53/);
  const beyond = runInstall([], { ...READY, listen53: "192.168.1.9:53 0.0.0.0:53" });
  assert.notEqual(beyond.status, 0);
  assert.match(beyond.out, /beyond what is allowed/);
  assert.ok(beyond.stopped, "taken down");
});

test("install: capabilities added, sysctls, the wrong restart policy, a socket mount or the wrong user take it down", bashOpts, () => {
  for (const [label, s, re2] of [
    ["added capability", { posture: "privileged=false drop=ALL add=NET_BIND_SERVICE opts=no-new-privileges:true" }, /it has added capabilities/],
    ["privileged", { posture: "privileged=true drop=ALL add= opts=no-new-privileges:true" }, /runs privileged/],
    ["capabilities not dropped", { posture: "privileged=false drop= add= opts=no-new-privileges:true" }, /not every capability is dropped/],
    ["no no-new-privileges", { posture: "privileged=false drop=ALL add= opts=" }, /no-new-privileges is not set/],
    ["a sysctl", { sysctls: "1" }, /sysctls/],
    ["restart policy", { policy: "unless-stopped" }, /restart policy is 'unless-stopped', expected no/],
    ["docker socket", { socket: true, mountSet: "volume:/data bind:/var/run/docker.sock " }, /other than its data volume/],
    ["root", { containerUid: "0" }, /not AdGuard's own user/],
  ]) {
    const r = runInstall([], { ...READY, ...s });
    assert.notEqual(r.status, 0, label);
    assert.match(r.out, re2, label);
    assert.ok(r.stopped, `${label}: stopped`);
  }
});

test("install: --stop needs no Tailscale, stops by verified id, checks it really stopped, keeps the container and data, and says the device must be put back first", bashOpts, () => {
  const r = runInstall(["--stop"], { ...READY, tsip: "" });
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /AdGuard is stopped \(checked\)/);
  assert.match(r.out, /nothing was deleted/);
  assert.match(r.out, /NO working DNS/);
  assert.doesNotMatch(r.calls, /rm -f|network rm|compose -f/);
  const stuck = runInstall(["--stop"], { ...READY, stopFails: true });
  assert.equal(stuck.status, 1);
  assert.match(stuck.out, /STILL RUNNING/);
  assert.equal(runInstall(["--stop"], {}).status, 0, "nothing installed is not an error");
});

test("install: Docker older than 28, no Tailscale address, or an account's id each change nothing", bashOpts, () => {
  const old = runInstall([], { engine: "27.5.1" });
  assert.notEqual(old.status, 0);
  assert.match(old.out, /older than 28/);
  assert.doesNotMatch(old.calls, /up -d|up --no-start/);
  for (const tsip of ["", "192.168.1.20", "100.128.0.1", "100.100.300.5"]) {
    const r = runInstall([], { tsip });
    assert.notEqual(r.status, 0, tsip);
    assert.match(r.out, /could not find the Lenovo's Tailscale address/);
  }
  assert.match(runInstall([], { passwd: "rhys:x:10060:10060::/home/rhys:/bin/bash" }).out, /is the account 'rhys'/);
  assert.match(runInstall([], { group: "staff:x:10060:" }).out, /is the group 'staff'/);
});

test("install: moves onto a restored copy only when it is AdGuard's data", bashOpts, () => {
  const good = runInstall([], { ...READY, volumes: "adguard_adguard-restored", useVolume: "adguard_adguard-restored", upVolume: "adguard_adguard-restored" });
  assert.equal(good.status, 0, good.out);
  assert.equal(good.state["data-volume"], "adguard_adguard-restored");
  for (const s of [{ volumes: "" }, { volumes: "adguard_adguard-restored", hasData: false }, { volumes: "adguard_adguard-restored", project: "other" }, { volumes: "adguard_adguard-restored", volumeUsers: "other-container" }]) {
    const r = runInstall([], { ...READY, useVolume: "adguard_adguard-restored", ...s });
    assert.notEqual(r.status, 0, JSON.stringify(s));
    assert.doesNotMatch(r.calls, /up -d/);
  }
});

// ---- boot.sh: the start-up supervisor, through the same validator. ----
test("boot.sh: starts the existing container, by id, only once Docker answers, Tailscale has the recorded address AND the shared validator passes; otherwise gives up and leaves it stopped", bashOpts, () => {
  const ok = runBoot([], BOOT);
  assert.equal(ok.status, 0, ok.out);
  assert.ok(ok.restarted && ok.running);
  assert.match(ok.out, /OK: adguard-adguard-1 may start as it is \(loopback bindings/);
  assert.match(ok.out, /started adguard-adguard-1 \(Tailscale address 100\.100\.1\.5 is up\)/);
  assert.match(ok.calls, /docker start a{64}/, "by id");
  assert.doesNotMatch(ok.calls, /docker (run --rm --network none --user 0:0 --cap-drop ALL --cap-add CHOWN|compose|rm|network (create|rm)|volume (create|rm)|stop)/, "it only starts");
  const running = runBoot([], { ...BOOT, running: true });
  assert.equal(running.status, 0);
  assert.match(running.out, /already running/);
  assert.ok(!running.restarted);
  for (const [label, s, re3] of [
    ["tailscale has another address", { ...BOOT, tsip: "100.100.9.9" }, /were not both ready/],
    ["tailscale down", { ...BOOT, tsip: "" }, /were not both ready/],
    ["docker down", { ...BOOT, dockerDown: true }, /were not both ready/],
    ["no record", { ...BOOT, recordedTs: undefined }, /run install\.sh first/],
    ["not a tailnet address", { ...BOOT, recordedTs: "192.168.1.5" }, /not a Tailscale address/],
    ["no recorded volume", { ...BOOT, recorded: undefined }, /no recorded data volume/],
    ["no container", { ...BOOT, existed: false }, /there is no adguard-adguard-1 container/],
    ["not ours", { ...BOOT, clabels: "other|" }, /does not carry the compose project and homelab\.owner labels/],
    ["restart policy", { ...BOOT, policy: "always" }, /restart policy is 'always'/],
    ["wide bindings", { ...BOOT, saved: "3000/tcp=127.0.0.1:3000 5353/tcp=0.0.0.0:53 5353/udp=0.0.0.0:53 " }, /not exactly loopback/],
    ["an open admin page (no account)", { ...BOOT, config: "open" }, /config is 'open'/],
    ["direct routing", { ...BOOT, dockerdArgs: "--allow-direct-routing" }, /--allow-direct-routing/],
    ["the config cannot be read", { ...BOOT, configUnreadable: true }, /config is 'unknown'/],
  ]) {
    const r = runBoot([], s);
    assert.equal(r.status, 1, `${label}: ${r.out}`);
    assert.match(r.out, re3, label);
    assert.ok(!r.restarted && !r.running, `${label}: stays stopped`);
    assert.doesNotMatch(r.calls, /docker start/, label);
  }
});

test("boot.sh: a container published on the Tailscale address comes back only with the owner's grant and unexpired evidence for this very container; no waiver exists", bashOpts, () => {
  const ok = runBoot([], BOOT_ON);
  assert.equal(ok.status, 0, ok.out);
  assert.ok(ok.restarted);
  assert.match(ok.out, /tailnet bindings/);
  for (const [label, s, why] of [
    ["no grant", { ...BOOT_ON, grant: false }, /grant has not been confirmed/],
    ["no evidence", { ...BOOT_ON, evidence: false }, /no valid, unexpired client-source evidence/],
    ["expired evidence", { ...BOOT_ON, evidence: { expires: nowS() - 1 } }, /no valid, unexpired client-source evidence/],
    ["evidence of a recreated container", { ...BOOT_ON, evidence: { container: "c-id-9" } }, /no valid, unexpired client-source evidence/],
    ["evidence of another device", { ...BOOT_ON, evidence: { device: "100.101.7.7" } }, /no valid, unexpired client-source evidence/],
    ["evidence of another volume", { ...BOOT_ON, evidence: { volume: "adguard_adguard-restored" } }, /no valid, unexpired client-source evidence/],
    ["a config that is not the reviewed one", { ...BOOT_ON, config: FIXTURE(true, SEEDED({ fb: ["8.8.4.4"] })) }, /not the reviewed one/],
    ["no recorded device", { ...BOOT_ON, device: undefined }, /missing or invalid devices.list/],
  ]) {
    const r = runBoot([], s);
    assert.equal(r.status, 1, `${label}: ${r.out}`);
    assert.match(r.out, why, label);
    assert.ok(!r.restarted && !r.running, `${label}: stays stopped`);
  }
  assert.doesNotMatch(uncommented(read(`${dir}/boot.sh`)) + uncommented(read(`${dir}/validate.sh`)), /HOMELAB_ADGUARD_NO_|waiver/i);
});

test("boot.sh --stop and the unit's stop verify the ownership label and the container id", bashOpts, () => {
  const ok = runBoot(["--stop"], { ...BOOT, running: true });
  assert.equal(ok.status, 0, ok.out);
  assert.match(ok.out, /stopped adguard-adguard-1 \(checked\)/);
  assert.ok(ok.stopped && !ok.running);
  assert.match(ok.calls, /docker stop a{64}/, "by id, not by name");
  assert.doesNotMatch(ok.calls, /docker stop adguard-adguard-1/);
  const foreign = runBoot(["--stop"], { ...BOOT, running: true, clabels: "other|" });
  assert.equal(foreign.status, 1);
  assert.match(foreign.out, /does not carry this script's labels; it was not touched/);
  assert.ok(!foreign.stopped && foreign.running, "left alone");
  const stuck = runBoot(["--stop"], { ...BOOT, running: true, stopFails: true });
  assert.equal(stuck.status, 1);
  assert.match(stuck.out, /STILL RUNNING/);
  assert.equal(runBoot(["--stop"], { ...BOOT, existed: false }).status, 0, "nothing to stop is not an error");
  assert.equal(runBoot(["--bogus"], BOOT).status, 1);
  const busy = runBoot([], { ...BOOT, lockBusy: true });
  assert.equal(busy.status, 1, "the same lock as install.sh");
  assert.ok(!busy.restarted);
});

const gitModes = spawnSync("git", ["ls-files", "-s", "--", `${dir}/install.sh`, `${dir}/boot.sh`, `${dir}/validate.sh`], { cwd: repo, encoding: "utf8" });
test("the unit runs boot.sh through /bin/bash (start and stop), and the scripts are mode 100755 in git", { skip: gitModes.status === 0 && gitModes.stdout.trim() ? false : "not a git checkout" }, () => {
  const unit = uncommented(read(`${dir}/homelab-adguard.service`));
  assert.match(unit, /^ExecStart=\/bin\/bash \S+\/deploy\/homelab\/adguard\/boot\.sh$/m);
  assert.match(unit, /^ExecStop=\/bin\/bash \S+\/deploy\/homelab\/adguard\/boot\.sh --stop$/m);
  assert.doesNotMatch(unit, /docker stop|ExecStart=\S*boot\.sh/, "no stop by name, no direct execution that depends on the mode");
  const modes = Object.fromEntries(gitModes.stdout.trim().split("\n").map((l) => { const m = l.match(/^(\d+) \S+ \d\t(.*)$/); return [m[2].split("/").pop(), m[1]]; }));
  assert.deepEqual(modes, { "install.sh": "100755", "boot.sh": "100755", "validate.sh": "100755" });
});

// ---- The documents. ----
test("docs: README records the design call and covers the wizard ports, loopback first, the grant, the probe, boot and what is unverified; the checklist and rollout are marked NOT RUN / not approved", () => {
  for (const t of [/web interface port 3000 and DNS server port 5353/, /Afterwards check the login page/, /## Design notes/, /## Client addresses/, /## Start at boot/, /## Tailnet access rules/, /never changes/i, /Put the test device back/, /### Restore/,
    /--confirm-grant/, /--check-clients/, /--validate/, /Known limits/, /has \*\*not\*\* been verified|NOT RUN/, /Never do that/, /correlated probe/, /config-check\.py/, /one validator|One validator/, /no waiver/i, /nothing is ever rolled back by port/, /unauthorised/i, /times? ?out|timeout/]) assert.match(readme, t);
  assert.doesNotMatch(readme, /--admin-account-exists|NET_BIND_SERVICE` is added/);
  assert.doesNotMatch(readme + checklist + rollout + text + dnsText, /ingress\.nft\.in|NO_INGRESS_FILTER|client-source-bad|client-source-ok|nft (-f|delete|list)|## Ingress filter|--print-ingress`? to|--check-ingress`?\./, "the nft gate and its waiver are not described as in use");
  assert.match(checklist, /ALL NOT RUN/);
  assert.match(checklist, /other device/i);
  for (const t of [/dig \+tcp/, /Malicious-domain blocking/, /original-DNS restore/, /Reboot, only when you choose/, /If it will not start/, /Expected/, /--confirm-grant/, /--check-clients/, /timeout/, /connection refused/i, /nslookup <nonce>\.adguard-check\.invalid/, /--validate/]) assert.match(checklist, t);
  assert.match(rollout, /needs your separate approval/i);
  assert.match(rollout, /## Rollback/);
  assert.match(rollout, /rehears/i);
  assert.doesNotMatch(readme + checklist + rollout, /verified working|has been verified|tests? passed/i, "nothing claims a real run");
});
test("docs: every inline command that touches Docker, nft, systemd or the install script starts with sudo (or sets an environment variable for it)", () => {
  for (const [n, t] of [["README", readme], ["checklist", checklist]]) {
    for (const m of t.matchAll(/`((?:sudo )?(?:docker |nft |systemctl (?!status)|deploy\/homelab\/adguard\/install\.sh)[^`]*)`/g)) {
      assert.match(m[1], /^sudo /, `${n}: '${m[1]}' lacks sudo`);
    }
  }
});

test("named clients run the Python parser, membership and evidence tests", bashOpts, () => {
  const result = spawnSync("python3", ["-I", join(repo, dir, "test_config_check.py")], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
});

const tablet = "100.101.2.10", pc = "100.101.2.11";
const three = {
  ...ON, list: `phone ${DEVICE}\ntablet ${tablet}\npc ${pc}`,
  confirmed: `phone=${DEVICE},tablet=${tablet},pc=${pc}`,
  config: FIXTURE(true, SEEDED({ allowed: [DEVICE, tablet, pc, "127.0.0.1", "::1"] })),
};
const tabletProof = EVID({ name: "tablet", device: tablet, nonce: "abcdef123456" });
const pcProof = EVID({ name: "pc", device: pc, nonce: "123456abcdef" });

test("three devices seed exactly, grant includes names, a rename voids it", bashOpts, () => {
  const seeded = runInstall(["--apply-seed"], { ...READY, list: three.list });
  assert.equal(seeded.status, 0, seeded.out);
  assert.equal(seeded.config, three.config);
  assert.equal(seeded.configBefore, FIXTURE());
  const grant = runInstall(["--confirm-grant"], three);
  assert.match(grant.state["grant-confirmed"], new RegExp(`^${three.confirmed} ${TS} `));
  const renamed = runInstall([], { ...three, list: three.list.replace("pc", "laptop") });
  assert.equal(renamed.bind, "127.0.0.1", renamed.out);
  assert.match(renamed.out, /grant is not confirmed/);
  for (const args of [["--check-clients"], ["--check-clients", "../pc"]]) {
    const bad = runInstall(args, three);
    assert.notEqual(bad.status, 0);
    nothingStarted(bad);
  }
});

test("missing, expired or reused evidence for one of three means loopback and no boot", bashOpts, () => {
  const good = { ...three, proofs: { tablet: tabletProof, pc: pcProof }, recordedTs: TS, running: false };
  const boot = runBoot([], good);
  assert.equal(boot.status, 0, boot.out);
  for (const change of [null, { checked: 100, expires: 604900 }, { nonce: NONCE }, { name: "phone" }]) {
    const proofs = { tablet: tabletProof };
    if (change) proofs.pc = JSON.stringify({ ...JSON.parse(pcProof), ...change });
    const scenario = { ...good, proofs };
    const denied = runBoot([], scenario);
    assert.notEqual(denied.status, 0);
    nothingStarted(denied);
    const result = runInstall([], scenario);
    assert.equal(result.bind, "127.0.0.1", result.out);
    assert.match(result.out, /pc needs a fresh check/);
  }
});

test("one named challenge at a time, stopped between successes, published only after all pass", bashOpts, () => {
  const check = (changes) => runInstall(["--check-clients", "phone"], {
    ...three, evidence: false, querylog: qline(DEVICE), ...changes,
  });
  const first = check({});
  assert.equal(first.status, 0, first.out);
  assert.ok(!first.running && first.stopped);
  assert.match(first.out, /tablet needs a fresh check/);
  assert.equal(JSON.parse(first.state["client-source-phone.json"]).name, "phone");
  const second = runInstall(["--check-clients", "tablet"], {
    ...three, evidence: false, querylog: qline(tablet),
  });
  assert.equal(second.status, 0, second.out);
  assert.ok(second.stopped && !second.running);
  assert.match(second.out, /from tablet/);
  assert.equal(second.state["client-source-phone.json"], null);
  const proofs = { tablet: tabletProof, pc: pcProof };
  const last = check({ proofs, running: false, logAfterStop: true });
  assert.equal(last.status, 0, last.out);
  assert.ok(last.running && last.restarted);
  assert.equal(last.bind, TS);
  for (const querylog of [qline(tablet), qline(DEVICE) + qline("172.18.0.1"), qline(DEVICE, "abcdef123456")]) {
    const bad = check({ proofs, querylog });
    assert.notEqual(bad.status, 0);
    assert.equal(bad.bind, "127.0.0.1", bad.out);
    assert.equal(bad.state["client-source-phone.json"], null);
  }
});

test("failed Docker lookup between client checks cannot certify a stop", bashOpts, () => {
  for (const lookup of ["fail", "malformed", "multiple"]) {
    const r = runInstall(["--check-clients", "phone"], {
      ...three, proofs: { tablet: tabletProof }, querylog: qline(DEVICE), idLookup: lookup,
    });
    assert.notEqual(r.status, 0, r.out);
    assert.match(r.calls, /docker stop a{64}/);
    assert.match(r.out, /cannot confirm the state of adguard-adguard-1.*port 53/);
    assert.doesNotMatch(r.out, /stopped|Evidence stored/i);
    assert.equal(r.state["client-source-phone.json"], null);
    assert.ok(!r.restarted);
  }
});

test("failed Docker lookup during cleanup uses the verified id without claiming success", bashOpts, () => {
  const r = runInstall(["--check-clients", "phone"], {
    ...PRE, grant: true, signal: true, idLookup: "cleanup",
  });
  assert.equal(r.status, 130, r.out);
  assert.match(r.calls, /docker stop a{64}/);
  assert.match(r.out, /WARNING: cannot confirm.*port 53/);
  assert.doesNotMatch(r.out, /stopped/i);
  assert.ok(!r.running && !r.restarted);
});

test("unreadable Docker state or an unclean exit cannot prove a flush", bashOpts, () => {
  for (const inspectState of ["fail", "unknown", "restarting 0", "exited 137"]) {
    const r = runInstall(["--check-clients", "phone"], {
      ...PRE, grant: true, querylog: qline(DEVICE), inspectState,
    });
    assert.notEqual(r.status, 0, r.out);
    assert.doesNotMatch(r.out, /stopped|Evidence stored/i);
    assert.equal(r.state["client-source-phone.json"], null);
    assert.ok(!r.restarted);
  }
});

test("a new log may appear during the wait but must be readable after the flush", bashOpts, () => {
  const r = runInstall(["--check-clients", "phone"], {
    ...PRE, grant: true, probeWait: 5, buffer: qline(DEVICE),
  });
  assert.equal(r.status, 0, r.out);
  assert.match(r.calls, /tail -n 2000[\s\S]*sleep 5[\s\S]*docker stop a{64}/);
  assert.ok(r.stopped && r.restarted && r.running);
});

test("a conflicting source buffered until the final flush vetoes evidence", bashOpts, () => {
  const r = runInstall(["--check-clients", "phone"], {
    ...ON, querylog: qline(DEVICE), buffer: qline(tablet),
  });
  assert.notEqual(r.status, 0, r.out);
  assert.match(r.out, /NOT OK: .*100\.101\.2\.10/);
  assert.match(r.calls, /tail -n 2000[\s\S]*docker stop a{64}[\s\S]*cat "\$file"/);
  assert.equal(r.state["client-source-phone.json"], null);
  assert.equal(r.bind, "127.0.0.1");
  assert.ok(!r.restarted);
});

test("the full log must be readable and complete even after a matching row", bashOpts, () => {
  for (const extra of [
    { buffer: '{"IP":' }, { buffer: qline(DEVICE).trimEnd() }, { finalReadFail: true },
    { querylog: qline(tablet) + qline(DEVICE, "abcdef123456").repeat(2001) + qline(DEVICE) },
  ]) {
    const r = runInstall(["--check-clients", "phone"], { ...ON, querylog: qline(DEVICE), ...extra });
    assert.notEqual(r.status, 0, r.out);
    assert.equal(r.state["client-source-phone.json"], null);
    assert.equal(r.bind, "127.0.0.1");
    assert.ok(!r.restarted);
  }
});

test("admin port: custom wizard and normal container leave the service on 3000 alone", bashOpts, () => {
  const r = runInstall([], { webPort: "3010", occ3000: "127.0.0.1:3000", wizard: true,
    wizardConfig: FIXTURE(), before: serveJson({ 9443: "http://127.0.0.1:3000" }) });
  assert.equal(r.status, 0, r.out);
  assert.ok(r.wizardRan && r.wizardRemoved && r.running);
  assert.equal(r.state["web-port"], "3010");
  assert.match(r.calls, / -p 127\.0\.0\.1:3010:3000 /);
  assert.match(r.calls, /bind=127\.0\.0\.1 web=3010/);
  assert.match(r.calls, /ss -ltnH sport = :3010/);
  assert.match(r.calls, /curl .*http:\/\/127\.0\.0\.1:3010\//);
  assert.doesNotMatch(r.calls, /ss .*:3000\n|curl .*:3000\/|docker (stop|rm -f) (?!w-id-1)/);
  assert.match(r.out, /localhost:3010.*admin page on port 3000, DNS on port 5353/);
  assert.match(r.out, /Private: Docker publishes 127\.0\.0\.1:3010 and 127\.0\.0\.1:53/);
  noDown(r);
});

test("admin port: invalid input, occupied ports, failed probes and mismatched records fail closed", bashOpts, () => {
  for (const webPort of ["", "0", "53", "1023", "5353", "65536", "03010", "3010/tcp", "3010\n3000", "1+3010"]) {
    const r = runInstall([], { webPort });
    assert.equal(r.status, 1, webPort);
    assert.match(r.out, /invalid HOMELAB_ADGUARD_WEB_PORT/);
    nothingStarted(r);
    assert.equal(r.state["web-port"], null);
  }
  for (const options of [
    { webPort: "3010", occ3010: "127.0.0.1:3010" }, { webPort: "3010", ssFail: "web" },
    { occ3000: "127.0.0.1:3000" }, { webRecord: "" }, { webRecord: "3000\n3010" },
    { ...READY, webRecord: "3010", webPort: "3000" }, { ...READY, webPort: "3010" },
    { ...READY, webRecord: "3010", dockerWeb: "3000" },
    { ...READY, webRecord: "3010", bindings: "3000/tcp=127.0.0.1:3000 " },
  ]) {
    const r = runInstall([], options);
    assert.equal(r.status, 1, r.out);
    nothingStarted(r);
    assert.doesNotMatch(r.calls, /docker (stop|rm|run -d)|serve --bg/);
  }
  const bad = runInstall([], { webPort: "3010", wizard: true, wizardPort: "3000", wizardConfig: FIXTURE() });
  assert.equal(bad.status, 1);
  assert.ok(bad.wizardRemoved && !bad.running);
  assert.match(bad.out, /unexpected setup container binding/);
});

test("admin port: persisted port survives validation, boot and volume recovery", bashOpts, () => {
  const custom = { webRecord: "3010", occ3000: "127.0.0.1:3000" };
  const legacy = runInstall([], READY);
  assert.equal(legacy.status, 0, legacy.out);
  assert.equal(legacy.state["web-port"], "3000");
  const boot = runBoot([], { ...BOOT_ON, ...custom });
  assert.equal(boot.status, 0, boot.out);
  assert.ok(boot.restarted);
  assert.match(boot.calls, /ss -ltnH sport = :3010/);
  assert.equal(runInstall(["--validate"], { ...ON, ...custom }).status, 0);
  for (const bad of [{ webPort: "3000" }, { dockerWeb: "3000" }, { webRecord: "5353" },
    { webRecord: undefined, dockerWeb: "3010" }, { ssFail: "web" }, { occ3010: "127.0.0.1:3010" }]) {
    const options = { ...BOOT, ...custom, ...bad };
    for (const r of [runBoot([], options), runInstall(["--validate"], options)]) {
      assert.equal(r.status, 1, r.out);
      nothingStarted(r);
    }
  }
  const volume = "adguard_adguard-restored";
  const restored = runInstall([], { ...READY, ...custom, running: false, volumes: volume, useVolume: volume, upVolume: volume });
  assert.equal(restored.status, 0, restored.out);
  assert.match(restored.calls, /volume=adguard_adguard-restored .*web=3010/);
});

test("admin port: seed rollback rechecks the original port before any restart", bashOpts, () => {
  const custom = { webRecord: "3010", occ3000: "127.0.0.1:3000" };
  const seed = { ...READY, ...custom, device: DEVICE, postSeedSed: "s#tls://one.one.one.one#8.8.8.8#" };
  const rollback = runInstall(["--apply-seed"], seed);
  assert.equal(rollback.status, 1, rollback.out);
  assert.ok(rollback.seedRestored && rollback.restarted && rollback.running, rollback.out);
  const drift = runInstall(["--apply-seed"], { ...seed, portDrift: "3000" });
  assert.ok(drift.seedRestored && !drift.restarted && !drift.running, drift.out);
  assert.match(drift.out, /recorded web-port differs/);
});

test("admin port: failed source checks keep the selected mapping during loopback recovery", bashOpts, () => {
  const custom = { webRecord: "3010", occ3000: "127.0.0.1:3000" };
  const recovery = runInstall(["--check-clients", "phone"], { ...PRE, ...custom, grant: true, querylog: "" });
  assert.equal(recovery.status, 1, recovery.out);
  assert.ok(recovery.running && recovery.bind === "127.0.0.1", recovery.out);
  assert.match(recovery.calls, /bind=127\.0\.0\.1 web=3010/);
});

test("admin port: Serve uses the selected proxy, including the fresh wizard conflict check", bashOpts, () => {
  const target = "http://127.0.0.1:3010";
  const after = AFTER.replace(":3000", ":3010");
  const wizard = runInstall([], { webPort: "3010", before: serveJson({ 8443: "http://localhost:3010/setup" }) });
  assert.equal(wizard.status, 1);
  assert.match(wizard.out, /already proxies to 127\.0\.0\.1:3010/);
  nothingStarted(wizard);
  const s = { ...ON, webRecord: "3010", after };
  const ok = runInstall(["--serve"], s);
  assert.equal(ok.status, 0, ok.out);
  assert.ok(ok.calls.includes("tailscale serve --bg --https=4443 " + target));
  for (const before of [AFTER, serveJson({ 8443: target })]) {
    const conflict = runInstall(["--serve"], { ...s, before });
    assert.equal(conflict.status, 1, conflict.out);
    assert.doesNotMatch(conflict.calls, /serve --bg|serve reset|--https=4443 off/);
  }
});

test("household policy and independent lifecycle (simulated Docker and network)", bashOpts, () => {
  const r = spawnSync("python3", ["-I", join(repo, dir, "test_lan.py"), "-v"], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /test_tailnet_and_lan_matrix/);
});

test("LAN boot dispatches before any Tailscale wait or shared lock (stand-in)", bashOpts, () => {
  const { tmp, env } = setup({ tsip: "", lockBusy: true });
  try {
    copyFileSync(join(repo, dir, "boot.sh"), join(tmp, "boot.sh"));
    write(join(tmp, "lan.py"), "import sys\nprint(sys.argv[1:])\n");
    const r = spawnSync("bash", [join(tmp, "boot.sh"), "--lan"], { env, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), "['--health']");
    assert.ok(!existsSync(join(tmp, "calls.log")));
  } finally { rmSync(tmp, { recursive: true, force: true }); }
  const service = read(`${dir}/homelab-adguard-lan.service`);
  assert.match(service, /boot\.sh --lan/);
  assert.doesNotMatch(service, /tailscale|homelab-adguard\.service/);
});

test("LAN health and reminder units use the reviewed checkout", () => {
  const boot = "ExecStart=/bin/bash /opt/homelab-adguard/deploy/homelab/adguard/boot.sh";
  for (const [suffix, option] of [["-lan", " --lan"], ["-reminder", " --warn-clients"], ["", ""]]) {
    const unit = read(dir + "/homelab-adguard" + suffix + ".service");
    assert.deepEqual(unit.match(/^ExecStart=.*$/gm), [boot + option]);
  }
});

test("Tailscale renewal and failed challenges stop only Tailscale (simulated Docker)", bashOpts, () => {
  for (const source of [DEVICE, "172.18.0.1"]) {
    const r = runInstall(["--check-clients", "phone"], { ...ON, querylog: qline(source) });
    assert.equal(r.status, source === DEVICE ? 0 : 1, r.out);
    const stops = r.calls.match(/^docker stop .*$/gm) ?? [];
    assert.ok(stops.length > 0, r.calls);
    for (const stop of stops) assert.equal(stop, "docker stop " + CID);
    assert.doesNotMatch(r.calls, /adguard-lan|--stop-lan/);
  }
});

test("LAN off keeps the three-device grant, expiry, binding and admin recovery", bashOpts, () => {
  const scenario = { ...three, recordedTs: TS, running: false, webRecord: "3010", proofs: { pc: pcProof, tablet: tabletProof } };
  const ok = runBoot([], scenario);
  assert.equal(ok.status, 0, ok.out);
  assert.equal(ok.bind, TS);
  assert.ok(ok.restarted);
  assert.equal(ok.state["web-port"], "3010");
  assert.doesNotMatch(ok.calls, /adguard-lan|resolvectl/);
  for (const change of [{ confirmed: "phone=" + DEVICE }, { evidence: false },
    { evidence: EVID({}, nowS() - 604801) }, { dockerWeb: "3000" }]) {
    const r = runBoot([], { ...scenario, ...change });
    assert.notEqual(r.status, 0);
    nothingStarted(r);
  }
  const soon = runBoot(["--warn-clients"], { ...BOOT_ON, evidence: EVID({}, nowS() - 5 * 86400 - 10) });
  assert.equal(soon.status, 0, soon.out);
  assert.match(soon.out, /renew phone within 48 hours/);
  nothingStarted(soon);
});

test("LAN Compose publishes only IPv4 DNS, with its own volume and no admin mapping", { skip: !hasCompose }, () => {
  const r = spawnSync("docker", ["compose", "-f", `${dir}/compose.lan.yml`, "-f", `${dir}/compose.dns.yml`,
    "config", "--format", "json"], { cwd: repo, env: { ...process.env, HOMELAB_ADGUARD_DNS_BIND: "192.168.1.210" }, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const config = JSON.parse(r.stdout);
  const svc = config.services.adguard;
  assert.equal(config.name, "adguard-lan");
  assert.equal(config.volumes.data.name, "adguard-lan-data");
  assert.equal(svc.restart, "no");
  assert.deepEqual(svc.ports.map(p => [p.host_ip, String(p.published), p.target, p.protocol]).sort(),
    [["192.168.1.210", "53", 5353, "tcp"], ["192.168.1.210", "53", 5353, "udp"]]);
});
