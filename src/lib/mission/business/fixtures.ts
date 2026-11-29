import type { InterfaceKind } from "./adapters.ts";

/**
 * Deterministic synthetic business data. Every record is labelled `fixture`. Names, amounts and dates are invented
 * and are not derived from any real account, client or business.
 */
export type Fixture = { source: "fixture" | "live"; asOf: number; rows: Record<string, string | number | boolean | null>[] };
const hash = (text: string) => { let h = 2166136261; for (const c of text) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; };
const pick = (seed: string, n: number) => hash(seed) % n;
const day = 86_400_000;
const names = ["Harbour", "Summit", "Linden", "Copperfield", "Marlow", "Kestrel", "Ashgrove", "Brightwater"];

export function fixtureFor(workspace: string, kind: InterfaceKind, now: number): Fixture {
  const s = (label: string) => `${workspace}|${kind}|${label}`;
  const name = (i: number) => `${names[pick(s("n" + i), names.length)]} ${["Ltd", "Co", "Group", "Partners"][pick(s("t" + i), 4)]} (fixture)`;
  const rows: Fixture["rows"] = [];
  switch (kind) {
    case "repositories":
      for (let i = 0; i < 3; i++) rows.push({ repository: `example/${workspace}-app-${i + 1}`, openPullRequests: pick(s("pr" + i), 5), defaultBranchChecks: ["passing", "passing", "failing"][pick(s("c" + i), 3)]!, lastPushDaysAgo: pick(s("p" + i), 20) });
      break;
    case "deployments":
      for (let i = 0; i < 3; i++) rows.push({ project: `${workspace}-site-${i + 1}`, state: ["ready", "ready", "error"][pick(s("d" + i), 3)]!, ciStatus: ["passing", "passing", "failing"][pick(s("ci" + i), 3)]!, minutesAgo: 10 + pick(s("m" + i), 600) });
      break;
    case "uptime":
      for (let i = 0; i < 2; i++) rows.push({ site: `https://${workspace}-${i + 1}.example.test`, available: pick(s("u" + i), 6) !== 0, responseMs: 90 + pick(s("r" + i), 700), uptimePercent30d: 98 + pick(s("up" + i), 20) / 10 });
      break;
    case "automations":
      for (let i = 0; i < 6; i++) rows.push({ workflow: `${workspace}-flow-${(i % 3) + 1}`, status: pick(s("a" + i), 4) === 0 ? "failed" : "succeeded", hoursAgo: 1 + pick(s("h" + i), 160), error: pick(s("a" + i), 4) === 0 ? "Fixture failure: upstream timeout" : null });
      break;
    case "tasks":
      for (let i = 0; i < 5; i++) rows.push({ task: `Fixture task ${i + 1}`, queue: ["today", "this week", "waiting"][pick(s("q" + i), 3)]!, priority: 1 + pick(s("pr" + i), 3) });
      break;
    case "deadlines":
      for (let i = 0; i < 4; i++) rows.push({ project: `Fixture project ${i + 1}`, due: now + (pick(s("dd" + i), 40) - 6) * day, owner: "owner" });
      break;
    case "revenue":
      for (let m = 5; m >= 0; m--) rows.push({ month: new Date(now - m * 30 * day).toISOString().slice(0, 7), invoicedUsd: 1000 + pick(s("rev" + m), 9000), paidUsd: 800 + pick(s("paid" + m), 8000) });
      break;
    case "clients":
      for (let i = 0; i < 4; i++) rows.push({ client: name(i), progressPercent: pick(s("pg" + i), 101), stage: ["discovery", "build", "review", "delivered"][pick(s("st" + i), 4)]! });
      break;
    case "ci":
      for (let i = 0; i < 4; i++) rows.push({ repository: `example/${workspace}-app-${(i % 3) + 1}`, workflow: ["build", "test", "lint"][i % 3]!, status: "completed", conclusion: ["success", "success", "failure"][pick(s("cc" + i), 3)]!, branch: "main", minutesAgo: 20 + pick(s("cm" + i), 900) });
      break;
    case "services":
      for (let i = 0; i < 2; i++) rows.push({ project: `${workspace}-db-${i + 1}`, status: ["ACTIVE_HEALTHY", "ACTIVE_HEALTHY", "INACTIVE"][pick(s("sv" + i), 3)]!, healthy: pick(s("sv" + i), 3) !== 2, region: "example-region-1" });
      break;
    case "pipeline":
      for (const stage of ["lead", "qualified", "proposal", "negotiation"]) rows.push({ stage, deals: 1 + pick(s("dl" + stage), 6), valueUsd: 2000 + pick(s("v" + stage), 30000), probability: { lead: 0.1, qualified: 0.25, proposal: 0.5, negotiation: 0.75 }[stage]! });
      break;
  }
  return { source: "fixture", asOf: now - pick(s("age"), 3600) * 1000, rows };
}
