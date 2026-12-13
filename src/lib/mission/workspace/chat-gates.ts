/**
 * Small rules the chat screens follow, kept here so they can be tested without a browser. The server enforces the same
 * rules on its own; these only stop the screens offering what would be refused.
 */

/** Only the owner's (operator's) login can use the chat. A viewer, or a session not yet known, gets no composer and no workspace calls. */
export function canUseChat(session: { authenticated: boolean; role?: string }): boolean {
  return session.authenticated && session.role === "operator";
}

/**
 * Who is signed in, as a key for anything cached in the browser: the sign-in state, the account and its role. Cached chat
 * lists and search results are kept only for the key they were fetched under, so a new login never sees the last one's.
 */
export function loginIdentity(session: { authenticated: boolean; email?: string; role?: string }): string {
  return session.authenticated ? `in|${session.email ?? ""}|${session.role ?? ""}` : "out";
}

/**
 * The key for anything cached in the browser for one session: the login plus the session generation, which changes on every
 * sign-in and sign-out. The same account signing back in gets a new key, so an answer still on its way for the old session is dropped.
 */
export function cacheKey(session: { authenticated: boolean; email?: string; role?: string }, generation: number): string {
  return `${loginIdentity(session)}#${generation}`;
}

/** The desktop coding tools that can do delegated work and review it. */
export const agentTools: { id: string; label: string }[] = [
  { id: "claude_code", label: "Claude Code" },
  { id: "codex", label: "Codex" },
  { id: "gemini", label: "Gemini (Antigravity)" },
  { id: "opencode", label: "OpenCode (local Qwen)" },
  { id: "grok", label: "Grok Build" },
];

export type ToolOption = { value: string; label: string; disabled: boolean };

/** Who can do the work: the desktop tools, then ChatGPT, which waits for the owner's own sign-in on the worker. */
export function authorOptions(installed: readonly string[]): ToolOption[] {
  const chatgpt = installed.includes("chatgpt");
  return [
    ...agentTools.map((t) => ({ value: t.id, label: t.label, disabled: !installed.includes(t.id) })),
    { value: "chatgpt", label: chatgpt ? "ChatGPT" : "ChatGPT (needs sign-in)", disabled: !chatgpt },
  ];
}

/** Who can review the work. ChatGPT never reviews, so it is never offered here. */
export function reviewerOptions(installed: readonly string[]): ToolOption[] {
  return agentTools.map((t) => ({ value: t.id, label: t.label, disabled: !installed.includes(t.id) }));
}

/** A tool's name for showing, ChatGPT included. */
export function toolLabel(id: string): string {
  return id === "chatgpt" ? "ChatGPT" : agentTools.find((t) => t.id === id)?.label ?? id;
}

/**
 * ChatGPT's limits for delegated work, as the relay applies them: it is read-only (no repository, no file changes), it
 * never reviews, and Codex (the same provider family) is not asked to check its work.
 */
export function chatGptProblem(plan: { author: string; reviewer: string; repo: string | null; profile: string }): string | null {
  if (plan.reviewer === "chatgpt") return "ChatGPT cannot review work. Choose another tool to review it.";
  if (plan.author !== "chatgpt") return null;
  if (plan.repo || plan.profile === "develop") return "ChatGPT is read-only for now: it can read and answer, but it cannot work in a repository or edit files.";
  if (plan.reviewer === "codex") return "Codex is the same provider family as ChatGPT, so choose another tool to review ChatGPT's work.";
  return null;
}

/** The job behind the latest tool reply in the conversation as shown, or null when the thread has no tool reply. */
export function latestToolExecution(thread: readonly { id: string; adapter: string | null }[], executions: readonly { id: string; replyId: string | null }[]): string | null {
  for (let i = thread.length - 1; i >= 0; i--) {
    const m = thread[i]!;
    if (m.adapter !== "execution") continue;
    const e = executions.find((x) => x.replyId === m.id);
    if (e) return e.id;
  }
  return null;
}

/**
 * Ozo's hop suggestion is shown only for the latest tool reply in the chat. A suggestion about an earlier reply, or about
 * a reply on another branch of the conversation, is not shown, and so cannot be approved with a plain yes either.
 */
export function visibleHop<T extends { sourceExecution: string }>(hop: T | null, thread: readonly { id: string; adapter: string | null }[], executions: readonly { id: string; replyId: string | null }[]): T | null {
  if (!hop) return null;
  return hop.sourceExecution === latestToolExecution(thread, executions) ? hop : null;
}
