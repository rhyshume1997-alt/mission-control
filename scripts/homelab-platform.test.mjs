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
