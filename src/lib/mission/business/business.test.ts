import assert from "node:assert/strict";
import { it } from "node:test";
import { adapterById, adapters, feedsFor, forbiddenActions, interfaceKinds, isForbidden, planRead } from "./adapters.ts";
import { classify, confirmationFor, transferDecision } from "./separation.ts";
import { fixtureFor } from "./fixtures.ts";
import { performanceSummary, staleAfterMs } from "./summaries.ts";

const NOW = Date.UTC(2026, 5, 1, 12);

it("every required adapter is declared with a documented API, official auth and read-only scopes", () => {
  assert.deepEqual(adapters.map((a) => a.id).sort(), ["analytics", "calendars", "email", "github", "google_workspace", "microsoft_365", "n8n", "project_management", "public_web", "supabase", "uptime", "vercel"]);
  for (const a of adapters) {
    assert.ok(a.api && a.auth && a.scopes.length, a.id);
    for (const scope of a.scopes) assert.match(scope, /_(read|metadata_read)$/, `${a.id} scope ${scope} must be read-only`);
    assert.ok(a.feeds.length > 0 || a.id === "public_web", `${a.id} feeds an interface (public web pages are read on demand by workflows)`);
    assert.ok(a.read.method === "GET" || a.id === "analytics", `${a.id} uses a read request`);
  }
  for (const kind of interfaceKinds) assert.ok(adapters.some((a) => a.feeds.includes(kind)), `${kind} has a supplier`);
  assert.deepEqual(feedsFor("repositories"), ["github"]);
});

it("a plan never contacts anything and asks for no credential value", () => {
  for (const a of adapters) {
    const p = planRead(a.id)!;
    assert.equal(p.sent, false);
    assert.equal(p.startsWork, false);
    assert.match(p.statement, /was not contacted/);
    assert.equal(JSON.stringify(p).match(/token=|password|secret=/i), null);
  }
  assert.equal(planRead("unknown"), null);
  assert.equal(adapterById.get("email")!.read.note.includes("bodies are never read"), true);
});

it("every outward or mutating action is forbidden, and unknown actions are not silently allowed", () => {
  for (const action of forbiddenActions) assert.equal(isForbidden(action), true, action);
  for (const action of ["send_email", "deploy", "modify_repository", "execute_workflow", "write_calendar"]) assert.equal(isForbidden(action), true);
  assert.equal(isForbidden("read"), false);
});

it("credentials never move between workspaces and sensitive data needs the exact typed confirmation", () => {
  assert.deepEqual(transferDecision("credentials", "rdh", "tolra", confirmationFor("credentials", "rdh", "tolra")), { allowed: false, reason: "Credentials are never transferred between workspaces.", needs: "never" });
  assert.equal(transferDecision("secrets", "rdh", "tolra", "yes").allowed, false);
  assert.equal(transferDecision("clients", "rdh", "jnr", undefined).allowed, false);
  assert.equal(transferDecision("clients", "rdh", "jnr", "TRANSFER clients rdh to tolra").allowed, false, "a confirmation for another destination is refused");
  assert.equal(transferDecision("clients", "rdh", "jnr", "transfer clients rdh to jnr").allowed, false, "exact match, case sensitive");
  assert.equal(transferDecision("clients", "rdh", "jnr", confirmationFor("clients", "rdh", "jnr")).allowed, true);
  assert.equal(transferDecision("revenue", "rdh", "jnr", undefined).allowed, false);
  assert.equal(transferDecision("revenue", "rdh", "rdh", undefined).allowed, true);
  assert.equal(classify("something-new"), "client_confidential", "unknown kinds are treated as sensitive");
  assert.equal(classify("revenue"), "financial");
});

it("fixtures are deterministic, labelled, separate per workspace and carry no real-looking identifiers", () => {
  for (const kind of interfaceKinds) {
    const a = fixtureFor("rdh", kind, NOW);
    assert.deepEqual(a, fixtureFor("rdh", kind, NOW));
    assert.equal(a.source, "fixture");
    assert.ok(a.rows.length > 0);
    assert.equal(JSON.stringify(a).match(/@[a-z0-9-]+\.[a-z]/i), null, `${kind} has no email address`);
  }
  assert.notDeepEqual(fixtureFor("rdh", "revenue", NOW).rows, fixtureFor("tolra", "revenue", NOW).rows);
  assert.match(JSON.stringify(fixtureFor("rdh", "clients", NOW)), /\(fixture\)/);
});

it("the performance summary labels its basis, marks missing feeds unavailable and never counts stale evidence", () => {
  const none = performanceSummary({}, NOW);
  assert.ok(none.figures.every((f) => f.basis === "unavailable" && f.value === "unavailable"));
  assert.match(none.notes.join(" "), /No feed is enabled/);
  const some = performanceSummary({ revenue: fixtureFor("rdh", "revenue", NOW), pipeline: fixtureFor("rdh", "pipeline", NOW) }, NOW);
  assert.ok(some.figures.filter((f) => f.basis === "fixture").length >= 3);
  assert.equal(some.figures.find((f) => f.label === "Deployments")?.basis, "unavailable");
  const old = { ...fixtureFor("rdh", "revenue", NOW), asOf: NOW - staleAfterMs - 1 };
  const stale = performanceSummary({ revenue: old }, NOW);
  assert.equal(stale.figures[0]?.basis, "stale");
  assert.match(stale.notes[0]!, /older than 36 hours/);
});
