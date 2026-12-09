import type { DatabaseSync } from "node:sqlite";
import { statSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { hashToken } from "./crypto.ts";
import type { SessionUser } from "./auth.ts";
import { writeAudit } from "./auth.ts";
import { moduleDefault, modules, type ModuleId, type ModuleState } from "../platform/modules.ts";

export const workspace = "home";
const day = 86_400_000;
export const limits = {
  eventDays: 30,
  historyDays: 400,
  events: 4_000,
  notifications: 750,
  inboxStates: 5_000,
  approvals: 500,
  page: 50,
  payloadBytes: 1_024,
  warningBytes: 256_000_000,
  stopBytes: 1_000_000_000,
  /** Rows the health watch may use past the event and notification budgets. */
  essentialReserve: 200,
} as const;

export class PlatformError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

export const identifier = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/);
export const severitySchema = z.enum(["info", "warning", "critical"]);
const eventInput = z.strictObject({
  workspace: z.literal(workspace),
  type: z.enum([
    "module.updated",
    "adapter.updated",
    "approval.requested",
    "approval.decided",
    "fixture.measurement",
    "sys.incident",
    "ozo.update",
    "health.alert",
  ]),
  source: z.enum(["operator", "fixture", "sys", "ozo", "health"]),
  severity: severitySchema,
  observedAt: z.number().int().nonnegative(),
  correlationId: identifier,
  dedupKey: identifier,
  payload: z.unknown(),
});
const payloads = {
  "module.updated": z.strictObject({
    module: identifier,
    enabled: z.boolean(),
    viewerRead: z.boolean(),
  }),
  "adapter.updated": z.strictObject({ id: identifier, enabled: z.boolean() }),
  "approval.requested": z.strictObject({ id: z.uuid() }),
  "approval.decided": z.strictObject({ id: z.uuid(), outcome: z.enum(["simulated", "rejected"]) }),
  "fixture.measurement": z.strictObject({
    subject: identifier,
    message: z.string().min(1).max(240),
    device: identifier.optional(),
    integration: identifier.optional(),
    project: identifier.optional(),
  }),
  // Sys's incidents (high and critical only). The incident id is the subject; the message is Sys's own sentence.
  "sys.incident": z.strictObject({ subject: identifier, message: z.string().min(1).max(240) }),
  // Ozo's progress updates and morning briefing notice: a short factual line built from a recorded job, proposal or briefing.
  "ozo.update": z.strictObject({ subject: identifier, message: z.string().min(1).max(240) }),
  // The health watch: low disk, a silent Lenovo, an unhealthy container. Posted at most a few times an hour.
  "health.alert": z.strictObject({ subject: identifier, message: z.string().min(1).max(240) }),
};

const notificationInput = z.strictObject({
  source: z.enum(["operator", "fixture", "sys", "ozo", "health"]),
  subject: identifier,
  severity: severitySchema,
  title: z.string().min(1).max(100),
  message: z.string().min(1).max(240),
  device: identifier.optional(),
  integration: identifier.optional(),
  project: identifier.optional(),
});
type NotificationInput = z.input<typeof notificationInput>;

type EventInput = z.input<typeof eventInput>;

function count(
  db: DatabaseSync,
  table:
    "platform_events" | "platform_notifications" | "platform_inbox_state" | "platform_approvals",
) {
  return Number(db.prepare(`select count(*) as total from ${table}`).get()?.total);
}

function transaction<T>(db: DatabaseSync, operation: () => T): T {
  db.exec("begin immediate");
  try {
    const value = operation();
    db.exec("commit");
    return value;
  } catch (error) {
    db.exec("rollback");
    throw error;
  }
}

export function moduleState(
  db: DatabaseSync,
  id: ModuleId,
  role: SessionUser["role"] | undefined,
): ModuleState {
  const def = modules[id];
  const row = db
    .prepare(
      "select enabled, viewer_read, config_json from platform_modules where workspace = ? and module = ?",
    )
    .get(workspace, id);
  const enabled = "fixed" in def || (row ? row.enabled === 1 : moduleDefault(id));
  const viewerRead = id !== "approvals" && Boolean(row ? row.viewer_read : moduleDefault(id));
  const availability = !enabled ? "disabled" : "path" in def ? "available" : "unsupported";
  const canRead =
    availability === "available" &&
    (role === "operator" || (role === "viewer" ? viewerRead : moduleDefault(id) && viewerRead));
  const config =
    (id === "notifications" || id === "assistant") && row
      ? (JSON.parse(String(row.config_json)) as ModuleState["configuration"])
      : {};
  return {
    id,
    enabled,
    viewerRead,
    availability,
    canRead,
    canManage: role === "operator",
    configuration: canRead || role === "operator" ? config : {},
  };
}

export const inboxState = z.enum(["unread", "read", "acknowledged", "dismissed"]);

function storage(dataDir: string) {
  const bytes = (name: string) =>
    statSync(join(dataDir, name), { throwIfNoEntry: false })?.size ?? 0;
  const databaseBytes = bytes("mission.sqlite");
  const walBytes = bytes("mission.sqlite-wal");
  const sharedMemoryBytes = bytes("mission.sqlite-shm");
  const preRestoreBytes = bytes("pre-restore.sqlite");
  return {
    databaseBytes,
    walBytes,
    sharedMemoryBytes,
    preRestoreBytes,
    totalBytes: databaseBytes + walBytes + sharedMemoryBytes + preRestoreBytes,
  };
}

export const fixtureRequest = z.strictObject({
  requestKey: z.uuid(),
  expiresAt: z.number().int().positive(),
  action: z.literal("fixture.review"),
  target: z.enum(["fixture-device", "fixture-project"]),
  parameters: z.strictObject({ scenario: z.enum(["health", "maintenance"]) }),
});
type FixtureRequest = z.infer<typeof fixtureRequest>;
const boundAction = fixtureRequest.omit({ requestKey: true }).extend({
  workspace: z.literal(workspace),
  requester: z.uuid(),
  permission: z.literal("platform.fixture.approve"),
});

function operator(user: SessionUser) {
  if (user.role !== "operator") throw new PlatformError(403, "forbidden");
}

export function createPlatformStore(db: DatabaseSync, dataDir: string, clock = Date.now) {
  let lastMaintenance: number | null = null;
  function maintain() {
    const now = clock();
    if (lastMaintenance !== null && now - lastMaintenance < 60 * 60_000) return;
    transaction(db, () => {
      db.prepare("delete from platform_events where received_at < ?").run(
        now - limits.eventDays * day,
      );
      db.prepare("delete from platform_notifications where updated_at < ?").run(
        now - limits.historyDays * day,
      );
      db.prepare(
        "update platform_approvals set status = 'expired' where status = 'pending' and expires_at <= ?",
      ).run(now);
      db.prepare("delete from platform_approvals where created_at < ? and status <> 'pending'").run(
        now - limits.historyDays * day,
      );
    });
    lastMaintenance = now;
  }

  function diskFull() {
    return storage(dataDir).totalBytes >= limits.stopBytes;
  }

  // Called inside the caller's transaction. Stable keys are scoped to source and event type. An essential event (the
  // health watch's, at most six an hour) may use a small reserve past the budget, so "storage is full" can still be
  // said; the hourly maintenance still deletes old events, which frees the reserve again.
  function append(input: EventInput, optional = false, essential = false) {
    const event = eventInput.parse(input);
    const payload = JSON.stringify(payloads[event.type].parse(event.payload));
    if (Buffer.byteLength(payload) > limits.payloadBytes)
      throw new PlatformError(413, "payload_too_large");
    if ((event.source === "fixture") !== (event.type === "fixture.measurement") || (event.source === "sys") !== (event.type === "sys.incident") || (event.source === "ozo") !== (event.type === "ozo.update") || (event.source === "health") !== (event.type === "health.alert")) {
      throw new PlatformError(400, "invalid_source");
    }
    const existing = db
      .prepare(
        "select id from platform_events where workspace = ? and source = ? and type = ? and dedup_key = ?",
      )
      .get(workspace, event.source, event.type, event.dedupKey);
    if (existing) return { id: String(existing.id), duplicate: true };
    const events = count(db, "platform_events");
    if (essential ? events >= limits.events + limits.essentialReserve : events >= limits.events || diskFull()) {
      if (optional) return null;
      throw new PlatformError(507, "event_budget");
    }
    const receivedAt = clock();
    if (event.observedAt > receivedAt) throw new PlatformError(400, "invalid_timestamp");
    const id = crypto.randomUUID();
    db.prepare(
      `insert into platform_events
      (id, workspace, type, source, severity, observed_at, received_at, correlation_id, dedup_key, payload_version, payload)
      values (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
    ).run(
      id,
      workspace,
      event.type,
      event.source,
      event.severity,
      event.observedAt,
      receivedAt,
      event.correlationId,
      event.dedupKey,
      payload,
    );
    return { id, duplicate: false };
  }

  function localEvent(
    type: "module.updated" | "adapter.updated" | "approval.requested" | "approval.decided",
    key: string,
    payload: unknown,
    correlationId = key,
  ) {
    append(
      {
        workspace,
        type,
        source: "operator",
        severity: "info",
        observedAt: clock(),
        correlationId,
        dedupKey: key,
        payload,
      },
      true,
    );
  }

  function adapterEnabled(id: string) {
    return (
      db
        .prepare("select enabled from platform_adapter_flags where workspace = ? and adapter = ?")
        .get(workspace, id)?.enabled === 1
    );
  }

  return {
    maintain,
    adapterEnabled,
    configureAdapter(user: SessionUser, id: string, enabled: boolean) {
      operator(user);
      if (adapterEnabled(id) === enabled) return;
      maintain();
      transaction(db, () => {
        db.prepare(
          `insert into platform_adapter_flags values (?, ?, ?)
          on conflict (workspace,adapter) do update set enabled = excluded.enabled`,
        ).run(workspace, id, Number(enabled));
        localEvent("adapter.updated", crypto.randomUUID(), { id, enabled });
        writeAudit(db, user.email, "Fixture adapter configuration", `${id} enabled=${enabled}`);
      });
    },
    // Persistent input entry point for trusted in-process producers. HTTP exposes only curated fixtures.
    recordEvent(input: EventInput) {
      maintain();
      return transaction(db, () => append(input));
    },
    configure(
      user: SessionUser,
      id: ModuleId,
      enabled: boolean,
      viewerRead: boolean,
      configuration?: ModuleState["configuration"],
    ) {
      operator(user);
      if (
        (id !== "notifications" && configuration?.defaultGroup) ||
        (id !== "assistant" && configuration?.displayName)
      )
        throw new PlatformError(400, "unsupported_configuration");
      if (id === "approvals" && viewerRead) throw new PlatformError(403, "operator_only");
      if ("fixed" in modules[id] && (!enabled || !viewerRead))
        throw new PlatformError(409, "core_module");
      maintain();
      const current = moduleState(db, id, user.role);
      const encoded = JSON.stringify(configuration ?? current.configuration);
      if (
        current.enabled === enabled &&
        current.viewerRead === viewerRead &&
        encoded === JSON.stringify(current.configuration)
      )
        return current;
      return transaction(db, () => {
        db.prepare(
          `insert into platform_modules values (?, ?, ?, ?, ?)
          on conflict(workspace,module) do update set enabled = excluded.enabled, viewer_read = excluded.viewer_read, config_json = excluded.config_json`,
        ).run(workspace, id, Number(enabled), Number(viewerRead), encoded);
        localEvent("module.updated", crypto.randomUUID(), { module: id, enabled, viewerRead });
        writeAudit(
          db,
          user.email,
          "Module configuration",
          `${id} enabled=${enabled} viewer_read=${viewerRead}`,
        );
        return moduleState(db, id, user.role);
      });
    },
    /**
     * Post or update the one inbox row for a subject. With reopen, everyone's read, acknowledged or dismissed state for
     * that row is cleared, so a problem that comes back is seen again rather than staying dismissed.
     */
    publishNotification(input: EventInput, notice: NotificationInput, options: { reopen?: boolean; essential?: boolean } = {}) {
      maintain();
      const item = notificationInput.parse(notice);
      if (input.source !== item.source || input.severity !== item.severity)
        throw new PlatformError(400, "invalid_notification");
      return transaction(db, () => {
        const essential = options.essential === true && item.source === "health";
        const event = append(input, false, essential);
        if (!event || event.duplicate) return event;
        const existing = db
          .prepare(
            "select id from platform_notifications where workspace = ? and source = ? and subject = ?",
          )
          .get(workspace, item.source, item.subject);
        if (!existing && count(db, "platform_notifications") >= limits.notifications + (essential ? limits.essentialReserve : 0))
          throw new PlatformError(507, "notification_budget");
        db.prepare(
          `insert into platform_notifications
          (id, workspace, source, subject, severity, title, message, device_id, integration_id, project_id, simulated, updated_at)
          values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          on conflict(workspace,source,subject) do update set updated_at = excluded.updated_at,
            severity = excluded.severity, title = excluded.title, message = excluded.message,
            device_id = excluded.device_id, integration_id = excluded.integration_id, project_id = excluded.project_id,
            occurrences = occurrences + 1`,
        ).run(
          crypto.randomUUID(),
          workspace,
          item.source,
          item.subject,
          item.severity,
          item.title,
          item.message,
          item.device ?? null,
          item.integration ?? null,
          item.project ?? null,
          Number(item.source === "fixture"),
          clock(),
        );
        if (options.reopen) {
          db.prepare(
            `delete from platform_inbox_state where notification_id =
              (select id from platform_notifications where workspace = ? and source = ? and subject = ?)`,
          ).run(workspace, item.source, item.subject);
        }
        return event;
      });
    },
    /**
     * Sys's notifications (security incidents) and the health watch's (which name mounts and containers) are for the
     * operator only, whatever a viewer's Notifications access.
     */
    listNotifications(
      user: SessionUser,
      simulated: boolean,
      state: string,
      severity: string,
      related: string,
      page: number,
    ) {
      return db
        .prepare(
          `select n.id, n.source, n.severity, n.title, n.message, n.device_id, n.integration_id, n.project_id,
        n.simulated, n.updated_at, n.occurrences, coalesce(s.state,'unread') as state,
        (select o.link from ozo_notices o where o.subject = n.subject and n.source = 'ozo') as link
        from platform_notifications n left join platform_inbox_state s on s.notification_id = n.id and s.user_id = ?
        where n.workspace = ? and n.updated_at >= ? and n.simulated <= ?
        and (n.source not in ('sys', 'health') or ? = 'operator')
        and (case when ? = 'active' then coalesce(s.state,'unread') <> 'dismissed' else coalesce(s.state,'unread') = ? end)
        and (? = '' or n.severity = ?) and (? = '' or ? in (n.device_id,n.integration_id,n.project_id))
        order by n.updated_at desc, n.id desc limit ? offset ?`,
        )
        .all(
          user.id,
          workspace,
          clock() - limits.historyDays * day,
          Number(simulated),
          user.role,
          state,
          state,
          severity,
          severity,
          related,
          related,
          limits.page + 1,
          page * limits.page,
        );
    },
    markNotification(
      user: SessionUser,
      id: string,
      next: Exclude<z.infer<typeof inboxState>, "unread">,
      simulated: boolean,
    ) {
      const row = db
        .prepare(
          `select coalesce(s.state,'unread') as state
        from platform_notifications n left join platform_inbox_state s on s.notification_id = n.id and s.user_id = ?
        where n.id = ? and n.workspace = ? and n.simulated <= ? and n.updated_at >= ?
        and (n.source not in ('sys', 'health') or ? = 'operator')`,
        )
        .get(user.id, id, workspace, Number(simulated), clock() - limits.historyDays * day, user.role);
      if (!row) throw new PlatformError(404, "not_found");
      const order = ["unread", "read", "acknowledged", "dismissed"];
      if (order.indexOf(String(row.state)) >= order.indexOf(next)) return row.state;
      if (row.state === "unread" && count(db, "platform_inbox_state") >= limits.inboxStates)
        throw new PlatformError(507, "inbox_budget");
      db.prepare(
        `insert into platform_inbox_state values (?, ?, ?)
        on conflict(notification_id,user_id) do update set state = excluded.state`,
      ).run(id, user.id, next);
      return next;
    },
    requestApproval(user: SessionUser, request: FixtureRequest) {
      operator(user);
      const now = clock();
      if (request.expiresAt <= now || request.expiresAt > now + 15 * 60_000)
        throw new PlatformError(400, "invalid_expiry");
      const action = {
        workspace,
        action: request.action,
        target: request.target,
        parameters: { scenario: request.parameters.scenario },
        requester: user.id,
        expiresAt: request.expiresAt,
        permission: "platform.fixture.approve",
      };
      const encoded = JSON.stringify(action);
      const hash = hashToken(encoded);
      maintain();
      return transaction(db, () => {
        const prior = db
          .prepare(
            `select id, action_hash, status from platform_approvals
          where workspace = ? and requester = ? and request_key = ?`,
          )
          .get(workspace, user.id, request.requestKey);
        if (prior) {
          if (prior.action_hash !== hash) throw new PlatformError(409, "idempotency_conflict");
          return { id: prior.id, hash, status: prior.status, duplicate: true };
        }
        if (count(db, "platform_approvals") >= limits.approvals || diskFull())
          throw new PlatformError(507, "approval_budget");
        const id = crypto.randomUUID();
        db.prepare(
          `insert into platform_approvals
          (id, workspace, requester, request_key, action_json, action_hash, expires_at, created_at, status)
          values (?, ?, ?, ?, ?, ?, ?, ?, 'pending')`,
        ).run(id, workspace, user.id, request.requestKey, encoded, hash, request.expiresAt, now);
        localEvent("approval.requested", id, { id });
        writeAudit(db, user.email, "Simulation approval requested", id);
        return { id, hash, status: "pending", duplicate: false };
      });
    },
    listApprovals(page: number) {
      return db
        .prepare(
          `select id, action_json, action_hash, expires_at, created_at, decided_at,
        case when status = 'pending' and expires_at <= ? then 'expired' else status end as status
        from platform_approvals where workspace = ? and created_at >= ? order by created_at desc,id desc limit ? offset ?`,
        )
        .all(
          clock(),
          workspace,
          clock() - limits.historyDays * day,
          limits.page + 1,
          page * limits.page,
        );
    },
    decideApproval(user: SessionUser, id: string, hash: string, decision: "approve" | "reject") {
      operator(user);
      const now = clock();
      return transaction(db, () => {
        const row = db
          .prepare("select * from platform_approvals where workspace = ? and id = ?")
          .get(workspace, id);
        if (!row) throw new PlatformError(404, "not_found");
        if (row.expires_at != null && Number(row.expires_at) <= now)
          throw new PlatformError(409, "approval_expired");
        if (row.status !== "pending") throw new PlatformError(409, "approval_terminal");
        if (row.requester !== user.id) throw new PlatformError(403, "forbidden");
        if (row.action_hash !== hash || hashToken(String(row.action_json)) !== hash)
          throw new PlatformError(409, "approval_mismatch");
        const binding = boundAction.safeParse(JSON.parse(String(row.action_json)));
        if (
          !binding.success ||
          binding.data.requester !== user.id ||
          binding.data.expiresAt !== row.expires_at
        ) {
          throw new PlatformError(409, "approval_mismatch");
        }
        const status = decision === "approve" ? "simulated" : "rejected";
        const result = db
          .prepare(
            `update platform_approvals set status = ?, decided_by = ?, decided_at = ?
          where workspace = ? and id = ? and status = 'pending' and expires_at > ? and action_hash = ?`,
          )
          .run(status, user.id, now, workspace, id, now, hash);
        if (result.changes !== 1) throw new PlatformError(409, "approval_terminal");
        localEvent("approval.decided", id, { id, outcome: status });
        writeAudit(db, user.email, "Simulation approval decided", `${id} ${status}`);
        return { status };
      });
    },
    resources() {
      const disk = storage(dataDir);
      const memory = process.memoryUsage();
      const notificationTextBytes = Number(
        db
          .prepare(
            `select coalesce(sum(length(cast(title || message as blob))), 0) as bytes
        from platform_notifications`,
          )
          .get()?.bytes,
      );
      return {
        disk,
        notificationTextBytes,
        memory: { rssBytes: memory.rss, heapUsedBytes: memory.heapUsed },
        limits,
        storageStatus:
          disk.totalBytes >= limits.stopBytes
            ? "blocked"
            : disk.totalBytes >= limits.warningBytes
              ? "warning"
              : "ok",
        rows: {
          events: count(db, "platform_events"),
          notifications: count(db, "platform_notifications"),
          inboxStates: count(db, "platform_inbox_state"),
          approvals: count(db, "platform_approvals"),
        },
      };
    },
  };
}
