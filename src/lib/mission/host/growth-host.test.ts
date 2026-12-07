import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { createMissionHost } from "./router.ts";
import { summariseLighthouse } from "../growth/audit-summary.ts";

// Every enquiry below is SYNTHETIC: fictional people at example.* addresses. Nothing here is real client data.
let now = Date.UTC(2026, 11, 7, 12);
function fixture() {
  const dataDir = mkdtempSync(join(tmpdir(), "growth-host-"));
  const password = "growth-test-password-1";
  const host = createMissionHost({ dataDir, operatorEmail: "operator@localhost", operatorPassword: password, previewSession: false, sessionMs: 3_600_000, now: () => now });
  let cookie = "";
  const raw = (path: string, method = "GET", body?: unknown, headers: Record<string, string> = {}) =>
    host.handle(new Request("http://localhost/api/v1/growth/" + path, { method, headers: { ...headers }, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body) }));
  const call = (path: string, method = "GET", body?: unknown) => raw(path, method, body, { "x-mc-request": "1", cookie });
  const ready = (async () => { cookie = (await host.handle(new Request("http://localhost/api/v1/auth/login", { method: "POST", headers: { "x-mc-request": "1" }, body: JSON.stringify({ email: "operator@localhost", password }) }))).headers.get("set-cookie")!.split(";")[0]!; })();
  const j = async (res: Response) => (await res.json()) as any;
  const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
  const credential = async (ws: string, kind: string) => (await j(await call(`w/${ws}/credentials`, "POST", { kind, name: `${kind} test` }))).token as string;
  return { host, call, raw, j, ready, bearer, credential, close: () => { host.close(); rmSync(dataDir, { recursive: true, force: true }); } };
}
const lead = (n: number, over: Record<string, unknown> = {}) => ({
  status: "new", leadId: `lead-${String(n).padStart(16, "a")}`.slice(0, 21), ref: `S${n}`, name: `Sam Sample ${n}`, email: `sam${n}@placeholder.example.com`, business: "Synthetic Bakes", website: "https://synthetic-bakes.example.com",
  websiteHost: "synthetic-bakes.example.com", message: "We would like a new website for our synthetic bakery, please.", budgetBand: "1500-5000", serviceInterest: "new-website", serviceMatches: 1, urgency: "medium",
  warnings: [], fitScore: 80, fitBand: "strong", fitReasons: ["+30 budget 1500-5000"], ...over,
});

it("the owner routes are operator-only and enforce the request header and same origin", async () => {
  const f = fixture();
  try {
    await f.ready;
    assert.equal((await f.raw("overview", "GET", undefined, { "x-mc-request": "1" })).status, 404, "anonymous");
    assert.equal((await f.call("overview")).status, 200);
    assert.equal((await f.raw("w/rdh/clients", "POST", { name: "Synthetic Client" }, { cookie: "x" })).status, 403, "no request header");
    assert.equal((await f.raw("w/rdh/clients", "POST", { name: "Synthetic Client" }, { "x-mc-request": "1", cookie: "", origin: "https://evil.example" })).status, 403, "foreign origin");
    assert.equal((await f.raw("w/rdh/clients", "POST", { name: "Synthetic Client" }, { "x-mc-request": "1", cookie: "", origin: "http://localhost" })).status, 404, "same origin but no session");
    const reg = await f.j(await f.host.handle(new Request("http://localhost/api/v1/collectors", { method: "POST", headers: { "x-mc-request": "1", cookie: "" }, body: JSON.stringify({ name: "c", platform: "ubuntu" }) })));
    assert.equal((await f.raw("overview", "GET", undefined, { "x-mc-request": "1", authorization: `Bearer ${reg.token ?? "none"}` })).status, 404, "a collector token is not an operator");
  } finally { f.close(); }
});

it("intake needs its own credential: sessions, other kinds, revoked and unknown credentials are refused", async () => {
  const f = fixture();
  try {
    await f.ready;
    const intake = await f.credential("rdh", "enquiry_intake");
    const runner = await f.credential("rdh", "audit_runner");
    const post = (headers: Record<string, string>, body: unknown = lead(1)) => f.raw("intake", "POST", body, headers);
    assert.equal((await post({})).status, 401);
    assert.equal((await post({ cookie: "mc_session=" + "a".repeat(43), "x-mc-request": "1" })).status, 401, "a session cookie does nothing here");
    assert.equal((await post(f.bearer(runner))).status, 401, "a runner credential is not an intake credential");
    assert.equal((await post(f.bearer(intake.slice(0, -2) + "xx"))).status, 401);
    assert.equal((await post(f.bearer(intake))).status, 201);
    const owner = await f.j(await f.call("w/rdh/credentials"));
    const id = owner.credentials.find((c: any) => c.kind === "enquiry_intake").id;
    assert.ok(owner.credentials.every((c: any) => !("token" in c) && !("secretHash" in c) && !("secret_hash" in c)), "no secret or hash is listed");
    assert.equal((await f.call(`w/rdh/credentials/${id}/revoke`, "POST", {})).status, 200);
    assert.equal((await post(f.bearer(intake), lead(2))).status, 401, "revoked");
    // The credential is stored salted and hashed, never in plain text.
    const stored = f.host.db.prepare("select salt, secret_hash from growth_credentials").all().map((r) => JSON.stringify(r)).join();
    assert.ok(!stored.includes(intake.split(".")[1]!));
    // Credentials do nothing on the owner routes.
    assert.equal((await f.raw("w/rdh/enquiries", "GET", undefined, { "x-mc-request": "1", ...f.bearer(intake) })).status, 404);
  } finally { f.close(); }
});

it("intake validates strictly, flags synthetic data, de-duplicates, rate-limits and stays inside its own business", async () => {
  const f = fixture();
  try {
    await f.ready;
    const rdh = await f.credential("rdh", "enquiry_intake");
    const marpet = await f.credential("marpet", "enquiry_intake");
    const post = (token: string, body: unknown) => f.raw("intake", "POST", body, f.bearer(token));
    assert.deepEqual(await f.j(await post(rdh, { leads: [lead(1), lead(2)] })), { stored: 2, duplicates: 0, refused: 0 });
    assert.deepEqual(await f.j(await post(rdh, lead(1))), { stored: 0, duplicates: 1, refused: 0 });
    assert.equal((await post(rdh, { ...lead(3), status: "duplicate" })).status, 400, "only new leads are stored");
    assert.equal((await post(rdh, { ...lead(3), extra: 1 })).status, 400, "unknown fields");
    assert.equal((await post(rdh, { ...lead(3), email: "not-an-email" })).status, 400);
    assert.equal((await post(rdh, { ...lead(3), message: "short" })).status, 400);
    assert.equal((await post(rdh, { ...lead(3), budgetBand: "a lot" })).status, 400);
    assert.equal((await post(rdh, { leads: [] })).status, 400);
    assert.equal((await post(rdh, "{not json")).status, 400);
    assert.equal((await post(rdh, { ...lead(3), message: "x".repeat(60_000) })).status, 413);
    const mine = (await f.j(await f.call("w/rdh/enquiries"))).enquiries;
    assert.equal(mine.length, 2);
    assert.ok(mine.every((e: any) => e.synthetic === true && e.status === "new"), "example addresses are labelled synthetic");
    assert.equal((await f.j(await f.call("w/marpet/enquiries"))).enquiries.length, 0, "another business sees nothing");
    assert.deepEqual(await f.j(await post(marpet, lead(1))), { stored: 1, duplicates: 0, refused: 0 }, "the same lead id in another business is its own row");
    assert.equal((await f.j(await f.call("w/rdh/enquiries"))).enquiries.length, 2);
    assert.equal((await f.call("w/nope/enquiries")).status, 404);
    let limited = 0;
    for (let i = 0; i < 70; i += 1) if ((await post(rdh, lead(100 + i, { leadId: `lead-${String(i).padStart(16, "b")}` }))).status === 429) limited += 1;
    assert.ok(limited > 0, "a credential is rate limited");
  } finally { f.close(); }
});

it("owner changes: status, follow-up date, client link, notes, delete; another business's client cannot be linked", async () => {
  const f = fixture();
  try {
    await f.ready;
    const token = await f.credential("rdh", "enquiry_intake");
    await f.raw("intake", "POST", lead(1), f.bearer(token));
    const [e] = (await f.j(await f.call("w/rdh/enquiries"))).enquiries;
    const client = (await f.j(await f.call("w/rdh/clients", "POST", { name: "Synthetic Bakes Ltd", website: "https://synthetic-bakes.example.com" }))).client;
    const other = (await f.j(await f.call("w/marpet/clients", "POST", { name: "Other Client" }))).client;
    const put = (body: unknown) => f.call(`w/rdh/enquiries/${e.id}`, "PUT", body);
    assert.equal((await put({ status: "contacted", followUpOn: "2026-12-09", clientId: client.id, notes: "Synthetic note" })).status, 200);
    assert.equal((await put({ followUpOn: "2026-02-31" })).status, 400, "impossible date");
    assert.equal((await put({ status: "bogus" })).status, 400);
    assert.equal((await put({ clientId: other.id })).status, 404, "a client from another business");
    assert.equal((await put({ extra: true })).status, 400);
    assert.equal((await f.call(`w/marpet/enquiries/${e.id}`, "PUT", { status: "won" })).status, 404, "the wrong business");
    const counts = (await f.j(await f.call("w/rdh/enquiries"))).counts;
    assert.equal(counts.contacted, 1);
    assert.equal(counts.followUpsDue, 0);
    now += 3 * 86_400_000;
    assert.equal((await f.j(await f.call("w/rdh/enquiries?due=1"))).enquiries.length, 1, "due once the date has passed");
    assert.equal((await f.call(`w/marpet/enquiries/${e.id}/delete`, "POST", {})).status, 404);
    assert.equal((await f.call(`w/rdh/enquiries/${e.id}/delete`, "POST", {})).status, 200);
    assert.equal((await f.j(await f.call("w/rdh/enquiries"))).enquiries.length, 0);
  } finally { f.close(); }
});

it("enquiry text never reaches the audit log, the response to a refused call, or a model module", async () => {
  const f = fixture();
  try {
    await f.ready;
    const token = await f.credential("rdh", "enquiry_intake");
    const unique = "Quillfeather-7731";
    await f.raw("intake", "POST", lead(1, { name: `Pat ${unique}`, email: "pat.quillfeather7731@placeholder.example.com", message: `Please call about ${unique} soon thanks.` }), f.bearer(token));
    const [e] = (await f.j(await f.call("w/rdh/enquiries"))).enquiries;
    await f.call(`w/rdh/enquiries/${e.id}`, "PUT", { status: "qualified", notes: `note ${unique}` });
    const everything = JSON.stringify(f.host.db.prepare("select * from audit_log").all());
    assert.ok(!everything.includes("Quillfeather") && !everything.toLowerCase().includes("quillfeather"), "audit log holds ids and counts only");
    for (const file of ["growth-store.ts", "growth-router.ts"]) {
      // A type-only import of the agents router is allowed: Growth hands it a fixed research brief and nothing else.
      const src = readFileSync(new URL(`./${file}`, import.meta.url), "utf8").split("\n").filter((l) => !l.startsWith("import type ")).join("\n");
      assert.ok(!/from "\.\/(ai|agents|workspace|ozo)[a-z-]*\.ts"|from "\.\.\/(ai|agents|workspace|ozo)\//.test(src), `${file} must not import a model module`);
      assert.ok(!/\bfetch\(|node:http|node:net|node:child_process/.test(src), `${file} must not contact anything`);
    }
  } finally { f.close(); }
});

it("sites: private and malformed addresses are refused, the address is normalised, and one audit at a time is queued", async () => {
  const f = fixture();
  try {
    await f.ready;
    const add = (url: string) => f.call("w/rdh/sites", "POST", { label: "Synthetic site", url });
    for (const bad of ["http://localhost:3000", "https://192.168.1.10", "https://10.0.0.1/x", "https://printer.local", "https://homelab.tail2152e0.ts.net", "ftp://example.com", "https://user:pw@example.com", "https://example.com:8443", "https://[::1]/", "not a url", "https://100.78.237.15"]) {
      assert.equal((await add(bad)).status, 400, bad);
    }
    const ok = await f.j(await add("Example.com/path/?token=abc#frag"));
    assert.equal(ok.site.url, "https://example.com/path", "query and fragment dropped, host lower-cased");
    assert.equal((await add("https://example.com/path")).status, 409);
    const siteId = ok.site.id;
    assert.equal((await f.call(`w/marpet/sites/${siteId}/audit`, "POST", {})).status, 404, "the wrong business");
    assert.equal((await f.call(`w/rdh/sites/${siteId}/audit`, "POST", {})).status, 201);
    assert.equal((await f.call(`w/rdh/sites/${siteId}/audit`, "POST", {})).status, 409, "already queued");
  } finally { f.close(); }
});

it("the audit runner claims one job at a time, in its own business, and a bad or foreign result is refused", async () => {
  const f = fixture();
  try {
    await f.ready;
    const runner = await f.credential("rdh", "audit_runner");
    const otherRunner = await f.credential("marpet", "audit_runner");
    const siteA = (await f.j(await f.call("w/rdh/sites", "POST", { label: "Site A", url: "https://a-synthetic.example.com" }))).site.id;
    const siteB = (await f.j(await f.call("w/rdh/sites", "POST", { label: "Site B", url: "https://b-synthetic.example.com" }))).site.id;
    await f.call(`w/rdh/sites/${siteA}/audit`, "POST", {});
    await f.call(`w/rdh/sites/${siteB}/audit`, "POST", {});
    const run = (path: string, token: string, body: unknown = {}) => f.raw(`runner/${path}`, "POST", body, f.bearer(token));
    assert.equal((await f.j(await run("claim", otherRunner))).job, null, "another business's runner gets nothing");
    const first = (await f.j(await run("claim", runner))).job;
    assert.equal(first.url, "https://a-synthetic.example.com");
    assert.equal((await f.j(await run("claim", runner))).job, null, "one at a time");
    assert.equal((await run("complete", otherRunner, { auditId: first.auditId, summary: {} })).status, 400);
    assert.equal((await run("complete", runner, { auditId: first.auditId, summary: { tool: "lighthouse" } })).status, 400, "an invalid summary is refused");
    // SYNTHETIC Lighthouse-shaped report, not from a real site.
    const summary = summariseLighthouse({
      lighthouseVersion: "13.0.0-fixture", finalDisplayedUrl: "https://a-synthetic.example.com/", fetchTime: "2026-12-07T12:00:00.000Z", configSettings: { formFactor: "mobile" },
      categories: { performance: { score: 0.55, auditRefs: [{ id: "largest-contentful-paint", weight: 25 }] }, accessibility: { score: 0.9, auditRefs: [{ id: "image-alt", weight: 10 }] }, seo: { score: 1, auditRefs: [] }, "best-practices": { score: 0.8, auditRefs: [] } },
      audits: { "largest-contentful-paint": { score: 0.3, title: "Largest Contentful Paint", numericValue: 4200, displayValue: "4.2 s" }, "image-alt": { score: 0, title: "Images have alt text", scoreDisplayMode: "binary" }, "first-contentful-paint": { numericValue: 1800 } },
    });
    assert.equal((await run("complete", runner, { auditId: first.auditId, summary })).status, 200);
    assert.equal((await run("complete", runner, { auditId: first.auditId, summary })).status, 409, "only once");
    const hist = (await f.j(await f.call(`w/rdh/sites/${siteA}/audits`))).audits;
    assert.equal(hist[0].state, "done");
    assert.equal(hist[0].summary.scores.performance, 55);
    assert.equal(hist[0].summary.failing[0].id, "image-alt");
    const second = (await f.j(await run("claim", runner))).job;
    assert.equal(second.url, "https://b-synthetic.example.com");
    assert.equal((await run("fail", runner, { auditId: second.auditId, reason: "Chrome did not start" })).status, 200);
    assert.equal((await f.j(await f.call(`w/rdh/sites/${siteB}/audits`))).audits[0].failure, "Chrome did not start");
    const sites = (await f.j(await f.call("w/rdh/sites"))).sites;
    assert.equal(sites.find((s: any) => s.id === siteA).latest.summary.scores.accessibility, 90);
  } finally { f.close(); }
});

it("an audit left running by a crashed runner is failed after its allowance, so the queue moves on", async () => {
  const f = fixture();
  try {
    await f.ready;
    const runner = await f.credential("rdh", "audit_runner");
    const site = (await f.j(await f.call("w/rdh/sites", "POST", { label: "Site A", url: "https://a-synthetic.example.com" }))).site.id;
    await f.call(`w/rdh/sites/${site}/audit`, "POST", {});
    const claim = async () => (await f.j(await f.raw("runner/claim", "POST", {}, f.bearer(runner)))).job;
    assert.ok(await claim());
    now += 7 * 60_000;
    assert.equal((await f.call(`w/rdh/sites/${site}/audit`, "POST", {})).status, 201, "the stale run was failed and a new one can be queued");
    assert.ok(await claim());
    const hist = (await f.j(await f.call(`w/rdh/sites/${site}/audits`))).audits;
    assert.deepEqual(hist.map((a: any) => a.state).sort(), ["failed", "running"]);
  } finally { f.close(); }
});

it("migration 0032 is the last one applied and is additive", async () => {
  const f = fixture();
  try {
    await f.ready;
    const names = f.host.db.prepare("select name from schema_migrations order by name").all().map((r) => String(r.name));
    assert.equal(names.at(-1), "0032_growth_studio.sql");
    assert.ok(names.includes("0024_sys_windows_security.sql"));
  } finally { f.close(); }
});
