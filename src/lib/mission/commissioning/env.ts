/**
 * Generates the environment block the owner puts in the host's deployment configuration. It contains no secrets and changes
 * nothing by itself: the owner copies it, reviews every line and restarts the service. Each line is explained.
 */
export const switches = ["hardware", "ai_inspect", "ai_actions", "agents", "business", "network"] as const;
export type Switch = (typeof switches)[number];
export type EnvInput = { switches: Switch[]; origin: string; collectorIds: string[]; hardwareDevice?: string };
export type EnvLine = { line: string; why: string };
export type EnvResult = { ok: true; lines: EnvLine[]; text: string; warnings: string[] } | { ok: false; errors: string[] };

const origin = /^https:\/\/[A-Za-z0-9.-]{1,200}$/;
const uuid = /^[a-f0-9-]{36}$/;

export function envFor(input: EnvInput): EnvResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!origin.test(input.origin)) errors.push("The private origin must be an https address without a path or trailing slash, such as https://lenovo.example.ts.net.");
  for (const id of input.collectorIds) if (!uuid.test(id)) errors.push(`Collector id ${id.slice(0, 40)} is not a valid id.`);
  for (const s of input.switches) if (!(switches as readonly string[]).includes(s)) errors.push(`Unknown switch ${String(s).slice(0, 30)}.`);
  if (input.hardwareDevice !== undefined && input.hardwareDevice !== "" && !uuid.test(input.hardwareDevice)) errors.push("The hardware device must be a collector id.");
  const on = new Set(input.switches);
  if (on.has("hardware") && input.collectorIds.length === 0) errors.push("Hardware collection needs at least one collector id.");
  if ((on.has("ai_actions") || on.has("agents")) && !on.has("ai_inspect")) errors.push("Inference and agents need runtime inspection switched on first.");
  if (on.has("agents") && !on.has("ai_actions")) errors.push("Local agent execution needs the AI action switch as well.");
  if (errors.length) return { ok: false, errors };
  const lines: EnvLine[] = [{ line: `MC_PUBLIC_ORIGIN=${input.origin}`, why: "The private HTTPS address you reach the dashboard on. Cookies are marked Secure for it." }];
  if (on.has("hardware")) {
    lines.push({ line: "MC_HARDWARE_LIVE=1", why: "Allows hardware collection for the collectors named below. Without a name, none is allowed." });
    lines.push({ line: `MC_HARDWARE_COLLECTORS=${input.collectorIds.join(",")}`, why: "Only these collectors may report hardware. Name the desktop and nothing else unless you mean to." });
    if (input.hardwareDevice) lines.push({ line: `MC_AI_HARDWARE_DEVICE=${input.hardwareDevice}`, why: "Which device's GPU memory model fit checks trust. Required if more than one device reports VRAM." });
  }
  if (on.has("ai_inspect")) lines.push({ line: "MC_AI_RUNTIME_LIVE=1", why: "Allows reading a configured private Ollama runtime. It still needs the inspect gate and a private address." });
  if (on.has("ai_actions")) lines.push({ line: "MC_AI_ACTIONS_LIVE=1", why: "Allows load, unload, download and a single generation, each behind its own gate and typed confirmation." });
  if (on.has("agents")) lines.push({ line: "MC_AGENTS_LIVE=1", why: "Allows agent tasks to use the local model. Needs the execute gate, a budget, and passing dispatch-time checks." });
  if (on.has("business")) lines.push({ line: "MC_BUSINESS_LIVE=1", why: "Allows read-only integrations you have connected and approved, and approved public pages." });
  if (on.has("network")) lines.push({ line: "MC_NETWORK_LIVE=1", why: "Allows collector-reported network measurements to be accepted." });
  if (on.has("ai_actions")) warnings.push("Downloads and generations use GPU, disk, bandwidth and power. Keep the gates closed until the previous commissioning steps are signed off.");
  if (on.has("business")) warnings.push("Credential files are placed on the host by you, mode 0600. They are never entered in the dashboard.");
  warnings.push("Review every line before restarting. Setting a switch does not commission anything: commissioning is your recorded decision.");
  return { ok: true, lines, text: lines.map((l) => l.line).join("\n") + "\n", warnings };
}
