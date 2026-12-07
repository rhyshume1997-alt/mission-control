import { z } from "zod";

/**
 * What is kept from a Lighthouse run. The runner reduces the full report to this shape before sending it; the host checks it
 * again and stores only this, never the full report (which can embed page content). Scores are Lighthouse's own, 0 to 100.
 */
const clean = (max: number) => z.string().max(max * 2).transform((s) => s.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max));
const score = z.number().min(0).max(100).nullable();

export const auditSummary = z.strictObject({
  tool: z.literal("lighthouse"),
  toolVersion: clean(20),
  formFactor: z.enum(["mobile", "desktop"]),
  finalUrl: clean(300),
  fetchedAt: clean(40),
  scores: z.strictObject({ performance: score, accessibility: score, seo: score, bestPractices: score }),
  metrics: z.strictObject({
    firstContentfulPaintMs: z.number().min(0).max(600000).nullable(),
    largestContentfulPaintMs: z.number().min(0).max(600000).nullable(),
    totalBlockingTimeMs: z.number().min(0).max(600000).nullable(),
    cumulativeLayoutShift: z.number().min(0).max(100).nullable(),
    speedIndexMs: z.number().min(0).max(600000).nullable(),
  }),
  failing: z.array(z.strictObject({
    id: z.string().regex(/^[a-z0-9-]{2,80}$/),
    title: clean(160),
    category: z.enum(["performance", "accessibility", "seo", "best-practices"]),
    score: z.number().min(0).max(1).nullable(),
    displayValue: clean(80).optional(),
  })).max(25),
  warnings: z.array(clean(200)).max(10),
});
export type AuditSummary = z.infer<typeof auditSummary>;

type Lhr = {
  lighthouseVersion?: unknown; finalDisplayedUrl?: unknown; finalUrl?: unknown; fetchTime?: unknown;
  configSettings?: { formFactor?: unknown };
  categories?: Record<string, { score?: unknown; auditRefs?: { id: string; weight?: number }[] } | undefined>;
  audits?: Record<string, { score?: unknown; title?: unknown; numericValue?: unknown; displayValue?: unknown; scoreDisplayMode?: unknown } | undefined>;
  runWarnings?: unknown;
};
const pct = (s: unknown): number | null => (typeof s === "number" && Number.isFinite(s) ? Math.round(s * 100) : null);
const num = (a: { numericValue?: unknown } | undefined): number | null => (typeof a?.numericValue === "number" && Number.isFinite(a.numericValue) ? Math.round(a.numericValue * 10000) / 10000 : null);

/** Reduces a Lighthouse result to the stored summary. Pure; used by the runner, and by the tests on a labelled fixture. */
export function summariseLighthouse(lhr: Lhr): AuditSummary {
  const cats: [string, "performance" | "accessibility" | "seo" | "best-practices"][] = [["performance", "performance"], ["accessibility", "accessibility"], ["seo", "seo"], ["best-practices", "best-practices"]];
  const failing: AuditSummary["failing"] = [];
  for (const [key, category] of cats) {
    for (const ref of lhr.categories?.[key]?.auditRefs ?? []) {
      const a = lhr.audits?.[ref.id];
      if (!a || typeof a.score !== "number" || a.score >= 0.9 || (ref.weight ?? 0) === 0 && category === "performance") continue;
      if (a.scoreDisplayMode === "informative" || a.scoreDisplayMode === "notApplicable" || a.scoreDisplayMode === "manual") continue;
      if (failing.some((f) => f.id === ref.id)) continue;
      failing.push({ id: ref.id, title: String(a.title ?? ref.id).slice(0, 160), category, score: a.score, ...(typeof a.displayValue === "string" ? { displayValue: a.displayValue.slice(0, 80) } : {}) });
    }
  }
  failing.sort((x, y) => (x.score ?? 1) - (y.score ?? 1));
  const warnings = Array.isArray(lhr.runWarnings) ? lhr.runWarnings.filter((w): w is string => typeof w === "string").slice(0, 10) : [];
  return auditSummary.parse({
    tool: "lighthouse",
    toolVersion: String(lhr.lighthouseVersion ?? "unknown").slice(0, 20),
    formFactor: lhr.configSettings?.formFactor === "desktop" ? "desktop" : "mobile",
    finalUrl: String(lhr.finalDisplayedUrl ?? lhr.finalUrl ?? "").slice(0, 300),
    fetchedAt: String(lhr.fetchTime ?? "").slice(0, 40),
    scores: { performance: pct(lhr.categories?.performance?.score), accessibility: pct(lhr.categories?.accessibility?.score), seo: pct(lhr.categories?.seo?.score), bestPractices: pct(lhr.categories?.["best-practices"]?.score) },
    metrics: {
      firstContentfulPaintMs: num(lhr.audits?.["first-contentful-paint"]), largestContentfulPaintMs: num(lhr.audits?.["largest-contentful-paint"]),
      totalBlockingTimeMs: num(lhr.audits?.["total-blocking-time"]), cumulativeLayoutShift: num(lhr.audits?.["cumulative-layout-shift"]), speedIndexMs: num(lhr.audits?.["speed-index"]),
    },
    failing: failing.slice(0, 25),
    warnings,
  });
}
