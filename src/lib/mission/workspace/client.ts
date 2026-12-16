import { useEffect, useState } from "react";
import { getSync } from "../sync-client.ts";
import { getSessionGeneration } from "./session-generation.ts";
import { createChatListCache } from "./chat-list-cache.ts";
import { usePlatformSession } from "../platform/client.ts";
import { cacheKey } from "./chat-gates.ts";

/** Browser side of the AI workspace. Talks only to this Mission Control server; no provider is ever called from the browser. */
export type Choice = { kind: "auto" } | { kind: "local" } | { kind: "model"; adapter: string; model: string };
export type Ref = { kind: "chat" | "artefact" | "memory" | "source" | "import"; id: string; title: string; chatId?: string; url?: string };
export type Message = {
  id: string; chatId: string; parentId: string | null; role: "user" | "assistant"; content: string;
  status: "pending" | "streaming" | "complete" | "failed" | "cancelled" | "interrupted";
  adapter: string | null; model: string | null; routeReason: string | null; error: string | null;
  inputTokens: number | null; outputTokens: number | null; costMicro: number; refs: Ref[]; createdAt: number; character: string; live: boolean;
};
export type Chat = { source?: string; id: string; title: string; titleManual: boolean; projectId: string | null; pinned: boolean; archived: boolean; choice: Choice; memory: boolean; localOnly: boolean; headId: string | null; createdAt: number; updatedAt: number };
export type ChatSummary = { id: string; title: string; pinned: boolean; projectId: string | null; updatedAt: number; group: string; source: string };
export type Project = { id: string; name: string; instructions: string; crossProject: boolean; createdAt: number; updatedAt: number };
export type ModelOption = { adapter: string; model: string; label: string; local: boolean; price: { inputPerM: number; outputPerM: number } | null; character: string };
export type Settings = { limits: { monthMicro: number; chatMicro: number; missionMicro: number }; models: { everyday: string; deep: string; local: string }; prices: Record<string, { inputPerM: number; outputPerM: number }>; maxReplyTokens: number };

export class ApiError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message?: string) {
    super(message ?? code);
    this.status = status;
    this.code = code;
  }
}

export async function ws<T = Record<string, unknown>>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api/v1/workspace/${path}`, {
    method,
    credentials: "same-origin",
    headers: method === "GET" ? undefined : { "x-mc-request": "1", "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new ApiError(res.status, String(json.error ?? "error"), typeof json.message === "string" ? json.message : undefined);
  return json as T;
}

export type StreamEvent =
  | { type: "snapshot"; content: string; message: Message }
  | { type: "route"; adapter: string; model: string; label: string; reason: string; refs: Ref[]; character: string }
  | { type: "delta"; text: string }
  | { type: "done"; message: Message | null };

/** Follow a reply as it is written. Closing the page only stops watching; the reply carries on on the server. */
export async function follow(replyId: string, onEvent: (e: StreamEvent) => void, signal: AbortSignal): Promise<void> {
  const res = await fetch(`/api/v1/workspace/messages/${replyId}/stream`, { credentials: "same-origin", signal });
  if (!res.ok || !res.body) throw new ApiError(res.status, "stream_failed");
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let nl;
    while ((nl = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, nl);
      buffer = buffer.slice(nl + 1);
      if (line.trim()) onEvent(JSON.parse(line) as StreamEvent);
    }
  }
}

// A tiny shared store for the sidebar's chat list, so a new chat or a rename shows at once everywhere. It belongs to the login
// that fetched it: a list fetched for one login is never shown to another, whatever mounts or remounts in between.
type ListState = { chats: ChatSummary[]; projects: Project[]; loaded: boolean; error: string | null };
const currentLogin = () => cacheKey(getSync().session, getSessionGeneration());
const cache = createChatListCache<ChatSummary, Project>(currentLogin, () => ws<{ chats: ChatSummary[]; projects: Project[] }>("GET", "state"), (e) => (e instanceof ApiError ? e.code : "offline"));
export const refreshChats = cache.refresh;
/** The cached chat list as the current session may see it. */
export const chatListNow = cache.now;
export function useChatList(): ListState {
  const [, setTick] = useState(0);
  const who = cacheKey(usePlatformSession(), getSessionGeneration());
  useEffect(() => {
    const l = () => setTick((t) => t + 1);
    cache.listeners.add(l);
    return () => { cache.listeners.delete(l); };
  }, []);
  useEffect(() => {
    if (!cache.loadedFor(who)) void refreshChats();
  }, [who]);
  return chatListNow();
}

export const usd = (micro: number) => (micro < 10_000 && micro > 0 ? `$${(micro / 1_000_000).toFixed(4)}` : `$${(micro / 1_000_000).toFixed(2)}`);
export const portrait = (character: string) => `/characters/v0.1/characters/${character}.png`;
export const estimateTokens = (text: string) => Math.ceil(text.length / 3.5);
