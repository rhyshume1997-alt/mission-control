/**
 * Qwen Ops tasks ("ops" kind): the wire format between Mission Control and the Qwen Ops worker on the desktop.
 *
 * A task is a list of steps, each one operation from a closed allowlist with typed parameters. The same list is enforced
 * three times: here when a task is created, by the worker before it asks Qwen, and by tools/qwen-ops/ops/run-op.mjs before
 * anything runs. ops.test.ts checks that this list and the tool's list are the same.
 *
 * Pure: no database, no HTTP.
 */
import { z } from "zod";

const none = z.strictObject({});
const relPath = z.string().min(1).max(200).refine((p) => {
  const parts = p.replace(/\\/g, "/").split("/");
  return parts.every((s) => /^(?!\.)[A-Za-z0-9 _.-]{1,80}$/.test(s) && !s.endsWith(".") && !s.endsWith(" ") && !/^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(s));
}, "a plain path inside the workspace");

/** Operation id → its parameters. Keep in step with tools/qwen-ops/lib/allowlist.mjs. */
export const opParams = {
  "probe.health": none, "probe.worker": none, "probe.resources": none, "probe.homelab": none, "probe.config": none,
  "windows.defender_status": none, "windows.security_center": none, "windows.firewall_profiles": none,
  "windows.event_counts": z.strictObject({ hours: z.number().int().min(1).max(168).optional() }),
  "windows.services": none, "windows.update_status": none, "windows.disk": none, "windows.memory": none, "tailscale.status": none,
  "workspace.list": z.strictObject({ path: relPath.optional() }),
  "workspace.read": z.strictObject({ path: relPath, maxBytes: z.number().int().min(1).max(200_000).optional() }),
  // eslint-disable-next-line no-control-regex -- refusing control characters is the point
  "workspace.write": z.strictObject({ path: relPath, text: z.string().max(100_000).refine((t) => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(t), "no control characters") }),
  "repo.npm_test": z.strictObject({ repo: z.string().regex(/^[a-z][a-z0-9-]{1,31}$/), script: z.enum(["test", "test:mission", "test:template", "test:collectors"]).optional() }),
} as const;
export type OpId = keyof typeof opParams;
export const opIds = Object.keys(opParams) as OpId[];
/** Operations that cannot change anything. Only these may run on Sys's standing authority without the owner's approval. */
export const readOnlyOps: readonly OpId[] = opIds.filter((id) => id !== "workspace.write" && id !== "repo.npm_test");

export const opsLimits = {
  steps: 12,
  titleChars: 120,
  evidenceChars: 2000,
  /** A lease lasts this long from claim or from each step's start check. A step may take up to six minutes. */
  leaseMs: 10 * 60_000,
  perStepMs: 7 * 60_000,
  enrolmentMs: 15 * 60_000,
  bodyBytes: 64 * 1024,
  requestsPerMinute: 60,
} as const;

export const stepSchema = z.strictObject({ op: z.string().max(60), params: z.record(z.string(), z.unknown()).default({}) })
  .superRefine((s, ctx) => {
    const schema = (opParams as Record<string, z.ZodType>)[s.op];
    if (!schema || !Object.hasOwn(opParams, s.op)) { ctx.addIssue({ code: "custom", message: "not on the allowlist" }); return; }
    if (!schema.safeParse(s.params).success) ctx.addIssue({ code: "custom", message: "parameters do not match the operation" });
  });
export type OpsStep = { op: OpId; params: Record<string, unknown> };

export const createTaskRequest = z.strictObject({
  title: z.string().min(1).max(opsLimits.titleChars),
  steps: z.array(stepSchema).min(1).max(opsLimits.steps),
});

export const opsWorkerIdSchema = z.string().regex(/^ow-[a-z0-9]{6,40}$/);
const leaseAuth = { leaseId: z.string().regex(/^ol-[a-f0-9]{20}$/), leaseToken: z.string().regex(/^[A-Za-z0-9_-]{32,128}$/) };
export const opsEnrolRequest = z.strictObject({ token: z.string().regex(/^[A-Za-z0-9_-]{32,128}$/), name: z.string().regex(/^[A-Za-z0-9 ._-]{1,40}$/) });
export const opsClaimRequest = z.strictObject({ ramFreeGB: z.number().min(0).max(4096).optional() });
export const opsStartRequest = z.strictObject({ ...leaseAuth, step: z.number().int().min(0).max(opsLimits.steps - 1) });
export const stepStatuses = ["verified", "unverified", "failed", "refused"] as const;
export type StepStatus = (typeof stepStatuses)[number];
export const stepResultSchema = z.strictObject({ op: z.string().max(60), status: z.enum(stepStatuses), evidence: z.string().max(opsLimits.evidenceChars) });
export type StepResult = z.infer<typeof stepResultSchema>;
export const opsCompleteRequest = z.strictObject({ ...leaseAuth, steps: z.array(stepResultSchema).max(opsLimits.steps) });
export const opsFailRequest = z.strictObject({ ...leaseAuth, reason: z.string().max(300) });

/** A task's state from its graded steps: failed if any failed or was refused, done only if every step is verified. */
export function gradeTask(statuses: readonly StepStatus[]): "done" | "unverified" | "failed" {
  if (statuses.length === 0) return "unverified";
  if (statuses.some((s) => s === "failed" || s === "refused")) return "failed";
  return statuses.every((s) => s === "verified") ? "done" : "unverified";
}
