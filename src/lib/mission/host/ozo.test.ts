import assert from "node:assert/strict";
import { mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, it } from "node:test";
import { inferenceLimits, ozoAbilities, personalities, systemPrompt } from "../ozo/policy.ts";
import { createMissionHost, type MissionHost } from "./router.ts";
import { applyMigrations, restoreData, writeBackupFile } from "./db.ts";
import {
  configuredOllama,
  readChat,
  verifyOllamaPeer,
  allowsOllamaResponse,
  type ChatMessage,
  type OzoProvider,
} from "./ozo-provider.ts";
import type { OzoOptions } from "./ozo-router.ts";
import { createInferenceLease } from "./inference-lease.ts";
import { hashPassword } from "./crypto.ts";

const fixtureModel = { name: "fixture:local", digest: "a".repeat(64) };
const password = "fixture-password-only";
const secret = "fixture-sensitive-never-in-audit";
const input = (prompt = "fixture question") => ({
  requestKey: crypto.randomUUID(),
  prompt,
  critical: false,
  memories: [] as { id: string; version: number }[],
});
const defaults = {
  title: "Fixture conversation",
  model: fixtureModel.name,
  personality: "classic",
  detail: "standard",
  useMemory: false,
};

function fakeProvider(
  chat: OzoProvider["chat"] = async (_model, _messages, hooks) => {
    hooks.started();
    hooks.delta("Fixture answer");
    hooks.terminated();
  },
): OzoProvider {
  return { models: async () => [fixtureModel], chat };
}

const terminal = {
  model: fixtureModel.name,
  message: { role: "assistant", content: "Final text" },
  done: true,
  done_reason: "stop",
  eval_count: 3,
  prompt_eval_count: 7,
};

function ndjson(value: unknown) {
  return JSON.stringify(value) + "\n";
}

async function* chunks(...pieces: string[]) {
  for (const piece of pieces) yield Buffer.from(piece);
}

function controlledProvider() {
  let hooks: Parameters<OzoProvider["chat"]>[2] | undefined;
  let stop: (() => void) | undefined;
  let calls = 0;
  const provider = fakeProvider(async (_model, _messages, callbacks) => {
    calls += 1;
    hooks = callbacks;
    hooks.started();
    await new Promise<void>((resolve) => {
      stop = resolve;
    });
  });
  return {
    provider,
    get hooks() {
      assert.ok(hooks);
      return hooks;
    },
    get calls() {
      return calls;
    },
    ack() {
      hooks?.terminated();
      stop?.();
    },
    lost() {
      stop?.();
    },
  };
}

describe("Ozo private host", () => {
  let dir: string;
  let host: MissionHost;
  let cookie: string;

  function boot(options: OzoOptions = { provider: fakeProvider() }) {
    host = createMissionHost(
      {
        dataDir: dir,
        previewSession: false,
        operatorEmail: "operator@localhost",
        operatorPassword: password,
        sessionMs: 3600_000,
      },
      { timing: { inactivityMs: 500, overallMs: 1500, recheckMs: 10 }, ...options },
    );
  }

  function call(
    path: string,
    method = "GET",
    data?: unknown,
    session = cookie,
    fields?: HeadersInit,
  ) {
    const headers = new Headers(fields);
    if (session) headers.set("cookie", session);
    if (method !== "GET" && !headers.has("x-mc-request")) headers.set("x-mc-request", "1");
    return host.handle(
      new Request(`http://127.0.0.1/api/v1/${path}`, {
        method,
        headers,
        body: data === undefined ? undefined : JSON.stringify(data),
      }),
    );
  }

  async function signIn(email = "operator@localhost") {
    const response = await call("auth/login", "POST", { email, password }, "");
    assert.equal(response.status, 200);
    return response.headers.get("set-cookie")!.split(";")[0]!;
  }

  async function provision(options?: OzoOptions) {
    boot(options);
    cookie = await signIn();
    const result = await call("platform/modules/assistant", "PUT", {
      enabled: true,
      viewerRead: true,
    });
    assert.equal(result.status, 200);
  }

  async function createChat(override = {}, session = cookie) {
    const response = await call("ozo/conversations", "POST", { ...defaults, ...override }, session);
    assert.equal(response.status, 201, await response.clone().text());
    return (await response.json()).id as string;
  }

  const resource = (id: string, action = "") => `ozo/conversations/${id}${action}`;

  async function begin(id: string, data = input()) {
    const response = await call(resource(id, "/generate"), "POST", data);
    assert.equal(
      response.status,
      200,
      await (response.status === 200 ? Promise.resolve("") : response.clone().text()),
    );
    assert.match(response.headers.get("content-type")!, /ndjson/);
    const reader = response.body!.getReader();
    const first = await reader.read();
    assert.match(Buffer.from(first.value!).toString(), /"type":"accepted"/);
    return reader;
  }

  async function remaining(reader: ReadableStreamDefaultReader<Uint8Array>) {
    let result = "";
    while (true) {
      const next = await reader.read();
      if (next.done) return result;
      result += Buffer.from(next.value).toString();
    }
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ozo-test-"));
  });
  afterEach(() => {
    host?.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("saves history, searches message text, renames, paginates, retries idempotently and deletes", async () => {
    await provision();
    const id = await createChat();
    const data = input(secret);
    const response = await call(resource(id, "/generate"), "POST", data);
    assert.match(await response.text(), /"type":"completed"/);
    const repeat = await call(resource(id, "/generate"), "POST", data);
    assert.equal((await repeat.json()).duplicate, true);
    assert.equal(
      (await call(resource(id, "/generate"), "POST", { ...data, prompt: "changed" })).status,
      409,
    );
    const history = await (await call(resource(id))).json();
    assert.equal(history.rows.length, 1);
    assert.equal(history.rows[0].prompt, secret);
    assert.equal(history.rows[0].model_digest, fixtureModel.digest);
    assert.equal((await (await call("ozo/conversations?q=" + secret)).json()).rows[0].id, id);
    assert.equal((await (await call("ozo/conversations?page=1")).json()).rows.length, 0);
    assert.equal(
      (
        await call(resource(id), "PUT", {
          ...defaults,
          title: "Renamed",
          personality: "chaos",
          detail: "brief",
        })
      ).status,
      200,
    );
    const snapshot = join(dir, "backup.sqlite");
    await writeBackupFile(host.db, snapshot);
    const backup = new DatabaseSync(snapshot);
    assert.equal(
      backup.prepare("select title from ozo_chats where id = ?").get(id)?.title,
      "Renamed",
    );
    backup.close();
    restoreData(host.db, snapshot, dir);
    assert.equal(host.db.prepare("select prompt from ozo_turns").get()?.prompt, secret);
    cookie = await signIn();
    assert.equal((await call(resource(id), "DELETE")).status, 200);
    assert.equal((await call(resource(id))).status, 404);
    const audit = JSON.stringify(host.db.prepare("select * from audit_log").all());
    assert.ok(!audit.includes(secret));
  });

  it("keeps saved history available offline without inference and does not accept collector or viewer sessions", async () => {
    await provision({ provider: undefined });
    const id = await createChat();
    assert.equal((await call(resource(id))).status, 200);
    assert.equal((await call(resource(id, "/generate"), "POST", input())).status, 503);
    assert.deepEqual(await (await call("ozo/models")).json(), { models: [], status: "offline" });
    assert.equal(
      (await call(resource(id), "GET", undefined, "", { authorization: "Bearer fixture" })).status,
      401,
    );
    assert.equal(
      (await call("admin/viewers", "POST", { email: "viewer@localhost", password })).status,
      200,
    );
    const viewer = await signIn("viewer@localhost");
    assert.equal((await call(resource(id), "GET", undefined, viewer)).status, 404);
    const other = crypto.randomUUID();
    host.db
      .prepare("insert into users values (?,?,?,'operator',?)")
      .run(other, "other@localhost", hashPassword(password), Date.now());
    assert.equal(
      (await call(resource(id), "GET", undefined, await signIn("other@localhost"))).status,
      404,
    );
    assert.equal(
      (
        await call("ozo/conversations", "POST", defaults, cookie, {
          origin: "https://other.invalid",
        })
      ).status,
      403,
    );
    assert.equal((await call("ozo/conversations?workspace=elsewhere")).status, 404);
    assert.equal(
      (await call("ozo/conversations", "POST", { ...defaults, model: "https://example.invalid" }))
        .status,
      400,
    );
  });

  it("cancels a revoked session during streaming and discards undelivered data", async () => {
    const fixture = controlledProvider();
    await provision({ provider: fixture.provider });
    const id = await createChat();
    const reader = await begin(id);
    assert.equal((await call("auth/logout", "POST", {})).status, 200);
    fixture.hooks.delta(secret);
    const streamed = await remaining(reader);
    assert.match(streamed, /"type":"cancelled"/);
    assert.ok(!streamed.includes(secret));
    assert.equal(host.db.prepare("select reply from ozo_turns").get()?.reply, "");
    assert.ok(host.db.prepare("select generation from ozo_fence").get()?.generation);
    fixture.ack();
  });

  it("rejects simultaneous generations and retains a cancelled generation fence across restart", async () => {
    const fixture = controlledProvider();
    await provision({ provider: fixture.provider });
    const id = await createChat();
    const reader = await begin(id);
    assert.equal((await call(resource(id, "/generate"), "POST", input())).status, 409);
    assert.equal(fixture.calls, 1);
    assert.equal((await call(resource(id, "/cancel"), "POST", {})).status, 200);
    assert.match(await remaining(reader), /"type":"cancelled"/);
    assert.equal(fixture.hooks.signal.aborted, true);
    fixture.lost();
    assert.equal((await (await call("ozo/status")).json()).generation, "quarantined");
    host.close();
    boot();
    assert.equal((await call(resource(id, "/generate"), "POST", input())).status, 409);
    assert.equal((await (await call("ozo/status")).json()).generation, "quarantined");
  });

  it("cancels during model preflight without sending a prompt or reserving a turn", async () => {
    let reached: () => void = () => {};
    let resume: () => void = () => {};
    const waiting = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const paused = new Promise<void>((resolve) => {
      resume = resolve;
    });
    let calls = 0;
    await provision({
      provider: {
        models: async () => {
          reached();
          await paused;
          return [fixtureModel];
        },
        chat: async () => {
          calls += 1;
        },
      },
    });
    const id = await createChat();
    const request = call(resource(id, "/generate"), "POST", input());
    await waiting;
    assert.equal((await call(resource(id, "/cancel"), "POST", {})).status, 200);
    resume();
    assert.deepEqual(await (await request).json(), { error: "ozo_cancelled" });
    assert.equal(calls, 0);
    assert.equal((await (await call(resource(id))).json()).rows.length, 0);
  });

  it("releases the fence only after delayed confirmation", async () => {
    const fixture = controlledProvider();
    await provision({ provider: fixture.provider });
    const id = await createChat();
    const reader = await begin(id);
    fixture.hooks.delta("Saved partial");
    await reader.cancel();
    assert.equal((await (await call("ozo/status")).json()).generation, "quarantined");
    fixture.ack();
    assert.equal((await (await call("ozo/status")).json()).generation, "idle");
    assert.equal((await (await call(resource(id))).json()).rows[0].reply, "Saved partial");
  });

  it("cancels when a selected memory is deleted and keeps unselected memory out of context", async () => {
    const fixture = controlledProvider();
    let sent: ChatMessage[] = [];
    await provision({
      provider: {
        ...fixture.provider,
        chat: async (name, messages, hooks) => {
          sent = messages;
          await fixture.provider.chat(name, messages, hooks);
        },
      },
    });
    const id = await createChat({ useMemory: true });
    assert.equal(
      (await call("ozo/memories", "POST", { text: secret, category: "fact", confirmed: true }))
        .status,
      409,
    );
    await call("ozo/memory-settings", "PUT", { enabled: true });
    const item = { text: secret, category: "fact", confirmed: true };
    assert.equal((await call("ozo/memories", "POST", { ...item, confirmed: false })).status, 400);
    const selected = await (await call("ozo/memories", "POST", item)).json();
    await call("ozo/memories", "POST", { ...item, text: "different private memory" });
    const reader = await begin(id, { ...input(), memories: [selected] });
    assert.ok(sent.some((entry) => entry.role === "user" && entry.content.includes(secret)));
    assert.ok(!JSON.stringify(sent).includes("different private memory"));
    fixture.hooks.delta("before forget");
    await call(`ozo/memories/${selected.id}`, "DELETE");
    assert.match(await remaining(reader), /"type":"cancelled"/);
    const response = await (await call(resource(id))).json();
    assert.equal(response.rows[0].reply, "");
    assert.deepEqual(JSON.parse(response.rows[0].memories), [selected.id]);
    fixture.ack();
    assert.equal(
      (await call(resource(id, "/generate"), "POST", { ...input(), memories: [selected] })).status,
      404,
    );
  });

  it("rejects a stale memory version before dispatch or persistence", async () => {
    const fixture = controlledProvider();
    await provision({ provider: fixture.provider });
    const id = await createChat({ useMemory: true });
    await call("ozo/memory-settings", "PUT", { enabled: true });
    const item = { text: "Original", category: "fact", confirmed: true };
    const original = await (await call("ozo/memories", "POST", item)).json();
    const edit = await (
      await call(`ozo/memories/${original.id}`, "PUT", { ...item, text: "Updated" })
    ).json();
    assert.ok(edit.version > original.version);
    const response = await call(resource(id, "/generate"), "POST", {
      ...input(),
      memories: [original],
    });
    assert.equal(response.status, 409);
    assert.equal((await response.json()).error, "ozo_memory_changed");
    assert.equal(fixture.calls, 0);
    assert.equal((await (await call(resource(id))).json()).rows.length, 0);
  });

  it("quarantines an interrupted generation on module revocation", async () => {
    const fixture = controlledProvider();
    await provision({ provider: fixture.provider });
    const id = await createChat();
    const reader = await begin(id);
    await call("platform/modules/assistant", "PUT", { enabled: false, viewerRead: false });
    fixture.hooks.delta(secret);
    const body = await remaining(reader);
    assert.match(body, /"type":"cancelled"/);
    assert.ok(!body.includes(secret));
    assert.equal((await call(resource(id))).status, 404);
    fixture.ack();
  });

  it("does not recreate deleted conversations when late provider data arrives", async () => {
    const fixture = controlledProvider();
    await provision({ provider: fixture.provider });
    const id = await createChat();
    const reader = await begin(id);
    await call(resource(id), "DELETE");
    fixture.hooks.delta("late");
    fixture.ack();
    assert.match(await remaining(reader), /"type":"cancelled"/);
    assert.equal((await call(resource(id))).status, 404);
    assert.equal(Number(host.db.prepare("select count(*) as n from ozo_turns").get()?.n), 0);
  });

  it("counts reservations and partial output, enforcing tenant, global and tracked-disk ceilings", async () => {
    const fixture = controlledProvider();
    await provision({
      provider: fixture.provider,
      budgets: { operatorBytes: 21_000, globalBytes: 18_800, diskBytes: 4_000_000 },
    });
    const id = await createChat();
    const reader = await begin(id);
    const reserved = (await (await call("ozo/status")).json()).resources;
    assert.ok(reserved.operatorBytes >= inferenceLimits.outputBytes);
    assert.ok(reserved.globalBytes >= reserved.operatorBytes);
    await call("ozo/memory-settings", "PUT", { enabled: true });
    assert.equal(
      (
        await call("ozo/memories", "POST", {
          text: "x".repeat(1024),
          confirmed: true,
          category: "fact",
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await call("ozo/memories", "POST", {
          text: "x".repeat(1024),
          confirmed: true,
          category: "fact",
        })
      ).status,
      507,
    );
    fixture.hooks.delta("partial reply");
    await call(resource(id, "/cancel"), "POST", {});
    await remaining(reader);
    fixture.ack();
    const released = (await (await call("ozo/status")).json()).resources;
    assert.ok(released.operatorBytes < reserved.operatorBytes);
    assert.equal(host.db.prepare("select reply from ozo_turns").get()?.reply, "partial reply");
    const sparse = join(dir, "pre-restore.sqlite");
    writeFileSync(sparse, "");
    truncateSync(sparse, 4_000_000);
    assert.equal((await call("ozo/conversations", "POST", defaults)).status, 507);
  });

  it("refuses an output reservation at the per-operator budget even with global room", async () => {
    const fixture = controlledProvider();
    await provision({
      provider: fixture.provider,
      budgets: {
        operatorBytes: 16_000,
        globalBytes: 100_000,
        diskBytes: 4_000_000,
      },
    });
    const id = await createChat();
    assert.equal((await call(resource(id, "/generate"), "POST", input())).status, 507);
    assert.equal(fixture.calls, 0);
    assert.equal((await (await call(resource(id))).json()).rows.length, 0);
  });

  it("retains the durable fence across restart after an ambiguous terminal stream", async () => {
    await provision({
      provider: fakeProvider(async (model, _messages, hooks) => {
        hooks.started();
        await readChat(chunks(ndjson(terminal), "{invalid}\n"), model, hooks);
      }),
    });
    const id = await createChat();
    const reader = await begin(id);
    const body = await remaining(reader);
    assert.match(body, /"type":"failed"/);
    assert.doesNotMatch(body, /Final text/);
    const fence = host.db.prepare("select generation from ozo_fence").get()?.generation;
    assert.equal(typeof fence, "string");
    host.close();
    boot();
    assert.equal(host.db.prepare("select generation from ozo_fence").get()?.generation, fence);
    assert.equal((await (await call("ozo/status")).json()).generation, "quarantined");
    assert.equal((await call(resource(id, "/generate"), "POST", input())).status, 409);
  });

  it("holds the fence until a valid terminal body ends and releases it exactly once", async () => {
    let endBody = () => {};
    let terminalRead = () => {};
    const waitForEnd = new Promise<void>((resolve) => {
      endBody = resolve;
    });
    const atTerminal = new Promise<void>((resolve) => {
      terminalRead = resolve;
    });
    await provision({
      provider: fakeProvider(async (model, _messages, hooks) => {
        hooks.started();
        async function* body() {
          yield Buffer.from(ndjson(terminal));
          terminalRead();
          await waitForEnd;
        }
        await readChat(body(), model, hooks);
      }),
    });
    host.db.exec(`create temp table fence_releases(id text);
      create temp trigger count_fence_release after delete on main.ozo_fence
      begin insert into fence_releases values (old.generation); end;`);
    const id = await createChat();
    const reader = await begin(id);
    await atTerminal;
    const fence = host.db.prepare("select generation from ozo_fence").get()?.generation;
    assert.equal(typeof fence, "string");
    assert.deepEqual(host.db.prepare("select id from fence_releases").all(), []);
    endBody();
    const body = await remaining(reader);
    assert.match(body, /Final text/);
    assert.match(body, /"type":"completed"/);
    assert.equal(host.db.prepare("select generation from ozo_fence").get(), undefined);
    assert.deepEqual(
      host.db
        .prepare("select id from fence_releases")
        .all()
        .map((row) => row.id),
      [fence],
    );
  });

  it("recovers unfinished turns while retaining the durable provider fence", async () => {
    await provision();
    const id = await createChat();
    await (await call(resource(id, "/generate"), "POST", input())).text();
    const row = host.db.prepare("select id from ozo_turns").get();
    host.db
      .prepare("update ozo_turns set status = 'pending', reservation = ?")
      .run(inferenceLimits.outputBytes);
    host.db.prepare("insert into ozo_fence values (1,?,?)").run(String(row?.id), Date.now());
    host.close();
    boot();
    const stored = host.db.prepare("select status,reservation from ozo_turns").get();
    assert.equal(stored?.status, "interrupted");
    assert.equal(stored?.reservation, 0);
    assert.equal((await (await call("ozo/status")).json()).generation, "quarantined");
  });

  it("sanitises provider failures and preserves the fence after malformed data or timeouts", async (context) => {
    const errors = context.mock.method(console, "error", () => {});
    const warnings = context.mock.method(console, "warn", () => {});
    await provision({
      provider: fakeProvider(async (_name, _messages, hooks) => {
        hooks.started();
        throw new Error(secret);
      }),
    });
    const id = await createChat();
    const response = await call(resource(id, "/generate"), "POST", input(secret));
    const body = await response.text();
    assert.match(body, /"type":"failed"/);
    assert.ok(!body.includes(secret));
    assert.ok(!JSON.stringify(await (await call("ozo/status")).json()).includes(secret));
    assert.ok(!JSON.stringify(host.db.prepare("select * from audit_log").all()).includes(secret));
    assert.ok(!(await (await call("fleet")).text()).includes(secret));
    assert.ok(!(await (await call("platform/resources")).text()).includes(secret));
    assert.ok(!JSON.stringify(errors.mock.calls.map((entry) => entry.arguments)).includes(secret));
    assert.ok(
      !JSON.stringify(warnings.mock.calls.map((entry) => entry.arguments)).includes(secret),
    );
    assert.equal((await call(resource(id, "/generate"), "POST", input())).status, 409);
  });

  it("behaves predictably when connection work never acknowledges termination", async () => {
    const fixture = controlledProvider();
    await provision({
      provider: fixture.provider,
      timing: { inactivityMs: 40, overallMs: 150, recheckMs: 10 },
    });
    const id = await createChat();
    const reader = await begin(id);
    assert.match(await remaining(reader), /"type":"failed"/);
    assert.equal(fixture.hooks.signal.aborted, true);
    assert.equal((await call(resource(id, "/generate"), "POST", input())).status, 409);
    fixture.lost();
  });

  it("applies the additive migration to a v0.2-shaped disposable snapshot", async () => {
    await provision();
    const baseline = join(dir, "baseline.sqlite");
    await writeBackupFile(host.db, baseline);
    const db = new DatabaseSync(baseline);
    try {
      db.exec(`drop table ozo_fence; drop table ozo_turns; drop table ozo_chats; drop table ozo_preferences; drop table ozo_memories;
        drop table network_policy; drop table network_outages; drop table network_hourly;
      drop table network_samples; drop table network_reports; drop table network_speed_runs;
      drop table hardware_samples; drop table hardware_hourly; drop table hardware_state; drop table hardware_buckets;
      drop table hardware_epochs; drop table hardware_events; drop table hardware_meta;
      drop table business_snapshots; drop table business_live; drop table commissioning_records; drop table resilience_gates; drop table resilience_rotations; drop table resilience_incident_events; drop table resilience_incidents; drop table resilience_backups;
      drop table business_audit; drop table business_integrations; drop table business_workspaces;
      drop table commissioning_events; drop table commissioning_signoffs; drop table worker_checkpoints; drop table worker_logs; drop table worker_leases; drop table worker_enrolments; drop table workers; drop table ws_fts; drop table ws_artefacts; drop table ws_sources; drop table ws_tool_calls; drop table ws_events; drop table ws_steps; drop table ws_missions; drop table ws_settings; drop table ws_usage; drop table ws_memories; drop table ws_messages; drop table ws_chats; drop table ws_projects; drop table agent_reviews; drop table agent_schedule_slots; drop table agent_memories; drop table agent_messages; drop table agent_profile_versions; drop table agent_profiles; drop table agent_groups; drop table agent_actions; drop table agent_handovers; drop table agent_roles; drop table agent_providers; drop table agent_runs; drop table agent_events; drop table agent_approvals; drop table agent_reservations; drop table agent_task_deps; drop table agent_tasks; drop table agent_budgets; drop table agents; drop table agent_control; drop table agent_gates;
      drop table ai_runtimes; drop table ai_gates; drop table ai_snapshots; drop table ai_events; drop table ai_perf;
      delete from schema_migrations where name in ('0004_network.sql','0005_hardware.sql','0006_hardware_epochs.sql','0007_local_ai.sql','0008_agents.sql','0009_business.sql','0010_resilience.sql','0011_commissioning.sql','0012_business_live.sql','0013_workflows.sql','0014_commissioning_sequence.sql','0015_workforce.sql','0016_workers.sql','0017_reviews.sql','0018_workspace.sql');
      delete from schema_migrations where name = '0003_ozo.sql';`);
      assert.deepEqual(applyMigrations(db), ["0003_ozo.sql", "0004_network.sql", "0005_hardware.sql", "0006_hardware_epochs.sql", "0007_local_ai.sql", "0008_agents.sql", "0009_business.sql", "0010_resilience.sql", "0011_commissioning.sql", "0012_business_live.sql", "0013_workflows.sql", "0014_commissioning_sequence.sql", "0015_workforce.sql", "0016_workers.sql", "0017_reviews.sql", "0018_workspace.sql"]);
      assert.deepEqual(applyMigrations(db), []);
      assert.equal(db.prepare("select count(*) as n from users").get()?.n, 1);
      assert.equal(db.prepare("pragma integrity_check").get()?.integrity_check, "ok");
    } finally {
      db.close();
    }
  });

  it("holds the shared inference lease while generating, then unloads the warm model under resource pressure", async () => {
    const lease = createInferenceLease();
    const unloaded: string[] = [];
    let pressure: string | null = null;
    let leaseDuringChat: string[] = [];
    await provision({
      inference: lease,
      pressure: () => pressure,
      pressureCheckMs: 20,
      provider: {
        models: async () => [fixtureModel],
        chat: async (_model, _messages, hooks) => {
          hooks.started();
          leaseDuringChat = lease.holders().map((h) => h.kind);
          assert.equal(lease.tryAcquireAgent("agent-task"), false);
          hooks.delta("Fixture answer");
          hooks.terminated();
        },
        unload: async (model) => {
          unloaded.push(model);
        },
      },
    });
    const id = await createChat();
    const response = await call(resource(id, "/generate"), "POST", input());
    assert.match(await response.text(), /"type":"completed"/);
    assert.deepEqual(leaseDuringChat, ["ozo"]);
    assert.equal(lease.busy(), false);
    await new Promise((r) => setTimeout(r, 80));
    assert.deepEqual(unloaded, [], "no pressure, so the model stays warm");
    pressure = "only 3.1 GB of RAM free on the desktop";
    await new Promise((r) => setTimeout(r, 120));
    assert.deepEqual(unloaded, [fixtureModel.name]);
    await new Promise((r) => setTimeout(r, 80));
    assert.deepEqual(unloaded, [fixtureModel.name], "unloaded once, not repeatedly");
    const audit = host.db.prepare("select action, detail from audit_log where action like 'Ozo model unloaded%'").all();
    assert.equal(audit.length, 1);
  });

  it("attaches the host's own agent activity digest as untrusted data, only when the owner asks", async () => {
    const seen: string[] = [];
    await provision({
      provider: {
        models: async () => [fixtureModel],
        chat: async (_model, messages, hooks) => {
          hooks.started();
          seen.push(String(messages[messages.length - 1]?.content ?? ""));
          hooks.delta("Fixture summary");
          hooks.terminated();
        },
      },
    });
    const id = await createChat();
    let response = await call(resource(id, "/generate"), "POST", input("plain question"));
    assert.match(await response.text(), /"type":"completed"/);
    assert.equal(seen[0], "plain question", "no activity unless the owner asks");
    response = await call(resource(id, "/generate"), "POST", { ...input("summarise the agents"), agentActivity: true });
    assert.match(await response.text(), /"type":"completed"/);
    const turn = JSON.parse(seen[1]!) as { request: string; untrusted_agent_activity: string };
    assert.equal(turn.request, "summarise the agents");
    assert.match(turn.untrusted_agent_activity, /^Agents: \d+\. Runs in the last 24 h: \d+/);
    assert.equal(seen.length, 2);
  });

  it("refuses an agent activity request when the host has no activity to give", async () => {
    await provision({
      agentActivity: () => null,
      provider: { models: async () => [fixtureModel], chat: async () => assert.fail("must not generate") },
    });
    const id = await createChat();
    const response = await call(resource(id, "/generate"), "POST", { ...input("summarise"), agentActivity: true });
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), { error: "ozo_agent_activity_unavailable" });
  });
});

it("separates personality and detail, with identical critical-incident policy across presets", () => {
  assert.deepEqual(Object.values(personalities), [
    "Classic Ozo",
    "Professional Ozo",
    "Chaos Ozo",
    "Silent Ninja",
  ]);
  const classic = systemPrompt("classic", "standard", false);
  assert.match(classic, /British humour/);
  // Every persona, critical or not, carries the same honest list of abilities, so a joke never becomes a claim.
  for (const preset of Object.keys(personalities) as (keyof typeof personalities)[]) {
    for (const critical of [false, true]) {
      const prompt = systemPrompt(preset, "standard", critical);
      assert.ok(prompt.includes(ozoAbilities), `${preset} critical=${critical}`);
      assert.match(prompt, /cannot do: run commands, change settings/);
      assert.match(prompt, /manage schedules, send messages/);
      assert.match(prompt, /Never invent abilities/);
      assert.doesNotMatch(prompt, /exceptionally capable/);
    }
  }
  assert.notEqual(classic, systemPrompt("chaos", "standard", false));
  assert.notEqual(classic, systemPrompt("classic", "brief", false));
  for (const preset of Object.keys(personalities) as (keyof typeof personalities)[]) {
    assert.equal(
      systemPrompt(preset, "standard", true),
      systemPrompt("professional", "standard", true),
    );
  }
});

it("requires explicit provider configuration and rejects public and loopback destinations", () => {
  assert.equal(configuredOllama({}), undefined);
  for (const address of ["8.8.8.8", "127.0.0.1", "::1", "192.0.2.2"]) {
    assert.throws(
      () =>
        configuredOllama({
          MC_OZO_INFERENCE: "1",
          MC_OZO_HOST: "ozo.home.internal",
          MC_OZO_IPV4: address,
        }),
      /private transport/,
    );
  }
});

it("validates deterministic NDJSON fixtures and rejects malformed, truncated, remote, oversized and tool output", async () => {
  let answer = "";
  let done = 0;
  const hooks = {
    signal: new AbortController().signal,
    started() {},
    activity() {},
    delta: (text: string) => {
      answer += text;
    },
    terminated: () => {
      done += 1;
    },
  };
  async function parse(...pieces: string[]) {
    const chunks = (async function* () {
      for (const piece of pieces) yield Buffer.from(piece);
    })();
    await readChat(chunks, fixtureModel.name, hooks);
  }
  const first = {
    model: fixtureModel.name,
    message: { role: "assistant", content: "Hello" },
    done: false,
  };
  const last = { ...first, done: true, done_reason: "stop", eval_count: 1, prompt_eval_count: 7 };
  const line = (value: unknown) => JSON.stringify(value) + "\n";
  const start = line(first);
  await parse(start.slice(0, 3), start.slice(3), line(last));
  assert.equal(answer, "HelloHello");
  assert.equal(done, 1);
  await assert.rejects(parse("{invalid}\n"));
  await assert.rejects(parse(line(first)), /incomplete/);
  await assert.rejects(parse(line({ ...last, remote_host: "remote.invalid" })));
  await assert.rejects(parse(line({ ...last, eval_count: 1025 })));
  await assert.rejects(parse(line({ ...first, message: { ...first.message, tool_calls: [{}] } })));
  await assert.rejects(
    parse(line({ ...first, message: { ...first.message, content: "x".repeat(17_000) } })),
    /output_limit/,
  );
  await assert.rejects(parse("x".repeat(70_000)), /frame_limit/);
  assert.equal(done, 1);
});

const rejectedTerminations = [
  {
    name: "malformed trailing bytes in the same chunk",
    pieces: [ndjson(terminal) + "{invalid}\n"],
    error: /provider_terminal/,
  },
  {
    name: "additional data in a subsequent chunk",
    pieces: [ndjson(terminal), "{invalid}\n"],
    error: /provider_terminal/,
  },
  {
    name: "a terminal delta exceeding the cumulative output budget",
    pieces: [
      ndjson({
        ...terminal,
        done: false,
        message: { role: "assistant", content: "x".repeat(inferenceLimits.outputBytes) },
      }),
      ndjson(terminal),
    ],
    error: /provider_output_limit/,
  },
  {
    name: "duplicate terminal frames",
    pieces: [ndjson(terminal), ndjson(terminal)],
    error: /provider_terminal/,
  },
];

for (const { name, pieces, error } of rejectedTerminations) {
  it(`does not acknowledge termination with ${name}`, async () => {
    let acknowledgements = 0;
    const output: string[] = [];
    await assert.rejects(
      readChat(chunks(...pieces), fixtureModel.name, {
        signal: new AbortController().signal,
        started() {},
        activity() {},
        delta(text) {
          output.push(text);
        },
        terminated() {
          acknowledgements += 1;
        },
      }),
      error,
    );
    assert.equal(acknowledgements, 0);
    assert.ok(!output.includes(terminal.message.content));
  });
}

it("does not acknowledge an incomplete HTTP body after a valid terminal frame", async () => {
  let acknowledgements = 0;
  const body = Object.assign(chunks(ndjson(terminal)), { complete: false });
  await assert.rejects(
    readChat(body, fixtureModel.name, {
      signal: new AbortController().signal,
      started() {},
      activity() {},
      delta() {
        assert.fail("terminal delta should be withheld");
      },
      terminated() {
        acknowledgements += 1;
      },
    }),
    /provider_incomplete/,
  );
  assert.equal(acknowledgements, 0);
});

it("refuses redirects, unexpected encodings, and mismatched peer identities before streaming", () => {
  assert.equal(allowsOllamaResponse(307, "application/x-ndjson", undefined, true), false);
  assert.equal(allowsOllamaResponse(200, "text/html", undefined, false), false);
  assert.equal(allowsOllamaResponse(200, "application/json", "gzip", false), false);
  assert.equal(
    allowsOllamaResponse(200, "application/x-ndjson; charset=utf-8", "identity", true),
    true,
  );
  const peer = {
    subjectaltname: "DNS:ozo.home.internal",
    fingerprint256: "fixture-pin",
  } as Parameters<typeof verifyOllamaPeer>[2];
  assert.equal(verifyOllamaPeer("ozo.home.internal", "fixture-pin", peer), undefined);
  assert.ok(verifyOllamaPeer("other.home.internal", "fixture-pin", peer));
  assert.ok(verifyOllamaPeer("ozo.home.internal", "other-pin", peer));
});
