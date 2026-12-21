// Platform-level homelab checks: the read-only inspection script, the "fits on the Lenovo?" check, the cross-service
// compose rules, the IPTV validator and the service-data backup wrappers. Nothing here touches the Lenovo.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

export const repo = join(dirname(fileURLToPath(import.meta.url)), "..");
export const read = (p) => readFileSync(join(repo, p), "utf8").replace(/\r\n/g, "\n");
export const code = (p) => read(p).split("\n").filter((l) => !l.trimStart().startsWith("#")).join("\n");
export const hasBash = spawnSync("bash", ["-c", "exit 0"]).status === 0;
export const bashOpts = { skip: hasBash ? false : "bash is not available" };

// ---------- inspect-lenovo.sh ----------
const inspect = "deploy/homelab/inspect-lenovo.sh";

test("inspection script: no write, install, service or privilege commands anywhere in its code", () => {
  const body = code(inspect);
  const forbidden = [
    /\bsudo\b/, /\brm\b/, /\bmv\b/, /\bcp\b/, /\bchmod\b/, /\bchown\b/, /\btee\b/, /\bdd\b/, /\bmkdir\b/, /\btouch\b/, /\bln\b/, /\bsed\s+-i\b/,
    /\bsystemctl\s+(start|stop|restart|enable|disable|mask|daemon-reload)/, /\bservice\s+\S+\s+(start|stop|restart)/,
    /\bdocker\s+(run|rm|rmi|compose|stop|start|restart|kill|exec|pull|build|create|cp|volume\s+(rm|create|prune)|network\s+(rm|create|prune)|system\s+prune|image\s+prune)/,
    /\btailscale\s+(up|down|set|serve|funnel|login|logout|lock|file)/, /\bapt(-get)?\b/, /\bsnap\b/, /\bpip\b/, /\bnpm\b/, /\bcurl\b/, /\bwget\b/,
    /\biptables\b/, /\bnft\b/, /\bufw\b/, /\bip\s+(link|addr|route|rule)\s+(add|del|set)/, /\bmount\b/, /\bumount\b/, /\beval\b/,
    /(^|[^>&0-9])>>?\s*[^&\s]/m, // any redirection into a file (the only ">" allowed is to /dev/null or a file descriptor)
  ];
  const stripped = body.replace(/2?>\s*\/dev\/null/g, "").replace(/\d?>&\d/g, "").replace(/<\s*\/dev\/null/g, "");
  for (const re of forbidden) assert.doesNotMatch(stripped, re, String(re));
});

test("inspection script: prints no environment, secrets or container settings", () => {
  const body = code(inspect);
  assert.doesNotMatch(body, /\bprintenv\b|\benv\b\s*($|\||;)|docker\s+inspect\s+(?!--format)|\.Config\.Env|\bcat\s+\/etc\/(shadow|homelab)|\.env\b|\.key\b|worker\.json/);
  for (const m of body.matchAll(/docker inspect[^\n]*/g)) assert.match(m[0], /--format '[^']*'/, "docker inspect only with a fixed --format");
  assert.doesNotMatch(body, /ss\s+-[a-z]*p/, "ss is run without -p, so no process names");
});

test("inspection script: covers every item the owner asked for", () => {
  const t = read(inspect);
  for (const needle of ["lscpu", "free -m", "df -hT", "docker --version", "docker info", "docker stats", "docker network ls", "ss -tln", "tailscale status --peers=false", "/dev/dri", "uname -srmo"]) {
    assert.ok(t.includes(needle), needle);
  }
  assert.match(t, /set -u/);
  assert.doesNotMatch(t, /set -e/, "one missing command must not stop the report");
});

test("inspection script: runs here, reads only, and ends with the FACTS block", bashOpts, () => {
  const r = spawnSync("bash", [join(repo, inspect)], { encoding: "utf8", env: { ...process.env, JELLYFIN_MEDIA_DIR: "" } });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /== FACTS/);
  assert.match(r.stdout, /^mem_total_mb=\d+$/m);
  assert.match(r.stdout, /^END$/m);
});

// ---------- check-fits.sh and the resource budget ----------
const fits = join(repo, "deploy/homelab/check-fits.sh");
function facts(over = {}) {
  const f = { mem_total_mb: 16000, mem_available_mb: 12000, swap_total_mb: 2048, cpus: 4, docker_disk_total_mb: 400000, docker_disk_used_mb: 100000,
    media_disk_total_mb: 2000000, media_disk_used_mb: 500000, docker_present: "yes", docker_info_ok: "yes", docker_inspect_ok: "yes", docker_disk_from_docker_root: "yes",
    running_container_mem_limits_mb: 0, running_containers_without_limit: 0, ...over };
  const dir = mkdtempSync(join(tmpdir(), "fits-"));
  const p = join(dir, "inspection.txt");
  writeFileSync(p, `junk header\n== FACTS ==\n${Object.entries(f).filter(([, v]) => v !== null).map(([k, v]) => `${k}=${v}`).join("\n")}\nEND\n`);
  return p;
}
const runFits = (file, ...svc) => spawnSync("bash", [fits, file, ...svc], { encoding: "utf8" });

test("fits check: a small set on a roomy machine fits", bashOpts, () => {
  const r = runFits(facts(), "uptime-kuma", "adguard", "n8n");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /FITS/);
});

test("fits check: refuses past 80% RAM, and says so", bashOpts, () => {
  // 8 GB host, 3 GB in use: 3072 + 7936 (all services) is far past 80%
  const r = runFits(facts({ mem_total_mb: 8192, mem_available_mb: 5120 }), "all");
  assert.equal(r.status, 1);
  assert.match(r.stdout, /REFUSED: RAM \(current usage\) would pass 80%/);
  // the exact boundary: 80% of 10000 = 8000; used 6000 + 2000 of limits is allowed, 2001 is not
  const boundary = runFits(facts({ mem_total_mb: 10000, mem_available_mb: 4000, cpus: 4 }), "searxng", "searxng", "searxng", "searxng"); // 4 x 512 = 2048
  assert.equal(boundary.status, 1);
});

test("fits check: refuses past 85% disk", bashOpts, () => {
  const r = runFits(facts({ docker_disk_total_mb: 100000, docker_disk_used_mb: 84000 }), "n8n");
  assert.equal(r.status, 1);
  assert.match(r.stdout, /REFUSED: disk would pass 85%/);
  assert.equal(runFits(facts({ docker_disk_total_mb: 100000, docker_disk_used_mb: 50000 }), "n8n").status, 0);
});

test("fits check: Jellyfin needs its media disk reported and under 85%", bashOpts, () => {
  assert.equal(runFits(facts({ media_disk_total_mb: null, media_disk_used_mb: null }), "jellyfin").status, 1);
  assert.equal(runFits(facts({ media_disk_used_mb: 1800000 }), "jellyfin").status, 1);
  assert.equal(runFits(facts(), "jellyfin").status, 0);
  assert.equal(runFits(facts({ cpus: 1 }), "jellyfin").status, 1, "fewer CPUs than its limit");
});

test("fits check: unknown service, missing facts and non-Linux numbers are refusals, never a pass", bashOpts, () => {
  assert.equal(runFits(facts(), "nope").status, 2);
  const dir = mkdtempSync(join(tmpdir(), "fits-"));
  writeFileSync(join(dir, "empty.txt"), "nothing here\n");
  assert.equal(runFits(join(dir, "empty.txt"), "n8n").status, 2);
  assert.equal(runFits(facts({ mem_available_mb: 0 }), "n8n").status, 2);
  assert.equal(runFits(join(dir, "missing.txt"), "n8n").status, 2);
  assert.equal(spawnSync("bash", [fits], { encoding: "utf8" }).status, 2);
});

test("every path that starts a service refuses a volume left by an incomplete restore", () => {
  const code2 = (f) => readFileSync(join(repo, f), "utf8").split("\n").filter((l) => !/^\s*#/.test(l)).join("\n");
  const walk = (d) => readdirSync(join(repo, d), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(`${d}/${e.name}`) : [`${d}/${e.name}`]));
  const starters = walk("deploy").filter((f) => f.endsWith(".sh") && !/restore-guard|restore-check|\/backup\/|volume-(backup|restore)|backup-crypt|validate\.sh/.test(f)
    && /\bup -d\b|up --no-start|homelab_main/.test(code2(f)));
  assert.ok(starters.length >= 9, `found the installers: ${starters.join(" ")}`);
  for (const f of starters) {
    const t = code2(f);
    assert.match(t, /rg_usable(_compose)?\b|homelab-lib\.sh/, `${f} checks restored volumes (directly or through the shared installer)`);
    if (/homelab-lib\.sh/.test(t) && !/rg_usable/.test(t)) assert.match(code2("deploy/homelab/lib/homelab-lib.sh"), /rg_usable "\$v" \|\| fail/);
  }
  for (const f of ["deploy/install-host.sh", "deploy/homelab/personal-cloud.sh"]) assert.ok(starters.includes(f) && /rg_usable_compose/.test(code2(f)), `${f} is covered`);
  // the check comes BEFORE anything is started
  const ih = code2("deploy/install-host.sh");
  assert.ok(ih.indexOf("rg_usable_compose") < ih.indexOf("up -d --build"), "install-host.sh checks before it starts");
  const pc = code2("deploy/homelab/personal-cloud.sh");
  assert.ok(pc.indexOf("rg_usable_compose") < pc.indexOf('exec docker "${args[@]}" up -d'), "personal-cloud.sh checks before it starts");
});

test("fits check: existing containers' limits count (the capacity budget), separately from current usage", bashOpts, () => {
  // ChatGPT's false-FITS case: 8,192 MiB host, 6,144 MiB of existing limits, Immich's 2,432 MiB on top. Little is in use right now, so the usage estimate alone says fits.
  const over = { mem_total_mb: 8192, mem_available_mb: 7800, running_container_mem_limits_mb: 6144 };
  const r = runFits(facts(over), "immich");
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /RAM, current usage : /); assert.match(r.stdout, /RAM, capacity budget: 6144 MB of limits already running/);
  assert.match(r.stdout, /REFUSED: RAM \(capacity budget/); assert.doesNotMatch(r.stdout, /REFUSED: RAM \(current usage/);
  assert.equal(runFits(facts({ ...over, running_container_mem_limits_mb: 1024 }), "immich").status, 0, "with small existing limits it fits");
  // unlimited containers: unknown, refused; or only with an explicit assumption per container
  const unl = { mem_total_mb: 16000, mem_available_mb: 12000, running_containers_without_limit: 3, running_container_mem_limits_mb: 1000 };
  const u = runFits(facts(unl), "uptime-kuma");
  assert.equal(u.status, 1); assert.match(u.stdout, /capacity budget: UNKNOWN: 3 running container/);
  const withAssume = (mb) => spawnSync("bash", [fits, facts(unl), "uptime-kuma"], { encoding: "utf8", env: { ...process.env, HOMELAB_ASSUME_UNLIMITED_MB: String(mb) } });
  assert.equal(withAssume(1000).status, 0); assert.equal(withAssume(4000).status, 1);
});

test("fits check: inconsistent, missing or uncertain facts are refused as bad input, never certified", bashOpts, () => {
  // ChatGPT's second false-FITS case: 8,192 MiB total with 16,384 MiB available made used memory negative.
  const neg = runFits(facts({ mem_total_mb: 8192, mem_available_mb: 16384 }), "n8n");
  assert.equal(neg.status, 2); assert.match(neg.stderr, /available RAM \(16384 MB\) is more than total RAM \(8192 MB\)/);
  assert.match(runFits(facts({ docker_disk_total_mb: 1000, docker_disk_used_mb: 2000 }), "n8n").stderr, /Docker disk used \(2000 MB\) is more than its capacity/);
  for (const k of ["running_container_mem_limits_mb", "running_containers_without_limit", "docker_present", "docker_info_ok", "docker_inspect_ok", "docker_disk_from_docker_root"]) {
    const r = runFits(facts({ [k]: null }), "n8n"); assert.equal(r.status, 2, `${k} missing`);
  }
  for (const k of ["docker_present", "docker_info_ok", "docker_inspect_ok", "docker_disk_from_docker_root"]) {
    const r = runFits(facts({ [k]: "no" }), "n8n"); assert.equal(r.status, 2, `${k}=no`); assert.match(r.stderr, /REFUSED/);
  }
});

test("inspect-lenovo.sh: a failed Docker query is reported as failed, never as no containers or the root filesystem", bashOpts, () => {
  const dir = mkdtempSync(join(tmpdir(), "insp-"));
  const bin = join(dir, "bin"); mkdirSync(bin);
  const stub = (body) => { writeFileSync(join(bin, "docker"), `#!/usr/bin/env bash\n${body}\n`); chmodSync(join(bin, "docker"), 0o755); };
  const run = () => spawnSync("bash", [join(repo, "deploy/homelab/inspect-lenovo.sh")], { encoding: "utf8", env: { ...process.env, PATH: `${bin.replaceAll("\\", "/")}:${process.env.PATH}` } }).stdout;
  const get = (out, k) => (out.match(new RegExp(`^${k}=(.*)$`, "m")) ?? [])[1];
  stub('case "$1" in info) exit 1;; ps) exit 1;; *) exit 1;; esac');
  let out = run();
  assert.equal(get(out, "docker_info_ok"), "no"); assert.equal(get(out, "docker_inspect_ok"), "no"); assert.equal(get(out, "docker_disk_from_docker_root"), "no");
  // info works, the container listing works, but inspecting them fails: not "0 containers"
  stub(`case "$1" in info) echo "${dir.replaceAll("\\", "/")}";; ps) echo abc123;; inspect) exit 1;; *) exit 1;; esac`);
  out = run();
  assert.equal(get(out, "docker_info_ok"), "yes"); assert.equal(get(out, "docker_inspect_ok"), "no"); assert.equal(get(out, "docker_disk_from_docker_root"), "yes");
  // everything works, one container with a limit and one without
  stub(`case "$1" in info) echo "${dir.replaceAll("\\", "/")}";; ps) printf 'a\\nb\\n';; inspect) printf '1073741824\\n0\\n';; *) exit 1;; esac`);
  out = run();
  assert.equal(get(out, "docker_inspect_ok"), "yes"); assert.equal(get(out, "running_container_mem_limits_mb"), "1024"); assert.equal(get(out, "running_containers_without_limit"), "1");
});

test("fits check: only reads; no write or network commands in it", () => {
  const body = code("deploy/homelab/check-fits.sh");
  for (const re of [/\bsudo\b/, /\brm\b/, /\bdocker\b/, /\bcurl\b/, /\bsystemctl\b/, /\btee\b/, /(^|[^>&0-9])>>?\s*[^&\s]/m]) assert.doesNotMatch(body.replace(/2?>&?\s*(\/dev\/null|\d)/g, "").replace(/>&2/g, ""), re, String(re));
});

test("resource budget: every compose limit is in the table and the table has no extras", () => {
  const rows = new Map(read("deploy/homelab/resource-budget.tsv").split("\n").filter((l) => l && !l.startsWith("#")).map((l) => l.split("\t")).map((c) => [c[0], Number(c[1])]));
  const mb = (s) => { const m = s.match(/mem_limit:\s*(\d+)([mg])/); return Number(m[1]) * (m[2] === "g" ? 1024 : 1); };
  const sum = (p) => [...code(p).matchAll(/mem_limit:\s*\d+[mg]/g)].map((m) => mb(m[0])).reduce((a, b) => a + b, 0);
  const files = { "mission-control": "deploy/docker-compose.yml", "uptime-kuma": "deploy/homelab/uptime-kuma/compose.yml", jellyfin: "deploy/homelab/jellyfin/compose.yml",
    n8n: "deploy/homelab/n8n/compose.yml", adguard: "deploy/homelab/adguard/compose.yml", umami: "deploy/homelab/umami/compose.yml",
    searxng: "deploy/homelab/searxng/compose.yml", "stirling-pdf": "deploy/homelab/stirling-pdf/compose.yml", ntfy: "deploy/homelab/ntfy/compose.yml",
    nextcloud: "deploy/homelab/nextcloud/compose.yml", immich: "deploy/homelab/immich/compose.yml", "paperless-ngx": "deploy/homelab/paperless-ngx/compose.yml",
    "home-assistant": "deploy/homelab/home-assistant/compose.yml" };
  assert.deepEqual([...rows.keys()].sort(), Object.keys(files).sort());
  for (const [svc, f] of Object.entries(files)) assert.equal(rows.get(svc), sum(f), `${svc} budget equals its compose mem_limit`);
});

// ---------- IPTV validator (fixtures only; nothing is fetched) ----------
const iptvPath = join(repo, "deploy/homelab/jellyfin/iptv/iptv-validate.mjs");
const { validateM3u, validateXmltv, checkUrl, isInternalHost, LIMITS } = await import(new URL(`file:///${iptvPath.replaceAll("\\", "/")}`).href);
const fx = (n) => readFileSync(join(repo, "scripts/fixtures/iptv", n), "utf8");

test("iptv: a clean playlist with public http and https hosts is accepted", () => {
  const r = validateM3u(fx("good.m3u"));
  assert.equal(r.ok, true, r.errors.join("; "));
  assert.equal(r.entries, 2);
});

test("iptv: file:, ftp:, javascript:, data: and rtsp: addresses are rejected, each with its own error", () => {
  const r = validateM3u(fx("bad-schemes.m3u"));
  assert.equal(r.ok, false);
  assert.equal(r.errors.filter((e) => /scheme/.test(e)).length, 5, r.errors.join("\n"));
  assert.ok(r.errors.some((e) => /"file"/.test(e)));
});

test("iptv: loopback, private, link-local, CGNAT, IPv6 local, numeric tricks and bare names are rejected", () => {
  const r = validateM3u(fx("private-hosts.m3u"));
  assert.equal(r.ok, false);
  assert.equal(r.errors.filter((e) => /private, loopback or link-local/.test(e)).length, 13, r.errors.join("\n"));
  for (const h of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.0.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "localhost", "nas", "box.local", "x.internal", "[::1]", "[fe80::1]", "[fc00::1]", "[::ffff:127.0.0.1]"]) {
    assert.equal(isInternalHost(h), true, h);
  }
  for (const h of ["8.8.8.8", "172.32.0.1", "172.15.0.1", "100.63.0.1", "streams.example.test", "[2606:4700::1111]"]) assert.equal(isInternalHost(h), false, h);
});

test("iptv: a private tuner is accepted only when its exact host is allow-listed", () => {
  assert.equal(validateM3u(fx("tuner.m3u")).ok, false);
  assert.equal(validateM3u(fx("tuner.m3u"), { allowHosts: ["192.168.1.50"] }).ok, true);
  assert.equal(validateM3u(fx("tuner.m3u"), { allowHosts: ["192.168.1.51"] }).ok, false);
  assert.equal(validateM3u(fx("private-hosts.m3u"), { allowHosts: ["192.168.1.50"] }).ok, false, "one allowed host does not open the rest");
});

test("iptv: credentials in an address, a file: logo, an oversized file and a missing header are rejected", () => {
  const r = validateM3u(fx("creds-logo.m3u"));
  assert.ok(r.errors.some((e) => /user name or password/.test(e)));
  assert.ok(r.errors.some((e) => /logo or guide address rejected: scheme "file"/.test(e)));
  assert.equal(validateM3u("x".repeat(2000), { maxBytes: 1000 }).ok, false);
  assert.match(validateM3u("x".repeat(2000), { maxBytes: 1000 }).errors[0], /larger than 1000 bytes/);
  assert.ok(validateM3u("http://streams.example.test/a\n").errors.some((e) => /#EXTM3U/.test(e)));
  assert.equal(validateM3u("#EXTM3U\n").ok, false);
  assert.equal(validateM3u("#EXTM3U\n#EXTINF:-1,a\nhttps://a.example.test/\u0000\n").ok, false);
  const many = "#EXTM3U\n" + Array.from({ length: 30 }, (_, i) => `#EXTINF:-1,c${i}\nhttps://s.example.test/${i}\n`).join("");
  assert.ok(validateM3u(many, { maxEntries: 10 }).errors.some((e) => /more than 10 entries/.test(e)));
  assert.ok(LIMITS.m3uBytes >= 1024 * 1024);
});

test("iptv: error messages never print the whole address (it may hold a token)", () => {
  const r = validateM3u("#EXTM3U\n#EXTINF:-1,a\nhttp://10.0.0.1/play?token=SECRETTOKEN123\n#EXTINF:-1,b\nfile:///tmp/SECRETPATH\n");
  assert.ok(r.errors.length >= 2);
  assert.doesNotMatch(r.errors.join("\n"), /SECRET/);
  assert.equal(checkUrl("http://a.example.test/" + "x".repeat(3000)).ok, false);
});

test("iptv: XMLTV needs a <tv> root, refuses DOCTYPE and ENTITY and stylesheets and oversized files, and checks icon addresses", () => {
  assert.equal(validateXmltv(fx("good.xml")).ok, true);
  const bomb = validateXmltv(fx("entity-bomb.xml"));
  assert.equal(bomb.ok, false);
  assert.ok(bomb.errors.some((e) => /DOCTYPE/.test(e)) && bomb.errors.some((e) => /ENTITY/.test(e)));
  assert.equal(validateXmltv("<html></html>").ok, false);
  assert.equal(validateXmltv(fx("good.xml"), { maxBytes: 50 }).ok, false);
  assert.equal(validateXmltv(fx("good.xml").replace("https://logos.example.test/a.png", "file:///etc/passwd")).ok, false);
  assert.equal(validateXmltv('<?xml-stylesheet href="x"?><tv><channel id="a"/></tv>').ok, false);
});

test("iptv: the command line exits 0 for a good file and 1 for a rejected one, and reads only the files named", () => {
  const run = (...a) => spawnSync(process.execPath, [iptvPath, ...a], { encoding: "utf8" });
  assert.equal(run("--m3u", join(repo, "scripts/fixtures/iptv/good.m3u"), "--xmltv", join(repo, "scripts/fixtures/iptv/good.xml")).status, 0);
  assert.equal(run("--m3u", join(repo, "scripts/fixtures/iptv/bad-schemes.m3u")).status, 1);
  assert.equal(run("--m3u", join(repo, "scripts/fixtures/iptv/tuner.m3u"), "--allow-host", "192.168.1.50").status, 0);
  assert.equal(run().status, 2);
  const src = code("deploy/homelab/jellyfin/iptv/iptv-validate.mjs");
  assert.doesNotMatch(src, /\bfetch\(|node:https?|node:net\b.*connect|writeFile|child_process|http:\/\/[a-z]+\.(com|tv|net)/i, "no network, no writes, no child processes");
});

// ---------- one architecture for every service (static; reads the compose files as text) ----------
const SERVICES = {
  "mission-control": "deploy/docker-compose.yml", "uptime-kuma": "deploy/homelab/uptime-kuma/compose.yml", jellyfin: "deploy/homelab/jellyfin/compose.yml",
  n8n: "deploy/homelab/n8n/compose.yml", adguard: "deploy/homelab/adguard/compose.yml", umami: "deploy/homelab/umami/compose.yml",
  searxng: "deploy/homelab/searxng/compose.yml", "stirling-pdf": "deploy/homelab/stirling-pdf/compose.yml",
  ntfy: "deploy/homelab/ntfy/compose.yml", nextcloud: "deploy/homelab/nextcloud/compose.yml", immich: "deploy/homelab/immich/compose.yml",
  "paperless-ngx": "deploy/homelab/paperless-ngx/compose.yml", "home-assistant": "deploy/homelab/home-assistant/compose.yml",
};
// Documented exceptions, each with its reason in docs/homelab/ARCHITECTURE.md. Anything not listed here must follow the rule.
const EXCEPT = {
  hostNetwork: new Set(["uptime-kuma"]), // must reach services that listen only on the Lenovo's loopback
  restartNo: new Set(["adguard"]), // DNS is started by homelab-adguard.service only after Docker and Tailscale are up
  // keyed by "service/container"; every container not listed here adds none
  capAdd: {
    "stirling-pdf/stirling-pdf": ["CHOWN", "DAC_READ_SEARCH", "FOWNER", "SETGID", "SETUID"],
    "nextcloud/app": ["CHOWN", "DAC_OVERRIDE", "FOWNER", "NET_BIND_SERVICE", "SETGID", "SETUID"],
    "nextcloud/db": ["CHOWN", "DAC_OVERRIDE", "FOWNER", "SETGID", "SETUID"],
    "paperless-ngx/webserver": ["CHOWN", "DAC_OVERRIDE", "FOWNER", "SETGID", "SETUID"],
    "paperless-ngx/db": ["CHOWN", "DAC_OVERRIDE", "FOWNER", "SETGID", "SETUID"],
    "immich/db": ["CHOWN", "DAC_OVERRIDE", "FOWNER", "SETGID", "SETUID"],
  },
  noReadOnly: new Set(["umami", "n8n", "adguard", "stirling-pdf"]), // not (yet) shown to run with a read-only root; reasons in ARCHITECTURE.md
};
// Service blocks: [name, text] for each entry under "services:" (two-space indent).
function blocks(text) {
  const body = text.split("\n").filter((l) => !l.trimStart().startsWith("#")).join("\n");
  const m = body.match(/^services:\n([\s\S]*?)(?=^\S)/m);
  const sec = m ? m[1] : "";
  return [...sec.split(/^(?=  [a-z][a-z0-9-]*:\n)/m)].filter((b) => /^  [a-z]/.test(b)).map((b) => [b.match(/^  ([a-z0-9-]+):/)[1], b]);
}
const all = Object.entries(SERVICES).flatMap(([svc, f]) => blocks(read(f)).map(([name, b]) => ({ svc, f, name, b, body: code(f) })));

test("architecture: every service in every file was found (guards the parser itself)", () => {
  assert.deepEqual([...new Set(all.map((x) => x.svc))].sort(), Object.keys(SERVICES).sort());
  assert.ok(all.length >= 18, `found ${all.length} containers (umami has two)`);
});
test("architecture: images are pinned by exact version and digest, or by digest, never latest", () => {
  for (const { f, name, b } of all) {
    const img = b.match(/^\s+image:\s*(\S+)/m)?.[1];
    if (!img && /^\s+build:/m.test(b)) { // Mission Control is built here; its base images must be exact versions
      for (const from of read("deploy/Dockerfile").matchAll(/^FROM (\S+)/gm)) assert.match(from[1], /:\d+\.\d+\.\d+/, `${f}: base image ${from[1]} has an exact version`);
      continue;
    }
    assert.ok(img, `${f}/${name} has an image`);
    assert.doesNotMatch(img, /:latest\b/, `${f}/${name}`);
    assert.match(img, /@sha256:[0-9a-f]{64}$/, `${f}/${name} is pinned by digest: ${img}`);
  }
});
test("architecture: every container has mem_limit, cpus, a health check, restart unless-stopped, no-new-privileges and cap_drop ALL", () => {
  for (const { svc, f, name, b } of all) {
    const id = `${f}/${name}`;
    assert.match(b, /mem_limit:\s*\d+[mg]\b/, `${id} mem_limit`);
    assert.match(b, /cpus:\s*[\d.]+/, `${id} cpus`);
    assert.match(b, /healthcheck:/, `${id} healthcheck`);
    assert.match(b, /no-new-privileges:true/, `${id} no-new-privileges`);
    assert.match(b, /cap_drop:\s*\n\s+- ALL/, `${id} cap_drop ALL`);
    assert.doesNotMatch(b, /privileged:\s*true|docker\.sock|network_mode:\s+(?!host)|pid:\s*host|ipc:\s*host/, id);
    const restart = b.match(/restart:\s*"?([a-z-]+)"?/)?.[1];
    if (EXCEPT.restartNo.has(svc)) assert.equal(restart, "no", id); else assert.equal(restart, "unless-stopped", id);
  }
});
test("architecture: capability additions match the written allow-list exactly; nothing else adds any", () => {
  for (const { svc, f, name, b } of all) {
    const added = (b.match(/cap_add:\s*\n((?:\s+- [A-Z_]+\n?)+)/)?.[1].match(/[A-Z_]{3,}/g) ?? []).sort();
    assert.deepEqual(added, EXCEPT.capAdd[`${svc}/${name}`] ?? [], `${f}/${name}`);
  }
});
test("architecture: ports are published on 127.0.0.1 (or an address the installer must supply), never on every interface", () => {
  for (const { f, name, b, body } of all) {
    for (const m of b.matchAll(/^\s+- "([^"]+:\d+(?::\d+)?(?:\/(?:tcp|udp))?)"/gm)) {
      if (!/^\S+:\d+:\d+(\/\w+)?$|^\S+:\d+$/.test(m[1])) continue;
      assert.match(m[1], /^(127\.0\.0\.1:|\$\{HOMELAB_ADGUARD_DNS_BIND(:\?[^}]*)?\}:)/, `${f}/${name} publishes ${m[1]} on a private address only`);
    }
    assert.doesNotMatch(b, /^\s+- "?\d+:\d+/m, `${f}/${name}: a bare host:container port would bind every interface`);
    assert.doesNotMatch(body.replace(/GRANIAN_HOST: 0\.0\.0\.0|N8N_LISTEN_ADDRESS: 0\.0\.0\.0|HOSTNAME: 0\.0\.0\.0/g, ""), /0\.0\.0\.0:\d|HOST_IP:\s*0\.0\.0\.0/, f);
  }
});
test("architecture: each service has its own named network, not shared and not the default; only the documented exception uses host networking", () => {
  const seen = new Map();
  for (const [svc, f] of Object.entries(SERVICES)) {
    const t = code(f);
    if (EXCEPT.hostNetwork.has(svc)) { assert.match(t, /network_mode: host/, f); assert.doesNotMatch(t, /^networks:/m, f); continue; }
    assert.doesNotMatch(t, /network_mode:|\n\s+- default\b|\ndefault:/, `${f} uses no default or host network`);
    const names = [...t.matchAll(/^\s{4}name:\s*(\S+)/gm)].map((m) => m[1]).filter((n) => /_/.test(n) && !/\$\{/.test(n.split(":")[0]) || /^[a-z]+_[a-z-]+$/.test(n));
    const nets = t.match(/^networks:\n([\s\S]*?)(?=^\S|$(?![\r\n]))/m)?.[1] ?? "";
    for (const n of nets.matchAll(/^\s{4}name:\s*(\S+)/gm)) { assert.ok(!seen.has(n[1]), `${n[1]} is shared by ${f} and ${seen.get(n[1])}`); seen.set(n[1], f); }
    assert.ok(nets.length > 0, `${f} defines a network`);
    void names;
  }
});
test("architecture: persistent data is in named volumes with fixed names, and no host path other than the media folder is mounted writable", () => {
  for (const [svc, f] of Object.entries(SERVICES)) {
    const t = code(f);
    if (svc !== "searxng") assert.match(t, /^volumes:\n/m, `${f} has named volumes`); // SearXNG keeps no data
    for (const m of t.matchAll(/^\s+- (\/[^\s:]+|\.\/[^\s:]+):\/\S+$/gm)) assert.fail(`${f} mounts the host path ${m[1]} as a short bind; use named volumes`);
    void svc;
  }
});
test("architecture: Jellyfin and Kuma run with a read-only root and a memory-backed /tmp, as proved with the real images", () => {
  for (const f of [SERVICES.jellyfin, SERVICES["uptime-kuma"]]) {
    assert.match(code(f), /read_only: true/, f);
    assert.match(code(f), /tmpfs:\n\s+- \/tmp:/, f);
  }
});
test("ntfy: deny-all by default, no sign-up, no attachments, no relay unless the owner turns it on, no secrets in the file", () => {
  const t = code("deploy/homelab/ntfy/server.yml");
  assert.match(t, /^auth-default-access: "deny-all"$/m);
  assert.match(t, /^enable-signup: false$/m);
  assert.match(t, /^attachment-cache-dir: ""$/m);
  assert.match(t, /^behind-proxy: true$/m);
  assert.doesNotMatch(t, /^upstream-base-url:/m, "the relay is an owner decision and stays commented out");
  assert.doesNotMatch(t, /^(auth-users|auth-tokens|smtp-.*pass|web-push-private)/m, "no credentials in the settings file");
  assert.match(read("deploy/homelab/ntfy/server.yml"), /# upstream-base-url: "https:\/\/ntfy\.sh"/);
});

test("SearXNG: the settings template names no plugin that fetches rule lists at start-up, and removes the Tor-only engines", () => {
  const t = code("deploy/homelab/searxng/settings.yml.template");
  assert.doesNotMatch(t, /tracker_url_remover|tor_check/);
  assert.match(t, /^plugins:\n/m);
  assert.match(t, /remove:\n\s+- ahmia\n\s+- torch/);
  assert.doesNotMatch(t, /jsdelivr|clearurls/i);
  assert.match(read("deploy/homelab/searxng/settings.yml.template"), /jsdelivr[\s\S]*clearurls/i, "the reason is written in a comment");
});

// ---------- service-data backups: wrappers and guards (stand-in docker records calls; the real run is scripts/rehearse-*.sh) ----------
import { chmodSync, mkdirSync, existsSync } from "node:fs";
const bk = (f) => join(repo, "deploy/homelab/backup", f);
// opts.actual: the volume the stand-in service "really" mounts ("" = no containers); opts.psFails: docker ps exits non-zero;
// opts.busy: docker ps --filter volume= lists a running container.
function stubDocker(existing = [], opts = {}) {
  const dir = mkdtempSync(join(tmpdir(), "bk-stub-"));
  const log = join(dir, "calls.log").replaceAll("\\", "/");
  const actual = opts.actual ?? "";
  const body = [
    "#!/usr/bin/env bash",
    `echo "docker $*" >> "${log}"`,
    'case "$*" in',
    `  "volume inspect "*) case " ${existing.join(" ")} " in *" $3 "*) exit 0;; *) exit 1;; esac;;`,
    opts.psFails ? '  "ps "*) exit 1;;' : opts.busy ? '  "ps -q --filter volume="*) echo busy123; exit 0;;' : "",
    actual ? '  "ps -aq --filter label=com.docker.compose.project="*) echo cid1; exit 0;;' : '  "ps "*) exit 0;;',
    actual ? `  "inspect "*) echo "${actual}"; exit 0;;` : "",
    "  *) exit 0;;",
    "esac",
    "",
  ].join("\n");
  writeFileSync(join(dir, "docker"), body);
  chmodSync(join(dir, "docker"), 0o755);
  return { dir, calls: () => (existsSync(log) ? readFileSync(log, "utf8") : "") };
}
const wrapperEnv = (stub, extra = {}) => ({ ...process.env, PATH: `${stub.dir.replaceAll("\\", "/")}:${process.env.PATH}`, MC_BACKUP_PASSPHRASE: ["a", "long", "test", "phrase", String(process.pid)].join("-"), ...extra });
const volumesTsv = read("deploy/homelab/backup/volumes.tsv").split("\n").filter((l) => l && !l.startsWith("#")).map((l) => l.split("\t"));

test("backup wrapper: every service's volume is the one its compose file names, and unknown services are refused", bashOpts, () => {
  const compose = { n8n: "deploy/homelab/n8n/compose.yml", jellyfin: "deploy/homelab/jellyfin/compose.yml", adguard: "deploy/homelab/adguard/compose.yml", "uptime-kuma": "deploy/homelab/uptime-kuma/compose.yml",
    ntfy: "deploy/homelab/ntfy/compose.yml", "stirling-pdf": "deploy/homelab/stirling-pdf/compose.yml", "mission-control": "deploy/docker-compose.yml",
    "home-assistant": "deploy/homelab/home-assistant/compose.yml" };
  assert.deepEqual(volumesTsv.map((r) => r[0]).sort(), Object.keys(compose).sort());
  for (const [svc, vol] of volumesTsv.map((r) => [r[0], r[1]])) assert.ok(code(compose[svc]).includes(`:-${vol}}`) || code(compose[svc]).includes(`name: ${vol}`), `${svc} -> ${vol}`);
  const s = stubDocker();
  const r = spawnSync("bash", [bk("homelab-backup.sh"), "nope", join(s.dir, "out")], { encoding: "utf8", env: wrapperEnv(s) });
  assert.notEqual(r.status, 0); assert.match(r.stderr, /unknown service/); assert.equal(s.calls(), "");
});

test("backup wrapper: encryption is required, so no passphrase means no backup and no docker call", bashOpts, () => {
  const s = stubDocker(["n8n_n8n-data"], { actual: "volume n8n_n8n-data" });
  const env = wrapperEnv(s); delete env.MC_BACKUP_PASSPHRASE;
  const r = spawnSync("bash", [bk("homelab-backup.sh"), "n8n", join(s.dir, "out")], { encoding: "utf8", env });
  assert.notEqual(r.status, 0); assert.match(r.stderr, /no passphrase is set/); assert.doesNotMatch(s.calls(), /docker run/);
});

test("backup wrapper: backs up only the volume the service's containers really mount, and refuses when the table and the mounts disagree or Docker cannot answer", bashOpts, () => {
  const run = (s) => spawnSync("bash", [bk("homelab-backup.sh"), "n8n", join(s.dir, "out")], { encoding: "utf8", env: wrapperEnv(s) });
  const same = stubDocker(["n8n_n8n-data"], { actual: "volume n8n_n8n-data" });
  run(same);
  assert.match(same.calls(), /docker run /, "agreeing table and mount: the backup goes ahead");
  for (const [label, opts, re] of [
    ["mounts a different volume", { actual: "volume n8n_other" }, /containers mount 'n8n_other'/],
    ["mounts a host folder", { actual: "bind " }, /not a named Docker volume/],
    ["no containers at all", {}, /no container of the 'n8n' compose project exists/],
    ["docker ps fails", { psFails: true }, /docker ps failed/],
  ]) {
    const s = stubDocker(["n8n_n8n-data", "n8n_other"], opts);
    const r = run(s);
    assert.notEqual(r.status, 0, label);
    assert.match(r.stderr, re, label);
    assert.doesNotMatch(s.calls(), /docker run /, `${label}: nothing was backed up`);
  }
  const busy = stubDocker(["n8n_n8n-data"], { actual: "volume n8n_n8n-data", busy: true });
  assert.notEqual(run(busy).status, 0, "a volume in use is refused");
  const psFail = spawnSync("bash", [join(repo, "deploy/volume-backup.sh"), join(busy.dir, "o2")], { encoding: "utf8", env: wrapperEnv(stubDocker(["mission-control_mission-data"], { psFails: true })) });
  assert.match(psFail.stderr, /docker ps failed, so I cannot tell/);
});

test("restore wrapper: never targets any live service volume, an existing volume, or what a variable points at; only .tgz.enc", bashOpts, () => {
  for (const [svc, vol] of volumesTsv.map((r) => [r[0], r[1]])) {
    const s = stubDocker();
    const r = spawnSync("bash", [bk("homelab-restore.sh"), svc, "x.tgz.enc", vol], { encoding: "utf8", env: wrapperEnv(s) });
    assert.notEqual(r.status, 0, vol); assert.match(r.stderr, /live data volume/, vol);
    assert.equal(s.calls(), "", `no docker call for ${vol}`);
  }
  // a service's volume named as the target of a DIFFERENT service's restore is refused too
  const s = stubDocker();
  assert.notEqual(spawnSync("bash", [bk("homelab-restore.sh"), "ntfy", "x.tgz.enc", "n8n_n8n-data"], { encoding: "utf8", env: wrapperEnv(s) }).status, 0);
  const viaVar = spawnSync("bash", [bk("homelab-restore.sh"), "n8n", "x.tgz.enc", "my-copy"], { encoding: "utf8", env: wrapperEnv(stubDocker(), { HOMELAB_N8N_DATA_VOLUME: "my-copy" }) });
  assert.match(viaVar.stderr, /points a service at right now/);
  const plain = spawnSync("bash", [bk("homelab-restore.sh"), "n8n", "x.tgz", "fresh"], { encoding: "utf8", env: wrapperEnv(stubDocker()) });
  assert.match(plain.stderr, /only encrypted backups/);
  const dir = mkdtempSync(join(tmpdir(), "bk-"));
  const exists = stubDocker(["fresh-copy"]); writeFileSync(join(dir, "b.tgz.enc"), "x"); writeFileSync(join(dir, "b.tgz.enc.sha256"), "x  b.tgz.enc\n");
  const r2 = spawnSync("bash", [bk("homelab-restore.sh"), "n8n", join(dir, "b.tgz.enc"), "fresh-copy"], { encoding: "utf8", env: wrapperEnv(exists) });
  assert.notEqual(r2.status, 0);
  assert.doesNotMatch(exists.calls(), /volume create|docker run/);
});

test("restic scripts: pinned image, read-only source mounts, password by file, and no command that deletes anything", () => {
  for (const f of ["restic-backup.sh", "restic-restore.sh"]) {
    const t = code(`deploy/homelab/backup/${f}`);
    assert.match(t, /restic\/restic:\d+\.\d+\.\d+@sha256:[0-9a-f]{64}/, f);
    assert.doesNotMatch(t, /\b(forget|prune|unlock --remove-all|rm\s+-|rmdir\s+\/repo|volume rm|volume prune|system prune)\b/, f);
    assert.doesNotMatch(t, /RESTIC_PASSWORD=|--password\b/, `${f}: the password is never an argument or variable`);
    assert.doesNotMatch(t, /--privileged|docker\.sock/, f);
  }
  const b = code("deploy/homelab/backup/restic-backup.sh");
  assert.match(b, /-v "\$v":\/data\/"\$v":ro/, "volumes are mounted read-only");
  assert.match(b, /RESTIC_PASSWORD_FILE=\/pw/);
  const r = code("deploy/homelab/backup/restic-restore.sh");
  assert.match(r, /-v "\$repo":\/repo:ro/, "the repository is read-only during a restore");
  assert.match(r, /rg_new_volume/); // the guard refuses an existing name: "already exists ... nothing is overwritten"
  assert.match(readFileSync(join(repo, "deploy/restore-guard.sh"), "utf8"), /already exists\. Choose a name that is not in use; nothing is overwritten/);
  // P1 hardening: no network, no live-volume override, a failed docker ps is not "nothing running", the same password checks both ways
  for (const f of ["restic-backup.sh", "restic-restore.sh"]) {
    const t = code(`deploy/homelab/backup/${f}`);
    const lines = t.split("\n").filter((l) => /docker run|common=\(/.test(l));
    assert.ok(lines.length >= 1 && lines.every((l) => /--network none/.test(l) || /docker run "\$\{common/.test(l)), `${f}: every container has --network none`);
    assert.match(t, /must be mode 600 or 400/, `${f}: password file mode check`);
    assert.match(t, /at least 12 characters/, `${f}: password length check`);
    assert.match(t, /inside the repository folder/, `${f}: password not inside the repository`);
  }
  assert.doesNotMatch(b, /ALLOW_RUNNING/);
  assert.match(b, /users=\$\(docker ps -q [^\n]*\) \|\| die/);
  assert.match(r, /rg_new_volume/); assert.match(r, /rg_complete/); assert.doesNotMatch(r, /RESTORE-INCOMPLETE-DO-NOT-USE/);
});

test("every installer refuses a volume left by a restore that is not complete", () => {
  for (const f of ["adguard", "jellyfin", "n8n", "uptime-kuma"]) {
    const t = readFileSync(join(repo, `deploy/homelab/${f}/install.sh`), "utf8");
    assert.match(t, /restore-guard\.sh/, `${f} sources the guard`);
    assert.match(t, /rg_usable "\$volume" \|\| fail/, `${f} checks its volume`);
  }
  const lib = readFileSync(join(repo, "deploy/homelab/lib/homelab-lib.sh"), "utf8");
  assert.match(lib, /rg_usable "\$v" \|\| fail/, "the shared installer (searxng, stirling-pdf, umami) checks every compose volume");
  assert.match(lib, /config --format json/);
});

// ---------- personal cloud: one instance word derives secrets, port, project, network and storage together ----------
test("personal-cloud.sh: a business instance never falls back to the personal secrets, port or project, and nothing is silently overridden", bashOpts, () => {
  const pc = join(repo, "deploy/homelab/personal-cloud.sh");
  const dir = mkdtempSync(join(tmpdir(), "pc-"));
  const log = join(dir, "calls.log").replaceAll("\\", "/");
  // The stand-in docker answers from environment variables: PS_PROJECT (what the project's own containers publish), PS_ALL, NETS ("id|name|project|subnet" lines), NET_FAIL, PS_FAIL.
  writeFileSync(join(dir, "docker"), `#!/usr/bin/env bash
echo "docker $*" >> "${log}"
env | grep '^HOMELAB_' | sort >> "${log}"
case "$*" in
  "ps --filter label=com.docker.compose.project="*) [ "$PS_FAIL" = 1 ] && exit 1; printf '%s' "$PS_PROJECT";;
  "ps --format"*) [ "$PS_FAIL" = 1 ] && exit 1; printf '%s' "$PS_ALL";;
  "compose "*"config --format json") printf '%s' "$PC_CONFIG";;
  "volume ls -q") [ "$VOL_FAIL" = 1 ] && exit 1; printf '%s\\n' $VOLS;;
  "volume inspect"*) printf '%s' "$VOL_OP";;
  "network ls -q") [ "$NET_FAIL" = ls ] && exit 1; printf '%s' "$NETS" | cut -d'|' -f1;;
  "network inspect"*) [ "$NET_FAIL" = inspect ] && exit 1; id="\${@: -1}"; printf '%s\\n' "$NETS" | grep "^$id|" | cut -d'|' -f2-4 | tr '|' '|';;
esac
exit 0
`);
  writeFileSync(join(dir, "ss"), `#!/usr/bin/env bash\nprintf '%s' "$SS_OUT"\n[ "$SS_FAIL" != 1 ]\n`);
  chmodSync(join(dir, "docker"), 0o755); chmodSync(join(dir, "ss"), 0o755);
  const etc = join(dir, "etc"); mkdirSync(join(etc, "homelab-nextcloud-personal"), { recursive: true }); mkdirSync(join(etc, "homelab-nextcloud-business"), { recursive: true });
  const personal = join(etc, "homelab-nextcloud-personal/env"), business = join(etc, "homelab-nextcloud-business/env");
  const pw = (tag) => `${tag}-${"x".repeat(8)}-${process.pid}-secretvalue`;
  writeFileSync(personal, `POSTGRES_PASSWORD=${pw("p1")}\nNEXTCLOUD_ADMIN_PASSWORD=${pw("p2")}\nNEXTCLOUD_ADMIN_USER=admin\n`, { mode: 0o600 });
  const base = { ...process.env, PATH: `${dir.replaceAll("\\", "/")}:${process.env.PATH}`, HOMELAB_PERSONAL_CLOUD_ETC: etc.replaceAll("\\", "/"), PC_CONFIG: '{"volumes":{}}' };
  for (const k of Object.keys(base)) if (k.startsWith("HOMELAB_") && k !== "HOMELAB_PERSONAL_CLOUD_ETC") delete base[k];
  const run = (args, env = {}) => { try { writeFileSync(log, ""); } catch { /* fresh */ } return spawnSync("bash", [pc, ...args], { encoding: "utf8", env: { ...base, ...env } }); };
  const calls = () => readFileSync(log, "utf8");
  const goodBusiness = () => writeFileSync(business, `POSTGRES_PASSWORD=${pw("b1")}\nNEXTCLOUD_ADMIN_PASSWORD=${pw("b2")}\nNEXTCLOUD_ADMIN_USER=admin\n`, { mode: 0o600 });
  // 1. business secrets missing: refused, even though the personal file exists; compose is never called
  let r = run(["nextcloud", "business", "up"]);
  assert.notEqual(r.status, 0); assert.match(r.stderr, /never falls back to the 'personal' secrets/); assert.doesNotMatch(calls(), / up -d/);
  // 2. credentials copied from the other instance: refused whether the whole file or just one password is shared; short ones too
  writeFileSync(business, readFileSync(personal), { mode: 0o600 });
  r = run(["nextcloud", "business", "up"]);
  assert.notEqual(r.status, 0); assert.match(r.stderr, /same value as/); assert.doesNotMatch(calls(), / up -d/);
  writeFileSync(business, `POSTGRES_PASSWORD=${pw("b1")}\nNEXTCLOUD_ADMIN_PASSWORD=${pw("p2")}\n`, { mode: 0o600 });
  r = run(["nextcloud", "business", "up"]);
  assert.notEqual(r.status, 0); assert.match(r.stderr, /NEXTCLOUD_ADMIN_PASSWORD here has the same value as NEXTCLOUD_ADMIN_PASSWORD in /); assert.ok(!r.stderr.includes(pw("p2")), "the value is never printed");
  writeFileSync(business, "POSTGRES_PASSWORD=short\n", { mode: 0o600 });
  assert.match(run(["nextcloud", "business", "up"]).stderr, /shorter than 12 characters/);
  // 3. its own, independent secrets: everything is derived together
  goodBusiness();
  r = run(["nextcloud", "business", "up"]);
  assert.equal(r.status, 0, r.stderr);
  const c = calls();
  assert.match(c, /compose -f .*nextcloud\/compose\.yml -p nextcloud-business up -d/);
  assert.match(c, /HOMELAB_INSTANCE=business/); assert.match(c, /HOMELAB_NEXTCLOUD_PORT=8181/); assert.match(c, /homelab-nextcloud-business\/env/);
  assert.match(c, /HOMELAB_NEXTCLOUD_SUBNET=10\.231\.81\.0\/24/); assert.match(c, /HOMELAB_NEXTCLOUD_GATEWAY=10\.231\.81\.1/);
  assert.doesNotMatch(c, /8180|nextcloud-personal|10\.231\.80/);
  // 4. a variable that disagrees with the instance is refused, not overridden
  for (const env of [{ HOMELAB_NEXTCLOUD_PORT: "8180" }, { HOMELAB_NEXTCLOUD_ENV_FILE: personal.replaceAll("\\", "/") }, { HOMELAB_INSTANCE: "personal" }]) {
    r = run(["nextcloud", "business", "up"], env);
    assert.notEqual(r.status, 0, JSON.stringify(env)); assert.match(r.stderr, /unset it/); assert.doesNotMatch(calls(), / up -d/);
  }
  // 5. unknown instance or service, and a secrets file that names another instance
  assert.match(run(["nextcloud", "prod", "up"]).stderr, /'personal' or 'business'/);
  assert.match(run(["nextcloudd", "personal", "up"]).stderr, /unknown service/);
  writeFileSync(business, `HOMELAB_INSTANCE=personal\nPOSTGRES_PASSWORD=${pw("b1")}\n`, { mode: 0o600 });
  assert.match(run(["nextcloud", "business", "up"]).stderr, /names a different instance/);
  goodBusiness();
  // 6. the port: held by something else, or not visibly ours, is refused; our own container publishing it (a re-run) is fine; a failed query refuses
  r = run(["nextcloud", "business", "up"], { SS_OUT: "LISTEN 0 4096 127.0.0.1:8181 0.0.0.0:*" });
  assert.notEqual(r.status, 0); assert.match(r.stderr, /port 8181 is in use and it is not by the 'nextcloud-business' containers/); assert.doesNotMatch(calls(), / up -d/);
  r = run(["nextcloud", "business", "up"], { SS_OUT: "LISTEN 0 4096 127.0.0.1:8181 0.0.0.0:*", PS_PROJECT: "127.0.0.1:8181->80/tcp" });
  assert.equal(r.status, 0, r.stderr);
  r = run(["nextcloud", "business", "up"], { PS_ALL: "0.0.0.0:8181->80/tcp" });
  assert.notEqual(r.status, 0); assert.match(r.stderr, /a container publishes port 8181 even though nothing is listening/);
  for (const env of [{ SS_FAIL: "1" }, { PS_FAIL: "1" }]) { r = run(["nextcloud", "business", "up"], env); assert.notEqual(r.status, 0, JSON.stringify(env)); assert.doesNotMatch(calls(), / up -d/); }
  // 7. the subnet: a foreign network that overlaps it is refused (even a wider one), a failed network query refuses, and our own network is fine
  r = run(["nextcloud", "business", "up"], { NETS: "n1|othernet|other|10.231.0.0/16" });
  assert.notEqual(r.status, 0); assert.match(r.stderr, /overlaps 10\.231\.0\.0\/16, which belongs to Docker network 'othernet'/); assert.doesNotMatch(calls(), / up -d/);
  for (const NET_FAIL of ["ls", "inspect"]) { r = run(["nextcloud", "business", "up"], { NETS: "n1|othernet|other|192.168.5.0/24", NET_FAIL }); assert.notEqual(r.status, 0, NET_FAIL); assert.match(r.stderr, /docker network (ls|inspect)/); }
  r = run(["nextcloud", "business", "up"], { NETS: "n1|nextcloud_business|nextcloud-business|10.231.81.0/24\nn2|bridge||172.17.0.0/16" });
  assert.equal(r.status, 0, r.stderr);
  // 7b. a volume of this instance left by a restore that is not complete is refused; a complete one passes; an unreadable compose file or a failed Docker query refuses
  const stateDir = join(dir, "state"); mkdirSync(stateDir, { mode: 0o700 });
  const restored = { PC_CONFIG: '{"volumes":{"data":{"name":"nextcloud_business_data"},"db":{"name":"nextcloud_business_db"}}}', VOLS: "nextcloud_business_data nextcloud_business_db", VOL_OP: "abc123", HOMELAB_RESTORE_STATE_DIR: stateDir.replaceAll("\\", "/") };
  r = run(["nextcloud", "business", "up"], restored);
  assert.notEqual(r.status, 0); assert.match(r.stderr, /not recorded as complete/); assert.match(r.stderr, /nothing was started/); assert.doesNotMatch(calls(), /-p nextcloud-business up/);
  writeFileSync(join(stateDir, "nextcloud_business_data.state"), "incomplete abc123 2026-12-11T00:00:00Z\n");
  r = run(["nextcloud", "business", "up"], restored); assert.notEqual(r.status, 0); assert.doesNotMatch(calls(), /-p nextcloud-business up/);
  writeFileSync(join(stateDir, "nextcloud_business_data.state"), "complete abc123 2026-12-11T00:00:00Z\n");
  writeFileSync(join(stateDir, "nextcloud_business_db.state"), "complete abc123 2026-12-11T00:00:00Z\n");
  r = run(["nextcloud", "business", "up"], restored); assert.equal(r.status, 0, r.stderr); assert.match(calls(), /-p nextcloud-business up -d/);
  r = run(["nextcloud", "business", "up"], { ...restored, PC_CONFIG: "" }); assert.notEqual(r.status, 0); assert.match(r.stderr, /compose configuration|volume names/);
  r = run(["nextcloud", "business", "up"], { ...restored, VOL_FAIL: "1" }); assert.notEqual(r.status, 0); assert.match(r.stderr, /docker volume ls failed/);
  // a docker failure while looking for who publishes the port is a refusal, not "nobody" (no pipe that hides it)
  r = run(["nextcloud", "business", "up"], { PS_FAIL: "1" }); assert.notEqual(r.status, 0);
  assert.doesNotMatch(readFileSync(join(repo, "deploy/homelab/personal-cloud.sh"), "utf8"), /docker ps[^\n]*\|[^\n]*\|\| true/);
  // 8. down never removes volumes; paperless and immich get their own ports
  r = run(["nextcloud", "business", "down"]); assert.equal(r.status, 0); assert.doesNotMatch(calls(), / -v|--volumes/);
  r = run(["paperless-ngx", "business", "config"]); assert.equal(r.status, 0); assert.match(calls(), /HOMELAB_PAPERLESS_PORT=8011/);
  r = run(["immich", "personal", "config"]); assert.match(calls(), /HOMELAB_IMMICH_PORT=2283/);
});

test("personal cloud compose files: no fallback to the personal instance, and Nextcloud trusts only its own gateway", () => {
  for (const [svc, v] of [["nextcloud", "NEXTCLOUD"], ["paperless-ngx", "PAPERLESS"], ["immich", "IMMICH"]]) {
    const t = code(`deploy/homelab/${svc}/compose.yml`);
    assert.doesNotMatch(t, /:-personal|-personal\/env/, `${svc}: no personal fallback`);
    assert.match(t, new RegExp(`HOMELAB_INSTANCE:\\?`), svc);
    assert.match(t, new RegExp(`HOMELAB_${v}_ENV_FILE:\\?`), svc);
    assert.match(t, new RegExp(`HOMELAB_${v}_PORT:\\?`), svc);
  }
  const nc = code("deploy/homelab/nextcloud/compose.yml");
  assert.doesNotMatch(nc, /172\.16\.0\.0\/12|TRUSTED_PROXIES: [^\n]*\/1[0-9]\b/);
  assert.match(nc, /TRUSTED_PROXIES: \$\{HOMELAB_NEXTCLOUD_GATEWAY:\?/);
  assert.match(nc, /ipam:\n\s+config:\n\s+- subnet: \$\{HOMELAB_NEXTCLOUD_SUBNET:\?[^\n]*\n\s+gateway: \$\{HOMELAB_NEXTCLOUD_GATEWAY:\?/);
});

test("every installer checks ownership labels and container identity before it stops or replaces anything", () => {
  for (const svc of ["jellyfin", "uptime-kuma", "n8n"]) {
    const t = code(`deploy/homelab/${svc}/install.sh`);
    assert.match(t, /com\.docker\.compose\.project/, `${svc}: compose project label checked`);
    assert.match(t, /com\.docker\.compose\.service/, `${svc}: compose service label checked`);
    assert.match(t, /was not made from this compose\.yml/, `${svc}: refuses a container that only has the name`);
    assert.doesNotMatch(t, /docker stop "\$name"/, `${svc}: never stops by name alone`);
    assert.doesNotMatch(t, /"\$\{compose\[@\]\}" stop\b/, `${svc}: no project-wide compose stop`);
  }
  const adguard = code("deploy/homelab/adguard/install.sh");
  assert.match(adguard, /owned_ct/); assert.match(adguard, /homelab\.owner/);
  const lib = code("deploy/homelab/lib/homelab-lib.sh");
  assert.match(lib, /has_label "\$id" container \|\| fail/, "the shared library confirms the label before docker stop");
  for (const svc of ["searxng", "stirling-pdf", "umami"]) assert.match(code(`deploy/homelab/${svc}/install.sh`), /homelab-lib\.sh/, `${svc} uses the shared, label-checking library`);
});

test("NETWORK.md and INSTALL-ORDER.md: the reviewed corrections are written down, and the risky options stay disabled", () => {
  const n = read("docs/homelab/NETWORK.md");
  assert.match(n, /Defaults: the household VPN gateway, subnet routing, the exit node and replacing anyone's DNS all stay DISABLED/);
  assert.match(n, /sysctl-before-exitnode\.txt[\s\S]*while IFS== read -r k v; do sudo sysctl -w/, "exit-node rollback restores the recorded values explicitly");
  assert.doesNotMatch(n, /sudo rm \/etc\/sysctl\.d\/99-homelab-exitnode\.conf && sudo sysctl --system/, "the old rollback that left the running value in place is gone");
  assert.match(n, /does not guarantee AdGuard is used/);
  assert.match(n, /household DNS: NOT part of this plan/);
  assert.match(n, /Dropping forwarded IPv6 on the\s+gateway is not enough on its own/);
  assert.match(n, /\*router's\* router advertisements/);
  const o = read("docs/homelab/INSTALL-ORDER.md");
  const at = (re) => o.search(re);
  const order = [/## Phase 0/, /## Phase 1/, /\*\*Uptime Kuma\*\*/, /\*\*ntfy\*\*/, /Ozo containment hotfix/, /\*\*n8n\*\*/, /## Phase 2/, /## Phase 3/, /\*\*Paperless-ngx\.\*\*/, /\*\*Nextcloud\.\*\*/, /\*\*Immich\*\*/, /## Phase 4/];
  const pos = order.map(at);
  assert.ok(pos.every((p) => p >= 0), `all parts present: ${pos}`);
  assert.deepEqual([...pos].sort((a, b) => a - b), pos, "in the required order");
  assert.match(o, /iOS relay off/); assert.match(o, /No real documents or photos\s+go in until an isolated recovery test has passed/);
});

test("inspect-check.py: memory-backed folders are found where the real Docker lists them, in either compose form, and extras are refused", { skip: spawnSync("python3", ["-c", "pass"]).status === 0 ? false : "python3 is needed" }, () => {
  // The two shapes were read from Docker Engine 29.10.1: compose's short "tmpfs:" key appears only in HostConfig.Tmpfs,
  // the long "type: tmpfs" form only in Mounts.
  const file = join(mkdtempSync(join(tmpdir(), "inspect-check-")), "c.json");
  const check = (Tmpfs, Mounts, mounts) => {
    writeFileSync(file, JSON.stringify([{
      State: { Running: true }, Config: { Labels: { "homelab.installer": "x" }, User: "" }, NetworkSettings: { Ports: {}, Networks: { n: {} } }, Mounts,
      HostConfig: { Tmpfs, CapDrop: ["ALL"], SecurityOpt: ["no-new-privileges:true"], ReadonlyRootfs: true, Memory: 1, NanoCpus: 1, PidsLimit: 1, LogConfig: { Config: { "max-size": "10m" } }, RestartPolicy: { Name: "unless-stopped" } },
    }]));
    const r = spawnSync("python3", [join(repo, "deploy/homelab/lib/inspect-check.py"), "container", file, "--label", "x", "--user", "root", "--ports", "none", "--mounts", mounts, "--readonly", "yes", "--networks", "n", "--restart", "unless-stopped"], { encoding: "utf8" });
    return [r.status, r.stdout.trim()];
  };
  const long = [{ Type: "tmpfs", Source: "", Destination: "/tmp", RW: true }];
  assert.deepEqual(check({ "/tmp": "size=1m" }, [], "tmpfs:/tmp"), [0, ""], "short form");
  assert.deepEqual(check(undefined, long, "tmpfs:/tmp"), [0, ""], "long form");
  assert.deepEqual(check({ "/cache": "" }, long, "tmpfs:/tmp,tmpfs:/cache"), [0, ""], "both at once");
  assert.deepEqual(check(null, [], "tmpfs:/tmp"), [1, "UNSAFE: mounts are [], expected [tmpfs:/tmp]"], "missing");
  assert.deepEqual(check({ "/tmp": "", "/extra": "" }, [], "tmpfs:/tmp"), [1, "UNSAFE: mounts are [tmpfs:/extra tmpfs:/tmp], expected [tmpfs:/tmp]"], "unexpected");
});
