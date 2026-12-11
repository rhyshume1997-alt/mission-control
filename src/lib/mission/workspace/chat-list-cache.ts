/**
 * The sidebar's chat list, shared so a new chat or a rename shows at once everywhere. It belongs to the session that fetched it
 * (`key()` is the login plus the session generation): a list fetched for one session is never shown to another, an answer that
 * arrives after the session changed is dropped, and a new session makes its own request instead of joining an old one.
 * No imports, so it can be tested on its own.
 */
export type ListLoad<C, P> = { chats: C[]; projects: P[] };
export type ListState<C, P> = { chats: C[]; projects: P[]; loaded: boolean; error: string | null };

export function createChatListCache<C, P>(key: () => string, load: () => Promise<ListLoad<C, P>>, errorCode: (e: unknown) => string) {
  const empty: ListState<C, P> = { chats: [], projects: [], loaded: false, error: null };
  let state: ListState<C, P> & { owner: string } = { ...empty, owner: "" };
  const listeners = new Set<() => void>();
  let inflight: { owner: string; p: Promise<void> } | null = null;
  const refresh = (): Promise<void> => {
    const owner = key();
    if (inflight && inflight.owner === owner) return inflight.p;
    const p: Promise<void> = load()
      .then((s) => { if (owner === key()) state = { chats: s.chats, projects: s.projects, loaded: true, error: null, owner }; })
      .catch((e: unknown) => { if (owner === key()) state = { ...(state.owner === owner ? state : empty), loaded: true, error: errorCode(e), owner }; })
      .finally(() => { if (inflight?.p === p) inflight = null; for (const l of listeners) l(); });
    inflight = { owner, p };
    return p;
  };
  return {
    refresh,
    /** What the current session may see: nothing fetched for another session, or for an earlier one of the same account. */
    now: (): ListState<C, P> => (state.owner === key() ? state : empty),
    /** Whether the cached list belongs to this key and has loaded. */
    loadedFor: (who: string): boolean => state.owner === who && state.loaded,
    listeners,
    empty,
  };
}
