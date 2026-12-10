import { createServer, type Server } from "node:http";
import { DatabaseSync } from "node:sqlite";
import type { SessionUser } from "../host/auth.ts";
import { createWorkerRouter } from "../host/worker-router.ts";
import { createWorkerStore, workerMigration, workerStartSql, type QueueJob } from "../host/worker-store.ts";
import { createFakeQueue } from "./fake-queue.ts";

/**
 * Test-only: the real worker routes and store over loopback HTTP, with a fake task queue. Used by the router tests and by
 * the desktop worker's end-to-end tests. Binds 127.0.0.1 on a random port.
 */
export async function startTestServer(jobs: QueueJob[], options: { clock?: () => number; owner?: Partial<SessionUser> | null } = {}) {
  const db = new DatabaseSync(":memory:");
  db.exec(workerMigration.sql);
  db.exec(workerStartSql);
  const fq = createFakeQueue(jobs);
  const audits: string[] = [];
  const store = createWorkerStore(db, { queue: fq.queue, clock: options.clock, audit: (actor, action, detail) => audits.push(`${actor}: ${action}: ${detail}`) });
  const router = createWorkerRouter(store);
  const owner: SessionUser | null = options.owner === null ? null : { id: "u1", email: "owner@example.test", role: "operator", sessionId: "s1", expiresAt: Number.MAX_SAFE_INTEGER, preview: false, ...options.owner } as SessionUser;
  const requests: string[] = [];
  const server: Server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const url = `http://127.0.0.1${req.url}`;
    requests.push(`${req.method} ${new URL(url).pathname}`);
    const body = chunks.length && req.method !== "GET" ? Buffer.concat(chunks) : undefined;
    const request = new Request(url, { method: req.method, headers: req.headers as Record<string, string>, body });
    const response = await router.handle({
      request, path: new URL(url).pathname, operator: () => owner,
      json: (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } }),
    }).catch((e: unknown) => new Response(JSON.stringify({ error: String(e) }), { status: 500 }));
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return {
    url: `http://127.0.0.1:${port}`, db, fq, store, router, audits, requests,
    close: () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
}
