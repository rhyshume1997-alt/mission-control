// Builds a self-contained installation archive. Run after `npm run build`. Nothing is installed or contacted.
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";

// Usage: node scripts/package-release.mjs <version-label> [--allow-dirty]   e.g. v1.4.2
// The label is required, so no archive is ever built under an implied version. The same commit and label always produce the same bytes.
const label = process.argv[2];
if (!label || !/^v\d+\.\d+\.\d+([.-][A-Za-z0-9.-]{1,30})?$/.test(label)) throw new Error("Give an explicit version label such as v1.4.2: node scripts/package-release.mjs v1.4.2");
const git = (a) => spawnSync("git", a, { encoding: "utf8" });
const commit = git(["rev-parse", "HEAD"]).stdout.trim();
if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error("Not a git checkout: the archive records the commit it was built from");
if (git(["status", "--porcelain", "--untracked-files=no"]).stdout.trim() && !process.argv.includes("--allow-dirty")) throw new Error("The working tree has uncommitted changes. Commit them, or pass --allow-dirty for a rehearsal build.");
if (!existsSync(".output")) throw new Error("Run `npm run build` first: .output is missing");
const root = `release/mission-control-${label}`;
rmSync("release", { recursive: true, force: true });
mkdirSync(root, { recursive: true });
// Never ship caches, databases or environment files. node_modules is excluded everywhere except inside the built server (.output),
// which needs its own bundled dependencies to start.
const excluded = (p) => /(^|\/)__pycache__(\/|$)/.test(p) || /\.pyc$/.test(p) || /\.sqlite(-wal|-shm)?$/.test(p) || /(^|\/)\.env(\.|$)/.test(p) || (/(^|\/)node_modules(\/|$)/.test(p) && !/(^|\/)\.output(\/|$)/.test(p));
const keep = (src, dst = src) => cpSync(src, join(root, dst), { recursive: true, filter: (p) => !excluded(p) });
for (const item of [".output", "collectors", "deploy", "docs", "scripts/mc-maintenance.mjs", "scripts/write-atomic.mjs", "package.json", "package-lock.json", "planning/MASTER-BUILD-STATUS.md"]) {
  if (existsSync(item)) keep(item);
}
// The bundler stamps the build time into nitro.json and into the asset manifest (as Last-Modified times). Rewrite them to the commit's
// own date in the archive copy so a clean rebuild of the same commit yields the same bytes. They only feed cache headers.
const commitDate = git(["show", "-s", "--format=%cI", "HEAD"]).stdout.trim();
{
  const nitro = join(root, ".output/nitro.json");
  writeFileSync(nitro, readFileSync(nitro, "utf8").replace(/"date": "[^"]+"/, `"date": "${commitDate}"`));
  const entry = join(root, ".output/server/index.mjs");
  const manifest = readFileSync(entry, "utf8");
  const stamped = manifest.replace(/"mtime": "[0-9T:.-]+Z"/g, `"mtime": "${new Date(commitDate).toISOString()}"`);
  // The asset table is built from a parallel directory scan, so its entry order varies between builds. Sort it by path.
  const head = "var public_assets_data_default = {\n";
  const start = stamped.indexOf(head);
  const end = stamped.indexOf("\n};\n", start);
  if (start < 0 || end < 0) throw new Error("Unexpected server bundle layout: cannot normalise the asset table");
  const entries = stamped.slice(start + head.length, end).split(/,\n(?=\t")/).sort();
  writeFileSync(entry, stamped.slice(0, start + head.length) + entries.join(",\n") + stamped.slice(end));
}
writeFileSync(join(root, "VERSION"), `${label}\n${commit}\n`);
writeFileSync(join(root, "README-FIRST.txt"), [
  `Mission Control ${label}`,
  "",
  "Start here:       docs/OWNER-CHECKLIST.md",
  "Windows desktop:  docs/INSTALL-WINDOWS.md",
  "Ubuntu Lenovo:    docs/INSTALL-UBUNTU.md",
  "Operating manual: docs/OPERATING-MANUAL.md",
  "",
  "Every live capability is off by default. Nothing in this archive connects to an account,",
  "changes your network, or starts work. Verify SHA256SUMS before installing.",
  "",
].join("\n"));
// Normalise file modes so the archive does not depend on the builder's umask.
const normalise = (dir) => { for (const name of readdirSync(dir)) { const p = join(dir, name); if (statSync(p).isDirectory()) { chmodSync(p, 0o755); normalise(p); } else chmodSync(p, statSync(p).mode & 0o111 ? 0o755 : 0o644); } };
chmodSync(root, 0o755);
normalise(root);
const files = [];
const walk = (dir) => {
  for (const name of readdirSync(dir).sort()) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else files.push(p);
  }
};
walk(root);
const sums = files.map((f) => `${createHash("sha256").update(readFileSync(f)).digest("hex")}  ${f.slice(root.length + 1)}`).join("\n") + "\n";
writeFileSync(join(root, "SHA256SUMS"), sums);
// Deterministic tar: sorted names, zero timestamps and owners; then gzip with no embedded name or time.
const archive = `release/mission-control-${label}.tar.gz`;
const plain = `release/mission-control-${label}.tar`;
const tar = spawnSync("tar", ["--sort=name", "--mtime=@0", "--owner=0", "--group=0", "--numeric-owner", "--format=gnu", "-cf", plain, "-C", "release", `mission-control-${label}`], { stdio: "inherit" });
if (tar.status !== 0) throw new Error("tar failed (GNU tar is required)");
writeFileSync(archive, gzipSync(readFileSync(plain), { level: 9 }));
rmSync(plain);
const digest = createHash("sha256").update(readFileSync(archive)).digest("hex");
writeFileSync(`${archive}.sha256`, `${digest}  mission-control-${label}.tar.gz\n`);
console.log(`${archive}\nsha256 ${digest}\ncommit ${commit}\n${files.length} files`);
