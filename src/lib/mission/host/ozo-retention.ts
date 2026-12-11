import type { DatabaseSync } from "node:sqlite";

/**
 * Retention for Ozo's approval and question records. They can hold business data: the owner's words, and a copy of a tool's reply that was being forwarded.
 * After this many days:
 *   - an approval that was never approved (still open past its expiry, or failed) is deleted;
 *   - a recorded question that expired or was answered is deleted;
 *   - a finished approval keeps its row (it is the audit of what ran, and the link to the execution) but its copy of the forwarded reply and the owner's original words are cleared.
 * Notes (ws_ozo_tasks) are the owner's own saved data and are never purged here.
 */
export const ozoRetentionDays = 30;
const DAY = 24 * 60 * 60 * 1000;
export function purgeOzoRecords(db: DatabaseSync, now: number, days: number = ozoRetentionDays): { proposals: number; questions: number; scrubbed: number } {
  const cutoff = now - days * DAY;
  const proposals = Number(db.prepare("delete from ws_ozo_proposals where expires_at < ? and state in ('open', 'failed')").run(cutoff).changes);
  const questions = Number(db.prepare("delete from ws_ozo_clarifications where expires_at < ?").run(cutoff).changes);
  const scrubbed = Number(db.prepare("update ws_ozo_proposals set forwarded_content = null, original = '', text_sent = case when action = 'create_task' then text_sent else '' end where expires_at < ? and state in ('completed', 'uncertain') and (forwarded_content is not null or original != '')").run(cutoff).changes);
  return { proposals, questions, scrubbed };
}
