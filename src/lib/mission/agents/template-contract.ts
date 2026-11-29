import { z } from "zod";
import { alwaysApproved, forbiddenCapabilities, toolIds, tools } from "./tools.ts";

export const categories = ["business_development", "software_development", "build_ai_here", "rdh_coaching", "infrastructure"] as const;
export type Category = (typeof categories)[number];
export const taskKinds = ["coding", "reasoning", "summarisation", "research", "documents", "automation"] as const;
export type CapabilityKind = (typeof taskKinds)[number];

/** Data classes. Anything holding client information is `client_confidential` and local-only. */
export const dataClasses = ["public", "business_internal", "client_confidential"] as const;

export const templateSchema = z.strictObject({
  id: z.string().regex(/^[a-z][a-z0-9-]{2,47}$/),
  name: z.string().min(3).max(60),
  category: z.enum(categories),
  objective: z.string().min(40).max(400),
  inputs: z.array(z.strictObject({ name: z.string().regex(/^[a-z][a-zA-Z0-9]{1,31}$/), description: z.string().min(8).max(200), required: z.boolean() })).min(1).max(8),
  output: z.strictObject({
    format: z.enum(["report", "checklist", "draft", "briefing", "table"]),
    fields: z.array(z.string().regex(/^[a-z][a-zA-Z0-9 ]{1,40}$/)).min(2).max(10),
    /** Every claim in the output must cite recorded evidence with a timestamp. */
    citesEvidence: z.literal(true),
  }),
  tools: z.array(z.enum(toolIds as [string, ...string[]])).min(1).max(8),
  /** Capability the template needs from a model. Not a provider or model name. */
  model: z.strictObject({
    capability: z.enum(taskKinds),
    minLevel: z.number().int().min(1).max(3),
    /** True when the template needs tool calling from the model. */
    toolCalling: z.boolean(),
    vision: z.boolean(),
  }),
  schedule: z.strictObject({
    kind: z.enum(["manual", "daily", "weekly", "on_event"]),
    /** Local time, 24 hour clock. Meaningful for daily and weekly. */
    at: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional(),
    weekday: z.number().int().min(0).max(6).optional(),
    event: z.string().regex(/^[a-z_]{3,40}$/).optional(),
  }),
  budget: z.strictObject({
    maxWallSeconds: z.number().int().min(30).max(3600),
    maxTokens: z.number().int().min(1000).max(200_000),
    /** Zero for every shipped template. A chargeable run needs an approved budget at run time. */
    maxCostUsd: z.literal(0),
    maxToolCalls: z.number().int().min(1).max(100),
  }),
  approvals: z.array(z.string().regex(/^[a-z_]{3,40}$/)).min(1).max(10),
  dataClass: z.enum(dataClasses),
  /** Where model calls may go for this template. Client data is always `local`. */
  providerScope: z.enum(["local", "any_approved"]),
  /** RDH templates must exclude personal health information. */
  excludesHealthInformation: z.boolean(),
  state: z.literal("inactive"),
});
export type AgentTemplate = z.infer<typeof templateSchema>;

/** Validate invariants that a schema alone cannot express. Returns a list of violations. */
export function templateViolations(t: AgentTemplate): string[] {
  const problems: string[] = [];
  for (const id of t.tools) if (!(id in tools)) problems.push(`${t.id}: unknown tool ${id}`);
  for (const id of t.tools) for (const f of forbiddenCapabilities) if (id === f) problems.push(`${t.id}: forbidden capability ${id}`);
  for (const needed of alwaysApproved) if (!t.approvals.includes(needed)) problems.push(`${t.id}: must require approval for ${needed}`);
  if (t.category === "rdh_coaching") {
    if (!t.excludesHealthInformation) problems.push(`${t.id}: RDH templates must exclude health information`);
    if (t.dataClass !== "client_confidential") problems.push(`${t.id}: RDH templates must be client_confidential`);
    if (t.providerScope !== "local") problems.push(`${t.id}: RDH templates must use local providers only`);
  }
  if (t.dataClass === "client_confidential" && t.providerScope !== "local") problems.push(`${t.id}: client data must stay on local providers`);
  if (t.schedule.kind === "daily" && !t.schedule.at) problems.push(`${t.id}: daily schedule needs a time`);
  if (t.schedule.kind === "weekly" && (t.schedule.at === undefined || t.schedule.weekday === undefined)) problems.push(`${t.id}: weekly schedule needs a time and weekday`);
  if (t.schedule.kind === "on_event" && !t.schedule.event) problems.push(`${t.id}: event schedule needs an event name`);
  if (t.tools.length !== new Set(t.tools).size) problems.push(`${t.id}: duplicate tools`);
  return problems;
}
