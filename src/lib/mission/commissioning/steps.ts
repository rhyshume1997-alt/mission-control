/**
 * The supervised commissioning sequence for the Lenovo host and the RTX 5080 desktop. Mission Control never performs a step on
 * a device: the owner does the physical work. Mission Control reads its own evidence, says whether each step is verified, and
 * records the owner's sign-off. A step that cannot be verified from the server (for example "this address is not reachable from
 * the internet") needs a typed attestation, and says so.
 */
export type Machine = "lenovo" | "desktop" | "both" | "tablet";
export type StepId = "install" | "connectivity" | "collectors" | "ollama" | "hardware" | "inference" | "agent_task" | "backup" | "devices" | "measurements" | "stop_drill";

export type Facts = {
  now: number;
  install: { migrationsApplied: number; migrationsExpected: number; configCritical: string[]; dbIntegrityOk: boolean; dataDirPrivate: boolean | null; freeRatio: number | null; productionMode: boolean };
  connectivity: { origin: string | null; originHttps: boolean; requestMatchesOrigin: boolean; secureCookie: boolean; preview: boolean };
  collectors: { id: string; name: string; platform: string; lastHeartbeatAt: number | null; revoked: boolean }[];
  ollama: { runtimes: { id: string; endpoint: string; enabled: boolean; status: string; snapshotAt: number | null; models: number }[]; inspectGate: boolean; runtimeLive: boolean };
  hardware: { grantedCollectors: number; memory: { vramTotal: number | null; vramUsed: number | null; ramAvailable: number | null; at: number; source?: string } | null; ambiguous: boolean };
  inference: { actionsLive: boolean; inferenceGate: boolean; perfRecords: number; lastTokensPerSecond: number | null; lastAt: number | null };
  agentTask: { localRuns: number; localAccepted: number };
  backup: { total: number; encrypted: number; deepVerified: number; rehearsed: number };
  devices: { iphoneSessions: number; tabletSessions: number };
  measurements: { count: number; lastAt: number | null; hadHardware: boolean };
  stopDrill: { passedAt: number | null };
  signoffs: Partial<Record<StepId, { by: string; at: number; note: string }>>;
};
export type Check = { label: string; ok: boolean; detail: string };
export type Status = "verified" | "failing" | "waiting" | "attest";
export type Evaluation = { status: Status; checks: Check[] };
export type StepDef = {
  id: StepId; title: string; machine: Machine; purpose: string;
  /** What the owner does, in order. Mission Control does none of it. */
  actions: string[];
  /** The statement the owner types a sign-off against when the server cannot verify the step alone. */
  attestation: string | null;
  evaluate(f: Facts): Evaluation;
};
const fresh = (at: number | null, now: number, ms: number) => at !== null && now - at <= ms && at <= now + 60_000;
const min = 60_000;
const verdict = (checks: Check[], attestation: boolean, waitingWhenFirstFails = false): Evaluation => {
  const bad = checks.filter((c) => !c.ok);
  if (bad.length === 0) return { status: attestation ? "attest" : "verified", checks };
  return { status: waitingWhenFirstFails && bad.length === checks.length ? "waiting" : "failing", checks };
};
const pct = (n: number | null) => (n === null ? "unknown" : `${Math.round(n * 100)}%`);

export const steps: StepDef[] = [
  {
    id: "install", title: "Installation verification", machine: "lenovo",
    purpose: "Confirm the dashboard is installed, migrated, configured safely and its database is sound.",
    actions: ["Unpack the release archive and verify SHA256SUMS (docs/INSTALL-UBUNTU.md).", "Start the service with deploy/install-host.sh.", "Open the dashboard from the Lenovo and sign in as the operator."],
    attestation: null,
    evaluate: (f) => verdict([
      { label: "All migrations applied", ok: f.install.migrationsApplied === f.install.migrationsExpected, detail: `${f.install.migrationsApplied} of ${f.install.migrationsExpected}` },
      { label: "No critical configuration findings", ok: f.install.configCritical.length === 0, detail: f.install.configCritical.join("; ") || "none" },
      { label: "Database integrity check passes", ok: f.install.dbIntegrityOk, detail: f.install.dbIntegrityOk ? "ok" : "failed" },
      { label: "Data directory is private to the service user", ok: f.install.dataDirPrivate !== false, detail: f.install.dataDirPrivate === null ? "permissions need the operator's confirmation" : f.install.dataDirPrivate ? "mode 0700" : "readable by others" },
      { label: "Production mode (no preview or simulation)", ok: f.install.productionMode, detail: f.install.productionMode ? "yes" : "preview or simulation is on" },
      { label: "Free disk space is not low", ok: f.install.freeRatio === null || f.install.freeRatio >= 0.15, detail: pct(f.install.freeRatio) },
    ], f.install.dataDirPrivate === null),
  },
  {
    id: "connectivity", title: "Private connectivity", machine: "both",
    purpose: "Reach the dashboard from your devices over a private HTTPS address, and confirm it is not reachable from the internet.",
    actions: ["Follow the Tailscale design in docs/RECOVERY-V0.9.md: serve over the tailnet only, never funnel.", "Set MC_PUBLIC_ORIGIN to the tailnet HTTPS name and restart.", "From this device, open that address.", "From a device that is not on your tailnet (for example a phone on mobile data with Tailscale off), confirm the address does not load."],
    attestation: "I confirmed from a device outside my tailnet that the dashboard address does not load.",
    evaluate: (f) => verdict([
      { label: "A public origin is configured and is HTTPS", ok: f.connectivity.origin !== null && f.connectivity.originHttps, detail: f.connectivity.origin ?? "MC_PUBLIC_ORIGIN is not set" },
      { label: "This request arrived on that origin", ok: f.connectivity.requestMatchesOrigin, detail: f.connectivity.requestMatchesOrigin ? "matches" : "you are not using the configured address" },
      { label: "Session cookies are marked Secure", ok: f.connectivity.secureCookie, detail: f.connectivity.secureCookie ? "yes" : "no" },
      { label: "Not a preview session", ok: !f.connectivity.preview, detail: f.connectivity.preview ? "preview" : "operator session" },
    ], true),
  },
  {
    id: "collectors", title: "Collector enrolment", machine: "both",
    purpose: "Enrol one collector on the Lenovo (Ubuntu) and one on the RTX 5080 desktop (Windows), each reporting recently.",
    actions: ["In the dashboard, enrol a device and copy its one-time token for each machine.", "Ubuntu Lenovo: sudo deploy/install-ubuntu-collector.sh /path/to/private/collector.json", "Windows desktop: deploy\\install-windows-collector.ps1 -ConfigPath C:\\path\\to\\collector.json", "Check each with --once before leaving it running."],
    attestation: null,
    evaluate: (f) => {
      const live = f.collectors.filter((c) => !c.revoked);
      const ok = (p: string) => live.filter((c) => c.platform === p && fresh(c.lastHeartbeatAt, f.now, 5 * min));
      return verdict([
        { label: "An Ubuntu collector reported in the last 5 minutes", ok: ok("ubuntu").length > 0, detail: `${ok("ubuntu").length} reporting of ${live.filter((c) => c.platform === "ubuntu").length}` },
        { label: "A Windows collector reported in the last 5 minutes", ok: ok("windows").length > 0, detail: `${ok("windows").length} reporting of ${live.filter((c) => c.platform === "windows").length}` },
      ], false, true);
    },
  },
  {
    id: "ollama", title: "Ollama configuration", machine: "desktop",
    purpose: "Configure the Ollama runtime on the desktop so only the Lenovo can reach it, and let Mission Control read it.",
    actions: ["Install Ollama from ollama.com yourself and pull the models you want (for example a Qwen and a DeepSeek model).", "Bind it to the desktop's private (tailnet) address with OLLAMA_HOST, and set OLLAMA_NUM_PARALLEL=1 and OLLAMA_MAX_LOADED_MODELS=1 for a 16 GB card. Restart Ollama.", "Allow the Lenovo's address only through the desktop firewall (you make that change; Mission Control does not).", "In AI Models, add the runtime with its private address, open the inspect gate, and set MC_AI_RUNTIME_LIVE=1."],
    attestation: null,
    evaluate: (f) => {
      const r = f.ollama.runtimes.find((x) => x.enabled);
      return verdict([
        { label: "A runtime is configured and enabled", ok: Boolean(r), detail: r ? `${r.id} at ${r.endpoint}` : "none" },
        { label: "Host runtime switch is on", ok: f.ollama.runtimeLive, detail: f.ollama.runtimeLive ? "MC_AI_RUNTIME_LIVE=1" : "off" },
        { label: "Inspect gate is open", ok: f.ollama.inspectGate, detail: f.ollama.inspectGate ? "open" : "closed" },
        { label: "A reachable snapshot is under 10 minutes old", ok: Boolean(r && r.status === "reachable" && fresh(r.snapshotAt, f.now, 10 * min)), detail: r ? `${r.status}, ${r.snapshotAt ? Math.round((f.now - r.snapshotAt) / min) + " min old" : "never read"}` : "none" },
        { label: "At least one installed model is reported", ok: Boolean(r && r.models > 0), detail: r ? `${r.models} models` : "none" },
      ], false, true);
    },
  },
  {
    id: "hardware", title: "Hardware evidence validation", machine: "desktop",
    purpose: "Confirm the desktop's GPU memory evidence is current, from one sample, and unambiguous, so model fit checks can be trusted.",
    actions: ["On the desktop, enable the hardware module in the collector configuration and set MC_HARDWARE_COLLECTOR=1.", "On the host, list that collector in MC_HARDWARE_COLLECTORS and set MC_HARDWARE_LIVE=1. Restart.", "If more than one device reports VRAM, set MC_AI_HARDWARE_DEVICE to the desktop's collector id.", "Compare the VRAM figures with Task Manager (or nvidia-smi) on the desktop."],
    attestation: "I compared the dashboard's VRAM figures with the desktop's own GPU monitor and they agree.",
    evaluate: (f) => verdict([
      { label: "A collector is granted hardware collection", ok: f.hardware.grantedCollectors > 0, detail: `${f.hardware.grantedCollectors} granted` },
      { label: "Current VRAM total and used from the same sample", ok: Boolean(f.hardware.memory && f.hardware.memory.vramTotal !== null && f.hardware.memory.vramUsed !== null && fresh(f.hardware.memory.at, f.now, 2 * min)), detail: f.hardware.memory ? `${Math.round((f.hardware.memory.at ? (f.now - f.hardware.memory.at) / 1000 : 0))} s old` : "no current evidence" },
      { label: "Free RAM is reported", ok: Boolean(f.hardware.memory && f.hardware.memory.ramAvailable !== null), detail: f.hardware.memory?.ramAvailable == null ? "missing" : "reported" },
      { label: "The device is unambiguous", ok: f.hardware.grantedCollectors > 0 && !f.hardware.ambiguous, detail: f.hardware.ambiguous ? "several devices report VRAM: set MC_AI_HARDWARE_DEVICE" : f.hardware.grantedCollectors > 0 ? "one device" : "no device yet" },
    ], true, true),
  },
  {
    id: "inference", title: "Local inference test", machine: "desktop",
    purpose: "Run one supervised generation and confirm the runtime reports real timings.",
    actions: ["Set MC_AI_ACTIONS_LIVE=1 on the host, open the inference gate, and restart.", "In AI Models, run a single short generation on a model that fits (type the model name as the page asks).", "Watch GPU use on the desktop while it runs."],
    attestation: null,
    evaluate: (f) => verdict([
      { label: "Host action switch is on", ok: f.inference.actionsLive, detail: f.inference.actionsLive ? "MC_AI_ACTIONS_LIVE=1" : "off" },
      { label: "Inference gate is open", ok: f.inference.inferenceGate, detail: f.inference.inferenceGate ? "open" : "closed" },
      { label: "A generation with runtime-reported timings is on record", ok: f.inference.perfRecords > 0, detail: `${f.inference.perfRecords} record(s)` },
      { label: "Measured throughput is positive", ok: (f.inference.lastTokensPerSecond ?? 0) > 0, detail: f.inference.lastTokensPerSecond === null ? "none" : `${f.inference.lastTokensPerSecond.toFixed(1)} tokens per second` },
    ], false, true),
  },
  {
    id: "agent_task", title: "First real agent task", machine: "both",
    purpose: "Run an agent task end to end on the local model and review its output.",
    actions: ["Set MC_AGENTS_LIVE=1 and open the agent register, schedule and execute gates.", "Approve a small token budget, create a task from a template routed to the local model, and run the queue.", "Read the output critically, then accept or reject it."],
    attestation: null,
    evaluate: (f) => verdict([
      { label: "A task ran on the local model and succeeded", ok: f.agentTask.localRuns > 0, detail: `${f.agentTask.localRuns} run(s)` },
      { label: "You reviewed and accepted an output", ok: f.agentTask.localAccepted > 0, detail: `${f.agentTask.localAccepted} accepted` },
    ], false, true),
  },
  {
    id: "backup", title: "Backup and recovery validation", machine: "lenovo",
    purpose: "Prove you can recover: an encrypted backup that verifies deeply and rehearses, copied to a second device.",
    actions: ["Backups page: create an encrypted backup (passphrase in your password manager).", "Verify it with the passphrase, then rehearse a restore.", "Copy the backup file to a second device or the NAS and confirm its SHA-256 matches the inventory."],
    attestation: "I copied an encrypted backup to a second device and its SHA-256 matches the inventory.",
    evaluate: (f) => verdict([
      { label: "An encrypted backup exists", ok: f.backup.encrypted > 0, detail: `${f.backup.encrypted} of ${f.backup.total}` },
      { label: "A backup passed deep verification", ok: f.backup.deepVerified > 0, detail: `${f.backup.deepVerified}` },
      { label: "A restore rehearsal passed", ok: f.backup.rehearsed > 0, detail: `${f.backup.rehearsed}` },
    ], true, true),
  },
  {
    id: "devices", title: "Tablet and iPhone access", machine: "tablet",
    purpose: "Reach the dashboard from the tablet and the iPhone over the private address.",
    actions: ["Install Tailscale on each device from its official store and sign in to your tailnet.", "Open the dashboard address in the device's browser and sign in with a viewer or operator account.", "iPhone: Share, Add to Home Screen. Tablet: open the Tablet page and use the Controls view.", "Sign out of any device you will not keep."],
    attestation: "I opened the dashboard on the tablet and the iPhone over the private address and signed out of any I will not keep.",
    evaluate: (f) => verdict([
      { label: "A session from an iPhone was seen", ok: f.devices.iphoneSessions > 0, detail: `${f.devices.iphoneSessions}` },
      { label: "A session from a tablet was seen", ok: f.devices.tabletSessions > 0, detail: `${f.devices.tabletSessions}` },
    ], true, true),
  },
  {
    id: "measurements", title: "Resource consumption measurements", machine: "both",
    purpose: "Capture what Mission Control and a real generation cost in memory, processor, disk and GPU, while a task is running.",
    actions: ["Start a real agent task on the local model.", "While it runs, press Capture measurements (once at the start, once near the end).", "Review the numbers against your limits before leaving it unattended."],
    attestation: null,
    evaluate: (f) => verdict([
      { label: "At least one capture exists", ok: f.measurements.count > 0, detail: `${f.measurements.count}` },
      { label: "A capture included hardware readings", ok: f.measurements.hadHardware, detail: f.measurements.hadHardware ? "yes" : "no hardware evidence at capture time" },
    ], false, true),
  },
  {
    id: "stop_drill", title: "Emergency stop verification", machine: "both",
    purpose: "Prove the global stop works: it cancels work, blocks new work, survives the check, and releases cleanly.",
    actions: ["Run the drill from this page, ideally while a task is running.", "Confirm on the desktop that GPU use falls when a running generation is stopped.", "Know where the Global stop button is on the tablet Controls view."],
    attestation: null,
    evaluate: (f) => verdict([{ label: "A stop drill has passed", ok: f.stopDrill.passedAt !== null, detail: f.stopDrill.passedAt ? new Date(f.stopDrill.passedAt).toISOString() : "not run" }], false, true),
  },
];
export const stepById = new Map(steps.map((s) => [s.id, s]));
export const signoffPhrase = (id: StepId) => `SIGN OFF ${id}`;

export type StepView = { id: StepId; title: string; machine: Machine; purpose: string; actions: string[]; attestation: string | null; evaluation: Evaluation; signedOff: { by: string; at: number; note: string } | null; canSignOff: boolean; reason: string };
/** Evaluation plus sign-off state. A step can be signed off only when it is verified, or verified-but-needs-attestation. */
export function evaluateAll(f: Facts): { steps: StepView[]; signedOff: number; complete: boolean } {
  const views = steps.map((s): StepView => {
    const evaluation = s.evaluate(f);
    const signed = f.signoffs[s.id] ?? null;
    const canSignOff = !signed && (evaluation.status === "verified" || evaluation.status === "attest");
    const reason = signed ? "Signed off." : evaluation.status === "failing" ? "Some checks are failing." : evaluation.status === "waiting" ? "Waiting for you to do this step." : "";
    const attestation = s.id === "install" && f.install.dataDirPrivate === null
      ? "I checked that access to the Mission Control data directory is restricted to the service account and system administrators."
      : s.attestation;
    return { id: s.id, title: s.title, machine: s.machine, purpose: s.purpose, actions: s.actions, attestation, evaluation, signedOff: signed, canSignOff, reason };
  });
  const n = views.filter((v) => v.signedOff).length;
  return { steps: views, signedOff: n, complete: n === steps.length };
}
