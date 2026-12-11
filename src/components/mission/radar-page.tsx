import { useCallback, useEffect, useMemo, useState } from "react";
import { Panel, formatWhen } from "@/components/mission/bits";
import { Button } from "@/components/ui/button";
import { usePlatformSession } from "@/lib/mission/platform/client";
import { CONTACT_STATES, INCIDENT_BASIS, type Provenance, KIND_LABEL, RING_LABEL, RINGS, STATE_LABEL, STATE_MEANING, type Contact, type ContactState } from "@/lib/mission/sys/radar";
import { RADAR_CENTRE, RADAR_SIZE, radarScene, type Blip } from "@/lib/mission/sys/radar-scene";
import { observatorySchema, radarSchema, type ObservatoryResponse, type RadarResponse } from "@/lib/mission/sys/radar-schema";
import { SEVERITIES } from "@/lib/mission/sys/rules";

/**
 * Sys's radar and observatory. Every contact is a record Mission Control already holds (a registered collector or worker,
 * a tailnet device Sys's inventory lists, an open Sys incident). Nothing here scans, probes or collects. The sweep is
 * decoration only: it is drawn from no contact and creates none, and it stops under reduced motion. No sound.
 * `?fixture=1` shows labelled made-up records on the dev server only.
 */
const FIXTURE = import.meta.env.DEV && typeof window !== "undefined" && new URLSearchParams(window.location.search).get("fixture") === "1";

async function read<T>(path: string, parse: (v: unknown) => T): Promise<T> {
  const r = await fetch(`/api/v1/sys/${path}`, { credentials: "same-origin" });
  const body = (await r.json().catch(() => ({}))) as { error?: string };
  if (!r.ok) throw new Error((body.error ?? "failed").replaceAll("_", " "));
  return parse(body);
}
async function acknowledge(id: string) {
  const r = await fetch(`/api/v1/sys/incidents/${id}`, { method: "PUT", credentials: "same-origin", headers: { "x-mc-request": "1", "content-type": "application/json" }, body: JSON.stringify({ state: "acknowledged", note: "" }) });
  if (!r.ok) { const code = ((await r.json().catch(() => ({}))) as { error?: string }).error; throw new Error(code === "preview" ? "Not available in a preview session" : (code?.replaceAll("_", " ") ?? "failed")); }
}

function useRecords<T>(path: string, parse: (v: unknown) => T, fixture: (now: number) => Promise<T>) {
  const session = usePlatformSession();
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try { setData(FIXTURE ? await fixture(Date.now()) : await read(path, parse)); setError(null); } catch (e) { setError((e as Error).message); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path]);
  useEffect(() => { if (session.role === "operator") void load(); }, [session.role, load]);
  return { data, error, reload: load, operator: session.role === "operator" };
}

const loadRadar = (now: number): Promise<RadarResponse> => import("@/lib/mission/sys/radar-fixtures").then((m) => m.fixtureViews(now).radar);
const loadObservatory = (now: number): Promise<ObservatoryResponse> => import("@/lib/mission/sys/radar-fixtures").then((m) => m.fixtureViews(now).observatory);

const stateTone: Record<ContactState, string> = { reporting: "text-ok", stale: "text-warn", offline: "text-bad", unknown: "text-warn", incident: "text-bad" };
const severityText = (s: string | null) => (s ? s[0]!.toUpperCase() + s.slice(1) : "");
const when = (t: number | null) => (t === null ? "Not recorded" : formatWhen(t));

/** The shape is a second signal besides colour: circle, dashed circle, square, diamond, triangle. */
function Marker({ state, x, y, r = 7 }: { state: ContactState; x: number; y: number; r?: number }) {
  const common = { fill: "none", stroke: "currentColor", strokeWidth: 2 } as const;
  switch (state) {
    case "reporting": return <circle cx={x} cy={y} r={r} fill="currentColor" stroke="currentColor" />;
    case "stale": return <circle cx={x} cy={y} r={r} {...common} strokeDasharray="3 2" />;
    case "offline": return <rect x={x - r} y={y - r} width={2 * r} height={2 * r} {...common} />;
    case "unknown": return <path d={`M${x} ${y - r - 1}L${x + r + 1} ${y}L${x} ${y + r + 1}L${x - r - 1} ${y}Z`} {...common} />;
    case "incident": return <path d={`M${x} ${y - r - 1}L${x + r + 1} ${y + r}L${x - r - 1} ${y + r}Z`} fill="currentColor" stroke="currentColor" strokeWidth={2} />;
  }
}

/** Driven by the response's own provenance, not by how the page was opened. Real data shows no banner. */
function ProvenanceBanner({ provenance }: { provenance: Provenance }) {
  if (provenance === "real") return null;
  const text = provenance === "fixture"
    ? "FIXTURE DATA. These are made-up records for checking the screen. Nothing here is real."
    : "SIMULATED DATA. This host is running a simulation. Nothing here is a real device.";
  return <p role="note" data-provenance={provenance} className="rounded-2xl border border-warn px-4 py-2 text-sm font-semibold text-warn">{text}</p>;
}

function Legend() {
  return (
    <ul className="grid gap-2 text-sm sm:grid-cols-2" aria-label="What each marker means">
      {CONTACT_STATES.map((s) => (
        <li key={s} className="flex items-start gap-2">
          <svg width="20" height="20" viewBox="0 0 20 20" className={`mt-0.5 shrink-0 ${stateTone[s]}`} aria-hidden><Marker state={s} x={10} y={10} r={6} /></svg>
          <span><span className="font-medium">{STATE_LABEL[s]}.</span> <span className="text-muted">{STATE_MEANING[s]}</span></span>
        </li>
      ))}
    </ul>
  );
}

function Scope({ blips, scene, selected, onSelect }: { blips: Blip[]; scene: ReturnType<typeof radarScene>; selected: string | null; onSelect: (id: string) => void }) {
  return (
    <div>
      <svg viewBox={`0 0 ${RADAR_SIZE} ${RADAR_SIZE}`} role="group" aria-label="Radar of recorded devices and incidents. The same contacts are listed in the table below." className="mx-auto w-full max-w-[34rem] text-fg">
        <g aria-hidden className="text-border">
          {scene.rings.map((r) => <circle key={r.ring} cx={RADAR_CENTRE} cy={RADAR_CENTRE} r={r.radius} fill="none" stroke="currentColor" strokeWidth={1} />)}
          <line x1={RADAR_CENTRE} y1={8} x2={RADAR_CENTRE} y2={RADAR_SIZE - 8} stroke="currentColor" strokeWidth={0.5} />
          <line x1={8} y1={RADAR_CENTRE} x2={RADAR_SIZE - 8} y2={RADAR_CENTRE} stroke="currentColor" strokeWidth={0.5} />
        </g>
        <g aria-hidden className="text-subtle" fontSize="9" fontFamily="monospace">
          {scene.rings.map((r) => <text key={r.ring} x={RADAR_CENTRE + 4} y={RADAR_CENTRE - r.radius - 2}>{RING_LABEL[r.ring]}</text>)}
        </g>
        {/* Decoration only: no data goes in, and it stops under reduced motion (see styles.css, .radar-sweep). */}
        <g aria-hidden data-decorative="sweep" className="radar-sweep">
          <path d={`M${RADAR_CENTRE} ${RADAR_CENTRE} L${RADAR_CENTRE} ${RADAR_CENTRE - 190} A190 190 0 0 1 ${RADAR_CENTRE + 190 * Math.sin(0.5)} ${RADAR_CENTRE - 190 * Math.cos(0.5)} Z`} className="text-accent" fill="currentColor" opacity={0.12} />
          <line x1={RADAR_CENTRE} y1={RADAR_CENTRE} x2={RADAR_CENTRE} y2={RADAR_CENTRE - 190} stroke="currentColor" className="text-accent" strokeWidth={1.5} opacity={0.5} />
        </g>
        {blips.map((b) => (
          <g key={b.id} data-contact={b.id} data-state={b.state} role="button" tabIndex={0} aria-label={`${STATE_LABEL[b.state]}: ${b.id}`} aria-pressed={selected === b.id}
            className={`cursor-pointer ${stateTone[b.state]}`} onClick={() => onSelect(b.id)} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelect(b.id); } }}>
            <circle cx={b.x} cy={b.y} r={14} fill="transparent" />
            <Marker state={b.state} x={b.x} y={b.y} />
            {selected === b.id && <circle cx={b.x} cy={b.y} r={13} fill="none" stroke="currentColor" strokeWidth={1.5} />}
          </g>
        ))}
        {scene.empty && <text x={RADAR_CENTRE} y={RADAR_CENTRE + 4} textAnchor="middle" className="fill-current text-muted" fontSize="14">{scene.emptyText}</text>}
      </svg>
    </div>
  );
}

function Details({ contact, onAck, busy, message, real }: { contact: Contact | null; onAck: (id: string) => void; busy: boolean; message: string | null; real: boolean }) {
  if (!contact) return <p className="text-sm text-muted">Choose a contact on the radar or in the table to see its record.</p>;
  const rows: [string, string][] = [
    ["Id", contact.recordId], ["Kind", KIND_LABEL[contact.kind]], ["State", `${STATE_LABEL[contact.state]}${contact.incidentState ? ` (${contact.incidentState})` : ""}${contact.severity ? `, ${contact.severity} severity` : ""}`],
    ["First seen", `${when(contact.firstSeen)} (${contact.firstSeenBasis})`], ["Last seen", when(contact.lastSeen)], ["Source of the record", contact.source],
    ["Why this state", contact.reason], ["Ring", RING_LABEL[contact.ring]],
  ];
  return (
    <div className="space-y-3 text-sm">
      <h3 className="min-w-0 break-words font-medium">{contact.name}</h3>
      <dl className="grid gap-x-3 gap-y-1 sm:grid-cols-[9rem_1fr]">
        {rows.map(([k, v]) => <div key={k} className="contents"><dt className="text-muted">{k}</dt><dd className="min-w-0 break-words">{v}</dd></div>)}
      </dl>
      {contact.summary && <p className="text-muted">{contact.summary}</p>}
      <div>
        <h4 className="text-xs font-medium text-muted">Related incidents</h4>
        {contact.related.length === 0 ? <p className="text-muted">None recorded.</p> : (
          <ul className="mt-1 space-y-1">{contact.related.map((i) => <li key={i.id}><a className="underline" href={`/security#incident=${i.id}`}>{i.title}</a> <span className="text-muted">({i.severity}, {i.state})</span></li>)}</ul>
        )}
      </div>
      {contact.kind === "incident" && real && (
        <div className="flex flex-wrap items-center gap-2">
          {contact.incidentState === "open" && <Button type="button" size="sm" disabled={busy} onClick={() => onAck(contact.recordId)}>Acknowledge incident</Button>}
          <a className="text-sm underline" href={`/security#incident=${contact.recordId}`}>Open in Security</a>
          {message && <span role="status" className="text-xs text-muted">{message}</span>}
        </div>
      )}
      <p className="text-xs text-muted">Presence is not security or health, and silence is not offline. Nothing here scans or contacts any device.</p>
    </div>
  );
}

export function RadarView() {
  const { data, error, reload, operator } = useRecords<RadarResponse>("radar", (v) => radarSchema.parse(v), loadRadar);
  const [selected, setSelected] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const scene = useMemo(() => radarScene(data?.contacts ?? []), [data]);
  if (!operator) return <p className="text-sm text-muted">Only the operator can see device identities.</p>;
  if (error) return <p role="alert" className="text-sm text-bad">The radar could not be loaded: {error}.</p>;
  if (!data) return <p className="text-sm text-muted">Loading the recorded devices.</p>;
  const chosen = data.contacts.find((c) => c.id === selected) ?? null;
  const ack = async (id: string) => { setBusy(true); try { await acknowledge(id); setMessage("Acknowledged."); await reload(); } catch (e) { setMessage((e as Error).message); } finally { setBusy(false); } };
  return (
    <div className="space-y-4">
      <ProvenanceBanner provenance={data.provenance} />
      {data.notes.length > 0 && (
        <ul aria-label="What the radar cannot know" className="space-y-1 rounded-2xl border border-border px-4 py-2 text-sm text-muted">
          {data.notes.map((n) => <li key={`${n.kind}:${n.collectorId}`} data-note={n.kind}>{n.text}</li>)}
        </ul>
      )}
      <p className="text-sm text-muted">Each contact is a record Mission Control already holds. The sweep is decoration and finds nothing. Angle comes from the record's id, so a contact never moves. Recorded {when(data.at)}.</p>
      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="Radar">
          <Scope blips={scene.blips} scene={scene} selected={selected} onSelect={setSelected} />
          <p className="mt-2 text-center text-xs text-muted" data-testid="radar-counts">
            {CONTACT_STATES.map((s) => `${STATE_LABEL[s]}: ${data.counts[s]}`).join(" · ")}
          </p>
        </Panel>
        <div className="space-y-4">
          <Panel title="Contact details"><Details contact={chosen} onAck={ack} busy={busy} message={message} real={data.provenance === "real"} /></Panel>
          <Panel title="Key"><Legend /></Panel>
        </div>
      </div>
      <Panel title={`All contacts (${data.contacts.length})`}>
        {data.contacts.length === 0 ? <p className="text-sm text-muted">{scene.emptyText}</p> : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[44rem] text-left text-sm">
              <caption className="sr-only">Every contact on the radar, with its state, ring and times</caption>
              <thead className="text-xs text-muted"><tr><th scope="col" className="py-1 pr-2 font-medium">Name</th><th scope="col" className="pr-2 font-medium">Kind</th><th scope="col" className="pr-2 font-medium">Ring</th><th scope="col" className="pr-2 font-medium">State</th><th scope="col" className="pr-2 font-medium">Last seen</th><th scope="col" className="font-medium">Incidents</th></tr></thead>
              <tbody>
                {data.contacts.map((c) => (
                  <tr key={c.id} data-row={c.id} className={`border-t border-border ${selected === c.id ? "bg-surface-2" : ""}`}>
                    <th scope="row" className="py-1 pr-2 font-normal"><button type="button" className="text-left underline" aria-pressed={selected === c.id} onClick={() => setSelected(c.id)}>{c.name}</button></th>
                    <td className="pr-2">{KIND_LABEL[c.kind]}</td><td className="pr-2">{RING_LABEL[c.ring]}</td>
                    <td className={`pr-2 ${stateTone[c.state]}`}>{STATE_LABEL[c.state]}{c.severity ? ` (${severityText(c.severity)}, ${c.incidentState})` : ""}</td>
                    <td className="pr-2">{when(c.lastSeen)}</td><td>{c.kind === "incident" ? "This is one" : c.related.length}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
      <p className="sr-only">{RINGS.length} rings, from Mission Control hosts outwards to unknown.</p>
    </div>
  );
}

const age = (ms: number | null) => (ms === null ? "never" : ms < 90_000 ? `${Math.round(ms / 1000)} s ago` : ms < 5_400_000 ? `${Math.round(ms / 60_000)} min ago` : ms < 172_800_000 ? `${Math.round(ms / 3_600_000)} h ago` : `${Math.round(ms / 86_400_000)} d ago`);
const hourText = { records: (n: number) => `${n} records`, missing: () => "no records: missing telemetry", unretained: () => "older than the history kept: unknown", not_registered: () => "host not registered yet" } as const;
const hourTone = { records: "bg-surface-2 text-fg", missing: "border border-warn text-warn", unretained: "border border-dotted border-border text-subtle", not_registered: "border border-dashed border-border text-subtle" } as const;
const hourMark = { records: "", missing: "0", unretained: "?", not_registered: "–" } as const;
const freshText = { fresh: "Fresh", stale: "No recent telemetry (this does not mean offline)", never: "Nothing recorded yet" } as const;

export function ObservatoryView() {
  const { data, error, operator } = useRecords<ObservatoryResponse>("observatory", (v) => observatorySchema.parse(v), loadObservatory);
  if (!operator) return <p className="text-sm text-muted">Only the operator can see device identities.</p>;
  if (error) return <p role="alert" className="text-sm text-bad">The observatory could not be loaded: {error}.</p>;
  if (!data) return <p className="text-sm text-muted">Loading the records.</p>;
  return (
    <div className="space-y-4">
      <ProvenanceBanner provenance={data.provenance} />
      <p className="text-sm text-muted">Summaries of records already held, as at {when(data.at)}. A gap in the records is shown as missing telemetry. A failure is shown only where a record says a reading failed. The two are never added together.</p>
      <Panel title="Incidents by severity (counts of retained records)">
        <p className="mb-2 text-xs text-muted">{INCIDENT_BASIS}</p>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[30rem] text-left text-sm">
            <caption className="sr-only">Incidents first recorded in each period, by severity</caption>
            <thead className="text-xs text-muted"><tr><th scope="col" className="py-1 pr-2 font-medium">Period</th>{[...SEVERITIES].reverse().map((s) => <th key={s} scope="col" className="pr-2 font-medium">{severityText(s)}</th>)}<th scope="col" className="font-medium">Total</th></tr></thead>
            <tbody>
              {data.incidents.map((w) => <tr key={w.windowLabel} className="border-t border-border"><th scope="row" className="py-1 pr-2 font-normal">First recorded: {w.windowLabel.toLowerCase()}</th>{[...SEVERITIES].reverse().map((s) => <td key={s} className="pr-2 tabular-nums">{w.bySeverity[s]}</td>)}<td className="tabular-nums">{w.total}</td></tr>)}
              <tr className="border-t border-border"><th scope="row" className="py-1 pr-2 font-normal">Open or acknowledged now</th>{[...SEVERITIES].reverse().map((s) => <td key={s} className="pr-2 tabular-nums">{data.openNow.bySeverity[s]}</td>)}<td className="tabular-nums">{data.openNow.total}</td></tr>
            </tbody>
          </table>
        </div>
      </Panel>
      <Panel title="Telemetry freshness, per host">
        {data.hosts.length === 0 ? <p className="text-sm text-muted">No collectors are registered, so there are no hosts to report on.</p> : (
          <div className="space-y-4">
            {data.hosts.map((h) => (
              <section key={h.id} aria-label={h.name} className="border-t border-border pt-3 first:border-t-0 first:pt-0">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h3 className="text-sm font-medium">{h.name} <span className="text-xs font-normal text-muted">({h.platform === "ubuntu" ? "Ubuntu" : "Windows"})</span></h3>
                  <span className={`text-xs ${h.freshness === "fresh" ? "text-ok" : "text-warn"}`}>{freshText[h.freshness]}</span>
                </div>
                <p className="text-xs text-muted">Last telemetry: {when(h.lastSeenAt)} ({age(h.ageMs)}). Missing (confirmed gap in the history Mission Control keeps): {h.missingHours} hour{h.missingHours === 1 ? "" : "s"}. History no longer kept: {h.unretainedHours} hour{h.unretainedHours === 1 ? "" : "s"}, not counted as missing. Failures recorded in 24 h: {h.failureRecords}.</p>
                <ol className="mt-2 flex gap-0.5" aria-label={`Records received in each of the last 24 hours for ${h.name}, oldest first`}>
                  {h.hourly.map((x) => (
                    <li key={x.startsAt} data-hour={x.state} title={`${formatWhen(x.startsAt)}: ${hourText[x.state](x.records)}`} className={`h-6 min-w-0 flex-1 rounded-sm text-center text-[9px] leading-6 ${hourTone[x.state]}`}>
                      {x.state === "records" ? (x.records > 99 ? "99+" : x.records) : hourMark[x.state]}
                    </li>
                  ))}
                </ol>
                <p className="mt-1 text-[11px] text-subtle">Each box is one hour. A bordered 0 is a confirmed gap (missing telemetry). A question mark is an hour older than the history Mission Control keeps, so nothing is known about it. A dash is before the host was registered. Mission Control keeps only the newest 200 telemetry samples per host.</p>
                <h4 className="mt-3 text-xs font-medium text-muted">What this host reports{h.coverageAsOf ? ` (latest sample, ${when(h.coverageAsOf)})` : ""}</h4>
                {h.coverageAsOf === null ? <p className="text-sm text-muted">No sample is on record, so nothing is known about what it reports.</p> : (
                  <ul className="mt-1 grid gap-x-8 gap-y-1 text-sm sm:grid-cols-2">
                    {h.coverage.map((c) => <li key={c.key} className="flex justify-between gap-2"><span>{c.label}</span><span className={c.reported ? "text-ok" : "text-muted"}>{c.reported ? "Reported" : "Not reported"}</span></li>)}
                  </ul>
                )}
              </section>
            ))}
          </div>
        )}
      </Panel>
    </div>
  );
}

const VIEWS = [{ id: "incidents", label: "Incidents" }, { id: "radar", label: "Radar" }, { id: "observatory", label: "Observatory" }] as const;
type ViewId = (typeof VIEWS)[number]["id"];
const viewFromUrl = (): ViewId => { const v = new URLSearchParams(window.location.search).get("view"); return VIEWS.some((x) => x.id === v) ? (v as ViewId) : "incidents"; };

/** The three views of the security page. The existing page is unchanged and is the default. */
export function SecurityViews({ incidents }: { incidents: React.ReactNode }) {
  // Server and first client render agree on "incidents"; the address then picks the view.
  const [view, setView] = useState<ViewId>("incidents");
  useEffect(() => { setView(viewFromUrl()); }, []);
  const choose = (id: ViewId) => {
    setView(id);
    const url = new URL(window.location.href);
    if (id === "incidents") url.searchParams.delete("view"); else url.searchParams.set("view", id);
    window.history.replaceState(null, "", url);
  };
  return (
    <div>
      <div role="tablist" aria-label="Security views" className="mb-4 flex gap-1 border-b border-border">
        {VIEWS.map((v) => (
          <button key={v.id} type="button" role="tab" id={`sec-tab-${v.id}`} aria-selected={view === v.id} aria-controls="sec-panel" onClick={() => choose(v.id)}
            className={`-mb-px border-b-2 px-3 py-2 text-sm ${view === v.id ? "border-accent font-medium" : "border-transparent text-muted"}`}>{v.label}</button>
        ))}
      </div>
      <div role="tabpanel" id="sec-panel" aria-labelledby={`sec-tab-${view}`}>
        {view === "incidents" ? incidents : view === "radar" ? <RadarView /> : <ObservatoryView />}
      </div>
    </div>
  );
}
