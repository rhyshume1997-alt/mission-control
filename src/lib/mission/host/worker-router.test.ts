import assert from "node:assert/strict";
import { after, before, it } from "node:test";
import { fakeJob } from "../workers/fake-queue.ts";
import { startTestServer } from "../workers/test-server.ts";
import { workerAuthPaths } from "./worker-router.ts";

const GiB = 1024 ** 3;
let server: Awaited<ReturnType<typeof startTestServer>>;
before(async () => { server = await startTestServer([fakeJob()]); });
after(async () => { await server.close(); });

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(`${server.url}/api/v1/workers/${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) });
const resources = () => ({ ramFreeBytes: 20 * GiB, ramTotalBytes: 32 * GiB, vramFreeBytes: 14 * GiB, vramTotalBytes: 16 * GiB, gpuUtil: 1, mode: "Dev", at: Date.now() });

it("runs the whole protocol over HTTP: enrol, heartbeat, claim, log, complete, owner reads", async () => {
  const enrolment = await (await post("enrolment", {})).json() as { token: string };
  const enrolled = await post("enrol", { token: enrolment.token, name: "Desktop" });
  assert.equal(enrolled.status, 201);
  const { workerId, secret } = await enrolled.json() as { workerId: string; secret: string };
  const auth = { authorization: `Bearer ${workerId}.${secret}` };
  assert.equal((await post("heartbeat", { resources: resources(), executors: [], running: [] })).status, 401);
  assert.equal((await post("heartbeat", { resources: resources(), executors: [], running: [] }, auth)).status, 200);
  const claim = await (await post("claim", { capabilities: ["start_check"], resources: resources(), admissible: [{ executor: "ollama", model: "qwen2.5-coder:14b" }] }, auth)).json() as { job: { leaseId: string; leaseToken: string; taskId: string } };
  const lease = { leaseId: claim.job.leaseId, leaseToken: claim.job.leaseToken };
  assert.equal((await post("jobs/start", lease, auth)).status, 200);
  assert.equal((await post("jobs/log", { ...lease, seq: 0, lines: ["hello"] }, auth)).status, 200);
  const done = await post("jobs/complete", { ...lease, output: "Hi", usage: { inputTokens: 3, outputTokens: 1, source: "local" }, artefacts: [] }, auth);
  assert.equal(done.status, 200);
  assert.equal(server.fq.task("t-demo1")?.state, "done");
  const logs = await (await fetch(`${server.url}/api/v1/workers/jobs/t-demo1/logs`)).json() as { lines: { line: string }[] };
  assert.deepEqual(logs.lines.map((l) => l.line), ["hello"]);
  const list = await (await fetch(`${server.url}/api/v1/workers`)).json() as { workers: Record<string, unknown>[] };
  assert.equal(list.workers.length, 1);
  assert.ok(!JSON.stringify(list).includes(secret), "the secret is never returned");
  assert.ok(!("secret_hash" in list.workers[0]!) && !("salt" in list.workers[0]!));
  // A replayed lease after completion cannot publish.
  assert.equal((await post("jobs/log", { ...lease, seq: 1, lines: ["late"] }, auth)).status, 409);
  const revoke = await post(`${workerId}/revoke`, {});
  assert.equal(revoke.status, 200);
  assert.equal((await post("heartbeat", { resources: resources(), executors: [], running: [] }, auth)).status, 401);
});

it("refuses malformed, oversized and unexpected bodies", async () => {
  assert.equal((await post("enrol", "{not json")).status, 400);
  assert.equal((await post("enrol", { token: "x".repeat(43), name: "Desktop", extra: true })).status, 400);
  assert.equal((await post("enrol", { token: "x".repeat(43), name: "Desktop" })).status, 401);
  assert.equal((await post("enrol", JSON.stringify({ token: "x".repeat(43), name: "a".repeat(600_000) }))).status, 413);
  assert.ok(workerAuthPaths.every((p) => p.startsWith("/api/v1/workers/")));
});

it("keeps owner routes behind the session and refuses changes from a preview session", async () => {
  const anon = await startTestServer([], { owner: null });
  const preview = await startTestServer([], { owner: { preview: true } });
  try {
    assert.equal((await fetch(`${anon.url}/api/v1/workers`)).status, 404);
    assert.equal((await fetch(`${anon.url}/api/v1/workers/enrolment`, { method: "POST" })).status, 404);
    assert.equal((await fetch(`${preview.url}/api/v1/workers`)).status, 200);
    assert.equal((await fetch(`${preview.url}/api/v1/workers/enrolment`, { method: "POST" })).status, 403);
  } finally {
    await anon.close();
    await preview.close();
  }
});

it("a refused (429) request names the worker's cancelled jobs, under an allowance of its own that nothing else uses (RC3 review N1)", async () => {
  const own = await startTestServer([fakeJob()]);
  try {
    const call = (path: string, body: unknown, headers: Record<string, string> = {}) =>
      fetch(`${own.url}/api/v1/workers/${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
    const enrolment = await (await call("enrolment", {})).json() as { token: string };
    const { workerId, secret } = await (await call("enrol", { token: enrolment.token, name: "Desktop" })).json() as { workerId: string; secret: string };
    const auth = { authorization: `Bearer ${workerId}.${secret}` };
    const claim = await (await call("claim", { capabilities: ["start_check"], resources: resources(), admissible: [{ executor: "ollama", model: "qwen2.5-coder:14b" }] }, auth)).json() as { job: { leaseId: string; leaseToken: string; taskId: string } };
    const lease = { leaseId: claim.job.leaseId, leaseToken: claim.job.leaseToken };
    assert.equal((await call("jobs/start", lease, auth)).status, 200);
    // FIXTURE load: the heartbeat and general allowances are used up.
    for (const kind of ["heartbeat", "general"] as const) while (own.store.allow(workerId, kind)) { /* use it up */ }
    const beat = () => call("heartbeat", { resources: resources(), executors: [], running: [lease] }, auth);
    let res = await beat();
    assert.equal(res.status, 429);
    assert.deepEqual(await res.json(), { error: "rate_limited", cancel: [] }, "nothing cancelled yet");

    own.fq.cancel(claim.job.taskId);
    res = await beat();
    assert.equal(res.status, 429);
    assert.deepEqual(await res.json(), { error: "rate_limited", cancel: [lease.leaseId] }, "the refused heartbeat still carries the cancel");
    res = await call("jobs/log", { ...lease, seq: 0, lines: ["chatty"] }, auth);
    assert.equal(res.status, 429);
    assert.deepEqual((await res.json() as { cancel: string[] }).cancel, [lease.leaseId], "so does a refused log batch");

    // The cancel notices have their own limit, so they cannot be used to flood the host either.
    while (own.store.allow(workerId, "cancel")) { /* use it up */ }
    res = await beat();
    assert.deepEqual(await res.json(), { error: "rate_limited", cancel: [] });
  } finally {
    await own.close();
  }
});
