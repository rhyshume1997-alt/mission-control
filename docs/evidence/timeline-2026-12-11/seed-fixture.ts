// Seeds a DISPOSABLE data folder with a clearly labelled FIXTURE night, for the screenshots. Never run it on a real data folder.
// Usage: node docs/evidence/timeline-2026-12-11/seed-fixture.ts <empty-data-dir>
import { mkdirSync, readdirSync } from "node:fs";
import { loadConfig } from "../../../src/lib/mission/host/config.ts";
import { openDatabase } from "../../../src/lib/mission/host/db.ts";
import { lastNightRange } from "../../../src/lib/mission/timeline/range.ts";

const dir = process.argv[2];
if (!dir) throw new Error("data dir required");
mkdirSync(dir, { recursive: true });
if (readdirSync(dir).some((f) => f.endsWith(".sqlite"))) throw new Error("refusing to seed a folder that already has a database");
const db = openDatabase(loadConfig({ MC_DATA_DIR: dir } as NodeJS.ProcessEnv));
db.exec("pragma foreign_keys = OFF");
const { from } = lastNightRange(Date.now());
const M = 60_000;
const at = (min: number) => from + min * M;
for (const id of ["claude", "codex"]) db.prepare("insert into agents (id, template_id, name, status, policy, created_at, created_by) values (?,?,?,?,?,?,?)").run(id, "t", id, "active", "{}", 0, "FIXTURE");
const task = (id: string, agent: string, title: string, state: string, c: number, s: number | null, f: number | null) =>
  db.prepare("insert into agent_tasks (id, agent_id, title, input, kind, priority, state, max_attempts, base_delay_ms, timeout_ms, run_after, budget_id, budget_request, route, started_at, finished_at, created_at, created_by) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .run(id, agent, `FIXTURE: ${title}`, "", "fixture", 5, state, 1, 1, 1, 0, "b", "{}", '{"providerId":"worker-fixture"}', s === null ? null : at(s), f === null ? null : at(f), at(c), "FIXTURE");
task("fx-t1", "claude", "tidy the notes", "succeeded", 10, 12, 40);
task("fx-t2", "codex", "build the report", "succeeded", 30, 35, 90);
task("fx-t3", "claude", "overnight import", "failed", 100, 105, 160);
task("fx-t4", "codex", "long render (end never recorded)", "running", 200, 210, null);
task("fx-t5", "codex", "cancelled before it began", "cancelled", 220, null, 230);
db.prepare("insert into agent_approvals (id, task_id, action, digest, state, created_at, expires_at, decided_by, decided_at) values ('fx-a1','fx-t2','FIXTURE publish','d','granted',?,?,?,?)").run(at(60), at(75), "operator@localhost", at(64));
db.prepare("insert into agent_approvals (id, task_id, action, digest, state, created_at, expires_at, decided_by, decided_at) values ('fx-a2','fx-t3','FIXTURE delete files','d','denied',?,?,?,?)").run(at(120), at(135), "operator@localhost", at(124));
db.prepare("insert into agent_reviews (id, root_task_id, current_task_id, phase, max_revisions, author_route, brief, state, created_by, created_at, updated_at) values ('fx-r1','fx-t2','fx-t2','review',1,'codex','FIXTURE','accepted','FIXTURE',?,?)").run(at(91), at(110));
db.prepare("insert into workers (id, name, salt, secret_hash, created_at, created_by) values ('fx-w','FIXTURE desktop','s','h',0,'FIXTURE')").run();
db.prepare("insert into worker_leases (lease_id, task_id, attempt, worker_id, token_hash, executor, state, expires_at, deadline, created_at, ended_at, end_reason, max_log_bytes) values ('fx-l1','fx-t2',1,'fx-w','t','codex','completed',0,0,?,?,'finished',100)").run(at(36), at(89));
db.prepare("insert into network_outages (source, target, kind, started, ended) values ('FIXTURE-lenovo','router','ping',?,?)").run(at(300), at(312));
db.prepare("insert into resilience_backups (id, at, bytes, sha256, encrypted, file, created_by, verified_at, verify_ok) values ('fx-b1',?,1048576,'x',1,'f','FIXTURE',?,1)").run(at(360), at(362));
db.prepare("insert into sys_incidents (id, fingerprint, rule_id, rule_version, ruleset, severity, classification, title, subject, summary, evidence, action, state, occurrences, first_seen, last_seen, active, updated_at) values ('fx-s1','f','r',1,'1','medium','unusual_activity','FIXTURE: unfamiliar listening port','x','s','e','a','open',1,?,?,1,?)").run(at(420), at(420), at(420));
db.prepare("insert into platform_events (id, workspace, type, source, severity, observed_at, received_at, correlation_id, dedup_key, payload_version, payload) values ('fx-p1','home','sensor.offline','FIXTURE-ha','warning',?,?,'c','d',1,'{}')").run(at(250), at(262));
db.prepare("insert into audit_log (at, actor, action, detail) values (?,?,?,?)").run(at(5), "operator@localhost", "FIXTURE sign in", "fixture");
db.close();
console.log("seeded", dir);
