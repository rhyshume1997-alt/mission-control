import type { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import type { SessionUser } from "./auth.ts";
import { NotFound, type WorkspaceStore } from "./workspace-store.ts";
import { cleanFileName, imageKind, manualLimits, manualNote, manualPrompt, manualTargets, parseManual, type ManualTarget } from "../workspace/manual.ts";

type Row = Record<string, unknown>;
export type Manual = { id: string; chatId: string; projectId: string | null; target: ManualTarget; label: string; url: string; prompt: string; state: "prepared" | "returned"; resultText: string | null; imageName: string | null; imageType: string | null; hasImage: boolean; createdAt: number; returnedAt: number | null };
export class ManualRefused extends Error {}
const from = (r: Row): Manual => ({
  id: String(r.id), chatId: String(r.chat_id), projectId: (r.project_id as string) ?? null, target: String(r.target) as ManualTarget, label: manualTargets[String(r.target) as ManualTarget].label, url: manualTargets[String(r.target) as ManualTarget].url,
  prompt: String(r.prompt), state: String(r.state) as Manual["state"], resultText: (r.result_text as string) ?? null, imageName: (r.image_name as string) ?? null, imageType: (r.image_type as string) ?? null,
  hasImage: r.image_type !== null && r.image_type !== undefined, createdAt: Number(r.created_at), returnedAt: (r.returned_at as number) ?? null,
});

/**
 * Manual hand-overs to Muse and ChatGPT image. Mission Control prepares the prompt, linked to the chat's project; the owner
 * copies it across and brings the result back, text pasted or an image uploaded. Nothing contacts either service, nothing
 * is billed, and the returned item is labelled "(manual)" in the chat. Only the owner can create or return one.
 */
export function createManual(db: DatabaseSync, store: WorkspaceStore, clock: () => number = Date.now) {
  const guard = (user: SessionUser) => { if (user.role !== "operator" || user.preview) throw new ManualRefused("Only the owner can hand work over or bring results back."); };
  const get = (owner: string, id: string): Manual => {
    const r = db.prepare("select id, chat_id, project_id, target, prompt, state, result_text, image_type, image_name, created_at, returned_at from ws_manual where id = ? and owner = ?").get(id, owner) as Row | undefined;
    if (!r) throw new NotFound();
    return from(r);
  };
  /** Adds the returned item to the chat as a reply labelled with the target, at the time it was brought back. */
  const addToChat = (owner: string, m: Manual, content: string, t: number): string => {
    const chat = store.chat(owner, m.chatId);
    const id = randomUUID();
    db.exec("begin immediate");
    try {
      db.prepare("insert into ws_messages (id, chat_id, parent_id, role, content, status, adapter, model, route_reason, created_at, updated_at) values (?, ?, ?, 'assistant', ?, 'complete', 'manual', ?, ?, ?, ?)")
        .run(id, m.chatId, chat.headId, content, m.label, `Brought back by you. ${manualNote}`, t, t);
      db.prepare("update ws_chats set head_id = ?, updated_at = ? where id = ?").run(id, t, m.chatId);
      store.index("message", id, m.chatId, chat.projectId, content);
      db.exec("commit");
    } catch (e) { db.exec("rollback"); throw e; }
    return id;
  };
  return {
    parse: parseManual,
    /** Prepares the prompt for what the owner asked ("Get Muse to write…", "Make an image of…"), linked to the chat's project. */
    create(user: SessionUser, chatId: string, text: string): Manual {
      guard(user);
      const asked = parseManual(text);
      if (!asked || !asked.task) throw new ManualRefused("Say it as \"Get Muse to write …\" or \"Make an image of …\".");
      if (asked.task.length > manualLimits.task) throw new ManualRefused("That is too long to hand over.");
      const chat = store.chat(user.id, chatId);
      const project = chat.projectId ? store.project(user.id, chat.projectId) : null;
      const id = randomUUID();
      db.prepare("insert into ws_manual (id, owner, chat_id, project_id, target, prompt, state, created_at) values (?, ?, ?, ?, ?, ?, 'prepared', ?)")
        .run(id, user.id, chatId, project?.id ?? null, asked.target, manualPrompt({ ...asked, project: project?.name ?? null, instructions: project?.instructions ?? "" }), clock());
      return get(user.id, id);
    },
    list(owner: string, chatId: string): Manual[] {
      store.chat(owner, chatId);
      return (db.prepare("select id, chat_id, project_id, target, prompt, state, result_text, image_type, image_name, created_at, returned_at from ws_manual where owner = ? and chat_id = ? order by created_at desc, rowid desc limit 50").all(owner, chatId) as Row[]).map(from);
    },
    get,
    returnText(user: SessionUser, id: string, text: string): Manual {
      guard(user);
      const m = get(user.id, id);
      if (m.target !== "muse") throw new ManualRefused(`${m.label} returns an image. Upload the image instead.`);
      if (m.state !== "prepared") throw new ManualRefused("A result has already been brought back for this one.");
      const body = text.trim();
      if (!body) throw new ManualRefused("Paste the reply first.");
      if (body.length > manualLimits.text) throw new ManualRefused(`That reply is too long to keep here (over ${manualLimits.text.toLocaleString("en-GB")} characters).`);
      const t = clock();
      const messageId = addToChat(user.id, m, body, t);
      db.prepare("update ws_manual set state = 'returned', result_text = ?, message_id = ?, returned_at = ? where id = ?").run(body, messageId, t, id);
      return get(user.id, id);
    },
    /** Images only (checked from the bytes), up to a fixed size. Stored with the project's hand-over, not on disk, so there is no path to escape. */
    returnImage(user: SessionUser, id: string, input: { name: string; data: Uint8Array }): Manual {
      guard(user);
      const m = get(user.id, id);
      if (m.target !== "chatgpt_image") throw new ManualRefused(`${m.label} returns text. Paste the reply instead.`);
      if (m.state !== "prepared") throw new ManualRefused("A result has already been brought back for this one.");
      if (input.data.length === 0) throw new ManualRefused("That file is empty.");
      if (input.data.length > manualLimits.imageBytes) throw new ManualRefused(`That image is too big. The limit is ${manualLimits.imageBytes / 1024 / 1024} MB.`);
      const type = imageKind(input.data);
      if (!type) throw new ManualRefused("Only PNG, JPEG or WebP images can be kept here.");
      const name = cleanFileName(input.name);
      const t = clock();
      const messageId = addToChat(user.id, m, `Image brought back from ${m.label}: ${name} (${type.slice(6).toUpperCase()}, ${Math.ceil(input.data.length / 1024)} KB).`, t);
      db.prepare("update ws_manual set state = 'returned', image = ?, image_type = ?, image_name = ?, message_id = ?, returned_at = ? where id = ?").run(input.data, type, name, messageId, t, id);
      return get(user.id, id);
    },
    image(owner: string, id: string): { type: string; name: string; data: Uint8Array } {
      const r = db.prepare("select image, image_type, image_name from ws_manual where id = ? and owner = ? and image is not null").get(id, owner) as Row | undefined;
      if (!r) throw new NotFound();
      return { type: String(r.image_type), name: String(r.image_name), data: r.image as Uint8Array };
    },
  };
}
export type ManualHandovers = ReturnType<typeof createManual>;
