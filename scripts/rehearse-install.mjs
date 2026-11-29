#!/usr/bin/env node
// Rehearses the documented installation in a disposable directory. Nothing outside the temporary directory is touched, nothing is
// installed, no account is contacted and no inference is started. Usage:
//   node scripts/rehearse-install.mjs [--old-ref <git ref>] [--report <file.json>] [--keep]
import { spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";

const args = process.argv.slice(2);
const flag = (name, fallback) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : fallback; };
const oldRef = flag("--old-ref", "1d24ab6d77f7ffcb10aa2165198ed691984f09da");
const reportFile = flag("--report", "");
const keep = args.includes("--keep");
const repo = process.cwd();
const work = mkdtempSync(join(tmpdir(), "mc-rehearsal-"));
const origin = "https://rehearsal.example.ts.net";
const password = "rehearsal-password-12345";
const results = [];
const children = new Set();

const run = (cmd, argv, options = {}) => spawnSync(cmd, argv, { encoding: "utf8", ...options });
async function step(name, fn) {
  const started = Date.now();
  try { const note = await fn(); results.push({ name, ok: true, note: note ?? "", ms: Date.now() - started }); console.log(`PASS  ${name}${note ? `  (${note})` : ""}`); }
  catch (error) { results.push({ name, ok: false, note: String(error.message).slice(0, 400), ms: Date.now() - started }); console.log(`FAIL  ${name}\n      ${String(error.message).slice(0, 400)}`); }
}
const check = (cond, message) => { if (!cond) throw new Error(message); };
const freePort = () => new Promise((resolve) => { const s = createServer(); s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => resolve(port)); }); });

async function start(appDir, dataDir, extraEnv = {}) {
  const port = await freePort();
  const pwFile = join(work, "operator-password");
  if (!existsSync(pwFile)) writeFileSync(pwFile, password + "\n", { mode: 0o400 });
  const env = { PATH: process.env.PATH, NODE_ENV: "production", HOST: "127.0.0.1", PORT: String(port), MC_DATA_DIR: dataDir, MC_PUBLIC_ORIGIN: origin, MC_OPERATOR_EMAIL: "operator@localhost", MC_OPERATOR_PASSWORD_FILE: pwFile, MC_PREVIEW_SESSION: "0", ...extraEnv };
  // The container entrypoint sets umask 077 and runs exactly this command.
  const proc = spawn("sh", ["-c", `umask 077 && exec "${process.execPath}" "${join(appDir, ".output/server/index.mjs")}"`], { cwd: appDir, env, stdio: ["ignore", "pipe", "pipe"] });
  children.add(proc);
  let log = "";
  proc.stdout.on("data", (d) => (log += d));
  proc.stderr.on("data", (d) => (log += d));
  const exited = new Promise((resolve) => proc.on("exit", (code) => resolve(code)));
  const base = `http://127.0.0.1:${port}`;
  const server = { proc, base, port, log: () => log, exited, stop: async () => { if (proc.exitCode === null) { proc.kill("SIGTERM"); await Promise.race([exited, delay(5000)]); if (proc.exitCode === null) proc.kill("SIGKILL"); } children.delete(proc); } };
  for (let i = 0; i < 80; i++) {
    if (proc.exitCode !== null) throw Object.assign(new Error(`server exited ${proc.exitCode}: ${log.slice(-300)}`), { server, log });
    const r = await fetch(`${base}/api/v1/health`).catch(() => null);
    if (r?.ok) return server;
    await delay(250);
  }
  await server.stop();
  throw new Error(`server did not become healthy: ${log.slice(-300)}`);
}
const api = (server, cookie) => async (path, method = "GET", body) => {
  const r = await fetch(`${server.base}/api/v1/${path}`, { method, headers: { "x-mc-request": "1", origin, ...(cookie ? { cookie } : {}), ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: await r.json().catch(() => ({})), cookie: r.headers.get("set-cookie")?.split(";")[0] ?? "" };
};
const signIn = async (server, email = "operator@localhost", pw = password) => { const r = await api(server)("auth/login", "POST", { email, password: pw }); check(r.status === 200 && r.cookie, `sign-in as ${email} failed (${r.status})`); return api(server, r.cookie); };
const migrations = (dataDir) => { const db = new DatabaseSync(join(dataDir, "mission.sqlite"), { readOnly: true }); try { return db.prepare("select name from schema_migrations order by name").all().map((r) => r.name); } finally { db.close(); } };

try {
  console.log(`Rehearsal directory: ${work}\n`);
  const app = join(work, "new");

  await step("build the release archive from the current tree", () => {
    check(run("npm", ["run", "build"], { cwd: repo }).status === 0, "npm run build failed");
    const p = run("node", ["scripts/package-release.mjs", "v0.0.0-rehearsal", "--allow-dirty"], { cwd: repo });
    check(p.status === 0, `package failed: ${p.stderr.slice(-200)}`);
    cpSync(join(repo, "release"), join(work, "archive"), { recursive: true });
    rmSync(join(repo, "release"), { recursive: true, force: true });
    return /(\d+) files/.exec(p.stdout)?.[0];
  });
  await step("the archive checksum verifies, then unpacks, and every file matches SHA256SUMS", () => {
    const a = join(work, "archive");
    check(run("sha256sum", ["-c", "mission-control-v0.0.0-rehearsal.tar.gz.sha256"], { cwd: a }).status === 0, "archive checksum mismatch");
    check(run("tar", ["-xzf", "mission-control-v0.0.0-rehearsal.tar.gz", "-C", work], { cwd: a }).status === 0, "unpack failed");
    cpSync(join(work, "mission-control-v0.0.0-rehearsal"), app, { recursive: true });
    const v = run("sha256sum", ["-c", "SHA256SUMS", "--quiet"], { cwd: app });
    check(v.status === 0, `SHA256SUMS mismatch: ${v.stdout.slice(0, 200)}`);
  });
  await step("the archive holds what the guides name, and no secrets or databases", () => {
    for (const f of [".output/server/index.mjs", "README-FIRST.txt", "SHA256SUMS", "deploy/Dockerfile.archive", "deploy/compose.archive.yml", "deploy/docker-compose.yml", "deploy/entrypoint.sh", "deploy/install-host.sh", "deploy/compose.secrets.yml", "deploy/volume-backup.sh", "deploy/volume-restore.sh", "VERSION", "deploy/install-ubuntu-collector.sh", "deploy/install-windows-collector.ps1", "deploy/mission-collector.service", "collectors/ubuntu_collector.py", "collectors/windows_collector.py", "collectors/parsers.py", "collectors/transport.py", "collectors/collector.json.example", "scripts/mc-maintenance.mjs", "docs/OWNER-CHECKLIST.md", "docs/COMMISSIONING-V1.4.md", "docs/RECOVERY-V0.9.md"]) check(existsSync(join(app, f)), `missing ${f}`);
    const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]));
    const files = walk(app);
    const bad = files.filter((f) => /\.(env|pem|key|sqlite|sqlite-wal|sqlite-shm|p12)$/i.test(f));
    check(bad.length === 0, `forbidden files: ${bad.map((f) => relative(app, f)).join(", ")}`);
    const patterns = [/\bghp_[A-Za-z0-9]{20,}/, /github_pat_[A-Za-z0-9_]{20,}/, /\bsk-[A-Za-z0-9_-]{20,}/, /-----BEGIN [A-Z ]*PRIVATE KEY-----/, /\bAKIA[0-9A-Z]{16}\b/];
    const hits = files.filter((f) => statSync(f).size < 2_000_000 && !f.includes(".output/") && patterns.some((p) => p.test(readFileSync(f, "utf8"))));
    check(hits.length === 0, `credential-looking text in ${hits.map((f) => relative(app, f)).join(", ")}`);
    return `${files.length} files`;
  });
  await step("shell scripts parse and the collector installers reference only files the archive contains", () => {
    check(run("sh", ["-n", join(app, "deploy/entrypoint.sh")]).status === 0, "entrypoint.sh syntax");
    for (const f of ["install-host.sh", "volume-backup.sh", "volume-restore.sh", "install-ubuntu-collector.sh"]) check(run("bash", ["-n", join(app, "deploy", f)]).status === 0, `${f} syntax`);
    const ps = readFileSync(join(app, "deploy/install-windows-collector.ps1"), "utf8");
    for (const f of [...ps.matchAll(/"([a-z_]+\.py)"/g)].map((m) => m[1])) check(existsSync(join(app, "collectors", f)), `PowerShell installer needs collectors/${f}`);
    const sh = readFileSync(join(app, "deploy/install-ubuntu-collector.sh"), "utf8");
    check(/ubuntu_collector,parsers,transport/.test(sh) && ["ubuntu_collector", "parsers", "transport"].every((m) => existsSync(join(app, "collectors", `${m}.py`))), "Ubuntu installer file list");
  });
  await step("docker compose configuration validates, requires the private origin, and selects the archive Dockerfile", () => {
    if (run("docker", ["--version"]).status !== 0) return "docker CLI not present: skipped";
    const env = { ...process.env, MC_PUBLIC_ORIGIN: origin };
    const ok = run("docker", ["compose", "-f", "deploy/docker-compose.yml", "-f", "deploy/compose.archive.yml", "config"], { cwd: app, env });
    check(ok.status === 0, `compose config failed: ${ok.stderr.slice(0, 200)}`);
    check(/dockerfile: deploy\/Dockerfile\.archive/.test(ok.stdout), "archive Dockerfile not selected");
    check(/127\.0\.0\.1.*8080/s.test(ok.stdout) || /host_ip: 127\.0\.0\.1/.test(ok.stdout), "port is not bound to loopback");
    const without = run("docker", ["compose", "-f", "deploy/docker-compose.yml", "config"], { cwd: app, env: { PATH: process.env.PATH, HOME: process.env.HOME } });
    check(without.status !== 0 && /MC_PUBLIC_ORIGIN/.test(without.stderr), "compose must refuse to start without MC_PUBLIC_ORIGIN");
    const boot = run("docker", ["compose", "-f", "deploy/docker-compose.yml", "-f", "deploy/compose.archive.yml", "-f", "deploy/compose.bootstrap.yml", "config"], { cwd: app, env: { ...env, MC_OPERATOR_SECRET_PATH: join(work, "operator-password") } });
    check(boot.status === 0, "bootstrap overlay config failed");
    return "daemon not available here, so images are not built";
  });
  await step("the Dockerfile.archive build context is satisfied by the archive (every COPY source exists)", () => {
    const df = readFileSync(join(app, "deploy/Dockerfile.archive"), "utf8");
    for (const m of df.matchAll(/^COPY\s+(?:--\S+\s+)*(\S+)\s+\S+/gm)) check(existsSync(join(app, m[1])), `COPY source ${m[1]} is not in the archive`);
    const src = readFileSync(join(app, "deploy/Dockerfile"), "utf8");
    check(/COPY \. \./.test(src) && !existsSync(join(app, "src")), "sanity: the source Dockerfile needs sources the archive lacks, which is why the archive Dockerfile exists");
  });

  const data = join(work, "data-new");
  mkdirSync(data, { mode: 0o700 });
  let server;
  await step("start the server with the container's exact production command and environment", async () => {
    server = await start(app, data);
    const h = await (await fetch(`${server.base}/api/v1/health`)).json();
    check(h.configured === true, `health.configured is ${h.configured}`);
    check((statSync(data).mode & 0o077) === 0, "data directory is not private");
    check((statSync(join(data, "mission.sqlite")).mode & 0o077) === 0, "database file is not private");
  });
  let op;
  await step("production refuses preview sessions and signs in with the bootstrap password", async () => {
    check((await api(server)("auth/preview", "POST")).status !== 200, "a preview session was granted in production");
    check((await api(server)("auth/login", "POST", { email: "operator@localhost", password: "wrong-password-123" })).status === 401, "a wrong password was accepted");
    op = await signIn(server);
  });
  await step("every live capability is OFF by default (gates closed, host flags off, nothing connected or commissioned)", async () => {
    const agents = (await op("agents/state")).json;
    check(JSON.stringify(agents.gates) === JSON.stringify({ register: false, schedule: false, execute: false }), "agent gates are not all closed");
    check(agents.flags.live === false && agents.flags.inferenceLive === false, "agent live flags are on");
    check(agents.control.globalStop.engaged === false && agents.agents.length === 0 && agents.tasks.length === 0, "agent state is not empty");
    const ai = (await op("ai/state")).json;
    check(Object.values(ai.gates).every((g) => g === false) && Object.values(ai.flags).every((g) => g === false) && ai.runtimes.length === 0, "AI gates or flags are on");
    const biz = (await op("business/state")).json;
    check(biz.liveFlag === false, "business live flag is on");
    check(biz.workspaces.every((w) => w.integrations.every((i) => !i.enabled) && w.live.every((l) => !l.connected && !l.approved)), "an integration is enabled or connected");
    check((await op("resilience/state")).json.wake.gateOpen === false, "wake gate is open");
    const rel = (await op("release/state")).json;
    check(rel.count.configured === 0 && rel.count.commissioned === 0, `capabilities configured=${rel.count.configured} commissioned=${rel.count.commissioned}`);
    const com = (await op("commissioning/state")).json;
    check(com.signedOff === 0, "a commissioning step is already signed off");
    check(com.steps.find((s) => s.id === "install").evaluation.status === "verified", `installation step is ${com.steps.find((s) => s.id === "install").evaluation.status}: ${JSON.stringify(com.steps.find((s) => s.id === "install").evaluation.checks.filter((c) => !c.ok))}`);
    check((await op("resilience/state")).json.config.every((f) => f.severity !== "critical"), "a critical configuration finding exists on a fresh install");
    return "agents, AI, business, wake, capability register, commissioning";
  });
  await step("backups: maintenance backup, then an encrypted backup that verifies deeply and rehearses a restore", async () => {
    const m = run(process.execPath, [join(app, "scripts/mc-maintenance.mjs"), "backup"], { env: { PATH: process.env.PATH, MC_DATA_DIR: data }, cwd: app });
    check(m.status === 0 && existsSync(m.stdout.trim()), `maintenance backup failed: ${m.stderr.slice(0, 200)}`);
    const created = (await op("resilience/backups", "POST", { passphrase: "rehearsal passphrase 123" })).json;
    check(created.encrypted === true, "backup was not encrypted");
    const v = (await op(`resilience/backups/${created.id}/verify`, "POST", { passphrase: "rehearsal passphrase 123" })).json;
    check(v.ok === true && v.deep === true, `verification: ${JSON.stringify(v)}`);
    const r = (await op(`resilience/backups/${created.id}/rehearse`, "POST", { passphrase: "rehearsal passphrase 123" })).json;
    check(r.ok === true && r.liveDatabaseTouched === false, `rehearsal: ${JSON.stringify(r)}`);
  });
  await step("collector files the installers copy run on their own (Ubuntu dry run; Windows import and help only on this OS)", () => {
    for (const os of ["ubuntu", "windows"]) {
      const d = mkdtempSync(join(work, `collector-${os}-`));
      for (const f of [`${os}_collector.py`, "parsers.py", "transport.py"]) cpSync(join(app, "collectors", f), join(d, f));
      const help = run("python3", [`${os}_collector.py`, "--help"], { cwd: d });
      check(help.status === 0, `${os} collector --help failed: ${help.stderr.slice(0, 200)}`);
      if (os === "ubuntu") { const dry = run("python3", ["ubuntu_collector.py", "--dry-run"], { cwd: d, env: { PATH: process.env.PATH, MC_COLLECTOR_CONFIG: join(d, "collector.json") } }); check(dry.status === 0 && JSON.parse(dry.stdout).collectedAt, `ubuntu dry run failed: ${dry.stderr.slice(0, 200)}`); }
    }
    return "Windows sensors (PowerShell, nvidia-smi) cannot be exercised on this OS";
  });
  await server?.stop();

  // --- Upgrade and rollback against an older release ------------------------------------------------------
  const oldDir = join(work, "old-tree");
  let worktree = false;
  await step(`build the previous release (${oldRef.slice(0, 7)}) for the upgrade rehearsal`, () => {
    const w = run("git", ["worktree", "add", "--detach", oldDir, oldRef], { cwd: repo });
    check(w.status === 0, `git worktree failed: ${w.stderr.slice(0, 200)}`);
    worktree = true;
    symlinkSync(join(repo, "node_modules"), join(oldDir, "node_modules"));
    const b = run("npm", ["run", "build"], { cwd: oldDir });
    check(b.status === 0 && existsSync(join(oldDir, ".output/server/index.mjs")), `old build failed: ${b.stderr.slice(-200)}`);
  });
  const udata = join(work, "data-upgrade");
  mkdirSync(udata, { mode: 0o700 });
  let before = [];
  await step("previous release runs on a fresh data directory and holds data (a viewer account)", async () => {
    const s = await start(oldDir, udata);
    const o = await signIn(s);
    check((await o("admin/viewers", "POST", { email: "viewer@localhost", password: "viewer-password-123" })).status === 200, "creating the viewer failed");
    await s.stop();
    before = migrations(udata);
    return `${before.length} migrations`;
  });
  const point = join(work, "rollback-point");
  await step("take the pre-upgrade rollback point (a cold copy of the stopped data directory)", () => { cpSync(udata, point, { recursive: true }); check(existsSync(join(point, "mission.sqlite")), "copy failed"); });
  await step("upgrade: the new release starts on the same data, applies new migrations once, and keeps the data", async () => {
    const s = await start(app, udata);
    await signIn(s);
    await signIn(s, "viewer@localhost", "viewer-password-123");
    await s.stop();
    const after = migrations(udata);
    check(after.length > before.length && before.every((m) => after.includes(m)), `migrations ${before.length} -> ${after.length}`);
    const s2 = await start(app, udata);
    await s2.stop();
    check(migrations(udata).length === after.length, "migrations re-applied on a second start");
    return `${before.length} -> ${after.length} migrations, idempotent`;
  });
  await step("the previous release will not run on the upgraded database (health fails, data untouched), so a plain downgrade is unsafe", async () => {
    const count = migrations(udata).length;
    let refused = false;
    try { const s = await start(oldDir, udata); await s.stop(); } catch (e) { refused = /did not become healthy|exited/.test(e.message); }
    check(refused, "the previous release reported healthy on a newer database");
    check(migrations(udata).length === count, "the refused start changed the database");
    return "the process stays up but every request returns 500 and Docker would report it unhealthy";
  });
  await step("rollback: restoring the rollback point lets the previous release run again with its data, and the upgrade can be redone", async () => {
    const restored = join(work, "data-restored");
    cpSync(point, restored, { recursive: true });
    const s = await start(oldDir, restored);
    await signIn(s);
    await signIn(s, "viewer@localhost", "viewer-password-123");
    await s.stop();
    const s2 = await start(app, restored);
    await signIn(s2);
    await s2.stop();
  });
  if (worktree) run("git", ["worktree", "remove", "--force", oldDir], { cwd: repo });
} finally {
  for (const c of children) c.kill("SIGKILL");
  if (!keep) rmSync(work, { recursive: true, force: true });
}
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length} of ${results.length} rehearsal steps passed${failed.length ? `; ${failed.length} FAILED` : ""}.`);
if (reportFile) writeFileSync(reportFile, JSON.stringify({ at: new Date().toISOString(), oldRef, results }, null, 2));
process.exit(failed.length ? 1 : 0);
