// Tests for the read-only Wi-Fi soak monitor in deploy/homelab/wifi-soak. Everything here is OFFLINE and SIMULATED:
// synthetic log lines, a fake DNS server on 127.0.0.1, and a fake /proc and /sys. Nothing talks to the real Lenovo, router,
// Tailscale or AdGuard, and nothing here proves the real journal wording on the Lenovo (that is NOT RUN, see the README).
// The Lenovo collector is Python 3 (standard library only); its tests are skipped, loudly, where python3 is missing.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createSocket } from "node:dgram";
import { createServer } from "node:net";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { DEFAULTS, appendJsonl, buildQuery, findOutages, formatSummary, judgeReply, observedIntervals, parseMaintenance, probeUdp, readJsonl, summarise } from "../deploy/homelab/wifi-soak/soak-lib.mjs";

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
function linkRows(from, to, { holes = [], down = [], journal = true, carrier } = {}) {
  const rows = journal ? [{ k: "journal", state: "started", t: from }] : []; // the collector writes this once journalctl is really following
  if (carrier !== undefined) { for (let t = from; t < to; t += 10 * S) rows.push({ k: "link", carrier, operstate: carrier === 1 ? "up" : "unknown", t }); return rows; }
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
  assert.match(five.violations.join("\n"), /\(udp, pc\) interruption of 75 s/);
  assert.match(five.violations.join("\n"), /\(tcp, pc\) interruption of 75 s/);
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
  const reply = (q) => { // echo the query as a reply, plus one A record when the answer is NOERROR
    const r = Buffer.from(q); r[2] = 0x81; r[3] = 0x80 | rcode;
    if (rcode !== 0) return r;
    r[7] = 1; return Buffer.concat([r, Buffer.from([0xc0, 0x0c, 0, 1, 0, 1, 0, 0, 0, 60, 0, 4, 93, 184, 216, 34])]);
  };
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

test("PC probe against a fake DNS server: UDP and TCP answers are logged ok; NXDOMAIN, REFUSED and no server are logged as failures", async () => {
  const root = tmp(); const good = await fakeDns(0), nx = await fakeDns(3), bad = await fakeDns(2);
  try {
    const run1 = async (port, sub) => { const r = await probeOnce(["--target", "127.0.0.1", "--port", String(port), "--log-dir", join(root, sub)]); assert.equal(r.code, 0); return readJsonl(join(root, sub, "pc-dns.jsonl")).rows.filter((x) => x.k === "dns"); };
    const g = await run1(good.port, "good");
    assert.deepEqual(g.map((x) => [x.proto, x.ok, x.rcode]).sort(), [["tcp", true, 0], ["udp", true, 0]]);
    assert.ok((await run1(nx.port, "nx")).every((x) => !x.ok && x.responsive && x.rcode === 3 && x.err === "nxdomain"), "NXDOMAIN for a name that must resolve is responsive but a failure");
    assert.ok((await run1(bad.port, "bad")).every((x) => !x.ok && x.responsive && x.err === "rcode 2"), "SERVFAIL is a failure");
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

// ======================= review round 2: evidence must be real, complete and inside the window =======================
const week = (o = {}) => ({ ...cleanWeek(), ...o });
const reply = (name, { id = 0x1234, rcode = 0, answers = [[0xc0, 0x0c, 0, 1, 0, 1, 0, 0, 0, 60, 0, 4, 1, 2, 3, 4]], flags = 0x8180 } = {}) => {
  const { packet } = buildQuery(name, id); const r = Buffer.from(packet);
  r.writeUInt16BE(flags | rcode, 2); r.writeUInt16BE(answers.length, 6);
  return Buffer.concat([r, ...answers.map((a) => Buffer.from(a))]);
};

test("a week of UDP only is NOT PROVEN, and so is a week of TCP only; --no-tcp can never qualify", () => {
  const udp = run(week({ pc: dnsRows(T0, T0 + 7 * D, { protos: ["udp"] }) }));
  assert.equal(udp.verdict, "NOT PROVEN");
  assert.match(udp.reason, /TCP DNS coverage 0%/);
  assert.ok(udp.days.every((d) => d.protoCoverage.udp > 0.999 && d.protoCoverage.tcp === 0 && !d.qualifies));
  const tcp = run(week({ pc: dnsRows(T0, T0 + 7 * D, { protos: ["tcp"] }) }));
  assert.equal(tcp.verdict, "NOT PROVEN");
  assert.match(tcp.reason, /UDP DNS coverage 0%/);
  assert.match(read("pc-dns-probe.mjs"), /A run with --no-tcp can never qualify/);
});

test("coverage is judged per protocol: one protocol with a gap cannot be topped up by the other", () => {
  const hole = [T0 + 2 * D, T0 + 2 * D + 6 * H];
  const pc = dnsRows(T0, T0 + 7 * D).filter((r) => !(r.proto === "tcp" && within(r.t, [hole])));
  const r = run(week({ pc }));
  assert.equal(r.verdict, "NOT PROVEN");
  assert.ok(r.days[2].protoCoverage.udp > 0.999 && Math.abs(r.days[2].protoCoverage.tcp - 0.75) < 0.01);
});

test("a week of unreadable carrier (null) is NOT PROVEN: unknown is unobserved", () => {
  const lenovo = [{ k: "journal", state: "started", t: T0 }];
  for (let t = T0; t < T0 + 7 * D; t += 10 * S) lenovo.push({ k: "link", carrier: null, operstate: null, t });
  const r = run(week({ lenovo }));
  assert.equal(r.verdict, "NOT PROVEN");
  assert.match(r.reason, /Lenovo carrier coverage 0%/);
  assert.equal(r.counts.linkUnreadable, 60480);
  assert.match(formatSummary(r), /unreadable \(counted as unobserved\)/);
});

test("carrier down for the whole week, with no earlier 'up' reading, FAILS", () => {
  const r = run(week({ lenovo: linkRows(T0, T0 + 7 * D, { carrier: 0 }) }));
  assert.equal(r.verdict, "FAIL");
  assert.equal(r.episodes.length, 1, "one continuous loss, not 60,000");
  assert.equal(r.episodes[0].durationS, null);
  assert.match(r.violations[0], /unexplained association loss at 2026-12-20T00:00:00/);
  // down after a long gap, with nothing before it, is also reported
  const late = run(week({ lenovo: linkRows(T0, T0 + 3 * D).concat(linkRows(T0 + 3 * D + 2 * H, T0 + 3 * D + 3 * H, { carrier: 0 })) }));
  assert.equal(late.verdict, "FAIL");
});

test("journal collection unavailable throughout is NOT PROVEN, even with perfect carrier and DNS", () => {
  const lenovo = linkRows(T0, T0 + 7 * D, { journal: false });
  for (let t = T0; t < T0 + 7 * D; t += 5 * 60 * S) lenovo.push({ k: "journal", state: "failed", error: "no journal access", rc: 1, t });
  const r = run(week({ lenovo }));
  assert.equal(r.verdict, "NOT PROVEN");
  assert.match(r.reason, /journal coverage 0%/);
  assert.equal(r.counts.journalFailures, 2016);
  // a collector that never wrote any journal record (--no-journal, or an old version) is the same
  assert.equal(run(week({ lenovo: linkRows(T0, T0 + 7 * D, { journal: false }) })).verdict, "NOT PROVEN");
  // and a journal that stops mid-week leaves that part unobserved
  const stop = linkRows(T0, T0 + 7 * D).concat([{ k: "journal", state: "failed", error: "journalctl exited", t: T0 + 3 * D }, { k: "journal", state: "started", t: T0 + 3 * D + 12 * H }]);
  const r2 = run(week({ lenovo: stop }));
  assert.equal(r2.verdict, "NOT PROVEN");
  assert.ok(Math.abs(r2.days[3].journalCoverage - 0.5) < 0.01);
});

test("a whole period under maintenance is NOT PROVEN, and so is a day fully excluded (no 100% from a zero denominator)", () => {
  const all = run({ ...week(), maintenance: [[T0 - D, T0 + 8 * D]] });
  assert.equal(all.verdict, "NOT PROVEN");
  assert.ok(all.days.every((d) => d.dnsCoverage === 0 && d.linkCoverage === 0 && !d.qualifies));
  const oneDay = run({ ...week(), maintenance: [[T0 + 2 * D, T0 + 3 * D]] });
  assert.equal(oneDay.verdict, "NOT PROVEN");
  assert.equal(oneDay.days[2].qualifies, false);
  assert.equal(oneDay.days[1].qualifies, true);
  // a long but not total maintenance day leaves too little real observation time
  const eighteen = run({ ...week(), maintenance: [[T0 + 2 * D, T0 + 2 * D + 18 * H]] });
  assert.equal(eighteen.verdict, "NOT PROVEN");
  assert.match(eighteen.reason, /observed only 6\.0 h/);
  // an ordinary three-hour window still passes
  assert.equal(run({ ...week(), maintenance: [[T0 + 2 * D, T0 + 2 * D + 3 * H]] }).verdict, "PASS");
});

test("DNS replies: an empty header, a wrong question, a wrong id, a truncated or malformed reply are all rejected", () => {
  const id = 0x1234, name = "example.com";
  assert.equal(judgeReply(reply(name), id, name).ok, true);
  const empty = Buffer.from([0x12, 0x34, 0x81, 0x80, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual([judgeReply(empty, id, name).ok, judgeReply(empty, id, name).err], [false, "bad question count"]);
  assert.equal(judgeReply(reply("other.example"), id, name).err, "question mismatch");
  const wrongType = reply(name); wrongType.writeUInt16BE(28, wrongType.length - 16 - 4); // AAAA question
  assert.equal(judgeReply(wrongType, id, name).err, "question mismatch");
  assert.equal(judgeReply(reply(name), id + 1, name).err, "id mismatch");
  assert.equal(judgeReply(reply(name, { flags: 0x8380 }), id, name).err, "truncated");
  assert.equal(judgeReply(reply(name, { flags: 0x0100 }), id, name).err, "not a reply");
  assert.equal(judgeReply(reply(name).subarray(0, 20), id, name).ok, false);
  assert.equal(judgeReply(reply(name, { answers: [[0xc0, 0x0c, 0, 1, 0, 1, 0, 0, 0, 60, 0, 4, 1, 2]] }), id, name).err, "malformed answer");
  assert.equal(judgeReply(reply(name, { answers: [] }), id, name).err, "no A answer");
  assert.equal(judgeReply(reply(name, { answers: [[0xc0, 0x0c, 0, 5, 0, 1, 0, 0, 0, 60, 0, 2, 0xc0, 0x0c]] }), id, name).err, "no A answer", "a CNAME alone is not an address");
  assert.equal(judgeReply(Buffer.from([1, 2, 3]), id, name).err, "short reply");
  assert.equal(judgeReply(reply(name).subarray(0, 12), id, name).ok, false);
});

test("DNS replies: NXDOMAIN, SERVFAIL and REFUSED for the known name are responsive but unsuccessful", () => {
  for (const [rcode, err] of [[3, "nxdomain"], [2, "rcode 2"], [5, "rcode 5"]]) {
    const r = judgeReply(reply("example.com", { rcode, answers: [] }), 0x1234, "example.com");
    assert.deepEqual([r.ok, r.responsive, r.rcode, r.err], [false, true, rcode, err]);
  }
  // and the summary counts them as failures: 61 s of NXDOMAIN fails the week
  const bad = dnsRows(T0, T0 + 7 * D).map((r) => (r.t >= T0 + H && r.t < T0 + H + 61 * S ? { ...r, ok: false, responsive: true, err: "nxdomain" } : r));
  assert.equal(run(week({ pc: bad })).verdict, "FAIL");
});

test("a reply from the wrong source address or port is ignored, never counted as success", async () => {
  const server = createSocket("udp4"), other = createSocket("udp4");
  await new Promise((ok) => server.bind(0, "127.0.0.1", ok)); await new Promise((ok) => other.bind(0, "127.0.0.1", ok));
  server.on("message", (m, from) => other.send(reply("example.com", { id: m.readUInt16BE(0) }), from.port, from.address)); // a valid reply, from the wrong port
  try {
    const r = await probeUdp({ host: "127.0.0.1", port: server.address().port, name: "example.com", timeoutMs: 400 });
    assert.deepEqual([r.ok, r.err], [false, "wrong source"]);
  } finally { server.close(); other.close(); }
});

test("seven days at production cadence (60,480 carrier + 40,320 UDP + 40,320 TCP records) run through the real command without crashing", () => {
  const root = tmp();
  try {
    const lines = (rows) => rows.map((r) => JSON.stringify({ ts: iso(r.t), ...Object.fromEntries(Object.entries(r).filter(([k]) => k !== "t")) })).join("\n") + "\n";
    const pcRows = [{ k: "probe_start", device: "pc", platform: "win32", interval_s: 15, t: T0 }, ...dnsRows(T0, T0 + 7 * D).map((r) => ({ ...r, device: "pc", responsive: true }))];
    const lRows = linkRows(T0, T0 + 7 * D);
    assert.equal(dnsRows(T0, T0 + 7 * D, { protos: ["udp"] }).length, 40320);
    assert.equal(lRows.length, 60481);
    writeFileSync(join(root, "pc-dns.jsonl"), lines(pcRows)); writeFileSync(join(root, "lenovo-link.jsonl"), lines(lRows));
    const r = spawnSync(process.execPath, [join(dir, "wifi-soak-summary.mjs"), "--pc-dir", root, "--lenovo-dir", root, "--now", iso(T0 + 7 * D)], { encoding: "utf8", maxBuffer: 1 << 26 }); // no --start: the default start scans every record
    assert.equal(r.status, 0, r.stdout.slice(0, 500) + r.stderr.slice(0, 800));
    assert.match(r.stdout, /RESULT: PASS/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("an outage entirely outside the selected window does not affect acceptance; it is reported as after the window", () => {
  const end = T0 + 10 * D;
  const pc = dnsRows(T0, end, { fail: [[T0 + 8 * D, T0 + 8 * D + 75 * S]] });
  const lenovo = linkRows(T0, end, { down: [[T0 + 9 * D, T0 + 9 * D + 30 * S]] });
  const r = run({ pc, lenovo, now: end });
  assert.equal(r.verdict, "PASS", JSON.stringify(r.violations));
  assert.equal(r.windowEnd, iso(T0 + 7 * D));
  assert.deepEqual(r.after, { outages: 2, episodes: 1 });
  assert.equal(r.outages.length, 0);
  assert.match(formatSummary(r), /After the window \(not counted here\): 2 DNS interruption\(s\), 1 association loss/);
  // and one before the start is ignored too
  const before = run({ pc: dnsRows(T0 - D, T0 + 7 * D, { fail: [[T0 - H, T0 - H + 90 * S]] }), lenovo: linkRows(T0 - D, T0 + 7 * D), now: T0 + 7 * D });
  assert.equal(before.verdict, "PASS");
  assert.equal(before.outages.length, 0);
});

test("an outage that crosses a window boundary is clipped to the part inside the window", () => {
  const first = T0 - 100 * S, lastBad = T0 + 20 * S; // 130 s long in all, 30 s of it inside
  const atStart = run({ pc: dnsRows(T0 - D, T0 + 7 * D, { fail: [[first, lastBad]] }), lenovo: linkRows(T0 - D, T0 + 7 * D), now: T0 + 8 * D });
  assert.equal(atStart.verdict, "PASS", JSON.stringify(atStart.violations));
  assert.ok(atStart.outages.every((x) => x.clipped && x.durationS <= 35 && x.fullDurationS > 100), JSON.stringify(atStart.outages));
  // 75 s inside the window, the rest after it: still a failure, measured at 75 s
  const W = T0 + 7 * D;
  const atEnd = run({ pc: dnsRows(T0, W + D, { fail: [[W - 75 * S, W + 50 * S]] }), lenovo: linkRows(T0, W + D), now: W + D });
  assert.equal(atEnd.verdict, "FAIL");
  assert.match(atEnd.violations[0], /interruption of 75 s/);
  assert.ok(atEnd.outages[0].fullDurationS >= 120 && atEnd.outages[0].clipped);
  // 45 s inside, rest after: passes
  assert.equal(run({ pc: dnsRows(T0, W + D, { fail: [[W - 45 * S, W + 50 * S]] }), lenovo: linkRows(T0, W + D), now: W + D }).verdict, "PASS");
  // a loss already in progress when the window opened counts, from the window start
  const down = linkRows(T0 - D, T0 + 7 * D).filter((r) => r.k !== "link" || r.t < T0 - 600 * S || r.t >= T0 + 40 * S).concat(linkRows(T0 - 600 * S, T0 + 40 * S, { carrier: 0, journal: false }));
  const crossing = run({ pc: dnsRows(T0 - D, T0 + 7 * D), lenovo: down, now: T0 + 7 * D });
  assert.equal(crossing.verdict, "FAIL");
  assert.match(crossing.violations[0], /already down when the window opened/);
});

test("two observers: each judged alone, a failure on either counts, the PC asleep overnight is covered by the tablet, and gaps and intervals are reported per device", () => {
  const night = [T0 + 3 * D + 1 * H, T0 + 3 * D + 7 * H]; // the desktop sleeps for six hours
  const pc = dnsRows(T0, T0 + 7 * D, { holes: [night] }).map((r) => ({ ...r, device: "pc" }));
  const tablet = dnsRows(T0, T0 + 7 * D).map((r) => ({ ...r, device: "tablet" }));
  const meta = [{ k: "probe_start", device: "pc", platform: "win32", interval_s: 15, t: T0 }, { k: "probe_start", device: "tablet", platform: "android", interval_s: 15, t: T0 }];
  const both = run({ pc: [...meta, ...pc, ...tablet], lenovo: linkRows(T0, T0 + 7 * D) });
  assert.equal(both.verdict, "PASS", JSON.stringify(both.violations));
  assert.ok(Math.abs(both.days[3].deviceCoverage.pc.udp - 0.75) < 0.01 && both.days[3].deviceCoverage.tablet.udp > 0.999);
  assert.equal(both.days[3].deviceGaps.pc.length, 1);
  assert.equal(both.days[3].deviceGaps.tablet.length, 0);
  assert.equal(both.sampling.pc.udp.medianIntervalS, 15);
  assert.ok(both.sampling.pc.udp.longestIntervalS >= 21000 && both.sampling.pc.udp.gapsOverLimit === 1);
  const txt = formatSummary(both);
  assert.match(txt, /tablet \(android\)/);
  assert.match(txt, /pc probe[^\n]*\n|pc probe/);
  // the tablet alone misses nothing, but its Doze gap is labelled when it has one
  const doze = [T0 + D, T0 + D + 2 * H];
  const sleepy = run({ pc: [...meta, ...tablet.filter((r) => !within(r.t, [doze]))], lenovo: linkRows(T0, T0 + 7 * D) });
  assert.match(formatSummary(sleepy), /tablet probe \(Android: sleep\/Doze/);
  // a failure on the tablet alone fails the week, even though the desktop saw nothing wrong
  const bad = tablet.map((r) => (r.proto === "udp" && r.t >= T0 + 2 * H && r.t < T0 + 2 * H + 75 * S ? { ...r, ok: false } : r));
  const fail = run({ pc: [...meta, ...pc, ...bad], lenovo: linkRows(T0, T0 + 7 * D) });
  assert.equal(fail.verdict, "FAIL");
  assert.match(fail.violations[0], /\(udp, tablet\) interruption of 75 s/);
  // a device left out of --devices does not give coverage, but its failures still count
  const only = run({ pc: [...meta, ...pc, ...bad], lenovo: linkRows(T0, T0 + 7 * D), options: { devices: ["pc"] } });
  assert.equal(only.verdict, "FAIL");
  const pcOnly = run({ pc: [...meta, ...pc, ...tablet], lenovo: linkRows(T0, T0 + 7 * D), options: { devices: ["pc"] } });
  assert.equal(pcOnly.verdict, "NOT PROVEN", "the tablet is not counted, and the desktop slept");
  assert.match(formatSummary(pcOnly), /tablet \(android\)  NOT COUNTED toward coverage/);
});

test("the collector records journal health: a missing journalctl is a logged failure; (POSIX) a working one is 'started' then 'stopped'; a permission error is 'failed'", pyOpts, () => {
  const root = tmp();
  try {
    const harness = `import importlib.util, sys, os, threading, time, argparse
spec = importlib.util.spec_from_file_location("c", sys.argv[1]); c = importlib.util.module_from_spec(spec); spec.loader.exec_module(c)
a = argparse.Namespace(iface="wlp2s0", log_dir=sys.argv[2], max_bytes=10**6, keep=2, sys_root="/x", proc_root="/x", link_interval=10, signal_interval=300, no_journal=False)
if sys.argv[3] != "inherit": os.environ["PATH"] = sys.argv[3]
col = c.Collector(a)
t = threading.Thread(target=col.follow_journal); t.start()
time.sleep(float(sys.argv[4]))
col.stop.set()
if col.proc and col.proc.poll() is None: col.proc.terminate()
t.join(20)`;
    const go = (name, path, secs) => { const logs = join(root, name); const r = spawnSync(PY, ["-c", harness, join(dir, "lenovo-collector.py"), logs, path, String(secs)], { encoding: "utf8", env: noPyc }); assert.equal(r.status, 0, r.stderr); return readJsonl(join(logs, "lenovo-link.jsonl")).rows.filter((x) => x.k === "journal"); };
    const missing = go("missing", join(root, "nowhere"), 1);
    assert.equal(missing[0].state, "failed");
    assert.equal(missing[0].error, "journalctl missing");
    if (process.platform !== "win32") {
      const bin = join(root, "bin"); mkdirSync(bin);
      writeFileSync(join(bin, "journalctl"), "#!/bin/sh\nexec sleep 30\n"); chmodSync(join(bin, "journalctl"), 0o755);
      const path = `${bin}:/usr/bin:/bin`;
      assert.deepEqual(go("ok", path, 3).map((x) => x.state), ["started", "stopped"]);
      writeFileSync(join(bin, "journalctl"), "#!/bin/sh\necho 'Hint: insufficient permissions, no journal files were opened' >&2\nexec sleep 30\n");
      const denied = go("denied", path, 3);
      assert.equal(denied[0].state, "failed");
      assert.equal(denied[0].error, "no journal access");
      assert.ok(!denied.some((x) => x.state === "started"));
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("README: the tablet observer, the screen-off trial and the evidence rules are written down", () => {
  const r = read("README.md");
  for (const h of ["## Second observer: the Galaxy Tab A9", "## What counts as evidence"]) assert.ok(r.includes(h), h);
  assert.match(r, /screen-off overnight trial/i);
  assert.match(r, /no Tailscale grant|Tailscale grant/);
  assert.match(r, /UDP and TCP are each judged on their own/);
  assert.match(r, /extend the soak/i);
});
