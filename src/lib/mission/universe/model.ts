/**
 * The Universe scene graph, built from what the host already knows. Pure: no HTTP, no browser, no three.js.
 *
 * Honesty rules, all enforced here and tested:
 *  - A node with a backend record shows that record's state, decided by the existing five-state status model. A node
 *    for something the host has no record of is "planned": it is drawn faint, its links are dashed and it is labelled.
 *  - A link is solid ("operational") only when a real record supports it: a worker that reports, a task running on a
 *    machine, a recorded review between two agents. Everything else is dashed and says why.
 *  - Business worlds appear only for the operator, and show only counts and states, never business data.
 *  - Nothing here starts anything. It reads facts and returns a description.
 */
import { characterIds, type CharacterId } from "../characters/manifest.ts";
import { characterForRoute, officeState, type CharacterStatus, type OfficeSnapshot, type OfficeTask } from "../characters/office-state.ts";
import type { Overview, ServiceEntry } from "../integrations/overview.ts";
import { STATE_LABELS, type IntegrationState } from "../integrations/status.ts";

export type NodeKind = "station" | "agent" | "moon" | "system" | "service" | "business" | "project";
/**
 * How a link is drawn and counted:
 *  operational: solid green, a real record shows it working; connected: solid blue, configured and reachable but not shown
 *  working; degraded: interrupted, a real record says it is failing; unverified: dashed, nothing confirms it; planned: faint
 *  dotted, nothing backs it; task and handoff: real recorded work; demo: simulated or fixture activity, never a real link.
 */
export type EdgeKind = "operational" | "connected" | "degraded" | "unverified" | "planned" | "task" | "handoff" | "demo";
/** Only a link a real record backs and that is not failing counts as a real link. */
export const isSolidEdge = (k: EdgeKind) => k === "operational" || k === "connected" || k === "task" || k === "handoff";
export type Provenance = "real" | "simulated" | "fixture" | "unknown";
/** A project a task can point at. `node` is null when the project exists but is not drawn (past the display limit). */
export type ProjectRef = { id: string; name: string; node: string | null };
/**
 * Resolves a task's project reference against the COMPLETE registry: by stable id first (an id beats any name), then by exact
 * name. More than one distinct world matching is ambiguous; a unique match that is not drawn is `undrawn`.
 */
export function resolveProject(projects: readonly ProjectRef[], key: string | undefined): { node: string } | { ambiguous: true } | { undrawn: true } | null {
  if (!key) return null;
  const pick = (hits: ProjectRef[]) => {
    const distinct = new Set(hits.map((p) => p.node ?? `undrawn:${p.id}`));
    if (distinct.size > 1) return { ambiguous: true as const };
    const only = hits[0]!;
    return only.node ? { node: only.node } : { undrawn: true as const };
  };
  const byId = projects.filter((p) => p.id === key);
  if (byId.length) return pick(byId);
  const byName = projects.filter((p) => p.name === key);
  return byName.length ? pick(byName) : null;
}

export type DetailList = { title: string; items: { text: string; tone?: IntegrationState | "note" }[]; empty?: string };
export type UniverseNode = {
  id: string;
  label: string;
  kind: NodeKind;
  /** A key into WORLD_STYLES. */
  style: string;
  parent: string | null;
  state: IntegrationState;
  stateLabel: string;
  stateReason: string;
  /** "record": the host has a record of it. "planned": nothing in the host backs it. */
  backing: "record" | "planned";
  source: Provenance | "none";
  character: CharacterId | null;
  /** Small counters shown on the world. */
  badge: { running: number; waiting: number; approvals: number } | null;
  summary: string;
  rows: { label: string; value: string }[];
  lists: DetailList[];
  links: { label: string; to: string }[];
  aliases: string[];
  /** The service ids this node stands for, used by the character travel rules. */
  serviceIds: string[];
  /** The project names or ids this node stands for. */
  projectKeys: string[];
};
export type UniverseEdge = { id: string; from: string; to: string; kind: EdgeKind; label: string; evidence: string };
export type UniverseGraph = {
  at: number;
  fixture: boolean;
  /** True whenever the host is not positively known to be real: a simulation, a fixture, or no overview to say. */
  simulated: boolean;
  provenance: Provenance;
  /** Every project a task can point at, by stable id and exact name. */
  projects: ProjectRef[];
  nodes: UniverseNode[];
  edges: UniverseEdge[];
  statuses: CharacterStatus[];
  /** Plain notes about what could not be read, shown on screen. */
  notices: string[];
};

export type UniverseFacts = {
  now: number;
  viewer: { role: "operator" | "viewer" | "none" };
  /** True only when these facts are the bundled demonstration set. The screen says so. */
  fixture: boolean;
  overview: Overview | null;
  office: (OfficeSnapshot & { taskProjects?: Record<string, string> }) | null;
  projects: { id: string; name: string }[] | null;
  businesses: { id: string; name: string; integrations: number }[] | null;
};

const MAX_PROJECTS = 12;
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
const RANK: Record<IntegrationState, number> = { not_configured: 4, degraded: 0, unverified: 1, connected: 2, operational: 3 };
/** One state for a group: the worst of the set-up ones. Not configured only when none of them is set up. */
export function worstState(states: IntegrationState[]): IntegrationState {
  const set = states.filter((s) => s !== "not_configured");
  if (!set.length) return "not_configured";
  return set.reduce((a, b) => (RANK[b] < RANK[a] ? b : a));
}

const AGENT_LABEL: Record<CharacterId, string> = { ozo: "Ozo", claude: "Claude", chatgpt: "ChatGPT", gemini: "Gemini", qwen: "Qwen", meta: "Meta", grok: "Grok", sys: "Sys" };
const AGENT_TO: Partial<Record<CharacterId, string>> = { ozo: "/assistant", sys: "/security" };

type SystemDef = { id: string; label: string; style: string; aliases: string[]; own: (s: ServiceEntry) => boolean; extra?: (s: ServiceEntry) => boolean; to: string; why: string };
/** The systems the owner expects to see. One with no matching record is drawn as planned, not invented. */
export const SYSTEMS: SystemDef[] = [
  { id: "lenovo", label: "Lenovo", style: "machine", aliases: ["server", "main machine"], own: (s) => /^(worker|collector):/.test(s.id) && /lenovo/i.test(s.name), to: "/systems", why: "No worker or collector named Lenovo has been registered." },
  { id: "workstation", label: "Workstation", style: "machine", aliases: ["pc", "desktop", "gaming"], own: (s) => /^(worker|collector):/.test(s.id) && /workstation/i.test(s.name), to: "/systems", why: "No worker or collector named Workstation has been registered." },
  { id: "private-cloud", label: "Private cloud", style: "cloud", aliases: ["cloud", "nas"], own: () => false, to: "/systems", why: "Mission Control has no record of a private cloud yet." },
  { id: "network-vpn", label: "Network and VPN", style: "network", aliases: ["vpn", "tailscale", "network"], own: () => false, to: "/network", why: "Network health is not part of the services overview yet." },
  { id: "energy", label: "Energy and solar", style: "energy", aliases: ["solar", "electricity", "battery", "power"], own: (s) => s.id === "electricity" || s.id === "solar-battery", to: "/integrations", why: "No Home Assistant entities are named for energy." },
  { id: "smart-home", label: "Smart home", style: "home", aliases: ["home assistant", "house", "sunshine"], own: (s) => s.id === "home-assistant", extra: (s) => s.id === "sunshine", to: "/integrations", why: "No Home Assistant address or token is set." },
  { id: "n8n", label: "n8n automation", style: "automation", aliases: ["workflows", "automation"], own: (s) => s.id === "n8n", to: "/automations", why: "No n8n address or API key is set." },
  { id: "jellyfin", label: "Jellyfin", style: "media", aliases: ["media", "films", "tv"], own: () => false, to: "/integrations", why: "Mission Control has no Jellyfin integration yet." },
  { id: "security", label: "Security", style: "security", aliases: ["monitoring", "uptime", "kuma"], own: (s) => s.id === "uptime-kuma", to: "/security", why: "No monitoring source has reported yet." },
  { id: "knowledge", label: "Knowledge", style: "knowledge", aliases: ["memory", "notes", "docs"], own: () => false, to: "/memory", why: "Knowledge has no health record; it is a place to read, not a service." },
  { id: "notifications", label: "Notifications", style: "notifications", aliases: ["alerts"], own: (s) => s.id === "notifications", to: "/notifications", why: "No external delivery channel is set up." },
];

/** How an agent's presence maps onto the five states. A simulated or fixture host can never read better than unverified. */
export function agentState(status: CharacterStatus, simulated: boolean): { state: IntegrationState; reason: string } {
  if (status.presence === "not_connected") return { state: "not_configured", reason: status.reason };
  if (status.presence === "disconnected") return { state: "degraded", reason: status.reason };
  if (simulated) return { state: "unverified", reason: `${status.reason} This host is a simulation, so it is not verified.` };
  return { state: status.presence === "live" ? "operational" : "connected", reason: status.reason };
}

const isCodex = (t: OfficeTask) => /codex/i.test(`${t.providerId} ${t.modelId}`);

export function buildUniverse(f: UniverseFacts): UniverseGraph {
  const operator = f.viewer.role === "operator";
  const o = f.overview;
  const office = f.office;
  // Unknown provenance is never promoted: with no overview to say the host is real, nothing is verified.
  const provenance: Provenance = f.fixture ? "fixture" : !o ? "unknown" : o.simulated ? "simulated" : "real";
  const simulated = provenance !== "real";
  const notices: string[] = [];
  if (!operator) notices.push("Only the operator sees services, agents, projects and business worlds. Sign in as the operator to see more.");
  if (operator && !o) notices.push("The services overview could not be read, so machines and services are drawn as planned.");
  if (operator && !office) notices.push("The office state could not be read, so no agent activity is shown.");
  if (operator && !f.projects) notices.push("Projects could not be read (the Projects module may be off for this session), so none are drawn.");
  if (operator && !f.businesses) notices.push("Business workspaces could not be read, so none are drawn.");
  // The provenance policy is applied to the service facts themselves, before any node, row, list or tone is built from them,
  // so a planet and its detail panel can never disagree about a state.
  const clampService = (s: ServiceEntry): ServiceEntry => {
    if (provenance === "real") return s;
    const verified = s.state === "operational" || s.state === "connected";
    return { ...s, source: s.source === "real" ? (provenance === "fixture" ? "fixture" : "simulated") : s.source, state: verified ? "unverified" : s.state, label: verified ? STATE_LABELS.unverified : s.label };
  };
  const services = (operator && o ? o.services : []).filter((s) => s.group !== "business").map(clampService);
  const businessServices = operator && o ? o.services.filter((s) => s.group === "business").map(clampService) : [];

  const nodes: UniverseNode[] = [];
  const edges: UniverseEdge[] = [];
  const node = (n: Partial<UniverseNode> & Pick<UniverseNode, "id" | "label" | "kind" | "style">): UniverseNode => {
    const full: UniverseNode = {
      parent: null, state: "not_configured", stateLabel: STATE_LABELS.not_configured, stateReason: "", backing: "record", source: "none", character: null, badge: null,
      summary: "", rows: [], lists: [], links: [], aliases: [], serviceIds: [], projectKeys: [], ...n,
    };
    // The clamp lives here, so no way of building a node can skip it: a host not known to be real never shows verified.
    if (provenance !== "real") {
      if (full.source === "real") full.source = provenance;
      if (full.state === "operational" || full.state === "connected") { full.state = "unverified"; full.stateReason = `${full.stateReason} (Not verified: this host is not known to be real.)`.trim(); }
    }
    full.stateLabel = STATE_LABELS[full.state];
    nodes.push(full);
    return full;
  };
  const edge = (from: string, to: string, kind: EdgeKind, label: string, evidence: string) => edges.push({ id: `${kind}:${from}>${to}:${edges.length}`, from, to, kind, label, evidence });

  // ---- Agents and stations ----
  const snapshot: OfficeSnapshot | null = operator ? office : null;
  const statuses: CharacterStatus[] = snapshot ? officeState(snapshot) : [];
  const statusOf = (id: CharacterId) => statuses.find((s) => s.id === id);
  // Bind tasks to characters through the same route rule the office uses, not through status.
  const boundTasks = new Map<CharacterId, OfficeTask[]>();
  if (snapshot) {
    for (const t of snapshot.tasks) {
      const who = routeCharacter(t);
      if (who) boundTasks.set(who, [...(boundTasks.get(who) ?? []), t]);
    }
  }
  const pendingApprovals = (snapshot?.approvals ?? []).filter((a) => a.state === "pending");

  for (const id of characterIds) {
    // A session that is not the operator sees only Ozo at the centre: the host does not tell it about the rest.
    if (!operator && id !== "ozo") continue;
    const status = statusOf(id);
    const mine = boundTasks.get(id) ?? [];
    const approvals = pendingApprovals.filter((a) => mine.some((t) => t.id === a.taskId));
    const derived = status ? agentState(status, simulated) : { state: "not_configured" as IntegrationState, reason: operator ? "No office state was read." : "Not visible to this session." };
    const station = id === "ozo" || id === "sys";
    const caps = snapshot ? snapshot.capabilities.filter((c) => c.vendor === (id as string) && (c.status === "ready" || c.status === "demonstrated")) : [];
    const lists: DetailList[] = [
      { title: "Tasks", items: mine.slice(0, 8).map((t) => ({ text: `${t.title} (${t.state.replaceAll("_", " ")})` })), empty: "No tasks recorded for it." },
      { title: "Waiting for your approval", items: approvals.map((a) => ({ text: mine.find((t) => t.id === a.taskId)?.title ?? a.taskId, tone: "note" as const })), empty: "No approvals pending." },
    ];
    const capabilities = snapshot?.capabilities.filter(c => c.vendor === id) ?? [];
    if (capabilities.length) lists.push({
      empty: "No capabilities reported.", title: "Capabilities",
      items: capabilities.map(c => ({
        text: [c.capability.replaceAll("_", " "), c.status.replaceAll("_", " "), c.channel, ...c.detail].filter(Boolean).join(" · "),
      })),
    });
    if (id !== "ozo" && id !== "sys") lists.push({ title: "Ways it can work", items: [...new Set(caps.map((c) => c.channel))].map((c) => ({ text: c })), empty: "No ready channel is recorded." });
    const n = node({
      id: `agent:${id}`, label: AGENT_LABEL[id], kind: station ? "station" : "agent", style: id, character: id,
      state: derived.state, stateReason: derived.reason, source: provenance,
      badge: status ? { running: status.counts.running, waiting: status.counts.waiting, approvals: approvals.length } : null,
      summary: status ? `${status.presence.replaceAll("_", " ")}. ${status.reason}` : derived.reason,
      rows: status ? [{ label: "Availability", value: status.presence.replaceAll("_", " ") }, { label: "Running", value: String(status.counts.running) }, { label: "Waiting", value: String(status.counts.waiting) }, { label: "Queued", value: String(status.counts.queued) }] : [],
      lists, links: [{ label: id === "sys" ? "Open Security" : id === "ozo" ? "Open Ozo" : "Open Agents and tasks", to: AGENT_TO[id] ?? "/agents" }, ...(approvals.length ? [{ label: "Open Approvals", to: "/approvals" }] : []), { label: "Open the Office", to: "/office" }],
      aliases: [id, status?.presence ?? ""].filter(Boolean),
    });
    if (id === "ozo" && operator && o && o.demonstration.length) {
      n.lists.push({ title: "Demonstration records (not real)", items: o.demonstration.map((d) => ({ text: `${d.name}: ${d.detail}`, tone: "note" as const })) });
    }
  }

  // ---- Codex: ChatGPT's own moon, only when something records it ----
  const codexTasks = (boundTasks.get("chatgpt") ?? []).filter(isCodex);
  const codexChannels = snapshot ? snapshot.capabilities.filter((c) => c.vendor === "chatgpt" && /codex/i.test(c.channel)) : [];
  const codexWorkers = snapshot ? snapshot.workers.filter((w) => w.executors.some((e) => /codex/i.test(e.id))) : [];
  if (operator && (codexTasks.length || codexChannels.length || codexWorkers.length)) {
    const ready = codexChannels.some((c) => c.status === "ready");
    const demonstrated = codexChannels.some((c) => c.status === "demonstrated");
    const blocked = codexChannels.find((c) => c.status === "blocked");
    const runningNow = codexTasks.filter((t) => t.state === "running").length;
    // An online worker alone never makes it connected: only a channel recorded as ready does.
    const workerOnly = !ready && codexWorkers.some((w) => w.online);
    const state: IntegrationState = blocked && !ready ? "degraded" : ready ? (simulated ? "unverified" : runningNow ? "operational" : "connected") : workerOnly || demonstrated ? "unverified" : "not_configured";
    node({
      id: "moon:codex", label: "Codex", kind: "moon", style: "codex", parent: "agent:chatgpt", state, source: provenance,
      stateReason: blocked && !ready ? blocked.detail.join(" ") || "Blocked." : ready ? "A channel for it is recorded as ready." : workerOnly ? "A worker that lists it is online, but no channel records it as ready, so it is not verified." : demonstrated ? "Only a demonstration channel records it." : "Nothing records it as ready.",
      summary: "ChatGPT's engineering moon: the Codex coding agent, kept apart from chat.", badge: { running: runningNow, waiting: 0, approvals: 0 },
      rows: [{ label: "Running", value: String(runningNow) }, { label: "Workers with it", value: String(codexWorkers.length) }],
      lists: [{ title: "Tasks", items: codexTasks.slice(0, 8).map((t) => ({ text: `${t.title} (${t.state.replaceAll("_", " ")})` })), empty: "No Codex tasks recorded." }],
      links: [{ label: "Open Execution", to: "/executions" }, { label: "Open Agents and tasks", to: "/agents" }], aliases: ["codex", "coding agent", "engineering moon"],
    });
  }

  // ---- Infrastructure systems ----
  const used = new Set<string>();
  const nodeOfService = new Map<string, string>();
  const systemStateOf = new Map<string, IntegrationState>();
  for (const def of operator ? SYSTEMS : []) {
    const own = services.filter(def.own);
    const extra = def.extra ? services.filter(def.extra) : [];
    own.forEach((s) => used.add(s.id));
    extra.forEach((s) => used.add(s.id));
    const matched = [...own, ...extra];
    const planned = own.length === 0;
    const state = planned ? ("not_configured" as IntegrationState) : worstState(own.map((s) => s.state));
    const reasons = planned ? def.why : own.map((s) => `${s.name}: ${s.reason}`).join(" ");
    const sources = own.map((s) => s.source);
    const source: UniverseNode["source"] = planned ? "none" : sources.includes("fixture") ? "fixture" : sources.includes("simulated") ? "simulated" : "real";
    const sys = node({
      id: `system:${def.id}`, label: def.label, kind: "system", style: def.style, state, backing: planned ? "planned" : "record", source, stateReason: reasons,
      summary: planned ? `Planned, not set up. ${def.why}` : own.map((s) => s.detail).join(" "), aliases: def.aliases, serviceIds: matched.map((s) => s.id),
      rows: planned ? [] : [{ label: "State", value: STATE_LABELS[state] }, { label: "Services", value: String(matched.length) }],
      lists: planned ? [] : [{ title: "Services", items: matched.map((s) => ({ text: `${s.name}: ${s.label}. ${s.reason}`, tone: s.state })) }],
      links: [{ label: `Open ${def.to === "/network" ? "Network" : def.to === "/security" ? "Security" : def.to === "/systems" ? "Systems" : def.to === "/memory" ? "Memory" : def.to === "/notifications" ? "Notifications" : def.to === "/automations" ? "Automations" : "Integrations"}`, to: def.to }],
    });
    systemStateOf.set(def.id, state);
    if (matched.length === 1) nodeOfService.set(matched[0]!.id, sys.id);
    if (matched.length > 1) {
      for (const s of matched) {
        const m = node({
          id: `service:${s.id}`, label: s.name, kind: "moon", style: def.style, parent: sys.id, state: s.state, source: s.source, stateReason: s.reason, summary: s.detail,
          rows: [{ label: "State", value: s.label }, { label: "Source", value: s.source }, { label: "Last verified", value: s.lastVerifiedAt ? new Date(s.lastVerifiedAt).toISOString() : "never" }],
          links: [{ label: "Open Integrations", to: "/integrations" }], serviceIds: [s.id], aliases: [def.label.toLowerCase()],
        });
        nodeOfService.set(s.id, m.id);
      }
    }
    if (def.id === "energy" && o) {
      const readings = o.home.groups.filter((g) => g.id === "electricity" || g.id === "solar-battery");
      const present = readings.filter((g) => g.configured);
      sys.lists.push(present.length
        ? { title: "Readings", items: present.flatMap((g) => g.readings.map((r) => ({ text: `${r.label ?? r.id}: ${r.ok && r.value !== null && r.value !== undefined ? `${r.value}${r.unit ? ` ${r.unit}` : ""}` : "no reading"}` }))) }
        : { title: "Readings", items: [], empty: "Not configured." });
      if (!present.length) sys.summary = "Not configured. No Home Assistant entities are named for energy.";
    }
    if (def.id === "security" && o && o.infrastructure.monitoring.monitors.length) {
      sys.lists.push({ title: "Monitors", items: o.infrastructure.monitoring.monitors.slice(0, 12).map((m) => ({ text: `${m.name}: ${m.state}` })) });
    }
    if (def.id === "n8n" && o && o.automation.needsAttention.length) {
      sys.lists.push({ title: "Workflows needing attention", items: o.automation.needsAttention.slice(0, 8).map((w) => ({ text: `${w.name}${w.reason ? `: ${w.reason}` : ""}`, tone: "degraded" as const })) });
    }
    if ((def.id === "lenovo" || def.id === "workstation") && o) {
      const leases = o.workerActivity.workers.filter((w) => matched.some((s) => s.id === `worker:${w.id}`)).flatMap((w) => w.leases);
      sys.lists.push({ title: "Jobs running here", items: leases.map((l) => ({ text: l.title ?? l.taskId })), empty: "No job running." });
    }
  }

  // ---- Services that no system claims ----
  for (const s of services) {
    if (used.has(s.id)) continue;
    const machine = /^(worker|collector):/.test(s.id);
    const n = node({
      id: `service:${s.id}`, label: s.name, kind: "service", style: machine ? "machine" : "service", state: s.state, source: s.source, stateReason: s.reason, summary: s.detail,
      rows: [{ label: "State", value: s.label }, { label: "Source", value: s.source }], serviceIds: [s.id], links: [{ label: "Open Integrations", to: "/integrations" }],
      lists: machine && o ? [{ title: "Jobs running here", items: o.workerActivity.workers.filter((w) => `worker:${w.id}` === s.id).flatMap((w) => w.leases).map((l) => ({ text: l.title ?? l.taskId })), empty: "No job running." }] : [],
    });
    nodeOfService.set(s.id, n.id);
  }

  // ---- Business worlds: the operator only, states and counts only ----
  const businessNodes: UniverseNode[] = [];
  // Every business is registered, whatever is drawn, so a name that repeats beyond the display limit still counts as ambiguous.
  const allBusinesses = operator && f.businesses ? f.businesses : [];
  const MAX_BUSINESSES = 12;
  if (operator && f.businesses) {
    for (const b of f.businesses.slice(0, MAX_BUSINESSES)) {
      const n = node({
        id: `business:${b.id}`, label: b.name, kind: "business", style: "business", state: "not_configured", source: provenance,
        stateReason: "A business workspace has no health of its own; its integrations are listed on the Integrations page.",
        summary: `${plural(b.integrations, "integration")} in this workspace. Business data stays in its workspace and is not shown here.`,
        rows: [{ label: "Integrations", value: String(b.integrations) }], links: [{ label: "Open Businesses", to: "/businesses" }], aliases: ["business", "workspace"], projectKeys: [b.id, b.name],
      });
      businessNodes.push(n);
    }
  }
  for (const s of businessServices) {
    const n = node({
      id: `service:${s.id}`, label: s.name, kind: "service", style: "business", state: s.state, source: s.source, stateReason: s.reason, summary: s.detail,
      rows: [{ label: "State", value: s.label }], serviceIds: [s.id], links: [{ label: "Open Integrations", to: "/integrations" }],
    });
    nodeOfService.set(s.id, n.id);
  }

  // ---- Projects (the owner's workspace projects) ----
  // Tasks point at projects by stable id first, then by exact name when exactly one project has it. Nothing is fuzzy-matched.
  const projectIndex: ProjectRef[] = allBusinesses.map((b, i) => ({ id: b.id, name: b.name, node: i < MAX_BUSINESSES ? `business:${b.id}` : null }));
  if (operator && f.projects) {
    // A project joins a business only when exactly one business matches it (its id first, then its exact name). More than one
    // match is ambiguous, so the project stays separate rather than being filed under a guess.
    const absorbing = (p: { id: string; name: string }): UniverseNode | null => {
      const byId = allBusinesses.filter((x) => x.id === p.id);
      const hits = byId.length ? byId : allBusinesses.filter((x) => x.name === p.name);
      if (hits.length !== 1) return null;   // none, or ambiguous (counting businesses that are not drawn)
      return businessNodes.find((n) => n.id === `business:${hits[0]!.id}`) ?? null;   // a unique but undrawn business absorbs nothing
    };
    const absorbed = new Map<string, UniverseNode>();
    for (const p of f.projects) { const b = absorbing(p); if (b) absorbed.set(p.id, b); }
    const separate = f.projects.filter((p) => !absorbed.has(p.id));
    for (const p of f.projects) {
      const b = absorbed.get(p.id);
      if (b) { b.lists.length || b.lists.push({ title: "Projects", items: [] }); b.lists[0]!.items.push({ text: p.name }); projectIndex.push({ id: p.id, name: p.name, node: b.id }); }
    }
    // The registry is complete before the display limit: projects past it are indexed too (undrawn), so they still count for ambiguity.
    separate.forEach((p, i) => {
      if (i >= MAX_PROJECTS) { projectIndex.push({ id: p.id, name: p.name, node: null }); return; }
      const n = node({ id: `project:${p.id}`, label: p.name, kind: "project", style: "project", state: "not_configured", source: provenance, stateReason: "A project has no health state; it is a place work happens.", summary: "A workspace project.", links: [{ label: "Open Projects", to: "/projects" }], projectKeys: [p.id, p.name], aliases: ["project"] });
      projectIndex.push({ id: p.id, name: p.name, node: n.id });
    });
    if (separate.length > MAX_PROJECTS) {
      node({ id: "project:more", label: `+${separate.length - MAX_PROJECTS} more projects`, kind: "project", style: "project", summary: "Not all projects are drawn.", stateReason: "Open Projects for the full list.", lists: [{ title: "Not drawn", items: separate.slice(MAX_PROJECTS).map((p) => ({ text: p.name })) }], links: [{ label: "Open Projects", to: "/projects" }] });
    }
  }
  // Open work per project, for the detail panel.
  if (snapshot) {
    for (const [taskId, key] of Object.entries(office?.taskProjects ?? {})) {
      const t = snapshot.tasks.find((x) => x.id === taskId);
      const hit = resolveProject(projectIndex, key);
      const n = hit && "node" in hit ? nodes.find((x) => x.id === hit.node) : undefined;
      if (t && n) {
        let list = n.lists.find((l) => l.title === "Open work");
        if (!list) { list = { title: "Open work", items: [] }; n.lists.push(list); }
        list.items.push({ text: `${t.title} (${t.state.replaceAll("_", " ")})` });
      }
    }
  }

  // Demonstration facts can never read as verified, whatever they claim.
  if (f.fixture) {
    for (const n of nodes) {
      if (n.backing === "record") n.source = "fixture";
      if (n.state === "connected" || n.state === "operational") { n.state = "unverified"; n.stateReason = `${n.stateReason} (Demonstration data, so it is not verified.)`; }
      n.stateLabel = STATE_LABELS[n.state];
    }
  }

  // ---- Edges ----
  const byId = new Map(nodes.map((n) => [n.id, n]));
  /** The link a node's own state supports. Only a real source can be operational or connected; a failure stays a failure. */
  const linkKind = (n: UniverseNode | undefined): EdgeKind => {
    if (!n || n.backing !== "record") return "planned";
    if (n.state === "degraded") return "degraded";
    if (n.state === "operational" || n.state === "connected") return provenance === "real" && n.source === "real" ? n.state : "unverified";
    return n.state === "unverified" ? "unverified" : "planned";
  };
  const wording = (kind: EdgeKind, working: string, planned: string): string => {
    if (kind === "operational") return working;
    if (kind === "connected") return "Connected; not shown working";
    if (kind === "degraded") return "Interrupted: it is failing or unreachable";
    if (kind === "unverified") return "Not verified: nothing confirms this link";
    return planned;
  };
  for (const n of nodes) {
    if (n.parent || n.id === "agent:ozo") continue;
    if (n.kind === "project" || n.kind === "business") continue;
    if (n.id === "agent:sys") continue;
    const kind = linkKind(n);
    const text = n.kind === "agent"
      ? wording(kind, "Ozo can hand it work", "Planned or conceptual: no verified channel yet")
      : wording(kind, "Reports to Mission Control", n.backing === "planned" ? "Planned: not set up" : "Planned: not yet verified");
    edge(n.id, "agent:ozo", kind, text, n.stateReason || n.summary);
  }
  const sysStatus = statusOf("sys");
  const sysKind = linkKind(byId.get("agent:sys"));
  if (byId.has("system:security")) edge("agent:sys", "system:security", sysKind, wording(sysKind, "Sys reads this monitoring", "Planned: Sys has no verified source"), sysStatus?.reason ?? "No office state.");
  edge("agent:sys", "agent:ozo", sysKind, wording(sysKind, "Sys reports to Ozo", "Planned: Sys has no verified source"), sysStatus?.reason ?? "No office state.");
  const energy = byId.get("system:energy"), home = byId.get("system:smart-home");
  if (energy && home) {
    const a = linkKind(energy), b = linkKind(home);
    const order: EdgeKind[] = ["degraded", "planned", "unverified", "connected", "operational"];
    const kind = order[Math.min(order.indexOf(a), order.indexOf(b))]!;
    edge(energy.id, home.id, kind, wording(kind, "Readings come from Home Assistant", "Planned: readings would come from Home Assistant"), "Energy readings are read from named Home Assistant entities.");
  }
  if (snapshot && o) {
    // Activity is real only on a real host. On a simulation or fixture it is drawn as a demonstration and never counted as a link.
    const real = provenance === "real";
    const note = real ? "" : " (Simulated or fixture activity, not a real record.)";
    const named = (s: string) => (real ? s : `Demonstration: ${s}`);
    for (const t of snapshot.tasks.filter((x) => x.state === "running")) {
      const who = routeCharacter(t);
      if (!who) continue;
      for (const w of o.workerActivity.workers) {
        if (!w.leases.some((l) => l.taskId === t.id)) continue;
        const target = nodeOfService.get(`worker:${w.id}`);
        if (target) edge(byId.get(target)?.parent ?? target, `agent:${who}`, real ? "operational" : "demo", named(`Running "${t.title}"`), `A worker lease on task ${t.id}.${note}`);
      }
      const hit = resolveProject(projectIndex, office?.taskProjects?.[t.id]);
      if (hit && "node" in hit) edge(`agent:${who}`, hit.node, real ? "task" : "demo", named(`Working: ${t.title}`), `Running task ${t.id}.${note}`);
    }
    for (const r of snapshot.reviews.filter((x) => x.state === "in_progress" && x.reviewerRoute)) {
      const a = routeOf(r.authorRoute.providerId, r.authorRoute.modelId), b = routeOf(r.reviewerRoute!.providerId, r.reviewerRoute!.modelId);
      if (a && b && a !== b) edge(`agent:${a}`, `agent:${b}`, real ? "handoff" : "demo", named("Review in progress"), `Recorded review ${r.id}, revision ${r.revisions}.${note}`);
    }
  }

  return { at: f.now, fixture: f.fixture, simulated, provenance, projects: projectIndex, nodes, edges, statuses, notices };

  function routeOf(providerId: string, modelId: string): CharacterId | null {
    const probe = { id: "", agentId: "", title: "", kind: "", state: "", providerId, modelId, createdAt: 0, startedAt: null, finishedAt: null } as OfficeTask;
    return routeCharacter(probe);
  }
}

function routeCharacter(t: OfficeTask): CharacterId | null {
  return characterForRoute(t.providerId, t.modelId);
}
export { routeCharacter };
