/**
 * The maintenance report: one page that gathers what the Backups page's checks already found, plus the health watch's
 * current problems, into a verdict and a short list per area. Pure: it reads nothing and changes nothing.
 */
import type { Finding } from "./backup-plan.ts";
import type { ConfigFinding } from "./config-check.ts";
import type { DependencyFinding } from "./dependencies.ts";
import type { HealthCondition, Unchecked } from "./health-watch.ts";
import type { RotationStatus } from "./rotation.ts";

export type ReportStatus = "ok" | "attention" | "action";
export type ReportSection = { id: string; title: string; status: ReportStatus; lines: string[] };
export type MaintenanceReport = { generatedAt: number; verdict: ReportStatus; summary: string; sections: ReportSection[] };

export type ReportInput = {
  now: number;
  storage: { level: string; freeBytes: number | null; totalBytes: number | null; dbBytes: number };
  backups: { count: number; findings: Finding[] };
  config: ConfigFinding[];
  dependencies: { total: number; findings: DependencyFinding[] };
  rotation: RotationStatus[];
  /**
   * The health watch's problems right now and the checks it could not make, or null when it could not run. Held:
   * problems still open in the inbox that this check did not see again (no fresh reading yet).
   */
  health: { conditions: HealthCondition[]; unchecked: Unchecked[]; held?: { subject: string; severity: string; title: string }[] } | null;
};

const rank: Record<ReportStatus, number> = { ok: 0, attention: 1, action: 2 };
const worst = (all: ReportStatus[]): ReportStatus => all.reduce<ReportStatus>((a, b) => (rank[b] > rank[a] ? b : a), "ok");
const fromSeverity = (s: string): ReportStatus => (s === "critical" ? "action" : s === "attention" || s === "warning" ? "attention" : "ok");
const gib = (n: number) => `${(n / 1024 ** 3).toFixed(1)} GiB`;
const mib = (n: number) => `${(n / 1024 ** 2).toFixed(1)} MiB`;

export function maintenanceReport(input: ReportInput): MaintenanceReport {
  const sections: ReportSection[] = [];

  const s = input.storage;
  const diskStatus: ReportStatus = s.level === "critical" ? "action" : s.level === "warning" || s.level === "unknown" ? "attention" : "ok";
  sections.push({
    id: "disk",
    title: "Disk and database",
    status: diskStatus,
    lines: [
      s.freeBytes !== null && s.totalBytes ? `${gib(s.freeBytes)} free of ${gib(s.totalBytes)} on the data disk (${Math.round((s.freeBytes / s.totalBytes) * 100)}%).` : "Free space on the data disk could not be read.",
      `The database takes ${mib(s.dbBytes)}, including its write-ahead log.`,
    ],
  });

  const backupProblems = input.backups.findings.filter((f) => f.severity === "attention" || f.severity === "critical");
  sections.push({
    id: "backups",
    title: "Backups",
    status: worst(input.backups.findings.map((f) => fromSeverity(f.severity))),
    lines: backupProblems.length ? backupProblems.map((f) => f.text) : [`${input.backups.count} backup${input.backups.count === 1 ? "" : "s"} kept; nothing needs doing.`],
  });

  // A live capability switched on is a deliberate choice, so it is listed but does not count against the verdict.
  const live = input.config.filter((f) => f.id.startsWith("live-"));
  const configProblems = input.config.filter((f) => !f.id.startsWith("live-") && (f.severity === "attention" || f.severity === "critical"));
  sections.push({
    id: "config",
    title: "Configuration",
    status: worst(configProblems.map((f) => fromSeverity(f.severity))),
    lines: [
      ...(configProblems.length ? configProblems.map((f) => f.text) : ["No configuration problems found."]),
      ...(live.length ? [`Switched on: ${live.map((f) => f.id.slice(5)).join(", ")}.`] : []),
    ],
  });

  // Procedures marked "(future)" cover credentials that do not exist yet, so they are listed but never counted.
  const future = (r: RotationStatus) => /\(future\)/.test(r.label);
  const overdue = input.rotation.filter((r) => r.status === "overdue");
  const due = input.rotation.filter((r) => r.status === "due");
  const never = input.rotation.filter((r) => r.status === "never_recorded");
  const counted = [...overdue, ...due, ...never].filter((r) => !future(r));
  const rotationLines = [
    ...overdue.map((r) => `${r.label}: overdue (${r.daysSince} days since the last recorded change).`),
    ...due.map((r) => `${r.label}: due (${r.daysSince} days).`),
    ...(never.length ? [`Never recorded: ${never.map((r) => r.label).join(", ")}.`] : []),
  ];
  sections.push({
    id: "rotation",
    title: "Passwords and keys",
    status: counted.length ? "attention" : "ok",
    lines: rotationLines.length ? rotationLines : ["Every recorded change is within its interval."],
  });

  const deps = input.dependencies;
  sections.push({
    id: "dependencies",
    title: "Dependencies",
    status: deps.findings.length ? "attention" : "ok",
    lines: deps.findings.length
      ? deps.findings.map((f) => `${f.name} (${f.spec}): ${f.issue}`)
      : [`All ${deps.total} dependencies are pinned to exact versions. Vulnerability checks run in the repository's CI audit.`],
  });

  const h = input.health;
  const notChecked = h ? [...new Set(h.unchecked.map((u) => u.reason))] : [];
  const seen = new Set(h?.conditions.map((c) => c.subject) ?? []);
  const held = (h?.held ?? []).filter((x) => x.severity !== "info" && !seen.has(x.subject));
  sections.push({
    id: "health",
    title: "Live health",
    status: h === null ? "attention" : worst([...[...h.conditions, ...held].map((c): ReportStatus => (c.severity === "critical" ? "action" : "attention")), ...(notChecked.length ? (["attention"] as const) : [])]),
    lines: h === null
      ? ["The health checks could not run."]
      : [
          ...h.conditions.map((c) => `${c.title}. ${c.message}`),
          ...held.map((x) => `Still open, awaiting confirmed recovery: ${x.title.replace(/^Still: /, "")}.`),
          ...notChecked.map((r) => `Not checked: ${r}`),
          ...(h.conditions.length || held.length || notChecked.length ? [] : ["Every check ran and found no disk, collector or container problem."]),
        ],
  });

  const verdict = worst(sections.map((x) => x.status));
  const flagged = sections.filter((x) => x.status !== "ok").map((x) => x.title.toLowerCase());
  const summary = verdict === "ok" ? "Nothing needs doing." : `See ${flagged.join(", ")}.`;
  return { generatedAt: input.now, verdict, summary, sections };
}

const label: Record<ReportStatus, string> = { ok: "OK", attention: "Worth a look", action: "Needs action" };

/** The report as Markdown, for saving or pasting. Times are UTC so the file reads the same anywhere. */
export function reportMarkdown(r: MaintenanceReport): string {
  const out = [`# Mission Control maintenance report`, "", `Generated ${new Date(r.generatedAt).toISOString().replace("T", " ").slice(0, 16)} UTC.`, "", `**${label[r.verdict]}.** ${r.summary}`, ""];
  for (const s of r.sections) {
    out.push(`## ${s.title}: ${label[s.status]}`, "", ...s.lines.map((l) => `- ${l}`), "");
  }
  return out.join("\n");
}
