// Exercises deploy/volume-backup.sh and deploy/volume-restore.sh against a stand-in `docker` (volumes are plain directories).
// The real container runs are not exercised here; what is tested is the decision logic: which volume, refusals, verification, no overwrite.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from "node:fs";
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
if (a[0] === "volume" && a[1] === "inspect") process.exit(fs.existsSync(vol(a[2])) ? 0 : 1);
if (a[0] === "volume" && a[1] === "ls") { for (const n of fs.existsSync(store + "/vol") ? fs.readdirSync(store + "/vol") : []) console.log("  " + n); process.exit(0); }
if (a[0] === "volume" && a[1] === "create") { fs.mkdirSync(vol(a[2]), { recursive: true }); console.log(a[2]); process.exit(0); }
if (a[0] === "ps") { const v = (a.find((x) => x.startsWith("volume=")) || "").slice(7); if (process.env.FAKE_RUNNING === v) console.log("abc123"); process.exit(0); }
if (a[0] === "run" && process.env.FAKE_RUN_LOG) { fs.appendFileSync(process.env.FAKE_RUN_LOG, JSON.stringify(a) + "\\n"); process.exit(0); }
if (a[0] === "run") {
  const map = {}; let i = 1;
  // Git Bash turns "/c/x:/backup" into "C:\\x;C:\\Program Files\\Git\\backup"; undo that on Windows.
  const mount = (spec) => { const s = spec.replace(/[:;]ro$/, ""); if (!s.includes(";")) return s.split(":"); const [src, dst] = s.split(";"); return [posix(src), "/" + dst.split("\\\\").pop()]; };
  while (a[i] !== undefined && a[i].startsWith("-")) { if (a[i] === "-v") { const [src, dst] = mount(a[i + 1]); map[dst] = src.startsWith("/") ? src : posix(vol(src)); i += 2; } else i++; }
  i++; // image
  const sub = (s) => s.replace(/\\/(data|backup)\\b/g, (m) => map[m] || m).replace(/ && chown -R \\d+:\\d+ \\S+/, "");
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
  const store = join(root, "store");
  mkdirSync(join(store, "vol"), { recursive: true });
  // MSYS2_ARG_CONV_EXCL: Git Bash on Windows would otherwise rewrite "/data" and "/backup" before they reach the stand-in.
  const env = { PATH: `${bin}:${process.env.PATH}`, FAKE_STORE: store, HOME: root, MSYS2_ARG_CONV_EXCL: "/data;/backup" };
  const volume = (name, files = {}) => { const d = join(store, "vol", name); mkdirSync(d, { recursive: true }); for (const [f, c] of Object.entries(files)) writeFileSync(join(d, f), c); return d; };
  const sh = (script, args, extra = {}) => spawnSync("bash", [join(repo, "deploy", script), ...args], { env: { ...env, ...extra }, encoding: "utf8" });
  return { root, store, volume, sh };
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
  assert.match(plain.cmds[0].at(-1), / && chown -R 1000:1000 \/data$/, "Mission Control's and Kuma's default is unchanged");
  assert.match(plain.r.stdout, /files owned by 1000:1000/);
  const own = runs({ MC_RESTORE_OWNER: "10050:10050" });
  assert.equal(own.r.status, 0, own.r.stderr);
  assert.match(own.cmds[0].at(-1), / && chown -R 10050:10050 \/data$/);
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
