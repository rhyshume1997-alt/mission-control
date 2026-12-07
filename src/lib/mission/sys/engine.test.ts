// FIXTURES, NOT LIVE DATA. The Windows reading is fixtures/windows-security-reading.json (the collector's report built
// from the shape recorded on the desktop); everything else is written by hand. No collector, network or database here.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { evaluate, fingerprint, inScope, MAX_FINDINGS_PER_RULE, textId, thresholds, type SysInputs } from "./engine.ts";
import { CLASSIFICATIONS, RULES, RULESET_VERSION, SEVERITIES, type RuleId } from "./rules.ts";
import { parseSecurityReading, type SecurityReading } from "./windows-security.ts";
import type { Observation } from "./monitoring.ts";
import type { SourcesReading } from "./sources.ts";
import { COVERAGE, liveCoverage } from "./coverage.ts";
import { buildBriefing } from "./briefing.ts";

const fixture = JSON.parse(readFileSync(new URL("./fixtures/windows-security-reading.json", import.meta.url), "utf8")) as { receivedAt: string; report: any };
const NOW = Date.parse(fixture.report.observedAt) + 60_000;
const parsed = parseSecurityReading(fixture.report, NOW);
if (!parsed.ok) throw new Error(parsed.error);
const DESKTOP = parsed.value;

/** A desktop that Sys can fully read and that raises nothing: Defender active, every log counted at zero. */
function cleanDesktop(): SecurityReading {
  const r = structuredClone(DESKTOP);
  r.defender = { ...r.defender!, runningMode: "active", realTimeProtection: true, lastQuickScanAt: r.observedAt - 3_600_000 };
  // Defender alone, on and current (Security Center 0x061100).
  r.products = { ...r.products!, antivirus: ["Windows Defender"], antivirusStates: [0x061100] };
  r.events = r.events.map((e) => ({ ...e, state: "counted", count: 0 }));
  r.sysmon = { state: "ok", processUserWritable: 0, networkUserWritable: 0, unsignedDrivers: 0, capped: false, images: [], imagesTruncated: false };
  return r;
}
const kumaOk = (monitors: Observation["monitors"] = [{ id: 1, name: "Jellyfin", state: "online", lastBeatAt: NOW - 30_000, lastOnlineAt: NOW - 30_000, uptime24: 100 }]): Observation =>
  ({ statusPage: "homelab", observedAt: NOW - 30_000, staleAfterSec: 600, state: "ok", reason: null, monitors, truncated: false, counts: { online: monitors.filter((m) => m.state === "online").length, offline: monitors.filter((m) => m.state === "offline").length, pending: 0, maintenance: 0, stale: 0, unknown: 0, unmonitored: 0 } });
const inventory = (): SourcesReading => ({
  observedAt: NOW - 60_000, intervalSec: 300,
  tailnet: { state: "ok", truncated: false, devices: [{ id: "nDESK", name: "desktop", dnsLabel: "desktop", os: "windows", online: true, self: false, createdAt: null }, { id: "nLENOVO", name: "homelab", dnsLabel: "homelab", os: "linux", online: true, self: true, createdAt: null }] },
  listeningPorts: { state: "ok", truncated: false, ports: [{ protocol: "tcp", port: 22, scope: "tailnet" }, { protocol: "tcp", port: 5432, scope: "loopback" }, { protocol: "tcp", port: 443, scope: "any" }] },
});

function quiet(): SysInputs {
  return {
    now: NOW,
    collectors: [
      { id: "c-desk", name: "Desktop", platform: "windows", intervalSec: 30, createdAt: NOW - 10 * 86_400_000, lastHeartbeatAt: NOW - 20_000 },
      { id: "c-lenovo", name: "Lenovo", platform: "ubuntu", intervalSec: 30, createdAt: NOW - 10 * 86_400_000, lastHeartbeatAt: NOW - 10_000 },
    ],
    windows: [{ collectorId: "c-desk", device: "Desktop", latest: cleanDesktop(), lastOk: cleanDesktop() }],
    kuma: { latest: kumaOk(), lastOk: kumaOk() },
    sources: [{ collectorId: "c-lenovo", device: "Lenovo", platform: "ubuntu", latest: inventory(), latestAt: NOW - 60_000, lastOkAt: NOW - 60_000 }],
    failedLogins: [], gateRefusals: [], refusals: [], signals: [], budget: [],
    backups: { enabled: true, count: 3, latest: { at: NOW - 86_400_000, verifiedAt: NOW - 86_000_000, verifyOk: true, rehearsedAt: null, rehearsalOk: null } },
    baselines: { tailnet: new Set(["nDESK", "nLENOVO"]), ports: new Set(["c-lenovo:tcp/22/tailnet", "c-lenovo:tcp/443/any"]), programs: new Set() },
    adguard: null,
  };
}

const status = (inputs: SysInputs, id: RuleId) => evaluate(inputs).outcomes.find((o) => o.ruleId === id)!;
const fired = (inputs: SysInputs, id: RuleId) => evaluate(inputs).findings.filter((f) => f.ruleId === id);
const change = (mutate: (i: SysInputs) => void) => { const i = quiet(); mutate(i); return i; };
const desktop = (i: SysInputs) => i.windows[0]!.latest;
const row = (r: SecurityReading, id: number) => r.events.find((e) => e.id === id)!;

describe("rules as data", () => {
  it("every rule is versioned and complete, ids are unique, and the ruleset is versioned", () => {
    assert.match(RULESET_VERSION, /^\d{4}-\d\d-\d\d\.\d+$/);
    assert.equal(new Set(RULES.map((r) => r.id)).size, RULES.length);
    for (const r of RULES) {
      assert.ok(r.version >= 1 && r.title && r.action && r.evidence.length, r.id);
      assert.ok((SEVERITIES as readonly string[]).includes(r.severity) && (CLASSIFICATIONS as readonly string[]).includes(r.classification), r.id);
    }
    // Only a security product's own detection is a confirmed threat.
    assert.deepEqual(RULES.filter((r) => r.classification === "confirmed_threat").map((r) => r.id), ["defender.detection", "defender.unresolved"]);
  });

  it("every rule reports an outcome on every run; a quiet run fires nothing and is never called secure", () => {
    const e = evaluate(quiet());
    assert.deepEqual(e.outcomes.map((o) => o.ruleId), RULES.map((r) => r.id));
    assert.deepEqual(e.findings, []);
    assert.equal(e.outcomes.find((o) => o.ruleId === "adguard.blocked_threat_spike")!.status, "not_collected");
    assert.doesNotMatch(JSON.stringify(e), /\bsecure\b|all clear|healthy/i);
  });

  it("is deterministic: the same inputs give the same findings in the same order", () => {
    const i = change((x) => { row(desktop(x), 104).count = 1; x.failedLogins = Array.from({ length: 12 }, (_, n) => NOW - n * 60_000); x.windows[0]!.latest.firewall!.profiles[1]!.enabled = false; });
    assert.deepEqual(evaluate(i), evaluate(i));
    const order = evaluate(i).findings.map((f) => f.severity);
    assert.deepEqual(order, [...order].sort((a, b) => SEVERITIES.indexOf(b) - SEVERITIES.indexOf(a)));
  });

  it("a finding carries only the evidence fields its rule declares", () => {
    const i = change((x) => { row(desktop(x), 1116).count = 2; });
    const [f] = fired(i, "defender.detection");
    const rule = RULES.find((r) => r.id === "defender.detection")!;
    assert.deepEqual(Object.keys(f!.evidence), [...rule.evidence]);
    assert.equal(fingerprint(f!), "defender.detection|desktop:c-desk");
  });
});

describe("Windows desktop rules", () => {
  it("defender.detection: fires on Defender's own records, is clear at zero, unavailable when neither can be read", () => {
    const hit = fired(change((x) => { row(desktop(x), 1116).count = 2; }), "defender.detection");
    assert.equal(hit.length, 1);
    assert.equal(hit[0]!.classification, "confirmed_threat");
    assert.equal(fired(change((x) => { desktop(x).threats = { ...desktop(x).threats!, total: 1, recent: 1, latestAt: NOW - 120_000 }; }), "defender.detection").length, 1);
    assert.equal(status(quiet(), "defender.detection").status, "clear");
    const blind = change((x) => { row(desktop(x), 1116).state = "unavailable"; row(desktop(x), 1116).count = null; desktop(x).threats = { state: "needs_admin", total: null, recent: null, unresolved: null, failed: null, latestAt: null, capped: false }; });
    assert.equal(status(blind, "defender.detection").status, "unavailable");
  });

  it("defender.unresolved: fires when a detection was not dealt with; not collected from an older collector", () => {
    const hit = fired(change((x) => { desktop(x).threats = { state: "ok", total: 2, recent: 0, unresolved: 1, failed: 0, latestAt: NOW - 3 * 86_400_000, capped: false }; }), "defender.unresolved");
    assert.equal(hit[0]?.severity, "critical");
    assert.equal(status(quiet(), "defender.unresolved").status, "clear");
    assert.equal(status(change((x) => { desktop(x).threats = null; }), "defender.unresolved").status, "not_collected");
  });

  it("defender.protection_off: fires when no registered antivirus is on; Defender's own switch-off counts only when Defender is the one in use", () => {
    const off = change((x) => { desktop(x).defender!.realTimeProtection = false; });
    assert.equal(fired(off, "defender.protection_off").length, 1, "Defender alone, and off");
    assert.equal(fired(change((x) => { row(desktop(x), 5001).count = 1; }), "defender.protection_off").length, 1, "turned off during the day");
    assert.equal(status(change((x) => { desktop(x).defender = { ...desktop(x).defender!, state: "unavailable", realTimeProtection: null, antivirusEnabled: null, serviceEnabled: null, runningMode: null, tamperProtected: null, signaturesUpdatedAt: null, signaturesOutOfDate: null, lastQuickScanAt: null, lastFullScanAt: null }; }), "defender.protection_off").status, "unavailable");
  });

  describe("Defender passive with another antivirus registered (the desktop as read on 7 December 2026)", () => {
    const passive = (nortonState: number | null) => change((x) => {
      const d = desktop(x);
      d.defender = { ...d.defender!, runningMode: "passive", realTimeProtection: false };
      d.products = { ...d.products!, antivirus: ["Windows Defender", "Norton 360 for Gamers"], antivirusStates: nortonState === null ? null : [393472, nortonState] };
    });

    it("1. passive Defender with another antivirus on is not 'protection off', even if Defender logged switching off", () => {
      const i = passive(0x051000);
      const e = evaluate(i);
      assert.deepEqual(e.findings, []);
      assert.equal(status(i, "defender.protection_off").status, "clear");
      assert.match(status(i, "defender.protection_off").note, /Defender is passive and another registered antivirus is on/);
      const logged = change((x) => { Object.assign(x, passive(0x051000)); row(desktop(x), 5001).count = 2; });
      assert.equal(fired(logged, "defender.protection_off").length, 0);
    });

    it("2. decodes productState and reports coverage as 'Norton 360 primary (on, up to date), Defender passive'", () => {
      const row = liveCoverage(passive(0x051000)).find((c) => c.source === "security_center")!;
      assert.equal(row.live, "receiving");
      assert.equal(row.detail, "Desktop: Norton 360 for Gamers primary (on, up to date), Defender passive.");
      assert.equal(liveCoverage(passive(331792)).find((c) => c.source === "security_center")!.detail, "Desktop: Norton 360 for Gamers primary (on, definitions out of date), Defender passive.");
      assert.equal(liveCoverage(quiet()).find((c) => c.source === "security_center")!.detail, "Desktop: Defender primary (on).");
    });

    it("3. the other product's detection history is monitoring unavailable, never clean", () => {
      const i = passive(0x051000);
      const o = status(i, "defender.detection");
      assert.equal(o.status, "unavailable");
      assert.match(o.note, /another antivirus is in use and Sys cannot read its detection history/);
      assert.doesNotMatch(o.note, /Norton/);
      assert.ok(buildBriefing(NOW, [], evaluate(i), null).gaps.some((g) => g.ruleId === "defender.detection"), "a gap in the briefing");
      const cov = liveCoverage(i).find((c) => c.source === "third_party_av")!;
      assert.deepEqual([cov.status, cov.live], ["unavailable", "not_available"]);
      assert.match(cov.detail, /Norton 360 for Gamers is the antivirus in use; its detections are not read/);
      // Defender's own clear still counts for Defender's own records.
      assert.ok(inScope(evaluate(i).scopes, "defender.detection", "desktop:c-desk"));
    });

    it("4. raises only if no registered antivirus is on, or the one in use is out of date", () => {
      const none = passive(0x050000);
      assert.match(fired(none, "defender.protection_off")[0]!.summary, /No registered antivirus is providing real-time protection on Desktop/);
      assert.equal(fired(none, "defender.protection_off")[0]!.evidence.otherAntivirus, "Norton 360 for Gamers (off)");
      const stale = passive(331792);
      const f = fired(stale, "antivirus.definitions_old");
      assert.equal(f.length, 1);
      assert.deepEqual([f[0]!.severity, f[0]!.classification, f[0]!.evidence.product, f[0]!.evidence.productState], ["medium", "unusual_activity", "Norton 360 for Gamers", "0x051010"]);
      assert.doesNotMatch(f[0]!.summary, /Norton/);
      assert.equal(fired(stale, "defender.protection_off").length, 0, "it is on, so protection is not off");
      assert.equal(status(passive(0x051000), "antivirus.definitions_old").status, "clear");
      // A collector too old to send productState: whether anything else is on is not known.
      assert.equal(status(passive(null), "defender.protection_off").status, "unavailable");
      // The real recorded reading: Security Center says Norton's definitions are out of date (0x051010).
      const recorded = change((x) => { x.windows[0]!.latest = structuredClone(DESKTOP); });
      assert.equal(status(recorded, "defender.protection_off").status, "clear");
      assert.equal(fired(recorded, "antivirus.definitions_old").length, 1);
    });
  });

  it("defender.signatures_old: fires on old or out-of-date signatures of an active Defender", () => {
    assert.equal(fired(change((x) => { desktop(x).defender!.signaturesOutOfDate = true; }), "defender.signatures_old").length, 1);
    assert.equal(fired(change((x) => { desktop(x).defender!.signaturesUpdatedAt = NOW - 9 * 86_400_000; }), "defender.signatures_old").length, 1);
    assert.equal(status(quiet(), "defender.signatures_old").status, "clear");
  });

  it("firewall: an active profile off is high, an inactive one low; unreadable is unavailable", () => {
    const active = change((x) => { desktop(x).firewall!.profiles[2]!.enabled = false; });
    assert.equal(fired(active, "firewall.active_profile_off")[0]?.severity, "high");
    assert.equal(fired(active, "firewall.inactive_profile_off").length, 0);
    const idle = change((x) => { desktop(x).firewall!.profiles[0]!.enabled = false; });
    assert.equal(fired(idle, "firewall.inactive_profile_off")[0]?.severity, "low");
    assert.equal(status(quiet(), "firewall.active_profile_off").status, "clear");
    assert.equal(status(change((x) => { desktop(x).firewall = { state: "needs_admin", profiles: [] }; }), "firewall.active_profile_off").status, "unavailable");
  });

  it("event rules: log cleared, security settings changed, service installed; a Security log that needs admin is never a zero", () => {
    assert.equal(fired(change((x) => { row(desktop(x), 104).count = 1; }), "windows.log_cleared").length, 1);
    assert.equal(fired(change((x) => { row(desktop(x), 2083).count = 3; }), "windows.security_config_changed").length, 1);
    assert.equal(fired(change((x) => { row(desktop(x), 7045).count = 1; }), "windows.service_installed")[0]?.severity, "low");
    for (const id of ["windows.log_cleared", "windows.security_config_changed", "windows.service_installed"] as const) assert.equal(status(quiet(), id).status, "clear");
    // The real desktop: the Security log needs admin, so audit-log-cleared is unread and said so; system 104 still counts.
    const recorded = change((x) => { x.windows[0]!.latest = structuredClone(DESKTOP); });
    // ...and so it can raise but never clear: an unread zero is not a zero.
    assert.equal(status(recorded, "windows.log_cleared").status, "unavailable");
    assert.match(status(recorded, "windows.log_cleared").note, /Event 1102 could not be counted in full without administrator rights/);
    const blind = change((x) => { for (const id of [104, 1102]) { row(desktop(x), id).state = "needs_admin"; row(desktop(x), id).count = null; } });
    assert.equal(status(blind, "windows.log_cleared").status, "unavailable");
  });

  it("windows.log_disabled is a monitoring-unavailable finding", () => {
    const off = fired(change((x) => { row(desktop(x), 7045).state = "disabled"; row(desktop(x), 7045).count = null; }), "windows.log_disabled");
    assert.equal(off[0]?.classification, "monitoring_unavailable");
    assert.equal(fired(change((x) => { desktop(x).sysmon = { ...desktop(x).sysmon!, state: "disabled", processUserWritable: null, networkUserWritable: null, unsignedDrivers: null }; }), "windows.log_disabled").length, 1);
    assert.equal(status(quiet(), "windows.log_disabled").status, "clear");
  });

  it("Sysmon: an unapproved program from a user-writable folder fires once per program; approved ones do not; not installed is not collected", () => {
    const seen = change((x) => { desktop(x).sysmon = { state: "ok", processUserWritable: 3, networkUserWritable: 1, unsignedDrivers: 0, capped: false, images: ["%USERPROFILE%\\Downloads\\a.exe", "C:\\ProgramData\\b.exe"], imagesTruncated: false }; x.baselines.programs = new Set(["C:\\ProgramData\\b.exe"]); });
    const f = fired(seen, "sysmon.user_writable_program");
    assert.deepEqual(f.map((x) => x.evidence.program), ["%USERPROFILE%\\Downloads\\a.exe"]);
    assert.deepEqual(f.map((x) => x.subject), [`program:c-desk:${textId("%USERPROFILE%\\Downloads\\a.exe")}`]);
    assert.doesNotMatch(f[0]!.summary, /a\.exe|Downloads/, "the path is evidence only");
    assert.equal(f[0]!.classification, "unusual_activity", "a user-writable path is not proof of harm");
    assert.equal(status(quiet(), "sysmon.user_writable_program").status, "clear");
    assert.equal(fired(change((x) => { desktop(x).sysmon!.unsignedDrivers = 1; }), "sysmon.unsigned_driver")[0]?.severity, "high");
    const recorded = change((x) => { x.windows[0]!.latest = structuredClone(DESKTOP); });
    assert.equal(status(recorded, "sysmon.user_writable_program").status, "not_collected");
    assert.match(status(recorded, "sysmon.unsigned_driver").note, /not installed/);
    assert.equal(status(change((x) => { desktop(x).sysmon = { ...desktop(x).sysmon!, state: "needs_admin", processUserWritable: null, networkUserWritable: null, unsignedDrivers: null }; }), "sysmon.unsigned_driver").status, "unavailable");
  });

  it("a stopped desktop reading raises monitoring unavailable and every desktop rule says unavailable, never clear", () => {
    const late = change((x) => { desktop(x).observedAt = NOW - 20 * 60_000; });
    const f = fired(late, "source.windows_security_unavailable");
    assert.equal(f[0]?.classification, "monitoring_unavailable");
    for (const id of ["defender.detection", "firewall.active_profile_off", "windows.log_cleared", "sysmon.unsigned_driver"] as const) assert.equal(status(late, id).status, "unavailable", id);
    const failed = change((x) => { x.windows[0]!.latest = { ...desktop(x), state: "unavailable", reason: "PowerShell could not be run, or its answer was too large", defender: null, products: null, firewall: null, events: [], threats: null, sysmon: null }; });
    assert.match(fired(failed, "source.windows_security_unavailable")[0]!.summary, /PowerShell could not be run/);
    const never = change((x) => { x.windows = []; });
    assert.equal(status(never, "defender.detection").status, "not_collected");
    assert.equal(fired(never, "source.windows_security_unavailable").length, 0, "never connected is a gap, not an incident");
  });
});

describe("network inventory rules", () => {
  it("tailnet.unfamiliar_device: fires per unapproved device; unavailable until the owner approves a list", () => {
    const stranger = change((x) => { x.sources[0]!.latest!.tailnet.devices.push({ id: "nSTRANGE", name: "unknown-pc", dnsLabel: "unknown-pc", os: "windows", online: true, self: false, createdAt: NOW - 3_600_000 }); });
    const f = fired(stranger, "tailnet.unfamiliar_device");
    assert.deepEqual(f.map((x) => x.subject), ["device:nSTRANGE"]);
    assert.equal(f[0]!.severity, "high");
    assert.equal(status(quiet(), "tailnet.unfamiliar_device").status, "clear");
    const noList = change((x) => { x.baselines.tailnet = null; });
    assert.equal(fired(noList, "tailnet.unfamiliar_device").length, 0);
    assert.match(status(noList, "tailnet.unfamiliar_device").note, /not approved a known-devices list/);
    assert.equal(status(change((x) => { x.sources = []; }), "tailnet.unfamiliar_device").status, "not_collected");
  });

  it("ports.new_listening_port: fires for a reachable unapproved port, ignores loopback, unavailable without a list", () => {
    const opened = change((x) => { x.sources[0]!.latest!.listeningPorts.ports.push({ protocol: "tcp", port: 8096, scope: "any" }, { protocol: "tcp", port: 9999, scope: "loopback" }); });
    assert.deepEqual(fired(opened, "ports.new_listening_port").map((f) => f.subject), ["port:c-lenovo:tcp/8096/any"]);
    assert.equal(status(quiet(), "ports.new_listening_port").status, "clear");
    assert.equal(status(change((x) => { x.baselines.ports = null; }), "ports.new_listening_port").status, "unavailable");
  });

  it("an inventory that stopped or was refused raises monitoring unavailable", () => {
    const late = change((x) => { x.sources[0]!.latest!.observedAt = NOW - 3_600_000; });
    assert.equal(fired(late, "source.inventory_unavailable").length, 1);
    assert.equal(status(late, "tailnet.unfamiliar_device").status, "unavailable");
    const refused = change((x) => { x.sources[0]!.latest = null; x.sources[0]!.latestAt = NOW - 30 * 60_000; });
    assert.match(fired(refused, "source.inventory_unavailable")[0]!.summary, /refused the last report/);
    const tailscaleDown = change((x) => { x.sources[0]!.latest!.tailnet = { state: "unavailable", devices: [], truncated: false }; });
    assert.deepEqual(fired(tailscaleDown, "source.inventory_unavailable").map((f) => f.evidence.part), ["tailnet"]);
    assert.equal(status(quiet(), "source.inventory_unavailable").status, "clear");
  });
});

describe("Uptime Kuma rules", () => {
  it("kuma.service_down fires per offline monitor; a late report is monitoring unavailable", () => {
    const down = change((x) => { x.kuma!.latest = kumaOk([{ id: 7, name: "Jellyfin", state: "offline", lastBeatAt: NOW - 30_000, lastOnlineAt: NOW - 600_000, uptime24: 90 }]); });
    assert.deepEqual(fired(down, "kuma.service_down").map((f) => f.subject), ["monitor:7"]);
    assert.equal(status(quiet(), "kuma.service_down").status, "clear");
    const late = change((x) => { x.kuma!.latest = { ...kumaOk(), observedAt: NOW - 10 * 60_000 }; });
    assert.equal(fired(late, "source.kuma_unavailable").length, 1);
    assert.equal(status(late, "kuma.service_down").status, "unavailable");
    assert.equal(status(change((x) => { x.kuma = null; }), "kuma.service_down").status, "not_collected");
  });
});

describe("Mission Control's own records", () => {
  it("auth.repeated_failed_logins: 5 in 15 minutes or 10 in a day", () => {
    assert.equal(fired(change((x) => { x.failedLogins = [1, 2, 3, 4, 5].map((n) => NOW - n * 60_000); }), "auth.repeated_failed_logins").length, 1);
    assert.equal(fired(change((x) => { x.failedLogins = Array.from({ length: 10 }, (_, n) => NOW - n * 3_600_000); }), "auth.repeated_failed_logins").length, 1);
    const few = change((x) => { x.failedLogins = [NOW - 60_000, NOW - 120_000]; });
    assert.equal(fired(few, "auth.repeated_failed_logins").length, 0);
    assert.match(status(few, "auth.repeated_failed_logins").note, /2 failed sign-ins/);
    assert.equal(thresholds.failedLogins15m, 5);
  });

  it("agents.permission_refused groups refusals per task; gate refusals are low", () => {
    const i = change((x) => { x.refusals = [{ taskId: "t-1", at: NOW - 1000, action: "read ../secret" }, { taskId: "t-1", at: NOW - 500, action: "read /etc" }, { taskId: "t-2", at: NOW - 2000, action: "write" }]; x.gateRefusals = [NOW - 1000]; });
    const f = fired(i, "agents.permission_refused");
    assert.deepEqual(f.map((x) => [x.subject, x.evidence.refusals, x.evidence.latestAction]), [["task:t-1", 2, "read /etc"], ["task:t-2", 1, "write"]]);
    assert.equal(fired(i, "agents.gate_refused")[0]?.severity, "low");
    assert.equal(status(quiet(), "agents.permission_refused").status, "clear");
    assert.equal(fired(change((x) => { x.refusals = [{ taskId: "t-9", at: NOW - 2 * 86_400_000, action: "old" }]; }), "agents.permission_refused").length, 0, "older than a day");
  });

  it("refused worker and collector credentials", () => {
    const i = change((x) => { x.signals = [{ kind: "worker_credential_refused", at: NOW - 300_000, count: 4 }, { kind: "collector_credential_refused", at: NOW - 600_000, count: 1 }]; });
    assert.equal(fired(i, "workers.credential_refused")[0]?.evidence.refusals24h, 4);
    assert.equal(fired(i, "collectors.credential_refused")[0]?.evidence.refusals24h, 1);
    assert.equal(status(quiet(), "workers.credential_refused").status, "clear");
  });

  it("budget.limit_hit, one finding per task and kind", () => {
    const i = change((x) => { x.budget = [{ taskId: "t-1", at: NOW - 1000, kind: "blocked", detail: "Budget exhausted or not approved: tokens." }, { taskId: "t-1", at: NOW - 900, kind: "overrun", detail: "OVERRUN tokens" }]; });
    assert.equal(fired(i, "budget.limit_hit").length, 2);
    assert.equal(status(quiet(), "budget.limit_hit").status, "clear");
  });

  it("backups: none, stale or failed; not collected when the module is off", () => {
    assert.match(fired(change((x) => { x.backups.latest = null; x.backups.count = 0; }), "backups.stale")[0]!.summary, /no backup/);
    assert.equal(fired(change((x) => { x.backups.latest!.at = NOW - 9 * 86_400_000; }), "backups.stale")[0]?.evidence.ageDays, 9);
    assert.equal(fired(change((x) => { x.backups.latest!.verifyOk = false; }), "backups.failed")[0]?.severity, "high");
    assert.equal(status(quiet(), "backups.stale").status, "clear");
    assert.equal(status(change((x) => { x.backups.enabled = false; }), "backups.failed").status, "not_collected");
  });

  it("collector.silent: a collector that stopped, or never reported, is monitoring unavailable", () => {
    const silent = change((x) => { x.collectors[1]!.lastHeartbeatAt = NOW - 30 * 60_000; });
    assert.equal(fired(silent, "collector.silent")[0]?.classification, "monitoring_unavailable");
    assert.match(fired(change((x) => { x.collectors[0]!.lastHeartbeatAt = null; }), "collector.silent")[0]!.summary, /never reported/);
    assert.equal(status(quiet(), "collector.silent").status, "clear");
    assert.equal(status(change((x) => { x.collectors = []; }), "collector.silent").status, "not_collected");
  });
});

describe("clearing scopes, collector text and limits", () => {
  const second = (mutate: (r: SecurityReading) => void = () => {}) => (x: SysInputs) => {
    const r = cleanDesktop();
    mutate(r);
    x.collectors.push({ id: "c-desk2", name: "Laptop", platform: "windows", intervalSec: 30, createdAt: NOW - 86_400_000, lastHeartbeatAt: NOW - 5_000 });
    x.windows.push({ collectorId: "c-desk2", device: "Laptop", latest: r, lastOk: r });
  };

  it("each collector clears only its own subjects: a complete desktop does not clear another's", () => {
    const i = change(second((r) => { row(r, 104).state = "partial"; row(r, 104).count = 0; }));
    const e = evaluate(i);
    assert.ok(inScope(e.scopes, "windows.log_cleared", "desktop:c-desk"));
    assert.ok(!inScope(e.scopes, "windows.log_cleared", "desktop:c-desk2"), "a partial zero clears nothing");
    assert.equal(e.outcomes.find((o) => o.ruleId === "windows.log_cleared")!.status, "unavailable", "the gap wins over the other desktop's clear");
    assert.ok(inScope(e.scopes, "windows.service_installed", "desktop:c-desk2"), "its complete rows still clear");
    // A finding on one desktop leaves the other's scope intact, and never covers its own subject.
    const hit = evaluate(change(second((r) => { row(r, 104).count = 2; })));
    assert.deepEqual(hit.findings.filter((f) => f.ruleId === "windows.log_cleared").map((f) => f.subject), ["desktop:c-desk2"]);
    assert.ok(inScope(hit.scopes, "windows.log_cleared", "desktop:c-desk"));
    assert.ok(!inScope(hit.scopes, "windows.log_cleared", "desktop:c-desk2"));
    // A stopped second desktop: nothing of its own is in scope.
    const late = evaluate(change(second((r) => { r.observedAt = NOW - 3_600_000; })));
    assert.ok(!late.scopes.some((s) => s.endsWith("|desktop:c-desk2")));
  });

  it("partial or capped zero counts never clear, on one collector", () => {
    for (const mutate of [(r: SecurityReading) => { row(r, 7045).state = "partial"; row(r, 7045).count = 0; }, (r: SecurityReading) => { row(r, 7045).capped = true; }]) {
      const e = evaluate(change((x) => { mutate(desktop(x)); }));
      assert.equal(e.outcomes.find((o) => o.ruleId === "windows.service_installed")!.status, "unavailable");
      assert.ok(!inScope(e.scopes, "windows.service_installed", "desktop:c-desk"));
    }
    const prog = evaluate(change((x) => { desktop(x).sysmon!.imagesTruncated = true; x.baselines.programs = new Set(); }));
    assert.ok(!inScope(prog.scopes, "sysmon.user_writable_program", `program:c-desk:${textId("x")}`), "a truncated program list clears no program");
    const tail = evaluate(change((x) => { x.sources[0]!.latest!.tailnet.truncated = true; }));
    assert.ok(!inScope(tail.scopes, "tailnet.unfamiliar_device", "device:nOLD"));
    assert.ok(inScope(evaluate(quiet()).scopes, "tailnet.unfamiliar_device", "device:nOLD"));
  });

  it("text the collectors supply never reaches a title, summary, note or the briefing; only evidence", () => {
    const evil = ["EVIL", "<img src=x onerror=alert(1)>"].join("");
    const i = change((x) => {
      x.sources[0]!.latest!.tailnet.devices.push({ id: "nZ9", name: evil, dnsLabel: evil, os: "windows", online: true, self: false, createdAt: null });
      x.kuma!.latest = kumaOk([{ id: null, name: evil, state: "offline", lastBeatAt: NOW - 30_000, lastOnlineAt: null, uptime24: 0 }]);
      desktop(x).defender!.runningMode = "passive";
      desktop(x).products!.antivirus = [evil];
      desktop(x).sysmon!.images = [`C:\\ProgramData\\${evil}.exe`];
      x.baselines.programs = new Set();
    });
    const e = evaluate(i);
    for (const id of ["tailnet.unfamiliar_device", "kuma.service_down", "sysmon.user_writable_program"] as const) assert.equal(fired(i, id).length, 1, id);
    const said = [...e.findings.flatMap((f) => [f.title, f.summary, f.subject, f.action]), ...e.outcomes.map((o) => o.note)];
    for (const text of said) assert.doesNotMatch(text, /EVIL/);
    assert.doesNotMatch(JSON.stringify(buildBriefing(NOW, e.findings.map((f, n) => ({ id: `si-${n}`, title: f.title, severity: f.severity, classification: f.classification, state: "open" as const, firstSeen: NOW, lastSeen: NOW, resolvedAt: null })), e, null)), /EVIL/);
    assert.ok(e.findings.some((f) => JSON.stringify(f.evidence).includes("EVIL")), "it is kept as evidence");
  });

  it("a rule emits at most MAX_FINDINGS_PER_RULE findings a run and counts the rest as overflow", () => {
    const flood = change((x) => { for (let n = 0; n < 35; n++) x.sources[0]!.latest!.tailnet.devices.push({ id: `nX${n}`, name: null, dnsLabel: null, os: "other", online: true, self: false, createdAt: null }); });
    const e = evaluate(flood);
    assert.equal(e.findings.filter((f) => f.ruleId === "tailnet.unfamiliar_device").length, MAX_FINDINGS_PER_RULE);
    assert.deepEqual(e.overflow, [{ ruleId: "tailnet.unfamiliar_device", dropped: 35 - MAX_FINDINGS_PER_RULE }]);
    assert.equal(e.outcomes.find((o) => o.ruleId === "sys.incident_overflow")!.status, "fired");
    assert.equal(status(quiet(), "sys.incident_overflow").status, "clear");
  });
});

describe("coverage and briefing", () => {
  it("the coverage matrix lists every source a rule uses and labels the Security log and Sysmon honestly", () => {
    for (const r of RULES) assert.ok(COVERAGE.some((c) => c.source === r.source), r.source);
    assert.equal(COVERAGE.find((c) => c.label.startsWith("Security log"))!.needsAdmin, true);
    assert.equal(COVERAGE.find((c) => c.source === "sysmon")!.status, "unavailable");
    const live = liveCoverage(quiet());
    assert.equal(live.find((c) => c.source === "defender")!.live, "receiving");
    assert.equal(liveCoverage({ ...quiet(), windows: [] }).find((c) => c.source === "defender")!.live, "not_connected");
  });

  it("the briefing counts new incidents by severity, lists gaps and what changed, and never calls a quiet day clean", () => {
    const e = evaluate(change((x) => { x.windows = []; }));
    const quietDay = buildBriefing(NOW, [], e, null);
    assert.match(quietDay.headline, /No new incidents in what Sys could check.*not a clean bill of health/);
    assert.ok(quietDay.gaps.some((g) => g.ruleId === "defender.detection" && g.status === "not_collected"));
    assert.deepEqual(quietDay.changes, ["No briefing from yesterday to compare with."]);
    const incidents = [
      { id: "si-000000000001", title: "Defender detected malware or unwanted software", severity: "high" as const, classification: "confirmed_threat" as const, state: "open" as const, firstSeen: NOW - 3_600_000, lastSeen: NOW, resolvedAt: null },
      { id: "si-000000000002", title: "No recent backup", severity: "medium" as const, classification: "monitoring_unavailable" as const, state: "resolved" as const, firstSeen: NOW - 3 * 86_400_000, lastSeen: NOW - 86_000_000, resolvedAt: NOW - 3_600_000 },
    ];
    const today = buildBriefing(NOW, incidents, evaluate(quiet()), quietDay);
    assert.equal(today.newBySeverity.high, 1);
    assert.match(today.headline, /^1 new incident in the last 24 hours \(1 high\), including 1 confirmed threat\./);
    assert.ok(today.changes.includes("Open incidents up from 0 to 1."));
    assert.ok(today.changes.some((c) => c.startsWith("Gap closed: Defender detected malware")));
    assert.ok(today.changes.includes("1 incident resolved in the last 24 hours."));
  });
});
