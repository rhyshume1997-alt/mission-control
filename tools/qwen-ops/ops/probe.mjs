// Read-only probes Qwen Ops may run, through ops/run-op.mjs (operations probe.health, probe.worker, probe.resources,
// probe.homelab, probe.config). Each prints one JSON object. None of them changes anything, and none prints credentials.
// Machine-specific hosts and paths come from qwen-ops.local.json (lib/config.mjs); a probe whose setting is missing says so.
import { execFileSync } from "node:child_process";
import { freemem, totalmem, cpus, uptime } from "node:os";
import { readFileSync, existsSync } from "node:fs";
import { loadConfig } from "../lib/config.mjs";

const config = loadConfig();
const GB = 1024 ** 3;
const notConfigured = (setting) => ({ configured: false, error: `not configured: set ${setting} in qwen-ops.local.json` });

function run(cmd, args, timeout = 20_000) {
  try {
    return { ok: true, out: execFileSync(cmd, args, { encoding: "utf8", timeout, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] }).trim() };
  } catch (e) {
    return { ok: false, error: String(e.stderr || e.message).trim().slice(0, 400) };
  }
}
const ps = (command) => run("powershell", ["-NoProfile", "-NonInteractive", "-Command", command]);

const probes = {
  async health() {
    if (!config.missionControlUrl) return notConfigured("missionControlUrl");
    const PROD = String(config.missionControlUrl).replace(/\/+$/, "");
    const started = Date.now();
    try {
      const res = await fetch(`${PROD}/api/v1/health`, { signal: AbortSignal.timeout(10_000) });
      const body = await res.json().catch(() => null);
      return { url: `${PROD}/api/v1/health`, httpStatus: res.status, ms: Date.now() - started, body };
    } catch (e) {
      return { url: `${PROD}/api/v1/health`, reachable: false, error: String(e.message || e) };
    }
  },

  async worker() {
    if (!config.workerCommandMatch || !config.workerLog) return notConfigured("workerCommandMatch and workerLog");
    const WORKER_LOG = config.workerLog;
    // A literal fragment of the worker's command line, matched with Contains (no pattern), quoted for PowerShell.
    const match = String(config.workerCommandMatch).replace(/'/g, "''");
    const proc = ps(`Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -and $_.CommandLine.Contains('${match}') } | ForEach-Object { '{0} {1:o}' -f $_.ProcessId, $_.CreationDate }`);
    const lines = existsSync(WORKER_LOG) ? readFileSync(WORKER_LOG, "utf8").trim().split(/\r?\n/) : [];
    const last = lines.slice(-6);
    const stamp = [...last].reverse().map((l) => l.match(/^(\d{4}-\d\d-\d\dT[\d:.]+Z)/)?.[1]).find(Boolean) ?? null;
    return {
      processRunning: proc.ok && proc.out.length > 0,
      process: proc.ok ? proc.out || null : proc.error,
      lastLogEntry: stamp,
      minutesSinceLastLogEntry: stamp ? Math.round((Date.now() - Date.parse(stamp)) / 60000) : null,
      recentLog: last.map((l) => l.slice(0, 160)),
      note: "The worker logs claims and completions, not heartbeats; the Workers page in Mission Control shows last contact.",
    };
  },

  async resources() {
    const gpu = run("nvidia-smi", ["--query-gpu=name,memory.used,memory.total,utilization.gpu,temperature.gpu", "--format=csv,noheader,nounits"]);
    const disks = ps("Get-PSDrive -PSProvider FileSystem | Where-Object { $_.Used -ne $null } | ForEach-Object { '{0} {1:N1} {2:N1}' -f $_.Name, ($_.Used/1GB), ($_.Free/1GB) }");
    const ollama = run("ollama", ["ps"]);
    const [name, used, total, util, temp] = gpu.ok ? gpu.out.split(",").map((s) => s.trim()) : [];
    return {
      ramFreeGB: +(freemem() / GB).toFixed(1),
      ramTotalGB: +(totalmem() / GB).toFixed(1),
      cpuThreads: cpus().length,
      uptimeHours: +(uptime() / 3600).toFixed(1),
      gpu: gpu.ok ? { name, memoryUsedMiB: +used, memoryTotalMiB: +total, utilisationPercent: +util, temperatureC: +temp } : { error: gpu.error },
      disks: disks.ok ? disks.out.split(/\r?\n/).map((l) => { const [drive, usedGB, freeGB] = l.trim().split(/\s+/); return { drive, usedGB: +usedGB.replace(/,/g, ""), freeGB: +freeGB.replace(/,/g, "") }; }) : { error: disks.error },
      ollamaLoaded: ollama.ok ? ollama.out.split(/\r?\n/).slice(1).map((l) => l.split(/\s{2,}/)[0]).filter(Boolean) : { error: ollama.error },
    };
  },

  async homelab() {
    if (!config.sshKey || !config.sshTarget) return notConfigured("sshKey and sshTarget");
    // The Lenovo decides what runs: the key's forced command. Nothing is sent as a command from here.
    const r = run("ssh", ["-o", "BatchMode=yes", "-o", "IdentitiesOnly=yes", "-o", "ConnectTimeout=8", "-i", config.sshKey, config.sshTarget], 30_000);
    if (!r.ok) return { reachable: false, error: r.error };
    const sections = {};
    let key = "";
    for (const line of r.out.split(/\r?\n/)) {
      const m = line.match(/^## (\w+)/);
      if (m) { key = m[1]; sections[key] = []; } else if (key && line.trim()) sections[key].push(line.trim());
    }
    // Counts are computed here: Qwen miscounted a list of 28 services as 25 on 6 December 2026, so it is given numbers
    // to quote, not lists to count.
    return { reachable: true, runningServiceCount: sections.services?.length ?? 0, containerCount: sections.containers?.some((l) => /not readable/.test(l)) ? null : sections.containers?.length ?? 0, ...sections };
  },

  async config() {
    if (!config.repoDocs) return notConfigured("repoDocs");
    const REPO_DOCS = config.repoDocs;
    const read = (f) => (existsSync(`${REPO_DOCS}/${f}`) ? readFileSync(`${REPO_DOCS}/${f}`, "utf8") : "");
    const progress = read("PROGRESS.md");
    const owner = progress.split(/^## /m).find((s) => s.startsWith("Needs the owner")) ?? "";
    const rows = (text) => text.split(/\r?\n/).filter((l) => l.startsWith("|") && !/^\|\s*-/.test(l)).slice(1).map((l) => l.split("|").slice(1, -1).map((c) => c.trim()));
    const blocked = read("ROADMAP.md").split(/\r?\n/).filter((l) => /\|\s*Blocked/.test(l)).map((l) => l.split("|").slice(1, -1).map((c) => c.trim()));
    return {
      needsTheOwner: rows(owner).map(([item, why, status]) => ({ item, why, status })),
      roadmapBlocked: blocked.map(([item, status, notes]) => ({ item, status, notes })),
      source: "docs/PROGRESS.md and docs/ROADMAP.md in the Mission Control repository",
    };
  },
};

const name = process.argv[2];
if (!probes[name]) {
  console.log(JSON.stringify({ error: `unknown probe; use one of: ${Object.keys(probes).join(", ")}` }));
  process.exit(2);
}
console.log(JSON.stringify({ probe: name, at: new Date().toISOString(), result: await probes[name]() }, null, 2));
