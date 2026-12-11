import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { Panel, formatWhen } from "@/components/mission/bits";
import { Button } from "@/components/ui/button";
import { ago, applyOutcome, beginRetry, asOverview, stateTone, type Loaded } from "@/lib/mission/integrations/present";
import { INTEGRATION_STATES, STATE_LABELS } from "@/lib/mission/integrations/status";
import type { Overview } from "@/lib/mission/integrations/overview";
import type { AutomationView } from "@/lib/mission/integrations/n8n";
import { usePlatformSession } from "@/lib/mission/platform/client";

const REFRESH_MS = 30_000;

/** Reads an operator-only integrations route. The server decides every state; this only displays it. */
function useServer<T>(path: string, check: (body: unknown) => T | null, enabled: boolean): [Loaded<T>, () => void] {
  const [result, setResult] = useState<Loaded<T>>({ state: "loading" });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    const abort = new AbortController();
    const load = () =>
      fetch(path, { credentials: "same-origin", headers: { "x-mc-request": "1" }, signal: abort.signal })
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
        .then((body) => { const value = check(body); setResult((old) => applyOutcome(old, value ? { ok: true, value, at: Date.now() } : { ok: false })); })
        .catch(() => { if (!abort.signal.aborted) setResult((old) => applyOutcome(old, { ok: false })); });
    void load();
    const timer = setInterval(() => void load(), REFRESH_MS);
    return () => { abort.abort(); clearInterval(timer); };
    // `check` is a stable module-level function.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, enabled, attempt]);
  return [result, () => { setResult((old) => beginRetry(old)); setAttempt((n) => n + 1); }];
}

/** The current time, refreshed every 15 seconds, so "3 minutes ago" keeps growing between loads. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 15_000); return () => clearInterval(t); }, []);
  return now;
}

function StaleNote({ okAt, now, onRetry }: { okAt: number; now: number; onRetry: () => void }) {
  return (
    <div role="alert" className="flex flex-wrap items-center gap-3 rounded-2xl border border-warn px-4 py-3 text-sm text-warn">
      <p><span className="font-medium">Stale. </span>The latest refresh failed, so this is the last successful response, received {formatWhen(okAt)} ({ago(okAt, now)}). It may be out of date.</p>
      <Button variant="secondary" onClick={onRetry}>Try again</Button>
    </div>
  );
}

function StateLabel({ state }: { state: keyof typeof STATE_LABELS }) {
  return (
    <span className={`inline-flex items-center gap-1.5 text-xs font-medium ${stateTone[state]}`}>
      <span aria-hidden className="size-2 rounded-full bg-current" />
      {STATE_LABELS[state]}
    </span>
  );
}

function Retry({ children, onRetry }: { children: ReactNode; onRetry: () => void }) {
  return (
    <div role="status" className="flex flex-wrap items-center gap-3">
      <p className="text-sm text-muted">{children}</p>
      <Button variant="secondary" onClick={onRetry}>Try again</Button>
    </div>
  );
}

export function IntegrationsOverview() {
  const session = usePlatformSession();
  const operator = session.role === "operator";
  const [data, retry] = useServer("/api/v1/integrations/overview", asOverview, operator);
  const now = useNow();
  if (!operator) return <Panel title="Services and integrations"><p className="text-sm text-muted">Only the operator can see the services overview.</p></Panel>;
  if (data.state === "loading") return <p role="status" className="text-sm text-muted">Reading the services…</p>;
  if (data.state === "failed") return <Retry onRetry={retry}>The services overview could not be read.</Retry>;
  return <Body o={data.value} now={now} stale={data.stale ? data.okAt : null} onRetry={retry} />;
}

function Body({ o, now, stale, onRetry }: { o: Overview; now: number; stale: number | null; onRetry: () => void }) {
  return (
    <div className="grid min-w-0 gap-3 [&>*]:min-w-0">
      {stale !== null ? <StaleNote okAt={stale} now={now} onRetry={onRetry} /> : null}
      {o.simulated ? (
        <p role="note" className="rounded-2xl border border-border bg-surface-2 px-4 py-3 text-sm text-muted">
          <span className="font-medium text-fg">Simulation host. </span>
          Nothing here is read from a real service, so nothing is shown as connected or operational.
        </p>
      ) : null}

      <Panel title="Status of what is set up">
        <p className="text-sm text-muted">{o.summary.headline}</p>
        <dl className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
          {INTEGRATION_STATES.map((s) => (
            <div key={s} className="rounded-2xl border border-border bg-surface-2 px-3 py-2">
              <dt className={`text-xs ${stateTone[s]}`}>{STATE_LABELS[s]}</dt>
              <dd className="mt-1 font-mono text-xl">{o.summary.counts[s]}</dd>
            </div>
          ))}
        </dl>
      </Panel>

      <Panel title="Services and connections">
        <ul className="grid gap-2 text-sm">
          {o.services.map((s) => (
            <li key={s.id} className="grid min-w-0 gap-1 border-t border-border pt-2 first:border-t-0 first:pt-0 sm:grid-cols-[minmax(0,1fr)_auto] sm:gap-x-4">
              <span className="min-w-0 font-medium break-words">{s.name}</span>
              <StateLabel state={s.state} />
              <span className="min-w-0 text-xs text-muted sm:col-span-2">
                {s.reason} {s.detail}
                {s.lastVerifiedAt !== null ? ` Last verified ${ago(s.lastVerifiedAt, now)}.` : s.state === "not_configured" ? "" : " Never verified."}
                {s.source === "simulated" ? " Simulated." : ""}
              </span>
            </li>
          ))}
        </ul>
        {o.demonstration.length > 0 ? (
          <div className="mt-4 rounded-2xl border border-dashed border-border px-3 py-2">
            <h3 className="text-xs font-medium">Demonstration data, not real</h3>
            <ul className="mt-1 grid gap-1 text-xs text-muted">
              {o.demonstration.map((d) => (
                <li key={d.id}>{d.name}. {d.detail}</li>
              ))}
            </ul>
          </div>
        ) : null}
      </Panel>

      <div className="grid min-w-0 gap-3 lg:grid-cols-2 [&>*]:min-w-0">
        <Panel title="Approvals waiting" extra={<Link to="/approvals" className="text-xs underline">Open approvals</Link>}>
          {o.approvals.pending === 0 ? (
            <p className="text-sm text-muted">Nothing is waiting for you.</p>
          ) : (
            <ul className="grid gap-2 text-sm">
              {o.approvals.items.map((a) => (
                <li key={a.id} className="border-t border-border pt-2 first:border-t-0 first:pt-0">
                  <span className="break-words">{a.taskTitle ?? "A task"}</span>
                  <span className="block text-xs text-muted">Asks to: {a.kind}. Raised {ago(a.createdAt, now)}; expires {formatWhen(a.expiresAt)}.</span>
                </li>
              ))}
              {o.approvals.pending > o.approvals.items.length ? <li className="text-xs text-muted">And {o.approvals.pending - o.approvals.items.length} more.</li> : null}
            </ul>
          )}
          {o.approvals.demonstrationPending > 0 ? <p className="mt-2 text-xs text-muted">{o.approvals.demonstrationPending} more are demonstration requests and change nothing.</p> : null}
        </Panel>

        <Panel title="Infrastructure health">
          <p className="text-sm text-muted">{o.infrastructure.monitoring.reason}</p>
          {o.infrastructure.monitoring.status === "current" && o.infrastructure.monitoring.monitors.length ? (
            <ul className="mt-2 grid gap-1 text-sm sm:grid-cols-2">
              {o.infrastructure.monitoring.monitors.map((m) => (
                <li key={m.name} className="flex min-w-0 justify-between gap-2"><span className="min-w-0 break-words">{m.name}</span><span className="font-mono text-xs text-muted">{m.state}</span></li>
              ))}
            </ul>
          ) : null}
          {o.infrastructure.monitoring.lastSuccessfulAt !== null && o.infrastructure.monitoring.status !== "current" ? <p className="mt-1 text-xs text-muted">Last read {ago(o.infrastructure.monitoring.lastSuccessfulAt, now)}.</p> : null}
          <p className="mt-3 text-xs text-muted">
            {o.infrastructure.collectors === 0 ? "No device collectors are registered." : `${o.infrastructure.collectors} device collector${o.infrastructure.collectors === 1 ? "" : "s"} registered.`}{" "}
            {o.infrastructure.workers === 0 ? "No desktop worker is enrolled." : `${o.infrastructure.workersOnline} of ${o.infrastructure.workers} desktop worker${o.infrastructure.workers === 1 ? "" : "s"} online.`}
          </p>
        </Panel>

        <Panel title="Home and energy">
          {!o.home.configured ? (
            <p className="text-sm text-muted">Home Assistant is not configured on the server, so no home, energy or solar readings are shown. See docs/HOME-INTEGRATIONS.md for what to supply.</p>
          ) : o.home.readAt === null ? (
            <p className="text-sm text-muted">No readings are shown{o.home.failure ? `: ${o.home.failure}` : ""}. Readings appear only when Home Assistant has really answered.</p>
          ) : (
            <ul className="grid gap-2 text-sm">
              {o.home.groups.filter((g) => g.configured).map((g) => (
                <li key={g.id} className="border-t border-border pt-2 first:border-t-0 first:pt-0">
                  <span className="font-medium">{g.name}</span>
                  {g.readings.map((r) => (
                    <span key={r.id} className="block text-xs text-muted break-words">
                      {r.label}: {r.ok ? (typeof r.value === "boolean" ? (r.value ? "yes" : "no") : `${r.value} ${r.unit ?? ""}`) : `no reading. ${r.reason ?? ""}`}{r.updatedAt !== null && r.updatedAt !== undefined ? ` (sensor last changed ${ago(r.updatedAt, now)}${r.reportedAt ? `, last reported ${ago(r.reportedAt, now)}` : ""}, as Home Assistant reports it)` : ""}
                    </span>
                  ))}
                </li>
              ))}
              {o.home.tariff ? (
                <li className="border-t border-border pt-2 text-xs text-muted">
                  Your tariff (typed in by you): {o.home.tariff.unitRatePencePerKwh}p per kWh, {o.home.tariff.standingChargePencePerDay}p a day standing charge.
                  {o.home.estimateTodayPence !== null ? ` Estimated cost so far today: about £${(o.home.estimateTodayPence / 100).toFixed(2)}, from the reading above and your tariff.` : ""}
                </li>
              ) : null}
            </ul>
          )}
        </Panel>

        <Panel title="Automation activity" extra={<Link to="/automations" className="text-xs underline">Open the n8n centre</Link>}>
          {!o.automation.configured ? (
            <p className="text-sm text-muted">n8n is not configured on the server, so there is no automation activity to show.</p>
          ) : o.automation.summary === null ? (
            <p className="text-sm text-muted">n8n was not read just now{o.automation.failure ? `: ${o.automation.failure}` : ""}.</p>
          ) : (
            <>
              <p className="text-sm text-muted">
                {o.automation.summary.workflows} workflows ({o.automation.summary.active} active). In the last {o.automation.summary.executionsRead} runs: {o.automation.summary.succeeded} succeeded, {o.automation.summary.failed} failed.
              </p>
              {o.automation.needsAttention.length ? (
                <ul className="mt-2 grid gap-1 text-sm">
                  {o.automation.needsAttention.map((w) => <li key={w.id} className="text-warn break-words">{w.name}: {w.reason}</li>)}
                </ul>
              ) : <p className="mt-2 text-sm text-ok">No workflow needs intervention.</p>}
            </>
          )}
        </Panel>

        <Panel title="Worker activity">
          {o.workerActivity.workers.length === 0 ? (
            <p className="text-sm text-muted">No desktop worker is enrolled, so no work has run on one.</p>
          ) : (
            <ul className="grid gap-2 text-sm">
              {o.workerActivity.workers.map((w) => (
                <li key={w.id} className="border-t border-border pt-2 first:border-t-0 first:pt-0">
                  <span className="font-medium">{w.name}</span> <span className="text-xs text-muted">{w.online ? "online" : "offline"}, last heard {ago(w.lastSeen, now)}</span>
                  {w.leases.map((l) => <span key={l.taskId} className="block text-xs text-muted break-words">Running: {l.title ?? "a task"} ({l.executor})</span>)}
                </li>
              ))}
            </ul>
          )}
          {o.workerActivity.recent.length ? (
            <ul className="mt-3 grid gap-1 border-t border-border pt-2 text-xs text-muted">
              {o.workerActivity.recent.map((r, i) => <li key={`${r.taskId}-${i}`} className="break-words">{r.workerName}: {r.title ?? "a task"} {r.state}{r.endedAt ? `, ${ago(r.endedAt, now)}` : ""}</li>)}
            </ul>
          ) : null}
        </Panel>
      </div>
    </div>
  );
}

type N8nBody = { service: { state: keyof typeof STATE_LABELS; reason: string; lastVerifiedAt: number | null }; configured: boolean; address: string | null; readAt: number | null; failure: string | null; keyScope: { scope: string; reason: string } | null; view: AutomationView | null; at: number };
function asN8n(body: unknown): N8nBody | null {
  if (!body || typeof body !== "object") return null;
  const b = body as Partial<N8nBody>;
  const s = b.service;
  if (!s || typeof s.reason !== "string" || !(INTEGRATION_STATES as readonly string[]).includes(s.state) || typeof b.configured !== "boolean" || typeof b.at !== "number") return null;
  if (b.view !== null && b.view !== undefined && (!Array.isArray(b.view.workflows) || !Array.isArray(b.view.failures) || !b.view.summary)) return null;
  return { ...(b as N8nBody), view: b.view ?? null };
}

/** The n8n automation centre: workflows, recent runs, failures and what needs a person. Read only; nothing here starts or changes a workflow. */
export function N8nCentre() {
  const session = usePlatformSession();
  const operator = session.role === "operator";
  const [data, retry] = useServer("/api/v1/integrations/n8n", asN8n, operator);
  const now = useNow();
  if (!operator) return <Panel title="n8n automation centre"><p className="text-sm text-muted">Only the operator can see n8n.</p></Panel>;
  if (data.state === "loading") return <p role="status" className="text-sm text-muted">Reading n8n…</p>;
  if (data.state === "failed") return <Retry onRetry={retry}>The n8n centre could not be read.</Retry>;
  const n = data.value;
  const v = n.view;
  return (
    <div className="grid min-w-0 gap-3 [&>*]:min-w-0">
      {data.stale ? <StaleNote okAt={data.okAt} now={now} onRetry={retry} /> : null}
      <Panel title="n8n connection" extra={<StateLabel state={n.service.state} />}>
        <p className="text-sm text-muted">{n.service.reason}</p>
        {n.configured ? (
          <p className="mt-1 text-xs text-muted">
            Address {n.address}. {n.service.lastVerifiedAt !== null ? `Last verified ${ago(n.service.lastVerifiedAt, now)}.` : "Never verified."} Mission Control only reads, with GET requests to the workflow and execution lists. It never starts, stops or edits a workflow.
          </p>
        ) : (
          <p className="mt-1 text-xs text-muted">Set MC_N8N_URL and a read-only API key on the server (see docs/N8N.md). Nothing is shown until n8n has really answered.</p>
        )}
        {n.keyScope ? <p className={`mt-2 text-xs ${n.keyScope.scope === "broad" ? "text-warn" : "text-muted"}`}>{n.keyScope.reason}</p> : null}
      </Panel>
      {v ? (
        <>
          <Panel title="Needs intervention" extra={<span className="font-mono text-xs text-muted">{v.summary.needsIntervention}</span>}>
            {v.workflows.some((w) => w.needsIntervention) ? (
              <ul className="grid gap-2 text-sm">
                {v.workflows.filter((w) => w.needsIntervention).map((w) => (
                  <li key={w.id} className="border-t border-border pt-2 first:border-t-0 first:pt-0"><span className="font-medium break-words">{w.name}</span><span className="block text-xs text-warn">{w.intervention}</span></li>
                ))}
              </ul>
            ) : <p className="text-sm text-ok">Nothing needs intervention.</p>}
          </Panel>
          <div className="grid min-w-0 gap-3 lg:grid-cols-2 [&>*]:min-w-0">
            <Panel title="Workflows" extra={<span className="font-mono text-xs text-muted">{v.summary.workflows}</span>}>
              {v.workflows.length === 0 ? <p className="text-sm text-muted">n8n has no workflows.</p> : (
                <ul className="grid gap-2 text-sm">
                  {v.workflows.map((w) => (
                    <li key={w.id} className="grid min-w-0 gap-0.5 border-t border-border pt-2 first:border-t-0 first:pt-0">
                      <span className="font-medium break-words">{w.name}</span>
                      <span className="text-xs text-muted">{w.active ? "Active" : "Switched off"}. {w.lastRunAt === null ? "No recent run." : `Last run ${ago(w.lastRunAt, now)}, ${w.lastStatus}.`} {w.failures ? `${w.failures} failed in the runs read.` : ""}</span>
                    </li>
                  ))}
                </ul>
              )}
            </Panel>
            <Panel title="Failures" extra={<span className="font-mono text-xs text-muted">{v.summary.failed}</span>}>
              {v.failures.length === 0 ? <p className="text-sm text-muted">No failed runs in the {v.summary.executionsRead} read.</p> : (
                <ul className="grid gap-2 text-sm">
                  {v.failures.map((f) => <li key={f.executionId} className="min-w-0 break-words">{f.workflowName}<span className="block text-xs text-muted">{f.status}, {ago(f.at, now)}</span></li>)}
                </ul>
              )}
            </Panel>
          </div>
          <Panel title="Execution history">
            {v.recent.length === 0 ? <p className="text-sm text-muted">No runs yet.</p> : (
              <ul className="grid gap-1 text-sm">
                {v.recent.map((r) => (
                  <li key={r.executionId} className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3">
                    <span className="min-w-0 break-words">{r.workflowName}</span>
                    <span className={`font-mono text-xs ${r.status === "success" ? "text-ok" : r.status === "error" || r.status === "crashed" ? "text-bad" : "text-muted"}`}>{r.status}, {ago(r.at, now)}</span>
                  </li>
                ))}
              </ul>
            )}
            <p className="mt-3 text-xs text-muted">{v.summary.truncated ? `Showing the newest runs only; n8n has more. ` : ""}Read {n.readAt ? ago(n.readAt, now) : "never"}. Run data (inputs and outputs) is never requested.</p>
          </Panel>
        </>
      ) : n.configured ? (
        <Retry onRetry={retry}>No n8n data is shown because the latest read failed{n.failure ? `: ${n.failure}` : ""}.</Retry>
      ) : null}
    </div>
  );
}
