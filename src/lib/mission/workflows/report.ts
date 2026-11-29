/**
 * A workflow report. Everything here is derived from recorded evidence; every claim names its source, and text taken from
 * outside (web pages, vendor APIs) is bounded and stripped of control characters before it is stored or shown.
 */
export type Effort = "minutes" | "hours" | "days";
export type Action = { priority: 1 | 2 | 3; title: string; detail: string; evidence: string; effort: Effort };
export type Source = { label: string; url?: string; fetchedAt: number; status: string };
export type Section = { heading: string; body: string };
export type Report = { workflow: string; title: string; generatedAt: number; summary: string[]; sections: Section[]; actions: Action[]; sources: Source[]; limitations: string[] };

export const clean = (value: unknown, max = 200): string =>
  typeof value === "string" ? [...value].filter((c) => { const n = c.charCodeAt(0); return n === 10 || (n >= 32 && n !== 127); }).join("").replace(/\s+/g, " ").trim().slice(0, max) : "";
/** A table cell: no pipes or newlines, so untrusted text cannot break the layout. */
export const cell = (value: unknown, max = 80): string => clean(value, max).replaceAll("|", "/");

export const priorityLabel = { 1: "Do first", 2: "Soon", 3: "When convenient" } as const;
export const maxReportChars = 40_000;

export function renderMarkdown(r: Report): string {
  const lines: string[] = [`# ${clean(r.title, 120)}`, `Generated ${new Date(r.generatedAt).toISOString()}. Every statement below cites a source or says what could not be checked.`, ""];
  if (r.summary.length) lines.push("## Summary", ...r.summary.map((s) => `- ${clean(s, 300)}`), "");
  if (r.actions.length) {
    lines.push("## Recommended actions");
    [...r.actions].sort((a, b) => a.priority - b.priority).forEach((a, i) => lines.push(`${i + 1}. **${priorityLabel[a.priority]}: ${clean(a.title, 140)}** (${a.effort}). ${clean(a.detail, 400)} Evidence: ${clean(a.evidence, 200)}`));
    lines.push("");
  }
  for (const s of r.sections) lines.push(`## ${clean(s.heading, 100)}`, s.body.slice(0, 12_000), "");
  if (r.sources.length) lines.push("## Sources", ...r.sources.map((s) => `- ${clean(s.label, 120)}${s.url ? ` <${clean(s.url, 200)}>` : ""} · fetched ${new Date(s.fetchedAt).toISOString()} · ${clean(s.status, 60)}`), "");
  if (r.limitations.length) lines.push("## What this report could not verify", ...r.limitations.map((l) => `- ${clean(l, 300)}`), "");
  return lines.join("\n").slice(0, maxReportChars);
}
