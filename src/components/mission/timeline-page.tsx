import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Panel, PageIntro } from "@/components/mission/bits";
import { Button } from "@/components/ui/button";
import { usePlatformSession } from "@/lib/mission/platform/client";
import { londonToUtc } from "@/lib/mission/energy/time";
import { formatLondon } from "@/lib/mission/timeline/display";
import { KIND_GROUPS } from "@/lib/mission/timeline/kinds";
import { initialPlayback, pause, play, scrub, setSpeed, SPEEDS, tick, type PlaybackState } from "@/lib/mission/timeline/playback";
import { lastNightRange } from "@/lib/mission/timeline/range";
import { replayFrame } from "@/lib/mission/timeline/replay";
import type { MissionLog, LogItem } from "@/lib/mission/timeline/mission-log";
import type { SourceStatus, TimelineEvent } from "@/lib/mission/timeline/types";

/**
 * /timeline: the time machine. Everything here is REPLAY of recorded history. The page makes two kinds of request, both
 * GET: the timeline and the Mission Log. Playback only moves a cursor over what was already fetched; it calls nothing.
 */
type Timeline = { replay: true; asOf: number; from: number; to: number; limit: number; events: TimelineEvent[]; boundary: TimelineEvent[]; truncated: boolean; truncatedAfter: number | null; sources: SourceStatus[] };
type LogPayload = { replay: true; asOf: number; log: MissionLog };

const REPLAY_STRIPES = "bg-[repeating-linear-gradient(135deg,transparent_0,transparent_10px,rgba(217,119,6,0.07)_10px,rgba(217,119,6,0.07)_20px)]";

function ReplayBanner({ cursor }: { cursor: number | null }) {
  return (
    <div role="status" data-testid="replay-banner" className="sticky top-0 z-10 mb-4 rounded-2xl border-2 border-dashed border-warn bg-surface px-4 py-3">
      <p className="text-sm font-semibold tracking-wide text-warn uppercase">REPLAY &mdash; recorded history</p>
      <p className="text-xs text-muted">Not live. Everything below was read from records that already exist. Nothing here starts, approves, sends or changes anything.{cursor !== null && <> Cursor: <strong>{formatLondon(cursor)}</strong>.</>}</p>
    </div>
  );
}

const SPEED_LABEL: Record<number, string> = { 60: "1 min per second", 300: "5 min per second", 900: "15 min per second", 3600: "1 hour per second" };

function parseLocal(value: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value);
  return m ? londonToUtc(Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5])) : null;
}
function toLocalInput(ms: number): string {
  const p = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/London", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(ms));
  return p.replace(" ", "T");
}

function LogList({ title, items }: { title: string; items: LogItem[] }) {
  if (!items.length) return null;
  return (
    <div>
      <h3 className="text-sm font-medium">{title} ({items.length})</h3>
      <ul className="divide-y divide-border text-sm">
        {items.map((i) => (
          <li key={`${i.source.table}:${i.source.id}:${i.kind}:${i.at}`} className="py-1.5">
            <span className="font-mono text-xs text-subtle">{formatLondon(i.at)}</span> {i.text}
            {i.recordedAt !== null && i.recordedAt !== i.at && <span className="text-xs text-subtle"> (recorded {formatLondon(i.recordedAt)})</span>}
            <span className="ml-2 text-xs text-subtle">{i.href ? <a className="underline" href={i.href}>{i.source.table} {i.source.id}</a> : `${i.source.table} ${i.source.id}`}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function MissionLogPanel({ payload }: { payload: LogPayload | null }) {
  if (!payload) return <Panel title="Mission Log"><p role="status" className="text-sm text-muted">Reading the log…</p></Panel>;
  const l = payload.log;
  return (
    <Panel title="Mission Log" extra={<span className="rounded border border-warn px-1.5 py-0.5 text-[11px] text-warn">REPLAY</span>}>
      <p className="text-sm text-subtle">{formatLondon(l.from)} to {formatLondon(l.to)}</p>
      <p data-testid="log-headline" className={`mt-1 text-sm font-medium ${l.nothingNotable ? "text-ok" : "text-warn"}`}>{l.headline}</p>
      {(l.unreadable.length > 0 || l.partial.length > 0 || l.withheld.length > 0) && (
        <ul className="mt-2 list-disc pl-5 text-sm text-muted">
          {l.unreadable.map((u) => <li key={u.id}>Could not read {u.label}: {u.reason}</li>)}
          {l.partial.map((u) => <li key={u.id}>{u.label}: the host has already trimmed older records, so the start of the range is not fully covered.</li>)}
          {l.withheld.map((u) => <li key={u.id}>{u.label}: not shown to this account.</li>)}
        </ul>
      )}
      <p className="mt-2 text-sm text-muted">
        Completed tasks: <strong>{l.completedTasks.count}</strong>
        {Object.keys(l.completedTasks.byAgent).length > 0 && <> ({Object.entries(l.completedTasks.byAgent).map(([a, n]) => `${a} ${n}`).join(", ")})</>}.
        {" "}Backups made {l.backups.made}, checks passed {l.backups.checksPassed}, rehearsals passed {l.backups.rehearsalsPassed}. Routine events collapsed: {l.routine.events}.
      </p>
      <div className="mt-2 space-y-3">
        <LogList title="Approvals refused" items={l.approvals.refused} />
        <LogList title="Approvals given" items={l.approvals.given} />
        <LogList title="Failures" items={l.failures} />
        <LogList title="Backup problems" items={l.backups.failed} />
        <LogList title="Machines and network" items={l.infrastructure} />
        <LogList title="Security incidents" items={l.security} />
      </div>
    </Panel>
  );
}

function SpanNote({ e }: { e: TimelineEvent }) {
  if (e.span.role === "point" || e.span.other === "none") return null;
  const word = e.span.role === "start" ? "end" : "start";
  return e.span.other === "unknown"
    ? <span className="ml-2 rounded border border-border px-1 text-[11px] text-warn">{word} unknown</span>
    : <span className="ml-2 text-[11px] text-subtle">{word} {formatLondon(e.span.otherAt!)}</span>;
}

function TimelineBody({ data, cursor, onScrub, playback, setPlayback }: { data: Timeline; cursor: number; onScrub: (ms: number) => void; playback: PlaybackState; setPlayback: (fn: (s: PlaybackState) => PlaybackState) => void }) {
  const frame = useMemo(() => replayFrame([...data.boundary, ...data.events], cursor), [data.boundary, data.events, cursor]);
  const past = data.events.filter((e) => e.at <= cursor).length;
  return (
    <>
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Replay controls">
        <Button size="sm" onClick={() => setPlayback(play)} disabled={playback.playing}>Play</Button>
        <Button size="sm" variant="secondary" onClick={() => setPlayback(pause)} disabled={!playback.playing}>Pause</Button>
        <label className="text-sm text-muted">Speed{" "}
          <select aria-label="Replay speed" className="rounded border border-border bg-surface px-2 py-1 text-sm" value={playback.speed} onChange={(e) => setPlayback((s) => setSpeed(s, Number(e.target.value)))}>
            {SPEEDS.map((s) => <option key={s} value={s}>{SPEED_LABEL[s]}</option>)}
          </select>
        </label>
        <span className="text-xs text-subtle" aria-live="polite">{playback.playing ? "Playing" : "Paused"}</span>
      </div>
      <input type="range" aria-label="Scrub through the recorded range" className="mt-3 w-full" min={data.from} max={data.to} step={60_000} value={cursor} onChange={(e) => onScrub(Number(e.target.value))} />
      <p className="text-sm" data-testid="cursor">Replay cursor: <strong>{formatLondon(cursor)}</strong> <span className="text-xs text-subtle">({past} of {data.events.length} recorded events so far)</span></p>
      <div className="mt-2 rounded-xl border border-dashed border-border p-3 text-sm" data-testid="frame">
        <h3 className="font-medium">At this moment, from the records</h3>
        {frame.agents.length === 0 ? <p className="text-muted">No agent had a recorded open task, lease or review.</p> : (
          <ul>{frame.agents.map((a) => <li key={a.agentId}><strong>{a.agentId}</strong>: {a.open.map((o) => `${o.kind} ${o.subjectId}${o.endKnown ? "" : " (end unknown)"}`).join(", ")}</li>)}</ul>
        )}
        {frame.unknownStart.length > 0 && <p className="text-xs text-warn">{frame.unknownStart.length} item(s) ended later but their start was never recorded, so they are not counted.</p>}
      </div>
      {data.truncated && <p role="alert" className="mt-2 text-sm text-warn">More than {data.limit} events match. Showing the earliest {data.limit}, up to {formatLondon(data.truncatedAfter!)}. Narrow the range or the filters to see the rest.</p>}
      {data.events.length === 0 ? <p className="mt-3 text-sm text-muted">No recorded events in this range for the sources that could be read.</p> : (
        <ol className="mt-3 max-h-[28rem] divide-y divide-border overflow-auto text-sm" aria-label="Recorded events">
          {data.events.map((e) => (
            <li key={e.id} className={`py-1.5 ${e.at > cursor ? "opacity-40" : ""}`} data-future={e.at > cursor}>
              <span className="font-mono text-xs text-subtle">{formatLondon(e.occurredAt)}</span>
              <span className="mx-2 rounded border border-border px-1 text-[11px]">{e.kind}</span>
              <span className={e.outcome === "failed" ? "text-bad" : ""}><strong>{e.actor.id}</strong> {e.detail}</span>
              <SpanNote e={e} />
              <span className="ml-2 text-[11px] text-subtle">{e.recordedAt !== null ? `recorded ${formatLondon(e.recordedAt)}` : "recorded time not kept separately"}</span>
              <span className="ml-2 text-[11px] text-subtle">{e.source.table} {e.source.id}</span>
            </li>
          ))}
        </ol>
      )}
    </>
  );
}

export function TimelinePage(): ReactNode {
  const session = usePlatformSession();
  const operator = session.role === "operator";
  const [preset, setPreset] = useState<"night" | "day" | "week" | "custom">("night");
  const [range, setRange] = useState(() => lastNightRange(Date.now()));
  const [customFrom, setCustomFrom] = useState(() => toLocalInput(range.from));
  const [customTo, setCustomTo] = useState(() => toLocalInput(range.to));
  const [rangeError, setRangeError] = useState<string | null>(null);
  const [groups, setGroups] = useState<string[]>([]);
  const [actor, setActor] = useState("");
  const [actorsSeen, setActorsSeen] = useState<string[]>([]);
  const [data, setData] = useState<{ s: "loading" } | { s: "failed"; text: string } | { s: "ready"; t: Timeline }>({ s: "loading" });
  const [log, setLog] = useState<LogPayload | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [playback, setPlaybackState] = useState<PlaybackState>(() => initialPlayback(range.from, range.to));
  const playRef = useRef(playback);
  playRef.current = playback;
  const setPlayback = useCallback((fn: (s: PlaybackState) => PlaybackState) => setPlaybackState((s) => fn(s)), []);

  const choose = (p: typeof preset) => {
    setPreset(p);
    const now = Date.now();
    if (p === "night") setRange(lastNightRange(now));
    if (p === "day") setRange({ from: now - 86_400_000, to: now });
    if (p === "week") setRange({ from: now - 7 * 86_400_000, to: now });
    setRangeError(null);
  };
  const applyCustom = () => {
    const from = parseLocal(customFrom), to = parseLocal(customTo);
    if (from === null || to === null) return setRangeError("One of those London times does not exist (the clocks went forward) or is not complete.");
    if (!(from < to)) return setRangeError("The start must be before the end.");
    setRangeError(null);
    setRange({ from, to });
  };

  const kinds = useMemo(() => groups.flatMap((g) => KIND_GROUPS.find((k) => k.id === g)?.kinds ?? []), [groups]);

  useEffect(() => {
    if (!operator) return;
    const abort = new AbortController();
    setData((old) => (old.s === "ready" ? old : { s: "loading" }));
    setRefreshing(true);
    const params = new URLSearchParams({ from: String(range.from), to: String(range.to) });
    if (kinds.length) params.set("kinds", kinds.join(","));
    if (actor) params.set("actors", actor);
    const get = (path: string) => fetch(path, { credentials: "same-origin", headers: { "x-mc-request": "1" }, signal: abort.signal }).then((r) => (r.ok ? r.json() : Promise.reject(new Error(r.status === 404 ? "The time machine is only for the operator." : "The records could not be read."))));
    get(`/api/v1/timeline?${params}`)
      .then((t: Timeline) => { setRefreshing(false); setData({ s: "ready", t }); setActorsSeen((old) => [...new Set([...old, ...t.events.map((e) => e.actor.id)])].sort()); setPlaybackState(initialPlayback(t.from, t.to)); })
      .catch((e: Error) => { if (!abort.signal.aborted) { setRefreshing(false); setData({ s: "failed", text: e.message }); } });
    return () => abort.abort();
  }, [operator, range, kinds, actor]);

  // The Mission Log depends on the range only, never on the filters.
  useEffect(() => {
    if (!operator) return;
    const abort = new AbortController();
    setLog(null);
    fetch(`/api/v1/mission-log?from=${range.from}&to=${range.to}`, { credentials: "same-origin", headers: { "x-mc-request": "1" }, signal: abort.signal }).then((r) => (r.ok ? r.json() : Promise.reject(new Error("log")))).then((l: LogPayload) => setLog(l)).catch(() => undefined);
    return () => abort.abort();
  }, [operator, range]);

  // Playback: a timer that moves the cursor. It has no network access.
  useEffect(() => {
    if (!playback.playing) return;
    const id = setInterval(() => setPlaybackState((s) => tick(s, 100)), 100);
    return () => clearInterval(id);
  }, [playback.playing]);

  const ready = data.s === "ready" ? data.t : null;
  return (
    <div className="space-y-4">
      <PageIntro kicker="History" title="Time machine and Mission Log" lede="What happened, from the records Mission Control already keeps. Replay shows recorded history only; it is never live, and nothing is guessed to fill a gap." />
      <ReplayBanner cursor={ready ? playback.cursor : null} />
      {!operator ? <Panel title="Time machine"><p className="text-sm text-muted">Only the operator can see recorded history.</p></Panel> : (
        <>
          <MissionLogPanel payload={log} />
          <section aria-label="Replay" className={`rounded-3xl border-2 border-dashed border-warn p-4 ${REPLAY_STRIPES}`}>
            <div className="mb-3 flex items-start justify-between gap-3"><h2 className="text-sm font-medium">Timeline <span className="ml-2 rounded border border-warn px-1.5 py-0.5 text-[11px] text-warn">REPLAY</span></h2></div>
            <div className="mb-3 flex flex-wrap items-end gap-3">
              <label className="text-sm text-muted">Range{" "}
                <select aria-label="Range" className="rounded border border-border bg-surface px-2 py-1 text-sm" value={preset} onChange={(e) => choose(e.target.value as typeof preset)}>
                  <option value="night">Last night, 18:00 to 08:00 London</option>
                  <option value="day">Last 24 hours</option>
                  <option value="week">Last 7 days</option>
                  <option value="custom">Choose (London time)</option>
                </select>
              </label>
              {preset === "custom" && (
                <>
                  <label className="text-sm text-muted">From <input aria-label="From (London time)" type="datetime-local" className="rounded border border-border bg-surface px-2 py-1 text-sm" value={customFrom} onChange={(e) => setCustomFrom(e.target.value)} /></label>
                  <label className="text-sm text-muted">To <input aria-label="To (London time)" type="datetime-local" className="rounded border border-border bg-surface px-2 py-1 text-sm" value={customTo} onChange={(e) => setCustomTo(e.target.value)} /></label>
                  <Button size="sm" variant="secondary" onClick={applyCustom}>Show</Button>
                </>
              )}
              <label className="text-sm text-muted">Who{" "}
                <select aria-label="Filter by actor" className="rounded border border-border bg-surface px-2 py-1 text-sm" value={actor} onChange={(e) => setActor(e.target.value)}>
                  <option value="">Everyone</option>
                  {actorsSeen.map((a) => <option key={a} value={a}>{a}</option>)}
                </select>
              </label>
            </div>
            {rangeError && <p role="alert" className="mb-2 text-sm text-bad">{rangeError}</p>}
            <p className="mb-2 text-xs text-subtle">Showing {formatLondon(range.from)} to {formatLondon(range.to)}. Times are stored in UTC and shown in London time, with the zone named.</p>
            <div role="group" aria-label="Filter by kind" className="mb-3 flex flex-wrap gap-2">
              {KIND_GROUPS.map((g) => (
                <Button key={g.id} size="sm" variant={groups.includes(g.id) ? "default" : "secondary"} aria-pressed={groups.includes(g.id)} onClick={() => setGroups((old) => (old.includes(g.id) ? old.filter((x) => x !== g.id) : [...old, g.id]))}>{g.label}</Button>
              ))}
            </div>
            {(data.s === "loading" || refreshing) && <p role="status" className="text-sm text-muted">Reading the records…</p>}
            {data.s === "failed" && <p className="text-sm text-bad">{data.text}</p>}
            {ready && <TimelineBody data={ready} cursor={playback.cursor} onScrub={(ms) => setPlayback((s) => scrub(s, ms))} playback={playback} setPlayback={setPlayback} />}
          </section>
          {ready && (
            <Panel title="What was read">
              <ul className="divide-y divide-border text-sm">
                {ready.sources.map((s) => (
                  <li key={s.id} className="py-1.5"><strong>{s.label}</strong>: {s.state === "read" ? `${s.count} event${s.count === 1 ? "" : "s"}` : s.state === "unreadable" ? `could not be read (${s.reason})` : s.state === "withheld" ? "not shown to this account" : s.state === "excluded" ? "Excluded by filter" : `${s.count} event${s.count === 1 ? "" : "s"}, but older records were already trimmed`}
                    <span className="block text-xs text-subtle">Kept: {s.retention}</span></li>
                ))}
              </ul>
            </Panel>
          )}
        </>
      )}
    </div>
  );
}
