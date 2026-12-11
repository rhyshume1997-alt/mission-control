import { z } from "zod";
import { CONTACT_STATES, COVERAGE_KEYS, PROVENANCES, RINGS } from "./radar.ts";
import { SEVERITIES } from "./rules.ts";

/** The shape the radar and observatory endpoints answer with. The page parses every response with these before drawing it. */
const severity = z.enum(SEVERITIES);
const incidentState = z.enum(["open", "acknowledged", "resolved"]);
export const contactSchema = z.strictObject({
  id: z.string().min(1).max(120), recordId: z.string().min(1).max(120), kind: z.enum(["collector", "worker", "tailnet_device", "incident"]),
  name: z.string().max(300), ring: z.enum(RINGS), state: z.enum(CONTACT_STATES), presence: z.enum(["reporting", "stale", "offline"]).nullable(),
  acknowledged: z.boolean().nullable(), severity: severity.nullable(), firstSeen: z.number().nullable(), firstSeenBasis: z.string().max(200),
  lastSeen: z.number().nullable(), source: z.string().max(300), reason: z.string().max(500),
  related: z.array(z.strictObject({ id: z.string(), title: z.string().max(300), severity, state: incidentState })).max(300),
  incidentState: incidentState.nullable(), summary: z.string().max(500).nullable(),
});
export const radarSchema = z.strictObject({
  provenance: z.enum(PROVENANCES), at: z.number(), contacts: z.array(contactSchema).max(1000),
  notes: z.array(z.strictObject({ kind: z.enum(["inventory_history_unavailable", "inventory_truncated"]), collectorId: z.string(), text: z.string().max(600) })).max(100),
  counts: z.strictObject({ reporting: z.number(), stale: z.number(), offline: z.number(), unknown: z.number(), incident: z.number() }),
});
const counts = z.strictObject({ info: z.number(), low: z.number(), medium: z.number(), high: z.number(), critical: z.number() });
export const observatorySchema = z.strictObject({
  provenance: z.enum(PROVENANCES), at: z.number(),
  incidents: z.array(z.strictObject({ windowLabel: z.string(), windowMs: z.number(), total: z.number(), bySeverity: counts })),
  openNow: z.strictObject({ total: z.number(), bySeverity: counts }),
  hosts: z.array(z.strictObject({
    id: z.string(), name: z.string(), platform: z.enum(["windows", "ubuntu"]), freshness: z.enum(["fresh", "stale", "never"]),
    lastSeenAt: z.number().nullable(), ageMs: z.number().nullable(),
    hourly: z.array(z.strictObject({ startsAt: z.number(), records: z.number(), state: z.enum(["records", "missing", "unretained", "not_registered"]) })).length(24),
    missingHours: z.number(), unretainedHours: z.number(), failureRecords: z.number(),
    coverage: z.array(z.strictObject({ key: z.enum(COVERAGE_KEYS), label: z.string(), reported: z.boolean().nullable() })),
    coverageAsOf: z.number().nullable(),
  })),
});
export type RadarResponse = z.infer<typeof radarSchema>;
export type ObservatoryResponse = z.infer<typeof observatorySchema>;
