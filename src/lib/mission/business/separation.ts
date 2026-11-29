export const dataClasses = ["public", "business_internal", "client_confidential", "financial", "credential"] as const;
export type DataClass = (typeof dataClasses)[number];

/** The class of each kind of record. Unknown kinds are treated as the most sensitive record class. */
export const classOf: Record<string, DataClass> = {
  repositories: "business_internal", deployments: "business_internal", uptime: "business_internal", automations: "business_internal", tasks: "business_internal",
  deadlines: "business_internal", revenue: "financial", pipeline: "financial", clients: "client_confidential", credentials: "credential", secrets: "credential",
};
export const classify = (kind: string): DataClass => classOf[kind] ?? "client_confidential";

export type TransferDecision = { allowed: boolean; reason: string; needs: "nothing" | "typed_confirmation" | "never" };
export const confirmationFor = (kind: string, from: string, to: string) => `TRANSFER ${kind} ${from} to ${to}`;

/**
 * Whether data of `kind` may move between workspaces. Credentials never move. Anything else crossing a workspace
 * boundary needs the owner to type the exact confirmation. Staying within a workspace is always allowed.
 */
export function transferDecision(kind: string, from: string, to: string, confirm: string | undefined): TransferDecision {
  if (from === to) return { allowed: true, reason: "Same workspace.", needs: "nothing" };
  const cls = classify(kind);
  if (cls === "credential") return { allowed: false, reason: "Credentials are never transferred between workspaces.", needs: "never" };
  if (confirm !== confirmationFor(kind, from, to)) return { allowed: false, reason: `${cls.replaceAll("_", " ")} data stays in its workspace unless you type: ${confirmationFor(kind, from, to)}`, needs: "typed_confirmation" };
  return { allowed: true, reason: "Approved by the owner for this one transfer.", needs: "typed_confirmation" };
}
