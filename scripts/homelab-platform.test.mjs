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
