import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { load } from "js-yaml";

const read = file => readFileSync(new URL("../deploy/homelab/n8n/" + file, import.meta.url), "utf8");
const draft = load(read("compose.draft.yml"));
const app = draft.services.n8n;

test("the standalone pilot has no network, host mounts, extra services or restart", () => {
  assert.deepEqual(Object.keys(draft.services), ["n8n"]);
  assert.deepEqual(app.profiles, ["draft"]);
  assert.equal(app.image, load(read("compose.yml")).services.n8n.image);
  assert.equal(app.network_mode, "none");
  for (const key of ["networks", "ports", "links", "privileged", "devices", "cap_add", "env_file", "secrets", "extends", "command", "entrypoint"]) {
    assert.ok(!(key in app), key);
  }
  assert.deepEqual(app.volumes, ["data:/home/node/.n8n"]);
  assert.deepEqual(draft.volumes, { data: null });
  assert.deepEqual(app.cap_drop, ["ALL"]);
  assert.deepEqual(app.security_opt, ["no-new-privileges:true"]);
  assert.equal(app.restart, "no");
  assert.doesNotMatch(read("install.sh"), /compose\.draft/);
});

test("only manual fixture formatting is allowed and no approval channel is configured", () => {
  const env = app.environment;
  assert.deepEqual(JSON.parse(env.NODES_INCLUDE), ["n8n-nodes-base.manualTrigger", "n8n-nodes-base.set"]);
  assert.equal(env.N8N_PUBLIC_API_DISABLED, "true");
  assert.equal(env.N8N_COMMUNITY_PACKAGES_ENABLED, "false");
  assert.equal(env.N8N_BLOCK_ENV_ACCESS_IN_NODE, "true");
  assert.equal(env.N8N_DIAGNOSTICS_ENABLED, "false");
  assert.deepEqual(Object.keys(env).filter(k => /TOKEN|PASSWORD|SECRET|KEY|^MC_|SMTP|WEBHOOK/.test(k)), ["N8N_ENCRYPTION_KEY"]);
});
