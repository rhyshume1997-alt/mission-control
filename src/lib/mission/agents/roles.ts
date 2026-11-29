import { alwaysApproved, type ToolId } from "./tools.ts";
import { routeTask, type Candidate, type RouteContext, type RouteTask } from "./model-routing.ts";
import type { CapabilityKind } from "./template-contract.ts";

export type ModelRef = { providerId: string; modelId: string };
/** Owner configuration for a role. Null primary means the router chooses. Nothing is assigned by default. */
export type RoleAssignment = { primary: ModelRef | null; alternatives: ModelRef[] };

export type Role = {
  id: string;
  name: string;
  responsibility: string;
  capability: CapabilityKind;
  complexity: 1 | 2 | 3;
  needsToolCalling: boolean;
  /** Roles that handle sensitive material never leave local providers. */
  privacy: "local_only" | "any_approved";
  tools: ToolId[];
  budget: { maxWallSeconds: number; maxTokens: number; maxCostUsd: 0; maxToolCalls: number };
  approvals: string[];
};
const role = (r: Omit<Role, "approvals" | "budget"> & { approvals?: string[]; budget?: Partial<Role["budget"]> }): Role => ({
  ...r, budget: { maxWallSeconds: 900, maxTokens: 60_000, maxCostUsd: 0, maxToolCalls: 30, ...r.budget }, approvals: [...new Set([...alwaysApproved, ...(r.approvals ?? [])])],
});

/** Ten configurable roles. None is bound to a provider: the owner assigns models, or the router chooses. */
export const roles: Role[] = [
  role({ id: "chief-operating-officer", name: "Chief operating officer", responsibility: "Prioritise work across businesses and infrastructure, and prepare decisions for the owner.", capability: "reasoning", complexity: 3, needsToolCalling: true, privacy: "any_approved", tools: ["calendar_read", "crm_read", "automation_history_read", "task_proposal", "draft_document"] }),
  role({ id: "software-architect", name: "Software architect", responsibility: "Design systems and review architectural decisions against the repository.", capability: "reasoning", complexity: 3, needsToolCalling: true, privacy: "any_approved", tools: ["repo_metadata_read", "pull_request_read", "draft_document"] }),
  role({ id: "software-developer", name: "Software developer", responsibility: "Implement changes in an isolated workspace and propose them for review.", capability: "coding", complexity: 3, needsToolCalling: true, privacy: "any_approved", tools: ["repo_metadata_read", "pull_request_read", "test_results_read", "draft_document"], approvals: ["post_review"] }),
  role({ id: "security-reviewer", name: "Security reviewer", responsibility: "Review changes and repositories for vulnerabilities and unsafe behaviour.", capability: "coding", complexity: 3, needsToolCalling: true, privacy: "any_approved", tools: ["repo_metadata_read", "pull_request_read", "dependency_manifest_read", "draft_document"] }),
  role({ id: "research-analyst", name: "Research analyst", responsibility: "Gather and summarise evidence with dated sources.", capability: "research", complexity: 2, needsToolCalling: false, privacy: "any_approved", tools: ["public_web_fetch", "fixture_documents", "draft_document"] }),
  role({ id: "creative-director", name: "Creative director", responsibility: "Shape creative direction and review content drafts for the owner.", capability: "documents", complexity: 2, needsToolCalling: false, privacy: "any_approved", tools: ["fixture_documents", "draft_document"] }),
  role({ id: "automation-engineer", name: "Automation engineer", responsibility: "Design and troubleshoot automations and their failure handling.", capability: "automation", complexity: 2, needsToolCalling: true, privacy: "any_approved", tools: ["automation_history_read", "fixture_documents", "draft_document"] }),
  role({ id: "business-development-researcher", name: "Business development researcher", responsibility: "Find and qualify opportunities from recorded evidence.", capability: "research", complexity: 2, needsToolCalling: false, privacy: "any_approved", tools: ["crm_read", "public_web_fetch", "draft_document"] }),
  role({ id: "quality-assurance-engineer", name: "Quality assurance engineer", responsibility: "Design regression tests and verify acceptance criteria.", capability: "coding", complexity: 2, needsToolCalling: true, privacy: "any_approved", tools: ["test_results_read", "pull_request_read", "draft_document"] }),
  role({ id: "content-assistant", name: "Content assistant", responsibility: "Draft content from approved ideas without using client or health information.", capability: "documents", complexity: 1, needsToolCalling: false, privacy: "local_only", tools: ["fixture_documents", "draft_document"] }),
];

export type Resolution = { role: string; chosen: Candidate | null; source: "assigned_primary" | "assigned_alternative" | "routed"; skipped: { ref: ModelRef; reason: string }[]; startsWork: false };

/**
 * Resolve a role to a model. A configured primary is used if it is a viable startable candidate, then each
 * alternative in order, then the router chooses. Different roles can therefore resolve to different
 * models and providers. Resolution recommends only.
 */
export function resolveRole(r: Role, assignment: RoleAssignment, base: Omit<RouteTask, "kind" | "complexity" | "needs" | "privacy">, ctx: RouteContext): Resolution {
  const task: RouteTask = { ...base, kind: r.capability, complexity: r.complexity, needs: { toolCalling: r.needsToolCalling, vision: false }, privacy: r.privacy };
  const result = routeTask(task, ctx);
  const all = [...(result.recommended ? [result.recommended] : []), ...result.alternatives];
  const skipped: Resolution["skipped"] = [];
  const refs: [ModelRef, Resolution["source"]][] = [...(assignment.primary ? [[assignment.primary, "assigned_primary"] as [ModelRef, Resolution["source"]]] : []), ...assignment.alternatives.map((a) => [a, "assigned_alternative"] as [ModelRef, Resolution["source"]])];
  for (const [ref, source] of refs) {
    const hit = all.find((c) => c.providerId === ref.providerId && c.modelId === ref.modelId);
    if (hit?.startable) return { role: r.id, chosen: hit, source, skipped, startsWork: false };
    skipped.push({ ref, reason: hit ? `Not startable: ${hit.requiresApproval.join(", ") || "manual handover"}.` : (result.rejected.find((x) => x.providerId === ref.providerId && x.modelId === ref.modelId)?.reason ?? "Not available.") });
  }
  return { role: r.id, chosen: result.recommended, source: "routed", skipped, startsWork: false };
}
