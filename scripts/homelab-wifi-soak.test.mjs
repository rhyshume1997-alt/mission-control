// Tests for the read-only Wi-Fi soak monitor in deploy/homelab/wifi-soak. Everything here is OFFLINE and SIMULATED:
// synthetic log lines, a fake DNS server on 127.0.0.1, and a fake /proc and /sys. Nothing talks to the real Lenovo, router,
// Tailscale or AdGuard, and nothing here proves the real journal wording on the Lenovo (that is NOT RUN, see the README).
// The Lenovo collector is Python 3 (standard library only); its tests are skipped, loudly, where python3 is missing.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createSocket } from "node:dgram";
import { createServer } from "node:net";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { DEFAULTS, appendJsonl, findOutages, observedIntervals, parseMaintenance, readJsonl, summarise } from "../deploy/homelab/wifi-soak/soak-lib.mjs";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");
const dir = join(repo, "deploy/homelab/wifi-soak");
const read = (f) => readFileSync(join(dir, f), "utf8").replace(/\r\n/g, "\n");
const PY = ["python3", "python"].find((c) => spawnSync(c, ["--version"]).status === 0);
const pyOpts = { skip: PY ? false : "python3 is not available (NOT RUN)" };
const tmp = () => mkdtempSync(join(tmpdir(), "wifi-soak-"));
const noPyc = { ...process.env, PYTHONDONTWRITEBYTECODE: "1" }; // keep the checkout free of __pycache__
const py = (args, input) => spawnSync(PY, [join(dir, "lenovo-collector.py"), ...args], { input, encoding: "utf8", env: noPyc });

const T0 = Date.parse("2026-12-20T00:00:00Z"), S = 1000, H = 3600 * S, D = 24 * H;
const iso = (t) => new Date(t).toISOString();
const within = (t, iv) => iv.some(([s, e]) => t >= s && t < e);
// Synthetic DNS rounds: both protocols every 15 s. `fail` windows make probes fail; `holes` mean the PC was off (no lines at all).
function dnsRows(from, to, { fail = [], holes = [], step = 15 * S, protos = ["udp", "tcp"] } = {}) {
  const rows = [];
  for (let t = from; t < to; t += step) if (!within(t, holes)) for (const proto of protos) rows.push({ k: "dns", proto, ok: !within(t, fail), t });
  return rows;
}
function linkRows(from, to, { holes = [], down = [] } = {}) {
  const rows = [];
  for (let t = from; t < to; t += 10 * S) if (!within(t, holes)) rows.push({ k: "link", carrier: within(t, down) ? 0 : 1, operstate: "up", t });
  return rows;
}
const run = (o) => summarise({ pc: [], lenovo: [], maintenance: [], start: T0, now: T0 + 7 * D, ...o });
const cleanWeek = () => ({ pc: dnsRows(T0, T0 + 7 * D), lenovo: linkRows(T0, T0 + 7 * D) });

test("a clean seven days with both monitors watching all of it passes", () => {
  const r = run(cleanWeek());
  assert.equal(r.verdict, "PASS", JSON.stringify(r.violations));
  assert.equal(r.days.length, 7);
  assert.ok(r.days.every((d) => d.dnsCoverage > 0.999 && d.linkCoverage > 0.999));
});

test("fewer than seven full days is NOT PROVEN, never a pass", () => {
  const r = run({ pc: dnsRows(T0, T0 + 3 * D), lenovo: linkRows(T0, T0 + 3 * D), now: T0 + 3 * D });
  assert.equal(r.verdict, "NOT PROVEN");
  assert.match(r.reason, /3 of 7/);
});

test("a gap in the PC probe is UNOBSERVED: coverage drops, the gap is listed, it is not counted as success, and the week cannot pass", () => {
  const hole = [T0 + 2 * D + 6 * H, T0 + 2 * D + 12 * H]; // the PC slept for six hours on day 3
  const r = run({ pc: dnsRows(T0, T0 + 7 * D, { holes: [hole] }), lenovo: linkRows(T0, T0 + 7 * D) });
  const day3 = r.days[2];
  assert.ok(Math.abs(day3.dnsCoverage - 0.75) < 0.01, `day 3 DNS coverage ${day3.dnsCoverage}`);
  assert.equal(day3.dnsUnobservedGaps.length, 1);
  assert.ok(Math.abs(day3.dnsUnobservedGaps[0].seconds - 6 * 3600) < 60);
  assert.equal(r.outages.length, 0, "missing samples are not failures either");
  assert.equal(r.verdict, "NOT PROVEN");
  assert.match(r.reason, /unobserved time is not success/);
  // the generic helper agrees: two samples 10 minutes apart are not an observed stretch
  assert.deepEqual(observedIntervals([0, 15 * S, 15 * S + 600 * S, 30 * S + 600 * S], 45 * S), [[0, 15 * S], [15 * S + 600 * S, 30 * S + 600 * S]]);
});

test("a gap in the Lenovo link log is UNOBSERVED too", () => {
  const r = run({ pc: dnsRows(T0, T0 + 7 * D), lenovo: linkRows(T0, T0 + 7 * D, { holes: [[T0 + D, T0 + D + 8 * H]] }) });
  assert.ok(r.days[1].linkCoverage < 0.7);
  assert.equal(r.days[1].linkUnobservedGaps.length, 1);
  assert.equal(r.verdict, "NOT PROVEN");
});

test("an outage of 59 s passes and one of 61 s fails (first failed probe to first good probe)", () => {
  const fine = (len) => { // one probe a second so the length is exact
    const f = [T0 + 3 * H, T0 + 3 * H + len * S];
    return run({ pc: dnsRows(T0, T0 + 7 * D, { fail: [f], step: 1 * S, protos: ["udp"] }).filter((r) => r.t < T0 + 4 * H).concat(dnsRows(T0 + 4 * H, T0 + 7 * D, { protos: ["udp"] })), lenovo: linkRows(T0, T0 + 7 * D) });
  };
  assert.equal(fine(59).outages[0].durationS, 59);
  // the first hour of fine samples makes the early part sparse after hour 4; coverage is not under test here, the violation list is
  assert.deepEqual(fine(59).violations, []);
  assert.equal(fine(60).violations.length, 0, "exactly 60 s is not over 60 s");
  const bad = fine(61);
  assert.equal(bad.outages[0].durationS, 61);
  assert.equal(bad.verdict, "FAIL");
  assert.match(bad.violations[0], /interruption of 61 s/);
});

test("at the real 15 s cadence: four failed rounds then a good one is 60 s (passes); five is 75 s (fails)", () => {
  const mk = (n) => dnsRows(T0, T0 + 7 * D, { fail: [[T0 + H, T0 + H + n * 15 * S]] });
  const four = run({ pc: mk(4), lenovo: linkRows(T0, T0 + 7 * D) });
  assert.equal(four.outages.length, 2, "one per protocol");
  assert.ok(four.outages.every((o) => o.durationS === 60));
  assert.equal(four.verdict, "PASS");
  const five = run({ pc: mk(5), lenovo: linkRows(T0, T0 + 7 * D) });
  assert.equal(five.verdict, "FAIL");
  assert.match(five.violations.join("\n"), /\(udp\) interruption of 75 s/);
  assert.match(five.violations.join("\n"), /\(tcp\) interruption of 75 s/);
});

test("UDP failing while TCP answers still counts: each protocol is judged alone", () => {
  const rows = dnsRows(T0, T0 + 7 * D).map((r) => (r.proto === "udp" && r.t >= T0 + H && r.t < T0 + H + 2 * 60 * S ? { ...r, ok: false } : r));
  const r = run({ pc: rows, lenovo: linkRows(T0, T0 + 7 * D) });
  assert.equal(r.verdict, "FAIL");
  assert.equal(r.outages.length, 1);
  assert.equal(r.outages[0].proto, "udp");
});

test("failures that run into an unobserved gap are reported as not seen to recover, not as healed", () => {
  const rows = dnsRows(T0, T0 + H + 5 * S, { fail: [[T0 + H - 90 * S, T0 + 2 * H]] }).concat(dnsRows(T0 + 2 * H, T0 + 7 * D));
  const out = findOutages(rows.filter((r) => r.proto === "udp"), 45 * S);
  assert.equal(out.length, 1);
  assert.equal(out[0].resolved, false);
  assert.ok(out[0].durationS >= 90);
});

test("planned maintenance is excluded: an outage inside the window, a gap inside the window, and a loss inside the window", () => {
  const win = [T0 + 2 * D + 9 * H, T0 + 2 * D + 10 * H];
  const maintenance = parseMaintenance(`# router restart\n${iso(win[0])} ${iso(win[1])} router restart\n`);
  assert.deepEqual(maintenance, [win]);
  const fail = [T0 + 2 * D + 9 * H + 5 * 60 * S, T0 + 2 * D + 9 * H + 15 * 60 * S]; // ten minutes down, all planned
  const r = run({
    pc: dnsRows(T0, T0 + 7 * D, { fail: [fail] }),
    lenovo: linkRows(T0, T0 + 7 * D, { holes: [[T0 + 2 * D + 9 * H + 20 * 60 * S, T0 + 2 * D + 9 * H + 40 * 60 * S]], down: [fail] }),
    maintenance,
  });
  assert.equal(r.outages[0].unplannedS, 0);
  assert.equal(r.episodes.length, 1);
  assert.equal(r.episodes[0].planned, true);
  assert.equal(r.days[2].maintenanceS, 3600);
  assert.ok(r.days[2].linkCoverage > 0.999, "the gap sits inside the window, so the day still counts as fully covered");
  assert.equal(r.verdict, "PASS", JSON.stringify(r.violations));
  // the same events with NO window are a failure
  const bare = run({ pc: dnsRows(T0, T0 + 7 * D, { fail: [fail] }), lenovo: linkRows(T0, T0 + 7 * D, { down: [fail] }) });
  assert.equal(bare.verdict, "FAIL");
  assert.equal(bare.violations.length, 3, "two protocols plus the association loss");
});

test("an outage that only partly overlaps maintenance: only the unplanned part is measured", () => {
  const start = T0 + H; // the window covers the first 70 s of a 120 s outage
  const mk = (planned) => run({ pc: dnsRows(T0, T0 + 7 * D, { fail: [[start, start + 120 * S]] }), lenovo: linkRows(T0, T0 + 7 * D), maintenance: [[start - 3600 * S, start + planned * S]] });
  assert.equal(mk(70).verdict, "PASS");
  assert.ok(Math.abs(mk(70).outages[0].unplannedS - 50) < 0.01);
  assert.equal(mk(50).verdict, "FAIL");
});

test("maintenance files: comments and blanks are fine, bad lines are refused with the line number", () => {
  assert.deepEqual(parseMaintenance("\n# x\n2026-12-20T09:00:00Z 2026-12-20T10:00:00Z\n"), [[Date.parse("2026-12-20T09:00:00Z"), Date.parse("2026-12-20T10:00:00Z")]]);
  assert.throws(() => parseMaintenance("2026-12-20T10:00:00Z 2026-12-20T09:00:00Z backwards"), /line 1/);
  assert.throws(() => parseMaintenance("\nnot a date\n"), /line 2/);
});

test("an association loss outside maintenance fails the week and shows its reason; one that recovers is still a loss", () => {
  const lenovo = linkRows(T0, T0 + 7 * D).concat([
    { k: "wifi_event", src: "wpa_supplicant", event: "disconnected", reason: 4, reason_text: "disassociated due to inactivity", locally_generated: false, t: T0 + D + H },
    { k: "wifi_event", src: "networkd", event: "carrier_lost", t: T0 + D + H + 1 * S },
    { k: "wifi_event", src: "wpa_supplicant", event: "connected", t: T0 + D + H + 6 * S },
  ]);
  const r = run({ pc: dnsRows(T0, T0 + 7 * D), lenovo });
  assert.equal(r.verdict, "FAIL");
  assert.equal(r.episodes.length, 1, "the supplicant and networkd lines for one drop are one episode");
  assert.equal(r.episodes[0].durationS, 6);
  assert.deepEqual(r.episodes[0].reasons, ["4 (disassociated due to inactivity)"]);
  assert.match(r.violations[0], /unexplained association loss.*reason 4/);
});

test("a failure is reported even before day seven", () => {
  const r = run({ pc: dnsRows(T0, T0 + D, { fail: [[T0 + H, T0 + H + 5 * 60 * S]] }), lenovo: linkRows(T0, T0 + D), now: T0 + D });
  assert.equal(r.verdict, "FAIL");
});

test("disconnect reason parsing (Lenovo collector, simulated journal lines)", pyOpts, () => {
  const j = (message, us = "1766000000000000") => JSON.stringify({ MESSAGE: message, __REALTIME_TIMESTAMP: us, __CURSOR: "s=abc" });
  const input = [
    j("wlp2s0: CTRL-EVENT-DISCONNECTED bssid=aa:bb:cc:dd:ee:ff reason=4 locally_generated=1"),
    j("wlp2s0: CTRL-EVENT-DISCONNECTED bssid=aa:bb:cc:dd:ee:ff reason=3"),
    j("wlp2s0: CTRL-EVENT-DISCONNECTED bssid=aa:bb:cc:dd:ee:ff reason=34 locally_generated=0"),
    j("wlp2s0: CTRL-EVENT-DISCONNECTED bssid=aa:bb:cc:dd:ee:ff reason=99 locally_generated=1"),
    j("wlp2s0: CTRL-EVENT-CONNECTED - Connection to aa:bb:cc:dd:ee:ff completed [id=0 id_str=]"),
    j("wlp2s0: CTRL-EVENT-ASSOC-REJECT bssid=aa:bb:cc:dd:ee:ff status_code=17"),
    j("wlp2s0: CTRL-EVENT-BEACON-LOSS"),
    j("wlp2s0: Lost carrier"),
    j("wlp2s0: Gained carrier"),
    j("eth0: Lost carrier"), // another interface: ignored
    j("wlp2s0: DHCPv4 address 192.168.1.210/24, gateway 192.168.1.1 acquired from 192.168.1.1"), // not an event we keep
    j("wlp2s0: CTRL-EVENT-SCAN-RESULTS"),
    "this is not json",
    JSON.stringify({ MESSAGE: [104, 105], __REALTIME_TIMESTAMP: "1766000000000000" }), // journald's byte-array form of a message
  ].join("\n") + "\n";
  const r = py(["parse-journal"], input);
  assert.equal(r.status, 0, r.stderr);
  const ev = r.stdout.trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(ev.map((e) => e.event), ["disconnected", "disconnected", "disconnected", "disconnected", "connected", "assoc_reject", "beacon_loss", "carrier_lost", "carrier_gained"]);
  assert.deepEqual(ev.slice(0, 4).map((e) => [e.reason, e.reason_text, e.locally_generated]), [
    [4, "disassociated due to inactivity", true],
    [3, "deauthenticated, sender is leaving", undefined],
    [34, "disassociated, too many frames lost (poor signal)", false],
    [99, "other reason code", true],
  ]);
  assert.equal(ev[5].status_code, 17);
  assert.equal(ev[7].src, "networkd");
  assert.equal(ev[0].ts, "2025-12-17T19:33:20.000Z");
  assert.doesNotMatch(r.stdout, /aa:bb:cc|192\.168|wlp2s0/, "no MAC address, IP address or raw message text is kept");
  // and what the collector writes is what the summary reads
  const rows = ev.map((e) => ({ ...e, t: Date.parse(e.ts) }));
  const s = summarise({ pc: [], lenovo: rows, maintenance: [], start: rows[0].t, now: rows[0].t + D });
  assert.equal(s.episodes.length, 1);
  assert.ok(s.episodes[0].reasons.includes("4 (disassociated due to inactivity)"));
  assert.ok(s.episodes[0].locallyGenerated);
});

test("collector 'once' reads carrier and /proc/net/wireless from stand-in files, and writes one line each", pyOpts, () => {
  const root = tmp();
  try {
    mkdirSync(join(root, "sys/class/net/wlp2s0"), { recursive: true });
    mkdirSync(join(root, "proc/net"), { recursive: true });
    writeFileSync(join(root, "sys/class/net/wlp2s0/carrier"), "1\n");
    writeFileSync(join(root, "sys/class/net/wlp2s0/operstate"), "up\n");
    writeFileSync(join(root, "proc/net/wireless"), "Inter-| sta-|   Quality        |   Discarded packets               | Missed | WE\n face | tus | link level noise |  nwid  crypt   frag  retry   misc | beacon | 22\nwlp2s0: 0000   62.  -48.  -256        0      0      0      0      0       12\n");
    const r = py(["once", "--proc-root", join(root, "proc"), "--sys-root", join(root, "sys"), "--log-dir", join(root, "logs")]);
    assert.equal(r.status, 0, r.stderr);
    const lines = readFileSync(join(root, "logs/lenovo-link.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(lines.length, 2);
    assert.deepEqual([lines[0].k, lines[0].carrier, lines[0].operstate], ["link", 1, "up"]);
    assert.deepEqual([lines[1].k, lines[1].link, lines[1].level, lines[1].noise, lines[1].missed], ["signal", 62, -48, null, 12]);
    assert.ok(readJsonl(join(root, "logs/lenovo-link.jsonl")).rows.length === 2, "the summary can read the collector's output");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("rotation (Node): bounded size, newest first in .1, oldest dropped, nothing edited, torn last line skipped", () => {
  const root = tmp();
  try {
    const f = join(root, "pc-dns.jsonl");
    for (let i = 0; i < 400; i++) appendJsonl(f, { ts: iso(T0 + i * S), k: "dns", proto: "udp", ok: true, n: i }, { maxBytes: 4000, keep: 3 });
    const names = readdirSync(root).sort();
    assert.deepEqual(names, ["pc-dns.jsonl", "pc-dns.jsonl.1", "pc-dns.jsonl.2", "pc-dns.jsonl.3"]);
    for (const n of names) assert.ok(statSync(join(root, n)).size <= 4000, `${n} within the limit`);
    const { rows } = readJsonl(f);
    assert.ok(rows.length > 100 && rows.length < 400, "old data beyond the kept files is gone, recent data is whole");
    assert.equal(rows[rows.length - 1].n, 399);
    for (let i = 1; i < rows.length; i++) assert.equal(rows[i].n, rows[i - 1].n + 1, "no line lost or reordered inside the kept range");
    writeFileSync(f, readFileSync(f, "utf8") + '{"ts":"2026-12-2'); // a write cut short
    const again = readJsonl(f);
    assert.equal(again.bad, 1);
    assert.equal(again.rows.length, rows.length);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("rotation (Python collector) follows the same rules", pyOpts, () => {
  const root = tmp();
  try {
    const harness = `import importlib.util, sys, json
spec = importlib.util.spec_from_file_location("c", sys.argv[1]); c = importlib.util.module_from_spec(spec); spec.loader.exec_module(c)
for i in range(400):
    c.append_jsonl(sys.argv[2], {"ts": "2026-12-20T00:00:00.000Z", "k": "link", "n": i}, 4000, 3)`;
    const f = join(root, "lenovo-link.jsonl");
    const r = spawnSync(PY, ["-c", harness, join(dir, "lenovo-collector.py"), f], { encoding: "utf8", env: noPyc });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(readdirSync(root).sort(), ["lenovo-link.jsonl", "lenovo-link.jsonl.1", "lenovo-link.jsonl.2", "lenovo-link.jsonl.3"]);
    for (const n of readdirSync(root)) assert.ok(statSync(join(root, n)).size <= 4000);
    const { rows } = readJsonl(f);
    assert.equal(rows[rows.length - 1].n, 399);
    for (let i = 1; i < rows.length; i++) assert.equal(rows[i].n, rows[i - 1].n + 1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// A small DNS server on 127.0.0.1 that answers with a chosen rcode over UDP and TCP.
async function fakeDns(rcode) {
  const reply = (q) => { const r = Buffer.from(q); r[2] = 0x81; r[3] = 0x80 | rcode; return r; };
  const udp = createSocket("udp4");
  udp.on("message", (m, i) => udp.send(reply(m), i.port, i.address));
  await new Promise((ok) => udp.bind(0, "127.0.0.1", ok));
  const port = udp.address().port;
  const tcp = createServer((s) => { let b = Buffer.alloc(0); s.on("data", (d) => { b = Buffer.concat([b, d]); if (b.length >= 2 && b.length >= 2 + b.readUInt16BE(0)) { const r = reply(b.subarray(2, 2 + b.readUInt16BE(0))); const l = Buffer.alloc(2); l.writeUInt16BE(r.length); s.end(Buffer.concat([l, r])); } }); s.on("error", () => {}); });
  await new Promise((ok) => tcp.listen(port, "127.0.0.1", ok));
  return { port, close: () => { udp.close(); tcp.close(); } };
}
const probeOnce = (args) => new Promise((resolve) => {
  const p = spawn(process.execPath, [join(dir, "pc-dns-probe.mjs"), "--once", "--timeout", "1", ...args], { encoding: "utf8" });
  let out = ""; p.stdout.on("data", (d) => (out += d)); p.on("close", (code) => resolve({ code, out }));
});

test("PC probe against a fake DNS server: UDP and TCP answers are logged ok; SERVFAIL and no server are logged as failures", async () => {
  const root = tmp(); const good = await fakeDns(0), nx = await fakeDns(3), bad = await fakeDns(2);
  try {
    const run1 = async (port, sub) => { const r = await probeOnce(["--target", "127.0.0.1", "--port", String(port), "--log-dir", join(root, sub)]); assert.equal(r.code, 0); return readJsonl(join(root, sub, "pc-dns.jsonl")).rows.filter((x) => x.k === "dns"); };
    const g = await run1(good.port, "good");
    assert.deepEqual(g.map((x) => [x.proto, x.ok, x.rcode]).sort(), [["tcp", true, 0], ["udp", true, 0]]);
    assert.ok((await run1(nx.port, "nx")).every((x) => x.ok && x.rcode === 3), "NXDOMAIN is an answer");
    assert.ok((await run1(bad.port, "bad")).every((x) => !x.ok && x.err === "rcode 2"), "REFUSED is a failure");
    const closed = createServer(); await new Promise((ok) => closed.listen(0, "127.0.0.1", ok)); const dead = closed.address().port; closed.close();
    assert.ok((await run1(dead, "dead")).every((x) => !x.ok), "nothing listening is a failure, not silence");
    const noTcp = await probeOnce(["--target", "127.0.0.1", "--port", String(good.port), "--no-tcp", "--log-dir", join(root, "notcp")]);
    assert.equal(noTcp.out.trim().split("\n").length, 1);
  } finally { good.close(); nx.close(); bad.close(); rmSync(root, { recursive: true, force: true }); }
});

test("end to end through the summary command: a clean week exits 0, an unplanned outage exits 1, a short week exits 2, JSON is valid", () => {
  const root = tmp();
  try {
    const write = (sub, name, rows) => { mkdirSync(join(root, sub), { recursive: true }); writeFileSync(join(root, sub, name), rows.map((r) => JSON.stringify({ ts: iso(r.t), ...Object.fromEntries(Object.entries(r).filter(([k]) => k !== "t")) })).join("\n") + "\n"); };
    const cli = (sub, extra = []) => spawnSync(process.execPath, [join(dir, "wifi-soak-summary.mjs"), "--pc-dir", join(root, sub), "--lenovo-dir", join(root, sub), "--start", iso(T0), "--now", iso(T0 + 7 * D), ...extra], { encoding: "utf8" });
    write("ok", "pc-dns.jsonl", dnsRows(T0, T0 + 7 * D)); write("ok", "lenovo-link.jsonl", linkRows(T0, T0 + 7 * D));
    const ok = cli("ok");
    assert.equal(ok.status, 0, ok.stdout + ok.stderr);
    assert.match(ok.stdout, /RESULT: PASS/);
    assert.equal(JSON.parse(cli("ok", ["--json"]).stdout).verdict, "PASS");
    write("bad", "pc-dns.jsonl", dnsRows(T0, T0 + 7 * D, { fail: [[T0 + H, T0 + H + 2 * 60 * S]] })); write("bad", "lenovo-link.jsonl", linkRows(T0, T0 + 7 * D));
    const bad = cli("bad");
    assert.equal(bad.status, 1);
    assert.match(bad.stdout, /RESULT: FAIL/);
    // recording maintenance through the command, then summarising again, excludes it
    const m = spawnSync(process.execPath, [join(dir, "wifi-soak-summary.mjs"), "maintenance", "--file", join(root, "bad", "maintenance.txt"), "--start", iso(T0 + H - 600 * S), "--end", iso(T0 + H + 600 * S), "--note", "router restart"], { encoding: "utf8" });
    assert.equal(m.status, 0, m.stderr);
    assert.equal(cli("bad").status, 0, "the same outage inside a recorded window no longer fails");
    write("short", "pc-dns.jsonl", dnsRows(T0, T0 + 2 * D)); write("short", "lenovo-link.jsonl", linkRows(T0, T0 + 2 * D));
    assert.equal(cli("short").status, 2);
    assert.equal(spawnSync(process.execPath, [join(dir, "wifi-soak-summary.mjs"), "--pc-dir", join(root, "empty"), "--lenovo-dir", join(root, "empty")], { encoding: "utf8" }).status, 2, "no data is not a pass");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("the monitor is strictly observational: no repair, restart or reconfigure command anywhere in the code", () => {
  const stripPy = (t) => t.replace(/"""[\s\S]*?"""/g, "").split("\n").filter((l) => !l.trim().startsWith("#")).join("\n");
  const stripJs = (t) => t.split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");
  const code = { "lenovo-collector.py": stripPy(read("lenovo-collector.py")), "soak-lib.mjs": stripJs(read("soak-lib.mjs")), "pc-dns-probe.mjs": stripJs(read("pc-dns-probe.mjs")), "wifi-soak-summary.mjs": stripJs(read("wifi-soak-summary.mjs")) };
  const forbidden = /networkctl|wpa_cli|wpa_supplicant\.conf|systemctl|netplan (apply|try|generate|set|get)|tailscale|\biw\b|ifconfig|\bip (link|addr|route)|rfkill|modprobe|rmmod|nmcli|reboot|shutdown|\bsudo\b|docker|AdGuard/i;
  for (const [f, t] of Object.entries(code)) assert.doesNotMatch(t, forbidden, `${f} must not run or mention a command that changes the system`);
  assert.doesNotMatch(code["soak-lib.mjs"] + code["pc-dns-probe.mjs"] + code["wifi-soak-summary.mjs"], /child_process|writeFileSync/, "the Node code starts no processes");
  // the Python collector starts exactly one process: journalctl, read only
  assert.equal([...code["lenovo-collector.py"].matchAll(/subprocess\.Popen\(/g)].length, 1);
  assert.match(code["lenovo-collector.py"], /cmd = \["journalctl", "-f", "-o", "json", "--no-pager"\]/);
  assert.doesNotMatch(code["lenovo-collector.py"], /os\.system|shell=True|\.write\(\s*["']\/(sys|proc)|open\([^)]*["']w["'][^)]*(sys_root|proc_root)/);
  // the only things it opens for reading are under the two roots; the only thing it writes is under the log folder
  assert.match(code["lenovo-collector.py"], /os\.path\.join\(sys_root, "class", "net", iface\)/);
});

test("Lenovo unit: unprivileged, sandboxed, a normal example that nothing enables, and the cadences match the spec", () => {
  const u = read("homelab-wifi-soak.service"), body = u.split("\n").filter((l) => !l.startsWith("#")).join("\n");
  assert.match(u, /^# EXAMPLE ONLY/);
  assert.match(body, /^User=wifisoak$/m);
  assert.doesNotMatch(body, /^User=root|^ExecStartPre=|^ExecStopPost=|^ExecReload=|^PermissionsStartOnly|^AmbientCapabilities=\S|^CapabilityBoundingSet=\S/m);
  for (const k of ["NoNewPrivileges=yes", "ProtectSystem=strict", "ProtectHome=yes", "PrivateTmp=yes", "CapabilityBoundingSet=", "StateDirectory=wifi-soak", "SupplementaryGroups=systemd-journal"]) assert.ok(body.includes(k), k);
  assert.match(body, /^ExecStart=\/usr\/bin\/python3 \/opt\/homelab-adguard\/deploy\/homelab\/wifi-soak\/lenovo-collector\.py run --iface wlp2s0$/m);
  assert.doesNotMatch(body, /sudo|systemctl|networkctl/);
  const t = read("homelab-wifi-soak-size.timer");
  assert.match(t, /^# EXAMPLE ONLY/);
  assert.doesNotMatch(read("homelab-wifi-soak-size.service") + t, /^ExecStart=.*\b(rm|restart|reconfigure)\b/m);
  assert.equal(DEFAULTS.dnsIntervalS, 15); assert.equal(DEFAULTS.linkIntervalS, 10);
  assert.match(read("lenovo-collector.py"), /"--link-interval", type=float, default=10\)/);
  assert.match(read("lenovo-collector.py"), /"--signal-interval", type=float, default=300\)/);
  assert.match(read("pc-dns-probe.mjs"), /opt\("target", "100\.78\.237\.15"\)/);
  assert.match(read("pc-dns-probe.mjs"), /opt\("interval", 15\)/);
});

test("README: the sections the owner needs, the existing tasks left alone, and nothing private or secret", () => {
  const r = read("README.md");
  for (const h of ["## What it measures", "## What it never does", "## Privacy", "## Install on the Lenovo", "## Install the DNS probe on the Windows desktop", "## Recording planned maintenance", "## Reading the summary", "## What is not proven"]) assert.ok(r.includes(h), h);
  assert.match(r, /Do not edit, reuse or restart the existing tasks "Mission Control Worker" or "Mission Control Collector"/);
  assert.match(r, /Uninstall/);
  assert.match(r, /UNOBSERVED/);
  assert.doesNotMatch(r, /Register-ScheduledTask[^\n]*Mission Control (Worker|Collector)/);
  for (const f of readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile()).map((e) => e.name)) {
    const t = read(f);
    assert.doesNotMatch(t, /BEGIN [A-Z ]*PRIVATE KEY|tskey-|password\s*[:=]|\bsk-[A-Za-z0-9]{10}|C:\\Users\\[a-z]/i, `${f} holds no secret or user path`);
  }
});

test("the CI job that runs the homelab script tests includes this file", () => {
  const wf = readFileSync(join(repo, ".github/workflows/validate.yml"), "utf8");
  assert.match(wf, /scripts\/homelab-wifi-soak\.test\.mjs/);
  assert.ok(existsSync(join(repo, "scripts/homelab-wifi-soak.test.mjs")));
});
