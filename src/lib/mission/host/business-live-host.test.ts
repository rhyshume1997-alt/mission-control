import { fixtureMode } from "./fixture-mode.ts";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import type { RequestSpec, Result } from "../business/live/types.ts";
import { createMissionHost } from "./router.ts";

const T0 = Date.UTC(2026, 5, 1, 12);
type Call = { url: string; method: string; auth: Record<string, string>; form?: Record<string, string> };
async function fixture(opts: { live?: boolean } = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), "business-live-"));
  const secrets = join(dataDir, "integration-secrets");
  mkdirSync(secrets, { mode: 0o700 });
  const calls: Call[] = [];
  const clock = { t: T0 };
  const behaviour = { fail: false };
  const ok = (json: unknown): Result => ({ ok: true, status: 200, json, ms: 20 });
  const fetcher = async (spec: RequestSpec, auth: Record<string, string>): Promise<Result> => {
    calls.push({ url: spec.url, method: spec.method, auth, form: spec.form });
    if (behaviour.fail) return { ok: false, status: 503, code: "bad_response", ms: 5 };
    const u = new URL(spec.url);
    if (u.hostname === "oauth2.googleapis.com") return ok({ access_token: "ya29.ACCESS-TOKEN-VALUE", expires_in: 3600 });
    if (u.hostname === "www.googleapis.com") return ok({ items: [{ summary: "Client call: Acme", start: { dateTime: new Date(clock.t + 86_400_000).toISOString() } }] });
    if (u.pathname === "/repos/octo/app") return ok({ default_branch: "main", pushed_at: new Date(clock.t - 86_400_000).toISOString() });
    if (u.pathname === "/repos/octo/app/pulls") return ok([{ number: 1 }, { number: 2 }, { number: 3 }]);
    if (u.pathname.endsWith("/check-runs")) return ok({ check_runs: [{ status: "completed", conclusion: "success" }] });
    if (u.pathname.endsWith("/actions/runs")) return ok({ workflow_runs: [{ name: "CI", status: "completed", conclusion: "failure", head_branch: "main", created_at: new Date(clock.t - 600_000).toISOString() }] });
    return ok({});
  };
  const password = "isolated-business-live-pw";
  const host = createMissionHost({ dataDir, operatorEmail: "operator@localhost", operatorPassword: password, previewSession: false, sessionMs: 3_600_000, now: () => clock.t, businessLive: opts.live !== false, integrationSecretDir: secrets, businessFetcher: fetcher });
  const raw = (path: string, method = "GET", headers: Record<string, string> = {}, body?: object) => host.handle(new Request("http://localhost/api/v1/" + path, { method, headers, body: body ? JSON.stringify(body) : undefined }));
  const cookie = (await raw("auth/login", "POST", { "x-mc-request": "1" }, { email: "operator@localhost", password })).headers.get("set-cookie")!.split(";")[0]!;
  const call = (path: string, method = "GET", body?: object) => raw(path, method, { "x-mc-request": "1", cookie }, body);
  const json = async (res: Response) => (await res.json()) as any;
  const secret = (ws: string, adapter: string, text: string, mode = 0o600) => { const f = join(secrets, `${ws}.${adapter}`); writeFileSync(f, text); chmodSync(f, mode); };
  const enable = (ws: string, adapter: string, scopes: string[]) => call(`business/workspaces/${ws}/integrations/${adapter}`, "PUT", { enabled: true, scopes });
  const live = (ws: string, adapter: string, verb: string, body: object = {}) => call(`business/workspaces/${ws}/live/${adapter}/${verb}`, "POST", body);
  const audits = () => host.db.prepare("select workspace_id, adapter, action, outcome, detail from business_audit order by seq").all().map((r) => ({ ...r }) as any);
  const everything = async () => JSON.stringify([await json(await call("business/state")), await json(await call("business/workspaces/rdh/data")), audits()]);
  return { host, call, live, json, secret, enable, audits, calls, clock, behaviour, everything, secrets, close: () => { host.close(); rmSync(dataDir, { recursive: true, force: true }); } };
}
const GH_SCOPES = ["repository_metadata_read", "pull_requests_read", "checks_read"];
const GH_CONFIG = { config: { repositories: ["octo/app"] } };

it("everything is off by default: with the host flag off a live connection is refused, audited, and nothing is contacted", async () => {
  const f = await fixture({ live: false });
  try {
    f.secret("rdh", "github", "ghp_exampletokenvalue1234567890");
    await f.enable("rdh", "github", GH_SCOPES);
    const res = await f.live("rdh", "github", "connect", GH_CONFIG);
    assert.equal(res.status, 403);
    assert.equal((await f.json(res)).error, "live_flag_off");
    assert.equal((await f.live("rdh", "github", "refresh")).status, 403);
    assert.equal(f.calls.length, 0);
    assert.ok(f.audits().some((a: any) => a.action === "live connect" && a.outcome === "refused"));
    const s = await f.json(await f.call("business/state"));
    assert.equal(s.liveFlag, false);
    assert.ok(s.workspaces.every((w: any) => w.live.every((l: any) => l.connected === false && l.approved === false)));
  } finally { f.close(); }
});

it("connecting needs an enabled, scoped integration and a correctly protected credential file; approval needs the typed phrase", async () => {
  const f = await fixture();
  try {
    assert.equal((await f.live("rdh", "github", "connect", GH_CONFIG)).status, 409, "the integration must be enabled first");
    await f.enable("rdh", "github", GH_SCOPES);
    assert.equal((await f.json(await f.live("rdh", "github", "connect", GH_CONFIG))).error, "secret_missing");
    f.secret("rdh", "github", "ghp_exampletokenvalue1234567890", 0o644);
    // Exercise the POSIX refusal on every runner, including Windows.
    const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
    const restore = process.platform === "win32" ? fixtureMode(join(f.secrets, "rdh.github"), 0o644) : undefined;
    try {
      if (restore) Object.defineProperty(process, "platform", { value: "linux" });
      assert.equal((await f.json(await f.live("rdh", "github", "connect", GH_CONFIG))).error, "secret_permissions", "a world-readable credential file is refused");
    } finally {
      Object.defineProperty(process, "platform", platform);
      restore?.();
    }
    f.secret("rdh", "github", "short");
    assert.equal((await f.live("rdh", "github", "connect", GH_CONFIG)).status, 200, "connecting only records the configuration");
    assert.equal((await f.json(await f.live("rdh", "github", "refresh"))).error, "not_approved", "approval is checked before the credential is even read");
    f.secret("rdh", "github", "ghp_exampletokenvalue1234567890");
    assert.equal((await f.json(await f.live("rdh", "github", "approve", { confirm: "yes" }))).error, "confirmation_required");
    assert.equal((await f.live("rdh", "github", "connect", { config: { repositories: ["../../etc/passwd"] } })).status, 400);
    assert.equal((await f.live("rdh", "github", "connect", { config: { repositories: ["octo/app"], extra: 1 } })).status, 400);
    assert.equal(f.calls.length, 0, "nothing was contacted before approval");
    assert.equal((await f.live("rdh", "github", "approve", { confirm: "CONNECT github rdh" })).status, 200);
    assert.equal((await f.live("rdh", "github", "approve", { confirm: "CONNECT github rdh" })).status, 409);
    f.secret("rdh", "github", "short");
    assert.equal((await f.json(await f.live("rdh", "github", "refresh"))).error, "secret_invalid", "a malformed credential is refused at use");
    assert.equal(f.calls.length, 0);
  } finally { f.close(); }
});

it("an approved GitHub integration reads only what its scopes allow, with the credential in the header and nowhere else", async () => {
  const f = await fixture();
  try {
    f.secret("rdh", "github", "ghp_exampletokenvalue1234567890");
    await f.enable("rdh", "github", ["repository_metadata_read", "pull_requests_read"]);
    await f.live("rdh", "github", "connect", GH_CONFIG);
    await f.live("rdh", "github", "approve", { confirm: "CONNECT github rdh" });
    const r = await f.json(await f.live("rdh", "github", "refresh"));
    assert.equal(r.status, "ok");
    assert.deepEqual(f.calls.map((c) => new URL(c.url).pathname).sort(), ["/repos/octo/app", "/repos/octo/app/pulls"], "check and Actions reads were not made because their scope was not granted");
    assert.ok(f.calls.every((c) => c.method === "GET" && c.auth.authorization === "Bearer ghp_exampletokenvalue1234567890" && new URL(c.url).hostname === "api.github.com"));
    const data = await f.json(await f.call("business/workspaces/rdh/data"));
    assert.equal(data.feeds.repositories.source, "live");
    assert.equal(data.feeds.repositories.rows[0].openPullRequests, 3);
    assert.match(data.label, /live read-only data/);
    assert.equal(data.feeds.ci.source, "live");
    assert.equal(data.feeds.ci.rows.length, 0, "no CI rows without the checks scope");
    assert.ok(data.summary.figures.some((x: any) => x.basis === "live"));
    assert.equal(data.unavailable.includes("repositories"), false);
    assert.equal((await f.everything()).includes("ghp_exampletoken"), false, "the credential never appears in any response or audit record");
    const external = f.audits().filter((a: any) => a.action === "external read");
    assert.equal(external.length, 2);
    assert.ok(external.every((a: any) => a.detail.startsWith("api.github.com/repos/octo/app") && a.outcome === "200"));
  } finally { f.close(); }
});

it("refreshing is rate limited, reports partial and total failure honestly, and keeps the last good snapshot", async () => {
  const f = await fixture();
  try {
    f.secret("rdh", "github", "ghp_exampletokenvalue1234567890");
    await f.enable("rdh", "github", GH_SCOPES);
    await f.live("rdh", "github", "connect", GH_CONFIG);
    await f.live("rdh", "github", "approve", { confirm: "CONNECT github rdh" });
    const first = await f.json(await f.live("rdh", "github", "refresh"));
    assert.deepEqual([first.status, first.requests], ["ok", 4]);
    assert.equal((await f.live("rdh", "github", "refresh")).status, 429);
    assert.equal(f.calls.length, 4, "a rate-limited refresh makes no requests");
    f.clock.t += 61_000;
    f.behaviour.fail = true;
    const failed = await f.json(await f.live("rdh", "github", "refresh"));
    assert.equal(failed.status, "failed");
    assert.ok(failed.notes.length >= 1);
    const data = await f.json(await f.call("business/workspaces/rdh/data"));
    assert.equal(data.feeds.repositories.rows[0].openPullRequests, 3, "the last good snapshot is kept, with its own age");
    assert.equal(data.feeds.repositories.asOf, T0);
    f.clock.t += 40 * 3_600_000;
    const stale = await f.json(await f.call("business/workspaces/rdh/data"));
    assert.ok(stale.summary.notes.some((n: string) => /older than 36 hours|no enabled integration/.test(n)) || stale.summary.figures.some((x: any) => x.basis === "stale"));
    assert.ok(f.audits().some((a: any) => a.action === "external read" && a.outcome === "bad_response"));
  } finally { f.close(); }
});

it("live data stays inside its workspace and disconnecting removes it", async () => {
  const f = await fixture();
  try {
    f.secret("rdh", "github", "ghp_exampletokenvalue1234567890");
    await f.enable("rdh", "github", GH_SCOPES);
    await f.live("rdh", "github", "connect", GH_CONFIG);
    await f.live("rdh", "github", "approve", { confirm: "CONNECT github rdh" });
    await f.live("rdh", "github", "refresh");
    assert.equal((await f.json(await f.call("business/workspaces/tolra/data"))).feeds.repositories, undefined);
    assert.equal((await f.live("tolra", "github", "refresh")).status, 409, "another workspace has no connection and cannot borrow rdh's credential");
    assert.equal((await f.live("tolra", "github", "connect", GH_CONFIG)).status, 409);
    assert.equal((await f.live("rdh", "github", "disconnect")).status, 200);
    const after = await f.json(await f.call("business/workspaces/rdh/data"));
    assert.ok(after.feeds.repositories === undefined || after.feeds.repositories.source === "fixture");
    assert.equal(f.host.db.prepare("select count(*) as n from business_snapshots").get()!.n, 0);
    assert.equal((await f.live("rdh", "github", "refresh")).status, 409);
  } finally { f.close(); }
});

it("Google Calendar uses the documented token refresh, caches the token, withholds titles by default and never logs the token", async () => {
  const f = await fixture();
  try {
    f.secret("rdh", "google_workspace", JSON.stringify({ client_id: "client-id-123456", client_secret: "SECRET-CLIENT-VALUE", refresh_token: "REFRESH-TOKEN-VALUE-1" }));
    await f.enable("rdh", "google_workspace", ["calendar_read"]);
    await f.live("rdh", "google_workspace", "connect", { config: { calendarIds: ["primary"] } });
    await f.live("rdh", "google_workspace", "approve", { confirm: "CONNECT google_workspace rdh" });
    assert.equal((await f.live("rdh", "google_workspace", "refresh")).status, 200);
    const token = f.calls.find((c) => c.url === "https://oauth2.googleapis.com/token")!;
    assert.deepEqual([token.method, token.form!.grant_type, token.form!.refresh_token], ["POST", "refresh_token", "REFRESH-TOKEN-VALUE-1"]);
    const read = f.calls.find((c) => c.url.startsWith("https://www.googleapis.com/calendar/v3/calendars/primary/events"))!;
    assert.equal(read.auth.authorization, "Bearer ya29.ACCESS-TOKEN-VALUE");
    f.clock.t += 61_000;
    await f.live("rdh", "google_workspace", "refresh");
    assert.equal(f.calls.filter((c) => c.url === "https://oauth2.googleapis.com/token").length, 1, "the access token is cached until it nears expiry");
    const data = await f.json(await f.call("business/workspaces/rdh/data"));
    assert.equal(data.feeds.deadlines.rows[0].project, "Calendar event");
    const all = await f.everything();
    for (const secret of ["REFRESH-TOKEN-VALUE", "SECRET-CLIENT-VALUE", "ACCESS-TOKEN-VALUE", "Acme"]) assert.equal(all.includes(secret), false, secret);
  } finally { f.close(); }
});

it("a failed token refresh fails the refresh and is audited without any secret", async () => {
  const f = await fixture();
  try {
    f.secret("rdh", "microsoft_365", JSON.stringify({ client_id: "client-id-123456", refresh_token: "REFRESH-TOKEN-VALUE-2" }));
    await f.enable("rdh", "microsoft_365", ["calendar_read"]);
    await f.live("rdh", "microsoft_365", "connect", { config: {} });
    await f.live("rdh", "microsoft_365", "approve", { confirm: "CONNECT microsoft_365 rdh" });
    f.behaviour.fail = true;
    const res = await f.live("rdh", "microsoft_365", "refresh");
    assert.equal(res.status, 502);
    assert.equal((await f.json(res)).error, "token_refresh_failed");
    assert.equal((await f.everything()).includes("REFRESH-TOKEN-VALUE"), false);
    assert.ok(f.audits().some((a: any) => a.action === "oauth token refresh" && a.outcome === "bad_response"));
  } finally { f.close(); }
});

it("the website probe needs no credential, and write actions remain refused even for a connected integration", async () => {
  const f = await fixture();
  try {
    await f.enable("rdh", "uptime", ["availability_read"]);
    await f.live("rdh", "uptime", "connect", { config: { sites: ["https://example.test"] } });
    await f.live("rdh", "uptime", "approve", { confirm: "CONNECT uptime rdh" });
    await f.live("rdh", "uptime", "refresh");
    assert.deepEqual(f.calls[0]!.auth, {}, "no credential is sent to a site probe");
    for (const action of ["send_email", "deploy", "modify_repository", "execute_workflow", "write_calendar", "write_data"]) {
      assert.equal((await f.call("business/workspaces/rdh/actions", "POST", { adapter: "uptime", action })).status, 403, action);
    }
  } finally { f.close(); }
});

it("live routes are invisible to viewers, collectors and anonymous callers", async () => {
  const f = await fixture();
  try {
    assert.equal((await f.call("admin/viewers", "POST", { email: "viewer@localhost", password: "viewer-password-123" })).status, 200);
    const v = (await f.host.handle(new Request("http://localhost/api/v1/auth/login", { method: "POST", headers: { "x-mc-request": "1" }, body: JSON.stringify({ email: "viewer@localhost", password: "viewer-password-123" }) }))).headers.get("set-cookie")!.split(";")[0]!;
    for (const verb of ["connect", "approve", "refresh", "disconnect"]) {
      assert.equal((await f.host.handle(new Request(`http://localhost/api/v1/business/workspaces/rdh/live/github/${verb}`, { method: "POST", headers: { "x-mc-request": "1", cookie: v }, body: "{}" }))).status, 404, verb);
      assert.equal((await f.host.handle(new Request(`http://localhost/api/v1/business/workspaces/rdh/live/github/${verb}`, { method: "POST", headers: { "x-mc-request": "1" }, body: "{}" }))).status, 404, verb);
    }
  } finally { f.close(); }
});
