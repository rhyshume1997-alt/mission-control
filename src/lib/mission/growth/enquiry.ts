import { z } from "zod";

/**
 * Enquiry shapes for the Digital Growth Studio inbox. The intake body mirrors what the n8n enquiry workflow
 * (deploy/homelab/n8n/workflows/enquiry-logic.cjs) emits for a new lead. The host never trusts the sender: every field is
 * checked again and bounded here, and the lead's own text is stored as data, never interpreted.
 */
export const enquiryStatuses = ["new", "contacted", "qualified", "proposal", "won", "lost", "not_a_fit"] as const;
export type EnquiryStatus = (typeof enquiryStatuses)[number];

export const budgetBands = ["under-500", "500-1500", "1500-5000", "5000-plus", "not-sure", "unspecified"] as const;
export const serviceInterests = ["new-website", "website-fixes", "online-shop", "seo", "advertising", "automation", "branding", "general-enquiry"] as const;

const control = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
const text = (max: number, min = 0) => z.string().max(max * 2).transform((s) => s.replace(control, " ").trim().slice(0, max)).pipe(z.string().min(min));

export const intakeLead = z.strictObject({
  status: z.literal("new"),
  leadId: z.string().regex(/^lead-[a-f0-9]{16}(-\d{1,2})?$/),
  ref: text(40).default(""),
  name: text(120, 1),
  email: z.string().max(254).toLowerCase().regex(/^[a-z0-9_%+-]+(\.[a-z0-9_%+-]+)*@[a-z0-9-]+(\.[a-z0-9-]+)+$/),
  business: text(160).default(""),
  website: text(300).default(""),
  websiteHost: text(120).default(""),
  message: text(4000, 10),
  budgetBand: z.enum(budgetBands),
  serviceInterest: z.enum(serviceInterests),
  serviceMatches: z.number().int().min(0).max(50).optional(),
  urgency: z.enum(["high", "medium", "low"]),
  warnings: z.array(text(120)).max(10).default([]),
  fitScore: z.number().int().min(0).max(100),
  fitBand: z.enum(["strong", "possible", "weak"]),
  fitReasons: z.array(text(120)).max(20),
});
export type IntakeLead = z.infer<typeof intakeLead>;

export const intakeBody = z.union([intakeLead.transform((l) => [l]), z.strictObject({ leads: z.array(intakeLead).min(1).max(20) }).transform((b) => b.leads)]);

export const enquiryUpdate = z.strictObject({
  status: z.enum(enquiryStatuses).optional(),
  followUpOn: z.union([z.string().regex(/^\d{4}-\d{2}-\d{2}$/), z.null()]).optional(),
  clientId: z.union([z.string().regex(/^cl-[a-f0-9]{12}$/), z.null()]).optional(),
  notes: text(2000).optional(),
});

/** Fictional addresses only: used to label data as synthetic so a test enquiry is never mistaken for a real one. */
export function isSyntheticEmail(email: string): boolean {
  const domain = email.split("@")[1] ?? "";
  return /(^|\.)example\.(com|org|net)$/.test(domain) || domain.endsWith(".invalid") || domain.endsWith(".example");
}

export function validFollowUpDate(day: string): boolean {
  const t = Date.parse(`${day}T00:00:00Z`);
  return Number.isFinite(t) && new Date(t).toISOString().startsWith(day);
}
