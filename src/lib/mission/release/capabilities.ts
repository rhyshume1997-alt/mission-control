/**
 * The capability register. Each entry has a baseline state from what the code can do, and the effective state adds what the
 * owner has done. States:
 *   implemented  : built, tested and works with real local data
 *   simulated    : works only with labelled fixtures or demonstration data
 *   configured   : implemented and switched on by the owner (a gate or host flag is open)
 *   commissioned : configured and the owner has recorded an explicit commissioning approval
 *   unavailable  : not built in this release
 * Nothing becomes configured or commissioned by itself.
 */
export const states = ["unavailable", "simulated", "implemented", "configured", "commissioned"] as const;
export type CapabilityState = (typeof states)[number];
export type BaseState = "unavailable" | "simulated" | "implemented";

export type Capability = {
  id: string;
  area: string;
  name: string;
  since: string;
  base: BaseState;
  summary: string;
  /** How the owner turns it on. */
  enable: string;
  /** Only real, implemented capabilities can be commissioned. */
  commissionable: boolean;
  prerequisites: string[];
  evidence: string;
};
const cap = (c: Capability): Capability => c;

export const capabilities: Capability[] = [
  cap({ id: "profile", area: "Core", name: "Operator profile, sessions and viewer accounts", since: "v0.1", base: "implemented", summary: "Single trusted operator, optional viewers, hashed credentials, expiring sessions.", enable: "Set the bootstrap password once.", commissionable: false, prerequisites: [], evidence: "docs/SECURITY.md, host tests" }),
  cap({ id: "fleet", area: "Fleet", name: "Collector fleet telemetry", since: "v0.2", base: "implemented", summary: "Windows and Ubuntu collectors report CPU, memory, disk and network over a private link.", enable: "Install a collector and enrol it.", commissionable: true, prerequisites: ["The device is on the private network.", "A collector token has been created for this device only.", "The collector configuration contains no other credential."], evidence: "collectors/, docs/INSTALL.md" }),
  cap({ id: "platform", area: "Core", name: "Modules, approvals and notifications", since: "v0.2", base: "implemented", summary: "Module switches, default-deny viewer grants, single-use approvals, deduplicated notifications.", enable: "Enabled by default; modules are individually switchable.", commissionable: false, prerequisites: [], evidence: "docs/PLATFORM-FOUNDATION.md" }),
  cap({ id: "ozo", area: "Intelligence", name: "Ozo assistant (offline)", since: "v0.3", base: "implemented", summary: "Deterministic, evidence-cited assistant with explicit memory. No model is called by default.", enable: "Always available offline.", commissionable: false, prerequisites: [], evidence: "docs/OZO-V0.3.md" }),
  cap({ id: "ozo-inference", area: "Intelligence", name: "Ozo model-backed replies", since: "v0.3", base: "implemented", summary: "Optional replies from a private model endpoint. Off unless a private provider is configured.", enable: "Configure a private provider and MC_OZO_INFERENCE.", commissionable: true, prerequisites: ["A private model endpoint the owner controls is running.", "The owner has accepted that prompts go to that endpoint."], evidence: "docs/OZO-V0.3.md" }),
  cap({ id: "network", area: "Infrastructure", name: "Network intelligence", since: "v0.4", base: "implemented", summary: "Collector-reported latency, outages and optional speed tests with evidence and coverage.", enable: "MC_NETWORK_LIVE=1 and a collector report.", commissionable: true, prerequisites: ["Collectors report from the network being measured.", "The owner accepts that speed tests use bandwidth.", "The network module is enabled."], evidence: "docs/NETWORK-V0.4.md" }),
  cap({ id: "hardware", area: "Infrastructure", name: "Hardware intelligence", since: "v0.5", base: "implemented", summary: "Per-collector GPU, memory and storage history with epochs, rollups, gaps and bounded storage.", enable: "MC_HARDWARE_LIVE=1 and MC_HARDWARE_COLLECTORS naming each collector.", commissionable: true, prerequisites: ["Each collector is named individually.", "The collector runs the hardware module on the device.", "The owner accepts the retention limits."], evidence: "docs/HARDWARE-V0.5.md" }),
  cap({ id: "local-ai-inspect", area: "Intelligence", name: "Local AI runtime inspection", since: "v0.6", base: "implemented", summary: "Reads version, installed and loaded models from a private Ollama endpoint.", enable: "MC_AI_RUNTIME_LIVE=1, the inspect gate and a configured private runtime.", commissionable: true, prerequisites: ["An Ollama runtime is installed by the owner on a private address.", "The endpoint is a private IPv4 address.", "The inspect gate is opened by the owner."], evidence: "docs/LOCAL-AI-V0.6.md" }),
  cap({ id: "local-ai-actions", area: "Intelligence", name: "Local AI model management and inference", since: "v0.6", base: "implemented", summary: "Load, unload, download, delete and a single generation, each behind its own gate with typed confirmation.", enable: "MC_AI_ACTIONS_LIVE=1 plus the models or inference gate.", commissionable: true, prerequisites: ["Inspection is commissioned and working.", "The owner accepts that downloads use disk and bandwidth.", "GPU headroom has been reviewed in Hardware intelligence."], evidence: "docs/LOCAL-AI-V0.6.md" }),
  cap({ id: "local-ai-execution", area: "Agents", name: "Local AI agent execution (Ollama)", since: "v1.1", base: "implemented", summary: "Template tasks run as bounded, streamed, cancellable generations on a private Ollama runtime, with hardware-backed fit checks and measured timings.", enable: "MC_AGENTS_LIVE=1, MC_AI_RUNTIME_LIVE=1, MC_AI_ACTIONS_LIVE=1, the inference gate and the agent execute gate.", commissionable: true, prerequisites: ["Local AI inspection is commissioned and shows current models.", "Hardware evidence is current and names the GPU that hosts the runtime (set MC_AI_HARDWARE_DEVICE if several devices report VRAM).", "A first supervised test generation has been reviewed.", "The owner accepts that generations use GPU, power and time."], evidence: "docs/LOCAL-AI-EXECUTION-V1.1.md" }),
  cap({ id: "agent-workflows", area: "Agents", name: "Evidence-based agent workflows", since: "v1.3", base: "implemented", summary: "Website audit, prospect research, competitor research, repository monitoring and documentation review produce cited reports with proposed actions the owner decides on, plus structured handovers to ChatGPT, Codex, Claude and Gemini. They read only approved evidence and write nothing.", enable: "Open the agent gates; the workflow's evidence source must be connected and approved for the workspace (public web pages or GitHub).", commissionable: false, prerequisites: [], evidence: "docs/WORKFLOWS-V1.3.md" }),
  cap({ id: "commissioning-sequence", area: "Core", name: "Supervised commissioning sequence", since: "v1.4", base: "implemented", summary: "Eleven guided steps for the Lenovo host and the RTX 5080 desktop with automatic verification where evidence exists, owner attestations where it does not, measurement capture and an emergency stop drill. It performs nothing on any device.", enable: "Open Settings, then the commissioning sequence.", commissionable: false, prerequisites: [], evidence: "docs/COMMISSIONING-V1.4.md" }),
  cap({ id: "agent-library", area: "Agents", name: "Agent template library, provider registry and routing", since: "v0.7", base: "implemented", summary: "Thirty inactive templates, closed read and draft tool catalogue, provider registry, routing with dispatch-time revalidation, handovers, usage and evaluation.", enable: "Open the register gate and register an agent.", commissionable: false, prerequisites: [], evidence: "docs/AGENT-LIBRARY-V0.7.md" }),
  cap({ id: "agent-fixture", area: "Agents", name: "Agent queue and fixture execution", since: "v0.7", base: "simulated", summary: "Persistent queue, budgets, approvals, global stop and recovery. Only an offline fixture adapter runs.", enable: "Open the schedule and execute gates.", commissionable: false, prerequisites: [], evidence: "docs/AGENT-LIBRARY-V0.7.md" }),
  cap({ id: "agent-live", area: "Agents", name: "Live agent execution (Claude Code, Codex, n8n, cloud models)", since: "v0.7", base: "unavailable", summary: "Declared adapter interfaces that refuse to execute.", enable: "Not available in this release.", commissionable: false, prerequisites: [], evidence: "docs/AGENT-LIBRARY-V0.7.md" }),
  cap({ id: "business-fixture", area: "Business", name: "Business workspaces and fixture feeds", since: "v0.8", base: "simulated", summary: "Six workspaces with scoped, labelled fixture feeds, separation rules and an audit trail.", enable: "Enable an integration for a workspace (fixture feed only).", commissionable: false, prerequisites: [], evidence: "docs/BUSINESS-V0.8.md" }),
  cap({ id: "business-live", area: "Business", name: "Live read-only business integrations", since: "v1.2", base: "implemented", summary: "GitHub, Vercel, website availability, n8n, Supabase, Google Calendar and Microsoft Calendar are read through documented APIs with scoped credentials, bounded and audited requests. Each is individually connected and approved per workspace.", enable: "MC_BUSINESS_LIVE=1, a credential file per workspace and integration, then connect and approve in the Business page.", commissionable: true, prerequisites: ["A least-privilege, read-only credential has been created in the vendor console for this workspace only.", "The credential file is placed on the host readable by the service user only.", "The owner accepts which vendor host receives the requests and which read scopes are granted.", "A first refresh has been reviewed against the vendor's own dashboard."], evidence: "docs/BUSINESS-LIVE-V1.2.md" }),
  cap({ id: "email-live", area: "Business", name: "Email, analytics and project tool integrations", since: "v0.8", base: "unavailable", summary: "Declared only. Mail content is never read; no adapter exists yet.", enable: "Not available in this release.", commissionable: false, prerequisites: [], evidence: "docs/BUSINESS-LIVE-V1.2.md" }),
  cap({ id: "backups", area: "Resilience", name: "Encrypted, verified and rehearsed backups", since: "v0.9", base: "implemented", summary: "Snapshots with optional AES-256-GCM, inventory, verification and restore rehearsal.", enable: "Create a backup from the Backups page.", commissionable: true, prerequisites: ["A passphrase is stored in the owner's password manager.", "Backups are copied to a second device.", "A restore rehearsal has passed."], evidence: "docs/RECOVERY-V0.9.md" }),
  cap({ id: "incidents", area: "Resilience", name: "Incidents, rotation records and configuration checks", since: "v0.9", base: "implemented", summary: "Incident timeline, rotation procedures with owner-recorded dates, configuration validation.", enable: "Always available to the operator.", commissionable: false, prerequisites: [], evidence: "docs/SECURITY-REVIEW-V0.9.md" }),
  cap({ id: "tailscale", area: "Access", name: "Tailscale private access", since: "v0.9", base: "unavailable", summary: "A written design. Mission Control changes no network configuration.", enable: "Owner follows docs/RECOVERY-V0.9.md.", commissionable: false, prerequisites: [], evidence: "docs/RECOVERY-V0.9.md" }),
  cap({ id: "wake", area: "Access", name: "Wake on LAN", since: "v0.9", base: "unavailable", summary: "A gate and a plan exist. No sender is built.", enable: "Not available in this release.", commissionable: false, prerequisites: [], evidence: "docs/RECOVERY-V0.9.md" }),
  cap({ id: "nas", area: "Storage", name: "NAS and external storage", since: "v0.9", base: "unavailable", summary: "A written design. Mission Control does not mount or write to external storage.", enable: "Owner follows docs/RECOVERY-V0.9.md.", commissionable: false, prerequisites: [], evidence: "docs/RECOVERY-V0.9.md" }),
  cap({ id: "tablet", area: "Core", name: "Tablet control panel", since: "v1.0", base: "implemented", summary: "Large-target panel for global stop, operating mode, approvals and system status.", enable: "Open the Tablet page.", commissionable: false, prerequisites: [], evidence: "docs/OPERATING-MANUAL.md" }),
];

export type Facts = {
  /** Capability ids the owner has switched on (host flag or gate). */
  on: string[];
  /** Capability ids with a recorded owner commissioning approval. */
  approved: string[];
};
/** Effective state: baseline, raised only by owner actions. Unavailable and simulated capabilities never rise past their baseline. */
export function effectiveState(c: Capability, facts: Facts): CapabilityState {
  if (c.base !== "implemented") return c.base;
  if (c.commissionable && facts.approved.includes(c.id) && facts.on.includes(c.id)) return "commissioned";
  if (facts.on.includes(c.id)) return "configured";
  return "implemented";
}
