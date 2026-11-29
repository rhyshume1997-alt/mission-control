export const severities = ["low", "medium", "high", "critical"] as const;
export type Severity = (typeof severities)[number];
export const incidentStates = ["open", "acknowledged", "resolved"] as const;
export type IncidentState = (typeof incidentStates)[number];
const next: Record<IncidentState, IncidentState[]> = { open: ["acknowledged", "resolved"], acknowledged: ["resolved", "open"], resolved: ["open"] };
export const canMove = (from: IncidentState, to: IncidentState) => next[from].includes(to);
