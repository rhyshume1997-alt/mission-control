import { RULES, severityRank } from "../sys/rules.ts";
import type { MachineView, ReadingView, TabletFeed } from "./feed.ts";

/**
 * Ozo's briefing: a short, ranked summary built only from the feed's own readings and counts. No model writes it and
 * nothing is guessed. It ranks what matters first, and says plainly what it cannot see. It never says things are fine
 * unless something current says so, and "I cannot see" is always part of the answer when data is missing.
 *
 *   attention  something measured is past a limit the owner set, a core service or security fact is bad, or a core machine is silent
 *   notice     worth a look, but not urgent
 *   missing    data that is not there, and why
 *   info       what the team is doing
 */
export type BriefingSeverity = "attention" | "notice" | "missing" | "info";
export type BriefingCard = "workstation" | "lenovo" | "energy" | "security" | "services" | "activity" | "general";
export type BriefingItem = { id: string; severity: BriefingSeverity; card: BriefingCard; text: string };

const SEVERITY_RANK: Record<BriefingSeverity, number> = { attention: 0, notice: 1, missing: 2, info: 3 };
const CARD_RANK: Record<BriefingCard, number> = { security: 0, lenovo: 1, services: 2, workstation: 3, energy: 4, activity: 5, general: 6 };
const MAX_ITEMS = 8;

const num = (r: ReadingView): string => {
  const v = r.value!;
  switch (r.unit) {
    case "%": return `${Math.round(v)} %`;
    case "°C": return `${Math.round(v)} °C`;
    case "W": return `${Math.round(v)} W`;
    default: return `${Math.round(v * 10) / 10} ${r.unit}`;
  }
};
const list = (xs: string[]): string => (xs.length <= 1 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

/** A stable id from the reason code, never from text. */
const r0 = (m: MachineView, why: string) => m.readings.find((r) => r.reason === why)?.reasonCode ?? "none";

function machineItems(m: MachineView, core: boolean): BriefingItem[] {
  const out: BriefingItem[] = [];
  const card = m.id;
  if (m.status === "not_connected") {
    out.push({ id: `${card}:not-connected`, severity: "missing", card, text: `${m.name} is not connected, so I have no readings from it.` });
    return out;
  }
  if (m.status !== "current") {
    out.push({ id: `${card}:silent`, severity: core ? "attention" : "notice", card, text: `${m.name} has not reported recently, so I am not showing its readings as current.` });
  }
  for (const r of m.readings) {
    if (r.level === "critical" && r.value !== null) out.push({ id: `${card}:${r.key}:critical`, severity: "attention", card, text: `${m.name}: ${r.label.toLowerCase()} is ${num(r)}. ${r.levelReason}` });
    else if (r.level === "warn" && r.value !== null) out.push({ id: `${card}:${r.key}:warn`, severity: "notice", card, text: `${m.name}: ${r.label.toLowerCase()} is ${num(r)}. ${r.levelReason}` });
  }
  // Missing data, grouped by the reason the source gave, so one cause is one sentence.
  const byReason = new Map<string, string[]>();
  for (const r of m.readings) {
    if (r.availability === "live" || r.availability === "stale") continue;
    if (r.key === "app.game") continue; // optional, and the owner has to list the games before it can be known
    const why = r.reason ?? "The source gave no value.";
    byReason.set(why, [...(byReason.get(why) ?? []), r.label.toLowerCase()]);
  }
  for (const [why, labels] of [...byReason].slice(0, 2)) {
    const shown = labels.slice(0, 4);
    out.push({ id: `${card}:missing:${r0(m, why)}`, severity: "missing", card, text: `${m.name}: ${list(shown)}${labels.length > shown.length ? ` and ${labels.length - shown.length} more` : ""} not available. ${why.replace(/\.?$/, ".")}` });
  }
  return out;
}

/** Sys's open findings, as fixed rule titles. Low ones and "monitoring stopped" are left out, and a service that is down is already in the services line. */
export function sysItems(rules: readonly string[]): BriefingItem[] {
  return [...new Set(rules)].flatMap((id): BriefingItem[] => {
    const rule = RULES.find((r) => r.id === id);
    if (!rule || rule.classification === "monitoring_unavailable" || rule.id === "kuma.service_down" || severityRank(rule.severity) < severityRank("medium")) return [];
    return [{ id: `sys:${rule.id}`, severity: severityRank(rule.severity) >= severityRank("high") ? "attention" : "notice", card: "security", text: `${rule.title}. Open Security to see it.` }];
  });
}

export function briefing(feed: Omit<TabletFeed, "briefing">, sysRules: readonly string[] = []): BriefingItem[] {
  const items: BriefingItem[] = [];
  items.push(...machineItems(feed.workstation, false), ...machineItems(feed.lenovo, true));

  // Security: facts are measured by Sys; a missing reading is a gap, never good news.
  const sys = sysItems(sysRules);
  items.push(...sys);
  if (!feed.security.current) items.push({ id: "security:none", severity: "missing", card: "security", text: `${feed.security.headline}. I cannot say anything about Defender or the firewall.` });
  else {
    for (const f of feed.security.facts) {
      if (f.tone === "bad") items.push({ id: `security:${f.label}`, severity: "attention", card: "security", text: `Security: ${f.label.toLowerCase()} is ${f.value}.` });
      else if (f.tone === "warn" && f.value !== "0" && !(f.label === "Needs a look" && sys.length)) items.push({ id: `security:${f.label}`, severity: "notice", card: "security", text: `Security: ${f.label.toLowerCase()} is ${f.value}.` });
    }
  }

  // Services, in the five-state model.
  const s = feed.services;
  if (s.total > 0) {
    const bad = s.items.filter((x) => x.state === "degraded");
    if (s.summary.degraded > 0) items.push({ id: "services:degraded", severity: "attention", card: "services", text: `${s.summary.degraded} service${s.summary.degraded === 1 ? " is" : "s are"} degraded or unavailable${bad.length ? `: ${list(bad.slice(0, 3).map((x) => x.name))}` : ""}.` });
    if (s.summary.unverified > 0) items.push({ id: "services:unverified", severity: "notice", card: "services", text: `${s.summary.unverified} service${s.summary.unverified === 1 ? " is" : "s are"} set up but not yet verified.` });
  } else items.push({ id: "services:none", severity: "missing", card: "services", text: "I have no service list, so I cannot say whether services are working." });

  if (feed.approvalsPending !== null && feed.approvalsPending > 0) items.push({ id: "approvals", severity: "notice", card: "general", text: `${feed.approvalsPending} approval${feed.approvalsPending === 1 ? " is" : "s are"} waiting for you.` });

  // Energy.
  if (!feed.energy.configured) items.push({ id: "energy:not-configured", severity: "missing", card: "energy", text: "Energy is not configured, so I have no electricity, solar or battery readings." });
  else if (!feed.energy.current) items.push({ id: "energy:not-current", severity: "notice", card: "energy", text: `Energy readings are not current. ${feed.energy.reason}` });

  // The team: counts only.
  const working = feed.activity.filter((a) => a.activity === "working" && a.id !== "ozo");
  const waiting = feed.activity.filter((a) => a.activity === "waiting");
  if (working.length) items.push({ id: "activity:working", severity: "info", card: "activity", text: `${list(working.map((a) => cap(a.id)))} ${working.length === 1 ? "is" : "are"} working on ${working.reduce((n, a) => n + a.running, 0)} running task${working.reduce((n, a) => n + a.running, 0) === 1 ? "" : "s"}.` });
  if (waiting.length) items.push({ id: "activity:waiting", severity: "info", card: "activity", text: `${list(waiting.map((a) => cap(a.id)))} ${waiting.length === 1 ? "is" : "are"} waiting on an approval or a review.` });

  items.sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || CARD_RANK[a.card] - CARD_RANK[b.card] || a.id.localeCompare(b.id));
  const ranked = items.slice(0, MAX_ITEMS);
  return [headline(feed, items), ...ranked];
}

const cap = (id: string) => (id === "chatgpt" ? "ChatGPT" : id.charAt(0).toUpperCase() + id.slice(1));

function headline(feed: Omit<TabletFeed, "briefing">, items: BriefingItem[]): BriefingItem {
  const attention = items.filter((i) => i.severity === "attention").length;
  const notice = items.filter((i) => i.severity === "notice").length;
  const anyCurrent = feed.workstation.status === "current" || feed.lenovo.status === "current" || feed.security.current || feed.energy.current || feed.services.total > 0;
  const blind: string[] = [];
  if (feed.workstation.status !== "current") blind.push("the workstation");
  if (feed.lenovo.status !== "current") blind.push("the Lenovo");
  if (!feed.security.current) blind.push("security");
  if (!feed.energy.current) blind.push("energy");
  if (feed.services.total === 0) blind.push("services");
  const cannot = blind.length ? ` I cannot see ${list(blind)} right now.` : "";
  if (attention) return { id: "headline", severity: "attention", card: "general", text: `${attention} thing${attention === 1 ? " needs" : "s need"} attention.${cannot}` };
  if (!anyCurrent) return { id: "headline", severity: "missing", card: "general", text: "I have no current readings, so I cannot say how things are." };
  if (notice) return { id: "headline", severity: "notice", card: "general", text: `Nothing urgent, but ${notice} thing${notice === 1 ? " is" : "s are"} worth a look.${cannot}` };
  return { id: "headline", severity: blind.length ? "missing" : "info", card: "general", text: `Nothing I can read is past a limit you have set.${cannot}` };
}
