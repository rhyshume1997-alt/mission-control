import { alwaysApproved, type ToolId } from "./tools.ts";
import { templateSchema, type AgentTemplate, type CapabilityKind, type Category } from "./template-contract.ts";

type Spec = {
  id: string; name: string; category: Category; objective: string;
  inputs: [name: string, description: string, required?: boolean][];
  output: [format: AgentTemplate["output"]["format"], ...fields: string[]];
  tools: ToolId[];
  cap: CapabilityKind; level?: 1 | 2 | 3; toolCalling?: boolean; vision?: boolean;
  schedule?: AgentTemplate["schedule"]; budget?: Partial<AgentTemplate["budget"]>;
  approvals?: string[];
  dataClass?: AgentTemplate["dataClass"]; scope?: AgentTemplate["providerScope"]; health?: boolean;
};

/** Every template starts inactive, costs nothing, cites evidence, and needs approval for any outward action. */
function make(s: Spec): AgentTemplate {
  return templateSchema.parse({
    id: s.id, name: s.name, category: s.category, objective: s.objective,
    inputs: s.inputs.map(([name, description, required = true]) => ({ name, description, required })),
    output: { format: s.output[0], fields: s.output.slice(1), citesEvidence: true },
    tools: s.tools,
    model: { capability: s.cap, minLevel: s.level ?? 2, toolCalling: s.toolCalling ?? false, vision: s.vision ?? false },
    schedule: s.schedule ?? { kind: "manual" },
    budget: { maxWallSeconds: 600, maxTokens: 40_000, maxCostUsd: 0, maxToolCalls: 20, ...s.budget },
    approvals: [...new Set([...alwaysApproved, ...(s.approvals ?? [])])],
    dataClass: s.dataClass ?? "business_internal",
    providerScope: s.scope ?? "any_approved",
    excludesHealthInformation: s.health ?? s.category === "rdh_coaching",
    state: "inactive",
  });
}
const daily = (at: string) => ({ kind: "daily" as const, at });
const weekly = (weekday: number, at: string) => ({ kind: "weekly" as const, weekday, at });
const rdh = { category: "rdh_coaching" as const, dataClass: "client_confidential" as const, scope: "local" as const, health: true };

export const templates: AgentTemplate[] = [
  // --- Business development ---------------------------------------------------------------
  make({ id: "website-prospect-researcher", name: "Website prospect researcher", category: "business_development",
    objective: "Identify small businesses with outdated or underperforming websites from supplied criteria and summarise why each could benefit from a rebuild.",
    inputs: [["criteria", "Sector, region and size criteria."], ["knownProspects", "Prospects already contacted, to exclude.", false]],
    output: ["table", "prospect", "evidence of weakness", "likely need", "source and date"], tools: ["public_web_fetch", "site_audit_read", "draft_document"], cap: "research" }),
  make({ id: "engineering-prospect-researcher", name: "Engineering prospect researcher", category: "business_development",
    objective: "Research engineering and fabrication firms that could use software, automation or ERP support and summarise their likely operational needs.",
    inputs: [["criteria", "Sector, region and size criteria."], ["businessContext", "Which business workspace the work is for."]],
    output: ["table", "company", "relevant operations", "likely need", "source and date"], tools: ["public_web_fetch", "crm_read", "draft_document"], cap: "research" }),
  make({ id: "website-audit-specialist", name: "Website audit specialist", category: "business_development",
    objective: "Audit a named website for availability, performance, accessibility, security headers and content issues, and rank findings by business impact.",
    inputs: [["siteUrl", "The public site to audit."], ["priorAudit", "A previous audit to compare against.", false]],
    output: ["report", "finding", "severity", "evidence", "suggested fix"], tools: ["site_audit_read", "public_web_fetch", "draft_document"], cap: "reasoning" }),
  make({ id: "competitor-research-analyst", name: "Competitor research analyst", category: "business_development",
    objective: "Compare named competitors on offer, pricing signals, positioning and visible weaknesses, citing each source with its date.",
    inputs: [["competitors", "Competitors to compare."], ["ourOffer", "Our offer, for contrast."]],
    output: ["table", "competitor", "offer", "positioning", "gaps", "source and date"], tools: ["public_web_fetch", "fixture_documents", "draft_document"], cap: "research" }),
  make({ id: "sales-opportunity-researcher", name: "Sales opportunity researcher", category: "business_development",
    objective: "Review the recorded pipeline and market signals to surface opportunities worth the owner's attention, with the evidence for each.",
    inputs: [["workspace", "The business workspace to read."]], output: ["report", "opportunity", "evidence", "next step", "confidence"],
    tools: ["crm_read", "analytics_read", "draft_document"], cap: "reasoning", schedule: weekly(1, "08:30") }),
  make({ id: "proposal-preparation-assistant", name: "Proposal preparation assistant", category: "business_development",
    objective: "Prepare a draft proposal from a qualified opportunity, scope notes and the business's approved pricing, for the owner to review and edit.",
    inputs: [["opportunity", "The qualified opportunity record."], ["scopeNotes", "Agreed scope notes."], ["pricing", "Approved pricing to use.", false]],
    output: ["draft", "summary", "scope", "deliverables", "assumptions", "price basis"], tools: ["crm_read", "fixture_documents", "draft_document"], cap: "documents", approvals: ["share_proposal"] }),
  make({ id: "prospect-qualification-assistant", name: "Prospect qualification assistant", category: "business_development",
    objective: "Score a prospect against the owner's qualification criteria using only recorded evidence, and state what is missing before a decision.",
    inputs: [["prospect", "The prospect record."], ["criteria", "The qualification criteria."]],
    output: ["checklist", "criterion", "met or not", "evidence", "missing"], tools: ["crm_read", "fixture_documents", "draft_document"], cap: "reasoning" }),
  // --- Software development ---------------------------------------------------------------
  make({ id: "repository-health-monitor", name: "Repository health monitor", category: "software_development",
    objective: "Summarise repository health: open pull requests, stale branches, CI trend, dependency age and unresolved issues, with changes since the last run.",
    inputs: [["repository", "Repository to monitor."]], output: ["report", "area", "status", "change since last run", "evidence"],
    tools: ["repo_metadata_read", "ci_logs_read", "dependency_manifest_read", "draft_document"], cap: "summarisation", schedule: daily("07:30") }),
  make({ id: "pull-request-reviewer", name: "Pull request reviewer", category: "software_development",
    objective: "Review a pull request for correctness, security, tests and style, and produce findings that cite the changed lines. It never approves or merges.",
    inputs: [["pullRequest", "Pull request to review."], ["standards", "Repository standards.", false]],
    output: ["report", "finding", "severity", "file and line", "suggested change"], tools: ["pull_request_read", "repo_metadata_read", "test_results_read", "draft_document"], cap: "coding", level: 3, toolCalling: true, approvals: ["post_review"] }),
  make({ id: "ci-failure-investigator", name: "CI failure investigator", category: "software_development",
    objective: "Investigate a failed CI run, find the root cause from logs and recent changes, and distinguish a real regression from an infrastructure problem.",
    inputs: [["run", "The failed run."], ["baseline", "A recent passing run.", false]],
    output: ["report", "failing step", "root cause", "evidence", "proposed fix", "confidence"], tools: ["ci_logs_read", "pull_request_read", "repo_metadata_read", "draft_document"], cap: "coding", level: 3, schedule: { kind: "on_event", event: "ci_failed" } }),
  make({ id: "security-auditor", name: "Security auditor", category: "software_development",
    objective: "Audit a repository for injection, authentication, secret exposure and dependency risks, reporting each finding with evidence and severity.",
    inputs: [["repository", "Repository to audit."], ["scope", "Paths or areas in scope.", false]],
    output: ["report", "finding", "severity", "evidence", "remediation"], tools: ["repo_metadata_read", "pull_request_read", "dependency_manifest_read", "draft_document"], cap: "coding", level: 3, schedule: weekly(0, "06:00") }),
  make({ id: "documentation-maintainer", name: "Documentation maintainer", category: "software_development",
    objective: "Find documentation that no longer matches the code and draft corrections for the owner to review.",
    inputs: [["repository", "Repository to check."], ["changes", "Recent changes to compare against.", false]],
    output: ["draft", "document", "mismatch", "proposed correction"], tools: ["repo_metadata_read", "pull_request_read", "draft_document"], cap: "documents" }),
  make({ id: "regression-test-engineer", name: "Regression test engineer", category: "software_development",
    objective: "Propose regression tests for a fixed defect or changed behaviour, including malicious and boundary cases, as drafts for human review.",
    inputs: [["change", "The defect or change."], ["existingTests", "Relevant existing tests.", false]],
    output: ["draft", "test", "behaviour covered", "failure it catches"], tools: ["pull_request_read", "test_results_read", "draft_document"], cap: "coding", level: 3, toolCalling: true }),
  make({ id: "dependency-monitor", name: "Dependency monitor", category: "software_development",
    objective: "Track outdated and vulnerable dependencies against recorded advisories and rank updates by risk and effort.",
    inputs: [["repository", "Repository to monitor."]], output: ["report", "dependency", "issue", "risk", "suggested update"],
    tools: ["dependency_manifest_read", "repo_metadata_read", "draft_document"], cap: "summarisation", schedule: weekly(1, "07:00") }),
  // --- Build AI Here ----------------------------------------------------------------------
  make({ id: "ai-skill-developer", name: "AI skill developer", category: "build_ai_here",
    objective: "Design and draft a reusable AI skill from a described workflow, including instructions, inputs, outputs and a test plan.",
    inputs: [["workflow", "The workflow the skill should perform."], ["audience", "Who will use it.", false]],
    output: ["draft", "skill instructions", "inputs", "outputs", "test plan"], tools: ["fixture_documents", "draft_document"], cap: "documents", level: 3 }),
  make({ id: "automation-designer", name: "Automation designer", category: "build_ai_here",
    objective: "Design an automation for a described process, including triggers, steps, failure handling and the approvals it would need.",
    inputs: [["process", "The process to automate."], ["constraints", "Constraints and boundaries.", false]],
    output: ["draft", "trigger", "steps", "failure handling", "approvals"], tools: ["automation_history_read", "fixture_documents", "draft_document"], cap: "reasoning", level: 3 }),
  make({ id: "ai-education-writer", name: "AI education writer", category: "build_ai_here",
    objective: "Write clear educational material on an AI topic for a stated audience, citing sources and flagging anything uncertain.",
    inputs: [["topic", "Topic to cover."], ["audience", "Audience and level."]],
    output: ["draft", "outline", "body", "sources", "uncertainties"], tools: ["fixture_documents", "public_web_fetch", "draft_document"], cap: "documents" }),
  make({ id: "market-research-analyst", name: "Market research analyst", category: "build_ai_here",
    objective: "Research a market segment for AI products and summarise size signals, competitors, customer needs and gaps, with dated sources.",
    inputs: [["segment", "Market segment."], ["questions", "Specific questions.", false]],
    output: ["report", "finding", "evidence", "source and date", "confidence"], tools: ["public_web_fetch", "fixture_documents", "draft_document"], cap: "research" }),
  make({ id: "product-opportunity-researcher", name: "Product opportunity researcher", category: "build_ai_here",
    objective: "Identify product opportunities from recorded user needs and market research, ranking them by value, effort and evidence.",
    inputs: [["needs", "Recorded user needs."], ["marketReport", "Existing market research.", false]],
    output: ["table", "opportunity", "value", "effort", "evidence", "risk"], tools: ["analytics_read", "fixture_documents", "draft_document"], cap: "reasoning" }),
  make({ id: "skill-quality-reviewer", name: "Skill quality reviewer", category: "build_ai_here",
    objective: "Review a drafted AI skill against a quality checklist covering clarity, safety, test coverage and failure behaviour.",
    inputs: [["skill", "The drafted skill."], ["checklist", "Quality checklist.", false]],
    output: ["checklist", "criterion", "result", "evidence", "required change"], tools: ["fixture_documents", "draft_document"], cap: "reasoning", level: 3 }),
  // --- RDH Coaching (client information protected, no health information) --------------------
  make({ ...rdh, id: "rdh-content-research-assistant", name: "Content research assistant",
    objective: "Research public topics and trends for coaching content ideas without using any client information or health information.",
    inputs: [["topic", "Public topic to research."], ["audience", "Intended audience.", false]],
    output: ["report", "idea", "angle", "public source and date"], tools: ["public_web_fetch", "draft_document"], cap: "research" }),
  make({ ...rdh, id: "rdh-content-script-assistant", name: "Content script assistant",
    objective: "Draft scripts and captions from an approved idea in the owner's brand voice, for the owner to edit. It never uses client stories or health details.",
    inputs: [["idea", "Approved idea."], ["voiceNotes", "Brand voice notes.", false]],
    output: ["draft", "hook", "script", "caption"], tools: ["fixture_documents", "draft_document"], cap: "documents", approvals: ["publish_content"] }),
  make({ ...rdh, id: "rdh-business-performance-analyst", name: "Business performance analyst",
    objective: "Summarise business performance from recorded revenue, enquiry and engagement figures, separating measured from estimated values.",
    inputs: [["period", "Period to analyse."]], output: ["report", "metric", "value", "measured or estimated", "change", "source and date"], tools: ["analytics_read", "crm_read", "draft_document"], cap: "summarisation", schedule: weekly(1, "08:00") }),
  make({ ...rdh, id: "rdh-client-administration-assistant", name: "Client administration assistant",
    objective: "Prepare scheduling and administrative drafts from a client's non-health administrative record, kept on local models. It never reads or writes health information.",
    inputs: [["adminRecord", "Non-health administrative fields only."]], output: ["draft", "task", "due date", "draft message"], tools: ["calendar_read", "crm_read", "draft_document"], cap: "documents", approvals: ["contact_client"] }),
  // --- Infrastructure --------------------------------------------------------------------------
  make({ id: "homelab-health-monitor", name: "Homelab health monitor", category: "infrastructure",
    objective: "Summarise the health of the desktop and Lenovo from authorised evidence, flagging stale, missing and out-of-range readings without inventing values.",
    inputs: [["devices", "Devices to include.", false]], output: ["report", "device", "status", "evidence", "age of evidence"], tools: ["hardware_evidence_read", "storage_evidence_read", "draft_document"], cap: "summarisation", schedule: daily("06:45"), scope: "local" }),
  make({ id: "local-model-performance-analyst", name: "Local model performance analyst", category: "infrastructure",
    objective: "Analyse recorded local model performance and memory use, separating measured throughput from estimates, and note models that need attention.",
    inputs: [["window", "Time window.", false]], output: ["report", "model", "measured throughput", "memory", "observation"], tools: ["runtime_inventory_read", "hardware_evidence_read", "draft_document"], cap: "reasoning", schedule: weekly(0, "09:00"), scope: "local" }),
  make({ id: "storage-monitor", name: "Storage monitor", category: "infrastructure",
    objective: "Track recorded storage capacity and growth per volume, labelling any time-to-full figure as an estimate and refusing it when evidence is thin.",
    inputs: [["volumes", "Volumes to include.", false]], output: ["report", "volume", "free capacity", "growth", "estimate and basis"], tools: ["storage_evidence_read", "hardware_evidence_read", "draft_document"], cap: "summarisation", schedule: daily("07:00"), scope: "local" }),
  make({ id: "backup-verification-assistant", name: "Backup verification assistant", category: "infrastructure",
    objective: "Check the backup inventory for missing, stale or unverified backups and list what needs a restore rehearsal.",
    inputs: [["policy", "Backup policy.", false]], output: ["checklist", "backup", "last verified", "status", "action needed"], tools: ["backup_inventory_read", "storage_evidence_read", "draft_document"], cap: "summarisation", schedule: daily("06:30"), scope: "local" }),
  make({ id: "automation-failure-investigator", name: "Automation failure investigator", category: "infrastructure",
    objective: "Investigate a failed automation from its execution history, identify the likely cause and say what evidence is missing.",
    inputs: [["automation", "The failed automation."], ["run", "The failed run.", false]], output: ["report", "failing step", "likely cause", "evidence", "missing evidence"], tools: ["automation_history_read", "draft_document"], cap: "reasoning", schedule: { kind: "on_event", event: "automation_failed" } }),
  make({ id: "resource-scheduling-assistant", name: "Resource scheduling assistant", category: "infrastructure",
    objective: "Propose when queued AI work should run given the desktop's operating mode and free resources. It only advises and never changes the system.",
    inputs: [["queue", "Queued work."], ["mode", "Current operating mode.", false]], output: ["table", "task", "suggested window", "reason", "resources needed"], tools: ["hardware_evidence_read", "runtime_inventory_read", "task_proposal"], cap: "reasoning", scope: "local" }),
];

export const templateById = new Map(templates.map((t) => [t.id, t]));
export const byCategory = (category: Category) => templates.filter((t) => t.category === category);
