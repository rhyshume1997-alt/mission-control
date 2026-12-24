import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { TABLET_ACCOUNT } from "../tablet/login.ts";
import { everyRoute } from "./route-probes.testkit.ts";
import { createMissionHost } from "./router.ts";

/** The tablet's own login: the owner makes it, it reads the tablet feed, and every other route refuses it. */
const OWNER = { email: "operator@localhost", password: "tablet-login-test-owner-pw" };
const PASSWORD = "tablet-login-test-tablet-pw";

async function setup() {
  const dataDir = mkdtempSync(join(tmpdir(), "tablet-login-"));
  const host = createMissionHost({ dataDir, operatorEmail: OWNER.email, operatorPassword: OWNER.password, previewSession: false, sessionMs: 3_600_000, agentsLive: true });
  const raw = (path: string, method = "GET", headers: Record<string, string> = {}, body?: unknown) =>
    host.handle(new Request(`http://localhost/api/v1/${path}`, { method, headers: { "x-mc-request": "1", "sec-fetch-site": "same-origin", ...headers }, body: method === "GET" || method === "HEAD" ? undefined : JSON.stringify(body ?? {}) }));
  const signIn = async (email: string, password: string) => {
    const r = await raw("auth/login", "POST", {}, { email, password });
    return { status: r.status, cookie: r.headers.get("set-cookie")?.split(";")[0] ?? "" };
  };
  const as = (cookie: string) => (path: string, method = "GET", body?: unknown) => raw(path, method, { cookie }, body);
  const owner = as((await signIn(OWNER.email, OWNER.password)).cookie);
  return { host, raw, signIn, as, owner, close: () => { host.close(); rmSync(dataDir, { recursive: true, force: true }); } };
}

describe("the tablet login", () => {
  it("does not exist until the owner makes it, then reads the feed and says it is a tablet", async () => {
    const f = await setup();
    try {
      assert.equal((await f.signIn(TABLET_ACCOUNT, PASSWORD)).status, 401);
      assert.deepEqual(await (await f.owner("tablet/login")).json(), { exists: false, setAt: null, signedIn: 0 });
      assert.equal((await f.owner("tablet/login", "POST", { password: PASSWORD })).status, 200);
      const { status, cookie } = await f.signIn(TABLET_ACCOUNT, PASSWORD);
      assert.equal(status, 200);
      const tablet = f.as(cookie);
      assert.equal((await tablet("tablet/feed")).status, 200);
      const session = (await (await tablet("auth/session")).json()) as { role: string; tablet?: boolean };
      assert.equal(session.role, "viewer");
      assert.equal(session.tablet, true);
      assert.equal(((await (await f.owner("tablet/login")).json()) as { signedIn: number }).signedIn, 1);
      assert.equal("tablet" in ((await (await f.owner("auth/session")).json()) as object), false);
    } finally { f.close(); }
  });

  it("is refused on every other route, known or not, and changes nothing", async () => {
    const f = await setup();
    try {
      await f.owner("tablet/login", "POST", { password: PASSWORD });
      const tablet = f.as((await f.signIn(TABLET_ACCOUNT, PASSWORD)).cookie);
      const dump = () => JSON.stringify((f.host.db.prepare("select name from sqlite_schema where type = 'table' order by name").all() as { name: string }[]).map((t) => [t.name, f.host.db.prepare(`select count(*) as n from "${t.name}"`).get()]));
      const before = dump();
      const own = new Set(["GET health", "GET auth/session", "POST auth/login", "POST auth/logout"]);
      const routes = [...everyRoute, ["GET", "energy"], ["GET", "timeline"], ["GET", "integrations/overview"], ["GET", "briefing"], ["GET", "sys/findings"], ["GET", "a-route-added-later"], ["HEAD", "state"], ["GET", "state/"], ["POST", "tablet/feed"], ["DELETE", "tablet/feed"]] as [string, string][];
      let refused = 0;
      for (const [method, path] of routes) {
        if (own.has(`${method} ${path}`)) continue;
        assert.equal((await tablet(path, method)).status, 403, `${method} ${path}`);
        refused += 1;
      }
      assert.ok(refused > 100, `${refused} routes probed`);
      assert.equal(dump(), before);
      assert.equal((await tablet("tablet/feed")).status, 200, "still signed in");
    } finally { f.close(); }
  });

  it("can be managed only by the owner", async () => {
    const f = await setup();
    try {
      for (const [method, path] of [["GET", "tablet/login"], ["POST", "tablet/login"], ["POST", "tablet/login/remove"]] as const) {
        assert.equal((await f.raw(path, method, {}, { password: PASSWORD })).status, 404, `anonymous ${path}`);
      }
      const plain = { email: "viewer@localhost", password: "tablet-login-plain-viewer-pw" };
      assert.equal((await f.owner("admin/viewers", "POST", plain)).status, 200);
      const viewer = f.as((await f.signIn(plain.email, plain.password)).cookie);
      assert.equal((await viewer("tablet/login", "POST", { password: PASSWORD })).status, 404);
      assert.equal((await viewer("tablet/feed")).status, 403, "an ordinary viewer gains nothing");
      assert.equal((await f.owner("admin/viewers", "POST", { email: TABLET_ACCOUNT.toUpperCase(), password: PASSWORD })).status, 400, "the account name is reserved");
      assert.equal((await f.owner("tablet/login", "DELETE")).status, 404);
    } finally { f.close(); }
  });

  it("refuses a short password and the owner's own", async () => {
    const f = await setup();
    try {
      for (const [password, error] of [["short", "password_length"], [undefined, "password_length"], ["x".repeat(201), "password_length"], [OWNER.password, "same_as_owner"]]) {
        const r = await f.owner("tablet/login", "POST", { password });
        assert.equal(r.status, 400);
        assert.deepEqual(await r.json(), { error });
      }
      assert.equal(((await (await f.owner("tablet/login")).json()) as { exists: boolean }).exists, false);
    } finally { f.close(); }
  });

  it("signs every tablet out when the password changes or the login is removed", async () => {
    const f = await setup();
    try {
      await f.owner("tablet/login", "POST", { password: PASSWORD });
      const first = f.as((await f.signIn(TABLET_ACCOUNT, PASSWORD)).cookie);
      await f.owner("tablet/login", "POST", { password: `${PASSWORD}-2` });
      assert.equal((await first("tablet/feed")).status, 401);
      assert.equal((await f.signIn(TABLET_ACCOUNT, PASSWORD)).status, 401, "the old password stops working");
      const second = f.as((await f.signIn(TABLET_ACCOUNT, `${PASSWORD}-2`)).cookie);
      assert.equal((await second("tablet/feed")).status, 200);
      assert.deepEqual(await (await f.owner("tablet/login/remove", "POST")).json(), { exists: false, setAt: null, signedIn: 0 });
      assert.equal((await second("tablet/feed")).status, 401);
      assert.equal((await f.signIn(TABLET_ACCOUNT, `${PASSWORD}-2`)).status, 401);
      assert.equal((await f.owner("state")).status, 200, "the owner stays signed in");
      const audit = JSON.stringify(f.host.db.prepare("select action, detail from audit_log").all());
      assert.match(audit, /Tablet login created/);
      assert.ok(!audit.includes(PASSWORD), "no password in the audit log");
    } finally { f.close(); }
  });
});
