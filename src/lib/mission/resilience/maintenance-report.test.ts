// FIXTURES, NOT LIVE DATA: every input below is written by hand.
import assert from "node:assert/strict";
import { test } from "node:test";
import { maintenanceReport, reportMarkdown, type ReportInput } from "./maintenance-report.ts";

const T0 = Date.UTC(2026, 11, 10, 3, 0, 0);
const GiB = 1024 ** 3;
const clean = (patch: Partial<ReportInput> = {}): ReportInput => ({
  now: T0,
  storage: { level: "ok", freeBytes: 60 * GiB, totalBytes: 100 * GiB, dbBytes: 12 * 1024 ** 2 },
  backups: { count: 3, findings: [{ severity: "ok", id: "fine", text: "Fine." }] },
  config: [{ severity: "ok", id: "clean", text: "The effective configuration has no findings." }],
  dependencies: { total: 40, findings: [] },
  rotation: [{ kind: "operator_password", label: "Operator password", status: "ok", lastRotatedAt: T0, daysSince: 3 }],
  health: { conditions: [], unchecked: [] },
  ...patch,
});

test("a clean system says nothing needs doing", () => {
  const r = maintenanceReport(clean());
  assert.equal(r.verdict, "ok");
  assert.equal(r.summary, "Nothing needs doing.");
  assert.ok(r.sections.every((s) => s.status === "ok"));
  assert.match(r.sections[0]!.lines[0]!, /60\.0 GiB free of 100\.0 GiB/);
  assert.match(r.sections.find((s) => s.id === "backups")!.lines[0]!, /3 backups kept/);
});

test("the verdict is the worst section, and the summary names the sections that need a look", () => {
  const r = maintenanceReport(clean({
    backups: { count: 0, findings: [{ severity: "critical", id: "none", text: "No backup has been taken." }] },
    rotation: [{ kind: "operator_password", label: "Operator password", status: "overdue", lastRotatedAt: T0, daysSince: 200 }],
  }));
  assert.equal(r.verdict, "action");
  assert.equal(r.summary, "See backups, passwords and keys.");
  assert.deepEqual(r.sections.find((s) => s.id === "backups")!.lines, ["No backup has been taken."]);
  assert.match(r.sections.find((s) => s.id === "rotation")!.lines[0]!, /overdue \(200 days/);
});

test("a live capability switched on is listed but does not count against the verdict", () => {
  const r = maintenanceReport(clean({ config: [{ severity: "attention", id: "live-MC_AGENTS_LIVE", text: "MC_AGENTS_LIVE is on." }] }));
  const config = r.sections.find((s) => s.id === "config")!;
  assert.equal(config.status, "ok");
  assert.deepEqual(config.lines, ["No configuration problems found.", "Switched on: MC_AGENTS_LIVE."]);
});

test("health problems, and unreadable health, are reported", () => {
  const sick = maintenanceReport(clean({ health: { conditions: [{ subject: "health.data-disk", severity: "critical", title: "Mission Control's disk is filling up", message: "1.0 GB free." }], unchecked: [] } }));
  assert.equal(sick.verdict, "action");
  assert.deepEqual(sick.sections.find((s) => s.id === "health")!.lines, ["Mission Control's disk is filling up. 1.0 GB free."]);
  const unknown = maintenanceReport(clean({ health: null }));
  assert.equal(unknown.sections.find((s) => s.id === "health")!.status, "attention");
});

test("a check that could not run is listed as not checked, never as fine", () => {
  const reason = "No Lenovo collector is enrolled, so its disks, containers and heartbeat are not checked.";
  const r = maintenanceReport(clean({ health: { conditions: [], unchecked: [{ scope: "health.lenovo-silent", reason }, { scope: "health.lenovo-disk.", reason }] } }));
  const health = r.sections.find((s) => s.id === "health")!;
  assert.equal(health.status, "attention");
  assert.deepEqual(health.lines, [`Not checked: ${reason}`]);
  assert.notEqual(r.summary, "Nothing needs doing.");
  assert.match(maintenanceReport(clean()).sections.find((s) => s.id === "health")!.lines[0]!, /^Every check ran/);
});

test("a problem still open in the inbox but not seen in this check is listed as awaiting confirmed recovery", () => {
  const r = maintenanceReport(clean({ health: { conditions: [], unchecked: [], held: [
    { subject: "health.lenovo-disk.root.0", severity: "critical", title: "Still: The Lenovo's main disk is 98% full" },
    { subject: "health.container.x", severity: "info", title: "Resolved: Container x is unhealthy" },
  ] } }));
  const health = r.sections.find((s) => s.id === "health")!;
  assert.equal(health.status, "action");
  assert.deepEqual(health.lines, ["Still open, awaiting confirmed recovery: The Lenovo's main disk is 98% full."]);
});

test("passwords and keys that are due or never recorded need a look; future ones do not count", () => {
  const due = maintenanceReport(clean({ rotation: [{ kind: "operator_password", label: "Operator password", status: "due", lastRotatedAt: T0, daysSince: 80 }] }));
  assert.equal(due.sections.find((s) => s.id === "rotation")!.status, "attention");
  const never = maintenanceReport(clean({ rotation: [{ kind: "collector_token", label: "Collector token", status: "never_recorded", lastRotatedAt: null, daysSince: null }] }));
  assert.equal(never.sections.find((s) => s.id === "rotation")!.status, "attention");
  const future = maintenanceReport(clean({ rotation: [{ kind: "x", label: "Provider key (future)", status: "never_recorded", lastRotatedAt: null, daysSince: null }] as ReportInput["rotation"] }));
  assert.equal(future.sections.find((s) => s.id === "rotation")!.status, "ok");
});

test("an unreadable disk is worth a look, not fine", () => {
  const r = maintenanceReport(clean({ storage: { level: "unknown", freeBytes: null, totalBytes: null, dbBytes: 0 } }));
  assert.equal(r.sections[0]!.status, "attention");
  assert.match(r.sections[0]!.lines[0]!, /could not be read/);
});

test("Markdown carries the verdict, every section and a UTC time", () => {
  const md = reportMarkdown(maintenanceReport(clean({ dependencies: { total: 2, findings: [{ name: "left-pad", spec: "^1.0.0", issue: "Not pinned." }] } })));
  assert.match(md, /^# Mission Control maintenance report\n\nGenerated 2026-12-10 03:00 UTC\./);
  assert.match(md, /\*\*Worth a look\.\*\* See dependencies\./);
  assert.match(md, /## Dependencies: Worth a look\n\n- left-pad \(\^1\.0\.0\): Not pinned\./);
  assert.equal((md.match(/^## /gm) ?? []).length, 6);
});
