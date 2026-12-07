import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { characterIds, type CharacterId } from "../characters/manifest.ts";
import { REPLY_CHARS, alertSeverities, defaultSettings, type AlertSeverity, type VoiceEvent, type VoiceSettings } from "../voice/casting.ts";
import type { Verified } from "../voice/service.ts";

/** Migration 0031: one row of voice settings. Speech and microphone audio are never stored. */
export const voiceMigration = {
  name: "0031_voice_settings.sql",
  sql: `
    create table voice_settings (
      id integer primary key check (id = 1),
      document text not null,
      updated_at integer not null
    ) strict;
  `,
};

const voice = z.strictObject({
  voice: z.string().regex(/^[A-Za-z0-9_-]{1,40}$/),
  speed: z.number().min(0.7).max(1.3),
  volume: z.number().min(0).max(1),
  mute: z.boolean(),
});
export const settingsSchema = z.strictObject({
  globalMute: z.boolean(),
  master: z.number().min(0).max(1),
  speakReplies: z.boolean().default(false),
  replyMaxChars: z.number().int().min(REPLY_CHARS.min).max(REPLY_CHARS.max).default(REPLY_CHARS.default),
  characters: z.strictObject(Object.fromEntries(characterIds.map((id) => [id, voice])) as Record<CharacterId, typeof voice>),
});

export function createVoiceStore(db: DatabaseSync, clock: () => number) {
  return {
    load(): VoiceSettings {
      const row = db.prepare("select document from voice_settings where id = 1").get() as { document: string } | undefined;
      if (!row) return defaultSettings();
      const parsed = settingsSchema.safeParse(JSON.parse(row.document));
      return parsed.success ? (parsed.data as VoiceSettings) : defaultSettings();
    },
    save(settings: VoiceSettings): void {
      db.prepare("insert into voice_settings (id, document, updated_at) values (1, ?, ?) on conflict(id) do update set document = excluded.document, updated_at = excluded.updated_at")
        .run(JSON.stringify(settings), clock());
    },
  };
}

/** Real approvals and real finished tasks only: the query is the check that an event is genuine. */
export type AlertLookup = (ref: string) => { severity: string } | undefined;
/**
 * `alerts` is how Sys's incident store plugs in once it is merged: given an incident id it returns the severity of an open incident, or
 * nothing. Until it is supplied no alert can be announced. Only the severity is read; the incident's text never reaches the speech engine.
 */
export function createVerifier(db: DatabaseSync, alerts?: AlertLookup) {
  const asCharacter = (agent: unknown): CharacterId | undefined => (characterIds as readonly string[]).includes(String(agent)) ? (agent as CharacterId) : undefined;
  return (event: Exclude<VoiceEvent, "reply">, ref: string): Verified => {
    if (event === "approval_needed") {
      const row = db.prepare("select t.agent_id as agent from agent_approvals a join agent_tasks t on t.id = a.task_id where a.id = ? and a.state = 'pending'").get(ref) as { agent: string } | undefined;
      return row ? { ok: true, character: asCharacter(row.agent) } : { ok: false };
    }
    if (event === "task_finished" || event === "task_failed") {
      const row = db.prepare("select agent_id as agent, state from agent_tasks where id = ?").get(ref) as { agent: string; state: string } | undefined;
      const wanted = event === "task_finished" ? ["succeeded"] : ["failed", "timed_out"];
      return row && wanted.includes(row.state) ? { ok: true, character: asCharacter(row.agent) } : { ok: false };
    }
    if (event === "alert") {
      const found = alerts?.(ref);
      return found && (alertSeverities as readonly string[]).includes(found.severity) ? { ok: true, character: "sys", severity: found.severity as AlertSeverity } : { ok: false };
    }
    return { ok: false };
  };
}
