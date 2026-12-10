/**
 * Continuing a tool's real session (0039). `ws_handoffs` gains the session id a follow-up asked the tool to continue and the
 * time that session finished, and whether the job ran in the project's stable working folder (the only place a later job can find its session), so the chat can compare what was asked with what the worker reported. Both stay null for a
 * hand-off that asked for no resume. No existing row is changed. Kept free of imports so db.ts can load it.
 */
export const ozoResumeMigration = {
  name: "0039_ozo_resume.sql",
  sql: `
alter table ws_handoffs add column resume_session text;
alter table ws_handoffs add column resume_at integer;
alter table ws_handoffs add column session_folder text;
`,
};
