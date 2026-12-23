// FIXTURES, NOT LIVE DATA: fixtures/windows-security-reading.json is the report collectors/windows_security.py builds
// from the shape recorded on the desktop (the Python suite checks it still does); the variations below are hand-made.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { MAX_SECURITY_BYTES, SECURITY_EVENTS, decodeProductState, freshFor, parseSecurityReading, sysWindowsSecurity, tally, type SecurityReading } from "./windows-security.ts";

const fixture = JSON.parse(readFileSync(new URL("./fixtures/windows-security-reading.json", import.meta.url), "utf8")) as { receivedAt: string; report: any };
const RECEIVED = Date.parse(fixture.receivedAt);
const OBSERVED = Date.parse(fixture.report.observedAt);
const fresh = () => structuredClone(fixture.report);
function withRows(report: any) {
  report.counts = tally(report.events);
  return report;
}
const parse = (report: unknown) => parseSecurityReading(report, RECEIVED);
const ok = (report: unknown): SecurityReading => {
  const result = parse(report);
  assert.ok(result.ok, result.ok ? "" : result.error);
  return result.value;
};
const refused = (report: unknown, why: RegExp) => {
  const result = parse(report);
  assert.equal(result.ok, false, "should be refused");
  if (!result.ok) assert.match(result.error, why);
};

it("accepts the collector's report of the recorded desktop reading and keeps every fact", () => {
  const r = ok(fresh());
  assert.equal(r.state, "ok");
  assert.equal(r.defender?.runningMode, "passive");
  assert.equal(r.defender?.realTimeProtection, false);
  assert.equal(r.defender?.lastQuickScanAt, null);
  assert.deepEqual(r.products?.antivirus, ["Windows Defender", "Norton 360 for Gamers"]);
  assert.deepEqual(r.firewall?.profiles.map((p) => [p.name, p.enabled, p.active]), [["domain", true, false], ["private", true, true], ["public", true, true]]);
  assert.deepEqual(r.counts, { counted: 7, partial: 0, disabled: 0, needsAdmin: 6, unavailable: 0, seen: 1 });
  assert.deepEqual(r.events.map((e) => [e.log, e.id]), SECURITY_EVENTS.map((e) => [e.log, e.id]));
});

it("refuses counts that disagree with the rows, and rows that are not the fixed set", () => {
  refused({ ...fresh(), counts: { ...fresh().counts, seen: 0 } }, /seen count does not match/);
  refused({ ...fresh(), counts: { ...fresh().counts, needsAdmin: 0, counted: 13 } }, /count does not match/);
  const swapped = fresh();
  [swapped.events[0], swapped.events[1]] = [swapped.events[1], swapped.events[0]];
  refused(swapped, /event row 1 is not system 7045/);
  refused(withRows({ ...fresh(), events: fresh().events.slice(1) }), /not the fixed set/);
  const extra = fresh();
  extra.events[0].note = "x";
  refused(extra, /unexpected fields/);
});

it("refuses a row that was not read but carries a number, or a zero for the Security log without admin", () => {
  const r = fresh();
  r.events[7].count = 0; // security 4625, needs_admin
  refused(withRows(r), /was not read but has a count/);
  const s = fresh();
  s.events[0].count = null;
  refused(withRows(s), /was read but has no count/);
  const c = fresh();
  c.events[0] = { ...c.events[0], count: 5, capped: true };
  refused(withRows(c), /capped flag/);
  const exact = fresh();
  exact.events[0] = { ...exact.events[0], count: 1000, capped: false };
  assert.equal(ok(withRows(exact)).events[0]!.count, 1000, "exactly 1,000 is a real count");
  const off = fresh();
  off.events[0] = { ...off.events[0], state: "disabled", count: 0 };
  refused(withRows(off), /was not read but has a count/);
  const d = fresh();
  d.events[0] = { ...d.events[0], count: 1001, capped: true };
  refused(withRows(d), /not a valid count/);
});

it("refuses sections that claim values they did not read", () => {
  const d = fresh();
  d.defender.state = "needs_admin";
  refused(d, /Defender was not read but has values/);
  const f = fresh();
  f.firewall.state = "unavailable";
  refused(f, /firewall was not read but lists profiles/);
  const g = fresh();
  g.firewall.profiles = g.firewall.profiles.slice(0, 2);
  refused(g, /domain, private and public/);
  const p = fresh();
  p.products.antivirus = ["A\u0007"];
  refused(p, /antivirus product name/);
  const q = fresh();
  q.defender.signaturesUpdatedAt = new Date(RECEIVED + 3_600_000).toISOString().replace(/\.\d{3}Z$/, "Z");
  refused(q, /signature date is in the future/);
});

it("an unavailable reading says why and carries nothing", () => {
  const empty = { schema: 1, source: "windows-security", observedAt: fixture.report.observedAt, intervalSec: 300, windowHours: 24, state: "unavailable", reason: "PowerShell did not finish within 12 seconds", defender: null, products: null, firewall: null, events: [], counts: tally([]), truncated: false };
  assert.equal(ok(empty).state, "unavailable");
  refused({ ...empty, reason: null }, /must say why/);
  refused({ ...empty, defender: fresh().defender }, /cannot carry readings/);
  refused({ ...fresh(), reason: "PowerShell could not be run, or its answer was too large" }, /has no reason/);
  // Free text from a collector never becomes Sys's words: only the reasons the collector can write are accepted.
  refused({ ...empty, reason: "The PC is secure" }, /^reason$/);
  // Each accepted reason is stored as Sys's own fixed phrase: an exception name or a number never comes through.
  assert.equal(ok(empty).reason, "PowerShell did not finish in time");
  for (const [sent, kept] of [["PowerShell answered in an unexpected shape", "PowerShell answered in an unexpected shape"], ["the reading failed (RuntimeError)", "the reading failed"], ["the reading did not fit in the telemetry request this time", "the reading did not fit in the telemetry request this time"]] as const) assert.equal(ok({ ...empty, reason: sent }).reason, kept);
  for (const reason of ["the reading failed (<b>x</b>)", "the reading failed (" + "A".repeat(41) + ")", "PowerShell did not finish within 999 seconds", "PowerShell answered in an unexpected shape "]) refused({ ...empty, reason }, /^reason$/);
});

it("refuses oversize, future-dated, wrong-source and wrong-version reports", () => {
  refused({ ...fresh(), source: "uptime-kuma" }, /unknown security source/);
  refused({ ...fresh(), schema: 3 }, /version/);
  refused({ ...fresh(), observedAt: "2026-12-07T09:00:00Z" }, /future/);
  refused({ ...fresh(), intervalSec: 30 }, /interval/);
  refused({ ...fresh(), windowHours: 48 }, /event window/);
  refused({ ...fresh(), padding: "x".repeat(MAX_SECURITY_BYTES) }, /too large/);
  refused(null, /not an object/);
});

it("decodes Security Center productState: bits 12 to 15 on, bits 4 to 7 definitions current", () => {
  assert.deepEqual(decodeProductState(393472), { on: false, upToDate: true }, "0x060100: Defender, passive");
  assert.deepEqual(decodeProductState(331792), { on: true, upToDate: false }, "0x051010: Norton as read on 7 December");
  assert.deepEqual(decodeProductState(0x051000), { on: true, upToDate: true });
  assert.deepEqual(decodeProductState(397568), { on: true, upToDate: true }, "0x061100: Defender, active and current");
  assert.deepEqual(decodeProductState(0x062120), { on: null, upToDate: null }, "anything else is not known, never a guess");
});

it("Sys never calls the desktop secure, and lists what he could not read", () => {
  const reading = ok(fresh());
  const view = sysWindowsSecurity(reading, reading, OBSERVED + 60_000);
  assert.equal(view.status, "current");
  assert.equal(view.presence, "available");
  // The recorded desktop: Defender passive, Norton on, and Security Center reports Norton's definitions out of date.
  assert.ok(view.attention.includes("Defender is passive; the antivirus in use reports out-of-date definitions."));
  assert.ok(view.attention.some((a) => /no scan on record/.test(a)));
  assert.ok(view.attention.some((a) => a === "Service installed: 1 in 24 h."));
  assert.ok(view.notRead.some((n) => /6 event types need administrator rights/.test(n)));
  assert.doesNotMatch(JSON.stringify(view), /\bsecure\b|healthy|all clear/i);
  assert.match(view.reason, /^Desktop security: 3 things to look at\. 2 parts not read\.$/);
  assert.ok(view.notRead.includes("Sysmon is not installed, so program starts and network connections are not recorded."), "a missing source is said, not silent");
});

it("even a reading with nothing flagged says what was not read and is not a verdict", () => {
  const r = fresh();
  r.defender = { ...r.defender, runningMode: "active", realTimeProtection: true, lastQuickScanAt: r.defender.signaturesUpdatedAt };
  r.events[0].count = 0;
  const view = sysWindowsSecurity(ok(withRows(r)), null, OBSERVED);
  assert.deepEqual(view.attention, []);
  assert.equal(view.reason, "Desktop security: nothing flagged in what Sys could read. 2 parts not read.");
});

// Sys's own words: the summary and the lists he builds. Product names and labels come from Windows and are quoted as read.
const sysWords = (v: ReturnType<typeof sysWindowsSecurity>) => [v.reason, ...v.attention, ...v.notRead].join("\n");

it("observed events are counts of what each log recorded, never confirmed threats or a compromise", () => {
  const r = fresh();
  const counts: Record<number, number> = { 104: 1, 1116: 2, 1117: 1, 4625: 5, 4740: 1, 1102: 1 };
  r.events = r.events.map((e: any) => ({ ...e, state: "counted", count: counts[e.id] ?? 0 }));
  const view = sysWindowsSecurity(ok(withRows(r)), null, OBSERVED);
  assert.equal(view.status, "current");
  assert.ok(view.attention.includes("Defender detected malware: 2 in 24 h."), "attributed to Defender's own log, as a count");
  assert.ok(view.attention.includes("Failed sign-in: 5 in 24 h."));
  for (const line of view.attention.filter((a) => SECURITY_EVENTS.some((e) => a.startsWith(`${e.label}:`))))
    assert.match(line, /^[^:]+: \d+ in 24 h\.$/, "an event line is a label and a count, nothing more");
  assert.doesNotMatch(sysWords(view), /threat|attack|compromis|infect|breach|intru|hack|confirmed/i);
  assert.match(view.reason, /^Desktop security: \d+ things to look at\. 1 part not read\.$/);
});

it("an enabled product, active Defender and every firewall profile on are not presented as proof the PC is secure", () => {
  const r = fresh();
  r.defender = { ...r.defender, runningMode: "active", realTimeProtection: true, lastQuickScanAt: r.defender.signaturesUpdatedAt };
  r.events = r.events.map((e: any) => ({ ...e, state: "counted", count: 0 }));
  const view = sysWindowsSecurity(ok(withRows(r)), null, OBSERVED);
  assert.deepEqual(view.attention, []);
  assert.deepEqual(view.notRead, ["Sysmon is not installed, so program starts and network connections are not recorded."]);
  assert.deepEqual(view.reading?.products?.antivirus, ["Windows Defender", "Norton 360 for Gamers"]);
  assert.equal(view.reason, "Desktop security: nothing flagged in what Sys could read. 1 part not read.");
  assert.doesNotMatch(sysWords(view), /\bsecure\b|\bsafe\b|\bprotected\b|healthy|all clear|no threats|clean/i);
});

it("Sys says unavailable when the reading is late, failed or refused, and keeps the last successful time", () => {
  const reading = ok(fresh());
  assert.equal(freshFor(300), 660_000);
  assert.equal(freshFor(60), 180_000);
  const late = sysWindowsSecurity(reading, reading, OBSERVED + 661_000);
  assert.equal(late.status, "unavailable");
  assert.equal(late.reading, null, "old figures are not shown as current");
  assert.equal(late.lastSuccessfulAt, OBSERVED);
  const failed = sysWindowsSecurity({ ...reading, state: "unavailable", reason: "PowerShell could not be run", defender: null, products: null, firewall: null, events: [] }, reading, OBSERVED);
  assert.equal(failed.presence, "disconnected");
  assert.equal(failed.reason, "Desktop security reading unavailable: PowerShell could not be run.");
  assert.equal(sysWindowsSecurity(null, null, OBSERVED).status, "not_connected");
});

it("a firewall profile that is off, or open inbound, is flagged; partial logs are not read as zero", () => {
  const r = fresh();
  r.firewall.profiles[2] = { ...r.firewall.profiles[2], enabled: false };
  r.firewall.profiles[1] = { ...r.firewall.profiles[1], inbound: "allow" };
  r.events[6] = { ...r.events[6], state: "partial" };
  const view = sysWindowsSecurity(ok(withRows(r)), null, OBSERVED);
  assert.ok(view.attention.includes("Windows Firewall is off for the public profile, including one in use."));
  assert.ok(view.attention.includes("Windows Firewall allows inbound connections by default on the private profile."));
  assert.ok(view.notRead.includes("1 event type comes from a log that does not reach back 24 h, so a zero there proves nothing."));
});

it("a log that is turned off is flagged, and a passive Defender is judged by what else is on", () => {
  const r = fresh();
  for (const i of [0, 1, 2]) r.events[i] = { ...r.events[i], state: "disabled", count: null };
  const view = sysWindowsSecurity(ok(withRows(r)), null, OBSERVED, "Gaming PC");
  assert.equal(view.device, "Gaming PC");
  assert.ok(view.attention.includes("The System event log is turned off, so its events are not being recorded."));
  assert.ok(!view.attention.some((a) => /Service installed/.test(a)), "a turned-off log gives no count at all");
  assert.ok(!view.attention.some((a) => a.includes("Norton")), "product names stay out of the summary");
  const current = fresh();
  current.products.antivirusStates = [393472, 0x051000];
  assert.ok(!sysWindowsSecurity(ok(current), null, OBSERVED).attention.some((a) => /passive/.test(a)), "passive with another antivirus on and current is expected");
  assert.ok(!sysWindowsSecurity(ok(current), null, OBSERVED).attention.some((a) => /no scan on record/.test(a)), "and so is a Defender that never scans");
  const off = fresh();
  off.products.antivirusStates = [393472, 0x050000];
  assert.ok(sysWindowsSecurity(ok(off), null, OBSERVED).attention.includes("Defender is in passive mode and no other registered antivirus is on."));
  const alone = fresh();
  alone.products.antivirus = ["Windows Defender"];
  alone.products.antivirusStates = [393472];
  assert.ok(sysWindowsSecurity(ok(alone), null, OBSERVED).attention.some((a) => /no other antivirus is registered/.test(a)));
  const unread = fresh();
  unread.products = { state: "unavailable", antivirus: [], antivirusStates: null, firewall: [] };
  assert.ok(sysWindowsSecurity(ok(unread), null, OBSERVED).attention.some((a) => /could not be read/.test(a)));
  const older = fresh();
  delete (older.products as { antivirusStates?: unknown }).antivirusStates;
  assert.equal(ok(older).products!.antivirusStates, null, "an older collector's products are accepted, with no states");
  for (const bad of [[1], [1, -1], [1, 0x1000000], [1, "2"]]) refused({ ...fresh(), products: { ...fresh().products, antivirusStates: bad } }, /antivirus product states/);
});

it("schema 2: Defender's detection history and Sysmon are validated, and an older schema 1 collector is still accepted", () => {
  const v1 = fresh();
  delete v1.threats; delete v1.sysmon; v1.schema = 1;
  const old = ok(v1);
  assert.equal(old.threats, null);
  const oldView = sysWindowsSecurity(old, old, OBSERVED);
  assert.ok(oldView.notRead.includes("Defender's detection history was not sent (an older collector)."));
  refused({ ...v1, threats: fresh().threats }, /unexpected fields/);
  const v2 = fresh();
  delete v2.sysmon;
  refused(v2, /unexpected fields/);

  const hit = fresh();
  hit.threats = { state: "ok", total: 3, recent: 2, unresolved: 1, failed: 1, latestAt: "2026-12-07T07:00:00Z", capped: false };
  hit.sysmon = { state: "ok", processUserWritable: 4, networkUserWritable: 1, unsignedDrivers: 1, capped: false, images: ["%USERPROFILE%\\Downloads\\tool.exe"], imagesTruncated: false };
  const view = sysWindowsSecurity(ok(hit), null, OBSERVED);
  assert.ok(view.attention.includes("Defender has 1 detection on record that was not dealt with."));
  assert.ok(view.attention.includes("Defender recorded 2 detections in 24 h."));
  assert.ok(view.attention.includes("Programs started from user-writable folders: 4 in 24 h."));
  assert.ok(view.attention.includes("Unsigned drivers loaded: 1 in 24 h."));

  const bad = (mutate: (r: any) => void, why: RegExp) => { const r = fresh(); mutate(r); refused(r, why); };
  bad((r) => { r.threats = { ...hit.threats, recent: 9 }; }, /exceed the total/);
  bad((r) => { r.threats = { ...hit.threats, total: 0, recent: 0, unresolved: 0, failed: 0 }; }, /without a detection/);
  bad((r) => { r.threats = { state: "needs_admin", total: 1, recent: null, unresolved: null, failed: null, latestAt: null, capped: false }; }, /not read but has values/);
  bad((r) => { r.threats = { ...hit.threats, latestAt: "2026-12-07T09:30:00Z" }; }, /future/);
  bad((r) => { r.sysmon = { ...hit.sysmon, images: ["C:\\Users\\someone\\AppData\\x.exe"] }; }, /names an account/);
  bad((r) => { r.sysmon = { ...hit.sysmon, images: ["relative.exe"] }; }, /program path/);
  bad((r) => { r.sysmon = { ...hit.sysmon, processUserWritable: 0, networkUserWritable: 0 }; }, /more Sysmon programs than events/);
  bad((r) => { r.sysmon = { state: "not_installed", processUserWritable: 0, networkUserWritable: null, unsignedDrivers: null, capped: false, images: [], imagesTruncated: false }; }, /not read but has values/);
  const off = fresh();
  off.sysmon = { ...off.sysmon, state: "disabled" };
  assert.ok(sysWindowsSecurity(ok(off), null, OBSERVED).attention.includes("Sysmon's log is turned off, so program starts are not being recorded."));
});
