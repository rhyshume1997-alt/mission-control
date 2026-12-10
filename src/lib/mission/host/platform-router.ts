import { z } from "zod";
import type { DatabaseSync } from "node:sqlite";
import type { SessionUser } from "./auth.ts";
import { isModuleId, modules, type ModuleId } from "../platform/modules.ts";
import {
  createIntegrationRunner,
  fixtureAdapters,
  integrationRegister,
} from "./platform-integrations.ts";
import {
  createPlatformStore,
  fixtureRequest,
  identifier,
  inboxState,
  moduleState,
  PlatformError,
  severitySchema,
  workspace,
  limits,
} from "./platform-store.ts";

const settings = z.strictObject({
  enabled: z.boolean(),
  viewerRead: z.boolean(),
  configuration: z
    .strictObject({
      defaultGroup: z.enum(["source", "severity"]).optional(),
      displayName: z
        .string()
        .trim()
        .min(1)
        .max(32)
        .regex(/^[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N} _.'’-]*$/u)
        .optional(),
    })
    .optional(),
});
const fixedFixture = z.strictObject({ key: z.uuid(), severity: severitySchema });
const decision = z.strictObject({
  hash: z.string().regex(/^[a-f0-9]{64}$/),
  decision: z.enum(["approve", "reject"]),
});
const notificationState = z.strictObject({ state: inboxState.exclude(["unread"]) });
const pageSchema = z.coerce.number().int().min(0).max(99);
const uuid = z.uuid();
type Context = {
  request: Request;
  path: string;
  url: URL;
  user: () => SessionUser | null;
  read: () => Promise<Record<string, unknown>>;
  json: (body: unknown, status?: number) => Response;
};

export function createPlatform(db: DatabaseSync, dataDir: string, simulation: boolean) {
  const store = createPlatformStore(db, dataDir);
  store.maintain();
  const runners = new Map(
    simulation
      ? fixtureAdapters.map((fixture) => [
          fixture.id,
          {
            module: fixture.module,
            runner: createIntegrationRunner(fixture),
          },
        ])
      : [],
  );

  function manifest(user: Pick<SessionUser, "role"> | null) {
    return Object.keys(modules)
      .filter(isModuleId)
      .map((id) => moduleState(db, id, user?.role));
  }

  function allowed(id: ModuleId, user: SessionUser | null): boolean {
    return moduleState(db, id, user?.role).canRead;
  }

  return {
    manifest,
    allowed,
    /** Sys raises a notification for a high or critical incident. Deduplicated per incident and occurrence. */
    notifySys(input: { incidentId: string; occurrence: number; severity: "warning" | "critical"; title: string; message: string; observedAt: number }) {
      if (!moduleState(db, "notifications", undefined).enabled) return null;
      const key = `${input.incidentId}.${input.occurrence}`;
      return store.publishNotification(
        { workspace, type: "sys.incident", source: "sys", severity: input.severity, observedAt: input.observedAt, correlationId: input.incidentId, dedupKey: key, payload: { subject: input.incidentId, message: input.message } },
        { source: "sys", subject: input.incidentId, severity: input.severity, title: input.title.slice(0, 100), message: input.message.slice(0, 240) },
      );
    },
    /**
     * Ozo's progress updates and briefing notice. Deduplicated on the subject, so a state change is posted once.
     * Returns false when the inbox is switched off (nothing was posted), so the caller can try again later.
     */
    notifyOzo(input: { subject: string; severity: "info" | "warning" | "critical"; title: string; message: string; observedAt: number }): boolean {
      if (!moduleState(db, "notifications", undefined).enabled) return false;
      const result = store.publishNotification(
        { workspace, type: "ozo.update", source: "ozo", severity: input.severity, observedAt: Math.min(input.observedAt, Date.now()), correlationId: input.subject, dedupKey: input.subject, payload: { subject: input.subject, message: input.message.slice(0, 240) } },
        { source: "ozo", subject: input.subject, severity: input.severity, title: input.title.slice(0, 100), message: input.message.slice(0, 240) },
      );
      return result !== null;
    },
    /**
     * The health watch's posts. The watch decides when to post (see health-watch.ts); each post is its own event and
     * updates the one inbox row for its subject. Returns false when the inbox is switched off.
     */
    notifyHealth(input: { subject: string; severity: "info" | "warning" | "critical"; title: string; message: string; observedAt: number; reopen?: boolean }): boolean {
      if (!moduleState(db, "notifications", undefined).enabled) return false;
      const key = `${input.observedAt.toString(36)}-${input.subject}`.slice(0, 80);
      const result = store.publishNotification(
        { workspace, type: "health.alert", source: "health", severity: input.severity, observedAt: Math.min(input.observedAt, Date.now()), correlationId: input.subject, dedupKey: key, payload: { subject: input.subject, message: input.message.slice(0, 240) } },
        { source: "health", subject: input.subject, severity: input.severity, title: input.title.slice(0, 100), message: input.message.slice(0, 240) },
        { reopen: input.reopen === true, essential: true },
      );
      return result !== null;
    },
    /** When the health watch posted since a time, from the event log (each post is one event). */
    healthPostsSince(since: number): number[] {
      return (db.prepare("select received_at from platform_events where workspace = ? and source = 'health' and received_at >= ?").all(workspace, since) as { received_at: number }[]).map((r) => Number(r.received_at));
    },
    storageStatus(): "ok" | "warning" | "blocked" {
      return store.resources().storageStatus as "ok" | "warning" | "blocked";
    },
    /** The health watch's earlier posts, newest state per subject, so a restart picks up where it left off. */
    healthInbox(): { subject: string; severity: string; title: string; updated_at: number }[] {
      return db.prepare("select subject, severity, title, updated_at from platform_notifications where workspace = ? and source = 'health'").all(workspace) as { subject: string; severity: string; title: string; updated_at: number }[];
    },
    enabled(id: ModuleId) {
      return moduleState(db, id, undefined).enabled;
    },
    close() {
      for (const { runner } of runners.values()) runner.cancel();
    },
    async handle(ctx: Context) {
      const { request, path, url, json } = ctx;
      const user = ctx.user();
      if (!user) return json({ error: "unauthorized" }, 401);
      if (url.searchParams.has("workspace") && url.searchParams.get("workspace") !== workspace) {
        return json({ error: "not_found" }, 404);
      }
      const [area, id, operation, ...rest] = path.slice("/api/v1/platform/".length).split("/");
      const method = request.method;
      const get = method === "GET" && !operation && rest.length === 0;
      const demo = simulation && url.searchParams.get("includeSimulated") === "1";

      function requireOperator() {
        if (user?.role !== "operator") throw new PlatformError(403, "forbidden");
      }
      function requireModule(module: ModuleId) {
        if (!allowed(module, user)) throw new PlatformError(404, "not_found");
      }
      function requireSimulation() {
        if (!simulation) throw new PlatformError(404, "not_found");
      }
      async function body() {
        const result = await ctx.read();
        if (ctx.user()?.sessionId !== user?.sessionId) throw new PlatformError(401, "unauthorized");
        return result;
      }
      function page() {
        return pageSchema.parse(url.searchParams.get("page") ?? "0");
      }
      function paginated<T>(rows: T[]) {
        return { rows: rows.slice(0, limits.page), next: rows.length > limits.page };
      }

      try {
        if (get && area === "modules" && !id) return json({ modules: manifest(user), simulation });
        if (
          method === "PUT" &&
          area === "modules" &&
          isModuleId(id) &&
          !operation &&
          !rest.length
        ) {
          requireOperator();
          const input = settings.parse(await body());
          const result = store.configure(
            user,
            id,
            input.enabled,
            input.viewerRead,
            input.configuration,
          );
          if (!result.enabled) {
            for (const adapter of runners.values())
              if (adapter.module === id) adapter.runner.cancel();
          }
          return json(result);
        }
        if (get && area === "resources" && !id) {
          requireOperator();
          return json(store.resources());
        }
        if (get && area === "integrations" && !id) {
          requireOperator();
          const real = integrationRegister.map(([key, module, label, capability]) => ({
            id: key,
            module,
            label,
            simulated: false,
            enabled: false,
            moduleEnabled: false,
            configuration: "not_configured",
            connection: "disabled",
            capabilities: [capability],
            operations: [],
            timeoutMs: null,
            lastConnectionAt: null,
            lastMeasurementAt: null,
            reading: null,
            error: null,
          }));
          const fixtures = demo
            ? [...runners].map(([id, { module, runner }]) => {
                const enabled = store.adapterEnabled(id);
                const moduleEnabled = allowed(module, user);
                return { ...runner.describe(enabled && moduleEnabled), enabled, moduleEnabled };
              })
            : [];
          return json({ integrations: [...real, ...fixtures] });
        }
        if (method === "PUT" && area === "integrations" && id && !operation && !rest.length) {
          requireOperator();
          requireSimulation();
          const adapter = runners.get(id);
          if (!adapter) throw new PlatformError(404, "not_found");
          const { enabled } = z.strictObject({ enabled: z.boolean() }).parse(await body());
          if (enabled) requireModule(adapter.module);
          store.configureAdapter(user, id, enabled);
          if (!enabled) adapter.runner.cancel();
          return json({ enabled });
        }
        if (
          method === "POST" &&
          area === "integrations" &&
          id &&
          operation === "measure" &&
          !rest.length
        ) {
          requireOperator();
          requireSimulation();
          const adapter = runners.get(id);
          if (!adapter) throw new PlatformError(404, "not_found");
          requireModule(adapter.module);
          if (!store.adapterEnabled(id)) throw new PlatformError(404, "not_found");
          z.strictObject({}).parse(await body());
          requireModule(adapter.module);
          if (!store.adapterEnabled(id)) throw new PlatformError(404, "not_found");
          const result = await adapter.runner.measure(true);
          if (ctx.user()?.sessionId !== user.sessionId)
            throw new PlatformError(401, "unauthorized");
          requireModule(adapter.module);
          if (!store.adapterEnabled(id)) throw new PlatformError(404, "not_found");
          const status = { ok: 200, failed: 502, busy: 409, disabled: 404 }[result];
          return json({ result, health: adapter.runner.describe(result !== "disabled") }, status);
        }
        if (area === "notifications") {
          requireModule("notifications");
          if (get && !id) {
            const state = z
              .enum(["active", ...inboxState.options])
              .parse(url.searchParams.get("state") ?? "active");
            const severity =
              severitySchema.optional().parse(url.searchParams.get("severity") || undefined) ?? "";
            const related =
              identifier.optional().parse(url.searchParams.get("related") || undefined) ?? "";
            return json(
              paginated(store.listNotifications(user, demo, state, severity, related, page())),
            );
          }
          if (method === "POST" && id === "fixture" && !operation && !rest.length) {
            requireOperator();
            requireSimulation();
            const input = fixedFixture.parse(await body());
            requireModule("notifications");
            const now = Date.now();
            const sample = {
              subject: `fixture-${input.severity}`,
              message: "Synthetic observation for testing",
              device: "fixture-device",
              integration: "fixture-ok",
              project: "fixture-project",
            };
            return json(
              store.publishNotification(
                {
                  workspace,
                  type: "fixture.measurement",
                  source: "fixture",
                  severity: input.severity,
                  observedAt: now,
                  dedupKey: input.key,
                  correlationId: input.key,
                  payload: sample,
                },
                {
                  ...sample,
                  source: "fixture",
                  severity: input.severity,
                  title: "Simulated notification",
                },
              ),
            );
          }
          if (method === "PUT" && id && !operation && !rest.length) {
            uuid.parse(id);
            const input = notificationState.parse(await body());
            requireModule("notifications");
            return json({ state: store.markNotification(user, id, input.state, demo) });
          }
        }
        if (area === "approvals") {
          requireOperator();
          requireModule("approvals");
          if (get && !id) return json(paginated(demo ? store.listApprovals(page()) : []));
          if (method === "POST" && !operation && !rest.length) {
            requireSimulation();
            if (!id) {
              const input = fixtureRequest.parse(await body());
              requireModule("approvals");
              return json(store.requestApproval(user, input));
            }
            uuid.parse(id);
            const input = decision.parse(await body());
            requireModule("approvals");
            return json(store.decideApproval(user, id, input.hash, input.decision));
          }
        }
        return json({ error: "not_found" }, 404);
      } catch (error) {
        if (error instanceof PlatformError) return json({ error: error.code }, error.status);
        if (error instanceof z.ZodError) return json({ error: "invalid_payload" }, 400);
        throw error;
      }
    },
  };
}
