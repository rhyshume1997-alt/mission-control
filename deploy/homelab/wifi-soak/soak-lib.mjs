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

// ---------- the DNS probe (a plain A query; any answer, including NXDOMAIN, proves the server is answering) ----------
export function buildQuery(name, id = Math.floor(Math.random() * 65536)) {
  const labels = name.replace(/\.$/, "").split(".");
  const parts = [Buffer.from([id >> 8, id & 255, 0x01, 0x00, 0, 1, 0, 0, 0, 0, 0, 0])];
  for (const l of labels) { if (!l || l.length > 63) throw new Error(`bad DNS name: ${name}`); parts.push(Buffer.from([l.length]), Buffer.from(l, "ascii")); }
  parts.push(Buffer.from([0, 0, 1, 0, 1]));
  return { id, packet: Buffer.concat(parts) };
}
// OK means a well-formed reply to THIS query with rcode NOERROR (0) or NXDOMAIN (3). SERVFAIL, REFUSED and the rest are failures:
// the resolver answered but could not do its job.
export function judgeReply(buf, id) {
  if (buf.length < 12) return { ok: false, err: "short reply" };
  if (((buf[0] << 8) | buf[1]) !== id) return { ok: false, err: "id mismatch" };
  if (!(buf[2] & 0x80)) return { ok: false, err: "not a reply" };
  const rcode = buf[3] & 15;
  return { ok: rcode === 0 || rcode === 3, rcode, ...(rcode === 0 || rcode === 3 ? {} : { err: `rcode ${rcode}` }) };
}
export function probeUdp({ host, port = 53, name, timeoutMs = 3000 }) {
  return new Promise((resolve) => {
    const started = Date.now(); const { id, packet } = buildQuery(name);
    const sock = createSocket(host.includes(":") ? "udp6" : "udp4");
    const done = (r) => { clearTimeout(timer); try { sock.close(); } catch { /* closed */ } resolve({ ...r, ms: Date.now() - started }); };
    const timer = setTimeout(() => done({ ok: false, err: "timeout" }), timeoutMs);
    sock.on("error", (e) => done({ ok: false, err: e.code || "error" }));
    sock.on("message", (m) => done(judgeReply(m, id)));
    sock.send(packet, port, host, (e) => { if (e) done({ ok: false, err: e.code || "send" }); });
  });
}
export function probeTcp({ host, port = 53, name, timeoutMs = 3000 }) {
  return new Promise((resolve) => {
    const started = Date.now(); const { id, packet } = buildQuery(name);
    const sock = connect({ host, port }); let acc = Buffer.alloc(0);
    const done = (r) => { clearTimeout(timer); sock.destroy(); resolve({ ...r, ms: Date.now() - started }); };
    const timer = setTimeout(() => done({ ok: false, err: "timeout" }), timeoutMs);
    sock.on("error", (e) => done({ ok: false, err: e.code || "error" }));
    sock.on("connect", () => { const len = Buffer.alloc(2); len.writeUInt16BE(packet.length); sock.write(Buffer.concat([len, packet])); });
    sock.on("data", (d) => { acc = Buffer.concat([acc, d]); if (acc.length >= 2 && acc.length >= 2 + acc.readUInt16BE(0)) done(judgeReply(acc.subarray(2, 2 + acc.readUInt16BE(0)), id)); });
    sock.on("close", () => done({ ok: false, err: "closed" }));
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
// input: { pc: rows, lenovo: rows, maintenance: merged intervals, start: ms, now: ms, options }
export function summarise({ pc, lenovo, maintenance = [], start, now, options = {} }) {
  const o = { ...DEFAULTS, ...options };
  const DAY = 86400000;
  const dnsGap = o.dnsGapLimitS * 1000, linkGap = o.linkGapLimitS * 1000;
  const dns = pc.filter((r) => r.k === "dns");
  const link = lenovo.filter((r) => r.k === "link");
  const dnsObs = observedIntervals(dns.map((r) => r.t), dnsGap);
  const linkObs = observedIntervals(link.map((r) => r.t), linkGap);
  const windowEnd = Math.min(now, start + o.days * DAY);

  // DNS outages per protocol, each with the part covered by planned maintenance taken off
  const outages = [];
  for (const proto of [...new Set(dns.map((r) => r.proto))]) {
    for (const x of findOutages(dns.filter((r) => r.proto === proto), dnsGap)) {
      const plannedS = overlapMs(x.s, x.e, maintenance) / 1000;
      outages.push({ ...x, proto, plannedS, unplannedS: Math.max(0, x.durationS - plannedS) });
    }
  }
  // association losses, clustered into episodes
  const lossEv = [];
  for (const r of lenovo) {
    if (r.k === "wifi_event" && (r.event === "disconnected" || r.event === "carrier_lost")) lossEv.push({ t: r.t, reason: r.reason ?? null, reasonText: r.reason_text || "", local: r.locally_generated ?? null, src: r.src, event: r.event });
  }
  let prevLink = null;
  for (const r of link) {
    if (prevLink && prevLink.carrier === 1 && r.carrier === 0 && r.t - prevLink.t <= linkGap && !lossEv.some((l) => Math.abs(l.t - r.t) <= o.clusterS * 1000)) lossEv.push({ t: r.t, reason: null, reasonText: "", local: null, src: "sample", event: "carrier_0" });
    prevLink = r;
  }
  lossEv.sort((a, b) => a.t - b.t);
  // Recovery is a reported reconnect. A carrier-1 sample counts only for an episode that was itself seen as carrier 0 in the samples,
  // because the carrier file can stay at 1 through a short supplicant disconnect.
  const reconnects = lenovo.filter((r) => r.k === "wifi_event" && (r.event === "connected" || r.event === "carrier_gained")).map((r) => r.t);
  const carrierUp = lenovo.filter((r) => r.k === "link" && r.carrier === 1).map((r) => r.t);
  const episodes = [];
  for (const l of lossEv) {
    const last = episodes[episodes.length - 1];
    if (last && l.t - last.lastT <= o.clusterS * 1000) { last.lastT = l.t; last.events.push(l); continue; }
    episodes.push({ t: l.t, lastT: l.t, events: [l] });
  }
  for (const ep of episodes) {
    const back = (ep.events.some((e) => e.src === "sample") ? [...reconnects, ...carrierUp].sort((a, b) => a - b) : reconnects).find((t) => t > ep.lastT);
    ep.recoveredAt = back ?? null; ep.durationS = back ? (back - ep.t) / 1000 : null;
    ep.planned = inside(ep.t, maintenance);
    ep.reasons = [...new Set(ep.events.filter((e) => e.reason !== null).map((e) => `${e.reason} (${e.reasonText})`))];
    ep.locallyGenerated = ep.events.some((e) => e.local === true);
  }
  // restarts of the collector or the host we were not told about
  const starts = lenovo.filter((r) => r.k === "collector_start");
  const restarts = [];
  starts.forEach((r, i) => { if (i > 0 && r.boot_id && starts[i - 1].boot_id && r.boot_id !== starts[i - 1].boot_id) restarts.push({ t: r.t, planned: inside(r.t, maintenance) || inside(starts[i - 1].t, maintenance) }); });

  // per 24-hour block
  const days = [];
  for (let i = 0; i < o.days; i++) {
    const ds = start + i * DAY, de = ds + DAY;
    if (ds >= now) break;
    const end = Math.min(de, now), complete = de <= now;
    const maint = clip(maintenance, ds, end), denom = (end - ds) - total(maint);
    const cov = (obs) => (denom <= 0 ? 1 : total(subtract(clip(obs, ds, end), maint)) / denom);
    const unobs = (obs) => subtract(subtract([[ds, end]], clip(obs, ds, end)), maint);
    const dRows = dns.filter((r) => r.t >= ds && r.t < end);
    const pct = (p) => { const x = dRows.filter((r) => r.proto === p); return x.length ? Math.round((1000 * x.filter((r) => r.ok).length) / x.length) / 10 : null; };
    const sig = lenovo.filter((r) => r.k === "signal" && r.t >= ds && r.t < end);
    const levels = sig.map((r) => r.level).filter((v) => typeof v === "number");
    const missed = sig.map((r) => r.missed).filter((v) => typeof v === "number");
    days.push({
      day: i + 1, start: new Date(ds).toISOString(), complete,
      dnsSamples: dRows.length, udpOkPct: pct("udp"), tcpOkPct: pct("tcp"),
      dnsCoverage: cov(dnsObs), linkCoverage: cov(linkObs), maintenanceS: total(maint) / 1000,
      dnsUnobservedGaps: unobs(dnsObs).filter(([s, e]) => e - s >= o.reportGapS * 1000).map(([s, e]) => ({ from: new Date(s).toISOString(), seconds: (e - s) / 1000 })),
      linkUnobservedGaps: unobs(linkObs).filter(([s, e]) => e - s >= o.reportGapS * 1000).map(([s, e]) => ({ from: new Date(s).toISOString(), seconds: (e - s) / 1000 })),
      associationLosses: episodes.filter((x) => x.t >= ds && x.t < end).length,
      unexplainedAssociationLosses: episodes.filter((x) => x.t >= ds && x.t < end && !x.planned).length,
      longestUnplannedOutageS: Math.max(0, ...outages.filter((x) => x.s >= ds && x.s < end).map((x) => x.unplannedS)),
      signalDbm: levels.length ? { min: Math.min(...levels), max: Math.max(...levels) } : null,
      missedBeaconsMax: missed.length ? Math.max(...missed) : null,
    });
  }

  const violations = [];
  for (const x of outages) if (x.unplannedS > o.outageLimitS) violations.push(`DNS (${x.proto}) interruption of ${x.unplannedS.toFixed(0)} s from ${new Date(x.s).toISOString()}${x.resolved ? "" : " (not seen to recover)"}`);
  for (const ep of episodes) if (!ep.planned && ep.t < windowEnd) violations.push(`unexplained association loss at ${new Date(ep.t).toISOString()}, reason ${ep.reasons.join(", ") || "not captured"}`);
  const completeDays = days.filter((d) => d.complete).length;
  const shortCoverage = days.filter((d) => d.complete && (d.dnsCoverage < o.minCoverage || d.linkCoverage < o.minCoverage)).map((d) => d.day);
  let verdict, reason;
  if (violations.length) { verdict = "FAIL"; reason = "an observed failure"; }
  else if (completeDays < o.days) { verdict = "NOT PROVEN"; reason = `only ${completeDays} of ${o.days} full days have passed`; }
  else if (shortCoverage.length) { verdict = "NOT PROVEN"; reason = `monitoring covered less than ${Math.round(o.minCoverage * 100)}% of day ${shortCoverage.join(", ")}; unobserved time is not success`; }
  else { verdict = "PASS"; reason = `${o.days} consecutive days observed with no unexplained association loss and no unplanned DNS interruption over ${o.outageLimitS} s`; }
  return { options: o, start: new Date(start).toISOString(), now: new Date(now).toISOString(), verdict, reason, violations, days, outages, episodes, restarts, maintenanceS: total(clip(maintenance, start, windowEnd)) / 1000, counts: { dns: dns.length, link: link.length } };
}

export function formatSummary(s) {
  const L = [];
  L.push(`Wi-Fi soak summary (times are UTC, days are 24-hour blocks from the start time)`);
  L.push(`Start ${s.start}   Now ${s.now}`);
  L.push(`RESULT: ${s.verdict} - ${s.reason}`);
  if (s.violations.length) { L.push("", "Observed failures:"); for (const v of s.violations) L.push(`  - ${v}`); }
  L.push("", "Day  Start (UTC)            DNS ok udp/tcp   DNS seen  Link seen  Losses(unexpl)  Longest outage  Signal dBm   Missed beacons");
  for (const d of s.days) {
    const p = (v) => (v === null ? "  -  " : `${v.toFixed(1)}%`.padStart(5));
    const cells = [String(d.day).padStart(3) + (d.complete ? " " : "*"), d.start.slice(0, 19) + "Z", `${p(d.udpOkPct)}/${p(d.tcpOkPct)}`.padEnd(13), `${(d.dnsCoverage * 100).toFixed(1)}%`.padStart(8), `${(d.linkCoverage * 100).toFixed(1)}%`.padStart(9), `${d.associationLosses}(${d.unexplainedAssociationLosses})`.padStart(14), `${d.longestUnplannedOutageS.toFixed(0)} s`.padStart(14), (d.signalDbm ? `${d.signalDbm.min}..${d.signalDbm.max}` : "-").padStart(11), String(d.missedBeaconsMax ?? "-").padStart(15)];
    L.push(cells.join("  "));
  }
  if (s.days.some((d) => !d.complete)) L.push("  * day still in progress");
  const gaps = s.days.flatMap((d) => [...d.dnsUnobservedGaps.map((g) => ({ ...g, who: "PC DNS probe" })), ...d.linkUnobservedGaps.map((g) => ({ ...g, who: "Lenovo link monitor" }))]);
  L.push("", gaps.length ? "UNOBSERVED stretches of 5 minutes or more (not planned maintenance). Nothing is known about these periods:" : "No unobserved stretches of 5 minutes or more outside planned maintenance.");
  for (const g of gaps) L.push(`  ${g.from.slice(0, 19)}Z  ${(g.seconds / 60).toFixed(1)} min  ${g.who}`);
  if (s.outages.length) { L.push("", "DNS interruptions seen (first failed probe to first good probe):"); for (const x of s.outages) L.push(`  ${new Date(x.s).toISOString().slice(0, 19)}Z  ${x.proto}  ${x.durationS.toFixed(0)} s${x.plannedS ? ` (${x.plannedS.toFixed(0)} s planned)` : ""}${x.resolved ? "" : "  not seen to recover"}`); }
  if (s.episodes.length) { L.push("", "Association losses:"); for (const e of s.episodes) L.push(`  ${new Date(e.t).toISOString().slice(0, 19)}Z  ${e.planned ? "PLANNED" : "UNEXPLAINED"}  ${e.durationS === null ? "no recovery seen" : `${e.durationS.toFixed(0)} s`}  reason ${e.reasons.join(", ") || "not captured"}${e.locallyGenerated ? "  (started by this host)" : ""}`); }
  if (s.restarts.length) { L.push("", "Lenovo restarts seen by the collector:"); for (const r of s.restarts) L.push(`  ${new Date(r.t).toISOString().slice(0, 19)}Z  ${r.planned ? "planned" : "UNPLANNED"}`); }
  L.push("", `Planned maintenance excluded: ${(s.maintenanceS / 60).toFixed(1)} min. Samples read: ${s.counts.dns} DNS, ${s.counts.link} link.`);
  return L.join("\n");
}
