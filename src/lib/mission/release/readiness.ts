export type ReadinessFacts = { collectors: number; backups: number; rehearsalOk: boolean; configCritical: number; gatesOpen: string[]; commissioned: number; incidentsOpen: number; stopEngaged: boolean };
export type Step = { id: string; label: string; done: boolean; detail: string; page: string };
/** A live checklist of what a new installation still needs. It reads state; it changes nothing. */
export function readiness(f: ReadinessFacts): Step[] {
  return [
    { id: "collector", label: "Enrol at least one collector", done: f.collectors > 0, detail: f.collectors > 0 ? `${f.collectors} enrolled.` : "No collector is enrolled, so fleet figures are not real.", page: "/devices" },
    { id: "backup", label: "Take a backup", done: f.backups > 0, detail: f.backups > 0 ? `${f.backups} in the inventory.` : "No backup has been taken.", page: "/storage" },
    { id: "rehearsal", label: "Rehearse a restore", done: f.rehearsalOk, detail: f.rehearsalOk ? "A restore rehearsal has passed." : "An untested backup is not a recovery plan.", page: "/storage" },
    { id: "config", label: "Resolve critical configuration findings", done: f.configCritical === 0, detail: f.configCritical === 0 ? "No critical findings." : `${f.configCritical} critical finding(s).`, page: "/storage" },
    { id: "gates", label: "Review every open gate", done: f.gatesOpen.length === 0 || f.commissioned > 0, detail: f.gatesOpen.length ? `Open: ${f.gatesOpen.join(", ")}.` : "Every gate is closed (the default).", page: "/settings" },
    { id: "incidents", label: "No unresolved incidents", done: f.incidentsOpen === 0, detail: f.incidentsOpen === 0 ? "None open." : `${f.incidentsOpen} open.`, page: "/storage" },
    { id: "stop", label: "Global stop released", done: !f.stopEngaged, detail: f.stopEngaged ? "Global stop is engaged: no agent work can start." : "Not engaged.", page: "/agents" },
  ];
}
