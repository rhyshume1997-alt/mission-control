/**
 * The compact live card the Universe's "Everything" mode shows next to every world. Pure: no DOM, no clock.
 *
 * Honesty rules, all tested:
 *  - The state word is the world's own recorded state; a world nothing backs says "Planned".
 *  - "doing" is only for worlds with a character (and the Codex moon, for Ask lines), and only says work is happening when
 *    a record shows it. A character no record sends anywhere is "Idle", never working.
 *  - Text that comes from demonstration, fixture or simulated records is marked `demo` and is never `working`.
 */
import type { IntegrationState } from "../integrations/status.ts";
import type { AskTraffic } from "./ask.ts";
import type { UniverseGraph, UniverseNode } from "./model.ts";
import type { TravelPlan } from "./travel.ts";

export type CardTone = "operational" | "connected" | "unverified" | "degraded" | "not_connected" | "planned";
export type WorldCard = {
  id: string; label: string;
  tone: CardTone;
  /** One word or two for the state: "Operational", "Connected", "Unverified", "Degraded", "Not connected", "Planned". */
  word: string;
  /** For agent/station worlds with a character only: what it is doing now, else null. */
  doing: string | null;
  /** True only when a real (non-demo) record shows it working or answering right now. */
  working: boolean;
  /** True when `doing` comes from demonstration/fixture/simulated records. */
  demo: boolean;
};

const TONE: Record<IntegrationState, { tone: CardTone; word: string }> = {
  operational: { tone: "operational", word: "Operational" },
  connected: { tone: "connected", word: "Connected" },
  unverified: { tone: "unverified", word: "Unverified" },
  degraded: { tone: "degraded", word: "Degraded" },
  not_configured: { tone: "not_connected", word: "Not connected" },
};
const CODEX_MOON = "moon:codex";
const MAX_TITLE = 40;
const clip = (s: string) => (s.length > MAX_TITLE ? `${s.slice(0, MAX_TITLE - 1).trimEnd()}…` : s);

type Doing = Pick<WorldCard, "doing" | "working" | "demo">;
const IDLE: Doing = { doing: "Idle", working: false, demo: false };

function doingFor(node: UniverseNode, graph: UniverseGraph, plan: TravelPlan | undefined, ask: AskTraffic | undefined, tasks: ReadonlyMap<string, string>): Doing | null {
  const askDemo = graph.provenance !== "real";
  if (ask?.status === "answering") return { doing: "Answering an Ask", working: !askDemo, demo: askDemo };
  if (ask?.status === "unavailable") return { doing: "Unavailable for Ask", working: false, demo: askDemo };
  // The Codex moon has no character: it only ever reports Ask lines.
  if (!node.character) return ask?.status === "waiting" ? { doing: "Ask waiting for the desktop", working: false, demo: askDemo } : null;
  if ((node.badge?.approvals ?? 0) > 0) return { doing: "Waiting for approval", working: false, demo: askDemo };
  if (plan && (plan.activity === "working" || plan.activity === "away")) {
    const title = plan.recordId ? tasks.get(plan.recordId) : undefined;
    return { doing: title ? `Working on ${clip(title)}` : "Working", working: !plan.demo, demo: plan.demo };
  }
  if (plan?.activity === "waiting") return { doing: "Waiting", working: false, demo: plan.demo };
  if (ask?.status === "waiting") return { doing: "Ask waiting for the desktop", working: false, demo: askDemo };
  return IDLE;
}

/** One card per world in the graph, moons included, keyed by node id. */
export function worldCards(graph: UniverseGraph, plans: readonly TravelPlan[], asks: readonly AskTraffic[], tasks: readonly { id: string; title: string }[]): Map<string, WorldCard> {
  const titles = new Map(tasks.map((t) => [t.id, t.title]));
  const planOf = new Map(plans.map((p) => [p.home, p]));
  const askOf = new Map(asks.map((a) => [a.world, a]));
  const out = new Map<string, WorldCard>();
  for (const node of graph.nodes) {
    const { tone, word } = node.backing === "planned" ? { tone: "planned" as const, word: "Planned" } : TONE[node.state];
    const speaks = !!node.character || node.id === CODEX_MOON;
    const d = speaks ? doingFor(node, graph, planOf.get(node.id), askOf.get(node.id), titles) : null;
    out.set(node.id, { id: node.id, label: node.label, tone, word, doing: d?.doing ?? null, working: d?.working ?? false, demo: d?.demo ?? false });
  }
  return out;
}
