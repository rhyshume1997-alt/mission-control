import { Link } from "@tanstack/react-router";
import { usePlatformSession } from "@/lib/mission/platform/client";
import type { ReactNode } from "react";
import { Dialog } from "@/components/ui/dialog";
import type { BriefingItem } from "@/lib/mission/tablet/briefing";
import type { EnergyView, MachineView, ReadingView, SecurityView, TabletFeed } from "@/lib/mission/tablet/feed";
import { show, type Tone } from "@/lib/mission/tablet/format";
import { STATE_LABELS, type IntegrationState } from "@/lib/mission/integrations/status";
import { Sparkline } from "./sparkline";

const toneText: Record<Tone, string> = { ok: "text-ok", warn: "text-warn", bad: "text-bad", muted: "text-fg" };
const sevDot: Record<BriefingItem["severity"], string> = { attention: "bg-bad", notice: "bg-warn", missing: "bg-subtle", info: "bg-ok" };
const stateDot: Record<IntegrationState, string> = { operational: "bg-ok", connected: "bg-ok", unverified: "bg-warn", degraded: "bg-bad", not_configured: "bg-subtle" };

/** A card that opens its detail when pressed. The card is the touch target; the readings stay readable inside it. */
export function Card({ id, title, status, tone = "muted", onOpen, children }: { id: string; title: string; status?: string; tone?: Tone; onOpen?: () => void; children: ReactNode }) {
  return (
    <section data-cc-card={id} className="cc-card" aria-labelledby={`cc-${id}`}>
      <header className="cc-card-head">
        <h2 id={`cc-${id}`} className="cc-card-title">{title}</h2>
        {status ? <span className={`cc-chip ${toneText[tone]}`}>{status}</span> : null}
        {onOpen ? <button type="button" className="cc-more" onClick={onOpen} aria-label={`Open ${title} details`}>Details</button> : null}
      </header>
      <div className="cc-card-body">{children}</div>
    </section>
  );
}

function Tile({ reading, label }: { reading: ReadingView | undefined; label?: string }) {
  const s = show(reading);
  return (
    <div className="cc-tile" data-current={s.current ? "yes" : "no"}>
      <p className="cc-tile-label">{label ?? reading?.label ?? "Not reported"}</p>
      <p className={`cc-tile-value ${toneText[s.tone]}`}>{s.text}<span className="cc-tile-unit">{s.unit}</span></p>
      <p className="cc-tile-note">{s.note ?? " "}</p>
    </div>
  );
}

const by = (m: MachineView | null, key: string) => m?.readings.find((r) => r.key === key);
const MACHINE_TONE: Record<MachineView["status"], Tone> = { current: "ok", stale: "warn", offline: "bad", not_connected: "muted" };
const MACHINE_CHIP: Record<MachineView["status"], string> = { current: "Reporting", stale: "Old readings", offline: "Not reporting", not_connected: "Not connected" };

export function WorkstationCard({ m, onOpen }: { m: MachineView | null; onOpen: () => void }) {
  const resolve = by(m, "app.resolve");
  const game = by(m, "app.game");
  return (
    <Card id="workstation" title="Workstation" status={m ? MACHINE_CHIP[m.status] : "No data"} tone={m ? MACHINE_TONE[m.status] : "muted"} onOpen={onOpen}>
      <div className="cc-tiles">
        <Tile reading={by(m, "cpu.util")} label="CPU use" />
        <Tile reading={by(m, "gpu.util")} label="GPU use" />
        <Tile reading={by(m, "mem.util")} label="Memory use" />
        <Tile reading={by(m, "cpu.temp")} label="CPU temperature" />
        <Tile reading={by(m, "gpu.temp")} label="GPU temperature" />
        <Tile reading={by(m, "gpu.vram_util")} label="GPU memory" />
      </div>
      <p className="cc-foot">Resolve: <b>{show(resolve).current ? show(resolve).text : "unknown"}</b> · Game: <b>{show(game).current ? show(game).text : "unknown"}</b></p>
    </Card>
  );
}

export function LenovoCard({ m, onOpen }: { m: MachineView | null; onOpen: () => void }) {
  const disk = m?.readings.find((r) => r.key.startsWith("disk.used."));
  const un = by(m, "docker.unhealthy");
  return (
    <Card id="lenovo" title="Lenovo" status={m ? MACHINE_CHIP[m.status] : "No data"} tone={m ? MACHINE_TONE[m.status] : "muted"} onOpen={onOpen}>
      <div className="cc-tiles">
        <Tile reading={by(m, "cpu.util")} label="CPU use" />
        <Tile reading={by(m, "mem.util")} label="Memory use" />
        <Tile reading={disk} label={disk ? disk.label : "Disk used"} />
        <Tile reading={by(m, "docker.running")} label="Containers running" />
        <Tile reading={by(m, "sys.uptime")} label="Uptime" />
        <Tile reading={by(m, "net.rx")} label="Network in" />
      </div>
      <p className="cc-foot">Unhealthy containers: <b>{show(un).current ? show(un).text : "unknown"}</b></p>
    </Card>
  );
}

export function BriefingCard({ items, onOpen }: { items: BriefingItem[]; onOpen: () => void }) {
  const [head, ...rest] = items;
  return (
    <Card id="briefing" title="Ozo's briefing" status={head ? { attention: "Needs attention", notice: "Worth a look", missing: "Gaps", info: "Clear" }[head.severity] : "No data"} tone={head?.severity === "attention" ? "bad" : head?.severity === "notice" ? "warn" : "muted"} onOpen={onOpen}>
      <p className="cc-lead">{head?.text ?? "I have no feed from Mission Control, so I cannot brief you."}</p>
      <ul className="cc-list">
        {rest.slice(0, 3).map((i) => (<li key={i.id}><span className={`cc-dot ${sevDot[i.severity]}`} aria-hidden="true" /><span>{i.text}</span></li>))}
      </ul>
    </Card>
  );
}

export function SecurityCard({ s, onOpen }: { s: SecurityView | null; onOpen: () => void }) {
  const facts = s?.state === "current" ? s.facts : [];
  return (
    <Card id="security" title="Security and network" status={s ? (s.current ? s.headline : "No reading") : "No data"} tone={!s || !s.current ? "muted" : s.headline === "Nothing flagged" ? "ok" : s.headline === "Needs attention" ? "bad" : "warn"} onOpen={onOpen}>
      {s && !s.current ? <p className="cc-lead">{s.headline}. I cannot say whether the desktop is protected.</p> : null}
      <ul className="cc-rows">
        {facts.slice(0, 5).map((f) => (<li key={f.label}><span>{f.label}</span><b className={toneText[f.tone === "ok" ? "ok" : f.tone === "bad" ? "bad" : f.tone === "warn" ? "warn" : "muted"]}>{f.value}</b></li>))}
        <li><span>VPN</span><b>{s?.vpn.value ?? "not reported"}</b></li>
      </ul>
    </Card>
  );
}

export function ServicesCard({ f, onOpen }: { f: TabletFeed["services"] | null; onOpen: () => void }) {
  const order: IntegrationState[] = ["operational", "connected", "unverified", "degraded", "not_configured"];
  return (
    <Card id="services" title="Services" status={f ? (f.summary.degraded ? `${f.summary.degraded} degraded` : f.total ? "None failing" : "None set up") : "No data"} tone={!f ? "muted" : f.summary.degraded ? "bad" : "muted"} onOpen={onOpen}>
      <div className="cc-states">
        {order.map((st) => (<p key={st} className="cc-state"><span className={`cc-dot ${stateDot[st]}`} aria-hidden="true" /><b>{f?.summary[st] ?? "—"}</b><span>{STATE_LABELS[st].replace(" or unavailable", "").replace("Configured but unverified", "Unverified")}</span></p>))}
      </div>
      <ul className="cc-rows">
        {(f?.items ?? []).filter((i) => i.state !== "not_configured").slice(0, 3).map((i) => (<li key={i.id}><span>{i.name}</span><b className={i.state === "degraded" ? "text-bad" : ""}>{i.state === "degraded" ? "Degraded" : STATE_LABELS[i.state].split(" ")[0]}</b></li>))}
      </ul>
    </Card>
  );
}

export function EnergyCard({ e, onOpen }: { e: EnergyView | null; onOpen: () => void }) {
  const configured = e?.configured;
  return (
    <Card id="energy" title="Energy" status={e ? e.label : "No data"} tone={!e || !configured ? "muted" : e.current ? "ok" : "warn"} onOpen={onOpen}>
      {!e || !configured ? <p className="cc-lead">{e?.reason ?? "No feed."}</p> : (
        <ul className="cc-rows">
          {e.readings.slice(0, 4).map((r) => (<li key={r.id}><span>{r.label}</span><b className={r.ok ? "" : "text-muted"}>{r.ok && r.value !== null ? `${typeof r.value === "boolean" ? (r.value ? "Yes" : "No") : r.value}${r.unit ? ` ${r.unit}` : ""}` : "—"}</b></li>))}
          {e.estimateTodayPence !== null ? <li><span>Estimated today (your tariff)</span><b>£{(e.estimateTodayPence / 100).toFixed(2)}</b></li> : null}
        </ul>
      )}
    </Card>
  );
}

function ReadingTable({ readings }: { readings: ReadingView[] }) {
  return (
    <table className="cc-table">
      <thead><tr><th scope="col">Reading</th><th scope="col">Now</th><th scope="col">Source</th><th scope="col">Measured</th></tr></thead>
      <tbody>
        {readings.map((r) => {
          const s = show(r);
          return (
            <tr key={r.key}>
              <th scope="row">{r.label}</th>
              <td className={toneText[s.tone]}><b>{s.text}{s.unit ? ` ${s.unit}` : ""}</b>{s.note ? <span className="cc-table-note"> {s.note}</span> : null}{!s.current && r.reason ? <span className="cc-table-note"> {r.reason}</span> : null}{r.level === "no_threshold" && s.current ? <span className="cc-table-note"> No limit set</span> : null}</td>
              <td>{r.sourceLabel}</td>
              <td>{r.measuredAt ? new Date(r.measuredAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "—"}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

export function MachineDetail({ m, onClose }: { m: MachineView | null; onClose: () => void }) {
  return (
    <Dialog open={m !== null} onOpenChange={(open) => { if (!open) onClose(); }} title={m ? `${m.name}: readings and history` : ""} className="cc-dialog">
      {m ? (
        <div>
          <p className="text-sm text-muted">{m.statusText} History is the last three hours of what the host holds; empty stretches are gaps, not zero.</p>
          {m.history.length ? (
            <div className="cc-spark-grid">
              {m.history.map((h) => (<figure key={h.key} className="cc-spark"><figcaption>{h.label}</figcaption><Sparkline series={h} /></figure>))}
            </div>
          ) : <p className="mt-3 text-sm">No history yet: nothing live has been measured in the last three hours.</p>}
          <ReadingTable readings={m.readings} />
        </div>
      ) : null}
    </Dialog>
  );
}

export function OzoDialog({ items, open, onClose }: { items: BriefingItem[]; open: boolean; onClose: () => void }) {
  const tablet = usePlatformSession().tablet === true;
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }} title="Ozo's briefing" className="cc-dialog">
      <ul className="cc-brief">
        {items.map((i, n) => (<li key={i.id} className={n === 0 ? "cc-brief-head" : ""}><span className={`cc-dot ${sevDot[i.severity]}`} aria-hidden="true" /><span>{i.text}</span></li>))}
      </ul>
      <p className="mt-3 text-sm text-muted">Built only from the readings on this screen. It says what it cannot see. This tablet can look but cannot approve or change anything: to ask Ozo something or act on an approval, open the assistant and sign in as normal.</p>
      {tablet ? null : <Link to="/assistant" className="cc-link">Open the assistant</Link>}
    </Dialog>
  );
}

export function StatusDetail({ title, open, onClose, children }: { title: string; open: boolean; onClose: () => void; children: ReactNode }) {
  return <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }} title={title} className="cc-dialog">{children}</Dialog>;
}
