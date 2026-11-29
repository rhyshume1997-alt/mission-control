import type { DatabaseSync } from "node:sqlite";
import { gateNames, perfRecord, runtimeConfig, runtimeSnapshot, type Gates, type PerfRecord, type RuntimeConfig, type RuntimeSnapshot } from "../ai/contracts.ts";
import { writeAudit, type SessionUser } from "./auth.ts";
import { parseEndpoint } from "./ai-transport.ts";

const day = 86_400_000;
export const aiLimits = { runtimes: 8, snapshotsPerRuntime: 100, snapshotAgeMs: 30 * day, events: 2000, perf: 2000, historyAgeMs: 90 * day, snapshotBytes: 256 * 1024 };

export class AiError extends Error {
  readonly status: number;
  constructor(status: number, code: string) {
    super(code);
    this.status = status;
  }
}

export type AiEvent = { at: number; runtime: string; kind: string; model: string; detail: string };

/** Persistence for runtime configuration, gates, snapshots, derived events and measured performance. */
export function createAiStore(db: DatabaseSync, clock: () => number = Date.now) {
  const runtimeRow = (id: string) => db.prepare("select * from ai_runtimes where id=?").get(id) as Record<string, unknown> | undefined;
  const toConfig = (row: Record<string, unknown>): RuntimeConfig => ({
    id: String(row.id), kind: String(row.kind) as RuntimeConfig["kind"], label: String(row.label), endpoint: String(row.endpoint), enabled: row.enabled === 1,
  });

  function prune(runtime: string, now: number) {
    db.prepare("delete from ai_snapshots where runtime=? and at<?").run(runtime, now - aiLimits.snapshotAgeMs);
    db.prepare(
      "delete from ai_snapshots where runtime=? and seq in (select seq from ai_snapshots where runtime=? order by at desc, seq desc limit -1 offset ?)",
    ).run(runtime, runtime, aiLimits.snapshotsPerRuntime);
    db.prepare("delete from ai_events where at<?").run(now - aiLimits.historyAgeMs);
    db.prepare("delete from ai_events where seq in (select seq from ai_events order by at desc, seq desc limit -1 offset ?)").run(aiLimits.events);
    db.prepare("delete from ai_perf where at<?").run(now - aiLimits.historyAgeMs);
    db.prepare("delete from ai_perf where seq in (select seq from ai_perf order by at desc, seq desc limit -1 offset ?)").run(aiLimits.perf);
  }

  /** Events inferred by comparing two reads. They are observations between polls, never exact times. */
  function derive(previous: RuntimeSnapshot | null, next: RuntimeSnapshot): Omit<AiEvent, "at" | "runtime">[] {
    const out: Omit<AiEvent, "at" | "runtime">[] = [];
    const gap = previous ? `observed between reads ${Math.max(1, Math.round((next.at - previous.at) / 1000))} seconds apart` : "first read";
    if (previous && previous.status !== next.status) out.push({ kind: "status", model: "", detail: `${previous.status} to ${next.status}; ${gap}` });
    for (const code of next.errors) out.push({ kind: "error", model: "", detail: code });
    if (!previous || previous.status !== "reachable" || next.status !== "reachable") return out;
    const before = new Set(previous.loaded.map((m) => m.name));
    const after = new Set(next.loaded.map((m) => m.name));
    for (const m of next.loaded) if (!before.has(m.name)) out.push({ kind: "loaded", model: m.name, detail: gap });
    for (const m of previous.loaded) if (!after.has(m.name)) out.push({ kind: "unloaded", model: m.name, detail: gap });
    const had = new Set(previous.models.map((m) => m.name));
    const has = new Set(next.models.map((m) => m.name));
    for (const m of next.models) if (!had.has(m.name)) out.push({ kind: "model_added", model: m.name, detail: gap });
    for (const m of previous.models) if (!has.has(m.name)) out.push({ kind: "model_removed", model: m.name, detail: gap });
    return out;
  }

  const latest = (runtime: string): RuntimeSnapshot | null => {
    const row = db.prepare("select payload from ai_snapshots where runtime=? order by at desc, seq desc limit 1").get(runtime);
    if (!row) return null;
    const parsed = runtimeSnapshot.safeParse(JSON.parse(String(row.payload)));
    return parsed.success ? parsed.data : null;
  };

  return {
    runtimes: (): RuntimeConfig[] => db.prepare("select * from ai_runtimes order by id").all().map(toConfig),
    runtime(id: string): RuntimeConfig | null {
      const row = runtimeRow(id);
      return row ? toConfig(row) : null;
    },
    configure(user: SessionUser, input: unknown): RuntimeConfig {
      const config = runtimeConfig.parse(input);
      if (!parseEndpoint(config.endpoint)) throw new AiError(400, "endpoint_not_private");
      if (config.kind !== "ollama") throw new AiError(400, "adapter_not_implemented");
      const exists = runtimeRow(config.id);
      if (!exists && Number(db.prepare("select count(*) as n from ai_runtimes").get()?.n) >= aiLimits.runtimes) throw new AiError(409, "too_many_runtimes");
      db.prepare(
        `insert into ai_runtimes(id,kind,label,endpoint,enabled,created_at) values(?,?,?,?,?,?)
         on conflict(id) do update set kind=excluded.kind,label=excluded.label,endpoint=excluded.endpoint,enabled=excluded.enabled`,
      ).run(config.id, config.kind, config.label, config.endpoint, Number(config.enabled), clock());
      writeAudit(db, user.email, "AI runtime configured", `${config.id} ${config.kind} enabled=${config.enabled}`);
      return config;
    },
    remove(user: SessionUser, id: string) {
      if (!runtimeRow(id)) throw new AiError(404, "not_found");
      db.exec("begin immediate");
      try {
        db.prepare("delete from ai_runtimes where id=?").run(id);
        db.prepare("delete from ai_snapshots where runtime=?").run(id);
        db.prepare("delete from ai_events where runtime=?").run(id);
        db.prepare("delete from ai_perf where runtime=?").run(id);
        db.exec("commit");
      } catch (error) {
        db.exec("rollback");
        throw error;
      }
      writeAudit(db, user.email, "AI runtime removed", id);
    },
    gates(): Gates {
      const rows = db.prepare("select gate, enabled from ai_gates").all();
      return Object.fromEntries(gateNames.map((g) => [g, rows.find((r) => r.gate === g)?.enabled === 1])) as Gates;
    },
    setGates(user: SessionUser, next: Gates) {
      const current = this.gates();
      db.exec("begin immediate");
      try {
        for (const gate of gateNames)
          if (current[gate] !== next[gate])
            db.prepare("update ai_gates set enabled=?, changed_at=?, changed_by=? where gate=?").run(Number(next[gate]), clock(), user.email, gate);
        db.exec("commit");
      } catch (error) {
        db.exec("rollback");
        throw error;
      }
      for (const gate of gateNames) if (current[gate] !== next[gate]) writeAudit(db, user.email, "AI gate changed", `${gate} ${current[gate] ? "on" : "off"} to ${next[gate] ? "on" : "off"}`);
    },
    latest,
    /** Store a validated snapshot and the events it implies. Rejected snapshots change nothing. */
    ingest(input: unknown): { events: number } {
      const snapshot = runtimeSnapshot.parse(input);
      const payload = JSON.stringify(snapshot);
      if (Buffer.byteLength(payload) > aiLimits.snapshotBytes) throw new AiError(413, "snapshot_too_large");
      const config = runtimeRow(snapshot.runtime);
      if (!config) throw new AiError(404, "runtime_not_configured");
      const previous = latest(snapshot.runtime);
      const events = derive(previous, snapshot);
      db.exec("begin immediate");
      try {
        db.prepare("insert into ai_snapshots(runtime,at,payload) values(?,?,?)").run(snapshot.runtime, snapshot.at, payload);
        for (const e of events) db.prepare("insert into ai_events(runtime,at,kind,model,detail) values(?,?,?,?,?)").run(snapshot.runtime, snapshot.at, e.kind, e.model, e.detail);
        prune(snapshot.runtime, snapshot.at);
        db.exec("commit");
      } catch (error) {
        db.exec("rollback");
        throw error;
      }
      return { events: events.length };
    },
    recordPerf(input: unknown) {
      const p = perfRecord.parse(input);
      db.prepare("insert into ai_perf(runtime,model,at,eval_tokens,eval_ns,prompt_tokens,prompt_ns,load_ns) values(?,?,?,?,?,?,?,?)").run(p.runtime, p.model, p.at, p.evalTokens, p.evalNs, p.promptTokens, p.promptNs, p.loadNs);
    },
    perf(limit = 200): PerfRecord[] {
      return db.prepare("select * from ai_perf order by at desc, seq desc limit ?").all(Math.min(limit, 500)).map((r) => ({
        runtime: String(r.runtime), model: String(r.model), at: Number(r.at), evalTokens: Number(r.eval_tokens), evalNs: Number(r.eval_ns),
        promptTokens: Number(r.prompt_tokens), promptNs: Number(r.prompt_ns), loadNs: Number(r.load_ns), source: "runtime_reported" as const,
      }));
    },
    events(limit = 100): (AiEvent & { seq: number })[] {
      return db.prepare("select seq,runtime,at,kind,model,detail from ai_events order by at desc, seq desc limit ?").all(Math.min(limit, 500)).map((r) => ({
        seq: Number(r.seq), runtime: String(r.runtime), at: Number(r.at), kind: String(r.kind), model: String(r.model), detail: String(r.detail),
      }));
    },
  };
}
export type AiStore = ReturnType<typeof createAiStore>;
