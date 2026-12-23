import type { TabletFeed } from "./feed.ts";
import { show, type Tone } from "./format.ts";

/**
 * What the Glance screen says, in as few words as possible: one big line and one small line per tile. Pure. It follows
 * the feed's honesty rules: no current reading means a dash and why, never an old number, a zero or "all fine".
 */
export type GlanceTile = { big: string; unit?: string; small: string; tone: Tone };
const DASH = "—";
const blind = (small: string): GlanceTile => ({ big: DASH, small, tone: "muted" });
const pounds = (pence: number) => `£${(pence / 100).toFixed(2)}`;

export function electricity(feed: TabletFeed | null): GlanceTile {
  if (!feed) return blind("No current reading");
  const e = feed.energy;
  if (!e.configured) return { big: "Not set up", small: "Needs the smart meter reader", tone: "muted" };
  const value = (id: string) => { const r = e.readings.find((x) => x.id === id); return r?.ok && typeof r.value === "number" ? r.value : null; };
  const [watts, kwh, pence] = [value("usage-power"), value("usage-energy"), e.estimateTodayPence];
  const used = kwh === null ? null : `${kwh.toFixed(1)} kWh`;
  const cost = pence === null ? null : `about ${pounds(pence)}`;
  if (watts !== null) {
    const kw = Math.abs(watts) >= 1000;
    const today = [cost, used].filter(Boolean).join(", ");
    return { big: kw ? (watts / 1000).toFixed(1) : String(Math.round(watts)), unit: kw ? "kW" : "W", small: today ? `Right now. Today: ${today}` : "Right now", tone: "ok" };
  }
  if (used !== null) return { big: kwh!.toFixed(1), unit: "kWh", small: cost ? `Used today, ${cost}` : "Used today", tone: "ok" };
  return blind(e.reason === "Working." || e.reason === "Connected." ? "No current reading" : e.reason);
}

export function needsYou(feed: TabletFeed | null): GlanceTile {
  if (!feed || feed.approvalsPending === null) return blind("Can't tell right now");
  const n = feed.approvalsPending;
  return n ? { big: String(n), small: "waiting for your OK", tone: "warn" } : { big: "0", small: "Nothing waiting", tone: "ok" };
}

/** Problems only. Approvals and energy have their own tiles, so they are not counted twice. Gaps are named, never hidden. */
export function anythingWrong(feed: TabletFeed | null): GlanceTile {
  if (!feed) return blind("Can't tell right now");
  const items = feed.briefing.filter((i) => i.id !== "headline" && i.id !== "approvals" && i.card !== "energy");
  const bad = items.filter((i) => i.severity === "attention");
  const look = items.filter((i) => i.severity === "notice");
  const unseen = [feed.security.current ? null : "security", feed.services.total ? null : "services", feed.workstation.status === "current" ? null : "PC", feed.lenovo.status === "current" ? null : "homelab"].filter((x): x is string => x !== null);
  if (bad.length) return { big: bad.length === 1 ? "1 problem" : `${bad.length} problems`, small: bad[0]!.text, tone: "bad" };
  if (look.length) return { big: `${look.length} to check`, small: look[0]!.text, tone: "warn" };
  if (unseen.length === 4) return blind("Can't see anything right now");
  return { big: "Nothing flagged", small: unseen.length ? `Can't see: ${unseen.join(", ")}` : "Security, services, PC and homelab", tone: unseen.length ? "muted" : "ok" };
}

export type ComputerRow = { id: "workstation" | "lenovo"; name: string; status: string; tone: Tone; facts: string };
export function computers(feed: TabletFeed | null): ComputerRow[] {
  return (["workstation", "lenovo"] as const).map((id) => {
    const m = feed?.[id];
    const name = id === "workstation" ? "PC" : "Homelab";
    if (!m) return { id, name, status: DASH, tone: "muted", facts: "No current reading" };
    if (m.status !== "current") return { id, name, status: m.status === "not_connected" ? "Not connected" : "Not reporting", tone: "muted", facts: m.status === "not_connected" ? "Not set up" : "Off, asleep or out of touch" };
    const pick = (key: string, label: string) => { const s = show(m.readings.find((r) => r.key === key)); return s.current ? { text: `${label} ${s.text}${s.unit}`, tone: s.tone } : null; };
    const shown = (id === "workstation" ? [pick("cpu.util", "CPU"), pick("gpu.util", "GPU"), pick("gpu.temp", "GPU")] : [pick("cpu.util", "CPU"), pick("mem.util", "Memory")]).filter((x) => x !== null);
    const tone: Tone = shown.some((s) => s.tone === "bad") ? "bad" : shown.some((s) => s.tone === "warn") ? "warn" : "ok";
    return { id, name, status: "On", tone, facts: shown.map((s) => s.text).join(" · ") || "No readings" };
  });
}

/** Only real running tasks count as working. Idle and queued AIs are never shown as busy. */
export function aisWorking(feed: TabletFeed | null, nameOf: (id: string) => string): GlanceTile {
  if (!feed || feed.activity.every((a) => a.activity === "offline")) return blind("Can't tell right now");
  const names = (kind: "working" | "waiting") => feed.activity.filter((a) => a.activity === kind).map((a) => nameOf(a.id));
  const [working, waiting] = [names("working"), names("waiting")];
  const wait = waiting.length ? `${waiting.join(", ")} waiting for an OK or a review` : "";
  if (!working.length) return { big: "None working", small: wait || "All idle", tone: "muted" };
  return { big: `${working.length} working`, small: [working.join(", "), wait].filter(Boolean).join(". "), tone: "ok" };
}
