import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { briefingFixture, composeBriefing, staleAfterMs, type BriefingItem } from "./agents/briefing.ts";
import { companionStatus, companionSys, companionWork } from "./characters/companion-view.ts";
import type { OfficeTask } from "./characters/office-state.ts";
import { createMissionHost } from "./host/router.ts";
import { briefingClosing, briefingText, ozoBriefingInput, type BriefingRecords } from "./ozo/updates.ts";
import { buildBriefing as buildSysBriefing } from "./sys/briefing.ts";
import type { Evaluation } from "./sys/engine.ts";
import { RULES } from "./sys/rules.ts";
import { briefing as tabletBriefing } from "./tablet/briefing.ts";
import type { TabletFeed } from "./tablet/feed.ts";
import { buildBriefing, renderBriefing, type BriefingFacts } from "./workflows/briefing.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const read = (path: string) => readFileSync(join(root, path), "utf8");
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
const between = (src: string, start: string, end: string) => {
  const from = src.indexOf(start);
  const to = src.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, `${start} … ${end}`);
  return src.slice(from, to);
};

const NOW = Date.UTC(2026, 11, 8, 7, 30);
const H = 3_600_000;
const none: BriefingRecords = { jobs: null, hops: null, approvals: null, reviews: null, incidents: null, services: null };
const item = (over: Partial<BriefingItem> & Pick<BriefingItem, "id" | "origin" | "at">): BriefingItem => ({
  title: "Recorded item", detail: "Taken from a stored row.", source: "Approvals", ...over,
});

describe("briefings report recorded data, and label stale and demo lines", () => {
  it("a morning briefing names only the records it was given", () => {
    const at = NOW - 2 * H;
    const connected = ozoBriefingInput({
      ...none,
      jobs: [{ executionId: "job-1", chatId: "chat-1", toolLabel: "Codex", project: "Recorded project", outcome: "finished", at }],
    }, NOW);
    for (const items of Object.values(connected)) assert.ok(items!.every((i) => i.origin === "evidence"));
    const text = briefingText(composeBriefing(connected, NOW), { since: null, zone: "Europe/London" });
    assert.match(text, /Recorded project: 1 job finished/);
    assert.match(text, /Codex at \d\d:\d\d/);
    assert.doesNotMatch(text, /demo/i);
    assert.match(text, /Every line comes from a recorded job, proposal, incident or service report\. Nothing is estimated\./);
    assert.equal(text.includes("Invented project"), false);

    const empty = briefingText(composeBriefing(ozoBriefingInput({ ...none, jobs: [] }, NOW), NOW), { since: null, zone: "Europe/London" });
    assert.match(empty, /Nothing recorded/);
    assert.match(empty, /Not connected, so not reported:/);
    assert.doesNotMatch(empty, /all clear|secure|healthy/i);

    const missing = briefingText(composeBriefing(ozoBriefingInput(none, NOW), NOW), { since: null, zone: "Europe/London" });
    assert.match(missing, /No source is connected, so there is nothing to report/);
    assert.equal(missing.includes("Nothing recorded."), false);
  });

  it("a line older than 36 hours is labelled stale and is not counted as current", () => {
    const fresh = item({ id: "now", origin: "evidence", at: NOW - H, title: "Fresh decision" });
    const old = item({ id: "old", origin: "evidence", at: NOW - staleAfterMs - H, title: "Stale decision" });
    const briefing = composeBriefing({ decisions: [fresh, old] }, NOW);
    const section = briefing.sections.find((s) => s.id === "decisions")!;
    assert.deepEqual(section.current.map((i) => i.id), ["now"]);
    assert.deepEqual(section.stale.map((i) => i.id), ["old"]);
    const text = briefingText(briefing, { since: null, zone: "Europe/London" });
    assert.match(text, /^- Fresh decision\. /m);
    assert.match(text, /Older than 36 hours, not counted: Stale decision\./);
    assert.doesNotMatch(text, /demo/i);
    const markdown = renderBriefing(briefing, "rdh");
    assert.match(markdown, /\[stale, not counted\] Stale decision/);
    assert.doesNotMatch(markdown, /demo/i);
  });

  it("counts only current evidence in a mixed headline and owner total", () => {
    const real = item({ id: "decision", origin: "evidence", at: NOW, severity: "attention" });
    const demo = item({ id: "example", origin: "fixture", at: NOW, severity: "urgent", due: NOW - H });
    const mixed = composeBriefing({
      decisions: [demo, real, { ...real, id: "old", at: NOW - 80 * H }],
      deadlines: [{ ...real, id: "due", severity: "info", due: NOW - H }],
      failedAutomations: [{ ...demo, id: "failure" }],
      completed: [{ ...real, id: "done" }],
    }, NOW);
    assert.equal(mixed.ownerAttention, 2);
    assert.match(mixed.headline, /^1 decision\(s\) for you, 0 failed automation\(s\), 0 infrastructure problem\(s\), 0 opportunity\(ies\)/);
    assert.equal(mixed.sections.find(s => s.id === "decisions")!.current.length, 2);
  });
  it("a demonstration item is labelled demo even when its source text looks like a record", () => {
    const planted = composeBriefing({
      decisions: [item({ id: "fake", origin: "fixture", at: NOW - H, title: "Looks recorded", source: "Approvals", severity: "urgent" })],
      failedAutomations: [item({ id: "old-fake", origin: "fixture", at: NOW - 80 * H, title: "Old demonstration", source: "Automation history" })],
    }, NOW);
    assert.equal(planted.ownerAttention, 0);
    const text = briefingText(planted, { since: null, zone: "Europe/London" });
    assert.match(text, /Demo, not a record: Looks recorded/);
    assert.match(text, /Older than 36 hours, not counted, demo, not a record: Old demonstration/);
    assert.match(text, /This briefing includes demonstration lines\. A demo line is not a recorded job/);
    assert.equal(text.includes("Every line comes from a recorded"), false);
    assert.equal(briefingClosing(planted).includes("demo"), true);

    const markdown = renderBriefing(planted, "rdh");
    assert.match(markdown, /\[demo, not a record\] \[urgent\] Looks recorded/);
    assert.match(markdown, /\[stale, not counted\] \[demo, not a record\] Old demonstration/);
    assert.match(markdown, /Demonstration items are labelled demo and are not records/);

    const fixture = composeBriefing(briefingFixture(NOW), NOW);
    assert.match(fixture.headline, /0 decision\(s\) for you, 0 failed automation\(s\), 0 infrastructure problem\(s\), 0 opportunity\(ies\)/);
    const shown = renderBriefing(fixture, "rdh");
    assert.equal(shown.includes(fixture.headline), true);
    assert.match(shown, /\[demo, not a record\]/);
    assert.match(shown, /\[stale, not counted\] \[demo, not a record\]/);
  });

  it("the record builders assign evidence, and a missing business source stays unavailable", () => {
    const morning = code(between(read("src/lib/mission/ozo/updates.ts"), "export function ozoBriefingInput", "export const ozoSectionTitles"));
    const business = code(between(read("src/lib/mission/workflows/briefing.ts"), "export function briefingInput", "const demoTag"));
    for (const body of [morning, business]) {
      assert.match(body, /origin: "evidence"/);
      assert.equal(body.includes('origin: "fixture"'), false);
    }
    const facts: BriefingFacts = { now: NOW, feeds: {}, completedRuns: [], pendingApprovals: [], runsAwaitingReview: [], topActions: [], prospectActions: [], incidentsOpen: [] };
    const empty = buildBriefing(facts);
    assert.equal(empty.sections.find((s) => s.id === "infrastructure")!.state, "unavailable");
    assert.match(renderBriefing(empty, "rdh"), /unknown \(not clear\)/);
    assert.doesNotMatch(renderBriefing(empty, "rdh"), /demo/i);
  });
});

describe("briefing builders do not trigger actions", () => {
  const builders = [
    "src/lib/mission/agents/briefing.ts",
    "src/lib/mission/ozo/updates.ts",
    "src/lib/mission/workflows/briefing.ts",
    "src/lib/mission/sys/briefing.ts",
    "src/lib/mission/tablet/briefing.ts",
    "src/lib/mission/tablet/feed.ts",
    "src/lib/mission/characters/companion-view.ts",
  ];
  const calls = /\b(fetch|writeFile|writeFileSync|appendFile|spawn|execFile|enqueue|notify)\s*\(/;

  it("the pure builders do not fetch, write, spawn or notify", () => {
    for (const path of builders) {
      const src = code(read(path));
      assert.doesNotMatch(src, calls, path);
      assert.doesNotMatch(src, /from ["'][^"']*automation/, path);
      assert.doesNotMatch(src, /from ["']node:(child_process|http|net)/, path);
    }
    const gather = code(read("src/lib/mission/host/tablet-feed-host.ts"));
    assert.doesNotMatch(gather, calls);
    const screen = read("src/components/mission/ozo-briefing.tsx");
    assert.match(screen, /briefingClosing\(latest\.briefing\)/);
    assert.match(screen, /currentBriefingLead\(i\.origin\)/);
    assert.match(screen, /staleBriefingLead\(i\.origin\)/);
    assert.equal(screen.includes("Every line comes from a recorded"), false);
  });

  it("the morning briefing host stores the text and posts one ready notice", () => {
    const generate = between(read("src/lib/mission/host/ozo-updates.ts"), "function generate", "function maybeBriefing");
    assert.match(generate, /ozoBriefingInput\(/);
    assert.match(generate, /briefingText\(/);
    assert.match(generate, /Your morning briefing is ready/);
    assert.doesNotMatch(generate, /\b(fetch|dispatch|enqueue|approve|writeFile|spawn)\s*\(/);
  });

  it("Sys's briefing repeats the incidents and gaps it was given, and the store notifies afterwards", () => {
    const rule = RULES.find((r) => r.id === "defender.detection");
    assert.ok(rule);
    const evaluation: Evaluation = {
      at: NOW, ruleset: "test", findings: [], scopes: [], overflow: [],
      outcomes: [{ ruleId: rule.id, status: "not_collected", note: "Windows security has not been collected." }],
    };
    const recorded = buildSysBriefing(NOW, [{
      id: "si-recorded", title: "Recorded listening port", severity: "high", classification: "unusual_activity",
      state: "open", firstSeen: NOW - H, lastSeen: NOW, resolvedAt: null,
    }], evaluation, null);
    assert.deepEqual(recorded.newIncidents.map((i) => i.title), ["Recorded listening port"]);
    assert.equal(JSON.stringify(recorded).includes("Invented outage"), false);
    assert.ok(recorded.gaps.some((g) => g.ruleId === "defender.detection" && g.note === "Windows security has not been collected."));
    assert.doesNotMatch(JSON.stringify(recorded), /secure|healthy|all clear/i);
    const quiet = buildSysBriefing(NOW, [], evaluation, null);
    assert.match(quiet.headline, /not a clean bill of health/);

    const store = read("src/lib/mission/host/sys-store.ts");
    const save = between(store, "function saveBriefing", "function snapshot");
    assert.match(save, /buildBriefing\(/);
    assert.doesNotMatch(save, /automate\(|\.notify\(/);
    const run = between(store, "function run()", "function summaries");
    assert.match(run, /saveBriefing\(/);
    assert.match(run, /automate\(/);
    assert.doesNotMatch(code(read("src/lib/mission/sys/briefing.ts")), /worthNotifying|INVESTIGATION_OPS/);
  });
});

describe("device views keep to their scopes", () => {
  it("the tablet briefing says a silent machine's readings are not current", () => {
    const items = tabletBriefing({
      workstation: { id: "workstation", name: "Workstation", status: "stale", statusText: "old", lastHeartbeatAt: NOW - 40 * 60_000, intervalSec: 30, readings: [], history: [] },
      lenovo: { id: "lenovo", name: "Lenovo", status: "not_connected", statusText: "absent", lastHeartbeatAt: null, intervalSec: null, readings: [], history: [] },
      security: { current: false, headline: "No security reading is stored", facts: [] },
      services: { total: 0, summary: {}, items: [] },
      energy: { configured: false, current: false, reason: "Energy is not configured" },
      approvalsPending: 0,
      activity: [],
    } as unknown as Omit<TabletFeed, "briefing">);
    const text = items.map((i) => i.text).join("\n");
    assert.match(text, /Workstation has not reported recently, so I am not showing its readings as current/);
    assert.match(text, /I cannot say anything about Defender or the firewall/);
    assert.match(text, /I have no current readings, so I cannot say how things are/);
    assert.doesNotMatch(text, /secure|healthy|all clear/i);
    assert.match(read("src/lib/mission/tablet/feed.ts"), /not shown as current/);
  });

  it("the companion drops task ids, office reasons and incident text", () => {
    const status = companionStatus({
      id: "ozo", presence: "live", state: "build", reason: "Working: SECRET-TASK-TITLE", place: "station",
      taskId: "t-secret-id", partner: null, oneShot: { state: "celebrate", key: "k-secret", reason: "SECRET one shot" },
      counts: { running: 1, waiting: 0, queued: 0 },
    });
    assert.equal(status?.taskId, null);
    assert.equal(status?.reason, "Working on a coding task.");
    assert.equal(status?.oneShot?.reason, "Finished a task.");
    assert.equal(JSON.stringify(status).includes("SECRET"), false);

    const task = (over: Partial<OfficeTask>): OfficeTask => ({
      id: "t-secret-id", agentId: "agent-1", title: "Recorded task title", kind: "coding", state: "running",
      providerId: "worker-chatgpt", modelId: "openai/plan", createdAt: NOW, startedAt: NOW, finishedAt: null, ...over,
    });
    const shown = companionWork({ tasks: [task({})] }, { project: () => "Recorded project", lines: () => [{ at: NOW, line: "worker log line" }] });
    assert.equal(shown.length, 1);
    assert.equal(shown[0]!.title, "Recorded task title");
    assert.equal(JSON.stringify(shown).includes("t-secret-id"), false);
    const hidden = companionWork({ tasks: [task({ providerId: "fixture", modelId: "fixture-model", title: "FIXTURE-ONLY-TITLE" })] }, { project: () => "nope", lines: () => [] });
    assert.deepEqual(hidden, []);
    const sys = companionSys({ openIncidents: 2, highestSeverity: "high", confirmedThreat: true, title: "SECRET INCIDENT TEXT" } as { openIncidents: number; highestSeverity: string; confirmedThreat: boolean });
    assert.deepEqual(sys, { openIncidents: 2, highestSeverity: "high", confirmedThreat: true });
  });

  it("a tablet viewer, a viewer device and an interactive companion each stay on their own route", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "briefings-devices-"));
    const OPERATOR = { email: "operator@localhost", password: "briefings-devices-operator-pw" };
    const TABLET = { email: "tablet.viewer@localhost", password: "briefings-devices-tablet-pw" };
    const PLAIN = { email: "plain.viewer@localhost", password: "briefings-devices-plain-pw" };
    const host = createMissionHost({
      dataDir, operatorEmail: OPERATOR.email, operatorPassword: OPERATOR.password, previewSession: false,
      sessionMs: 3_600_000, now: () => NOW, tabletViewers: new Set([TABLET.email]), agentsLive: true, agentsWorkerLive: true,
    });
    const raw = (path: string, method = "GET", headers: Record<string, string> = {}, body?: unknown) =>
      host.handle(new Request(`http://127.0.0.1${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }));
    try {
      const login = async (who: typeof OPERATOR) => (await raw("/api/v1/auth/login", "POST", { "x-mc-request": "1" }, who)).headers.get("set-cookie")!.split(";")[0]!;
      const opCookie = await login(OPERATOR);
      const op = { "x-mc-request": "1", "sec-fetch-site": "same-origin", cookie: opCookie };
      assert.equal((await raw("/api/v1/admin/viewers", "POST", op, TABLET)).status, 200);
      assert.equal((await raw("/api/v1/admin/viewers", "POST", op, PLAIN)).status, 200);
      const tabletCookie = await login(TABLET);
      const plainCookie = await login(PLAIN);
      const as = (cookie: string) => ({ "x-mc-request": "1", "sec-fetch-site": "same-origin", cookie });

      assert.equal((await raw("/api/v1/tablet/feed")).status, 401);
      assert.equal((await raw("/api/v1/tablet/feed", "GET", as(tabletCookie))).status, 200);
      assert.equal((await raw("/api/v1/tablet/feed", "GET", as(opCookie))).status, 200);
      const refused = await raw("/api/v1/tablet/feed", "GET", as(plainCookie));
      assert.equal(refused.status, 403);
      assert.deepEqual(await refused.json(), { error: "forbidden" });
      const wrongMethod = await raw("/api/v1/tablet/feed", "POST", as(tabletCookie), {});
      assert.equal(wrongMethod.status, 405);
      assert.equal(wrongMethod.headers.get("allow"), "GET");
      assert.equal((await raw("/api/v1/office/state", "GET", as(tabletCookie))).status, 404);
      assert.equal((await raw("/api/v1/viewer-devices", "GET", as(tabletCookie))).status, 404);
      assert.equal((await raw("/api/v1/office/state", "GET", as(opCookie))).status, 200);

      const made = await raw("/api/v1/viewer-devices", "POST", op, { name: "Desktop companion" });
      assert.equal(made.status, 201);
      const { token } = (await made.json()) as { token: string };
      const device = { authorization: `Bearer ${token}` };
      const companion = await raw("/api/v1/office/companion", "GET", device);
      assert.equal(companion.status, 200);
      const body = await companion.text();
      assert.equal(body.includes("taskProjects"), false);
      const feed = JSON.parse(body) as { statuses: { taskId: unknown; reason: string }[]; approvalsPending: number };
      assert.equal(typeof feed.approvalsPending, "number");
      assert.ok(feed.statuses.every((s) => s.taskId === null));
      assert.equal((await raw("/api/v1/tablet/feed", "GET", device)).status, 401);
      assert.equal((await raw("/api/v1/office/state", "GET", device)).status, 404);
      assert.equal((await raw("/api/v1/companion/session", "GET", { ...device, "x-mc-request": "1" })).status, 401);
      const posted = await raw("/api/v1/office/companion", "POST", { ...device, "x-mc-request": "1" }, {});
      assert.equal(posted.status, 405);
      assert.deepEqual(await posted.json(), { error: "method_not_allowed" });
      assert.equal((await raw("/api/v1/office/companion", "GET", as(opCookie))).status, 401, "a session cookie is not a viewer device");

      const interactive = await raw("/api/v1/companion-credentials", "POST", op, { name: "Desk PC", expiresInDays: 30 });
      assert.equal(interactive.status, 201, await interactive.clone().text());
      const interactiveToken = ((await interactive.json()) as { token: string }).token;
      const acting = { authorization: `Bearer ${interactiveToken}`, "x-mc-request": "1" };
      assert.equal((await raw("/api/v1/companion/session", "GET", acting)).status, 200);
      assert.equal((await raw("/api/v1/office/companion", "GET", acting)).status, 401);
      assert.equal((await raw("/api/v1/tablet/feed", "GET", acting)).status, 401);
    } finally {
      host.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
