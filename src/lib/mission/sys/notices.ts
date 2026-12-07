/**
 * Sys's notices to Ozo, as Ozo sees them: closed fields only (incident number, rule id, severity, classification, when,
 * and whether it was opened or seen again). Nothing a collector wrote ever reaches Ozo this way. Pure: no database.
 */
import type { Classification, Severity } from "./rules.ts";

export type OzoNotice = { at: number; incidentId: string; ruleId: string; severity: Severity; classification: Classification; occurrence: number; kind: "opened" | "returned" };

const ID = /^si-[a-f0-9]{12}$/;
const RULE = /^[a-z_]+\.[a-z_]+$/;

/** A short plain-text digest for Ozo's context, newest first, within `maxBytes`. Null when there is nothing to say. */
export function noticeDigest(notices: readonly OzoNotice[], now: number, maxBytes = 1200, windowMs = 7 * 86_400_000): string | null {
  const recent = notices.filter((n) => now - n.at <= windowMs && ID.test(n.incidentId) && RULE.test(n.ruleId)).sort((a, b) => b.at - a.at);
  if (!recent.length) return null;
  const ago = (t: number) => { const m = Math.max(0, Math.round((now - t) / 60_000)); return m < 120 ? `${m} min ago` : `${Math.round(m / 60)} h ago`; };
  const lines = [`Security notices from Sys in the last 7 days (${recent.length}; closed fields only; open the Security page for evidence):`];
  let out = lines[0]!;
  for (const n of recent) {
    const line = `- ${n.incidentId}: ${n.severity} ${n.classification.replaceAll("_", " ")}, rule ${n.ruleId}, ${n.kind === "returned" ? "seen again" : "opened"} ${ago(n.at)}`;
    const next = `${out}\n${line}`;
    if (new TextEncoder().encode(next).length > maxBytes) return `${out}\n(older notices omitted)`;
    out = next;
  }
  return out;
}

/**
 * Ozo's attached activity is limited to 2,048 bytes. Sys's notices go first and are kept whole (they are at most 700
 * bytes here); the agents' digest is cut at a line boundary to fit the rest.
 */
export function combineActivity(agentDigest: string | null, notices: string | null, maxBytes = 2000): string | null {
  const bytes = (s: string) => new TextEncoder().encode(s).length;
  if (!agentDigest) return notices;
  if (!notices) return agentDigest;
  const room = maxBytes - bytes(notices) - 2;
  let agents = agentDigest;
  if (bytes(agents) > room) {
    const kept: string[] = [];
    for (const line of agentDigest.split("\n")) {
      const next = [...kept, line, "(more agent activity omitted)"].join("\n");
      if (bytes(next) > room) break;
      kept.push(line);
    }
    agents = kept.length ? [...kept, "(more agent activity omitted)"].join("\n") : "";
  }
  return agents ? `${notices}\n\n${agents}` : notices;
}
