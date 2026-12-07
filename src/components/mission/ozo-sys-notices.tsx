import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { Panel, formatWhen } from "@/components/mission/bits";
import { usePlatformSession } from "@/lib/mission/platform/client";
import type { OzoNotice } from "@/lib/mission/sys/notices";

/**
 * Ozo's feed of Sys's notices: genuine incidents Sys told Ozo about, in closed fields only (incident number, rule,
 * severity, classification). The evidence stays on the Security page. Read-only: nothing here acts on an incident.
 * The same notices reach Ozo's replies when the owner attaches agent and security activity to a message.
 */
type Notice = OzoNotice & { seq: number };
const tone = { critical: "text-bad", high: "text-bad", medium: "text-warn", low: "text-muted", info: "text-muted" } as const;

export function OzoSysNotices() {
  const session = usePlatformSession();
  const [notices, setNotices] = useState<Notice[] | null>(null);
  const operator = session.role === "operator";
  useEffect(() => {
    if (!operator) return;
    let live = true;
    fetch("/api/v1/sys/notices?audience=ozo", { credentials: "same-origin" })
      .then((r) => (r.ok ? (r.json() as Promise<{ notices: Notice[] }>) : Promise.reject(new Error(String(r.status)))))
      .then((r) => live && setNotices(r.notices))
      .catch(() => live && setNotices(null));
    return () => { live = false; };
  }, [operator]);
  if (!operator || notices === null) return null;
  return (
    <Panel title="Notices from Sys" className="min-w-0">
      {notices.length === 0 ? <p className="text-sm text-muted">Sys has not raised anything for Ozo.</p> : (
        <ul className="grid gap-1 text-sm" aria-label="Notices from Sys">
          {notices.slice(0, 12).map((n) => (
            <li key={n.seq} className="flex min-w-0 flex-wrap items-baseline justify-between gap-2">
              <span className="min-w-0 break-words">
                <span className={`mr-2 text-xs font-medium uppercase ${tone[n.severity]}`}>{n.severity}</span>
                {n.ruleId} <span className="text-xs text-muted">{n.classification.replaceAll("_", " ")}{n.kind === "returned" ? ", seen again" : ""}</span>
              </span>
              <span className="shrink-0 text-xs text-muted">
                <Link to="/security" hash={`incident=${n.incidentId}`} className="text-accent underline">{n.incidentId}</Link> · {formatWhen(n.at)}
              </span>
            </li>
          ))}
        </ul>
      )}
      <p className="mt-2 text-xs text-subtle">Closed fields only. Tick "Include agent and security activity" on a message to let Ozo read these.</p>
    </Panel>
  );
}
