import type { DatabaseSync } from "node:sqlite";
import { createHash, randomUUID } from "node:crypto";
import { writeAudit, type SessionUser } from "./auth.ts";
import { ExecutionRefused, type ExecutionRow, type Executions } from "./workspace-executions.ts";
import { creativeBrief, creativeBriefPrefix, creativeLimits, detectCreative, renderDetectionNote, type CreativeMatch } from "../workspace/creative.ts";
import { relayLabel } from "../workspace/relay.ts";

/**
 * Creative hand-offs: the owner asks Claude Code to work in their existing video project (DaVinci Resolve through its MCP
 * server, Remotion, captions). This is the relay's one exception to "name a tool and it goes": it needs the owner's explicit
 * approval tap every time, even when the owner named the tool, because it writes files and drives Resolve.
 *
 * - A message is a creative hand-off by keyword rules (no model; see `workspace/creative.ts`).
 * - It becomes a proposal holding the exact brief (Ozo's fixed rules, then the owner's words) and a digest of it. Nothing
 *   starts until the owner taps approve on that proposal. A plain "yes" does not approve it.
 * - The approval is for Claude Code with development access, reviewed by a different tool, with no repository: the worker
 *   runs it in the one creative workspace its own configuration names. The approval says whether Claude may start renders.
 * - An approved hand-off waits in a queue, not started, while a render is seen on this computer, and starts when it ends.
 *   Mission Control cannot see DaVinci Resolve rendering (see `renderDetectionNote`); the card says so.
 * - While a creative job runs, the local model stays off (`active`, used by the same gate that checks the operating mode).
 */
export type CreativeState = "proposed" | "queued" | "started" | "declined" | "superseded" | "failed";
export type CreativeView = {
  id: string; chatId: string; request: string; brief: string; digest: string; state: CreativeState; executionId: string | null; note: string; createdAt: number;
  /** What the card must say about renders, always. */
  renderNote: string;
  /** The render seen right now, or null. */
  renderSeen: string | null;
  reviewer: string;
};
type Row = Record<string, unknown>;

export type CreativeOptions = {
  /** The name of the project a chat belongs to, or null. */
  projectName: (owner: string, chatId: string) => string | null;
  /** Names of the projects the owner treats as creative (compared as plain lower-case words). */
  creativeProjects: string[];
  /** A render running on this computer, or null. May be asynchronous. A thrown error counts as "none seen". */
  renderBusy: () => Promise<string | null> | string | null;
};

export function createCreative(db: DatabaseSync, executions: Executions, clock: () => number, options: CreativeOptions) {
  const creativeSet = new Set(options.creativeProjects.map((p) => p.trim().toLowerCase()).filter(Boolean));
  const guard = (user: SessionUser) => {
    if (user.role !== "operator" || user.preview) throw new ExecutionRefused("Only the owner can send creative work to Claude Code.");
  };
  const digestOf = (brief: string) => createHash("sha256").update(JSON.stringify([brief, "claude_code", "develop", "creative"])).digest("hex").slice(0, 16);
  const seen = async (): Promise<string | null> => { try { return (await options.renderBusy()) ?? null; } catch { return null; } };
  /** A different installed tool checks the work: the same rule as any work that writes. Never Claude Code itself. */
  const reviewerFor = (): string => {
    const installed = executions.targets().installed.filter((t) => t !== "claude_code");
    const pick = installed.find((t) => t === "codex") ?? installed[0];
    if (!pick) throw new ExecutionRefused("Creative work needs a second tool to check it, and none besides Claude Code is available on an online desktop worker now.");
    return pick;
  };
  const view = (r: Row, renderSeen: string | null = null): CreativeView => ({
    id: String(r.id), chatId: String(r.chat_id), request: String(r.request), brief: String(r.brief), digest: String(r.digest), state: String(r.state) as CreativeState,
    executionId: (r.execution_id as string) ?? null, note: String(r.note), createdAt: Number(r.created_at), renderNote: renderDetectionNote, renderSeen,
    reviewer: (() => { try { return reviewerFor(); } catch { return "none"; } })(),
  });
  const rowOf = (owner: string, id: string): Row => {
    const r = db.prepare("select * from ws_creative where id = ? and owner = ?").get(id, owner) as Row | undefined;
    if (!r) throw new ExecutionRefused("That creative hand-off was not found.");
    return r;
  };
  const actor = (r: Row): SessionUser => ({ id: String(r.owner), email: String(r.email), role: "operator", sessionId: "", expiresAt: 0, preview: false } as SessionUser);

  /** Start the approved hand-off now. Throws what the ordinary execution path throws (gates, global stop, no worker). */
  const startNow = (r: Row, renders: boolean): ExecutionRow => {
    const reviewer = reviewerFor();
    return executions.start(actor(r), String(r.chat_id), { objective: String(r.request), repo: null, profile: "develop", author: "claude_code", reviewer: reviewer as never, maxRevisions: 0, creative: { renders } });
  };
  const rendersOf = (r: Row) => Number(r.renders) === 1;

  const api = {
    /** Is this message a creative hand-off? Pure keyword rules over the owner's words and the chat's project. */
    detect(owner: string, chatId: string, text: string): CreativeMatch | null {
      const name = options.projectName(owner, chatId)?.trim().toLowerCase() ?? "";
      return detectCreative(text, { creativeProject: creativeSet.has(name) });
    },

    /** Turn the owner's message into a proposal. Nothing starts. A newer proposal in the chat replaces an older one still waiting. */
    async propose(user: SessionUser, chatId: string, text: string): Promise<CreativeView> {
      guard(user);
      const request = text.trim();
      if (request.length < 10) throw new ExecutionRefused("Say what you want Claude to do.");
      if (request.length > creativeLimits.request) throw new ExecutionRefused(`That request is too long for a creative hand-off (limit ${creativeLimits.request} characters).`);
      const targets = executions.targets();
      if (!targets.installed.includes("claude_code")) throw new ExecutionRefused(`${relayLabel.claude_code} is not available on an online desktop worker now.`);
      if (!targets.develop) throw new ExecutionRefused("Development access is switched off on this server, and creative work needs it because it writes files. Switch it on for this host first.");
      reviewerFor();
      const brief = creativeBrief(request);
      const id = randomUUID();
      const t = clock();
      db.prepare("update ws_creative set state = 'superseded', decided_at = ? where owner = ? and chat_id = ? and state = 'proposed'").run(t, user.id, chatId);
      db.prepare("insert into ws_creative (id, owner, email, chat_id, request, brief, digest, renders, state, execution_id, note, created_at, decided_at) values (?, ?, ?, ?, ?, ?, ?, 0, 'proposed', null, '', ?, null)")
        .run(id, user.id, user.email, chatId, request, brief, digestOf(brief), t);
      writeAudit(db, user.email, "Creative hand-off proposed", `${id}`);
      return view(rowOf(user.id, id), await seen());
    },

    /**
     * The owner's approval tap, for exactly the brief they saw (its digest). `renders` is their choice on the card: whether
     * Claude Code may start a render. If a render is running on this computer the hand-off is queued, not started.
     */
    async approve(user: SessionUser, id: string, input: { digest: string; renders: boolean }): Promise<{ state: "started" | "queued"; creative: CreativeView; execution: ExecutionRow | null; reason: string | null }> {
      guard(user);
      const r = rowOf(user.id, id);
      if (r.state !== "proposed") throw new ExecutionRefused("That hand-off is no longer waiting for your approval.");
      if (input.digest !== r.digest || digestOf(String(r.brief)) !== r.digest || !String(r.brief).startsWith(creativeBriefPrefix)) throw new ExecutionRefused("The hand-off changed since you looked at it. Read it again before approving.");
      const claimed = db.prepare("update ws_creative set state = 'queued', renders = ?, decided_at = ? where id = ? and owner = ? and state = 'proposed' and digest = ?").run(input.renders ? 1 : 0, clock(), id, user.id, input.digest);
      if (Number(claimed.changes) !== 1) throw new ExecutionRefused("That hand-off is no longer waiting for your approval.");
      writeAudit(db, user.email, "Creative hand-off approved", `${id} renders ${input.renders ? "allowed" : "not allowed"}`);
      const busy = await seen();
      if (busy) {
        const note = `Waiting: ${busy} is running on this computer. It starts when that has finished.`;
        db.prepare("update ws_creative set note = ? where id = ?").run(note, id);
        return { state: "queued", creative: view(rowOf(user.id, id), busy), execution: null, reason: note };
      }
      return api.launch(user.id, id);
    },

    /** Start a queued hand-off. Used by the approval itself and by the queue. A refusal puts it back to waiting for the owner. */
    launch(owner: string, id: string): { state: "started" | "queued"; creative: CreativeView; execution: ExecutionRow | null; reason: string | null } {
      const r = rowOf(owner, id);
      if (r.state !== "queued") throw new ExecutionRefused("That hand-off is not waiting in the queue.");
      const took = db.prepare("update ws_creative set state = 'started' where id = ? and owner = ? and state = 'queued'").run(id, owner);
      if (Number(took.changes) !== 1) throw new ExecutionRefused("That hand-off is already starting.");
      try {
        const execution = startNow(r, rendersOf(r));
        db.prepare("update ws_creative set execution_id = ?, note = '' where id = ?").run(execution.id, id);
        writeAudit(db, String(r.email), "Creative hand-off started", `${id} ${execution.id}`);
        return { state: "started", creative: view(rowOf(owner, id)), execution, reason: null };
      } catch (err) {
        // Nothing started: it goes back to waiting for the owner's tap, with the reason, rather than being lost or retried silently.
        const why = err instanceof Error ? err.message : "it could not be started";
        db.prepare("update ws_creative set state = 'proposed', note = ?, decided_at = null where id = ?").run(`Not started: ${why}`.slice(0, 300), id);
        throw err;
      }
    },

    /** Start queued hand-offs, oldest first, while no render is seen. Called on a timer by the host. Returns how many started. */
    async drain(): Promise<number> {
      const rows = db.prepare("select * from ws_creative where state = 'queued' order by decided_at, rowid").all() as Row[];
      if (!rows.length) return 0;
      if (await seen()) return 0;
      let started = 0;
      for (const r of rows) {
        try { api.launch(String(r.owner), String(r.id)); started += 1; } catch { /* put back to waiting for the owner, with the reason; the loop goes on */ }
        // One at a time: the next waits until this one has had a chance to show its own render.
        break;
      }
      return started;
    },

    decline(user: SessionUser, id: string): CreativeView {
      guard(user);
      const r = rowOf(user.id, id);
      if (r.state !== "proposed" && r.state !== "queued") throw new ExecutionRefused("That hand-off is no longer waiting.");
      db.prepare("update ws_creative set state = 'declined', decided_at = ?, note = '' where id = ? and state in ('proposed','queued')").run(clock(), id);
      writeAudit(db, user.email, "Creative hand-off declined", id);
      return view(rowOf(user.id, id));
    },

    /** The hand-off waiting in this chat: proposed (needs the owner's tap) or queued (approved, waiting for a render to end). */
    async pending(user: SessionUser, chatId: string): Promise<CreativeView | null> {
      guard(user);
      const r = db.prepare("select * from ws_creative where owner = ? and chat_id = ? and state in ('proposed','queued') order by created_at desc, rowid desc limit 1").get(user.id, chatId) as Row | undefined;
      return r ? view(r, await seen()) : null;
    },

    /** A short label while a creative job is running, or null. The local model's gate reads it: no inference during creative work. */
    active(): string | null {
      const r = db.prepare("select 1 as x from ws_creative c join ws_executions e on e.id = c.execution_id where c.state = 'started' and e.state = 'running' limit 1").get();
      return r ? "a creative job (Claude Code in your video project)" : null;
    },
  };
  return api;
}
export type Creative = ReturnType<typeof createCreative>;
