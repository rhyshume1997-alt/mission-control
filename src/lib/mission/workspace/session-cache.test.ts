import { test } from "node:test";
import assert from "node:assert/strict";
import { bumpSessionGeneration, getSessionGeneration, noteSessionChange, type SessionLike } from "./session-generation.ts";
import { createChatListCache } from "./chat-list-cache.ts";
import { cacheKey } from "./chat-gates.ts";

/**
 * Chats cached in the browser belong to one sign-in, not just one account. The browser's cache and session-generation modules
 * (the ones the client uses) run here with the network played by a fake: A signs in and a chat-list request is left outstanding;
 * A signs out; B signs in; A signs back in; only then does the old request answer. Nothing from it may appear, for A or for anyone.
 * The transitions are driven exactly as sync-client drives them: a bump on sign-in and sign-out, and a note on every session change.
 * (Run in Node; a run in Chromium against the built page is NOT RUN.)
 */
let session: SessionLike = { authenticated: false };
const set = (next: SessionLike) => { const before = session; session = next; noteSessionChange(before, next); };
const signIn = (email: string) => { bumpSessionGeneration(); set({ authenticated: true, email, role: "operator" }); };
const signOut = () => { bumpSessionGeneration(); set({ authenticated: false }); };

test("a request outstanding from an earlier sign-in of the same account never lands after another account has been and gone", async () => {
  const held: { resolve: (chats: string[]) => void }[] = [];
  const cache = createChatListCache<{ title: string }, never>(
    () => cacheKey(session, getSessionGeneration()),
    () => new Promise((resolve) => held.push({ resolve: (chats) => resolve({ chats: chats.map((title) => ({ title })), projects: [] }) })),
    () => "offline",
  );
  const titles = () => cache.now().chats.map((c) => c.title);

  signIn("a@example.test");
  const first = cache.refresh(); // outstanding
  assert.equal(held.length, 1);

  signOut();
  assert.equal(titles().length, 0);
  signIn("b@example.test");
  const second = cache.refresh();
  assert.equal(held.length, 2, "another account never joins the earlier request");
  held[1]!.resolve(["B's chat"]);
  await second;
  assert.deepEqual(titles(), ["B's chat"]);

  signOut();
  assert.equal(titles().length, 0, "B's chats are gone the moment B signs out");
  signIn("a@example.test"); // the account of the outstanding request, in a new session
  assert.equal(titles().length, 0, "nothing is shown for the new session before it has fetched");
  const third = cache.refresh();
  assert.equal(held.length, 3, "the new session makes its own request instead of joining the old one");

  held[0]!.resolve(["STALE from A's first sign-in"]); // the old answer finally arrives
  await first;
  assert.equal(titles().length, 0, "the stale answer is dropped, not shown to the same account again");
  assert.equal(cache.loadedFor(cacheKey(session, getSessionGeneration())), false);
  held[2]!.resolve(["A's fresh chat"]);
  await third;
  assert.deepEqual(titles(), ["A's fresh chat"]);
});

test("the generation moves on at every sign-in and sign-out, and when the account or role changes, but not when the same session is read again", () => {
  signOut();
  const g0 = getSessionGeneration();
  noteSessionChange(session, { ...session });
  assert.equal(getSessionGeneration(), g0, "an unchanged session is not a transition");
  signIn("a@example.test");
  assert.ok(getSessionGeneration() > g0);
  const g1 = getSessionGeneration();
  noteSessionChange(session, { ...session });
  assert.equal(getSessionGeneration(), g1);
  set({ authenticated: true, email: "a@example.test", role: "viewer" });
  assert.ok(getSessionGeneration() > g1, "a role change is a transition");
});
