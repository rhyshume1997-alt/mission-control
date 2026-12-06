import type { TaskRow } from "./agents-store.ts";

/**
 * Execution adapter interfaces. Only the fixture adapter can run anything: it is deterministic, offline and free.
 * Every other adapter is a declared interface that returns a dry-run plan and refuses to execute in this release.
 */
export const adapterKinds = ["fixture", "workflow", "ollama", "cloud_api", "claude_code", "codex", "n8n", "generic_http", "worker"] as const;
export type AdapterKind = (typeof adapterKinds)[number];

export type AdapterResult = { tokens: number; apiUsdMicro: number; output: string; costBasis: string };
export type Adapter = {
  kind: AdapterKind;
  label: string;
  /** True only for adapters that exist in this release. */
  executable: boolean;
  /** What would be sent or run. Never contains a secret. */
  plan(task: TaskRow): { summary: string; sends: string[] };
  execute(task: TaskRow, signal: AbortSignal, meta: { fields: string[] }): Promise<AdapterResult>;
};

const declared = (kind: AdapterKind, label: string, sends: string[]): Adapter => ({
  kind, label, executable: false,
  plan: (task) => ({ summary: `${label} would run "${task.title.slice(0, 60)}". Nothing was sent.`, sends }),
  execute: async () => { throw new Error("adapter_not_enabled"); },
});

const fixture: Adapter = {
  kind: "fixture", label: "Fixture adapter (offline, deterministic)", executable: true,
  plan: (task) => ({ summary: `Produce a labelled fixture result for "${task.title.slice(0, 60)}". No model is called.`, sends: [] }),
  async execute(task, signal, meta) {
    if (signal.aborted) throw new Error("aborted");
    const fields = meta.fields.length ? meta.fields : ["summary", "evidence"];
    return {
      tokens: Math.min(task.budgetRequest.tokens ?? 0, 120 + task.input.length),
      apiUsdMicro: 0,
      costBasis: "fixture: no model was called, so there is no API charge, electricity or hardware use to measure",
      output: ["FIXTURE RESULT. No model was run and no external source was read.", `Task: ${task.title}`, ...fields.map((f) => `${f}: (fixture placeholder)`), "Evidence: none. A real run must cite recorded evidence with timestamps."].join("\n"),
    };
  },
};

/** Deterministic workflows (audits, research, monitoring). The host runs them; this entry only declares the adapter. */
const workflow: Adapter = {
  kind: "workflow", label: "Deterministic workflow (evidence-based, no model)", executable: true,
  plan: (task) => ({ summary: `Gather the approved evidence for "${task.title.slice(0, 60)}" and produce a cited report with proposed actions. Nothing is written anywhere.`, sends: ["read-only requests to hosts and repositories you approved, if the workflow needs them"] }),
  execute: async () => { throw new Error("handled_by_host"); },
};
export const adapters: Record<AdapterKind, Adapter> = {
  fixture,
  workflow,
  ollama: declared("ollama", "Local Ollama runtime", ["a generate request to the configured private runtime endpoint"]),
  cloud_api: declared("cloud_api", "Cloud model API (ChatGPT, Claude, Gemini, Llama)", ["one request to the vendor's documented API host, only once the owner has commissioned the provider and approved a budget"]),
  claude_code: declared("claude_code", "Claude Code (official CLI)", ["a prompt to the official command-line client the owner has installed"]),
  codex: declared("codex", "Codex (official CLI)", ["a prompt to the official command-line client the owner has installed"]),
  n8n: declared("n8n", "n8n workflow", ["a webhook call to an owner-approved private workflow"]),
  generic_http: declared("generic_http", "Generic private HTTP service", ["a request to an owner-approved private address"]),
  worker: declared("worker", "Desktop worker (Claude Code, Codex, OpenCode or Ollama on the desktop)", ["a job the enrolled desktop worker pulls over the private network; this host never connects out to run it"]),
};
/** The adapter a provider id maps to. Unknown providers have no adapter and cannot run. */
export function adapterFor(providerId: string): Adapter | null {
  if (providerId === "fixture") return adapters.fixture;
  if (providerId === "workflow") return adapters.workflow;
  if (providerId.startsWith("local-")) return adapters.ollama;
  if (providerId.startsWith("cloud-")) return adapters.cloud_api;
  if (providerId.startsWith("worker-")) return adapters.worker;
  return null;
}
