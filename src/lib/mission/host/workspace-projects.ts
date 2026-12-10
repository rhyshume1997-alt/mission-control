import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { randomUUID } from "node:crypto";
import type { WorkspaceStore, ChatRow } from "./workspace-store.ts";
import { ownerProjects, projectContext, resolveProject, type RecentItem, type ResumeRefusal, type Resolved } from "../workspace/projects.ts";
import { resumableExecutors, sessionAccessRank, validSessionId } from "../workers/protocol.ts";

/** A stored session older than this is not continued. */
export const resumeMaxAgeMs = 7 * 24 * 60 * 60 * 1000;

type Row = Record<string, unknown>;
export type Handoff = { executionId: string; chatId: string; projectId: string | null; tool: string; kind: string; context: string; contextNote: string; sessionNote: string; priorSession: string | null; /** The session a follow-up asked the tool to continue, and when it finished. Null when none was asked for. */ resumeSession: string | null; resumeAt: number | null; /** The project folder key the job ran in, set only when it ran in the stable folder. */ sessionFolder: string | null; createdAt: number };
const handoffFrom = (r: Row): Handoff => ({
  executionId: String(r.execution_id), chatId: String(r.chat_id), projectId: (r.project_id as string) ?? null, tool: String(r.tool), kind: String(r.kind), context: String(r.context),
  contextNote: String(r.context_note), sessionNote: String(r.session_note), priorSession: (r.prior_session as string) ?? null, resumeSession: (r.resume_session as string) ?? null, resumeAt: r.resume_at == null ? null : Number(r.resume_at), sessionFolder: (r.session_folder as string) ?? null, createdAt: Number(r.created_at),
});

/**
 * Project conversations. One Ozo conversation per project, found or made on request; the owner's usual projects seeded
 * only when missing and only when the owner asks; the project Ozo means; the small context a hand-off carries; and the
 * real session ids the worker reported. Existing rows are never changed.
 */
export function createProjects(db: DatabaseSync, store: WorkspaceStore, clock: () => number = Date.now) {
  const names = (owner: string) => (db.prepare("select name from ws_projects where owner = ?").all(owner) as Row[]).map((r) => String(r.name).trim().toLowerCase());
  return {
    /** The usual projects not yet present (archived ones count as present). */
    missing(owner: string): string[] {
      const have = new Set(names(owner));
      return ownerProjects.filter((n) => !have.has(n.toLowerCase()));
    },
    /** Adds only the missing ones, with no instructions of their own. Run on an owner action. */
    seed(owner: string): { added: string[] } {
      const added: string[] = [];
      for (const n of this.missing(owner)) { store.saveProject(owner, { name: n }); added.push(n); }
      return { added };
    },
    /** The one Ozo conversation for a project: made the first time it is opened, the same one every time after. */
    ozoChat(owner: string, projectId: string): ChatRow {
      const project = store.project(owner, projectId);
      const found = db.prepare("select id from ws_chats where owner = ? and source = 'ozo' and source_key = ?").get(owner, projectId) as Row | undefined;
      if (found) {
        db.prepare("update ws_chats set archived = 0, project_id = ? where id = ?").run(projectId, found.id as SQLInputValue);
        return store.chat(owner, String(found.id));
      }
      const t = clock();
      const id = randomUUID();
      db.prepare("insert into ws_chats (id, owner, title, title_manual, project_id, source, source_key, created_at, updated_at) values (?, ?, ?, 1, ?, 'ozo', ?, ?, ?)").run(id, owner, `Ozo: ${project.name}`, projectId, projectId, t, t);
      return store.chat(owner, id);
    },
    resolve(owner: string, openProjectId: string | null, text: string): Resolved {
      return resolveProject({ openProjectId, text, projects: store.projects(owner).map((p) => ({ id: p.id, name: p.name })) });
    },
    /**
     * The context for a hand-off from this chat, or null when the chat has no project or has nothing to share. Only this
     * project's instructions and its own memories the owner approved for cloud tools (and only while the chat's memory is on).
     */
    context(owner: string, chatId: string, recent: RecentItem[], options: { memories?: boolean } = {}): { projectId: string; text: string | null; note: string } | null {
      const chat = store.chat(owner, chatId);
      if (!chat.projectId) return null;
      const project = store.project(owner, chat.projectId);
      const memories = chat.memory && options.memories !== false ? store.memories(owner, { projectId: project.id, enabledOnly: true, cloudOnly: true }).filter((m) => m.scope === "project" && m.projectId === project.id) : [];
      const text = projectContext({ name: project.name, instructions: project.instructions, preferences: memories.map((m) => m.text), recent });
      const note = options.memories === false ? "Only this project's instructions. A desktop device sends no saved preferences and no earlier replies from the chat." : chat.memory ? "Only this project's instructions, its preferences you approved for cloud tools, and a short recent summary. Nothing from other projects." : "This chat has memory switched off, so no preferences went with it.";
      return { projectId: project.id, text, note };
    },
    record(owner: string, h: Omit<Handoff, "createdAt" | "resumeSession" | "resumeAt" | "sessionFolder"> & { resumeSession?: string | null; resumeAt?: number | null; sessionFolder?: string | null; createdAt?: number }) {
      db.prepare("insert or replace into ws_handoffs (execution_id, owner, chat_id, project_id, tool, kind, context, context_note, session_note, prior_session, resume_session, resume_at, session_folder, created_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(h.executionId, owner, h.chatId, h.projectId, h.tool, h.kind, h.context, h.contextNote, h.sessionNote, h.priorSession, h.resumeSession ?? null, h.resumeAt ?? null, h.sessionFolder ?? null, h.createdAt ?? clock());
    },
    /**
     * Whether a follow-up to this tool in this project may continue its earlier session, decided here and nowhere else. The
     * id comes only from this table (what the worker reported), never from a request. All of these must hold: a session is
     * stored for this project and tool; the job it came from finished normally, ran with no repository and was read-only or
     * research; it finished less than 7 days ago; its id is valid for the tool; and the new job asks for the same access or
     * less. Anything else is a new session, with the reason.
     */
    resumable(owner: string, projectId: string, tool: string, now: { profile: string; repo: string | null }): { ok: true; sessionId: string; at: number } | { ok: false; reason: ResumeRefusal } {
      const stored = db.prepare("select session_id, execution_id from ws_project_sessions where owner = ? and project_id = ? and tool = ?").get(owner, projectId, tool) as Row | undefined;
      if (!stored) return { ok: false, reason: "none_stored" };
      const e = db.prepare("select state, author, repo, profile, updated_at from ws_executions where id = ? and owner = ?").get(String(stored.execution_id), owner) as Row | undefined;
      if (!e || String(e.state) !== "delivered" || String(e.author) !== tool) return { ok: false, reason: "not_finished" };
      // The session is only findable in the folder it ran in, so the job must have run in this project's stable folder.
      const ran = db.prepare("select session_folder from ws_handoffs where execution_id = ? and owner = ?").get(String(stored.execution_id), owner) as Row | undefined;
      if (!ran || ran.session_folder !== projectId) return { ok: false, reason: "other_folder" };
      const sessionId = String(stored.session_id);
      if (!validSessionId(tool, sessionId)) return { ok: false, reason: (resumableExecutors as readonly string[]).includes(tool) ? "bad_id" : "not_resumable" };
      if (e.repo != null || now.repo !== null) return { ok: false, reason: "has_repository" };
      const was = sessionAccessRank[String(e.profile)];
      const asks = sessionAccessRank[now.profile];
      if (was === undefined || asks === undefined) return { ok: false, reason: "has_repository" };
      if (asks > was) return { ok: false, reason: "wider_access" };
      const at = Number(e.updated_at);
      if (clock() - at > resumeMaxAgeMs || at > clock() + 60_000) return { ok: false, reason: "too_old" };
      return { ok: true, sessionId, at };
    },
    handoffs(owner: string, chatId: string): Handoff[] {
      return (db.prepare("select * from ws_handoffs where owner = ? and chat_id = ? order by created_at desc, rowid desc limit 200").all(owner, chatId) as Row[]).map(handoffFrom);
    },
    handoff(owner: string, executionId: string): Handoff | null {
      const r = db.prepare("select * from ws_handoffs where owner = ? and execution_id = ?").get(owner, executionId) as Row | undefined;
      return r ? handoffFrom(r) : null;
    },
    /** The real session the worker last reported for this tool in this project, if any. */
    sessionFor(projectId: string, tool: string): { sessionId: string; executionId: string } | null {
      const r = db.prepare("select session_id, execution_id from ws_project_sessions where project_id = ? and tool = ?").get(projectId, tool) as Row | undefined;
      return r ? { sessionId: String(r.session_id), executionId: String(r.execution_id) } : null;
    },
    /** Keep the session id the worker reported. Stored as reported; it is never made up. */
    noteSession(owner: string, projectId: string, tool: string, sessionId: string, executionId: string) {
      db.prepare("insert into ws_project_sessions (owner, project_id, tool, session_id, execution_id, updated_at) values (?, ?, ?, ?, ?, ?) on conflict(project_id, tool) do update set session_id = excluded.session_id, execution_id = excluded.execution_id, updated_at = excluded.updated_at")
        .run(owner, projectId, tool, sessionId, executionId, clock());
    },
    sessions(owner: string, projectId: string): { tool: string; sessionId: string; executionId: string; updatedAt: number }[] {
      return (db.prepare("select * from ws_project_sessions where owner = ? and project_id = ? order by updated_at desc").all(owner, projectId) as Row[])
        .map((r) => ({ tool: String(r.tool), sessionId: String(r.session_id), executionId: String(r.execution_id), updatedAt: Number(r.updated_at) }));
    },
    /**
     * Replies from the tools in this project, newest first, optionally filtered by words. Only this project's chats, so it
     * cannot show another project's replies.
     */
    replies(owner: string, projectId: string, q: string, limit = 40): { executionId: string; chatId: string; replyId: string; tool: string; asked: string; at: number; excerpt: string }[] {
      store.project(owner, projectId);
      const rows = db.prepare(`select e.id, e.chat_id, e.reply_id, e.author, e.objective, e.created_at, m.content from ws_executions e join ws_chats c on c.id = e.chat_id join ws_messages m on m.id = e.reply_id
        where e.owner = ? and c.project_id = ? and m.status = 'complete' order by e.created_at desc, e.rowid desc limit 300`).all(owner, projectId) as Row[];
      const terms = q.toLowerCase().split(/\s+/).filter((t) => t.length > 1);
      const out: ReturnType<ReturnType<typeof createProjects>["replies"]> = [];
      for (const r of rows) {
        const body = plainExcerptText(String(r.content));
        const hay = `${String(r.objective)} ${body} ${String(r.author)}`.toLowerCase();
        if (terms.length && !terms.every((t) => hay.includes(t))) continue;
        const hit = terms.length ? body.toLowerCase().indexOf(terms[0]!) : -1;
        const at = hit > 0 ? Math.max(0, hit - 60) : 0;
        out.push({ executionId: String(r.id), chatId: String(r.chat_id), replyId: String(r.reply_id), tool: String(r.author), asked: String(r.objective).slice(0, 200), at: Number(r.created_at), excerpt: body.slice(at, at + 220) });
        if (out.length >= limit) break;
      }
      return out;
    },
  };
}
export type Projects = ReturnType<typeof createProjects>;

/** A search excerpt in plain words: markdown markers, links and code fences removed, whitespace collapsed. */
export function plainExcerptText(md: string): string {
  return md
    .replace(/```[^\n]*\n?/g, " ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+/gm, "")
    .replace(/(\*\*|__|\*|_|`)/g, "")
    .replace(/\s+/g, " ")
    .trim();
}
