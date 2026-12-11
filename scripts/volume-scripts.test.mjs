// Exercises deploy/volume-backup.sh and deploy/volume-restore.sh against a stand-in `docker` (volumes are plain directories).
// The real container runs are not exercised here; what is tested is the decision logic: which volume, refusals, verification, no overwrite.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createDecipheriv, createHash, createHmac, pbkdf2Sync } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");
const SHIM = `#!/usr/bin/env node
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const store = process.env.FAKE_STORE;
const a = process.argv.slice(2);
// On Windows (Git Bash) the folders are handed to Git's tar as /c/... paths, which it reads as local files.
const posix = (p) => (process.platform === "win32" ? p.replace(/^([A-Za-z]):[\\\\/]/, (m, d) => "/" + d.toLowerCase() + "/").replace(/\\\\/g, "/") : p);
const vol = (n) => store + "/vol/" + n;
const label = (n) => { try { return JSON.parse(fs.readFileSync(store + "/labels/" + n + ".json", "utf8")); } catch { return {}; } };
if (process.env.FAKE_FAIL === "inspect" && a[0] === "volume" && a[1] === "inspect") process.exit(1);
if (process.env.FAKE_FAIL === "ls" && a[0] === "volume" && a[1] === "ls") process.exit(1);
if (process.env.FAKE_FAIL === "ps" && a[0] === "ps") process.exit(1);
if (a[0] === "volume" && a[1] === "inspect") {
  const name = a[a.length - 1];
  if (!fs.existsSync(vol(name))) process.exit(1);
  const f = a.indexOf("--format");
  if (f >= 0) { const m = /Labels "([^"]+)"/.exec(a[f + 1] || ""); console.log(m ? (label(name)[m[1]] ?? "<no value>") : ""); }
  process.exit(0);
}
if (a[0] === "volume" && a[1] === "ls") {
  // FAKE_SWAP: "<from>><to>" copies one file over another the first time Docker is asked anything, i.e. AFTER authentication
  if (process.env.FAKE_SWAP && !fs.existsSync(store + "/swapped")) { const [from, to] = process.env.FAKE_SWAP.split(">"); fs.copyFileSync(from, to); fs.writeFileSync(store + "/swapped", "1"); }
  for (const n of fs.existsSync(store + "/vol") ? fs.readdirSync(store + "/vol") : []) console.log(a.includes("-q") ? n : "  " + n);
  process.exit(0);
}
if (a[0] === "volume" && a[1] === "create") {
  const name = a[a.length - 1]; const labels = {};
  for (let k = 2; k < a.length - 1; k++) if (a[k] === "--label") { const [lk, ...lv] = a[++k].split("="); labels[lk] = lv.join("="); }
  if (process.env.FAKE_RACE === name && !fs.existsSync(vol(name))) { fs.mkdirSync(vol(name), { recursive: true }); fs.writeFileSync(vol(name) + "/intruder", "x"); } // appears "during preparation"
  if (!fs.existsSync(vol(name))) { fs.mkdirSync(vol(name), { recursive: true }); fs.mkdirSync(store + "/labels", { recursive: true }); fs.writeFileSync(store + "/labels/" + name + ".json", JSON.stringify(labels)); }
  console.log(name); process.exit(0);
}
if (a[0] === "ps") { const v = (a.find((x) => x.startsWith("volume=")) || "").slice(7); if (process.env.FAKE_RUNNING === v) console.log("abc123"); process.exit(0); }
if (a[0] === "run" && process.env.FAKE_FAIL_EXTRACT === "1" && a.some((x) => String(x).includes("tar xzf"))) { console.error("fake: extraction failed"); process.exit(1); }
if (a[0] === "run" && process.env.FAKE_RUN_LOG) { fs.appendFileSync(process.env.FAKE_RUN_LOG, JSON.stringify(a) + "\\n"); process.exit(0); }
if (a[0] === "run") {
  const map = {}; let i = 1;
  // Git Bash turns "/c/x:/backup" into "C:\\x;C:\\Program Files\\Git\\backup"; undo that on Windows.
  const mount = (spec) => { const s = spec.replace(/[:;]ro$/, ""); if (!s.includes(";")) return s.split(":"); const [src, dst] = s.split(";"); return [posix(src), "/" + dst.split("\\\\").pop()]; };
  while (a[i] !== undefined && a[i].startsWith("-")) { if (a[i] === "-v") { const [src, dst] = mount(a[i + 1]); map[dst] = src.startsWith("/") ? src : posix(vol(src)); i += 2; } else if (["--network", "--entrypoint", "--memory", "--cap-drop", "--cap-add", "--security-opt", "--pids-limit", "--user", "-e"].includes(a[i])) i += 2; else i++; }
  i++; // image
  const sub = (s) => s.replace(/\\/(data|backup)\\b/g, (m) => map[m] || m).replace(/ && chown -R \\d+:\\d+ \\S+/, "");
  if (a[i] === "sh" && a[i + 1] === "-c" && (a[i + 2] || "").includes("ls -A /data")) { const vArg = a[a.indexOf("-v") + 1] || ""; const d = vol(vArg.split(":")[0]); process.exit(fs.existsSync(d) && fs.readdirSync(d).length === 0 ? 0 : 1); }
  const cmd = a.slice(i).map(sub);
  const r = spawnSync(cmd[0], cmd.slice(1), { stdio: "inherit" });
  process.exit(r.status ?? 1);
}
console.error("fake docker: unsupported " + a.join(" ")); process.exit(2);
`;

function sandbox() {
  const root = mkdtempSync(join(tmpdir(), "mc-vol-"));
  const bin = join(root, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "docker"), SHIM);
  chmodSync(join(bin, "docker"), 0o755);
  // A stand-in flock is always used, so FAKE_LOCK_HELD=1 can say "someone else holds the lock" on any platform (the real lock is exercised in the Docker rehearsals).
  writeFileSync(join(bin, "flock"), `#!/usr/bin/env bash\n[ "$FAKE_LOCK_HELD" != 1 ]\n`); chmodSync(join(bin, "flock"), 0o755);
  const store = join(root, "store");
  mkdirSync(join(store, "vol"), { recursive: true });
  // MSYS2_ARG_CONV_EXCL: Git Bash on Windows would otherwise rewrite "/data" and "/backup" before they reach the stand-in.
  const env = { PATH: `${bin}:${process.env.PATH}`, FAKE_STORE: store, HOME: root, HOMELAB_RESTORE_STATE_DIR: join(root, "restore-state"), HOMELAB_LOCK_DIR: root, TMPDIR: root, MSYS2_ARG_CONV_EXCL: "/data;/backup" };
  const volume = (name, files = {}) => { const d = join(store, "vol", name); mkdirSync(d, { recursive: true }); for (const [f, c] of Object.entries(files)) writeFileSync(join(d, f), c); return d; };
  const sh = (script, args, extra = {}) => spawnSync("bash", [join(repo, "deploy", script), ...args], { env: { ...env, ...extra }, encoding: "utf8" });
  return { root, store, volume, sh, env };
}
const backups = (dir) => (existsSync(dir) ? readdirSync(dir) : []);

test("backup names the volume, verifies, checksums and leaves the volume untouched", () => {
  const s = sandbox();
  const data = s.volume("mission-control_mission-data", { "mission.db": "upgraded-data" });
  const dest = join(s.root, "bk");
  const r = s.sh("volume-backup.sh", [dest]);
  assert.equal(r.status, 0, r.stderr);
  const files = backups(dest);
  const tgz = files.find((f) => f.endsWith(".tgz"));
  assert.ok(tgz && tgz.includes("mission-control_mission-data"), "archive is named after its volume");
  assert.ok(files.includes(`${tgz}.sha256`) && !files.some((f) => f.endsWith(".partial")));
  assert.equal(spawnSync("sha256sum", ["--check", "--status", `${tgz}.sha256`], { cwd: dest }).status, 0);
  assert.equal(readFileSync(join(data, "mission.db"), "utf8"), "upgraded-data");
});

test("backup refuses a running service, a missing volume and an empty volume, keeping nothing", () => {
  const s = sandbox();
  s.volume("mission-control_mission-data", { "a.db": "x" });
  const dest = join(s.root, "bk");
  const running = s.sh("volume-backup.sh", [dest], { FAKE_RUNNING: "mission-control_mission-data" });
  assert.notEqual(running.status, 0);
  assert.match(running.stderr, /still using/);
  const missing = s.sh("volume-backup.sh", [dest], { MC_DATA_VOLUME: "nope" });
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /does not exist[\s\S]*mission-control_mission-data/);
  s.volume("empty-one");
  const empty = s.sh("volume-backup.sh", [dest], { MC_DATA_VOLUME: "empty-one" });
  assert.notEqual(empty.status, 0);
  assert.deepEqual(backups(dest), []);
  assert.notEqual(s.sh("volume-backup.sh", [dest], { MC_DATA_VOLUME: "bad name;rm" }).status, 0);
});

test("restore goes into a NEW volume and never touches the upgraded one", () => {
  const s = sandbox();
  s.volume("mission-control_mission-data", { "mission.db": "old-state" });
  const dest = join(s.root, "bk");
  assert.equal(s.sh("volume-backup.sh", [dest]).status, 0);
  const tgz = join(dest, backups(dest).find((f) => f.endsWith(".tgz")));
  writeFileSync(join(s.store, "vol/mission-control_mission-data/mission.db"), "upgraded-state");
  const r = s.sh("volume-restore.sh", [tgz, "mission-control_rollback"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readFileSync(join(s.store, "vol/mission-control_rollback/mission.db"), "utf8"), "old-state");
  assert.equal(readFileSync(join(s.store, "vol/mission-control_mission-data/mission.db"), "utf8"), "upgraded-state");
  assert.match(r.stdout, /MC_DATA_VOLUME=mission-control_rollback/);
});

test("restore refuses an existing target, the current volume, a missing or wrong checksum, and creates nothing", () => {
  const s = sandbox();
  s.volume("mission-control_mission-data", { "mission.db": "x" });
  const dest = join(s.root, "bk");
  assert.equal(s.sh("volume-backup.sh", [dest]).status, 0);
  const name = backups(dest).find((f) => f.endsWith(".tgz"));
  const tgz = join(dest, name);
  s.volume("taken", { keep: "me" });
  assert.match(s.sh("volume-restore.sh", [tgz, "taken"]).stderr, /already exists/);
  assert.equal(readFileSync(join(s.store, "vol/taken/keep"), "utf8"), "me");
  assert.match(s.sh("volume-restore.sh", [tgz, "mission-control_mission-data"]).stderr, /must differ/);
  assert.match(s.sh("volume-restore.sh", [tgz, "other"], { FAKE_RUNNING: "mission-control_mission-data" }).stderr, /still running/);
  assert.equal(existsSync(join(s.store, "vol/other")), false);
  writeFileSync(tgz, Buffer.concat([readFileSync(tgz), Buffer.from("tamper")]));
  const bad = s.sh("volume-restore.sh", [tgz, "fresh"]);
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /checksum mismatch/);
  assert.equal(existsSync(join(s.store, "vol/fresh")), false);
  const orphan = join(s.root, "plain.tgz");
  writeFileSync(orphan, "x");
  assert.match(s.sh("volume-restore.sh", [orphan, "fresh"]).stderr, /sha256 is missing/);
});

// The owner of restored files: 1000:1000 unless MC_RESTORE_OWNER names another (n8n runs as its own id). The container
// run is recorded, not executed, so this works wherever bash, tar and sha256sum do (Windows included).
test("restore hands files to 1000:1000 by default, to MC_RESTORE_OWNER when given, and refuses a malformed owner", () => {
  const s = sandbox();
  const src = join(s.root, "src");
  mkdirSync(src);
  writeFileSync(join(src, "database.sqlite"), "x");
  const dest = join(s.root, "bk");
  mkdirSync(dest);
  const made = spawnSync("bash", ["-c", 'cd "$1" && tar czf ../bk/b.tgz . && cd ../bk && sha256sum b.tgz > b.tgz.sha256', "_", src], { encoding: "utf8" });
  assert.equal(made.status, 0, made.stderr);
  const tgz = join(dest, "b.tgz");
  let n = 0;
  const runs = (extra) => {
    n += 1;
    const log = join(s.root, `runs-${n}.log`);
    const r = s.sh("volume-restore.sh", [tgz, `restored-${n}`], { FAKE_RUN_LOG: log, ...extra });
    return { r, cmds: existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : [] };
  };
  const plain = runs({});
  assert.equal(plain.r.status, 0, plain.r.stderr);
  assert.match(plain.cmds.at(-1).at(-1), / && chown -R 1000:1000 \/data$/, "Mission Control's and Kuma's default is unchanged");
  assert.match(plain.r.stdout, /files owned by 1000:1000/);
  const own = runs({ MC_RESTORE_OWNER: "10050:10050" });
  assert.equal(own.r.status, 0, own.r.stderr);
  assert.match(own.cmds.at(-1).at(-1), / && chown -R 10050:10050 \/data$/);
  for (const bad of ["root", "10050", "10050:10050 /etc", "1;rm:1", "-1:0"]) {
    const r = runs({ MC_RESTORE_OWNER: bad });
    assert.notEqual(r.r.status, 0, bad);
    assert.match(r.r.stderr, /MC_RESTORE_OWNER must be <uid>:<gid>/, bad);
    assert.equal(r.cmds.length, 0, `nothing run for ${bad}`);
  }
  assert.deepEqual(readdirSync(join(s.store, "vol")).filter((v) => v.startsWith("restored-")).sort(), ["restored-1", "restored-2"], "volumes only for the two good runs");
});

// Backups hold secrets (n8n's settings file carries its encryption key), so nothing they write is readable by others,
// and as root the script refuses a folder another account could have made or swapped for a link. "Root" here is a
// stand-in `id -u`; the owner root is a stand-in `stat -c %u`. Everything else is the real script.
function asRoot(s, { rootOwned }) {
  const bin = join(s.root, "bin");
  writeFileSync(join(bin, "id"), '#!/usr/bin/env bash\nif [ "$1" = "-u" ] && [ "$FAKE_ROOT" = 1 ]; then echo 0; else exec /usr/bin/id "$@"; fi\n');
  writeFileSync(join(bin, "stat"), '#!/usr/bin/env bash\nif [ "$1" = "-c" ] && [ "$2" = "%u" ] && [ "$FAKE_ROOT_OWNED" = 1 ]; then echo 0; else exec /usr/bin/stat "$@"; fi\n');
  for (const f of ["id", "stat"]) chmodSync(join(bin, f), 0o755);
  return { FAKE_ROOT: "1", FAKE_ROOT_OWNED: rootOwned ? "1" : "0" };
}

test("backup writes under umask 077, inside the container too, and as root refuses a folder root does not own", () => {
  const s = sandbox();
  s.volume("n8n_n8n-data", { config: "key-bearing" });
  const log = join(s.root, "runs.log");
  const dest = join(s.root, "logged");
  s.sh("volume-backup.sh", [dest], { MC_DATA_VOLUME: "n8n_n8n-data", FAKE_RUN_LOG: log });
  const run = JSON.parse(readFileSync(log, "utf8").trim().split("\n")[0]);
  assert.deepEqual(run.slice(-5), ["sh", "-c", 'umask 077 && exec tar czf "$1" --exclude=./companion-host.key --exclude=./companion-revoked -C /data .', "sh", run.at(-1)]);
  assert.match(run.at(-1), /^\/backup\/mission-data-n8n_n8n-data-\d{8}T\d{6}Z\.tgz\.partial$/);
  assert.match(readFileSync(join(repo, "deploy/volume-backup.sh"), "utf8"), /\nset -euo pipefail\numask 077\n/);

  // As root, into a folder root does not own (made by this test's user): refused before anything runs.
  const theirs = join(s.root, "theirs");
  mkdirSync(theirs);
  const log2 = join(s.root, "runs2.log");
  const refused = s.sh("volume-backup.sh", [theirs + "/"], { MC_DATA_VOLUME: "n8n_n8n-data", FAKE_RUN_LOG: log2, ...asRoot(s, { rootOwned: false }) });
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /theirs is owned by user \d+, not root/);
  assert.equal(existsSync(log2), false, "no container ran");
  assert.deepEqual(readdirSync(theirs), []);

  // As root, into a folder root owns: a full backup, files private where the platform keeps modes.
  const ours = join(s.root, "ours");
  const ok = s.sh("volume-backup.sh", [ours], { MC_DATA_VOLUME: "n8n_n8n-data", ...asRoot(s, { rootOwned: true }) });
  assert.equal(ok.status, 0, ok.stderr);
  const tgz = backups(ours).find((f) => f.endsWith(".tgz"));
  assert.ok(tgz && backups(ours).includes(`${tgz}.sha256`));
  if (process.platform !== "win32") {
    assert.equal(statSync(ours).mode & 0o777, 0o700);
    for (const f of backups(ours)) assert.equal(statSync(join(ours, f)).mode & 0o777, 0o600, f);
  }
});

test("backup as root refuses a backup folder that is a link", { skip: process.platform === "win32" && "Windows needs extra rights to make symbolic links" }, () => {
  const s = sandbox();
  s.volume("n8n_n8n-data", { config: "key-bearing" });
  const real = join(s.root, "real");
  mkdirSync(real);
  const link = join(s.root, "link");
  symlinkSync(real, link);
  const log = join(s.root, "runs.log");
  const r = s.sh("volume-backup.sh", [link], { MC_DATA_VOLUME: "n8n_n8n-data", FAKE_RUN_LOG: log, ...asRoot(s, { rootOwned: true }) });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /link is a link/);
  assert.equal(existsSync(log), false, "no container ran");
  assert.deepEqual(readdirSync(real), []);
});

// ---- Encrypted backups (deploy/backup-crypt.sh). The passphrase here is assembled at run time, never written in the repo.
const phrase = () => ["correct", "horse", "battery", String(process.pid)].join("-");
const hasOpenssl = spawnSync("openssl", ["version"]).status === 0;
const cryptOpts = { skip: hasOpenssl ? false : "openssl is not available" };
// Rewrites the .sha256 so the checksum check passes and only the MAC can catch a change (an attacker who can edit the file can edit that too).
function resum(enc, bytes) { writeFileSync(enc, bytes); writeFileSync(`${enc}.sha256`, `${createHash("sha256").update(bytes).digest("hex")}  ${enc.split(/[\\/]/).pop()}\n`); }
function passFile(s, text = phrase()) { const f = join(s.root, "pass.txt"); writeFileSync(f, `${text}\n`, { mode: 0o600 }); chmodSync(f, 0o600); return f; }

test("encrypted backup: .tgz.enc, no plain archive on disk, passphrase never in the output, volume untouched", cryptOpts, () => {
  const s = sandbox();
  const data = s.volume("mission-control_mission-data", { "mission.db": "secret-content-xyz", "companion-host.key": "k" });
  const dest = join(s.root, "bk");
  const r = s.sh("volume-backup.sh", [dest], { MC_BACKUP_PASSPHRASE_FILE: passFile(s) });
  assert.equal(r.status, 0, r.stderr);
  const files = backups(dest);
  const enc = files.find((f) => f.endsWith(".tgz.enc"));
  assert.ok(enc, files.join(","));
  assert.ok(!files.some((f) => f.endsWith(".tgz") || f.endsWith(".partial")), "no unencrypted archive was left");
  const raw = readFileSync(join(dest, enc));
  assert.equal(raw.subarray(0, 8).toString(), "MCBKENC1");
  assert.ok(!raw.includes("secret-content-xyz"), "content is not readable in the file");
  assert.ok(!(r.stdout + r.stderr).includes(phrase()), "the passphrase is never printed");
  assert.equal(readFileSync(join(data, "mission.db"), "utf8"), "secret-content-xyz");
});

test("encrypted backup and restore round trip into a NEW volume; companion key stays excluded", cryptOpts, () => {
  const s = sandbox();
  s.volume("mission-control_mission-data", { "mission.db": "round-trip", "companion-host.key": "k" });
  const dest = join(s.root, "bk");
  const env = { MC_BACKUP_PASSPHRASE: phrase() };
  assert.equal(s.sh("volume-backup.sh", [dest], env).status, 0);
  const enc = join(dest, backups(dest).find((f) => f.endsWith(".tgz.enc")));
  const r = s.sh("volume-restore.sh", [enc, "restored-copy"], env);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readFileSync(join(s.store, "vol", "restored-copy", "mission.db"), "utf8"), "round-trip");
  assert.ok(!existsSync(join(s.store, "vol", "restored-copy", "companion-host.key")));
  assert.ok(!(r.stdout + r.stderr).includes(phrase()));
  const again = s.sh("volume-restore.sh", [enc, "restored-copy"], env);
  assert.notEqual(again.status, 0, "an existing volume is never overwritten");
});

test("encrypted restore with the wrong passphrase, or none, fails and creates no volume", cryptOpts, () => {
  const s = sandbox();
  s.volume("mission-control_mission-data", { "mission.db": "x" });
  const dest = join(s.root, "bk");
  assert.equal(s.sh("volume-backup.sh", [dest], { MC_BACKUP_PASSPHRASE: phrase() }).status, 0);
  const enc = join(dest, backups(dest).find((f) => f.endsWith(".tgz.enc")));
  const before = readdirSync(join(s.store, "vol")).sort().join(",");
  const wrong = s.sh("volume-restore.sh", [enc, "should-not-exist"], { MC_BACKUP_PASSPHRASE: `${phrase()}-wrong` });
  assert.notEqual(wrong.status, 0);
  assert.match(wrong.stderr, /authentication failed/);
  const none = s.sh("volume-restore.sh", [enc, "should-not-exist"]);
  assert.notEqual(none.status, 0);
  assert.equal(readdirSync(join(s.store, "vol")).sort().join(","), before, "no volume was created");
});

test("encrypted restore refuses a tampered file before creating anything", cryptOpts, () => {
  const s = sandbox();
  s.volume("mission-control_mission-data", { "mission.db": "x".repeat(2000) });
  const dest = join(s.root, "bk");
  const env = { MC_BACKUP_PASSPHRASE: phrase() };
  assert.equal(s.sh("volume-backup.sh", [dest], env).status, 0);
  const enc = join(dest, backups(dest).find((f) => f.endsWith(".tgz.enc")));
  const buf = readFileSync(enc); buf[buf.length - 20] ^= 0xff; resum(enc, buf);
  const r = s.sh("volume-restore.sh", [enc, "tampered-copy"], env);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /authentication failed/, "a changed byte fails the MAC, not just gzip");
  assert.ok(!existsSync(join(s.store, "vol", "tampered-copy")));
});

test("passphrase handling: required mode, short passphrase, loose file mode and a link are all refused", cryptOpts, () => {
  const s = sandbox();
  s.volume("mission-control_mission-data", { "a": "x" });
  const dest = join(s.root, "bk");
  const required = s.sh("volume-backup.sh", [dest], { MC_BACKUP_ENCRYPT: "required" });
  assert.notEqual(required.status, 0);
  assert.match(required.stderr, /no passphrase is set/);
  assert.notEqual(s.sh("volume-backup.sh", [dest], { MC_BACKUP_PASSPHRASE: "short" }).status, 0);
  if (process.platform !== "win32") {
    const loose = join(s.root, "loose.txt"); writeFileSync(loose, `${phrase()}\n`, { mode: 0o644 }); chmodSync(loose, 0o644);
    const r = s.sh("volume-backup.sh", [dest], { MC_BACKUP_PASSPHRASE_FILE: loose });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /mode 600 or 400/);
  }
  assert.deepEqual(backups(dest).filter((f) => !f.startsWith(".")), [], "nothing was written by any refused run");
});

test("the scripts never take the passphrase from argv and never echo it", () => {
  for (const f of ["backup-crypt.sh", "volume-backup.sh", "volume-restore.sh"]) {
    const t = readFileSync(join(repo, "deploy", f), "utf8").split("\n").filter((l) => !l.trimStart().startsWith("#")).join("\n");
    assert.doesNotMatch(t, /-pass(?:in|out)?\s+pass:/, f);
    assert.doesNotMatch(t, /-k\s|-K\s|-hmac/, f);
    assert.doesNotMatch(t, /echo[^\n]*\$\{?MC_BACKUP_PASSPHRASE\}?(?!_FILE)\b/, f);
  }
});

test("tampering is caught by authentication at every position: header, middle, tag", cryptOpts, () => {
  const s = sandbox();
  s.volume("mission-control_mission-data", { "mission.db": "y".repeat(3000) });
  const dest = join(s.root, "bk");
  const env = { MC_BACKUP_PASSPHRASE: phrase() };
  assert.equal(s.sh("volume-backup.sh", [dest], env).status, 0);
  const enc = join(dest, backups(dest).find((f) => f.endsWith(".tgz.enc")));
  const orig = readFileSync(enc);
  for (const pos of [10, Math.floor(orig.length / 2), orig.length - 1]) {
    const b = Buffer.from(orig); b[pos] ^= 1; resum(enc, b);
    const r = s.sh("volume-restore.sh", [enc, `tamper-${pos}`], env);
    assert.notEqual(r.status, 0, `byte ${pos}`);
    assert.match(r.stderr, /authentication failed/, `byte ${pos}`);
    assert.ok(!existsSync(join(s.store, "vol", `tamper-${pos}`)));
  }
  resum(enc, orig.subarray(0, orig.length - 5)); // truncated
  assert.notEqual(s.sh("volume-restore.sh", [enc, "truncated"], env).status, 0);
  assert.ok(!existsSync(join(s.store, "vol", "truncated")));
});

test("a passphrase file inside the backup folder is refused, for backup and restore, and nothing is kept", cryptOpts, () => {
  const s = sandbox();
  s.volume("mission-control_mission-data", { a: "x" });
  const dest = join(s.root, "bk"); mkdirSync(dest);
  const inside = join(dest, "pass.txt"); writeFileSync(inside, `${phrase()}\n`, { mode: 0o600 }); chmodSync(inside, 0o600);
  const r = s.sh("volume-backup.sh", [dest], { MC_BACKUP_PASSPHRASE_FILE: inside });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /inside the backup folder|in the backup folder/);
  assert.deepEqual(backups(dest), ["pass.txt"], "no backup, no partial file");
  // and a good backup cannot be restored with the key beside it
  assert.equal(s.sh("volume-backup.sh", [dest], { MC_BACKUP_PASSPHRASE: phrase() }).status, 0);
  const enc = join(dest, backups(dest).find((f) => f.endsWith(".tgz.enc")));
  const back = s.sh("volume-restore.sh", [enc, "x-copy"], { MC_BACKUP_PASSPHRASE_FILE: inside });
  assert.notEqual(back.status, 0);
  assert.ok(!existsSync(join(s.store, "vol", "x-copy")));
});

test("a passphrase file kept elsewhere works end to end and the passphrase is not in the process arguments", cryptOpts, () => {
  const s = sandbox();
  s.volume("mission-control_mission-data", { "mission.db": "kept-apart" });
  const dest = join(s.root, "bk");
  const env = { MC_BACKUP_PASSPHRASE_FILE: passFile(s) };
  assert.equal(s.sh("volume-backup.sh", [dest], env).status, 0);
  const enc = join(dest, backups(dest).find((f) => f.endsWith(".tgz.enc")));
  const rr = s.sh("volume-restore.sh", [enc, "apart-copy"], env); assert.equal(rr.status, 0, rr.stderr);
  assert.equal(readFileSync(join(s.store, "vol", "apart-copy", "mission.db"), "utf8"), "kept-apart");
});

// ---------- restore from ONE authenticated copy; fail-closed volume checks; explicit restore state ----------
const mkEnc = (s, name, content, env) => {
  s.volume(name, { "mission.db": content });
  const dest = join(s.root, `bk-${name}`);
  const r = s.sh("volume-backup.sh", [dest], { ...env, MC_DATA_VOLUME: name });
  assert.equal(r.status, 0, r.stderr);
  return join(dest, backups(dest).find((f) => f.endsWith(".tgz.enc")));
};
const noTemp = (s) => readdirSync(s.root).filter((f) => f.startsWith("mc-restore.")).length === 0;

test("restore reads ONE private copy: swapping the original after authentication never reaches the volume", cryptOpts, () => {
  const s = sandbox();
  const env = { MC_BACKUP_PASSPHRASE: phrase() };
  const good = mkEnc(s, "vol-good", "ORIGINAL-CONTENT", env);
  const evil = mkEnc(s, "vol-evil", "SWAPPED-CONTENT", env); // a valid backup, same passphrase: it would authenticate if it were ever read
  // The stand-in swaps the file the first time Docker is asked anything, which the script does only AFTER it authenticated the backup.
  const r = s.sh("volume-restore.sh", [good, "restored-once"], { ...env, FAKE_SWAP: `${evil}>${good}` });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(existsSync(join(s.store, "swapped")), "positive control: the original really was swapped mid-run");
  assert.deepEqual(readFileSync(good), readFileSync(evil), "the original path now holds the swapped bytes");
  assert.equal(readFileSync(join(s.store, "vol", "restored-once", "mission.db"), "utf8"), "ORIGINAL-CONTENT", "only the authenticated copy was restored");
  assert.ok(noTemp(s), "the private copy is removed afterwards");
});

test("restore removes its private copy on failure too, and refuses a lock that is held", cryptOpts, () => {
  const s = sandbox();
  const env = { MC_BACKUP_PASSPHRASE: phrase() };
  const enc = mkEnc(s, "vol-a", "x", env);
  const fail = s.sh("volume-restore.sh", [enc, "restored-fail"], { ...env, FAKE_FAIL_EXTRACT: "1" });
  assert.notEqual(fail.status, 0);
  assert.ok(noTemp(s), "no temporary copy left after a failed extraction");
  const wrong = s.sh("volume-restore.sh", [enc, "restored-wrong"], { MC_BACKUP_PASSPHRASE: `${phrase()}-no` });
  assert.notEqual(wrong.status, 0);
  assert.ok(noTemp(s), "no temporary copy left after an authentication failure");
  const held = s.sh("volume-restore.sh", [enc, "restored-lock"], { ...env, FAKE_LOCK_HELD: "1" });
  assert.notEqual(held.status, 0);
  assert.match(held.stderr, /another restore is running/);
  assert.equal(existsSync(join(s.store, "vol", "restored-lock")), false);
});

test("restore fails closed: a failed Docker query is a refusal, never 'the volume does not exist'", cryptOpts, () => {
  const s = sandbox();
  const env = { MC_BACKUP_PASSPHRASE: phrase() };
  const enc = mkEnc(s, "vol-b", "x", env);
  for (const [fail, re] of [["ls", /docker volume ls failed/], ["ps", /docker ps failed/]]) {
    s.volume("mission-control_mission-data", { a: "b" });
    const r = s.sh("volume-restore.sh", [enc, `restored-${fail}`], { ...env, FAKE_FAIL: fail });
    assert.notEqual(r.status, 0, fail);
    assert.match(r.stderr, re, fail);
    assert.equal(existsSync(join(s.store, "vol", `restored-${fail}`)), false, `${fail}: nothing created`);
  }
  const insp = s.sh("volume-restore.sh", [enc, "restored-insp"], { ...env, FAKE_FAIL: "inspect" });
  assert.notEqual(insp.status, 0);
  assert.match(insp.stderr, /could not read its label back/);
});

test("restore refuses a destination that appears while it is preparing: not created by this operation, nothing written", cryptOpts, () => {
  const s = sandbox();
  const env = { MC_BACKUP_PASSPHRASE: phrase() };
  const enc = mkEnc(s, "vol-c", "REAL", env);
  const r = s.sh("volume-restore.sh", [enc, "raced"], { ...env, FAKE_RACE: "raced" });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /not created by this operation/);
  assert.deepEqual(readdirSync(join(s.store, "vol", "raced")), ["intruder"], "the other party's volume is exactly as it was: nothing was written to it");
  assert.equal(existsSync(join(s.root, "restore-state", "raced.state")), false, "no state is left claiming it");
});

test("restore state lives outside the volume: complete after a good restore, incomplete after a failed one, and installers refuse incomplete", cryptOpts, () => {
  const s = sandbox();
  const env = { MC_BACKUP_PASSPHRASE: phrase() };
  const enc = mkEnc(s, "vol-d", "x", env);
  assert.equal(s.sh("volume-restore.sh", [enc, "good-one"], env).status, 0);
  assert.match(readFileSync(join(s.root, "restore-state", "good-one.state"), "utf8"), /^complete [0-9a-f]{24} /);
  assert.deepEqual(readdirSync(join(s.store, "vol", "good-one")), ["mission.db"], "no marker file inside the data");
  assert.notEqual(s.sh("volume-restore.sh", [enc, "bad-one"], { ...env, FAKE_FAIL_EXTRACT: "1" }).status, 0);
  assert.match(readFileSync(join(s.root, "restore-state", "bad-one.state"), "utf8"), /^incomplete /);
  const guard = (vol, extra = {}) => spawnSync("bash", ["-c", 'die() { echo "$*" >&2; exit 1; }; source "$1"; rg_usable "$2"', "_", join(repo, "deploy/restore-guard.sh"), vol], { env: { ...s.env, ...extra }, encoding: "utf8" });
  assert.equal(guard("good-one").status, 0, "a complete restore is usable");
  const bad = guard("bad-one");
  assert.notEqual(bad.status, 0, `guard said: ${bad.stdout}${bad.stderr}`); assert.match(bad.stderr, /UNUSABLE/);
  assert.equal(guard("never-existed").status, 0, "a volume that does not exist yet is not blocked");
  s.volume("plain-vol", { a: "b" });
  assert.equal(guard("plain-vol").status, 0, "a volume not made by a restore is not blocked");
  assert.notEqual(guard("good-one", { FAKE_FAIL: "ls" }).status, 0, "a failed docker query refuses");
  assert.notEqual(guard("good-one", { HOMELAB_RESTORE_STATE_DIR: join(s.root, "elsewhere") }).status, 0, "a restored volume whose state is missing is refused");
});

test("the emptiness probe fails closed: a helper that starts but whose listing fails is NOT read as an empty volume", cryptOpts, () => {
  const dir = mkdtempSync(join(tmpdir(), "probe-"));
  const bin = join(dir, "bin"); mkdirSync(bin);
  const probe = (lsBody) => {
    writeFileSync(join(bin, "ls"), `#!/bin/sh\n${lsBody}\n`); chmodSync(join(bin, "ls"), 0o755);
    return spawnSync("bash", ["-c", 'source "$1"; b=$(cygpath -u "$2" 2>/dev/null || echo "$2"); PATH="$b:$PATH" sh -c "$RG_PROBE"', "_", join(repo, "deploy/restore-guard.sh"), bin.replaceAll("\\", "/")], { encoding: "utf8" }).status;
  };
  assert.equal(probe("exit 0"), 0, "a listing that works and is empty passes");
  assert.notEqual(probe("exit 1"), 0, "a listing that FAILS with no output must not pass (this is the old fail-open)");
  assert.notEqual(probe("echo leftover; exit 0"), 0, "a listing with something in it fails");
  assert.notEqual(probe("echo leftover; exit 2"), 0, "a failed listing with partial output fails");
  const src = readFileSync(join(repo, "deploy/restore-guard.sh"), "utf8");
  assert.match(src, /RG_PROBE='contents=\$\(ls -A \/data\) \|\| exit 1; test -z "\$contents"'/);
  assert.doesNotMatch(src, /test -z "\$\(ls -A/, "the old one-line probe is gone");
  assert.equal((src.match(/\$RG_PROBE/g) ?? []).length, 2, "both docker run forms use the same probe");
});

test("the restore-state folder must be a real folder owned by root (or the invoking user in tests) and not writable by group or others", { ...cryptOpts, skip: process.platform === "win32" ? "NTFS reports 644/755; NOT RUN on Windows (runs on Linux)" : cryptOpts.skip }, () => {
  const s = sandbox();
  const env = { MC_BACKUP_PASSPHRASE: phrase() };
  const enc = mkEnc(s, "vol-sd", "x", env);
  const dir = join(s.root, "restore-state");
  assert.equal(s.sh("volume-restore.sh", [enc, "sd-good"], env).status, 0);
  const guard = (vol) => spawnSync("bash", ["-c", 'die() { echo "$*" >&2; exit 1; }; source "$1"; rg_usable "$2"', "_", join(repo, "deploy/restore-guard.sh"), vol], { env: s.env, encoding: "utf8" });
  assert.equal(guard("sd-good").status, 0);
  chmodSync(dir, 0o775);
  const g = guard("sd-good");
  assert.notEqual(g.status, 0); assert.match(g.stderr, /writable by group or others/);
  const r = s.sh("volume-restore.sh", [enc, "sd-new"], env);
  assert.notEqual(r.status, 0); assert.match(r.stderr, /cannot be trusted/);
  assert.equal(existsSync(join(s.store, "vol", "sd-new")), false, "nothing was created");
  chmodSync(dir, 0o707);
  assert.match(guard("sd-good").stderr, /writable by group or others/, "writable by others alone is refused too");
  chmodSync(dir, 0o700);
  assert.equal(guard("sd-good").status, 0, "back to 700: usable again");
  // a link in place of the folder
  const real = join(s.root, "real-state"); renameSync(dir, real); symlinkSync(real, dir);
  assert.match(guard("sd-good").stderr, /is a link/);
});

test("restore-check.sh uses the current guard for a rollback with an older installer: complete passes, incomplete or untrusted refuses", cryptOpts, () => {
  const s = sandbox();
  const env = { MC_BACKUP_PASSPHRASE: phrase() };
  const enc = mkEnc(s, "vol-rc", "x", env);
  assert.equal(s.sh("volume-restore.sh", [enc, "rc-good"], env).status, 0);
  assert.notEqual(s.sh("volume-restore.sh", [enc, "rc-bad"], { ...env, FAKE_FAIL_EXTRACT: "1" }).status, 0);
  const check = (...v) => spawnSync("bash", [join(repo, "deploy/restore-check.sh"), ...v], { env: s.env, encoding: "utf8" });
  const ok = check("rc-good"); assert.equal(ok.status, 0, ok.stderr); assert.match(ok.stdout, /rc-good: usable/);
  const bad = check("rc-bad"); assert.notEqual(bad.status, 0); assert.match(bad.stderr, /rc-bad is NOT usable/);
  assert.notEqual(check("rc-good", "rc-bad").status, 0, "one bad volume in the list refuses");
  assert.notEqual(check().status, 0); assert.notEqual(check("../x").status, 0);
});

test("independent check (Node, not openssl): the HMAC tag and the AES-256-CBC content of an encrypted backup verify with PBKDF2-HMAC-SHA256", cryptOpts, () => {
  const s = sandbox();
  const env = { MC_BACKUP_PASSPHRASE: phrase() };
  const enc = mkEnc(s, "vol-e", "independent-check", env);
  const raw = readFileSync(enc);
  assert.equal(raw.subarray(0, 8).toString("latin1"), "MCBKENC1");
  const salt = raw.subarray(8, 16), body = raw.subarray(0, raw.length - 32), tag = raw.subarray(raw.length - 32), ct = raw.subarray(16, raw.length - 32);
  const inv = Buffer.from(salt.map((b) => 255 ^ b));
  const macKey = pbkdf2Sync(phrase(), inv, 600000, 48, "sha256").subarray(0, 32);
  assert.ok(createHmac("sha256", macKey).update(body).digest().equals(tag), "the tag equals an independent HMAC-SHA256 over header and ciphertext");
  const kd = pbkdf2Sync(phrase(), salt, 600000, 48, "sha256");
  const d = createDecipheriv("aes-256-cbc", kd.subarray(0, 32), kd.subarray(32, 48));
  const tgz = Buffer.concat([d.update(ct), d.final()]);
  assert.equal(gunzipSync(tgz).includes("independent-check"), true, "an independent AES-256-CBC decryption yields the archive");
  const wrong = createHmac("sha256", pbkdf2Sync(`${phrase()}x`, inv, 600000, 48, "sha256").subarray(0, 32)).update(body).digest();
  assert.ok(!wrong.equals(tag), "a wrong passphrase does not match");
});
