/**
 * Prospect and competitor research briefs. The brief is fixed text: the owner supplies only short sector-level criteria
 * or business names, which are checked here and inserted verbatim. It never carries enquiry data, and it tells the agent
 * to work on public, business-level information only and to label what it could not confirm.
 */
export const researchKinds = ["prospect", "competitor"] as const;
export type ResearchKind = (typeof researchKinds)[number];

/** Which agent template does each kind of work. */
export const researchTemplate: Record<ResearchKind, string> = { prospect: "website-prospect-researcher", competitor: "competitor-research-analyst" };

/** Refuses text that looks like a person's contact detail. Business and sector names only. */
export function checkSubject(raw: string): { ok: true; subject: string } | { ok: false; reason: string } {
  const subject = raw.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  if (subject.length < 3 || subject.length > 300) return { ok: false, reason: "Give between 3 and 300 characters." };
  if (/@/.test(subject)) return { ok: false, reason: "Do not include email addresses. Name businesses or sectors only." };
  if (/\+?\d[\d\s().-]{7,}\d/.test(subject)) return { ok: false, reason: "Do not include phone numbers." };
  if (/https?:\/\/[^\s/]*@/i.test(subject)) return { ok: false, reason: "Do not include links with sign-in details." };
  return { ok: true, subject };
}

export function researchBrief(kind: ResearchKind, subject: string): { title: string; input: string } {
  const common = [
    "Synthetic brief for Digital Growth Studio. Work only from public, business-level information. Do not research, name or profile private individuals. Do not contact anyone.",
    "Cite each source with its date. Say plainly what you could not confirm. Mark every claim you are unsure of as unverified.",
    "Your output is a draft for the owner to review. It is agent-written and has not been checked.",
  ];
  if (kind === "prospect") {
    return { title: "Growth research: prospects (synthetic brief)", input: [...common, `Task: find small businesses that match these criteria and could benefit from a better website. Criteria: ${subject}`, "Return a table: prospect, evidence of weakness, likely need, source and date."].join("\n\n") };
  }
  return { title: "Growth research: competitors (synthetic brief)", input: [...common, `Task: compare these competitors on offer, pricing signals, positioning and visible weaknesses. Competitors: ${subject}`, "Return a table: competitor, offer, positioning, gaps, source and date."].join("\n\n") };
}
