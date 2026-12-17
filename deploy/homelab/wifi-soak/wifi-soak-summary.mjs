#!/usr/bin/env node
// Wi-Fi soak: daily summary and 7-day acceptance. Read-only: it reads the two sets of logs and the maintenance file and prints.
// Exit code: 0 PASS, 1 FAIL (an observed failure), 2 NOT PROVEN (not enough days, or too little of the time was actually observed).
//
//   node wifi-soak-summary.mjs --pc-dir <folder> --lenovo-dir <folder> --maintenance <file> --start 2026-12-20T00:00:00Z [--json] [--now ISO]
//   node wifi-soak-summary.mjs maintenance --file <file> --for 30 --note "router restart"      (starts now, 30 minutes)
//   node wifi-soak-summary.mjs maintenance --file <file> --start ISO --end ISO --note "..."
// --start defaults to the first sample found. Tuning: --days 7 --min-coverage 0.95 --outage-limit 60
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { formatSummary, parseMaintenance, readJsonl, summarise } from "./soak-lib.mjs";

const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf(`--${n}`); return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : d; };
const iso = (v, what) => { const t = Date.parse(v); if (!Number.isFinite(t)) { console.error(`${what} is not a date: ${v}`); process.exit(64); } return t; };
const defaultDir = join(process.env.LOCALAPPDATA || join(homedir(), ".local", "state"), "wifi-soak");

if (argv[0] === "maintenance") {
  const file = opt("file", join(defaultDir, "maintenance.txt"));
  const s = opt("start") ? iso(opt("start"), "--start") : Date.now();
  const e = opt("end") ? iso(opt("end"), "--end") : s + Number(opt("for", 0)) * 60000;
  if (!(e > s)) { console.error("Give --end after --start, or --for <minutes>."); process.exit(64); }
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, `${new Date(s).toISOString()} ${new Date(e).toISOString()} ${opt("note", "planned maintenance").replace(/[\r\n]+/g, " ")}\n`);
  console.log(`Recorded planned maintenance ${new Date(s).toISOString()} to ${new Date(e).toISOString()} in ${file}`);
  process.exit(0);
}

const pcDir = opt("pc-dir", defaultDir), lenovoDir = opt("lenovo-dir", defaultDir);
const pc = readJsonl(join(pcDir, "pc-dns.jsonl")), lenovo = readJsonl(join(lenovoDir, "lenovo-link.jsonl"));
const mfile = opt("maintenance", join(pcDir, "maintenance.txt"));
let maintenance = [];
try { maintenance = existsSync(mfile) ? parseMaintenance(readFileSync(mfile, "utf8")) : []; } catch (e) { console.error(e.message); process.exit(64); }
const all = [...pc.rows, ...lenovo.rows];
if (!all.length) { console.error(`No samples found in ${pcDir} or ${lenovoDir}. Nothing has been observed.`); process.exit(2); }
const start = opt("start") ? iso(opt("start"), "--start") : Math.min(...all.map((r) => r.t));
const options = { days: Number(opt("days", 7)), minCoverage: Number(opt("min-coverage", 0.95)), outageLimitS: Number(opt("outage-limit", 60)) };
const s = summarise({ pc: pc.rows, lenovo: lenovo.rows, maintenance, start, now: opt("now") ? iso(opt("now"), "--now") : Date.now(), options });
console.log(argv.includes("--json") ? JSON.stringify(s, null, 2) : formatSummary(s));
if (pc.bad + lenovo.bad) console.error(`Note: ${pc.bad + lenovo.bad} unreadable log line(s) were skipped.`);
process.exitCode = s.verdict === "PASS" ? 0 : s.verdict === "FAIL" ? 1 : 2;
