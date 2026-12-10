/**
 * The capability registry: what each provider can actually do here, and how we know. A capability is never reported as
 * working from a vendor's marketing or a static list. Its status comes only from evidence the host holds:
 *
 * - `demonstrated`: a real (non-fixture) run through this channel has succeeded on this host;
 * - `ready`: every prerequisite is in place (tool verified on the desktop, model installed, or key, cap and endpoint
 *   confirmed), but no run has succeeded yet;
 * - `blocked`: something is missing, and the blockers say what;
 * - `manual`: only possible by the owner copying work in and out of the vendor's own app (a handover), never automated;
 * - `not_offered`: the vendor does not offer it through any channel we are allowed to use.
 */
export const capabilityIds = ["chat", "coding_agent", "code_review", "image_generation", "research", "multimodal_input", "private_local"] as const;
export type CapabilityId = (typeof capabilityIds)[number];
export const vendorIds = ["claude", "chatgpt", "gemini", "qwen", "meta"] as const;
export type VendorId = (typeof vendorIds)[number];
export type CapabilityStatus = "demonstrated" | "ready" | "blocked" | "manual" | "not_offered";

type Channel =
  | { kind: "worker"; executor: "claude_code" | "codex" | "gemini" | "ollama" | "opencode"; modelPrefix?: string; billing: "subscription" | "local" }
  | { kind: "cloud"; providerId: "cloud-anthropic" | "cloud-openai" | "cloud-gemini" | "cloud-meta"; billing: "metered_api" }
  | { kind: "local"; modelPrefix: string; billing: "local" }
  | { kind: "manual"; app: string; billing: "subscription" }
  | { kind: "none"; why: string };

/** The catalogue: which channel would carry each capability. Facts checked on official pages on 6 December 2026. */
const catalogue: Record<VendorId, Partial<Record<CapabilityId, Channel[]>>> = {
  claude: {
    coding_agent: [{ kind: "worker", executor: "claude_code", billing: "subscription" }],
    code_review: [{ kind: "worker", executor: "claude_code", billing: "subscription" }, { kind: "cloud", providerId: "cloud-anthropic", billing: "metered_api" }],
    chat: [{ kind: "cloud", providerId: "cloud-anthropic", billing: "metered_api" }, { kind: "manual", app: "Claude app", billing: "subscription" }],
    research: [{ kind: "manual", app: "Claude app", billing: "subscription" }],
    multimodal_input: [{ kind: "cloud", providerId: "cloud-anthropic", billing: "metered_api" }],
    image_generation: [{ kind: "none", why: "Claude does not generate images." }],
    private_local: [{ kind: "none", why: "Claude runs on Anthropic's servers." }],
  },
  chatgpt: {
    coding_agent: [{ kind: "worker", executor: "codex", billing: "subscription" }],
    code_review: [{ kind: "worker", executor: "codex", billing: "subscription" }, { kind: "cloud", providerId: "cloud-openai", billing: "metered_api" }],
    chat: [{ kind: "cloud", providerId: "cloud-openai", billing: "metered_api" }, { kind: "manual", app: "ChatGPT app", billing: "subscription" }],
    image_generation: [{ kind: "cloud", providerId: "cloud-openai", billing: "metered_api" }, { kind: "manual", app: "ChatGPT app", billing: "subscription" }],
    research: [{ kind: "manual", app: "ChatGPT app", billing: "subscription" }],
    multimodal_input: [{ kind: "cloud", providerId: "cloud-openai", billing: "metered_api" }],
    private_local: [{ kind: "none", why: "ChatGPT runs on OpenAI's servers." }],
  },
  gemini: {
    chat: [{ kind: "cloud", providerId: "cloud-gemini", billing: "metered_api" }, { kind: "manual", app: "Gemini app", billing: "subscription" }],
    research: [{ kind: "cloud", providerId: "cloud-gemini", billing: "metered_api" }, { kind: "manual", app: "Gemini app", billing: "subscription" }],
    multimodal_input: [{ kind: "cloud", providerId: "cloud-gemini", billing: "metered_api" }],
    code_review: [{ kind: "worker", executor: "gemini", billing: "subscription" }, { kind: "cloud", providerId: "cloud-gemini", billing: "metered_api" }],
    image_generation: [{ kind: "manual", app: "Gemini app", billing: "subscription" }],
    // Through the Antigravity CLI (agy) on the desktop worker, signed in with the owner's Google account.
    coding_agent: [{ kind: "worker", executor: "gemini", billing: "subscription" }],
    private_local: [{ kind: "local", modelPrefix: "gemma", billing: "local" }],
  },
  qwen: {
    chat: [{ kind: "worker", executor: "ollama", modelPrefix: "qwen", billing: "local" }, { kind: "local", modelPrefix: "qwen", billing: "local" }],
    private_local: [{ kind: "worker", executor: "ollama", modelPrefix: "qwen", billing: "local" }, { kind: "local", modelPrefix: "qwen", billing: "local" }],
    code_review: [{ kind: "worker", executor: "ollama", modelPrefix: "qwen", billing: "local" }],
    coding_agent: [{ kind: "worker", executor: "opencode", modelPrefix: "qwen", billing: "local" }],
    image_generation: [{ kind: "none", why: "Qwen text models do not generate images." }],
    research: [{ kind: "none", why: "Local models have no web access here." }],
  },
  meta: {
    chat: [{ kind: "cloud", providerId: "cloud-meta", billing: "metered_api" }, { kind: "local", modelPrefix: "llama", billing: "local" }, { kind: "manual", app: "Meta AI app", billing: "subscription" }],
    private_local: [{ kind: "local", modelPrefix: "llama", billing: "local" }, { kind: "worker", executor: "ollama", modelPrefix: "llama", billing: "local" }],
    image_generation: [{ kind: "manual", app: "Meta AI app", billing: "subscription" }],
    coding_agent: [{ kind: "none", why: "No authorised Meta coding agent is wired in." }],
  },
};

export type CapabilityEvidence = {
  /** What the desktop worker last reported: executor, whether its version check passed, and installed models. */
  workerExecutors: { id: string; verified: boolean; models: string[] }[];
  workerOnline: boolean;
  /** Models the Lenovo's own runtime lists. */
  localModels: string[];
  /** Per cloud provider: the blockers `cloudBlockers` reports for a minimal task. Empty means ready. */
  cloudBlockers: Record<string, string[]>;
  /** Provider ids (and worker routes) with at least one succeeded non-fixture run. */
  succeededRoutes: { providerId: string; modelId: string }[];
};

export type CapabilityEntry = { vendor: VendorId; capability: CapabilityId; status: CapabilityStatus; channel: string; billing: string; detail: string[] };

const rank: Record<CapabilityStatus, number> = { demonstrated: 4, ready: 3, manual: 2, blocked: 1, not_offered: 0 };
const hasPrefix = (models: string[], prefix?: string) => !prefix || models.some((m) => m.toLowerCase().startsWith(prefix));

function judge(ch: Channel, e: CapabilityEvidence): Omit<CapabilityEntry, "vendor" | "capability"> {
  if (ch.kind === "none") return { status: "not_offered", channel: "none", billing: "none", detail: [ch.why] };
  if (ch.kind === "manual") return { status: "manual", channel: `owner handover through the ${ch.app}`, billing: "the owner's plan", detail: ["Not automated: the owner copies the brief in and the result back."] };
  if (ch.kind === "worker") {
    const route = `worker-${ch.executor}`;
    const ex = e.workerExecutors.find((x) => x.id === ch.executor);
    const blockers: string[] = [];
    if (!e.workerOnline) blockers.push("the desktop worker is not online");
    if (!ex) blockers.push(`the desktop worker has not reported ${ch.executor}`);
    else if (!ex.verified) blockers.push(`${ch.executor} did not pass its version check on the desktop`);
    if (ex && ch.modelPrefix && !hasPrefix(ex.models, ch.modelPrefix)) blockers.push(`no ${ch.modelPrefix} model is installed on the desktop`);
    const ran = e.succeededRoutes.some((r) => r.providerId === route && (!ch.modelPrefix || r.modelId.toLowerCase().startsWith(ch.modelPrefix)));
    const billing = ch.billing === "subscription" ? "the owner's subscription allowance (owner-started tasks only)" : "local, no API charge";
    if (blockers.length) return { status: "blocked", channel: `desktop worker: ${ch.executor}`, billing, detail: ran ? [...blockers, "a run has succeeded through this channel before"] : blockers };
    return { status: ran ? "demonstrated" : "ready", channel: `desktop worker: ${ch.executor}`, billing, detail: [] };
  }
  if (ch.kind === "local") {
    const ran = e.succeededRoutes.some((r) => r.providerId.startsWith("local-") && r.modelId.toLowerCase().startsWith(ch.modelPrefix));
    const present = hasPrefix(e.localModels, ch.modelPrefix);
    const status: CapabilityStatus = !present ? "blocked" : ran ? "demonstrated" : "ready";
    return { status, channel: "Lenovo local runtime", billing: "local, no API charge", detail: present ? [] : [`no ${ch.modelPrefix} model is installed on the Lenovo`] };
  }
  const blockers = e.cloudBlockers[ch.providerId] ?? ["the provider is not registered"];
  const ran = e.succeededRoutes.some((r) => r.providerId === ch.providerId);
  return { status: blockers.length ? "blocked" : ran ? "demonstrated" : "ready", channel: `API: ${ch.providerId}`, billing: "metered API, charged per use within the owner's cap", detail: blockers };
}

/** The registry, one entry per vendor and capability, showing the best channel and why the others are not used. */
export function capabilityRegistry(e: CapabilityEvidence): CapabilityEntry[] {
  const out: CapabilityEntry[] = [];
  for (const vendor of vendorIds) {
    for (const capability of capabilityIds) {
      const channels = catalogue[vendor][capability];
      if (!channels) { out.push({ vendor, capability, status: "not_offered", channel: "none", billing: "none", detail: ["Not offered through any channel wired in here."] }); continue; }
      const judged = channels.map((c) => judge(c, e));
      const best = judged.reduce((a, b) => (rank[b.status] > rank[a.status] ? b : a));
      const others = judged.filter((j) => j !== best && j.status === "blocked").map((j) => `${j.channel}: ${j.detail.join("; ")}`);
      out.push({ vendor, capability, ...best, detail: [...best.detail, ...others] });
    }
  }
  return out;
}

/** True only when the capability can run automatically right now through a channel with evidence behind it. */
export const canRun = (registry: CapabilityEntry[], vendor: VendorId, capability: CapabilityId) =>
  registry.some((r) => r.vendor === vendor && r.capability === capability && (r.status === "ready" || r.status === "demonstrated"));
