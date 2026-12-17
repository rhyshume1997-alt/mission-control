// Shared code for the Wi-Fi soak monitor: append-only JSON lines with bounded rotation, a minimal DNS probe, and the
// summary/acceptance calculation. Pure Node standard library, no dependencies. Nothing here changes any system: it only
// appends to its own log files and reads log files and one maintenance file.
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { createSocket } from "node:dgram";
import { connect } from "node:net";
import { basename, dirname, join } from "node:path";

export const DEFAULTS = {
  dnsIntervalS: 15, // PC probe cadence
  linkIntervalS: 10, // Lenovo carrier cadence
  dnsGapLimitS: 45, // more than 3 missed probes in a row and the time between is UNOBSERVED
  linkGapLimitS: 30, // more than 3 missed carrier samples in a row
  outageLimitS: 60, // an unplanned DNS interruption must not exceed this
  minCoverage: 0.95, // a day counts as covered only if at least this share of it was actually observed
  reportGapS: 300, // unobserved stretches at least this long are listed one by one
  days: 7,
  clusterS: 30, // loss events this close together are one episode
};

// ---------- append-only JSON lines with bounded rotation ----------
// Rotation: when the next line would take the file past maxBytes, file.(keep) is deleted, file.(n) becomes file.(n+1), and the
// live file becomes file.1. Total disk use is therefore at most about maxBytes * (keep + 1). Old data is never edited.
export function appendJsonl(path, obj, { maxBytes = 8 * 1024 * 1024, keep = 5 } = {}) {
  const line = JSON.stringify(obj) + "\n";
  mkdirSync(dirname(path), { recursive: true });
  let size = 0;
  try { size = statSync(path).size; } catch { /* new file */ }
  if (size > 0 && size + Buffer.byteLength(line) > maxBytes) rotate(path, keep);
  appendFileSync(path, line, { mode: 0o600 });
}
export function rotate(path, keep) {
  rmSync(`${path}.${keep}`, { force: true });
  for (let i = keep - 1; i >= 1; i--) if (existsSync(`${path}.${i}`)) renameSync(`${path}.${i}`, `${path}.${i + 1}`);
  renameSync(path, `${path}.1`);
}
// Every line of the live file and its rotated copies, oldest file first. A line that is not valid JSON (for example a write
// cut short by a power loss) is skipped and counted, never guessed at.
export function readJsonl(path) {
  const dir = dirname(path), base = basename(path);
  const files = existsSync(dir) ? readdirSync(dir).filter((f) => f === base || new RegExp(`^${base.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\.\\d+$`).test(f)) : [];
  const rank = (f) => (f === base ? 0 : Number(f.slice(base.length + 1)));
  files.sort((a, b) => rank(b) - rank(a));
  const rows = []; let bad = 0;
  for (const f of files) for (const l of readFileSync(join(dir, f), "utf8").split("\n")) {
    if (!l.trim()) continue;
    try { const o = JSON.parse(l); const t = Date.parse(o.ts); if (Number.isFinite(t)) rows.push({ ...o, t }); else bad++; } catch { bad++; }
  }
  rows.sort((a, b) => a.t - b.t);
  return { rows, bad };
}

// ---------- the DNS probe ----------
// A plain A query for a known name. A probe counts as a SUCCESS only if the reply came from the address and port that was asked,
// is a complete reply to THIS query (same id, same single question: name, type A, class IN), is not truncated, has rcode NOERROR
// and carries at least one well-formed A record. NXDOMAIN, SERVFAIL, REFUSED and an empty answer mean the resolver is
// responding but is not resolving a name that should resolve: logged with responsive:true and ok:false, and a failure for acceptance.
export function buildQuery(name, id = Math.floor(Math.random() * 65536)) {
  const labels = name.replace(/\.$/, "").split(".");
  const parts = [Buffer.from([id >> 8, id & 255, 0x01, 0x00, 0, 1, 0, 0, 0, 0, 0, 0])];
  for (const l of labels) { if (!l || l.length > 63) throw new Error(`bad DNS name: ${name}`); parts.push(Buffer.from([l.length]), Buffer.from(l, "ascii")); }
  parts.push(Buffer.from([0, 0, 1, 0, 1]));
  return { id, packet: Buffer.concat(parts) };
}
function skipName(buf, off) { // offset just after a (possibly compressed) name, or -1 if it is malformed
  for (let n = 0; n < 128; n++) {
    if (off >= buf.length) return -1;
    const l = buf[off];
    if (l === 0) return off + 1;
    if ((l & 0xc0) === 0xc0) return off + 2 <= buf.length ? off + 2 : -1;
    if (l & 0xc0) return -1;
    off += 1 + l;
  }
  return -1;
}
export function judgeReply(buf, id, name) {
  const bad = (err) => ({ ok: false, responsive: false, err });
  if (buf.length < 12) return bad("short reply");
  if (((buf[0] << 8) | buf[1]) !== id) return bad("id mismatch");
  if (!(buf[2] & 0x80)) return bad("not a reply");
  if (buf[2] & 0x78) return bad("not a standard query reply");
  if (buf[2] & 0x02) return bad("truncated");
  if (buf.readUInt16BE(4) !== 1) return bad("bad question count");
  // the echoed question must be exactly ours
  let off = 12; const labels = [];
  for (;;) {
    if (off >= buf.length) return bad("malformed question");
    const l = buf[off++];
    if (l === 0) break;
    if (l & 0xc0 || off + l > buf.length) return bad("malformed question");
    labels.push(buf.toString("ascii", off, off + l).toLowerCase()); off += l;
  }
  if (off + 4 > buf.length) return bad("malformed question");
  if (labels.join(".") !== name.replace(/\.$/, "").toLowerCase() || buf.readUInt16BE(off) !== 1 || buf.readUInt16BE(off + 2) !== 1) return bad("question mismatch");
  off += 4;
  const rcode = buf[3] & 15;
  if (rcode === 3) return { ok: false, responsive: true, rcode, err: "nxdomain" };
  if (rcode !== 0) return { ok: false, responsive: true, rcode, err: `rcode ${rcode}` };
  const an = buf.readUInt16BE(6);
  for (let i = 0; i < an; i++) {
    off = skipName(buf, off);
    if (off < 0 || off + 10 > buf.length) return bad("malformed answer");
    const type = buf.readUInt16BE(off), cls = buf.readUInt16BE(off + 2), rdlen = buf.readUInt16BE(off + 8);
    if (off + 10 + rdlen > buf.length) return bad("malformed answer");
    if (type === 1 && cls === 1 && rdlen === 4) return { ok: true, responsive: true, rcode: 0 };
    off += 10 + rdlen;
  }
  return { ok: false, responsive: true, rcode: 0, err: "no A answer" };
}
export function probeUdp({ host, port = 53, name, timeoutMs = 3000 }) {
  return new Promise((resolve) => {
    const started = Date.now(); const { id, packet } = buildQuery(name); let wrongSource = false;
    const sock = createSocket(host.includes(":") ? "udp6" : "udp4");
    const done = (r) => { clearTimeout(timer); try { sock.close(); } catch { /* closed */ } resolve({ ...r, ms: Date.now() - started }); };
    const timer = setTimeout(() => done({ ok: false, responsive: false, err: wrongSource ? "wrong source" : "timeout" }), timeoutMs);
    sock.on("error", (e) => done({ ok: false, responsive: false, err: e.code || "error" }));
    sock.on("message", (m, from) => { if (from.address !== host || from.port !== port) { wrongSource = true; return; } done(judgeReply(m, id, name)); });
    sock.send(packet, port, host, (e) => { if (e) done({ ok: false, responsive: false, err: e.code || "send" }); });
  });
}
export function probeTcp({ host, port = 53, name, timeoutMs = 3000 }) {
  return new Promise((resolve) => {
    const started = Date.now(); const { id, packet } = buildQuery(name);
    const sock = connect({ host, port }); let acc = Buffer.alloc(0);
    const done = (r) => { clearTimeout(timer); sock.destroy(); resolve({ ...r, ms: Date.now() - started }); };
    const timer = setTimeout(() => done({ ok: false, responsive: false, err: "timeout" }), timeoutMs);
    sock.on("error", (e) => done({ ok: false, responsive: false, err: e.code || "error" }));
    sock.on("connect", () => { const len = Buffer.alloc(2); len.writeUInt16BE(packet.length); sock.write(Buffer.concat([len, packet])); });
    sock.on("data", (d) => { acc = Buffer.concat([acc, d]); if (acc.length >= 2 && acc.length >= 2 + acc.readUInt16BE(0)) done(judgeReply(acc.subarray(2, 2 + acc.readUInt16BE(0)), id, name)); });
    sock.on("close", () => done({ ok: false, responsive: false, err: "closed" }));
  });
}

// ---------- maintenance windows ----------
// One window per line: START END [note], both ISO 8601 with a zone (Z is best). Blank lines and lines starting with # are ignored.
export function parseMaintenance(text) {
  const out = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const l = raw.trim(); if (!l || l.startsWith("#")) return;
    const m = l.match(/^(\S+)\s+(\S+)(?:\s+(.*))?$/);
    const s = m && Date.parse(m[1]), e = m && Date.parse(m[2]);
    if (!m || !Number.isFinite(s) || !Number.isFinite(e) || e <= s) throw new Error(`maintenance line ${i + 1} is not "START END note" with END after START: ${l}`);
    out.push({ s, e, note: m[3] || "" });
  });
  return merge(out.map((w) => [w.s, w.e]));
}

// ---------- interval helpers (all in epoch milliseconds, half-open) ----------
function merge(iv) {
  const a = iv.filter(([s, e]) => e > s).sort((x, y) => x[0] - y[0]); const out = [];
  for (const [s, e] of a) { const last = out[out.length - 1]; if (last && s <= last[1]) last[1] = Math.max(last[1], e); else out.push([s, e]); }
  return out;
}
const clip = (iv, lo, hi) => iv.map(([s, e]) => [Math.max(s, lo), Math.min(e, hi)]).filter(([s, e]) => e > s);
const total = (iv) => iv.reduce((n, [s, e]) => n + (e - s), 0);
function subtract(a, b) { // a minus b, both merged
  const out = [];
  for (let [s, e] of a) { for (const [bs, be] of b) { if (be <= s || bs >= e) continue; if (bs > s) out.push([s, bs]); s = Math.max(s, be); if (s >= e) break; } if (s < e) out.push([s, e]); }
  return out;
}
const overlapMs = (s, e, iv) => total(clip(iv, s, e));
const inside = (t, iv) => iv.some(([s, e]) => t >= s && t < e);

// Observed time: the span between two consecutive samples counts only if they are no further apart than the gap limit.
// Everything else (before the first sample, after the last, and every longer stretch between samples) is UNOBSERVED.
export function observedIntervals(times, limitMs) {
  const t = [...new Set(times)].sort((a, b) => a - b); const iv = [];
  for (let i = 1; i < t.length; i++) if (t[i] - t[i - 1] <= limitMs) iv.push([t[i - 1], t[i]]);
  return merge(iv);
}

// Outages for one protocol: from the FIRST FAILED probe to the FIRST SUCCESSFUL probe after it. A run of failures cut off by
// an unobserved gap (or by the end of the data) is returned as unresolved, measured first failure to last failure.
export function findOutages(samples, gapLimitMs) {
  const out = []; let cur = null; let prev = null;
  const close = (end, resolved) => { out.push({ s: cur.s, e: end, resolved, durationS: (end - cur.s) / 1000, afterResume: cur.resume }); cur = null; };
  for (const x of samples) {
    if (cur && prev !== null && x.t - prev > gapLimitMs) close(cur.last, false);
    if (!x.ok) { if (!cur) cur = { s: x.t, last: x.t, resume: !!x.post_resume }; else cur.last = x.t; }
    else if (cur) close(x.t, true);
    prev = x.t;
  }
  if (cur) close(cur.last, false);
  return out;
}

// ---------- the calculation ----------
// Iterative min/max: Math.min(...bigArray) overflows the stack at around a hundred thousand records.
export const minOf = (a, init = Infinity) => { let m = init; for (const v of a) if (v < m) m = v; return m; };
export const maxOf = (a, init = -Infinity) => { let m = init; for (const v of a) if (v > m) m = v; return m; };
function intersect(a, b) { // both merged and sorted
  const out = []; let i = 0, j = 0;
  while (i < a.length && j < b.length) {
    const s = Math.max(a[i][0], b[j][0]), e = Math.min(a[i][1], b[j][1]);
    if (e > s) out.push([s, e]);
    if (a[i][1] < b[j][1]) i++; else j++;
  }
  return out;
}
const median = (sorted) => (sorted.length ? sorted[Math.floor(sorted.length / 2)] : null);

// input: { pc: rows, lenovo: rows, maintenance: merged intervals, start: ms, now: ms, options }
// pc rows may come from several devices (a "device" field, "pc" when missing). Each device and protocol is judged on its own: a failure
// seen by any device counts, and one device's good probes never cancel another's failure. Only COVERAGE is pooled, per protocol, across
// the counted devices (options.devices, default every device found).
export function summarise({ pc, lenovo, maintenance = [], start, now, options = {} }) {
  const o = { requiredProtos: ["udp", "tcp"], minObservedS: 16 * 3600, devices: null, ...DEFAULTS, ...options };
  const DAY = 86400000;
  const dnsGap = o.dnsGapLimitS * 1000, linkGap = o.linkGapLimitS * 1000;
  const windowEnd = Math.min(now, start + o.days * DAY);

  // ---- DNS, grouped by device and protocol
  const groups = new Map(); // "device\0proto" -> samples
  const deviceInfo = new Map();
  for (const r of pc) {
    const device = r.device || "pc";
    if (r.k === "probe_start") deviceInfo.set(device, { platform: r.platform || null, intervalS: r.interval_s ?? null });
    if (r.k !== "dns") continue;
    const key = `${device}\0${r.proto}`;
    if (!groups.has(key)) groups.set(key, { device, proto: r.proto, rows: [] });
    groups.get(key).rows.push(r);
    if (!deviceInfo.has(device)) deviceInfo.set(device, { platform: null, intervalS: null });
  }
  const devices = [...deviceInfo.keys()].sort();
  const counted = o.devices ? devices.filter((d) => o.devices.includes(d)) : devices;
  const protosSeen = [...new Set([...groups.values()].map((g) => g.proto))];
  let dnsCount = 0;
  const obs = new Map(); // key -> observed intervals
  for (const [key, g] of groups) { g.rows.sort((a, b) => a.t - b.t); dnsCount += g.rows.length; obs.set(key, observedIntervals(g.rows.map((r) => r.t), dnsGap)); }
  const unionFor = (proto) => merge(counted.flatMap((d) => obs.get(`${d}\0${proto}`) || []));
  const unionByProto = Object.fromEntries(o.requiredProtos.map((p) => [p, unionFor(p)]));
  const deviceAny = (d) => merge(protosSeen.flatMap((p) => { const g = groups.get(`${d}\0${p}`); return g ? observedIntervals(g.rows.map((r) => r.t), dnsGap) : []; }));
  const deviceObsAny = Object.fromEntries(devices.map((d) => [d, deviceAny(d)]));
  const unionAny = merge(counted.flatMap((d) => deviceObsAny[d]));

  // ---- DNS outages, from every device (counted or not), clipped to the reporting window
  const outages = [], after = { outages: [], episodes: [] };
  for (const g of groups.values()) {
    for (const x of findOutages(g.rows, dnsGap)) {
      if (x.s >= windowEnd) { after.outages.push({ ...x, device: g.device, proto: g.proto }); continue; }
      if (x.e < start) continue;
      const s = Math.max(x.s, start), e = Math.min(x.e, windowEnd);
      const durationS = (e - s) / 1000, plannedS = overlapMs(s, e, maintenance) / 1000;
      outages.push({ ...x, s, e, device: g.device, proto: g.proto, fullDurationS: x.durationS, clipped: s !== x.s || e !== x.e, durationS, plannedS, unplannedS: Math.max(0, durationS - plannedS) });
    }
  }
  outages.sort((a, b) => a.s - b.s);

  // ---- Lenovo link: only a real carrier reading (0 or 1) is an observation. null/unreadable is UNOBSERVED.
  const link = lenovo.filter((r) => r.k === "link" && (r.carrier === 0 || r.carrier === 1)).sort((a, b) => a.t - b.t);
  const linkObs = observedIntervals(link.map((r) => r.t), linkGap);
  // ---- journal collection health: observed only from a "started" record until stopped/failed/restart, and only while the link monitor was alive
  const jr = lenovo.filter((r) => (r.k === "journal" || r.k === "collector_start" || r.k === "collector_stop")).sort((a, b) => a.t - b.t);
  const jiv = []; let open = null;
  for (const r of jr) {
    if (r.k === "journal" && r.state === "started") { if (open === null) open = r.t; }
    else if (open !== null) { jiv.push([open, r.t]); open = null; }
  }
  if (open !== null) jiv.push([open, Infinity]);
  const journalObs = intersect(merge(jiv), linkObs);
  const journalFailures = jr.filter((r) => r.k === "journal" && r.state === "failed");

  // ---- association losses, clustered into episodes
  const lossEv = [];
  for (const r of lenovo) {
    if (r.k === "wifi_event" && (r.event === "disconnected" || r.event === "carrier_lost")) lossEv.push({ t: r.t, reason: r.reason ?? null, reasonText: r.reason_text || "", local: r.locally_generated ?? null, src: r.src, event: r.event });
  }
  const evTimes = lossEv.map((l) => l.t).sort((a, b) => a - b);
  const nearEvent = (t) => { let lo = 0, hi = evTimes.length; while (lo < hi) { const m = (lo + hi) >> 1; if (evTimes[m] < t - o.clusterS * 1000) lo = m + 1; else hi = m; } return lo < evTimes.length && evTimes[lo] <= t + o.clusterS * 1000; };
  let prevV = null;
  for (const r of link) { // a carrier-0 reading that does not continue an earlier carrier-0 run starts a loss, even with no earlier carrier-1 reading
    const continues = prevV && prevV.carrier === 0 && r.t - prevV.t <= linkGap;
    if (r.carrier === 0 && !continues && !nearEvent(r.t)) lossEv.push({ t: r.t, reason: null, reasonText: "", local: null, src: "sample", event: "carrier_0" });
    prevV = r;
  }
  lossEv.sort((a, b) => a.t - b.t);
  const reconnects = lenovo.filter((r) => r.k === "wifi_event" && (r.event === "connected" || r.event === "carrier_gained")).map((r) => r.t).sort((a, b) => a - b);
  const carrierUp = link.filter((r) => r.carrier === 1).map((r) => r.t);
  const episodes = [];
  for (const l of lossEv) {
    const last = episodes[episodes.length - 1];
    if (last && l.t - last.lastT <= o.clusterS * 1000) { last.lastT = l.t; last.events.push(l); continue; }
    episodes.push({ t: l.t, lastT: l.t, events: [l] });
  }
  const firstAfter = (arr, t) => { let lo = 0, hi = arr.length; while (lo < hi) { const m = (lo + hi) >> 1; if (arr[m] <= t) lo = m + 1; else hi = m; } return lo < arr.length ? arr[lo] : null; };
  const counted_eps = [];
  for (const ep of episodes) {
    const viaSample = ep.events.some((e) => e.src === "sample");
    const back = Math.min(firstAfter(reconnects, ep.lastT) ?? Infinity, viaSample ? firstAfter(carrierUp, ep.lastT) ?? Infinity : Infinity);
    ep.recoveredAt = Number.isFinite(back) ? back : null; ep.durationS = ep.recoveredAt ? (ep.recoveredAt - ep.t) / 1000 : null;
    ep.reasons = [...new Set(ep.events.filter((e) => e.reason !== null).map((e) => `${e.reason} (${e.reasonText})`))];
    ep.locallyGenerated = ep.events.some((e) => e.local === true);
    if (ep.t >= windowEnd) { ep.planned = inside(ep.t, maintenance); after.episodes.push(ep); continue; }
    if (ep.t < start && (ep.recoveredAt === null || ep.recoveredAt > start)) { ep.crossedStart = true; ep.effT = start; } // still down when the window opened
    else if (ep.t < start) continue; // over before the window
    else ep.effT = ep.t;
    ep.planned = inside(ep.effT, maintenance);
    counted_eps.push(ep);
  }
  const starts = lenovo.filter((r) => r.k === "collector_start");
  const restarts = [];
  starts.forEach((r, i) => { if (i > 0 && r.boot_id && starts[i - 1].boot_id && r.boot_id !== starts[i - 1].boot_id && r.t >= start && r.t < windowEnd) restarts.push({ t: r.t, planned: inside(r.t, maintenance) || inside(starts[i - 1].t, maintenance) }); });

  // ---- sampling intervals actually achieved, per device and protocol
  const sampling = {};
  for (const g of groups.values()) {
    const diffs = []; for (let i = 1; i < g.rows.length; i++) diffs.push((g.rows[i].t - g.rows[i - 1].t) / 1000);
    diffs.sort((a, b) => a - b);
    (sampling[g.device] ||= {})[g.proto] = { samples: g.rows.length, medianIntervalS: median(diffs), p95IntervalS: diffs.length ? diffs[Math.floor(diffs.length * 0.95)] : null, longestIntervalS: diffs.length ? diffs[diffs.length - 1] : null, gapsOverLimit: diffs.filter((d) => d * 1000 > dnsGap).length };
  }

  // ---- per 24-hour block
  const days = [];
  const rowsByDay = (rows, ds, end) => rows.filter((r) => r.t >= ds && r.t < end);
  const dnsRows = [...groups.values()].flatMap((g) => g.rows);
  for (let i = 0; i < o.days; i++) {
    const ds = start + i * DAY, de = ds + DAY;
    if (ds >= now) break;
    const end = Math.min(de, now), complete = de <= now;
    const maint = clip(maintenance, ds, end), denomMs = (end - ds) - total(maint);
    // coverage = observed share of the NON-maintenance time. No time left to observe means NO coverage, never 100%.
    const cov = (iv) => { const seen = total(subtract(clip(iv, ds, end), maint)); return { ratio: denomMs <= 0 ? 0 : seen / denomMs, seenS: seen / 1000 }; };
    const unobs = (iv) => subtract(subtract([[ds, end]], clip(iv, ds, end)), maint).filter(([s, e]) => e - s >= o.reportGapS * 1000).map(([s, e]) => ({ from: new Date(s).toISOString(), seconds: (e - s) / 1000 }));
    const protoCov = Object.fromEntries(o.requiredProtos.map((p) => [p, cov(unionByProto[p])]));
    const devCov = Object.fromEntries(devices.map((d) => [d, Object.fromEntries(protosSeen.map((p) => { const g = groups.get(`${d}\0${p}`); return [p, g ? cov(obs.get(`${d}\0${p}`)).ratio : 0]; }))]));
    const lk = cov(linkObs), jn = cov(journalObs);
    const causes = [];
    const need = (label, c) => { if (c.ratio < o.minCoverage) causes.push(`${label} coverage ${(c.ratio * 100).toFixed(0)}%`); else if (c.seenS < o.minObservedS) causes.push(`${label} observed only ${(c.seenS / 3600).toFixed(1)} h`); };
    for (const p of o.requiredProtos) need(`${p.toUpperCase()} DNS`, protoCov[p]);
    need("Lenovo carrier", lk); need("journal", jn);
    const dRows = rowsByDay(dnsRows, ds, end);
    const pct = (p) => { const x = dRows.filter((r) => r.proto === p); return x.length ? Math.round((1000 * x.filter((r) => r.ok).length) / x.length) / 10 : null; };
    const sig = rowsByDay(lenovo.filter((r) => r.k === "signal"), ds, end);
    const levels = sig.map((r) => r.level).filter((v) => typeof v === "number");
    const missed = sig.map((r) => r.missed).filter((v) => typeof v === "number");
    const eps = counted_eps.filter((x) => x.effT >= ds && x.effT < end);
    days.push({
      day: i + 1, start: new Date(ds).toISOString(), complete, qualifies: complete && causes.length === 0, causes,
      dnsSamples: dRows.length, udpOkPct: pct("udp"), tcpOkPct: pct("tcp"),
      protoCoverage: Object.fromEntries(o.requiredProtos.map((p) => [p, protoCov[p].ratio])),
      dnsCoverage: minOf(o.requiredProtos.map((p) => protoCov[p].ratio)), deviceCoverage: devCov,
      linkCoverage: lk.ratio, journalCoverage: jn.ratio, linkObservedS: lk.seenS, maintenanceS: total(maint) / 1000,
      dnsUnobservedGaps: unobs(unionAny), linkUnobservedGaps: unobs(linkObs), journalUnobservedGaps: unobs(journalObs),
      deviceGaps: Object.fromEntries(devices.map((d) => [d, unobs(deviceObsAny[d])])),
      journalFailures: journalFailures.filter((r) => r.t >= ds && r.t < end).length,
      associationLosses: eps.length, unexplainedAssociationLosses: eps.filter((x) => !x.planned).length,
      longestUnplannedOutageS: maxOf(outages.filter((x) => x.s >= ds && x.s < end).map((x) => x.unplannedS), 0),
      signalDbm: levels.length ? { min: minOf(levels), max: maxOf(levels) } : null,
      missedBeaconsMax: missed.length ? maxOf(missed) : null,
    });
  }

  const violations = [];
  for (const x of outages) if (x.unplannedS > o.outageLimitS) violations.push(`DNS (${x.proto}, ${x.device}) interruption of ${x.unplannedS.toFixed(0)} s from ${new Date(x.s).toISOString()}${x.resolved ? "" : " (not seen to recover)"}`);
  for (const ep of counted_eps) if (!ep.planned) violations.push(`unexplained association loss at ${new Date(ep.effT).toISOString()}, reason ${ep.reasons.join(", ") || "not captured"}${ep.crossedStart ? " (already down when the window opened)" : ""}`);
  const completeDays = days.filter((d) => d.complete).length;
  const weak = days.filter((d) => d.complete && !d.qualifies);
  let verdict, reason;
  if (violations.length) { verdict = "FAIL"; reason = "an observed failure"; }
  else if (completeDays < o.days) { verdict = "NOT PROVEN"; reason = `only ${completeDays} of ${o.days} full days have passed`; }
  else if (weak.length) { verdict = "NOT PROVEN"; reason = `the evidence was too thin on day ${weak.map((d) => `${d.day} (${d.causes.join(", ")})`).join("; ")}; unobserved time is not success, so extend the soak until ${o.days} consecutive days are covered`; }
  else { verdict = "PASS"; reason = `${o.days} consecutive days observed (${o.requiredProtos.join(" and ").toUpperCase()} DNS, carrier and journal each at least ${Math.round(o.minCoverage * 100)}% of every day) with no unexplained association loss and no unplanned DNS interruption over ${o.outageLimitS} s`; }
  return {
    options: o, start: new Date(start).toISOString(), now: new Date(now).toISOString(), windowEnd: new Date(windowEnd).toISOString(), verdict, reason, violations, days, outages, episodes: counted_eps, restarts,
    devices: devices.map((d) => ({ device: d, platform: deviceInfo.get(d).platform, configuredIntervalS: deviceInfo.get(d).intervalS, counted: counted.includes(d) })), sampling,
    after: { outages: after.outages.length, episodes: after.episodes.length }, maintenanceS: total(clip(maintenance, start, windowEnd)) / 1000,
    counts: { dns: dnsCount, link: link.length, linkUnreadable: lenovo.filter((r) => r.k === "link").length - link.length, journalFailures: journalFailures.length },
  };
}

export function formatSummary(s) {
  const L = [];
  L.push(`Wi-Fi soak summary (times are UTC, days are 24-hour blocks from the start time)`);
  L.push(`Start ${s.start}   Window ends ${s.windowEnd}   Now ${s.now}`);
  L.push(`RESULT: ${s.verdict} - ${s.reason}`);
  if (s.violations.length) { L.push("", "Observed failures:"); for (const v of s.violations) L.push(`  - ${v}`); }
  L.push("", "Day  Start (UTC)           DNS ok udp/tcp  UDP seen  TCP seen  Carrier  Journal  Losses(unexpl)  Longest outage  Signal dBm  Missed beacons  Counts");
  for (const d of s.days) {
    const p = (v) => (v === null ? "  -  " : `${v.toFixed(1)}%`.padStart(5));
    const c = (v) => `${(v * 100).toFixed(1)}%`.padStart(8);
    const cells = [String(d.day).padStart(3) + (d.complete ? " " : "*"), d.start.slice(0, 19) + "Z", `${p(d.udpOkPct)}/${p(d.tcpOkPct)}`.padEnd(13), c(d.protoCoverage.udp ?? 0), c(d.protoCoverage.tcp ?? 0), c(d.linkCoverage), c(d.journalCoverage), `${d.associationLosses}(${d.unexplainedAssociationLosses})`.padStart(14), `${d.longestUnplannedOutageS.toFixed(0)} s`.padStart(14), (d.signalDbm ? `${d.signalDbm.min}..${d.signalDbm.max}` : "-").padStart(10), String(d.missedBeaconsMax ?? "-").padStart(14), d.complete ? (d.qualifies ? "covered" : "THIN") : "open"];
    L.push(cells.join("  "));
  }
  if (s.days.some((d) => !d.complete)) L.push("  * day still in progress");
  for (const d of s.days.filter((x) => x.complete && !x.qualifies)) L.push(`  Day ${d.day} does not count as covered: ${d.causes.join("; ")}`);
  if (s.devices.length) {
    L.push("", "DNS observers (each is judged on its own; a failure on any one counts):");
    for (const dv of s.devices) {
      const sm = s.sampling[dv.device] || {};
      const per = Object.entries(sm).map(([p, v]) => `${p} ${v.samples} samples, median ${v.medianIntervalS ?? "-"} s, longest ${v.longestIntervalS ?? "-"} s, ${v.gapsOverLimit} gaps`).join("; ");
      const cov = s.days.map((d) => Object.values(d.deviceCoverage[dv.device] || {}).reduce((m, v) => Math.min(m, v), 1)).map((v) => `${(v * 100).toFixed(0)}%`).join(" ");
      L.push(`  ${dv.device}${dv.platform ? ` (${dv.platform})` : ""}${dv.counted ? "" : "  NOT COUNTED toward coverage"}: ${per || "no samples"}`);
      L.push(`      worst-protocol coverage by day: ${cov}`);
    }
  }
  const gaps = s.days.flatMap((d) => [
    ...Object.entries(d.deviceGaps).flatMap(([dev, gs]) => gs.map((g) => ({ ...g, who: `${dev} probe${/android/i.test(s.devices.find((x) => x.device === dev)?.platform || "") ? " (Android: sleep/Doze, app stopped or no network - cannot tell which)" : ""}` }))),
    ...d.linkUnobservedGaps.map((g) => ({ ...g, who: "Lenovo carrier monitor" })), ...d.journalUnobservedGaps.map((g) => ({ ...g, who: "Lenovo journal capture" }))]);
  L.push("", gaps.length ? "UNOBSERVED stretches of 5 minutes or more (not planned maintenance). Nothing is known about these periods:" : "No unobserved stretches of 5 minutes or more outside planned maintenance.");
  for (const g of gaps) L.push(`  ${g.from.slice(0, 19)}Z  ${(g.seconds / 60).toFixed(1)} min  ${g.who}`);
  if (s.counts.linkUnreadable || s.counts.journalFailures) L.push("", `Evidence problems: ${s.counts.linkUnreadable} carrier readings were unreadable (counted as unobserved); the journal follower failed ${s.counts.journalFailures} time(s).`);
  if (s.outages.length) { L.push("", "DNS interruptions seen (first failed probe to first good probe, clipped to the window):"); for (const x of s.outages) L.push(`  ${new Date(x.s).toISOString().slice(0, 19)}Z  ${x.device}/${x.proto}  ${x.durationS.toFixed(0)} s${x.plannedS ? ` (${x.plannedS.toFixed(0)} s planned)` : ""}${x.resolved ? "" : "  not seen to recover"}${x.clipped ? "  (clipped at a window edge)" : ""}`); }
  if (s.episodes.length) { L.push("", "Association losses:"); for (const e of s.episodes) L.push(`  ${new Date(e.effT).toISOString().slice(0, 19)}Z  ${e.planned ? "PLANNED" : "UNEXPLAINED"}  ${e.durationS === null ? "no recovery seen" : `${e.durationS.toFixed(0)} s`}  reason ${e.reasons.join(", ") || "not captured"}${e.locallyGenerated ? "  (started by this host)" : ""}`); }
  if (s.restarts.length) { L.push("", "Lenovo restarts seen by the collector:"); for (const r of s.restarts) L.push(`  ${new Date(r.t).toISOString().slice(0, 19)}Z  ${r.planned ? "planned" : "UNPLANNED"}`); }
  if (s.after.outages || s.after.episodes) L.push("", `After the window (not counted here): ${s.after.outages} DNS interruption(s), ${s.after.episodes} association loss(es).`);
  L.push("", `Planned maintenance excluded: ${(s.maintenanceS / 60).toFixed(1)} min. Samples read: ${s.counts.dns} DNS, ${s.counts.link} valid carrier.`);
  return L.join("\n");
}
