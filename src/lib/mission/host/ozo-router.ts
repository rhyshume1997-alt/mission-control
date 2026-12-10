import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { inferenceLimits } from "../ozo/policy.ts";
import { writeAudit, type SessionUser } from "./auth.ts";
import type { InferenceLease } from "./inference-lease.ts";
import type { Model, OzoProvider } from "./ozo-provider.ts";
import {
  chatInput,
  createOzoStore,
  idSchema,
  memoryInput,
  pageSchema,
  turnInput,
} from "./ozo-store.ts";
import { PlatformError } from "./platform-store.ts";

export type OzoOptions = {
  provider?: OzoProvider;
  admission?: () => "manual_pause" | "gaming" | "gpu_pressure" | "desktop_offline" | null;
  budgets?: {
    operatorBytes: number;
    globalBytes: number;
    diskBytes: number;
  };
  timing?: { inactivityMs: number; overallMs: number; recheckMs: number };
  /** The shared local inference lease. Ozo holds it while generating, so no agent run starts at the same time. */
  inference?: InferenceLease;
  /**
   * A reason the desktop is under resource pressure right now (low free RAM or VRAM, or the GPU busy with something else),
   * or null. While Ozo's model is being kept warm, pressure unloads it at once instead of waiting for the 5-minute retention.
   */
  pressure?: () => string | null;
  pressureCheckMs?: number;
  /** The host's read-only digest of agent activity, attached to a turn only when the owner asks. Null when unavailable. */
  agentActivity?: () => string | null;
};

/** How long Ozo asks the runtime to keep its model loaded after a reply (owner decision, 6 December 2026). */
export const ozoRetentionMs = 5 * 60_000;

type Context = {
  request: Request;
  path: string;
  url: URL;
  user: () => SessionUser | null;
  allowed: (user: SessionUser) => boolean;
  read: () => Promise<Record<string, unknown>>;
  json: (body: unknown, status?: number) => Response;
  /**
   * Set for a device acting for the operator (the interactive companion). Enforced here, not only by the device's route:
   * chat only (status, models, list, create, read, generate, cancel), never saved memory, never a conversation that uses
   * memory, never the agent-activity digest, and no settings, memory, rename or deletion routes.
   */
  device?: boolean;
};

type Generation = {
  owner: string;
  chat: string;
  memoryIds: string[];
  stop: (discard?: boolean) => void;
};

const enabledBody = z.strictObject({ enabled: z.boolean() });

export function createOzo(db: DatabaseSync, dataDir: string, options: OzoOptions) {
  const store = createOzoStore(db, dataDir, options.budgets);
  let active: Generation | null = null;
  let inventoryWork: Promise<Model[]> | null = null;
  let preflight: { owner: string; chat: string; cancelled: boolean } | null = null;
  let closed = false;
  const timing = options.timing ?? {
    inactivityMs: inferenceLimits.inactivityMs,
    overallMs: inferenceLimits.overallMs,
    recheckMs: 250,
  };
  const admission = () => options.admission?.() ?? null;
  /** The model kept warm after the last completed reply, if it is still inside the retention period. */
  let warm: { model: string; until: number } | null = null;
  let unloading = false;
  const pressureTimer = setInterval(() => {
    if (!warm || active || unloading || closed) return;
    if (Date.now() >= warm.until) {
      warm = null;
      return;
    }
    const reason = options.pressure?.() ?? null;
    if (!reason || !options.provider?.unload) return;
    const model = warm.model;
    unloading = true;
    void options.provider
      .unload(model, AbortSignal.timeout(inferenceLimits.connectionMs))
      .then(
        () => {
          if (warm?.model === model) warm = null;
          writeAudit(db, "ozo", "Ozo model unloaded under resource pressure", `${model}: ${reason}`.slice(0, 200));
        },
        () => writeAudit(db, "ozo", "Ozo model unload failed", `${model}: ${reason}`.slice(0, 200)),
      )
      .finally(() => {
        unloading = false;
      });
  }, options.pressureCheckMs ?? 30_000);
  pressureTimer.unref?.();

  function models() {
    if (!options.provider || admission()) return Promise.resolve([]);
    if (!inventoryWork) {
      inventoryWork = options.provider.models(AbortSignal.timeout(inferenceLimits.connectionMs));
      const clear = () => {
        inventoryWork = null;
      };
      void inventoryWork.then(clear, clear);
    }
    return inventoryWork;
  }

  function stream(
    ctx: Context,
    owner: string,
    chat: string,
    memoryIds: string[],
    run: ReturnType<typeof store.begin>,
    provider: OzoProvider,
    model: string,
    authorized: () => boolean,
  ) {
    const abort = new AbortController();
    let sent = false;
    let confirmed = false;
    let final = false;
    let reply = "";
    let replyBytes = 0;
    let idle: ReturnType<typeof setTimeout>;
    let channel: ReadableStreamDefaultController<Uint8Array>;
    let disconnect: () => void;
    const encoder = new TextEncoder();

    function write(payload: object) {
      channel.enqueue(encoder.encode(JSON.stringify(payload) + "\n"));
    }

    function refreshIdle() {
      clearTimeout(idle);
      idle = setTimeout(() => finish("failed"), timing.inactivityMs);
    }

    function finish(status: "completed" | "failed" | "cancelled", discard = false) {
      if (final) return;
      final = true;
      abort.abort();
      clearInterval(check);
      clearTimeout(deadline);
      clearTimeout(idle);
      if (disconnect) ctx.request.signal.removeEventListener("abort", disconnect);
      let result = status;
      try {
        if (!closed) {
          store.finish(run.generation, status, discard ? "" : reply);
          if (!sent || confirmed) store.release(run.generation);
        }
      } catch {
        // Retain the fence if the database could not durably finalise the turn.
        result = "failed";
      } finally {
        active = null;
        options.inference?.release(`ozo-${run.generation}`);
        if (result === "completed") warm = { model, until: Date.now() + ozoRetentionMs };
        try {
          write({ type: result });
          channel.close();
        } catch {
          /* Browser disconnected. */
        }
      }
    }

    const authorizedNow = () => {
      try {
        return authorized() && !admission() && !closed;
      } catch {
        return false;
      }
    };
    const check = setInterval(() => {
      if (!authorizedNow()) finish("cancelled", true);
    }, timing.recheckMs);
    const deadline = setTimeout(() => finish("failed"), timing.overallMs);
    active = { owner, chat, memoryIds, stop: (discard) => finish("cancelled", discard) };
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        channel = controller;
        disconnect = () => finish("cancelled");
        ctx.request.signal.addEventListener("abort", disconnect, { once: true });
        if (ctx.request.signal.aborted || !authorizedNow()) {
          finish("cancelled", true);
          return;
        }
        write({ type: "accepted", id: run.generation, contextOmitted: run.omitted });
        refreshIdle();
        void Promise.resolve()
          .then(() => {
            if (!authorizedNow()) {
              finish("cancelled", true);
              return;
            }
            abort.signal.throwIfAborted();
            options.inference?.acquireOzo(`ozo-${run.generation}`);
            return provider.chat(model, run.messages, {
              signal: abort.signal,
              started() {
                abort.signal.throwIfAborted();
                if (!authorizedNow()) throw new Error("ozo_no_access");
                sent = true;
              },
              activity() {
                if (!final) refreshIdle();
              },
              delta(text) {
                if (final) return;
                if (!authorizedNow()) {
                  finish("cancelled", true);
                  return;
                }
                if (!sent || typeof text !== "string" || !text)
                  throw new Error("ozo_invalid_delta");
                replyBytes += Buffer.byteLength(text);
                if (replyBytes > inferenceLimits.outputBytes) throw new Error("ozo_reply_budget");
                // Bound queued JSON frames even when the consumer does not read.
                if ((channel.desiredSize ?? 0) < -2048) throw new Error("ozo_slow_consumer");
                reply += text;
                write({ type: "delta", text });
              },
              terminated() {
                if (!sent) return;
                confirmed = true;
                if (final && !closed) store.release(run.generation);
              },
            });
          })
          .then(
            () => {
              if (final) return;
              if (!authorizedNow()) finish("cancelled", true);
              else finish(confirmed ? "completed" : "failed");
            },
            () => finish("failed", !authorizedNow()),
          );
      },
      cancel() {
        finish("cancelled");
      },
    });
    return new Response(body, {
      headers: {
        "content-type": "application/x-ndjson; charset=utf-8",
        "cache-control": "no-store, no-transform",
        "x-accel-buffering": "no",
        "x-content-type-options": "nosniff",
      },
    });
  }

  return {
    /** Read-only: Ozo's own state for the office. No conversation content. */
    snapshot(): { configured: boolean; admission: string | null; generation: "busy" | "quarantined" | "idle"; warmModel: string | null } {
      const blocked = admission();
      return {
        configured: !!options.provider,
        admission: blocked ? String(blocked).slice(0, 160) : null,
        generation: active || preflight ? "busy" : store.fence() ? "quarantined" : "idle",
        warmModel: warm && Date.now() < warm.until ? warm.model : null,
      };
    },
    close() {
      clearInterval(pressureTimer);
      active?.stop();
      closed = true;
    },
    async handle(ctx: Context) {
      const user = ctx.user();
      if (!user) return ctx.json({ error: "unauthorized" }, 401);
      if (user.role !== "operator" || !ctx.allowed(user))
        return ctx.json({ error: "not_found" }, 404);
      const owner = user.id;
      const authorized = () => {
        const current = ctx.user();
        return (
          current?.sessionId === user.sessionId &&
          current.role === "operator" &&
          ctx.allowed(current)
        );
      };
      async function body() {
        const result = await ctx.read();
        if (!authorized()) throw new PlatformError(401, "unauthorized");
        return result;
      }
      const [area, id, action, ...extra] = ctx.path.slice("/api/v1/ozo/".length).split("/");
      const method = ctx.request.method;
      const page = () => pageSchema.parse(ctx.url.searchParams.get("page") ?? "0");
      const pinnedWorkspace = ctx.url.searchParams.get("workspace");
      if (extra.length || (pinnedWorkspace !== null && pinnedWorkspace !== "home")) {
        return ctx.json({ error: "not_found" }, 404);
      }

      try {
        if (ctx.device) {
          const deviceRoute =
            area === "status" || area === "models"
              ? method === "GET" && !id
              : area === "conversations" &&
                (!id
                  ? method === "GET" || method === "POST"
                  : !action
                    ? method === "GET"
                    : method === "POST" && (action === "generate" || action === "cancel"));
          if (!deviceRoute) return ctx.json({ error: "not_found" }, 404);
          // A conversation that uses saved memory, or ever did, does not exist for a device.
          if (id && (idSchema.parse(id), !store.memoryFree(owner, id)))
            return ctx.json({ error: "ozo_not_found" }, 404);
        }
        if (area === "status" && method === "GET" && !id) {
          return ctx.json({
            inferenceConfigured: !!options.provider,
            admission: admission(),
            generation: active || preflight ? "busy" : store.fence() ? "quarantined" : "idle",
            memoryEnabled: store.memoryEnabled(owner),
            resources: store.resources(owner),
          });
        }
        if (area === "models" && method === "GET" && !id) {
          if (!options.provider || admission()) return ctx.json({ models: [], status: "offline" });
          if (active || preflight || store.fence()) return ctx.json({ models: [], status: "busy" });
          let list;
          try {
            list = await models();
          } catch {
            list = null;
          }
          if (!authorized()) return ctx.json({ error: "unauthorized" }, 401);
          return ctx.json({
            models: list?.map((entry) => ({ name: entry.name })) ?? [],
            status: list ? "available" : "offline",
          });
        }
        if (area === "memory-settings" && !id && method === "PUT") {
          const input = enabledBody.parse(await body());
          store.setMemory(owner, input.enabled);
          if (!input.enabled && active?.owner === owner && active.memoryIds.length)
            active.stop(true);
          return ctx.json({ enabled: input.enabled });
        }
        if (area === "memories" && !action) {
          if (!id && method === "GET") return ctx.json({ rows: store.memories(owner) });
          if ((!id && method === "POST") || (id && method === "PUT")) {
            if (id) idSchema.parse(id);
            const result = store.saveMemory(owner, memoryInput.parse(await body()), id);
            if (id && active?.owner === owner && active.memoryIds.includes(id)) active.stop(true);
            return ctx.json(result);
          }
          if (method === "DELETE") {
            if (id) idSchema.parse(id);
            store.deleteMemory(owner, id);
            if (
              active?.owner === owner &&
              (id ? active.memoryIds.includes(id) : active.memoryIds.length)
            )
              active.stop(true);
            return ctx.json({ ok: true });
          }
        }
        if (area === "conversations") {
          if (!id && method === "GET")
            return ctx.json(
              store.list(
                owner,
                page(),
                z
                  .string()
                  .max(128)
                  .parse(ctx.url.searchParams.get("q") ?? ""),
                ctx.device === true,
              ),
            );
          if (!id && method === "POST") {
            const input = chatInput.parse(await body());
            return ctx.json(store.saveChat(owner, ctx.device ? { ...input, useMemory: false } : input), 201);
          }
          if (id) idSchema.parse(id);
          if (id && !action) {
            if (method === "GET") return ctx.json(store.turns(owner, id, page()));
            if (method === "PUT") {
              const input = chatInput.parse(await body());
              const row = store.saveChat(owner, input, id);
              if (!input.useMemory && active?.chat === id && active.memoryIds.length)
                active.stop(true);
              return ctx.json(row);
            }
            if (method === "DELETE") {
              store.deleteChat(owner, id);
              if (preflight?.chat === id && preflight.owner === owner) preflight.cancelled = true;
              if (active?.chat === id) active.stop(true);
              return ctx.json({ ok: true });
            }
          }
          if (id && action === "cancel" && method === "POST") {
            store.chat(owner, id);
            z.strictObject({}).parse(await body());
            if (active?.chat === id && active.owner === owner) active.stop();
            if (preflight?.chat === id && preflight.owner === owner) preflight.cancelled = true;
            return ctx.json({ ok: true });
          }
          if (id && action === "generate" && method === "POST") {
            const input = turnInput.parse(await body());
            if (ctx.device && (input.memories.length || input.agentActivity))
              return ctx.json({ error: "memory_not_allowed" }, 400);
            const duplicate = store.existing(owner, id, input);
            if (duplicate) return ctx.json({ ...duplicate, duplicate: true });
            const provider = options.provider;
            if (!provider || admission()) return ctx.json({ error: "ozo_offline" }, 503);
            if (active || preflight) return ctx.json({ error: "ozo_busy" }, 409);
            if (store.fence()) return ctx.json({ error: "ozo_quarantined" }, 409);
            const name = store.chat(owner, id).model;
            const pending = { owner, chat: id, cancelled: false };
            preflight = pending;
            try {
              let installed;
              try {
                installed = await models();
              } catch {
                return ctx.json({ error: "ozo_offline" }, 503);
              }
              if (!authorized() || ctx.request.signal.aborted)
                return ctx.json({ error: "unauthorized" }, 401);
              if (pending.cancelled) return ctx.json({ error: "ozo_cancelled" }, 409);
              if (admission()) return ctx.json({ error: "ozo_offline" }, 503);
              const selected = installed.find((entry) => entry.name === name);
              if (!selected) return ctx.json({ error: "ozo_model_unavailable" }, 409);
              let activity: string | null = null;
              if (input.agentActivity) {
                try {
                  activity = options.agentActivity?.() ?? null;
                } catch {
                  activity = null;
                }
              }
              // Checked again with nothing awaited before the turn begins: memory may have been switched on meanwhile.
              if (ctx.device && !store.memoryFree(owner, id)) return ctx.json({ error: "ozo_not_found" }, 404);
              const run = store.begin(owner, id, input, selected, activity);
              return stream(
                ctx,
                owner,
                id,
                input.memories.map((memory) => memory.id),
                run,
                provider,
                selected.name,
                authorized,
              );
            } finally {
              preflight = null;
            }
          }
        }
        return ctx.json({ error: "not_found" }, 404);
      } catch (error) {
        if (error instanceof PlatformError) return ctx.json({ error: error.code }, error.status);
        if (error instanceof z.ZodError) return ctx.json({ error: "ozo_invalid_input" }, 400);
        // Upstream and validation exceptions can contain prompt data. Never log them.
        if (error instanceof SyntaxError) return ctx.json({ error: "invalid_json" }, 400);
        if (error instanceof Error && error.constructor.name === "PayloadError")
          return ctx.json({ error: "payload_too_large" }, 413);
        return ctx.json({ error: "ozo_error" }, 500);
      }
    },
  };
}
