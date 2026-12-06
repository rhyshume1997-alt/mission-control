/**
 * Reading the owner's own Claude and ChatGPT data exports (the `conversations.json` inside each export's zip). Runs in the
 * browser so a large file never has to be uploaded whole; the server checks every batch again. Pure: no HTTP, no storage.
 *
 * Imported conversations stay on the owner's server. They are offered to local models only, never sent to a provider
 * automatically (the owner's rule).
 */
export type ImportSource = "claude" | "chatgpt";
export type ImportedMessage = { role: "user" | "assistant"; text: string; at: number | null };
export type ImportedConversation = { externalId: string; title: string; createdAt: number | null; messages: ImportedMessage[] };

export const importLimits = { conversations: 20_000, messagesPerConversation: 2_000, messageChars: 20_000, titleChars: 200, conversationChars: 1_000_000, batchChars: 1_500_000 };

/** Keeps the first messages up to the per-conversation size limit. */
function capTotal(messages: ImportedMessage[]): ImportedMessage[] {
  let total = 0;
  const out: ImportedMessage[] = [];
  for (const m of messages) { total += m.text.length; if (total > importLimits.conversationChars) break; out.push(m); }
  return out;
}

const str = (v: unknown) => (typeof v === "string" ? v : "");
const isoTime = (v: unknown) => { const t = Date.parse(str(v)); return Number.isFinite(t) ? t : null; };
const epochTime = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.round(v * 1000) : null);
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

/** Which export this is, from its shape. Null when it is neither. */
export function detectSource(data: unknown): ImportSource | null {
  if (!Array.isArray(data) || data.length === 0) return null;
  const first = data[0] as Record<string, unknown>;
  if (first && typeof first === "object" && Array.isArray(first.chat_messages)) return "claude";
  if (first && typeof first === "object" && first.mapping && typeof first.mapping === "object") return "chatgpt";
  return null;
}

function claudeText(m: Record<string, unknown>): string {
  const blocks = Array.isArray(m.content) ? (m.content as Record<string, unknown>[]) : [];
  const fromBlocks = blocks.filter((b) => b && b.type === "text").map((b) => str(b.text)).join("\n\n").trim();
  return fromBlocks || str(m.text).trim();
}

function fromClaude(c: Record<string, unknown>): ImportedConversation | null {
  const id = str(c.uuid);
  if (!id) return null;
  const messages: ImportedMessage[] = [];
  for (const m of (c.chat_messages as Record<string, unknown>[]).slice(0, importLimits.messagesPerConversation)) {
    const role = m.sender === "human" ? "user" : m.sender === "assistant" ? "assistant" : null;
    const text = role ? claudeText(m) : "";
    if (role && text) messages.push({ role, text: clip(text, importLimits.messageChars), at: isoTime(m.created_at) });
  }
  return { externalId: id, title: clip(str(c.name).trim() || "Untitled", importLimits.titleChars), createdAt: isoTime(c.created_at), messages: capTotal(messages) };
}

/** ChatGPT keeps every branch; the conversation as last seen runs from current_node back to the root. */
function fromChatGpt(c: Record<string, unknown>): ImportedConversation | null {
  const id = str(c.conversation_id) || str(c.id);
  const mapping = c.mapping as Record<string, { message?: Record<string, unknown> | null; parent?: string | null }> | undefined;
  if (!id || !mapping) return null;
  const chain: Record<string, unknown>[] = [];
  const seen = new Set<string>();
  let node = str(c.current_node) || null;
  while (node && mapping[node] && !seen.has(node)) {
    seen.add(node);
    const msg = mapping[node]!.message;
    if (msg) chain.push(msg);
    node = mapping[node]!.parent ?? null;
  }
  chain.reverse();
  const messages: ImportedMessage[] = [];
  for (const m of chain.slice(0, importLimits.messagesPerConversation)) {
    const role = (m.author as Record<string, unknown> | undefined)?.role;
    if (role !== "user" && role !== "assistant") continue;
    const content = m.content as Record<string, unknown> | undefined;
    const parts = Array.isArray(content?.parts) ? (content!.parts as unknown[]) : [];
    const text = parts.filter((p): p is string => typeof p === "string").join("\n\n").trim();
    if (text) messages.push({ role, text: clip(text, importLimits.messageChars), at: epochTime(m.create_time) });
  }
  return { externalId: id, title: clip(str(c.title).trim() || "Untitled", importLimits.titleChars), createdAt: epochTime(c.create_time), messages: capTotal(messages) };
}

/** Reads a whole export. Conversations with no readable messages are left out and counted. */
export function parseExport(data: unknown): { source: ImportSource; conversations: ImportedConversation[]; skipped: number } {
  const source = detectSource(data);
  if (!source) throw new Error("This is not a Claude or ChatGPT conversations.json file.");
  const list = (data as Record<string, unknown>[]).slice(0, importLimits.conversations);
  const conversations: ImportedConversation[] = [];
  let skipped = (data as unknown[]).length - list.length;
  for (const c of list) {
    const parsed = c && typeof c === "object" ? (source === "claude" ? fromClaude(c) : fromChatGpt(c)) : null;
    if (parsed && parsed.messages.length) conversations.push(parsed);
    else skipped++;
  }
  return { source, conversations, skipped };
}

/** Splits conversations into batches small enough for one request each. */
export function batches(conversations: ImportedConversation[], maxChars = importLimits.batchChars): ImportedConversation[][] {
  const out: ImportedConversation[][] = [];
  let current: ImportedConversation[] = [];
  let size = 0;
  for (const c of conversations) {
    const n = JSON.stringify(c).length;
    if (current.length && size + n > maxChars) { out.push(current); current = []; size = 0; }
    current.push(c);
    size += n;
  }
  if (current.length) out.push(current);
  return out;
}

/** The searchable text of one conversation: who said what, in order. */
export function transcript(c: Pick<ImportedConversation, "messages">): string {
  return c.messages.map((m) => `${m.role === "user" ? "You" : "Assistant"}: ${m.text}`).join("\n\n");
}

/** Key-shaped strings are removed before an import is stored, so a pasted key never lands in the database or a prompt. */
export function redactSecrets(text: string): string {
  return text.replace(/\b(sk-ant-[a-z0-9_-]{16,}|sk-[a-z0-9_-]{16,}|xai-[a-z0-9]{20,}|AIza[0-9A-Za-z_-]{30,}|ghp_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})/gi, "[removed: looked like a key]")
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g, "[removed: looked like a private key]");
}
