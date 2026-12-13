export const briefingSections = ["opportunities", "completed", "failedAutomations", "infrastructure", "deadlines", "decisions"] as const;
export type SectionId = (typeof briefingSections)[number];
export type Severity = "info" | "attention" | "urgent";
export type BriefingItem = {
  id: string;
  title: string;
  detail: string;
  /** Where the evidence came from, for citation. */
  source: string;
  /** When the evidence was recorded. Stale evidence is shown but not counted as current. */
  at: number;
  severity?: Severity;
  /** Deadline or decision due time. */
  due?: number;
  origin: "fixture" | "evidence";
};
/** An undefined section means its evidence source is not connected. An empty array means nothing was recorded. */
export type BriefingInput = Partial<Record<SectionId, BriefingItem[]>>;
export type BriefingSection = {
  id: SectionId;
  title: string;
  state: "unavailable" | "empty" | "ok";
  current: (BriefingItem & { overdue: boolean })[];
  stale: BriefingItem[];
};
export type Briefing = { generatedAt: number; headline: string; sections: BriefingSection[]; ownerAttention: number; sourcesUnavailable: SectionId[] };

export const staleAfterMs = 36 * 3_600_000;
const titles: Record<SectionId, string> = {
  opportunities: "Business opportunities", completed: "Completed tasks", failedAutomations: "Failed automations",
  infrastructure: "Infrastructure problems", deadlines: "Project deadlines", decisions: "Decisions for you",
};
const rank: Record<Severity, number> = { urgent: 0, attention: 1, info: 2 };

/** Deterministic. Stale evidence is labelled, never counted, and a missing source is never reported as "all clear". */
export function composeBriefing(input: BriefingInput, now: number): Briefing {
  const sections: BriefingSection[] = briefingSections.map((id) => {
    const items = input[id];
    if (items === undefined) return { id, title: titles[id], state: "unavailable", current: [], stale: [] };
    const fresh = items.filter((i) => now - i.at <= staleAfterMs && i.at <= now + 60_000);
    const old = items.filter((i) => !fresh.includes(i));
    const current = fresh
      .map((i) => ({ ...i, overdue: i.due !== undefined && i.due < now }))
      .sort((a, b) => rank[a.severity ?? "info"] - rank[b.severity ?? "info"] || (a.due ?? Infinity) - (b.due ?? Infinity) || a.id.localeCompare(b.id));
    return { id, title: titles[id], state: current.length || old.length ? "ok" : "empty", current, stale: old.sort((a, b) => b.at - a.at) };
  });
  // Keep demonstration lines visible with their labels, outside both totals.
  const recorded = (section: BriefingSection) => section.current.filter((item) => item.origin === "evidence");
  const attention = sections
    .filter((section) => section.id !== "completed")
    .flatMap(recorded)
    .filter((item) => item.severity === "urgent" || item.severity === "attention" || item.overdue).length;
  const unavailable = sections.filter((s) => s.state === "unavailable").map((s) => s.id);
  const count = (id: SectionId) => recorded(sections.find((s) => s.id === id)!).length;
  return {
    generatedAt: now,
    sections,
    ownerAttention: attention,
    sourcesUnavailable: unavailable,
    headline: `${count("decisions")} decision(s) for you, ${count("failedAutomations")} failed automation(s), ${count("infrastructure")} infrastructure problem(s), ${count("opportunities")} opportunity(ies)${unavailable.length ? `. ${unavailable.length} source(s) not connected.` : "."}`,
  };
}

const h = 3_600_000;
/** Demonstration evidence only. Every item is labelled as a fixture. */
export function briefingFixture(now: number): BriefingInput {
  const f = (id: string, title: string, detail: string, source: string, ago: number, extra: Partial<BriefingItem> = {}): BriefingItem => ({ id, title, detail, source: `${source} (fixture)`, at: now - ago, origin: "fixture", ...extra });
  return {
    opportunities: [f("opp-1", "Engineering firm enquiry", "Qualified against the criteria; two criteria are missing evidence.", "CRM", 5 * h, { severity: "attention" }), f("opp-2", "Website rebuild lead", "Audit shows no HTTPS redirect.", "Site audit", 9 * h)],
    completed: [f("done-1", "Repository health summary", "Produced for the owner's review.", "Agent run", 2 * h), f("done-2", "Dependency report", "Three updates ranked by risk.", "Agent run", 20 * h)],
    failedAutomations: [f("fail-1", "Invoice export workflow", "Failed at step 3. The execution history does not say why.", "Automation history", 3 * h, { severity: "urgent" })],
    infrastructure: [f("infra-1", "Lenovo storage growth", "Free space fell 4 GiB in a day. Too little history for a time-to-full estimate.", "Storage evidence", 4 * h, { severity: "attention" }), f("infra-2", "Desktop hardware reports", "No report for three days.", "Hardware evidence", 80 * h)],
    deadlines: [f("due-1", "Client proposal due", "Draft awaiting your review.", "Calendar", 1 * h, { due: now + 20 * h, severity: "attention" }), f("due-2", "Invoice follow-up", "Overdue.", "Calendar", 30 * h, { due: now - 6 * h, severity: "urgent" })],
    decisions: [f("dec-1", "Approve a cloud API budget?", "A routed task needs a stronger model than any local one. Estimated cost $0.12.", "Routing", 1 * h, { severity: "attention" })],
  };
}
