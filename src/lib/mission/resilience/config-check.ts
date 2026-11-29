export type ConfigFacts = {
  production: boolean; previewSession: boolean; simulation: boolean; publicOrigin: string | null; passwordConfigured: boolean; sessionHours: number;
  liveFlags: { name: string; on: boolean }[]; dataDirMode: number | null;
};
export type ConfigFinding = { severity: "ok" | "info" | "attention" | "critical"; id: string; text: string };

export function validateConfig(f: ConfigFacts): ConfigFinding[] {
  const out: ConfigFinding[] = [];
  const add = (severity: ConfigFinding["severity"], id: string, text: string) => out.push({ severity, id, text });
  if (f.production && f.previewSession) add("critical", "preview-prod", "Preview sessions are enabled in production.");
  if (f.production && f.simulation) add("critical", "simulation-prod", "Simulation is enabled in production.");
  if (f.production && !f.publicOrigin) add("attention", "origin-missing", "No public origin is set. Cookies cannot be marked Secure behind HTTPS.");
  if (f.publicOrigin && !f.publicOrigin.startsWith("https://")) add("critical", "origin-http", "The public origin is not HTTPS.");
  if (!f.passwordConfigured) add("info", "bootstrap", "No bootstrap password is set. That is correct once the operator account exists.");
  if (f.sessionHours > 24) add("attention", "session-long", `Sessions last ${f.sessionHours} hours. Shorter is safer.`);
  for (const flag of f.liveFlags) if (flag.on) add("attention", `live-${flag.name}`, `${flag.name} is on. Confirm this capability has been commissioned.`);
  if (f.dataDirMode !== null && (f.dataDirMode & 0o077) !== 0) add("critical", "datadir-perms", "The data directory is readable by other users.");
  if (out.length === 0) add("ok", "clean", "The effective configuration has no findings.");
  return out;
}
