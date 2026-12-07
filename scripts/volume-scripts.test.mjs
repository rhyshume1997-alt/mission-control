// Exercises deploy/volume-backup.sh and deploy/volume-restore.sh against a stand-in `docker` (volumes are plain directories).
// The real container runs are not exercised here; what is tested is the decision logic: which volume, refusals, verification, no overwrite.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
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
const vol = (n) => store + "/vol/" + n;
if (a[0] === "volume" && a[1] === "inspect") process.exit(fs.existsSync(vol(a[2])) ? 0 : 1);
if (a[0] === "volume" && a[1] === "ls") { for (const n of fs.existsSync(store + "/vol") ? fs.readdirSync(store + "/vol") : []) console.log("  " + n); process.exit(0); }
if (a[0] === "volume" && a[1] === "create") { fs.mkdirSync(vol(a[2]), { recursive: true }); console.log(a[2]); process.exit(0); }
if (a[0] === "ps") { const v = (a.find((x) => x.startsWith("volume=")) || "").slice(7); if (process.env.FAKE_RUNNING === v) console.log("abc123"); process.exit(0); }
if (a[0] === "run" && process.env.FAKE_RUN_LOG) { fs.appendFileSync(process.env.FAKE_RUN_LOG, JSON.stringify(a) + "\\n"); process.exit(0); }
if (a[0] === "run") {
  const map = {}; let i = 1;
  while (a[i] !== undefined && a[i].startsWith("-")) { if (a[i] === "-v") { const [src, dst] = a[i + 1].split(":"); map[dst] = src.startsWith("/") ? src : vol(src); i += 2; } else i++; }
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
  const env = { PATH: `${bin}:${process.env.PATH}`, FAKE_STORE: store, HOME: root };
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
