// FIXTURES, NOT LIVE DATA: every monitoring view below is written by hand in the shape sysMonitoring() returns.
import assert from "node:assert/strict";
import { test } from "node:test";
import { MONITOR_STATES, type Monitor, type MonitorState, type SysMonitoringView } from "../sys/monitoring.ts";
import { feedIsCurrent, initialFeed, reduceFeed, type FeedState } from "./feed.ts";
import type { OfficeSnapshot } from "../characters/office-state.ts";
import { BACKOFF_MAX_MS, POLL_MS, STALE_AFTER_MS, backoffDelay, connectionStatus, isFresh } from "./backoff.ts";
import { dimState, inDimHours, wakeUntil } from "./dimming.ts";
import { choose, nextPanel, startRotation, tick, touched, type RotationConfig } from "./rotation.ts";
import { containerStatus, monitoringHeadline, monitoringUnreachable, pendingApprovals, serviceTiles } from "./services.ts";
import { defaultKioskSettings, loadKioskSettings, sanitiseKioskSettings, saveKioskSettings, KIOSK_STORAGE_KEY } from "./settings.ts";
import { activityRows, approvalSummary, completedSummary, conversationSummary, desktopSummary, lenovoSummary, missionSummary, securitySummary, type KioskSnapshot } from "./panels.ts";
import { wakeLockSupport, wakeText } from "./wake-lock.ts";

const T0 = Date.UTC(2026, 11, 7, 9, 0, 0);
const at = (h: number, m: number) => new Date(2026, 11, 7, h, m, 0);

// ---- rotation ----
const cfg: RotationConfig = { rotate: true, rotateSeconds: 30, panels: ["office", "monitoring", "services"], pauseAfterTouchSeconds: 60 };

test("rotation moves to the next enabled panel after the interval and wraps", () => {
  let s = startRotation(cfg.panels, T0);
  assert.equal(tick(s, T0 + 29_999, cfg).panel, "office");
  s = tick(s, T0 + 30_000, cfg);
  assert.equal(s.panel, "monitoring");
  s = tick(s, T0 + 60_000, cfg);
  assert.equal(s.panel, "services");
  s = tick(s, T0 + 90_000, cfg);
  assert.equal(s.panel, "office");
});

test("rotation only uses the chosen panels, and a single panel never rotates", () => {
  const two = { ...cfg, panels: ["office", "services"] as RotationConfig["panels"] };
  assert.equal(nextPanel(two.panels, "office"), "services");
  assert.equal(nextPanel(two.panels, "services"), "office");
  assert.equal(nextPanel(two.panels, "monitoring"), "office");
  const one = { ...cfg, panels: ["monitoring"] as RotationConfig["panels"] };
  const s = startRotation(one.panels, T0);
  assert.equal(tick(s, T0 + 999_000, one).panel, "monitoring");
});

test("a panel that is switched off is replaced at the next tick", () => {
  const s = { panel: "monitoring" as const, shownAt: T0, pausedUntil: 0 };
  assert.equal(tick(s, T0 + 1, { ...cfg, panels: ["office", "services"] }).panel, "office");
});

test("a touch pauses rotation for the configured time, then it carries on", () => {
  let s = startRotation(cfg.panels, T0);
  s = touched(s, T0 + 25_000, cfg);
  assert.equal(tick(s, T0 + 80_000, cfg).panel, "office", "still paused 55 s after the touch");
  assert.equal(tick(s, T0 + 85_000, cfg).panel, "monitoring", "resumes 60 s after the touch");
});

test("choosing a panel shows it and pauses rotation; rotation off never advances", () => {
  const s = choose(startRotation(cfg.panels, T0), "services", T0 + 5_000, cfg);
  assert.equal(s.panel, "services");
  assert.equal(tick(s, T0 + 40_000, cfg).panel, "services");
  assert.equal(tick(startRotation(cfg.panels, T0), T0 + 500_000, { ...cfg, rotate: false }).panel, "office");
});

// ---- dimming ----
const night = { dimEnabled: true, dimStart: "22:00", dimEnd: "07:00" };

test("dim hours cross midnight and include the start but not the end", () => {
  assert.equal(inDimHours(at(21, 59), night), false);
  assert.equal(inDimHours(at(22, 0), night), true);
  assert.equal(inDimHours(at(23, 59), night), true);
  assert.equal(inDimHours(at(0, 0), night), true);
  assert.equal(inDimHours(at(6, 59), night), true);
  assert.equal(inDimHours(at(7, 0), night), false);
  assert.equal(inDimHours(at(12, 0), night), false);
});

test("dim hours within one day, disabled, and start equal to end", () => {
  const day = { dimEnabled: true, dimStart: "13:00", dimEnd: "14:30" };
  assert.equal(inDimHours(at(13, 0), day), true);
  assert.equal(inDimHours(at(14, 29), day), true);
  assert.equal(inDimHours(at(14, 30), day), false);
  assert.equal(inDimHours(at(3, 0), { ...night, dimEnabled: false }), false);
  assert.equal(inDimHours(at(3, 0), { dimEnabled: true, dimStart: "08:00", dimEnd: "08:00" }), false, "equal times mean no window");
});

test("a touch wakes the screen briefly, only inside dim hours, then the schedule resumes", () => {
  const now = at(23, 0);
  const until = wakeUntil(now.getTime(), 20);
  assert.equal(dimState(now, night, 0).dimmed, true);
  assert.equal(dimState(new Date(now.getTime() + 19_000), night, until).dimmed, false);
  assert.equal(dimState(new Date(now.getTime() + 20_000), night, until).dimmed, true);
  assert.equal(dimState(at(12, 0), night, until).dimmed, false);
  assert.equal(dimState(at(12, 0), night, until).scheduled, false);
});

// ---- reconnection ----
test("backoff doubles from 2 s to a 60 s ceiling and polls normally when healthy", () => {
  assert.equal(backoffDelay(0), POLL_MS);
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 50].map(backoffDelay), [2000, 4000, 8000, 16000, 32000, 60000, 60000, 60000]);
  assert.equal(backoffDelay(1000), BACKOFF_MAX_MS);
});

const base = { online: true, signedOut: false, failures: 0, current: false, lastOkAt: null as number | null, nextTryAt: null as number | null, now: T0 };

test("connection status: connecting, live, retrying with a countdown, offline and signed out", () => {
  assert.equal(connectionStatus(base).phase, "connecting");
  const live = connectionStatus({ ...base, current: true, lastOkAt: T0 - 1000 });
  assert.equal(live.phase, "live");
  assert.equal(live.tone, "ok");
  const retry = connectionStatus({ ...base, failures: 3, lastOkAt: T0 - 60_000, nextTryAt: T0 + 7_200 });
  assert.equal(retry.phase, "retrying");
  assert.equal(retry.retryInSeconds, 8);
  assert.match(retry.text, /Next try in 8 s \(attempt 4\)/);
  assert.match(connectionStatus({ ...base, failures: 1, nextTryAt: T0 }).text, /Trying now/);
  const off = connectionStatus({ ...base, online: false, failures: 2, lastOkAt: T0 - 5000 });
  assert.equal(off.phase, "offline");
  assert.equal(off.retryInSeconds, null);
  const out = connectionStatus({ ...base, signedOut: true });
  assert.equal(out.phase, "signed-out");
  assert.match(out.text, /Sign in/);
});

test("freshness: a reading older than 30 s is not current", () => {
  assert.equal(isFresh(null, T0), false);
  assert.equal(isFresh(T0 - STALE_AFTER_MS, T0), true);
  assert.equal(isFresh(T0 - STALE_AFTER_MS - 1, T0), false);
});

// ---- transitions from a healthy reading to failure (the reducer behind the mounted hook) ----
const snap = { at: T0, approvals: [{ id: "a", taskId: "t", state: "pending" }], monitoring: null } as unknown as OfficeSnapshot;
const healthy = (): FeedState => reduceFeed(initialFeed(), { type: "ok", snapshot: snap, at: T0 });

test("a healthy reading is current, and stops being current at once on a failed poll, 401/404 or going offline", () => {
  const h = healthy();
  assert.equal(feedIsCurrent(h, T0 + 1000), true);
  assert.equal(feedIsCurrent(reduceFeed(h, { type: "failed", failures: 1, nextTryAt: T0 + 3000, online: true }), T0 + 1000), false);
  assert.equal(feedIsCurrent(reduceFeed(h, { type: "signed-out", nextTryAt: T0 + 30_000 }), T0 + 1000), false);
  assert.equal(feedIsCurrent(reduceFeed(h, { type: "offline" }), T0 + 1000), false);
});

test("after a failure the status never says Connected next to a monitoring figure", () => {
  const offline = reduceFeed(healthy(), { type: "offline" });
  const s = connectionStatus({ ...offline, current: feedIsCurrent(offline, T0 + 1000), now: T0 + 1000 });
  assert.equal(s.phase, "offline");
  const u = serviceTiles(monitoringUnreachable(), s.phase);
  assert.equal(tile(u, "uptime-kuma").state, "Unavailable");
  assert.equal(pendingApprovals(feedIsCurrent(offline, T0 + 1000) ? offline.snapshot : null), null);
});

test("the online event does not mark Connected or restore the old reading; only a successful poll does", () => {
  let st = reduceFeed(healthy(), { type: "offline" });
  st = reduceFeed(st, { type: "online" });
  assert.equal(feedIsCurrent(st, T0 + 2000), false);
  const status = connectionStatus({ ...st, current: feedIsCurrent(st, T0 + 2000), now: T0 + 2000 });
  assert.equal(status.phase, "retrying");
  assert.match(status.text, /Reconnecting/);
  st = reduceFeed(st, { type: "ok", snapshot: snap, at: T0 + 3000 });
  assert.equal(connectionStatus({ ...st, current: feedIsCurrent(st, T0 + 3000), now: T0 + 3000 }).phase, "live");
});

test("a suspended tab that resumes long after its last success is not Connected", () => {
  const h = healthy();
  const later = T0 + 10 * 60_000;
  assert.equal(feedIsCurrent(h, later), false);
  assert.notEqual(connectionStatus({ ...h, current: feedIsCurrent(h, later), now: later }).phase, "live");
});

test("once a 401 is seen, addresses stay locked through later failures until a poll succeeds", () => {
  let st = reduceFeed(healthy(), { type: "signed-out", nextTryAt: T0 + 30_000 });
  assert.equal(st.authLost, true);
  st = reduceFeed(st, { type: "failed", failures: 1, nextTryAt: T0 + 2000, online: true });
  assert.equal(st.signedOut, false);
  assert.equal(st.authLost, true, "a timeout or 503 does not clear it");
  st = reduceFeed(reduceFeed(st, { type: "offline" }), { type: "online" });
  assert.equal(st.authLost, true);
  assert.equal(reduceFeed(st, { type: "ok", snapshot: snap, at: T0 + 5000 }).authLost, false);
});

// ---- service-state mapping ----
const mon = (name: string, state: MonitorState, id: number | null = 1): Monitor => ({ id, name, state, lastBeatAt: T0, lastOnlineAt: state === "online" ? T0 : null, uptime24: 1 });
function view(monitors: Monitor[], patch: Partial<SysMonitoringView> = {}): SysMonitoringView {
  const counts = Object.fromEntries(MONITOR_STATES.map((s) => [s, monitors.filter((m) => m.state === s).length])) as SysMonitoringView["counts"];
  const all = monitors.length > 0 && monitors.every((m) => m.state === "online");
  return { source: "uptime-kuma", status: "current", presence: "available", reason: all ? `All ${monitors.length} services online.` : "Watching.", statusPage: "homelab", lastReportAt: T0, lastSuccessfulAt: T0, counts, monitors, truncated: false, ...patch };
}
const tile = (tiles: ReturnType<typeof serviceTiles>, id: string) => tiles.find((t) => t.id === id)!;

test("Jellyfin takes its real state from Kuma when it is on the status page", () => {
  const t = serviceTiles(view([mon("Jellyfin", "offline")]), "live");
  assert.equal(tile(t, "jellyfin").state, "Offline");
  assert.equal(tile(t, "jellyfin").tone, "bad");
  assert.equal(tile(serviceTiles(view([mon("Jellyfin", "online")]), "live"), "jellyfin").state, "Online");
});

test("Jellyfin is paused / not monitored when absent from a current status page, unknown when monitoring is down", () => {
  const t = serviceTiles(view([mon("Mission Control", "online")]), "live");
  assert.equal(tile(t, "jellyfin").state, "Paused / not monitored");
  assert.equal(tile(t, "jellyfin").tone, "muted");
  const down = serviceTiles(view([], { status: "unavailable", presence: "disconnected", counts: null, reason: "Monitoring unavailable: no report." }), "live");
  assert.equal(tile(down, "jellyfin").state, "Unknown");
  assert.equal(tile(serviceTiles(null, "live"), "jellyfin").state, "Unknown");
});

test("n8n is not known without Kuma or a container list, and links only when it is really there", () => {
  const none = serviceTiles(view([mon("Jellyfin", "online")]), "live");
  assert.equal(tile(none, "n8n").state, "Not known");
  assert.equal(tile(none, "n8n").href, null);
  const some = serviceTiles(view([mon("n8n", "online")]), "live");
  assert.equal(tile(some, "n8n").state, "Online");
  assert.equal(tile(some, "n8n").href, "https://homelab.tail2152e0.ts.net:5443");
});

// ---- the Lenovo's container list ----
const box = (docker: { name: string; status: string; health?: string | null }[] | null, link: "online" | "disconnected" | "never" = "online") =>
  ({ link, docker: docker === null ? null : docker.map((c) => ({ health: null, ...c })) });

test("container status text maps to a state; anything not up is stopped", () => {
  assert.deepEqual(containerStatus("Up 3 hours (healthy)", null), { state: "Healthy", tone: "ok" });
  assert.deepEqual(containerStatus("Up 2 minutes", null), { state: "Running", tone: "ok" });
  assert.deepEqual(containerStatus("Up 10 seconds (health: starting)", null), { state: "Starting", tone: "warn" });
  assert.deepEqual(containerStatus("Up 1 hour (unhealthy)", null), { state: "Unhealthy", tone: "bad" });
  assert.deepEqual(containerStatus("Up 4 days (Paused)", null), { state: "Paused", tone: "muted" });
  assert.deepEqual(containerStatus("Restarting (1) 5 seconds ago", null), { state: "Restarting", tone: "bad" });
  assert.deepEqual(containerStatus("Exited (137) 2 hours ago", null), { state: "Stopped", tone: "bad" });
  assert.deepEqual(containerStatus("Up 5 hours", "unhealthy"), { state: "Unhealthy", tone: "bad" });
});

test("a service Kuma does not watch takes its state from the Lenovo's containers, worst container first", () => {
  const v = view([mon("Mission Control", "online")]);
  const t = serviceTiles(v, "live", box([{ name: "umami-app", status: "Up 2 hours" }, { name: "umami-db", status: "Up 2 hours (unhealthy)" }, { name: "searxng", status: "Up 1 hour (healthy)" }]));
  assert.equal(tile(t, "umami").state, "Unhealthy");
  assert.equal(tile(t, "umami").tone, "bad");
  assert.match(tile(t, "umami").detail, /umami-db: unhealthy/);
  assert.equal(tile(t, "searxng").state, "Healthy");
  assert.equal(tile(t, "stirling-pdf").state, "Not running");
  assert.equal(tile(t, "stirling-pdf").tone, "muted");
});

test("only a service's own app container counts: a healthy database or a look-alike name does not", () => {
  const v = view([mon("Mission Control", "online")]);
  const t = serviceTiles(v, "live", box([
    { name: "umami-db", status: "Up 2 hours (healthy)" },
    { name: "old-jellyfin-backup", status: "Up 2 hours" },
    { name: "my-n8n-test", status: "Up 2 hours" },
    { name: "jellyfin-jellyfin-1x", status: "Up 2 hours" },
  ]));
  assert.equal(tile(t, "umami").state, "Not running");
  assert.equal(tile(t, "jellyfin").state, "Not running");
  assert.equal(tile(t, "n8n").state, "Not running");
  const noDb = serviceTiles(v, "live", box([{ name: "umami-app", status: "Up 2 hours (healthy)" }, { name: "jellyfin-jellyfin-1", status: "Up 1 hour" }, { name: "uptime-kuma-uptime-kuma-1", status: "Up 1 hour" }]));
  assert.equal(tile(noDb, "umami").state, "Incomplete");
  assert.match(tile(noDb, "umami").detail, /umami-db: not running/);
  assert.equal(tile(noDb, "jellyfin").state, "Running");
});

test("Kuma's status page wins over the container list", () => {
  const t = serviceTiles(view([mon("Jellyfin", "offline")]), "live", box([{ name: "jellyfin", status: "Up 3 hours" }]));
  assert.equal(tile(t, "jellyfin").state, "Offline");
});

test("the container list is ignored when the Lenovo's collector is not online or Docker was not read", () => {
  const v = view([mon("Mission Control", "online")]);
  for (const reading of [box([{ name: "umami", status: "Up 2 hours" }], "disconnected"), box([{ name: "umami", status: "Up 2 hours" }], "never"), box(null)]) {
    assert.equal(tile(serviceTiles(v, "live", reading), "umami").state, "Not on the status page");
  }
  assert.equal(tile(serviceTiles(null, "live", box([{ name: "umami", status: "Up 2 hours" }], "disconnected")), "umami").state, "Unknown");
});

test("n8n links once its container is running, not when it is missing", () => {
  const v = view([mon("Mission Control", "online")]);
  const up = serviceTiles(v, "live", box([{ name: "n8n-n8n-1", status: "Up 1 hour" }]));
  assert.equal(tile(up, "n8n").state, "Running");
  assert.equal(tile(up, "n8n").href, "https://homelab.tail2152e0.ts.net:5443");
  const gone = serviceTiles(v, "live", box([]));
  assert.equal(tile(gone, "n8n").state, "Not running");
  assert.equal(tile(gone, "n8n").href, null);
});

test("tile links use the agreed addresses; Mission Control follows the connection phase", () => {
  const t = serviceTiles(view([mon("Mission Control", "online")]), "retrying");
  assert.equal(tile(t, "uptime-kuma").href, "https://homelab.tail2152e0.ts.net:3443");
  assert.equal(tile(t, "jellyfin").href, "https://homelab.tail2152e0.ts.net:8920");
  assert.equal(tile(t, "mission-control").state, "Not answering");
  assert.equal(tile(serviceTiles(null, "live"), "mission-control").state, "Online");
  assert.equal(tile(serviceTiles(null, "signed-out"), "mission-control").state, "Signed out");
});

test("Uptime Kuma is Online only on a current reading, never when monitoring is down or not connected", () => {
  assert.equal(tile(serviceTiles(view([mon("Mission Control", "online")]), "live"), "uptime-kuma").state, "Online");
  assert.equal(tile(serviceTiles(null, "live"), "uptime-kuma").state, "Not connected");
  const down = view([], { status: "unavailable", presence: "disconnected", counts: null, reason: "Monitoring unavailable: no report." });
  assert.equal(tile(serviceTiles(down, "live"), "uptime-kuma").state, "Unavailable");
});

test("monitoring headline and pending approvals count", () => {
  assert.equal(monitoringHeadline(null).text, "Monitoring not connected");
  assert.equal(monitoringHeadline(view([mon("a", "online")])).text, "All online");
  assert.equal(monitoringHeadline(view([mon("a", "online"), mon("b", "offline", 2)])).text, "1 offline");
  assert.equal(monitoringHeadline(view([mon("a", "online"), mon("b", "pending", 2)])).tone, "warn");
  assert.equal(monitoringHeadline(view([], { status: "unavailable", counts: null })).text, "Monitoring unavailable");
  assert.equal(pendingApprovals(null), null);
  assert.equal(pendingApprovals({ approvals: [{ state: "pending" }, { state: "granted" }, { state: "pending" }] }), 2);
});

test("while Mission Control is unreachable nothing is shown as healthy", () => {
  const t = serviceTiles(monitoringUnreachable(), "retrying");
  assert.equal(tile(t, "uptime-kuma").state, "Unavailable");
  assert.equal(tile(t, "jellyfin").state, "Unknown");
  assert.equal(monitoringHeadline(monitoringUnreachable()).text, "Monitoring unavailable");
});

// ---- settings and wake lock ----
test("settings: defaults, sanitising, and per-device storage round trip with no secrets", () => {
  assert.deepEqual(sanitiseKioskSettings(null), defaultKioskSettings());
  const s = sanitiseKioskSettings({ rotateSeconds: 1, pauseAfterTouchSeconds: 99999, panels: ["services", "bogus"], dimStart: "25:00", dimEnd: "06:30", dimLevel: "pitch", wakeTouchSeconds: 30, extra: "secret" });
  assert.equal(s.rotateSeconds, 10);
  assert.equal(s.pauseAfterTouchSeconds, 600);
  assert.deepEqual(s.panels, ["services"]);
  assert.equal(s.dimStart, "22:00");
  assert.equal(s.dimEnd, "06:30");
  assert.equal(s.dimLevel, "medium");
  assert.equal("extra" in s, false);
  assert.deepEqual(sanitiseKioskSettings({ panels: [] }).panels, defaultKioskSettings().panels, "never an empty panel list");
  const store = new Map<string, string>();
  const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
  assert.equal(saveKioskSettings(storage, { ...defaultKioskSettings(), rotateSeconds: 45 }), true);
  assert.equal(loadKioskSettings(storage).rotateSeconds, 45);
  assert.deepEqual([...store.keys()], [KIOSK_STORAGE_KEY]);
  store.set(KIOSK_STORAGE_KEY, "{not json");
  assert.deepEqual(loadKioskSettings(storage), defaultKioskSettings());
  assert.deepEqual(loadKioskSettings(null), defaultKioskSettings());
});

test("wake lock support: unsupported, not secure, usable, and the words shown", () => {
  assert.deepEqual(wakeLockSupport({ hasApi: false, secureContext: true }), { usable: false, reason: "unsupported" });
  assert.deepEqual(wakeLockSupport({ hasApi: true, secureContext: false }), { usable: false, reason: "insecure" });
  assert.deepEqual(wakeLockSupport({ hasApi: true, secureContext: true }), { usable: true, reason: "ok" });
  assert.match(wakeText("insecure"), /HTTPS/);
  assert.match(wakeText("unsupported"), /screen timeout/);
});

// ---- panels: counts and kinds only, nothing private, desktop-off handling ----
const priv = ["private", "brief", "text", String(T0)].join("-");
const ksnap = {
  at: T0, ozo: null, localModels: [], inferenceBusy: false, capabilities: [], workers: [],
  tasks: [{ id: "t1", agentId: "a", title: priv, kind: "k", state: "running", providerId: "p", modelId: "m", createdAt: T0, startedAt: T0, finishedAt: null }, { id: "t2", agentId: "a", title: priv, kind: "k", state: "queued", providerId: "p", modelId: "m", createdAt: T0, startedAt: null, finishedAt: null }],
  runs: [{ id: "r1", taskId: "t0", providerId: "p", modelId: "m", locality: "local", finishedAt: T0 - 1000, outcome: "succeeded", tokens: 1, apiUsdMicro: 0 }, { id: "r2", taskId: "t0", providerId: "p", modelId: "m", locality: "cloud", finishedAt: T0 - 2 * 86_400_000, outcome: "failed", tokens: 1, apiUsdMicro: 0 }],
  reviews: [{ id: "v", state: "in_progress" }],
  approvals: [{ id: "a1", taskId: "t1", state: "pending", kind: "send_message" }, { id: "a2", taskId: "t1", state: "pending", kind: "Free text: " + priv }, { id: "a3", taskId: "t1", state: "granted", kind: "send_message" }, { id: "a4", taskId: "t1", state: "pending", kind: "send_message" }],
  kiosk: { conversations: { total: 12, activeLast24h: 3 }, missions: { queued: 1, executing: 2, blocked: 0, failedLast24h: 0, completedLast24h: 4 } },
} as unknown as KioskSnapshot;

test("approvals show count and kind only; a kind that is not a plain identifier becomes 'other'", () => {
  const a = approvalSummary(ksnap)!;
  assert.equal(a.total, 3);
  assert.deepEqual(a.kinds.map((k) => [k.label, k.count]), [["send message", 2], ["other", 1]]);
  assert.equal(JSON.stringify(a).includes(priv), false);
  assert.equal(approvalSummary(null), null);
});

test("missions, completed work and conversations are counts; no title or text appears anywhere", () => {
  const all = JSON.stringify([missionSummary(ksnap), completedSummary(ksnap, T0), conversationSummary(ksnap), approvalSummary(ksnap), activityRows([])]);
  assert.equal(all.includes(priv), false);
  assert.deepEqual(missionSummary(ksnap)!.server, { queued: 1, executing: 2, blocked: 0, failedLast24h: 0, completedLast24h: 4 });
  assert.equal(missionSummary(ksnap)!.runningTasks, 1);
  const c = completedSummary(ksnap, T0)!;
  assert.deepEqual([c.last24h, c.succeeded, c.local, c.cloud], [1, 1, 1, 0]);
  assert.deepEqual(conversationSummary(ksnap), { known: true, total: 12, activeLast24h: 3 });
  assert.deepEqual(conversationSummary({ ...ksnap, kiosk: null }), { known: false, total: null, activeLast24h: null });
});

test("security shows enumerated facts and counts, 'desktop offline' and 'not connected' otherwise", () => {
  assert.equal(securitySummary(null, null).state, "not_connected");
  const down = { source: "windows-security", device: "d", status: "unavailable", presence: "disconnected", reason: priv, lastReportAt: null, lastSuccessfulAt: null, reading: null, attention: [], notRead: [] } as never;
  const s = securitySummary(down, null);
  assert.equal(s.state, "desktop_offline");
  assert.match(s.headline, /Desktop offline/);
  assert.equal(JSON.stringify(s).includes(priv), false, "the reason text is not passed through");
  const reading = { observedAt: T0, intervalSec: 60, windowHours: 24, state: "ok", reason: null, truncated: false, events: [], counts: { counted: 4, partial: 0, disabled: 0, needsAdmin: 0, unavailable: 0, seen: 4 },
    defender: { state: "ok", antivirusEnabled: true, signaturesOutOfDate: false }, products: null, firewall: { state: "ok", profiles: [{ name: "domain", enabled: true }, { name: "private", enabled: true }, { name: "public", enabled: false }] } };
  const up = { ...(down as object), status: "current", presence: "available", reading, attention: [priv], notRead: [] } as never;
  const cur = securitySummary(up, null);
  assert.equal(cur.state, "current");
  assert.equal(JSON.stringify(cur).includes(priv), false, "attention text is counted, not shown");
  assert.ok(cur.facts.some((f) => f.label === "Needs a look" && f.value === "1"));
  assert.ok(cur.facts.some((f) => f.label === "Firewall profiles on" && f.value === "2 of 3"));
});

test("with the desktop off, the desktop panel says so and the Lenovo still reports", () => {
  assert.equal(desktopSummary([], undefined).text, "Desktop not connected");
  const seenButDown = { link: "disconnected", payload: null } as never;
  const d = desktopSummary([], seenButDown);
  assert.deepEqual([d.state, d.text, d.gpuPercent], ["offline", "Desktop offline", null]);
  const lenovo = { link: "online", payload: { cpu: { percent: 12 }, memory: { usedBytes: 4e9, totalBytes: 16e9 }, storage: [{ mount: "/", usedBytes: 50, totalBytes: 100 }], network: { rxBytesPerSec: 125_000, txBytesPerSec: null }, gpu: null } } as never;
  const l = lenovoSummary(lenovo);
  assert.deepEqual([l.state, l.cpuPercent, l.ramUsedGb, l.diskPercent, l.rxMbps, l.txMbps], ["online", 12, 4, 50, 1, null]);
  assert.equal(lenovoSummary(undefined).state, "never");
  assert.equal(lenovoSummary({ link: "disconnected", payload: null } as never).text, "Lenovo not answering");
});

test("service tiles for the other homelab services have no invented links", () => {
  const t = serviceTiles(view([mon("AdGuard Home", "online"), mon("Mission Control", "online")]), "live");
  assert.equal(tile(t, "adguard").state, "Online");
  assert.equal(tile(t, "umami").state, "Not on the status page");
  assert.ok(["adguard", "umami", "searxng", "stirling-pdf"].every((id) => tile(t, id).href === null));
});
