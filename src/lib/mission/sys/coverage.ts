/**
 * What Sys can see, as data: the coverage matrix in docs/SYS-COVERAGE.md and on the security page. `status` is the
 * standing assessment recorded on 7 December 2026 (live, fixture-only, unavailable); `liveCoverage` adds what this
 * Mission Control is receiving right now, from the same inputs the engine reads. Pure.
 */
import type { SysInputs } from "./engine.ts";
import type { SourceId } from "./rules.ts";
import { freshFor } from "./windows-security.ts";
import { antivirusInUse } from "./engine.ts";
import { MONITORING_FRESH_MS } from "./monitoring.ts";

export type CoverageStatus = "live" | "fixture_only" | "unavailable";
export type CoverageRow = {
  source: SourceId;
  label: string;
  collected: boolean;
  how: string;
  needsAdmin: boolean;
  status: CoverageStatus;
  note: string;
};

export const COVERAGE: readonly CoverageRow[] = [
  { source: "defender", label: "Defender status and detection history", collected: true, how: "Windows collector: Get-MpComputerStatus, Get-MpThreatDetection (counts only)", needsAdmin: false, status: "fixture_only", note: "Read live on the desktop, unelevated. Mission Control has only seen fixtures until the owner turns on windowsSecurity in the desktop's collector.json." },
  { source: "security_center", label: "Registered antivirus products: which is on, and whether its definitions are current", collected: true, how: "Windows collector: root/SecurityCenter2 AntiVirusProduct name and productState (bits 12 to 15 on, bits 4 to 7 definitions current)", needsAdmin: false, status: "fixture_only", note: "Read live on the desktop, unelevated. A passive Defender is covered when another registered antivirus is on." },
  { source: "third_party_av", label: "Detections by another antivirus product (for example Norton)", collected: false, how: "No reader: Windows Security Center says only whether a product is on and current, not what it found", needsAdmin: false, status: "unavailable", note: "Reported as monitoring unavailable, never as clean. Check the product's own history on the desktop." },
  { source: "firewall", label: "Windows Firewall profiles", collected: true, how: "Windows collector: Get-NetFirewallProfile and Get-NetFirewallSetting (active store)", needsAdmin: false, status: "fixture_only", note: "As above." },
  { source: "windows_events", label: "System, Defender and Firewall event counts", collected: true, how: "Windows collector: Get-WinEvent -FilterXPath, counts of a fixed set of event IDs over 24 h", needsAdmin: false, status: "fixture_only", note: "As above. Event text is never read." },
  { source: "windows_events", label: "Security log (failed sign-ins, new accounts, audit changes)", collected: false, how: "Would be Get-WinEvent on the Security log", needsAdmin: true, status: "unavailable", note: "Access denied without administrator rights. Reported as not read, never as zero. Not escalated." },
  { source: "sysmon", label: "Sysmon (network connections and driver loads; process starts only if the owner opts in)", collected: true, how: "Windows collector: Sysmon Operational log through an event property selector (event ID, Image and Signed only)", needsAdmin: true, status: "unavailable", note: "Sysmon is not installed. Installing it needs administrator rights and the owner's approval (docs/SYSMON.md)." },
  { source: "tailnet", label: "Tailnet devices", collected: true, how: "Any collector with sysSources.tailnet: tailscale status --json (IDs, names, OS, online only)", needsAdmin: false, status: "fixture_only", note: "Read live on the desktop. Needs sysSources in a collector.json and an owner-approved known-devices list." },
  { source: "listening_ports", label: "Listening ports on the Lenovo", collected: true, how: "Ubuntu collector with sysSources.listeningPorts: /proc/net/tcp, tcp6, udp, udp6", needsAdmin: false, status: "fixture_only", note: "Not run on the Lenovo (no SSH from agents). Needs sysSources in its collector.json and an approved known-ports list." },
  { source: "kuma", label: "Uptime Kuma service status", collected: true, how: "Ubuntu collector: Kuma's public status page", needsAdmin: false, status: "fixture_only", note: "Depends on Uptime Kuma being installed and uptimeKuma configured on the Lenovo." },
  { source: "adguard", label: "AdGuard Home blocked threats", collected: false, how: "Not built: AdGuard Home is not installed yet", needsAdmin: false, status: "unavailable", note: "The rule exists and reports not collected until a reader is built." },
  { source: "mc_audit", label: "Mission Control sign-ins and gate refusals", collected: true, how: "Mission Control's own audit log", needsAdmin: false, status: "live", note: "Recorded by Mission Control itself." },
  { source: "worker_logs", label: "Agent permission refusals", collected: true, how: "Desktop worker job logs (\"Security: permission refused\" lines)", needsAdmin: false, status: "live", note: "Written by the worker whenever an executor reports a refusal." },
  { source: "credential_signals", label: "Refused worker and collector credentials", collected: true, how: "Counted by Mission Control when a bearer credential is refused", needsAdmin: false, status: "live", note: "Counted in memory and written in 5-minute buckets by the evaluation timer, kept 7 days. No credential is stored." },
  { source: "agent_budgets", label: "Agent budget limits", collected: true, how: "Agent task events (blocked at budget, overrun)", needsAdmin: false, status: "live", note: "AI workspace monthly cap refusals are not recorded durably yet." },
  { source: "backups", label: "Backups", collected: true, how: "Mission Control's backup records (age, verify, rehearsal)", needsAdmin: false, status: "live", note: "Covers Mission Control's own backups only, not the Lenovo disk or the desktop." },
  { source: "collectors", label: "Collector heartbeats", collected: true, how: "Mission Control's collector registry", needsAdmin: false, status: "live", note: "A silent collector raises a monitoring-unavailable incident." },
];

export type LiveState = "receiving" | "stopped" | "not_connected" | "not_available";
export type LiveCoverageRow = CoverageRow & { live: LiveState; detail: string };

/** What this Mission Control is receiving now, per row. Never "secure": only whether data is arriving. */
export function liveCoverage(inputs: SysInputs): LiveCoverageRow[] {
  const now = inputs.now;
  const desktops = inputs.windows;
  const current = desktops.filter((w) => now - w.latest.observedAt <= freshFor(w.latest.intervalSec) && w.latest.state === "ok");
  const windowsLive = (): [LiveState, string] => {
    if (!desktops.length) return ["not_connected", "No reading has arrived."];
    if (!current.length) return ["stopped", `From ${desktops.map((w) => w.device).join(", ")}: not current.`];
    const late = desktops.filter((w) => !current.includes(w));
    return ["receiving", `From ${current.map((w) => w.device).join(", ")}.${late.length ? ` Not current: ${late.map((w) => w.device).join(", ")}.` : ""}`];
  };
  /** Per desktop, in plain words: which antivirus is in use, for example "Norton 360 primary (on, up to date), Defender passive". */
  const antivirusLine = (w: (typeof desktops)[number]) => {
    const d = w.latest.defender;
    const av = antivirusInUse(w.latest);
    const defender = d?.state !== "ok" ? "Defender not read" : d.runningMode === "passive" ? "Defender passive" : d.realTimeProtection === true ? "Defender on" : "Defender off";
    if (av.others === null) return `${w.device}: ${defender}; other antivirus products not read.`;
    if (!av.primary) return `${w.device}: ${defender === "Defender on" ? "Defender primary (on)" : defender}${av.others.length ? `; ${av.others.map((o) => `${o.name} off`).join(", ")}` : ""}.`;
    const p = av.primary;
    return `${w.device}: ${p.name} primary (on, ${p.upToDate === true ? "up to date" : p.upToDate === false ? "definitions out of date" : "definitions not reported"}), ${defender}.`;
  };
  const inventory = (part: "tailnet" | "listeningPorts"): [LiveState, string] => {
    const list = inputs.sources.filter((s) => s.latest && s.latest[part].state !== "not_configured");
    if (!list.length) return ["not_connected", "No collector sends it."];
    const ok = list.filter((s) => s.latest![part].state === "ok" && now - s.latest!.observedAt <= Math.max(180_000, s.latest!.intervalSec * 2_000 + 60_000));
    return ok.length ? ["receiving", `From ${ok.map((s) => s.device).join(", ")}.`] : ["stopped", "Not current."];
  };
  return COVERAGE.map((row) => {
    let state: [LiveState, string];
    switch (row.source) {
      case "defender": case "firewall": state = windowsLive(); break;
      case "security_center": {
        const [live, detail] = windowsLive();
        state = [live, current.length ? current.map(antivirusLine).join(" ") : detail];
        break;
      }
      case "third_party_av": {
        const used = current.map((w) => antivirusInUse(w.latest).primary).filter((p) => p !== null);
        state = ["not_available", used.length ? `${[...new Set(used.map((p) => p!.name))].join(", ")} is the antivirus in use; its detections are not read.` : "No other antivirus is in use."];
        break;
      }
      case "windows_events": state = row.needsAdmin ? ["not_available", "Needs administrator rights."] : windowsLive(); break;
      case "sysmon": {
        const ok = current.filter((w) => w.latest.sysmon?.state === "ok");
        const states = [...new Set(current.map((w) => w.latest.sysmon?.state ?? "absent"))];
        state = !desktops.length ? ["not_connected", "No desktop reading."]
          : ok.length ? ["receiving", `From ${ok.map((w) => w.device).join(", ")}.`]
          : states.length === 1 && states[0] === "not_installed" ? ["not_available", "Not installed."]
          : ["stopped", current.length ? `Sysmon state: ${states.map((x) => x.replace("_", " ")).join(", ")}.` : "No current desktop reading."];
        break;
      }
      case "tailnet": state = inventory("tailnet"); break;
      case "listening_ports": state = inventory("listeningPorts"); break;
      case "kuma": state = !inputs.kuma ? ["not_connected", "No report has arrived."] : now - inputs.kuma.latest.observedAt > MONITORING_FRESH_MS || inputs.kuma.latest.state !== "ok" ? ["stopped", "Not current."] : ["receiving", "Current."]; break;
      case "adguard": state = ["not_available", "Not installed."]; break;
      case "backups": state = inputs.backups.enabled ? ["receiving", `${inputs.backups.count} backup${inputs.backups.count === 1 ? "" : "s"} on record.`] : ["not_available", "Backups module off."]; break;
      case "collectors": state = inputs.collectors.length ? ["receiving", `${inputs.collectors.length} enrolled.`] : ["not_connected", "None enrolled."]; break;
      default: state = ["receiving", "Recorded by Mission Control."];
    }
    return { ...row, live: state[0], detail: state[1] };
  });
}
