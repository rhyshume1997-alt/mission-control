import type { DatabaseSync } from "node:sqlite";
import { statSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import {
  details,
  inferenceLimits,
  personalities,
  personalityVersion,
  systemPrompt,
} from "../ozo/policy.ts";
import { hashToken } from "./crypto.ts";
import { modelName, type ChatMessage, type Model } from "./ozo-provider.ts";
import { PlatformError } from "./platform-store.ts";

export const storageLimits = {
  chats: 100,
  turns: 100,
  memories: 100,
  operatorBytes: 20 * 1024 * 1024,
  globalBytes: 64 * 1024 * 1024,
  diskBytes: 256 * 1024 * 1024,
} as const;

export const idSchema = z.uuid();
export const pageSchema = z.coerce.number().int().min(0).max(999);
const workspace = "home";
const pageSize = 20;
const size = (value: string) => Buffer.byteLength(value);
const text = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .refine((value) => size(value) <= max);
export const chatInput = z.strictObject({
  title: text(160),
  model: z.union([modelName, z.literal("")]),
  personality: z.enum(Object.keys(personalities) as (keyof typeof personalities)[]),
  detail: z.enum(Object.keys(details) as (keyof typeof details)[]),
  useMemory: z.boolean(),
});
export const memoryInput = z.strictObject({
  text: text(1024),
  category: z.enum(["fact", "preference"]),
  confirmed: z.literal(true),
  sourceTurn: idSchema.optional(),
});
export const turnInput = z
  .strictObject({
    requestKey: idSchema,
    prompt: text(inferenceLimits.userBytes).optional(),
    retryOf: idSchema.optional(),
    memories: z
      .array(z.strictObject({ id: idSchema, version: z.number().int().positive() }))
      .max(5)
      .refine((items) => new Set(items.map((item) => item.id)).size === items.length),
    critical: z.boolean(),
    /** Ask the host to attach its own read-only digest of agent activity, as untrusted data. */
    agentActivity: z.boolean().optional(),
  })
  .refine((input) => Boolean(input.prompt) !== Boolean(input.retryOf));
type ChatInput = z.infer<typeof chatInput>;
type TurnInput = z.infer<typeof turnInput>;
type MemoryInput = z.infer<typeof memoryInput>;

type ChatRow = {
  id: string;
  title: string;
  model: string;
  personality: ChatInput["personality"];
  detail: ChatInput["detail"];
  use_memory: number;
  updated_at: number;
};
type TurnRow = {
  id: string;
  prompt: string;
  original_prompt: string | null;
  reply: string;
  status: string;
};
type MemoryRow = {
  id: string;
  text: string;
  category: MemoryInput["category"];
  updated_at: number;
};

function paginate<T>(rows: T[]) {
  return { rows: rows.slice(0, pageSize), next: rows.length > pageSize };
}

export function createOzoStore(
  db: DatabaseSync,
  dataDir: string,
  budgets: {
    operatorBytes: number;
    globalBytes: number;
    diskBytes: number;
  } = storageLimits,
) {
  function transaction<T>(work: () => T): T {
    db.exec("begin immediate");
    try {
      const result = work();
      db.exec("commit");
      return result;
    } catch (error) {
      db.exec("rollback");
      throw error;
    }
  }

  function chat(owner: string, id: string) {
    const row = db
      .prepare("select * from ozo_chats where workspace = ? and owner = ? and id = ?")
      .get(workspace, owner, id) as ChatRow | undefined;
    if (!row) throw new PlatformError(404, "ozo_not_found");
    return row;
  }

  const bytes = (column: string) => `length(cast(${column} as blob))`;

  function usage(owner: string | null) {
    const row = db
      .prepare(
        `select
      (select coalesce(sum(${bytes("c.title")} + ${bytes("c.model")} + 128),0)
       from ozo_chats c where (? is null or c.owner = ?) and c.workspace = ?) +
      (select coalesce(sum(${bytes("t.prompt")} + ${bytes("t.reply")} + ${bytes("t.memories")} + 512 + t.reservation),0)
       from ozo_turns t join ozo_chats c on c.id = t.chat_id where (? is null or c.owner = ?) and c.workspace = ?) +
      (select coalesce(sum(${bytes("text")} + 128),0) from ozo_memories where (? is null or owner = ?) and workspace = ?) +
      (select count(*) * 64 from ozo_preferences where (? is null or owner = ?)) as total`,
      )
      .get(owner, owner, workspace, owner, owner, workspace, owner, owner, workspace, owner, owner);
    return Number(row?.total);
  }

  function diskBytes() {
    return [
      "mission.sqlite",
      "mission.sqlite-wal",
      "mission.sqlite-shm",
      "pre-restore.sqlite",
    ].reduce(
      (total, name) =>
        total + (statSync(join(dataDir, name), { throwIfNoEntry: false })?.size ?? 0),
      0,
    );
  }

  function requireSpace(owner: string, extra: number) {
    if (extra <= 0) return;
    if (
      diskBytes() + extra > budgets.diskBytes ||
      usage(owner) + extra > budgets.operatorBytes ||
      usage(null) + extra > budgets.globalBytes
    )
      throw new PlatformError(507, "ozo_storage_full");
  }

  function memoryEnabled(owner: string) {
    return (
      db.prepare("select memory_enabled from ozo_preferences where owner = ?").get(owner)
        ?.memory_enabled === 1
    );
  }

  // Pending reservations can be released after a restart, but the upstream fence cannot.
  db.prepare(
    "update ozo_turns set status = 'interrupted', reservation = 0 where status = 'pending'",
  ).run();

  function existing(owner: string, id: string, input: TurnInput) {
    chat(owner, id);
    const row = db
      .prepare(
        "select id, request_hash, status from ozo_turns where chat_id = ? and request_key = ?",
      )
      .get(id, input.requestKey);
    if (!row) return null;
    if (row.request_hash !== hashToken(JSON.stringify(input)))
      throw new PlatformError(409, "ozo_request_conflict");
    return { id: String(row.id), status: String(row.status) };
  }

  return {
    chat,
    existing,
    memoryEnabled,
    resources(owner: string) {
      return {
        operatorBytes: usage(owner),
        globalBytes: usage(null),
        diskBytes: diskBytes(),
        limits: { ...storageLimits, ...budgets },
      };
    },
    /** Whether a device may see this conversation: it does not use saved memory and no turn in it ever did. */
    memoryFree(owner: string, id: string) {
      const row = chat(owner, id);
      return !row.use_memory && !db.prepare("select 1 from ozo_turns where chat_id = ? and memories <> '[]' limit 1").get(id);
    },
    fence() {
      return db.prepare("select generation from ozo_fence where singleton = 1").get()?.generation;
    },
    release(generation: string) {
      db.prepare("delete from ozo_fence where generation = ?").run(generation);
    },
    /** `withoutMemory`: leave out conversations that use saved memory or ever did (for a device). */
    list(owner: string, page: number, search: string, withoutMemory = false) {
      return paginate(
        db
          .prepare(
            `select c.id,c.title,c.updated_at,c.model,c.personality,c.detail,c.use_memory
        from ozo_chats c where c.workspace = ? and c.owner = ? and (? = 0 or (c.use_memory = 0 and not exists (
          select 1 from ozo_turns m where m.chat_id = c.id and m.memories <> '[]'))) and
        (? = '' or instr(lower(c.title),lower(?)) > 0 or exists (
          select 1 from ozo_turns t where t.chat_id = c.id and
          (instr(lower(t.prompt),lower(?)) > 0 or instr(lower(t.reply),lower(?)) > 0)))
        order by c.updated_at desc,c.id desc limit ? offset ?`,
          )
          .all(workspace, owner, Number(withoutMemory), search, search, search, search, pageSize + 1, page * pageSize),
      );
    },
    turns(owner: string, id: string, page: number) {
      const conversation = chat(owner, id);
      return {
        conversation,
        ...paginate(
          db
            .prepare(
              `select t.id,t.prompt,t.reply,t.status,t.model,t.model_digest,t.personality,
        t.personality_version,t.detail,t.critical,t.memories,t.created_at,t.retry_of
        from ozo_turns t where t.chat_id = ? order by t.seq desc limit ? offset ?`,
            )
            .all(id, pageSize + 1, page * pageSize),
        ),
      };
    },
    saveChat(owner: string, input: ChatInput, id?: string) {
      return transaction(() => {
        if (id) {
          const row = chat(owner, id);
          requireSpace(
            owner,
            size(input.title) + size(input.model) - size(row.title) - size(row.model),
          );
          db.prepare(
            `update ozo_chats set title = ?, model = ?, personality = ?, detail = ?, use_memory = ?, updated_at = ?
            where id = ? and owner = ? and workspace = ?`,
          ).run(
            input.title,
            input.model,
            input.personality,
            input.detail,
            Number(input.useMemory),
            Date.now(),
            id,
            owner,
            workspace,
          );
          return chat(owner, id);
        }
        const row = db
          .prepare("select count(*) as n from ozo_chats where owner = ? and workspace = ?")
          .get(owner, workspace);
        if (Number(row?.n) >= storageLimits.chats) throw new PlatformError(507, "ozo_chat_limit");
        requireSpace(owner, size(input.title) + size(input.model) + 128);
        id = crypto.randomUUID();
        db.prepare("insert into ozo_chats values (?,?,?,?,?,?,?,?,?)").run(
          id,
          workspace,
          owner,
          input.title,
          input.model,
          input.personality,
          input.detail,
          Number(input.useMemory),
          Date.now(),
        );
        return chat(owner, id);
      });
    },
    deleteChat(owner: string, id: string) {
      chat(owner, id);
      db.prepare("delete from ozo_chats where id = ? and owner = ? and workspace = ?").run(
        id,
        owner,
        workspace,
      );
    },
    setMemory(owner: string, enabled: boolean) {
      if (enabled && !db.prepare("select 1 from ozo_preferences where owner = ?").get(owner))
        requireSpace(owner, 64);
      if (!enabled) {
        db.prepare("delete from ozo_preferences where owner = ?").run(owner);
        return;
      }
      db.prepare(
        `insert into ozo_preferences values (?, ?) on conflict(owner)
        do update set memory_enabled = excluded.memory_enabled`,
      ).run(owner, Number(enabled));
    },
    memories(owner: string) {
      return db
        .prepare(
          `select id,text,category,updated_at,source_turn from ozo_memories
        where owner = ? and workspace = ? order by updated_at desc,id desc`,
        )
        .all(owner, workspace) as MemoryRow[];
    },
    saveMemory(owner: string, input: MemoryInput, id?: string) {
      return transaction(() => {
        if (!memoryEnabled(owner)) throw new PlatformError(409, "ozo_memory_disabled");
        if (
          input.sourceTurn &&
          !db
            .prepare(
              `select 1 from ozo_turns t join ozo_chats c on c.id = t.chat_id
          where t.id = ? and c.owner = ? and c.workspace = ?`,
            )
            .get(input.sourceTurn, owner, workspace)
        ) {
          throw new PlatformError(404, "ozo_not_found");
        }
        if (id) {
          const row = db
            .prepare("select text from ozo_memories where owner = ? and workspace = ? and id = ?")
            .get(owner, workspace, id);
          if (!row) throw new PlatformError(404, "ozo_not_found");
          requireSpace(owner, size(input.text) - size(String(row.text)));
          db.prepare(
            "update ozo_memories set text = ?, category = ?, updated_at = max(updated_at + 1, ?) where owner = ? and workspace = ? and id = ?",
          ).run(input.text, input.category, Date.now(), owner, workspace, id);
        } else {
          const row = db
            .prepare("select count(*) as n from ozo_memories where owner = ? and workspace = ?")
            .get(owner, workspace);
          if (Number(row?.n) >= storageLimits.memories)
            throw new PlatformError(507, "ozo_memory_limit");
          requireSpace(owner, size(input.text) + 128);
          id = crypto.randomUUID();
          db.prepare("insert into ozo_memories values (?,?,?,?,?,?,?)").run(
            id,
            workspace,
            owner,
            input.text,
            input.category,
            Date.now(),
            input.sourceTurn ?? null,
          );
        }
        return {
          id,
          version: Number(
            db.prepare("select updated_at from ozo_memories where id = ?").get(id)?.updated_at,
          ),
        };
      });
    },
    deleteMemory(owner: string, id?: string) {
      db.prepare(
        "delete from ozo_memories where owner = ? and workspace = ? and (? is null or id = ?)",
      ).run(owner, workspace, id ?? null, id ?? null);
    },
    begin(owner: string, id: string, input: TurnInput, selectedModel: Model, agentActivity: string | null = null) {
      return transaction(() => {
        const conversation = chat(owner, id);
        if (conversation.model !== selectedModel.name)
          throw new PlatformError(409, "ozo_model_changed");
        if (db.prepare("select 1 from ozo_fence where singleton = 1").get())
          throw new PlatformError(409, "ozo_quarantined");
        const row = db.prepare("select count(*) as n from ozo_turns where chat_id = ?").get(id);
        if (Number(row?.n) >= storageLimits.turns) throw new PlatformError(507, "ozo_turn_limit");
        const original = input.retryOf
          ? db
              .prepare(
                "select prompt, status from ozo_turns where chat_id = ? and id = ? and prompt <> ''",
              )
              .get(id, input.retryOf)
          : null;
        if (
          input.retryOf &&
          (!original || original.status === "pending" || original.status === "completed")
        ) {
          throw new PlatformError(409, "ozo_retry_unavailable");
        }
        const prompt = input.prompt ?? String(original?.prompt ?? "");
        if (input.memories.length && (!conversation.use_memory || !memoryEnabled(owner))) {
          throw new PlatformError(409, "ozo_memory_disabled");
        }
        const find = db.prepare(
          "select text,updated_at from ozo_memories where owner = ? and workspace = ? and id = ?",
        );
        const memories = input.memories.map(({ id: memoryId, version }) => {
          const item = find.get(owner, workspace, memoryId);
          if (!item) throw new PlatformError(404, "ozo_not_found");
          if (item.updated_at !== version) throw new PlatformError(409, "ozo_memory_changed");
          return String(item.text);
        });
        const memoryContext = memories.length ? JSON.stringify(memories) : "";
        if (size(memoryContext) > 512) throw new PlatformError(413, "ozo_memory_context_limit");
        if (input.agentActivity && agentActivity === null)
          throw new PlatformError(409, "ozo_agent_activity_unavailable");
        const activity = input.agentActivity ? agentActivity : null;
        if (activity !== null && size(activity) > 2048)
          throw new PlatformError(413, "ozo_context_limit");
        const system = systemPrompt(conversation.personality, conversation.detail, input.critical);
        const start: ChatMessage[] = [{ role: "system", content: system }];
        // The structured text below has user role and conveys no system authority.
        const turn: ChatMessage = {
          role: "user",
          content:
            memoryContext || activity !== null
              ? JSON.stringify({
                  request: prompt,
                  ...(memoryContext ? { untrusted_saved_memory: memories } : {}),
                  ...(activity !== null ? { untrusted_agent_activity: activity } : {}),
                })
              : prompt,
        };
        const estimate = (message: ChatMessage) => size(message.content) + 32;
        let estimated = 256 + estimate(start[0]!) + estimate(turn);
        if (estimated > inferenceLimits.inputTokens - inferenceLimits.outputTokens)
          throw new PlatformError(413, "ozo_context_limit");
        const previous = db
          .prepare(
            `select t.id,t.prompt,t.reply,t.status,original.prompt as original_prompt
          from ozo_turns t left join ozo_turns original on original.id = t.retry_of
          where t.chat_id = ? and t.status = 'completed' order by t.seq desc`,
          )
          .all(id) as TurnRow[];
        const history: ChatMessage[] = [];
        let omitted = false;
        for (const past of previous) {
          const userMessage: ChatMessage = {
            role: "user",
            content: past.prompt || past.original_prompt || "",
          };
          const reply: ChatMessage = { role: "assistant", content: past.reply };
          estimated += estimate(userMessage) + estimate(reply);
          if (estimated > inferenceLimits.inputTokens - inferenceLimits.outputTokens) {
            omitted = true;
            break;
          }
          history.unshift(userMessage, reply);
        }
        const messages = [...start, ...history, turn];
        if (size(JSON.stringify(messages)) > inferenceLimits.inputBytes)
          throw new PlatformError(413, "ozo_context_limit");
        const encodedIds = JSON.stringify(input.memories.map((memory) => memory.id));
        requireSpace(
          owner,
          size(input.prompt ?? "") + size(encodedIds) + 512 + inferenceLimits.outputBytes,
        );
        const generation = crypto.randomUUID();
        const now = Date.now();
        db.prepare(
          `insert into ozo_turns
          (id,chat_id,request_key,request_hash,prompt,retry_of,reply,reservation,model,model_digest,personality,
           personality_version,detail,critical,memories,status,created_at)
          values (?,?,?,?,?,?,'',?,?,?,?,?,?,?,?,'pending',?)`,
        ).run(
          generation,
          id,
          input.requestKey,
          hashToken(JSON.stringify(input)),
          input.prompt ?? "",
          input.retryOf ?? null,
          inferenceLimits.outputBytes,
          selectedModel.name,
          selectedModel.digest,
          conversation.personality,
          personalityVersion,
          conversation.detail,
          Number(input.critical),
          encodedIds,
          now,
        );
        db.prepare("insert into ozo_fence values (1,?,?)").run(generation, now);
        db.prepare("update ozo_chats set updated_at = ? where id = ?").run(now, id);
        return { generation, messages, omitted };
      });
    },
    finish(generation: string, status: "completed" | "failed" | "cancelled", reply: string) {
      if (size(reply) > inferenceLimits.outputBytes) throw new Error("ozo_reply_budget");
      db.prepare(
        "update ozo_turns set status = ?, reply = ?, reservation = 0 where id = ? and status = 'pending'",
      ).run(status, reply, generation);
    },
  };
}
