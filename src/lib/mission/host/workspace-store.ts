import { randomUUID } from "node:crypto";
import type { DatabaseSync, SQLInputValue, SQLOutputValue } from "node:sqlite";
import { autoTitle, ftsQuery, looksSecret, type Choice, type MessageStatus, type Price } from "../workspace/core.ts";

export type ChatRow = {
  id: string; title: string; titleManual: boolean; projectId: string | null; pinned: boolean; archived: boolean; choice: Choice;
  memory: boolean; localOnly: boolean; headId: string | null; summary: string | null; source: string; createdAt: number; updatedAt: number;
};
export type MessageRow = {
  id: string; chatId: string; parentId: string | null; role: "user" | "assistant"; content: string; status: MessageStatus;
  adapter: string | null; model: string | null; routeReason: string | null; error: string | null;
  inputTokens: number | null; outputTokens: number | null; costMicro: number; refs: Ref[]; missionId: string | null; createdAt: number; updatedAt: number;
};
export type Ref = { kind: "chat" | "artefact" | "memory" | "source" | "import"; id: string; title: string; chatId?: string; url?: string };
export type ProjectRow = { id: string; name: string; instructions: string; crossProject: boolean; createdAt: number; updatedAt: number; archivedAt: number | null };
export type MemoryRow = { id: string; scope: "personal" | "project"; projectId: string | null; text: string; sourceChat: string | null; enabled: boolean; /** The owner approved this memory for cloud models; otherwise local models only. */ cloud: boolean; createdAt: number; updatedAt: number };
export type Settings = {
  limits: { monthMicro: number; chatMicro: number; missionMicro: number };
  models: { everyday: string; deep: string; local: string };
  prices: Record<string, Price>;
  maxReplyTokens: number;
  historyTokens: number;
};
export const defaultSettings = (prices: Record<string, Price>): Settings => ({
  // Owner decision (brief, 6 December 2026): $90 a month for Mission Control, leaving $10 of the $100 credit for other use.
  limits: { monthMicro: 90_000_000, chatMicro: 3_000_000, missionMicro: 6_000_000 },
  models: { everyday: "claude-sonnet-5-5", deep: "claude-opus-5-5", local: "qwen2.5-coder:14b" },
  prices,
  maxReplyTokens: 8000,
  historyTokens: 60_000,
});

type Row = Record<string, SQLOutputValue>;
const bool = (v: unknown) => v === 1 || v === 1n;
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));

function chatFrom(r: Row): ChatRow {
  let choice: Choice = { kind: "auto" };
  try { choice = JSON.parse(String(r.choice)) as Choice; } catch { /* default */ }
  return {
    id: String(r.id), title: String(r.title), titleManual: bool(r.title_manual), projectId: (r.project_id as string) ?? null,
    pinned: bool(r.pinned), archived: bool(r.archived), choice, memory: bool(r.memory), localOnly: bool(r.local_only),
    headId: (r.head_id as string) ?? null, summary: (r.summary as string) ?? null, source: String(r.source),
    createdAt: Number(r.created_at), updatedAt: Number(r.updated_at),
  };
}
function messageFrom(r: Row): MessageRow {
  let refs: Ref[] = [];
  try { refs = JSON.parse(String(r.refs)) as Ref[]; } catch { /* none */ }
  return {
    id: String(r.id), chatId: String(r.chat_id), parentId: (r.parent_id as string) ?? null, role: r.role as "user" | "assistant",
    content: String(r.content), status: r.status as MessageStatus, adapter: (r.adapter as string) ?? null, model: (r.model as string) ?? null,
    routeReason: (r.route_reason as string) ?? null, error: (r.error as string) ?? null, inputTokens: num(r.input_tokens), outputTokens: num(r.output_tokens),
    costMicro: Number(r.cost_micro), refs, missionId: (r.mission_id as string) ?? null, createdAt: Number(r.created_at), updatedAt: Number(r.updated_at),
  };
}
const projectFrom = (r: Row): ProjectRow => ({ id: String(r.id), name: String(r.name), instructions: String(r.instructions), crossProject: bool(r.cross_project), createdAt: Number(r.created_at), updatedAt: Number(r.updated_at), archivedAt: num(r.archived_at) });
const memoryFrom = (r: Row): MemoryRow => ({ id: String(r.id), scope: r.scope as "personal" | "project", projectId: (r.project_id as string) ?? null, text: String(r.text), sourceChat: (r.source_chat as string) ?? null, enabled: bool(r.enabled), cloud: bool(r.cloud), createdAt: Number(r.created_at), updatedAt: Number(r.updated_at) });

export class NotFound extends Error {}

export function createWorkspaceStore(db: DatabaseSync, clock: () => number = Date.now) {
  const now = () => clock();
  // Joins a transaction already open on this connection (plan dispatch starts a part's chain inside its own).
  const tx = <T>(fn: () => T): T => {
    if (db.isTransaction) return fn();
    db.exec("begin immediate");
    try { const out = fn(); db.exec("commit"); return out; } catch (e) { db.exec("rollback"); throw e; }
  };
  const ownChat = (owner: string, id: string): ChatRow => {
    const r = db.prepare("select * from ws_chats where id = ? and owner = ?").get(id, owner) as Row | undefined;
    if (!r) throw new NotFound();
    return chatFrom(r);
  };
  const ownProject = (owner: string, id: string): ProjectRow => {
    const r = db.prepare("select * from ws_projects where id = ? and owner = ?").get(id, owner) as Row | undefined;
    if (!r) throw new NotFound();
    return projectFrom(r);
  };
  const index = (kind: string, ref: string, chatId: string | null, projectId: string | null, content: string) => {
    db.prepare("delete from ws_fts where kind = ? and ref = ?").run(kind, ref);
    if (content.trim()) db.prepare("insert into ws_fts (content, kind, ref, chat_id, project_id) values (?, ?, ?, ?, ?)").run(content, kind, ref, chatId, projectId);
  };

  return {
    /** Replies that were generating when the host stopped cannot be resumed; mark them so the owner can retry. */
    recover(): number {
      return Number(db.prepare("update ws_messages set status = 'interrupted', error = 'Mission Control restarted while this reply was being written.', updated_at = ? where status in ('pending','streaming')").run(now()).changes);
    },

    // ---- Chats ----
    chats(owner: string, opts: { archived?: boolean; projectId?: string | null; limit?: number } = {}): ChatRow[] {
      const rows = db.prepare(`select * from ws_chats where owner = ? and archived = ? ${opts.projectId !== undefined ? "and project_id is ?" : ""} order by pinned desc, updated_at desc limit ?`)
        .all(...([owner, opts.archived ? 1 : 0, ...(opts.projectId !== undefined ? [opts.projectId] : []), opts.limit ?? 300] as SQLInputValue[])) as Row[];
      return rows.map(chatFrom);
    },
    chat: ownChat,
    createChat(owner: string, input: { projectId?: string | null; choice?: Choice; localOnly?: boolean }, source: "native" | "station" = "native"): ChatRow {
      if (input.projectId) ownProject(owner, input.projectId);
      const id = randomUUID();
      const t = now();
      db.prepare("insert into ws_chats (id, owner, title, project_id, choice, local_only, source, created_at, updated_at) values (?, ?, 'New chat', ?, ?, ?, ?, ?, ?)")
        .run(id, owner, input.projectId ?? null, JSON.stringify(input.choice ?? { kind: "auto" }), input.localOnly ? 1 : 0, source, t, t);
      return ownChat(owner, id);
    },
    updateChat(owner: string, id: string, patch: Partial<{ title: string; pinned: boolean; archived: boolean; projectId: string | null; choice: Choice; memory: boolean; localOnly: boolean; headId: string }>): ChatRow {
      const chat = ownChat(owner, id);
      return tx(() => {
        if (patch.title !== undefined) db.prepare("update ws_chats set title = ?, title_manual = 1 where id = ?").run(patch.title.trim().slice(0, 120) || "Untitled", id);
        if (patch.pinned !== undefined) db.prepare("update ws_chats set pinned = ? where id = ?").run(patch.pinned ? 1 : 0, id);
        if (patch.archived !== undefined) db.prepare("update ws_chats set archived = ? where id = ?").run(patch.archived ? 1 : 0, id);
        if (patch.memory !== undefined) db.prepare("update ws_chats set memory = ? where id = ?").run(patch.memory ? 1 : 0, id);
        if (patch.localOnly !== undefined) db.prepare("update ws_chats set local_only = ? where id = ?").run(patch.localOnly ? 1 : 0, id);
        if (patch.choice !== undefined) db.prepare("update ws_chats set choice = ? where id = ?").run(JSON.stringify(patch.choice), id);
        if (patch.headId !== undefined) {
          const m = db.prepare("select id from ws_messages where id = ? and chat_id = ?").get(patch.headId, id);
          if (!m) throw new NotFound();
          db.prepare("update ws_chats set head_id = ? where id = ?").run(patch.headId, id);
        }
        if (patch.projectId !== undefined && patch.projectId !== chat.projectId) {
          if (patch.projectId) ownProject(owner, patch.projectId);
          db.prepare("update ws_chats set project_id = ? where id = ?").run(patch.projectId, id);
          // Search follows the chat to its new project, so its content is only retrievable where it now lives.
          db.prepare("update ws_fts set project_id = ? where chat_id = ?").run(patch.projectId, id);
        }
        return ownChat(owner, id);
      });
    },
    deleteChat(owner: string, id: string): void {
      ownChat(owner, id);
      tx(() => {
        db.prepare("delete from ws_fts where chat_id = ?").run(id);
        db.prepare("delete from ws_chats where id = ?").run(id);
      });
    },
    touch(id: string) { db.prepare("update ws_chats set updated_at = ? where id = ?").run(now(), id); },
    setAutoTitle(id: string, text: string) { db.prepare("update ws_chats set title = ? where id = ? and title_manual = 0 and title = 'New chat'").run(autoTitle(text), id); },

    // ---- Messages ----
    messages(owner: string, chatId: string): MessageRow[] {
      ownChat(owner, chatId);
      return (db.prepare("select * from ws_messages where chat_id = ? order by created_at, rowid").all(chatId) as Row[]).map(messageFrom);
    },
    message(id: string): MessageRow | null {
      const r = db.prepare("select * from ws_messages where id = ?").get(id) as Row | undefined;
      return r ? messageFrom(r) : null;
    },
    ownedMessage(owner: string, id: string): MessageRow {
      const r = db.prepare("select m.* from ws_messages m join ws_chats c on c.id = m.chat_id where m.id = ? and c.owner = ?").get(id, owner) as Row | undefined;
      if (!r) throw new NotFound();
      return messageFrom(r);
    },
    /** A user message and the empty reply that will follow it, in one transaction. The reply becomes the chat's head. */
    addExchange(owner: string, chatId: string, input: { parentId: string | null; content: string | null; reuseUserId?: string; missionId?: string | null }): { user: MessageRow; reply: MessageRow } {
      const chat = ownChat(owner, chatId);
      return tx(() => {
        const t = now();
        let userId = input.reuseUserId;
        if (!userId) {
          if (input.parentId && !db.prepare("select 1 from ws_messages where id = ? and chat_id = ?").get(input.parentId, chatId)) throw new NotFound();
          userId = randomUUID();
          db.prepare("insert into ws_messages (id, chat_id, parent_id, role, content, status, created_at, updated_at) values (?, ?, ?, 'user', ?, 'complete', ?, ?)")
            .run(userId, chatId, input.parentId, input.content ?? "", t, t);
          index("message", userId, chatId, chat.projectId, input.content ?? "");
        } else if (!db.prepare("select 1 from ws_messages where id = ? and chat_id = ? and role = 'user'").get(userId, chatId)) {
          throw new NotFound();
        }
        const replyId = randomUUID();
        db.prepare("insert into ws_messages (id, chat_id, parent_id, role, content, status, mission_id, created_at, updated_at) values (?, ?, ?, 'assistant', '', 'pending', ?, ?, ?)")
          .run(replyId, chatId, userId, input.missionId ?? null, t + 1, t + 1);
        db.prepare("update ws_chats set head_id = ?, updated_at = ? where id = ?").run(replyId, t, chatId);
        return { user: messageFrom(db.prepare("select * from ws_messages where id = ?").get(userId) as Row), reply: messageFrom(db.prepare("select * from ws_messages where id = ?").get(replyId) as Row) };
      });
    },
    progress(id: string, content: string) { db.prepare("update ws_messages set content = ?, status = 'streaming', updated_at = ? where id = ? and status in ('pending','streaming')").run(content, now(), id); },
    route(id: string, adapter: string, model: string, reason: string, refs: Ref[]) {
      db.prepare("update ws_messages set adapter = ?, model = ?, route_reason = ?, refs = ?, updated_at = ? where id = ?").run(adapter, model, reason, JSON.stringify(refs), now(), id);
    },
    finish(id: string, result: { status: MessageStatus; content: string; error?: string | null; inputTokens?: number | null; outputTokens?: number | null; costMicro?: number; refs?: Ref[] }) {
      const m = db.prepare("select chat_id from ws_messages where id = ?").get(id) as Row | undefined;
      if (!m) return;
      const chat = db.prepare("select project_id from ws_chats where id = ?").get(m.chat_id) as Row | undefined;
      tx(() => {
        db.prepare("update ws_messages set status = ?, content = ?, error = ?, input_tokens = ?, output_tokens = ?, cost_micro = ?, refs = coalesce(?, refs), updated_at = ? where id = ?")
          .run(result.status, result.content, result.error ?? null, result.inputTokens ?? null, result.outputTokens ?? null, result.costMicro ?? 0, result.refs ? JSON.stringify(result.refs) : null, now(), id);
        if (result.status === "complete") index("message", id, String(m.chat_id), (chat?.project_id as string) ?? null, result.content);
      });
    },

    // ---- Search and retrieval ----
    /** Keyword search across the owner's chats (titles, messages) and artefacts. Projects limit what a chat may see. */
    search(owner: string, text: string, scope: { projectIds: (string | null)[] | "all"; excludeChat?: string; limit?: number; relative?: number }): { kind: string; ref: string; chatId: string | null; title: string; snippet: string; at: number; rank: number }[] {
      const q = ftsQuery(text);
      if (!q) return [];
      const rows = db.prepare(`
        select f.kind, f.ref, f.chat_id, f.project_id, snippet(ws_fts, 0, '[', ']', ' … ', 24) as snip, bm25(ws_fts) as rank
        from ws_fts f where ws_fts match ? order by rank limit 200`).all(q) as Row[];
      const out: { kind: string; ref: string; chatId: string | null; title: string; snippet: string; at: number; rank: number }[] = [];
      let best: number | null = null;
      for (const r of rows) {
        const chatId = (r.chat_id as string) ?? null;
        if (scope.excludeChat && chatId === scope.excludeChat) continue;
        if (scope.projectIds !== "all" && !scope.projectIds.includes((r.project_id as string) ?? null)) continue;
        // bm25 is negative; closer to zero is a weaker match. Drop matches much weaker than the best one allowed here.
        const rank = Number(r.rank);
        if (best === null) best = rank;
        else if (scope.relative && rank > best * scope.relative) continue;
        if (r.kind === "artefact") {
          const a = db.prepare("select title, created_at from ws_artefacts where id = ? and owner = ?").get(r.ref, owner) as Row | undefined;
          if (!a) continue;
          out.push({ kind: "artefact", ref: String(r.ref), chatId, title: String(a.title), snippet: String(r.snip), at: Number(a.created_at), rank });
        } else {
          const c = db.prepare("select c.title, m.created_at from ws_messages m join ws_chats c on c.id = m.chat_id where m.id = ? and c.owner = ?").get(r.ref, owner) as Row | undefined;
          if (!c) continue;
          out.push({ kind: "message", ref: String(r.ref), chatId, title: String(c.title), snippet: String(r.snip), at: Number(c.created_at), rank });
        }
        if (out.length >= (scope.limit ?? 20)) break;
      }
      return out;
    },
    /** The text around a retrieved message: the message itself and the one before it (so a reply comes with its question). */
    excerpt(messageId: string): { question: string | null; text: string } | null {
      const m = db.prepare("select parent_id, content from ws_messages where id = ? and status = 'complete'").get(messageId) as Row | undefined;
      if (!m) return null;
      const parent = m.parent_id ? (db.prepare("select content from ws_messages where id = ?").get(m.parent_id) as Row | undefined) : undefined;
      return { question: parent ? String(parent.content) : null, text: String(m.content) };
    },
    chatTitles(owner: string, q: string): ChatRow[] {
      return (db.prepare("select * from ws_chats where owner = ? and title like ? escape '\\' order by updated_at desc limit 20").all(owner, `%${q.replace(/[%_\\]/g, (c) => "\\" + c)}%`) as Row[]).map(chatFrom);
    },

    // ---- Projects ----
    projects(owner: string): ProjectRow[] { return (db.prepare("select * from ws_projects where owner = ? and archived_at is null order by name collate nocase").all(owner) as Row[]).map(projectFrom); },
    project: ownProject,
    saveProject(owner: string, input: { id?: string; name: string; instructions?: string; crossProject?: boolean }): ProjectRow {
      const t = now();
      if (input.id) {
        ownProject(owner, input.id);
        db.prepare("update ws_projects set name = ?, instructions = ?, cross_project = ?, updated_at = ? where id = ?").run(input.name.trim().slice(0, 80), (input.instructions ?? "").slice(0, 8000), input.crossProject ? 1 : 0, t, input.id);
        return ownProject(owner, input.id);
      }
      const id = randomUUID();
      db.prepare("insert into ws_projects (id, owner, name, instructions, cross_project, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?)").run(id, owner, input.name.trim().slice(0, 80), (input.instructions ?? "").slice(0, 8000), input.crossProject ? 1 : 0, t, t);
      return ownProject(owner, id);
    },
    archiveProject(owner: string, id: string) { ownProject(owner, id); db.prepare("update ws_projects set archived_at = ? where id = ?").run(now(), id); },

    // ---- Memories ----
    memories(owner: string, filter: { projectId?: string | null; enabledOnly?: boolean; cloudOnly?: boolean } = {}): MemoryRow[] {
      const rows = db.prepare("select * from ws_memories where owner = ? order by updated_at desc limit 500").all(owner) as Row[];
      return rows.map(memoryFrom).filter((m) => (!filter.enabledOnly || m.enabled) && (!filter.cloudOnly || m.cloud) && (filter.projectId === undefined || m.scope === "personal" || m.projectId === filter.projectId));
    },
    saveMemory(owner: string, input: { id?: string; scope: "personal" | "project"; projectId?: string | null; text: string; enabled?: boolean; cloud?: boolean; sourceChat?: string | null; sourceMessage?: string | null }): MemoryRow {
      const text = input.text.trim().slice(0, 1000);
      if (!text) throw new Error("empty");
      if (looksSecret(text)) throw new SecretRefused();
      if (input.scope === "project") { if (!input.projectId) throw new NotFound(); ownProject(owner, input.projectId); }
      const t = now();
      if (input.id) {
        const r = db.prepare("select id from ws_memories where id = ? and owner = ?").get(input.id, owner);
        if (!r) throw new NotFound();
        db.prepare("update ws_memories set text = ?, enabled = ?, cloud = coalesce(?, cloud), updated_at = ? where id = ?").run(text, input.enabled === false ? 0 : 1, input.cloud === undefined ? null : input.cloud ? 1 : 0, t, input.id);
        return memoryFrom(db.prepare("select * from ws_memories where id = ?").get(input.id) as Row);
      }
      const id = randomUUID();
      // New memories stay on local models unless the owner approves them for cloud models.
      db.prepare("insert into ws_memories (id, owner, scope, project_id, text, source_chat, source_message, enabled, cloud, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(id, owner, input.scope, input.scope === "project" ? input.projectId! : null, text, input.sourceChat ?? null, input.sourceMessage ?? null, input.enabled === false ? 0 : 1, input.cloud === true ? 1 : 0, t, t);
      return memoryFrom(db.prepare("select * from ws_memories where id = ?").get(id) as Row);
    },
    deleteMemory(owner: string, id: string) {
      if (!db.prepare("delete from ws_memories where id = ? and owner = ?").run(id, owner).changes) throw new NotFound();
    },

    // ---- Spending ----
    recordUsage(u: { owner: string; adapter: string; model: string; chatId: string | null; missionId: string | null; inputTokens: number; outputTokens: number; costMicro: number; estimated: boolean }) {
      db.prepare("insert into ws_usage (at, owner, adapter, model, chat_id, mission_id, input_tokens, output_tokens, cost_micro, estimated) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(now(), u.owner, u.adapter, u.model, u.chatId, u.missionId, u.inputTokens, u.outputTokens, u.costMicro, u.estimated ? 1 : 0);
    },
    /** Spend so far: this calendar month (UTC) for an adapter, and for one chat and mission. */
    spent(adapter: string, chatId: string | null, missionId: string | null): { monthMicro: number; chatMicro: number; missionMicro: number } {
      const d = new Date(now());
      const monthStart = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
      const sum = (sql: string, ...args: (string | number)[]) => Number((db.prepare(sql).get(...args) as Row).s ?? 0);
      return {
        monthMicro: sum("select coalesce(sum(cost_micro),0) s from ws_usage where adapter = ? and at >= ?", adapter, monthStart),
        chatMicro: chatId ? sum("select coalesce(sum(cost_micro),0) s from ws_usage where chat_id = ?", chatId) : 0,
        missionMicro: missionId ? sum("select coalesce(sum(cost_micro),0) s from ws_usage where mission_id = ?", missionId) : 0,
      };
    },
    usageSummary(): { adapter: string; model: string; requests: number; inputTokens: number; outputTokens: number; costMicro: number; estimated: number }[] {
      const d = new Date(now());
      const monthStart = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
      return (db.prepare("select adapter, model, count(*) n, sum(input_tokens) i, sum(output_tokens) o, sum(cost_micro) c, sum(estimated) e from ws_usage where at >= ? group by adapter, model order by c desc").all(monthStart) as Row[])
        .map((r) => ({ adapter: String(r.adapter), model: String(r.model), requests: Number(r.n), inputTokens: Number(r.i), outputTokens: Number(r.o), costMicro: Number(r.c), estimated: Number(r.e) }));
    },

    // ---- Settings ----
    settings(owner: string, defaults: Settings): Settings {
      const r = db.prepare("select json from ws_settings where owner = ?").get(owner) as Row | undefined;
      if (!r) return defaults;
      try {
        const saved = JSON.parse(String(r.json)) as Partial<Settings>;
        return { ...defaults, ...saved, limits: { ...defaults.limits, ...saved.limits }, models: { ...defaults.models, ...saved.models }, prices: { ...defaults.prices, ...saved.prices } };
      } catch {
        return defaults;
      }
    },
    saveSettings(owner: string, s: Settings) {
      db.prepare("insert into ws_settings (owner, json, updated_at) values (?, ?, ?) on conflict(owner) do update set json = excluded.json, updated_at = excluded.updated_at").run(owner, JSON.stringify(s), now());
    },

    // ---- Events (audit of tool calls and mission progress) ----
    event(e: { missionId?: string | null; chatId?: string | null; kind: string; detail: object }) {
      db.prepare("insert into ws_events (mission_id, chat_id, at, kind, detail) values (?, ?, ?, ?, ?)").run(e.missionId ?? null, e.chatId ?? null, now(), e.kind, JSON.stringify(e.detail).slice(0, 4000));
    },
    index,
  };
}
export class SecretRefused extends Error {}
export type WorkspaceStore = ReturnType<typeof createWorkspaceStore>;
