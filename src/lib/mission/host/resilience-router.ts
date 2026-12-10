import { readFileSync, statSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { ZodError, z } from "zod";
import type { HostConfig } from "./config.ts";
import { ResilienceError, createResilienceStore } from "./resilience-store.ts";
import { maintenanceReport } from "../resilience/maintenance-report.ts";
import type { HealthCondition, Unchecked } from "../resilience/health-watch.ts";
import { type SessionUser } from "./auth.ts";
import { planBackups } from "../resilience/backup-plan.ts";
import { validateConfig } from "../resilience/config-check.ts";
import { dependencyFindings } from "../resilience/dependencies.ts";
import { procedures, rotationStatus } from "../resilience/rotation.ts";
import { planWake } from "../resilience/wake.ts";

type Context = {
  request: Request; path: string; json: (body: unknown, status?: number) => Response; read: () => Promise<Record<string, unknown>>;
  operator: () => SessionUser | null; moduleEnabled: () => boolean; busy: { current: boolean };
};
const id = /^bk-[a-f0-9]{12}$/;

export function createResilience(db: DatabaseSync, config: HostConfig, options: { clock?: () => number; env?: NodeJS.ProcessEnv; health?: () => { conditions: HealthCondition[]; unchecked: Unchecked[]; held?: { subject: string; severity: string; title: string }[] } | null } = {}) {
  const clock = options.clock ?? Date.now;
  const env = options.env ?? process.env;
  const store = createResilienceStore(db, config.dataDir, clock);
  const configFacts = () => {
    let mode: number | null = null;
    try { mode = statSync(config.dataDir).mode & 0o777; } catch { /* unknown */ }
    return {
      production: env.NODE_ENV === "production", previewSession: config.previewSession, simulation: config.platformSimulation === true, publicOrigin: config.publicOrigin ?? null,
      passwordConfigured: Boolean(config.operatorPassword), sessionHours: Math.round(config.sessionMs / 3_600_000), dataDirMode: mode,
      liveFlags: [["MC_AGENTS_LIVE", config.agentsLive], ["MC_AI_RUNTIME_LIVE", config.aiRuntimeLive], ["MC_AI_ACTIONS_LIVE", config.aiActionsLive], ["MC_NETWORK_LIVE", config.networkLive], ["MC_HARDWARE_LIVE", (config.hardwareGrants?.size ?? 0) > 0]].map(([name, on]) => ({ name: String(name), on: on === true })),
    };
  };
  const dependencies = () => {
    try { return dependencyFindings(JSON.parse(readFileSync(join(process.cwd(), "package.json"), "utf8"))); } catch { return { total: 0, findings: [] }; }
  };

  return async function handle(ctx: Context): Promise<Response> {
    const { request, json } = ctx;
    const route = ctx.path.slice("/api/v1/resilience/".length);
    const user = ctx.operator();
    if (!user) return json({ error: "not_found" }, 404);
    try {
      if (route === "state" && request.method === "GET") {
        const now = clock();
        const backups = store.backups();
        const storage = store.storage();
        const plan = planBackups(backups, now);
        const configFindings = validateConfig(configFacts());
        const deps = dependencies();
        const rotation = rotationStatus(store.rotations(), now);
        let health: { conditions: HealthCondition[]; unchecked: Unchecked[]; held?: { subject: string; severity: string; title: string }[] } | null = null;
        try { health = options.health ? options.health() : null; } catch { health = null; }
        return json({
          now, moduleEnabled: ctx.moduleEnabled(), storage, backups,
          plan, config: configFindings, dependencies: deps,
          // The database's size includes its write-ahead log, where recent writes sit until a checkpoint.
          report: maintenanceReport({ now, storage: { ...storage, dbBytes: storage.dbBytes + (statSync(join(config.dataDir, "mission.sqlite-wal"), { throwIfNoEntry: false })?.size ?? 0) }, backups: { count: backups.length, findings: plan.findings }, config: configFindings, dependencies: deps, rotation, health }),
          incidents: store.incidents(), securityEvents: store.securityEvents(),
          rotation: { procedures, status: rotation }, wake: { gateOpen: store.wakeGate() },
          network: "Nothing here changes a firewall, router, Tailscale, operating system or storage setting.",
        });
      }
      if (!ctx.moduleEnabled()) return json({ error: "module_disabled" }, 409);
      const body = await ctx.read();
      if (ctx.operator()?.sessionId !== user.sessionId) return json({ error: "unauthorized" }, 401);
      const m = request.method;
      if (route === "backups" && m === "POST") {
        if (ctx.busy.current) return json({ error: "backup_busy" }, 409);
        const parsed = z.strictObject({ passphrase: z.string().max(200).optional() }).parse(body);
        ctx.busy.current = true;
        try { return json(await store.create(user, parsed.passphrase), 201); } finally { ctx.busy.current = false; }
      }
      const verify = /^backups\/(bk-[a-f0-9]{12})\/(verify|rehearse)$/.exec(route);
      if (verify && m === "POST") {
        const parsed = z.strictObject({ passphrase: z.string().max(200).optional() }).parse(body);
        return json(verify[2] === "verify" ? store.verify(user, verify[1]!, parsed.passphrase) : store.rehearse(user, verify[1]!, parsed.passphrase));
      }
      const del = /^backups\/(bk-[a-f0-9]{12})$/.exec(route);
      if (del && m === "DELETE") { store.remove(user, del[1]!, String(body.confirm ?? "")); return json({ ok: true }); }
      if (route === "maintenance" && m === "POST") {
        if (ctx.busy.current) return json({ error: "backup_busy" }, 409);
        const parsed = z.strictObject({ action: z.string().max(30), confirm: z.string().max(30).optional() }).parse(body);
        return json(store.maintenance(user, parsed.action, parsed.confirm));
      }
      if (route === "incidents" && m === "POST") {
        const parsed = z.strictObject({ title: z.string(), severity: z.string(), detail: z.string().max(1000).default("") }).parse(body);
        return json({ id: store.openIncident(user, parsed.title, parsed.severity, parsed.detail) }, 201);
      }
      const inc = /^incidents\/(inc-[a-f0-9]{10})$/.exec(route);
      if (inc && m === "PUT") {
        const parsed = z.strictObject({ state: z.enum(["open", "acknowledged", "resolved"]), note: z.string().max(300).default("") }).parse(body);
        store.moveIncident(user, inc[1]!, parsed.state, parsed.note);
        return json({ ok: true });
      }
      const rot = /^rotation\/([a-z_]{3,40})$/.exec(route);
      if (rot && m === "POST") { store.recordRotation(user, rot[1]!); return json({ ok: true }); }
      if (route === "wake/gate" && m === "PUT") { store.setWakeGate(user, z.strictObject({ enabled: z.boolean() }).parse(body).enabled); return json({ gateOpen: store.wakeGate() }); }
      if (route === "wake/plan" && m === "POST") {
        const parsed = z.strictObject({ device: z.string().min(1).max(60) }).parse(body);
        return json(planWake(parsed.device, store.wakeGate()));
      }
      void id;
      return json({ error: "not_found" }, 404);
    } catch (error) {
      if (error instanceof ResilienceError) return json({ error: error.message }, error.status);
      if (error instanceof ZodError) return json({ error: "invalid" }, 400);
      return json({ error: "internal" }, 500);
    }
  };
}
export type ResilienceHandler = ReturnType<typeof createResilience>;
