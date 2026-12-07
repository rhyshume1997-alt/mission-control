import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { createMissionHost } from "./router.ts";
import { monthlyReportHtml } from "../growth/report.ts";
import { checkSubject, researchBrief } from "../growth/research.ts";

// FIXTURES, NOT LIVE DATA: synthetic enquiries and hand-written Kuma reports. No Kuma, agent or client was involved.
const T0 = Date.UTC(2026, 11, 7, 12);
const iso = (ms: number) => new Date(ms).toISOString();
const STATES = ["online", "offline", "pending", "maintenance", "stale", "unknown", "unmonitored"];
const kuma = (at: number, monitors: { id: number; name: string; state: "online" | "offline" }[]) => {
  const rows = monitors.map((m) => ({ ...m, lastBeatAt: iso(at - 20_000), lastOnlineAt: m.state === "online" ? iso(at - 20_000) : null, uptime24: 0.9987 }));
  return { schema: 1, source: "uptime-kuma", statusPage: "homelab", observedAt: iso(at), staleAfterSec: 600, state: "ok", reason: null, monitors: rows, truncated: false, counts: Object.fromEntries(STATES.map((s) => [s, rows.filter((r) => r.state === s).length])) };
};

async function setup() {
  const dataDir = mkdtempSync(join(tmpdir(), "growth-extras-"));
  const clock = { t: T0 };
  const host = createMissionHost({ dataDir, operatorEmail: "operator@localhost", operatorPassword: "growth-extras-test-pw", previewSession: false, sessionMs: 3_600_000, now: () => clock.t });
  const raw = (path: string, method = "GET", headers: Record<string, string> = {}, body?: unknown) => host.handle(new Request("http://localhost/api/v1/" + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }));
  const cookie = (await raw("auth/login", "POST", { "x-mc-request": "1" }, { email: "operator@localhost", password: "growth-extras-test-pw" })).headers.get("set-cookie")!.split(";")[0]!;
  const call = (path: string, method = "GET", body?: unknown) => raw(path, method, { "x-mc-request": "1", cookie }, body);
  const j = async (res: Response) => (await res.json()) as any;
  const lenovo = async () => {
    const issued = await j(await call("collectors", "POST", { name: "ubuntu", platform: "ubuntu", inventoryId: "ubuntu", intervalSec: 30 }));
    return (monitors: { id: number; name: string; state: "online" | "offline" }[]) => raw("telemetry", "POST", { authorization: `Bearer ${issued.token}`, "content-type": "application/json" }, { hostname: "lenovo", cpu: { percent: 4, tempC: null }, memory: { usedBytes: 1, totalBytes: 2 }, errors: [], monitoring: kuma(clock.t, monitors) });
  };
  return { host, clock, call, raw, j, lenovo, done: () => { host.close(); rmSync(dataDir, { recursive: true, force: true }); } };
}
const site = (kumaMonitor: string, url: string, label: string) => ({ label, url, clientId: null, kumaMonitor });

it("a site's uptime comes from Sys's Kuma reading, and is never shown as online without a current one", async () => {
  const s = await setup();
  try {
    const a = await s.j(await s.call("growth/w/rdh/sites", "POST", site("Mission Control", "https://site-a.example.com", "Site A")));
    await s.call("growth/w/rdh/sites", "POST", site("", "https://site-b.example.com", "Site B"));
    await s.call("growth/w/rdh/sites", "POST", site("No such monitor", "https://site-c.example.com", "Site C"));
    const list = async () => (await s.j(await s.call("growth/w/rdh/sites"))).sites as any[];
    const by = (rows: any[], label: string) => rows.find((r) => r.label === label).uptime;
    let rows = await list();
    assert.equal(by(rows, "Site A").link, "source_unavailable", "nothing reported yet");
    assert.equal(by(rows, "Site A").state, null);
    assert.equal(by(rows, "Site B").link, "not_linked");
    const post = await s.lenovo();
    assert.equal((await post([{ id: 1, name: "Mission Control", state: "online" }, { id: 2, name: "Ollama", state: "offline" }])).status, 200);
    rows = await list();
    assert.equal(by(rows, "Site A").link, "current");
    assert.equal(by(rows, "Site A").state, "online");
    assert.equal(by(rows, "Site C").link, "monitor_not_found");
    assert.equal(by(rows, "Site C").state, null, "a missing monitor is not shown as healthy");
    // Linking by the monitor's number works too.
    await s.call("growth/w/rdh/sites", "POST", site("2", "https://site-d.example.com", "Site D"));
    assert.equal(by(await list(), "Site D").state, "offline");
    s.clock.t += 4 * 60_000;
    assert.equal(by(await list(), "Site A").link, "source_unavailable", "a reading older than three minutes is not current");
    assert.ok(a.site.id);
    // Growth Studio never calls Kuma itself.
    const src = readFileSync(new URL("../growth/uptime.ts", import.meta.url), "utf8");
    assert.ok(!/fetch\(|node:http|node:net|XMLHttpRequest/.test(src));
  } finally { s.done(); }
});

it("the monthly report is operator-only, a download, escaped, and holds counts but no enquiry text", async () => {
  const s = await setup();
  try {
    await s.call("growth/w/rdh/sites", "POST", site("", "https://site-a.example.com", "Site <script>alert(1)</script>"));
    // A synthetic enquiry through the real intake route.
    const cred = (await s.j(await s.call("growth/w/rdh/credentials", "POST", { kind: "enquiry_intake", name: "intake" }))).token as string;
    const lead = { status: "new", leadId: "lead-aaaaaaaaaaaaaaa1", ref: "S1", name: "Zed Syntheticname", email: "zed@placeholder.example.com", business: "Synthetic Bakes", website: "", websiteHost: "", message: "UNIQUE-MESSAGE-MARKER please build a site", budgetBand: "1500-5000", serviceInterest: "new-website", serviceMatches: 1, urgency: "medium", warnings: [], fitScore: 80, fitBand: "strong", fitReasons: ["+30 budget"] };
    assert.equal((await s.raw("growth/intake", "POST", { authorization: `Bearer ${cred}` }, lead)).status, 201);
    const month = iso(T0).slice(0, 7);
    assert.equal((await s.raw(`growth/w/rdh/report?month=${month}`, "GET", { "x-mc-request": "1" })).status, 404, "anonymous");
    assert.equal((await s.raw(`growth/w/rdh/report?month=${month}`, "GET", { authorization: `Bearer ${cred}` })).status, 404, "an intake credential is not an operator");
    assert.equal((await s.call("growth/w/rdh/report?month=2026-13")).status, 400);
    assert.equal((await s.call("growth/w/nope/report")).status, 404);
    const res = await s.call(`growth/w/rdh/report?month=${month}`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-disposition") ?? "", /^attachment; filename="report-rdh-2026-12\.html"$/);
    assert.match(res.headers.get("content-type") ?? "", /^text\/html/);
    const html = await res.text();
    assert.ok(!html.includes("<script>alert"), "the label is escaped");
    assert.ok(html.includes("&lt;script&gt;"));
    assert.ok(html.includes("1 enquiry received") || html.includes("1 enquiry"), "counts appear");
    for (const secret of ["Zed Syntheticname", "zed@placeholder.example.com", "UNIQUE-MESSAGE-MARKER", "Synthetic Bakes"]) assert.ok(!html.includes(secret), `enquiry text ${secret} stays out of the report`);
    assert.match(html, /has not been sent to anyone/);
    assert.match(html, /synthetic test data/);
    // Another business sees none of it.
    const other = await (await s.call(`growth/w/marpet/report?month=${month}`)).text();
    assert.ok(other.includes("0 enquiries") && !other.includes("Site &lt;script"));
    // Nothing was sent: the report path adds no audit entry that names a recipient, and the module has no network code.
    const src = readFileSync(new URL("../growth/report.ts", import.meta.url), "utf8");
    assert.ok(!/fetch\(|node:http|node:net|nodemailer|smtp/i.test(src));
  } finally { s.done(); }
});

it("the report renderer escapes every value and says plainly when there is no audit or no linked monitor", () => {
  const html = monthlyReportHtml({
    business: "A & B <Co>", month: "2026-12", generatedAt: T0,
    enquiries: { received: 0, synthetic: 0, byStatus: {}, byFit: {}, followUpsDue: 0 },
    sites: [{ label: "x\"'<>", url: "https://x.example.com/?a=1&b=<2>", failedAudits: 1, audits: [], uptime: { link: "source_unavailable", state: null, uptime24: null, lastBeatAt: null, reading: "unavailable", reason: "Monitoring unavailable: <none>" } }],
  });
  assert.ok(!/<Co>|<none>|<2>/.test(html));
  assert.match(html, /No audit finished this month/);
  assert.match(html, /1 audit did not complete/);
  assert.match(html, /Monitoring unavailable: &lt;none&gt;/);
});

it("research briefs are fixed text, refuse contact details, and queue ordinary agent tasks only for suitable agents", async () => {
  assert.equal(checkSubject("zed@example.com").ok, false);
  assert.equal(checkSubject("call 07700 900123 about it").ok, false);
  assert.equal(checkSubject("ab").ok, false);
  const ok = checkSubject("  independent   bakeries in a synthetic town ");
  assert.deepEqual(ok, { ok: true, subject: "independent bakeries in a synthetic town" });
  const brief = researchBrief("competitor", "Synthetic Rival A, Synthetic Rival B");
  assert.match(brief.input, /Synthetic brief/);
  assert.match(brief.input, /agent-written and has not been checked/);
  assert.match(brief.input, /Do not research, name or profile private individuals/);

  const s = await setup();
  try {
    const body = { kind: "prospect", subject: "independent bakeries in a synthetic town" };
    assert.equal((await s.raw("growth/w/rdh/research", "POST", { "x-mc-request": "1" }, { ...body, agentId: "bd-one" })).status, 404, "anonymous");
    assert.equal((await s.call("growth/w/rdh/research", "POST", { ...body, agentId: "bd-one" })).status, 400, "no such agent");
    const opts0 = (await s.j(await s.call("growth/w/rdh/research"))).options;
    assert.deepEqual(opts0.agents, []);
    assert.equal(opts0.gateOpen, false);
    await s.call("agents/gates", "PUT", { register: true, schedule: false, execute: false });
    await s.call("agents/agents", "POST", { id: "bd-one", templateId: "website-prospect-researcher", name: "BD one" });
    await s.call("agents/agents", "POST", { id: "qa-one", templateId: "prospect-qualification-assistant", name: "QA one" });
    await s.call("agents/budgets", "PUT", { id: "agent-bd-one", dimension: "tokens", limit: 1_000_000 });
    assert.equal((await s.call("growth/w/rdh/research", "POST", { ...body, agentId: "bd-one" })).status, 403, "the schedule gate is closed");
    await s.call("agents/gates", "PUT", { register: true, schedule: true, execute: false });
    assert.equal((await s.call("growth/w/rdh/research", "POST", { ...body, agentId: "qa-one" })).status, 400, "wrong template for the work");
    assert.equal((await s.call("growth/w/rdh/research", "POST", { kind: "prospect", subject: "mail me at zed@example.com", agentId: "bd-one" })).status, 400);
    assert.equal((await s.call("growth/w/rdh/research", "POST", { ...body, agentId: "bd-one", extra: 1 })).status, 400, "strict body");
    const made = await s.call("growth/w/rdh/research", "POST", { ...body, agentId: "bd-one" });
    assert.equal(made.status, 201);
    const research = (await s.j(await s.call("growth/w/rdh/research"))).research;
    assert.equal(research.length, 1);
    assert.equal(research[0].task.state, "queued");
    const state = await s.j(await s.call("agents/state"));
    const task = state.tasks.find((t: any) => t.id === research[0].taskId);
    assert.match(task.title, /synthetic brief/);
    assert.ok(task.input.includes("independent bakeries in a synthetic town"));
    // Another business does not list it, and no enquiry or client text could be in the brief.
    assert.equal((await s.j(await s.call("growth/w/marpet/research"))).research.length, 0);
    const audit = s.host.db.prepare("select action, detail from audit_log").all().map((r) => `${r.action} ${r.detail}`).join("\n");
    assert.ok(!audit.includes("bakeries"), "the subject text is not in the audit log");
    s.clock.t += 1;
    await s.call("agents/stop", "PUT", { engaged: true });
    assert.equal((await s.call("growth/w/rdh/research", "POST", { ...body, agentId: "bd-one" })).status, 409, "global stop");
  } finally { s.done(); }
});

it("research queuing respects the agents module switch, audits its refusals and is limited to ten an hour", async () => {
  const s = await setup();
  try {
    await s.call("agents/gates", "PUT", { register: true, schedule: false, execute: false });
    await s.call("agents/agents", "POST", { id: "bd-one", templateId: "website-prospect-researcher", name: "BD one" });
    await s.call("agents/budgets", "PUT", { id: "agent-bd-one", dimension: "tokens", limit: 100_000_000 });
    const body = { kind: "prospect", subject: "independent bakeries in a synthetic town", agentId: "bd-one" };
    const refusals = () => s.host.db.prepare("select action, detail from audit_log where action like 'Agent action refused%'").all().map((r) => `${r.action} | ${r.detail}`);
    // Gate closed: refused and audited.
    assert.equal((await s.call("growth/w/rdh/research", "POST", body)).status, 403);
    assert.ok(refusals().some((r) => r.startsWith("Agent action refused (gate closed)") && r.includes("growth research")));
    await s.call("agents/gates", "PUT", { register: true, schedule: true, execute: false });
    // Global stop: refused and audited.
    await s.call("agents/stop", "PUT", { engaged: true });
    assert.equal((await s.call("growth/w/rdh/research", "POST", body)).status, 409);
    assert.ok(refusals().some((r) => r.startsWith("Agent action refused (global stop)")));
    await s.call("agents/stop", "PUT", { engaged: false });
    // Agents module off: refused before anything is queued, and the options show nothing.
    assert.equal((await s.call("platform/modules/agents", "PUT", { enabled: false, viewerRead: false })).status, 200);
    const off = await s.call("growth/w/rdh/research", "POST", body);
    assert.equal(off.status, 409);
    assert.equal((await s.j(off)).error, "agents_module_off");
    assert.equal((await s.j(await s.call("growth/w/rdh/research"))).options.agents.length, 0);
    assert.equal((await s.call("platform/modules/agents", "PUT", { enabled: true, viewerRead: false })).status, 200);
    // Ten an hour, across businesses; the eleventh is refused and the window then moves on.
    for (let i = 0; i < 10; i++) assert.equal((await s.call(`growth/w/${i % 2 ? "rdh" : "marpet"}/research`, "POST", body)).status, 201, `request ${i + 1}`);
    assert.equal((await s.call("growth/w/rdh/research", "POST", body)).status, 429);
    s.clock.t += 3_600_001;
    assert.equal((await s.call("growth/w/rdh/research", "POST", body)).status, 201);
  } finally { s.done(); }
});
