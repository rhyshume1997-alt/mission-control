/**
 * The browser's session generation: a number that moves on at every sign-in and sign-out, and whenever the session's account
 * or role changes. No imports, so it can be tested on its own. Anything fetched or cached for a session is tied to the number
 * it was fetched under and dropped when the number moves on: the account alone is not enough, because the same account signing
 * out and back in is a new session, and a request still outstanding from the old one must not land.
 */
export type SessionLike = { authenticated: boolean; email?: string; role?: string };
let generation = 0;
export const getSessionGeneration = (): number => generation;
/** A sign-in or a sign-out happened (whatever the account), so every earlier session's data is stale. */
const listeners = new Set<() => void>();
export function onSessionChange(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export const bumpSessionGeneration = (): void => {
  generation++;
  listeners.forEach(listener => listener());
};
export const sessionKey = (s: SessionLike): string => `${s.authenticated ? 1 : 0}|${s.email ?? ""}|${s.role ?? ""}`;
/** Call when the session object changes: moves the generation on if the account or role differs from before. */
export function noteSessionChange(before: SessionLike, after: SessionLike): void {
  if (sessionKey(before) !== sessionKey(after)) bumpSessionGeneration();
}
