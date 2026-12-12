import { useCallback, useEffect, useState } from "react";
import { Panel } from "@/components/mission/bits";
import { Button } from "@/components/ui/button";
import { briefingClosing, currentBriefingLead, inOzoOrder, ozoHeadline, ozoSectionTitles, staleBriefingLead } from "@/lib/mission/ozo/updates";
import type { Briefing } from "@/lib/mission/agents/briefing";

/**
 * The morning briefing: the stored result of the host's daily job, from recorded jobs, proposals, incidents and service
 * reports. Reading never makes one. A source that is not connected says so; nothing is filled in. The owner can choose
 * the time. A viewer sees the briefing and no controls.
 */
type Stored = { day: string; generatedAt: number; since: number; zone: string; briefing: Briefing; headline: string; text: string };
type Settings = { time: string; timezone: string; enabled: boolean; next: string };
type Reply = { latest: Stored | null; settings: Settings; canChange: boolean };

const tone = { urgent: "text-bad", attention: "text-warn", info: "text-muted" } as const;
const when = (ms: number, zone: string) => new Intl.DateTimeFormat("en-GB", { timeZone: zone, weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(ms);

export function OzoBriefing({ heading = "Morning briefing" }: { heading?: string }) {
  const [reply, setReply] = useState<Reply | null>(null);
  const [failed, setFailed] = useState(false);
  const [time, setTime] = useState("");
  const [enabled, setEnabled] = useState(true);
  const [note, setNote] = useState("");
  const load = useCallback(() => {
    fetch("/api/v1/briefing", { credentials: "same-origin", cache: "no-store" })
      .then((r) => (r.ok ? (r.json() as Promise<Reply>) : Promise.reject(new Error(String(r.status)))))
      .then((r) => { setReply(r); setTime(r.settings.time); setEnabled(r.settings.enabled); setFailed(false); })
      .catch(() => setFailed(true));
  }, []);
  useEffect(load, [load]);

  if (failed) return <Panel title={heading}><p className="text-sm text-muted">The briefing could not be read, so nothing is shown rather than a guess.</p></Panel>;
  if (!reply) return null;
  const { latest, settings, canChange } = reply;

  async function save() {
    setNote("");
    const response = await fetch("/api/v1/briefing/settings", { method: "PUT", credentials: "same-origin", headers: { "x-mc-request": "1", "content-type": "application/json" }, body: JSON.stringify({ time, enabled }) });
    if (response.ok) { setNote("Saved."); load(); }
    else setNote(((await response.json().catch(() => ({}))) as { message?: string }).message ?? "That could not be saved.");
  }

  return (
    <Panel title={heading} className="min-w-0" extra={latest && <span className="text-xs text-muted">{when(latest.generatedAt, latest.zone)}</span>}>
      {!latest ? (
        <p className="text-sm text-muted">No briefing has been made yet. {settings.enabled ? `The next one is made ${settings.next}.` : "The daily briefing is switched off."}</p>
      ) : (
        <div className="grid gap-3 text-sm" aria-label="Morning briefing">
          <p className="font-medium">{ozoHeadline(latest.briefing)}</p>
          {inOzoOrder(latest.briefing.sections).filter((s) => s.state !== "unavailable").map((s) => (
            <section key={s.id}>
              <h3 className="text-xs font-medium uppercase text-subtle">{ozoSectionTitles[s.id] ?? s.title}</h3>
              {s.state === "empty" ? <p className="text-muted">Nothing recorded.</p> : (
                <ul className="mt-1 grid gap-1">
                  {s.current.map((i) => (
                    <li key={i.id} className="min-w-0 break-words">
                      <span className={`mr-2 text-xs font-medium uppercase ${tone[i.severity ?? "info"]}`}>{i.severity && i.severity !== "info" ? i.severity : ""}</span>
                      {currentBriefingLead(i.origin)}{i.title}. <span className="text-muted">{i.detail}</span>
                    </li>
                  ))}
                  {s.stale.map((i) => <li key={i.id} className="break-words text-muted">{staleBriefingLead(i.origin)}{i.title}.</li>)}
                </ul>
              )}
            </section>
          ))}
          {latest.briefing.sourcesUnavailable.length > 0 && (
            <p className="text-muted">Not connected, so not reported: {inOzoOrder(latest.briefing.sourcesUnavailable.map((id) => ({ id }))).map(({ id }) => ozoSectionTitles[id] ?? id).join(", ")}.</p>
          )}
          <p className="text-xs text-subtle">{briefingClosing(latest.briefing)}</p>
        </div>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-border pt-3 text-xs text-muted">
        <span>{settings.enabled ? `Made every day at ${settings.time} (${settings.timezone}). Next: ${settings.next}.` : "The daily briefing is switched off."}</span>
        {canChange && (
          <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); void save(); }}>
            <label className="flex items-center gap-1">Time <input type="time" required value={time} onChange={(e) => setTime(e.target.value)} className="rounded-lg border border-border bg-surface-2 px-2 py-1" /></label>
            <label className="flex items-center gap-1 pointer-coarse:min-w-11"><input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} /> On</label>
            <Button type="submit" variant="secondary">Save time</Button>
            {note && <span role="status">{note}</span>}
          </form>
        )}
      </div>
    </Panel>
  );
}
