import { Link } from "@tanstack/react-router";
import { Trash2 } from "lucide-react";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Dialog } from "@/components/ui/dialog";
import { usePlatformSession } from "@/lib/mission/platform/client";
import type { TabletFeed } from "@/lib/mission/tablet/feed";
import type { Tone } from "@/lib/mission/tablet/format";
import { aisWorking, anythingWrong, computers, electricity, needsYou, type GlanceTile } from "@/lib/mission/tablet/glance";
import { pixelShift } from "@/lib/mission/tablet/modes";
import { localDay, makeRenewal, parseRenewals, REPEAT_LABELS, REPEATS, RENEWALS_KEY, upcoming, whenText, whenTone, type Renewal, type Repeat } from "@/lib/mission/tablet/renewals";
import { characterName } from "./command-sprites";

const toneText: Record<Tone, string> = { ok: "text-ok", warn: "text-warn", bad: "text-bad", muted: "text-fg" };

function Tile({ id, title, tone = "muted", action, children }: { id: string; title: string; tone?: Tone; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="cc-glance-tile" data-glance={id} data-tone={tone} aria-labelledby={`glance-${id}`}>
      <header><h2 id={`glance-${id}`}>{title}</h2>{action}</header>
      {children}
    </section>
  );
}
function Fact({ id, title, tile, action }: { id: string; title: string; tile: GlanceTile; action?: ReactNode }) {
  return (
    <Tile id={id} title={title} tone={tile.tone} action={action}>
      <p className={`cc-glance-big ${toneText[tile.tone]}`} data-words={tile.big.length > 6 ? "yes" : "no"}>{tile.big}{tile.unit ? <small>{tile.unit}</small> : null}</p>
      <p className="cc-glance-small">{tile.small}</p>
    </Tile>
  );
}

/** The walk-in screen: six things, big enough to read from the doorway. Looking only; nothing here changes Mission Control. */
export function Glance({ feed, now }: { feed: TabletFeed | null; now: number }) {
  const tablet = usePlatformSession().tablet === true; // view only: it cannot open the approvals page
  const [items, setItems] = useState<Renewal[]>([]);
  const [saved, setSaved] = useState(true);
  const [editing, setEditing] = useState(false);
  useEffect(() => { try { setItems(parseRenewals(window.localStorage.getItem(RENEWALS_KEY))); } catch { /* storage may be blocked */ } }, []);
  const store = (next: Renewal[]) => { setItems(next); try { window.localStorage.setItem(RENEWALS_KEY, JSON.stringify(next)); setSaved(true); } catch { setSaved(false); } };
  const date = new Date(now);
  const coming = upcoming(items, localDay(date));
  const shift = pixelShift(now, 60_000, 3);
  return (
    <main className="cc-glance" style={{ transform: `translate(${shift.x}px, ${shift.y}px)` }}>
      <div className="cc-glance-when">
        <p className="cc-glance-clock">{date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</p>
        <p className="cc-glance-date">{date.toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" })}</p>
      </div>
      <div className="cc-glance-grid">
        <Fact id="electricity" title="Electricity" tile={electricity(feed)} />
        <Tile id="coming-up" title="Coming up" tone={coming[0] ? whenTone(coming[0].days) : "muted"} action={<button type="button" className="cc-more" onClick={() => setEditing(true)}>{items.length ? "Edit" : "Add"}</button>}>
          {coming.length ? (
            <ul className="cc-glance-list">{coming.slice(0, 3).map((r) => (<li key={r.id}><span>{r.name}</span><b className={toneText[whenTone(r.days)]}>{whenText(r.days)}</b></li>))}</ul>
          ) : <p className="cc-glance-small">No renewals added yet. Tap Add.</p>}
          {coming.length > 3 ? <p className="cc-glance-small">and {coming.length - 3} more</p> : null}
        </Tile>
        <Fact id="needs-ok" title="Needs my OK" tile={needsYou(feed)} action={feed?.approvalsPending && !tablet ? <Link to="/approvals" className="cc-more cc-glance-open">Open</Link> : undefined} />
        <Fact id="wrong" title="Anything wrong" tile={anythingWrong(feed)} />
        <Tile id="computers" title="Computers">
          <ul className="cc-glance-list">{computers(feed).map((c) => (<li key={c.id} className="cc-glance-pc"><span>{c.name}</span><b className={toneText[c.tone]}>{c.status}</b><em>{c.facts}</em></li>))}</ul>
        </Tile>
        <Fact id="ais" title="AIs" tile={aisWorking(feed, (id) => characterName(id as Parameters<typeof characterName>[0]))} />
      </div>
      <RenewalEditor open={editing} onClose={() => setEditing(false)} items={items} onChange={store} saved={saved} today={localDay(date)} />
    </main>
  );
}

function RenewalEditor({ open, onClose, items, onChange, saved, today }: { open: boolean; onClose: () => void; items: Renewal[]; onChange: (next: Renewal[]) => void; saved: boolean; today: string }) {
  const [name, setName] = useState("");
  const [date, setDate] = useState("");
  const [repeat, setRepeat] = useState<Repeat>("yearly");
  const [problem, setProblem] = useState("");
  const add = (e: FormEvent) => {
    e.preventDefault();
    const item = makeRenewal(name, date, repeat, `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`);
    if (!item) { setProblem("Give it a name and a date."); return; }
    if (items.length >= 40) { setProblem("That's the most this list holds. Remove one first."); return; }
    onChange([...items, item]);
    setName(""); setDate(""); setProblem("");
  };
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }} title="Coming up" className="cc-dialog">
      <form onSubmit={add} className="cc-glance-form">
        <label>What<input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} placeholder="Car insurance" /></label>
        <label>Date<input type="date" value={date} min="2000-01-01" max="2100-12-31" onChange={(e) => setDate(e.target.value)} /></label>
        <label>Repeats<select value={repeat} onChange={(e) => setRepeat(e.target.value as Repeat)}>{REPEATS.map((r) => <option key={r} value={r}>{REPEAT_LABELS[r]}</option>)}</select></label>
        <button type="submit" className="cc-link">Add</button>
      </form>
      {problem ? <p role="alert" className="mt-2 text-sm text-bad">{problem}</p> : null}
      {!saved ? <p role="alert" className="mt-2 text-sm text-bad">This browser would not save the list, so it will be gone after a reload.</p> : null}
      <ul className="cc-glance-edit">
        {upcoming(items, today).map((r) => (
          <li key={r.id}><span>{r.name}<small>{new Date(`${r.next}T12:00:00`).toLocaleDateString([], { day: "numeric", month: "long", year: "numeric" })} · {REPEAT_LABELS[r.repeat]}</small></span>
            <button type="button" className="cc-icon" aria-label={`Remove ${r.name}`} onClick={() => onChange(items.filter((x) => x.id !== r.id))}><Trash2 className="size-5" /></button></li>
        ))}
      </ul>
      <p className="mt-3 text-sm text-muted">Saved on this tablet only. Other devices won't show it, and clearing this browser's data removes it.</p>
    </Dialog>
  );
}
