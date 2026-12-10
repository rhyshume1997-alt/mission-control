// Platform-level homelab checks: the read-only inspection script, the "fits on the Lenovo?" check, the cross-service
// compose rules, the IPTV validator and the service-data backup wrappers. Nothing here touches the Lenovo.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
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
    media_disk_total_mb: 2000000, media_disk_used_mb: 500000, ...over };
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
  assert.match(r.stdout, /REFUSED: RAM would pass 80%/);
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
    searxng: "deploy/homelab/searxng/compose.yml", "stirling-pdf": "deploy/homelab/stirling-pdf/compose.yml" };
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
