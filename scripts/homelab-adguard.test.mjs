// Checks AdGuard Home's homelab files keep the private-by-default rules, and runs its install script and boot script
// against stand-in commands. The text checks, the awk and python checks and the stand-in runs work everywhere with bash,
// awk and python3; the rendered check needs `docker compose` (on the Lenovo, not on the Windows desktop) and only renders.
// NOTHING here talks to a real Docker, Tailscale, nft or AdGuard: the stand-ins answer from each scenario, and the config
// the patch tests use is a FIXTURE modelled on AdGuard's documented keys, not a file written by a real AdGuard.
//
// Stand-ins cannot prove what a real kernel does: that the host's port 53 is bound to the stated address only, that the
// image's binary starts with every capability dropped, that ingress.nft.in blocks what it says, that AdGuard sees the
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
  assert.deepEqual(ports, ["127.0.0.1:3000:3000/tcp"], "compose.yml publishes only the admin page, on loopback");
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
  assert.deepEqual(svc.cap_drop, ["ALL"]);
  assert.equal(svc.cap_add, undefined);
  assert.equal(svc.restart, "no");
});

test("fallback image and boot files: same pinned digest, no package installs; the unit waits for Tailscale and Docker; the grants example is narrow", () => {
  const df = read(`${dir}/image/Dockerfile`);
  const digests = df.match(/sha256:[0-9a-f]{64}/g);
  assert.ok(digests.length >= 2 && digests.every((d) => d === text.match(/sha256:[0-9a-f]{64}/)[0]), "the derived image is built from the digest compose.yml pins");
  assert.doesNotMatch(uncommented(df), /apk |apt|curl|wget|setcap|ADD http/, "no package or network input");
  assert.match(df, /COPY --from=upstream/);
  assert.match(read(`${dir}/compose.nocap.yml`), /NOT RUN/);
  const unit = uncommented(read(`${dir}/homelab-adguard.service`));
  assert.match(unit, /After=network-online\.target docker\.service tailscaled\.service/);
  assert.match(unit, /Requires=docker\.service/);
  assert.match(unit, /ExecStart=\S+\/boot\.sh/);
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
  assert.equal(py(["funnel"], JSON.stringify({ AllowFunnel: { [`${HOST}:443`]: true } })).status, 0);
  assert.equal(py(["funnel"], BEFORE).status, 1);
  assert.equal(py(["proxies", "http://127.0.0.1:3000", "http://localhost:3000"], AFTER).status, 0);
  assert.equal(py(["proxies", "http://127.0.0.1:3000"], BEFORE).status, 1);
  assert.equal(py(["host"], '{"Self":{"DNSName":"homelab.tail-test.ts.net."}}').out, HOST);
  const files = { before: BEFORE };
  assert.equal(py(["delta", "@before", `${HOST}:4443`, "4443", P], AFTER, files).status, 0, "before plus exactly ours");
  const dropped = serveJson({ 443: MCPORTS[443], 3443: MCPORTS[3443], 5443: "http://127.0.0.1:5678", 4443: P });
  assert.equal(py(["delta", "@before", `${HOST}:4443`, "4443", P], dropped, files).status, 1, "another address went missing");
  assert.equal(py(["delta", "@before", `${HOST}:4443`, "4443", P], BEFORE, files).status, 1, "ours is not there");
});

// ---- The install script, run against stand-in commands (no Docker, no root, nothing installed). ----
const pinned = text.match(/sha256:[0-9a-f]{64}/)[0];
const name = "adguard-adguard-1";
const D = "$";
const NETS = "adguard_adguard|adguard_adguard ";
const NFT = `table inet homelab_adguard {\n chain input {\n  iifname "tailscale0" ip saddr ${DEVICE} ip daddr ${TS} meta l4proto { tcp, udp } th dport 53 accept\n  ip daddr ${TS} meta l4proto { tcp, udp } th dport 53 drop\n }\n chain forward {\n  iifname "tailscale0" ip saddr ${DEVICE} accept\n  ct status dnat drop\n }\n}\n`;
const stubs = {
  id: String.raw`echo "$SC_UID"`,
  sleep: "true",
  flock: String.raw`[ "$SC_LOCK_BUSY" != 1 ]`,
  ps: String.raw`echo "/usr/bin/dockerd -H fd:// $SC_DOCKERD_ARGS"`,
  nft: String.raw`if [ "$SC_NFT_LOADED" = 1 ]; then printf '%s' "$SC_NFT_TEXT"; else exit 1; fi`,
  ss: String.raw`up=0; if [ -f "$SC_DIR/up" ] && [ "$SC_NO_LISTENER" != 1 ]; then up=1; fi
bind=127.0.0.1; [ ! -f "$SC_DIR/bind" ] || bind="$(cat "$SC_DIR/bind")"
lines() { for l in $2; do echo "$1 0 4096 $l 0.0.0.0:*"; done; }
mine() { if [ "$up" = 1 ]; then if [ -n "$SC_LISTEN53" ]; then [ "$SC_LISTEN53" = none ] || lines "$1" "$SC_LISTEN53"; else lines "$1" "$bind:53"; fi; fi; }
case "$*" in
  *-lunH*:53*) [ "$SC_SS_FAIL" != udp53 ] || exit 1; lines UNCONN "127.0.0.53%lo:53 127.0.0.54:53"; mine UNCONN; lines UNCONN "$SC_OCC53U";;
  *-ltnH*:53*) [ "$SC_SS_FAIL" != tcp53 ] || exit 1; lines LISTEN "127.0.0.53%lo:53 127.0.0.54:53"; mine LISTEN; lines LISTEN "$SC_OCC53T";;
  *-ltnH*:3000*) [ "$SC_SS_FAIL" != web ] || exit 1; [ "$up" = 0 ] || lines LISTEN "$SC_LISTEN3000"; lines LISTEN "$SC_OCC3000";;
esac`,
  docker: String.raw`cid=c-id-1; nid=n-id-1
exists() { [ -f "$SC_DIR/created" ] || [ -f "$SC_DIR/up" ] || { [ "$SC_EXISTED" = 1 ] && [ ! -f "$SC_DIR/removed" ]; }; }
netexists() { [ -f "$SC_DIR/netcreated" ] || { [ "$SC_NETEXISTS" = 1 ] && [ ! -f "$SC_DIR/netremoved" ]; }; }
bind=127.0.0.1; [ ! -f "$SC_DIR/bind" ] || bind="$(cat "$SC_DIR/bind")"
case "$*" in
  "compose version") exit 0;;
  "version --format"*) echo "$SC_ENGINE";;
  *" up --no-start"*) if [ "$SC_CREATE_FAILS" = 1 ]; then netexists || touch "$SC_DIR/netcreated"; exit 1; fi; touch "$SC_DIR/created" "$SC_DIR/netcreated";;
  *" up -d"*) [ "$SC_UP_FAILS" != 1 ] || exit 1; touch "$SC_DIR/up"; echo "$HOMELAB_ADGUARD_DNS_BIND" > "$SC_DIR/bind"; echo "volume=$HOMELAB_ADGUARD_DATA_VOLUME uid=$HOMELAB_ADGUARD_UID bind=$HOMELAB_ADGUARD_DNS_BIND" >> "$SC_DIR/calls.log";;
  *" down"*) echo "COMPOSE DOWN" >> "$SC_DIR/calls.log";;
  *" logs"*) echo "(logs)";;
  "stop "*) [ "$SC_STOP_FAILS" = 1 ] || rm -f "$SC_DIR/up"; touch "$SC_DIR/stopped";;
  "start "*) [ "$SC_START_FAILS" != 1 ] || exit 1; touch "$SC_DIR/up"; touch "$SC_DIR/restarted";;
  "rm -f "*) [ "$SC_RM_FAILS" = 1 ] || { touch "$SC_DIR/removed"; rm -f "$SC_DIR/created" "$SC_DIR/up"; };;
  "network rm "*) touch "$SC_DIR/netremoved"; rm -f "$SC_DIR/netcreated";;
  "network ls"*) if netexists; then echo $nid; fi;;
  "network inspect"*"json .Options"*) if [ -n "$SC_NETOPTS" ]; then echo "$SC_NETOPTS"; else echo '{}'; fi;;
  "network inspect"*Labels*) echo "$SC_NLABEL";;
  "volume inspect"*Labels*) echo "${D}{SC_PROJECT:-<no value>}";;
  "volume inspect"*) if [ -f "$SC_DIR/dataconf/AdGuardHome.yaml" ] && [ "$3" = adguard_adguard-data ]; then exit 0; fi; case " $SC_VOLUMES " in *" $3 "*) exit 0;; *) exit 1;; esac;;
  "image inspect adguard/adguardhome:"*) [ "$SC_IMAGE_MISSING" != 1 ];;
  "pull "*) [ "$SC_PULL_FAILS" != 1 ];;
  "run "*seed.awk*)
     [ "$SC_PATCH_FAILS" != 1 ] || exit 1
     script=""; prev=""; frag=""; sa=""; la=""
     for a in "$@"; do
       [ "$prev" != "-c" ] || script="$a"
       case "$a" in *:/tmp/frag:ro) frag="${D}{a%:/tmp/frag:ro}";; *:/tmp/seed.awk:ro) sa="${D}{a%:/tmp/seed.awk:ro}";; *:/tmp/list.awk:ro) la="${D}{a%:/tmp/list.awk:ro}";; esac
       prev="$a"
     done
     cp "$frag" "$SC_DIR/frag.seen"; cp "$SC_DIR/dataconf/AdGuardHome.yaml" "$SC_DIR/config.before-seed"
     script="$(printf '%s' "$script" | sed -e "s#/data/conf#$SC_DIR/dataconf#g" -e "s#/tmp/seed.awk#$sa#g" -e "s#/tmp/list.awk#$la#g" -e "s#/tmp/frag#$frag#g")"
     bash -c "$script" sh "${D}{@: -1}" || exit 1;;
  "run "*querylog.json*) if [ -f "$SC_DIR/querylog.json" ]; then cat "$SC_DIR/querylog.json"; else echo __NO_LOG__; fi;;
  "run "*"--cap-add CHOWN"*) [ "$SC_CHOWN_FAILS" != 1 ] || exit 1; echo "${D}{SC_HANDED:-0}";;
  "run "*"test -s"*) [ "$SC_HAS_DATA" != 0 ];;
  "run "*__NO_CONFIG__*) [ "$SC_CONFIG_UNREADABLE" != 1 ] || exit 1; if [ -f "$SC_DIR/dataconf/AdGuardHome.yaml" ]; then cat "$SC_DIR/dataconf/AdGuardHome.yaml"; else echo __NO_CONFIG__; fi;;
  "run "*) exit 0;;
  "ps -a --filter network="*) if [ -n "$SC_MEMBERS" ]; then printf '%s\n' $SC_MEMBERS; else echo ${name}; fi;;
  "ps -a --filter volume="*) printf '%s\n' ${name} $SC_VOLUME_USERS;;
  "ps -a -q --filter id="*) if [ -f "$SC_DIR/removed" ] && [ "$SC_RM_FAILS" != 1 ]; then :; elif exists; then echo $cid; fi;;
  "ps -a -q"*) [ "$SC_PS_FAIL" != 1 ] || exit 1; if exists; then echo $cid; fi;;
  "ps -q"*) if [ -f "$SC_DIR/up" ]; then echo $cid; fi;;
  *"Config.Labels"*) echo "$SC_CLABELS";;
  *" id -u"*) echo "${D}{SC_CONTAINER_UID:-$HOMELAB_ADGUARD_UID}";;
  *" id -g"*) echo "${D}{SC_CONTAINER_GID:-$HOMELAB_ADGUARD_UID}";;
  *"test -w"*) [ "$SC_WRITABLE" = 1 ];;
  *nslookup*) [ "$SC_LOOKUP" != 0 ];;
  *'"/data"'*) if [ -f "$SC_DIR/up" ] && [ -n "$SC_UP_VOLUME" ]; then echo "$SC_UP_VOLUME"; elif [ -f "$SC_DIR/up" ] && [ -n "$HOMELAB_ADGUARD_DATA_VOLUME" ]; then echo "$HOMELAB_ADGUARD_DATA_VOLUME"; else echo "${D}{SC_IN_USE:-adguard_adguard-data}"; fi;;
  *RestartPolicy*) echo "$SC_POLICY";;
  *NetworkSettings.Ports*) if [ -n "$SC_BINDINGS" ]; then echo "$SC_BINDINGS"; else echo "3000/tcp=127.0.0.1:3000 5353/tcp=$bind:53 5353/udp=$bind:53 "; fi;;
  *NetworkSettings.Networks*) echo "$SC_NETS";;
  *HostConfig.Privileged*) echo "$SC_POSTURE";;
  *Sysctls*) echo "$SC_SYSCTLS";;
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
  "status --json") echo '{"Self":{"DNSName":"homelab.tail-test.ts.net."}}';;
  "serve status --json") if [ -f "$SC_DIR/served" ]; then [ "$SC_STATUS_FAIL" != after ] || exit 1; printf '%s' "$SC_AFTER"; else [ "$SC_STATUS_FAIL" != before ] || exit 1; printf '%s' "$SC_BEFORE"; fi;;
  "serve status") echo "(status)";;
  "serve --bg"*) [ "$SC_PUBLISH_FAILS" != 1 ] || exit 1; touch "$SC_DIR/served";;
  *" off") [ "$SC_OFF_FAILS" != 1 ] || exit 1; rm -f "$SC_DIR/served";;
  *) true;;
esac`,
  getent: String.raw`case "$1" in passwd) [ -n "$SC_PASSWD" ] && echo "$SC_PASSWD" || exit 2;; group) [ -n "$SC_GROUP" ] && echo "$SC_GROUP" || exit 2;; esac`,
};
const COPIES = ["install.sh", "compose.yml", "compose.dns.yml", "seed-patch.awk", "seed-list.awk", "serve-json.py", "ingress.nft.in", "dns-seed.yaml"];

function stubDir(tmp) {
  for (const [cmd, b] of Object.entries(stubs)) {
    const p = join(tmp, cmd);
    write(p, `#!/usr/bin/env bash\necho "${cmd} $*" >> "$SC_DIR/calls.log"\n${b}\n`);
    chmodSync(p, 0o755);
  }
  return `${tmp}${process.platform === "win32" ? ";" : ":"}${process.env.PATH}`;
}
function runInstall(args, s = {}) {
  const tmp = mkdtempSync(join(tmpdir(), "adguard-install-")).replaceAll("\\", "/");
  const state = `${tmp}/state`;
  const installDir = s.seed === undefined ? join(repo, dir) : `${tmp}/copy`;
  if (s.seed !== undefined) {
    mkdirSync(installDir);
    for (const f of COPIES) copyFileSync(join(repo, dir, f), join(installDir, f));
    write(join(installDir, "dns-seed.yaml"), s.seed);
  }
  mkdirSync(state, { recursive: true });
  for (const [f, v] of Object.entries({ "data-volume": s.recorded, uid: s.recordedUid, "test-device": s.recordedDevice, "client-source-bad": s.clientBad ? "bad" : undefined })) if (v) write(`${state}/${f}`, `${v}\n`);
  if (s.config !== undefined) { mkdirSync(`${tmp}/dataconf`); write(`${tmp}/dataconf/AdGuardHome.yaml`, s.config === "ready" ? FIXTURE() : s.config === "seeded" ? FIXTURE(true, SEEDED()) : s.config === "open" ? FIXTURE(false) : s.config); }
  if (s.running) write(`${tmp}/up`, "");
  if (s.querylog !== undefined) write(`${tmp}/querylog.json`, s.querylog);
  if (s.daemonJson) write(`${tmp}/daemon.json`, s.daemonJson);
  const env = {
    ...process.env, PATH: stubDir(tmp), SC_DIR: tmp, SC_UID: String(s.uid ?? 0), SC_TSIP: s.tsip ?? TS, SC_EXISTED: s.existed ? "1" : "0", SC_NETEXISTS: s.existed || s.netExists ? "1" : "0",
    SC_NO_LISTENER: s.noListener ? "1" : "0", SC_LISTEN53: s.listen53 ?? "", SC_LISTEN3000: s.listen3000 ?? "127.0.0.1:3000", SC_OCC53T: s.occ53t ?? "", SC_OCC53U: s.occ53u ?? "", SC_OCC3000: s.occ3000 ?? "",
    SC_POLICY: s.policy ?? "no", SC_EXTRA_MOUNT: s.socket ? "/var/run/docker.sock" : "", SC_DIGEST: s.digest ?? pinned, SC_WRITABLE: s.writable === false ? "0" : "1", SC_HTTP: s.http ?? "302", SC_LOOKUP: s.lookup === false ? "0" : "1",
    SC_BEFORE: s.before ?? BEFORE, SC_AFTER: s.after ?? AFTER, SC_BINDINGS: s.bindings ?? "", SC_POSTURE: s.posture ?? "privileged=false drop=ALL add= opts=no-new-privileges:true", SC_SYSCTLS: s.sysctls ?? "0",
    SC_MEMBERS: s.members ?? "", SC_NETS: s.nets ?? NETS, SC_MOUNT_SET: s.mountSet ?? "volume:/data ", SC_DEVICES: s.devices ?? "", SC_CLABELS: s.clabels ?? `adguard|${OWNER}`, SC_NLABEL: s.nlabel ?? OWNER, SC_NETOPTS: s.netopts ?? "",
    SC_PS_FAIL: s.psFail ? "1" : "0", SC_CREATE_FAILS: s.createFails ? "1" : "0", SC_UP_FAILS: s.upFails ? "1" : "0", SC_START_FAILS: s.startFails ? "1" : "0", SC_STOP_FAILS: s.stopFails ? "1" : "0", SC_RM_FAILS: s.rmFails ? "1" : "0",
    SC_PROJECT: s.project ?? "", SC_HAS_DATA: s.hasData === false ? "0" : "1", SC_VOLUME_USERS: s.volumeUsers ?? "", SC_VOLUMES: s.volumes ?? "", SC_IN_USE: s.inUse ?? "", SC_UP_VOLUME: s.upVolume ?? "", SC_ENGINE: s.engine ?? "29.1.3",
    SC_STATUS_FAIL: s.statusFail ?? "", SC_PUBLISH_FAILS: s.publishFails ? "1" : "0", SC_PASSWD: s.passwd ?? "", SC_GROUP: s.group ?? "", SC_CHOWN_FAILS: s.chownFails ? "1" : "0", SC_HANDED: s.handed ?? "",
    SC_IMAGE_MISSING: s.imageMissing ? "1" : "0", SC_PULL_FAILS: s.pullFails ? "1" : "0", SC_OFF_FAILS: s.offFails ? "1" : "0", SC_PATCH_FAILS: s.patchFails ? "1" : "0", SC_CONFIG_UNREADABLE: s.configUnreadable ? "1" : "0",
    SC_CONTAINER_UID: s.containerUid ?? "", SC_CONTAINER_GID: s.containerGid ?? "", SC_LOCK_BUSY: s.lockBusy ? "1" : "0", SC_SS_FAIL: s.ssFail ?? "", SC_DOCKERD_ARGS: s.dockerdArgs ?? "", SC_NFT_LOADED: s.nft ? "1" : "0", SC_NFT_TEXT: s.nftText ?? NFT,
    HOMELAB_ADGUARD_UID: s.uidOverride ?? "", HOMELAB_ADGUARD_STATE_DIR: state, HOMELAB_ADGUARD_SERVE_BACKUP_DIR: `${tmp}/backups`, HOMELAB_ADGUARD_DOCKER_DAEMON_JSON: `${tmp}/daemon.json`,
    HOMELAB_ADGUARD_DATA_VOLUME: s.useVolume ?? "", HOMELAB_ADGUARD_TEST_DEVICE: s.device ?? "", HOMELAB_ADGUARD_NO_INGRESS_FILTER: s.waiver ?? "",
  };
  const r = spawnSync("bash", [join(installDir, "install.sh"), ...args], { encoding: "utf8", env });
  const tryRead = (f) => { try { return readFileSync(f, "utf8").replace(/\r\n/g, "\n"); } catch { return null; } };
  let saved = [];
  try { saved = readdirSync(`${tmp}/backups`).map((f) => readFileSync(`${tmp}/backups/${f}`, "utf8")); } catch { /* none saved */ }
  const result = {
    status: r.status, out: r.stdout + r.stderr, calls: tryRead(`${tmp}/calls.log`) ?? "", saved, config: tryRead(`${tmp}/dataconf/AdGuardHome.yaml`), configBefore: tryRead(`${tmp}/config.before-seed`), frag: tryRead(`${tmp}/frag.seen`),
    stopped: existsSync(`${tmp}/stopped`), restarted: existsSync(`${tmp}/restarted`), running: existsSync(`${tmp}/up`), removedContainer: existsSync(`${tmp}/removed`), netRemoved: existsSync(`${tmp}/netremoved`), bind: tryRead(`${tmp}/bind`)?.trim() ?? null,
    state: Object.fromEntries(["data-volume", "uid", "ts-ip", "test-device", "client-source-ok", "client-source-bad"].map((f) => [f, tryRead(`${state}/${f}`)?.trim() ?? null])),
  };
  rmSync(tmp, { recursive: true, force: true });
  return result;
}
const started = (r) => /up -d/.test(r.calls);
const noDown = (r) => assert.doesNotMatch(r.calls, /COMPOSE DOWN|volume rm/, "never a project-wide down, never a volume removal");
const READY = { config: "ready", existed: true, running: true, recorded: "adguard_adguard-data", recordedUid: "10060", inUse: "adguard_adguard-data" };
const ON = { ...READY, config: "seeded", nft: true, device: DEVICE };

test("install: refuses without root and refuses unknown or extra options, touching nothing", bashOpts, () => {
  const r = runInstall([], { uid: 1000 });
  assert.notEqual(r.status, 0);
  assert.match(r.out, /run it with sudo/);
  assert.doesNotMatch(r.calls, /docker|tailscale/, "nothing touched before the root check");
  for (const args of [["--publish"], ["--serve", "--yes"], ["--admin-account-exists"]]) {
    const bad = runInstall(args);
    assert.notEqual(bad.status, 0, args.join(" "));
    assert.doesNotMatch(bad.calls, /docker|tailscale/, args.join(" "));
  }
});

test("install: a first install is loopback-only for the admin page AND DNS (53 onto 5353), nothing added, no sysctl, restart no, nothing on Serve", bashOpts, () => {
  const r = runInstall([]);
  assert.equal(r.status, 0, r.out);
  assert.match(r.calls, /volume=adguard_adguard-data uid=10060 bind=127\.0\.0\.1/);
  assert.match(r.calls, /docker compose -f \S+\/compose\.yml -f \S+\/compose\.dns\.yml up -d/);
  for (const line of [/Answering: HTTP 302/, /DNS: host port 53 \(TCP and UDP\) on 127\.0\.0\.1 only, onto AdGuard's port 5353; listening: 127\.0\.0\.1:53/, /DNS is NOT on the Tailscale address yet\. Why: the admin account does not exist yet/,
    /Admin page listens on: 127\.0\.0\.1:3000/, /Private: Docker publishes 127\.0\.0\.1:3000 and 127\.0\.0\.1:53 \(TCP and UDP\) only/, /every capability dropped and none added, no sysctls, no-new-privileges, no devices/,
    /Image: the pinned digest/, /Restart policy: no/, /User: 10060:10060 \(no account on this machine\)/, /Admin account: not created yet/, /DNS port 5353/]) assert.match(r.out, line);
  assert.doesNotMatch(r.calls, /serve --bg|serve --https/);
  assert.doesNotMatch(r.out, /WARNING/);
  assert.equal(r.state["data-volume"], "adguard_adguard-data");
  assert.equal(r.state["ts-ip"], TS);
  assert.match(r.calls, /--user 0:0 --cap-drop ALL --cap-add CHOWN --cap-add DAC_READ_SEARCH --cap-add DAC_OVERRIDE --security-opt no-new-privileges:true --read-only/);
  noDown(r);
});

test("install: the script never sets a password, and never touches the firewall, DNS settings, systemd, Docker's daemon or Tailscale's own settings", () => {
  const live = uncommented(script);
  assert.doesNotMatch(live, /systemctl|resolvectl|resolv\.conf|iptables|nft (add|-f|delete|flush)|ufw|nmcli|netplan|dhcp|--accept-dns|--advertise-exit-node|tailscale (set|up|down|login|logout)|funnel (on|--)/i);
  assert.doesNotMatch(live, /bcrypt|htpasswd|password:|--password/i);
  assert.match(live, /tailscale ip -4/);
  assert.doesNotMatch(live, /docker compose[^\n]* down|volume rm|rm -rf/, "no project-wide down, no volume removal, no recursive delete");
});

test("install: DNS moves to the Tailscale address only for a reviewed config WITH the ingress filter loaded and direct routing off", bashOpts, () => {
  const on = runInstall([], ON);
  assert.equal(on.status, 0, on.out);
  assert.equal(on.bind, TS);
  assert.match(on.out, new RegExp(`Private: Docker publishes 127\\.0\\.0\\.1:3000 and ${re(TS)}:53`));
  assert.match(on.out, new RegExp(`Point ONE device \\(${re(DEVICE)}\\) at ${re(TS)}`));
  assert.match(on.out, /Upstream DNS: the reviewed encrypted set only/);
  assert.match(on.out, new RegExp(`Who it answers: ${re(DEVICE)} 127\\.0\\.0\\.1 ::1 only`));
  assert.match(on.out, /--check-clients/);
  const none = runInstall([], { ...ON, nft: false });
  assert.equal(none.status, 0, none.out);
  assert.equal(none.bind, "127.0.0.1", "no filter, no tailnet DNS");
  assert.match(none.out, /DNS is NOT on the Tailscale address yet\. Why: the reviewed ingress table \(inet homelab_adguard\) is not loaded/);
  const waived = runInstall([], { ...ON, nft: false, waiver: "yes-the-owner-accepts-this" });
  assert.equal(waived.bind, TS);
  assert.match(waived.out, /WARNING: DNS is published WITHOUT the reviewed ingress filter/);
  const wrongWaiver = runInstall([], { ...ON, nft: false, waiver: "yes" });
  assert.equal(wrongWaiver.bind, "127.0.0.1", "only the exact sentence counts");
  const bad = runInstall([], { ...ON, clientBad: true });
  assert.equal(bad.bind, "127.0.0.1");
  assert.match(bad.out, /an earlier --check-clients found AdGuard logging addresses other than the test device's/);
  const other = runInstall([], { ...ON, nftText: NFT.replace(`ip saddr ${DEVICE} ip daddr`, "ip saddr 100.101.9.9 ip daddr") });
  assert.equal(other.bind, "127.0.0.1", "a loaded table that names another source is not the reviewed one");
});

test("install: a config that is not the reviewed one (open allowlist, two devices, a CIDR, plain upstream, upstream file, fallbacks) never gets DNS on the tailnet", bashOpts, () => {
  const cases = {
    "empty allowlist": FIXTURE(true, SEEDED({ allowed: ["127.0.0.1"] })),
    "two devices": FIXTURE(true, SEEDED({ allowed: [DEVICE, "100.101.7.7"] })),
    "a CIDR": FIXTURE(true, SEEDED({ allowed: ["100.64.0.0/10"] })),
    "a LAN address": FIXTURE(true, SEEDED({ allowed: ["192.168.1.5"] })),
    "a plain upstream": FIXTURE(true, SEEDED({ up: ["https://dns.quad9.net/dns-query", "8.8.8.8"] })),
    "an upstream file": FIXTURE(true, SEEDED({ file: "/etc/up.txt" })),
    "fallback resolvers": FIXTURE(true, SEEDED({ fb: ["8.8.4.4"] })),
  };
  for (const [label, config] of Object.entries(cases)) {
    const r = runInstall([], { ...ON, config });
    assert.equal(r.status, 0, `${label}: ${r.out}`);
    assert.equal(r.bind, "127.0.0.1", label);
    assert.match(r.out, /NOT the reviewed DNS config|the config is not the reviewed one/, label);
  }
});

test("install: direct routing, by daemon.json, a dockerd flag or the network's options, is refused with no bypass", bashOpts, () => {
  for (const s of [{ daemonJson: '{ "allow-direct-routing": true }' }, { dockerdArgs: "--allow-direct-routing" }, { netopts: '{"com.docker.network.bridge.gateway_mode_ipv4":"routed"}' }]) {
    const r = runInstall([], { ...ON, ...s, waiver: "yes-the-owner-accepts-this" });
    assert.notEqual(r.status, 0, JSON.stringify(s));
    assert.match(r.out, /allow-direct-routing|direct-routing options/, JSON.stringify(s));
    assert.doesNotMatch(r.calls, /up -d/, "nothing started");
  }
});

test("install: --print-ingress fills the reviewed rules in; --check-ingress reads only, and says what is wrong", bashOpts, () => {
  const p = runInstall(["--print-ingress"], { device: DEVICE });
  assert.equal(p.status, 0, p.out);
  assert.match(p.out, new RegExp(`ip saddr ${re(DEVICE)} ip daddr ${re(TS)}`));
  assert.doesNotMatch(p.out, /@TS_IP@|@DEVICE@/);
  assert.doesNotMatch(p.calls, /^nft |compose -f|docker run|docker stop/m);
  assert.notEqual(runInstall(["--print-ingress"], {}).status, 0, "needs the device");
  const ok = runInstall(["--check-ingress"], { device: DEVICE, nft: true });
  assert.equal(ok.status, 0, ok.out);
  assert.match(ok.out, /OK: Docker's direct routing is off/);
  assert.match(ok.out, /OK: the reviewed ingress table is loaded/);
  assert.doesNotMatch(ok.calls, /^nft (add|-f|delete|flush)/m);
  const no = runInstall(["--check-ingress"], { device: DEVICE, nft: false, dockerdArgs: "--allow-direct-routing" });
  assert.equal(no.status, 1);
  assert.match(no.out, /NOT OK: dockerd is running with --allow-direct-routing/);
  assert.match(no.out, /NOT OK: the reviewed ingress table .* is not loaded/);
});

test("install: --check-clients accepts only the device's own address; a bridge address is refused and DNS stays on loopback afterwards", bashOpts, () => {
  const line = (ip) => `{"IP":"${ip}","T":"2026-12-07T10:00:00Z","QH":"example.com"}\n`;
  const ok = runInstall(["--check-clients"], { ...ON, querylog: line(DEVICE) + line(DEVICE) });
  assert.equal(ok.status, 0, ok.out);
  assert.match(ok.out, /OK: AdGuard logged queries from 100\.101\.2\.9 itself/);
  assert.ok(ok.state["client-source-ok"]);
  const bad = runInstall(["--check-clients"], { ...ON, querylog: line(DEVICE) + line("172.18.0.1") });
  assert.equal(bad.status, 1);
  assert.match(bad.out, /NOT OK: .*172\.18\.0\.1/);
  assert.match(bad.state["client-source-bad"], /172\.18\.0\.1/);
  const gw = runInstall(["--check-clients"], { ...ON, querylog: line("172.18.0.1") });
  assert.equal(gw.status, 1, "the gateway alone is never accepted");
  const none = runInstall(["--check-clients"], { ...ON, querylog: "" });
  assert.equal(none.status, 2);
  assert.match(none.out, /NOT YET/);
  const nolog = runInstall(["--check-clients"], ON);
  assert.equal(nolog.status, 2);
  assert.doesNotMatch(bad.calls + ok.calls, /up -d|docker stop|rm -f/, "read-only: it starts and stops nothing");
});

test("install: a config that is open, unreadable or on the wrong ports is refused BEFORE starting, and a running container is stopped and checked", bashOpts, () => {
  for (const [label, s, re1] of [
    ["no admin user", { ...READY, config: "open" }, /no admin user/],
    ["unreadable", { ...READY, configUnreadable: true }, /could not be read/],
    ["wrong web port", { ...READY, config: FIXTURE().replace("0.0.0.0:3000", "0.0.0.0:80") }, /port 3000 and DNS on port 5353/],
    ["wrong dns port", { ...READY, config: FIXTURE(true, undefined, 53) }, /port 3000 and DNS on port 5353/],
  ]) {
    const r = runInstall([], s);
    assert.notEqual(r.status, 0, label);
    assert.match(r.out, re1, label);
    assert.match(r.out, /AdGuard is stopped \(checked\)/, label);
    assert.ok(r.stopped && !r.running, label);
    assert.doesNotMatch(r.calls, /up -d/, `${label}: not started`);
    noDown(r);
  }
  const stuck = runInstall([], { ...READY, config: "open", stopFails: true });
  assert.match(stuck.out, /STILL RUNNING and could not be stopped\. Stop it now by hand: sudo docker stop adguard-adguard-1/);
});

test("install: a fresh wizard is refused while Tailscale Serve proxies to 127.0.0.1:3000, or cannot be read", bashOpts, () => {
  const proxied = runInstall([], { before: serveJson({ 4443: "http://127.0.0.1:3000" }) });
  assert.notEqual(proxied.status, 0);
  assert.match(proxied.out, /already proxies to 127\.0\.0\.1:3000/);
  assert.doesNotMatch(proxied.calls, /up -d/);
  const unreadable = runInstall([], { statusFail: "before" });
  assert.notEqual(unreadable.status, 0);
  assert.match(unreadable.out, /could not be read/);
});

test("install: --apply-seed writes only the reviewed keys (read back before the swap), keeps a copy, and leaves DNS on loopback until the filter is loaded", bashOpts, () => {
  const s = { ...READY, device: DEVICE, seed: read(`${dir}/dns-seed.yaml`) };
  const r = runInstall(["--apply-seed"], s);
  assert.equal(r.status, 0, r.out);
  assert.equal(r.frag, FRAG);
  assert.equal(r.config, FIXTURE(true, SEEDED()), "the whole config is the original with only the dns keys replaced");
  assert.equal(r.configBefore, FIXTURE(), "the replaced settings are kept");
  assert.match(r.out, /DNS seed written and read back/);
  assert.match(r.out, /Who it answers: 100\.101\.2\.9 127\.0\.0\.1 ::1 only/);
  assert.equal(r.bind, "127.0.0.1");
  assert.match(r.out, /not loaded/);
  assert.equal(r.state["test-device"], DEVICE);
  assert.ok(r.stopped, "stopped while the file was changed");
  const needs = runInstall(["--apply-seed"], { ...READY, seed: s.seed });
  assert.notEqual(needs.status, 0);
  assert.match(needs.out, /say which ONE device/);
  const fresh = runInstall(["--apply-seed"], { device: DEVICE });
  assert.notEqual(fresh.status, 0);
  assert.match(fresh.out, /make the admin account first/);
  const withNft = runInstall(["--apply-seed"], { ...s, nft: true });
  assert.equal(withNft.bind, TS, "with the filter loaded, the seed run itself ends on the Tailscale address");
});

test("install: a seed with a plain upstream, a second key, a duplicate or a stray line is refused before anything stops; a failed write starts the old settings again", bashOpts, () => {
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
  assert.notEqual(dup.status, 0, "a duplicate key in the config is refused by the patch");
  assert.match(dup.out, /unchanged/);
});

test("install: --serve publishes one address, checked as JSON; keeps every earlier address; refuses an occupied port or Funnel; withdraws only its own", bashOpts, () => {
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
  const funnel = runInstall(["--serve"], { ...ON, before: JSON.stringify({ ...JSON.parse(BEFORE), AllowFunnel: { [`${HOST}:443`]: true } }) });
  assert.notEqual(funnel.status, 0);
  assert.match(funnel.out, /Funnel is on/);
  assert.doesNotMatch(funnel.calls, /serve --bg/);
  const dropped = runInstall(["--serve"], { ...ON, after: serveJson({ 443: MCPORTS[443], 3443: MCPORTS[3443], 5443: "http://127.0.0.1:5678", 4443: "http://127.0.0.1:3000" }) });
  assert.notEqual(dropped.status, 0, "another address went missing");
  assert.match(dropped.out, /Withdrew homelab\.tail-test\.ts\.net:4443/);
  assert.match(dropped.calls, /tailscale serve --https=4443 off/);
  assert.doesNotMatch(dropped.calls, /--https=(443|3443|8920|5443) off/, "only its own address is withdrawn");
  const noAccount = runInstall(["--serve"], {});
  assert.notEqual(noAccount.status, 0);
  assert.doesNotMatch(noAccount.calls, /serve --bg/);
});

test("install: one run at a time, and a container or network that is not its own is never touched", bashOpts, () => {
  const busy = runInstall([], { lockBusy: true });
  assert.notEqual(busy.status, 0);
  assert.match(busy.out, /another run of this script is in progress/);
  assert.doesNotMatch(busy.calls, /docker (ps|run|compose -f)/);
  const foreignC = runInstall([], { ...READY, clabels: "other|" });
  assert.notEqual(foreignC.status, 0);
  assert.match(foreignC.out, /no homelab\.owner label\); it was not touched/);
  assert.doesNotMatch(foreignC.calls, /docker stop|rm -f|up -d/);
  const foreignN = runInstall([], { netExists: true, nlabel: "" });
  assert.notEqual(foreignN.status, 0);
  assert.match(foreignN.out, /network named adguard_adguard exists that this script did not make/);
  assert.doesNotMatch(foreignN.calls, /network rm|up -d/);
});

test("install: a failure removes only the container and network THIS run created, by id, and never the volume; an older one is stopped but kept", bashOpts, () => {
  const wide = "3000/tcp=127.0.0.1:3000 5353/tcp=0.0.0.0:53 5353/udp=0.0.0.0:53 ";
  const first = runInstall([], { bindings: wide });
  assert.notEqual(first.status, 0);
  assert.match(first.out, /Docker publishes it somewhere it must not/);
  assert.match(first.calls, /docker rm -f c-id-1/);
  assert.match(first.calls, /docker network rm n-id-1/);
  assert.ok(first.removedContainer && first.netRemoved);
  assert.match(first.out, /The data volume is kept/);
  noDown(first);
  const partial = runInstall([], { createFails: true });
  assert.notEqual(partial.status, 0);
  assert.match(partial.calls, /docker network rm n-id-1/, "the network it made before failing");
  assert.doesNotMatch(partial.calls, /docker rm -f/, "no container was made");
  const older = runInstall([], { ...READY, bindings: wide });
  assert.notEqual(older.status, 0);
  assert.doesNotMatch(older.calls, /docker rm -f|docker network rm/, "it existed before: kept");
  assert.match(older.out, /AdGuard is stopped \(checked\)/);
  assert.match(older.out, /The container and its network are kept, with the data volume/);
  noDown(older);
  const failedStart = runInstall([], { upFails: true });
  assert.notEqual(failedStart.status, 0);
  assert.match(failedStart.calls, /docker rm -f c-id-1/, "a start that fails removes what it created");
  assert.match(uncommented(script), /trap 'exit 130' INT HUP TERM/, "an interrupt runs the same cleanup");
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

test("install: --stop needs no Tailscale, checks it really stopped, keeps the container and data, and says the device must be put back first", bashOpts, () => {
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

// ---- boot.sh: the start-up supervisor, against stand-ins. ----
function runBoot(s = {}) {
  const tmp = mkdtempSync(join(tmpdir(), "adguard-boot-")).replaceAll("\\", "/");
  const state = `${tmp}/state`;
  mkdirSync(state);
  if (s.recorded !== null) write(`${state}/ts-ip`, `${s.recorded ?? TS}\n`);
  const bootStubs = {
    sleep: "true",
    docker: String.raw`case "$*" in
  info) [ "$SC_DOCKER_UP" != 0 ];;
  "ps -a -q"*) [ "$SC_EXISTS" = 0 ] || echo c-id-1;;
  *"Config.Labels"*) echo "$SC_LABEL";;
  *PortBindings*) echo "$SC_BINDS";;
  "start "*) touch "$SC_DIR/started";;
esac`,
    tailscale: String.raw`[ -n "$SC_TSIP" ] && echo "$SC_TSIP" || exit 1`,
    nft: String.raw`[ "$SC_NFT_LOADED" = 1 ]`,
  };
  for (const [cmd, b] of Object.entries(bootStubs)) { write(join(tmp, cmd), `#!/usr/bin/env bash\necho "${cmd} $*" >> "$SC_DIR/calls.log"\n${b}\n`); chmodSync(join(tmp, cmd), 0o755); }
  const env = { ...process.env, PATH: `${tmp}${process.platform === "win32" ? ";" : ":"}${process.env.PATH}`, SC_DIR: tmp, SC_TSIP: s.tsip ?? TS, SC_DOCKER_UP: s.docker === false ? "0" : "1", SC_EXISTS: s.exists === false ? "0" : "1",
    SC_LABEL: s.label ?? OWNER, SC_BINDS: s.binds ?? "127.0.0.1 127.0.0.1 127.0.0.1 ", SC_NFT_LOADED: s.nft ? "1" : "0", HOMELAB_ADGUARD_STATE_DIR: state, HOMELAB_ADGUARD_BOOT_TRIES: "3", HOMELAB_ADGUARD_BOOT_PAUSE: "0", HOMELAB_ADGUARD_NO_INGRESS_FILTER: s.waiver ?? "" };
  const r = spawnSync("bash", [join(repo, dir, "boot.sh")], { encoding: "utf8", env });
  const out = { status: r.status, out: r.stdout + r.stderr, started: existsSync(`${tmp}/started`), calls: existsSync(`${tmp}/calls.log`) ? readFileSync(`${tmp}/calls.log`, "utf8") : "" };
  rmSync(tmp, { recursive: true, force: true });
  return out;
}
test("boot.sh: starts the existing container only once Docker answers and Tailscale has the recorded address; otherwise gives up and leaves it stopped", bashOpts, () => {
  const ok = runBoot();
  assert.equal(ok.status, 0, ok.out);
  assert.ok(ok.started);
  assert.match(ok.out, /started adguard-adguard-1/);
  assert.doesNotMatch(ok.calls, /docker (run|compose|rm|network|volume|stop)/, "it only starts");
  for (const [label, s, re3] of [["tailscale has another address", { tsip: "100.100.9.9" }, /gave up/], ["tailscale down", { tsip: "" }, /gave up/], ["docker down", { docker: false }, /gave up/],
    ["no record", { recorded: null }, /run install\.sh first/], ["not a tailnet address", { recorded: "192.168.1.5" }, /not a Tailscale address/], ["no container", { exists: false }, /does not exist/], ["not ours", { label: "" }, /does not carry the homelab\.owner label/]]) {
    const r = runBoot(s);
    assert.equal(r.status, 1, label);
    assert.match(r.out, re3, label);
    assert.ok(!r.started, label);
  }
});
test("boot.sh: a container published beyond loopback does not come back after a reboot without the ingress table", bashOpts, () => {
  const bound = { binds: `${TS} ${TS} 127.0.0.1 ` };
  const no = runBoot(bound);
  assert.equal(no.status, 1);
  assert.match(no.out, /ingress table .* is not loaded; not starting/);
  assert.ok(!no.started);
  assert.ok(runBoot({ ...bound, nft: true }).started);
  assert.ok(runBoot({ ...bound, waiver: "yes-the-owner-accepts-this" }).started);
});

// ---- The documents. ----
test("docs: README covers the wizard ports, loopback first, the filter, client addresses, boot and what is unverified; the checklist and rollout are marked NOT RUN / not approved", () => {
  for (const t of [/web interface port 3000 and DNS server port 5353/, /Afterwards check the login page/, /## Ingress filter/, /## Client addresses/, /## Start at boot/, /## Tailnet access rules/,
    /never changes/i, /Put the test device back/, /### Restore/, /--check-clients/, /--check-ingress/, /Known limits/, /has \*\*not\*\* been verified|NOT RUN/, /Never do that/]) assert.match(readme, t);
  assert.doesNotMatch(readme, /--admin-account-exists|NET_BIND_SERVICE` is added/);
  assert.match(checklist, /ALL NOT RUN/);
  assert.match(checklist, /other device/i);
  for (const t of [/dig \+tcp/, /Malicious-domain blocking/, /original-DNS restore/, /Reboot, only when you choose/, /If it will not start/, /Expected/]) assert.match(checklist, t);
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
