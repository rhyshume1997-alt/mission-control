import { SECURITY_EVENTS, type EventRow, type SysWindowsSecurityView } from "@/lib/mission/sys/windows-security";

const when = (t: number | null, missing = "never") => (t === null ? missing : new Date(t).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }));
const latest = (...times: (number | null)[]) => {
  const known = times.filter((t): t is number => t !== null);
  return known.length ? Math.max(...known) : null;
};
const yesNo = (v: boolean | null, yes: string, no: string) => (v === null ? "not reported" : v ? yes : no);
const mode = { active: "active", passive: "passive", edr_block: "EDR block mode", not_running: "not running", other: "unrecognised" } as const;
const action = { block: "block", allow: "allow", not_configured: "not configured" } as const;
const rowText = (r: EventRow) =>
  r.state === "needs_admin" ? "needs admin, not read" : r.state === "disabled" ? "log turned off" : r.state === "unavailable" ? "not read" : `${r.capped ? "at least " : ""}${r.count}${r.state === "partial" ? " (log covers less than 24 h)" : ""}`;

/**
 * Sys's reading of the desktop's Windows security, as the host computed it from the desktop collector's reports. It
 * shows measured facts and what was not read. It never says the PC is secure: an empty list is not a clean bill of health.
 */
export function SysWindowsSecurity({ view }: { view: SysWindowsSecurityView | null | undefined }) {
  if (!view || view.status === "not_connected") {
    return (
      <section className="mt-4">
        <h3 className="text-sm font-medium">Desktop security</h3>
        <p className="mt-1 text-sm text-muted">Not connected. Sys needs the desktop's collector set to read Windows security (no administrator rights are used).</p>
      </section>
    );
  }
  const r = view.reading;
  return (
    <section className="mt-4" aria-labelledby="sys-windows-security">
      <h3 id="sys-windows-security" className="text-sm font-medium">Desktop security</h3>
      <p className="text-xs text-muted">
        Defender, Windows Firewall and a fixed set of event counts, read by {view.device ? `${view.device}'s` : "the desktop's"} collector without administrator rights. Last report {when(view.lastReportAt)}; last successful reading {when(view.lastSuccessfulAt)}.
      </p>
      {view.status !== "current" || !r ? (
        <p className="mt-1 text-sm text-warn">No current reading. Nothing is assumed secure while it is unavailable.</p>
      ) : (
        <>
          {view.attention.length > 0 && (
            <ul className="mt-2 space-y-1 text-sm text-warn">{view.attention.map((a) => <li key={a}>{a}</li>)}</ul>
          )}
          <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
            <dt className="text-muted">Defender</dt>
            <dd>{r.defender?.state === "ok"
              ? `${mode[r.defender.runningMode ?? "other"]}; real-time protection ${yesNo(r.defender.realTimeProtection, "on", "off")}; signatures ${when(r.defender.signaturesUpdatedAt, "not reported")}; last scan ${when(latest(r.defender.lastQuickScanAt, r.defender.lastFullScanAt), "none on record")}`
              : "not read"}</dd>
            <dt className="text-muted">Registered</dt>
            <dd className="min-w-0 break-words">{r.products?.state === "ok"
              ? `antivirus: ${r.products.antivirus.join(", ") || "none listed"}; firewall: ${r.products.firewall.join(", ") || "none listed"}`
              : "not read"}</dd>
            <dt className="text-muted">Firewall</dt>
            <dd>{r.firewall?.state === "ok"
              ? r.firewall.profiles.map((p) => `${p.name}${p.active ? " (in use)" : ""} ${p.enabled ? "on" : "off"}, inbound ${action[p.inbound]}`).join("; ")
              : "not read"}</dd>
          </dl>
          <h4 className="mt-3 text-xs font-medium text-muted">Events in the last 24 hours</h4>
          <ul className="mt-1 space-y-1 text-sm">
            {r.events.map((row) => (
              <li key={`${row.log}-${row.id}`} className="flex justify-between gap-2">
                <span className="min-w-0 truncate">{SECURITY_EVENTS.find((e) => e.log === row.log && e.id === row.id)?.label} <span className="text-muted">({row.id})</span></span>
                <span className={`shrink-0 ${row.state === "counted" || row.state === "partial" ? (row.count ? "text-warn" : "") : row.state === "disabled" ? "text-warn" : "text-muted"}`}>{rowText(row)}</span>
              </li>
            ))}
          </ul>
          {view.notRead.length > 0 && (
            <ul className="mt-2 space-y-1 text-xs text-muted">{view.notRead.map((n) => <li key={n}>{n}</li>)}</ul>
          )}
          <p className="mt-1 text-xs text-muted">This is what could be read, not a security verdict.</p>
        </>
      )}
    </section>
  );
}
