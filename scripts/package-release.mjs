// Builds a self-contained installation archive. Run after `npm run build`. Nothing is installed or contacted.
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";

const pkg = JSON.parse(readFileSync("package.json", "utf8"));
const label = process.argv[2] || `v${pkg.version}`;
if (!/^[A-Za-z0-9._-]{1,40}$/.test(label)) throw new Error("Invalid label");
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
writeFileSync(join(root, "README-FIRST.txt"), [
  `Mission Control ${label}`,
  "",
  "Windows desktop:  docs/INSTALL-WINDOWS.md",
  "Ubuntu Lenovo:    docs/INSTALL-UBUNTU.md",
  "Operating manual: docs/OPERATING-MANUAL.md",
  "",
  "Every live capability is off by default. Nothing in this archive connects to an account,",
  "changes your network, or starts work. Verify SHA256SUMS before installing.",
  "",
].join("\n"));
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
const archive = `release/mission-control-${label}.tar.gz`;
const tar = spawnSync("tar", ["-czf", archive, "-C", "release", `mission-control-${label}`], { stdio: "inherit" });
if (tar.status !== 0) throw new Error("tar failed");
const digest = createHash("sha256").update(readFileSync(archive)).digest("hex");
writeFileSync(`${archive}.sha256`, `${digest}  mission-control-${label}.tar.gz\n`);
console.log(`${archive}\nsha256 ${digest}\n${files.length} files`);
