/**
 * Rollback compatibility: the PREVIOUS app version (a checkout given as the first argument, for example of 6932e79) is started against a database that version 9 has
 * migrated and written to. It must start and read the data that was already there. Local, throwaway data folder, no network.
 * Usage: node scripts/ozo-rollback-check.ts <previous app checkout> <output json>
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createMissionHost } from "../src/lib/mission/host/router.ts";

const [oldApp, out] = process.argv.slice(2);
if (!oldApp || !out) { console.error("Usage: node scripts/ozo-rollback-check.ts <previous app checkout> <output json>"); process.exit(2); }
const dataDir = mkdtempSync(join(tmpdir(), "ozo-rollback-"));
const PASSWORD = "fixture-rollback-pw-1";
const cfg = { dataDir, operatorEmail: "operator@localhost", operatorPassword: PASSWORD, previewSession: false, sessionMs: 3_600_000 };
let result: Record<string, unknown> = {};
try {
  // 1. Version 9 migrates a database and writes to it, including its own tables.
  const host = createMissionHost({ ...cfg, agentsLive: true, agentsWorkerLive: true, execAgent: "reviewer", execRepos: [{ id: "exec-test", project: "exec-test" }] });
  const login = await host.handle(new Request("http://localhost/api/v1/auth/login", { method: "POST", headers: { "x-mc-request": "1" }, body: JSON.stringify({ email: "operator@localhost", password: PASSWORD }) }));
  const cookie = login.headers.get("set-cookie")!.split(";")[0]!;
  const call = (path: string, method = "GET", body?: object) => host.handle(new Request("http://localhost/api/v1/" + path, { method, headers: { "x-mc-request": "1", cookie, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined }));
  await call("platform/modules/assistant", "PUT", { enabled: true, viewerRead: false });
  await call("workspace/projects/seed", "POST", {});
  const chatId = ((await (await call("workspace/chats", "POST", {})).json()) as any).chat.id as string;
  const sub = await call("workspace/relay/submit-work", "POST", { operation: "note", chatId, project: "Tolra", description: "chase the invoice on Friday", access: "read_only" });
  const approved = await call("workspace/relay/ozo-approve", "POST", { proposalId: ((await sub.json()) as any).id, chatId });
  const rows = (t: string) => Number((host.db.prepare(`select count(*) n from ${t}`).get() as { n: number }).n);
  const written = { chats: rows("ws_chats"), projects: rows("ws_projects"), v9Proposals: rows("ws_ozo_proposals"), v9Notes: rows("ws_ozo_tasks"), approveStatus: approved.status };
  host.close();
  // 2. The previous version starts on the same file and reads it.
  const script = `
    import { createMissionHost } from "./src/lib/mission/host/router.ts";
    const host = createMissionHost(${JSON.stringify({ ...cfg, agentsLive: true, agentsWorkerLive: true, execAgent: "reviewer", execRepos: [{ id: "exec-test", project: "exec-test" }] })});
    const login = await host.handle(new Request("http://localhost/api/v1/auth/login", { method: "POST", headers: { "x-mc-request": "1" }, body: JSON.stringify({ email: "operator@localhost", password: ${JSON.stringify(PASSWORD)} }) }));
    const cookie = login.headers.get("set-cookie").split(";")[0];
    const get = async (p) => { const r = await host.handle(new Request("http://localhost/api/v1/" + p, { headers: { "x-mc-request": "1", cookie } })); return { status: r.status, body: await r.json().catch(() => null) }; };
    const chats = await get("workspace/chats"), projects = await get("workspace/projects"), execs = await get("workspace/executions");
    const n = (t) => Number(host.db.prepare("select count(*) n from " + t).get().n);
    console.log("RESULT " + JSON.stringify({ loginStatus: login.status, chatsStatus: chats.status, chats: chats.body?.chats?.length ?? null, projectsStatus: projects.status, projects: projects.body?.projects?.length ?? null, executionsStatus: execs.status, v9TablesStillThere: n("ws_ozo_proposals"), v9NotesStillThere: n("ws_ozo_tasks") }));
    host.close();`;
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", script], { cwd: oldApp, encoding: "utf8", timeout: 120000 });
  const line = (child.stdout ?? "").split("\n").find((l) => l.startsWith("RESULT "));
  const previous = line ? JSON.parse(line.slice(7)) : null;
  const ok = !!previous && previous.loginStatus === 200 && previous.chatsStatus === 200 && previous.chats === written.chats && previous.projectsStatus === 200 && previous.projects === written.projects && previous.executionsStatus === 200;
  const refused = !line && /Database has unsupported migrations/.test(child.stderr ?? "");
  result = { ranAt: new Date().toISOString(), node: process.version, previousApp: oldApp, written, previousVersionSaw: previous, outcome: ok ? "the previous version starts and reads the existing data" : refused ? "the previous version refuses to start: Database has unsupported migrations (its downgrade protection)" : "the previous version failed for another reason", previousVersionStderr: line ? "" : (child.stderr ?? "").slice(0, 700), ok };
} finally {
  rmSync(dataDir, { recursive: true, force: true });
}
writeFileSync(out, JSON.stringify(result, null, 2));
console.log(JSON.stringify(result, null, 2));
process.exit(result.ok ? 0 : 1);
