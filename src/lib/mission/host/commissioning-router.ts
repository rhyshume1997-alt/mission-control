import { statSync, statfsSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { ZodError, z } from "zod";
import type { HostConfig } from "./config.ts";
import { MIGRATIONS } from "./db.ts";
import { writeAudit, type SessionUser } from "./auth.ts";
import { createAiStore } from "./ai-store.ts";
import { validateConfig } from "../resilience/config-check.ts";
import { evaluateAll, signoffPhrase, stepById, steps, type Facts, type StepId } from "../commissioning/steps.ts";
import { envFor, switches } from "../commissioning/env.ts";
import { untrustedText } from "../agents/policy.ts";

type Context = { request: Request; path: string; json: (body: unknown, status?: number) => Response; read: () => Promise<Record<string, unknown>>; operator: () => SessionUser | null };
export type HardwareView = { memory: Facts["hardware"]["memory"]; ambiguous: boolean; readings: { device: string; metric: string; resource: string; value: number }[] };
const n = (db: DatabaseSync, sql: string, ...a: (string | number)[]) => Number(db.prepare(sql).get(...a)?.n ?? 0);

/** Record that a session came from an iPhone or a tablet, so device access can be evidenced after the session expires. */
export function noteDevice(db: DatabaseSync, userAgent: string, now: number): void {
  const ua = userAgent.slice(0, 300);
  const kind = /iPhone/i.test(ua) ? "iphone" : /iPad|Tablet|SM-T|Tab A/i.test(ua) || (/Android/i.test(ua) && !/Mobile/i.test(ua)) ? "tablet" : null;
  if (!kind) return;
  if (n(db, "select count(*) as n from commissioning_events where kind=? and at>?", `device_${kind}`, now - 86_400_000) > 0) return;
  db.prepare("insert into commissioning_events(at,kind,detail) values (?,?,?)").run(now, `device_${kind}`, "{}");
}

export function createCommissioning(db: DatabaseSync, config: HostConfig, options: { clock?: () => number; hardware: () => HardwareView; env?: NodeJS.ProcessEnv }) {
  const clock = options.clock ?? Date.now;
  const env = options.env ?? process.env;
  const ai = createAiStore(db, clock);
  const event = (kind: string, detail: unknown) => db.prepare("insert into commissioning_events(at,kind,detail) values (?,?,?)").run(clock(), kind, JSON.stringify(detail).slice(0, 4000));

  function facts(request: Request): Facts {
    const now = clock();
    const applied = n(db, "select count(*) as n from schema_migrations");
    const integrity = db.prepare("pragma integrity_check").all().map((r) => String(r.integrity_check));
    let mode: number | null = null;
    let freeRatio: number | null = null;
    if (process.platform !== "win32") {
      try { mode = statSync(config.dataDir).mode & 0o777; } catch { /* unknown */ }
    }
    try { const s = statfsSync(config.dataDir); freeRatio = Number(s.bavail) / Math.max(1, Number(s.blocks)); } catch { /* unknown */ }
    const critical = validateConfig({ production: env.NODE_ENV === "production", previewSession: config.previewSession, simulation: config.platformSimulation === true, publicOrigin: config.publicOrigin ?? null, passwordConfigured: Boolean(config.operatorPassword), sessionHours: Math.round(config.sessionMs / 3_600_000), liveFlags: [], dataDirMode: mode }).filter((f) => f.severity === "critical").map((f) => f.text);
    const requestOrigin = (() => { try { return new URL(request.url).origin; } catch { return ""; } })();
    const hw = options.hardware();
    const gates = ai.gates();
    const perf = ai.perf();
    const last = [...perf].sort((a, b) => b.at - a.at)[0];
    const sessionsLike = (like: string) => n(db, "select count(*) as n from commissioning_events where kind=?", like);
    const lastMeasure = db.prepare("select at, detail from commissioning_events where kind='measurement' order by seq desc limit 1").get();
    const drill = db.prepare("select at, detail from commissioning_events where kind='stop_drill' order by seq desc limit 1").get();
    const signoffs: Facts["signoffs"] = {};
    for (const r of db.prepare("select step, by, at, note from commissioning_signoffs").all()) signoffs[String(r.step) as StepId] = { by: String(r.by), at: Number(r.at), note: String(r.note) };
    return {
      now,
      install: { migrationsApplied: applied, migrationsExpected: MIGRATIONS.length, configCritical: critical, dbIntegrityOk: integrity.length === 1 && integrity[0] === "ok", dataDirPrivate: mode === null ? null : (mode & 0o077) === 0, freeRatio, productionMode: !config.previewSession && config.platformSimulation !== true },
      connectivity: { origin: config.publicOrigin ?? null, originHttps: Boolean(config.publicOrigin?.startsWith("https://")), requestMatchesOrigin: Boolean(config.publicOrigin) && requestOrigin === config.publicOrigin, secureCookie: Boolean(config.publicOrigin), preview: config.previewSession },
      collectors: db.prepare("select id, name, platform, last_heartbeat_at, revoked_at from collectors").all().map((c) => ({ id: String(c.id), name: String(c.name), platform: String(c.platform), lastHeartbeatAt: c.last_heartbeat_at == null ? null : Number(c.last_heartbeat_at), revoked: c.revoked_at != null })),
      ollama: { runtimes: ai.runtimes().map((r) => { const s = ai.latest(r.id); return { id: r.id, endpoint: r.endpoint, enabled: r.enabled, status: s?.status ?? "never_read", snapshotAt: s?.at ?? null, models: s?.models.length ?? 0 }; }), inspectGate: gates.inspect, runtimeLive: config.aiRuntimeLive === true },
      hardware: { grantedCollectors: config.hardwareGrants?.size ?? 0, memory: hw.memory, ambiguous: hw.ambiguous },
      inference: { actionsLive: config.aiActionsLive === true, inferenceGate: gates.inference, perfRecords: perf.length, lastTokensPerSecond: last && last.evalNs > 0 ? Math.round((last.evalTokens / (last.evalNs / 1e9)) * 10) / 10 : null, lastAt: last?.at ?? null },
      agentTask: { localRuns: n(db, "select count(*) as n from agent_runs where provider_id like 'local-%' and locality='local'"), localAccepted: n(db, "select count(*) as n from agent_runs where provider_id like 'local-%' and locality='local' and review='accepted'") },
      backup: { total: n(db, "select count(*) as n from resilience_backups"), encrypted: n(db, "select count(*) as n from resilience_backups where encrypted=1"), deepVerified: n(db, "select count(*) as n from resilience_backups where verify_ok=1 and verify_note like 'Integrity check passed%'"), rehearsed: n(db, "select count(*) as n from resilience_backups where rehearsal_ok=1") },
      devices: { iphoneSessions: sessionsLike("device_iphone"), tabletSessions: sessionsLike("device_tablet") },
      measurements: { count: n(db, "select count(*) as n from commissioning_events where kind='measurement'"), lastAt: lastMeasure ? Number(lastMeasure.at) : null, hadHardware: n(db, "select count(*) as n from commissioning_events where kind='measurement' and detail like '%\"hardware\":[{%'") > 0 },
      stopDrill: { passedAt: drill && JSON.parse(String(drill.detail)).passed === true ? Number(drill.at) : null },
      signoffs,
    };
  }

  /** What a real run costs: this process, the database, the disk, the GPU and the most recent generation. Values are recorded as read; none is invented. */
  function capture() {
    const mem = process.memoryUsage();
    const cpu = process.cpuUsage();
    let dbBytes = 0;
    let walBytes = 0;
    try { dbBytes = statSync(join(config.dataDir, "mission.sqlite")).size; } catch { /* absent */ }
    try { walBytes = statSync(join(config.dataDir, "mission.sqlite-wal")).size; } catch { /* absent */ }
    let free: number | null = null;
    try { const s = statfsSync(config.dataDir); free = Number(s.bavail) * Number(s.bsize); } catch { /* unknown */ }
    const hw = options.hardware();
    const last = [...ai.perf()].sort((a, b) => b.at - a.at)[0];
    return {
      process: { rssMiB: Math.round(mem.rss / 1048576), heapUsedMiB: Math.round(mem.heapUsed / 1048576), cpuUserSec: Math.round(cpu.user / 1e4) / 100, cpuSystemSec: Math.round(cpu.system / 1e4) / 100, uptimeSec: Math.round(process.uptime()) },
      storage: { dbMiB: Math.round(dbBytes / 1048576 * 10) / 10, walMiB: Math.round(walBytes / 1048576 * 10) / 10, freeGiB: free === null ? null : Math.round(free / 1073741824 * 10) / 10 },
      hardware: hw.readings.slice(0, 40),
      gpuMemory: hw.memory ? { vramTotalGiB: hw.memory.vramTotal === null ? null : Math.round(hw.memory.vramTotal / 1073741824 * 10) / 10, vramUsedGiB: hw.memory.vramUsed === null ? null : Math.round(hw.memory.vramUsed / 1073741824 * 10) / 10, ramAvailableGiB: hw.memory.ramAvailable === null ? null : Math.round(hw.memory.ramAvailable / 1073741824 * 10) / 10 } : null,
      lastGeneration: last ? { model: last.model, tokensPerSecond: last.evalNs > 0 ? Math.round((last.evalTokens / (last.evalNs / 1e9)) * 10) / 10 : null, promptTokens: last.promptTokens, loadSeconds: Math.round(last.loadNs / 1e8) / 10 } : null,
      tasksRunning: n(db, "select count(*) as n from agent_tasks where state='running'"),
    };
  }

  return async function handle(ctx: Context): Promise<Response> {
    const { request, json } = ctx;
    const route = ctx.path.slice("/api/v1/commissioning/".length);
    const user = ctx.operator();
    if (!user) return json({ error: "not_found" }, 404);
    try {
      if (route === "state" && request.method === "GET") {
        const f = facts(request);
        const evaluated = evaluateAll(f);
        return json({
          now: f.now, ...evaluated, statement: "Mission Control verifies what it can read and records your sign-off. It performs no step on any device and a sign-off enables nothing.",
          collectors: f.collectors.filter((c) => !c.revoked).map((c) => ({ id: c.id, name: c.name, platform: c.platform })), switches,
          measurements: db.prepare("select at, detail from commissioning_events where kind='measurement' order by seq desc limit 5").all().map((r) => ({ at: Number(r.at), ...JSON.parse(String(r.detail)) })),
          drill: db.prepare("select at, detail from commissioning_events where kind='stop_drill' order by seq desc limit 3").all().map((r) => ({ at: Number(r.at), ...JSON.parse(String(r.detail)) })),
        });
      }
      const body = await ctx.read();
      if (ctx.operator()?.sessionId !== user.sessionId) return json({ error: "unauthorized" }, 401);
      const m = request.method;
      const step = /^steps\/([a-z_]{3,20})\/(signoff|revoke)$/.exec(route);
      if (step && m === "POST") {
        const def = stepById.get(step[1] as StepId);
        if (!def) return json({ error: "not_found" }, 404);
        if (step[2] === "revoke") { db.prepare("delete from commissioning_signoffs where step=?").run(def.id); writeAudit(db, user.email, "Commissioning step sign-off revoked", def.id); return json({ ok: true }); }
        const parsed = z.strictObject({ confirm: z.string().max(60), attested: z.boolean().default(false), note: z.string().max(300).default("") }).parse(body);
        const view = evaluateAll(facts(request)).steps.find((s) => s.id === def.id)!;
        if (!view.canSignOff) { writeAudit(db, user.email, "Commissioning sign-off refused", def.id); return json({ error: "not_ready", reason: view.reason, checks: view.evaluation.checks.filter((c) => !c.ok) }, 409); }
        if (parsed.confirm !== signoffPhrase(def.id)) return json({ error: "confirmation_required", expected: signoffPhrase(def.id) }, 400);
        if (view.attestation && !parsed.attested) return json({ error: "attestation_required", attestation: view.attestation }, 400);
        db.prepare("insert into commissioning_signoffs values (?,?,?,?)").run(def.id, user.email, clock(), untrustedText(parsed.note).slice(0, 300));
        writeAudit(db, user.email, "Commissioning step signed off", def.id);
        return json({ ok: true });
      }
      if (route === "measurements" && m === "POST") {
        const c = capture();
        event("measurement", c);
        writeAudit(db, user.email, "Commissioning measurements captured", `rss ${c.process.rssMiB} MiB`);
        return json(c);
      }
      if (route === "env" && m === "POST") {
        const parsed = z.strictObject({ switches: z.array(z.string().max(30)).max(10), origin: z.string().max(220), collectorIds: z.array(z.string().max(40)).max(10), hardwareDevice: z.string().max(40).optional() }).parse(body);
        const out = envFor(parsed as never);
        return json(out, out.ok ? 200 : 400);
      }
      return json({ error: "not_found" }, 404);
    } catch (error) {
      if (error instanceof ZodError) return json({ error: "invalid" }, 400);
      return json({ error: "internal" }, 500);
    }
  };
}
export type CommissioningHandler = ReturnType<typeof createCommissioning>;
export const stepIds = steps.map((s) => s.id);
