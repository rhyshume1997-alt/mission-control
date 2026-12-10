import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { writeAudit, type SessionUser } from "./auth.ts";
import { AgentsError } from "./agents-store.ts";
import { untrustedText } from "../agents/policy.ts";
import { defaultProfile, groupSchema, profileSchema, workforceLimits, type Group, type Profile } from "../agents/workforce.ts";

const fail = (status: number, code: string): never => {
  throw new AgentsError(status, code);
};

export type Message = { seq: number; role: "owner" | "agent" | "notice"; content: string; taskId: string | null; runId: string | null; at: number };
export type Memory = { id: string; text: string; state: "active" | "proposed" | "rejected"; source: "owner" | "agent"; runId: string | null; createdAt: number; updatedAt: number };

/**
 * Profiles, groups, conversations and memory for the personal workforce. Every conversation and memory query is keyed by the
 * agent id, so one agent can never read another's history or memory through this store.
 */
export function createWorkforceStore(db: DatabaseSync, tx: <T>(body: () => T) => T, clock: () => number = Date.now) {
  const agentRow = (id: string) => db.prepare("select id, name, status from agents where id=?").get(id) as { id: string; name: string; status: string } | undefined;
  const requireAgent = (id: string) => agentRow(id) ?? fail(404, "unknown_agent");
  const groupExists = (id: string) => Boolean(db.prepare("select 1 from agent_groups where id=?").get(id));

  function profile(agentId: string): { profile: Profile; version: number } {
    const row = db.prepare("select version, payload from agent_profiles where agent_id=?").get(agentId);
    if (row) return { profile: profileSchema.parse(JSON.parse(String(row.payload))), version: Number(row.version) };
    const agent = agentRow(agentId);
    return { profile: defaultProfile(agent?.name ?? agentId), version: 0 };
  }

  const toMessage = (r: Record<string, unknown>): Message => ({ seq: Number(r.seq), role: String(r.role) as Message["role"], content: String(r.content), taskId: r.task_id == null ? null : String(r.task_id), runId: r.run_id == null ? null : String(r.run_id), at: Number(r.at) });
  const toMemory = (r: Record<string, unknown>): Memory => ({ id: String(r.id), text: String(r.text), state: String(r.state) as Memory["state"], source: String(r.source) as Memory["source"], runId: r.run_id == null ? null : String(r.run_id), createdAt: Number(r.created_at), updatedAt: Number(r.updated_at) });
  const countMemories = (agentId: string) => Number(db.prepare("select count(*) as n from agent_memories where agent_id=? and state!='rejected'").get(agentId)?.n ?? 0);

  return {
    groups: () => db.prepare("select * from agent_groups order by id").all().map((r) => ({ id: String(r.id), ...(groupSchema.parse(JSON.parse(String(r.payload))) as Group), paused: r.paused === 1 })),
    groupPaused: (id: string | null) => (id ? db.prepare("select paused from agent_groups where id=?").get(id)?.paused === 1 : false),
    saveGroup(user: SessionUser, id: string, raw: unknown) {
      if (!/^[a-z][a-z0-9-]{1,31}$/.test(id)) fail(400, "invalid");
      const group = groupSchema.parse(raw);
      tx(() => {
        if (groupExists(id)) db.prepare("update agent_groups set payload=?, updated_at=?, updated_by=? where id=?").run(JSON.stringify(group), clock(), user.email, id);
        else {
          if (Number(db.prepare("select count(*) as n from agent_groups").get()?.n) >= workforceLimits.groups) fail(409, "too_many_groups");
          db.prepare("insert into agent_groups values (?,?,0,?,?,?)").run(id, JSON.stringify(group), clock(), clock(), user.email);
        }
        writeAudit(db, user.email, "Agent group saved", `${id} ${group.name}`.slice(0, 120));
      });
      return { id, ...group };
    },
    deleteGroup(user: SessionUser, id: string) {
      tx(() => {
        if (!groupExists(id)) fail(404, "not_found");
        const used = db.prepare("select agent_id, payload from agent_profiles").all().some((r) => JSON.parse(String(r.payload)).groupId === id);
        if (used) fail(409, "group_not_empty");
        db.prepare("delete from agent_groups where id=?").run(id);
        writeAudit(db, user.email, "Agent group deleted", id);
      });
    },
    setGroupPaused(user: SessionUser, id: string, paused: boolean) {
      const res = db.prepare("update agent_groups set paused=?, updated_at=?, updated_by=? where id=?").run(Number(paused), clock(), user.email, id);
      if (Number(res.changes) !== 1) fail(404, "not_found");
      writeAudit(db, user.email, paused ? "Agent group paused" : "Agent group resumed", id);
    },

    profile,
    profiles: () => db.prepare("select agent_id, version, payload from agent_profiles order by agent_id").all().map((r) => ({ agentId: String(r.agent_id), version: Number(r.version), profile: profileSchema.parse(JSON.parse(String(r.payload))) })),
    /** Every save is a new version; the previous ones are kept so each run can cite the exact guidance it used. */
    saveProfile(user: SessionUser, agentId: string, raw: unknown) {
      const next = profileSchema.parse(raw);
      return tx(() => {
        const agent = requireAgent(agentId);
        if (agent.status === "retired") fail(409, "retired");
        if (next.groupId && !groupExists(next.groupId)) fail(404, "unknown_group");
        const current = db.prepare("select version from agent_profiles where agent_id=?").get(agentId);
        const version = current ? Number(current.version) + 1 : 1;
        const payload = JSON.stringify({ ...next, personality: untrustedText(next.personality, workforceLimits.personalityChars), instructions: untrustedText(next.instructions, workforceLimits.instructionsChars), scheduledPrompt: untrustedText(next.scheduledPrompt, workforceLimits.scheduledPromptChars) });
        db.prepare("insert into agent_profiles values (?,?,?,?,?) on conflict(agent_id) do update set version=excluded.version, payload=excluded.payload, updated_at=excluded.updated_at, updated_by=excluded.updated_by").run(agentId, version, payload, clock(), user.email);
        db.prepare("insert into agent_profile_versions values (?,?,?,?,?)").run(agentId, version, payload, clock(), user.email);
        writeAudit(db, user.email, "Agent profile saved", `${agentId} version ${version}${next.enabled ? "" : " (disabled)"}`);
        return { version, profile: profileSchema.parse(JSON.parse(payload)) };
      });
    },

    messages: (agentId: string, limit = 100) => db.prepare("select * from (select * from agent_messages where agent_id=? order by seq desc limit ?) order by seq").all(agentId, Math.max(1, Math.min(500, limit))).map(toMessage),
    /** Earlier turns for a conversation: owner and agent messages before `beforeSeq`, for this agent only. */
    history: (agentId: string, beforeSeq: number, limit = 40) => db.prepare("select * from (select * from agent_messages where agent_id=? and seq<? and role in ('owner','agent') order by seq desc limit ?) order by seq").all(agentId, beforeSeq, limit).map(toMessage),
    message: (agentId: string, seq: number) => { const r = db.prepare("select * from agent_messages where agent_id=? and seq=?").get(agentId, seq); return r ? toMessage(r) : null; },
    addMessage(agentId: string, role: Message["role"], content: string, refs: { taskId?: string | null; runId?: string | null } = {}): number {
      requireAgent(agentId);
      const res = db.prepare("insert into agent_messages(agent_id,role,content,task_id,run_id,at) values (?,?,?,?,?,?)").run(agentId, role, untrustedText(content, 20_000), refs.taskId ?? null, refs.runId ?? null, clock());
      db.prepare("delete from agent_messages where agent_id=? and seq in (select seq from agent_messages where agent_id=? order by seq desc limit -1 offset ?)").run(agentId, agentId, workforceLimits.messagesPerAgent);
      return Number(res.lastInsertRowid);
    },
    linkMessage: (agentId: string, seq: number, taskId: string) => db.prepare("update agent_messages set task_id=? where agent_id=? and seq=?").run(taskId, agentId, seq),

    memories: (agentId: string) => db.prepare("select * from agent_memories where agent_id=? order by created_at desc, id").all(agentId).map(toMemory),
    activeMemories: (agentId: string) => db.prepare("select text from agent_memories where agent_id=? and state='active' order by updated_at desc limit ?").all(agentId, workforceLimits.memoriesInPrompt).map((r) => String(r.text)),
    proposedCount: () => Object.fromEntries(db.prepare("select agent_id, count(*) as n from agent_memories where state='proposed' group by agent_id").all().map((r) => [String(r.agent_id), Number(r.n)])) as Record<string, number>,
    addMemory(user: SessionUser, agentId: string, text: string) {
      return tx(() => {
        requireAgent(agentId);
        if (countMemories(agentId) >= workforceLimits.memoriesPerAgent) fail(409, "memory_full");
        const clean = untrustedText(text, workforceLimits.memoryChars).trim();
        if (clean.length < 2) fail(400, "invalid");
        const id = `m-${randomUUID().replaceAll("-", "").slice(0, 12)}`;
        db.prepare("insert into agent_memories values (?,?,?,?,?,?,?,?,?)").run(id, agentId, clean, "active", "owner", null, clock(), clock(), user.email);
        writeAudit(db, user.email, "Agent memory added", `${agentId} ${id}`);
        return id;
      });
    },
    editMemory(user: SessionUser, agentId: string, id: string, text: string) {
      const clean = untrustedText(text, workforceLimits.memoryChars).trim();
      if (clean.length < 2) fail(400, "invalid");
      const res = db.prepare("update agent_memories set text=?, updated_at=?, updated_by=? where id=? and agent_id=? and state='active'").run(clean, clock(), user.email, id, agentId);
      if (Number(res.changes) !== 1) fail(404, "not_found");
      writeAudit(db, user.email, "Agent memory edited", `${agentId} ${id}`);
    },
    deleteMemory(user: SessionUser, agentId: string, id: string) {
      const res = db.prepare("delete from agent_memories where id=? and agent_id=?").run(id, agentId);
      if (Number(res.changes) !== 1) fail(404, "not_found");
      writeAudit(db, user.email, "Agent memory deleted", `${agentId} ${id}`);
    },
    /** Proposals from an agent's own reply. They are not used in any prompt until the owner accepts them. */
    propose(agentId: string, runId: string, texts: string[]): number {
      let added = 0;
      for (const text of texts) {
        if (countMemories(agentId) >= workforceLimits.memoriesPerAgent) break;
        if (db.prepare("select 1 from agent_memories where agent_id=? and text=? and state!='rejected'").get(agentId, text)) continue;
        db.prepare("insert into agent_memories values (?,?,?,?,?,?,?,?,?)").run(`m-${randomUUID().replaceAll("-", "").slice(0, 12)}`, agentId, untrustedText(text, workforceLimits.memoryChars), "proposed", "agent", runId, clock(), clock(), "agent");
        added += 1;
      }
      return added;
    },
    decideMemory(user: SessionUser, agentId: string, id: string, accept: boolean) {
      const res = db.prepare("update agent_memories set state=?, updated_at=?, updated_by=? where id=? and agent_id=? and state='proposed'").run(accept ? "active" : "rejected", clock(), user.email, id, agentId);
      if (Number(res.changes) !== 1) fail(409, "not_proposed");
      writeAudit(db, user.email, accept ? "Agent memory accepted" : "Agent memory rejected", `${agentId} ${id}`);
    },

    lastSlot: (agentId: string) => { const r = db.prepare("select max(slot_at) as s from agent_schedule_slots where agent_id=?").get(agentId); return r?.s == null ? null : Number(r.s); },
    /** The slot's idempotency key. Must be called in the same transaction that creates the task; false means it was already taken. */
    claimSlot: (agentId: string, slot: number, taskId: string) => Number(db.prepare("insert or ignore into agent_schedule_slots values (?,?,?)").run(agentId, slot, taskId).changes) === 1,

    /** Measured use per agent from recorded runs. Unknown values stay unknown (null sums are reported as counts). */
    usage: () => Object.fromEntries(db.prepare(
      `select t.agent_id as agent, count(*) as runs, sum(r.tokens) as tokens, sum(r.api_usd_micro) as api, sum(case when r.api_usd_micro is null then 1 else 0 end) as unknown_cost, max(r.finished_at) as last
       from agent_runs r join agent_tasks t on t.id=r.task_id group by t.agent_id`,
    ).all().map((r) => [String(r.agent), { runs: Number(r.runs), tokens: r.tokens == null ? 0 : Number(r.tokens), apiUsdMicro: r.api == null ? 0 : Number(r.api), runsWithUnknownCost: Number(r.unknown_cost), lastRunAt: r.last == null ? null : Number(r.last) }])) as Record<string, { runs: number; tokens: number; apiUsdMicro: number; runsWithUnknownCost: number; lastRunAt: number | null }>,
  };
}
export type WorkforceStore = ReturnType<typeof createWorkforceStore>;
