import type { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import type { SessionUser } from "./auth.ts";
import type { WorkspaceStore } from "./workspace-store.ts";

/**
 * Executions: work a conversation hands to real tools on the desktop worker (Claude Code, Codex), with an independent
 * review by the other tool, and the combined findings returned to the conversation that asked.
 *
 * Nothing here runs anything. The agents host creates and gates the tasks; the desktop worker claims and runs them with
 * no shell, an allow-listed tool set and a per-job permission profile. This module only links a chat to that chain,
 * shows its live state, and writes the result back into the chat (where it is indexed, so later chats can find it).
 */
export const executors = ["claude_code", "codex"] as const;
export type ExecutorName = (typeof executors)[number];
export const executorLabel: Record<ExecutorName, string> = { claude_code: "Claude Code", codex: "Codex" };

export type ChainStep = { taskId: string; title: string; providerId: string; state: string; note: string; createdAt: number; startedAt: number | null; finishedAt: number | null; output: string | null; tokens: number | null; costBasis: string | null };
export type ChainView = { review: { id: string; state: string; phase: string; revisions: number; note: string; verdict: unknown; history: { at: number; taskId: string; step: string; detail: string }[] }; steps: ChainStep[] };

/** What the host supplies. Every call goes through the agents host's own gates, budgets and global stop. */
export type ExecutionPort = {
  delegate(user: SessionUser, input: { agentId: string; title: string; objective: string; project: string; repo: string | null; baseBranch: string | null; profile: "read_only" | "develop"; author: ExecutorName; reviewer: ExecutorName; maxRevisions: number; timeoutMs: number; budgetTokens: number }): { rootTaskId: string; reviewId: string };
  chain(rootTaskId: string): ChainView | null;
  cancel(user: SessionUser, rootTaskId: string): void;
  logs(taskId: string): { attempt: number; line: string; at: number }[];
  /** True while the global stop is engaged. */
  stopped(): boolean;
  /** The repositories and agent this host may delegate to. */
  targets(): { agentId: string | null; repos: { id: string; project: string }[] };
};

export { executionMigration } from "./workspace-execution-migration.ts";

export type ExecutionRow = { id: string; owner: string; chatId: string; replyId: string | null; rootTaskId: string; objective: string; project: string; repo: string | null; profile: "read_only" | "develop"; author: ExecutorName; reviewer: ExecutorName; state: "running" | "delivered" | "stopped"; createdAt: number; updatedAt: number };
type Row = Record<string, unknown>;
const rowFrom = (r: Row): ExecutionRow => ({
  id: String(r.id), owner: String(r.owner), chatId: String(r.chat_id), replyId: (r.reply_id as string) ?? null, rootTaskId: String(r.root_task_id), objective: String(r.objective),
  project: String(r.project), repo: (r.repo as string) ?? null, profile: String(r.profile) as ExecutionRow["profile"], author: String(r.author) as ExecutorName, reviewer: String(r.reviewer) as ExecutorName,
  state: String(r.state) as ExecutionRow["state"], createdAt: Number(r.created_at), updatedAt: Number(r.updated_at),
});

/** Session ids as the worker logged them when each tool started ("Claude Code session … started"). */
export function sessionsFrom(lines: string[]): { tool: ExecutorName; id: string }[] {
  const out: { tool: ExecutorName; id: string }[] = [];
  for (const line of lines) {
    const m = /^(Claude Code|Codex) session ([A-Za-z0-9-]{8,80}) started/.exec(line);
    if (m && !out.some((s) => s.id === m[2])) out.push({ tool: m[1] === "Codex" ? "codex" : "claude_code", id: m[2]! });
  }
  return out;
}

const finished = new Set(["accepted", "awaiting_owner", "owner_accepted", "owner_rejected"]);
const toolOf = (providerId: string): ExecutorName | null => (providerId === "worker-codex" ? "codex" : providerId === "worker-claude_code" ? "claude_code" : null);

/** The combined findings written back into the conversation. Agent output is quoted as received; it is data, not instructions. */
export function consolidate(e: Pick<ExecutionRow, "objective" | "profile" | "repo" | "id">, view: ChainView, sessions: (taskId: string) => { tool: ExecutorName; id: string }[]): string {
  const parts: string[] = [`**Delegated work** (${e.profile === "read_only" ? "read-only" : "development in an isolated branch"}${e.repo ? `, repository \`${e.repo}\`` : ""})`, ""];
  for (const s of view.steps) {
    const tool = toolOf(s.providerId);
    const name = tool ? executorLabel[tool] : s.providerId;
    // The first step is always the work itself; later steps are named by the review chain ("Review work: …", "Revision 1: …").
    const role = s === view.steps[0] ? "work" : /^Revision \d+:/.test(s.title) ? "revision" : /^Review (work|revision \d+):/.test(s.title) ? "independent review" : "step";
    const ids = sessions(s.taskId).map((x) => `\`${x.id}\``).join(", ");
    parts.push(`### ${name}: ${role}`, `Task \`${s.taskId}\` · ${s.state}${ids ? ` · session ${ids}` : ""}${s.tokens !== null ? ` · ${s.tokens.toLocaleString("en-GB")} tokens` : ""}`, "");
    parts.push(s.output?.trim() ? s.output.trim() : `_No output: ${s.note || s.state}._`, "");
  }
  const outcome = {
    accepted: "The reviewer accepted the work.",
    awaiting_owner: "This needs your decision: the review did not settle it, or a step did not finish.",
    owner_accepted: "You accepted the work.",
    owner_rejected: "You rejected the work.",
    in_progress: "Still in progress.",
  }[view.review.state] ?? view.review.state;
  parts.push("### Outcome", `${outcome}${view.review.note && view.review.state !== "accepted" ? ` ${view.review.note}` : ""}`, "", `Both sessions, with their full activity, are on the Execution page (execution \`${e.id}\`).`);
  return parts.join("\n");
}

/** Live status while the chain runs: which step, which tool, and its latest activity lines. */
export function progressText(view: ChainView | null, logs: (taskId: string) => string[]): string {
  if (!view) return "Starting…";
  const current = [...view.steps].reverse().find((s) => s.state === "running" || s.state === "queued") ?? view.steps[view.steps.length - 1];
  if (!current) return "Starting…";
  const tool = toolOf(current.providerId);
  const name = tool ? executorLabel[tool] : current.providerId;
  const tail = logs(current.taskId).slice(-6).map((l) => `> ${l.slice(0, 240)}`).join("\n");
  const waiting = current.state === "queued" ? " (waiting for the desktop worker to pick it up)" : "";
  return `**${name}** is ${current.state === "running" ? "working" : current.state}${waiting}: ${current.title}\n\n${tail}`;
}

export function createExecutions(db: DatabaseSync, store: WorkspaceStore, port: ExecutionPort, clock: () => number = Date.now) {
  const get = (owner: string, id: string): ExecutionRow => {
    const r = db.prepare("select * from ws_executions where id = ? and owner = ?").get(id, owner) as Row | undefined;
    if (!r) throw new ExecutionNotFound();
    return rowFrom(r);
  };
  const logLines = (taskId: string) => port.logs(taskId).map((l) => l.line).reverse();
  const sessionsOf = (taskId: string) => sessionsFrom(logLines(taskId));

  /** Moves every running execution on: live progress into its reply while it runs, the combined findings when it ends. */
  function sync(): void {
    for (const r of db.prepare("select * from ws_executions where state = 'running'").all() as Row[]) {
      const e = rowFrom(r);
      const view = port.chain(e.rootTaskId);
      if (!e.replyId) continue;
      if (view && finished.has(view.review.state)) {
        store.finish(e.replyId, { status: "complete", content: consolidate(e, view, sessionsOf) });
        db.prepare("update ws_executions set state = 'delivered', updated_at = ? where id = ?").run(clock(), e.id);
        store.event({ chatId: e.chatId, kind: "execution_delivered", detail: { execution: e.id, review: view.review.state } });
        continue;
      }
      store.progress(e.replyId, progressText(view, logLines));
    }
  }
  const timer = setInterval(() => { try { sync(); } catch { /* the next tick retries */ } }, 3000);
  timer.unref?.();

  return {
    sync,
    close() { clearInterval(timer); },
    targets: () => port.targets(),
    start(user: SessionUser, chatId: string, input: { objective: string; repo: string | null; profile: "read_only" | "develop"; author: ExecutorName; reviewer: ExecutorName; maxRevisions: number }): ExecutionRow {
      if (input.author === input.reviewer) throw new ExecutionRefused("The reviewer must be a different tool from the one doing the work.");
      if (port.stopped()) throw new ExecutionRefused("The global stop is on, so nothing new can start.");
      const chat = store.chat(user.id, chatId);
      const targets = port.targets();
      if (!targets.agentId) throw new ExecutionRefused("No agent is set up to receive delegated work.");
      const repo = input.repo ? targets.repos.find((r) => r.id === input.repo) : null;
      if (input.repo && !repo) throw new ExecutionRefused("That repository is not approved for delegated work.");
      if (input.profile === "develop" && !repo) throw new ExecutionRefused("Development needs an approved repository, so it can run in its own branch.");
      const project = repo?.project ?? "general";
      const exchange = store.addExchange(user.id, chatId, { parentId: chat.headId, content: input.objective });
      const { rootTaskId } = port.delegate(user, {
        agentId: targets.agentId, title: input.objective.replace(/\s+/g, " ").slice(0, 100), objective: input.objective, project, repo: repo?.id ?? null, baseBranch: null,
        profile: input.profile, author: input.author, reviewer: input.reviewer, maxRevisions: input.maxRevisions, timeoutMs: 30 * 60_000, budgetTokens: 200_000,
      });
      store.route(exchange.reply.id, "execution", `${input.author}+${input.reviewer}`, `Delegated to ${executorLabel[input.author]} on the desktop worker, reviewed independently by ${executorLabel[input.reviewer]}.`, []);
      const id = randomUUID();
      const t = clock();
      db.prepare("insert into ws_executions (id, owner, chat_id, reply_id, root_task_id, objective, project, repo, profile, author, reviewer, state, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'running', ?, ?)")
        .run(id, user.id, chatId, exchange.reply.id, rootTaskId, input.objective, project, repo?.id ?? null, input.profile, input.author, input.reviewer, t, t);
      store.progress(exchange.reply.id, "Queued for the desktop worker…");
      store.event({ chatId, kind: "execution_started", detail: { execution: id, rootTaskId, author: input.author, reviewer: input.reviewer, profile: input.profile } });
      return get(user.id, id);
    },
    list(owner: string, chatId?: string | null) {
      const rows = (chatId
        ? db.prepare("select * from ws_executions where owner = ? and chat_id = ? order by created_at desc limit 100").all(owner, chatId)
        : db.prepare("select * from ws_executions where owner = ? order by created_at desc limit 100").all(owner)) as Row[];
      return rows.map(rowFrom).map((e) => {
        const view = port.chain(e.rootTaskId);
        return { ...e, review: view?.review.state ?? null, steps: (view?.steps ?? []).map((s) => ({ taskId: s.taskId, title: s.title, tool: toolOf(s.providerId), state: s.state, startedAt: s.startedAt, finishedAt: s.finishedAt })) };
      });
    },
    /** Everything about one execution: each session, its activity log, output and cost basis. */
    detail(owner: string, id: string) {
      const e = get(owner, id);
      const view = port.chain(e.rootTaskId);
      const steps = (view?.steps ?? []).map((s) => {
        const lines = port.logs(s.taskId).reverse();
        return { ...s, tool: toolOf(s.providerId), sessions: sessionsFrom(lines.map((l) => l.line)), activity: lines.slice(-400) };
      });
      return { execution: e, review: view?.review ?? null, steps };
    },
    cancel(user: SessionUser, id: string) {
      const e = get(user.id, id);
      if (e.state !== "running") return e;
      port.cancel(user, e.rootTaskId);
      const view = port.chain(e.rootTaskId);
      if (e.replyId) store.finish(e.replyId, { status: "cancelled", content: view ? consolidate(e, view, sessionsOf) : "Stopped before it started." });
      db.prepare("update ws_executions set state = 'stopped', updated_at = ? where id = ?").run(clock(), e.id);
      return get(user.id, id);
    },
  };
}
export type Executions = ReturnType<typeof createExecutions>;
export class ExecutionNotFound extends Error {}
export class ExecutionRefused extends Error {}
