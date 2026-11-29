import { capabilities, type Capability } from "./capabilities.ts";

export type Progress = { capability: string; acknowledged: number[]; approved: boolean };
export type Gate = { canApprove: boolean; reasons: string[] };
export const confirmationFor = (id: string) => `COMMISSION ${id}`;

/**
 * Whether the owner may record a commissioning approval. Approval is a record of the owner's decision. It enables nothing:
 * the host flag or gate that actually switches the capability on stays separate and manual.
 */
export function approvalGate(c: Capability, p: Progress, facts: { on: boolean }): Gate {
  const reasons: string[] = [];
  if (!c.commissionable) reasons.push("This capability cannot be commissioned in this release.");
  for (let i = 0; i < c.prerequisites.length; i++) if (!p.acknowledged.includes(i)) reasons.push(`Prerequisite not reviewed: ${c.prerequisites[i]}`);
  if (!facts.on) reasons.push("The capability is not switched on. Switch it on yourself first, then record the approval.");
  if (p.approved) reasons.push("Already approved.");
  return { canApprove: reasons.length === 0, reasons };
}
export const byId = new Map(capabilities.map((c) => [c.id, c]));
