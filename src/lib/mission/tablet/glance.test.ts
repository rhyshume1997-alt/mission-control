import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { TabletFeed } from "./feed.ts";
import { aisWorking, anythingWrong, computers, electricity, needsYou } from "./glance.ts";
import { sysItems } from "./briefing.ts";
import { daysBetween, makeRenewal, nextDate, parseRenewals, upcoming, whenText, whenTone } from "./renewals.ts";

const energy = (over: object = {}) => ({ state: "connected", label: "Connected", configured: true, current: true, readAt: 1, reason: "Connected.", readings: [], estimateTodayPence: null, ...over });
const sensor = (id: string, value: number | null, ok = true) => ({ id, label: id, value, unit: null, ok, updatedAt: 1, liveAt: 1, reasonCode: null, reason: null });
const machine = (status = "current") => ({ id: "workstation", name: "PC", status, statusText: "", lastHeartbeatAt: 1, intervalSec: 30, readings: [], history: [] });
const feed = (over: object = {}) => ({ energy: energy(), approvalsPending: 0, briefing: [], security: { current: true }, services: { total: 3 }, workstation: machine(), lenovo: machine(), activity: [{ id: "ozo", activity: "idle" }], ...over }) as unknown as TabletFeed;
const item = (severity: string, card = "services", id = card) => ({ id, severity, card, text: `${id} text` });

describe("glance tiles are honest", () => {
  it("with no feed nothing shows a number, a zero or good news", () => {
    for (const t of [electricity(null), needsYou(null), anythingWrong(null), aisWorking(null, String)]) { assert.equal(t.big, "—"); assert.equal(t.tone, "muted"); }
    for (const c of computers(null)) assert.equal(c.status, "—");
    assert.equal(needsYou(feed({ approvalsPending: null })).big, "—");
  });
  it("electricity: not set up, power now, today only, and no stale number", () => {
    assert.equal(electricity(feed({ energy: energy({ configured: false }) })).big, "Not set up");
    const now = electricity(feed({ energy: energy({ readings: [sensor("usage-power", 1240), sensor("usage-energy", 8.42)], estimateTodayPence: 231 }) }));
    assert.deepEqual([now.big, now.unit, now.small], ["1.2", "kW", "Right now. Today: about £2.31, 8.4 kWh"]);
    assert.deepEqual([electricity(feed({ energy: energy({ readings: [sensor("usage-power", 320)] }) })).big, electricity(feed({ energy: energy({ readings: [sensor("usage-power", 320)] }) })).unit], ["320", "W"]);
    const today = electricity(feed({ energy: energy({ readings: [sensor("usage-energy", 8.42)] }) }));
    assert.deepEqual([today.big, today.unit, today.small], ["8.4", "kWh", "Used today"]);
    assert.equal(electricity(feed({ energy: energy({ readings: [sensor("usage-power", null, false)] }) })).big, "—");
  });
  it("anything wrong: problems first, gaps named, approvals and energy left to their own tiles", () => {
    assert.equal(anythingWrong(feed({ briefing: [item("notice"), item("attention", "lenovo")] })).big, "1 problem");
    assert.equal(anythingWrong(feed({ briefing: [item("notice")] })).tone, "warn");
    assert.equal(anythingWrong(feed({ briefing: [item("attention", "general", "headline"), item("notice", "general", "approvals"), item("notice", "energy")] })).big, "Nothing flagged");
    const gap = anythingWrong(feed({ security: { current: false } }));
    assert.deepEqual([gap.big, gap.small, gap.tone], ["Nothing flagged", "Can't see: security", "muted"]);
    assert.equal(anythingWrong(feed({ security: { current: false }, services: { total: 0 }, workstation: machine("stale"), lenovo: machine("offline") })).big, "—");
  });
  it("a silent computer is 'not reporting', never 'on'; only running work counts as working", () => {
    assert.deepEqual(computers(feed({ workstation: machine("offline") })).map((c) => c.status), ["Not reporting", "On"]);
    const ais = aisWorking(feed({ activity: [{ id: "claude", activity: "working" }, { id: "gemini", activity: "waiting" }, { id: "qwen", activity: "idle" }] }), String);
    assert.deepEqual([ais.big, ais.small], ["1 working", "claude. gemini waiting for an OK or a review"]);
    assert.equal(aisWorking(feed(), String).big, "None working");
    assert.equal(aisWorking(feed({ activity: [{ id: "claude", activity: "offline" }] }), String).big, "—");
  });
});

describe("renewals", () => {
  it("finds the next date: once, monthly on the 31st, over new year, and a leap day", () => {
    assert.equal(nextDate({ date: "2026-12-01", repeat: "none" }, "2026-12-23"), "2026-12-01");
    assert.equal(nextDate({ date: "2026-01-31", repeat: "monthly" }, "2027-02-01"), "2027-02-28");
    assert.equal(nextDate({ date: "2026-01-05", repeat: "monthly" }, "2026-12-23"), "2027-01-05");
    assert.equal(nextDate({ date: "2025-12-23", repeat: "yearly" }, "2026-12-23"), "2026-12-23");
    assert.equal(nextDate({ date: "2025-03-01", repeat: "yearly" }, "2026-12-23"), "2027-03-01");
    assert.equal(nextDate({ date: "2024-02-29", repeat: "yearly" }, "2025-01-01"), "2025-02-28");
    assert.equal(nextDate({ date: "2028-03-01", repeat: "monthly" }, "2026-12-23"), "2028-03-01");
  });
  it("counts days across a clock change, sorts soonest first and words it plainly", () => {
    assert.equal(daysBetween("2026-03-28", "2026-03-30"), 2);
    const list = upcoming([makeRenewal("Later", "2027-02-01", "none", "a")!, makeRenewal("Passed", "2026-12-20", "none", "b")!, makeRenewal("Soon", "2026-12-24", "none", "c")!], "2026-12-23");
    assert.deepEqual(list.map((r) => [r.name, whenText(r.days), whenTone(r.days)]), [["Passed", "3 days ago", "bad"], ["Soon", "Tomorrow", "warn"], ["Later", "40 days", "muted"]]);
    assert.equal(whenText(0), "Today");
  });
  it("refuses bad entries, and one bad saved entry never loses the rest", () => {
    assert.equal(makeRenewal(" ", "2026-12-24", "none", "a"), null);
    assert.equal(makeRenewal("x", "2026-02-30", "none", "a"), null);
    for (const junk of [null, "", "{", "{}", "7"]) assert.deepEqual(parseRenewals(junk), []);
    const good = { id: "a", name: "Car insurance", date: "2027-01-04", repeat: "yearly" };
    assert.deepEqual(parseRenewals(JSON.stringify([null, { ...good, id: "b", repeat: "weekly" }, good, good])), [good]);
  });
});

describe("Sys's findings on the tablet", () => {
  it("shows each finding once as its rule's fixed title, serious ones as problems", () => {
    const items = sysItems(["tailnet.unfamiliar_device", "tailnet.unfamiliar_device", "agents.permission_refused"]);
    assert.deepEqual(items.map((i) => [i.id, i.severity]), [["sys:tailnet.unfamiliar_device", "attention"], ["sys:agents.permission_refused", "notice"]]);
    assert.equal(anythingWrong(feed({ briefing: items })).small, "A device on the tailnet is not on the approved list. Open Security to see it.");
  });
  it("leaves out low findings, stopped monitoring, services with their own line and unknown ids", () => {
    assert.deepEqual(sysItems(["windows.service_installed", "collector.silent", "source.kuma_unavailable", "kuma.service_down", "<b>made up</b>"]), []);
  });
});
