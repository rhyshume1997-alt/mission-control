/**
 * Small rules the chat screens follow, kept here so they can be tested without a browser. The server enforces the same
 * rules on its own; these only stop the screens offering what would be refused.
 */

/** Only the owner's (operator's) login can use the chat. A viewer, or a session not yet known, gets no composer and no workspace calls. */
export function canUseChat(session: { authenticated: boolean; role?: string }): boolean {
  return session.authenticated && session.role === "operator";
}
