/**
 * Ozo v9: what free text can become. Pure rules, no I/O, and NOTHING here can create work. The language endpoint returns only one of three things:
 *
 *   - a WORK DRAFT: prefilled fields (project, kind of work, a compatible tool, a description, read-only access) for the owner to edit;
 *   - a NOTE DRAFT: a project and the text of a personal note;
 *   - a CLARIFICATION: a fixed question, with options when there are any, and whatever fields could be filled in safely.
 *
 * A draft is not a proposal and has no approval id. It becomes a recorded approval only when the owner submits the structured form, and that
 * submission is judged again from its fields alone (see `workspace-ozo-approvals.ts`). This file imports no execution or approval code, and a test enforces it.
 */
import { resolveRoute, type RouteContext } from "./ozo-route.ts";
import { capability, executorReading, label, policyProjects, projectReading, workKinds, type Clarification, type Executor, type WorkKind } from "./ozo-policy.ts";

export type WorkKindForm = Exclude<WorkKind, "creative_asset">;
export const workKindsForForm: readonly WorkKindForm[] = ["code_change", "code_review", "research", "critique"];
export const toolsForForm: readonly Executor[] = ["claude", "codex", "gemini", "grok"];
/** What the work is called to the owner. Read-only code work is "prepare suggested changes": nothing is implemented. */
export const workKindLabel: Record<WorkKindForm, string> = { code_change: "Prepare suggested changes (read only)", code_review: "Review code", research: "Research", critique: "Critique" };

export type Alternative = { workKind: WorkKindForm; executor: Executor; label: string };
export type WorkDraft = {
  kind: "work_draft";
  project: string | null; workKind: WorkKindForm | null; executor: Executor | null; description: string; access: "read_only";
  /** Set when the words ask for the last reply to be carried on: the reply it would carry, which the server checks again on submission. */
  forwardedExecutionId: string | null;
  /** Fields still to be chosen before the form can be submitted. */
  missing: Array<"project" | "workKind" | "executor" | "description">;
  /** Plain reason this cannot be submitted (a tool that has not passed containment verification). Never worked round by substituting another tool. */
  unavailable: string | null;
  /** Permitted alternative operations the owner may pick; none is chosen for them. */
  alternatives: Alternative[];
  note: string;
  /** For a carried-on reply: where it came from and what it says, so the owner reads it before submitting. The destination is `project`. */
  source: { executor: Executor | null; project: string | null; preview: string; truncated: boolean; full: string } | null;
};
export type NoteDraft = { kind: "note_draft"; project: string; description: string; access: "read_only"; note: string; /** Why this cannot be submitted (a private conversation). */ unavailable: string | null };
export type Prefill = { project: string | null; workKind: WorkKindForm | null; executor: Executor | null; description: string };
export type ClarificationDraft = { kind: "clarification"; question: string; clarify?: Clarification; prefill: Prefill | null; /** Creative work: the owner can have a prompt prepared locally, which starts nothing. */ localPrompt: boolean };
export type Draft = WorkDraft | NoteDraft | ClarificationDraft;

/** Whether a tool has passed containment verification. The host supplies the one table (delegation-clearance.ts); this module only asks. */
export type Clearance = (executor: Executor) => boolean;
export const unavailableText = (executor: Executor) => `Submission unavailable: ${label(executor)} hasn't passed containment verification.`;
export const compatibleTools = (kind: WorkKindForm): Executor[] => toolsForForm.filter((e) => capability[e] === kind);
/** Operations the owner could pick instead, by what the tools are cleared for. Offered, never chosen for them. */
export const alternativesFor = (current: WorkKindForm | null, cleared: Clearance): Alternative[] =>
  workKindsForForm.filter((k) => k !== current).flatMap((k) => compatibleTools(k).filter(cleared).map((e) => ({ workKind: k, executor: e, label: `${workKindLabel[k]} with ${label(e)}` })));

const prefillOf = (text: string): Prefill => {
  const named = projectReading(text).named, kinds = workKinds(text), asked = executorReading(text).asked.filter((e) => (toolsForForm as readonly string[]).includes(e));
  const workKind = kinds.length === 1 ? kinds[0]! : null;
  const executor = asked.length === 1 && (!workKind || capability[asked[0]!] === workKind) ? asked[0]! : null;
  return { project: named.length === 1 ? named[0]! : null, workKind: workKind ?? (executor ? (capability[executor] as WorkKindForm) : null), executor, description: text.trim() };
};

export type ReplySource = { executor: Executor | null; project: string | null; reply: string };
const PREVIEW = 1500;
export function buildDraft(text: string, ctx: RouteContext, cleared: Clearance, replyId: string | null, source: ReplySource | null = null): Draft {
  const r = resolveRoute(text, ctx);
  if (r.kind === "paused") return { kind: "clarification", question: r.message, prefill: null, localPrompt: false };
  if (r.kind === "ask") {
    // Only a question about a missing choice carries fields. A refusal (a consequential action, a claimed approval, a conflict) carries none.
    return { kind: "clarification", question: r.question, ...(r.clarify ? { clarify: r.clarify } : {}), prefill: r.clarify ? prefillOf(text) : null, localPrompt: false };
  }
  const f = r.facts, a = r.action;
  if (!f) return { kind: "clarification", question: "I could not read that as one request. Say which project, which tool and what you want done.", prefill: null, localPrompt: false };
  if (f.operation === "note" && a.type === "note" && f.destination) return { kind: "note_draft", project: f.destination, description: a.text, access: "read_only", unavailable: null, note: "A note starts nothing and schedules no reminder. Any time you mention stays in the note." };
  if (f.operation === "prompt") return { kind: "clarification", question: "That is creative work. I can prepare a prompt for you to copy across yourself. Nothing is sent, started or published.", prefill: null, localPrompt: true };
  const workKind = f.workKind && f.workKind !== "creative_asset" ? f.workKind : null, executor = f.executor;
  const description = a.type === "send" ? a.text : a.type === "forward_last" ? a.note : "";
  const missing: WorkDraft["missing"] = [];
  if (!f.destination) missing.push("project");
  if (!workKind) missing.push("workKind");
  if (!executor) missing.push("executor");
  if (a.type !== "forward_last" && description.trim().length < 10) missing.push("description");
  const unavailable = executor && !cleared(executor) ? unavailableText(executor) : null;
  return {
    kind: "work_draft", project: f.destination, workKind, executor, description, access: "read_only", forwardedExecutionId: a.type === "forward_last" ? replyId : null, missing, unavailable,
    alternatives: unavailable ? alternativesFor(workKind, cleared) : [],
    source: a.type === "forward_last" && source ? { executor: source.executor, project: source.project, preview: source.reply.slice(0, PREVIEW), truncated: source.reply.length > PREVIEW, full: source.reply } : null,
    note: a.type === "forward_last" ? "This carries the last reply on, with your note." : "Nothing is submitted or approved until you submit this form and then approve the card it gives you.",
  };
}
export const knownProject = (p: string) => policyProjects.includes(p);
