#!/usr/bin/env node
// Wi-Fi soak: DNS availability probe. Run it on a DIFFERENT device from the Lenovo (the Windows desktop). A Lenovo asking
// itself does not count. Every --interval seconds (15 by default) it sends one plain A query for a known name over UDP and one over TCP to
// the Lenovo's Tailscale address and appends the result to a JSON-lines log. It sends nothing else, changes nothing, and
// needs no administrator rights. The queried name is one fixed, harmless name; it will appear in AdGuard's own query log
// like any other lookup, and nothing is collected about browsing.
//
//   node pc-dns-probe.mjs                      run until stopped
//   node pc-dns-probe.mjs --once               one round, print it, exit
// Options: --target 100.78.237.15  --port 53  --name example.com  --interval 15  --timeout 3  --no-tcp
//          --device pc          a short name for this observer; use a different one on each device (for example "tablet")
//          --log-dir <folder>  --max-bytes 8388608  --keep 5
// --target must be an IP address (a reply from any other source address or port is rejected). The same script runs under Termux
// on Android with --device tablet. A run with --no-tcp can never qualify for acceptance: the summary needs both protocols.
// When the PC sleeps or is switched off nothing is written. The summary treats that missing time as UNOBSERVED.
import { join } from "node:path";
import { homedir } from "node:os";
import { appendJsonl, probeTcp, probeUdp } from "./soak-lib.mjs";

const argv = process.argv.slice(2);
const flag = (n) => argv.includes(`--${n}`);
const opt = (n, d) => { const i = argv.indexOf(`--${n}`); return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : d; };
const cfg = {
  host: opt("target", "100.78.237.15"), port: Number(opt("port", 53)), name: opt("name", "example.com"),
  device: opt("device", "pc").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 24) || "pc", interval: Number(opt("interval", 15)), timeoutMs: Number(opt("timeout", 3)) * 1000, tcp: !flag("no-tcp"),
  dir: opt("log-dir", join(process.env.LOCALAPPDATA || join(homedir(), ".local", "state"), "wifi-soak")),
  rot: { maxBytes: Number(opt("max-bytes", 8 * 1024 * 1024)), keep: Number(opt("keep", 5)) },
};
const file = join(cfg.dir, "pc-dns.jsonl");
const write = (o) => appendJsonl(file, { ts: new Date().toISOString(), device: cfg.device, ...o }, cfg.rot);

let lastTick = Date.now(), resumeUntil = 0;
async function round() {
  const now = Date.now();
  // A wall-clock jump much longer than the interval means the PC slept or was suspended. Say so, and flag the next two minutes of
  // samples as shortly after wake, since the network may still be coming back. They still count; the summary shows the flag.
  if (now - lastTick > cfg.interval * 2000 + cfg.timeoutMs) { write({ k: "resume", gap_s: Math.round((now - lastTick) / 1000) }); resumeUntil = now + 120000; }
  lastTick = now;
  const jobs = [["udp", probeUdp]]; if (cfg.tcp) jobs.push(["tcp", probeTcp]);
  const rs = await Promise.all(jobs.map(async ([proto, fn]) => [proto, await fn({ host: cfg.host, port: cfg.port, name: cfg.name, timeoutMs: cfg.timeoutMs })]));
  for (const [proto, r] of rs) {
    const row = { k: "dns", proto, ok: r.ok, responsive: !!r.responsive, ms: r.ms, ...(r.rcode !== undefined ? { rcode: r.rcode } : {}), ...(r.err ? { err: r.err } : {}), ...(now < resumeUntil ? { post_resume: true } : {}) };
    write(row); if (flag("once")) console.log(JSON.stringify(row));
  }
}

write({ k: "probe_start", target: cfg.host, port: cfg.port, interval_s: cfg.interval, platform: process.platform, tcp: cfg.tcp });
if (flag("once")) { await round(); process.exit(0); }
let stopping = false;
for (const sig of ["SIGINT", "SIGTERM", "SIGBREAK"]) process.on(sig, () => { if (!stopping) { stopping = true; write({ k: "probe_stop" }); process.exit(0); } });
for (let n = 1; !stopping; n++) {
  await round();
  const wait = Math.max(0, cfg.interval * 1000 - (Date.now() - lastTick));
  await new Promise((r) => setTimeout(r, wait));
}
